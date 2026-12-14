"""A resumed consumer must still see the inputs used by its saved work."""

from __future__ import annotations

from collections import Counter

import pytest

from deep_research.agents.base import Blackboard
from deep_research.execution_policy import TaskYield
from deep_research.models import ResearchResult
from deep_research.orchestration import StepRun, StepStatus, WorkflowRun
from deep_research.orchestration.dispatch import restored_linear_steps
from deep_research.workflow import Workflow
from tests.test_graph_ready_scheduling import engine_for, graph
from tests.test_team_recovery import board, questions


def chain(names, as_graph):
    if as_graph:
        return graph(names, list(zip(names, names[1:], strict=False)))
    return Workflow(name="chain", steps=[{"agent": name} for name in names])


async def run_to_completion(settings, workflow, action, initial, pauses):
    saved = None
    for _ in range(pauses):
        engine = engine_for(settings, action, resume_run=saved)
        with pytest.raises(TaskYield):
            await engine.run(workflow, initial)
        saved = WorkflowRun.model_validate_json(engine.runtime.run.model_dump_json())
        initial = Blackboard.model_validate(saved.checkpoint)
    frozen = saved.model_dump_json() if saved else None
    engine = engine_for(settings, action, resume_run=saved)
    result = await engine.run(workflow, initial)
    if saved:
        assert saved.model_dump_json() == frozen
    return result, engine.runtime.run


@pytest.mark.parametrize("as_graph", [False, True])
async def test_settled_consumer_keeps_its_partial_inputs_across_resumes(settings, as_graph):
    workflow = chain(["source", "consumer", "finish"], as_graph)

    async def execute(pauses):
        calls = Counter()

        async def action(name, bb):
            calls[name] += 1
            if name == "source":
                bb.scratch["source"] = "complete"
                if calls[name] == 1:
                    raise ValueError("isolated")
            if name == "consumer":
                bb.scratch["used"] = bb.scratch.get("source", "partial")
            if name == "finish" and calls[name] <= pauses:
                raise TaskYield("finish")

        result, run = await run_to_completion(
            settings, workflow, action, Blackboard(query="q"), pauses
        )
        assert calls["finish"] == pauses + 1
        return (
            result.scratch.get("source"),
            result.scratch["used"],
            run.output["failed_steps"],
            calls["source"],
            calls["consumer"],
        )

    assert await execute(0) == await execute(2) == (None, "partial", ["source"], 1, 1)


@pytest.mark.parametrize("as_graph", [False, True])
@pytest.mark.parametrize("pause", ["pending", "aggregator"])
async def test_incomplete_team_keeps_upstream_input_and_reuses_child(settings, as_graph, pause):
    workflow = chain(["source", "team", "finish"], as_graph)
    if as_graph:
        workflow.nodes[1]["step"] = {"kind": "team_fanout"}
    else:
        workflow.steps[1].kind = "team_fanout"
    calls = Counter()

    async def action(name, bb):
        calls[name] += 1
        if name == "source" and calls[name] == 1:
            raise ValueError("isolated")
        if name == pause and calls[name] <= 2:
            raise TaskYield(name)
        if name in {"source", "done", "pending"}:
            bb.results.append(ResearchResult(sub_question=name))

    result, run = await run_to_completion(
        settings, workflow, action, board(["done"], ["pending"]), 2
    )
    assert questions(result) == ["base", "done", "pending"]
    assert calls == Counter(source=1, done=1, pending=1, aggregator=1, finish=1) + Counter(
        {pause: 2}
    )
    assert run.output["degraded"] and run.output["failed_steps"] == ["source"]
    assert "_team_state" not in run.checkpoint


@pytest.mark.parametrize("as_graph", [False, True])
async def test_nested_success_without_parent_commit_does_not_freeze_input(settings, as_graph):
    workflow = chain(["source", "delegate"], as_graph)
    inner = chain(["inner"], False)
    calls = Counter()

    async def action(name, bb):
        calls[name] += 1
        if name == "source":
            if calls[name] == 1:
                raise ValueError("isolated")
            bb.scratch["source"] = "complete"
        if name == "delegate" and calls[name] == 1:
            await engine.run(inner, bb)
            raise TaskYield("no parent output")

    engine = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await engine.run(workflow, Blackboard(query="q"))
    saved = WorkflowRun.model_validate_json(engine.runtime.run.model_dump_json())
    engine = engine_for(settings, action, resume_run=saved)
    result = await engine.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert calls == {"source": 2, "delegate": 2, "inner": 1}
    assert result.scratch["source"] == "complete" and not engine.runtime.run.output["degraded"]


async def test_team_progress_does_not_bind_an_unrelated_failed_branch(settings):
    settings.workflow_max_concurrency = 2
    workflow = graph(["other", "team", "finish"], [("other", "finish"), ("team", "finish")])
    workflow.nodes[1]["step"] = {"kind": "team_fanout"}
    calls = Counter()

    async def action(name, bb):
        calls[name] += 1
        if name == "other" and calls[name] == 1:
            raise ValueError("isolated")
        if name == "aggregator" and calls[name] == 1:
            raise TaskYield(name)
        if name in {"other", "child"}:
            bb.results.append(ResearchResult(sub_question=name))

    result, run = await run_to_completion(settings, workflow, action, board(["child"]), 1)
    assert questions(result) == ["base", "other", "child"]
    assert calls == {"other": 2, "child": 1, "aggregator": 2, "finish": 1}
    assert not run.output["degraded"]


@pytest.mark.parametrize(
    ("history", "expected"),
    [
        ([(1, "failed"), (2, "succeeded"), (2, "retrying")], set()),
        ([(1, "failed"), (2, "succeeded"), (1, "failed")], {2}),
        ([(2, "failed"), (1, "succeeded")], {1}),
        ([(1, "failed"), (2, "skipped")], {2}),
        ([(1, "failed"), (2, "failed"), (3, "succeeded")], {1, 2, 3}),
        ([(1, "failed"), (2, "succeeded"), (3, "failed")], {1, 2}),
    ],
)
def test_linear_recovery_uses_latest_attempt_and_both_orders(history, expected):
    rows = (
        StepRun(node_id=f"step-{index}", label="same", kind="agent", status=StepStatus(status))
        for index, status in history
    )
    assert restored_linear_steps(3, rows) == {f"step-{i}" for i in expected}


async def test_team_resume_requires_recorded_input_delta_before_dispatch(settings):
    workflow = chain(["source", "team"], True)
    workflow.nodes[1]["step"] = {"kind": "team_fanout"}
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "source":
            raise ValueError("isolated")
        if name == "aggregator":
            raise TaskYield("merge")

    engine = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await engine.run(workflow, board(["child"]))
    saved = WorkflowRun.model_validate_json(engine.runtime.run.model_dump_json())
    del saved.checkpoint["_graph_state"]["deltas"]["source"]
    engine = engine_for(settings, action, resume_run=saved)
    with pytest.raises(ValueError, match="missing.*source"):
        await engine.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert calls == ["source", "child", "aggregator"]
