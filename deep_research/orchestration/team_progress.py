"""Run-scoped map/reduce progress, kept outside speculative blackboards."""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from copy import deepcopy
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from pydantic import BaseModel, Field, PrivateAttr

from ..execution_policy import TaskYield, automatic_retry_blocked, transient_failure
from ..models import ResearchResult
from ..persistence.repository import LeaseLostError
from ..research_progress import ResearchProgressError
from .blackboard import carry_committed_progress, merge_committed_progress
from .types import WorkflowRun

if TYPE_CHECKING:
    from ..agents.base import Blackboard
    from ..workflow import Workflow

TEAM_STATE_KEY = "_team_state"
_JOURNAL_VERSION = 2


def _digest(value: Any) -> str:
    data = json.dumps(value, sort_keys=True, ensure_ascii=False).encode()
    return hashlib.sha256(data).hexdigest()


def _journal_digest(run: WorkflowRun, definition: dict, records: dict) -> str:
    # Step order determines the latest attempt per node. In-place retries keep
    # their step ID, while a queue reclaim can change run.attempt independently.
    history = [
        (row.id, row.node_id, row.kind, row.agent, row.attempt, row.status) for row in run.steps
    ]
    return _digest([_JOURNAL_VERSION, run.id, definition, history, records])


@dataclass(slots=True)
class TeamInput:
    workflow: Workflow
    board: Blackboard


class TeamSlot(BaseModel):
    """A committed prefix, or just the outputs once this team has settled."""

    namespace: str = Field(default_factory=lambda: uuid4().hex)
    next_step: int = Field(default=0, ge=0)
    prefix: dict[str, Any] | None = None
    results: list[ResearchResult] | None = None

    def step_id(self, index: int) -> str:
        # Only another attempt of this particular nested role replaces its
        # failure in the run's latest-attempt projection.
        return f"nested-{self.namespace}-{index}"

    def commit(self, index: int, child: Blackboard) -> None:
        try:
            self.prefix = child.model_dump(mode="json")
        except Exception as exc:
            raise ResearchProgressError("子团队步骤进度无法保存") from exc
        self.next_step = index + 1


class TeamProgress(BaseModel):
    binding: str
    slots: list[TeamSlot]
    verified: list[ResearchResult] | None = None
    _unpublished: dict[str, Any] = PrivateAttr(default_factory=dict)

    def publish_progress(self, root: Blackboard) -> None:
        # A sibling graph node can checkpoint while this node is reducing.
        # Publish only the fingerprints of work already saved by child roles.
        merge_committed_progress(root.scratch, self._unpublished)
        self._unpublished.clear()

    def save_verified(self, results: list[ResearchResult]) -> None:
        # The aggregator may edit its candidate before raising. Retain the
        # exact verified input and release the redundant branch outputs.
        self.verified = deepcopy(results)
        self.slots.clear()

    async def collect(
        self,
        parent: Blackboard,
        teams: list[TeamInput],
        execute: Callable[[TeamInput, TeamSlot], Awaitable[None]],
        isolated: Callable[[int, Exception], None],
        *,
        recover_transient: bool,
    ) -> None:
        """Drain voluntary yields, but interrupt siblings on real failures."""
        if self.verified is not None:
            parent.results = deepcopy(self.verified)
            return

        async def run_one(index: int) -> TaskYield | None:
            slot, team = self.slots[index], teams[index]
            try:
                await execute(team, slot)
            except TaskYield as exc:
                return exc
            except (LeaseLostError, ResearchProgressError):
                raise
            except Exception as exc:
                if automatic_retry_blocked(exc) or (recover_transient and transient_failure(exc)):
                    raise
                isolated(index, exc)
                slot.results = []
            else:
                slot.results = team.board.results
            finally:
                carry_committed_progress(parent, team.board)
                merge_committed_progress(self._unpublished, team.board.scratch)
            slot.prefix = None
            return None

        # Expensive operations acquire the shared run semaphore themselves.
        # Holding it here across a child workflow would deadlock nested calls.
        tasks = [
            asyncio.create_task(run_one(i))
            for i, slot in enumerate(self.slots)
            if slot.results is None
        ]
        try:
            interruptions = await asyncio.gather(*tasks)
        except BaseException:
            for task in tasks:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
        for interruption in interruptions:
            if interruption is not None:
                raise interruption
        for slot in self.slots:
            assert slot.results is not None
            parent.results.extend(deepcopy(slot.results))


class TeamJournal:
    """One independent record per in-flight parent node, persisted by the root."""

    def __init__(self) -> None:
        self._records: dict[str, TeamProgress] = {}

    def __contains__(self, node_id: str) -> bool:
        return node_id in self._records

    @property
    def bound_inputs(self) -> frozenset[str]:
        """These parents still need to run, using their original dependency inputs."""
        return frozenset(self._records)

    def restore(self, run: WorkflowRun, definition: dict[str, Any]) -> None:
        if TEAM_STATE_KEY not in run.checkpoint:
            return
        try:
            saved = run.checkpoint[TEAM_STATE_KEY]
            records = saved["records"]
            version = saved["version"]
            if type(version) is not int or version not in (1, _JOURNAL_VERSION) or not records:
                raise ValueError("invalid team checkpoint")
            # v1 never recorded attempt identity. Read its original digest only
            # for explicit v1 snapshots and upgrade on the next checkpoint.
            expected = (
                _digest([run.id, definition, records])
                if version == 1
                else _journal_digest(run, definition, records)
            )
            if saved["digest"] != expected:
                raise ValueError("inconsistent team checkpoint")
            self._records = {
                key: TeamProgress.model_validate(value, strict=True)
                for key, value in records.items()
            }
        except Exception as exc:
            raise ResearchProgressError("多团队进度与当前运行或流程不一致，已停止恢复") from exc

    def save(self, checkpoint: dict, run: WorkflowRun, definition: dict) -> None:
        if self._records:
            records = {k: v.model_dump(mode="json") for k, v in self._records.items()}
            checkpoint[TEAM_STATE_KEY] = {
                "version": _JOURNAL_VERSION,
                "records": records,
                "digest": _journal_digest(run, definition, records),
            }

    def publish_progress(self, root: Blackboard) -> None:
        for record in self._records.values():
            record.publish_progress(root)

    def discard(self, node_id: str) -> None:
        self._records.pop(node_id, None)

    def bind(
        self,
        node_id: str,
        inputs: dict[str, Any],
        teams: list[TeamInput],
    ) -> TeamProgress:
        from ..agents.base import Blackboard

        plans = [[t.board.query, t.workflow.model_dump(mode="json")] for t in teams]
        binding = _digest([node_id, inputs, plans])
        record = self._records.get(node_id)
        if record is None:
            record = self._records[node_id] = TeamProgress(
                binding=binding, slots=[TeamSlot() for _ in teams]
            )
        if record.binding != binding:
            raise ResearchProgressError("多团队进度与父步骤或子任务输入不一致")
        if record.verified is None:
            # Validate every pending prefix before launching even the first team.
            try:
                for slot, team in zip(record.slots, teams, strict=True):
                    if slot.results is not None:
                        continue
                    if slot.next_step >= len(team.workflow.steps) or bool(slot.next_step) != (
                        slot.prefix is not None
                    ):
                        raise ValueError("invalid team cursor")
                    if slot.prefix is not None:
                        team.board = Blackboard.model_validate(slot.prefix)
            except Exception as exc:
                raise ResearchProgressError("多团队子步骤进度无法恢复") from exc
        return record
