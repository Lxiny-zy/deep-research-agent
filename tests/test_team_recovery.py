"""Parent checkpoints must preserve settled team work across interruptions."""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections import Counter

import pytest

from deep_research.agents.aggregator import Aggregator
from deep_research.agents.base import Blackboard
from deep_research.agents.researcher import Researcher
from deep_research.execution import ExecutionContext, RunExecutor
from deep_research.execution_policy import (
    COMMITTED_PROGRESS_KEYS,
    TaskYield,
    resource_wait_checkpoint,
)
from deep_research.models import ResearchResult
from deep_research.orchestration import RunStatus, StepStatus, WorkflowRun
from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
from deep_research.persistence.db import create_all, make_engine, make_sessionmaker
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.persistence.repository import LeaseLostError
from deep_research.persistence.sql_repository import SqlRepository
from deep_research.provider_limits import ProviderBusyError
from deep_research.research_progress import ResearchProgressError
from deep_research.workflow import Step, Workflow
from tests.fakes import FakeLLM, FakeSearch
from tests.test_graph_ready_scheduling import engine_for


def parent(graph=False, **kwargs):
    fanout = Step(kind="team_fanout", **kwargs)
    if graph:
        return Workflow(name="teams", nodes=[{"id": "fan", "step": fanout.model_dump()}])
    return Workflow(name="teams", steps=[fanout])


def board(*teams):
    return Blackboard(
        query="root",
        results=[ResearchResult(sub_question="base")],
        scratch={
            "subtasks": [
                {"focus": "shared", "steps": [{"agent": role} for role in team]} for team in teams
            ],
            "intent_execution_policy": {"parallelism": 1},
        },
    )


def snapshot(engine):
    return WorkflowRun.model_validate_json(engine.runtime.run.model_dump_json())


def questions(bb):
    return [item.sub_question for item in bb.results]


@pytest.mark.parametrize("graph", [False, True])
async def test_yield_drains_started_teams_and_resumes_only_uncommitted_steps(settings, graph):
    workflow = parent(graph)
    calls, merges, saved = Counter(), [], []
    released = asyncio.Event()

    async def save(run):
        saved.append(WorkflowRun.model_validate_json(run.model_dump_json()))

    async def action(name, bb):
        calls[name] += 1
        if name == "aggregator":
            merges.append(questions(bb))
            return
        assert bb.scratch["intent_execution_policy"] == {"parallelism": 1}
        if name == "late":
            await released.wait()
            await asyncio.sleep(0)
            bb.scratch[COMMITTED_PROGRESS_KEYS[0]] = {"b" * 64: "c" * 64}
        if name == "prefix":
            bb.scratch["local"] = 42
        if name == "pause":
            released.set()
            assert bb.scratch["local"] == 42
            if calls[name] <= 2:
                bb.results.append(ResearchResult(sub_question="draft"))
                bb.scratch["uncommitted"] = True
                for key in COMMITTED_PROGRESS_KEYS:
                    bb.scratch[key] = {"a" * 64: str(calls[name]) * 64, "invalid": "ignored"}
                raise TaskYield("pause")
            assert "uncommitted" not in bb.scratch
        bb.results.append(ResearchResult(sub_question=name))

    bb = board(["late"], ["prefix", "pause"], ["early"])
    previous = None
    for turn in (1, 2):
        engine = engine_for(settings, action, checkpoint_sink=save, resume_run=previous)
        with pytest.raises(TaskYield, match="pause"):
            await asyncio.wait_for(engine.run(workflow, bb), 3)
        previous = saved[-1]
        assert previous.status == RunStatus.RUNNING
        assert {item.definition["name"] for item in saved} == {workflow.name}
        root = [row for row in previous.steps if row.kind == "team_fanout"][-1]
        assert root.status == StepStatus.RETRYING
        assert not merges and calls == {"late": 1, "prefix": 1, "pause": turn, "early": 1}
        bb = Blackboard.model_validate(previous.checkpoint)
        assert questions(bb) == ["base"] and "local" not in bb.scratch
        assert "draft" not in previous.model_dump_json()
        for key in COMMITTED_PROGRESS_KEYS:
            assert bb.scratch[key]["a" * 64] == str(turn) * 64
            assert "invalid" not in bb.scratch[key]
        assert bb.scratch[COMMITTED_PROGRESS_KEYS[0]]["b" * 64] == "c" * 64

    frozen = previous.model_dump_json()
    engine = engine_for(settings, action, resume_run=previous)
    result = await engine.run(workflow, bb)
    assert previous.model_dump_json() == frozen
    assert merges == [["base", "late", "prefix", "pause", "early"]] == [questions(result)]
    assert calls == {"late": 1, "prefix": 1, "pause": 3, "early": 1, "aggregator": 1}
    assert engine.runtime.run.status == RunStatus.SUCCEEDED
    assert not engine.runtime.run.output["degraded"]
    assert "_team_state" not in engine.runtime.run.checkpoint


