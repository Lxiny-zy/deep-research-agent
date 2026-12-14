"""Root lifecycle and durable boundaries shared by graph and linear scheduling."""

from __future__ import annotations

import asyncio

import pytest

from deep_research.agents.base import Blackboard
from deep_research.execution_policy import TaskYield
from deep_research.orchestration import RunStatus, StepStatus, WorkflowRun
from deep_research.persistence.repository import LeaseLostError
from deep_research.workflow import Step, Workflow
from tests.test_graph_ready_scheduling import engine_for, graph


def workflow(as_graph):
    if as_graph:
        return graph(["first", "last"], [("first", "last")])
    return Workflow(name="sequence", steps=[{"agent": "first"}, {"agent": "last"}])


def events(engine):
    return [e.data.get("event_name") for e in engine.ctx.tracer.events if e.data]


@pytest.mark.parametrize("as_graph", [False, True])
async def test_saved_stages_and_terminal_snapshot_survive_later_steps(settings, as_graph):
    retained, serialized = [], []

    async def save(run):
        # A sink can retain the handoff for serialization after returning.
        retained.append(run)
        serialized.append(run.model_dump_json())

    async def action(name, bb):
        bb.scratch.setdefault("roles", []).append(name)

    engine = engine_for(settings, action, checkpoint_sink=save)
    result = await engine.run(workflow(as_graph), Blackboard(query="q"))
    assert len(retained) == 3
    assert [item.model_dump_json() for item in retained] == serialized
    assert retained[0].checkpoint["scratch"]["roles"] == ["first"]
    assert len(retained[0].steps) == 1 and retained[0].status == RunStatus.RUNNING
    assert retained[-1].status == RunStatus.SUCCEEDED

    await engine.repair_step(Step(agent="repair"), result)
    assert result.scratch["roles"] == ["first", "last", "repair"]
    assert len(engine.runtime.run.steps) == 3
    assert [item.model_dump_json() for item in retained] == serialized


@pytest.mark.parametrize("as_graph", [False, True])
async def test_sink_cannot_change_the_execution_history_or_a_later_snapshot(settings, as_graph):
    saved = []

    async def save(run):
        saved.append(run)
        if len(saved) == 1:
            run.steps[0].id = "sink-local"
            run.checkpoint["scratch"]["roles"].append("sink-local")

    async def action(name, bb):
        bb.scratch.setdefault("roles", []).append(name)

    engine = engine_for(settings, action, checkpoint_sink=save)
    result = await engine.run(workflow(as_graph), Blackboard(query="q"))
    assert result.scratch["roles"] == ["first", "last"]
    assert engine.runtime.run.steps[0].id != "sink-local"
    assert saved[-1].steps[0].id == engine.runtime.run.steps[0].id
    saved[-1].checkpoint["scratch"]["roles"].clear()
    assert engine.runtime.run.checkpoint["scratch"]["roles"] == ["first", "last"]


@pytest.mark.parametrize("as_graph", [False, True])
async def test_only_confirmed_projection_is_visible_to_completed_workflow(settings, as_graph):
    projections = []

    async def save(run):
        if run.checkpoint["scratch"].get("reject"):
            raise LeaseLostError("write rejected")
        projection = {"index": {"entries": [len(projections)]}}
        projections.append(projection)
        return projection

    async def action(name, bb):
        bb.scratch[name] = True

    engine = engine_for(settings, action, checkpoint_sink=save)
    board = await engine.run(workflow(as_graph), Blackboard(query="q"))
    prior_events = events(engine)
    assert board.scratch["index"]["entries"] == [2]
    await engine.save_completed_state(board)
    projections[-1]["index"]["entries"].clear()
    assert board.scratch["index"]["entries"] == [3]
    board.scratch["index"]["entries"].append(99)
    assert engine.runtime.run.checkpoint["scratch"]["index"]["entries"] == [3]
    confirmed = engine.runtime.run.model_dump_json()
    board.scratch["reject"] = True
    with pytest.raises(LeaseLostError, match="write rejected"):
        await engine.save_completed_state(board)
    assert engine.runtime.run.model_dump_json() == confirmed
    assert events(engine) == prior_events


async def test_completed_state_update_cannot_replace_a_yielded_graph(settings):
    async def action(name, bb):
        if name == "last":
            raise TaskYield("pending")

    engine = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await engine.run(workflow(True), Blackboard(query="q"))
    pending = engine.runtime.run.model_dump_json()
    with pytest.raises(RuntimeError, match="has not completed"):
        await engine.save_completed_state(Blackboard(query="other"))
    assert engine.runtime.run.model_dump_json() == pending


