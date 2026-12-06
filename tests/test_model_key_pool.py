from __future__ import annotations

import asyncio
import contextvars
import time
from collections.abc import AsyncIterator
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from openai import APIStatusError

from deep_research.catalog.model_pool import ModelKeyPool
from deep_research.config import Settings
from deep_research.llm import ModelStreamInterrupted
from deep_research.observability import Tracer
from deep_research.persistence.db import create_all, make_engine, make_sessionmaker
from deep_research.provider_limits import (
    ProviderBusyError,
    ProviderCoordinator,
    current_fail_fast_on_limit,
    fingerprint,
    provider_request,
    provider_scope,
)
from deep_research.tools.key_health import shared_health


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
    profile_id = f"test-{uuid4()}"
    pool = ModelKeyPool(profile_id, [first, second])

    assert await pool.for_role("reader_translation").complete_no_replay("s", "u") == "译文"
    first.complete_no_replay.assert_awaited_once_with("s", "u", temperature=0.0)
    second.complete_no_replay.assert_awaited_once_with("s", "u", temperature=0.0)
    first_health = shared_health("model-profile", f"{profile_id}\0", "first-key")
    assert first_health.status == "payment_required"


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


@pytest.mark.asyncio
async def test_retry_safe_false_context_is_not_failed_over():
    sent: list[str] = []
    base_url = f"https://replay-{uuid4()}.example/v1"

    class _ReplayClient:
        def __init__(self, key: str) -> None:
            self.settings = Settings(llm_api_key=key, llm_base_url=base_url)
            self.tracer = Tracer()

        def for_role(self, _role: str) -> _ReplayClient:
            return self

        async def complete_no_replay(
            self, system: str, user: str, *, temperature: float = 0.0
        ) -> str:
            sent.append(self.settings.llm_api_key)
            if self.settings.llm_api_key == "key-1":
                try:
                    err = asyncio.CancelledError()
                    err.__dict__["retry_safe"] = False
                    raise err
                except asyncio.CancelledError:
                    raise ProviderBusyError(30) from None
            return "second generation"

        async def aclose(self) -> None:
            return None

    profile_id = f"pool-{uuid4()}"
    pool = ModelKeyPool(
        profile_id, keys=["key-1", "key-2"], factory=_ReplayClient, base_url=base_url
    )
    with pytest.raises(ProviderBusyError):
        await pool.complete_no_replay("s", "u")
    assert sent == ["key-1"]
    assert shared_health("model-profile", f"{profile_id}\0{base_url}", "key-1").status == "ready"
    assert not [
        e for e in pool.tracer.events if (e.data or {}).get("category") == "model_key_failover"
    ]


