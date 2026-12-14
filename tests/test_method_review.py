"""Offline structural checks must never infer method success or leak source text."""

import json

import pytest

from deep_research.agents.base import Blackboard
from deep_research.models import (
    ExperimentConditions,
    Quantity,
    Report,
    ResearchPlan,
    ResearchResult,
    SubQuestion,
)
from deep_research.workbench.method_review import comparison_handoff, review_method_output
from deep_research.workbench.support import digest, evidence_id
from tests.fakes import verified_finding


def test_no_artifact_is_inferred_from_other_steps() -> None:
    bb = Blackboard(query="private")
    assert review_method_output(bb, "planner", ["planning"])["gaps"] == ["no_plan"]
    assert review_method_output(bb, "researcher", ["extraction"])["gaps"] == ["no_findings"]
    assert review_method_output(bb, "research_writer", ["synthesis"])["gaps"] == ["no_report_body"]
    bb.report = Report(query="private", markdown="Prior report")
    assert review_method_output(bb, "unknown", [])["artifact"] is None


def test_plan_identity_and_search_coverage_without_revealing_questions() -> None:
    plan = ResearchPlan(
        interpretation="private",
        sub_questions=[
            SubQuestion(question="private", search_queries=["private"]),
            SubQuestion(question="private"),
        ],
    )
    bb = Blackboard(query="private", plan=plan)
    observation = review_method_output(bb, "planner", ["planning", "comparison"])
    assert observation["artifact"] == {
        "kind": "plan",
        "sha256": digest(plan.model_dump(mode="json")),
        "questions": 2,
        "with_search_queries": 1,
    }
    assert "private" not in json.dumps(observation)
    assert "comparison" not in observation


def test_comparison_counts_all_records_but_bounds_examples_and_separates_conditions() -> None:
    item = verified_finding(statement="private", evidence_quote="private 5")
    item.quantity = Quantity(metric="private", value=5, unit="unit")
    item.verification.quantity_status = "verified"
    item.conditions = ExperimentConditions(
        dataset="private", split="test", protocol="blind", train_data="private"
    )
    other = item.model_copy(deep=True)
    other.conditions = None
    other.verification.quantity_status = "unsupported"
    bb = Blackboard(
        query="private",
        results=[
            ResearchResult(
                sub_question="private", findings=[item, *([other] * 10), verified_finding()]
            ),
            ResearchResult(sub_question="empty"),
        ],
    )
    before = bb.model_dump_json()
    summary = review_method_output(bb, "researcher", ["extraction", "comparison"])
    assert bb.model_dump_json() == before
    assert summary["artifact"]["findings"] == 12
    assert summary["gaps"] == ["results_without_findings"]
    group = summary["comparison"]
    assert group["measurements"] == 11
    assert group["quantity_status_counts"] == {"verified": 1, "unsupported": 10}
    assert group["unrecorded_counts"]["dataset"] == 10
    assert group["sample"][0]["unrecorded"] == []
    handoff = comparison_handoff(bb.results)
    assert "dataset（10 条）" in handoff and "private" not in handoff
    assert comparison_handoff([]) == ""
    assert group["sample"][0]["evidence_id"] == evidence_id(item)
    assert 0 < group["omitted"] == 11 - len(group["sample"])
    assert {"condition_support", "comparability"} <= set(summary["unchecked"])
    assert "private" not in json.dumps(summary, allow_nan=False)
    other.conditions = ExperimentConditions(dataset="different")
    revised = review_method_output(bb, "researcher", ["extraction"])
    assert revised["artifact"]["sha256"] != summary["artifact"]["sha256"]
    assert "comparison" not in revised


@pytest.mark.parametrize(
    "role", ["paper_reader", "peer_reviewer", "survey_writer", "research_writer"]
)
def test_existing_audit_does_not_authorize_a_changed_report(role: str) -> None:
    bb = Blackboard(
        query="private",
        report=Report(query="private", markdown="private"),
        scratch={
            "prose_review": {
                "status": "pass",
                "decisions": [{"reason": "private"}],
                "deferred_units": ["private"],
            },
            "_report_validation": {"fallback": True},
        },
    )
    first = review_method_output(bb, role, ["ablation", "derivation"])
    assert first["artifact"]["stored_review"]["decisions"] == 1
    assert {"stored_review_open_items", "validation_fallback_recorded"} == set(first["gaps"])
    assert {"review_binding", "ablation_controls", "derivation_validity"} <= set(first["unchecked"])
    assert "private" not in json.dumps(first) and '"pass"' not in json.dumps(first)
    assert bb.report is not None
    bb.report.markdown += " updated"
    assert first["artifact"]["sha256"] != review_method_output(bb, role, [])["artifact"]["sha256"]


@pytest.mark.parametrize(
    ("role", "key", "items"),
    [("slide_writer", "deck", "slides"), ("mindmap_writer", "mindmap", "branches")],
)
def test_structured_artifact_is_distinct_from_rendered_delivery(
    role: str, key: str, items: str
) -> None:
    bb = Blackboard(query="Q", report=Report(query="Q", markdown="Body"))
    assert "no_structured_items" in review_method_output(bb, role, [])["gaps"]
    bb.scratch["workbench"] = {"extras": {key: {items: [{"title": "private"}]}}}
    observed = review_method_output(bb, role, [])
    assert observed["artifact"][items] == 1
    assert "rendered_files" in observed["unchecked"]


def test_analysis_ledger_and_bindings_are_observed_independently() -> None:
    bb = Blackboard(
        query="Q", report=Report(query="Q", markdown="Body"), scratch={"workbench": None}
    )
    absent = review_method_output(bb, "data_analyst", ["statistics"])
    assert "no_statistics_ledger" in absent["gaps"]
    bb.scratch.update(
        analysis={"rows": 3},
        prose_review={"statistics_bindings": {"claims": [{}], "issues": ["private"]}},
    )
    observed = review_method_output(bb, "data_analyst", ["statistics"])
    assert observed["artifact"]["ledger_sha256"] == digest({"rows": 3})
    assert observed["artifact"]["stored_statistics_claims"] == 1
    assert observed["gaps"] == ["stored_statistics_issues"]
