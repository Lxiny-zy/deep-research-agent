"""Blackboard commits and deterministic branch composition for workflow graphs."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Set
from copy import deepcopy
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, cast

from ..execution_policy import COMMITTED_PROGRESS_KEYS, committed_research_progress
from ..models import ResearchResult
from .graph_checkpoint import Delta, GraphJournal, NodeDelta, Origins, PendingCompose
from .projection import ARTIFACT_MANIFEST_SCRATCH_KEY, ARTIFACT_SLUG_SCRATCH_KEY, PLAN_SCRATCH_KEY

if TYPE_CHECKING:
    from ..agents.base import Blackboard

_MISSING = object()
_GRAPH_CONTROL_KEYS = frozenset(
    {
        "_deadline_at",
        "_task_deadline_at",
        "_task_model_call_scope",
        "_attempt_elapsed_origin",
        "_recovery",
        "_resource_wait",
        "_runtime_metrics",
        "_orchestration_run",
        # The baseline retains the compiled declarations. Each new branch
        # reads the current root's plan and artifact index at dispatch time.
        PLAN_SCRATCH_KEY,
        ARTIFACT_MANIFEST_SCRATCH_KEY,
        ARTIFACT_SLUG_SCRATCH_KEY,
        *COMMITTED_PROGRESS_KEYS,
    }
)


def _graph_control_keys() -> frozenset[str]:
    from ..workbench.contract import CONTRACT_SCRATCH_KEY

    return _GRAPH_CONTROL_KEYS | {CONTRACT_SCRATCH_KEY}


def result_fingerprint(result: ResearchResult) -> str:
    return hashlib.sha256(
        json.dumps(result.model_dump(mode="json"), sort_keys=True).encode()
    ).hexdigest()


def commit_blackboard(target: Blackboard, source: Blackboard) -> Blackboard:
    """Commit a successful isolated attempt while preserving target identity."""
    for field_name in target.__class__.model_fields:
        setattr(target, field_name, getattr(source, field_name))
    return target


def carry_committed_progress(target: Blackboard, source: Blackboard) -> None:
    """Preserve durable progress without committing a failed candidate's content."""
    merge_committed_progress(target.scratch, source.scratch)


def merge_committed_progress(target: dict[str, Any], source: dict[str, Any]) -> None:
    """Only validated fingerprints may cross a speculative branch boundary."""
    for key in COMMITTED_PROGRESS_KEYS:
        if progress := committed_research_progress(source, key):
            existing = committed_research_progress(target, key)
            target[key] = {**existing, **progress}


def merge_parallel_value(base: Any, current: Any, branch: Any) -> Any:
    """Apply one branch's change relative to a shared layer snapshot."""
    if branch is _MISSING:
        return _MISSING
    if base is not _MISSING and branch == base:
        return current

    if (
        isinstance(branch, dict)
        and (base is _MISSING or isinstance(base, dict))
        and (current is _MISSING or isinstance(current, dict))
    ):
        base_dict: dict[Any, Any] = {} if base is _MISSING else cast("dict[Any, Any]", base)
        merged: dict[Any, Any] = (
            {} if current is _MISSING else deepcopy(cast("dict[Any, Any]", current))
        )
        keys = dict.fromkeys([*base_dict.keys(), *branch.keys()])
        for key in keys:
            merged_value = merge_parallel_value(
                base_dict.get(key, _MISSING),
                merged.get(key, _MISSING),
                branch.get(key, _MISSING),
            )
            if merged_value is _MISSING:
                merged.pop(key, None)
            else:
                merged[key] = merged_value
        return merged

    if isinstance(branch, list) and (base is _MISSING or isinstance(base, list)):
        base_list: list[Any] = [] if base is _MISSING else cast("list[Any]", base)
        if len(branch) >= len(base_list) and branch[: len(base_list)] == base_list:
            additions = branch[len(base_list) :]
            if current is _MISSING:
                return deepcopy(branch)
            if isinstance(current, list):
                return [*deepcopy(current), *deepcopy(additions)]
        if (
            isinstance(current, list)
            and len(current) >= len(base_list)
            and current[: len(base_list)] == base_list
        ):
            # A destructive edit wins for the baseline portion, but it must
            # not erase another branch's independent append-only delta.
            return [*deepcopy(branch), *deepcopy(current[len(base_list) :])]

    return deepcopy(branch)


def _scratch_delta(base: dict[str, Any], branch: dict[str, Any]) -> tuple[dict, dict]:
    """Retain changed leaves instead of keeping whole branch checkpoints alive."""
    before: dict[str, Any] = {}
    after: dict[str, Any] = {}
    for key in dict.fromkeys([*base, *branch]):
        old, new = base.get(key, _MISSING), branch.get(key, _MISSING)
        if old == new:
            continue
        if new is _MISSING:
            before[key] = None
        elif isinstance(old, dict) and isinstance(new, dict):
            before[key], after[key] = _scratch_delta(old, new)
        else:
            if old is not _MISSING:
                before[key] = old
            after[key] = new
    return before, after