@pytest.mark.asyncio
async def test_admitted_provider_busy_is_not_replayed_on_backup_key(tmp_path, monkeypatch):
    engine = make_engine(f"sqlite+aiosqlite:///{tmp_path / 'admitted.sqlite'}")
    await create_all(engine)
    sessions = make_sessionmaker(engine)
    coordinator = ProviderCoordinator(sessions, concurrency=2, wait_seconds=5)
    coordinator.lease_seconds = 0.06  # type: ignore[assignment]
    monkeypatch.setattr(coordinator, "renew", AsyncMock(return_value=False))

    sent: list[str] = []
    base_url = f"https://admitted-{uuid4()}.example/v1"

    class _LeaseLossClient:
        def __init__(self, key: str) -> None:
            self.settings = Settings(llm_api_key=key, llm_base_url=base_url)
            self.tracer = Tracer()

        def for_role(self, _role: str) -> _LeaseLossClient:
            return self

        async def complete_no_replay(
            self, system: str, user: str, *, temperature: float = 0.0
        ) -> str:
            async with provider_request(self.settings.llm_base_url, self.settings.llm_api_key):
                sent.append(self.settings.llm_api_key)
                await asyncio.sleep(0.2)
                return "ok"

        async def aclose(self) -> None:
            return None

    try:
        pool = ModelKeyPool(
            f"pool-{uuid4()}",
            keys=["key-1", "key-2"],
            factory=_LeaseLossClient,
            base_url=base_url,
        )
        with provider_scope(coordinator):
            with pytest.raises(ProviderBusyError) as exc_info:
                await pool.complete_no_replay("s", "u")
        assert getattr(exc_info.value, "admitted", False) is True
        assert sent == ["key-1"]
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_concurrent_calls_spread_across_ready_keys():
    served: list[str] = []
    base_url = f"https://balance-{uuid4()}.example/v1"

    class _SlotClient:
        def __init__(self, key: str) -> None:
            self.settings = Settings(llm_api_key=key, llm_base_url=base_url)
            self.tracer = Tracer()

        def for_role(self, _role: str) -> _SlotClient:
            return self

        async def complete(self, system: str, user: str, *, temperature: float = 0.3) -> str:
            async with provider_request(self.settings.llm_base_url, self.settings.llm_api_key):
                served.append(self.settings.llm_api_key)
                await asyncio.sleep(0.5)
            return "ok"

        async def aclose(self) -> None:
            return None

    pool = ModelKeyPool(
        f"pool-{uuid4()}",
        keys=["key-1", "key-2"],
        factory=_SlotClient,
        base_url=base_url,
    )
    started = time.monotonic()
    await asyncio.gather(*(pool.for_role("researcher").complete("s", "u") for _ in range(6)))
    elapsed = time.monotonic() - started
    assert served.count("key-1") == 3
    assert served.count("key-2") == 3
    assert elapsed < 1.35


@pytest.mark.asyncio
async def test_saturation_does_not_mark_key_limited_or_emit_failover(tmp_path):
    engine = make_engine(f"sqlite+aiosqlite:///{tmp_path / 'saturated.sqlite'}")
    await create_all(engine)
    sessions = make_sessionmaker(engine)
    coordinator = ProviderCoordinator(
        sessions, concurrency=1, wait_seconds=45, fail_fast_wait_seconds=0.15
    )
    base_url = f"https://sat-{uuid4()}.example/v1"
    served: list[str] = []

    class _CoordClient:
        def __init__(self, key: str) -> None:
            self.settings = Settings(llm_api_key=key, llm_base_url=base_url)
            self.tracer = Tracer()

        def for_role(self, _role: str) -> _CoordClient:
            return self

        async def complete(self, system: str, user: str, *, temperature: float = 0.3) -> str:
            async with provider_request(self.settings.llm_base_url, self.settings.llm_api_key):
                served.append(self.settings.llm_api_key)
                return self.settings.llm_api_key

        async def aclose(self) -> None:
            return None

    try:
        profile_id = f"pool-{uuid4()}"
        pool = ModelKeyPool(
            profile_id,
            keys=["key-1", "key-2"],
            factory=_CoordClient,
            base_url=base_url,
        )
        run_tracer = Tracer()
        pool.tracer = run_tracer

        with provider_scope(coordinator):
            # Hold key-1's single coordinator slot externally so key-1 is saturated.
            async with coordinator.slot(fingerprint(base_url, "key-1")):
                started = time.monotonic()
                out = await pool.complete("s", "u")
                elapsed = time.monotonic() - started
                assert out == "key-2"
                assert served == ["key-2"]
                assert elapsed < 2.0
                key1_health = shared_health("model-profile", f"{profile_id}\0{base_url}", "key-1")
                assert key1_health.status == "ready"
                assert key1_health.ready is True
                assert not [
                    e
                    for e in run_tracer.events
                    if (e.data or {}).get("category") == "model_key_failover"
                ]
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_stream_does_not_leak_fail_fast_flag_to_consumer():
    inner_flags: list[bool] = []
    closed_keys: list[str] = []
    base_url = f"https://stream-{uuid4()}.example/v1"

    class _StreamClient:
        def __init__(self, key: str) -> None:
            self.settings = Settings(llm_api_key=key, llm_base_url=base_url)
            self.tracer = Tracer()

        def for_role(self, _role: str) -> _StreamClient:
            return self

        async def stream(self, *args: object, **kwargs: object) -> AsyncIterator[str]:
            inner_flags.append(current_fail_fast_on_limit.get())
            try:
                yield "chunk-1"
                yield "chunk-2"
            finally:
                closed_keys.append(self.settings.llm_api_key)

        async def aclose(self) -> None:
            return None

    profile_id = f"pool-{uuid4()}"
    pool = ModelKeyPool(
        profile_id,
        keys=["key-1", "key-2"],
        factory=_StreamClient,
        base_url=base_url,
    )
    consumer_flags: list[bool] = []
    chunks: list[str] = []
    async for delta in pool.stream("s", "u"):
        consumer_flags.append(current_fail_fast_on_limit.get())
        chunks.append(delta)

    assert inner_flags == [True]
    assert chunks == ["chunk-1", "chunk-2"]
    assert consumer_flags == [False, False]

    # Closing a partially-consumed stream in a brand-new Context must not raise ValueError.
    gen = pool.stream("s", "u")
    assert await anext(gen) == "chunk-1"
    fresh_ctx = contextvars.Context()
    close_task = asyncio.get_running_loop().create_task(gen.aclose(), context=fresh_ctx)
    await close_task
    assert shared_health("model-profile", f"{profile_id}\0{base_url}", "key-1").active == 0
    assert shared_health("model-profile", f"{profile_id}\0{base_url}", "key-2").active == 0
    assert len(closed_keys) == 2


