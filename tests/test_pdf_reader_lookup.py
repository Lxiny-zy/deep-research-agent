"""PDF page-text extraction and explicitly requested contextual lookup tests."""

from __future__ import annotations

import base64
import json
from unittest.mock import AsyncMock, MagicMock, call

import pymupdf
import pytest

from deep_research import api
from deep_research.config import Settings
from deep_research.http import admission
from deep_research.llm import LLM
from deep_research.workbench import reader_translation as translation
from deep_research.workbench.attachments import Attachment
from deep_research.workbench.translation_page import (
    TextBlock,
    TranslationError,
    page_blocks,
)
from tests.test_paper_reader import ALICE, _headers, _paper_run
from tests.test_paper_reader import reader_client as reader_client


def _paper() -> bytes:
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        # Right column deliberately inserted first and topologically interleaved.
        for x, y, text in (
            (325, 82, "Right column begins here."),
            (50, 82, "Left column begins here."),
            (325, 97, "Timing: 65 ms."),
            (50, 97, "Signal: 38.4 dB [12]."),
            (50, 145, "y = x + 2"),
        ):
            page.insert_text((x, y), text)
        second = doc.new_page()
        second.insert_text((72, 90), "References")
        second.insert_text((72, 115), "[1] Smith, D. Example source, 2024.")
        doc.new_page()  # no OCR
        return doc.tobytes()


def test_two_column_reading_order_and_standalone_formula():
    raw = _paper()
    blocks = page_blocks(raw, 1)
    assert len(blocks) == 3
    assert blocks[0] == TextBlock("Left column begins here.\nSignal: 38.4 dB [12].", False)
    assert blocks[1] == TextBlock("y = x + 2", True)
    assert blocks[2] == TextBlock("Right column begins here.\nTiming: 65 ms.", False)
    assert all(b.verbatim for b in page_blocks(raw, 2))
    with pytest.raises(TranslationError, match="可识别文字"):
        page_blocks(raw, 3)
    with pytest.raises(TranslationError, match="页码"):
        page_blocks(raw, 4)


def test_pdf_mixed_fonts_in_one_physical_prose_line_keep_word_order_and_binding():
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((54, 75), "A short introduction leads into this phrase.", fontname="tiro")
        x = 54.0
        for word, font in [
            ("Independent", "tiro"),
            ("samples", "tiro"),
            ("from", "helv"),
            ("sites.", "tiro"),
        ]:
            page.insert_text((x, 89), word, fontname=font, fontsize=11)
            x += pymupdf.get_text_length(word, fontname=font, fontsize=11) + 9.4
        page.insert_text(
            (54, 103), "Some further discussion follows this sentence.", fontname="tiro"
        )
        raw = doc.tobytes()
    assert [b.text for b in page_blocks(raw, 1)] == [
        "A short introduction leads into this phrase.\nIndependent samples from sites.\n"
        "Some further discussion follows this sentence."
    ]
    # The old tab selected a different paragraph numbered zero. Never bind it implicitly.
    with pytest.raises(TranslationError) as err:
        page_blocks(raw, 1, unanchored_selection=True)
    assert (err.value.status, err.value.code) == (409, "reader_layout_changed")


@pytest.mark.asyncio
async def test_contextual_term_lookup_is_explicit_and_uses_dedicated_lookup_completion(
    reader_client, monkeypatch
):
    client, _repo, settings = reader_client
    completion = AsyncMock(
        return_value=json.dumps(
            {
                "term": "coded aperture",
                "lemma": "coded aperture",
                "pos": "名词",
                "gloss": "编码孔径",
                "sentence": "编码孔径在棱镜色散之前调制光谱场景。",
            },
            ensure_ascii=False,
        )
    )
    admit = AsyncMock()
    monkeypatch.setattr(translation, "_complete", completion)
    monkeypatch.setattr(api.app.state, "admit_reader_lookup", admit)

    body = {
        "term": "coded aperture",
        "context": "The coded aperture modulates the spectral scene before dispersion by a prism.",
    }
    unauthenticated = await client.post("/api/reader/lookup", json=body)
    assert unauthenticated.status_code == 401
    assert completion.await_count == 0

    response = await client.post("/api/reader/lookup", headers=_headers(ALICE), json=body)
    assert response.status_code == 200, response.text
    assert response.json()["gloss"] == "编码孔径"
    assert response.json()["sentence"] == "编码孔径在棱镜色散之前调制光谱场景。"
    assert completion.await_count == 1
    assert "coded aperture" in completion.await_args.args[1]
    assert "spectral scene" in completion.await_args.args[1]
    admit.assert_awaited_once()


