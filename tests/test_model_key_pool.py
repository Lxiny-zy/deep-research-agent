from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from openai import APIStatusError

from deep_research.catalog.model_pool import ModelKeyPool
from deep_research.llm import ModelStreamInterrupted
from deep_research.observability import Tracer
from deep_research.provider_limits import ProviderBusyError


def _status(status: int) -> APIStatusError:
    request = httpx.Request("POST", "https://model.example/v1/chat/completions")
    response = httpx.Response(status, request=request, headers={"retry-after": "1"})
    return APIStatusError("provider rejected this credential", response=response, body={})


class _FakeLLM:
    def __init__(self, key: str, result: object) -> None:
        self.settings = SimpleNamespace(llm_api_key=key)
        self.tracer = Tracer()
        self.complete_no_replay = (
            AsyncMock(side_effect=result)
            if isinstance(result, BaseException)
            else AsyncMock(return_value=result)
        )

    def for_role(self, _role: str) -> _FakeLLM:
        return self


@pytest.mark.asyncio
async def test_payment_required_fails_over_to_next_key_before_generation():
    first = _FakeLLM("first-key", _status(402))
    second = _FakeLLM("second-key", "译文")
    pool = ModelKeyPool(f"test-{uuid4()}", [first, second])

    assert await pool.for_role("reader_translation").complete_no_replay("s", "u") == "译文"
    first.complete_no_replay.assert_awaited_once_with("s", "u", temperature=0.0)
    second.complete_no_replay.assert_awaited_once_with("s", "u", temperature=0.0)


@pytest.mark.asyncio
async def test_partial_output_interruption_is_not_replayed_on_another_key():
    first = _FakeLLM("first-key", ModelStreamInterrupted())
    second = _FakeLLM("second-key", "must-not-be-used")
    pool = ModelKeyPool(f"test-{uuid4()}", [first, second])

    with pytest.raises(ModelStreamInterrupted):
        await pool.for_role("reader_translation").complete_no_replay("s", "u")
    second.complete_no_replay.assert_not_awaited()


@pytest.mark.asyncio
async def test_all_rate_limited_keys_report_shared_backpressure():
    first = _FakeLLM("first-key", _status(429))
    second = _FakeLLM("second-key", _status(429))
    pool = ModelKeyPool(f"test-{uuid4()}", [first, second])

    with pytest.raises(ProviderBusyError):
        await pool.for_role("reader_translation").complete_no_replay("s", "u")
    first.complete_no_replay.assert_awaited_once()
    second.complete_no_replay.assert_awaited_once()
