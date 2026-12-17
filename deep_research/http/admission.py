"""Compatibility utility for callers that need process-local admission.

Research HTTP requests now use the durable fair queue in both execution modes.
This helper is not a cluster-wide scheduler and does not govern those requests.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time

from fastapi import FastAPI, HTTPException, Request

from .auth import principal_for

logger = logging.getLogger(__name__)


class RunAdmissionLimit(RuntimeError):
    """Raised when the process-local run admission queue is saturated."""

    def __init__(self, *, queue_full: bool) -> None:
        self.queue_full = queue_full
        super().__init__("run admission capacity exhausted")


class RunAdmissionLease:
    """A single active-run slot, released exactly once."""

    def __init__(self, admission: RunAdmission) -> None:
        self._admission = admission
        self._active = False
        self._released = False

    async def wait(self) -> None:
        if not self._released and not self._active:
            await self._admission.activate(self)

    def release(self) -> None:
        if self._released:
            return
        self._admission.release(self)
        self._released = True


class RunAdmission:
    """Bounded process-local admission for background research runs.

    ``asyncio`` tasks are intentionally not created until a lease is acquired.
    Requests beyond ``max_active_runs`` wait in a bounded queue; once that
    queue is full the caller receives an overload response instead of growing
    memory without limit.  Cross-process deployments still need an external
    coordinator for a cluster-wide limit.
    """

    def __init__(self, max_active_runs: int, max_queued_runs: int) -> None:
        if max_active_runs < 1:
            raise ValueError("max_active_runs must be >= 1")
        if max_queued_runs < 0:
            raise ValueError("max_queued_runs must be >= 0")
        self.max_active_runs = max_active_runs
        self.max_queued_runs = max_queued_runs
        self.active = 0
        self.queued = 0
        self._wake = asyncio.Event()

    def configure(self, max_active_runs: int, max_queued_runs: int) -> None:
        """Apply runtime changes without invalidating existing leases."""
        if max_active_runs < 1 or max_queued_runs < 0:
            raise ValueError("invalid run admission limits")
        increased = max_active_runs > self.max_active_runs
        self.max_active_runs = max_active_runs
        self.max_queued_runs = max_queued_runs
        if increased:
            self._wake.set()

    def acquire(self) -> RunAdmissionLease:
        if self.active < self.max_active_runs:
            self.active += 1
            lease = RunAdmissionLease(self)
            lease._active = True
            return lease
        if self.queued >= self.max_queued_runs:
            raise RunAdmissionLimit(queue_full=True)
        self.queued += 1
        return RunAdmissionLease(self)

    async def activate(self, lease: RunAdmissionLease) -> None:
        try:
            while self.active >= self.max_active_runs and not lease._released:
                await self._wake.wait()
                self._wake.clear()
            if lease._released:
                return
            self.queued -= 1
            self.active += 1
            lease._active = True
        except asyncio.CancelledError:
            if not lease._released:
                self.queued = max(0, self.queued - 1)
                lease._released = True
                self._wake.set()
            raise

    def try_acquire(self) -> RunAdmissionLease | None:
        """Acquire immediately for recovery workers; never joins the queue."""
        if self.active >= self.max_active_runs:
            return None
        self.active += 1
        lease = RunAdmissionLease(self)
        lease._active = True
        return lease

    def release(self, lease: RunAdmissionLease) -> None:
        if lease._active:
            if self.active <= 0:
                logger.error("run admission release underflow")
                return
            self.active -= 1
            lease._active = False
        elif not lease._released:
            self.queued = max(0, self.queued - 1)
        self._wake.set()


def _run_admission(app: FastAPI) -> RunAdmission:
    settings = app.state.settings
    admission = getattr(app.state, "run_admission", None)
    if not isinstance(admission, RunAdmission):
        admission = RunAdmission(settings.max_active_runs, settings.max_queued_runs)
        app.state.run_admission = admission
    else:
        admission.configure(settings.max_active_runs, settings.max_queued_runs)
    return admission


async def _acquire_run_slot(app: FastAPI) -> RunAdmissionLease:
    admission = _run_admission(app)
    try:
        return admission.acquire()
    except RunAdmissionLimit as exc:
        # This is service saturation, distinct from the per-client request
        # limiter above; advertise temporary unavailability consistently.
        status = 503
        raise HTTPException(
            status_code=status,
            detail="research service is overloaded; retry later",
            headers={"Retry-After": "5"},
        ) from exc


# --- Per-client request limits -------------------------------------------------
# Process-local sliding windows for the endpoints that can trigger model calls.
# When a provider coordinator exists, the same identity limit is enforced
# across processes through it.


class RateLimiter:
    """每 IP 滑动窗口限流（进程内）。只挡「触发 LLM 调用」的昂贵端点。"""

    # key 总量上限：超过即全量清理过期条目，防止海量来源 IP 让 _hits 无界增长
    _MAX_KEYS = 10_000

    def __init__(self, max_calls: int, window_seconds: float) -> None:
        self.max_calls = max_calls
        self.window = window_seconds
        self._hits: dict[str, list[float]] = {}

    def check(self, key: str) -> bool:
        now = time.monotonic()
        hits = [t for t in self._hits.get(key, []) if now - t < self.window]
        if len(hits) >= self.max_calls:
            # Refresh insertion order so capacity eviction retains recently
            # active clients.
            self._hits.pop(key, None)
            self._hits[key] = hits
            return False
        hits.append(now)
        self._hits.pop(key, None)
        self._hits[key] = hits
        if len(self._hits) > self._MAX_KEYS:
            self._prune(now)
        return True

    def _prune(self, now: float) -> None:
        """删除窗口内已无命中的 key（含清理后变空的条目），回收内存。"""
        for stale_key in list(self._hits):
            live = [t for t in self._hits[stale_key] if now - t < self.window]
            if live:
                self._hits[stale_key] = live
            else:
                del self._hits[stale_key]
        # Every key can remain live for the full window. Enforce the advertised
        # cap even when expiry cannot reclaim entries; check() refreshes dict
        # order on access, so the oldest entry is the least recently used one.
        while len(self._hits) > self._MAX_KEYS:
            del self._hits[next(iter(self._hits))]


run_limiter = RateLimiter(max_calls=10, window_seconds=60.0)
# Explicit contextual lookups and page translations must not spend the
# research-creation allowance.
reader_lookup_limiter = RateLimiter(max_calls=10, window_seconds=60.0)
reader_translate_limiter = RateLimiter(max_calls=15, window_seconds=60.0)
# 澄清判定独立限流：一次澄清循环最多 3 轮，与建 run 共用配额的话，
# 用户问三个问题就能把 10 次/分钟的建 run 额度耗掉大半。这条路径只跑
# 规则 + 本地模型（零 token、毫秒级），配额可以宽得多。
assess_limiter = RateLimiter(max_calls=30, window_seconds=60.0)


def rate_limit_key(request: Request) -> str:
    """限流 key：默认直连对端 IP；信任代理时优先取其覆盖写入的 X-Real-IP。

    开关直读环境变量（部署拓扑属性，不进 config.Settings 的研究行为配置）。
    默认关闭：直连部署下该头可被客户端伪造，信任它等于放开限流。
    """
    if os.environ.get("APP_TRUST_PROXY", "").strip().lower() in {"1", "true", "yes"}:
        real_ip = request.headers.get("x-real-ip", "").strip()
        if real_ip:
            return real_ip
        forwarded = request.headers.get("x-forwarded-for", "")
        first_hop = forwarded.split(",")[0].strip() if forwarded else ""
        if first_hop:
            return first_hop
    return request.client.host if request.client else "unknown"


async def check_rate_limit(request: Request) -> None:
    if not await shared_rate_limit(request, "create", run_limiter):
        raise HTTPException(status_code=429, detail="too many requests, slow down")


async def check_assess_rate_limit(request: Request) -> None:
    if not await shared_rate_limit(request, "assess", assess_limiter):
        raise HTTPException(status_code=429, detail="too many requests, slow down")


async def admit_reader_lookup(request: Request) -> None:
    if not await shared_rate_limit(request, "reader-lookup", reader_lookup_limiter):
        raise HTTPException(
            429,
            {"code": "reader_lookup_busy", "message": "请求过于频繁，请稍后再试。"},
            headers={"Retry-After": str(max(1, int(reader_lookup_limiter.window)))},
        )


async def admit_reader_translate(request: Request) -> None:
    if not await shared_rate_limit(request, "reader-translate", reader_translate_limiter):
        raise HTTPException(
            429,
            {"code": "reader_translation_busy", "message": "整页翻译请求过于频繁，请稍后再试。"},
            headers={"Retry-After": str(max(1, int(reader_translate_limiter.window)))},
        )


async def shared_rate_limit(request: Request, action: str, limiter: RateLimiter) -> bool:
    from ..provider_limits import current_coordinator

    coordinator = current_coordinator.get()
    principal = principal_for(request)
    identity = principal.id if principal.id != "local" else rate_limit_key(request)
    if coordinator is None:
        return limiter.check(identity)
    return await coordinator.admit_request(
        f"{action}:{identity}", limit=limiter.max_calls, window=limiter.window
    )
