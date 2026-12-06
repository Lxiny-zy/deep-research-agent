"""Fail over model-profile credentials only when the provider rejects pre-generation."""

from __future__ import annotations

import copy
import math
import time
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from typing import Any, Literal

import httpx

from ..execution_policy import automatic_retry_blocked
from ..http.user_text import format_model_keys_unavailable
from ..llm import LLM
from ..observability import Tracer
from ..provider_limits import ProviderBusyError, ProviderSaturated, current_fail_fast_on_limit
from ..tools.key_health import KeyHealth, failure_kind, shared_health

MODEL_PROFILE_HEALTH_SCOPE = "model-profile"
INVALID_KEY_COOLDOWN_SECONDS = 6 * 60 * 60.0
PAYMENT_REQUIRED_COOLDOWN_SECONDS = 24 * 60 * 60.0

ModelKeyHealthState = Literal["ready", "invalid", "limited", "payment_required", "disabled"]


def model_key_health(
    profile_id: str,
    base_url: str | None,
    api_key: str,
    *,
    health_scope: str = MODEL_PROFILE_HEALTH_SCOPE,
) -> KeyHealth:
    """Return the shared process-local KeyHealth record for one model-profile key."""
    namespace = f"{profile_id}\0{base_url or ''}"
    return shared_health(health_scope, namespace, api_key)


def key_health_state(
    health: KeyHealth, *, now: float | None = None
) -> tuple[ModelKeyHealthState, int, bool]:
    """Return (effective_status, retry_after_seconds, manually_disabled)."""
    current = time.monotonic() if now is None else now
    if health.status == "disabled" and health.retry_at > current:
        return "disabled", 0, True
    if health.retry_at > current:
        remaining = health.retry_at - current
        retry_after = int(math.ceil(remaining)) if math.isfinite(remaining) else 0
        status: ModelKeyHealthState
        if health.status == "invalid":
            status = "invalid"
        elif health.status == "payment_required":
            status = "payment_required"
        else:
            status = "limited"
        return status, max(1, retry_after), False
    return "ready", 0, False


def set_model_key_disabled(
    profile_id: str,
    base_url: str | None,
    api_key: str,
    disabled: bool,
    *,
    health_scope: str = MODEL_PROFILE_HEALTH_SCOPE,
) -> KeyHealth:
    """Manually disable or re-enable a single key in the current process."""
    health = model_key_health(profile_id, base_url, api_key, health_scope=health_scope)
    if disabled:
        health.status = "disabled"
        health.retry_at = float("inf")
    else:
        health.status = "ready"
        health.retry_at = 0.0
    return health


def record_model_key_probe_result(
    profile_id: str,
    base_url: str | None,
    api_key: str,
    status: str,
    exc: Exception | None = None,
    *,
    health_scope: str = MODEL_PROFILE_HEALTH_SCOPE,
) -> KeyHealth:
    """Reflect a connectivity probe outcome without overriding manual disable."""
    health = model_key_health(profile_id, base_url, api_key, health_scope=health_scope)
    current_status, _, disabled = key_health_state(health)
    if disabled or current_status == "disabled":
        return health
    now = time.monotonic()
    if status == "ready":
        health.status = "ready"
        health.retry_at = 0.0
    elif status == "invalid":
        health.status = "invalid"
        health.retry_at = max(health.retry_at, now + INVALID_KEY_COOLDOWN_SECONDS)
    elif status == "payment_required":
        health.status = "payment_required"
        health.retry_at = max(health.retry_at, now + PAYMENT_REQUIRED_COOLDOWN_SECONDS)
    elif status == "limited":
        if exc is not None:
            health.fail(exc, "limited")
        else:
            health.status = "limited"
            health.retry_at = max(health.retry_at, now + 30.0)
    return health


def _infer_unavailable_status_code(statuses: Mapping[int, str]) -> int:
    active = {str(status) for status in statuses.values()} - {"disabled"}
    if active == {"payment_required"}:
        return 402
    if active == {"invalid"}:
        return 401
    if active == {"limited"}:
        return 429
    return 503


