"""New paper work carries explicit source material; historical checkpoints retain their meaning."""

import pytest

from deep_research import api
from deep_research.workbench.contract import (
    PAPER_TEXT_LIMIT,
    TaskContract,
    build_contract,
    pasted_paper_text,
)
from deep_research.workbench.templates import get_template
from tests.test_paper_reader import ALICE, _headers
from tests.test_paper_reader import reader_client as reader_client


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["peerReview", "paperRead"])
async def test_long_instructions_never_register_as_material(reader_client, kind):
    client, repo, _ = reader_client
    # No keyword/prefix heuristic: even an imperative-free long input is not a paper.
    data = {
        "template": kind,
        "query": "Statistical comparisons and replicability are central. " * 8,
    }
    preview = await client.post("/api/templates/contract", headers=_headers(ALICE), json=data)
    assert preview.status_code == 200 and preview.json()["pasted_paper_chars"] == 0
    run = await client.post("/api/runs", headers=_headers(ALICE), json=data)
    assert run.status_code == 422 and run.json()["detail"]["code"] == "paper_required"
    assert await repo.list_runs() == []


@pytest.mark.asyncio
@pytest.mark.parametrize("size", [2000, 2001, 3000, PAPER_TEXT_LIMIT, PAPER_TEXT_LIMIT + 1])
async def test_explicit_body_has_one_limit_and_exact_evidence(reader_client, size):
    client, repo, _ = reader_client
    # Instructions and the DOI printed inside the material must not become evidence/extra downloads.
    paper = (
        "Abstract: Possible explanations for the control outcome. https://example.invalid/ref. "
        * 2600
    )[: size - 3] + "END"
    data = {"template": "peerReview", "query": "请关注实验的可复现性。", "paper_text": paper}
    preview = await client.post("/api/templates/contract", headers=_headers(ALICE), json=data)
    run = await client.post("/api/runs", headers=_headers(ALICE), json=data)
    if size > PAPER_TEXT_LIMIT:
        assert preview.status_code == run.status_code == 422
        assert await repo.list_runs() == []
        return
    assert (preview.status_code, run.status_code) == (200, 202)
    detail = await repo.get_run(run.json()["run_id"])
    assert detail.orchestration.checkpoint["scratch"]["task_contract"]["paper_text"] == paper
    contract = preview.json()
    assert contract["pasted_paper_chars"] == size and contract["papers"] == []
    assert "END" not in contract["rendered"] and "paper_text" not in contract
    view = await client.get(
        "/api/runs/" + run.json()["run_id"] + "/reader/pasted/passages", headers=_headers(ALICE)
    )
    assert view.is_success and not view.json()["truncated"]
    assert "".join(p["content"].strip() for p in view.json()["passages"]).replace(
        " ", ""
    ) == paper.replace(" ", "")


@pytest.mark.asyncio
async def test_ambiguous_overlong_query_is_rejected_in_preview_and_submit(reader_client):
    client, *_ = reader_client
    for route in ("/api/templates/contract", "/api/runs"):
        res = await client.post(
            route, headers=_headers(ALICE), json={"template": "peerReview", "query": "x" * 2001}
        )
        assert res.status_code == 422 and "paper_text" in res.text


def test_legacy_contract_replay_and_request_identity():
    text = "An old frozen observation. " * 10
    new = build_contract(get_template("paperRead"), text)
    assert not pasted_paper_text(new)
    historical = TaskContract.model_validate(new.model_dump(exclude={"paper_text"}))
    assert pasted_paper_text(historical) == text.strip()

    def make(p):
        return api.CreateRunRequest(template="peerReview", query="Review", paper_text=p)

    assert api._run_request_hash(make("source A")) != api._run_request_hash(make("source B"))


@pytest.mark.asyncio
async def test_paste_and_uploaded_material_stay_distinct_and_idempotent(reader_client):
    client, repo, _ = reader_client
    headers = _headers(ALICE)
    uploaded = await client.post(
        "/api/attachments/file?filename=observations.txt",
        headers=headers,
        content=b"Independent measurements of the control group.",
    )
    assert uploaded.status_code == 201
    at = uploaded.json()["attachment"]
    text = "Each experimental unit was observed twice."
    data = {"template": "peerReview", "attachments": [at], "paper_text": text}
    key = {**headers, "Idempotency-Key": "two-independent-documents"}
    run = await client.post("/api/runs", headers=key, json=data)
    assert run.status_code == 202
    again = await client.post("/api/runs", headers=key, json=data)
    assert again.is_success and again.json() == run.json()
    changed = await client.post(
        "/api/runs", headers=key, json={**data, "paper_text": text + " More observations."}
    )
    assert changed.status_code == 409 and len(await repo.list_runs()) == 1
    base = "/api/runs/" + run.json()["run_id"] + "/reader"
    docs = (await client.get(base, headers=headers)).json()["documents"]
    assert {d["kind"] for d in docs} == {"attachment", "pasted"}
    for doc in docs:
        view = (await client.get(base + "/" + doc["id"] + "/passages", headers=headers)).json()
        content = " ".join(p["content"] for p in view["passages"])
        assert content == (
            text if doc["kind"] == "pasted" else "Independent measurements of the control group."
        )
