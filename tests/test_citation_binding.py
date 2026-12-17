from __future__ import annotations

import json
import re

from deep_research.bibliography import build_bibliography
from deep_research.models import ResearchResult
from deep_research.workbench.citation_binding import bind_review
from deep_research.workbench.prose_review import ProseReviewer
from deep_research.workbench.support import SupportDecisions, evidence_id, evidence_records
from tests.fakes import verified_finding


class Judge:
    calls = 0

    async def parse(self, system, user, schema, **kwargs):
        self.calls += 1
        data = json.loads(user)
        decisions = []
        for unit in data["units"]:
            key = "B" if "CLAIM-B" in unit["text"] else "A"
            selected = [e["id"] for e in data["evidence"] if e["statement"] == key]
            factual = "CLAIM-" in unit["text"]
            decisions.append(
                {
                    "unit_id": unit["id"],
                    "verdict": "supported" if factual else "non_factual",
                    "evidence_ids": selected if factual else [],
                    "reason": "controlled review fixture",
                }
            )
        return SupportDecisions(decisions=decisions)


def material(urls=None):
    urls = urls or ["https://example.org/paper"] * 3
    return [
        ResearchResult(
            sub_question="q",
            findings=[
                verified_finding(key, source_url=url, evidence_quote=f"original quote for {key}")
                for key, url in zip(["A", "B", "C"], urls, strict=True)
            ],
        )
    ]


async def test_same_location_in_different_paragraphs_keeps_distinct_selected_quotes():
    results = material()
    urls = ["https://example.org/paper"]
    text = "CLAIM-A [1].\n\nCLAIM-B [1].\n\n## 参考来源\n[1] Paper"
    judge = Judge()
    checker = ProseReviewer.research(judge, results, {urls[0]: 1}, 50000)
    record = await checker.review(text)
    before = judge.calls
    catalog = build_bibliography(text, urls, results[0].findings)
    assert bind_review(catalog, checker, text, record)
    assert judge.calls == before
    a, b = catalog.occurrences
    assert a.id != b.id and a.locations == b.locations == [1]
    assert a.scope == b.scope == "reviewed_unit"
    assert a.evidence_ids == [evidence_id(results[0].findings[0])]
    assert b.evidence_ids == [evidence_id(results[0].findings[1])]
    assert f"#cite-o-{a.id}" in catalog.body and f"#cite-o-{b.id}" in catalog.body


async def test_only_exact_trusted_record_suffix_can_follow_audited_body():
    from deep_research.workbench.presentation_notes import record_references

    results = material()
    url = results[0].findings[0].source_url
    original = "CLAIM-A [1]."
    checker = ProseReviewer.research(Judge(), results, {url: 1}, 50000)
    record = await checker.review(original)
    base = build_bibliography(original, [url], results[0].findings)
    assert bind_review(base, checker, original, record)
    suffix = "\n\n## 阅读记录\n\n" + record_references("记录来自[1]；数学范围 $x\\in[0,1]$。")
    assert "$x\\in[0,1]$" in suffix and "原记录来源位置 1" in suffix
    shown = build_bibliography(original + suffix, [url], results[0].findings)
    assert not bind_review(shown, checker, original, record)
    assert bind_review(shown, checker, original, record, trusted_display_suffix=suffix)
    assert shown.occurrences == base.occurrences
    assert "阅读记录" in shown.body
    changed = build_bibliography("Changed " + original + suffix, [url], results[0].findings)
    assert not bind_review(changed, checker, original, record, trusted_display_suffix=suffix)
    citation_suffix = "\n\nUnchecked new claim [1]."
    changed = build_bibliography(original + citation_suffix, [url], results[0].findings)
    assert not bind_review(
        changed, checker, original, record, trusted_display_suffix=citation_suffix
    )


async def test_table_rows_and_crlf_use_their_own_review_decisions():
    results = material()
    url = results[0].findings[0].source_url
    text = "| Item | Result |\r\n|---|---|\r\n| A | CLAIM-A [1] |\r\n| B | CLAIM-B [1] |"
    checker = ProseReviewer.research(Judge(), results, {url: 1}, 50000)
    catalog = build_bibliography(text, [url], results[0].findings)
    assert bind_review(catalog, checker, text, await checker.review(text))
    assert [c.evidence_ids for c in catalog.occurrences] == [
        [evidence_id(results[0].findings[0])],
        [evidence_id(results[0].findings[1])],
    ]


async def test_unselected_location_does_not_borrow_another_source_or_fall_back_to_all():
    urls = ["https://example.org/a", "https://example.org/b", "https://example.org/b"]
    results = material(urls)
    text = "CLAIM-A [1,2]."
    checker = ProseReviewer.research(Judge(), results, {urls[0]: 1, urls[1]: 2}, 50000)
    catalog = build_bibliography(text, urls[:2], results[0].findings)
    assert bind_review(catalog, checker, text, await checker.review(text))
    assert catalog.occurrences[0].scope == "reviewed_unit"
    assert catalog.occurrences[1].scope == "unused_location"
    assert catalog.occurrences[1].evidence_ids == []


