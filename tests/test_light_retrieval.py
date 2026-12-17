"""Offline light-tier retrieval with real provider adapters and measured model inputs."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from collections import Counter

import httpx
import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.researcher import Researcher
from deep_research.artifacts import ArtifactStore
from deep_research.config import Settings
from deep_research.guardrails import report_eligible
from deep_research.models import ExtractedFindingList, ResearchPlan, SubQuestion
from deep_research.observability import Tracer
from deep_research.prompting import structured_system_prompt
from deep_research.source_relevance import SourceRelevanceDecisions
from deep_research.tools.arxiv_search import ArxivSearch
from deep_research.tools.composite import MultiBackendSearch
from deep_research.tools.openalex import OpenAlexSearch
from tests.fakes import FakeLLM

QUESTION = "Compare salt marsh retention methods and results."
TERMS = ("uptake", "retention", "runoff")


class Reader(FakeLLM):
    def __init__(self):
        super().__init__()
        self.screened = []
        self.calls = Counter()
        self.chars = Counter()
        self.unreliable = False

    async def parse(self, system, user, schema, **kwargs):
        name = schema.__name__
        self.calls[name] += 1
        self.chars[name] += len(structured_system_prompt(system, schema)) + len(user)
        if schema is SourceRelevanceDecisions:
            records = json.loads(user)["sources"]
            self.screened.append(records)
            if self.unreliable:
                return schema(decisions=[])
            return schema(
                decisions=[
                    {
                        "source_id": record["id"],
                        "verdict": "uncertain" if not record["abstract"] else "relevant",
                        "reason": "Salt marsh observations.",
                    }
                    for record in records
                ]
            )
        if schema is ExtractedFindingList:
            return schema(
                findings=[
                    {"source_url": url, "statement": quote, "evidence_quote": quote}
                    for url, quote in re.findall(r"URL: ([^\n]+)\n内容: ([^\n]+)", user)
                ]
            )
        return await super().parse(system, user, schema)


class Papers:
    def __init__(self, *, repeat=False, missing=(), unavailable=()):
        self.repeat, self.missing, self.unavailable = repeat, missing, unavailable
        self.requests = []
        self.downloads = []
        self.stop = None
        self.revision = ""

    def response(self, request):
        arxiv = request.url.host == "export.arxiv.org"
        backend = "arxiv" if arxiv else "openalex"
        params = request.url.params
        lookup = "id_list" in params
        term = (
            "lookup"
            if lookup
            else params["search_query"].removeprefix("all:")
            if arxiv
            else params["search"]
        )
        self.requests.append(
            (backend, term, int(params.get("max_results") or params.get("per-page") or 1))
        )
        if term == self.stop:
            raise asyncio.CancelledError()
        entries = []
        for rank in range(4):
            number = (0 if self.repeat or term == "lookup" else 10 * TERMS.index(term)) + rank
            title = f"{backend} marsh station {number}"
            abstract = f"Station {number} studied estuarine retention."
            if rank in self.missing:
                abstract = ""
            if rank == 1:
                abstract += self.revision
            if arxiv:
                entries.append(
                    f"<entry><id>https://arxiv.org/abs/2501.{number:05d}</id>"
                    f"<title>{title}</title><summary>{abstract}</summary></entry>"
                )
            else:
                entries.append(
                    {
                        "id": f"https://openalex.org/W{number}",
                        "display_name": title,
                        "abstract_inverted_index": {abstract: [0]} if abstract else {},
                        "best_oa_location": {"pdf_url": f"https://papers.org/{number}.pdf"},
                    }
                )
        if arxiv:
            feed = '<feed xmlns="http://www.w3.org/2005/Atom">' + "".join(entries) + "</feed>"
            return httpx.Response(200, text=feed)
        return httpx.Response(200, json={"results": entries})

    async def sections(self, source, question, *, max_chars, required):
        self.downloads.append((source.title, question))
        if int(source.title.split()[-1]) % 10 in self.unavailable:
            return [source]
        return [
            source.model_copy(
                update={
                    "url": source.url + f"?dr_section={kind}",
                    "content": f"{source.title} reported marsh {kind}.\n"
                    + "Salt marsh observations. " * 200
                    + f"END-{kind}",
                    "scholarly": source.scholarly.model_copy(update={"section": kind}),
                }
            )
            for kind in ("method", "results")
        ]

    async def aclose(self):
        pass

    async def search_tool(self):
        tools = [
            ArxivSearch(eprint_fetcher=self, request_gap=0),
            OpenAlexSearch(pdf_fetcher=self),
        ]
        for tool in tools:
            await tool._client.aclose()
            tool._client = httpx.AsyncClient(transport=httpx.MockTransport(self.response))
        return MultiBackendSearch(tools)


async def study(
    papers,
    reader,
    *,
    tier="light",
    terms=TERMS,
    root=None,
    question=QUESTION,
    scratch=None,
):
    tool = await papers.search_tool()
    settings = Settings(research_tier=tier, results_per_search=4, intent_source_screening=False)
    try:
        if root is None:
            return await Researcher(reader, tool, Tracer(), settings).run(
                question, search_queries=list(terms)
            )
        board = Blackboard(
            query="Marsh survey",
            scratch=scratch or {},
            plan=ResearchPlan(
                interpretation="ecology",
                sub_questions=[SubQuestion(question=question, search_queries=list(terms))],
            ),
        )
        context = RunContext(
            llm=reader,
            search_tool=tool,
            tracer=Tracer(),
            settings=settings,
            artifact_store=ArtifactStore(root),
            run_id="wetlands",
        )
        return (await Researcher().step(board, context)).results[0]
    finally:
        await tool.aclose()


async def test_light_preserves_each_query_backend_and_all_admitted_works():
    samples = {}
    for tier in ("standard", "light"):
        papers, reader = Papers(), Reader()
        result = await study(papers, reader, tier=tier)
        audit = result.extraction_audit
        samples[tier] = (papers, reader)
        assert len(audit.source_selections) == len({s.title for s in audit.sources}) == 24
        assert len(result.findings) == len(audit.sources)
        assert all(report_eligible(f) for f in result.findings)
        assert all(question == QUESTION for _, question in papers.downloads)
        assert all(
            s.content.endswith("END-" + s.scholarly.section)
            for s in audit.sources
            if s.scholarly.section
        )
        assert all(
            hashlib.sha256(s.source.content.encode()).hexdigest() == s.source.content_hash
            for s in audit.source_selections
        )
        print(
            json.dumps(
                {
                    "tier": tier,
                    "requests": len(papers.requests),
                    "downloads": len(papers.downloads),
                    "articles": len({s.title for s in audit.sources}),
                    "admitted": len(audit.sources),
                    "calls": reader.calls,
                    "prompt_chars": reader.chars,
                }
            )
        )
    reference, baseline = samples["standard"]
    light, reduced = samples["light"]
    assert (
        sorted(light.requests)
        == sorted(reference.requests)
        == sorted((backend, query, 4) for backend in ("arxiv", "openalex") for query in TERMS)
    )
    assert len(reference.downloads) == 18
    assert {title for title, _ in light.downloads} == {
        f"{backend} marsh station {rank}"
        for backend in ("arxiv", "openalex")
        for rank in (0, 10, 20)
    }
    assert sum(reduced.chars.values()) < sum(baseline.chars.values())
    assert sum(reduced.calls.values()) < sum(baseline.calls.values())


async def test_light_deduplicates_stable_papers_across_search_queries():
    papers, reader = Papers(repeat=True), Reader()
    result = await study(papers, reader)
    # Six distinct works per backend survive; each is read once even though
    # it appeared under several search terms.
    assert len(result.extraction_audit.source_selections) == 24
    assert len(result.extraction_audit.sources) == 10
    assert len(result.findings) == 10
    # Each work is read at most once; the shared reading budget concentrates
    # on the first query's leading candidates and never re-downloads them.
    assert len(papers.downloads) == len(set(papers.downloads)) <= 6
    assert sum(size for name, size in reader.chars.items() if name == "ExtractedFindingList") > 0


async def test_light_keeps_single_query_depth_and_falls_back_to_available_fulltext():
    single = Papers()
    await study(single, Reader(), terms=("uptake", " uptake "))
    assert len(single.downloads) == 6
    papers = Papers(missing={2}, unavailable={0})
    result = await study(papers, Reader())
    audit = result.extraction_audit
    assert len(audit.source_selections) == 24
    assert all(s.content for s in audit.sources)
    assert all(
        any(s.title.endswith(f" {number}") and s.scholarly.section for s in audit.sources)
        for number in (1, 2, 11, 12, 21, 22)
    )


async def test_repeated_metadata_reuses_only_successful_decisions_for_the_same_question():
    reader = Reader()
    first = await study(Papers(repeat=True), reader)
    assert len(first.extraction_audit.source_selections) == 24
    assert len(reader.screened) == 2
    second = await study(Papers(repeat=True), reader, question="Which marshes are tidal?")
    assert len(reader.screened) == 4
    assert all(s.question == second.sub_question for s in second.extraction_audit.source_selections)
    reader.unreliable = True
    fallback = await study(Papers(repeat=True), reader)
    assert len(reader.screened) == 10
    assert all(s.verdict == "uncertain" for s in fallback.extraction_audit.source_selections)


@pytest.mark.parametrize("tier", ["standard", "light"])
async def test_resume_reuses_bound_inputs_only_and_preserves_new_versions(tmp_path, tier):
    first = Papers(repeat=True)
    first.stop = TERMS[1]
    with pytest.raises(asyncio.CancelledError):
        await study(first, Reader(), root=tmp_path)
    second, reader = Papers(repeat=True), Reader()
    second.revision = " New data."
    restored = await study(second, reader, tier=tier, root=tmp_path)
    assert len(restored.extraction_audit.source_selections) == 24
    if tier == "light":
        assert {term for _, term, _ in second.requests} == set(TERMS[1:])
        assert sorted(map(len, reader.screened)) == [1, 1]
        assert all("New data." in records[0]["abstract"] for records in reader.screened)
    else:
        assert {term for _, term, _ in second.requests} == set(TERMS)
    third = Papers()
    assert await study(third, Reader(), tier=tier, root=tmp_path) == restored
    assert not third.requests


async def test_old_multikey_query_checkpoint_is_reused_when_light_tier_is_added(
    tmp_path, monkeypatch
):
    from deep_research.reproducibility import RUN_MANIFEST_CHECKPOINT_KEY
    from deep_research.research_progress import ResearchProgress

    # The first stage must write an old-format (pre reading tier) snapshot:
    # current code would otherwise bind it to the standard-tier key.
    current_key = ResearchProgress.retrieval_key

    def old_key(self, parent, request, backend, settings, *, legacy=False):
        return current_key(self, parent, request, backend, settings, legacy=True)

    monkeypatch.setattr(ResearchProgress, "retrieval_key", old_key)
    legacy = Papers()
    legacy.stop = TERMS[1]
    tool = await legacy.search_tool()
    store = ArtifactStore(tmp_path)
    settings = Settings(results_per_search=4, intent_source_screening=False)
    legacy_context = RunContext(
        llm=Reader(),
        search_tool=tool,
        tracer=Tracer(),
        settings=settings,
        artifact_store=store,
        run_id="wetlands",
    )
    bb = Blackboard(
        query="Marsh survey",
        plan=ResearchPlan(
            interpretation="ecology",
            sub_questions=[SubQuestion(question=QUESTION, search_queries=list(TERMS))],
        ),
        scratch={RUN_MANIFEST_CHECKPOINT_KEY: {"catalog_snapshot_hash": "fixed-catalog"}},
    )
    try:
        with pytest.raises(asyncio.CancelledError):
            await Researcher().step(bb, legacy_context)
    finally:
        await tool.aclose()
    monkeypatch.setattr(ResearchProgress, "retrieval_key", current_key)
    reader, resumed = Reader(), Papers()
    result = await study(
        resumed,
        reader,
        root=tmp_path,
        scratch={RUN_MANIFEST_CHECKPOINT_KEY: {"catalog_snapshot_hash": "fixed-catalog"}},
    )
    assert len(result.extraction_audit.source_selections) == 24
    # The old snapshot is the whole first query: restore it and search only
    # the remaining questions instead of replaying paid searches.
    assert "uptake" not in {term for _, term, _ in resumed.requests}
    assert {term for _, term, _ in resumed.requests} == set(TERMS[1:])


async def test_explicit_paper_lookup_keeps_full_text_outside_open_tier():
    from deep_research.source_relevance import SourceSelector, source_selection_scope

    papers, reader = Papers(), Reader()
    tool = await papers.search_tool()
    try:
        selector = SourceSelector(reader, QUESTION, Tracer(), light_queries=())
        with source_selection_scope(selector):
            result = await tool._backends[0].lookup("2501.00000")
    finally:
        await tool.aclose()
    assert papers.downloads == [("arxiv marsh station 0", "")]
    assert len(result) == 2 and all(source.scholarly.section for source in result)
