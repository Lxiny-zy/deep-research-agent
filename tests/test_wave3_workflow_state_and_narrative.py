"""Wave 3 · Slice 3-S regression tests for workflow_state and narrative projections."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

from deep_research.observability import Event
from deep_research.workbench.narrative import build_narrative
from deep_research.workbench.workflow_state import derive_workflow_state


def _make_detail(
    *,
    run_id: str = "run-w3",
    status: str = "running",
    results: bool = True,
    report: bool = False,
    scratch_extra: dict | None = None,
    events: list[Event] | None = None,
) -> SimpleNamespace:
    scratch = {
        "_artifact_run_scoped": True,
        "workbench": {"template": "litReview"},
        **(scratch_extra or {}),
    }
    return SimpleNamespace(
        id=run_id,
        status=status,
        query="测试研究问题",
        results=[object()] if results else [],
        report=SimpleNamespace(markdown="# 报告\n\n正文。") if report else None,
        events=events or [],
        orchestration=SimpleNamespace(checkpoint={"scratch": scratch}),
    )


def test_workflow_state_converges_error_and_cancelled_without_active_phases() -> None:
    errored = derive_workflow_state(
        _make_detail(status="error", results=False, report=False), None, []
    )
    error_statuses = {p["id"]: p["status"] for p in errored["phases"]}
    assert "active" not in error_statuses.values()
    assert error_statuses["evidence"] == "blocked"
    assert errored["current_phase"] == "evidence"
    assert errored["terminal_outcome"] == "failed"

    cancelled = derive_workflow_state(
        _make_detail(status="cancelled", results=True, report=False), None, []
    )
    cancel_statuses = {p["id"]: p["status"] for p in cancelled["phases"]}
    assert "active" not in cancel_statuses.values()
    assert cancel_statuses["draft"] == "skipped"
    assert cancelled["current_phase"] == "draft"
    assert cancelled["next_action"] == "none"
    assert cancelled["terminal_outcome"] == "stopped"


def test_workflow_state_lights_review_and_repair_from_writing_progress_json(
    tmp_path: Path,
) -> None:
    run_dir = tmp_path / "runs" / "run-w3" / ".framework" / "writing"
    run_dir.mkdir(parents=True)
    progress_file = run_dir / "progress.json"

    # 1) Initial draft saved, unit verification in progress -> review is active.
    progress_file.write_text(
        json.dumps(
            {
                "state": {
                    "max_revisions": 2,
                    "drafts": [
                        {
                            "body": "# 初稿",
                            "assessment": None,
                            "unit_verdicts": {"u1": {"verdict": "supported"}},
                        }
                    ],
                    "revisions_used": 0,
                    "complete": False,
                }
            }
        ),
        encoding="utf-8",
    )
    review_state = derive_workflow_state(
        _make_detail(status="running", results=True, report=False),
        None,
        [],
        artifact_root=tmp_path,
    )
    review_map = {p["id"]: p for p in review_state["phases"]}
    assert review_map["draft"]["status"] == "done"
    assert review_map["review"]["status"] == "active"
    assert "1 个核验单元" in review_map["review"]["detail"]
    assert review_map["repair"]["status"] == "pending"
    assert review_state["current_phase"] == "review"

    # 2) First assessment done, targeted revision running -> repair is active.
    progress_file.write_text(
        json.dumps(
            {
                "state": {
                    "max_revisions": 2,
                    "drafts": [
                        {
                            "body": "# 初稿",
                            "assessment": {"hard": ["问题 1"], "soft": [], "can_revise": True},
                        }
                    ],
                    "revisions_used": 1,
                    "complete": False,
                }
            }
        ),
        encoding="utf-8",
    )
    repair_state = derive_workflow_state(
        _make_detail(status="running", results=True, report=False),
        None,
        [],
        artifact_root=tmp_path,
    )
    repair_map = {p["id"]: p for p in repair_state["phases"]}
    assert repair_map["draft"]["status"] == "done"
    assert repair_map["review"]["status"] == "done"
    assert repair_map["repair"]["status"] == "active"
    assert repair_state["current_phase"] == "repair"


def test_narrative_maps_new_stages_waits_dedups_and_neutral_cancellation() -> None:
    events = [
        Event(seq=0, attempt=1, stage="INTENT_ROUTER", type="info", message="意图门禁通过"),
        Event(
            seq=1,
            attempt=1,
            stage="PLANNER",
            type="info",
            data={"sub_questions": ["子问题 A", "子问题 B"]},
        ),
        # Recovery replay of the same sub-question must not double-count verified/candidates.
        Event(
            seq=2,
            attempt=1,
            stage="RESEARCHER",
            type="finding",
            data={"sub_question": "子问题 A", "candidate_count": 5, "verified_count": 3},
        ),
        Event(
            seq=3,
            attempt=2,
            stage="RESEARCHER",
            type="finding",
            data={"sub_question": "子问题 A", "candidate_count": 5, "verified_count": 3},
        ),
        Event(
            seq=4,
            attempt=2,
            stage="PAPER_INTAKE",
            type="info",
            data={"category": "paper_intake", "sources": 4},
        ),
        Event(
            seq=5,
            attempt=2,
            stage="ATTACHMENT_READER",
            type="info",
            message="上传文件阅读完成：得到 2 条待核验发现",
        ),
        Event(
            seq=6,
            attempt=2,
            stage="RESEARCHER",
            type="info",
            data={
                "category": "source_policy",
                "sub_question": "子问题 A",
                "allowed": 2,
                "blocked": 1,
            },
        ),
        Event(
            seq=7,
            attempt=2,
            stage="ORCHESTRATOR",
            type="round",
            data={"round": 1},
            message="第 1 轮补洞",
        ),
        Event(
            seq=8,
            attempt=2,
            stage="DELIVERY",
            type="info",
            message="正在生成 PDF 与 DOCX 交付文件",
        ),
        Event(
            seq=9,
            attempt=2,
            stage="LLM",
            type="info",
            data={"model_queue": {"call_id": "c-wait", "status": "waiting"}},
        ),
    ]
    queued = build_narrative(events, run_status="running")
    assert "排队等待模型并发名额" in queued["headline"]
    assert queued["counters"]["verified"] == 3
    assert queued["counters"]["candidates"] == 5
    sections = {s["key"]: s for s in queued["sections"]}
    assert sections["reflect"]["title"] == "查漏补缺"
    assert any("题意预检" in line for line in sections["understand"]["lines"])
    assert any("来源质量核验放行 2 个、拦截 1 个" in line for line in sections["research"]["lines"])
    assert any("PDF 与 DOCX" in line for line in sections["write"]["lines"])
    assert all(
        "门禁" not in line and "补洞" not in line
        for s in sections.values()
        for line in s["lines"]
    )

    # Rate-limit backoff surfaces retry_after clearly while running.
    busy_events = [
        *events,
        Event(
            seq=10,
            attempt=2,
            stage="LLM",
            type="info",
            data={"model_queue": {"call_id": "c-wait", "status": "acquired"}},
        ),
        Event(
            seq=11,
            attempt=2,
            stage="ORCHESTRATOR",
            type="info",
            data={"resource_wait": {"reason": "provider_busy", "retry_after": 18}},
        ),
    ]
    busy = build_narrative(busy_events, run_status="running")
    assert "限流退避" in busy["headline"]
    assert "18 秒" in busy["headline"]

    # User-initiated cancellation settles neutrally instead of red error.
    cancelled = build_narrative(busy_events, run_status="cancelled")
    assert cancelled["headline"] == "已停止：运行已由用户取消"
    finish = next(s for s in cancelled["sections"] if s["key"] == "finish")
    assert finish["status"] == "done"
    assert finish["title"] == "已停止"
    assert finish["status"] != "error"
