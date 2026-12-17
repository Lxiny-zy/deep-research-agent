from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx
import pytest
from openai import APIConnectionError, AsyncOpenAI, BadRequestError
from pydantic import BaseModel

from deep_research.call_budget import ModelCallBudget, ModelCallLimitExceeded
from deep_research.llm import LLM, ModelStreamInterrupted
from deep_research.observability import Tracer


class Stream:
    def __init__(self, text="done", usage=None, error=None):
        self.text, self.usage, self.error = text, usage, error

    def __aiter__(self):
        async def chunks():
            yield SimpleNamespace(
                choices=[SimpleNamespace(
                    delta=SimpleNamespace(content=self.text), finish_reason=None,
                )], usage=None,
            )
            if self.error:
                raise self.error
            yield SimpleNamespace(choices=[], usage=self.usage)
        return chunks()


class Completions:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.requests = []

    async def create(self, **request):
        self.requests.append(request)
        response = self.responses.pop(0)
        if isinstance(response, BaseException):
            raise response
        await asyncio.sleep(0)
        return response


async def client(settings, *responses):
    settings.llm_api_key = "local-fixture-key"
    tracer = Tracer()
    tracer.request_id = "request-123"
    tracer.conversation_id = "conversation-123"
    tracer.call_budget = ModelCallBudget(16)
    llm = LLM(settings, tracer)
    await llm.client.close()
    completions = Completions(*responses)
    llm.client = SimpleNamespace(chat=SimpleNamespace(completions=completions))
    return llm, tracer, completions


@pytest.mark.parametrize("mode", ["reasoning", "temperature"])
async def test_operation_effort_respects_explicit_and_complex_checks(settings, mode):
    from deep_research.workbench.formula_review import FormulaDecisions
    from deep_research.workbench.support import SupportDecisions

    llm, tracer, completions = await client(
        settings, Stream('{"decisions":[]}'), Stream('{"decisions":[]}'),
        Stream('{"decisions":[]}'),
    )
    llm.parameter_mode, llm.reasoning_effort = mode, "high"
    await llm.parse("s", "u", SupportDecisions)
    await llm.parse("s", "u", SupportDecisions, reasoning_effort="medium")
    await llm.parse("s", "u", FormulaDecisions)
    if mode == "reasoning":
        assert [r["reasoning_effort"] for r in completions.requests] == ["low", "medium", "high"]
        assert [c["reasoning_source"] for c in calls(tracer, "started")] == [
            "operation_policy", "explicit", "profile",
        ]
    else:
        assert all("reasoning_effort" not in r for r in completions.requests)
    assert llm.reasoning_effort == "high"


async def test_cancel_while_queued_never_becomes_an_http_attempt(settings, monkeypatch):
    waiting = asyncio.Event()

    @asynccontextmanager
    async def blocked_slot(*args):
        waiting.set()
        await asyncio.Event().wait()
        yield

    monkeypatch.setattr("deep_research.llm.provider_request", blocked_slot)
    llm, tracer, completions = await client(settings, Stream())
    task = asyncio.create_task(llm.complete("s", "u"))
    await asyncio.wait_for(waiting.wait(), 1)
    assert not calls(tracer, "started")
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    queues = [e.data["model_queue"] for e in tracer.events if e.data and "model_queue" in e.data]
    assert [q["status"] for q in queues] == ["waiting", "cancelled"]
    assert not completions.requests and tracer.call_budget.used == 0


def calls(tracer, status):
    return [
        event.data["model_call"] for event in tracer.events
        if (event.data or {}).get("model_call", {}).get("status") == status
    ]


async def test_protocol_retry_is_two_actual_attempts_and_no_private_payload(settings):
    error = BadRequestError(
        "stream_options invalid; private-prompt private-secret",
        response=httpx.Response(400, request=httpx.Request("POST", "https://example.com")),
        body=None,
    )
    usage = SimpleNamespace(prompt_tokens=7, completion_tokens=3, total_tokens=10)
    llm, tracer, completions = await client(settings, error, Stream(usage=usage))
    assert await llm.for_role("researcher").complete("private-prompt", "private-secret") == "done"
    started = calls(tracer, "started")
    failed, succeeded = calls(tracer, "failed"), calls(tracer, "succeeded")
    assert len(started) == len(completions.requests) == tracer.call_budget.used == 2
    assert len(failed) == len(succeeded) == 1
    assert [item["attempt"] for item in started] == [1, 2]
    assert started[0]["operation_id"] == started[1]["operation_id"]
    assert started[0]["call_id"] != started[1]["call_id"]
    assert started[0]["input_fingerprint"] == started[1]["input_fingerprint"]
    assert started[0]["request_fingerprint"] != started[1]["request_fingerprint"]
    assert started[0]["input_chars"] == len("private-prompt") + len("private-secret")
    assert succeeded[0]["retry_reason"] == "stream_options_unsupported"
    assert succeeded[0]["usage_state"] == "reported"
    assert succeeded[0]["usage"]["total_tokens"] == 10
    assert all(item["role"] == "researcher" for item in started)
    assert all(item["request_id"] == "request-123" for item in started)
    assert "private-prompt" not in str(tracer.events)
    assert "private-secret" not in str(tracer.events)
    assert failed[0]["error_type"] == "BadRequestError"


