"""Bounded observations of the current blackboard for method handoffs.

The caller owns step identity and commits the observation with the candidate.
These observations do not grant publication, attest authorship or rebind a
stored review to a new version of the report.
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from ..agents.base import Blackboard
from ..models import ResearchResult
from .support import digest, evidence_id

_REPORT_ROLES = frozenset(
    {
        "research_writer",
        "survey_writer",
        "paper_reader",
        "peer_reviewer",
        "slide_writer",
        "mindmap_writer",
        "data_analyst",
        "synthesizer",
    }
)
_SAMPLE_SIZE = 6


def _record(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _size(value: Any) -> int:
    return len(value) if isinstance(value, list) else 0


def _comparison(results: list[ResearchResult]) -> dict[str, Any]:
    """Describe declared measurements, including unsupported ones, without ranking.

    Blank fields are unknown in the extracted data. Some may be inapplicable
    (e.g. units for dimensionless quantities). Retain the existing verifier's
    numeric status separately from the still unchecked experimental context.
    """
    missing: Counter[str] = Counter()
    statuses: Counter[str] = Counter()
    sample: list[dict[str, Any]] = []
    for result in results:
        for finding in result.findings:
            quantity = finding.quantity
            if quantity is None or quantity.value is None:
                continue
            conditions = finding.conditions
            fields = {
                "metric": quantity.metric,
                "unit": quantity.unit,
                "dataset": conditions.dataset if conditions else "",
                "split": conditions.split if conditions else "",
                "protocol": conditions.protocol if conditions else "",
                "train_data": conditions.train_data if conditions else "",
            }
            absent = [key for key, value in fields.items() if not value.strip()]
            missing.update(absent)
            status = finding.verification.quantity_status
            statuses[status] += 1
            if len(sample) < _SAMPLE_SIZE:
                sample.append(
                    {
                        "evidence_id": evidence_id(finding),
                        "finding_sha256": digest(finding.model_dump(mode="json")),
                        "quantity_status": status,
                        "unrecorded": absent,
                    }
                )
    return {
        "measurements": statuses.total(),
        "quantity_status_counts": dict(statuses),
        "unrecorded_counts": dict(missing),
        "sample": sample,
        "omitted": statuses.total() - len(sample),
    }


def comparison_handoff(results: list[ResearchResult]) -> str:
    """Use current structured fields only. Never repeat raw sources in instructions."""
    summary = _comparison(results)
    missing = summary["unrecorded_counts"]
    if not missing:
        return ""
    fields = "、".join(f"{name}（{count} 条）" for name, count in sorted(missing.items()))
    return (
        f"\n\n比较自检：现有抽取记录中未填写的字段有 {fields}。"
        "仅用于定位需复核的条件，不写入正文，不代表论文未报告或结果不可比。"
        "依据当前可用的已核验证据限定比较范围。"
    )


def _report_artifact(bb: Blackboard, role: str, gaps: list[str]) -> dict[str, Any] | None:
    if not bb.report or not bb.report.markdown.strip():
        gaps.append("no_report_body")
        return None
    artifact: dict[str, Any] = {
        "kind": "report",
        "sha256": digest(bb.report.model_dump(mode="json")),
        "citations": len(bb.report.citations),
    }
    extras = _record(_record(bb.scratch.get("workbench")).get("extras"))
    if role == "mindmap_writer":
        review = _record(extras.get("node_review"))
    else:
        review = _record(bb.scratch.get("prose_review") or extras.get("prose_review"))
    if not review:
        gaps.append("no_stored_review")
    else:
        artifact["stored_review"] = {
            "decisions": _size(review.get("decisions")),
            "issues": _size(review.get("issues")),
            "deferred": _size(review.get("deferred_units")),
            "unverified": _size(review.get("unverified_issues")),
        }
        if review.get("issues") or review.get("deferred_units") or review.get("unverified_issues"):
            gaps.append("stored_review_open_items")
    if _record(bb.scratch.get("_report_validation")).get("fallback"):
        gaps.append("validation_fallback_recorded")
    if role in {"slide_writer", "mindmap_writer"}:
        key, items = ("deck", "slides") if role == "slide_writer" else ("mindmap", "branches")
        structured = _record(extras.get(key))
        artifact[items] = _size(structured.get(items))
        if artifact[items]:
            artifact["structured_sha256"] = digest(structured)
        else:
            gaps.append("no_structured_items")
    elif role == "data_analyst":
        ledger = _record(bb.scratch.get("analysis"))
        if ledger:
            artifact["ledger_sha256"] = digest(ledger)
        else:
            gaps.append("no_statistics_ledger")
        bindings = _record(review.get("statistics_bindings"))
        if bindings:
            artifact["stored_statistics_claims"] = _size(bindings.get("claims"))
            if bindings.get("issues"):
                gaps.append("stored_statistics_issues")
        else:
            gaps.append("no_statistics_bindings")
    return artifact


def review_method_output(bb: Blackboard, role: str, resources: list[str]) -> dict[str, Any]:
    """Describe available structures without copying user text or judging semantics."""
    gaps: list[str] = []
    unchecked = ["method_application", "scientific_correctness"]
    artifact: dict[str, Any] | None = None
    if role == "planner":
        if bb.plan is None:
            gaps.append("no_plan")
        else:
            questions = bb.plan.sub_questions
            artifact = {
                "kind": "plan",
                "sha256": digest(bb.plan.model_dump(mode="json")),
                "questions": len(questions),
                "with_search_queries": sum(bool(q.search_queries) for q in questions),
            }
            if not questions:
                gaps.append("no_sub_questions")
    elif role == "reflector":
        if bb.reflections:
            item = bb.reflections[-1]
            artifact = {
                "kind": "reflection",
                "sha256": digest(item.model_dump(mode="json")),
                "new_questions": len(item.new_sub_questions),
            }
        else:
            gaps.append("no_reflection")
    elif role == "researcher":
        findings = [f for result in bb.results for f in result.findings]
        artifact = {
            "kind": "results",
            "sha256": digest([result.material_data() for result in bb.results]),
            "results": len(bb.results),
            "without_findings": sum(not r.findings for r in bb.results),
            "findings": len(findings),
            "quote_verified": sum(f.verification.status == "verified" for f in findings),
        }
        if not findings:
            gaps.append("no_findings")
        elif artifact["without_findings"]:
            gaps.append("results_without_findings")
        unchecked.append("report_eligibility")
    elif role in _REPORT_ROLES:
        artifact = _report_artifact(bb, role, gaps)
        unchecked.extend(["review_binding", "rendered_files"])
    else:
        unchecked.append("role_output")
    summary: dict[str, Any] = {
        "scope": "structural_observation",
        "artifact": artifact,
        "gaps": gaps,
        "unchecked": unchecked,
    }
    if "comparison" in resources and role != "planner":
        summary["comparison"] = _comparison(bb.results)
        unchecked.extend(["condition_support", "comparability"])
    if "derivation" in resources:
        unchecked.append("derivation_validity")
    if "ablation" in resources:
        unchecked.append("ablation_controls")
    return summary
