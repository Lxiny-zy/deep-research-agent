"""Scheduling boundaries for parent workflows, in-flight branches and queue probes."""

from __future__ import annotations

import asyncio

import pytest

from deep_research.agents.base import Blackboard
from deep_research.execution_policy import COMMITTED_PROGRESS_KEYS, TaskYield
from deep_research.orchestration import StepStatus, WorkflowRun
from deep_research.persistence.repository import LeaseLostError
from deep_research.workflow import Workflow
from tests.test_graph_ready_scheduling import engine_for, graph


@pytest.mark.parametrize("parent_graph", [False, True])
async def test_slice_boundary_belongs_to_the_parent_workflow(settings, parent_graph):
    settings.run_slice_seconds = 1
    root = (
        graph(["delegate", "finish"], [("delegate", "finish")])
        if parent_graph
        else Workflow(name="linear", steps=[{"agent": "delegate"}, {"agent": "finish"}])
    )
    nested = graph(["read", "combine"], [("read", "combine")])
    nested.name = "child"
    calls, snapshots = [], []

    async def save(run):
        snapshots.append(WorkflowRun.model_validate_json(run.model_dump_json()))

    async def action(name, bb):
        calls.append(name)
        if name == "delegate":
            await engine.run(nested, bb)
        if name == "read":
            bb.scratch["input"] = 42
            engine._slice_started -= 5
        if name == "combine":
            bb.scratch["output"] = bb.scratch["input"] + 1
        if name == "finish":
            bb.scratch["observed"] = bb.scratch["output"]

    engine = engine_for(settings, action, checkpoint_sink=save, recover_transient=True)
    with pytest.raises(TaskYield):
        await engine.run(root, Blackboard(query="q"))
    assert {run.definition["name"] for run in snapshots} == {root.name}
    saved = snapshots[-1]
    assert saved.checkpoint["scratch"]["output"] == 43
    assert calls == ["delegate", "read", "combine"]
    engine = engine_for(settings, action, resume_run=saved, recover_transient=True)
    result = await engine.run(root, Blackboard.model_validate(saved.checkpoint))
    assert calls == ["delegate", "read", "combine", "finish"]
    assert result.scratch["observed"] == 43


@pytest.mark.parametrize("error", [TaskYield, LeaseLostError, asyncio.CancelledError])
async def test_interruption_during_queue_probe_freezes_dispatch(settings, error):
    settings.workflow_max_concurrency = 2
    settings.run_slice_seconds = 1
    workflow = graph(
        ["fast", "interrupt", "later", "join"],
        [("fast", "later"), ("later", "join"), ("interrupt", "join")],
    )
    probing, ended = asyncio.Event(), asyncio.Event()
    calls = []

    async def probe():
        probing.set()
        await ended.wait()
        return False

    async def action(name, bb):
        calls.append(name)
        if name == "fast":
            bb.scratch["settled"] = True
        elif name == "interrupt":
            await probing.wait()
            bb.scratch["draft"] = True
            ended.set()
            raise error("during queue probe")

    engine = engine_for(settings, action, recover_transient=True, yield_probe=probe)
    engine._slice_started -= 5
    with pytest.raises(error):
        await asyncio.wait_for(engine.run(workflow, Blackboard(query="q")), 3)
    assert calls == ["fast", "interrupt"]
    run = engine.runtime.run
    assert run.steps[0].status == StepStatus.SUCCEEDED
    assert run.checkpoint["scratch"]["settled"]
    assert "draft" not in run.checkpoint["scratch"]
    assert set(run.checkpoint["_graph_state"]["deltas"]) == {"fast"}


@pytest.mark.parametrize("cancel_parent", [True, False])
async def test_drained_siblings_keep_only_durable_progress(settings, cancel_parent):
    settings.workflow_max_concurrency = 3
    workflow = graph(
        ["done", "slow", "stop", "join"],
        [("done", "join"), ("slow", "join"), ("stop", "join")],
    )
    workflow.nodes[2]["step"]["failure_policy"] = "fail_fast"
    writing, cleaned = asyncio.Event(), asyncio.Event()
    calls = []

    async def save(run):
        if not writing.is_set() and run.checkpoint["scratch"].get("done"):
            writing.set()
            if cancel_parent:
                await asyncio.Event().wait()

    async def action(name, bb):
        calls.append(name)
        if name == "done":
            bb.scratch["done"] = True
        elif name == "slow" and calls.count(name) == 1:
            try:
                bb.scratch["draft"] = True
                await asyncio.Event().wait()
            finally:
                for key in COMMITTED_PROGRESS_KEYS:
                    bb.scratch[key] = {"a" * 64: "b" * 64, "invalid": "draft"}
                cleaned.set()
        elif name == "stop" and calls.count(name) == 1:
            if cancel_parent:
                await asyncio.Event().wait()
            await writing.wait()
            raise RuntimeError("stop now")
        elif name == "join":
            bb.scratch["joined"] = bb.scratch["done"]

    engine = engine_for(settings, action, checkpoint_sink=save)
    task = asyncio.create_task(engine.run(workflow, Blackboard(query="q")))
    await asyncio.wait_for(writing.wait(), 3)
    if cancel_parent:
        task.cancel()
    with pytest.raises(asyncio.CancelledError if cancel_parent else RuntimeError):
        await asyncio.wait_for(task, 3)
    assert cleaned.is_set()
    saved = WorkflowRun.model_validate_json(engine.runtime.run.model_dump_json())
    assert {s.node_id: s.status for s in saved.steps} == {
        "done": StepStatus.SUCCEEDED,
        "slow": StepStatus.CANCELLED,
        "stop": StepStatus.CANCELLED if cancel_parent else StepStatus.FAILED,
    }
    scratch = saved.checkpoint["scratch"]
    assert "draft" not in scratch
    for key in COMMITTED_PROGRESS_KEYS:
        assert scratch[key] == {"a" * 64: "b" * 64}
    assert set(saved.checkpoint["_graph_state"]["deltas"]) == {"done"}
    resumed = engine_for(settings, action, resume_run=saved)
    result = await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert result.scratch["joined"] and "draft" not in result.scratch
    assert sorted(calls) == ["done", "join", "slow", "slow", "stop", "stop"]
