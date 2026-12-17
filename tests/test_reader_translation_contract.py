"""Contract regression suite restored from legacy test_reader_translation.py (BE-READ-12).

Covers the four security & contract invariants:
1. Numeric/equation/citation fidelity under reordered translation and strict 502 tamper rejection.
2. Page translation never mutates persisted run records.
3. Uploaded PDF page translations enforce strict cross-owner isolation (A vs B -> 403/404).
4. Page translation rate-limit quota is independent from research run creation quota.
5. Verbatim reference and display-formula blocks are never submitted to the translation model.
"""

from __future__ import annotations

import base64
import copy
import hashlib
import json
from dataclasses import replace
from unittest.mock import AsyncMock

import pymupdf
import pytest

from deep_research import api
from deep_research.access import ApiCredential, Principal
from deep_research.config import Settings
from deep_research.http import admission
from deep_research.workbench import reader_translation as translation
from deep_research.workbench.attachments import Attachment
from deep_research.workbench.reader_translation import (
    ReaderPageTranslateRequest,
    clear_page_translation_cache,
    translate_reader_page,
)
from deep_research.workbench.translation_page import TranslationError
from tests.test_paper_reader import ALICE, BOB, _headers, _paper_run
from tests.test_paper_reader import reader_client as reader_client


def _contract_paper_pdf() -> bytes:
    """Two-page synthetic paper with prose, inline numbers, formula, and References."""
    with pymupdf.open() as doc:
        p1 = doc.new_page(width=600, height=800)
        p1.insert_text((48, 72), "1. Spectral Sensing Model", fontsize=12, fontname="hebo")
        p1.insert_text(
            (48, 102),
            "The spread was 3.1 +- 0.2 um, where x = 2.3 x 10^-4 mm; see [3, 6].",
            fontsize=10,
            fontname="tiro",
        )
        p1.insert_text(
            (48, 128),
            "Coded aperture recovery reaches 38.4 dB PSNR across 28 bands [12].",
            fontsize=10,
            fontname="tiro",
        )
        p1.insert_text((72, 168), "y = Phi x + n", fontsize=10.5, fontname="tiro")
        p1.insert_text((255, 168), "(1)", fontsize=10.5, fontname="tiro")

        p2 = doc.new_page(width=600, height=800)
        p2.insert_text(
            (48, 72),
            "2. Experimental Setup",
            fontsize=12,
            fontname="hebo",
        )
        p2.insert_text(
            (48, 100),
            "Measured reconstruction latency is 65 ms on a single device.",
            fontsize=10,
            fontname="tiro",
        )
        p2.insert_text((48, 150), "References", fontsize=12, fontname="hebo")
        p2.insert_text(
            (48, 176),
            "[1] Smith, D. Example hyperspectral imaging source, 2024.",
            fontsize=10,
            fontname="tiro",
        )
        p2.insert_text(
            (48, 194),
            "[2] Wagadarikar, A. Single disperser coded aperture design, 2008.",
            fontsize=10,
            fontname="tiro",
        )
        return doc.tobytes()


async def _register_run_attachment(client, repo, settings, raw: bytes) -> tuple[str, Attachment]:
    uploaded = await client.post(
        "/api/attachments",
        headers=_headers(ALICE),
        json={
            "filename": "contract-paper.pdf",
            "mime_type": "application/pdf",
            "data_base64": base64.b64encode(raw).decode(),
        },
    )
    assert uploaded.status_code == 201, uploaded.text
    att = Attachment.model_validate(uploaded.json()["attachment"])
    run_id = await _paper_run(repo, settings, attachments=[att])
    return run_id, att