class ModelKeysUnavailable(RuntimeError):
    """All keys in a model profile pool are unavailable (invalid, depleted, or disabled)."""

    def __init__(
        self,
        profile_id: str,
        statuses: Mapping[int, str],
        *,
        status_code: int | None = None,
        message: str | None = None,
    ) -> None:
        self.profile_id = profile_id
        self.statuses: dict[int, str] = {slot: str(status) for slot, status in statuses.items()}
        self.status_code = (
            status_code
            if status_code is not None
            else _infer_unavailable_status_code(self.statuses)
        )
        detail = message or format_model_keys_unavailable(profile_id, self.statuses)
        super().__init__(detail)


def _admitted_busy(error: BaseException) -> bool:
    pending: list[BaseException] = [error]
    seen: set[int] = set()
    while pending:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        if isinstance(current, ProviderBusyError) and current.admitted:
            return True
        if isinstance(current, BaseExceptionGroup):
            pending.extend(current.exceptions)
        pending.extend(
            cause for cause in (current.__cause__, current.__context__) if cause is not None
        )
    return False


class ModelKeyPool:
    """Ordered API keys for one model profile; never replay partial model output."""

    def __init__(
        self,
        profile_id: str,
        clients: Sequence[LLM] = (),
        *,
        keys: Sequence[str] = (),
        factory: Callable[[str], LLM] | None = None,
        base_url: str | None = None,
        health_scope: str = "model-profile",
    ) -> None:
        if clients:
            self._clients: list[LLM | None] = list(clients)
            self._keys: list[str] = [
                str(getattr(getattr(client, "settings", None), "llm_api_key", ""))
                for client in clients
            ]
            self._factory: Callable[[str], LLM] | None = None
            first_base = getattr(getattr(clients[0], "settings", None), "llm_base_url", None)
            self._base_url = base_url if base_url is not None else (first_base or "")
        elif keys and factory is not None:
            self._keys = list(keys)
            self._factory = factory
            self._clients = [None] * len(self._keys)
            self._base_url = base_url or ""
        else:
            raise ValueError("model key pool cannot be empty")
        self._profile_id = profile_id
        self._health_scope = health_scope
        self._call_role: str | None = None
        self._tracer_override: Tracer | None = None
        self._reasoning_effort_override: str | None = None
        self._shared_capabilities: dict[str, bool] = {
            "prefix_messages": True,
            "stream_usage": True,
        }
        self._shared_calibration: dict[str, float] = {}
        self._shared_rotation: list[int] = [0]
        for client in self._clients:
            if client is not None:
                self._attach_shared_state(client)

    def _attach_shared_state(self, client: LLM) -> None:
        if hasattr(client, "_transport_capabilities"):
            client._transport_capabilities = self._shared_capabilities
        if hasattr(client, "_context_usage_calibration"):
            client._context_usage_calibration = self._shared_calibration

    def _client_at(self, index: int) -> LLM:
        client = self._clients[index]
        if client is None:
            assert self._factory is not None
            client = self._factory(self._keys[index])
            self._attach_shared_state(client)
            self._clients[index] = client
        return client

    @property
    def base_url(self) -> str:
        if self._base_url:
            return self._base_url
        return str(getattr(self._client_at(0), "base_url", "") or "")

    @property
    def tracer(self) -> Tracer:
        if self._tracer_override is not None:
            return self._tracer_override
        return self._client_at(0).tracer

    @tracer.setter
    def tracer(self, value: Tracer) -> None:
        self._tracer_override = value

    @property
    def reasoning_effort(self) -> Any:
        if self._reasoning_effort_override is not None:
            return self._reasoning_effort_override
        return getattr(self._client_at(0), "reasoning_effort", None)

    def for_role(self, role: str) -> ModelKeyPool:
        bound = copy.copy(self)
        bound._call_role = role
        return bound

    def with_reasoning_effort(self, effort: str) -> ModelKeyPool:
        bound = copy.copy(self)
        bound._reasoning_effort_override = effort
        return bound

    def _bound_client(self, client: LLM) -> LLM:
        bound = client.for_role(self._call_role) if self._call_role else client
        if self._tracer_override is not None:
            if bound is client:
                bound = copy.copy(client)
            bound.tracer = self._tracer_override
        if self._reasoning_effort_override is not None:
            if bound is client:
                bound = copy.copy(client)
            bound.reasoning_effort = self._reasoning_effort_override
        return bound

    def _health(self, index: int, client: LLM | None = None) -> KeyHealth:
        api_key = self._keys[index]
        base = self._base_url
        if not base and client is not None:
            base = str(getattr(getattr(client, "settings", None), "llm_base_url", None) or "")
        return model_key_health(self._profile_id, base, api_key, health_scope=self._health_scope)

    def _order(self) -> list[int]:
        n = len(self._keys)
        start = self._shared_rotation[0] % n
        self._shared_rotation[0] = (start + 1) % n
        ready = [i for i in range(n) if self._health(i).ready]
        return sorted(ready, key=lambda i: (self._health(i).active, (i - start) % n))

    def _has_other_ready_key(
        self, current_index: int, tried: set[int] | None = None
    ) -> bool:
        excluded = tried if tried is not None else {current_index}
        return any(
            idx != current_index and idx not in excluded and self._health(idx).ready
            for idx in range(len(self._keys))
        )

    def _collect_untried_limited_delays(
        self, tried: set[int], limited_delays: list[float]
    ) -> None:
        now = time.monotonic()
        for idx in range(len(self._keys)):
            if idx in tried:
                continue
            health = self._health(idx)
            if not health.ready and health.status == "limited":
                limited_delays.append(max(1.0, health.retry_at - now))

    async def _call(self, method: str, *args: Any, **kwargs: Any) -> Any:
        failures: list[Exception] = []
        limited_delays: list[float] = []
        tried: set[int] = set()
        for index in self._order():
            health = self._health(index)
            if not health.ready:
                if health.status == "limited":
                    limited_delays.append(max(1.0, health.retry_at - time.monotonic()))
                continue
            tried.add(index)
            client = self._client_at(index)
            fail_fast = self._has_other_ready_key(index, tried)
            health.active += 1
            token = current_fail_fast_on_limit.set(fail_fast)
            try:
                bound = self._bound_client(client)
                result = await getattr(bound, method)(*args, **kwargs)
                if health.ready:
                    health.status = "ready"
                return result
            except Exception as exc:
                marked = self._mark_unavailable(index, client, exc, tried=tried)
                if marked is None:
                    raise
                kind, delay = marked
                failures.append(exc)
                if kind == "limited":
                    limited_delays.append(delay)
            finally:
                current_fail_fast_on_limit.reset(token)
                health.active -= 1
        self._collect_untried_limited_delays(tried, limited_delays)
        self._raise_unavailable(failures, limited_delays)

    def _mark_unavailable(
        self,
        index: int,
        client: LLM,
        exc: Exception,
        *,
        tried: set[int] | None = None,
    ) -> tuple[str, float] | None:
        if automatic_retry_blocked(exc) or _admitted_busy(exc):
            return None
        if isinstance(exc, ProviderSaturated):
            return "saturated", 0.0
        health = self._health(index, client)
        if isinstance(exc, ProviderBusyError):
            delay = max(1.0, min(86400.0, float(exc.retry_after)))
            health.retry_at = max(health.retry_at, time.monotonic() + delay)
            health.status = "limited"
            status: int | None = 429
            recorded_kind = "limited"
        else:
            kind = failure_kind(exc)
            status = getattr(exc, "status_code", None)
            if status is None and isinstance(exc, httpx.HTTPStatusError):
                status = exc.response.status_code
            if kind is None or status not in {401, 402, 403, 429}:
                return None
            delay = health.fail(exc, kind)
            if kind == "payment_required":
                # Payment-required responses are terminal for the current key until
                # topped up, not transient rate-limit backpressure.
                delay = PAYMENT_REQUIRED_COOLDOWN_SECONDS
                health.retry_at = max(health.retry_at, time.monotonic() + delay)
                health.status = "payment_required"
                recorded_kind = "payment_required"
            elif kind == "invalid":
                # Invalid credentials (401/403) should not be retried every 5 minutes;
                # cool down for 6 hours until the profile is edited or re-enabled.
                delay = max(delay, INVALID_KEY_COOLDOWN_SECONDS)
                health.retry_at = max(health.retry_at, time.monotonic() + delay)
                health.status = "invalid"
                recorded_kind = "invalid"
            else:
                recorded_kind = kind
                health.status = recorded_kind
        if self._has_other_ready_key(index, tried):
            tracer = self._tracer_override or client.tracer
            tracer.emit(
                "LLM",
                "info",
                "模型凭据暂不可用，切换同档案的下一个 Key",
                data={
                    "category": "model_key_failover",
                    "profile_id": self._profile_id,
                    "key_slot": index + 1,
                    "status_code": status,
                    "retry_after_seconds": round(delay),
                },
            )
        return recorded_kind, delay

    def _raise_unavailable(
        self, failures: list[Exception], limited_delays: list[float]
    ) -> None:
        if limited_delays:
            raise ProviderBusyError(
                min(limited_delays),
                context=f"模型档案 {self._profile_id} 的凭据均限流或正在冷却",
            ) from (failures[-1] if failures else None)
        if failures:
            raise failures[-1]
        now = time.monotonic()
        statuses = {
            idx + 1: key_health_state(self._health(idx), now=now)[0]
            for idx in range(len(self._keys))
        }
        raise ModelKeysUnavailable(self._profile_id, statuses)

    async def complete_no_replay(self, system: str, user: str, *, temperature: float = 0.0) -> str:
        return await self._call("complete_no_replay", system, user, temperature=temperature)

    async def complete(self, system: str, user: str, *, temperature: float = 0.3) -> str:
        return await self._call("complete", system, user, temperature=temperature)

    async def parse(self, *args: Any, **kwargs: Any) -> Any:
        return await self._call("parse", *args, **kwargs)

    async def parse_verification(self, *args: Any, **kwargs: Any) -> Any:
        return await self._call("parse_verification", *args, **kwargs)

    async def stream(self, *args: Any, **kwargs: Any) -> AsyncIterator[str]:
        failures: list[Exception] = []
        limited_delays: list[float] = []
        tried: set[int] = set()
        for index in self._order():
            health = self._health(index)
            if not health.ready:
                if health.status == "limited":
                    limited_delays.append(max(1.0, health.retry_at - time.monotonic()))
                continue
            tried.add(index)
            client = self._client_at(index)
            fail_fast = self._has_other_ready_key(index, tried)
            bound = self._bound_client(client)
            agen = bound.stream(*args, **kwargs).__aiter__()
            aclose = getattr(agen, "aclose", None)
            health.active += 1
            try:
                token = current_fail_fast_on_limit.set(fail_fast)
                try:
                    first = await agen.__anext__()
                except StopAsyncIteration:
                    if health.ready:
                        health.status = "ready"
                    return
                except Exception as exc:
                    marked = self._mark_unavailable(index, client, exc, tried=tried)
                    if marked is None:
                        raise
                    kind, delay = marked
                    failures.append(exc)
                    if kind == "limited":
                        limited_delays.append(delay)
                    continue
                finally:
                    current_fail_fast_on_limit.reset(token)

                yield first
                async for delta in agen:
                    yield delta
                if health.ready:
                    health.status = "ready"
                return
            finally:
                health.active -= 1
                if callable(aclose):
                    await aclose()
        self._collect_untried_limited_delays(tried, limited_delays)
        self._raise_unavailable(failures, limited_delays)

    async def aclose(self) -> None:
        errors: list[Exception] = []
        for client in self._clients:
            if client is None:
                continue
            try:
                await client.aclose()
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)
        if errors:
            raise errors[0]

    def __getattr__(self, name: str):  # type: ignore[no-untyped-def]
        # Profiles with multiple keys remain usable by existing single-client roles.
        try:
            keys = object.__getattribute__(self, "_keys")
        except AttributeError:
            raise AttributeError(name) from None
        if not keys:
            raise AttributeError(name)
        return getattr(self._client_at(0), name)