async def test_stale_review_and_wrong_body_cannot_create_scoped_links():
    results = material()
    url = results[0].findings[0].source_url
    text = "CLAIM-A [1]."
    checker = ProseReviewer.research(Judge(), results, {url: 1}, 50000)
    record = await checker.review(text)
    catalog = build_bibliography("Changed [1].", [url], results[0].findings)
    assert not bind_review(catalog, checker, text, record)
    assert not catalog.occurrences and catalog.binding_status == "invalid"
    catalog = build_bibliography(text, [url], results[0].findings)
    stale = {**record, "input_hash": "old"}
    assert not bind_review(catalog, checker, text, stale)
    assert "#cite-1" in catalog.body and "#cite-o-" not in catalog.body
    assert not bind_review(catalog, checker, text, None)
    assert catalog.binding_status == "unavailable"
    changed = results[0].model_copy(deep=True)
    changed.findings[0].verification.source_content_hash = "new-snapshot"
    newer = ProseReviewer.research(Judge(), [changed], {url: 1}, 50000)
    assert not bind_review(catalog, newer, text, record)
    assert not catalog.occurrences


async def test_offline_html_filters_scoped_evidence_and_offers_explicit_source_browse():
    from deep_research.workbench.delivery.html import render_html

    results = material()
    url = results[0].findings[0].source_url
    text = "CLAIM-A [1].\n\nCLAIM-B [1]."
    checker = ProseReviewer.research(Judge(), results, {url: 1}, 50000)
    catalog = build_bibliography(text, [url], results[0].findings)
    bind_review(catalog, checker, text, await checker.review(text))
    html = render_html(
        catalog.body, title="t", bibliography=catalog, evidence=evidence_records(results, {url: 1})
    )
    first = re.search(
        rf'<aside class="citation-location" id="cite-o-{catalog.occurrences[0].id}">(.*?)</aside>',
        html,
        re.S,
    )[1]
    assert "original quote for A" in first
    assert "original quote for B" not in first and "original quote for C" not in first
    assert 'href="#cite-source-1"' in first
    broad = re.search(
        r'<aside class="citation-location" id="cite-source-1">(.*?)</aside>', html, re.S
    )[1]
    assert (
        "original quote for A" in broad
        and "original quote for B" in broad
        and "original quote for C" in broad
    )


def test_unadmitted_findings_have_no_support_id_in_report_wire_data():
    from deep_research.models import Report
    from deep_research.report.assemble import assemble_document

    results = material()
    results[0].findings[1].verification.semantic_status = "unsupported"
    url = results[0].findings[0].source_url
    document = assemble_document(
        Report(query="q", markdown="CLAIM-A [1].", citations=[url]), results
    )
    assert document.evidence[0].support_id == evidence_id(results[0].findings[0])
    assert not document.evidence[1].support_id


async def test_partial_flagged_review_binds_verified_units_and_keeps_flagged_unit_unbound():
    results = material(["https://example.org/a", "https://example.org/b", "https://example.org/c"])
    urls = ["https://example.org/a", "https://example.org/b"]
    text = "CLAIM-A [1].\n\nUNSUPPORTED-B [2]."
    checker = ProseReviewer.research(Judge(), results, {urls[0]: 1, urls[1]: 2}, 50000)
    record = await checker.review(text)
    # Mark second paragraph unsupported as in a single-paragraph flagged prose review
    record["status"] = "fail"
    record["decisions"][1]["verdict"] = "unsupported"
    record["decisions"][1]["evidence_ids"] = []
    record["decisions"][1]["reason"] = "second paragraph needs review"
    record["issues"] = ["第 3 行：second paragraph needs review"]
    catalog = build_bibliography(text, urls, results[0].findings)
    assert bind_review(catalog, checker, text, record)
    assert catalog.binding_status == "bound"
    assert len(catalog.occurrences) == 2
    assert catalog.occurrences[0].scope == "reviewed_unit"
    assert catalog.occurrences[0].evidence_ids == [evidence_id(results[0].findings[0])]
    assert catalog.occurrences[1].scope == "source_location"
    assert catalog.occurrences[1].evidence_ids == []


def test_oa_pdf_sections_and_sql_nul_sanitizer_preserve_frozen_source_fingerprints():
    from deep_research.models import ScholarlyMetadata, Source
    from deep_research.persistence.sql_repository import _strip_pg_nul
    from deep_research.tools.oa_pdf_fulltext import _sections_from_pages

    # Frozen deserialized Source keeps raw content so existing input_hash stays bound
    frozen = Source(url="https://arxiv.org/pdf/2311.12436", content="Frozen\x00Text")
    assert frozen.content == "Frozen\x00Text"
    # Newly parsed OA PDF pages strip NUL at ingestion before hash computation
    sections = _sections_from_pages(["1 Introduction\nClean\x00Line"])
    assert sections and "\x00" not in sections[0].text
    # SQL write boundary strips NUL for PostgreSQL VARCHAR/TEXT/JSON safety
    cleaned = _strip_pg_nul(
        {
            "title": "Paper\x00Title",
            "scholarly": ScholarlyMetadata(doi="10.1000/\x00abc").model_dump(mode="json"),
        }
    )
    assert cleaned["title"] == "PaperTitle"
    assert cleaned["scholarly"]["doi"] == "10.1000/abc"
