"""SSE 事件流：进行中实时推送 / 已结束或跨进程时回放仓储。

本模块只做一件事，但这件事有三个容易写错的地方：

* **本地事件中心只是加速层**。事件同时落库，因此没有本地 hub（例如
  ``execution_mode=worker`` 下执行在别的进程）时，订阅者直接 tail 仓储即可，
  浏览器无感——跨进程订阅不需要任何消息中间件；
* **重放语义**。恢复续跑会重写 attempt 并可能复用 seq，因此状态/attempt 变化时
  游标要回绕，再靠事件指纹去重，否则用户会看到重复行或漏掉最终报告；
* **终态判定**。上一 attempt 的终态标记必须留在库里供审计，但绝不能终止一条
  正在续跑的流。
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from typing import ParamSpec, TypeVar, cast

from anyio import CancelScope
from anyio.lowlevel import checkpoint_if_cancelled
from fastapi import FastAPI

from ..observability import Event, EventHub, EventStreamGap
from ..persistence.repository import RUN_ACTIVE_STATUSES, RUN_TERMINAL_STATUSES, ResearchRepository

_REMOTE_STREAM_POLL_SECONDS = 0.5
_REMOTE_STREAM_TERMINAL_GRACE_SECONDS = 2.0
_SSE_HEARTBEAT_SECONDS = 15.0
_SSE_EVENT_BATCH_SIZE = 512
_SSE_DEDUP_WINDOW = 8192
_P = ParamSpec("_P")
_T = TypeVar("_T")


async def _stream_read(
    operation: Callable[_P, Awaitable[_T]], *args: _P.args, **kwargs: _P.kwargs
) -> _T:
    """Finish a repository read and session cleanup before handling disconnect.

    StreamingResponse uses level cancellation: every await can be cancelled
    again, including the database driver's rollback and connection return.
    Protect only the current read; checkpoints on both sides stop a closed
    stream before it starts another query or emits another frame.
    """
    await checkpoint_if_cancelled()
    with CancelScope(shield=True):
        result = await operation(*args, **kwargs)
    await checkpoint_if_cancelled()
    return result


def _sse(event: Event) -> str:
    event_id = f"id: {event.seq}\n" if event.seq is not None else ""
    return f"{event_id}data: {event.model_dump_json()}\n\n"


async def _stream_run_sse(app: FastAPI, run_id: str, *, after_seq: int = 0) -> AsyncIterator[str]:
    """Stream a run with durable replay and bounded live delivery.

    The local hub is only an acceleration layer.  Durable events are replayed
    first, then a bounded hub subscription catches up events published during
    that query.  If the subscriber falls behind (or the in-memory window is
    too old), the stream transparently switches to the append-only repository.
    When a hub closes because the attempt yielded or recovered, the repository
    tail keeps the stream alive and reattaches to the next attempt's hub.
    """
    # 先发一帧注释：GZip 与 BaseHTTPMiddleware 要等到第一个 body 块才发响应头。
    # 首个心跳最长要等 15 秒，客户端在此之前离开会被中间件记成「No response
    # returned」的 500。已断开的连接不发任何帧。
    await checkpoint_if_cancelled()
    yield ": connected\n\n"
    repo: ResearchRepository = app.state.repo
    cursor = after_seq
    terminal_deadline: float | None = None
    previous_status: str | None = None
    previous_attempt: int | None = None
    emitted: dict[tuple[int, int], str] = {}

    def fingerprint(event: Event) -> str:
        return event.model_dump_json()

    def should_emit(event: Event) -> bool:
        """Suppress duplicate durable rows after a status/attempt rewind."""
        if event.seq is None:
            return True
        key = (event.attempt, event.seq)
        value = fingerprint(event)
        if emitted.get(key) == value:
            return False
        emitted[key] = value
        if len(emitted) > _SSE_DEDUP_WINDOW:
            emitted.pop(next(iter(emitted)))
        return True

    def observe_state(status: str | None, attempt: int) -> None:
        nonlocal cursor, terminal_deadline, previous_status, previous_attempt
        if previous_status is not None and (
            status != previous_status or attempt != previous_attempt
        ):
            # ``save_events`` is a compatibility overwrite operation and may
            # reuse sequence numbers.  Rewind on state transitions, then use
            # fingerprints to avoid duplicating unchanged rows.
            cursor = after_seq
            terminal_deadline = None
        previous_status = status
        previous_attempt = attempt

    def classify(event: Event, status: str | None, attempt: int) -> tuple[bool, bool]:
        """Return ``(emit, terminal)`` for the current durable run state."""
        terminal = event.stage == "ORCHESTRATOR" and event.type in RUN_TERMINAL_STATUSES
        if terminal and (event.attempt < attempt or status in RUN_ACTIVE_STATUSES):
            return False, terminal
        expected_type = status if status in RUN_TERMINAL_STATUSES else None
        if terminal and expected_type is not None and event.type != expected_type:
            return False, terminal
        return True, terminal

    async def stable_terminal(status: str | None, attempt: int) -> bool:
        if status is None:
            # Small in-memory/unit-test apps may not have a repository row; a
            # terminal hub event is still authoritative for that local stream.
            return True
        return (
            await _stream_read(repo.get_run_status, run_id) == status
            and (await _stream_read(repo.get_run_attempt, run_id) or 1) == attempt
        )

    async def emit_durable_batch(status: str | None, attempt: int) -> tuple[bool, bool, int]:
        """Replay one bounded durable batch; return ``(terminal, exhausted, hub_cursor)``."""
        nonlocal cursor
        events = await _stream_read(
            repo.get_events, run_id, after_seq=cursor, limit=_SSE_EVENT_BATCH_SIZE
        )
        hub_cursor = cursor
        for event in events:
            if event.seq is not None and event.seq < cursor:
                continue
            emit, terminal = classify(event, status, attempt)
            if not emit:
                # A terminal row can be a stale marker for the active attempt or a
                # prior attempt about to be overwritten at the same sequence number by
                # ``save_events``; keep ``cursor`` on it for durable polling, while
                # letting ``hub_cursor`` advance past immutable prior-attempt rows so
                # ``hub.stream(after_seq=...)`` does not loop on ``EventStreamGap``.
                if event.seq is not None:
                    if not terminal:
                        cursor = max(cursor, event.seq + 1)
                    if not terminal or event.attempt < attempt:
                        hub_cursor = max(hub_cursor, event.seq + 1)
                continue
            if event.seq is not None:
                cursor = max(cursor, event.seq + 1)
                hub_cursor = max(hub_cursor, event.seq + 1)
            if not should_emit(event):
                if terminal and await stable_terminal(status, attempt):
                    return True, True, hub_cursor
                continue
            yield_event = _sse(event)
            # Async generators cannot yield from this helper, so stash the
            # pending frame for the caller through a small local queue.
            pending_frames.append(yield_event)
            if terminal and await stable_terminal(status, attempt):
                return True, True, hub_cursor
        return False, len(events) < _SSE_EVENT_BATCH_SIZE, hub_cursor

    # ``emit_durable_batch`` needs to communicate frames without duplicating
    # terminal filtering logic.  Keeping this queue local avoids any producer
    # task or unbounded relay.
    pending_frames: list[str] = []

    # 本地 hub 关闭（阶段让出、恢复续跑）后改为 tail 仓储，但每轮检查是否已有
    # 新一轮执行注册的 hub，有就挂回去，避免永久退化成 0.5 秒一次的数据库轮询。
    ended_hub: EventHub | None = None

    def attachable_hub() -> EventHub | None:
        candidate: EventHub | None = app.state.live.get(run_id)
        if candidate is None or candidate is ended_hub or getattr(candidate, "_closed", False):
            return None
        return candidate

    hub = attachable_hub()
    while True:
        if hub is not None:
            status = await _stream_read(repo.get_run_status, run_id)
            attempt_value = await _stream_read(repo.get_run_attempt, run_id)
            attempt = attempt_value or 1
            observe_state(status, attempt)
            hub_cursor = cursor
            while True:
                batch_start = cursor
                terminal, exhausted, batch_hub_cursor = await emit_durable_batch(status, attempt)
                hub_cursor = max(hub_cursor, cursor, batch_hub_cursor)
                while pending_frames:
                    yield pending_frames.pop(0)
                if terminal:
                    return
                if exhausted or cursor <= batch_start:
                    break
                status = await _stream_read(repo.get_run_status, run_id)
                attempt_value = await _stream_read(repo.get_run_attempt, run_id)
                attempt = attempt_value or 1
                observe_state(status, attempt)

            live_stream = cast(AsyncGenerator[Event, None], hub.stream(after_seq=hub_cursor))

            async def next_live_event(
                stream: AsyncGenerator[Event, None] = live_stream,
            ) -> Event:
                return await anext(stream)

            next_task: asyncio.Task[Event] | None = asyncio.create_task(next_live_event())
            try:
                while True:
                    try:
                        assert next_task is not None
                        event = await asyncio.wait_for(
                            asyncio.shield(next_task), timeout=_SSE_HEARTBEAT_SECONDS
                        )
                    except TimeoutError:
                        yield ": keep-alive\n\n"
                        continue
                    except StopAsyncIteration:
                        ended_hub = hub
                        break
                    except EventStreamGap:
                        break

                    # 只有终态类事件才需要对照仓储状态；普通进度事件的判定与状态
                    # 无关，逐条复查会让每条实时事件多读两次库。
                    if event.stage == "ORCHESTRATOR" and event.type in RUN_TERMINAL_STATUSES:
                        status = await _stream_read(repo.get_run_status, run_id)
                        attempt_value = await _stream_read(repo.get_run_attempt, run_id)
                        attempt = attempt_value or 1
                        observe_state(status, attempt)
                    if event.seq is not None and event.seq < cursor:
                        emit = False
                        terminal = False
                    else:
                        emit, terminal = classify(event, status, attempt)
                        if emit and event.seq is not None:
                            cursor = max(cursor, event.seq + 1)
                    if emit:
                        if should_emit(event):
                            yield _sse(event)
                    if terminal and emit and await stable_terminal(status, attempt):
                        return
                    next_task = asyncio.create_task(next_live_event())
            finally:
                import anyio

                with anyio.CancelScope(shield=True):
                    if next_task is not None:
                        if not next_task.done():
                            next_task.cancel()
                        await asyncio.gather(next_task, return_exceptions=True)
                    await live_stream.aclose()
            hub = None
            # A closed hub normally follows a durable terminal flush.  Still tail
            # the repository below so a queue overflow/window gap cannot lose the
            # final report or terminal marker.

        next_heartbeat = time.monotonic() + _SSE_HEARTBEAT_SECONDS
        while True:
            # Read attempt on both sides of the status query.  A recovery can bump
            # the attempt while a status read is in flight; detecting that race is
            # what prevents us from skipping a newly rewritten seq=0 event.
            attempt_before = await _stream_read(repo.get_run_attempt, run_id) or 1
            status = await _stream_read(repo.get_run_status, run_id)
            if status is None:
                yield _sse(
                    Event(
                        stage="ORCHESTRATOR",
                        type="error",
                        message="运行已被删除",
                        data={"status": "missing"},
                    )
                )
                return
            attempt_value = await _stream_read(repo.get_run_attempt, run_id)
            attempt = attempt_value or 1
            if attempt != attempt_before:
                previous_attempt = attempt_before
            observe_state(status, attempt)
            batch_start_cursor = cursor
            events = await _stream_read(
                repo.get_events, run_id, after_seq=cursor, limit=_SSE_EVENT_BATCH_SIZE
            )
            expected_type = status if status in RUN_TERMINAL_STATUSES else None
            for event in events:
                # Prior-attempt terminal markers remain in storage for audit but
                # must never terminate a resumed stream.  Likewise, a terminal
                # marker observed while the root status is active is stale.
                emit, terminal = classify(event, status, attempt)
                if event.seq is not None:
                    if event.seq < cursor:
                        continue
                else:
                    if emit:
                        cursor += 1
                if not emit:
                    if event.seq is not None and not terminal:
                        cursor = max(cursor, event.seq + 1)
                    continue
                if event.seq is not None:
                    cursor = max(cursor, event.seq + 1)
                if not should_emit(event):
                    if terminal and await stable_terminal(status, attempt):
                        return
                    continue
                yield _sse(event)
                if terminal and await stable_terminal(status, attempt):
                    return

            # Drain a durable backlog before starting the terminal grace period.
            # Otherwise a completed remote run with several pages of events can
            # synthesize its terminal frame before the real tail has been replayed.
            if len(events) == _SSE_EVENT_BATCH_SIZE and cursor > batch_start_cursor:
                continue

            now = time.monotonic()
            if expected_type is not None:
                if terminal_deadline is None:
                    terminal_deadline = now + _REMOTE_STREAM_TERMINAL_GRACE_SECONDS
                elif now >= terminal_deadline:
                    if not await stable_terminal(status, attempt):
                        terminal_deadline = None
                        continue
                    messages = {
                        "done": "运行已完成",
                        "needs_review": "运行已完成，交付内容需要复核",
                        "error": "运行失败",
                        "cancelled": "运行已取消",
                    }
                    yield _sse(
                        Event(
                            attempt=attempt,
                            stage="ORCHESTRATOR",
                            type=expected_type,
                            message=messages[expected_type],
                            data={"status": status},
                        )
                    )
                    return
            else:
                terminal_deadline = None
            if now >= next_heartbeat:
                yield ": keep-alive\n\n"
                next_heartbeat = now + _SSE_HEARTBEAT_SECONDS
            await asyncio.sleep(_REMOTE_STREAM_POLL_SECONDS)
            # Sleep first: an overflowed subscriber must not spin between a
            # still-registered hub and the repository without pausing.
            hub = attachable_hub()
            if hub is not None:
                break
