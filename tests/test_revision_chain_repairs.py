"""核验—修订—交付链的一组修复：个别问题不拖停整轮、修改说明唯一可照做、撤回只作最后手段。

每一项都对应审查确认过的一个问题，测试先复现问题，再锁定修复后的行为。
"""

from __future__ import annotations

import json
from dataclasses import replace

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.context_budget import ContextBudget
from deep_research.llm import InputCapacityError
from deep_research.models import ExtractionAudit, Report, ResearchResult
from deep_research.observability import Tracer
from deep_research.prompting import (
    REPORT_ANALYSIS_RULE,
    STRICT_ANALYSIS_RULE,
    VERBATIM_RULE,
    absence_fix,
    absence_rule,
    synthesis_rules,
)
from deep_research.provider_limits import ProviderBusyError, current_coordinator
from deep_research.workbench import writers
from deep_research.workbench.fulltext_review import requires_fulltext
from deep_research.workbench.prose_edit import ProseEdits, repair_paragraphs, withdraw_units
from deep_research.workbench.prose_review import revisable
from deep_research.workbench.quality import QualityPolicy
from deep_research.workbench.revision import Assessment, write_with_revisions
from deep_research.workbench.support import SupportDecision, SupportReviewer, SupportUnit
from deep_research.workbench.support_alignment import alignment_issue
from deep_research.workbench.templates import get_template
from deep_research.workbench.writers import ResearchWriter
from deep_research.workbench.writing_prompt import compose_writer_prompt
from tests import test_prose_review
from tests.fakes import FakeLLM, FakeSearch, verified_finding
from tests.test_delivery_gate_reachability import GOOD as PASSING
from tests.test_delivery_gate_reachability import SKIPPED, Skipping
from tests.test_unresolved_withdrawal import BAD, DRAFT, GOOD, Writer, write
from tests.test_verification_routing import RELAYED_EVIDENCE, Relaying, snippet_corpus


def decision(unit, verdict, reason="支持"):
    return SupportDecision(unit_id=unit, verdict=verdict, reason=reason)


# ---------------------------------------------------------------- 1. 一段核验没跑完


def test_unverified_paragraph_does_not_block_problems_outside_prose_review():
    passed = [decision(f"p{i}", "supported") for i in range(9)]
    unverified = decision("u", "uncertain", "全文核查未完成：ValueError")

    # 逐段核验里唯一的问题是没跑完：单看段落确实无可改写
    assert not revisable([*passed, unverified])
    # 但还有缺章节、表格、公式这类确定性问题时，照常修订
    assert revisable([*passed, unverified], other_problems=1)
    # 过半段落没有结论（核验服务整体不可用）时仍然停下
    outage = [decision(f"u{i}", "uncertain", "核验调用失败：TimeoutError") for i in range(6)]
    assert not revisable([*passed[:3], *outage], other_problems=3)


