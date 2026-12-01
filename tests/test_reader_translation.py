"""A real two-column PDF, isolated owner/reader HTTP calls, and a synthetic model."""

from __future__ import annotations

import asyncio
import base64
import copy
import hashlib
import json
from dataclasses import replace
from unittest.mock import AsyncMock, MagicMock

import pymupdf
import pytest

from deep_research import api
from deep_research.access import ApiCredential, Principal
from deep_research.config import Settings
from deep_research.llm import LLM
from deep_research.workbench import reader_translation as translation
from deep_research.workbench.attachments import Attachment
from deep_research.workbench.translation_page import (
    TextBlock,
    TranslationError,
    page_blocks,
)
from tests.test_paper_reader import ALICE, BOB, _headers, _paper_run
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
async def test_http_source_binding_permissions_no_preflight_spend_and_result_reuse(
    reader_client, monkeypatch
):
    client, repo, settings = reader_client
    raw, run, path = await _upload(client, repo, settings)
    only_read = "synthetic-reader-credential"
    monkeypatch.setattr(
        api.app.state,
        "settings",
        replace(
            settings,
            api_credentials=(
                *settings.api_credentials,
                ApiCredential(Principal("alice", "reader"), only_read),
            ),
        ),
    )
    body = {"source_sha256": hashlib.sha256(raw).hexdigest(), "page": 1}
    before = copy.deepcopy(await repo.get_run(run))
    calls = []

    async def synthetic(_system, payload, *_):
        rows = json.loads(payload)["passages"]
        calls.append(rows)
        return json.dumps(
            {"passages": [{"id": r["id"], "text": "译文 " + r["text"]} for r in rows]},
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", synthetic)
    endpoint = path + "/translation"
    for user, url, req, code in [
        (BOB, endpoint, body, 404),
        (only_read, endpoint, body, 403),
        (ALICE, endpoint, {**body, "source_sha256": "a" * 64}, 409),
        (ALICE, endpoint, {**body, "page": 3}, 422),
        (ALICE, endpoint, {**body, "page": 4}, 422),
        (ALICE, endpoint, {**body, "page": True}, 422),
        (ALICE, endpoint, {**body, "text": "not a page"}, 422),
        (ALICE, f"/api/runs/{run}/reader/paper-9/translation", body, 404),
    ]:
        res = await client.post(url, headers=_headers(user), json=req)
        assert res.status_code == code, res.text
    assert not calls
    res = await client.post(endpoint, headers=_headers(ALICE), json=body)
    assert res.status_code == 200, res.text
    value = res.json()
    assert value["page"] == 1 and value["source_sha256"] == body["source_sha256"]
    originals = [b.text for b in page_blocks(raw, 1)]
    encoded = json.dumps(originals, ensure_ascii=False, separators=(",", ":")).encode()
    assert value["layout_sha256"] == hashlib.sha256(encoded).hexdigest()
    assert len(value["paragraphs"]) == 3 and value["paragraphs"][1] == "y = x + 2"
    assert "38.4 dB [12]" in value["paragraphs"][0] and "65 ms" in value["paragraphs"][2]
    submitted = json.dumps(calls)
    assert "38.4" not in submitted and "Smith" not in submitted and "y =" not in submitted
    assert (await client.post(endpoint, headers=_headers(ALICE), json=body)).json() == value
    refs = await client.post(endpoint, headers=_headers(ALICE), json={**body, "page": 2})
    assert refs.json()["paragraphs"] == ["References", "[1] Smith, D. Example source, 2024."]
    assert len(calls) == 1
    assert (await client.get(path + "/pdf", headers=_headers(ALICE))).content == raw
    assert (await repo.get_run(run)) == before


@pytest.mark.asyncio
async def test_translation_quota_and_research_creation_are_independent(reader_client, monkeypatch):
    client, repo, settings = reader_client
    raw, _run, reader = await _upload(client, repo, settings)
    for attr in ("_translation_limiter", "_run_limiter"):
        monkeypatch.setattr(api, attr, api._RateLimiter(1, 60))
    # The references page is handled verbatim (no live model or worker is started).
    endpoint = reader + "/translation"
    body = {"page": 2, "source_sha256": hashlib.sha256(raw).hexdigest()}
    headers = _headers(ALICE)
    assert (await client.post(endpoint, headers=headers, json=body)).status_code == 200
    limited = await client.post(endpoint, headers=headers, json={**body, "page": 3})
    assert limited.status_code == 429 and limited.json()["code"] == "translation_busy"
    # A fresh research run can still enter the regular worker queue, but only once.
    created = await client.post("/api/runs", headers=headers, json={"query": "study example"})
    assert created.status_code == 202, created.text
    assert (
        await client.post("/api/runs", headers=headers, json={"query": "another"})
    ).status_code == 429


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "rows",
    [
        [],
        [{"id": 0, "text": "漏数值"}],
        [{"id": 1, "text": "错位⟦P0⟧"}],
        [{"id": 0, "text": "新增数字3与⟦P0⟧"}],
        [{"id": True, "text": "布尔标识⟦P0⟧"}],
        [{"id": 0, "text": "Tokens are not a translation ⟦P0⟧"}],
    ],
)
async def test_incomplete_output_not_displayed_or_replayed(rows, monkeypatch):
    call = AsyncMock(return_value=json.dumps({"passages": rows}))
    monkeypatch.setattr(translation, "_complete", call)
    body = translation.ReaderTranslationRequest(page=1, source_sha256="a" * 64)
    with pytest.raises(TranslationError) as exc:
        await translation.translate_blocks(
            [TextBlock("Study has a mean of 4.2%.", False)], body, Settings(), None
        )
    assert exc.value.code == "translation_incomplete"
    call.assert_awaited_once()


