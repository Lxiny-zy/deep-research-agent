"""Offline probes for query recovery inside an unfinished research question."""

from __future__ import annotations

import asyncio
import hashlib
import json

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.researcher import Researcher
from deep_research.artifacts import ArtifactStore
from deep_research.config import Settings
from deep_research.guardrails import SourcePolicy, SourcePolicyDecision
from deep_research.models import (
    ExtractedFindingList,
    ExtractionAudit,
    ResearchPlan,
    ResearchResult,
    Source,
    SubQuestion,
)
from deep_research.observability import Tracer
from deep_research.persistence.repository import LeaseLostError
from deep_research.reproducibility import RecordingSearchTool
from deep_research.research_progress import ResearchProgress, ResearchProgressError
from deep_research.source_relevance import SourceRelevanceDecisions, select_fulltext_candidates
from deep_research.tools.base import SearchTool, reading_question
from deep_research.tools.composite import MultiBackendSearch
from tests.fakes import FakeLLM

QUESTION = "How does flow vary across seasons?"


class Reader(FakeLLM):
    async def parse(self, system, user, schema, **kwargs):
        if schema is SourceRelevanceDecisions:
            return schema.model_validate(
                {
                    "decisions": [
                        {"source_id": "0", "verdict": "relevant", "reason": "seasonal observation"}
                    ]
                }
            )
        if schema is ExtractedFindingList:
            return schema(findings=[])
        return await super().parse(system, user, schema, **kwargs)


class Observations(SearchTool):
    def __init__(self, *, stop=None, name="reservoir", version=1):
        self.calls = []
        self.stop, self.name, self.version = stop, name, version

    @property
    def backend_name(self):
        return self.name

    async def search(self, query, *, max_results=5):
        self.calls.append((reading_question(query), query))
        if query == self.stop:
            raise asyncio.CancelledError()
        if query == "offline":
            raise TimeoutError()
        if query == "empty":
            return []
        source = Source(
            url=f"https://water.example.org/{query}",
            content=f"Measured {query} seasonal flow, revision {self.version}.",
        )
        return await select_fulltext_candidates([source], query, self.backend_name)


def plan(question=QUESTION, terms=("rain", "snow")):
    return Blackboard(
        query="Watershed study",
        plan=ResearchPlan(
            interpretation="flow",
            sub_questions=[SubQuestion(question=question, search_queries=list(terms))],
        ),
    )


def context(path, backend, *, run_id="basin", **settings):
    return RunContext(
        llm=Reader(),
        search_tool=RecordingSearchTool(backend),
        tracer=Tracer(),
        settings=Settings(intent_source_screening=False, **settings),
        artifact_store=ArtifactStore(path),
        run_id=run_id,
    )


async def interrupt(path, *, backend=None, bb=None):
    with pytest.raises(asyncio.CancelledError):
        await Researcher().step(bb or plan(), context(path, backend or Observations(stop="snow")))


async def test_cancel_then_resume_preserves_snapshots_and_selection_audit(tmp_path):
    first = Observations(stop="snow")
    await interrupt(tmp_path, backend=first)
    assert first.calls == [(QUESTION, "rain"), (QUESTION, "snow")]
    captured = []

    async def record(sources):
        captured.extend(sources)

    resumed = Observations(version=2)
    ctx = context(tmp_path, resumed)
    ctx.search_tool.set_sink(record)
    result = await Researcher().step(plan(), ctx)
    assert resumed.calls == [(QUESTION, "snow")]
    reused = [event.data for event in ctx.tracer.events if (event.data or {}).get("reused")]
    assert [data["category"] for data in reused] == ["query_progress"]
    audit = result.results[0].extraction_audit
    assert [s.content for s in captured] == [
        "Measured rain seasonal flow, revision 1.",
        "Measured snow seasonal flow, revision 2.",
    ]
    assert all(s.content_hash == hashlib.sha256(s.content.encode()).hexdigest() for s in captured)
    assert [s.content for s in audit.sources] == [s.content for s in captured]
    assert [s.search_query for s in audit.source_selections] == ["rain", "snow"]
    assert [s.source.content for s in audit.source_selections] == [s.content for s in captured]
    assert ctx.artifact_store.list_artifacts("flow") == []
    again = Observations(version=3)
    restored = await Researcher().step(plan(), context(tmp_path, again))
    assert not again.calls and restored.results == result.results


