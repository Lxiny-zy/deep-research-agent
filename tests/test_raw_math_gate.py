"""Visible TeX is typography: detected and flagged, settled at the delivery exit, never a block.

线上 95 个任务的审计（2026-11-21）里，「正文存在未渲染的公式语法」是近期拦下交付最多的硬门，
而被拦下的报告事实核验都已完成。公式写法由交付出口排成公式或按原文字符显示；门仍然检出并
标注残留，但不再让整份交付停在待复核。真正的数学与有意保留的代码仍然区分开。
"""

import pytest

from deep_research.workbench.delivery.docx import render_docx
from deep_research.workbench.delivery.html import render_html
from deep_research.workbench.delivery.pdf import render_pdf
from deep_research.workbench.gate_classification import classify_gates
from deep_research.workbench.gates import consistency_gate, markdown_gate

RAW = r"输入空间为 R^{H×W×C}，参数为 x_{i}，比例为 \frac{a}{b}。"


def artifact(fmt, markdown):
    if fmt == "html":
        return render_html(markdown, title="数学检查").encode()
    return {"docx": render_docx, "pdf": render_pdf}[fmt](markdown, title="数学检查")


def test_source_math_residue_is_detected_and_flagged_not_blocking():
    result = markdown_gate(RAW)
    assert result.status == "warn" and any("公式" in issue for issue in result.issues)
    assert {item["code"] for item in result.metrics["findings"]} == {"math_markup"}
    classify_gates([result])
    assert result.blocking_issues == [] and result.flagged == result.issues


@pytest.mark.parametrize("expression", [r"\epsilon > 0", r"\hat{x}", "x^2"])
def test_clear_unmarked_math_commands_and_powers_are_detected(expression):
    result = markdown_gate(f"模型使用 {expression}。")
    assert result.status == "warn" and result.issues


def test_other_markdown_problems_still_block_next_to_a_formula_flag():
    result = markdown_gate(RAW + "\n\n<div>裸标签</div>")
    assert result.status == "fail"
    classify_gates([result])
    assert any("裸 HTML" in issue for issue in result.blocking_issues)
    assert result.flagged and all("公式" in issue for issue in result.flagged)


@pytest.mark.parametrize("fmt", ["html", "pdf", "docx"])
def test_each_rendered_format_checks_visible_tex_independently(fmt):
    result = consistency_gate(RAW, {f"report.{fmt}": artifact(fmt, RAW)})
    assert result.status == "warn"
    # 文件完好，只是排版残留：不计入失败格式，文件照常交付
    assert result.metrics["failed_formats"] == []
    assert result.metrics["math_residual_formats"] == [fmt]
    assert any("公式" in issue for issue in result.issues)
    classify_gates([result])
    assert result.blocking_issues == [] and result.flagged


@pytest.mark.parametrize("fmt", ["html", "pdf", "docx"])
def test_real_math_and_its_accessibility_source_are_not_residue(fmt):
    body = r"输入空间为 $R^{H\times W\times C}$，比例为 $\frac{a}{b}$。"
    assert markdown_gate(body).status == "pass"
    result = consistency_gate(body, {f"report.{fmt}": artifact(fmt, body)})
    assert result.status == "pass", result.issues


@pytest.mark.parametrize("fmt", ["html", "pdf", "docx"])
def test_deliberate_literal_tex_code_can_still_be_documented(fmt):
    body = "语法示例：`R^{H×W×C}`。\n\n```tex\n\\frac{a}{b}\n```\n\n说明结束。"
    # A tex fence is rendered as math by this application; inline code stays literal.
    assert markdown_gate(body).status == "pass"
    result = consistency_gate(body, {f"report.{fmt}": artifact(fmt, body)})
    assert result.status == "pass", result.issues


def test_renderer_regression_cannot_hide_behind_clean_source_math():
    good = r"输入空间为 $R^{H\times W}$。"
    broken = render_html(good, title="数学检查").replace("</article>", "<p>R^{H×W}</p></article>")
    result = consistency_gate(good, {"report.html": broken.encode()})
    assert result.status == "warn" and result.metrics["math_residual_formats"] == ["html"]


