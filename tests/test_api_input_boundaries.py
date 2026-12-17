"""用户输入的边界：空白、只有标点、控制字符、超长；校验失败要给中文、可操作的原因。"""

from __future__ import annotations

from unittest.mock import AsyncMock

import httpx
import pytest
from httpx import ASGITransport

from deep_research import api
from deep_research.config import Settings
from deep_research.http import admission
from deep_research.http.user_text import clean_question, clean_user_text
from deep_research.persistence.memory_repository import InMemoryRepository


@pytest.fixture
def repo(monkeypatch) -> InMemoryRepository:
    r = InMemoryRepository()
    api.app.state.settings = Settings()
    api.app.state.repo = r
    api.app.state.catalog = None
    api.app.state.live = {}
    api.app.state.tasks = set()

    async def _noop(*args, **kwargs):
        return None

    monkeypatch.setattr(api, "_execute", _noop)
    monkeypatch.setattr(admission, "check_rate_limit", AsyncMock(return_value=None))
    return r


async def _post(path: str, body: dict) -> httpx.Response:
    transport = ASGITransport(app=api.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.post(path, json=body)


def test_control_characters_are_removed_and_newlines_kept():
    raw = "﻿  高光谱\x00重建​的\x0b最新进展\r\n第二行\t说明‮  "
    assert clean_user_text(raw) == "高光谱重建的最新进展\n第二行\t说明"


@pytest.mark.parametrize(("raw", "words"), [("   \n\t", "不能为空"), ("？？？……!!", "只有标点")])
def test_questions_without_content_are_rejected(raw, words):
    with pytest.raises(ValueError, match=words):
        clean_question(raw)


@pytest.mark.parametrize(
    ("query", "words"),
    [
        ("   ", "研究问题不能为空"),
        ("？？？", "只有标点或符号"),
        ("", "研究问题不能为空"),
        ("问" * 2001, "研究问题不能超过 2000 个字符"),
    ],
)
async def test_run_creation_explains_invalid_questions_in_chinese(repo, query, words):
    response = await _post("/api/runs", {"query": query})
    assert response.status_code == 422
    payload = response.json()
    assert payload["code"] == "validation_error"
    assert words in payload["message"]
    assert all("should" not in item["msg"] for item in payload["detail"])


async def test_assess_rejects_punctuation_only_question(repo):
    response = await _post("/api/intent/assess", {"query": "。。。"})
    assert response.status_code == 422
    assert "只有标点或符号" in response.json()["message"]


async def test_control_characters_never_reach_the_stored_run(repo):
    response = await _post(
        "/api/runs", {"query": "CASSI\x00 重建\x1b 方法综述", "clarified": True}
    )
    assert response.status_code == 202, response.text
    detail = await repo.get_run(response.json()["run_id"])
    assert detail is not None
    assert detail.query == "CASSI 重建 方法综述"


async def test_invalid_attachment_with_history_is_rejected_before_intent_model_scope(
    repo, monkeypatch
):
    entered_intent_scope = False

    from contextlib import asynccontextmanager

    @asynccontextmanager
    async def intent_llm_must_not_be_opened(*_args, **_kwargs):
        nonlocal entered_intent_scope
        entered_intent_scope = True
        yield None

    monkeypatch.setattr(api, "_intent_llm", intent_llm_must_not_be_opened)
    response = await _post(
        "/api/runs",
        {
            "query": "继续分析",
            "history": [{"query": "先前问题", "intent": "research"}],
            "attachments": [{}],
        },
    )

    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_attachment"
    assert not entered_intent_scope


async def test_numeric_limits_are_explained(repo):
    response = await _post(
        "/api/runs", {"query": "压缩感知", "params": {"max_rounds": 9}}
    )
    assert response.status_code == 422
    assert "不能大于 5" in response.json()["message"]