@pytest.mark.asyncio
async def test_invalid_key_cooldown_is_long():
    first = _FakeLLM("bad-key-1111", _status(401))
    second = _FakeLLM("good-key-2222", "ok")
    profile_id = f"invalid-cd-{uuid4()}"
    pool = ModelKeyPool(profile_id, [first, second])

    assert await pool.complete_no_replay("s", "u") == "ok"
    first_health = shared_health("model-profile", f"{profile_id}\0", "bad-key-1111")
    assert first_health.status == "invalid"
    remaining = first_health.retry_at - time.monotonic()
    # Invalid keys must cool down for 6 hours (21600s), not the legacy 300s.
    assert remaining >= 6 * 3600 - 30

    # Subsequent calls must skip the invalid key directly without retrying it.
    assert await pool.complete_no_replay("s", "u") == "ok"
    first.complete_no_replay.assert_awaited_once()
    assert second.complete_no_replay.await_count == 2


@pytest.mark.asyncio
async def test_all_keys_cooling_raises_typed_unavailable():
    from deep_research.catalog.model_pool import ModelKeysUnavailable
    from deep_research.http.user_text import provider_error_message

    first = _FakeLLM("k1-invalid", _status(401))
    second = _FakeLLM("k2-depleted", _status(402))
    profile_id = f"all-cooling-{uuid4()}"
    pool = ModelKeyPool(profile_id, [first, second])

    # First call exhausts both keys and surfaces the provider status error.
    with pytest.raises(APIStatusError):
        await pool.complete_no_replay("s", "u")

    # Second call while all keys are cooling raises typed ModelKeysUnavailable.
    with pytest.raises(ModelKeysUnavailable) as exc_info:
        await pool.complete_no_replay("s", "u")
    err = exc_info.value
    assert isinstance(err, RuntimeError)
    assert err.profile_id == profile_id
    assert err.statuses == {1: "invalid", 2: "payment_required"}
    assert "k1-invalid" not in str(err)
    assert "k2-depleted" not in str(err)
    user_msg = provider_error_message(err)
    assert user_msg is not None and ("鉴权" in user_msg or "余额" in user_msg)


