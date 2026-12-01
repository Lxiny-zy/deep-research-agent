"""Regression tests for idle/wasted LLM calls in scheduling, resume and SSE.

Each test pins one confirmed defect: a failed sub-question cancelling billed
peers, paid intent calls repeated on every resume, doomed requests queueing for
a provider slot, unneeded stage yields, full event-history reads on resume, and
SSE streams that waste reads or never reattach after a yield.
"""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import replace
from types import SimpleNamespace

import pytest

from deep_research.agents import intent_router as ir
from deep_research.agents.base import Blackboard, RunContext
from deep_research.config import Settings
from deep_research.execution_policy import (
    COMMITTED_WRITING_PROGRESS_KEY,
    TaskYield,
    recovery_checkpoint,
    tasks_waiting_for_slot,
    transient_failure,
)
from deep_research.intent.types import IntentDecision, IntentSlots
from deep_research.llm import ModelStreamInterrupted
from deep_research.models import ExtractedFindingList, Finding, ResearchResult, SubQuestion
from deep_research.observability import Event, EventHub, Tracer
from deep_research.orchestrator import create_initial_execution
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.provider_limits import ProviderBusyError
from deep_research.scheduler import research_dag
from deep_research.token_budget import TokenBudgetExceeded
from deep_research.workflow import Step, Workflow, WorkflowEngine
from tests.fakes import FakeLLM, FakeSearch


def _interrupted() -> ModelStreamInterrupted:
    try:
        raise ModelStreamInterrupted() from ConnectionResetError()
    except ModelStreamInterrupted as exc:
        return exc


def _result(question: str) -> ResearchResult:
    return ResearchResult(
        sub_question=question,
        findings=[Finding(statement=question, source_url=f"https://example.org/{question}")],
    )


# --- 1. one sub-question failure must not cancel billed peers -------------------------


async def test_interrupted_subquestion_is_recorded_alone_and_peers_finish():
    failed = asyncio.Event()
    cancelled: list[str] = []

    async def research_one(question, context):
        if question == "q1":
            await asyncio.sleep(0.01)
            failed.set()
            raise _interrupted()
        try:
            await failed.wait()
            await asyncio.sleep(0.01)  # still generating (already billed) after q1 failed
        except asyncio.CancelledError:
            cancelled.append(question)
            raise
        return _result(question)

    subs = [SubQuestion(question=f"q{i}") for i in range(1, 4)]
    results = await asyncio.wait_for(research_dag(subs, research_one, Tracer()), 2)

    assert cancelled == []
    assert [r.sub_question for r in results] == ["q1", "q2", "q3"]
    audit = results[0].extraction_audit
    assert audit is not None
    assert audit.issues == ["extraction_call_failed:ModelStreamInterrupted"]
    assert all(r.findings for r in results[1:])


async def test_busy_subquestion_stops_admission_waits_for_peers_then_yields():
    busy = asyncio.Event()
    saved: list[str] = []
    started: list[str] = []
    cancelled: list[str] = []

    async def research_one(question, context):
        started.append(question)
        if question == "busy":
            busy.set()
            raise ProviderBusyError(30)
        try:
            await busy.wait()
            await asyncio.sleep(0.01)
        except asyncio.CancelledError:
            cancelled.append(question)
            raise
        saved.append(question)  # research_one persists its result before returning
        return _result(question)

    subs = [
        SubQuestion(question="busy"),
        SubQuestion(question="peer"),
        SubQuestion(question="successor", depends_on=[1]),
    ]
    with pytest.raises(ProviderBusyError):
        await asyncio.wait_for(research_dag(subs, research_one, Tracer()), 2)
    assert cancelled == [] and saved == ["peer"]
    assert "successor" not in started  # no new sub-question after the busy signal