def _blackboard_delta(base: Blackboard, branch: Blackboard) -> Delta:
    delta: Delta = {}
    controls = _graph_control_keys()
    for key in ("query", "plan", "report", "results", "reflections"):
        old, new = getattr(base, key), getattr(branch, key)
        if old == new:
            continue
        if key in {"results", "reflections"} and new[: len(old)] == old:
            # Append-only result branches need only their new items.
            delta[key] = ([], new[len(old) :])
        else:
            delta[key] = (old, new)
    before, after = _scratch_delta(
        {k: v for k, v in base.scratch.items() if k not in controls},
        {k: v for k, v in branch.scratch.items() if k not in controls},
    )
    if before or after:
        delta["scratch"] = (before, after)
    return delta


def _merge_graph_sequence(
    before: list[Any],
    current: list[Any],
    after: list[Any],
    keys: list[str],
    anchors: list[str],
    *,
    node_id: str,
    field: str,
) -> tuple[list[Any], list[str]]:
    """Apply edits to the producer's slots, not positions in an unrelated branch."""
    if len(anchors) != len(before) or len(keys) != len(current):
        raise ValueError("invalid graph sequence checkpoint")
    updates = {
        key: after[index]
        for index, key in enumerate(anchors)
        if index < len(after) and after[index] != before[index]
    }
    removed = set(anchors[len(after) :])
    merged, merged_keys = [], []
    for key, item in zip(keys, current, strict=True):
        if key not in removed:
            merged.append(deepcopy(updates.get(key, item)))
            merged_keys.append(key)
    # A later branch may deliberately restore a slot removed by an earlier one.
    for key, item in updates.items():
        if key not in merged_keys:
            merged.append(deepcopy(item))
            merged_keys.append(key)
    for index, item in enumerate(after[len(before) :]):
        merged.append(deepcopy(item))
        merged_keys.append(json.dumps([node_id, field, index]))
    return merged, merged_keys


def _apply_blackboard_delta(
    bb: Blackboard,
    delta: Delta,
    *,
    origins: Origins,
    anchors: Origins,
    node_id: str,
) -> None:
    for key, (before, after) in delta.items():
        if key in {"results", "reflections"}:
            values, origins[key] = _merge_graph_sequence(
                before,
                getattr(bb, key),
                after,
                origins[key],
                anchors[key],
                node_id=node_id,
                field=key,
            )
            setattr(bb, key, values)
        elif key == "scratch":
            bb.scratch = merge_parallel_value(before, bb.scratch, after)
        else:
            setattr(bb, key, deepcopy(after))


@dataclass(slots=True)
class BranchInput:
    state: Blackboard
    origins: Origins

    def child(self) -> Blackboard:
        # Each role attempt already takes a deep copy. Only its outer scratch
        # ledger changes before the attempt is isolated.
        return self.state.model_copy(update={"scratch": dict(self.state.scratch)})

    def anchors(self, delta: Delta) -> Origins:
        return {
            field: self.origins[field] if pair[0] else []
            for field, pair in delta.items()
            if field in {"results", "reflections"}
        }


