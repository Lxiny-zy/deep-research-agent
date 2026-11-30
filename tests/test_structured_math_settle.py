"""F33: slide titles/bullets and mindmap nodes get the same math settling as prose."""

from __future__ import annotations

import io
from copy import deepcopy

import pytest
from pptx import Presentation

from deep_research.workbench.delivery.math_residual import (
    settle_deck_math,
    settle_mindmap_math,
)
from deep_research.workbench.delivery.mindmap import _png_line, render_mindmap_png
from deep_research.workbench.delivery.pptx import fit_report, render_pptx, slide_text_fits


def test_deck_titles_and_bullets_are_settled_but_notes_stay_plain():
    deck = {
        "title": "汇报",
        "slides": [
            {
                "title": "更新 z_{k+1}",
                "bullets": ["迭代 z_{k+1} 由去噪器给出 [1]。", "步长取 4×10^-4。"],
                "notes": "备注里的 z_{k+1} 保持纯文本。",
                "citations": [1],
            }
        ],
    }
    before = deepcopy(deck)
    settled, shown = settle_deck_math(deck)
    assert deck == before
    slide = settled["slides"][0]
    assert slide["title"] == "更新 $z_{k+1}$"
    assert slide["bullets"][0] == "迭代 $z_{k+1}$ 由去噪器给出 [1]。"
    assert "$" in slide["bullets"][1]
    assert slide["notes"] == "备注里的 z_{k+1} 保持纯文本。"
    assert shown == 0
    data = render_pptx(settled)
    notes = Presentation(io.BytesIO(data)).slides[1].notes_slide.notes_text_frame.text
    assert "$" not in notes
    assert settle_deck_math(settled) == (settled, 0)


def test_unrenderable_formulas_fall_back_instead_of_failing_the_deck():
    wide = "$" + "+".join(f"a_{{{i}}}" for i in range(60)) + "$"
    deck = {
        "title": "汇报",
        "slides": [
            {"title": "方法", "bullets": [r"未知命令 $\madeup{x}$ 原样保留", wide], "notes": "n"}
        ],
    }
    assert not slide_text_fits(deck["slides"][0]["bullets"][0])
    assert not slide_text_fits(wide)
    settled, shown = settle_deck_math(deck)
    bullets = settled["slides"][0]["bullets"]
    assert bullets[0] == r"未知命令 `\madeup{x}` 原样保留"
    assert bullets[1].startswith("`a_{0}+") and "$" not in bullets[1]
    assert shown == 2
    fit_report(settled)
    render_pptx(settled)


def test_xml_illegal_characters_do_not_break_pptx_or_docx():
    from deep_research.workbench.delivery.docx import render_docx

    deck = {
        "title": "汇报\x0b",
        "slides": [{"title": "方法\x00", "bullets": ["要点\x0c一"], "notes": "备注\x1b"}],
    }
    pres = Presentation(io.BytesIO(render_pptx(deck, citations=["文献\x0b一"])))
    text = "".join(s.text for slide in pres.slides for s in slide.shapes if s.has_text_frame)
    assert "要点一" in text and "\x0c" not in text
    assert pres.slides[1].notes_slide.notes_text_frame.text == "备注"
    assert render_docx("正文\x0b段落\ud800", title="题\x00").startswith(b"PK")


def test_mindmap_nodes_are_settled_within_node_limits():
    mindmap = {
        "root": "重建 x_{k}",
        "branches": [
            {
                "label": "子问题 z_{k+1}",
                "details": "说明 4×10^-4 的步长",
                "children": [{"label": "ok", "children": []}],
                "citations": [1],
            },
            {"label": "长" * 236 + " x_{k}", "children": []},
        ],
    }
    before = deepcopy(mindmap)
    settled, _ = settle_mindmap_math(mindmap)
    assert mindmap == before
    assert settled["root"] == "重建 $x_{k}$"
    assert settled["branches"][0]["label"] == "子问题 $z_{k+1}$"
    assert "$" in settled["branches"][0]["details"]
    assert settled["branches"][0]["citations"] == [1]
    # 补标记会超过节点 240 字上限：保持原文
    assert settled["branches"][1]["label"] == mindmap["branches"][1]["label"]


