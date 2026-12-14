"""Branch snapshots must survive changes in completion order and journal generation."""

from __future__ import annotations

import asyncio
import json
from itertools import permutations

import pytest

from deep_research.agents.base import Blackboard
from deep_research.artifacts import ArtifactStore
from deep_research.execution_policy import TaskYield
from deep_research.models import Reflection, ResearchResult
from deep_research.orchestration import WorkflowRun
from deep_research.orchestration.blackboard import GraphBlackboard
from deep_research.orchestration.graph_checkpoint import GraphJournal
from deep_research.plan_handoffs import dependency_context
from deep_research.planner_runtime import (
    ARTIFACT_MANIFEST_SCRATCH_KEY,
    ARTIFACT_SLUG_SCRATCH_KEY,
    PLAN_SCRATCH_KEY,
)
from tests.test_graph_ready_scheduling import engine_for, graph


@pytest.mark.parametrize("resume", [False, True])
async def test_dependency_handoff_reads_confirmed_plan_without_a_step_journal(
    settings, tmp_path, resume
):
    store = ArtifactStore(tmp_path)
    workflow = graph(["source", "consumer"], [("source", "consumer")])
    initial = {"steps": [{"id": "source", "status": "pending"}]}
    partial = {"id": "source", "status": "partial", "metadata": {"gap_note": "missing input"}}
    observed, calls = [], []

    async def save(run):
        return {
            PLAN_SCRATCH_KEY: {"steps": [partial]},
            ARTIFACT_MANIFEST_SCRATCH_KEY: {"saved": len(run.steps)},
        }

    async def action(name, bb):
        calls.append(name)
        if name == "source":
            bb.scratch["input"] = "usable"
        elif resume and calls.count(name) == 1:
            raise TaskYield("interrupt before reading handoff")
        else:
            context = dependency_context(
                store, "offline", {"handoff_steps": [{"id": "source"}]}, bb.scratch
            )
            observed.append(
                (
                    json.loads(context)["steps"],
                    bb.scratch[ARTIFACT_MANIFEST_SCRATCH_KEY],
                    bb.scratch["input"],
                )
            )

    engine = engine_for(settings, action, checkpoint_sink=save)
    board = Blackboard(
        query="q", scratch={PLAN_SCRATCH_KEY: initial, ARTIFACT_MANIFEST_SCRATCH_KEY: {}}
    )
    if resume:
        with pytest.raises(TaskYield):
            await engine.run(workflow, board)
        saved = WorkflowRun.model_validate_json(engine.runtime.run.model_dump_json())
        before = saved.model_dump_json()
        assert saved.checkpoint["_graph_state"]["baseline"]["scratch"][PLAN_SCRATCH_KEY] == initial
        engine = engine_for(settings, action, resume_run=saved, checkpoint_sink=save)
        board = Blackboard.model_validate(saved.checkpoint)
    await engine.run(workflow, board)
    if resume:
        assert saved.model_dump_json() == before
    assert calls == ["source", "consumer"] + (["consumer"] if resume else [])
    handoff = {"step_id": "source", "status": "partial", "gaps": ["missing input"]}
    assert observed == [([handoff], {"saved": 2 if resume else 1}, "usable")]


@pytest.mark.parametrize("legacy", [False, True])
def test_late_predecessor_cannot_replace_run_projection(legacy):
    root = Blackboard(query="q", scratch={PLAN_SCRATCH_KEY: {"version": 0}})
    journal = GraphJournal("g", [], [], root)
    board = GraphBlackboard(root, journal, ("a", "b"), {"a": frozenset(), "b": frozenset()})
    board.synchronize(set())
    base = board.compose(set())
    later = base.state.model_copy(deep=True)
    later.scratch["b"] = "private"
    board.record("b", "attempt-b", base, later)
    board.synchronize({"b"})
    confirmed = {
        PLAN_SCRATCH_KEY: {"version": 1},
        ARTIFACT_MANIFEST_SCRATCH_KEY: {"outputs": ["b"]},
        ARTIFACT_SLUG_SCRATCH_KEY: "confirmed",
    }
    root.scratch.update(confirmed)
    earlier = base.state.model_copy(deep=True)
    earlier.scratch.update({"a": "private", ARTIFACT_SLUG_SCRATCH_KEY: "branch"})
    board.record("a", "attempt-a", base, earlier)
    if legacy:
        # Old deltas may already contain a branch-local planner field.
        journal.commits["a"].changes["scratch"][1][PLAN_SCRATCH_KEY] = {"version": -1}
    board.synchronize({"b", "a"})
    assert root.scratch == {**confirmed, "a": "private", "b": "private"}
    scoped = board.compose({"a"}).state
    assert scoped.scratch == {**confirmed, "a": "private"}
    scoped.scratch[ARTIFACT_MANIFEST_SCRATCH_KEY]["outputs"].clear()
    assert root.scratch[ARTIFACT_MANIFEST_SCRATCH_KEY]["outputs"] == ["b"]
    assert ARTIFACT_SLUG_SCRATCH_KEY not in journal.snapshot()["deltas"]["a"]["scratch"][1]
    del root.scratch[PLAN_SCRATCH_KEY]
    assert PLAN_SCRATCH_KEY not in board.compose({"a"}).state.scratch


