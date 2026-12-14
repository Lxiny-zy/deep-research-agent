"""DAG progress, deterministic merges and snapshots under concurrent completion."""

from __future__ import annotations

import asyncio

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.execution_policy import TaskYield, resource_wait_checkpoint
from deep_research.models import Finding, Report, ResearchResult
from deep_research.observability import Tracer
from deep_research.orchestration import StepStatus
from deep_research.persistence.repository import LeaseLostError
from deep_research.workflow import Workflow, WorkflowEngine
from tests.fakes import FakeLLM, FakeSearch


def graph(names, links):
    return Workflow(
        name="ready-graph",
        nodes=[{"id": name, "step": {"agent": name}} for name in names],
        edges=[{"id": f"{a}-{b}", "source": a, "target": b} for a, b in links],
    )


def engine_for(settings, action, **kwargs):
    class Role:
        def __init__(self, name):
            self.name = name

        async def step(self, bb, ctx):
            await action(self.name, bb)
            return bb

    return WorkflowEngine(
        RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings),
        resolver=Role,
        **kwargs,
    )


async def test_successor_starts_while_an_unrelated_earlier_branch_is_running(settings):
    settings.workflow_max_concurrency = 2
    release_slow, successor_started = asyncio.Event(), asyncio.Event()
    workflow = graph(
        ["root", "slow", "fast", "successor", "join"],
        [
            ("root", "slow"),
            ("root", "fast"),
            ("fast", "successor"),
            ("slow", "join"),
            ("successor", "join"),
        ],
    )

    async def action(name, bb):
        if name == "slow":
            await release_slow.wait()
            bb.scratch["conflict"] = "slow"
        if name == "fast":
            bb.scratch["conflict"] = "fast"
        if name == "successor":
            assert bb.scratch["conflict"] == "fast"
            assert [r.sub_question for r in bb.results] == ["fast"]
            bb.results[0].findings = [
                Finding(statement="edited fast", source_url="https://fast.example")
            ]
            successor_started.set()
        if name in {"slow", "fast", "successor"}:
            bb.results.append(ResearchResult(sub_question=name))
        if name == "join":
            bb.report = Report(
                query=bb.query, markdown=",".join(r.sub_question for r in bb.results)
            )

    engine = engine_for(settings, action)
    task = asyncio.create_task(engine.run(workflow, Blackboard(query="q")))
    try:
        await asyncio.wait_for(successor_started.wait(), 2)
        assert not task.done()
    finally:
        release_slow.set()
        result = await asyncio.wait_for(task, 3)
    assert result.report.markdown == "slow,fast,successor"
    assert result.scratch["conflict"] == "fast"
    assert not result.results[0].findings
    assert result.results[1].findings[0].statement == "edited fast"
    assert "_graph_state" not in engine.runtime.run.checkpoint


async def test_edits_preserve_an_unrelated_result_even_when_questions_are_identical(settings):
    workflow = graph(
        ["left", "right", "edit", "join"],
        [("right", "edit"), ("left", "join"), ("edit", "join")],
    )

    async def action(name, bb):
        if name in {"left", "right"}:
            bb.results.append(ResearchResult(sub_question="same question"))
        if name == "edit":
            assert len(bb.results) == 1
            bb.results[0].findings = [
                Finding(statement="right only", source_url="https://right.example")
            ]

    result = await engine_for(settings, action).run(workflow, Blackboard(query="q"))
    assert len(result.results) == 2
    assert not result.results[0].findings
    assert result.results[1].findings[0].statement == "right only"


async def test_wide_graph_limits_actual_agent_execution(settings):
    settings.workflow_max_concurrency = 2
    branches = [f"branch-{i}" for i in range(10)]
    workflow = graph(
        ["root", *branches, "join"],
        [("root", name) for name in branches] + [(name, "join") for name in branches],
    )
    started, released = asyncio.Event(), asyncio.Event()
    active = peak = 0
    calls = []

    async def action(name, bb):
        nonlocal active, peak
        if name not in branches:
            return
        calls.append(name)
        active += 1
        peak = max(peak, active)
        if active == 2:
            started.set()
        try:
            await released.wait()
        finally:
            active -= 1

    engine = engine_for(settings, action)
    task = asyncio.create_task(engine.run(workflow, Blackboard(query="q")))
    try:
        await asyncio.wait_for(started.wait(), 2)
        assert len(calls) == 2
    finally:
        released.set()
        await asyncio.wait_for(task, 3)
    assert peak == 2 and set(calls) == set(branches)