def test_openapi_exposes_visual_fidelity_page_translation_routes():
    spec = api.app.openapi()
    paths = spec["paths"]
    assert "/api/reader/lookup" in paths
    assert "/api/runs/{run_id}/reader/{document_id}/translation" in paths
    assert "/api/reader/uploads/{document_id}/translation" in paths
    schemas = spec["components"]["schemas"]
    assert "ReaderPageTranslateRequest" in schemas
    assert "ReaderPageTranslation" in schemas
    assert "ReaderTranslatedBlock" in schemas


@pytest.mark.asyncio
async def test_reader_lookup_quota_is_separate_from_research_creation(reader_client, monkeypatch):
    client, _repo, _settings = reader_client
    monkeypatch.setattr(admission, "reader_lookup_limiter", api._RateLimiter(1, 60))
    completion = AsyncMock(
        return_value=json.dumps(
            {
                "term": "aperture",
                "lemma": "aperture",
                "pos": "名词",
                "gloss": "孔径",
                "sentence": "光阑调制入射光。",
            },
            ensure_ascii=False,
        )
    )
    monkeypatch.setattr(translation, "_complete", completion)
    body = {"term": "aperture", "context": "The aperture modulates the incoming light."}
    first = await client.post("/api/reader/lookup", headers=_headers(ALICE), json=body)
    assert first.status_code == 200
    limited = await client.post("/api/reader/lookup", headers=_headers(ALICE), json=body)
    assert limited.status_code == 429
    assert limited.json()["detail"]["code"] == "reader_lookup_busy"
    assert limited.headers.get("Retry-After") == "60"
    completion.assert_awaited_once()

    created = await client.post(
        "/api/runs", headers=_headers(ALICE), json={"query": "study example"}
    )
    assert created.status_code == 202, created.text


@pytest.mark.parametrize(
    "boundary", ["gutter", "separate_block", "numeric", "wide_gap", "no_prose", "rotated"]
)
def test_adjacent_fragments_are_not_prose_without_layout_evidence(boundary):
    from deep_research.tools.pdf_headings import PdfLine
    from deep_research.workbench.translation_page import _prose_rows

    x = 265 if boundary == "gutter" else 40
    tail_x = x + (62 if boundary == "wide_gap" else 39)
    group = None if boundary == "rotated" else 0
    items = [
        PdfLine(
            "Label" if boundary == "no_prose" else "The study compares several methods.",
            10,
            False,
            60,
            (x, 51, x + 147, 63),
            horizontal_block=group,
        ),
        PdfLine("Small", 10, False, 74, (x, 65, x + 33, 77), horizontal_block=group),
        PdfLine(
            "123" if boundary == "numeric" else "samples",
            10,
            False,
            74,
            (tail_x, 64.8, tail_x + 30, 77),
            horizontal_block=1 if boundary == "separate_block" else group,
        ),
    ]
    assert _prose_rows(items, 600) == items


def test_header_over_full_page_raster_and_character_capacity(monkeypatch):
    from deep_research.workbench import translation_page

    with pymupdf.open() as doc:
        page = doc.new_page(width=300, height=300)
        pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 20, 20), False)
        pix.clear_with(200)
        page.insert_image(page.rect, pixmap=pix)
        page.insert_text((40, 40), "Journal running header")
        with pytest.raises(TranslationError) as scan:
            page_blocks(doc.tobytes(), 1)
        assert scan.value.code == "translation_no_text"
    monkeypatch.setattr(translation_page, "MAX_PAGE_CHARS", 8)
    with pytest.raises(TranslationError) as dense:
        page_blocks(_paper(), 1)
    assert dense.value.code == "translation_page_limit"


async def _upload(client, repo, settings):
    raw = _paper()
    uploaded = await client.post(
        "/api/attachments",
        headers=_headers(ALICE),
        json={
            "filename": "synthetic.pdf",
            "mime_type": "application/pdf",
            "data_base64": base64.b64encode(raw).decode(),
        },
    )
    assert uploaded.status_code == 201, uploaded.text
    att = Attachment.model_validate(uploaded.json()["attachment"])
    run = await _paper_run(repo, settings, attachments=[att])
    return raw, run, f"/api/runs/{run}/reader/att-{att.id}"


