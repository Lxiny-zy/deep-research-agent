"""A public content id must not unlock another principal's stored PDF through a run."""

from __future__ import annotations

import hashlib
from unittest.mock import AsyncMock

import pytest

from deep_research.models import ResearchResult
from deep_research.workbench import attachments as attachments_module
from deep_research.workbench import reader_translation
from deep_research.workbench.attachments import (
    Attachment,
    attachment_url,
    parse_attachment,
    register_reader_upload,
    save_original,
)
from deep_research.workbench.qa_reader_focus import ReaderQuestionContext, freeze_reader_focus
from deep_research.workbench.reader import ReaderError
from deep_research.workbench.slide_images import freeze_selected_images, source_image_catalog
from tests.fakes import verified_finding
from tests.test_paper_reader import ALICE, BOB, _headers, _paper_run, _pdf
from tests.test_paper_reader import reader_client as reader_client

ORIGINALS_SCRATCH_KEY = "attachment_originals"  # server-written registry key


async def _upload(client, raw: bytes, key: str = ALICE) -> dict:  # type: ignore[no-untyped-def]
    res = await client.post(
        "/api/attachments/file?filename=secret.pdf",
        content=raw,
        headers={**_headers(key), "Content-Type": "application/pdf"},
    )
    assert res.status_code == 201, res.text
    return res.json()["attachment"]


def _forged(attachment_id: str, **extra) -> dict:  # type: ignore[no-untyped-def]
    return {
        "id": attachment_id,
        "kind": "pdf",
        "stored": True,
        "size": 1,
        "char_count": 5,
        "filename": "x.pdf",
        "chunks": [{"ordinal": 0, "content": "dummy"}],
        **extra,
    }


async def _create(client, key: str, items: list[dict]):  # type: ignore[no-untyped-def]
    return await client.post(
        "/api/runs",
        headers=_headers(key),
        json={"template": "paperRead", "attachments": items, "clarified": True},
    )


@pytest.mark.asyncio
async def test_forged_stored_attachment_cannot_read_another_users_pdf(reader_client, monkeypatch):
    client, repo, _settings = reader_client
    raw = _pdf("Alice private manuscript on coded aperture imaging.")
    alice = await _upload(client, raw)
    created = await _create(client, BOB, [_forged(alice["id"])])
    assert created.is_success, created.text
    run_id = created.json()["run_id"]
    document_id = f"att-{alice['id']}"

    view = await client.get(f"/api/runs/{run_id}/reader", headers=_headers(BOB))
    assert view.json()["documents"][0]["pdf"] is False
    pdf = await client.get(f"/api/runs/{run_id}/reader/{document_id}/pdf", headers=_headers(BOB))
    assert pdf.status_code == 404 and raw not in pdf.content

    complete = AsyncMock(return_value="{}")
    monkeypatch.setattr(reader_translation, "_complete", complete)
    translated = await client.post(
        f"/api/runs/{run_id}/reader/{document_id}/translation",
        headers=_headers(BOB),
        json={"page": 1, "source_sha256": hashlib.sha256(raw).hexdigest()},
    )
    assert translated.status_code == 404
    complete.assert_not_awaited()

    detail = await repo.get_run(run_id)
    scratch = detail.orchestration.checkpoint["scratch"]
    assert scratch["attachments"][0]["stored"] is False
    assert scratch[ORIGINALS_SCRATCH_KEY] == {}
    context = ReaderQuestionContext(
        document_id=document_id, source_sha256=hashlib.sha256(raw).hexdigest(), page=1
    )
    with pytest.raises(ReaderError):
        await freeze_reader_focus(detail, _settings, context)


@pytest.mark.asyncio
async def test_forged_attachment_with_image_regions_is_rejected(reader_client):
    client, _repo, _settings = reader_client
    alice = await _upload(client, _pdf("Figure 1. Private apparatus."))
    region = {"page": 1, "figure_label": "Figure 1", "bounds": [0.1, 0.1, 0.9, 0.9]}
    created = await _create(client, BOB, [_forged(alice["id"], image_regions=[region])])
    assert created.status_code == 422
    assert created.json()["detail"]["code"] == "invalid_attachment"


@pytest.mark.asyncio
async def test_owner_upload_reads_normally_and_server_size_replaces_client_claim(reader_client):
    client, repo, _settings = reader_client
    raw = _pdf("Own manuscript.")
    alice = await _upload(client, raw)
    created = await _create(client, ALICE, [{**alice, "size": 1}])
    assert created.is_success, created.text
    run_id = created.json()["run_id"]
    pdf = await client.get(
        f"/api/runs/{run_id}/reader/att-{alice['id']}/pdf", headers=_headers(ALICE)
    )
    assert pdf.status_code == 200 and pdf.content == raw
    detail = await repo.get_run(run_id)
    scratch = detail.orchestration.checkpoint["scratch"]
    assert scratch["attachments"][0]["size"] == len(raw)
    assert scratch[ORIGINALS_SCRATCH_KEY][alice["id"]] == {
        "owner": "alice", "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw),
    }
    # Bob cannot reach Alice's run at all (run ownership is still the first gate).
    other = await client.get(
        f"/api/runs/{run_id}/reader/att-{alice['id']}/pdf", headers=_headers(BOB)
    )
    assert other.status_code == 404