@pytest.mark.parametrize(
    "message, prompt",
    [
        (
            "stream_options is not supported",
            None,
        ),
        (
            "user/assistant roles must alternate",
            "prefix-prompt",
        ),
    ],
)
@pytest.mark.parametrize("requests_per_minute", [1, 2])
async def test_protocol_fallback_counts_every_provider_rpm_attempt(
    settings, tmp_path, message, prompt, requests_per_minute
):
    from deep_research.persistence.db import create_all, make_engine, make_sessionmaker
    from deep_research.persistence.orm import ProviderLeaseRow, ProviderStateRow
    from deep_research.prompting import PrefixPrompt
    from deep_research.provider_limits import (
        ProviderBusyError,
        ProviderCoordinator,
        fingerprint,
        provider_scope,
    )

    engine = make_engine(f"sqlite+aiosqlite:///{tmp_path / 'provider-rpm.sqlite'}")
    await create_all(engine)
    sessions = make_sessionmaker(engine)
    coordinator = ProviderCoordinator(
        sessions,
        concurrency=1,
        requests_per_minute=requests_per_minute,
        wait_seconds=1,
    )
    error = BadRequestError(
        message,
        response=httpx.Response(400, request=httpx.Request("POST", "https://example.com")),
        body=None,
    )
    usage = SimpleNamespace(prompt_tokens=7, completion_tokens=3, total_tokens=10)
    in_stream, release_stream = asyncio.Event(), asyncio.Event()

    class BlockedResponse:
        def __aiter__(self):
            async def chunks():
                yield SimpleNamespace(
                    choices=[SimpleNamespace(
                        delta=SimpleNamespace(content="done"), finish_reason=None,
                    )],
                    usage=None,
                )
                in_stream.set()
                await release_stream.wait()
                yield SimpleNamespace(choices=[], usage=usage)

            return chunks()

    llm, tracer, completions = await client(settings, error, BlockedResponse())
    settings.llm_base_url = "https://example.com/v1"
    # LLM captured the same Settings instance; provider identity is derived from
    # its endpoint and credential, not from request contents or model name.
    identity = fingerprint(settings.llm_base_url, settings.llm_api_key)
    task = None
    try:
        user = PrefixPrompt("fixed", " question") if prompt else "question"

        async def complete():
            with provider_scope(coordinator):
                return await llm.complete("system", user)

        task = asyncio.create_task(complete())
        expected_sends = min(requests_per_minute, 2)
        if requests_per_minute == 2:
            await asyncio.wait_for(in_stream.wait(), 2)
            # The fallback is a separate RPM attempt but remains under the
            # original concurrency lease for the entire response stream.
            async with sessions() as session:
                leases = list(
                    await session.scalars(
                        ProviderLeaseRow.__table__.select().where(
                            ProviderLeaseRow.fingerprint == identity
                        )
                    )
                )
                assert len(leases) == 1
            release_stream.set()
            assert await task == "done"
        else:
            with pytest.raises(ProviderBusyError):
                await task
            assert not in_stream.is_set()
        started = calls(tracer, "started")
        assert len(completions.requests) == len(started) == expected_sends
        if requests_per_minute == 2:
            assert tracer.call_budget.used == expected_sends
        async with sessions() as session:
            state = await session.get(ProviderStateRow, identity)
            assert state is not None
            assert state.window_count == state.requests == len(completions.requests)
            assert state.retry_at == state.limited == 0
    finally:
        release_stream.set()
        if task is not None and not task.done():
            await asyncio.gather(task, return_exceptions=True)
        await engine.dispose()


async def test_parse_retry_has_one_operation_and_distinct_http_ids(settings):
    class Answer(BaseModel):
        value: int

    llm, tracer, completions = await client(settings, Stream('{}'), Stream('{"value": 4}'))
    assert (await llm.parse("system", "user", Answer)).value == 4
    started = calls(tracer, "started")
    assert len(started) == len(completions.requests) == 2
    # HTTP responses succeeded; parsing triggered the retry.
    assert len(calls(tracer, "succeeded")) == 2
    assert started[1]["retry_reason"] == "schema_retry"
    assert started[0]["operation_id"] == started[1]["operation_id"]
    assert started[1]["schema"] == "Answer"
    assert started[0]["input_fingerprint"] != started[1]["input_fingerprint"]
    assert started[1]["input_chars"] > started[0]["input_chars"]