@pytest.mark.parametrize("key", ["slides", "mindmap"])
async def test_published_structure_is_settled_while_review_keeps_the_original(settings, key):
    from deep_research.models import ExtractedFindingList
    from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
    from deep_research.persistence.memory_repository import InMemoryRepository
    from deep_research.workbench.attachments import parse_attachment
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
    from deep_research.workbench.publish import build_bundle
    from deep_research.workbench.templates import get_template
    from deep_research.workbench.writers import Mindmap, SlideDeck
    from tests.fakes import FakeSearch, verified_finding
    from tests.test_workbench import WorkbenchLLM

    attachment = await parse_attachment(b"Alpha updates z_{k+1} by denoising.", "alpha.txt")
    sources = attachment.sources()
    template = get_template(key)

    class ClosedLLM(WorkbenchLLM):
        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            if schema is ExtractedFindingList:
                return ExtractedFindingList(
                    findings=[verified_finding(s.content, s.url, s.content) for s in sources]
                )
            if schema is SlideDeck:
                return SlideDeck(title="方法汇报", slides=[
                    {"title": title, "bullets": [sources[0].content],
                     "notes": f"本页讨论{title}。", "citations": [1]}
                    for title in template.section_titles()[1:]
                ])
            if schema is Mindmap:
                return Mindmap(root="去噪方法", branches=[
                    {"label": sources[0].content, "kind": "claim", "citations": [1]}
                ])
            return await super().parse(system, user, schema, **kwargs)

    query = "根据上传材料整理方法"
    workflow = template.workflow_for("none")
    execution = create_initial_execution(query, workflow, settings)
    execution.checkpoint["scratch"].update({
        CONTRACT_SCRATCH_KEY: build_contract(template, query, strategy="none").model_dump(),
        "attachments": [attachment.model_dump()],
    })
    repo = InMemoryRepository()
    run_id = await repo.create_run(query, execution=execution)
    agent = DeepResearchAgent(
        settings, llm=ClosedLLM(""), search_tool=FakeSearch(), workflow=workflow,
        repo=repo, run_id=run_id, initial_execution=execution,
    )
    try:
        await agent.run(query)
        detail = await repo.get_run(run_id)
        assert detail is not None
        bundle = build_bundle(detail)
        markdown = next(f for f in bundle.files if f.format == "md").data.decode()
        assert "$z_{k+1}$" in markdown
        scratch_extras = str(detail.orchestration.checkpoint["scratch"])
        assert "$z_{k+1}$" not in scratch_extras  # 定稿结构与核验记录不改
        if key == "slides":
            data = next(f for f in bundle.files if f.format == "pptx").data
            pres = Presentation(io.BytesIO(data))
            text = "".join(s.text for sl in pres.slides for s in sl.shapes if s.has_text_frame)
            assert "z_{k+1}" not in text and b"oMath" in _slide_xml(data)
            assert next(g for g in bundle.gates if g.name == "slides").status != "fail"
        else:
            html = next(f for f in bundle.files if f.name.endswith("-mindmap.html")).data
            assert b"<math" in html
            assert any(f.name.endswith("-mindmap.png") for f in bundle.files)
    finally:
        await agent.aclose()


def _slide_xml(data: bytes) -> bytes:
    from zipfile import ZipFile

    with ZipFile(io.BytesIO(data)) as archive:
        return b"".join(
            archive.read(name) for name in archive.namelist() if name.startswith("ppt/slides/")
        )


def test_mindmap_png_falls_back_to_raw_characters_when_mathtext_fails():
    assert _png_line("$x_{k}$ 收敛") == "$x_{k}$ 收敛"
    assert _png_line(r"$\begin{cases}a\end{cases}$") == r"\$\begin{cases}a\end{cases}\$"
    assert _png_line("价格 $5") == "价格 $5"
    png = render_mindmap_png(
        {"root": r"$\begin{cases}a\end{cases}$", "branches": [{"label": "$x_{k}$", "children": []}]}
    )
    assert png.startswith(b"\x89PNG")