@pytest.mark.asyncio
async def test_client_closes_after_ambiguous_timeout_and_no_replay(monkeypatch):
    monkeypatch.setattr(translation, "demo_fake_backends_enabled", lambda: False)
    model = MagicMock()
    model.for_role.return_value = model
    model.complete_no_replay = AsyncMock(side_effect=TimeoutError())
    model.aclose = AsyncMock()
    runtime = MagicMock()
    runtime.resolve_llm.return_value = None
    runtime.aclose = AsyncMock()
    monkeypatch.setattr(translation, "load_catalog_runtime", AsyncMock(return_value=runtime))
    monkeypatch.setattr(translation, "validate_runtime_provider_url", AsyncMock())
    monkeypatch.setattr(translation, "LLM", lambda *_: model)
    with pytest.raises(TranslationError) as exc:
        await translation._complete("system", "user", Settings(llm_api_key="test-only-key"), None)
    assert exc.value.code == "reader_lookup_model_error"
    assert runtime.resolve_llm.call_args_list == [
        call("reader_translation", include_default=False),
        call("paper_reader"),
    ]
    model.complete_no_replay.assert_awaited_once()
    model.aclose.assert_awaited_once()
    runtime.aclose.assert_awaited_once()

    model.complete_no_replay = AsyncMock(return_value="complete")
    model.aclose = AsyncMock(side_effect=RuntimeError("client close failed"))
    assert (
        await translation._complete("system", "user", Settings(llm_api_key="test-only-key"), None)
        == "complete"
    )
    assert runtime.aclose.await_count == 2


@pytest.mark.asyncio
async def test_one_shot_transport_does_not_replay_unknown_billing_and_default_retains_retries(
    monkeypatch,
):
    from deep_research.observability import Tracer

    model = LLM(Settings(llm_api_key="test-only-key"), Tracer())
    attempt = AsyncMock(side_effect=[TimeoutError(), TimeoutError(), "recovered"])
    monkeypatch.setattr(model, "_complete_once", attempt)
    monkeypatch.setattr("deep_research.llm.asyncio.sleep", AsyncMock())
    try:
        with pytest.raises(TimeoutError):
            await model.complete_no_replay("s", "u")
        assert attempt.await_count == 1
        assert await model.complete("s", "u") == "recovered"
        assert attempt.await_count == 3
    finally:
        await model.aclose()


def _lines_pdf(pages: list[list[str]]) -> bytes:
    with pymupdf.open() as doc:
        for lines in pages:
            page = doc.new_page(width=600, height=800)
            for index, text in enumerate(lines):
                page.insert_text((50, 80 + 14 * index), text, fontsize=11)
        return doc.tobytes()


def test_numbered_headings_and_contribution_items_are_translated_with_continuations():
    raw = _lines_pdf(
        [
            [
                "2. Related Work",
                "",
                "1. We propose a novel unfolding network for spectral recovery.",
                "2. Experiments show that the proposed method is accurate and",
                "generalizes to real captured measurements from the prototype.",
            ]
        ]
    )
    blocks = page_blocks(raw, 1)
    assert blocks == [
        TextBlock("2. Related Work", False),
        TextBlock("1. We propose a novel unfolding network for spectral recovery.", False),
        TextBlock(
            "2. Experiments show that the proposed method is accurate and\n"
            "generalizes to real captured measurements from the prototype.",
            False,
        ),
    ]


@pytest.mark.parametrize(
    "entry",
    [
        "12. Smith, J. and Doe, A. Coded aperture imaging. Opt. Express, 2020.",
        "13. X. Yuan and D. J. Brady. Snapshot compressive imaging.",
        "14. Kaiming He, Xiangyu Zhang, Shaoqing Ren, and Jian Sun. Deep residual.",
        "15. Wang X, Li Y, Zhang Z. Spectral imaging with priors.",
        "16. Ashwin Wagadarikar, Renu John, Rebecca Willett, 2008.",
        "[17] Smith, D. Example source, 2024.",
    ],
)
def test_reference_entries_outside_a_heading_stay_verbatim(entry):
    raw = _lines_pdf([["A body sentence that introduces this continued page of text.", "", entry]])
    blocks = page_blocks(raw, 1)
    assert blocks[-1] == TextBlock(entry, True)


def test_everything_after_a_references_heading_stays_verbatim():
    raw = _lines_pdf([["References", "1. Deep Learning for Spectral Imaging"]])
    assert all(block.verbatim for block in page_blocks(raw, 1))