@pytest.mark.parametrize("graph", [False, True])
async def test_aggregator_yield_preserves_verified_input_and_isolated_failure(
    settings, graph, monkeypatch
):
    calls, merges, checks = Counter(), [], []

    async def verify(results, *args, **kwargs):
        checks.append([result.sub_question for result in results])
        results[-1].sub_question = "verified"

    monkeypatch.setattr("deep_research.workflow.verify_claim_consistency", verify)

    async def action(name, bb):
        calls[name] += 1
        if name == "broken":
            raise RuntimeError("isolated")
        if name == "aggregator":
            merges.append(questions(bb))
            if calls[name] == 1:
                bb.results[-1].sub_question = "discard"
                raise TaskYield("merge")
        else:
            bb.results.append(ResearchResult(sub_question=name))

    workflow = parent(graph)
    bb = board(["ok"], ["broken"])
    bb.scratch["subtasks"][1]["steps"][0]["failure_policy"] = "fail_fast"
    engine = engine_for(settings, action)
    with pytest.raises(TaskYield, match="merge"):
        await engine.run(workflow, bb)
    saved = snapshot(engine)
    assert questions(bb) == ["base"]
    engine = engine_for(settings, action, resume_run=saved)
    await engine.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert calls == {"ok": 1, "broken": 1, "aggregator": 2}
    assert checks == [["base", "ok"]]
    assert merges == [["base", "verified"]] * 2
    assert engine.runtime.run.output["failed_steps"] == ["broken"]
    assert "_team_state" not in engine.runtime.run.checkpoint


async def test_managed_resource_wait_preserves_completed_siblings(settings):
    calls = Counter()

    async def action(name, bb):
        calls[name] += 1
        if name == "busy" and calls[name] == 1:
            raise ProviderBusyError(2)
        if name != "aggregator":
            bb.results.append(ResearchResult(sub_question=name))

    workflow = parent()
    engine = engine_for(settings, action, recover_transient=True)
    with pytest.raises(ProviderBusyError):
        await engine.run(workflow, board(["first"], ["busy"]))
    saved, _ = resource_wait_checkpoint(snapshot(engine), settings, retry_after=2, elapsed=1)
    engine = engine_for(settings, action, resume_run=saved, recover_transient=True)
    result = await engine.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert questions(result) == ["base", "first", "busy"]
    assert calls == {"first": 1, "busy": 2, "aggregator": 1}
    assert not engine.runtime.run.output["degraded"]


class UnsafeReplayError(RuntimeError):
    retry_safe = False