async def test_token_budget_stop_is_reraised_after_peers_not_recorded_as_failure():
    stop = asyncio.Event()
    finished: list[str] = []

    async def research_one(question, context):
        if question == "stop":
            stop.set()
            raise TokenBudgetExceeded("no allowance")
        await stop.wait()
        finished.append(question)
        return _result(question)

    with pytest.raises(TokenBudgetExceeded):
        await research_dag(
            [SubQuestion(question="stop"), SubQuestion(question="peer")], research_one, Tracer()
        )
    assert finished == ["peer"]


async def test_interrupted_extraction_keeps_sources_instead_of_failing_the_task(settings):
    from deep_research.agents.researcher import Researcher

    class Interrupted(FakeLLM):
        extraction_calls = 0

        async def parse(self, system, user, schema, **kwargs):
            if schema is ExtractedFindingList:
                self.extraction_calls += 1
                raise _interrupted()
            return await super().parse(system, user, schema, **kwargs)

    llm = Interrupted()
    result = await Researcher(llm, FakeSearch(), Tracer(), settings).run("research question")
    assert result is not None and result.extraction_audit is not None
    assert result.extraction_audit.sources
    assert "extraction_call_failed:ModelStreamInterrupted" in result.extraction_audit.issues
    assert llm.extraction_calls == 1  # unknown billing state: never replayed
    # The failure is now confined to the sub-question; the task-level verdict for
    # the raw interruption (non-transient) is unchanged and simply never reached.
    assert not transient_failure(_interrupted())


# --- 2. intent completion is decided once and read back on resume ---------------------


def _intent_ctx(settings: Settings) -> SimpleNamespace:
    return SimpleNamespace(
        llm_for=lambda name: object(), tracer=Tracer(), settings=settings, global_rules=None
    )


async def test_resume_does_not_repeat_entity_extraction_that_found_nothing(monkeypatch):
    calls = 0

    async def fake_extract_slots(text, *, llm=None, use_llm=False):
        nonlocal calls
        calls += int(use_llm)
        return IntentSlots()  # the paid call returned no entities

    monkeypatch.setattr(ir, "extract_slots", fake_extract_slots)
    settings = replace(Settings(), intent_enabled=True, intent_llm_fallback=True)
    bb = Blackboard(query="compare approaches for X")
    decision = IntentDecision(intent="comparative", confidence=0.9, tier="rule", risk="none")
    bb.scratch[ir.INTENT_SCRATCH_KEY] = decision.model_dump(mode="json")
    for _ in range(4):  # every TaskYield / recovery re-enters the intent gate
        restored = Blackboard.model_validate(bb.model_dump(mode="json"))
        bb = await ir.IntentRouter(extract_entities=True).step(restored, _intent_ctx(settings))
    assert calls == 1


async def test_resume_does_not_repeat_failed_l3_classification():
    class FailingCascade:
        calls = 0

        async def classify(self, query, *, extract_entities=True):
            FailingCascade.calls += 1
            # L3 failed: the decision remains an abstaining fallback.
            return IntentDecision(
                intent="factual_lookup", confidence=0.3, tier="fallback", risk="none"
            )

    settings = replace(Settings(), intent_enabled=True, intent_llm_fallback=True)
    bb = Blackboard(query="what is X")
    prerouted = IntentDecision(
        intent="factual_lookup", confidence=0.3, tier="fallback", risk="none"
    )
    bb.scratch[ir.INTENT_SCRATCH_KEY] = prerouted.model_dump(mode="json")
    for _ in range(4):
        restored = Blackboard.model_validate(bb.model_dump(mode="json"))
        bb = await ir.IntentRouter(cascade=FailingCascade()).step(  # type: ignore[arg-type]
            restored, _intent_ctx(settings)
        )
    assert FailingCascade.calls == 1


# --- 6. a request that cannot fit never queues for a provider slot --------------------