@pytest.mark.asyncio
async def test_upload_translation_is_owner_scoped(reader_client, monkeypatch) -> None:
    """User A's standalone uploaded PDF translation must reject User B with 403/404."""
    clear_page_translation_cache()
    client, _repo, settings = reader_client
    readonly_key = "contract-readonly-reader-key"
    monkeypatch.setattr(
        api.app.state,
        "settings",
        replace(
            settings,
            api_credentials=(
                *settings.api_credentials,
                ApiCredential(Principal("alice", "reader"), readonly_key),
            ),
        ),
    )

    raw = _contract_paper_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    upload = await client.post(
        "/api/attachments/file?filename=alice-private.pdf",
        content=raw,
        headers={**_headers(ALICE), "Content-Type": "application/pdf"},
    )
    assert upload.status_code == 201, upload.text
    doc_id = upload.json()["attachment"]["id"]
    endpoint = f"/api/reader/uploads/{doc_id}/translation"
    body = {"page": 1, "source_sha256": digest}

    async def _ok_translate(_system: str, user: str, *_args: object, **_kwargs: object) -> str:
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

    completion = AsyncMock(side_effect=_ok_translate)
    monkeypatch.setattr(translation, "_complete", completion)
    monkeypatch.setattr(api.app.state, "admit_reader_translate", AsyncMock())

    # Before Alice translates: Bob, read-only reader, and unauthenticated caller are blocked
    # without touching the model.
    bob_before = await client.post(endpoint, headers=_headers(BOB), json=body)
    assert bob_before.status_code in {403, 404}
    assert (
        await client.post(endpoint, headers=_headers(readonly_key), json=body)
    ).status_code == 403
    assert (await client.post(endpoint, json=body)).status_code == 401
    assert completion.await_count == 0

    # Alice translates her own uploaded PDF -> succeeds and populates cache for Alice.
    alice_res = await client.post(endpoint, headers=_headers(ALICE), json=body)
    assert alice_res.status_code == 200, alice_res.text
    assert alice_res.json()["cached"] is False
    assert completion.await_count == 1

    # After Alice's result is cached: Bob STILL gets 403/404 and cannot read Alice's cached output.
    bob_after = await client.post(endpoint, headers=_headers(BOB), json=body)
    assert bob_after.status_code in {403, 404}
    assert completion.await_count == 1
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_translation_does_not_mutate_run(reader_client, monkeypatch) -> None:
    """Running page translations (miss, cache hit, force) must never mutate persisted run data."""
    clear_page_translation_cache()
    client, repo, settings = reader_client
    raw = _contract_paper_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    run_id, att = await _register_run_attachment(client, repo, settings, raw)
    endpoint = f"/api/runs/{run_id}/reader/att-{att.id}/translation"

    before = copy.deepcopy(await repo.get_run(run_id))

    async def _ok_translate(_system: str, user: str, *_args: object, **_kwargs: object) -> str:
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

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_ok_translate))
    monkeypatch.setattr(api.app.state, "admit_reader_translate", AsyncMock())

    for payload in (
        {"page": 1, "source_sha256": digest},
        {"page": 1, "source_sha256": digest},
        {"page": 1, "source_sha256": digest, "force": True},
        {"page": 2, "source_sha256": digest},
    ):
        res = await client.post(endpoint, headers=_headers(ALICE), json=payload)
        assert res.status_code == 200, res.text

    assert (await repo.get_run(run_id)) == before
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_translation_quota_independent_from_research_creation(
    reader_client, monkeypatch
) -> None:
    """Exhausting page translation quota must not affect POST /api/runs quota and vice versa."""
    clear_page_translation_cache()
    client, repo, settings = reader_client
    raw = _contract_paper_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    run_id, att = await _register_run_attachment(client, repo, settings, raw)
    endpoint = f"/api/runs/{run_id}/reader/att-{att.id}/translation"

    monkeypatch.setattr(
        admission, "reader_translate_limiter", api._RateLimiter(max_calls=1, window_seconds=60)
    )
    monkeypatch.setattr(admission, "run_limiter", api._RateLimiter(max_calls=1, window_seconds=60))

    async def _ok_translate(_system: str, user: str, *_args: object, **_kwargs: object) -> str:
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

    completion = AsyncMock(side_effect=_ok_translate)
    monkeypatch.setattr(translation, "_complete", completion)

    # Spend the single page-translation quota unit on page 1; page 2 hits 429 with Retry-After.
    p1 = await client.post(
        endpoint, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest}
    )
    assert p1.status_code == 200, p1.text
    p2_limited = await client.post(
        endpoint, headers=_headers(ALICE), json={"page": 2, "source_sha256": digest}
    )
    assert p2_limited.status_code == 429
    assert p2_limited.json()["detail"]["code"] == "reader_translation_busy"
    assert p2_limited.headers.get("Retry-After") == "60"
    assert completion.await_count == 1

    # Research run creation still has its full independent allowance (1 allowed, 2nd limited).
    created = await client.post(
        "/api/runs", headers=_headers(ALICE), json={"query": "study example"}
    )
    assert created.status_code == 202, created.text
    second_run = await client.post(
        "/api/runs", headers=_headers(ALICE), json={"query": "another study"}
    )
    assert second_run.status_code == 429
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_reference_and_formula_blocks_never_sent_to_model(reader_client, monkeypatch) -> None:
    """Verbatim reference entries and display formulas must never appear in LLM payloads."""
    clear_page_translation_cache()
    client, repo, settings = reader_client
    raw = _contract_paper_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    run_id, att = await _register_run_attachment(client, repo, settings, raw)
    endpoint = f"/api/runs/{run_id}/reader/att-{att.id}/translation"

    submitted_payloads: list[dict] = []

    async def _capture(_system: str, user: str, *_args: object, **_kwargs: object) -> str:
        payload = json.loads(user)
        submitted_payloads.append(payload)
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{b['text']}"}
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_capture))
    monkeypatch.setattr(api.app.state, "admit_reader_translate", AsyncMock())

    r1 = await client.post(
        endpoint, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest}
    )
    r2 = await client.post(
        endpoint, headers=_headers(ALICE), json={"page": 2, "source_sha256": digest}
    )
    assert r1.status_code == 200, r1.text
    assert r2.status_code == 200, r2.text

    submitted_blocks = [block for payload in submitted_payloads for block in payload["blocks"]]
    assert submitted_blocks
    assert all(b["kind"] in {"heading", "prose", "caption"} for b in submitted_blocks)
    assert not any(
        b["kind"] in {"reference", "formula", "figure", "table"} for b in submitted_blocks
    )

    submitted_text = json.dumps(submitted_payloads, ensure_ascii=False)
    assert "Smith" not in submitted_text
    assert "Wagadarikar" not in submitted_text
    assert "y = Phi x + n" not in submitted_text

    # Verbatim formula and reference blocks remain present in response with empty translated string.
    assert any(
        b["kind"] == "formula" and b["verbatim"] is True and b["translated"] == ""
        for b in r1.json()["blocks"]
    )
    assert any(
        b["kind"] == "reference"
        and "Smith" in b["text"]
        and b["verbatim"] is True
        and b["translated"] == ""
        for b in r2.json()["blocks"]
    )
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_inline_quantities_and_equations_fidelity_contract(monkeypatch) -> None:
    """Reordered translations preserving quantities/citations succeed; altered digits fail 502."""
    clear_page_translation_cache()
    raw = _contract_paper_pdf()
    digest = hashlib.sha256(raw).hexdigest()

    reordered_spread = "参见 [3, 6]，宽度为 3.1 +- 0.2 um，其中 x = 2.3 x 10^-4 mm。"

    async def _reordered_faithful(
        _system: str, user: str, *_args: object, **_kwargs: object
    ) -> str:
        payload = json.loads(user)
        items = []
        for b in payload["blocks"]:
            text = b["text"]
            if "3.1" in text:
                items.append({"index": b["index"], "translated": reordered_spread})
            elif "38.4" in text:
                items.append(
                    {
                        "index": b["index"],
                        "translated": "在 28 个波段上，编码孔径重建达到 38.4 dB PSNR [12]。",
                    }
                )
            else:
                items.append({"index": b["index"], "translated": "1. 光谱感知模型"})
        return json.dumps({"translations": items}, ensure_ascii=False)

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_reordered_faithful))
    ok = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=digest),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    assert any(
        "[3, 6]" in b.translated and "3.1 +- 0.2 um" in b.translated and b.fidelity_note is None
        for b in ok.blocks
    )
    assert any(
        "38.4 dB" in b.translated and "[12]" in b.translated and b.fidelity_note is None
        for b in ok.blocks
    )

    # Fabricating a different digit (38.4 -> 83.4) must raise 502 and never populate _PAGE_CACHE.
    clear_page_translation_cache()

    async def _tampered(_system: str, user: str, *_args: object, **_kwargs: object) -> str:
        payload = json.loads(user)
        items = []
        for b in payload["blocks"]:
            text = b["text"]
            if "38.4" in text:
                items.append(
                    {
                        "index": b["index"],
                        "translated": "在 28 个波段上，编码孔径重建达到 83.4 dB PSNR [12]。",
                    }
                )
            elif "3.1" in text:
                items.append({"index": b["index"], "translated": reordered_spread})
            else:
                items.append({"index": b["index"], "translated": "1. 光谱感知模型"})
        return json.dumps({"translations": items}, ensure_ascii=False)

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_tampered))
    with pytest.raises(TranslationError) as exc_info:
        await translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=digest),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    assert (exc_info.value.status, exc_info.value.code) == (502, "reader_translation_incomplete")
    assert len(translation._PAGE_CACHE) == 0
    clear_page_translation_cache()