@pytest.mark.parametrize(
    "line",
    [
        "2. Related Work",
        "3. Experiments and Results",
        "2. Deep Unfolding, Plug-and-Play Priors",
        "1. Using DOE, we encode the spectrum.",
        "3. In 2023, the prototype was rebuilt.",
        "2. The CASSI System",
    ],
)
def test_numbered_body_lines_are_not_reference_entries(line):
    from deep_research.workbench.translation_page import _reference_entry

    assert not _reference_entry(line)


def _rich_academic_pdf() -> bytes:
    """Multi-column paper with heading, prose, formula+(1), figure, caption, table, refs."""
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        # Full-width title
        page.insert_text(
            (72, 60),
            "Snapshot Spectral Reconstruction with Unfolded Priors",
            fontsize=15,
            fontname="helv",
        )
        # Left column heading + prose + display formula with right-aligned equation tag
        page.insert_text((44, 110), "1. Introduction", fontsize=12, fontname="hebo")
        page.insert_text(
            (44, 132), "Coded aperture snapshot spectral", fontsize=10, fontname="tiro"
        )
        page.insert_text(
            (44, 146), "imaging compresses a 3D spectral", fontsize=10, fontname="tiro"
        )
        page.insert_text((44, 160), "cube into a single measurement.", fontsize=10, fontname="tiro")
        page.insert_text((62, 198), "y = Phi x + n", fontsize=10.5, fontname="tiro")
        page.insert_text((255, 198), "(1)", fontsize=10.5, fontname="tiro")

        # Right column vector plot + axis labels + caption
        shape = page.new_shape()
        shape.draw_rect(pymupdf.Rect(330, 108, 540, 218))
        shape.draw_line((350, 200), (520, 200))
        shape.draw_line((350, 125), (350, 200))
        shape.draw_polyline([(360, 190), (410, 165), (465, 142), (515, 130)])
        shape.finish(color=(0.1, 0.25, 0.55), width=1.4)
        shape.commit()
        page.insert_text((405, 212), "Epoch", fontsize=8, fontname="helv")
        page.insert_text((335, 165), "PSNR", fontsize=8, fontname="helv")
        page.insert_text(
            (326, 236), "Fig. 1. Reconstruction PSNR curve", fontsize=9.5, fontname="tiro"
        )
        page.insert_text(
            (326, 250), "across unfolding iterations.", fontsize=9.5, fontname="tiro"
        )

        # Full-width table caption + booktabs table
        page.insert_text(
            (44, 310), "Table 1. Quantitative benchmark comparison.", fontsize=9.5, fontname="tiro"
        )
        rules = page.new_shape()
        rules.draw_line((44, 322), (540, 322))
        rules.draw_line((44, 342), (540, 342))
        rules.draw_line((44, 384), (540, 384))
        rules.finish(color=(0.15, 0.15, 0.15), width=0.9)
        rules.commit()
        for row_y, cols in [
            (336, [("Method", 52), ("PSNR", 260), ("SSIM", 420)]),
            (358, [("TSA-Net", 52), ("31.46", 260), ("0.894", 420)]),
            (374, [("Ours", 52), ("38.42", 260), ("0.968", 420)]),
        ]:
            for label, x_pos in cols:
                page.insert_text((x_pos, row_y), label, fontsize=10, fontname="helv")

        # Page 2: References only
        refs = doc.new_page(width=600, height=800)
        refs.insert_text((50, 72), "References", fontsize=12, fontname="hebo")
        refs.insert_text(
            (50, 98),
            "[1] A. Wagadarikar, R. John, R. Willett, and D. Brady. Single disperser design, 2008.",
            fontsize=10,
            fontname="tiro",
        )
        return doc.tobytes()