@pytest.mark.parametrize("mode", ["complete", "stream"])
async def test_input_capacity_is_rejected_before_provider_admission(settings, monkeypatch, mode):
    from deep_research import llm as llm_module
    from deep_research.llm import LLM, InputCapacityError

    admitted: list[str] = []

    def forbidden(*args, **kwargs):
        admitted.append("slot")
        raise AssertionError("a doomed request entered provider admission")

    monkeypatch.setattr(llm_module, "provider_request", forbidden)
    settings.llm_api_key = "test-key"
    settings.llm_max_output_tokens = 512
    tracer = Tracer()
    model = LLM(settings, tracer)
    model.context_window_tokens = 2000
    try:
        with pytest.raises(InputCapacityError):
            if mode == "complete":
                await model.complete("system", "文" * 4000)
            else:
                async for _ in model.stream("system", "文" * 4000):
                    pass
    finally:
        await model.aclose()
    assert admitted == []
    assert not [event for event in tracer.events if "model_queue" in (event.data or {})]


# --- 7. stage yields only when another task waits; resume primes seq cheaply ----------


class _Role:
    calls: list[str] = []

    def __init__(self, name):
        self.name = name

    async def step(self, bb, ctx):
        _Role.calls.append(self.name)
        return bb


@pytest.mark.parametrize("waiting", [False, True])
async def test_expired_slice_yields_only_when_a_task_is_waiting(settings, waiting):
    settings = replace(settings, run_slice_seconds=1)
    _Role.calls = []
    probes: list[bool] = []

    async def probe() -> bool:
        probes.append(waiting)
        return waiting

    ctx = RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    wf = Workflow(name="slice", steps=[Step(agent="one"), Step(agent="two"), Step(agent="three")])
    engine = WorkflowEngine(ctx, resolver=_Role, recover_transient=True, yield_probe=probe)
    engine._slice_started -= 10  # Deterministic even with Windows coarse clock ticks.
    if waiting:
        with pytest.raises(TaskYield):
            await engine.run(wf, Blackboard(query="Q"))
        assert _Role.calls == ["one"]
    else:
        await engine.run(wf, Blackboard(query="Q"))
        assert _Role.calls == ["one", "two", "three"]
    # A negative answer opens a fresh slice: the queue is asked at most once per slice.
    assert probes == [waiting]


async def test_waiting_probe_sees_queued_runs_but_not_an_idle_queue(settings):
    repo = InMemoryRepository()
    execution = create_initial_execution("running", "quick", settings)
    running_id, _ = await repo.create_run_once(
        "running", request_hash="a", execution=execution, claimable=True
    )
    assert (await repo.claim_next_run("owner")).run_id == running_id
    assert not await tasks_waiting_for_slot(repo, running_id)
    await repo.create_run_once(
        "queued",
        request_hash="b",
        execution=create_initial_execution("queued", "quick", settings),
        claimable=True,
    )
    assert await tasks_waiting_for_slot(repo, running_id)


async def test_managed_agent_injects_the_queue_probe(settings):
    from deep_research.orchestrator import DeepResearchAgent

    agent = DeepResearchAgent(
        settings, llm=FakeLLM(), search_tool=FakeSearch(), repo=InMemoryRepository()
    )
    probe = agent._yield_probe("run")
    assert probe is not None and await probe() is False
    assert DeepResearchAgent(settings, llm=FakeLLM(), search_tool=FakeSearch())._yield_probe(
        "run"
    ) is None


class _SeqRepo:
    def __init__(self, seqs):
        self.seqs = sorted(seqs)
        self.reads: list[int | None] = []

    async def get_events(self, run_id, *, after_seq=0, limit=None):
        self.reads.append(limit)
        rows = [Event(seq=s, stage="PLANNER", type="info") for s in self.seqs if s >= after_seq]
        return rows if limit is None else rows[:limit]


