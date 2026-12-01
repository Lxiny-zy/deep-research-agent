"""Separate retrieval terms, source coverage and published views from actions that create work."""

from dataclasses import replace
from unittest.mock import AsyncMock

import pytest

from deep_research import api
from deep_research.access import ApiCredential, Principal
from deep_research.library.ingestion import prepare_source
from deep_research.library.search import ProjectCorpusSearch, _terms
from deep_research.models import Report, ScholarlyMetadata, Source
from deep_research.tools.oa_pdf_fulltext import (
    OaPdfFetcher,
    OaPdfLimits,
    parse_oa_pdf,
    select_pdf_sections,
)
from deep_research.workbench.delivery_store import build_or_load
from tests.test_delivery_persistence import bundle
from tests.test_paper_reader import ALICE, BOB, _headers
from tests.test_paper_reader import reader_client as reader_client
from tests.test_pdf_page_truncation import _long_pdf
from tests.test_research_library import library_repo as library_repo


@pytest.mark.asyncio
async def test_query_and_corpus_share_boundary_rules(library_repo):
    project = await library_repo.create_project("alice", "Methods")
    corpus = (await library_repo.list_corpora(project.id))[0]
    for label, text in [
        ("A", "We verified stability."),
        ("B", "We verified stability before collection."),
    ]:
        src = await prepare_source(kind="text", title=label, text=text)
        await library_repo.add_source(
            project_id=project.id,
            corpus_id=corpus.id,
            title=label,
            kind=src.kind,
            status="included",
            origin_url="",
            mime_type=src.mime_type,
            content_hash=src.content_hash,
            char_count=src.char_count,
            metadata=src.metadata,
            chunks=src.chunks,
        )
    search = ProjectCorpusSearch(library_repo, project.id, "alice")
    expected = [s.title for s in await search.search("stability")]
    for q in ("stability", "Stability.", "stability..."):
        actual = [s.title for s in await search.search(q)]
        assert actual == expected and set(actual) == {"A", "B"}
    assert _terms("C++17 Na+ IL-6 3.14e-5.") == ["c++17", "na+", "il-6", "3.14e-5"]
    assert _terms("U.S. 3.14. C++. IL-6 高温。") == ["u.s", "3.14", "c++", "il-6", "高温"]


@pytest.mark.asyncio
@pytest.mark.parametrize("count", [3, 5])
async def test_oa_output_describes_coverage_without_editing_quotes(monkeypatch, count):
    limits = OaPdfLimits(max_pages=3)
    raw = _long_pdf(count)
    doc = parse_oa_pdf(raw, limits)
    fetcher = OaPdfFetcher(limits=limits)
    monkeypatch.setattr(fetcher, "fetch", AsyncMock(return_value=raw))
    try:
        parts = await fetcher.sections(
            Source(
                title="Results",
                url="https://example.org/observations",
                content="Index",
                scholarly=ScholarlyMetadata(oa_pdf_url="https://example.org/paper.pdf"),
            ),
            "Page",
            required=True,
        )
    finally:
        await fetcher.aclose()
    assert [s.content for s in parts] == [
        s.render() for s in select_pdf_sections(doc, "Page", required={"other"})
    ]
    assert all("PDF 第 1–3 页" in s.locator and s.section_title for s in parts)
    assert all(
        ("仅解析前 3 页" in s.title and "共 5 页" in s.locator) == (count > 3) for s in parts
    )


@pytest.mark.asyncio
async def test_read_published_only_never_calls_renderer(reader_client, monkeypatch):
    from deep_research import render_service
    from deep_research.workbench import completion

    client, repo, settings = reader_client
    key = "synthetic-read-only-role"
    monkeypatch.setattr(
        api.app.state,
        "settings",
        replace(
            settings,
            api_credentials=(
                *settings.api_credentials,
                ApiCredential(Principal("alice", "reader"), key),
            ),
        ),
    )
    rid, _ = await repo.create_run_once("Private result", request_hash="", owner_id="alice")
    await repo.save_report(rid, Report(query="result", markdown="Frozen report.", citations=[]))
    await repo.set_status(rid, "done")

    def forbidden(*args, **kwargs):
        raise AssertionError("Read must not render or update run state")

    monkeypatch.setattr(render_service, "service_for", forbidden)
    monkeypatch.setattr(completion, "synchronize_completion", forbidden)
    path = f"/api/runs/{rid}/deliverables"
    for who, suffix in [(ALICE, "?published_only=true"), (key, ""), (key, "?published_only=true")]:
        res = await client.get(path + suffix, headers=_headers(who))
        assert res.status_code == 404 and res.json()["detail"]["code"] == "delivery_unpublished"
    saved = build_or_load(await repo.get_run(rid), settings.artifact_root, None, bundle)
    for who in (ALICE, key):
        res = await client.get(path + "?published_only=true", headers=_headers(who))
        assert res.status_code == 200 and res.json()["content_version"] == saved.content_version
        assert res.json()["can_retry"] == (who == ALICE)
    assert (
        await client.get(path + "?published_only=true", headers=_headers(BOB))
    ).status_code == 404
    assert (
        await client.post(
            f"/api/runs/{rid}/render-operations",
            headers=_headers(key),
            json={"kind": "bundle", "request_id": "do-not-create"},
        )
    ).status_code == 403