async def test_resume_keeps_dependency_inputs_separate_from_finished_unrelated_work(settings):
    workflow = graph(
        ["root", "left", "right", "join"],
        [("root", "left"), ("root", "right"), ("left", "join"), ("right", "join")],
    )
    right_saved = asyncio.Event()
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "left":
            assert "right_value" not in bb.scratch
            if calls.count("left") == 1:
                await asyncio.Event().wait()
            bb.scratch["left_value"] = 1
        if name == "right":
            bb.scratch["right_value"] = 2
        if name == "join":
            assert bb.scratch["left_value"] == 1 and bb.scratch["right_value"] == 2

    async def save(run):
        if any(
            step.node_id == "right" and step.status == StepStatus.SUCCEEDED for step in run.steps
        ):
            right_saved.set()

    first = engine_for(settings, action, checkpoint_sink=save)
    task = asyncio.create_task(first.run(workflow, Blackboard(query="q")))
    await asyncio.wait_for(right_saved.wait(), 2)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    saved = first.runtime.run.model_copy(deep=True)
    saved.checkpoint["scratch"]["_resource_wait"] = {"count": 7, "not_before": 0}
    resumed = engine_for(settings, action, resume_run=saved)
    result = await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert calls.count("root") == calls.count("right") == 1
    assert calls.count("left") == 2 and calls.count("join") == 1
    assert result.scratch["_resource_wait"]["count"] == 7


async def test_checkpoint_statuses_are_frozen_with_their_committed_outputs(settings):
    workflow = graph(
        ["root", "left", "right", "join"],
        [("root", "left"), ("root", "right"), ("left", "join"), ("right", "join")],
    )
    writing, finish_write, release_right, right_finished = (asyncio.Event() for _ in range(4))
    captured = []

    async def action(name, bb):
        if name == "left":
            bb.scratch["left_value"] = "saved"
        elif name == "right":
            await release_right.wait()
            bb.scratch["right_value"] = "later"
            right_finished.set()

    async def save(run):
        if not captured and run.checkpoint.get("scratch", {}).get("left_value"):
            captured.append(run)  # Deliberately keep the sink's reference while it awaits I/O.
            writing.set()
            await finish_write.wait()

    engine = engine_for(settings, action, checkpoint_sink=save)
    task = asyncio.create_task(engine.run(workflow, Blackboard(query="q")))
    try:
        await asyncio.wait_for(writing.wait(), 2)
        release_right.set()
        await asyncio.wait_for(right_finished.wait(), 2)
        right = next(step for step in captured[0].steps if step.node_id == "right")
        assert right.status == StepStatus.RUNNING
        assert "right_value" not in captured[0].checkpoint["scratch"]
    finally:
        release_right.set()
        finish_write.set()
        await asyncio.wait_for(task, 3)
    replayed = []

    async def replay(name, bb):
        replayed.append(name)
        if name == "right":
            bb.scratch["right_value"] = "recovered"

    resumed = engine_for(settings, replay, resume_run=captured[0])
    result = await resumed.run(workflow, Blackboard.model_validate(captured[0].checkpoint))
    assert replayed == ["right", "join"]
    assert result.scratch["left_value"] == "saved"
    assert result.scratch["right_value"] == "recovered"


