"""交付门的出路：系统自己能处理的问题不再拦住整份交付。

依据是线上 95 个任务的只读审计（2026-11-21，`artifacts/online-audit-20261121/`）。近期仍在
拦截交付的三类问题都不是事实安全问题，却只有「整份停在待复核」一种结果：

* 正文里没有数学标记的公式写法（6 个任务）——排版问题，交付出口排成公式或按原文字符显示；
* 一张对比表因个别单元格无效而整表省略，省略之后错误记录又被当成硬门（3 份综述）；
* 101 个段落里 1 段的核验自身没跑完，其余 21 个有结论的问题段落一轮都没再改（17 个任务以
  「核验未完成」结束修订）。

引用越界、无依据数值、错误算式等硬门不在本文件的改动范围内。
"""

from __future__ import annotations

import json
from dataclasses import replace

from deep_research.agents.base import Blackboard, RunContext
from deep_research.models import Quantity
from deep_research.observability import Tracer
from deep_research.report.validation import _numbers
from deep_research.workbench.delivery.markdown import parse_blocks
from deep_research.workbench.delivery.math_markdown import citation_text
from deep_research.workbench.delivery.math_residual import (
    literal_prose_math,
    mark_prose_math,
    raw_tex_fragments,
    settle_prose_math,
)
from deep_research.workbench.formula_review import formulas
from deep_research.workbench.prose_edit import ProseEdits, repair_paragraphs
from deep_research.workbench.prose_review import revisable
from deep_research.workbench.quality import QualityPolicy
from deep_research.workbench.revision import Assessment, revision_prompt
from deep_research.workbench.support import SupportDecision, SupportDecisions, evidence_id
from deep_research.workbench.tables import (
    TABLES_KEY,
    drop_unrendered_tables,
    omitted_table_notes,
    render_specs,
    salvage_tables,
    table_issues,
)
from deep_research.workbench.templates import get_template
from deep_research.workbench.writers import ResearchWriter
from tests import test_prose_review
from tests.fakes import FakeSearch
from tests.test_workbench_tables import admitted, inputs


def bare(text):
    """交付门会报「公式缺少数学标记」的片段。"""
    return raw_tex_fragments(citation_text(text, mask_escapes=False))


# ---------------------------------------------------------------- 公式写法：写作阶段


WRITTEN = (
    "初始学习率为 4×10^-4，更新 z_{k+1} [3]；闭式解 x_{k+1}=P(y,z_k) 与 RDLUF-MixS^2 [7]。"
    "已有 $a_{i}$ 与 `b_{j}` 不动。"
)


def test_writer_stage_marks_symbols_without_touching_what_verification_sees():
    marked = mark_prose_math(WRITTEN)

    assert "$4×10^{-4}$" in marked and "$z_{k+1}$" in marked
    assert "$a_{i}$" in marked and "`b_{j}`" in marked
    # 数值复核看到的数字不变；不凭空多出要逐式核对的公式
    assert _numbers(marked) == _numbers(WRITTEN)
    assert [item["tex"] for item in formulas(marked)] == [
        item["tex"] for item in formulas(WRITTEN)
    ]
    assert mark_prose_math(marked) == marked


def test_writer_stage_leaves_whole_equations_and_method_names_to_the_writer():
    marked = mark_prose_math(WRITTEN)

    # 带运算符的整段算式由写作者补标记：程序替它加，会多出一条待核公式
    assert "x_{k+1}=P(y,z_k)" in marked and "$x_{k+1}=P" not in marked
    # 连字符方法名不是算式
    assert "RDLUF-MixS^2" in marked
    assert bare(marked) == bare("x_{k+1}=P(y,z_k) 与 RDLUF-MixS^2")


def test_symbols_glued_to_existing_math_or_code_never_produce_broken_markup():
    glued = "已有 `code`x_{k} 与 $a$b_{k} 两处。"

    # $a$$b_{k}$ 会被解析成另一种公式，`code``x_{k}` 会拼成另一种代码定界：都不加
    assert mark_prose_math(glued) == glued
    # 紧贴公式的可以按原文字符显示；紧贴代码的保持原样，由门标注
    assert literal_prose_math(glued) == ("已有 `code`x_{k} 与 $a$`b_{k}` 两处。", 1)


# ---------------------------------------------------------------- 公式写法：交付出口


