"""Only server-extracted, versioned PDF text may ground a focused reader question."""

from __future__ import annotations

import asyncio
import hashlib
import re
from unittest.mock import AsyncMock

import pytest

from deep_research import api
from deep_research.models import ExtractedFindingList
from deep_research.orchestrator import DeepResearchAgent
from deep_research.workbench import qa_api
from deep_research.workbench.qa_requests import MemoryQaRequests
from tests.fakes import FakeLLM, FakeSearch
from tests.test_paper_reader import ALICE, BOB, _headers
from tests.test_paper_reader import reader_client as reader_client
from tests.test_pdf_reader_lookup import _upload

NOTE = "不是原文中的值：888 秒"


def test_saved_selection_from_before_layout_digests_is_read_without_rebinding():
    from deep_research.workbench.qa_reader_focus import (
        ReaderQuestionContext,
        read_reader_focus,
        saved_reader_context,
    )
    from deep_research.workbench.support import digest

    # Build the previous wire format explicitly, rather than using the current snapshot writer.
    selection = {
        "document_id": "paper-0",
        "source_sha256": "a" * 64,
        "page": 2,
        "paragraph_index": 1,
    }
    wire = {**selection, "selected_translation": NOTE}
    old = {
        "run": "r-previous",
        "selection": selection,
        "note_hash": digest(NOTE),
        "source": {
            "url": "https://example.org/paper.pdf#page=2",
            "content": "Original frozen excerpt.",
        },
    }
    snapshot = {**old, "checksum": digest(old)}
    ctx = saved_reader_context({"reader_context": wire, "_reader_focus": snapshot})
    assert ctx is not None and ctx.wire() == wire
    assert read_reader_focus(snapshot, "r-previous", ctx).content == "Original frozen excerpt."
    with pytest.raises(ValueError):
        read_reader_focus(
            snapshot, "r-previous", ReaderQuestionContext(**wire, layout_sha256="b" * 64)
        )


class Model(FakeLLM):
    def __init__(self):
        super().__init__()
        self.extract = []
        self.drafts = []

    async def parse(self, system, user, schema, **kw):
        if schema is ExtractedFindingList:
            self.extract.append(str(user))
            url = re.search(r"https://workspace.invalid/attachments/[^\s)）\]]+", str(user))[0]
            return schema(
                findings=[
                    {
                        "statement": "Signal: 38.4 dB",
                        "source_url": url,
                        "evidence_quote": "Signal: 38.4 dB",
                        "confidence": 0.99,
                    }
                ]
            )
        return await super().parse(system, user, schema, **kw)

    async def stream(self, system, user, **kw):
        self.drafts.append(str(user))
        yield "Signal: 38.4 dB [1]."


@pytest.fixture
async def bound(reader_client, monkeypatch):
    client, repo, settings = reader_client
    raw, run, path = await _upload(client, repo, settings)
    await repo.set_status(run, "done")
    c = await client.post("/api/qa/conversations", headers=_headers(ALICE), json={"run_id": run})
    cid = c.json()["id"]
    model = Model()

    async def build(_app, settings, **_):
        return DeepResearchAgent(settings, llm=model, search_tool=FakeSearch()), None

    monkeypatch.setattr(qa_api, "_build_agent", build)
    context = {
        "document_id": path.rsplit("/", 1)[1],
        "source_sha256": hashlib.sha256(raw).hexdigest(),
        "page": 1,
    }
    return client, f"/api/qa/conversations/{cid}/messages", context, model


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "verified,index,anchored",
    [(False, 0, False), (False, None, False), (True, 0, False), (True, 0, True)],
)
async def test_snapshot_and_note_reach_right_parts_of_actual_model_input(
    bound, verified, index, anchored
):
    client, path, ctx, model = bound
    if anchored:
        from deep_research.workbench.translation_page import layout_digest, page_blocks
        from tests.test_pdf_reader_lookup import _paper

        ctx["layout_sha256"] = layout_digest(page_blocks(_paper(), ctx["page"]))
    if index is not None:
        ctx.update(paragraph_index=index, selected_translation=NOTE)
    body = {
        "query": "What signal was recorded?",
        "request_id": "focus-qa-one",
        "answer_mode": "verified" if verified else "direct",
        "reader_context": ctx,
    }
    response = await client.post(path, headers=_headers(ALICE), json=body)
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["evidence"], result["thoughts"]
    assert model.drafts and "38.4 dB" in model.drafts[0]
    assert (
        result["query"] == body["query"]
        and result["request_payload"]["reader_context"]["page"] == 1
    )
    assert "_reader_focus" not in result["request_payload"]
    quotes = " ".join(e["evidence_quote"] for e in result["evidence"])
    assert NOTE not in quotes and "38.4 dB" in quotes
    assert all(
        "#page=1&source_sha256=" + ctx["source_sha256"] in e["source_url"]
        for e in result["evidence"]
    )
    if anchored:
        assert all(
            "&layout_sha256=" + ctx["layout_sha256"] in e["source_url"] for e in result["evidence"]
        )
    assert all("References" not in p for p in model.drafts)
    if index is not None:
        assert NOTE in model.drafts[0]
        assert "65 ms" not in model.drafts[0]
        assert all("&paragraph=1" in e["source_url"] for e in result["evidence"])
        assert all(NOTE not in prompt and "65 ms" not in prompt for prompt in model.extract)
    else:
        assert "65 ms" in quotes
    builds = len(model.drafts)
    replay = await client.post(path, headers=_headers(ALICE), json=body)
    assert replay.json()["id"] == result["id"] and len(model.drafts) == builds
    changed = await client.post(
        path, headers=_headers(ALICE), json={**body, "reader_context": {**ctx, "page": 2}}
    )
    assert changed.status_code == 409 and len(model.drafts) == builds