def test_page_layout_blocks_extracts_spatial_structure_with_normalized_boxes():
    from deep_research.workbench.translation_page import page_layout_blocks

    raw = _rich_academic_pdf()
    layout = page_layout_blocks(raw, 1)
    assert layout.page == 1
    assert layout.total_pages == 2
    assert len(layout.layout_digest) == 64

    kinds = [b.kind for b in layout.blocks]
    assert "heading" in kinds
    assert "prose" in kinds
    assert "formula" in kinds
    assert "figure" in kinds
    assert "caption" in kinds
    assert "table" in kinds

    for idx, block in enumerate(layout.blocks):
        assert block.index == idx
        x0, y0, x1, y1 = block.box
        assert 0.0 <= x0 < x1 <= 1.0
        assert 0.0 <= y0 < y1 <= 1.0
        if block.kind in {"formula", "figure", "table", "reference"}:
            assert block.verbatim is True
        else:
            assert block.verbatim is False

    # Equation tag '(1)' must be attached to the formula block, not emitted as prose.
    formulas = [b for b in layout.blocks if b.kind == "formula"]
    assert any("y = Phi x + n" in f.text and "(1)" in f.text for f in formulas)

    # Plot axis labels ('Epoch', 'PSNR') should be absorbed by the figure crop, not orphan prose.
    prose_texts = " ".join(b.text for b in layout.blocks if b.kind == "prose")
    assert "Epoch" not in prose_texts
    assert "Coded aperture snapshot spectral" in prose_texts

    captions = [b.text for b in layout.blocks if b.kind == "caption"]
    assert any(c.startswith("Fig. 1.") and "unfolding iterations" in c for c in captions)
    assert any(c.startswith("Table 1.") for c in captions)


@pytest.mark.asyncio
async def test_page_translation_api_binds_source_caches_and_preserves_visual_blocks(
    reader_client, monkeypatch
):
    import hashlib
    from dataclasses import replace

    from deep_research.access import ApiCredential, Principal
    from deep_research.provider_limits import ProviderBusyError
    from tests.test_paper_reader import BOB

    translation.clear_page_translation_cache()
    client, repo, settings = reader_client
    readonly = "test-readonly-translate-key"
    monkeypatch.setattr(
        api.app.state,
        "settings",
        replace(
            settings,
            api_credentials=(
                *settings.api_credentials,
                ApiCredential(Principal("alice", "reader"), readonly),
            ),
        ),
    )

    raw = _rich_academic_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    uploaded = await client.post(
        "/api/attachments",
        headers=_headers(ALICE),
        json={
            "filename": "rich-paper.pdf",
            "mime_type": "application/pdf",
            "data_base64": base64.b64encode(raw).decode(),
        },
    )
    assert uploaded.status_code == 201, uploaded.text
    att = Attachment.model_validate(uploaded.json()["attachment"])
    run_id = await _paper_run(repo, settings, attachments=[att])
    url = f"/api/runs/{run_id}/reader/att-{att.id}/translation"

    async def fake_complete(_system: str, user: str, *_args, **_kwargs) -> str:
        payload = json.loads(user)
        # Visual / verbatim blocks must NEVER be sent to the translation LLM.
        assert all(b["kind"] in {"heading", "prose", "caption"} for b in payload["blocks"])
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文({b['kind']}): {b['text'][:24]}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    completion = AsyncMock(side_effect=fake_complete)
    monkeypatch.setattr(translation, "_complete", completion)
    monkeypatch.setattr(api.app.state, "admit_reader_translate", AsyncMock())

    # Auth & ownership checks
    valid_body = {"page": 1, "source_sha256": digest}
    assert (await client.post(url, json=valid_body)).status_code == 401
    assert (await client.post(url, headers=_headers(readonly), json=valid_body)).status_code == 403
    assert (await client.post(url, headers=_headers(BOB), json=valid_body)).status_code == 404
    assert completion.await_count == 0

    # Source digest mismatch -> 409
    mismatch = await client.post(
        url, headers=_headers(ALICE), json={"page": 1, "source_sha256": "0" * 64}
    )
    assert mismatch.status_code == 409
    assert mismatch.json()["detail"]["code"] == "translation_source_changed"
    assert completion.await_count == 0

    # First call -> translates only translatable blocks, preserves formula/figure/table verbatim
    first = await client.post(url, headers=_headers(ALICE), json=valid_body)
    assert first.status_code == 200, first.text
    first_data = first.json()
    assert first_data["cached"] is False
    assert first_data["page"] == 1
    assert first_data["total_pages"] == 2
    assert completion.await_count == 1
    assert any(b["kind"] == "formula" and b["translated"] == "" for b in first_data["blocks"])
    assert any(b["kind"] == "figure" and b["translated"] == "" for b in first_data["blocks"])
    assert any(b["kind"] == "table" and b["translated"] == "" for b in first_data["blocks"])
    assert any(
        b["kind"] == "prose" and b["translated"].startswith("译文(prose):")
        for b in first_data["blocks"]
    )

    # Second call -> hits cache without calling LLM again
    second = await client.post(url, headers=_headers(ALICE), json=valid_body)
    assert second.status_code == 200
    assert second.json()["cached"] is True
    assert completion.await_count == 1

    # force=True -> bypasses cache and re-runs translation
    forced = await client.post(
        url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest, "force": True}
    )
    assert forced.status_code == 200
    assert forced.json()["cached"] is False
    assert completion.await_count == 2

    # Incomplete model output -> 502 reader_translation_incomplete
    monkeypatch.setattr(
        translation,
        "_complete",
        AsyncMock(return_value=json.dumps({"translations": []})),
    )
    broken = await client.post(
        url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest, "force": True}
    )
    assert broken.status_code == 502
    assert broken.json()["detail"]["code"] == "reader_translation_incomplete"

    # ProviderBusyError -> 429 with Retry-After header
    busy_error = TranslationError(429, "reader_translation_busy", "模型当前繁忙，请稍后再试。")
    busy_error.retry_after = 7  # type: ignore[attr-defined]
    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=busy_error))
    busy = await client.post(
        url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest, "force": True}
    )
    assert busy.status_code == 429
    assert busy.headers.get("Retry-After") == "7"
    assert ProviderBusyError is not None
    translation.clear_page_translation_cache()


