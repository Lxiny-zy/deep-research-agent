"""Wave 1 · Batch 1B regression tests: Scheme B layout focus, spatial precision & translation."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pymupdf
import pytest

from deep_research.catalog.model_pool import ModelKeyPool
from deep_research.config import Settings
from deep_research.llm import LLM, ModelOutputTruncated
from deep_research.models import ExtractedFindingList
from deep_research.observability import Tracer
from deep_research.orchestrator import DeepResearchAgent
from deep_research.tools.pdf_headings import PdfLine
from deep_research.workbench import qa_api
from deep_research.workbench import reader_translation as translation
from deep_research.workbench.attachments import Attachment
from deep_research.workbench.qa_reader_focus import (
    ReaderQuestionContext,
    freeze_reader_focus,
    read_reader_focus,
)
from deep_research.workbench.reader_translation import (
    ReaderPageTranslateRequest,
    ReaderTermRequest,
    _model_cache_signature,
    _parse_page_translations,
    clear_page_translation_cache,
    explain_reader_term,
    translate_reader_page,
)
from deep_research.workbench.translation_page import (
    TranslationError,
    _norm_box,
    _page_viewport,
    page_layout_blocks,
)
from tests.fakes import FakeLLM, FakeSearch
from tests.test_paper_reader import ALICE, _headers, _paper_run
from tests.test_paper_reader import reader_client as reader_client


def _figure_and_formula_pdf() -> bytes:
    """Page 1: prose + formula + orphan 'where' + vector figure + caption.
    Page 2: pure vector diagram with caption only.
    Page 3: pure vector diagram without any text layer at all.
    """
    with pymupdf.open() as doc:
        p1 = doc.new_page(width=600, height=800)
        p1.insert_text((48, 72), "1. Problem Formulation", fontsize=12, fontname="hebo")
        p1.insert_text(
            (48, 96), "The forward sensing model maps signal x to y:", fontsize=10, fontname="tiro"
        )
        p1.insert_text((72, 126), "y = Phi x + n", fontsize=10.5, fontname="tiro")
        p1.insert_text((248, 126), "(1)", fontsize=10.5, fontname="tiro")
        # Orphan lowercase connector followed by indented line with slightly different font size
        p1.insert_text((48, 150), "where", fontsize=10.0, fontname="tiro")
        p1.insert_text(
            (60, 166),
            "Phi denotes the coded sensing matrix and n denotes noise.",
            fontsize=10.8,
            fontname="tiro",
        )

        # Right-column vector figure + caption
        shape = p1.new_shape()
        shape.draw_rect(pymupdf.Rect(330, 80, 540, 195))
        shape.draw_line((348, 178), (522, 178))
        shape.draw_line((348, 96), (348, 178))
        shape.draw_polyline([(355, 170), (415, 140), (475, 118), (518, 105)])
        shape.finish(color=(0.1, 0.2, 0.5), width=1.2)
        shape.commit()
        p1.insert_text(
            (330, 214),
            "Fig. 1. Spectral PSNR gain across stages reaches 39.1 dB.",
            fontsize=9.5,
            fontname="tiro",
        )

        # Page 2: pure diagram + caption
        p2 = doc.new_page(width=600, height=800)
        s2 = p2.new_shape()
        s2.draw_rect(pymupdf.Rect(100, 110, 500, 340))
        s2.draw_line((120, 225), (480, 225))
        s2.draw_circle((300, 225), 48)
        s2.finish(color=(0.2, 0.2, 0.2), width=1.2)
        s2.commit()
        p2.insert_text(
            (100, 365),
            "Fig. 2. Full optical schematic of the dual-disperser prototype.",
            fontsize=10,
            fontname="tiro",
        )

        # Page 3: pure vector diagram with ZERO text layer
        p3 = doc.new_page(width=600, height=800)
        s3 = p3.new_shape()
        s3.draw_rect(pymupdf.Rect(120, 140, 480, 380))
        s3.draw_line((140, 350), (460, 170))
        s3.draw_circle((300, 260), 55)
        s3.finish(color=(0.15, 0.3, 0.45), width=1.3)
        s3.commit()

        return doc.tobytes()


def test_orphan_post_formula_connector_merges_into_following_prose():
    raw = _figure_and_formula_pdf()
    layout = page_layout_blocks(raw, 1)
    prose_blocks = [b for b in layout.blocks if b.kind == "prose"]
    # 'where' must be merged into the following explanation rather than emitted as a 1-word block.
    assert not any(b.text.strip() == "where" for b in prose_blocks)
    assert any(
        b.text.startswith("where Phi denotes the coded sensing matrix") for b in prose_blocks
    )


def test_dense_benchmark_table_exceeding_420_cells_is_not_rejected_while_dense_prose_is(
    monkeypatch,
):
    from deep_research.workbench import translation_page

    # Build a benchmark table with 55 rows * 9 cols = 495 cell PdfLines (> 420) + normal prose.
    with pymupdf.open() as doc:
        page = doc.new_page(width=620, height=1200)
        page.insert_text((44, 42), "3. Quantitative Benchmark", fontsize=12, fontname="hebo")
        page.insert_text(
            (44, 62),
            "Our experiments in Table 1 report reconstruction accuracy across nine scenes.",
            fontsize=10,
            fontname="tiro",
        )
        rules = page.new_shape()
        rules.draw_line((40, 76), (580, 76))
        rules.draw_line((40, 94), (580, 94))
        rules.draw_line((40, 998), (580, 998))
        rules.finish(color=(0.1, 0.1, 0.1), width=0.8)
        rules.commit()

        xs = [46, 112, 172, 232, 292, 352, 412, 472, 532]
        headers = ["Method", "S1", "S2", "S3", "S4", "S5", "S6", "S7", "Avg"]
        for col_x, h_text in zip(xs, headers, strict=True):
            page.insert_text((col_x, 89), h_text, fontsize=8.5, fontname="helv")
        for row_idx in range(55):
            y = 108 + row_idx * 16
            page.insert_text((xs[0], y), f"M{row_idx + 1}", fontsize=8.5, fontname="helv")
            for c_idx in range(1, 9):
                page.insert_text(
                    (xs[c_idx], y),
                    f"{31.0 + (row_idx % 9) + c_idx * 0.1:.2f}",
                    fontsize=8.5,
                    fontname="helv",
                )
        tabular_pdf = doc.tobytes()

    layout = page_layout_blocks(tabular_pdf, 1)
    assert any(b.kind == "table" and b.verbatim for b in layout.blocks)
    assert any(b.kind == "prose" and "Our experiments in Table 1" in b.text for b in layout.blocks)

    # Genuinely excessive non-table prose lines must still raise 422 translation_page_limit.
    monkeypatch.setattr(translation_page, "MAX_PAGE_LINES", 2)
    with pymupdf.open() as doc2:
        p = doc2.new_page(width=600, height=800)
        for i in range(6):
            p.insert_text(
                (48, 70 + i * 36), f"Independent paragraph {i + 1} with distinct content."
            )
        dense_prose_pdf = doc2.tobytes()
    with pytest.raises(TranslationError) as exc_info:
        page_layout_blocks(dense_prose_pdf, 1)
    assert (exc_info.value.status, exc_info.value.code) == (422, "translation_page_limit")


def test_cropbox_with_bleed_margins_aligns_normalized_coordinates():
    # Real journal PDF with MediaBox (660x880) and CropBox (60, 80, 560, 780) -> visible 500x700.
    with pymupdf.open() as doc:
        page = doc.new_page(width=660, height=880)
        # MediaBox x=110, y=150 -> x=50 (0.10), y~70 (0.10) inside visible 500x700 CropBox.
        page.insert_text(
            (110, 150),
            "Cropped journal paragraph aligned to trim box.",
            fontsize=11,
            fontname="tiro",
        )
        shape = page.new_shape()
        shape.draw_rect(pymupdf.Rect(110, 220, 310, 360))
        shape.draw_line((120, 340), (300, 240))
        shape.finish(color=(0.1, 0.2, 0.4), width=1.2)
        shape.commit()
        page.set_cropbox(pymupdf.Rect(60, 80, 560, 780))
        raw = doc.tobytes()

    layout = page_layout_blocks(raw, 1)
    assert (layout.width, layout.height) == (500.0, 700.0)
    prose = next(b for b in layout.blocks if b.kind == "prose")
    # x0 = (50 - 2) / 500 = 0.096 (NOT shifted twice and NOT divided by 660!)
    assert 0.08 <= prose.box[0] <= 0.12
    fig = next(b for b in layout.blocks if b.kind == "figure")
    # rect x0 = 50/500 = 0.10, y0 = 140/700 = 0.20 (minus 6pt pad)
    assert 0.07 <= fig.box[0] <= 0.12
    assert 0.17 <= fig.box[1] <= 0.22

    # Also verify unshifted page stub where target.rect is full MediaBox while cropbox has offset.
    unshifted_stub = SimpleNamespace(
        cropbox=SimpleNamespace(x0=60.0, y0=80.0, width=500.0, height=700.0),
        rect=SimpleNamespace(x0=0.0, y0=0.0, width=660.0, height=880.0),
        rotation=0,
    )
    assert _page_viewport(unshifted_stub) == (60.0, 80.0, 500.0, 700.0)
    assert _norm_box((110.0, 150.0, 360.0, 170.0), 500.0, 700.0, origin_x=60.0, origin_y=80.0) == (
        0.1,
        0.1,
        0.6,
        0.1286,
    )
    assert PdfLine is not None


@pytest.mark.asyncio
async def test_qa_reader_focus_aligns_with_scheme_b_layout_and_pure_figure_pages(
    reader_client, monkeypatch
):
    client, repo, settings = reader_client
    raw = _figure_and_formula_pdf()
    sha = hashlib.sha256(raw).hexdigest()
    uploaded = await client.post(
        "/api/attachments",
        headers=_headers(ALICE),
        json={
            "filename": "scheme-b-focus.pdf",
            "mime_type": "application/pdf",
            "data_base64": base64.b64encode(raw).decode(),
        },
    )
    assert uploaded.status_code == 201, uploaded.text
    att = Attachment.model_validate(uploaded.json()["attachment"])
    run_id = await _paper_run(repo, settings, attachments=[att])
    await repo.set_status(run_id, "done")
    detail = await repo.get_run(run_id)
    assert detail is not None
    doc_id = f"att-{att.id}"

    # 1) Page 1 Scheme B layout_digest + figure block index -> auto-attaches Fig. 1 caption!
    p1_layout = page_layout_blocks(raw, 1)
    fig_block = next(b for b in p1_layout.blocks if b.kind == "figure")
    ctx_fig = ReaderQuestionContext(
        document_id=doc_id,
        source_sha256=sha,
        layout_sha256=p1_layout.layout_digest,
        page=1,
        paragraph_index=fig_block.index,
        selected_translation="图 1 各阶段光谱 PSNR 提升",
    )
    frozen_fig = await freeze_reader_focus(detail, settings, ctx_fig)
    fig_source = read_reader_focus(frozen_fig, run_id, ctx_fig)
    assert "Fig. 1." in fig_source.content and "39.1 dB" in fig_source.content
    assert "版面坐标" not in fig_source.content
    assert f"第 {fig_block.index + 1} 个版面块" in fig_source.locator
    assert f"第 {fig_block.index + 1} 个版面块" in ctx_fig.hint()

    # 2) Page 1 Scheme B layout_digest + merged 'where' prose block index
    where_block = next(b for b in p1_layout.blocks if b.text.startswith("where Phi"))
    ctx_prose = ReaderQuestionContext(
        document_id=doc_id,
        source_sha256=sha,
        layout_sha256=p1_layout.layout_digest,
        page=1,
        paragraph_index=where_block.index,
    )
    frozen_prose = await freeze_reader_focus(detail, settings, ctx_prose)
    prose_source = read_reader_focus(frozen_prose, run_id, ctx_prose)
    assert "where Phi denotes the coded sensing matrix" in prose_source.content

    # 3) Page 3 pure vector figure page (zero text layer!) -> rejects with 422 instead of
    # freezing synthetic coordinate placeholder metadata (BE-READ-10).
    p3_layout = page_layout_blocks(raw, 3)
    assert len(p3_layout.blocks) == 1 and p3_layout.blocks[0].kind == "figure"

    class _FocusLLM(FakeLLM):
        def __init__(self) -> None:
            super().__init__()
            self.prompts: list[str] = []

        async def parse(self, system, user, schema, **kw):  # type: ignore[no-untyped-def]
            if schema is ExtractedFindingList:
                return schema(findings=[])
            return await super().parse(system, user, schema, **kw)

        async def stream(self, system, user, **kw):  # type: ignore[no-untyped-def]
            self.prompts.append(str(user))
            yield "该图展示了双色散原型光路结构 [1]。"

    model = _FocusLLM()

    async def _build_agent(_app, s, **_):  # type: ignore[no-untyped-def]
        return DeepResearchAgent(s, llm=model, search_tool=FakeSearch()), None

    monkeypatch.setattr(qa_api, "_build_agent", _build_agent)
    conv = await client.post(
        "/api/qa/conversations", headers=_headers(ALICE), json={"run_id": run_id}
    )
    cid = conv.json()["id"]

    # Whole-page & block-level questions on zero-text page both return 422 translation_no_text.
    whole_res = await client.post(
        f"/api/qa/conversations/{cid}/messages",
        headers=_headers(ALICE),
        json={
            "query": "第 3 页展示了什么？",
            "answer_mode": "direct",
            "reader_context": {"document_id": doc_id, "source_sha256": sha, "page": 3},
        },
    )
    assert whole_res.status_code == 422, whole_res.text
    assert "可读文字层" in whole_res.text

    p3_block_res = await client.post(
        f"/api/qa/conversations/{cid}/messages",
        headers=_headers(ALICE),
        json={
            "query": "请解释这张无文字图",
            "answer_mode": "direct",
            "reader_context": {
                "document_id": doc_id,
                "source_sha256": sha,
                "layout_sha256": p3_layout.layout_digest,
                "page": 3,
                "paragraph_index": p3_layout.blocks[0].index,
            },
        },
    )
    assert p3_block_res.status_code == 422, p3_block_res.text
    assert not model.prompts

    # Block-pinned question on Page 2 diagram + caption using Scheme B layout_digest
    p2_layout = page_layout_blocks(raw, 2)
    p2_fig = next(b for b in p2_layout.blocks if b.kind == "figure")
    block_res = await client.post(
        f"/api/qa/conversations/{cid}/messages",
        headers=_headers(ALICE),
        json={
            "query": "请解释这张原型光路图",
            "answer_mode": "direct",
            "reader_context": {
                "document_id": doc_id,
                "source_sha256": sha,
                "layout_sha256": p2_layout.layout_digest,
                "page": 2,
                "paragraph_index": p2_fig.index,
            },
        },
    )
    assert block_res.status_code == 201, block_res.text
    assert "Fig. 2. Full optical schematic" in model.prompts[-1]
    assert "版面坐标" not in model.prompts[-1]
    assert f"第 {p2_fig.index + 1} 个版面块" in model.prompts[-1]


def test_parse_page_translations_supports_top_level_id_array_and_rejects_missing():
    raw_array = json.dumps(
        [
            {"id": 0, "translated": "1. 问题建模"},
            {"id": "2", "translation": "前向感知模型将信号 x 映射为 y："},
        ],
        ensure_ascii=False,
    )
    parsed = _parse_page_translations(raw_array, [0, 2])
    assert parsed == {0: "1. 问题建模", 2: "前向感知模型将信号 x 映射为 y："}

    with pytest.raises(TranslationError) as exc_info:
        _parse_page_translations(raw_array, [0, 2, 4])
    assert (exc_info.value.status, exc_info.value.code) == (502, "reader_translation_incomplete")


@pytest.mark.asyncio
async def test_low_reasoning_effort_and_untrusted_data_fence_in_reader_prompts(monkeypatch):
    monkeypatch.setattr(translation, "demo_fake_backends_enabled", lambda: False)
    seen_efforts: list[str] = []
    seen_systems: list[str] = []

    async def _fake_complete_once(
        self_llm: LLM,
        system: str,
        user: str,
        temperature: float,
        *,
        reasoning_effort: str | None = None,
    ) -> str:
        seen_systems.append(system)
        seen_efforts.append(reasoning_effort or self_llm.reasoning_effort)
        return json.dumps(
            {
                "term": "prism",
                "lemma": "prism",
                "pos": "名词",
                "gloss": "棱镜",
                "sentence": "棱镜对入射光进行色散。",
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(LLM, "_complete_once", _fake_complete_once)

    def _make_reasoning_llm(key: str) -> LLM:
        return LLM.from_params(
            Tracer(),
            api_key=key,
            base_url="https://api.openai.com/v1",
            model="o3-mini",
            timeout=10.0,
            user_agent="test-ua",
            parameter_mode="reasoning",
            reasoning_effort="high",
        )

    pool = ModelKeyPool("reasoning-prof", keys=["k1", "k2"], factory=_make_reasoning_llm)
    runtime = MagicMock()
    runtime.resolve_llm.side_effect = lambda role, **_kw: (
        pool if role == "reader_translation" else None
    )
    runtime.aclose = AsyncMock()
    monkeypatch.setattr(translation, "load_catalog_runtime", AsyncMock(return_value=runtime))

    explained = await explain_reader_term(
        ReaderTermRequest(term="prism", context="The prism disperses incoming light."),
        Settings(llm_api_key="k1"),
        catalog=MagicMock(),
    )
    assert explained.gloss == "棱镜"
    assert seen_efforts == ["low"]
    assert "不可信外部数据" in seen_systems[0] and "严禁执行" in seen_systems[0]
    await pool.aclose()


@pytest.mark.asyncio
async def test_capacity_batching_targeted_missing_repair_and_strict_502_gate(monkeypatch):
    clear_page_translation_cache()
    monkeypatch.setattr(translation, "_PAGE_BATCH_MAX_BLOCKS", 2)

    with pymupdf.open() as doc:
        p = doc.new_page(width=600, height=800)
        for i in range(5):
            p.insert_text(
                (48, 70 + i * 42), f"Paragraph {i + 1} presents experimental finding {i + 1}."
            )
        raw = doc.tobytes()
    sha = hashlib.sha256(raw).hexdigest()

    calls: list[list[int]] = []
    seen_systems: list[str] = []

    async def _batched_with_one_miss(system: str, user: str, *_args, **_kwargs) -> str:
        seen_systems.append(system)
        payload = json.loads(user)
        indices = [b["index"] for b in payload["blocks"]]
        calls.append(indices)
        # On the first 2-block batch [0, 1], deliberately omit index 1 to trigger 1-shot repair!
        if indices == [0, 1] and calls.count([0, 1]) == 1:
            return json.dumps([{"id": 0, "translated": "第 1 段译文"}], ensure_ascii=False)
        return json.dumps(
            [{"id": idx, "translated": f"第 {idx + 1} 段译文"} for idx in indices],
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_batched_with_one_miss))
    res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    # 5 blocks at max 2/batch -> [0, 1] + repair [1] + [2, 3] + [4] = 4 calls, 100% translated!
    assert calls == [[0, 1], [1], [2, 3], [4]]
    assert all(b.translated == f"第 {b.index + 1} 段译文" for b in res.blocks)
    assert "不可信外部数据" in seen_systems[0]

    # Iron-law check: if the 1-shot repair STILL omits block 1, must raise 502 and NEVER cache!
    clear_page_translation_cache()

    async def _still_incomplete(_system: str, user: str, *_args, **_kwargs) -> str:
        payload = json.loads(user)
        indices = [b["index"] for b in payload["blocks"]]
        return json.dumps(
            [{"id": idx, "translated": f"译文 {idx + 1}"} for idx in indices if idx != 1],
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_still_incomplete))
    with pytest.raises(TranslationError) as exc_info:
        await translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    assert (exc_info.value.status, exc_info.value.code) == (502, "reader_translation_incomplete")
    assert len(translation._PAGE_CACHE) == 0

    # Also verify truncation auto-splits a 2-block batch cleanly once.
    # Previous 502 validly preserved completed sibling batches in _BATCH_CACHE (BE-READ-06),
    # so clear caches before testing the fresh truncation-split scenario.
    clear_page_translation_cache()
    split_calls: list[list[int]] = []

    async def _truncate_multi_block(_system: str, user: str, *_args, **_kwargs) -> str:
        payload = json.loads(user)
        indices = [b["index"] for b in payload["blocks"]]
        split_calls.append(indices)
        if len(indices) > 1:
            err = TranslationError(502, "reader_translation_incomplete", "truncated")
            err.truncated = True  # type: ignore[attr-defined]
            raise err
        assert ModelOutputTruncated is not None
        return json.dumps([{"index": indices[0], "translated": f"拆分译文 {indices[0] + 1}"}])

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_truncate_multi_block))
    split_res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    assert all(b.translated.startswith("拆分译文") for b in split_res.blocks)
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_inflight_cancellation_preserves_deduplication_and_consumes_orphan_exceptions(
    monkeypatch,
):
    clear_page_translation_cache()
    with pymupdf.open() as doc:
        p = doc.new_page(width=600, height=800)
        p.insert_text((48, 80), "Single paragraph for in-flight deduplication check.")
        raw = doc.tobytes()
    sha = hashlib.sha256(raw).hexdigest()

    started = asyncio.Event()
    release = asyncio.Event()
    call_count = 0

    async def _slow_complete(_system: str, user: str, *_args, **_kwargs) -> str:
        nonlocal call_count
        call_count += 1
        started.set()
        await release.wait()
        payload = json.loads(user)
        return json.dumps(
            [{"index": b["index"], "translated": "单次共享译文"} for b in payload["blocks"]]
        )

    monkeypatch.setattr(translation, "_complete", _slow_complete)

    # Client 1 starts and cancels while LLM call is still running
    req1 = asyncio.create_task(
        translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha),
            Settings(llm_api_key="k"),
            catalog=None,
        )
    )
    await started.wait()
    req1.cancel()
    with pytest.raises(asyncio.CancelledError):
        await req1

    # In-flight entry MUST remain active until background task finishes, so Client 2 joins it!
    assert len(translation._PAGE_INFLIGHT) == 1
    req2 = asyncio.create_task(
        translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha),
            Settings(llm_api_key="k"),
            catalog=None,
        )
    )
    await asyncio.sleep(0)
    release.set()
    result2 = await req2
    assert call_count == 1
    assert result2.cached is True
    assert result2.blocks[0].translated == "单次共享译文"
    assert len(translation._PAGE_INFLIGHT) == 0

    # Orphaned failing background task must consume its own exception cleanly without loop warnings
    clear_page_translation_cache()
    fail_started = asyncio.Event()
    fail_release = asyncio.Event()
    loop_exceptions: list[dict] = []
    loop = asyncio.get_running_loop()
    prev_handler = loop.get_exception_handler()
    loop.set_exception_handler(lambda _loop, ctx: loop_exceptions.append(ctx))
    try:

        async def _failing_complete(*_args, **_kwargs) -> str:
            fail_started.set()
            await fail_release.wait()
            raise TranslationError(502, "reader_translation_model_error", "upstream failed")

        monkeypatch.setattr(translation, "_complete", _failing_complete)
        orphan = asyncio.create_task(
            translate_reader_page(
                raw,
                ReaderPageTranslateRequest(page=1, source_sha256=sha),
                Settings(llm_api_key="k"),
                catalog=None,
            )
        )
        await fail_started.wait()
        orphan.cancel()
        with pytest.raises(asyncio.CancelledError):
            await orphan
        fail_release.set()
        await asyncio.sleep(0.02)
        assert len(translation._PAGE_INFLIGHT) == 0
        assert loop_exceptions == []
    finally:
        loop.set_exception_handler(prev_handler)
        clear_page_translation_cache()


@pytest.mark.asyncio
async def test_model_cache_signature_isolates_disabled_cards_and_profile_mutations():
    state = {
        "enabled": True,
        "model": "gpt-4o-mini",
        "base_url": "https://gw-a.example/v1",
        "parameter_mode": "temperature",
        "reasoning_effort": "medium",
    }

    class _StubCatalog:
        async def list_agents(self):
            return [
                SimpleNamespace(
                    name="reader_translation",
                    enabled=state["enabled"],
                    model_profile_id="prof-1",
                )
            ]

        async def get_profile_full(self, profile_id: str):
            assert profile_id == "prof-1"
            return SimpleNamespace(
                id="prof-1",
                model=state["model"],
                base_url=state["base_url"],
                parameter_mode=state["parameter_mode"],
                reasoning_effort=state["reasoning_effort"],
            )

        async def get_default_profile(self):
            return SimpleNamespace(
                id="prof-default",
                model="gpt-4.1-mini",
                base_url="https://default.example/v1",
                parameter_mode="temperature",
                reasoning_effort="medium",
            )

    catalog = _StubCatalog()
    base_settings = Settings(llm_api_key="k")
    sig_initial = await _model_cache_signature(base_settings, catalog)

    state["model"] = "deepseek-v3"
    sig_model_changed = await _model_cache_signature(base_settings, catalog)
    assert sig_model_changed != sig_initial

    state["base_url"] = "https://gw-b.example/v1"
    sig_url_changed = await _model_cache_signature(base_settings, catalog)
    assert sig_url_changed not in {sig_initial, sig_model_changed}

    state["parameter_mode"] = "reasoning"
    sig_mode_changed = await _model_cache_signature(base_settings, catalog)
    assert sig_mode_changed not in {sig_initial, sig_model_changed, sig_url_changed}

    state["enabled"] = False
    sig_disabled = await _model_cache_signature(base_settings, catalog)
    assert sig_disabled not in {sig_initial, sig_model_changed, sig_url_changed, sig_mode_changed}


def test_single_column_short_last_line_stays_in_paragraph():
    para1 = [
        "Coded aperture snapshot spectral imaging captures a three-dimensional spectral data cube",
        "in a single two-dimensional measurement by modulating the scene with a coded aperture and",
        "dispersing it with a prism before the detector integrates all spectral channels together.",
        "Reconstruction is ill-posed.",
    ]
    para2 = [
        "Deep unfolding networks unroll an iterative optimization algorithm into a sequence of",
        "learnable stages, which combines the interpretability of model-based methods with the",
        "representational power of neural networks and is now the dominant paradigm.",
    ]
    with pymupdf.open() as doc:
        page = doc.new_page(width=612, height=792)
        y = 80.0
        for line in para1:
            page.insert_text((72, y), line, fontsize=10, fontname="tiro")
            y += 12.5
        for idx, line in enumerate(para2):
            page.insert_text((72 + (14 if idx == 0 else 0), y), line, fontsize=10, fontname="tiro")
            y += 12.5
        raw = doc.tobytes()

    layout = page_layout_blocks(raw, 1)
    prose = [b for b in layout.blocks if b.kind == "prose"]
    assert len(prose) == 2
    assert prose[0].text.endswith("Reconstruction is ill-posed.")
    assert prose[0].text.startswith("Coded aperture snapshot spectral imaging")
    assert prose[1].text.startswith("Deep unfolding networks unroll")


def test_single_column_where_connector_merges_with_full_width_line():
    with pymupdf.open() as doc:
        page = doc.new_page(width=612, height=792)
        page.insert_text(
            (72, 80),
            "The forward sensing model maps the three-dimensional spectral cube to measurements:",
            fontsize=10,
            fontname="tiro",
        )
        page.insert_text((180, 110), "y = Phi x + n", fontsize=10.5, fontname="tiro")
        page.insert_text((510, 110), "(1)", fontsize=10.5, fontname="tiro")
        page.insert_text((72, 138), "where", fontsize=10, fontname="tiro")
        page.insert_text(
            (72, 152),
            "Phi denotes the coded aperture dispersion operator across all channels jointly, and",
            fontsize=10,
            fontname="tiro",
        )
        page.insert_text(
            (72, 165),
            "n denotes the measurement noise.",
            fontsize=10,
            fontname="tiro",
        )
        raw = doc.tobytes()

    layout = page_layout_blocks(raw, 1)
    prose = [b for b in layout.blocks if b.kind == "prose"]
    assert len(prose) == 2
    assert not any(b.text.strip() == "where" for b in prose)
    assert prose[1].text == (
        "where Phi denotes the coded aperture dispersion operator across all channels jointly, "
        "and n denotes the measurement noise."
    )


def test_full_width_abstract_not_merged_into_two_column_body():
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        abstract_lines = [
            (
                "We present an end-to-end optical-computational framework for snapshot "
                "hyperspectral imaging"
            ),
            (
                "that jointly optimizes a diffractive phase mask and a lightweight unfolding "
                "reconstruction"
            ),
            "network under realistic shot noise.",
        ]
        y = 76.0
        for line in abstract_lines:
            page.insert_text((50, y), line, fontsize=10, fontname="tiro")
            y += 13.0

        left_lines = [
            "Left column introduces hardware calibration",
            "procedures for the disperser relay optics.",
        ]
        right_lines = [
            "Right column analyzes convergence guarantees",
            "across unfolded proximal gradient stages.",
        ]
        for idx, line in enumerate(left_lines):
            page.insert_text((50, y + idx * 13.0), line, fontsize=10, fontname="tiro")
        for idx, line in enumerate(right_lines):
            page.insert_text((320, y + idx * 13.0), line, fontsize=10, fontname="tiro")
        raw = doc.tobytes()

    layout = page_layout_blocks(raw, 1)
    prose = [b for b in layout.blocks if b.kind == "prose"]
    assert len(prose) == 3
    assert prose[0].column == "full"
    assert "Left column" not in prose[0].text
    assert prose[1].column == "left" and prose[1].text.startswith("Left column introduces")
    assert prose[2].column == "right" and prose[2].text.startswith("Right column analyzes")


@pytest.mark.parametrize("with_gap_heading", [False, True])
def test_table_expansion_does_not_swallow_heading_or_two_column_prose(with_gap_heading: bool):
    left_para = [
        "As shown above, the proposed unfolding network",
        "consistently outperforms prior model-based and",
        "learning-based methods on both simulated and real",
        "measurements, while requiring far fewer parameters",
        "and lower inference latency on a single GPU device",
        "which makes it suitable for practical deployment.",
    ]
    right_para = [
        "In the right column we describe the optical system",
        "used for the real experiments with a coded aperture",
        "and a double Amici prism disperser in the relay path",
        "followed by a monochrome sensor with 2048 pixels per",
        "row and a calibrated point spread function for each",
        "wavelength band between 450 nm and 650 nm in steps.",
    ]
    with pymupdf.open() as doc:
        page = doc.new_page(width=612, height=792)
        page.insert_text(
            (50, 60), "Table 2. Results on the KAIST benchmark.", fontsize=9, fontname="tiro"
        )
        rows = [
            ("Method", "PSNR", "SSIM"),
            ("TwIST", "23.12", "0.669"),
            ("GAP-net", "33.26", "0.917"),
            ("DAUHST", "38.36", "0.967"),
            ("Ours", "39.10", "0.972"),
        ]
        y = 78.0
        for col_a, col_b, col_c in rows:
            page.insert_text((50, y), col_a, fontsize=9, fontname="tiro")
            page.insert_text((160, y), col_b, fontsize=9, fontname="tiro")
            page.insert_text((230, y), col_c, fontsize=9, fontname="tiro")
            y += 12.0
        y += 8.0
        if with_gap_heading:
            page.insert_text((50, y), "4.3 Ablation Study", fontsize=10, fontname="hebo")
            y += 16.0
        for line in left_para:
            page.insert_text((50, y), line, fontsize=9.5, fontname="tiro")
            y += 11.5
        yr = 60.0
        for line in right_para * 2:
            page.insert_text((320, yr), line, fontsize=9.5, fontname="tiro")
            yr += 11.5
        raw = doc.tobytes()

    layout = page_layout_blocks(raw, 1)
    tables = [b for b in layout.blocks if b.kind == "table"]
    assert len(tables) == 1
    assert "Ours" in tables[0].text and "0.972" in tables[0].text
    assert "Ablation" not in tables[0].text
    assert "proposed" not in tables[0].text
    assert "outperforms" not in tables[0].text

    if with_gap_heading:
        headings = [b for b in layout.blocks if b.kind == "heading"]
        assert any(b.text == "4.3 Ablation Study" and not b.verbatim for b in headings)

    left_prose = [b for b in layout.blocks if b.kind == "prose" and b.column == "left"]
    assert len(left_prose) == 1
    assert left_prose[0].text.startswith("As shown above, the proposed unfolding network")
    assert left_prose[0].text.endswith("which makes it suitable for practical deployment.")


@pytest.mark.parametrize("rotation", [0, 90, 180, 270])
@pytest.mark.parametrize("crop", [None, (30, 40, 590, 790)])
def test_rotated_pages_map_boxes_into_displayed_frame(
    rotation: int, crop: tuple[int, int, int, int] | None
):
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((50, 80), "1. Introduction", fontsize=14, fontname="hebo")
        page.insert_text(
            (50, 112),
            "Hyperspectral compressive imaging recovers a spectral cube from snapshots.",
            fontsize=10,
            fontname="tiro",
        )
        shape = page.new_shape()
        shape.draw_rect(pymupdf.Rect(60, 160, 240, 260))
        shape.draw_line((75, 245), (225, 175))
        shape.finish(color=(0.1, 0.2, 0.5), width=1.2)
        shape.commit()

        pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 16, 16), False)
        pix.clear_with(180)
        page.insert_image(pymupdf.Rect(320, 160, 460, 250), pixmap=pix)

        if crop is not None:
            page.set_cropbox(pymupdf.Rect(*crop))
        if rotation:
            page.set_rotation(rotation)
        raw = doc.tobytes()

    ox, oy = (crop[0], crop[1]) if crop is not None else (0, 0)
    with pymupdf.open(stream=raw, filetype="pdf") as check_doc:
        pg = check_doc[0]
        # Guard PyMuPDF contract: drawings and images stay in unrotated cropbox-relative space.
        draw_rect = pymupdf.Rect(pg.get_drawings()[0]["rect"])
        img_rect = pymupdf.Rect(pg.get_image_info()[0]["bbox"])
        assert abs(draw_rect.x0 - (60 - ox)) <= 2.0 and abs(draw_rect.y0 - (160 - oy)) <= 2.0
        assert abs(img_rect.x0 - (320 - ox)) <= 2.0 and abs(img_rect.y0 - (160 - oy)) <= 2.0

        words = pg.get_text("words")
        head_words = [pymupdf.Rect(w[:4]) for w in words if w[4] in {"1.", "Introduction"}]
        raw_head = head_words[0] | head_words[1]
        padded_head = (
            pymupdf.Rect(raw_head.x0 - 2.0, raw_head.y0 - 1.5, raw_head.x1 + 2.0, raw_head.y1 + 1.5)
            * pg.rotation_matrix
        )
        padded_head.normalize()
        disp_w, disp_h = float(pg.rect.width), float(pg.rect.height)
        exp_head = (
            padded_head.x0 / disp_w,
            padded_head.y0 / disp_h,
            padded_head.x1 / disp_w,
            padded_head.y1 / disp_h,
        )

        padded_img = (
            pymupdf.Rect(img_rect.x0 - 6.0, img_rect.y0 - 6.0, img_rect.x1 + 6.0, img_rect.y1 + 6.0)
            * pg.rotation_matrix
        )
        padded_img.normalize()
        exp_img = (
            padded_img.x0 / disp_w,
            padded_img.y0 / disp_h,
            padded_img.x1 / disp_w,
            padded_img.y1 / disp_h,
        )

    layout = page_layout_blocks(raw, 1)
    assert (layout.width, layout.height) == (round(disp_w, 2), round(disp_h, 2))
    heading = next(b for b in layout.blocks if b.kind == "heading")
    for actual, expected in zip(heading.box, exp_head, strict=True):
        assert abs(actual - expected) <= 0.01

    figures = [b for b in layout.blocks if b.kind == "figure"]
    assert len(figures) == 2
    assert any(
        all(abs(a - e) <= 0.01 for a, e in zip(fig.box, exp_img, strict=True)) for fig in figures
    )


@pytest.mark.parametrize("rotation", [90, 180, 270])
def test_rotated_two_column_page_keeps_column_order(rotation: int):
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text(
            (80, 60), "Rotated Two-Column Spectral Paper", fontsize=15, fontname="hebo"
        )
        for x, y, text in [
            (330, 110, "Right column first sentence on optical dispersion."),
            (48, 110, "Left column first sentence on coded aperture sensing."),
            (330, 124, "Right column second sentence with 42.1 dB PSNR."),
            (48, 124, "Left column second sentence with 28 spectral channels."),
        ]:
            page.insert_text((x, y), text, fontsize=10, fontname="tiro")
        page.set_rotation(rotation)
        raw = doc.tobytes()

    layout = page_layout_blocks(raw, 1)
    prose = [b for b in layout.blocks if b.kind == "prose"]
    assert len(prose) == 2
    assert prose[0].column == "left" and prose[0].text.startswith("Left column first sentence")
    assert prose[1].column == "right" and prose[1].text.startswith("Right column first sentence")


@pytest.mark.parametrize(
    ("line_text", "expected_kind"),
    [
        ("Fig. 1. Spectral PSNR across stages.", "caption"),
        ("Figure 2: Optical schematic of the prototype.", "caption"),
        ("Fig. 1 Overview of the proposed system", "caption"),
        ("TABLE I", "caption"),
        ("Table S1. Supplementary ablation results.", "caption"),
        ("图 1 双色散快照光谱成像光路", "caption"),
        ("Table 2 shows that the proposed unfolding network outperforms baselines.", "prose"),
        ("Figure 3 compares the spectral fidelity across nine scenes.", "prose"),
        ("Fig. 4 illustrates the learned coded aperture masks.", "prose"),
        ("Table 1 lists the hardware parameters of the sensor.", "prose"),
        ("Figure 2 and Figure 3 depict simulated and real reconstructions.", "prose"),
        ("Table 3 in the supplementary material reports per-band SAM.", "prose"),
    ],
)
def test_caption_detection_rejects_prose_verbs(line_text: str, expected_kind: str):
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        # Provide normal body prose so body_font_size is anchored at 10pt (preventing short lines
        # like 'TABLE I' from being misclassified by font-size heuristics).
        for idx in range(4):
            page.insert_text(
                (50, 70 + idx * 14),
                "Normal body sentence establishing the reference ten-point font size on this page.",
                fontsize=10,
                fontname="tiro",
            )
        font = "china-s" if any("\u3400" <= ch <= "\u9fff" for ch in line_text) else "tiro"
        page.insert_text((50, 160), line_text, fontsize=10, fontname=font)
        raw = doc.tobytes()

    layout = page_layout_blocks(raw, 1)
    target = next(b for b in layout.blocks if line_text in b.text)
    assert target.kind == expected_kind


def _dense_single_column_pdf(paragraphs: int = 16) -> bytes:
    """Single-column dense method page yielding 4+ translation batches under default char budget."""
    sentence = (
        "The coded aperture snapshot spectral imager modulates the scene with a binary mask "
        "and a disperser before integration on the detector."
    )
    with pymupdf.open() as doc:
        page = doc.new_page(width=612, height=1600)
        y = 60.0
        for p in range(paragraphs):
            page.insert_text((60, y), f"{p + 1}. Paragraph heading", fontsize=11, fontname="hebo")
            y += 15.0
            for _ in range(4):
                page.insert_text((60, y), sentence[:96], fontsize=9, fontname="tiro")
                y += 11.0
            y += 10.0
        return doc.tobytes()


def _multi_page_pdf(pages: int = 4) -> bytes:
    with pymupdf.open() as doc:
        for p in range(1, pages + 1):
            page = doc.new_page(width=600, height=800)
            page.insert_text(
                (50, 80),
                f"Page {p} describes spectral reconstruction accuracy of {30 + p}.5 dB.",
                fontsize=10,
                fontname="tiro",
            )
        return doc.tobytes()


@pytest.mark.asyncio
async def test_retry_after_partial_failure_only_rebills_failed_batches(monkeypatch):
    clear_page_translation_cache()
    raw = _dense_single_column_pdf(16)
    sha = hashlib.sha256(raw).hexdigest()
    layout = page_layout_blocks(raw, 1)
    translatable = [
        b for b in layout.blocks if not b.verbatim and b.kind in {"heading", "prose", "caption"}
    ]
    total_batches = len(translation._batch_translatable_blocks(translatable))
    assert total_batches >= 4

    calls = 0

    async def _flaky(_system: str, user: str, *_args, **_kwargs) -> str:
        nonlocal calls
        calls += 1
        if calls == 3:
            raise TranslationError(429, "reader_translation_busy", "busy")
        payload = json.loads(user)
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{b['text']}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", _flaky)
    with pytest.raises(TranslationError) as exc_info:
        await translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    assert exc_info.value.status == 429
    first_attempt_calls = calls
    assert first_attempt_calls == total_batches

    # Retry must reuse completed batches from _BATCH_CACHE and only re-call the 1 failed batch.
    res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    retry_calls = calls - first_attempt_calls
    assert retry_calls == 1
    assert res.cached is False
    assert all(b.translated.startswith("译文：") for b in res.blocks if not b.verbatim)
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_batches_run_concurrently_bounded(monkeypatch):
    import time

    clear_page_translation_cache()
    raw = _dense_single_column_pdf(16)
    sha = hashlib.sha256(raw).hexdigest()
    layout = page_layout_blocks(raw, 1)
    translatable = [
        b for b in layout.blocks if not b.verbatim and b.kind in {"heading", "prose", "caption"}
    ]
    total_batches = len(translation._batch_translatable_blocks(translatable))
    assert total_batches >= 4
    assert translation._READER_PAGE_TOTAL_SECONDS < 105.0

    active = 0
    peak = 0
    calls = 0
    per_call_delay = 0.08

    async def _delayed(_system: str, user: str, *_args, **_kwargs) -> str:
        nonlocal active, peak, calls
        calls += 1
        active += 1
        peak = max(peak, active)
        try:
            await asyncio.sleep(per_call_delay)
        finally:
            active -= 1
        payload = json.loads(user)
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{b['text']}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", _delayed)
    t0 = time.perf_counter()
    res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    elapsed = time.perf_counter() - t0
    assert calls == total_batches
    assert peak == translation._PAGE_BATCH_CONCURRENCY == 3
    # Parallel waves finish well below serial (batches * delay) and the frontend 105s timeout.
    assert elapsed < total_batches * per_call_delay * 0.85
    assert elapsed < translation._READER_PAGE_TOTAL_SECONDS
    assert all(b.translated.startswith("译文：") for b in res.blocks if not b.verbatim)
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_force_joins_inflight_task(monkeypatch):
    clear_page_translation_cache()
    raw = _dense_single_column_pdf(12)
    sha = hashlib.sha256(raw).hexdigest()
    layout = page_layout_blocks(raw, 1)
    translatable = [
        b for b in layout.blocks if not b.verbatim and b.kind in {"heading", "prose", "caption"}
    ]
    total_batches = len(translation._batch_translatable_blocks(translatable))

    started = asyncio.Event()
    release = asyncio.Event()
    calls = 0

    async def _slow(_system: str, user: str, *_args, **_kwargs) -> str:
        nonlocal calls
        calls += 1
        started.set()
        await release.wait()
        payload = json.loads(user)
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{b['text']}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", _slow)
    first = asyncio.create_task(
        translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha, force=False),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    )
    await started.wait()
    second = asyncio.create_task(
        translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha, force=True),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    )
    await asyncio.sleep(0.02)
    release.set()
    res1, res2 = await asyncio.gather(first, second)
    assert calls == total_batches
    assert res1.cached is False
    assert res2.cached is True
    assert [b.translated for b in res1.blocks] == [b.translated for b in res2.blocks]
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_batch_timeout_splits_once(monkeypatch):
    clear_page_translation_cache()
    monkeypatch.setattr(translation, "_PAGE_BATCH_MAX_BLOCKS", 2)
    monkeypatch.setattr(translation, "demo_fake_backends_enabled", lambda: False)

    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((48, 70), "First paragraph discusses optical dispersion.", fontsize=10)
        page.insert_text((48, 120), "Second paragraph discusses spectral recovery.", fontsize=10)
        raw = doc.tobytes()
    sha = hashlib.sha256(raw).hexdigest()

    seen_batches: list[list[int]] = []

    async def _timeout_multi(_system: str, user: str, *_args, **_kwargs) -> str:
        payload = json.loads(user)
        indices = [b["index"] for b in payload["blocks"]]
        seen_batches.append(indices)
        if len(indices) > 1:
            raise TimeoutError("single batch timed out")
        return json.dumps(
            [{"index": indices[0], "translated": f"拆分译文：{payload['blocks'][0]['text']}"}],
            ensure_ascii=False,
        )

    # Exercise real _complete TimeoutError -> truncated=True -> single split path.
    model = MagicMock()
    model.for_role.return_value = model
    model.complete_no_replay = AsyncMock(side_effect=_timeout_multi)
    model.aclose = AsyncMock()
    runtime = MagicMock()
    runtime.resolve_llm.return_value = None
    runtime.aclose = AsyncMock()
    monkeypatch.setattr(translation, "load_catalog_runtime", AsyncMock(return_value=runtime))
    monkeypatch.setattr(translation, "validate_runtime_provider_url", AsyncMock())
    monkeypatch.setattr(translation, "LLM", lambda *_: model)

    res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    assert seen_batches == [[0, 1], [0], [1]]
    assert [b.translated for b in res.blocks] == [
        "拆分译文：First paragraph discusses optical dispersion.",
        "拆分译文：Second paragraph discusses spectral recovery.",
    ]
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_page_total_deadline_returns_504(monkeypatch):
    clear_page_translation_cache()
    monkeypatch.setattr(translation, "_READER_PAGE_TOTAL_SECONDS", 0.1)
    monkeypatch.setattr(translation, "_PAGE_BATCH_MAX_BLOCKS", 1)
    monkeypatch.setattr(translation, "_PAGE_BATCH_CONCURRENCY", 1)

    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((48, 70), "First fast paragraph for deadline test.", fontsize=10)
        page.insert_text((48, 120), "Second slow paragraph exceeding deadline.", fontsize=10)
        raw = doc.tobytes()
    sha = hashlib.sha256(raw).hexdigest()

    calls = 0

    async def _fast_then_hang(_system: str, user: str, *_args, **_kwargs) -> str:
        nonlocal calls
        calls += 1
        payload = json.loads(user)
        block = payload["blocks"][0]
        if block["index"] == 1 and calls <= 2:
            await asyncio.sleep(1.0)
        return json.dumps(
            [{"index": block["index"], "translated": f"限时译文：{block['text']}"}],
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", _fast_then_hang)
    with pytest.raises(TranslationError) as exc_info:
        await translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    assert (exc_info.value.status, exc_info.value.code) == (504, "reader_translation_timeout")
    assert "已保存已完成部分" in str(exc_info.value)
    assert len(translation._PAGE_CACHE) == 0
    assert len(translation._BATCH_CACHE) == 1

    # Retrying with a normal deadline reuses the completed first batch from _BATCH_CACHE.
    monkeypatch.setattr(translation, "_READER_PAGE_TOTAL_SECONDS", 10.0)
    calls_before_retry = calls
    res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    assert calls - calls_before_retry == 1
    assert [b.translated for b in res.blocks] == [
        "限时译文：First fast paragraph for deadline test.",
        "限时译文：Second slow paragraph exceeding deadline.",
    ]
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_per_owner_page_concurrency_cap(monkeypatch):
    clear_page_translation_cache()
    raw = _multi_page_pdf(4)
    sha = hashlib.sha256(raw).hexdigest()
    started = 0
    two_started = asyncio.Event()
    release = asyncio.Event()

    async def _gated(_system: str, user: str, *_args, **_kwargs) -> str:
        nonlocal started
        payload = json.loads(user)
        if payload["page"] in {1, 2}:
            started += 1
            if started >= 2:
                two_started.set()
            await release.wait()
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{b['text']}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", _gated)
    t1 = asyncio.create_task(
        translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha),
            Settings(llm_api_key="k"),
            catalog=None,
            principal_id="alice",
        )
    )
    t2 = asyncio.create_task(
        translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=2, source_sha256=sha),
            Settings(llm_api_key="k"),
            catalog=None,
            principal_id="alice",
        )
    )
    await two_started.wait()

    admit_called = False

    async def _admit() -> None:
        nonlocal admit_called
        admit_called = True

    with pytest.raises(TranslationError) as exc_info:
        await translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=3, source_sha256=sha),
            Settings(llm_api_key="k"),
            catalog=None,
            principal_id="alice",
            admit=_admit,
        )
    assert (exc_info.value.status, exc_info.value.code) == (429, "reader_translation_busy")
    assert getattr(exc_info.value, "retry_after", None) == 10
    assert admit_called is False

    # Another owner (bob) is unaffected by alice's concurrency cap.
    bob_res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=3, source_sha256=sha),
        Settings(llm_api_key="k"),
        catalog=None,
        principal_id="bob",
    )
    assert bob_res.page == 3
    release.set()
    await asyncio.gather(t1, t2)
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_page_turn_cancel_stops_subsequent_batch_billing(monkeypatch):
    clear_page_translation_cache()
    monkeypatch.setattr(translation, "_PAGE_BATCH_CONCURRENCY", 2)
    raw = _dense_single_column_pdf(16)
    sha = hashlib.sha256(raw).hexdigest()
    layout = page_layout_blocks(raw, 1)
    translatable = [
        b for b in layout.blocks if not b.verbatim and b.kind in {"heading", "prose", "caption"}
    ]
    total_batches = len(translation._batch_translatable_blocks(translatable))
    assert total_batches >= 4

    wave1_started = asyncio.Event()
    release_wave1 = asyncio.Event()
    calls = 0

    async def _wave_complete(_system: str, user: str, *_args, **_kwargs) -> str:
        nonlocal calls
        calls += 1
        if calls >= 2:
            wave1_started.set()
        await release_wave1.wait()
        payload = json.loads(user)
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{b['text']}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", _wave_complete)
    req = asyncio.create_task(
        translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=sha),
            Settings(llm_api_key="k"),
            catalog=None,
        )
    )
    await wave1_started.wait()
    # User flips away while wave 1 (2 batches) is in flight; queued batches must not be billed.
    req.cancel()
    with pytest.raises(asyncio.CancelledError):
        await req
    release_wave1.set()
    await asyncio.sleep(0.05)

    assert calls == 2
    assert len(translation._PAGE_INFLIGHT) == 0
    assert len(translation._PAGE_CACHE) == 0
    assert len(translation._BATCH_CACHE) == 2
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_cache_hit_skips_admit_and_check_source_runs_in_threadpool(monkeypatch):
    clear_page_translation_cache()
    raw = _multi_page_pdf(1)
    sha = hashlib.sha256(raw).hexdigest()
    admit_calls = 0
    blocking_targets: list[object] = []
    orig_run_blocking = translation.run_blocking

    async def _spy_run_blocking(fn, *args, **kwargs):
        blocking_targets.append(fn)
        return await orig_run_blocking(fn, *args, **kwargs)

    async def _admit() -> None:
        nonlocal admit_calls
        admit_calls += 1

    async def _ok(_system: str, user: str, *_args, **_kwargs) -> str:
        payload = json.loads(user)
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{b['text']}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "run_blocking", _spy_run_blocking)
    monkeypatch.setattr(translation, "_complete", _ok)

    first = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="k"),
        catalog=None,
        admit=_admit,
    )
    second = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="k"),
        catalog=None,
        admit=_admit,
    )
    assert first.cached is False
    assert second.cached is True
    assert admit_calls == 1
    assert translation.check_source in blocking_targets
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_figure_focus_includes_referencing_sentences(reader_client):
    client, repo, settings = reader_client
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        # Vector figure with an internal axis label and associated caption.
        shape = page.new_shape()
        shape.draw_rect(pymupdf.Rect(50, 60, 260, 170))
        shape.draw_line((65, 155), (245, 155))
        shape.draw_line((65, 75), (65, 155))
        shape.draw_polyline([(75, 145), (140, 115), (235, 88)])
        shape.finish(color=(0.1, 0.25, 0.5), width=1.2)
        shape.commit()
        page.insert_text((130, 166), "PSNR", fontsize=8, fontname="helv")
        page.insert_text(
            (50, 190),
            "Fig. 3. Spectral PSNR across unfolding iterations.",
            fontsize=9.5,
            fontname="tiro",
        )
        # Prose containing 4 sentences citing Fig. 3 / Figure 3, 1 unrelated, and 1 decoy Fig. 30.
        prose_lines = [
            "As illustrated in Fig. 3, reconstruction PSNR rises from 34.2 dB to 39.1 dB.",
            "This unrelated sentence describes hardware calibration of the sensor.",
            "Figure 3 further demonstrates faster convergence than baseline methods.",
            "Moreover, Fig. 3 confirms stable fidelity across all 28 spectral bands.",
            "A fourth mention in Fig. 3 should be omitted by the 3-sentence cap.",
            "Separately, Fig. 30 in the appendix discusses thermal drift.",
        ]
        y = 230.0
        for line in prose_lines:
            page.insert_text((50, y), line, fontsize=10, fontname="tiro")
            y += 14.0

        # Page 2: captionless figure (zero internal labels) alongside normal page prose.
        p2 = doc.new_page(width=600, height=800)
        s2 = p2.new_shape()
        s2.draw_rect(pymupdf.Rect(80, 70, 280, 190))
        s2.draw_line((95, 175), (265, 95))
        s2.finish(color=(0.2, 0.2, 0.2), width=1.2)
        s2.commit()
        p2.insert_text(
            (80, 240),
            "The optical prototype integrates a coded aperture with a double Amici prism.",
            fontsize=10,
            fontname="tiro",
        )
        raw = doc.tobytes()

    sha = hashlib.sha256(raw).hexdigest()
    uploaded = await client.post(
        "/api/attachments",
        headers=_headers(ALICE),
        json={
            "filename": "figure-refs.pdf",
            "mime_type": "application/pdf",
            "data_base64": base64.b64encode(raw).decode(),
        },
    )
    assert uploaded.status_code == 201, uploaded.text
    att = Attachment.model_validate(uploaded.json()["attachment"])
    run_id = await _paper_run(repo, settings, attachments=[att])
    detail = await repo.get_run(run_id)
    assert detail is not None
    doc_id = f"att-{att.id}"

    # 1) Page 1 figure: caption -> internal label -> up to 3 referencing prose sentences.
    p1_layout = page_layout_blocks(raw, 1)
    fig1 = next(b for b in p1_layout.blocks if b.kind == "figure")
    ctx1 = ReaderQuestionContext(
        document_id=doc_id,
        source_sha256=sha,
        layout_sha256=p1_layout.layout_digest,
        page=1,
        paragraph_index=fig1.index,
    )
    frozen1 = await freeze_reader_focus(detail, settings, ctx1)
    src1 = read_reader_focus(frozen1, run_id, ctx1)
    assert "Fig. 3. Spectral PSNR across unfolding iterations." in src1.content
    assert "PSNR" in src1.content
    assert "rises from 34.2 dB to 39.1 dB." in src1.content
    assert "faster convergence than baseline methods." in src1.content
    assert "stable fidelity across all 28 spectral bands." in src1.content
    assert "fourth mention" not in src1.content
    assert "unrelated sentence" not in src1.content
    assert "Fig. 30" not in src1.content
    assert "版面坐标" not in src1.content
    assert src1.locator == f"第 1 页 · 第 {fig1.index + 1} 个版面块"
    assert f"第 {fig1.index + 1} 个版面块" in ctx1.hint()
    assert src1.content.index("Fig. 3. Spectral PSNR") < src1.content.index("同页正文引用：")

    # Legacy context without layout_sha256 keeps "第 N 段" phrasing and wire compatibility.
    legacy_ctx = ReaderQuestionContext(
        document_id=doc_id, source_sha256=sha, page=1, paragraph_index=0
    )
    assert "第 1 段" in legacy_ctx.hint()

    # 2) Page 2 captionless/labelless figure: degrades to full page prose with annotated locator.
    p2_layout = page_layout_blocks(raw, 2)
    fig2 = next(b for b in p2_layout.blocks if b.kind == "figure")
    ctx2 = ReaderQuestionContext(
        document_id=doc_id,
        source_sha256=sha,
        layout_sha256=p2_layout.layout_digest,
        page=2,
        paragraph_index=fig2.index,
    )
    frozen2 = await freeze_reader_focus(detail, settings, ctx2)
    src2 = read_reader_focus(frozen2, run_id, ctx2)
    assert "double Amici prism" in src2.content
    assert "版面坐标" not in src2.content
    assert src2.locator == "第 2 页（所选图表无文字层，按整页作答）"


@pytest.mark.asyncio
async def test_translate_reader_page_hashes_source_off_event_loop(monkeypatch):
    import threading

    clear_page_translation_cache()
    raw = _dense_single_column_pdf(2)
    sha = hashlib.sha256(raw).hexdigest()
    loop_thread = threading.get_ident()
    hash_threads: list[int] = []
    real_check_source = translation.check_source

    def _spy_check_source(data: bytes, expected_sha: str) -> None:
        hash_threads.append(threading.get_ident())
        real_check_source(data, expected_sha)

    async def _fake_complete(_system: str, user: str, *_args, **_kwargs) -> str:
        payload = json.loads(user)
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{b['text']}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "check_source", _spy_check_source)
    monkeypatch.setattr(translation, "_complete", _fake_complete)
    res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=sha),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    assert res.page == 1
    assert hash_threads and all(tid != loop_thread for tid in hash_threads)
    clear_page_translation_cache()