@pytest.mark.parametrize("error", [LeaseLostError, ResearchProgressError, UnsafeReplayError])
async def test_fatal_interruption_wins_over_yield_and_cancels_sibling(settings, error):
    entered, stopped = asyncio.Event(), asyncio.Event()
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "wait":
            entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                stopped.set()
        if name == "pause":
            raise TaskYield("pause")
        if name == "fatal":
            await entered.wait()
            raise error("stop")

    engine = engine_for(settings, action)
    with pytest.raises(error, match="stop"):
        await asyncio.wait_for(
            engine.run(parent(max_attempts=2), board(["wait"], ["pause"], ["fatal"])), 3
        )
    assert stopped.is_set() and "aggregator" not in calls
    assert calls.count("fatal") == 1
    assert engine.runtime.run.status == RunStatus.FAILED


@pytest.mark.parametrize(
    "change", ["focus", "steps", "parent", "policy", "payload", "malformed", "run", "bad_task"]
)
async def test_incompatible_progress_rejected_before_replay(settings, change):
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "aggregator":
            raise TaskYield("merge")
        bb.results.append(ResearchResult(sub_question="team-output"))

    workflow = parent()
    engine = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await engine.run(workflow, board(["first"], ["second"]))
    saved = snapshot(engine)
    scratch = saved.checkpoint["scratch"]
    if change == "focus":
        scratch["subtasks"][1]["focus"] = "changed"
    elif change == "steps":
        scratch["subtasks"].reverse()
    elif change == "parent":
        workflow.steps.insert(0, Step(agent="unrelated"))
    elif change == "policy":
        scratch["intent_execution_policy"]["parallelism"] = 2
    elif change == "payload":
        saved = WorkflowRun.model_validate_json(
            saved.model_dump_json().replace("team-output", "changed-output")
        )
    elif change == "run":
        saved.id = "another-run"
    elif change == "bad_task":
        scratch["subtasks"][0].pop("focus")
    else:
        saved.checkpoint["_team_state"] = None
    calls.clear()
    with pytest.raises(ResearchProgressError):
        engine = engine_for(settings, action, resume_run=saved)
        await engine.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert not calls


async def test_parallel_fanouts_keep_separate_progress_in_an_interleaved_checkpoint(settings):
    settings.workflow_max_concurrency = 2
    workflow = Workflow(
        name="parallel",
        nodes=[
            {"id": key, "step": {"kind": "team_fanout", "aggregator": key}}
            for key in ("left", "right")
        ]
        + [{"id": "join", "step": {"agent": "join"}}],
        edges=[{"id": key, "source": key, "target": "join"} for key in ("left", "right")],
    )
    calls, saved, observed = Counter(), [], []
    right_entered, first_saved = asyncio.Event(), asyncio.Event()

    async def save(run):
        saved.append(WorkflowRun.model_validate_json(run.model_dump_json()))
        first_saved.set()

    async def action(name, bb):
        calls[name] += 1
        if name == "child":
            bb.results.append(ResearchResult(sub_question=f"output-{calls[name]}"))
            bb.scratch[COMMITTED_PROGRESS_KEYS[0]] = {str(calls[name]) * 64: "a" * 64}
        elif name != "join":
            observed.append((name, questions(bb)))
            if calls[name] == 1:
                if name == "right":
                    right_entered.set()
                    await first_saved.wait()
                else:
                    await right_entered.wait()
                raise TaskYield(name)

    engine = engine_for(settings, action, checkpoint_sink=save)
    with pytest.raises(TaskYield):
        await asyncio.wait_for(engine.run(workflow, board(["child"])), 3)
    assert len(saved) >= 2
    original = dict(observed)
    assert original["left"] != original["right"]
    progress = {"1" * 64: "a" * 64, "2" * 64: "a" * 64}
    for checkpoint in (saved[0], saved[-1]):
        assert checkpoint.checkpoint["scratch"][COMMITTED_PROGRESS_KEYS[0]] == progress
        observed.clear()
        engine = engine_for(settings, action, resume_run=checkpoint)
        result = await engine.run(workflow, Blackboard.model_validate(checkpoint.checkpoint))
        assert dict(observed) == original
        assert questions(result) == ["base", original["left"][-1], original["right"][-1]]
        assert result.scratch[COMMITTED_PROGRESS_KEYS[0]] == progress
        assert calls["child"] == 2
        assert "_team_state" not in engine.runtime.run.checkpoint


