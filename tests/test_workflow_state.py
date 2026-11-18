from types import SimpleNamespace

from deep_research.workbench.workflow_state import classify_issue, derive_workflow_state


def _detail(*, results=True, report=True):
    return SimpleNamespace(
        query="q",
        results=[object()] if results else [],
        report=SimpleNamespace(markdown="body") if report else None,
        orchestration=SimpleNamespace(
            checkpoint={"scratch": {"workbench": {"template": "litReview"}}}
        ),
    )


def test_state_routes_issues_to_actions_and_keeps_phase_order():
    state = derive_workflow_state(_detail(), None, ["缺少章节：结论", "证据覆盖不足：缺少方法正文"])
    assert state["version"] == 1
    assert state["current_phase"] == "evidence"
    assert state["next_action"] == "retrieve"
    assert state["phases"][-1]["issues"] == ["缺少章节：结论", "证据覆盖不足：缺少方法正文"]
    assert state["issue_counts"]["rewrite"] == 1
    assert state["issue_counts"]["retrieve"] == 1
    assert state["issue_groups"] == {
        "rewrite": ["缺少章节：结论"],
        "retrieve": ["证据覆盖不足：缺少方法正文"],
    }
    assert [phase["id"] for phase in state["phases"]] == [
        "intake",
        "evidence",
        "coverage",
        "draft",
        "review",
        "repair",
        "render",
        "acceptance",
    ]


def test_state_distinguishes_security_from_repairable_quality():
    assert classify_issue("引用编号越界") == "security"
    assert classify_issue("缺少章节：结论") == "rewrite"
    assert classify_issue("PDF 生成失败") == "render"
    assert classify_issue("全文核查需要补读原文") == "read"


def test_running_state_advances_phases_in_order():
    state = derive_workflow_state(_detail(results=False, report=False), None, [])
    statuses = {phase["id"]: phase["status"] for phase in state["phases"]}
    assert statuses["intake"] == "done"
    assert statuses["evidence"] == "active"
    # Nothing after the first active phase may claim progress before delivery exists.
    for later in ("coverage", "draft", "review", "repair", "render", "acceptance"):
        assert statuses[later] == "pending"
    assert state["current_phase"] == "evidence"


def test_writing_state_keeps_evidence_done_and_waits_on_draft():
    state = derive_workflow_state(_detail(results=True, report=False), None, [])
    statuses = [phase["status"] for phase in state["phases"]]
    assert statuses[:4] == ["done", "done", "done", "active"]
    assert set(statuses[4:]) == {"pending"}


def test_gate_aware_classification_avoids_render_and_read_false_positives():
    from deep_research.workbench.gates import GateResult

    review_msg = "评审条目、严重度、一致性或评分依据尚未通过核对"
    coverage_format_msg = "方法覆盖章节记录格式无效"
    alignment_msg = "所引原文写作「DAUHST」，正文写成「DAU-HST」"

    assert classify_issue(review_msg) == "rewrite"
    assert classify_issue(review_msg, gate="review") == "rewrite"
    assert classify_issue(coverage_format_msg) == "rewrite"
    assert classify_issue(coverage_format_msg, gate="review_coverage") == "rewrite"
    assert classify_issue(alignment_msg) == "rewrite"
    assert classify_issue(alignment_msg, gate="prose_evidence") == "rewrite"

    review_bundle = SimpleNamespace(
        gates=[
            GateResult("prose_evidence", "pass", []),
            GateResult("review", "fail", [review_msg]),
        ]
    )
    review_state = derive_workflow_state(_detail(), review_bundle, [review_msg])
    assert review_state["current_phase"] == "review"
    assert review_state["next_action"] == "rewrite"
    assert "render" not in review_state["issue_groups"]
    assert review_state["issue_groups"]["rewrite"] == [review_msg]

    alignment_bundle = SimpleNamespace(
        gates=[GateResult("prose_evidence", "fail", [alignment_msg])]
    )
    alignment_state = derive_workflow_state(_detail(), alignment_bundle, [alignment_msg])
    phases = {phase["id"]: phase for phase in alignment_state["phases"]}
    assert phases["evidence"]["status"] == "done"
    assert alignment_state["current_phase"] == "review"
    assert alignment_state["next_action"] == "rewrite"
    assert "read" not in alignment_state["issue_groups"]

    render_bundle = SimpleNamespace(gates=[GateResult("render", "fail", ["DOCX 生成失败"])])
    render_state = derive_workflow_state(_detail(), render_bundle, ["DOCX 生成失败"])
    assert render_state["current_phase"] == "render"
    assert render_state["next_action"] == "render"
    assert render_state["issue_groups"] == {"render": ["DOCX 生成失败"]}