DELIVERED = (
    "计算 (Ψ^TΨ+ηI)^{-1} 开销高 [28]；闭式解 x = (Φ^T Φ + µI)^{-1}(Φ^T y + µz^k) [76]；"
    "RDLUF-MixS^2 最佳 [7]；代码见 \\url{https://example.org/x}。"
)


def test_delivery_exit_typesets_what_renders_and_shows_the_rest_verbatim():
    settled, literals = settle_prose_math(DELIVERED)

    assert "$(Ψ^TΨ+ηI)^{-1}$" in settled  # 核验已结束，整段算式排成公式
    assert "RDLUF-MixS² 最佳" in settled  # 方法名只把上标改成 Unicode 上标
    # 排不成公式的按原文字符显示，括号配平处整体包住，不从括号中间截开
    assert "`(Φ^T Φ + µI)^{-1}(Φ^T y + µz^k)`" in settled
    assert "`\\url{https://example.org/x}`" in settled
    assert literals == 2 and not bare(settled)
    # 引用角标都留在公式与代码之外，仍是引用
    assert all(f"[{number}]" in citation_text(settled) for number in (28, 76, 7))
    assert settle_prose_math(settled) == (settled, 0)


def test_verbatim_spans_keep_citations_and_table_cells_intact():
    cited, count = literal_prose_math("其中 x_{k+1}=P(y)[7] 收敛。")
    assert cited == "其中 `x_{k+1}=P(y)`[7] 收敛。" and count == 1

    table = "| 方法 | 更新式 |\n| --- | --- |\n| HQS | 范数 x_{k+1}=Q\\|y 最小 |\n"
    settled, count = literal_prose_math(table)
    # 转义竖线的反斜杠留在代码外，表格仍是两列
    assert "`x_{k+1}=Q`\\|y" in settled and count == 1
    rows = next(block for block in parse_blocks(settled) if block.kind == "table").rows
    assert [len(row) for row in rows] == [2, 2]


def test_clean_text_real_math_and_code_pass_through_unchanged():
    clean = (
        "模型 $\\mathbf{y}=\\mathbf{\\Phi x}$ 成立，示例 `R^{H×W}`。\n\n"
        "```tex\n\\frac{a}{b}\n```\n"
    )

    assert settle_prose_math(clean) == (clean, 0)


# ---------------------------------------------------------------- 表格：只放弃出问题的单元格


FLOPS = admitted("CQR FLOPS 79.5", quantity=Quantity(metric="FLOPS", value=79.5, rendered="79.50"))
PSNR = admitted("CQR PSNR 38.2", quantity=Quantity(metric="PSNR", value=38.2, rendered="38.20"))
LEAD = "CQR 的计算量见表 1 [1]。\n\n"


def fence(spec):
    return "```evidence-table\n" + json.dumps(spec, ensure_ascii=False) + "\n```\n"


def flops_table(cells, **extra):
    return {
        "id": "t1",
        "title": "表 1 计算量",
        "columns": [{"key": "flops", "label": "FLOPS", "field": "quantity", "metric": "FLOPS"}],
        "rows": [{"label": "CQR", "cells": cells}],
        **extra,
    }


def test_a_cell_citing_another_metric_no_longer_costs_the_whole_table():
    sources = inputs(FLOPS, PSNR)
    body = LEAD + fence(flops_table({"flops": [evidence_id(PSNR)]}))
    markdown, record = render_specs(body, *sources)
    # 修订轮次内照旧：整张表不渲染，原因交给写作者去改
    assert "evidence-table" in markdown and "引用了其他指标" in record["errors"][0]

    kept, saved = salvage_tables(markdown, record, *sources)

    assert saved == 1 and "evidence-table" not in kept
    # 指标不符的发现被忽略；该格由代码补入同对象同指标的已核验数值，不显示 PSNR 的数
    assert "79.50" in kept and "38.2" not in kept
    assert record["errors"] == [] and "指标不符" in record["repairs"][0]
    assert table_issues(kept, *sources, record, require_review=False) == []
    assert any("按未列出处理" in note for note in omitted_table_notes(record))


def test_a_row_that_omits_a_cell_is_completed_instead_of_failing_the_table():
    sources = inputs(FLOPS)
    spec = flops_table({"flops": [evidence_id(FLOPS)]})
    spec["columns"].append({"key": "note", "label": "说明", "field": "statement"})
    markdown, record = render_specs(LEAD + fence(spec), *sources)
    assert "必须显式列出每一格" in record["errors"][0]

    kept, saved = salvage_tables(markdown, record, *sources)

    assert saved == 1 and "79.50" in kept and record["errors"] == []
    assert "漏列" in record["repairs"][0]
    assert table_issues(kept, *sources, record, require_review=False) == []