@pytest.mark.asyncio
async def test_no_arbitrary_digest_page_segment_or_unbound_conversation(bound, monkeypatch):
    client, path, ctx, _ = bound
    spend = AsyncMock(side_effect=AssertionError("must reject before model construction"))
    monkeypatch.setattr(qa_api, "_build_agent", spend)
    for delta, status in [
        ({"source_sha256": "b" * 64}, 409),
        ({"paragraph_index": 0, "layout_sha256": "c" * 64}, 409),
        ({"page": 3}, 422),
        ({"page": 17}, 422),
        ({"document_id": "paper-9"}, 404),
        ({"paragraph_index": 30}, 422),
        ({"selected_translation": "a" * 1001}, 422),
        ({"text": "forged source"}, 422),
    ]:
        res = await client.post(
            path, headers=_headers(ALICE), json={"query": "What?", "reader_context": ctx | delta}
        )
        assert res.status_code == status, res.text
    res = await client.post(
        path, headers=_headers(BOB), json={"query": "What?", "reader_context": ctx}
    )
    assert res.status_code == 404
    standalone = await client.post("/api/qa/conversations", headers=_headers(ALICE), json={})
    res = await client.post(
        f"/api/qa/conversations/{standalone.json()['id']}/messages",
        headers=_headers(ALICE),
        json={"query": "What?", "reader_context": ctx},
    )
    assert res.status_code == 422
    spend.assert_not_awaited()


@pytest.mark.asyncio
async def test_resume_inherits_frozen_text_not_browser_or_reopened_file(bound, monkeypatch):
    client, path, ctx, model = bound
    ctx.update(paragraph_index=0, selected_translation=NOTE)
    original = MemoryQaRequests.checkpoint

    async def save_then_cancel(self, cid, rid, owner, state):
        accepted = await original(self, cid, rid, owner, state)
        if accepted and state["stage"] == "draft":
            await self.cancel(cid, rid)
            raise asyncio.CancelledError()
        return accepted

    monkeypatch.setattr(MemoryQaRequests, "checkpoint", save_then_cancel)
    question = {"query": "What signal was recorded?", "answer_mode": "verified"}
    r = await client.post(
        path,
        headers=_headers(ALICE),
        json={**question, "reader_context": ctx, "request_id": "focus-stop"},
    )
    assert r.status_code == 201, r.text
    parent = r.json()
    assert parent["status"] == "cancelled" and parent["recovery"]["available"], parent
    monkeypatch.setattr(MemoryQaRequests, "checkpoint", original)
    monkeypatch.setattr(
        qa_api,
        "freeze_reader_focus",
        AsyncMock(side_effect=AssertionError("never reopen original")),
    )
    continuation = {**question, "resume_message_id": parent["id"], "request_id": "focus-resume"}
    forbidden = await client.post(
        path, headers=_headers(ALICE), json={**continuation, "reader_context": ctx | {"page": 2}}
    )
    assert forbidden.status_code == 409
    resumed = await client.post(path, headers=_headers(ALICE), json=continuation)
    assert resumed.status_code == 201, resumed.text
    assert resumed.json()["request_payload"]["reader_context"] == ctx
    assert len(model.drafts) == 1 and len(model.extract) == 1


@pytest.mark.asyncio
async def test_revision_pins_parent_page_and_rejects_tampered_private_snapshot(bound, monkeypatch):
    client, path, ctx, model = bound
    ctx.update(paragraph_index=0, selected_translation=NOTE)
    api.app.state.settings.quality = {"max_revisions": 0, "qa_claim_max_revisions": 0}

    async def wrong_draft(system, user, **kw):
        model.drafts.append(str(user))
        yield "Signal: 38.4 dB [1].\n\nSignal: 999999 dB [1]."

    monkeypatch.setattr(model, "stream", wrong_draft)
    body = {
        "query": "What signal was recorded?",
        "reader_context": ctx,
        "answer_mode": "verified",
        "request_id": "original-focus",
    }
    r = await client.post(path, headers=_headers(ALICE), json=body)
    assert r.status_code == 201, r.text
    parent = r.json()
    assert parent["status"] == "fallback" and parent["revision"]["available"], parent
    restore = AsyncMock(side_effect=AssertionError("cannot re-open or re-extract original"))
    monkeypatch.setattr(qa_api, "freeze_reader_focus", restore)
    changed = {
        **body,
        "revision_message_id": parent["id"],
        "reader_context": ctx | {"paragraph_index": 1},
        "request_id": "wrong-revision",
    }
    assert (await client.post(path, headers=_headers(ALICE), json=changed)).status_code == 409
    revision = path + "/" + parent["id"] + "/revise"
    r = await client.post(revision, headers=_headers(ALICE), json={"request_id": "focus-revise"})
    assert r.status_code == 201, r.text
    assert r.json()["request_payload"]["reader_context"] == ctx
    assert len(model.extract) == 1 and len(model.drafts) == 1
    cid = path.split("/")[-2]
    old = (await api.app.state.qa_store.get(cid)).messages[0]
    old.request_payload["reader_context"]["selected_translation"] = "edited note"
    edited = await client.post(
        revision, headers=_headers(ALICE), json={"request_id": "edited-note"}
    )
    assert edited.status_code == 409
    old.request_payload["reader_context"]["selected_translation"] = NOTE
    old.request_payload["_reader_focus"]["source"]["content"] = "not the frozen page"
    refused = await client.post(
        revision, headers=_headers(ALICE), json={"request_id": "corrupt-focus"}
    )
    assert refused.status_code == 409
    del old.request_payload["reader_context"]
    lost = await client.post(
        revision, headers=_headers(ALICE), json={"request_id": "missing-context"}
    )
    assert lost.status_code == 409
    restore.assert_not_awaited()
