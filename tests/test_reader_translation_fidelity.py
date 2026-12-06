"""Regression tests for BE-READ-01: page translation numeric/citation/language fidelity gate."""

from __future__ import annotations

import base64
import hashlib
import json
import re
from unittest.mock import AsyncMock

import pymupdf
import pytest

from deep_research import api
from deep_research.config import Settings
from deep_research.workbench import reader_translation as translation
from deep_research.workbench.attachments import Attachment
from deep_research.workbench.reader_translation import (
    ReaderPageTranslateRequest,
    _extract_page_translation_entries,
    _fidelity_check,
    clear_page_translation_cache,
    translate_reader_page,
)
from deep_research.workbench.translation_page import TranslationError
from tests.test_paper_reader import ALICE, _headers, _paper_run
from tests.test_paper_reader import reader_client as reader_client
from tests.test_pdf_reader_lookup import _rich_academic_pdf


def _three_block_academic_pdf() -> bytes:
    """Three-block page with distinct numbers and citations for targeted 1-shot repair checks."""
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text((48, 72), "1. Introduction", fontsize=12, fontname="hebo")
        page.insert_text(
            (48, 108),
            "Coded aperture imaging achieves 39.1 dB PSNR across 28 spectral bands [12].",
            fontsize=10,
            fontname="tiro",
        )
        page.insert_text(
            (48, 156),
            "Table 1. Quantitative benchmark comparison across methods.",
            fontsize=9.5,
            fontname="tiro",
        )
        return doc.tobytes()


