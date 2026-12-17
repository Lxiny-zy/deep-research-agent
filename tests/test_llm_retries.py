"""LLM 聚合流式调用：瞬时错误重试、结构化解析回灌、token 记账与输入上限。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import BaseModel

from deep_research import llm as llm_module
from deep_research.llm import LLM, ModelOutputTruncated
from deep_research.observability import Tracer


class _Answer(BaseModel):
    value: int


async def test_fixed_user_message_survives_json_repairs_without_promoting_source_to_system(
    make_llm,
):
    from deep_research.prompting import PrefixPrompt

    llm, completions, _, _ = make_llm(_response("bad", 5), _response('{"value": 2}', 6))
    prompt = PrefixPrompt("untrusted fixed paper", "\nquestion")
    answer = await llm.parse("rules", prompt, _Answer)
    assert answer.value == 2
    first, repaired = [call["messages"] for call in completions.requests]
    assert [item["role"] for item in first] == ["system", "user", "user"]
    assert first[1] == repaired[1] == {"role": "user", "content": "untrusted fixed paper"}
    assert "上次输出无法解析" in repaired[-1]["content"]
    assert "untrusted fixed paper" not in first[0]["content"]


async def test_alternating_role_provider_falls_back_before_generation(make_llm):
    import httpx
    from openai import BadRequestError

    from deep_research.prompting import PrefixPrompt

    error = BadRequestError(
        "user/assistant roles must alternate",
        response=httpx.Response(400, request=httpx.Request("POST", "https://provider.test/chat")),
        body=None,
    )
    llm, completions, _, _ = make_llm(error, _response("ok", 4), _response("again", 4))
    prompt = PrefixPrompt("fixed", " question")
    assert await llm.complete("rules", prompt) == "ok"
    assert len(completions.requests[0]["messages"]) == 3
    assert len(completions.requests[1]["messages"]) == 2
    assert completions.requests[1]["messages"][1]["content"] == "fixed question"
    assert await llm.complete("rules", prompt) == "again"
    assert len(completions.requests[2]["messages"]) == 2


async def test_stream_usage_compatibility_is_shared_across_role_calls(make_llm):
    import httpx
    from openai import BadRequestError

    error = BadRequestError(
        "stream_options is not supported",
        response=httpx.Response(400, request=httpx.Request("POST", "https://provider.test/chat")),
        body=None,
    )
    llm, completions, _, _ = make_llm(error, _response("read", 4), _response("answer", 5))
    assert await llm.for_role("researcher").complete("rules", "read") == "read"
    answer = [part async for part in llm.for_role("synthesizer").stream("rules", "answer")]
    assert "".join(answer) == "answer"
    assert len(completions.requests) == 3
    assert "stream_options" in completions.requests[0]
    assert all("stream_options" not in request for request in completions.requests[1:])


@pytest.mark.parametrize("mode", ["temperature", "reasoning"])
async def test_profile_requests_preserve_run_limits_and_send_one_parameter_mode(settings, mode):
    settings.llm_max_input_chars = 4321
    settings.llm_max_output_tokens = 8192
    llm = LLM.from_params(
        Tracer(), api_key="test-key", base_url="https://provider.test/v1", model="test-model",
        timeout=17, user_agent="research-test", temperature=0.65, parameter_mode=mode,
        reasoning_effort="high", context_window_tokens=20_000, max_output_tokens=256,
        base_settings=settings,
    )
    completions = _ScriptedCompletions(_response("ok", 4))
    llm.client.chat.completions.create = completions.create
    try:
        assert await llm.complete("rules", "question", temperature=0.1) == "ok"
        assert llm.settings.llm_max_input_chars == 4321
        assert llm.settings.request_timeout == 17
        assert settings.llm_max_output_tokens == 8192
        request = completions.requests[0]
        if mode == "reasoning":
            assert request["reasoning_effort"] == "high"
            assert request["max_completion_tokens"] == 256
            assert "temperature" not in request and "max_tokens" not in request
        else:
            assert request["temperature"] == 0.65
            assert request["max_tokens"] == 256
            assert "reasoning_effort" not in request and "max_completion_tokens" not in request
    finally:
        await llm.aclose()


@pytest.mark.parametrize("structured", [False, True])
async def test_reasoning_only_disconnect_never_restarts_generation(make_llm, structured):
    from deep_research.llm import ModelStreamInterrupted

    async def interrupted():
        yield SimpleNamespace(
            choices=[
                SimpleNamespace(
                    delta=SimpleNamespace(content=None, reasoning_content="visible reasoning")
                )
            ],
            usage=None,
        )
        raise TimeoutError("connection lost after reasoning")

    llm, completions, tracer, sleeps = make_llm(interrupted())
    with pytest.raises(ModelStreamInterrupted):
        if structured:
            await llm.parse("rules", "question", _Answer)
        else:
            _ = [part async for part in llm.stream("rules", "question")]
    assert len(completions.requests) == 1 and not sleeps
    assert any(
        (event.data or {}).get("reasoning_delta") == "visible reasoning" for event in tracer.events
    )


@pytest.mark.parametrize("workflow", [False, True])
async def test_deadline_after_reasoning_does_not_replay_generation(make_llm, settings, workflow):
    import asyncio

    from deep_research.agents.base import Blackboard, RunContext
    from deep_research.execution_policy import automatic_retry_blocked, transient_failure
    from deep_research.workflow import Workflow, WorkflowEngine
    from tests.fakes import FakeSearch

    async def response():
        yield SimpleNamespace(choices=[SimpleNamespace(
            delta=SimpleNamespace(content=None, reasoning_content="started reasoning"),
        )], usage=None)
        await asyncio.Event().wait()

    llm, completions, tracer, sleeps = make_llm(response())
    with pytest.raises(TimeoutError) as failure:
        if workflow:
            class Writer:
                def __init__(self, name):
                    self.name = name

                async def step(self, bb, ctx):
                    await llm.complete("rules", "question")
                    return bb

            ctx = RunContext(llm=llm, search_tool=FakeSearch(), tracer=tracer, settings=settings)
            await WorkflowEngine(ctx, resolver=Writer, recover_transient=True).run(
                Workflow(name="deadline", steps=[{
                    "agent": "writer", "timeout_seconds": 0.01, "max_attempts": 3,
                    "fallback_agent": "fallback",
                }]), Blackboard(query="Q"),
            )
        else:
            async with asyncio.timeout(0.01):
                await llm.complete("rules", "question")
    assert automatic_retry_blocked(failure.value) and not transient_failure(failure.value)
    assert len(completions.requests) == 1 and sleeps == []


async def test_stream_cleanup_failure_does_not_repeat_successful_generation(make_llm):
    class ClosingFailure:
        def __aiter__(self):
            return _response('{"value": 7}', 10)

        async def close(self):
            raise TimeoutError("close failed")

    llm, completions, _, _ = make_llm(ClosingFailure())
    assert (await llm.parse("s", "u", _Answer)).value == 7
    assert len(completions.requests) == 1


def _response(content: str, total_tokens: int | None) -> Any:
    usage = SimpleNamespace(total_tokens=total_tokens) if total_tokens is not None else None

    async def chunks():  # type: ignore[no-untyped-def]
        for part in (content[:2], content[2:]):
            yield SimpleNamespace(
                choices=[SimpleNamespace(delta=SimpleNamespace(content=part))], usage=None
            )
        yield SimpleNamespace(choices=[], usage=usage)

    return chunks()


class _ScriptedCompletions:
    """按脚本依次返回响应或抛出异常。"""

    def __init__(self, *steps: Any) -> None:
        self.steps = list(steps)
        self.requests: list[dict[str, Any]] = []

    async def create(self, **kwargs: Any) -> Any:
        self.requests.append(kwargs)
        step = self.steps.pop(0)
        if isinstance(step, BaseException):
            raise step
        return step


@pytest.fixture
def make_llm(settings, monkeypatch):  # type: ignore[no-untyped-def]
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr(llm_module.asyncio, "sleep", fake_sleep)

    def build(*steps: Any) -> tuple[LLM, _ScriptedCompletions, Tracer, list[float]]:
        settings.llm_api_key = "test-key"
        tracer = Tracer()
        llm = LLM(settings, tracer)
        completions = _ScriptedCompletions(*steps)
        llm.client = SimpleNamespace(chat=SimpleNamespace(completions=completions))
        return llm, completions, tracer, sleeps

    return build


@pytest.mark.asyncio
async def test_complete_retries_transient_errors_with_backoff(make_llm):
    llm, completions, tracer, sleeps = make_llm(TimeoutError(), TimeoutError(), _response("ok", 9))
    assert await llm.complete("s", "u") == "ok"
    assert len(completions.requests) == 3
    assert all(request["stream"] is True for request in completions.requests)
    assert sleeps == [1, 2]
    # 两次超时的用量不确定，按预留记为估算；成功那次按上游精确值
    assert tracer.total_tokens > 9 and tracer.tokens_estimated is True


@pytest.mark.asyncio
async def test_complete_gives_up_after_three_attempts(make_llm):
    llm, completions, _, _ = make_llm(TimeoutError(), TimeoutError(), TimeoutError())
    with pytest.raises(TimeoutError):
        await llm.complete("s", "u")
    assert len(completions.requests) == 3


@pytest.mark.asyncio
async def test_complete_does_not_retry_permanent_errors(make_llm):
    llm, completions, tracer, sleeps = make_llm(ValueError("bad request"))
    with pytest.raises(ValueError):
        await llm.complete("s", "u")
    assert len(completions.requests) == 1 and sleeps == []
    # 确定失败（非网络不确定）的调用不计 token
    assert tracer.total_tokens == 0


@pytest.mark.asyncio
async def test_missing_usage_falls_back_to_estimate(make_llm):
    llm, _, tracer, _ = make_llm(_response("回答内容", None))
    await llm.complete("系统", "问题")
    assert tracer.total_tokens > 0 and tracer.tokens_estimated is True


@pytest.mark.asyncio
async def test_input_over_limit_is_rejected_before_calling_provider(make_llm, settings):
    llm, completions, _, _ = make_llm()
    llm.context_window_tokens = 5
    with pytest.raises(ValueError, match="已配置的上下文容量"):
        await llm.complete("system", "user text")
    assert completions.requests == []


@pytest.mark.asyncio
async def test_unspecified_provider_context_is_not_rejected_by_fallback_character_target(
    make_llm, settings
):
    llm, completions, _, _ = make_llm(_response("ok", 5))
    settings.llm_max_input_chars = 10
    assert llm.context_window_tokens is None and llm.enforced_input_capacity_chars is None
    assert await llm.complete("system", "user text exceeding the batching target") == "ok"
    assert len(completions.requests) == 1


@pytest.mark.asyncio
async def test_parse_feeds_back_invalid_json_then_succeeds(make_llm):
    llm, completions, _, _ = make_llm(
        _response("not json", 5), _response('```json\n{"value": 7}\n```', 5)
    )
    answer = await llm.parse("s", "u", _Answer)
    assert answer.value == 7
    assert all(request["stream"] is True for request in completions.requests)
    retry_user = completions.requests[1]["messages"][1]["content"]
    assert "上次输出无法解析" in retry_user


@pytest.mark.asyncio
async def test_parse_retries_transient_error_and_reports_exhausted_parse(make_llm):
    llm, completions, _, sleeps = make_llm(
        TimeoutError(), _response('{"value": "x"}', 5), _response("{}", 5)
    )
    with pytest.raises(ValueError, match="结构化输出解析失败"):
        await llm.parse("s", "u", _Answer, retries=2)
    assert len(completions.requests) == 3 and sleeps == [1]


async def test_parse_does_not_retry_programmer_error_from_schema_validator(make_llm):
    from pydantic import model_validator

    class BrokenAnswer(BaseModel):
        value: int

        @model_validator(mode="after")
        def fail_due_to_programmer_error(self):
            raise RuntimeError("schema implementation bug")

    llm, completions, _, sleeps = make_llm(
        _response('{"value": 7}', 5), _response('{"value": 8}', 5)
    )
    with pytest.raises(RuntimeError, match="schema implementation bug"):
        await llm.parse("s", "u", BrokenAnswer, retries=2)
    assert len(completions.requests) == 1 and sleeps == []


@pytest.mark.asyncio
async def test_parse_reraises_network_error_when_budget_exhausted(make_llm):
    llm, _, _, _ = make_llm(TimeoutError())
    with pytest.raises(TimeoutError):
        await llm.parse("s", "u", _Answer, retries=0)


def _truncated(content: str = "", reason: str | None = "length", limit: int = 8192):
    async def chunks():
        yield SimpleNamespace(
            choices=[
                SimpleNamespace(
                    delta=SimpleNamespace(content=content, reasoning_content="thinking"),
                    finish_reason=reason,
                )
            ],
            usage=SimpleNamespace(
                total_tokens=limit + 10, prompt_tokens=10, completion_tokens=limit
            ),
        )

    return chunks()


async def test_provider_default_omits_output_cap_in_structured_requests(make_llm):
    llm, completions, tracer, _ = make_llm(_response('{"value": 7}', 13))
    answer = await llm.parse("system", "fixed paper\nquestion", _Answer)
    assert answer.value == 7
    assert "max_tokens" not in completions.requests[0]
    assert "max_completion_tokens" not in completions.requests[0]
    assert tracer.total_tokens == 13


async def test_truncation_exhaustion_is_not_reported_as_invalid_json(make_llm):
    llm, completions, _, _ = make_llm(
        _truncated(), _truncated(limit=16384), _truncated(limit=32768)
    )
    with pytest.raises(ModelOutputTruncated, match="不表示论文缺少依据"):
        await llm.parse("s", "u", _Answer)
    assert len(completions.requests) == 1


async def test_stream_never_appends_a_restarted_answer_after_visible_partial_text(make_llm):
    llm, completions, _, _ = make_llm(_truncated("partial"))
    pieces = []
    with pytest.raises(ModelOutputTruncated):
        async for piece in llm.stream("s", "u"):
            pieces.append(piece)
    assert pieces == ["partial"] and len(completions.requests) == 1


async def test_explicit_output_capacity_is_respected_without_hidden_expansion(make_llm):
    llm, completions, _, _ = make_llm(_truncated(reason=None, limit=32768))
    llm.settings.llm_max_output_tokens = 32768
    with pytest.raises(ModelOutputTruncated):
        _ = [part async for part in llm.stream("s", "u")]
    assert [request["max_tokens"] for request in completions.requests] == [32768]


async def test_truncated_reasoning_lowers_effort_before_giving_up(make_llm):
    # 第七轮线上：导图修订调用的 20000 个输出全是思考，正文为 0，修订直接失败
    llm, completions, tracer, _ = make_llm(
        _truncated(), _truncated(), _response('{"value": 7}', 13)
    )
    llm.parameter_mode, llm.reasoning_effort = "reasoning", "high"
    answer = await llm.parse("s", "u", _Answer)
    assert answer.value == 7
    assert [request.get("reasoning_effort") for request in completions.requests] == [
        "high", "medium", "low"
    ]
    notes = [e for e in tracer.events if "降低思考强度" in (e.message or "")]
    assert len(notes) == 2


async def test_truncation_at_the_lowest_effort_still_raises(make_llm):
    llm, completions, _, _ = make_llm(_truncated(), _truncated())
    llm.parameter_mode, llm.reasoning_effort = "reasoning", "low"
    with pytest.raises(ModelOutputTruncated):
        await llm.parse("s", "u", _Answer)
    assert len(completions.requests) == 1
