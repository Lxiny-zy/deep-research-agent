"""Choose a coherent set of prior DAG outcomes without executing or replaying work."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Set
from typing import Any

from .types import StepRun, StepStatus

# Persisted in StepRun.error. A recovered upstream may change this decision.
CONDITIONS_SKIP_REASON = "incoming conditions not matched"


def restore_delta_attempts(
    history: Iterable[StepRun], active: Set[str], journal: Mapping[str, Any]
) -> dict[str, str]:
    """Validate reusable deltas against their producing attempts before dispatch."""
    deltas = journal.get("deltas", {})
    attempts = journal.get("delta_attempts")
    # Older journals may already include a completed node in their baseline.
    # Only demand a separate delta when its origin or attempt was recorded.
    expected = committed_nodes(journal) & active
    if missing := expected - deltas.keys():
        raise ValueError(f"graph checkpoint missing deltas for {sorted(missing)}")
    latest = {row.node_id: row.id for row in history if row.node_id in active}
    bindings = {name: latest[name] for name in deltas if name in active}
    if attempts is not None:
        for name, attempt_id in bindings.items():
            if attempts.get(name) != attempt_id:
                raise ValueError(f"graph checkpoint attempt mismatch for {name}")
    return bindings


def committed_nodes(journal: Mapping[str, Any]) -> set[str]:
    """Return nodes with checkpoint evidence without inferring it from old failures."""
    recorded: set[str] = set()
    for field in ("deltas", "sequence_inputs", "delta_attempts"):
        value = journal.get(field, {})
        if not isinstance(value, Mapping):
            raise ValueError(f"invalid graph checkpoint {field}")
        recorded.update(value)
    return recorded


def reusable_outcomes(
    history: Iterable[StepRun],
    ancestors: Mapping[str, frozenset[str]],
    committed: Set[str],
    *,
    bound_inputs: Set[str] = frozenset(),
) -> dict[str, StepStatus]:
    """Recover the latest attempts and the isolated failures their outputs depend on."""
    latest = {
        row.node_id: (index, row) for index, row in enumerate(history) if row.node_id in ancestors
    }
    outcomes: dict[str, StepStatus] = {}
    for name, (index, row) in latest.items():
        if row.status == StepStatus.SKIPPED and row.error != CONDITIONS_SKIP_REASON:
            outcomes[name] = row.status
        if row.status == StepStatus.SUCCEEDED:
            outcomes[name] = row.status
        # An unfinished consumer can already have durable work tied to its
        # inputs. Keep the dependency snapshot without settling the consumer.
        has_output = row.status == StepStatus.SUCCEEDED and name in committed
        if not has_output and name not in bound_inputs:
            continue
        # Fail-fast interruptions have no committed delta, even an empty one.
        for source in ancestors[name] & committed:
            if source in latest:
                position, attempt = latest[source]
                if position < index and attempt.status == StepStatus.FAILED:
                    outcomes[source] = StepStatus.FAILED
    return outcomes