@pytest.mark.asyncio
async def test_translation_quota_counts_only_model_work(reader_client, monkeypatch):
    import hashlib

    translation.clear_page_translation_cache()
    client, repo, settings = reader_client
    monkeypatch.setattr(
        admission, "reader_translate_limiter", api._RateLimiter(max_calls=2, window_seconds=60)
    )

    with pymupdf.open() as doc:
        for p in range(1, 4):
            page = doc.new_page(width=600, height=800)
            page.insert_text(
                (50, 80),
                f"Section {p} reports hyperspectral fidelity of {35 + p}.2 dB PSNR.",
                fontsize=10,
                fontname="tiro",
            )
        verbatim_page = doc.new_page(width=600, height=800)
        verbatim_page.insert_text((72, 120), "y = Phi x + n", fontsize=10.5, fontname="tiro")
        verbatim_page.insert_text((260, 120), "(1)", fontsize=10.5, fontname="tiro")
        raw = doc.tobytes()

    digest = hashlib.sha256(raw).hexdigest()
    uploaded = await client.post(
        "/api/attachments",
        headers=_headers(ALICE),
        json={
            "filename": "quota-check.pdf",
            "mime_type": "application/pdf",
            "data_base64": base64.b64encode(raw).decode(),
        },
    )
    assert uploaded.status_code == 201, uploaded.text
    att = Attachment.model_validate(uploaded.json()["attachment"])
    run_id = await _paper_run(repo, settings, attachments=[att])
    url = f"/api/runs/{run_id}/reader/att-{att.id}/translation"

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

    completion = AsyncMock(side_effect=_ok)
    monkeypatch.setattr(translation, "_complete", completion)

    # Page 1 miss + two cache hits: all 200, model called once, only 1 quota unit spent.
    r1 = await client.post(url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest})
    r2 = await client.post(url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest})
    r3 = await client.post(url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest})
    assert r1.status_code == 200 and r1.json()["cached"] is False
    assert r2.status_code == 200 and r2.json()["cached"] is True
    assert r3.status_code == 200 and r3.json()["cached"] is True
    assert completion.await_count == 1

    # Verbatim-only references page (page 4) requires no model call and spends no quota.
    r_ref = await client.post(
        url, headers=_headers(ALICE), json={"page": 4, "source_sha256": digest}
    )
    assert r_ref.status_code == 200
    assert completion.await_count == 1

    # Page 2 miss spends the 2nd quota unit; Page 3 miss hits 429 with Retry-After.
    r_p2 = await client.post(
        url, headers=_headers(ALICE), json={"page": 2, "source_sha256": digest}
    )
    assert r_p2.status_code == 200 and r_p2.json()["cached"] is False
    assert completion.await_count == 2

    r_p3 = await client.post(
        url, headers=_headers(ALICE), json={"page": 3, "source_sha256": digest}
    )
    assert r_p3.status_code == 429
    assert r_p3.json()["detail"]["code"] == "reader_translation_busy"
    assert r_p3.headers.get("Retry-After") == "60"
    assert completion.await_count == 2
    translation.clear_page_translation_cache()