@pytest.mark.parametrize(
    "change", ["run", "request", "question", "backend", "profile", "count", "fulltext", "catalog"]
)
async def test_changed_binding_does_not_reuse_query(tmp_path, change):
    await interrupt(tmp_path)
    fresh = Observations(name="stations" if change == "backend" else "reservoir")
    bb = plan("What is the observation protocol?" if change == "question" else QUESTION)
    if change == "request":
        bb.query = "Different watershed"
    if change == "catalog":
        bb.scratch["run_manifest"] = {"catalog_snapshot_hash": "f" * 64}
    ctx = context(tmp_path, fresh, run_id="inlet" if change == "run" else "basin")
    if change == "profile":
        ctx.settings.search_profile_ids = ("other-index",)
    if change == "count":
        ctx.settings.results_per_search += 1
    if change == "fulltext":
        ctx.settings.fulltext_max_chars += 1
    await Researcher().step(bb, ctx)
    assert [q for _, q in fresh.calls] == ["rain", "snow"]


async def test_empty_and_failed_queries_not_reused(tmp_path):
    bb = plan(terms=["offline", "rain", "empty", "snow"])
    await interrupt(tmp_path, bb=bb.model_copy(deep=True))
    resumed = Observations()
    await Researcher().step(bb, context(tmp_path, resumed))
    assert [q for _, q in resumed.calls] == ["offline", "empty", "snow"]
    again = Observations()
    await Researcher().step(
        plan(terms=["offline", "rain", "empty", "snow"]), context(tmp_path, again)
    )
    assert [q for _, q in again.calls] == ["offline", "empty"]


async def test_project_overlay_and_partial_composite_are_not_complete_queries(tmp_path):
    class Unavailable(Observations):
        async def search(self, query, **kwargs):
            raise TimeoutError()

    for overlay in (Unavailable(), Observations(name="ProjectCorpus")):
        root = tmp_path / overlay.name
        await interrupt(root, backend=MultiBackendSearch([Observations(stop="snow"), overlay]))
        fresh = Observations()
        await Researcher().step(plan(), context(root, MultiBackendSearch([fresh, overlay])))
        assert [q for _, q in fresh.calls] == ["rain", "snow"]


async def test_lease_loss_during_snapshot_restore_stops_before_remaining_queries(tmp_path):
    await interrupt(tmp_path)
    fresh = Observations()
    ctx = context(tmp_path, fresh)

    async def lost(sources):
        raise LeaseLostError("lease reassigned")

    ctx.search_tool.set_sink(lost)
    with pytest.raises(LeaseLostError):
        await Researcher().step(plan(), ctx)
    assert not fresh.calls


async def test_corrupted_query_stops_before_paid_work(tmp_path):
    await interrupt(tmp_path)
    fresh = Observations()
    ctx = context(tmp_path, fresh)
    path = next(ctx.artifact_store.framework_root.glob("research-queries/*.json"))
    saved = json.loads(path.read_text(encoding="utf-8"))
    saved["digest"] = "0" * 64
    path.write_text(json.dumps(saved), encoding="utf-8")
    with pytest.raises(ResearchProgressError):
        await Researcher().step(plan(), ctx)
    assert not fresh.calls


