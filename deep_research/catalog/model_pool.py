"""Fail over model-profile credentials only when the provider rejects pre-generation."""

from __future__ import annotations

import copy
import time
from collections.abc import AsyncIterator, Callable, Sequence
from typing import Any

from ..llm import LLM
from ..observability import Tracer
from ..provider_limits import ProviderBusyError, current_fail_fast_on_limit
from ..tools.key_health import KeyHealth, failure_kind, shared_health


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
        self._shared_capabilities: dict[str, bool] = {
            "prefix_messages": True,
            "stream_usage": True,
        }
        self._shared_calibration: dict[str, float] = {}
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

    def for_role(self, role: str) -> ModelKeyPool:
        bound = copy.copy(self)
        bound._call_role = role
        return bound

    def _bound_client(self, client: LLM) -> LLM:
        bound = client.for_role(self._call_role) if self._call_role else client
        if self._tracer_override is not None:
            if bound is client:
                bound = copy.copy(client)
            bound.tracer = self._tracer_override
        return bound

    def _health(self, index: int, client: LLM | None = None) -> KeyHealth:
        api_key = self._keys[index]
        base = self._base_url
        if not base and client is not None:
            base = str(getattr(getattr(client, "settings", None), "llm_base_url", None) or "")
        namespace = f"{self._profile_id}\0{base}"
        return shared_health(self._health_scope, namespace, api_key)

    def _has_other_ready_key(self, current_index: int) -> bool:
        return any(
            idx != current_index and self._health(idx).ready for idx in range(len(self._keys))
        )

    async def _call(self, method: str, *args: Any, **kwargs: Any) -> Any:
        failures: list[Exception] = []
        limited_delays: list[float] = []
        for index in range(len(self._keys)):
            health = self._health(index)
            if not health.ready:
                if health.status == "limited":
                    limited_delays.append(max(1.0, health.retry_at - time.monotonic()))
                continue
            client = self._client_at(index)
            fail_fast = self._has_other_ready_key(index)
            token = current_fail_fast_on_limit.set(fail_fast)
            try:
                bound = self._bound_client(client)
                result = await getattr(bound, method)(*args, **kwargs)
                if health.ready:
                    health.status = "ready"
                return result
            except Exception as exc:
                marked = self._mark_unavailable(index, client, exc)
                if marked is None:
                    raise
                kind, delay = marked
                failures.append(exc)
                if kind == "limited":
                    limited_delays.append(delay)
            finally:
                current_fail_fast_on_limit.reset(token)
        self._raise_unavailable(failures, limited_delays)

    def _mark_unavailable(
        self, index: int, client: LLM, exc: Exception
    ) -> tuple[str, float] | None:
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
            if kind is None or status not in {401, 402, 403, 429}:
                return None
            delay = health.fail(exc, kind)
            if status == 402:
                # Payment-required responses are terminal for the current key until
                # topped up, not transient rate-limit backpressure.
                delay = 24 * 60 * 60
                health.retry_at = max(health.retry_at, time.monotonic() + delay)
                health.status = "payment_required"
                recorded_kind = "payment_required"
            else:
                recorded_kind = "limited" if status == 429 else "invalid"
                health.status = recorded_kind
        if self._has_other_ready_key(index):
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
        raise RuntimeError(
            f"模型档案 {self._profile_id} 的凭据均不可用（鉴权失败或余额不足）"
        )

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
        for index in range(len(self._keys)):
            health = self._health(index)
            if not health.ready:
                if health.status == "limited":
                    limited_delays.append(max(1.0, health.retry_at - time.monotonic()))
                continue
            client = self._client_at(index)
            emitted = False
            fail_fast = self._has_other_ready_key(index)
            token = current_fail_fast_on_limit.set(fail_fast)
            try:
                bound = self._bound_client(client)
                async for delta in bound.stream(*args, **kwargs):
                    emitted = True
                    yield delta
                if health.ready:
                    health.status = "ready"
                return
            except Exception as exc:
                if emitted:
                    raise
                marked = self._mark_unavailable(index, client, exc)
                if marked is None:
                    raise
                kind, delay = marked
                failures.append(exc)
                if kind == "limited":
                    limited_delays.append(delay)
            finally:
                current_fail_fast_on_limit.reset(token)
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