@pytest.mark.asyncio
async def test_manually_disabled_key_is_skipped_until_reenabled():
    from deep_research.catalog.model_pool import ModelKeysUnavailable, set_model_key_disabled
    from deep_research.http.user_text import provider_error_message

    first = _FakeLLM("key-a-1111", "from-a")
    second = _FakeLLM("key-b-2222", "from-b")
    profile_id = f"manual-disable-{uuid4()}"
    pool = ModelKeyPool(profile_id, [first, second])

    set_model_key_disabled(profile_id, "", "key-a-1111", True)
    assert await pool.complete_no_replay("s", "u") == "from-b"
    assert await pool.complete_no_replay("s", "u") == "from-b"
    first.complete_no_replay.assert_not_awaited()

    set_model_key_disabled(profile_id, "", "key-b-2222", True)
    with pytest.raises(ModelKeysUnavailable) as exc_info:
        await pool.complete_no_replay("s", "u")
    assert exc_info.value.statuses == {1: "disabled", 2: "disabled"}
    msg = provider_error_message(exc_info.value)
    assert msg is not None and "停用" in msg

    set_model_key_disabled(profile_id, "", "key-a-1111", False)
    assert await pool.complete_no_replay("s", "u") == "from-a"
    first.complete_no_replay.assert_awaited_once()


@pytest.mark.asyncio
async def test_with_reasoning_effort_does_not_mutate_original():
    from deep_research.workbench.reader_translation import _prepare_low_effort_llm

    observed: list[tuple[str, str | None]] = []

    class _ReasoningFakeLLM:
        def __init__(self, key: str, effort: str = "high") -> None:
            self.settings = SimpleNamespace(llm_api_key=key)
            self.tracer = Tracer()
            self.parameter_mode = "reasoning"
            self.reasoning_effort = effort

        def for_role(self, _role: str) -> _ReasoningFakeLLM:
            return self

        async def complete_no_replay(
            self, _system: str, _user: str, *, temperature: float = 0.0
        ) -> str:
            observed.append((self.settings.llm_api_key, self.reasoning_effort))
            return f"ok:{self.reasoning_effort}"

    # 1) Eager clients pool
    c1 = _ReasoningFakeLLM("k1", effort="high")
    c2 = _ReasoningFakeLLM("k2", effort="high")
    eager_pool = ModelKeyPool(f"effort-eager-{uuid4()}", [c1, c2])
    low_pool = eager_pool.with_reasoning_effort("low")

    assert low_pool is not eager_pool
    assert eager_pool.reasoning_effort == "high"
    assert low_pool.reasoning_effort == "low"
    assert await low_pool.complete_no_replay("s", "u") == "ok:low"
    assert c1.reasoning_effort == "high"
    assert c2.reasoning_effort == "high"
    assert await eager_pool.complete_no_replay("s", "u") == "ok:high"
    assert observed == [("k1", "low"), ("k2", "high")]

    # 2) Lazy factory pool + _prepare_low_effort_llm integration
    created: list[_ReasoningFakeLLM] = []

    def _factory(api_key: str) -> _ReasoningFakeLLM:
        inst = _ReasoningFakeLLM(api_key, effort="high")
        created.append(inst)
        return inst

    lazy_pool = ModelKeyPool(
        f"effort-lazy-{uuid4()}",
        keys=["lazy-k1", "lazy-k2"],
        factory=_factory,
    )
    orig_factory = lazy_pool._factory
    bound_pool, _extra = _prepare_low_effort_llm(lazy_pool)
    assert isinstance(bound_pool, ModelKeyPool)
    assert bound_pool is not lazy_pool
    assert lazy_pool._factory is orig_factory
    assert lazy_pool.reasoning_effort == "high"
    assert bound_pool.reasoning_effort == "low"
    assert await bound_pool.complete_no_replay("s", "u") == "ok:low"
    assert all(inst.reasoning_effort == "high" for inst in created)
    assert await lazy_pool.complete_no_replay("s", "u") == "ok:high"


