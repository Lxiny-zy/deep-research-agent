from __future__ import annotations

import asyncio
from dataclasses import replace

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.execution import ExecutionContext, RunExecutor
from deep_research.execution_policy import automatic_retry_blocked, resource_busy, transient_failure
from deep_research.llm import ModelStreamInterrupted
from deep_research.models import SubQuestion
from deep_research.observability import Tracer
from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
from deep_research.scheduler import research_dag
from deep_research.workflow import Workflow, WorkflowEngine
from tests.fakes import FakeLLM, FakeSearch, verified_finding
from tests.test_run_queue import repo as repo


def interrupted():
    try:
        raise TimeoutError("connection lost after generation")
    except TimeoutError as cause:
        error = ModelStreamInterrupted()
        error.__cause__ = cause
        return error


@pytest.mark.parametrize("wrapper", [RuntimeError, TimeoutError, ExceptionGroup])
def test_interrupted_output_blocks_automatic_recovery_through_wrappers(wrapper):
    error = interrupted()
    if wrapper is ExceptionGroup:
        outer = ExceptionGroup("parallel work", [TimeoutError(), error])
    else:
        outer = wrapper("role interrupted")
        outer.__cause__ = error
    assert automatic_retry_blocked(outer)
    assert not transient_failure(outer)
    assert resource_busy(outer) is None


@pytest.mark.parametrize("stage", ["semantic", "consistency", "support", "source_selection"])
async def test_interrupted_checks_do_not_become_uncertain_verdicts_and_trigger_rewrites(stage):
    from deep_research.guardrails import ClaimConsistencyVerifier, SemanticEvidenceVerifier
    from deep_research.models import Source
    from deep_research.source_relevance import SourceSelector
    from deep_research.workbench.support import SupportReviewer, SupportUnit

    class InterruptedLLM(FakeLLM):
        async def parse(self, *args, **kwargs):
            self.parse_calls += 1
            raise interrupted()

    llm = InterruptedLLM()
    with pytest.raises(ModelStreamInterrupted):
        if stage in {"semantic", "consistency"}:
            verifier = (
                SemanticEvidenceVerifier() if stage == "semantic" else ClaimConsistencyVerifier()
            )
            await verifier.verify_batch(
                [
                    verified_finding(source_url="https://first.example"),
                    verified_finding(source_url="https://second.example"),
                ],
                llm,
            )
        elif stage == "support":
            reviewer = SupportReviewer(
                llm,
                [
                    {
                        "id": "e",
                        "citation": 1,
                        "statement": "Fact",
                        "quote": "Fact",
                        "source": "https://example.org",
                    }
                ],
                20000,
                check_fulltext=False,
                check_formulas=False,
            )
            await reviewer.review([SupportUnit("u", "Fact [1]", citations=[1])])
        else:
            await SourceSelector(llm, "Q", Tracer()).select(
                [
                    Source(url="https://example.org", title="Paper", content="Abstract"),
                ],
                query="Q",
                backend="fixture",
            )
    assert llm.parse_calls == 1


@pytest.mark.parametrize("graph", [False, True])
async def test_workflow_never_retries_or_falls_back_after_visible_output(settings, graph):
    calls = []

    class Agent:
        def __init__(self, name):
            self.name = name

        async def step(self, bb, ctx):
            calls.append(self.name)
            raise interrupted()

    step = {"agent": "writer", "max_attempts": 3, "fallback_agent": "fallback"}
    workflow = Workflow(
        name="no-replay",
        **({"nodes": [{"id": "write", "step": step}]} if graph else {"steps": [step]}),
    )
    ctx = RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    with pytest.raises(ModelStreamInterrupted):
        await WorkflowEngine(ctx, resolver=Agent, recover_transient=True).run(
            workflow, Blackboard(query="Q")
        )
    assert calls == ["writer"]


async def test_interrupted_subquestion_is_recorded_without_cancelling_peers():
    started, peer_done = asyncio.Event(), asyncio.Event()
    calls = []

    async def work(question, context):
        calls.append(question)
        if question == "interrupted":
            await started.wait()
            raise interrupted()
        started.set()
        await asyncio.sleep(0.01)  # the peer's paid generation is still running
        peer_done.set()
        return None

    results = await asyncio.wait_for(
        research_dag(
            [
                SubQuestion(question="interrupted"),
                SubQuestion(question="peer"),
                SubQuestion(question="successor", depends_on=[0]),
            ],
            work,
            Tracer(),
        ),
        2,
    )
    # Unknown billing state is never replayed, but only this sub-question is
    # affected: the peer finishes and the failure enters the F32 grading.
    assert peer_done.is_set() and calls.count("interrupted") == 1
    failed = next(result for result in results if result.sub_question == "interrupted")
    assert failed.extraction_audit is not None
    assert failed.extraction_audit.issues == ["extraction_call_failed:ModelStreamInterrupted"]


async def test_prefetch_does_not_swallow_interrupted_checks_and_repeat_them():
    from types import SimpleNamespace

    from deep_research.workbench.support import SupportReviewer, SupportUnit

    llm = FakeLLM()
    llm.settings = SimpleNamespace(provider_max_concurrency=2)
    reviewer = SupportReviewer(llm, [], 20000)
    units = [
        SupportUnit("u0", "Fact [1]", citations=[1]),
        SupportUnit("u1", "Other fact [1]", citations=[1]),
    ]
    calls = []

    async def checker(unit, key, delegate):
        calls.append(unit.id)
        raise interrupted()

    reviewer._check_fulltext = checker
    with pytest.raises(ModelStreamInterrupted):
        await reviewer._prefetch_checks(units, {1}, None)
    assert calls.count("u0") == 1


async def test_executor_does_not_requeue_an_interrupted_generation(repo, settings, monkeypatch):
    settings = replace(settings, orchestration_mode="legacy", max_run_seconds=30)
    execution = create_initial_execution("Q", "quick", settings)
    run_id = await repo.create_run("Q", execution=execution, lease_owner="owner")
    calls = []

    class Agent(DeepResearchAgent):
        async def _run_workflow(self, query, run_id):
            calls.append(query)
            raise interrupted()

    async def build_agent(self, settings, **kwargs):
        search = FakeSearch()
        return Agent(settings, llm=FakeLLM(), search_tool=search, **kwargs), search

    monkeypatch.setattr(RunExecutor, "build_agent", build_agent)
    await RunExecutor(ExecutionContext(repo=repo, live={})).execute(
        run_id, "Q", settings, initial_execution=execution, lease_owner="owner"
    )
    detail = await repo.get_run(run_id)
    assert detail.status == "error" and calls == ["Q"]
    assert "_recovery" not in detail.orchestration.checkpoint["scratch"]
