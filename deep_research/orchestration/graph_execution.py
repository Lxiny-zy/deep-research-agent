"""Bounded graph execution, including in-flight work at interruption boundaries."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from ..execution_policy import TaskYield
from .blackboard import BranchInput, GraphBlackboard
from .dispatch import GraphSchedule
from .graph import WorkflowNode
from .types import StepRun

if TYPE_CHECKING:
    from ..agents.base import Blackboard


@dataclass(slots=True)
class _Branch:
    node_id: str
    base: BranchInput
    child: Blackboard


@dataclass(slots=True)
class GraphExecutor:
    """Run one schedule. Only the root receives a queue probe and checkpoint sink."""

    schedule: GraphSchedule
    board: GraphBlackboard
    concurrency: int
    execute: Callable[[WorkflowNode, Blackboard], Coroutine[Any, Any, tuple[Blackboard, StepRun]]]
    emit_layer: Callable[[int, list[str], int], None]
    checkpoint: Callable[[], Awaitable[None]] | None = None
    yield_probe: Callable[[], Awaitable[bool]] | None = None
    _running: dict[asyncio.Task[tuple[Blackboard, StepRun]], _Branch] = field(
        default_factory=dict, init=False
    )
    _pending_yield: TaskYield | None = field(default=None, init=False)

    def _start_ready(self) -> None:
        # A pending dynamic subflow is node-local.  Do not reuse a scope
        # snapshot containing one compose node's definition for another ready
        # node that happens to share the same dependency scope.
        snapshots: dict[tuple[frozenset[str], str | None], BranchInput] = {}
        dispatched: dict[int, list[str]] = {}
        for node in self.schedule.take_ready(self.concurrency - len(self._running)):
            scope = self.schedule.ancestors[node.id]
            cache_node = node.id if self.schedule.is_compose(node.id) else None
            snapshot_key = (scope, cache_node)
            if snapshot_key not in snapshots:
                snapshots[snapshot_key] = self.board.compose(scope, node.id)
            base = snapshots[snapshot_key]
            branch = _Branch(node.id, base, base.child())
            task = asyncio.create_task(self.execute(node, branch.child))
            self._running[task] = branch
            dispatched.setdefault(self.schedule.level[node.id], []).append(node.id)
        for level, nodes in dispatched.items():
            self.emit_layer(level, nodes, len(self._running))

    def _collect(self) -> BaseException | None:
        failure: BaseException | None = None
        finished = (task for task in self._running if task.done())
        for task in sorted(finished, key=lambda t: self.schedule.rank[self._running[t].node_id]):
            branch = self._running.pop(task)
            self.board.carry_progress(branch.child)
            try:
                outcome, step = task.result()
            except TaskYield as exc:
                if self.schedule.is_compose(branch.node_id):
                    self.board.capture_pending_compose(branch.node_id, branch.base, branch.child)
                # Drain started siblings. Cancellation or failure still wins.
                self._pending_yield = self._pending_yield or exc
            except BaseException as exc:
                if failure is None or isinstance(exc, asyncio.CancelledError):
                    failure = exc
            else:
                self.schedule.settle(branch.node_id, step.status)
                if self.schedule.active(branch.node_id):
                    self.board.record(branch.node_id, step.id, branch.base, outcome)
        self.board.synchronize(self.schedule.completed)
        return failure

    async def run(self) -> None:
        if self.concurrency < 1:
            raise ValueError("graph concurrency must be positive")
        if self.yield_probe is not None and self.checkpoint is None:
            raise ValueError("graph queue probe requires a checkpoint sink")
        self.board.synchronize(self.schedule.completed)
        saved_stage = False
        try:
            while self._running or (self.schedule.has_ready and self._pending_yield is None):
                blocked = self._pending_yield is not None or (
                    self.yield_probe is not None
                    and bool(self.schedule.completed)
                    and await self.yield_probe()
                )
                # A sibling may have ended during a queue probe or checkpoint write.
                if not blocked and not any(task.done() for task in self._running):
                    self._start_ready()
                if not self._running:
                    # A restored graph can yield before this attempt's first
                    # dispatch. Otherwise the last collection is already durable.
                    assert self.checkpoint is not None
                    if not saved_stage:
                        await self.checkpoint()
                    raise TaskYield("graph stage checkpoint saved")
                await asyncio.wait(self._running, return_when=asyncio.FIRST_COMPLETED)
                failure = self._collect()
                if failure is not None:
                    raise failure
                if self.checkpoint is not None:
                    await self.checkpoint()
                    saved_stage = True
            if self._pending_yield is not None:
                raise self._pending_yield
        except BaseException:
            if self._running:
                for task in self._running:
                    task.cancel()
                await asyncio.gather(*self._running, return_exceptions=True)
                # Include any siblings already settled before the failure checkpoint.
                self._collect()
            raise