@pytest.mark.parametrize("graph", [False, True])
async def test_parent_cancel_saves_committed_work_only(settings, graph):
    started, cancelled = asyncio.Event(), asyncio.Event()
    calls = Counter()

    async def action(name, bb):
        calls[name] += 1
        if name == "pending" and calls[name] == 1:
            bb.scratch[COMMITTED_PROGRESS_KEYS[1]] = {"d" * 64: "e" * 64}
            bb.results.append(ResearchResult(sub_question="draft"))
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.set()
        if name != "aggregator":
            bb.results.append(ResearchResult(sub_question=name))

    workflow = parent(graph)
    engine = engine_for(settings, action)
    job = asyncio.create_task(engine.run(workflow, board(["done"], ["pending"])))
    await asyncio.wait_for(started.wait(), 3)
    job.cancel()
    with pytest.raises(asyncio.CancelledError):
        await job
    saved = snapshot(engine)
    assert saved.status == RunStatus.CANCELLED and cancelled.is_set()
    assert "draft" not in saved.model_dump_json()
    assert saved.checkpoint["scratch"][COMMITTED_PROGRESS_KEYS[1]] == {"d" * 64: "e" * 64}
    engine = engine_for(settings, action, resume_run=saved)
    result = await engine.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert questions(result) == ["base", "done", "pending"]
    assert calls == {"done": 1, "pending": 2, "aggregator": 1}


async def test_interrupted_verification_and_retrying_aggregate_preserve_distinct_inputs(
    settings, monkeypatch
):
    calls, checks, merges = Counter(), [], []

    async def verify(results, *args, **kwargs):
        checks.append([result.sub_question for result in results])
        if len(checks) == 1:
            results[-1].sub_question = "unfinished"
            raise TaskYield("checking")
        results[-1].sub_question = "checked"

    monkeypatch.setattr("deep_research.workflow.verify_claim_consistency", verify)

    async def action(name, bb):
        calls[name] += 1
        if name == "aggregator":
            merges.append(questions(bb))
            if calls[name] == 1:
                bb.results.clear()
                raise RuntimeError("can retry")
        else:
            bb.results.append(ResearchResult(sub_question=name))

    engine = engine_for(settings, action)
    workflow = parent(max_attempts=2, retry_backoff=0)
    with pytest.raises(TaskYield, match="checking"):
        await engine.run(workflow, board(["done"]))
    saved = snapshot(engine)
    engine = engine_for(settings, action, resume_run=saved)
    await engine.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert checks == [["base", "done"]] * 2
    assert merges == [["base", "checked"]] * 2
    assert calls == {"done": 1, "aggregator": 2}
    assert "_team_state" not in engine.runtime.run.checkpoint


async def test_legacy_checkpoint_without_team_state_runs_declared_subtasks(settings):
    calls = []

    async def action(name, bb):
        calls.append(name)

    saved = WorkflowRun(workflow_name="teams", checkpoint=board(["first"]).model_dump(mode="json"))
    engine = engine_for(settings, action, resume_run=saved)
    await engine.run(parent(), Blackboard.model_validate(saved.checkpoint))
    assert calls == ["first", "aggregator"]
    assert "_team_state" not in engine.runtime.run.checkpoint