@pytest.mark.parametrize("order", list(permutations("abc")))
@pytest.mark.parametrize("legacy", [False, True])
async def test_independent_edits_resume_in_topology_order(settings, order, legacy):
    settings.workflow_max_concurrency = 3
    workflow = graph(
        ["a", "b", "c", "edit", "join"],
        [("b", "edit"), ("a", "join"), ("edit", "join"), ("c", "join")],
    )
    gates = {name: asyncio.Event() for name in order}
    gates[order[0]].set()
    completed = []
    inputs = []
    calls = []

    async def save(run):
        journal = run.checkpoint.get("_graph_state", {})
        for index, name in enumerate(order[:-1]):
            if name in journal.get("deltas", {}):
                gates[order[index + 1]].set()

    async def action(name, bb):
        calls.append(name)
        if name in gates:
            await gates[name].wait()
            completed.append(name)
            bb.results.append(ResearchResult(sub_question=name))
            bb.reflections.append(Reflection(is_sufficient=False, gaps=[name]))
            bb.scratch["nested"][name] = True
            bb.scratch["nested"]["winner"] = name
            bb.scratch["_resource_wait"] = {"count": -1}
        elif name == "edit":
            inputs.append([r.sub_question for r in bb.results])
            bb.results[0].sub_question = "edited"
            bb.reflections[0].gaps = ["edited"]
            del bb.scratch["nested"]["seed"]
        elif calls.count("join") == 1:
            raise TaskYield("next slice")
        else:
            inputs.append([r.sub_question for r in bb.results])

    first = engine_for(settings, action, checkpoint_sink=save)
    state = Blackboard(query="q", scratch={"nested": {"seed": True}})
    with pytest.raises(TaskYield):
        await asyncio.wait_for(first.run(workflow, state), 3)
    saved = WorkflowRun.model_validate_json(first.runtime.run.model_dump_json())
    assert completed == list(order)
    journal = saved.checkpoint["_graph_state"]
    assert journal["version"] == 1
    assert journal["delta_attempts"] == {
        s.node_id: s.id for s in saved.steps if s.node_id != "join"
    }
    if legacy:
        journal.pop("sequence_inputs")
        journal.pop("delta_attempts")
    saved.checkpoint["scratch"]["_resource_wait"] = {"count": 4}
    before = saved.model_dump_json()
    resumed = engine_for(settings, action, resume_run=saved)
    result = await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert saved.model_dump_json() == before
    assert inputs == [["b"], ["a", "edited", "c"]]
    assert [r.gaps for r in result.reflections] == [["a"], ["edited"], ["c"]]
    assert result.scratch["nested"] == {"a": True, "b": True, "c": True, "winner": "c"}
    assert result.scratch["_resource_wait"] == {"count": 4}
    assert sorted(calls) == ["a", "b", "c", "edit", "join", "join"]
    assert not resumed.runtime.run.output["degraded"]


def test_dependency_input_and_published_state_are_isolated_from_the_journal():
    target = Blackboard(query="q", scratch={"counter": 0, "keep": ["unchanged"]})
    journal = GraphJournal("g", [], [], target)
    board = GraphBlackboard(target, journal, ("a", "b"), {"a": frozenset(), "b": frozenset()})
    board.synchronize(set())
    base = board.compose(set())
    branch = base.state.model_copy(deep=True)
    branch.scratch["counter"] = 1
    branch.results.append(ResearchResult(sub_question="original"))
    board.record("b", "attempt-b", base, branch)
    board.synchronize({"b"})
    frozen = journal.snapshot()
    assert frozen["deltas"]["b"]["scratch"] == [{"counter": 0}, {"counter": 1}]
    target.results[0].sub_question = "target changed"
    consumer = board.compose({"b"}).state
    assert consumer.results[0].sub_question == "original"
    consumer.results.clear()
    assert not board.compose({"a"}).state.results
    assert board.compose({"b"}).state.results[0].sub_question == "original"
    assert journal.snapshot() == frozen


@pytest.mark.parametrize("damage", ["sibling", "empty", "wrong-type", "malformed-journal"])
async def test_damaged_branch_identity_is_rejected_before_another_dispatch(settings, damage):
    workflow = graph(
        ["first", "second", "edit", "join"],
        [("second", "edit"), ("first", "join"), ("edit", "join")],
    )
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name in {"first", "second"}:
            bb.results.append(ResearchResult(sub_question="same text"))
        elif name == "edit":
            bb.results[0].sub_question = "second edited"
        elif calls.count("join") == 1:
            raise TaskYield("wait")

    first = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await first.run(workflow, Blackboard(query="q"))
    saved = WorkflowRun.model_validate_json(first.runtime.run.model_dump_json())
    journal = saved.checkpoint["_graph_state"]
    origins = journal["sequence_inputs"]["edit"]
    assert origins["results"] == [json.dumps(["second", "results", 0])]
    if damage == "sibling":
        origins["results"] = [json.dumps(["first", "results", 0])]
    elif damage == "empty":
        origins.clear()
    elif damage == "wrong-type":
        journal["sequence_inputs"]["edit"] = None
    else:
        saved.checkpoint["_graph_state"] = []
    before = saved.model_dump_json()
    resumed = engine_for(settings, action, resume_run=saved)
    with pytest.raises(ValueError, match="graph checkpoint"):
        await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert calls.count("join") == 1
    assert saved.model_dump_json() == before
