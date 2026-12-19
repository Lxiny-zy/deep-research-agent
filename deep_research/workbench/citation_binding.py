"""Attach per-occurrence evidence selections only from a bound final review."""

from __future__ import annotations

import re
from typing import Any

from ..bibliography import Bibliography, CitationOccurrence, citation_runs, project_citations
from .issue_tiers import REVISABLE_PROSE_CODES
from .prose_review import ProseReviewer, body_text
from .support import digest


def bind_review(
    catalog: Bibliography, reviewer: ProseReviewer | None, markdown: str, record: Any,
    *, trusted_display_suffix: str | None = None,
) -> bool:
    catalog.occurrences = []
    catalog.binding_status = "unavailable"
    catalog.body = project_citations(catalog.source_body, catalog)
    if reviewer is None or record is None:
        return False
    bound, findings = reviewer.check_findings(markdown, record)
    status = record.get("status") if isinstance(record, dict) else None
    # 可修订问题（含 peer_review、missing_translation 这类不落在某一段的问题）只让所在段落
    # 不绑定句级依据，不让整篇作废；硬门代码与「pass 却带问题」的记录仍拒绝整篇绑定。
    if (
        not bound
        or status not in {"pass", "fail"}
        or (status == "pass" and findings)
        or any(item.get("code") not in REVISABLE_PROSE_CODES for item in findings)
    ):
        catalog.binding_status = "invalid"
        return False
    problem_units = {item["unit"] for item in findings if isinstance(item.get("unit"), str)}
    checked_body = body_text(markdown)
    displayed_body = body_text(catalog.source_body)
    if displayed_body != checked_body:
        if (
            not trusted_display_suffix
            or displayed_body != checked_body + trusted_display_suffix
            or list(citation_runs(trusted_display_suffix))
        ):
            catalog.binding_status = "invalid"
            return False
    checked_runs = list(citation_runs(checked_body))
    display_runs = list(citation_runs(catalog.source_body))
    if [re.findall(r"\d+", run[0]) for run in checked_runs] != [
        re.findall(r"\d+", run[0]) for run in display_runs
    ]:
        catalog.binding_status = "invalid"
        return False
    offsets = [0]
    for line in checked_body.splitlines(keepends=True):
        offsets.append(offsets[-1] + len(line))
    _, positions = reviewer.units(markdown)
    regions = [(offsets[p["start_line"] - 1], offsets[p["end_line"]], p["id"]) for p in positions]
    decisions = {item["unit_id"]: item for item in record["decisions"]}
    evidence = {item["id"]: item for item in reviewer.evidence if item["citation"] > 0}
    documents = {item.index: item.document for item in catalog.locations}
    for ordinal, run in enumerate(checked_runs):
        units = [uid for start, end, uid in regions if start <= run.start() and run.end() <= end]
        uid = units[0] if len(units) == 1 else ""
        decision = decisions.get(uid)
        groups: dict[int, list[int]] = {}
        for location in map(int, re.findall(r"\d+", run[0])):
            if location not in documents:
                catalog.binding_status = "invalid"
                catalog.occurrences = []
                return False
            group = groups.setdefault(documents[location], [])
            if location not in group:
                group.append(location)
        unit_verified = bool(decision) and uid not in problem_units
        for document, locations in groups.items():
            selected = []
            scope = "source_location"
            review_note = ""
            if unit_verified and decision and decision["verdict"] == "supported":
                selected = list(
                    dict.fromkeys(
                        eid
                        for eid in decision["evidence_ids"]
                        if eid in evidence and evidence[eid]["citation"] in locations
                    )
                )
                scope = "reviewed_unit" if selected else "unused_location"
            fulltext = decision.get("fulltext_review") if unit_verified and decision else None
            if isinstance(fulltext, dict) and fulltext.get("status") in {
                "absence_confirmed",
                "critique_supported",
            }:
                targets = set((fulltext.get("target") or {}).get("document_ids", []))
                if any(
                    reviewer.reviewer.fulltext_corpus.citations.get(location) in targets
                    for location in locations
                ):
                    scope = "fulltext_review"
                    review_note = "全文核查：" + str(fulltext["reason"])
                    passages = list(
                        dict.fromkeys(
                            f"{row['source']} {row['locator']}「{row['quote']}」"
                            for row in fulltext.get("scanned", [])
                            if row["verdict"] == "supports"
                        )
                    )
                    if passages:
                        review_note += "；" + "；".join(passages)
            formula_review = decision.get("formula_review") if unit_verified and decision else None
            if isinstance(formula_review, dict) and formula_review.get("status") == "pass":
                passages = list(
                    dict.fromkeys(
                        str(evidence[row["source_id"]]["source"])
                        + "「"
                        + row["source_quote"]
                        + "」"
                        + (
                            "（条件等价："
                            + row["condition_quote"]
                            + "；"
                            + row["equivalence_explanation"]
                            + "）"
                            if row.get("relation") == "conditional"
                            else ""
                        )
                        for row in formula_review["decisions"]
                        if row["verdict"] == "matched" and row["source_id"] in selected
                    )
                )
                if passages:
                    review_note += (
                        ("；" if review_note else "") + "公式核查原文：" + "；".join(passages)
                    )
            catalog.occurrences.append(
                CitationOccurrence(
                    id=digest(
                        [
                            record["input_hash"],
                            uid,
                            ordinal,
                            document,
                            locations,
                            scope,
                            selected,
                            review_note,
                        ]
                    )[:24],
                    run=ordinal,
                    document=document,
                    locations=locations,
                    unit_id=uid,
                    scope=scope,
                    evidence_ids=selected,
                    review_note=review_note,
                )
            )
    if problem_units and not any(
        item.scope in {"reviewed_unit", "fulltext_review", "unused_location"}
        for item in catalog.occurrences
    ):
        catalog.occurrences = []
        catalog.binding_status = "invalid"
        catalog.body = project_citations(catalog.source_body, catalog)
        return False
    catalog.binding_status = "bound"
    catalog.body = project_citations(catalog.source_body, catalog)
    return True