async def test_writer_fixes_a_missing_section_while_one_paragraph_has_no_verdict(settings):
    draft = f"## 分析\n\n{PASSING}\n\n{SKIPPED}\n"
    after = f"## 分析\n\n{PASSING}\n\n{SKIPPED}\n\n## 结论\n\n相关关系成立 [1]。\n"
    model = Skipping(draft, after)
    template = replace(
        get_template("autoResearch"),
        sections=tuple(
            section
            for section in get_template("autoResearch").sections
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

    # 此前：唯一的逐段问题是核验没跑完，修订在首稿就以「核验未完成」停下，缺的章节没有补
    assert len(model.prompts) == 2
    assert "核验节点缺失或重复" not in model.prompts[1].split("## 上一版全文")[0]
    assert "## 结论" in body and SKIPPED in body
    assert len(log.remaining) == 1 and "核验节点缺失或重复" in log.remaining[0]


# ---------------------------------------------------------------- 2. 全文确认缺失、只是措辞没限定


async def test_confirmed_absence_with_unqualified_wording_gets_one_consistent_fix():
    claim = SupportUnit("u", "该论文未报告多次运行的方差 [1]。", kind="prose", citations=[1])
    reviewer = SupportReviewer(
        Relaying("absence"),
        RELAYED_EVIDENCE,
        50000,
        fulltext_corpus=snippet_corpus(complete=True),
        open_evidence=False,
    )

    result = (await reviewer.review([claim]))[0]

    # 全文回查确认了缺失：唯一的改法是写成限定写法，不再同时要求「删去该判断」
    assert result.fulltext_review["status"] == "absence_confirmed"
    assert "本次取得的全文文本中未见" in result.reason
    assert "删去" not in result.reason and absence_fix(False) not in result.reason
    # 照改法改写的句子即是全文回查认可的限定写法
    from deep_research.workbench.fulltext_review import _FULLTEXT_WORDING

    assert _FULLTEXT_WORDING.search("本次取得的全文文本中未见多次运行的方差 [1]。")


async def test_refuted_absence_keeps_the_delete_or_correct_instruction():
    claim = SupportUnit("u", "该论文未报告可解释性 [1]。", kind="prose", citations=[1])

    class Refuting(Relaying):
        async def parse(self, system, user, schema, **kwargs):
            from deep_research.workbench.fulltext_review import FullTextChecks

            if schema is FullTextChecks:
                data = json.loads(user)
                self.scans += 1
                return FullTextChecks.model_validate(
                    {
                        "checks": [
                            {
                                "part_id": p["id"],
                                "verdict": "refutes",
                                "quote": "End-to-end networks lack interpretability.",
                                "reason": "原文有",
                            }
                            for p in data["parts"]
                        ]
                    }
                )
            return await super().parse(system, user, schema, **kwargs)

    reviewer = SupportReviewer(
        Refuting("absence"),
        RELAYED_EVIDENCE,
        50000,
        fulltext_corpus=snippet_corpus(complete=True),
        open_evidence=False,
    )
    result = (await reviewer.review([claim]))[0]
    assert result.verdict == "unsupported"
    assert "原文已有该内容，请删去或改正" in result.reason


async def test_wording_only_absence_is_rewritten_not_withdrawn():
    from deep_research.workbench.support import ABSENCE_WORDING_ONLY
    from tests.test_prose_edit import BODY, Judge, reviewer

    llm = Judge()
    check = reviewer(llm)
    record = await check.review(BODY)
    failing = next(d for d in record["decisions"] if d["verdict"] == "unsupported")
    failing["reason"] = ABSENCE_WORDING_ONLY + "。改法：……"

    # 收尾撤回与局部修订的撤回都不用于只差限定写法的句子
    assert withdraw_units(check, BODY, record) is None

    offers: list = []

    class Recording(Judge):
        async def parse(self, system, user, schema, **kwargs):
            if schema is ProseEdits:
                units = json.loads(user.split("【只修订以下段落】\n", 1)[1])["paragraphs"]
                offers.extend(unit.get("can_withdraw") for unit in units)
                return ProseEdits(
                    edits=[
                        {"unit_id": u["unit_id"], "replacement": "改写后的限定句子 [1]。"}
                        for u in units
                    ]
                )
            return await super().parse(system, user, schema, **kwargs)

    await repair_paragraphs(Recording(), check, BODY, record, allow_withdrawal=True)
    assert offers == [False]


# ---------------------------------------------------------------- 3. 只剩表格单元格问题

CELL = "表格 T1 未通过逐格依据检查：第 1 行「精度」所引摘录没有该数值"


async def test_delivery_repair_with_only_table_cells_does_not_rewrite_everything(
    settings, monkeypatch
):
    from tests.test_unresolved_withdrawal import SEED, repair_inputs, unfinished_review

    async def tables(*args, **kwargs):
        return [CELL]

    monkeypatch.setattr(writers, "review_tables", tables)
    record = await unfinished_review(settings)
    model = Writer("不应出现的整篇重写 [1]。")

    body, log, _ = await write(
        settings, model, max_revisions=0, bb=repair_inputs(settings, record, [CELL])
    )

    # 此前：局部修订找不到要改的段落返回 None，随即整篇重写，已通过的正文被重掷一遍
    assert not model.prompts and body.strip() == SEED
    assert log.remaining == [CELL] and log.stop_reason == "table_cells"


async def test_table_cell_stop_skips_the_flagged_repair_round(settings):
    from deep_research.orchestrator import create_initial_execution
    from deep_research.persistence.repository import RunDetail
    from deep_research.workbench.completion_repair import repair_completion

    detail = RunDetail(
        id="r",
        query="Q",
        status="running",
        orchestration=create_initial_execution("Q", "quick", settings),
    )
    scratch = detail.orchestration.checkpoint.setdefault("scratch", {})
    settings.quality = {"max_revisions": 2}
    scratch["workbench"] = {"extras": {"revision": {"stop_reason": "table_cells"}}}
    record = {"status": "done", "flagged": [{"gate": "table_evidence", "issue": CELL}]}
    _, kept = await repair_completion(
        detail, settings, record, revise=pytest.fail, persist=pytest.fail, emit=pytest.fail
    )
    assert kept["flagged"] == record["flagged"] and "_completion_repair" not in scratch


# ---------------------------------------------------------------- 4. 停滞的定义只有一份


def seeded(settings, markdown, record, issues, stop_reason):
    bb = Blackboard(query="q", results=test_prose_review.findings())
    bb.report = Report(query="q", markdown=markdown, citations=["https://a.com"])
    bb.scratch["content_revision"] = {}
    bb.scratch["prose_review"] = record
    bb.scratch["workbench"] = {"extras": {"revision": {"stop_reason": stop_reason}}}
    bb.scratch["_active_step_metadata"] = {
        "completion_repair": True,
        "completion_repair_issues": list(issues),
        "completion_repair_blocking": [],
    }
    return bb


async def test_writer_and_delivery_repair_share_one_definition_of_stalled(settings):
    from deep_research.workbench import completion_repair
    from deep_research.workbench.revision import STALLED_STOPS

    assert STALLED_STOPS <= completion_repair._STALLED
    checker = test_prose_review.reviewer(Writer(DRAFT))
    record = await checker.review(DRAFT)
    model = Writer(f"## 分析\n\n{GOOD}\n\n变量只观察到相关关系 [1]。")

    await write(
        settings,
        model,
        max_revisions=0,
        bb=seeded(settings, DRAFT, record, record["issues"], "diminishing_returns"),
    )

    # 上一轮因进展不明显停下，交付前修复与写作者都把它当作停滞：改为整篇重写
    assert len(model.prompts) == 1 and model.offers == []


# ---------------------------------------------------------------- 5. 缺失分句与逐字规则


def test_evidence_scope_clause_may_name_a_method_without_a_citation():
    # 逐字规则明确缺失分句是例外，缺失规则说明可以点名方法但不加角标
    assert "本次核验的证据未给出" in VERBATIM_RULE and "例外" in VERBATIM_RULE
    assert "方法名" in absence_rule(True) and "不带引用编号" in absence_rule(True)
    # 程序侧同一口径：不带角标的缺失分句不回查全文，逐句比对也不要求它自带摘录
    text = "DAUHST 在 CAVE 上的 PSNR 为 38.1 dB [1]，本次核验的证据未给出 DAUHST 的运行时间。"
    unit = SupportUnit("u", text, kind="prose", citations=[1])
    assert not requires_fulltext(unit, open_evidence=True)
    quote = {
        "id": "e",
        "citation": 1,
        "quote": "DAUHST reaches 38.1 dB PSNR on CAVE.",
        "statement": "",
        "source": "url-1",
    }
    assert alignment_issue(text, [1], ["e"], [quote]) is None
    # 若给缺失分句加了角标，就成了针对文献的缺失判断，要回查全文
    cited = "本次核验的证据未给出 DAUHST 的运行时间 [1]。"
    assert requires_fulltext(
        SupportUnit("u", cited, kind="prose", citations=[1]), open_evidence=True
    )


# ---------------------------------------------------------------- 6. 归纳句与分析句


def test_synthesis_and_analysis_rules_agree_under_both_switches():
    on, off = synthesis_rules(True), synthesis_rules(False)
    # 此前开头一句要求「归纳句与事实句同样逐句核验」，与接受报告自己归纳的分析句规则冲突
    assert "归纳句与事实句同样逐句核验" not in on
    assert REPORT_ANALYSIS_RULE in on and STRICT_ANALYSIS_RULE in off
    # 数量性概括两种口径都要素材原文支持
    assert "多数" in on and "多数" in off
    template = get_template("litReview")
    accepting = compose_writer_prompt(template, brief="", open_evidence=True)
    strict = compose_writer_prompt(template, brief="", open_evidence=True, accept_analysis=False)
    # 写作者的总则不再一概禁止解释：接受分析时只禁止素材推不出的推测
    assert "素材支持不了的推测、因果解释" not in accepting
    assert "素材原文没有的解释与推论不写" in strict


# ---------------------------------------------------------------- 7. 选最好一版的口径


async def test_best_draft_ignores_unverified_items_like_progress_does():
    drafts = iter(["v1", "v2"])
    assessments = {
        "v1": Assessment(hard=["问题甲", "问题乙"]),
        "v2": Assessment(
            hard=["问题丙", "未完成一", "未完成二"], unverified=["未完成一", "未完成二"]
        ),
    }

    async def draft(_revision):
        return next(drafts)

    body, log = await write_with_revisions(draft, assessments.__getitem__, max_revisions=1)
    # 内容问题 2 → 1；没跑完的核验不是内容问题，按半个问题计入（selection_score）：2×2 = 2×1 + 2，
    # 同分取后者
    assert body == "v2" and log.chosen == 2


# ---------------------------------------------------------------- 8. F32 只计可入报告的发现


def test_other_subquestions_need_report_eligible_findings():
    from deep_research.workbench.gates import blocking_processing_failures, processing_coverage

    rejected = verified_finding()
    rejected = rejected.model_copy(
        update={"verification": rejected.verification.model_copy(update={"status": "rejected"})}
    )
    failed = ResearchResult(
        sub_question="失败子问题",
        extraction_audit=ExtractionAudit(
            question="失败子问题", issues=["extraction_call_failed:RuntimeError"]
        ),
    )
    results = [
        failed,
        ResearchResult(sub_question="其余一", findings=[rejected]),
        ResearchResult(sub_question="其余二", findings=[rejected]),
    ]
    assert processing_coverage(results)[3] is False
    assert blocking_processing_failures(results)
    results[2] = ResearchResult(sub_question="其余二", findings=[verified_finding()])
    assert processing_coverage(results)[3] is True
    assert blocking_processing_failures(results) == []


# ---------------------------------------------------------------- 9. 表格挽救不吞掉控制流异常


@pytest.mark.parametrize("durable", [True, False])
async def test_table_salvage_lets_provider_busy_reach_the_executor(settings, monkeypatch, durable):
    from deep_research.workbench import tables

    async def busy(*args, **kwargs):
        raise ProviderBusyError(30)

    monkeypatch.setattr(tables, "salvage_tables", lambda body, *a, **k: (body + "\n", 1))
    monkeypatch.setattr(writers, "review_tables", busy)
    bb = Blackboard(query="q", results=test_prose_review.findings())
    bb.scratch[writers.TABLES_KEY] = {"errors": ["规格错误"]}
    ctx = RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)

    token = current_coordinator.set(object())  # type: ignore[arg-type]
    try:
        call = ResearchWriter()._salvage_tables(
            bb, ctx, "正文", {}, False, progress=object() if durable else None
        )
        if durable:
            # 名额排队超时：交给执行层 resource_wait，之后从已保存的写作进度续上
            with pytest.raises(ProviderBusyError):
                await call
        else:
            # 没有持久写作进度时沿用原处理：保不住就整表省略
            assert await call == "正文"
    finally:
        current_coordinator.reset(token)


async def test_table_salvage_never_swallows_a_task_yield(settings, monkeypatch):
    from deep_research.execution_policy import TaskYield
    from deep_research.workbench import tables

    async def yielding(*args, **kwargs):
        raise TaskYield("stage boundary")

    monkeypatch.setattr(tables, "salvage_tables", lambda body, *a, **k: (body + "\n", 1))
    monkeypatch.setattr(writers, "review_tables", yielding)
    bb = Blackboard(query="q", results=test_prose_review.findings())
    bb.scratch[writers.TABLES_KEY] = {"errors": ["规格错误"]}
    ctx = RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    with pytest.raises(TaskYield):
        await ResearchWriter()._salvage_tables(bb, ctx, "正文", {}, False)


# ---------------------------------------------------------------- 10. 撤回只作最后手段

STILL_BAD = "变量之间已经证明因果关系，且机制明确 [1]。"


async def test_model_may_withdraw_only_a_paragraph_it_already_revised(settings):
    settings.quality = QualityPolicy().model_dump()
    model = Writer(DRAFT, edit=lambda unit: "" if unit.get("can_withdraw") else STILL_BAD)

    body, log, _ = await write(settings, model, max_revisions=2)

    # 第一次修订只能改写；改过一次仍不支持，下一轮才向模型开放撤回
    assert model.offers == [[False], [True]]
    assert BAD not in body and STILL_BAD not in body and GOOD in body
    assert [item["text"] for item in log.withdrawn] == [STILL_BAD]


async def test_runs_frozen_before_staged_withdrawal_keep_the_old_offer(settings):
    legacy = QualityPolicy().model_dump(exclude={"progressive_revisions"})
    settings.quality = legacy
    model = Writer(DRAFT, edit=lambda unit: "")

    body, log, _ = await write(settings, model)

    assert model.offers == [[True]] and BAD not in body
    assert [item["text"] for item in log.withdrawn] == [BAD]


# ---------------------------------------------------------------- 11. 输入超过模型容量


def material_block(index: int, section: str) -> str:
    filler = " ".join(f"word{index}x{n}" for n in range(600))
    return (
        f"- [{index}] 发现{index}\n  原文：{filler}\n"
        f"  发现ID：e{index}；对象：Method{index}\n  结构化字段：{{}}"
    )


MATERIAL = "\n".join(
    [
        "### 子问题甲",
        material_block(1, "甲"),
        material_block(2, "甲"),
        material_block(3, "甲"),
        "\n### 子问题乙",
        material_block(4, "乙"),
        material_block(5, "乙"),
        material_block(6, "乙"),
    ]
).strip()


class Tight(FakeLLM):
    """第一次请求按实际输入设一个装不下全部素材的上下文窗口，之后按窗口准入。"""

    max_output_tokens = 1000

    def __init__(self, shortfall: int):
        super().__init__()
        self.shortfall = shortfall
        self.users: list[str] = []
        self.context_window_tokens: int | None = None

    async def stream(self, system, user, **kwargs):
        from deep_research.context_budget import prompt_tokens

        self.users.append(str(user))
        if self.context_window_tokens is None:
            self.context_window_tokens = (
                prompt_tokens(system, user) - self.shortfall + self.max_output_tokens
            )
        if not ContextBudget.from_model(self).fits(system, user):
            raise InputCapacityError("模型输入超过已配置的上下文容量")
        yield "## 分析\n\n正文 [2]。"


async def test_writer_trims_material_by_budget_and_retries_once(settings):
    model = Tight(shortfall=1500)
    ctx = RunContext(llm=model, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    bb = Blackboard(query="q", results=test_prose_review.findings())
    revision = (
        "\n\n## 返工要求\n- 位置：「分析」一节第 1 段\n  问题：[2] 的摘录不支持该句\n"
        "\n## 上一版全文\n## 分析\n\n上一版 [1]。"
    )

    body = await ResearchWriter().write(
        bb, ctx, get_template("autoResearch"), None, MATERIAL, revision
    )

    assert body == "## 分析\n\n正文 [2]。" and len(model.users) == 2
    retry = model.users[1]
    # 问题清单涉及的 [2] 与上一版引用的 [1] 优先保留；其余按预算舍去一部分
    assert "发现2" in retry and "发现1" in retry
    assert sum(f"发现{n}\n" in retry for n in range(1, 7)) < 6
    assert any(
        event.data.get("category") == "material_trimmed"
        for event in ctx.tracer.events
        if event.data
    )


async def test_writer_still_reports_capacity_when_trimming_cannot_fit(settings):
    model = Tight(shortfall=10**6)
    ctx = RunContext(llm=model, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    bb = Blackboard(query="q", results=test_prose_review.findings())

    with pytest.raises(InputCapacityError):
        await ResearchWriter().write(bb, ctx, get_template("autoResearch"), None, MATERIAL)
    assert len(model.users) == 1


# ---------------------------------------------------------------- 12. 缺了哪个子问题


async def test_writer_is_told_which_subquestions_have_no_material(settings):
    class Recording(FakeLLM):
        users: list[str] = []

        async def stream(self, system, user, **kwargs):
            self.users.append(str(user))
            yield "## 分析\n\n正文 [1]。"

    failed = ResearchResult(
        sub_question="失败的子问题标题",
        extraction_audit=ExtractionAudit(
            question="失败的子问题标题", issues=["extraction_call_failed:RuntimeError"]
        ),
    )
    results = [*test_prose_review.findings(), *test_prose_review.findings(), failed]
    results[1] = results[1].model_copy(update={"sub_question": "另一个子问题"})
    model = Recording()
    ctx = RunContext(llm=model, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)

    await ResearchWriter().write(
        Blackboard(query="q", results=results), ctx, get_template("autoResearch"), None, "素材"
    )

    assert "失败的子问题标题" in model.users[0] and "局限" in model.users[0]
    # 没有子问题失败时不加这一段
    model.users.clear()
    await ResearchWriter().write(
        Blackboard(query="q", results=results[:2]), ctx, get_template("autoResearch"), None, "素材"
    )
    assert "失败的子问题标题" not in model.users[0] and "未覆盖" not in model.users[0]


# ---------------------------------------------------------------- 13. 撤回不跌破引用下限


async def test_settle_withdrawal_preserves_unit_needed_for_citation_floor(settings):
    results = [
        ResearchResult(
            sub_question="多来源核验",
            findings=[
                verified_finding(statement="来源一观察到相关关系", source_url="https://a.com"),
                verified_finding(statement="来源二记录了测量条件", source_url="https://b.com"),
                verified_finding(statement="来源三补充了样本范围", source_url="https://c.com"),
            ],
        )
    ]
    url_to_idx = {"https://a.com": 1, "https://b.com": 2, "https://c.com": 3}
    kept_para = "观察结果显示变量存在相关关系且记录了测量条件 [1, 2]。"
    redundant_bad = "第一处没有依据的断言已经证明因果关系 [1]。"
    floor_bad = "第二处没有依据的断言已经证明因果关系 [3]。"
    draft = f"## 分析\n\n{kept_para}\n\n{redundant_bad}\n\n{floor_bad}"

    model = Writer(draft)
    ctx = RunContext(llm=model, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    template = replace(get_template("autoResearch"), sections=(), min_length=0)
    policy = QualityPolicy(
        max_revisions=0,
        register_check=False,
        require_limitations=False,
        withdraw_unresolved=True,
    )
    body, log = await ResearchWriter()._write_checked(
        Blackboard(query="q", results=results),
        ctx,
        template,
        None,
        "material",
        url_to_idx,
        policy=policy,
        min_citations=3,
        require_corroboration=False,
    )
    # 仅引用 [1] 的无据段落在不跌破引用下限（3）的前提下被撤回；
    # 持有最后一个 [3] 的软问题段落保留给〔待核：…〕标注，不换出硬性的引用不足门禁失败。
    assert kept_para in body
    assert redundant_bad not in body
    assert floor_bad in body
    assert [item["text"] for item in log.withdrawn] == [redundant_bad]
    assert not any("少于下限" in issue for issue in log.remaining)

    # 两段无据段落分别持有 [2] 和 [3] 时，也不能用「2 个软问题换成 1 个引用不足硬错误」整批撤回。
    two_floor_draft = (
        "## 分析\n\n"
        "观察结果显示变量存在相关关系 [1]。\n\n"
        "甲段已经证明因果关系 [2]。\n\n"
        "乙段已经证明因果关系 [3]。"
    )
    body_two, log_two = await ResearchWriter()._write_checked(
        Blackboard(query="q", results=results),
        RunContext(
            llm=Writer(two_floor_draft),
            search_tool=FakeSearch(),
            tracer=Tracer(),
            settings=settings,
        ),
        template,
        None,
        "material",
        url_to_idx,
        policy=policy,
        min_citations=3,
        require_corroboration=False,
    )
    assert "甲段已经证明因果关系 [2]。" in body_two
    assert "乙段已经证明因果关系 [3]。" in body_two
    assert log_two.withdrawn == []
    assert not any("少于下限" in issue for issue in log_two.remaining)


async def test_settle_withdrawal_never_protects_hard_validation_errors_with_citation_floor(
    settings,
):
    results = [
        ResearchResult(
            sub_question="硬错误撤回",
            findings=[
                verified_finding(statement="来源一观察到相关关系", source_url="https://a.com"),
                verified_finding(statement="来源二记录了样本范围", source_url="https://b.com"),
            ],
        )
    ]
    url_to_idx = {"https://a.com": 1, "https://b.com": 2}
    supported = "观察结果显示变量存在相关关系 [1]。"
    fabricated = "来源二报告相关系数为 0.87 [2]。"
    draft = f"## 分析\n\n{supported}\n\n{fabricated}"

    body, log = await ResearchWriter()._write_checked(
        Blackboard(query="q", results=results),
        RunContext(llm=Writer(draft), search_tool=FakeSearch(), tracer=Tracer(), settings=settings),
        replace(get_template("autoResearch"), sections=(), min_length=0),
        None,
        "material",
        url_to_idx,
        policy=QualityPolicy(
            max_revisions=0,
            register_check=False,
            require_limitations=False,
            withdraw_unresolved=True,
        ),
        min_citations=2,
        require_corroboration=False,
    )
    # 编造数值属于硬错误（validate_body），即使持有最后一个 [2] 也绝不能受引用下限保护而留在正文里。
    assert fabricated not in body
    assert supported in body
    assert [item["text"] for item in log.withdrawn] == [fabricated]