@pytest.mark.parametrize("graph", [False, True])
@pytest.mark.parametrize("change", ["old_progress", "parent_attempt", "child_attempt"])
async def test_team_progress_belongs_to_the_same_attempt_history(settings, graph, change):
    workflow = parent(graph)
    calls = Counter()

    async def action(name, bb):
        calls[name] += 1
        if calls[name] == 1:
            raise TaskYield(name)
        if name == "child":
            bb.results.append(ResearchResult(sub_question="finished"))

    engine = engine_for(settings, action)
    with pytest.raises(TaskYield, match="child"):
        await engine.run(workflow, board(["child"]))
    earlier = snapshot(engine)
    engine = engine_for(settings, action, resume_run=earlier)
    with pytest.raises(TaskYield, match="aggregator"):
        await engine.run(workflow, Blackboard.model_validate(earlier.checkpoint))
    later = snapshot(engine)
    mixed = later.model_copy(deep=True)
    if change == "old_progress":
        mixed.checkpoint["_team_state"] = earlier.checkpoint["_team_state"]
    else:
        kind = "team_fanout" if change == "parent_attempt" else "agent"
        next(row for row in reversed(mixed.steps) if row.kind == kind).id = "different-attempt"

    with pytest.raises(ResearchProgressError):
        engine = engine_for(settings, action, resume_run=mixed)
        await engine.run(workflow, Blackboard.model_validate(mixed.checkpoint))
    assert calls == {"child": 2, "aggregator": 1}
    engine = engine_for(settings, action, resume_run=later)
    result = await engine.run(workflow, Blackboard.model_validate(later.checkpoint))
    assert questions(result) == ["base", "finished"]
    assert calls == {"child": 2, "aggregator": 2}


@pytest.mark.parametrize("graph", [False, True])
async def test_legacy_journal_upgrades_on_next_save_without_replaying_children(settings, graph):
    workflow = parent(graph, max_attempts=2, retry_backoff=0)
    calls = Counter()

    async def action(name, bb):
        calls[name] += 1
        if name == "child":
            bb.results.append(ResearchResult(sub_question="完成"))
        elif calls[name] == 1:
            raise RuntimeError("retry in place")
        elif calls[name] < 4:
            raise TaskYield("merge")

    engine = engine_for(settings, action)
    with pytest.raises(TaskYield, match="merge"):
        await engine.run(workflow, board(["child"]))
    old = snapshot(engine)
    assert old.steps[0].attempt == 2
    # Reproduce the original v1 wire format independently of the current writer.
    records = old.checkpoint["_team_state"]["records"]
    payload = json.dumps([old.id, old.definition, records], sort_keys=True, ensure_ascii=False)
    old.checkpoint["_team_state"] = {
        "version": 1,
        "records": records,
        "digest": hashlib.sha256(payload.encode()).hexdigest(),
    }
    frozen = old.model_dump_json()
    engine = engine_for(settings, action, resume_run=old)
    with pytest.raises(TaskYield, match="merge"):
        await engine.run(workflow, Blackboard.model_validate(old.checkpoint))
    assert old.model_dump_json() == frozen
    upgraded = snapshot(engine)
    assert upgraded.checkpoint["_team_state"]["version"] == 2
    upgraded.attempt += 1
    engine = engine_for(settings, action, resume_run=upgraded)
    result = await engine.run(workflow, Blackboard.model_validate(upgraded.checkpoint))
    assert questions(result) == ["base", "完成"]
    assert calls == {"child": 1, "aggregator": 4}
    assert "_team_state" not in engine.runtime.run.checkpoint


@pytest.mark.parametrize(
    "change", ["order", "missing", "node", "agent", "attempt", "status", "downgrade", "version"]
)
async def test_inconsistent_team_history_is_rejected_before_dispatch(settings, change):
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "pause":
            raise TaskYield("pause")

    workflow = parent(graph=True)
    engine = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await engine.run(workflow, board(["done"], ["prefix", "pause"]))
    data = snapshot(engine).model_dump(mode="json")
    steps = data["steps"]
    child = next(row for row in steps if row["agent"] == "prefix")
    if change == "order":
        steps.reverse()
    elif change == "missing":
        steps.remove(child)
    elif change == "node":
        child["node_id"] = "different"
    elif change == "agent":
        child["agent"] = "different"
    elif change == "attempt":
        child.pop("attempt")
    elif change == "status":
        steps[0]["status"] = "succeeded"
    elif change == "downgrade":
        data["checkpoint"]["_team_state"]["version"] = 1
    else:
        data["checkpoint"]["_team_state"].pop("version")
    mixed = WorkflowRun.model_validate(data)
    frozen = mixed.model_dump_json()
    calls.clear()
    engine = engine_for(settings, action, resume_run=mixed)
    with pytest.raises(ResearchProgressError):
        await engine.run(workflow, Blackboard.model_validate(mixed.checkpoint))
    assert not calls
    assert mixed.model_dump_json() == frozen


