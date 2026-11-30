"""质量检查里表格逐格核验与正文逐段核验并发执行，异常与结果语义与串行一致。"""

from __future__ import annotations

import asyncio

import pytest

from deep_research.persistence.repository import LeaseLostError
from deep_research.workbench import writers
from deep_research.workbench.writers import ResearchWriter, _concurrently
from tests.test_writer_recovery_paths import Auditor, Model, checked, inputs


class OverlapAuditor(Auditor):
    """正文核验开始后要等表格核验也开始才返回：串行写法会在这里卡死。"""

    def __init__(self, tables_started: asyncio.Event, prose_started: asyncio.Event):
        super().__init__()
        self.tables_started = tables_started
        self.prose_started = prose_started

    async def review(self, body):
        self.prose_started.set()
        await asyncio.wait_for(self.tables_started.wait(), 2)
        return await super().review(body)


async def test_table_and_prose_review_overlap_and_keep_serial_issue_order(settings, monkeypatch):
    tables_started, prose_started = asyncio.Event(), asyncio.Event()

    async def tables(*args, **kwargs):
        tables_started.set()
        await asyncio.wait_for(prose_started.wait(), 2)
        return ["表格问题"]

    monkeypatch.setattr(writers, "review_tables", tables)
    model = Model("BAD [1].", "BAD [1].")
    bb, ctx, template, policy = inputs(settings, model)
    auditor = OverlapAuditor(tables_started, prose_started)
    _, log = await checked(ResearchWriter(), bb, ctx, template, policy, auditor)
    remaining = list(log.remaining)
    # 表格问题仍排在正文核验问题之前，与串行时的顺序一致
    assert remaining.index("表格问题") < remaining.index("unsupported fact")


async def test_prose_failure_cancels_pending_table_review(settings, monkeypatch):
    cancelled = asyncio.Event()

    async def tables(*args, **kwargs):
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.set()
            raise
        return []

    class Lost(Auditor):
        async def review(self, body):
            await asyncio.sleep(0)
            raise LeaseLostError("lost")

    monkeypatch.setattr(writers, "review_tables", tables)
    model = Model("BAD [1].")
    bb, ctx, template, policy = inputs(settings, model)
    with pytest.raises(LeaseLostError):
        await asyncio.wait_for(checked(ResearchWriter(), bb, ctx, template, policy, Lost()), 5)
    assert cancelled.is_set()


async def test_concurrently_prefers_first_error_and_returns_in_order():
    async def value(item, delay=0.0):
        await asyncio.sleep(delay)
        return item

    async def fail(error, delay=0.0):
        await asyncio.sleep(delay)
        raise error

    assert await _concurrently(value("a", 0.01), value("b")) == ("a", "b")
    # 两方都失败：以 first 的异常为准（串行时 second 不会开始）
    with pytest.raises(ValueError):
        await _concurrently(fail(ValueError("first"), 0.01), fail(KeyError("second")))
    # 原异常原样上抛，不裹进异常组
    with pytest.raises(LeaseLostError):
        await _concurrently(value("a", 0.05), fail(LeaseLostError("lost")))


async def test_concurrently_cancellation_cancels_both_tasks():
    started, cancelled = asyncio.Event(), []

    async def slow(name):
        started.set()
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.append(name)
            raise

    task = asyncio.create_task(_concurrently(slow("a"), slow("b")))
    await started.wait()
    await asyncio.sleep(0)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert sorted(cancelled) == ["a", "b"]
