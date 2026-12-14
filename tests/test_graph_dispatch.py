"""Dependency scheduling contracts without an engine, event loop or checkpoint sink."""

from __future__ import annotations

import pytest

from deep_research.orchestration.dispatch import GraphSchedule
from deep_research.orchestration.graph import WorkflowEdge, WorkflowNode
from deep_research.orchestration.types import StepRun, StepStatus


def edge(source: str, target: str) -> WorkflowEdge:
    return WorkflowEdge(id=f"{source}-{target}", source=source, target=target)


def attempt(node_id: str, status: StepStatus, error: str | None = None) -> StepRun:
    return StepRun(node_id=node_id, label=node_id, kind="agent", status=status, error=error)


def take(schedule: GraphSchedule, slots: int) -> list[str]:
    return [node.id for node in schedule.take_ready(slots)]


def test_dispatch_uses_free_slots_and_dependency_order_without_layer_barriers() -> None:
    schedule = GraphSchedule(
        [WorkflowNode(id=name) for name in ("join", "slow", "fast", "next")],
        [
            edge("fast", "next"),
            edge("next", "join"),
            edge("slow", "join"),
        ],
    )

    assert take(schedule, 0) == []
    assert schedule.has_ready
    assert take(schedule, 1) == ["slow"]
    assert take(schedule, 3) == ["fast"]
    assert schedule.should_run("fast", lambda _: False)
    assert not schedule.has_ready

    schedule.settle("fast", StepStatus.SUCCEEDED)
    assert take(schedule, 1) == ["next"]
    assert schedule.ancestors["next"] == {"fast"}
    schedule.settle("next", StepStatus.SUCCEEDED)
    assert not schedule.has_ready

    schedule.settle("slow", StepStatus.SUCCEEDED)
    assert take(schedule, 1) == ["join"]
    assert schedule.ancestors["join"] == {"slow", "fast", "next"}


@pytest.mark.parametrize(
    ("outcome", "b_matches", "expected"),
    [
        (StepStatus.SUCCEEDED, True, [True, True, True]),
        (StepStatus.SUCCEEDED, False, [True, False, False]),
        (StepStatus.FAILED, True, [True, True, False]),
        (StepStatus.SKIPPED, True, [True, False, False]),
    ],
)
def test_joins_distinguish_conditions_isolated_failures_and_skips(
    outcome: StepStatus, b_matches: bool, expected: list[bool]
) -> None:
    modes = ("any", "all", "success_all")
    nodes = [WorkflowNode(id=name) for name in ("a", "b")]
    nodes.extend(WorkflowNode(id=mode, join_mode=mode) for mode in modes)
    schedule = GraphSchedule(
        nodes,
        [edge(parent, mode) for parent in ("a", "b") for mode in modes],
    )

    assert take(schedule, 2) == ["a", "b"]
    schedule.settle("b", outcome)
    assert not schedule.has_ready
    schedule.settle("a", StepStatus.SUCCEEDED)
    assert take(schedule, 3) == list(modes)

    evaluated: list[str] = []

    def check(link: WorkflowEdge) -> bool:
        evaluated.append(link.source)
        return link.source == "a" or b_matches

    assert [schedule.should_run(mode, check) for mode in modes] == expected
    # A skipped source is not an active condition edge and is intentionally
    # short-circuited; other source edges are still evaluated for every join.
    assert evaluated == (["a"] if outcome == StepStatus.SKIPPED else ["a", "b"]) * 3


def test_parallel_edges_consume_one_completion_and_evaluate_each_condition() -> None:
    schedule = GraphSchedule(
        [WorkflowNode(id=name) for name in ("a", "b", "join")],
        [
            WorkflowEdge(id=condition, source="a", target="join", condition=condition)
            for condition in ("true", "invalid", "also-invalid")
        ]
        + [edge("b", "join")],
    )

    assert take(schedule, 2) == ["a", "b"]
    schedule.settle("a", StepStatus.SUCCEEDED)
    assert not schedule.has_ready
    schedule.settle("b", StepStatus.SUCCEEDED)
    assert take(schedule, 1) == ["join"]

    evaluated: list[str] = []

    def check(link: WorkflowEdge) -> bool:
        evaluated.append(link.id)
        return link.id != "invalid"

    assert schedule.should_run("join", check)
    assert evaluated == ["true", "invalid", "also-invalid", "b-join"]


@pytest.mark.parametrize(
    "interruption",
    [StepStatus.RETRYING, StepStatus.FAILED, StepStatus.CANCELLED, StepStatus.RUNNING],
)
def test_resume_uses_latest_attempt_and_only_retries_recoverable_history(
    interruption: StepStatus,
) -> None:
    history = [
        attempt("a", StepStatus.FAILED, "old failure"),
        attempt("a", StepStatus.SUCCEEDED),
        attempt("b", StepStatus.SKIPPED, "manual skip"),
        attempt("c", StepStatus.SKIPPED, "incoming conditions not matched"),
        attempt("d", StepStatus.SUCCEEDED),
        attempt("d", interruption),
        attempt("nested-role", StepStatus.SUCCEEDED),
    ]
    schedule = GraphSchedule(
        [WorkflowNode(id=name) for name in ("a", "b", "c", "d")],
        [edge("a", "b"), edge("a", "c"), edge("a", "d")],
        history,
    )

    assert schedule.completed == {"a", "b"}
    assert schedule.succeeded("a")
    assert take(schedule, 2) == ["c", "d"]


def test_settle_rejects_duplicate_unassigned_and_nonterminal_outcomes() -> None:
    schedule = GraphSchedule([WorkflowNode(id="a")], [])
    with pytest.raises(ValueError):
        schedule.settle("a", StepStatus.SUCCEEDED)
    assert take(schedule, 1) == ["a"]
    with pytest.raises(ValueError):
        schedule.settle("a", StepStatus.RUNNING)
    schedule.settle("a", StepStatus.FAILED)
    with pytest.raises(ValueError):
        schedule.settle("a", StepStatus.SUCCEEDED)
