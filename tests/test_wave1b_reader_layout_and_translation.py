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

from deep_research import api
from deep_research.catalog.model_pool import ModelKeyPool
from deep_research.config import Settings
from deep_research.llm import LLM, ModelOutputTruncated
from deep_research.models import ExtractedFindingList
from deep_research.observability import Tracer
from deep_research.orchestrator import DeepResearchAgent
from deep_research.tools.pdf_headings import PdfLine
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

    # 3) Page 3 pure vector figure page (zero text layer!) -> whole-page & block-level QA succeed!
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
            yield "该页为纯矢量结构示意图，不含数值标注 [1]。"

    model = _FocusLLM()

    async def _build_agent(_app, s, **_):  # type: ignore[no-untyped-def]
        return DeepResearchAgent(s, llm=model, search_tool=FakeSearch()), None

    monkeypatch.setattr(api, "_build_agent", _build_agent)
    conv = await client.post(
        "/api/qa/conversations", headers=_headers(ALICE), json={"run_id": run_id}
    )
    cid = conv.json()["id"]

    # Whole-page question on zero-text vector diagram page (previously failed 422)
    whole_res = await client.post(
        f"/api/qa/conversations/{cid}/messages",
        headers=_headers(ALICE),
        json={
            "query": "第 3 页展示了什么？",
            "answer_mode": "direct",
            "reader_context": {"document_id": doc_id, "source_sha256": sha, "page": 3},
        },
    )
    assert whole_res.status_code == 201, whole_res.text
    assert "第 3 页版面元数据" in model.prompts[-1]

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
            [{"id": idx, "translated": f"译文 {idx}"} for idx in indices if idx != 1],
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
        return json.dumps([{"index": indices[0], "translated": f"拆分译文 {indices[0]}"}])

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