def test_a_damaged_file_is_still_a_failed_format():
    result = consistency_gate("正文。", {"report.docx": b"not a docx"})
    assert result.status == "fail" and result.metrics["failed_formats"] == ["docx"]
    classify_gates([result])
    assert result.blocking_issues


async def test_writer_receives_raw_math_as_a_local_repair_and_rechecks_the_result():
    from dataclasses import replace

    from deep_research.workbench.quality import QualityPolicy
    from deep_research.workbench.revision import assess_draft, write_with_revisions
    from deep_research.workbench.templates import get_template

    template = replace(get_template("litReview"), sections=(), min_length=0, min_citations=0)
    policy = QualityPolicy(register_check=False, require_limitations=False)
    fixed = r"输入空间为 $R^{H\times W\times C}$，参数为 $x_{i}$，比例为 $\frac{a}{b}$。"

    def assess(body):
        return assess_draft(
            body, template=template, query="解释变量", results=[], url_to_idx={},
            policy=policy, min_citations=0, check_citations=False,
        )

    initial = assess(RAW)
    assert not initial.clean and initial.local_problems
    assert initial.local_problems[0][0] == RAW
    revisions = []

    async def write(revision):
        revisions.append(revision)
        return RAW if revision is None else fixed

    body, log = await write_with_revisions(write, assess, max_revisions=1)
    assert body == fixed and not log.remaining and log.attempts == 2
    assert "公式" in revisions[1] and RAW in revisions[1]


def test_published_bundle_settles_raw_tex_instead_of_withholding_every_file():
    from deep_research.workbench.delivery.math_residual import residual_math_issues
    from deep_research.workbench.delivery_render import render_bundle
    from deep_research.workbench.publish import build_bundle
    from tests.test_delivery_persistence import detail

    result = build_bundle(detail(RAW))
    gates = {gate.name: gate for gate in result.gates}
    assert gates["markdown"].blocking_issues == [] and not gates["markdown"].flagged
    assert gates["consistency"].status == "pass", gates["consistency"].issues
    assert not any(gate.name == "render" for gate in result.gates)
    source = next(f for f in result.files if f.format == "md").data.decode()
    # 记号与整段算式排成公式；定稿原文不动，只改交付展示稿
    assert "$R^{H×W×C}$" in source and "$x_{i}$" in source and r"$\frac{a}{b}$" in source
    assert result.render_context["canonical_markdown"].strip().endswith(RAW)
    for fmt in ["html", "docx", "pdf"]:
        files = [f for f in result.files if f.format == fmt]
        assert files and all(f.status != "fail" for f in files)
        assert residual_math_issues(fmt, files[0].data) == []
    retried = render_bundle(
        result.render_context,
        [f for f in result.files if f.format != "pdf"],
        retry_format="pdf", previous_failures=result.failures,
    )
    pdf = next(f for f in retried.files if f.format == "pdf")
    assert pdf.status != "fail" and residual_math_issues("pdf", pdf.data) == []


def test_unrenderable_syntax_is_shown_verbatim_and_listed_as_a_note():
    from deep_research.workbench.delivery.math_residual import residual_math_issues
    from deep_research.workbench.publish import build_bundle
    from tests.test_delivery_persistence import detail

    body = "代码公开于 \\url{https://github.com/example/mst}，其中 RDLUF-MixS^2 表现最好。"
    result = build_bundle(detail(body))
    source = next(f for f in result.files if f.format == "md").data.decode()
    assert "`\\url{https://github.com/example/mst}`" in source
    assert "RDLUF-MixS²" in source  # 连字符方法名不是算式，只把上标改成 Unicode 上标
    markdown = next(gate for gate in result.gates if gate.name == "markdown")
    assert markdown.blocking_issues == [] and not markdown.flagged
    assert any("按原文字符显示" in note for note in markdown.advisories)
    html = next(f for f in result.files if f.format == "html")
    assert html.status != "fail" and residual_math_issues("html", html.data) == []
