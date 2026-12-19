"""Upgraded local bindings reuse a frozen report and its complete model judgments."""

import copy
import json
from pathlib import Path

import pytest

from deep_research.models import Report
from deep_research.persistence.repository import RunDetail
from deep_research.workbench.prose_review import reviewer_for_report
from deep_research.workbench.publish import build_bundle, delivery_fingerprint
from deep_research.workbench.workflow_state import derive_workflow_state
from deep_research.workflow import WorkflowRun


@pytest.fixture
def frozen():
    return json.loads((
        Path(__file__).parent / "fixtures/statistic_binding_frozen_report_20261116.json"
    ).read_text(encoding="utf-8"))


def setup(frozen):
    scratch = {
        "analysis": frozen["ledger"], "task_contract": frozen["contract"],
        "workbench": frozen["workbench"], "prose_review": frozen["prose_review"],
        "_evidence_tables": frozen["table_record"], "analysis_scope": frozen["analysis_scope"],
    }
    reviewer = reviewer_for_report(None, frozen["query"], [], [], scratch, 0)
    return scratch, reviewer


def test_frozen_original_report_and_ledger_have_no_scope_errors(frozen):
    from deep_research.workbench.analysis_review import statistic_scope_issues

    assert not statistic_scope_issues(frozen["markdown"], frozen["ledger"])


def test_old_binding_errors_are_rechecked_without_changing_original_judgments(frozen):
    _, reviewer = setup(frozen)
    original = copy.deepcopy(frozen["prose_review"])
    record = reviewer.refresh_statistics(frozen["markdown"], original)
    assert record["status"] == "pass" and record["statistics_bindings"]["version"] == 2
    assert reviewer.check_findings(frozen["markdown"], original) == (True, [])
    assert record["decisions"] == original["decisions"]
    assert len(record["statistics_revalidation"]["previous_issues"]) == 8
    assert original == frozen["prose_review"] and len(original["issues"]) == 8


@pytest.mark.parametrize("change", ["body", "ledger", "policy", "locations", "decision"])
def test_binding_upgrade_does_not_bless_changed_inputs_or_invalid_model_records(frozen, change):
    from deep_research.workbench.prose_review import SupportDecision

    frozen = copy.deepcopy(frozen)
    if change == "ledger":
        frozen["ledger"]["tests"][0]["mean_difference"] = 0.8
    scratch, reviewer = setup(frozen)
    body = frozen["markdown"]
    record = frozen["prose_review"]
    if change == "body":
        body = body.replace("平均差=0.765", "平均差=0.8")
    elif change == "policy":
        record["input_hash"] = "changed-policy"
    elif change == "locations":
        record["units"] = record["units"][1:]
    elif change == "decision":
        record["decisions"][0] = SupportDecision(
            unit_id=record["decisions"][0]["unit_id"], verdict="unsupported",
            reason="a genuine unsupported statement",
        ).model_dump(mode="json")
    assert reviewer.check_findings(body, record)[1]
    assert scratch["prose_review"] is record


def test_current_binding_corruption_and_missing_bindings_still_fail(frozen):
    _, reviewer = setup(frozen)
    record = reviewer.refresh_statistics(frozen["markdown"], frozen["prose_review"])
    record["statistics_bindings"]["claims"] = []
    assert any(f["code"] == "statistic_binding" for f in reviewer.check_findings(
        frozen["markdown"], record,
    )[1])
    missing = copy.deepcopy(frozen["prose_review"])
    missing.pop("statistics_bindings")
    assert reviewer.check_findings(frozen["markdown"], missing)[1]


def test_binding_upgrade_invalidates_delivery_cache_and_generates_promised_formats(
    frozen, monkeypatch,
):
    from deep_research.workbench import statistic_bindings

    scratch, _ = setup(frozen)
    execution = WorkflowRun(workflow_name="data_analysis", definition={})
    execution.checkpoint = {"scratch": scratch}
    detail = RunDetail(
        id="frozen-statistics", query=frozen["query"], status="needs_review",
        report=Report(query=frozen["query"], markdown=frozen["markdown"]),
        orchestration=execution,
    )
    original = copy.deepcopy(scratch)
    before = delivery_fingerprint(detail)
    with monkeypatch.context() as previous:
        previous.setattr(statistic_bindings, "STATISTIC_BINDINGS_VERSION", 1)
        assert delivery_fingerprint(detail) != before
    bundle = build_bundle(detail)
    assert detail.report.markdown == frozen["markdown"] and scratch == original
    assert delivery_fingerprint(detail) == before
    assert {file.format for file in bundle.files} >= {"md", "html", "pdf", "docx", "xlsx"}
    from deep_research.workbench.issue_tiers import hard_issues

    # 历史覆盖核查记录的哈希口径已升级：标注「尚未按当前正文核对」后照常交付，不是硬门。
    assert not [gate for gate in bundle.gates if gate.status == "fail" and hard_issues(gate)]
    state = derive_workflow_state(detail, bundle)
    phases = {phase["id"]: phase for phase in state["phases"]}
    assert phases["evidence"]["status"] == "done"
    assert phases["repair"]["status"] == "skipped"
