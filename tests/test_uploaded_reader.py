"""Independent reader: a registered upload is sufficient, a content id alone is not."""

import hashlib
import json
from dataclasses import replace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from deep_research import api
from deep_research.access import ApiCredential, Principal
from deep_research.workbench import attachments, reader_translation
from tests.test_paper_reader import ALICE, BOB, _headers, _pdf
from tests.test_paper_reader import reader_client as reader_client


@pytest.mark.parametrize("query", [{}, {"query": " \n"}])
def test_only_attachment_backed_reading_can_omit_the_prompt(query):
    for other in (
        {"template": "paperRead"},
        {"template": "peerReview"},
        {"template": "litReview", "attachments": [{}]},
        {},
    ):
        with pytest.raises(ValidationError):
            api.CreateRunRequest.model_validate(other | query)
    normalized = api.CreateRunRequest.model_validate(
        {"template": "paperRead", "attachments": [{}]} | query
    )
    assert normalized.query == "请精读上传的论文。"


@pytest.mark.asyncio
async def test_open_translate_then_start_separate_paper_run(reader_client, monkeypatch):
    client, _, settings = reader_client
    readonly = "test-read-only-credential"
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
    complete = AsyncMock(
        return_value=json.dumps({"passages": [{"id": 0, "text": "两种方法的比较。"}]})
    )
    monkeypatch.setattr(reader_translation, "_complete", complete)
    raw = _pdf("The study compares two methods.")
    upload = await client.post(
        "/api/attachments/file?filename=study.pdf",
        content=raw,
        headers={**_headers(ALICE), "Content-Type": "application/pdf"},
    )
    assert upload.status_code == 201 and upload.json()["summary"]["direct_read"] is True
    attachment = upload.json()["attachment"]
    path = "/api/reader/uploads/" + attachment["id"]
    body = {"page": 1, "source_sha256": hashlib.sha256(raw).hexdigest()}
    assert (await client.get(path + "/pdf", headers=_headers(ALICE))).content == raw
    for credential, code in [(BOB, 404), (readonly, 403), ("unrecognized", 401)]:
        assert (await client.get(path + "/pdf", headers=_headers(credential))).status_code == code
        result = await client.post(path + "/translation", headers=_headers(credential), json=body)
        assert result.status_code == code
    for change, code in [({"page": 2}, 422), ({"source_sha256": "f" * 64}, 409)]:
        result = await client.post(
            path + "/translation", headers=_headers(ALICE), json=body | change
        )
        assert result.status_code == code
    complete.assert_not_awaited()
    for _ in range(2):
        result = await client.post(path + "/translation", headers=_headers(ALICE), json=body)
        assert result.status_code == 200 and result.json()["paragraphs"] == ["两种方法的比较。"]
    complete.assert_awaited_once()
    assert (await client.get("/api/runs", headers=_headers(ALICE))).json() == []
    invalid = await client.post(
        "/api/runs",
        headers=_headers(ALICE),
        json={
            "template": "paperRead",
            "attachments": [{}],
            "clarified": True,
        },
    )
    assert invalid.status_code == 422
    created = await client.post(
        "/api/runs",
        headers=_headers(ALICE),
        json={
            "template": "paperRead",
            "attachments": [attachment],
            "clarified": True,
        },
    )
    assert created.is_success, created.text
    view = await client.get(
        "/api/runs/" + created.json()["run_id"] + "/reader", headers=_headers(ALICE)
    )
    assert view.json()["documents"][0]["title"] == "study.pdf"


@pytest.mark.asyncio
async def test_missing_grant_does_not_destroy_valid_research_attachment(reader_client, monkeypatch):
    client, _, _settings = reader_client

    def full(*_args):
        raise OSError("quota")

    monkeypatch.setattr(attachments, "register_reader_upload", full)
    res = await client.post(
        "/api/attachments/file?filename=other.pdf", headers=_headers(ALICE), content=_pdf()
    )
    assert res.status_code == 201
    at = res.json()["attachment"]
    assert at["stored"] and at["chunks"] and not res.json()["summary"]["direct_read"]
    assert (
        await client.get("/api/reader/uploads/" + at["id"] + "/pdf", headers=_headers(ALICE))
    ).status_code == 404


@pytest.mark.parametrize(
    ("payload", "expected"),
    [
        (
            {"template": "paperRead", "attachments": [{"filename": "CASSI 重建.pdf"}]},
            "请精读上传的论文《CASSI 重建.pdf》。",
        ),
        (
            {"template": "peerReview", "attachments": [{"filename": "a.pdf"}, {"filename": "b"}]},
            "请评审上传的论文《a.pdf》等 2 个文件。",
        ),
        (
            {
                "template": "paperRead",
                "attachments": [{"filename": "bad\x00\u202e《name》\tx.pdf"}],
            },
            "请精读上传的论文《badname x.pdf》。",
        ),
        (
            {"template": "paperRead", "paper_text": "\n  Snapshot Spectral Imaging\nAbstract ..."},
            "请精读所附论文《Snapshot Spectral Imaging》。",
        ),
        # An identifier in the label would add a second paper to the task; keep the fixed text.
        (
            {"template": "paperRead", "attachments": [{"filename": "2205.10102 (1).pdf"}]},
            "请精读上传的论文。",
        ),
        (
            {"template": "peerReview", "paper_text": "arXiv:2205.10102v1 [cs.CV]\nTitle"},
            "请评审所附论文。",
        ),
    ],
)
def test_default_prompt_names_the_material_so_runs_are_distinguishable(payload, expected):
    assert api.CreateRunRequest.model_validate(payload).query == expected


def test_default_prompt_label_is_bounded():
    from deep_research.http.paper_input import QUESTION_LIMIT

    query = api.CreateRunRequest.model_validate(
        {"template": "paperRead", "attachments": [{"filename": "长" * 300 + ".pdf"}]}
    ).query
    assert len(query) < 100 < QUESTION_LIMIT and query.endswith("…》。")