@pytest.mark.parametrize("as_graph", [False, True])
@pytest.mark.parametrize("cause", ["slice", "role"])
async def test_yield_publishes_each_changed_boundary_once(settings, as_graph, cause):
    settings.run_slice_seconds = 1
    root = workflow(as_graph)
    calls, snapshots = [], []

    async def save(run):
        snapshots.append(WorkflowRun.model_validate_json(run.model_dump_json()))

    async def action(name, bb):
        calls.append(name)
        if name == "first" and cause == "slice":
            engine._slice_started -= 10
        if name == "last" and cause == "role" and calls.count(name) == 1:
            bb.scratch["draft"] = True
            raise TaskYield("pending")
        bb.scratch[name] = True

    engine = engine_for(settings, action, checkpoint_sink=save, recover_transient=True)
    with pytest.raises(TaskYield):
        await engine.run(root, Blackboard(query="q"))
    expected = [[StepStatus.SUCCEEDED]]
    if cause == "role":
        expected.append([StepStatus.SUCCEEDED, StepStatus.RETRYING])
    assert [[s.status for s in run.steps] for run in snapshots] == expected
    assert all(run.status == RunStatus.RUNNING for run in snapshots)
    assert events(engine).count("checkpoint.saved") == len(expected)
    assert "workflow.succeeded" not in events(engine)
    saved = snapshots[-1]
    assert "draft" not in saved.checkpoint["scratch"]
    assert ("_graph_state" in saved.checkpoint) == as_graph
    snapshots.clear()
    engine = engine_for(settings, action, checkpoint_sink=save, resume_run=saved)
    result = await engine.run(root, Blackboard.model_validate(saved.checkpoint))
    assert calls.count("first") == 1 and calls.count("last") == (1 if cause == "slice" else 2)
    assert result.scratch["first"] and result.scratch["last"]
    assert [run.status for run in snapshots] == [RunStatus.RUNNING, RunStatus.SUCCEEDED]
    assert "_graph_state" not in snapshots[-1].checkpoint
    assert events(engine).count("workflow.succeeded") == 1
    assert events(engine).count("checkpoint.saved") == 1


@pytest.mark.parametrize("as_graph", [False, True])
@pytest.mark.parametrize("failure", ["report", "cancel", "lease"])
async def test_root_termination_retains_stage_and_original_error(settings, as_graph, failure):
    saved = []

    async def save(run):
        saved.append(run.model_copy(deep=True))
        if run.status != RunStatus.RUNNING:
            raise LeaseLostError("rejected final write")

    async def action(name, bb):
        if name == "last":
            if failure == "cancel":
                raise asyncio.CancelledError("cancelled role")
            if failure == "lease":
                raise LeaseLostError("original lease loss")
        bb.scratch[name] = True

    engine = engine_for(settings, action, checkpoint_sink=save, require_report=True)
    if failure == "cancel":
        error, message = asyncio.CancelledError, "cancelled role"
    elif failure == "lease":
        error, message = LeaseLostError, "original lease loss"
    else:
        error, message = RuntimeError, "未生成报告"
    with pytest.raises(error, match=message):
        await engine.run(workflow(as_graph), Blackboard(query="q"))
    final = RunStatus.CANCELLED if failure == "cancel" else RunStatus.FAILED
    assert [run.status for run in saved] == [RunStatus.RUNNING] * (1 + (failure == "report")) + [
        final
    ]
    assert saved[-1].checkpoint["scratch"]["first"]
    assert ("last" in saved[-1].checkpoint["scratch"]) == (failure == "report")
    assert ("_graph_state" in saved[-1].checkpoint) == as_graph
    assert events(engine).count(f"workflow.{final.value}") == 1
    assert "workflow.succeeded" not in events(engine)


@pytest.mark.parametrize("as_graph", [False, True])
async def test_nested_yield_handled_by_parent_does_not_own_terminal_status(settings, as_graph):
    saved = []
    root = workflow(as_graph)
    inner = Workflow(name="child", steps=[{"agent": "pending"}])

    async def save(run):
        saved.append(run.model_copy(deep=True))

    async def action(name, bb):
        if name == "pending":
            raise TaskYield("alternative completed elsewhere")
        if name == "first":
            with pytest.raises(TaskYield):
                await engine.run(inner, bb)
        bb.scratch[name] = True

    engine = engine_for(settings, action, checkpoint_sink=save)
    await engine.run(root, Blackboard(query="q"))
    assert [run.status for run in saved] == [
        RunStatus.RUNNING,
        RunStatus.RUNNING,
        RunStatus.SUCCEEDED,
    ]
    assert {run.definition["name"] for run in saved} == {root.name}
    assert events(engine).count("workflow.plan") == 1
    assert events(engine).count("workflow.succeeded") == 1


async def test_restored_graph_can_yield_before_dispatch_without_losing_its_only_checkpoint(
    settings,
):
    settings.run_slice_seconds = 1
    root = workflow(True)
    calls, saved = [], []

    async def save(run):
        saved.append(run.model_copy(deep=True))

    async def action(name, bb):
        calls.append(name)
        bb.scratch[name] = True

    initial = engine_for(settings, action, checkpoint_sink=save)
    await initial.run(root, Blackboard(query="q"))
    prior = saved[0]
    saved.clear()
    engine = engine_for(
        settings, action, resume_run=prior, checkpoint_sink=save, recover_transient=True
    )
    engine._slice_started -= 10
    with pytest.raises(TaskYield):
        await engine.run(root, Blackboard.model_validate(prior.checkpoint))
    assert calls == ["first", "last"]
    assert len(saved) == 1 and saved[0].status == RunStatus.RUNNING
    assert saved[0].checkpoint["_graph_state"] == prior.checkpoint["_graph_state"]
    assert saved[0].steps == prior.steps