class GraphBlackboard:
    """Build dependency-scoped inputs and publish settled changes in topology order."""

    def __init__(
        self,
        target: Blackboard,
        journal: GraphJournal,
        ordered: tuple[str, ...],
        ancestors: Mapping[str, frozenset[str]],
    ) -> None:
        self._target = target
        self._journal = journal
        self._ordered = ordered
        self._ancestors = ancestors
        self._published: list[str] | None = None
        self._origins: Origins = {}
        self._restore_anchors()

    def _restore_anchors(self) -> None:
        # Visit producers first. Only edits to an existing sequence need the
        # original dependency snapshot. Appends carry no input positions.
        for name in self._ordered:
            commit = self._journal.commits.get(name)
            if commit is None:
                continue
            sequences = commit.changes.keys() & {"results", "reflections"}
            if any(commit.changes[key][0] for key in sequences):
                expected = self.compose(self._ancestors[name]).anchors(commit.changes)
            else:
                expected = {key: [] for key in sequences}
            if commit.anchors is not None and commit.anchors != expected:
                raise ValueError(f"graph checkpoint sequence input mismatch for {name}")
            commit.anchors = expected

    def normalize(self, state: Blackboard) -> None:
        repairs = self._journal.repairs
        if not repairs:
            return
        updated = []
        for result in state.results:
            seen: set[str] = set()
            key = result_fingerprint(result)
            while key in repairs and key not in seen:
                seen.add(key)
                result = repairs[key].model_copy(deep=True)
                key = result_fingerprint(result)
            updated.append(result)
        state.results = updated

    def record(self, node_id: str, attempt_id: str, base: BranchInput, outcome: Blackboard) -> None:
        pending = self._journal.pending_compose.get(node_id)
        if pending is None:
            changes = _blackboard_delta(base.state, outcome)
            anchors = base.anchors(changes)
        else:
            # ``base`` already contains the hydrated prefix.  Rebase the
            # settled outcome against the original input so a later join or
            # recovery reconstruction cannot lose that prefix.
            changes = _blackboard_delta(pending.base, outcome)
            anchors = {
                field: pending.anchors.get(field, base.origins[field])
                for field in changes
                if field in {"results", "reflections"}
            }
            self._journal.pending_compose.pop(node_id, None)
        self._journal.commits[node_id] = NodeDelta(attempt_id, changes, anchors)

    def carry_progress(self, child: Blackboard) -> None:
        carry_committed_progress(self._target, child)

    def _apply(self, state: Blackboard, origins: Origins, node_id: str) -> None:
        commit = self._journal.commits.get(node_id)
        if commit is None:
            return
        assert commit.anchors is not None  # Restored above or bound at commit time.
        _apply_blackboard_delta(
            state, commit.changes, origins=origins, anchors=commit.anchors, node_id=node_id
        )

    def _apply_pending(self, state: Blackboard, origins: Origins, node_id: str) -> None:
        pending = self._journal.pending_compose.get(node_id)
        if pending is None:
            return
        _apply_blackboard_delta(
            state,
            pending.changes,
            origins=origins,
            anchors=pending.anchors,
            node_id=f"compose:{node_id}",
        )

    def compose(self, scope: Set[str], node_id: str | None = None) -> BranchInput:
        state = self._journal.baseline.model_copy(deep=True)
        origins = {
            field: [json.dumps([None, field, i]) for i in range(len(getattr(state, field)))]
            for field in ("results", "reflections")
        }
        for producer_id in self._ordered:
            if producer_id in scope:
                self._apply(state, origins, producer_id)
                # A pending compose prefix becomes ordinary graph output only
                # after its outer node has settled successfully.
                self._apply_pending(state, origins, producer_id)
        # Deadlines, wait counters and durable progress belong to the live run.
        for key in _graph_control_keys():
            if key in self._target.scratch:
                state.scratch[key] = deepcopy(self._target.scratch[key])
            else:
                state.scratch.pop(key, None)
        # An interrupted dynamic subflow belongs to its outer graph node.  It
        # is intentionally applied after the live control layer and never
        # merged into the root blackboard as ordinary branch output.  This
        # keeps sibling compose nodes (and their generated definitions)
        # isolated while allowing the owning node to resume its committed
        # inner prefix.
        if node_id is not None:
            self._apply_pending(state, origins, node_id)
        self.normalize(state)
        return BranchInput(state, origins)

    def capture_pending_compose(self, node_id: str, base: BranchInput, child: Blackboard) -> None:
        """Persist a yielded compose node's inner prefix without publishing it."""
        previous = self._journal.pending_compose.get(node_id)
        origin = previous.base if previous is not None else base.state
        changes = _blackboard_delta(origin, child)
        if changes:
            self._journal.pending_compose[node_id] = PendingCompose(
                changes,
                previous.anchors if previous is not None else base.anchors(changes),
                origin.model_copy(deep=True),
            )
        else:
            # A yield before the coordinator commits a definition must retry
            # the coordinator; do not retain stale state under the node id.
            self._journal.pending_compose.pop(node_id, None)

    def synchronize(self, completed: Set[str]) -> None:
        order = [n for n in self._ordered if n in completed]
        previous = self._published
        if previous is None or order[: len(previous)] != previous:
            # A late earlier branch must not override a later branch's edits.
            rebuilt = self.compose(completed)
            commit_blackboard(self._target, rebuilt.state)
            self._origins = rebuilt.origins
        else:
            for node_id in order[len(previous) :]:
                self._apply_pending(self._target, self._origins, node_id)
                self._apply(self._target, self._origins, node_id)
            self.normalize(self._target)
        for node_id in order:
            # Once settled, the prefix is represented by the normal node
            # commit (or by the rebuilt target above), not by a retry envelope.
            self._journal.pending_compose.pop(node_id, None)
        self._published = order

    def has_parallel_results(self, scope: Set[str]) -> bool:
        commits = self._journal.commits
        writers = [
            n
            for n in self._ordered
            if n in scope and n in commits and "results" in commits[n].changes
        ]
        return any(
            a not in self._ancestors[b] for i, a in enumerate(writers) for b in writers[i + 1 :]
        )
