"""Observe graph input consistency across successive checkpoint restores."""

from __future__ import annotations

import asyncio

import pytest

from deep_research.agents.base import Blackboard
from deep_research.execution_policy import TaskYield
from deep_research.orchestration import StepRun, StepStatus, WorkflowRun
from deep_research.orchestration.graph_recovery import restore_delta_attempts, reusable_outcomes
from tests.test_graph_ready_scheduling import engine_for, graph


@pytest.mark.parametrize("mode", ["any", "all", "success_all"])
async def test_resume_keeps_the_input_of_a_committed_consumer(settings, mode):
    settings.workflow_max_concurrency = 2
    workflow = graph(
        ["source", "pause", "consumer", "join"],
        [("source", "consumer"), ("consumer", "join"), ("pause", "join")],
    )
    workflow.nodes[2]["join_mode"] = mode

    async def execute(pauses):
        calls = []
        consumer_settled = asyncio.Event()

        async def save(run):
            if any(
                s.node_id == "consumer" and s.status in {StepStatus.SUCCEEDED, StepStatus.SKIPPED}
                for s in run.steps
            ):
                consumer_settled.set()

        async def action(name, bb):
            calls.append(name)
            if name == "source":
                if calls.count(name) == 1:
                    bb.scratch["source"] = "discarded"
                    raise ValueError("isolated failure")
                bb.scratch["source"] = "complete"
            elif name == "consumer":
                bb.scratch["based_on"] = bb.scratch.get("source", "partial")
            elif name == "pause":
                await consumer_settled.wait()
                if calls.count(name) <= pauses:
                    raise TaskYield("next slice")
            else:
                bb.scratch["pair"] = [bb.scratch.get(k) for k in ("source", "based_on")]

        saved = None
        for _ in range(pauses + 1):
            engine = engine_for(settings, action, resume_run=saved, checkpoint_sink=save)
            state = Blackboard.model_validate(saved.checkpoint) if saved else Blackboard(query="q")
            try:
                result = await asyncio.wait_for(engine.run(workflow, state), 3)
            except TaskYield:
                saved = WorkflowRun.model_validate_json(engine.runtime.run.model_dump_json())
            else:
                assert calls.count("pause") == pauses + 1
                return result.scratch["pair"], engine.runtime.run.output["degraded"], calls
        pytest.fail("did not finish after the last slice")

    pair, degraded, calls = await execute(2)
    if mode == "success_all":
        assert pair == ["complete", "complete"] and not degraded
        assert calls.count("source") == 2
    else:
        uninterrupted = await execute(0)
        assert (pair, degraded) == uninterrupted[:2] == ([None, "partial"], True)
        assert calls.count("source") == 1
    assert calls.count("consumer") == calls.count("join") == 1


@pytest.mark.parametrize("missing", [False, True])
async def test_empty_success_delta_is_distinct_from_missing_progress(settings, missing):
    workflow = graph(["source", "next"], [("source", "next")])
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "next" and calls.count(name) == 1:
            raise TaskYield("wait")

    first = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await first.run(workflow, Blackboard(query="q"))
    saved = first.runtime.run.model_copy(deep=True)
    deltas = saved.checkpoint["_graph_state"]["deltas"]
    assert deltas == {"source": {}}
    if missing:
        del deltas["source"]
    resumed = engine_for(settings, action, resume_run=saved)
    if missing:
        with pytest.raises(ValueError, match="missing.*source"):
            await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
        assert calls == ["source", "next"]
    else:
        await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
        assert calls == ["source", "next", "next"]


async def test_latest_skip_cannot_restore_an_earlier_attempts_delta(settings):
    workflow = graph(["source", "next"], [("source", "next")])

    async def action(name, bb):
        if name == "source":
            bb.scratch["obsolete"] = True
        else:
            raise TaskYield("wait")

    first = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await first.run(workflow, Blackboard(query="q"))
    saved = first.runtime.run.model_copy(deep=True)
    saved.steps.append(
        StepRun(node_id="source", label="source", kind="agent", status=StepStatus.SKIPPED)
    )
    resumed = engine_for(settings, action, resume_run=saved)
    result = await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert "obsolete" not in result.scratch
    assert resumed.runtime.run.steps[-1].status == StepStatus.SKIPPED


def test_reused_failure_requires_an_earlier_committed_ancestor_of_a_success():
    def attempt(name, status):
        return StepRun(node_id=name, label=name, kind="agent", status=status)

    ancestors = {
        "source": frozenset(),
        "other": frozenset(),
        "middle": frozenset({"source"}),
        "consumer": frozenset({"source", "middle"}),
    }
    history = [
        attempt("source", StepStatus.FAILED),
        attempt("other", StepStatus.FAILED),
        attempt("middle", StepStatus.FAILED),
        attempt("consumer", StepStatus.SUCCEEDED),
    ]
    committed = set(ancestors)
    assert reusable_outcomes(history, ancestors, committed) == {
        "source": StepStatus.FAILED,
        "middle": StepStatus.FAILED,
        "consumer": StepStatus.SUCCEEDED,
    }
    assert reusable_outcomes(history, ancestors, set()) == {"consumer": StepStatus.SUCCEEDED}
    assert "middle" not in reusable_outcomes(history, ancestors, committed - {"middle"})
    history.append(attempt("source", StepStatus.FAILED))
    assert "source" not in reusable_outcomes(history, ancestors, committed)


