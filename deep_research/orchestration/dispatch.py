"""Deterministic workflow scheduling, independent of tasks, agents and storage."""

from __future__ import annotations

import heapq
from collections.abc import Callable, Iterable, Set

from .graph import WorkflowEdge, WorkflowNode, graph_topo_layers
from .graph_recovery import reusable_outcomes
from .types import StepRun, StepStatus


def restored_linear_steps(
    step_count: int, history: Iterable[StepRun], *, bound_inputs: Set[str] = frozenset()
) -> set[str]:
    """Select reusable root steps in one pass over the chain and its history."""
    latest = {row.node_id: (position, row.status) for position, row in enumerate(history)}
    restored: set[str] = set()
    # Both orders matter. A downstream consumer must also have run after the
    # failed attempt. A retry of an earlier step cannot bind a later failure.
    last_consumer = -1
    for index in range(step_count, 0, -1):
        name = f"step-{index}"
        if name not in latest:
            continue
        position, status = latest[name]
        if status in {StepStatus.SUCCEEDED, StepStatus.SKIPPED} or (
            status == StepStatus.FAILED and position < last_consumer
        ):
            restored.add(name)
        if status == StepStatus.SUCCEEDED or name in bound_inputs:
            last_consumer = max(last_consumer, position)
    return restored


class GraphSchedule:
    """One execution's ready queue, dependency scopes and join decisions."""

    def __init__(
        self,
        nodes: list[WorkflowNode],
        edges: list[WorkflowEdge],
        history: Iterable[StepRun] = (),
        *,
        committed: Set[str] = frozenset(),
        bound_inputs: Set[str] = frozenset(),
    ) -> None:
        layers = graph_topo_layers(nodes, edges)
        self.ordered = tuple(node.id for layer in layers for node in layer)
        self.rank = {name: i for i, name in enumerate(self.ordered)}
        self.level = {node.id: i for i, layer in enumerate(layers) for node in layer}
        self._nodes = {node.id: node for node in nodes}
        self._incoming: dict[str, list[WorkflowEdge]] = {n: [] for n in self.ordered}
        self._successors: dict[str, set[str]] = {n: set() for n in self.ordered}
        for edge in edges:
            self._incoming[edge.target].append(edge)
            self._successors[edge.source].add(edge.target)

        # Multiple conditions on the same source consume one completion.
        parents = {n: {edge.source for edge in edges} for n, edges in self._incoming.items()}
        self.ancestors: dict[str, frozenset[str]] = {}
        for name in self.ordered:
            sources = parents[name]
            self.ancestors[name] = frozenset(sources).union(*(self.ancestors[p] for p in sources))
        self._outcomes = reusable_outcomes(
            history, self.ancestors, committed, bound_inputs=bound_inputs
        )
        self._remaining: dict[str, int] = {}
        self._ready: list[int] = []
        self._dispatched: set[str] = set()
        for name in self.ordered:
            self._remaining[name] = len(parents[name] - self._outcomes.keys())
            if name not in self._outcomes and not self._remaining[name]:
                heapq.heappush(self._ready, self.rank[name])

    @property
    def completed(self) -> frozenset[str]:
        return frozenset(self._outcomes)

    @property
    def has_ready(self) -> bool:
        return bool(self._ready)

    def succeeded(self, name: str) -> bool:
        return self._outcomes.get(name) == StepStatus.SUCCEEDED

    def active(self, name: str) -> bool:
        """Only a settled, executed node contributes a branch to the graph."""
        return self._outcomes.get(name) in (StepStatus.SUCCEEDED, StepStatus.FAILED)

    def take_ready(self, slots: int) -> list[WorkflowNode]:
        batch = []
        for _ in range(min(slots, len(self._ready))):
            name = self.ordered[heapq.heappop(self._ready)]
            self._dispatched.add(name)
            batch.append(self._nodes[name])
        return batch

    def is_compose(self, name: str) -> bool:
        """Whether a node owns a dynamic subflow progress envelope."""
        return self._nodes[name].step.get("kind", "agent") == "compose"

    def should_run(self, name: str, matches: Callable[[WorkflowEdge], bool]) -> bool:
        """Evaluate every active edge so the caller can report all condition errors."""
        edges = self._incoming[name]
        if not edges:
            return True
        active = [self.active(e.source) and matches(e) for e in edges]
        mode = self._nodes[name].join_mode
        if mode == "any":
            return any(active)
        if mode == "success_all":
            return all(active) and all(self.succeeded(e.source) for e in edges)
        return all(active)

    def settle(self, name: str, outcome: StepStatus) -> None:
        """Only settled attempts release dependencies. Interruptions stay resumable."""
        if name not in self._dispatched or outcome not in {
            StepStatus.SUCCEEDED,
            StepStatus.FAILED,
            StepStatus.SKIPPED,
        }:
            raise ValueError(f"Cannot settle node {name!r} as {outcome}")
        self._dispatched.remove(name)
        self._outcomes[name] = outcome
        for successor in self._successors[name]:
            if successor in self._outcomes:
                continue
            self._remaining[successor] -= 1
            if not self._remaining[successor]:
                heapq.heappush(self._ready, self.rank[successor])