async def test_failed_progress_write_stops_before_second_query(tmp_path, monkeypatch):
    backend = Observations()
    ctx = context(tmp_path, backend)

    def full(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(ctx.artifact_store, "write_control_json", full)
    with pytest.raises(ResearchProgressError):
        await Researcher().step(plan(), ctx)
    assert backend.calls == [(QUESTION, "rain")]


async def test_control_quota_stops_before_another_request(tmp_path):
    backend = Observations()
    ctx = context(tmp_path, backend)
    ctx.artifact_store = ArtifactStore(tmp_path, max_total_bytes=32)
    with pytest.raises(ResearchProgressError, match="检索进度保存失败"):
        await Researcher().step(plan(), ctx)
    assert backend.calls == [(QUESTION, "rain")]
    assert not list(ctx.artifact_store.framework_root.glob("research-queries/*.json"))


async def test_restored_source_still_requires_admission(tmp_path):
    class UpdatedPolicy(SourcePolicy):
        def evaluate(self, source):
            if source.url.endswith("/rain"):
                return SourcePolicyDecision(source_url=source.url, verdict="quarantine")
            return super().evaluate(source)

    await interrupt(tmp_path)
    fresh = Observations()
    result = await Researcher(source_policy=UpdatedPolicy()).step(plan(), context(tmp_path, fresh))
    assert fresh.calls == [(QUESTION, "snow")]
    audit = result.results[0].extraction_audit
    assert [s.url for s in audit.sources] == ["https://water.example.org/snow"]
    assert [s.search_query for s in audit.source_selections] == ["rain", "snow"]


async def test_old_complete_question_is_still_read_without_binding(tmp_path):
    fresh = Observations()
    ctx = context(tmp_path, fresh)
    bb = plan()
    legacy = ResearchProgress(
        ctx.artifact_store,
        {
            "run_id": ctx.run_id,
            "role": "researcher",
            "system": Researcher().system,
            "global_rules": None,
            "pending": [q.model_dump(mode="json") for q in bb.plan.sub_questions],
            "previous_results": [],
            "reflection_round": 0,
            "corroboration": ctx.settings.require_corroboration,
        },
    )
    original = ResearchResult(
        sub_question=QUESTION, extraction_audit=ExtractionAudit(question=QUESTION)
    )
    assert legacy.save(legacy.key(QUESTION, None), original)
    assert (await Researcher().step(bb, ctx)).results == [original]
    assert not fresh.calls


async def test_new_completed_project_progress_isolated_by_owner_project_and_index(tmp_path):
    async def run(owner, project, *, overlay=True):
        fresh = Observations()
        bb = plan()
        bb.scratch.update(project_owner_id=owner, project_id=project)
        backend = (
            MultiBackendSearch([Observations(name="ProjectCorpus"), fresh]) if overlay else fresh
        )
        await Researcher().step(bb, context(tmp_path, backend))
        return [q for _, q in fresh.calls]

    assert await run("analyst", "hill") == ["rain", "snow"]
    assert await run("analyst", "hill") == []
    assert await run("analyst", "lake") == ["rain", "snow"]
    assert await run("manager", "hill") == ["rain", "snow"]
    assert await run("analyst", "hill", overlay=False) == ["rain", "snow"]


async def test_nested_partial_backend_does_not_invalidate_sibling_question(tmp_path):
    class Partial(Observations):
        async def search(self, query, **kwargs):
            if reading_question(query) == QUESTION and query == "rain":
                raise TimeoutError()
            return await super().search(query, **kwargs)

    async def run():
        bb = plan()
        bb.plan.sub_questions.append(
            SubQuestion(question="Other basin", search_queries=["rain", "snow"])
        )
        fresh = Observations()
        search = MultiBackendSearch([MultiBackendSearch([Partial(), Observations()]), fresh])
        result = await Researcher().step(bb, context(tmp_path, search, max_concurrency=2))
        assert len(result.results) == 2
        return fresh.calls

    assert sorted(await run()) == sorted(
        [(QUESTION, "rain"), (QUESTION, "snow"), ("Other basin", "rain"), ("Other basin", "snow")]
    )
    assert await run() == [(QUESTION, "rain")]