def test_attempt_binding_accepts_single_pass_history():
    source = StepRun(node_id="source", label="source", kind="agent", status=StepStatus.SUCCEEDED)
    journal = {"deltas": {"source": {}}, "delta_attempts": {"source": source.id}}
    assert restore_delta_attempts(iter([source]), {"source"}, journal) == {"source": source.id}


@pytest.mark.parametrize(
    "legacy", ["no-journal", "baseline-only-v1", "baseline-after-retry", "delta-v1"]
)
async def test_legacy_results_survive_another_checkpoint_and_resume(settings, legacy):
    workflow = graph(["source", "next"], [("source", "next")])
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "source":
            bb.scratch["result"] = ["source"]
        elif calls.count(name) <= 2:
            raise TaskYield("wait")

    first = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await first.run(workflow, Blackboard(query="q"))
    old = first.runtime.run.model_copy(deep=True)
    journal = old.checkpoint.pop("_graph_state")
    if legacy != "no-journal":
        journal.pop("delta_attempts", None)
        journal.pop("sequence_inputs", None)
        if legacy == "baseline-after-retry":
            old.steps.insert(
                0, StepRun(node_id="source", label="source", kind="agent", status=StepStatus.FAILED)
            )
        if legacy in {"baseline-only-v1", "baseline-after-retry"}:
            journal["baseline"] = Blackboard.model_validate(old.checkpoint).model_dump(mode="json")
            journal["deltas"] = {}
        old.checkpoint["_graph_state"] = journal
    before = old.model_dump_json()
    second = engine_for(settings, action, resume_run=old)
    with pytest.raises(TaskYield):
        await second.run(workflow, Blackboard.model_validate(old.checkpoint))
    assert old.model_dump_json() == before
    saved = WorkflowRun.model_validate_json(second.runtime.run.model_dump_json())
    final = engine_for(settings, action, resume_run=saved)
    result = await final.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert result.scratch["result"] == ["source"]
    assert calls == ["source", "next", "next", "next"]


@pytest.mark.parametrize("damage", ["new-attempt", "missing-delta-and-origin"])
async def test_refuse_mismatched_committed_attempt_before_dispatch(settings, damage):
    workflow = graph(["source", "next"], [("source", "next")])
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "source":
            bb.scratch["value"] = "old"
        elif calls.count(name) == 1:
            raise TaskYield("wait")

    first = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await first.run(workflow, Blackboard(query="q"))
    saved = WorkflowRun.model_validate_json(first.runtime.run.model_dump_json())
    if damage == "new-attempt":
        saved.steps.append(
            StepRun(node_id="source", label="source", kind="agent", status=StepStatus.SUCCEEDED)
        )
    else:
        journal = saved.checkpoint["_graph_state"]
        del journal["deltas"]["source"]
        del journal["sequence_inputs"]["source"]
    resumed = engine_for(settings, action, resume_run=saved)
    with pytest.raises(ValueError, match="graph checkpoint.*source"):
        await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert calls == ["source", "next"]


@pytest.mark.parametrize("remaining_record", ["sequence_inputs", "delta_attempts"])
async def test_missing_failed_input_cannot_silently_trigger_replay(settings, remaining_record):
    workflow = graph(
        ["source", "consumer", "pause"], [("source", "consumer"), ("consumer", "pause")]
    )
    calls = []

    async def action(name, bb):
        calls.append(name)
        if name == "source":
            raise ValueError("isolated failure")
        if name == "consumer":
            bb.scratch["based_on"] = "partial"
        if name == "pause" and calls.count(name) == 1:
            raise TaskYield("wait")

    first = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await first.run(workflow, Blackboard(query="q"))
    saved = WorkflowRun.model_validate_json(first.runtime.run.model_dump_json())
    journal = saved.checkpoint["_graph_state"]
    del journal["deltas"]["source"]
    if remaining_record == "sequence_inputs":
        del journal["delta_attempts"]  # Earlier v1 journal.
    else:
        del journal["sequence_inputs"]["source"]
    resumed = engine_for(settings, action, resume_run=saved)
    with pytest.raises(ValueError, match="missing.*source"):
        await resumed.run(workflow, Blackboard.model_validate(saved.checkpoint))
    assert calls == ["source", "consumer", "pause"]