@pytest.mark.asyncio
async def test_fabricated_digits_trigger_repair_then_502(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_page_translation_cache()
    raw = _three_block_academic_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    calls: list[dict] = []

    async def _always_tamper(_system: str, user: str, *_args: object, **_kwargs: object) -> str:
        payload = json.loads(user)
        calls.append(payload)
        items = []
        for b in payload["blocks"]:
            idx = b["index"]
            text = b["text"]
            if "Table 1" in text:
                items.append({"index": idx, "translated": "表 9. 各方法定量基准对比。"})
            elif "39.1" in text:
                items.append(
                    {
                        "index": idx,
                        "translated": "编码孔径成像在 28 个光谱波段上达到 93.1 dB PSNR [12]。",
                    }
                )
            else:
                items.append({"index": idx, "translated": "1. 引言"})
        return json.dumps({"translations": items}, ensure_ascii=False)

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_always_tamper))
    with pytest.raises(TranslationError) as exc_info:
        await translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=digest),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    assert (exc_info.value.status, exc_info.value.code) == (502, "reader_translation_incomplete")
    # Initial batch + 1 bounded targeted repair for the 2 tampered blocks, then strict 502.
    assert len(calls) == 2
    assert len(calls[1]["blocks"]) == 2
    assert len(translation._PAGE_CACHE) == 0

    # If the 1-shot repair corrects the numbers, translation succeeds and caches cleanly.
    calls.clear()

    async def _tamper_once_then_fix(
        _system: str, user: str, *_args: object, **_kwargs: object
    ) -> str:
        payload = json.loads(user)
        calls.append(payload)
        is_repair = len(calls) > 1
        items = []
        for b in payload["blocks"]:
            idx = b["index"]
            text = b["text"]
            if "Table 1" in text:
                tr = "表 1. 各方法定量基准对比。" if is_repair else "表 9. 各方法定量基准对比。"
                items.append({"index": idx, "translated": tr})
            elif "39.1" in text:
                items.append(
                    {
                        "index": idx,
                        "translated": "编码孔径成像在 28 个光谱波段上达到 39.1 dB PSNR [12]。",
                    }
                )
            else:
                items.append({"index": idx, "translated": "1. 引言"})
        return json.dumps({"translations": items}, ensure_ascii=False)

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_tamper_once_then_fix))
    repaired_res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=digest),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    assert len(calls) == 2
    assert any(b.translated == "表 1. 各方法定量基准对比。" for b in repaired_res.blocks)
    assert len(translation._PAGE_CACHE) == 1
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_english_echo_is_incomplete_502(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_page_translation_cache()
    raw = _three_block_academic_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    calls: list[list[int]] = []

    async def _echo_english(_system: str, user: str, *_args: object, **_kwargs: object) -> str:
        payload = json.loads(user)
        calls.append([b["index"] for b in payload["blocks"]])
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": b["text"]} for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_echo_english))
    with pytest.raises(TranslationError) as exc_info:
        await translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=digest),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    assert (exc_info.value.status, exc_info.value.code) == (502, "reader_translation_incomplete")
    # Substantive English blocks (2 blocks <= cap 3) trigger 1-shot repair then fail 502.
    assert len(calls) == 2
    assert len(translation._PAGE_CACHE) == 0

    # Full-page echo exceeding repair cap (4 substantive blocks on 5-block page) fails 502 at once.
    rich = _rich_academic_pdf()
    rich_digest = hashlib.sha256(rich).hexdigest()
    calls.clear()
    with pytest.raises(TranslationError) as rich_exc:
        await translate_reader_page(
            rich,
            ReaderPageTranslateRequest(page=1, source_sha256=rich_digest),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    assert (rich_exc.value.status, rich_exc.value.code) == (502, "reader_translation_incomplete")
    assert len(calls) == 1
    assert len(translation._PAGE_CACHE) == 0


@pytest.mark.asyncio
async def test_missing_digit_like_3d_is_delivered_with_note(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clear_page_translation_cache()
    with pymupdf.open() as doc:
        page = doc.new_page(width=600, height=800)
        page.insert_text(
            (48, 80),
            "Snapshot imaging compresses a 3D spectral cube into measurements [12].",
            fontsize=10,
            fontname="tiro",
        )
        page.insert_text(
            (48, 128),
            "Training uses 10,000 patches with gain -3.5 dB and SSIM .968.",
            fontsize=10,
            fontname="tiro",
        )
        raw = doc.tobytes()
    digest = hashlib.sha256(raw).hexdigest()

    completion = AsyncMock(
        return_value=json.dumps(
            {
                "translations": [
                    {
                        "index": 0,
                        "translated": "快照成像将三维光谱立方体压缩为测量值。",
                    },
                    {
                        "index": 1,
                        "translated": "训练使用 10000 个图像块，增益为 −3.5 dB，SSIM 为 0.968。",
                    },
                ]
            },
            ensure_ascii=False,
        )
    )
    monkeypatch.setattr(translation, "_complete", completion)

    res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=digest),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    # Soft omissions (3D -> 三维, [12]) return 200 with fidelity_note and no extra repair call.
    assert completion.await_count == 1
    b0, b1 = res.blocks[0], res.blocks[1]
    assert b0.translated == "快照成像将三维光谱立方体压缩为测量值。"
    assert b0.fidelity_note is not None
    assert "3D" in b0.fidelity_note
    assert "[12]" in b0.fidelity_note
    # Normalized comma (10,000 == 10000), minus (-3.5 == −3.5), leading dot (.968 == 0.968) -> None.
    assert b1.fidelity_note is None
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_swapped_indices_with_different_numbers_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clear_page_translation_cache()
    raw = _rich_academic_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    calls = 0

    async def _cyclic_swap(_system: str, user: str, *_args: object, **_kwargs: object) -> str:
        nonlocal calls
        calls += 1
        blocks = json.loads(user)["blocks"]
        texts = [b["text"] for b in blocks]
        shifted = texts[1:] + texts[:1]
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": f"译文：{t}"}
                    for b, t in zip(blocks, shifted, strict=True)
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", _cyclic_swap)
    with pytest.raises(TranslationError) as exc_info:
        await translate_reader_page(
            raw,
            ReaderPageTranslateRequest(page=1, source_sha256=digest),
            Settings(llm_api_key="test-key"),
            catalog=None,
        )
    assert (exc_info.value.status, exc_info.value.code) == (502, "reader_translation_incomplete")
    # Initial batch + 1 bounded repair, still mismatched -> 502 and never cached.
    assert calls == 2
    assert len(translation._PAGE_CACHE) == 0


@pytest.mark.asyncio
async def test_repair_payload_carries_keep_anchors(monkeypatch: pytest.MonkeyPatch) -> None:
    clear_page_translation_cache()
    raw = _three_block_academic_pdf()
    digest = hashlib.sha256(raw).hexdigest()
    seen_systems: list[str] = []
    seen_payloads: list[dict] = []

    async def _inspect_repair(system: str, user: str, *_args: object, **_kwargs: object) -> str:
        seen_systems.append(system)
        payload = json.loads(user)
        seen_payloads.append(payload)
        if len(seen_payloads) == 1:
            # Tamper block 1 (39.1 -> 99.1) to force targeted repair of block 1.
            items = []
            for b in payload["blocks"]:
                if "39.1" in b["text"]:
                    items.append(
                        {
                            "index": b["index"],
                            "translated": "编码孔径成像在 28 个波段达到 99.1 dB [12]。",
                        }
                    )
                elif "Table 1" in b["text"]:
                    items.append({"index": b["index"], "translated": "表 1. 定量基准对比。"})
                else:
                    items.append({"index": b["index"], "translated": "1. 引言"})
            return json.dumps({"translations": items}, ensure_ascii=False)
        return json.dumps(
            {
                "translations": [
                    {
                        "index": b["index"],
                        "translated": "编码孔径成像在 28 个光谱波段达到 39.1 dB PSNR [12]。",
                    }
                    for b in payload["blocks"]
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", _inspect_repair)
    res = await translate_reader_page(
        raw,
        ReaderPageTranslateRequest(page=1, source_sha256=digest),
        Settings(llm_api_key="test-key"),
        catalog=None,
    )
    assert len(seen_payloads) == 2
    repair_blocks = seen_payloads[1]["blocks"]
    assert len(repair_blocks) == 1
    keep = repair_blocks[0]["keep"]
    assert "39.1" in keep
    assert "28" in keep
    assert "[12]" in keep
    assert any("阿拉伯数字" in s for s in seen_systems)
    assert any("39.1 dB" in b.translated for b in res.blocks)
    clear_page_translation_cache()


@pytest.mark.asyncio
async def test_http_route_rejects_all_three_tamper_modes_with_502_and_zero_cache(
    reader_client: tuple,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clear_page_translation_cache()
    client, repo, settings = reader_client
    raw = _three_block_academic_pdf()
    digest = hashlib.sha256(raw).hexdigest()

    uploaded = await client.post(
        "/api/attachments",
        headers=_headers(ALICE),
        json={
            "filename": "fidelity-gate.pdf",
            "mime_type": "application/pdf",
            "data_base64": base64.b64encode(raw).decode(),
        },
    )
    assert uploaded.status_code == 201, uploaded.text
    att = Attachment.model_validate(uploaded.json()["attachment"])
    run_id = await _paper_run(repo, settings, attachments=[att])
    url = f"/api/runs/{run_id}/reader/att-{att.id}/translation"
    monkeypatch.setattr(api.app.state, "admit_reader_translate", AsyncMock())

    # Mode 1: Digits tampered (Table 1 -> 表 9, 39.1 -> 99.9)
    async def _mode_tamper(_s: str, user: str, *_a: object, **_k: object) -> str:
        blocks = json.loads(user)["blocks"]
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": re.sub(r"\d", "9", "译文：" + b["text"])}
                    for b in blocks
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_mode_tamper))
    r1 = await client.post(url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest})
    assert r1.status_code == 502
    assert r1.json()["detail"]["code"] == "reader_translation_incomplete"
    assert len(translation._PAGE_CACHE) == 0

    # Mode 2: English echo
    async def _mode_echo(_s: str, user: str, *_a: object, **_k: object) -> str:
        blocks = json.loads(user)["blocks"]
        return json.dumps(
            {"translations": [{"index": b["index"], "translated": b["text"]} for b in blocks]},
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_mode_echo))
    r2 = await client.post(url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest})
    assert r2.status_code == 502
    assert r2.json()["detail"]["code"] == "reader_translation_incomplete"
    assert len(translation._PAGE_CACHE) == 0

    # Mode 3: Block index misalignment
    async def _mode_swap(_s: str, user: str, *_a: object, **_k: object) -> str:
        blocks = json.loads(user)["blocks"]
        texts = [b["text"] for b in blocks]
        shifted = texts[1:] + texts[:1]
        return json.dumps(
            {
                "translations": [
                    {"index": b["index"], "translated": "译文：" + t}
                    for b, t in zip(blocks, shifted, strict=True)
                ]
            },
            ensure_ascii=False,
        )

    monkeypatch.setattr(translation, "_complete", AsyncMock(side_effect=_mode_swap))
    r3 = await client.post(url, headers=_headers(ALICE), json={"page": 1, "source_sha256": digest})
    assert r3.status_code == 502
    assert r3.json()["detail"]["code"] == "reader_translation_incomplete"
    assert len(translation._PAGE_CACHE) == 0
    clear_page_translation_cache()