def test_an_unsalvageable_table_is_omitted_without_blocking_the_tables_that_rendered():
    sources = inputs(FLOPS)
    good = flops_table({"flops": [evidence_id(FLOPS)]})
    broken = flops_table({"flops": [evidence_id(FLOPS)]}, id="t2", title="表 2 重复行")
    broken["rows"].append({"label": "CQR", "cells": {"flops": []}})  # 行名重复：不属于单元格问题
    markdown, record = render_specs(LEAD + fence(good) + "\n" + fence(broken), *sources)

    kept, saved = salvage_tables(markdown, record, *sources)
    assert saved == 0 and len(record["errors"]) == 1
    final, dropped = drop_unrendered_tables(kept)
    assert dropped == 1 and "79.50" in final

    # 省略的那张表是交付说明，不是留下的表格的问题；此前这里是硬门，整份没有正式文件
    assert table_issues(final, *sources, record, require_review=False) == []
    notes = omitted_table_notes(record)
    assert len(notes) == 1 and "1 张表格未能由已核验发现生成" in notes[0]


async def test_writer_reviews_the_cells_of_a_table_it_kept(settings):
    results, mapping = inputs(FLOPS, PSNR)
    markdown, record = render_specs(
        LEAD + fence(flops_table({"flops": [evidence_id(PSNR)]})), results, mapping
    )
    bb = Blackboard(query="q", results=results, scratch={TABLES_KEY: record})
    ctx = RunContext(
        llm=test_prose_review.Judge(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings
    )

    kept = await ResearchWriter()._salvage_tables(bb, ctx, markdown, mapping, False)

    saved = bb.scratch[TABLES_KEY]
    assert "79.50" in kept and "evidence-table" not in kept
    # 保住的表格与其他表格一样逐格核验，记录与正文一致
    assert saved["review_hash"] and saved["decisions"] and saved["errors"] == []
    assert table_issues(kept, results, mapping, saved) == []
    categories = [event.data.get("category") for event in ctx.tracer.events if event.data]
    assert "table_salvaged" in categories


async def test_writer_leaves_everything_alone_when_no_table_can_be_kept(settings):
    results, mapping = inputs(FLOPS)
    broken = flops_table({"flops": [evidence_id(FLOPS)]})
    broken["rows"].append({"label": "CQR", "cells": {"flops": []}})
    markdown, record = render_specs(LEAD + fence(broken), results, mapping)
    bb = Blackboard(query="q", results=results, scratch={TABLES_KEY: record})
    ctx = RunContext(
        llm=test_prose_review.Judge(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings
    )

    assert await ResearchWriter()._salvage_tables(bb, ctx, markdown, mapping, False) == markdown
    assert bb.scratch[TABLES_KEY] is record and len(record["errors"]) == 1


async def test_running_out_of_budget_while_keeping_a_table_does_not_fail_the_writing_step(settings):
    from deep_research.token_budget import TokenBudgetExceeded
    from deep_research.workbench.tables import cell_support_issue

    class Broke(test_prose_review.Judge):
        async def parse(self, system, user, schema, **kwargs):
            if schema is SupportDecisions:
                raise TokenBudgetExceeded("no allowance")
            return await super().parse(system, user, schema, **kwargs)

    results, mapping = inputs(FLOPS, PSNR)
    markdown, record = render_specs(
        LEAD + fence(flops_table({"flops": [evidence_id(PSNR)]})), results, mapping
    )
    bb = Blackboard(query="q", results=results, scratch={TABLES_KEY: record})
    ctx = RunContext(llm=Broke(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)

    # 保表这一步的逐格核验没有预算可用时，不让整个写作步骤失败：表格里的数值仍由代码取自
    # 已核验发现，没核验成的那一格与正文段落一样标注待核，不是硬门
    kept = await ResearchWriter()._salvage_tables(bb, ctx, markdown, mapping, False)

    saved = bb.scratch[TABLES_KEY]
    assert "79.50" in kept and "evidence-table" not in kept and saved["errors"] == []
    issues = table_issues(kept, results, mapping, saved)
    assert len(issues) == 1 and cell_support_issue(issues[0])
    assert "核验调用失败" in issues[0]


# ---------------------------------------------------------------- 版式排不下：换一种排法


def test_a_table_the_pdf_cannot_lay_out_is_listed_row_by_row_with_nothing_dropped():
    from deep_research.workbench.delivery.markdown import STACKED_TABLE_NOTE, stack_tables

    body = (
        "方法对比见下表 [1]。\n\n"
        "| 方法 | PSNR | 条件 |\n| --- | --- | --- |\n"
        "| DAUHST | 38.36 dB | 步长 $\\alpha_k$ [2] |\n"
        "| MST | 35.18 dB |  |\n\n"
        "表后的正文 [3]。\n"
    )
    stacked = stack_tables(body)

    assert not any(block.kind == "table" for block in parse_blocks(stacked))
    assert STACKED_TABLE_NOTE in stacked
    assert "- **方法：DAUHST**" in stacked and "  - PSNR：38.36 dB" in stacked
    # 单元格内容逐字带出：公式、引用角标都在；空格子写明为空
    assert "  - 条件：步长 $\\alpha_k$ [2]" in stacked and "  - 条件：—" in stacked
    assert stacked.startswith("方法对比见下表 [1]。")
    assert stacked.rstrip().endswith("表后的正文 [3]。")
    assert stack_tables("没有表格的正文。") == "没有表格的正文。"


def test_a_formula_outline_taller_than_a_page_flows_across_pages():
    import pymupdf

    from deep_research.workbench.delivery.pdf import render_pdf

    # 一个根列表项带着上百个含公式的子项：整块放不进一页。此前以「图表标题超过一页可用高度」
    # 中止整份 PDF；公式标记由程序补上之后，这类长提纲会更常见。
    children = "\n".join(
        f"  - 子项 {index:03d}：变量 $x_{{{index}}}$ 的取值范围与适用条件说明。"
        for index in range(160)
    )
    data = render_pdf(f"# 提纲\n\n- 根节点\n{children}\n\n收尾段落。\n", title="长提纲")

    with pymupdf.open(stream=data, filetype="pdf") as document:
        text = "".join(page.get_text() for page in document)
        assert len(document) > 1
    assert all(f"子项 {index:03d}" in text for index in range(160)) and "收尾段落" in text


def test_slide_scope_notes_that_do_not_fit_move_to_speaker_notes_in_full():
    import io

    from pptx import Presentation

    from deep_research.workbench.delivery.pptx import render_pptx
    from deep_research.workbench.delivery.pptx_visuals import (
        SCOPE_IN_NOTES,
        fit_caption,
        visual_consistency,
    )
    from deep_research.workbench.slide_content import compile_deck
    from tests.test_slide_delivery_quality import numerical_deck

    raw, results = numerical_deck("table")
    compiled, markdown = compile_deck(raw, results, {"https://a.com": 1})
    visual = compiled["slides"][0]["visual_data"]
    short = list(visual.get("scope_notes") or [])
    assert fit_caption(visual) == (visual, [])  # 排得下的不动

    long_notes = [f"口径 {index}：" + "实验条件与数据划分的完整说明。" * 12 for index in range(4)]
    visual["scope_notes"] = [*short, *long_notes]
    shown, moved = fit_caption(visual)
    assert moved == [*short, *long_notes] and shown["scope_notes"] == [SCOPE_IN_NOTES]

    # 此前这里抛出「图表口径说明超过可读页高」，整份演示文稿没有生成
    data = render_pptx(compiled)
    assert visual_consistency(data, compiled, markdown) == []
    slide = next(
        slide
        for slide in Presentation(io.BytesIO(data)).slides
        if any(shape.name.startswith("DR-") for shape in slide.shapes)
    )
    notes = slide.notes_slide.notes_text_frame.text
    assert "逐项说明两种方法的实验结果与条件。" in notes
    assert all(note in notes for note in long_notes)
    face = "\n".join(shape.text_frame.text for shape in slide.shapes if shape.has_text_frame)
    assert SCOPE_IN_NOTES in face and long_notes[0] not in face


# ---------------------------------------------------------------- 个别段落核验没跑完


def decision(unit, verdict, reason="支持"):
    return SupportDecision(unit_id=unit, verdict=verdict, reason=reason)


def test_a_few_unverified_paragraphs_do_not_stop_the_rest_from_being_revised():
    passed = [decision(f"p{i}", "supported") for i in range(8)]
    content = decision("c", "unsupported", "引用只支持相关，没有因果证据")
    unverified = decision("u", "uncertain", "全文核查未完成：ValueError")

    assert revisable([*passed, content, unverified])
    assert revisable([*passed, content])
    # 没有任何内容问题可改：改写无济于事，只能重新核验
    assert not revisable([*passed, unverified])
    # 过半段落没有结论：核验服务整体不可用
    outage = [decision(f"u{i}", "uncertain", "核验调用失败：TimeoutError") for i in range(6)]
    assert not revisable([*passed[:3], content, *outage])


GOOD = "变量存在相关关系，不能据此证明因果关系 [1]。"
BROKEN = "两个变量之间已经证明因果关系 [1]。"
FIXED = "两个变量之间只观察到相关关系 [1]。"
SKIPPED = "漏判段落：变量存在相关关系 [1]。"
DRAFT = f"## 分析\n\n{GOOD}\n\n{BROKEN}\n\n{SKIPPED}\n"


class Skipping(test_prose_review.Judge):
    """对含「漏判」的段落始终不给结论，其余照常判定；记录局部修订收到的段落。"""

    def __init__(self, *bodies):
        super().__init__()
        self.bodies, self.prompts, self.edited = list(bodies), [], []

    async def parse(self, system, user, schema, **kwargs):
        if schema is ProseEdits:
            units = json.loads(user.split("【只修订以下段落】\n", 1)[1])["paragraphs"]
            self.edited.extend(unit["text"] for unit in units)
            return ProseEdits(
                edits=[{"unit_id": unit["unit_id"], "replacement": FIXED} for unit in units]
            )
        response = await super().parse(system, user, schema, **kwargs)
        if schema is SupportDecisions:
            skipped = {
                unit["id"] for unit in json.loads(user)["units"] if "漏判" in unit["text"]
            }
            response.decisions = [d for d in response.decisions if d.unit_id not in skipped]
        return response

    async def stream(self, system, user, **kwargs):
        self.prompts.append(user)
        yield self.bodies[min(len(self.prompts) - 1, len(self.bodies) - 1)]


async def test_unverified_paragraphs_are_kept_out_of_the_writers_worklist():
    llm = Skipping()
    check = test_prose_review.reviewer(llm)
    record = await check.review(DRAFT)

    assert record["can_revise"] and len(record["issues"]) == 2
    assert len(record["unverified_issues"]) == 1
    assert "核验节点缺失或重复" in record["unverified_issues"][0]

    # 整篇重写的问题清单只列内容问题
    assessment = Assessment(hard=record["issues"], unverified=record["unverified_issues"])
    prompt = revision_prompt(DRAFT, assessment).split("## 上一版全文")[0]
    assert "没有因果证据" in prompt and "核验节点缺失或重复" not in prompt

    # 局部修订只改内容有问题的段落，没跑完核验的段落原样留着
    revised = await repair_paragraphs(llm, check, DRAFT, record)
    assert llm.edited == [BROKEN]
    assert FIXED in revised and SKIPPED in revised and BROKEN not in revised


async def test_writer_keeps_revising_when_one_paragraph_has_no_verdict(settings):
    # 首稿缺「结论」一节（只能整篇重写），一段内容有问题，另一段核验始终没有结论
    after = f"## 分析\n\n{GOOD}\n\n{FIXED}\n\n{SKIPPED}\n\n## 结论\n\n相关关系成立 [1]。\n"
    model = Skipping(DRAFT, after)
    template = replace(
        get_template("autoResearch"),
        sections=tuple(
            section for section in get_template("autoResearch").sections
            if section.title in {"分析", "结论"}
        ),
        min_length=0,
    )
    ctx = RunContext(llm=model, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)

    body, log = await ResearchWriter()._write_checked(
        Blackboard(query="q", results=test_prose_review.findings()),
        ctx,
        template,
        None,
        "material",
        {"https://a.com": 1},
        policy=QualityPolicy(max_revisions=1, register_check=False, require_limitations=False),
        min_citations=1,
        require_corroboration=False,
    )

    # 此前：一段没有结论，修订在首稿就以「核验未完成」停下，内容问题与缺的章节都没有再改
    assert len(model.prompts) == 2
    assert "没有因果证据" in model.prompts[1] and "核验节点缺失或重复" not in model.prompts[1]
    assert FIXED in body and BROKEN not in body and "## 结论" in body and SKIPPED in body
    # 剩下的只有没跑完核验的那一段，照实留在记录里
    assert len(log.remaining) == 1 and "核验节点缺失或重复" in log.remaining[0]
    assert log.stop_reason == "verification_incomplete"