@pytest.mark.asyncio
async def test_legacy_runs_need_the_run_owners_upload_registration(reader_client):
    client, repo, settings = reader_client
    raw = _pdf("Legacy manuscript.")
    alice = Attachment.model_validate(await _upload(client, raw))
    path = f"/reader/att-{alice.id}/pdf"

    # Legacy run (no server registry) owned by the uploader: still readable.
    own = await _paper_run(repo, settings, attachments=[alice], owner="alice")
    assert (await client.get(f"/api/runs/{own}{path}", headers=_headers(ALICE))).content == raw

    # A forged legacy run created before the fix by someone else stays closed.
    forged = await _paper_run(repo, settings, attachments=[alice], owner="bob")
    blocked = await client.get(f"/api/runs/{forged}{path}", headers=_headers(BOB))
    assert blocked.status_code == 404

    # Uploaded before upload registration existed: closed until the owner re-uploads once.
    old_raw = _pdf("Upload from before registration.")
    old = (await parse_attachment(old_raw, "old.pdf")).model_copy(update={"stored": True})
    save_original(settings, old.id, old_raw)
    legacy = await _paper_run(repo, settings, attachments=[old], owner="alice")
    old_path = f"/api/runs/{legacy}/reader/att-{old.id}/pdf"
    missing = await client.get(old_path, headers=_headers(ALICE))
    assert missing.status_code == 404 and "重新上传" in missing.json()["detail"]["message"]
    await _upload(client, old_raw)
    assert (await client.get(old_path, headers=_headers(ALICE))).content == old_raw


async def _figure_pdf(settings):  # type: ignore[no-untyped-def]
    import fitz

    with fitz.open() as pdf:
        page = pdf.new_page(width=420, height=500)
        page.insert_text((40, 50), "Figure 1. Experimental apparatus.")
        raw = pdf.tobytes()
    attachment = await parse_attachment(raw, "experiment.pdf")
    save_original(settings, attachment.id, raw)
    register_reader_upload(settings, "alice", attachment.id, raw)
    attachment.stored = True
    url = attachment_url(attachment.id, attachment.chunks[0].ordinal)
    finding = verified_finding(
        "Figure 1 shows the apparatus.", url, "Figure 1. Experimental apparatus."
    )
    return raw, attachment, [ResearchResult(sub_question="Apparatus", findings=[finding])], finding


async def test_slide_crops_require_the_server_registry(tmp_path):
    from deep_research.config import Settings
    from deep_research.workbench.slide_content import SlideDeck
    from deep_research.workbench.support import evidence_id

    settings = Settings(artifact_root=str(tmp_path))
    raw, attachment, results, finding = await _figure_pdf(settings)
    deck = SlideDeck.model_validate({
        "title": "X",
        "slides": [{
            "title": "Apparatus", "bullets": [], "notes": "Explain the apparatus.",
            "citations": [1],
            "image": {"finding_id": evidence_id(finding), "figure_label": "Figure 1"},
        }],
    })
    legacy = {"attachments": [attachment.model_dump(mode="json")]}
    assert source_image_catalog(results, legacy) == []
    forged = {
        **legacy,
        ORIGINALS_SCRATCH_KEY: {attachment.id: {
            "owner": "bob", "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw),
        }},
    }
    with pytest.raises(ValueError, match="重新上传"):
        freeze_selected_images(deck, results, forged, settings)
    owned = {
        **legacy,
        ORIGINALS_SCRATCH_KEY: {attachment.id: {
            "owner": "alice", "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw),
        }},
    }
    registry = freeze_selected_images(deck, results, owned, settings)
    assert next(iter(registry["documents"].values()))["sha256"] == hashlib.sha256(raw).hexdigest()


async def test_abstract_reparse_reads_only_the_owners_registered_original(tmp_path, monkeypatch):
    from deep_research.config import Settings
    from deep_research.workbench import content_revision, paper_abstract

    settings = Settings(artifact_root=str(tmp_path))
    raw, attachment, _results, _finding = await _figure_pdf(settings)
    monkeypatch.setattr(paper_abstract, "prepare_abstracts", AsyncMock(return_value=False))
    reparse = AsyncMock(side_effect=AssertionError("must not reparse a foreign original"))
    monkeypatch.setattr(attachments_module, "parse_attachment", reparse)
    scratch = {"attachments": [{**attachment.model_dump(mode="json"), "size": len(raw)}]}
    await content_revision._refresh_missing_abstracts(scratch, settings, "bob")
    reparse.assert_not_awaited()