def test_fidelity_check_formula_exemption_caption_swap_and_duplicate_index_guard() -> None:
    # Inline formula + URL with < 4 prose Latin words should not false-positive as English echo.
    hard_math, soft_math = _fidelity_check(
        "See $x_{min} + y_{max} = z_{opt} + w_{ref}$ at https://example.org/spec.",
        "$x_{min} + y_{max} = z_{opt} + w_{ref}$ (https://example.org/spec)",
    )
    assert hard_math == []
    assert soft_math == []

    # Swapping Fig. 1 and Table 1 captions (same digit 1!) is caught by caption_kind_mismatch.
    hard_fig_to_table, _ = _fidelity_check(
        "Fig. 1. Reconstruction PSNR curve.",
        "表 1. 重建 PSNR 曲线。",
    )
    assert "caption_kind_mismatch" in hard_fig_to_table

    hard_table_to_fig, _ = _fidelity_check(
        "Table 1. Quantitative benchmark.",
        "图 1. 定量基准。",
    )
    assert "caption_kind_mismatch" in hard_table_to_fig

    # Conflicting duplicate indices in model JSON array drop the collided index.
    collided = _extract_page_translation_entries(
        json.dumps(
            [
                {"index": 0, "translated": "1. 引言"},
                {"index": 0, "translated": "表 1. 被错挂到编号 0 的译文"},
            ],
            ensure_ascii=False,
        )
    )
    assert 0 not in collided