@pytest.mark.parametrize(
    "seqs", [[], [0], [0, 1], list(range(37)), [0, 3, 4, 10, 100], list(range(5000))]
)
async def test_latest_event_seq_reads_single_rows_only(seqs):
    from deep_research.execution import latest_event_seq

    repo = _SeqRepo(seqs)
    assert await latest_event_seq(repo, "run") == (max(seqs) if seqs else None)  # type: ignore[arg-type]
    assert repo.reads and all(limit == 1 for limit in repo.reads)
    assert len(repo.reads) <= 2 * max(1, len(seqs)).bit_length() + 2


async def test_resume_primes_hub_without_reading_or_replaying_history(settings, monkeypatch):
    from deep_research.execution import ExecutionContext, RunExecutor
    from deep_research.models import Report
    from deep_research.orchestrator import DeepResearchAgent

    settings = replace(settings, orchestration_mode="legacy", max_run_seconds=30)
    repo = InMemoryRepository()
    execution = create_initial_execution("Q", "quick", settings)
    run_id, _ = await repo.create_run_once(
        "Q", request_hash="", execution=execution, claimable=True
    )
    claimed = await repo.claim_next_run("owner")
    history = [Event(stage="RESEARCHER", type="info", message=f"old-{i}") for i in range(40)]
    await repo.append_events(run_id, history, lease_owner="owner")
    full_reads = 0
    original = repo.get_events

    async def counting(run_id, *, after_seq=0, limit=None):
        nonlocal full_reads
        full_reads += limit is None
        return await original(run_id, after_seq=after_seq, limit=limit)

    class Agent(DeepResearchAgent):
        async def _run_workflow(self, query, run_id):
            self.tracer.emit("PLANNER", "info", "fresh progress")
            return Report(query=query, markdown="Verified report")

    async def build_agent(self, settings, **kwargs):
        search = FakeSearch()
        return Agent(settings, llm=FakeLLM(), search_tool=search, **kwargs), search

    monkeypatch.setattr(RunExecutor, "build_agent", build_agent)
    hub = EventHub()
    published: list[Event] = []
    original_publish = hub.publish

    def publish(event):
        published.append(event)
        original_publish(event)

    hub.publish = publish  # type: ignore[method-assign]
    await repo.renew_lease(run_id, "owner")
    monkeypatch.setattr(repo, "get_events", counting)
    await RunExecutor(ExecutionContext(repo=repo, live={run_id: hub})).execute(
        run_id, "Q", settings, resume_execution=claimed.execution, lease_owner="owner"
    )
    assert full_reads == 0
    assert not [event for event in published if event.message.startswith("old-")]
    fresh = next(event for event in published if event.message == "fresh progress")
    assert fresh.seq is not None and fresh.seq >= len(history)


# --- 5. saved writing progress counts as progress for no-progress recovery ------------


async def test_new_saved_draft_counts_as_progress(tmp_path):
    from deep_research.artifacts import ArtifactStore
    from deep_research.workbench.writing_progress import SavedDraft, WritingProgress, WritingState

    settings = Settings(max_run_seconds=10, max_no_progress_attempts=1)
    execution = create_initial_execution("Q", "research", settings)
    updated, reason = recovery_checkpoint(execution, settings, reason="timeout", elapsed=10)
    assert reason == "scheduled" and updated is not None
    scratch = updated.checkpoint["scratch"]
    tracer = Tracer()
    progress = WritingProgress(
        ArtifactStore(tmp_path), {"task": "draft"}, tracer=tracer, scratch=scratch
    )
    state = await progress.load(2)
    state.drafts.append(SavedDraft(body="first draft"))
    await progress.save(state)
    assert scratch[COMMITTED_WRITING_PROGRESS_KEY]
    progressed, reason = recovery_checkpoint(updated, settings, reason="timeout", elapsed=20)
    assert reason == "scheduled" and progressed is not None
    # Re-saving the same draft with only token/elapsed metrics changed is not progress.
    tracer.add_tokens(500)
    await WritingProgress(
        ArtifactStore(tmp_path),
        {"task": "draft"},
        tracer=tracer,
        scratch=progressed.checkpoint["scratch"],
    ).save(WritingState.model_validate(state.model_dump()))
    assert recovery_checkpoint(progressed, settings, reason="timeout", elapsed=30)[1] == (
        "no_progress"
    )