def test_request_metrics_exclude_credentials_and_distinguish_generation_parameters():
    from deep_research.model_calls import request_metrics

    request = {
        "model": "model", "messages": [{"role": "user", "content": "private-prompt"}],
        "reasoning_effort": "low", "extra_headers": {"authorization": "private-credential"},
    }
    first = request_metrics(request)
    changed_credential = request_metrics({**request, "extra_headers": {"authorization": "other"}})
    assert first == changed_credential
    changed_effort = request_metrics({**request, "reasoning_effort": "high"})
    assert first["input_fingerprint"] == changed_effort["input_fingerprint"]
    assert first["request_fingerprint"] != changed_effort["request_fingerprint"]
    assert "private-prompt" not in str(first) and "private-credential" not in str(first)
    assert first["input_chars"] == len("private-prompt")


async def test_stream_interruption_is_recorded_once_without_replaying(settings):
    error = APIConnectionError(request=httpx.Request("POST", "https://example.com"))
    llm, tracer, completions = await client(settings, Stream(error=error))
    with pytest.raises(ModelStreamInterrupted):
        _ = [part async for part in llm.stream("system", "user")]
    assert len(completions.requests) == len(calls(tracer, "started")) == 1
    failed = calls(tracer, "failed")
    assert len(failed) == 1
    assert failed[0]["usage_state"] == "unavailable"
    assert failed[0]["usage"] is None


async def test_budget_rejection_is_not_an_actual_http_attempt(settings):
    llm, tracer, completions = await client(settings, Stream(), Stream())
    tracer.call_budget = ModelCallBudget(1)
    await llm.complete("system", "first")
    with pytest.raises(ModelCallLimitExceeded):
        await llm.complete("system", "second")
    assert len(completions.requests) == len(calls(tracer, "started")) == 1


async def test_parallel_role_bindings_do_not_mutate_shared_model(settings):
    llm, tracer, _ = await client(settings, Stream(), Stream())
    first, second = llm.for_role("planner"), llm.for_role("evidence_verifier")
    await asyncio.gather(first.complete("s", "u"), second.complete("s", "u"))
    started = calls(tracer, "started")
    assert {item["role"] for item in started} == {"planner", "evidence_verifier"}
    assert len({item["operation_id"] for item in started}) == 2
    assert llm._call_role is None
    first._prefix_messages_supported = False
    assert second._prefix_messages_supported is False


async def test_cancellation_records_unknown_usage_without_success(settings):
    llm, tracer, _ = await client(settings, Stream(error=asyncio.CancelledError()))
    with pytest.raises(asyncio.CancelledError):
        _ = [part async for part in llm.stream("s", "u")]
    assert len(calls(tracer, "cancelled")) == 1
    assert not calls(tracer, "succeeded")


async def test_interleaved_streams_do_not_leak_operation_context_to_the_caller(settings):
    from deep_research.model_calls import current_operation, model_operation

    llm, tracer, _ = await client(settings, Stream(), Stream())
    with model_operation("structured", role="outer") as outer:
        first, second = llm.stream("s", "u"), llm.stream("s", "u")
        try:
            await anext(first)
            await anext(second)
            assert current_operation() is outer
        finally:
            await first.aclose()
            await second.aclose()
        assert current_operation() is outer
    assert len(calls(tracer, "started")) == len(calls(tracer, "cancelled")) == 2


async def test_provider_input_usage_calibrates_shared_roles_without_extra_model_calls(settings):
    from deep_research.context_budget import ContextBudget

    requests = []

    def respond(request):
        requests.append(request)
        payload = {
            "id": "fixture", "object": "chat.completion.chunk", "created": 0, "model": "fixture",
            "choices": [{"index": 0, "delta": {"content": "ok"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 500, "completion_tokens": 1, "total_tokens": 501},
        }
        return httpx.Response(
            200, headers={"Content-Type": "text/event-stream"},
            content="data: " + json.dumps(payload) + "\n\ndata: [DONE]\n\n",
        )

    settings.llm_api_key = "fixture-key"
    tracer = Tracer()
    llm = LLM(settings, tracer)
    await llm.client.close()
    llm.client = AsyncOpenAI(
        api_key="fixture-key", base_url="https://example.com/v1", max_retries=0,
        http_client=httpx.AsyncClient(transport=httpx.MockTransport(respond)),
    )
    first, second = llm.for_role("planner"), llm.for_role("synthesizer")
    before = ContextBudget.from_model(second).estimated_prompt("system", "user")
    try:
        assert await first.complete("system", "user") == "ok"
        after = ContextBudget.from_model(second).estimated_prompt("system", "user")
        assert after > before
        assert first._context_usage_calibration is second._context_usage_calibration
        assert len(requests) == 1
        assert tracer.total_tokens == 501
    finally:
        await llm.aclose()