@pytest.mark.asyncio
async def test_inline_quantities_and_equations_survive_changed_sentence_order(monkeypatch):
    sentence = "The spread was 3.1 ± 0.2 μm, where x = 2.3 × 10^-4 mm; see [3, 6]."

    async def synth(_system, payload, *_):
        source = json.loads(payload)["passages"][0]["text"]
        assert source == "The spread was ⟦P0⟧, where ⟦P1⟧; see ⟦P2⟧."
        return json.dumps({"passages": [{"id": 0, "text": "参见⟦P2⟧，宽度为⟦P0⟧，其中⟦P1⟧。"}]})

    monkeypatch.setattr(translation, "_complete", synth)
    value = await translation.translate_blocks(
        [TextBlock(sentence, False)],
        translation.ReaderTranslationRequest(page=1, source_sha256="b" * 64),
        Settings(),
        None,
    )
    assert value.paragraphs == ["参见[3, 6]，宽度为3.1 ± 0.2 μm，其中x = 2.3 × 10^-4 mm。"]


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
    assert exc.value.code == "translation_model_error"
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


@pytest.mark.asyncio
async def test_concurrent_page_and_cancel_do_not_rebill_or_cross_owner():
    cache = translation.TranslationPages()
    key = ("owner1", "r", "d", "f" * 64, 1)
    other = ("owner2", *key[1:])
    started, finish = asyncio.Event(), asyncio.Event()
    results = []

    async def compute():
        started.set()
        await finish.wait()
        results.append(1)
        return translation.ReaderPageTranslation(
            page=1, source_sha256=key[3], layout_sha256="a" * 64, paragraphs=["释文"]
        )

    creator = asyncio.create_task(cache.get(key, compute, active=1, per_owner=1))
    await started.wait()
    creator.cancel()
    with pytest.raises(asyncio.CancelledError):
        await creator
    waiter = asyncio.create_task(cache.get(key, compute, active=1, per_owner=1))
    with pytest.raises(TranslationError) as exc:
        await cache.get(other, compute, active=1, per_owner=1)
    assert exc.value.status == 429
    finish.set()
    first = await waiter
    assert await cache.get(key, compute, active=1, per_owner=1) == first
    assert len(results) == 1
    await cache.get(other, compute, active=1, per_owner=1)
    assert len(results) == 2


def _lines_pdf(pages: list[list[str]]) -> bytes:
    with pymupdf.open() as doc:
        for lines in pages:
            page = doc.new_page(width=600, height=800)
            for index, text in enumerate(lines):
                page.insert_text((50, 80 + 14 * index), text, fontsize=11)
        return doc.tobytes()


def test_numbered_headings_and_contribution_items_are_translated_with_continuations():
    raw = _lines_pdf([[
        "2. Related Work",
        "",
        "1. We propose a novel unfolding network for spectral recovery.",
        "2. Experiments show that the proposed method is accurate and",
        "generalizes to real captured measurements from the prototype.",
    ]])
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