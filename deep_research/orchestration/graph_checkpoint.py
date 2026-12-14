"""Translate between per-node commits and the persisted v1 graph journal."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterable, Set
from copy import deepcopy
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from pydantic import TypeAdapter

from ..models import ResearchResult
from .graph_recovery import restore_delta_attempts
from .types import StepRun

if TYPE_CHECKING:
    from ..agents.base import Blackboard

GRAPH_STATE_KEY = "_graph_state"
Delta = dict[str, tuple[Any, Any]]
Origins = dict[str, list[str]]
_DELTA_ADAPTER = TypeAdapter(Delta)


def read_graph_state(checkpoint: dict) -> dict | None:
    """Only a missing key denotes a pre-journal checkpoint."""
    if GRAPH_STATE_KEY not in checkpoint:
        return None
    saved = checkpoint[GRAPH_STATE_KEY]
    if not isinstance(saved, dict):
        raise ValueError("invalid graph checkpoint journal")
    return saved


@dataclass(slots=True)
class NodeDelta:
    attempt_id: str
    changes: Delta
    # Absent only in early v1 journals, reconstructed from the producer's inputs.
    anchors: Origins | None


@dataclass(slots=True)
class PendingCompose:
    """The uncommitted inner prefix of a yielded graph compose node."""

    changes: Delta
    anchors: Origins
    # Keep the original branch input so a second interruption can extend the
    # same envelope instead of replacing it with only the latest inner delta.
    base: Any


def _load_delta(raw: dict) -> Delta:
    from ..agents.base import Blackboard

    delta = _DELTA_ADAPTER.validate_python(raw)
    for key, pair in delta.items():
        if key not in Blackboard.model_fields:
            raise ValueError(f"unknown graph checkpoint field: {key}")
        adapter: TypeAdapter[Any] = TypeAdapter(Blackboard.model_fields[key].annotation)
        delta[key] = (adapter.validate_python(pair[0]), adapter.validate_python(pair[1]))
    return delta


def _validate_origins(raw: Any) -> Origins:
    if not isinstance(raw, dict) or any(
        key not in {"results", "reflections"}
        or not isinstance(value, list)
        or any(not isinstance(item, str) for item in value)
        for key, value in raw.items()
    ):
        raise ValueError("invalid graph checkpoint compose anchors")
    return {key: list(value) for key, value in raw.items()}


class GraphJournal:
    """Own the immutable input baseline and the commits of one graph execution."""

    def __init__(
        self,
        name: str,
        nodes: list[dict],
        edges: list[dict],
        initial: Blackboard,
        *,
        saved: dict | None = None,
        history: Iterable[StepRun] = (),
        active: Set[str] = frozenset(),
    ) -> None:
        from ..agents.base import Blackboard

        self._definition = hashlib.sha256(
            json.dumps([name, nodes, edges], sort_keys=True).encode()
        ).hexdigest()
        self.commits: dict[str, NodeDelta] = {}
        self.pending_compose: dict[str, PendingCompose] = {}
        self.repairs: dict[str, ResearchResult] = {}
        if saved is None:
            # Pre-journal checkpoints already contain the outputs of completed nodes.
            self.baseline = initial.model_copy(deep=True)
        else:
            if saved.get("version") != 1 or saved.get("definition") != self._definition:
                raise ValueError("graph checkpoint does not match the workflow")
            attempts = restore_delta_attempts(history, active, saved)
            if not isinstance(saved.get("baseline"), dict):
                raise ValueError("invalid graph checkpoint baseline")
            if not isinstance(saved.get("repairs", {}), dict):
                raise ValueError("invalid graph checkpoint repairs")
            pending = saved.get("pending_compose", {})
            if not isinstance(pending, dict) or any(
                not isinstance(node, str) or not isinstance(state, dict)
                for node, state in pending.items()
            ):
                raise ValueError("invalid graph checkpoint compose progress")
            for node, state in pending.items():
                if set(state) != {"changes", "anchors", "base"}:
                    raise ValueError(f"invalid graph checkpoint compose progress for {node}")
                self.pending_compose[node] = PendingCompose(
                    _load_delta(state["changes"]),
                    _validate_origins(state["anchors"]),
                    Blackboard.model_validate(state["base"]),
                )
            self.baseline = Blackboard.model_validate(saved["baseline"])
            origins = saved.get("sequence_inputs", {})
            for node, attempt_id in attempts.items():
                if node in origins and not isinstance(origins[node], dict):
                    raise ValueError(f"invalid graph checkpoint sequence inputs for {node}")
                self.commits[node] = NodeDelta(
                    attempt_id, _load_delta(saved["deltas"][node]), deepcopy(origins.get(node))
                )
            self.repairs = {
                key: ResearchResult.model_validate(value)
                for key, value in saved.get("repairs", {}).items()
            }
        self._baseline_payload = self.baseline.model_dump(mode="json")

    def snapshot(self) -> dict[str, Any]:
        snapshot: dict[str, Any] = {
            "version": 1,
            "definition": self._definition,
            "baseline": self._baseline_payload,
            "delta_attempts": {k: v.attempt_id for k, v in self.commits.items()},
            "sequence_inputs": {
                k: deepcopy(v.anchors) for k, v in self.commits.items() if v.anchors is not None
            },
            "repairs": {k: v.model_dump(mode="json") for k, v in self.repairs.items()},
            "deltas": {
                k: _DELTA_ADAPTER.dump_python(v.changes, mode="json")
                for k, v in self.commits.items()
            },
        }
        # Keep ordinary graph checkpoints byte-compatible with v1.  The
        # optional field is emitted only while a dynamic compose node is
        # genuinely waiting for recovery.
        if self.pending_compose:
            snapshot["pending_compose"] = {
                node: {
                    "changes": _DELTA_ADAPTER.dump_python(value.changes, mode="json"),
                    "anchors": deepcopy(value.anchors),
                    "base": value.base.model_dump(mode="json"),
                }
                for node, value in self.pending_compose.items()
            }
        return snapshot