async def test_failed_writer_attempt_carries_writing_progress_into_checkpoint(settings, tmp_path):
    import httpx

    from deep_research.artifacts import ArtifactStore
    from deep_research.workbench.writing_progress import SavedDraft, WritingProgress

    saved = []
    store = ArtifactStore(tmp_path)

    class Writer:
        def __init__(self, name):
            self.name = name

        async def step(self, bb, ctx):
            progress = WritingProgress(store, {"task": "writer"}, scratch=bb.scratch)
            state = await progress.load(1)
            state.drafts.append(SavedDraft(body="paid draft"))
            await progress.save(state)
            raise httpx.ConnectError("transport dropped after saving the draft")

    async def checkpoint(run):
        saved.append(run.model_copy(deep=True))

    ctx = RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    engine = WorkflowEngine(
        ctx, resolver=Writer, checkpoint_sink=checkpoint, recover_transient=True
    )
    with pytest.raises(httpx.ConnectError):
        await engine.run(Workflow(name="w", steps=[Step(agent="writer")]), Blackboard(query="Q"))
    assert saved[-1].checkpoint["scratch"][COMMITTED_WRITING_PROGRESS_KEY]


def test_for_writer_binds_progress_to_the_step_blackboard(settings, tmp_path):
    from deep_research.artifacts import ArtifactStore
    from deep_research.workbench.writing_progress import for_writer

    ctx = RunContext(
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        artifact_store=ArtifactStore(tmp_path),
        run_id="run",
    )
    bb = Blackboard(query="Q")
    progress = for_writer(bb, ctx, "synthesizer", "system")
    assert progress is not None and progress.scratch is bb.scratch


# --- 3/4. SSE: immediate first frame, terminal-only rechecks, hub reattachment --------


class _CountingRepo(InMemoryRepository):
    def __init__(self) -> None:
        super().__init__()
        self.state_reads = 0

    async def get_run_status(self, run_id):
        self.state_reads += 1
        return await super().get_run_status(run_id)

    async def get_run_attempt(self, run_id):
        self.state_reads += 1
        return await super().get_run_attempt(run_id)


async def test_sse_first_frame_arrives_before_any_repository_read():
    class BlockingRepo:
        async def get_run_status(self, run_id):
            await asyncio.Event().wait()

        get_run_attempt = get_events = get_run_status

    for live in ({}, {"run": EventHub()}):
        app = SimpleNamespace(state=SimpleNamespace(repo=BlockingRepo(), live=live))
        stream = _stream_sse(app, "run")
        assert await asyncio.wait_for(anext(stream), 0.5) == ": connected\n\n"
        await stream.aclose()


def _stream_sse(app, run_id, **kwargs):
    from deep_research.http.sse import _stream_run_sse

    return _stream_run_sse(app, run_id, **kwargs)