@pytest.fixture(params=["memory", "sqlite"])
async def repo(request, tmp_path):
    if request.param == "memory":
        yield InMemoryRepository()
        return
    # Live event flushing and the worker need independent transactions.
    engine = make_engine(f"sqlite+aiosqlite:///{tmp_path / 'team-queue.db'}")
    try:
        await create_all(engine)
        yield SqlRepository(make_sessionmaker(engine))
    finally:
        await engine.dispose()


@pytest.mark.parametrize("template", ["teams", "monitoring"])
async def test_worker_reclaims_team_checkpoint_without_duplicate_work(
    settings, repo, monkeypatch, template
):
    settings.orchestration_mode = "planner-driven"
    query = "测试问题"
    calls = Counter()
    research, aggregate = Researcher.step, Aggregator.step

    async def research_step(self, bb, ctx):
        calls[bb.query] += 1
        if template == "teams" and bb.query == "子问题B" and calls[bb.query] == 1:
            raise TaskYield("pending research")
        return await research(self, bb, ctx)

    async def aggregate_step(self, bb, ctx):
        calls["merge"] += 1
        if template == "monitoring" and calls["merge"] == 1:
            raise TaskYield("pending aggregate")
        return await aggregate(self, bb, ctx)

    async def build_agent(self, settings, **kwargs):
        search = FakeSearch()
        return DeepResearchAgent(settings, llm=FakeLLM(), search_tool=search, **kwargs), search

    monkeypatch.setattr(Researcher, "step", research_step)
    monkeypatch.setattr(Aggregator, "step", aggregate_step)
    monkeypatch.setattr(RunExecutor, "build_agent", build_agent)
    execution = create_initial_execution(query, template, settings, requested_workflow=template)
    run_id, _ = await repo.create_run_once(
        query, request_hash="", execution=execution, claimable=True
    )
    executor = RunExecutor(ExecutionContext(repo=repo))
    first = await repo.claim_next_run("first")
    await executor.execute(
        run_id, query, settings, template, initial_execution=first.execution, lease_owner="first"
    )
    partial = await repo.get_run(run_id)
    assert partial.status == "running" and partial.report is None
    checkpoint = partial.orchestration.checkpoint
    assert "_team_state" in checkpoint and checkpoint["results"] == []
    assert checkpoint["scratch"]["_resource_wait"]["reason"] == "stage_yield"
    steps = checkpoint["scratch"]["_execution_plan"]["steps"]
    assert [step["status"] for step in steps] == ["done", "running"]
    assert calls["merge"] == int(template == "monitoring")

    # Advance only the local test queue's wake-up time, then reacquire the lease.
    assert await repo.acquire_lease(run_id, "test-clock")
    await repo.defer_run(
        run_id, partial.orchestration, lease_owner="test-clock", not_before=time.time() - 1
    )
    await repo.release_lease(run_id, "test-clock")
    second = await repo.claim_next_run("second")
    assert second.resumed
    await executor.execute(
        run_id, query, settings, template, resume_execution=second.execution, lease_owner="second"
    )
    final = await repo.get_run(run_id)
    assert final.status == "done" and final.report.citations
    assert calls["子问题A"] == 1 and calls["子问题B"] == (2 if template == "teams" else 1)
    assert calls["merge"] == (1 if template == "teams" else 2)
    assert "_team_state" not in final.orchestration.checkpoint
    assert not final.orchestration.output["degraded"]
    assert sum(s.agent == "planner" for s in final.orchestration.steps) == 1