@pytest.mark.parametrize("in_flight", [False, True])
async def test_node_yield_saves_finished_siblings_before_resuming(settings, in_flight):
    settings.workflow_max_concurrency = 2
    workflow = graph(
        ["left", "pause", "next", "join"],
        [("left", "join"), ("pause", "join"), ("next", "join")],
    )
    calls, saved = [], []
    yielding, release_left = asyncio.Event(), asyncio.Event()

    async def action(name, bb):
        calls.append(name)
        if name == "left":
            if in_flight:
                await release_left.wait()
            bb.scratch["left"] = "committed"
        if name == "pause" and calls.count(name) == 1:
            bb.scratch["draft"] = "uncommitted"
            yielding.set()
            raise TaskYield("round saved")
        if name == "join":
            bb.scratch["joined"] = bb.scratch["left"]

    async def save(run):
        saved.append(run.model_copy(deep=True))

    first = engine_for(settings, action, checkpoint_sink=save, recover_transient=True)
    task = asyncio.create_task(first.run(workflow, Blackboard(query="q")))
    try:
        await asyncio.wait_for(yielding.wait(), 2)
        await asyncio.sleep(0)  # Let the dispatcher observe the yield before the sibling returns.
    finally:
        release_left.set()
    with pytest.raises(TaskYield, match="round saved"):
        await asyncio.wait_for(task, 3)
    assert calls == ["left", "pause"]
    assert saved and saved[-1].status == "running"
    assert {s.node_id: s.status for s in saved[-1].steps} == {
        "left": StepStatus.SUCCEEDED,
        "pause": StepStatus.RETRYING,
    }
    state = saved[-1].checkpoint
    assert set(state["_graph_state"]["deltas"]) == {"left"}
    assert state["scratch"]["left"] == "committed" and "draft" not in state["scratch"]

    queued, reason = resource_wait_checkpoint(
        saved[-1], settings, retry_after=1, elapsed=1, reason="stage_yield"
    )
    assert reason == "scheduled" and "_recovery" not in queued.checkpoint["scratch"]
    resumed = engine_for(settings, action, resume_run=queued, recover_transient=True)
    result = await resumed.run(workflow, Blackboard.model_validate(queued.checkpoint))
    assert calls == ["left", "pause", "pause", "next", "join"]
    assert result.scratch["joined"] == "committed" and "draft" not in result.scratch


@pytest.mark.parametrize("error", [LeaseLostError, asyncio.CancelledError])
async def test_graph_yield_does_not_mask_sibling_interruption(settings, error):
    settings.workflow_max_concurrency = 2
    workflow = graph(["pause", "other", "join"], [("pause", "join"), ("other", "join")])

    async def action(name, bb):
        if name == "pause":
            raise TaskYield("round saved")
        raise error("interrupted")

    engine = engine_for(settings, action, recover_transient=True)
    with pytest.raises(error):
        await engine.run(workflow, Blackboard(query="q"))


async def test_yield_during_checkpoint_stops_dispatch_before_next_ready_node(settings):
    settings.workflow_max_concurrency = 2
    workflow = graph(
        ["fast", "pause", "waiting", "join"],
        [("fast", "join"), ("pause", "join"), ("waiting", "join")],
    )
    writing, yielded = asyncio.Event(), asyncio.Event()
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "pause":
            await writing.wait()
            yielded.set()
            raise TaskYield("during checkpoint")

    async def save(run):
        writing.set()
        await yielded.wait()

    engine = engine_for(settings, action, checkpoint_sink=save, recover_transient=True)
    with pytest.raises(TaskYield, match="during checkpoint"):
        await asyncio.wait_for(engine.run(workflow, Blackboard(query="q")), 3)
    assert calls == ["fast", "pause"]


async def test_linear_yield_preserves_a_resumable_attempt_without_marking_failure(settings):
    workflow = Workflow(name="linear", steps=[{"agent": "pause"}, {"agent": "final"}])
    saved, calls = [], []

    async def action(name, bb):
        calls.append(name)
        if len(calls) == 1:
            raise TaskYield("round saved")

    async def save(run):
        saved.append(run.model_copy(deep=True))

    engine = engine_for(settings, action, checkpoint_sink=save, recover_transient=True)
    with pytest.raises(TaskYield, match="round saved"):
        await engine.run(workflow, Blackboard(query="q"))
    assert [s.status for s in saved[-1].steps] == [StepStatus.RETRYING]
    resumed = engine_for(settings, action, resume_run=saved[-1], recover_transient=True)
    await resumed.run(workflow, Blackboard.model_validate(saved[-1].checkpoint))
    assert calls == ["pause", "pause", "final"]
    assert not resumed.runtime.run.output["degraded"]