@pytest.mark.parametrize("encoding", [b"gzip, deflate, br", b"identity"])
async def test_stream_disconnect_before_first_event_is_not_a_500(monkeypatch, encoding):
    from deep_research import api
    from deep_research.http.auth import require_api_key

    repo = InMemoryRepository()
    run_id = await repo.create_run("silent run")
    await repo.set_status(run_id, "running")
    monkeypatch.setattr(api.app.state, "repo", repo, raising=False)
    monkeypatch.setattr(api.app.state, "live", {}, raising=False)
    monkeypatch.setattr(api.app.state, "settings", Settings(), raising=False)
    monkeypatch.setitem(api.app.dependency_overrides, require_api_key, lambda: None)
    sent: list[dict] = []
    first = True

    async def receive():
        nonlocal first
        if first:
            first = False
            return {"type": "http.request", "body": b"", "more_body": False}
        await asyncio.sleep(0.3)  # client leaves long before the 15 s heartbeat
        return {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    path = f"/api/runs/{run_id}/stream"
    scope = {
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1", "method": "GET", "scheme": "http", "path": path,
        "raw_path": path.encode(), "query_string": b"", "root_path": "", "app": api.app,
        "headers": [(b"host", b"t"), (b"accept", b"text/event-stream"),
                    (b"accept-encoding", encoding)],
        "client": ("127.0.0.1", 1), "server": ("t", 80),
    }
    started = time.monotonic()
    await asyncio.wait_for(api.app(scope, receive, send), 5)  # must not raise
    assert time.monotonic() - started < 5
    start = next(message for message in sent if message["type"] == "http.response.start")
    assert start["status"] == 200
    if encoding == b"identity":
        body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
        assert body.startswith(b": connected")


async def test_live_progress_events_do_not_reread_run_state(monkeypatch):
    from deep_research.http import sse

    monkeypatch.setattr(sse, "_SSE_HEARTBEAT_SECONDS", 60.0)
    repo = _CountingRepo()
    run_id = await repo.create_run("live")
    await repo.set_status(run_id, "running")
    hub = EventHub()
    app = SimpleNamespace(state=SimpleNamespace(repo=repo, live={run_id: hub}))
    stream = _stream_sse(app, run_id)
    assert await anext(stream) == ": connected\n\n"
    reader = asyncio.create_task(anext(stream))
    await asyncio.sleep(0.01)
    baseline = repo.state_reads
    frames = []
    for index in range(5):
        hub.publish(Event(stage="RESEARCHER", type="info", message=f"progress-{index}"))
        frames.append(await asyncio.wait_for(reader, 1))
        reader = asyncio.create_task(anext(stream))
    assert repo.state_reads == baseline
    assert all(f"progress-{i}" in frame for i, frame in enumerate(frames))
    await repo.set_status(run_id, "done")
    hub.publish(Event(stage="ORCHESTRATOR", type="done", message="finished"))
    assert "finished" in await asyncio.wait_for(reader, 1)
    assert repo.state_reads > baseline  # terminal events are still checked against storage
    await stream.aclose()


async def test_stream_reattaches_to_the_next_attempt_hub_after_a_yield(monkeypatch):
    from deep_research.http import sse

    monkeypatch.setattr(sse, "_SSE_HEARTBEAT_SECONDS", 60.0)
    monkeypatch.setattr(sse, "_REMOTE_STREAM_POLL_SECONDS", 0.01)
    repo = InMemoryRepository()
    run_id = await repo.create_run("yielding")
    await repo.set_status(run_id, "running")
    first_hub = EventHub()
    live = {run_id: first_hub}
    app = SimpleNamespace(state=SimpleNamespace(repo=repo, live=live))

    async def collect() -> list[str]:
        return [frame async for frame in _stream_sse(app, run_id)]

    task = asyncio.create_task(collect())
    await asyncio.sleep(0.05)
    first_hub.close()  # the attempt yielded its slot
    live.pop(run_id)
    await asyncio.sleep(0.05)
    second_hub = EventHub()
    second_hub.prime_sequence([Event(seq=0, stage="PLANNER", type="info")])
    live[run_id] = second_hub  # the next attempt registers a new hub
    await asyncio.sleep(0.05)
    # Not persisted: it can only reach the client through the reattached hub.
    second_hub.publish(Event(stage="RESEARCHER", type="info", message="live after resume"))
    await asyncio.sleep(0.05)
    await repo.set_status(run_id, "done")
    second_hub.publish(Event(stage="ORCHESTRATOR", type="done", message="finished"))
    frames = await asyncio.wait_for(task, 2)
    payload = "".join(frames)
    assert "live after resume" in payload and "finished" in payload
    data = [json.loads(line[6:]) for f in frames for line in f.splitlines() if line[:6] == "data: "]
    assert data[-1]["type"] == "done"
