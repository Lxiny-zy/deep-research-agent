"""User-facing workflow state derived from durable research checkpoints.

The execution engine still exposes low-level agents and gates for recovery and
auditing. This module provides the stable product-level view above them: a
small set of phases, actionable issue classes, and one next action. It is
derived rather than stored as a second source of truth, so old runs remain
readable while new UI flows can stop depending on agent names.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Literal

PhaseStatus = Literal["pending", "active", "done", "needs_review", "blocked", "skipped"]
ActionKind = Literal["retrieve", "read", "rewrite", "render", "security", "review", "none"]

PHASES: tuple[tuple[str, str], ...] = (
    ("intake", "任务理解"),
    ("evidence", "证据准备"),
    ("coverage", "要求覆盖"),
    ("draft", "正文生成"),
    ("review", "内容核验"),
    ("repair", "定向修订"),
    ("render", "格式生成"),
    ("acceptance", "交付验收"),
)

_SECURITY_TERMS = ("越界", "无依据数值", "错误计算", "快照", "损坏", "权限", "注入")
_SECURITY_CODES = frozenset(
    {"out_of_range_citation", "unverified_number", "arithmetic_mismatch", "corrupt_file"}
)
_RETRIEVE_CODES = frozenset({"recency-gap", "retrieval_shortfall", "insufficient_sources"})
_READ_CODES = frozenset({"missing_fulltext", "incomplete_read"})
_REWRITE_CODES = frozenset(
    {
        "prose_alignment",
        "quote_mismatch",
        "entity_mismatch",
        "number_mismatch",
        "unsupported_claim",
    }
)
_RETRIEVE_TERMS = ("检索", "来源", "证据不足", "覆盖不足", "材料不足")
_READ_TERMS = ("补读", "全文核查", "读取原文", "全文未读", "缺少全文", "未取得全文")
_REWRITE_ALIGNMENT_TERMS = (
    "所引原文",
    "引文写作",
    "原文写作",
    "评审条目",
    "评分依据",
    "记录格式无效",
    "章节记录",
    "表格规格格式",
)
_RENDER_TERMS = (
    "DOCX",
    "PDF",
    "HTML",
    "PPTX",
    "XLSX",
    "导出",
    "渲染",
    "生成失败",
    "文件生成",
    "版式一致性",
    "跨格式一致性",
    "图表内嵌",
)
_RENDER_GATES = frozenset({"render", "file_readability", "consistency"})
_RETRIEVE_GATES = frozenset({"research_sufficiency", "research_progress"})
_SOURCE_GATES = frozenset({"source_processing", "provided_corpus"})
_REWRITE_GATES = frozenset(
    {
        "prose_evidence",
        "node_evidence",
        "table_evidence",
        "table_scope",
        "evidence_quote_length",
        "review",
        "structure",
        "length",
        "markdown",
        "scholarly",
        "revision",
        "slides",
    }
)


def _gate(gates: list[dict[str, Any]], name: str) -> dict[str, Any] | None:
    return next((gate for gate in gates if gate.get("name") == name), None)


def _gate_actionable_messages(gate: dict[str, Any]) -> list[str]:
    output: list[str] = []
    if isinstance(gate.get("blocking_issues"), list):
        keys: tuple[str, ...] = ("blocking_issues", "flagged")
    elif gate.get("status") in {"fail", "warn"}:
        keys = ("issues",)
    else:
        return []
    for key in keys:
        values = gate.get(key)
        if isinstance(values, list):
            output.extend(
                str(value)
                for value in values
                if isinstance(value, str) and value and not value.startswith("（建议）")
            )
    return list(dict.fromkeys(output))


def _gate_issue_metadata(
    gates: list[dict[str, Any]],
) -> tuple[list[str], dict[str, tuple[str | None, str | None]]]:
    messages: list[str] = []
    meta: dict[str, tuple[str | None, str | None]] = {}
    for gate in gates:
        gate_name = gate.get("name") if isinstance(gate.get("name"), str) else None
        findings = (gate.get("metrics") or {}).get("findings")
        codes: dict[str, str] = {}
        if isinstance(findings, list):
            for item in findings:
                if (
                    isinstance(item, dict)
                    and isinstance(item.get("message"), str)
                    and isinstance(item.get("code"), str)
                ):
                    codes[item["message"]] = item["code"]
        for raw_list in (gate.get("blocking_issues"), gate.get("flagged"), gate.get("issues")):
            if isinstance(raw_list, list):
                for entry in raw_list:
                    if isinstance(entry, str) and entry and entry not in meta:
                        meta[entry] = (gate_name, codes.get(entry))
        messages.extend(_gate_actionable_messages(gate))
    return list(dict.fromkeys(messages)), meta


def classify_issue(message: str, *, gate: str | None = None, code: str | None = None) -> ActionKind:
    if not message:
        return "none"
    if code in _SECURITY_CODES or any(term in message for term in _SECURITY_TERMS):
        return "security"
    if code in _RETRIEVE_CODES:
        return "retrieve"
    if code in _READ_CODES:
        return "read"
    if code in _REWRITE_CODES:
        return "rewrite"

    if gate in _RENDER_GATES:
        return "render"
    if gate in _RETRIEVE_GATES:
        return "retrieve"
    if gate in _SOURCE_GATES:
        if any(term in message for term in (*_READ_TERMS, "全文", "原文")):
            return "read"
        return "retrieve"
    if gate == "review_coverage":
        if "记录格式无效" in message or "契约" in message:
            return "rewrite"
        if any(term in message for term in _READ_TERMS):
            return "read"
        return "retrieve"
    if gate in _REWRITE_GATES:
        if gate == "scholarly" and (
            "年份范围" in message or any(term in message for term in _RETRIEVE_TERMS)
        ):
            return "retrieve"
        return "rewrite"
    if gate in {"user_requirements", "task_content"}:
        if any(term in message for term in _RETRIEVE_TERMS):
            return "retrieve"
        if "支持关系" in message or "覆盖" in message:
            return "review"
        return "rewrite"

    if any(term in message for term in _REWRITE_ALIGNMENT_TERMS):
        return "rewrite"
    if any(term in message for term in _RENDER_TERMS) or (
        "文件" in message
        and any(term in message for term in ("缺失", "为空", "失败", "无法", "不一致"))
    ):
        return "render"
    if any(term in message for term in _READ_TERMS) or (
        "全文" in message and any(term in message for term in ("需", "缺", "未", "补"))
    ):
        return "read"
    if any(term in message for term in _RETRIEVE_TERMS):
        return "retrieve"
    if "支持关系" in message or "覆盖" in message:
        return "review"
    return "rewrite"


def _phase(
    phase_id: str,
    label: str,
    status: PhaseStatus,
    *,
    detail: str = "",
    issues: list[str] | None = None,
    action: ActionKind = "none",
) -> dict[str, Any]:
    return {
        "id": phase_id,
        "label": label,
        "status": status,
        "detail": detail,
        "issues": list(dict.fromkeys(issues or [])),
        "action": action,
    }


def _extract_writing_state(payload: Any) -> dict[str, Any] | None:
    if not isinstance(payload, dict):
        return None
    inner = payload.get("state")
    candidate = inner if isinstance(inner, dict) else payload
    if isinstance(candidate.get("drafts"), list) or "revisions_used" in candidate:
        return candidate
    return None


def _read_writing_progress(
    detail: Any,
    scratch: dict[str, Any],
    artifact_root: str | os.PathLike[str] | None = None,
) -> dict[str, Any] | None:
    """Read durable writing progress from scratch or run-scoped control files."""
    for key in ("writing_progress", "_writing_progress"):
        direct = _extract_writing_state(scratch.get(key))
        if direct is not None:
            return direct

    explicit_root = (
        artifact_root
        or getattr(detail, "artifact_root", None)
        or scratch.get("_artifact_root")
    )
    run_id = getattr(detail, "id", None)
    roots: list[Path] = []
    if isinstance(explicit_root, (str, os.PathLike)) and str(explicit_root).strip():
        base = Path(explicit_root)
        if isinstance(run_id, str) and run_id and scratch.get("_artifact_run_scoped"):
            roots.append(base / "runs" / run_id)
        roots.append(base)
    elif isinstance(run_id, str) and run_id:
        from ..config import Settings

        env_root = os.environ.get("ARTIFACT_ROOT", "").strip()
        default_base = Path(env_root) if env_root else Path(Settings().artifact_root)
        roots.append(default_base / "runs" / run_id)

    for workspace in roots:
        for direct_rel in (
            Path("writing") / "progress.json",
            Path("work") / "writing" / "progress.json",
            Path(".framework") / "writing" / "progress.json",
        ):
            direct_file = workspace / direct_rel
            if direct_file.is_file():
                try:
                    parsed = _extract_writing_state(
                        json.loads(direct_file.read_text(encoding="utf-8"))
                    )
                except (OSError, UnicodeError, json.JSONDecodeError):
                    parsed = None
                if parsed is not None:
                    return parsed
        control_dir = workspace / ".framework" / "writing"
        if not control_dir.is_dir():
            continue
        try:
            candidates = sorted(
                (p for p in control_dir.glob("*.json") if p.is_file()),
                key=lambda p: p.stat().st_mtime_ns,
                reverse=True,
            )
        except OSError:
            candidates = []
        for path in candidates:
            try:
                parsed = _extract_writing_state(json.loads(path.read_text(encoding="utf-8")))
            except (OSError, UnicodeError, json.JSONDecodeError):
                continue
            if parsed is not None:
                return parsed
    return None


def _event_writing_substage(detail: Any) -> Literal["review", "repair"] | None:
    events = getattr(detail, "events", None)
    if not isinstance(events, list):
        return None
    substage: Literal["review", "repair"] | None = None
    for ev in events:
        if getattr(ev, "stage", None) != "SYNTHESIZER" or getattr(ev, "type", None) != "info":
            continue
        msg = str(getattr(ev, "message", "") or "")
        if "修订正文" in msg or "修订未通过核验" in msg:
            substage = "repair"
        elif "核对终稿" in msg or "核对导图" in msg or "支持关系" in msg:
            substage = "review"
    return substage


def derive_workflow_state(
    detail: Any,
    bundle: Any | None = None,
    completion_issues: list[str] | None = None,
    *,
    artifact_root: str | os.PathLike[str] | None = None,
) -> dict[str, Any]:
    """Build a stable phase view from a run detail and its latest delivery."""
    scratch = (
        detail.orchestration.checkpoint.get("scratch", {})
        if getattr(detail, "orchestration", None)
        else {}
    )
    workbench = scratch.get("workbench", {}) if isinstance(scratch, dict) else {}
    extras = workbench.get("extras", {}) if isinstance(workbench, dict) else {}
    gates = [gate.to_dict() for gate in bundle.gates] if bundle is not None else []
    gate_messages, issue_meta = _gate_issue_metadata(gates)
    all_issues = list(dict.fromkeys([*(completion_issues or []), *gate_messages]))
    by_action: dict[ActionKind, list[str]] = {
        "retrieve": [],
        "read": [],
        "rewrite": [],
        "render": [],
        "security": [],
        "review": [],
        "none": [],
    }
    for issue in all_issues:
        meta_gate, meta_code = issue_meta.get(issue, (None, None))
        by_action[classify_issue(issue, gate=meta_gate, code=meta_code)].append(issue)

    results = getattr(detail, "results", []) or []
    report = getattr(detail, "report", None)
    has_report = report is not None and bool(getattr(report, "markdown", "").strip())
    run_status = getattr(detail, "status", None)
    writing_state = (
        _read_writing_progress(detail, scratch, artifact_root)
        if isinstance(scratch, dict) and not has_report and bundle is None
        else None
    )
    saved_drafts = (
        writing_state.get("drafts", [])
        if isinstance(writing_state, dict) and isinstance(writing_state.get("drafts"), list)
        else []
    )
    revisions_used = (
        int(writing_state.get("revisions_used", 0) or 0)
        if isinstance(writing_state, dict)
        else 0
    )
    writing_complete = (
        bool(writing_state.get("complete")) if isinstance(writing_state, dict) else False
    )
    has_draft_in_progress = bool(saved_drafts) and not writing_complete
    event_substage = (
        _event_writing_substage(detail)
        if not has_report and bundle is None and not has_draft_in_progress and (results or scratch)
        else None
    )
    if event_substage is not None:
        has_draft_in_progress = True
    revision = extras.get("revision", {}) if isinstance(extras, dict) else {}
    revision_remaining = revision.get("remaining", []) if isinstance(revision, dict) else []
    if not isinstance(revision_remaining, list):
        revision_remaining = []

    phases: list[dict[str, Any]] = []
    phases.append(
        _phase(
            "intake",
            "任务理解",
            "done" if workbench or getattr(detail, "query", "") else "active",
            detail="已建立任务契约" if workbench else "正在解析任务要求",
        )
    )
    evidence_gate = _gate(gates, "source_processing")
    analysis = scratch.get("analysis") if isinstance(scratch, dict) else None
    has_statistics = bool(
        isinstance(analysis, dict)
        and workbench.get("template") == "dataAnalysis"
        and any(analysis.get(key) for key in ("describe", "tests", "correlations"))
    )
    evidence_status: PhaseStatus = "done" if results or has_statistics else "active"
    if by_action["retrieve"] or by_action["read"]:
        evidence_status = "needs_review"
    if evidence_gate and evidence_gate.get("status") == "fail":
        evidence_status = "blocked"
    phases.append(
        _phase(
            "evidence",
            "证据准备",
            evidence_status,
            detail=(
                f"已形成 {len(results)} 组研究结果"
                if results
                else "已保存统计计算记录"
                if has_statistics
                else "尚未形成可用研究结果"
            ),
            issues=by_action["retrieve"] + by_action["read"],
            action="retrieve"
            if by_action["retrieve"]
            else ("read" if by_action["read"] else "none"),
        )
    )
    coverage_gate = next(
        (
            g
            for g in gates
            if g.get("name")
            in {
                "review_coverage",
                "provided_corpus",
                "user_requirements",
                "task_content",
            }
            and g.get("status") in {"fail", "warn"}
            and bool(_gate_actionable_messages(g))
        ),
        None,
    )
    coverage_status: PhaseStatus = "done" if not coverage_gate else "needs_review"
    phases.append(
        _phase(
            "coverage",
            "要求覆盖",
            coverage_status,
            detail="用户要求与证据范围已检查"
            if not coverage_gate
            else "仍有要求或证据范围需要处理",
            issues=(
                by_action["retrieve"]
                + by_action["review"]
                + (
                    by_action["rewrite"]
                    if coverage_gate and not by_action["retrieve"] and not by_action["review"]
                    else []
                )
            ),
            action=(
                "retrieve"
                if by_action["retrieve"]
                else (
                    "rewrite"
                    if coverage_gate and by_action["rewrite"] and not by_action["review"]
                    else ("review" if coverage_gate else "none")
                )
            ),
        )
    )
    has_draft = has_report or has_draft_in_progress
    phases.append(
        _phase(
            "draft",
            "正文生成",
            "done" if has_draft else "active",
            detail=(
                "已生成正文"
                if has_report
                else f"已生成第 {len(saved_drafts)} 版草稿"
                if saved_drafts
                else "已生成初稿"
                if has_draft_in_progress
                else "正在生成正文"
            ),
            issues=by_action["rewrite"],
            action="rewrite" if not has_draft else "none",
        )
    )
    review_gate = next(
        (
            g
            for g in gates
            if g.get("name")
            in {
                "prose_evidence",
                "node_evidence",
                "review",
                "scholarly",
            }
            and g.get("status") in {"fail", "warn"}
            and bool(_gate_actionable_messages(g))
        ),
        None,
    )
    latest_draft = saved_drafts[-1] if saved_drafts and isinstance(saved_drafts[-1], dict) else {}
    latest_assessed = latest_draft.get("assessment") is not None if latest_draft else False
    unit_verdicts = (
        latest_draft.get("unit_verdicts", {})
        if isinstance(latest_draft.get("unit_verdicts"), dict)
        else {}
    )
    live_repair_active = has_draft_in_progress and (
        revisions_used > 0 or latest_assessed or event_substage == "repair"
    )
    live_review_active = has_draft_in_progress and not live_repair_active

    review_status: PhaseStatus = (
        "done"
        if has_report or live_repair_active
        else ("active" if live_review_active else "pending")
    )
    if review_gate is not None:
        review_status = "needs_review"
    review_detail = (
        "正文已完成支持关系检查"
        if review_status == "done" and has_report
        else "已完成首轮支持关系核验，转入定向修订"
        if review_status == "done" and live_repair_active
        else (
            f"正在核验正文支持关系（已完成 {len(unit_verdicts)} 个核验单元）"
            if unit_verdicts
            else "正在核验正文支持关系"
        )
        if review_status == "active"
        else "正文存在待处理核验项"
    )
    phases.append(
        _phase(
            "review",
            "内容核验",
            review_status,
            detail=review_detail,
            issues=(
                by_action["review"]
                + by_action["security"]
                + (by_action["rewrite"] if review_status == "needs_review" else [])
            ),
            action=(
                "security"
                if by_action["security"]
                else (
                    "rewrite"
                    if review_status == "needs_review"
                    and by_action["rewrite"]
                    and not by_action["review"]
                    else ("review" if review_status == "needs_review" else "none")
                )
            ),
        )
    )
    repair_status: PhaseStatus = "active" if live_repair_active else "pending"
    revision_gate = _gate(gates, "revision")
    if revision_gate:
        current_remaining = revision_gate.get("metrics", {}).get("remaining_issues")
        if isinstance(current_remaining, list):
            revision_remaining = current_remaining
    if revision_remaining:
        repair_status = "needs_review"
    elif has_report and review_status == "done":
        repair_status = "done" if revisions_used > 0 else "skipped"
    repair_round = max(1, revisions_used + (1 if latest_assessed else 0))
    repair_detail = (
        f"剩余 {len(revision_remaining)} 项待修订"
        if revision_remaining
        else (
            f"正在复核第 {revisions_used} 轮修订稿"
            if live_repair_active and not latest_assessed and revisions_used > 0
            else f"正在执行第 {repair_round} 轮定向修订"
        )
        if repair_status == "active"
        else "已完成定向修订"
        if repair_status == "done"
        else "当前无待执行修订"
    )
    phases.append(
        _phase(
            "repair",
            "定向修订",
            repair_status,
            detail=repair_detail,
            issues=[str(item) for item in revision_remaining if isinstance(item, str)],
            action="rewrite" if revision_remaining or repair_status == "active" else "none",
        )
    )
    render_gate = next(
        (
            g
            for g in gates
            if g.get("name") in {"render", "file_readability", "consistency"}
            and g.get("status") == "fail"
        ),
        None,
    )
    render_status: PhaseStatus = "pending" if bundle is None else "done"
    if render_gate is not None:
        render_status = "needs_review"
    phases.append(
        _phase(
            "render",
            "格式生成",
            render_status,
            detail="交付格式已生成" if render_status == "done" else "格式生成或一致性检查仍有问题",
            issues=by_action["render"],
            action="render" if by_action["render"] else "none",
        )
    )
    acceptance_status: PhaseStatus = (
        "active" if bundle is None else ("done" if not completion_issues else "needs_review")
    )
    first_meta = issue_meta.get(all_issues[0], (None, None)) if all_issues else (None, None)
    phases.append(
        _phase(
            "acceptance",
            "交付验收",
            acceptance_status,
            detail="交付已通过验收" if acceptance_status == "done" else "交付仍有待处理问题",
            issues=all_issues,
            action=(
                classify_issue(all_issues[0], gate=first_meta[0], code=first_meta[1])
                if all_issues
                else "none"
            ),
        )
    )
    # 交付尚未生成时，研究仍在进行：阶段必须按顺序推进。第一个进行中的阶段之后，
    # 后续阶段一律视为未开始——否则「要求覆盖」会因为还没有质量门而显示已完成，
    # 「正文生成」「交付验收」也会与「证据准备」同时显示进行中。
    if bundle is None:
        first_open = next(
            (index for index, phase in enumerate(phases) if phase["status"] == "active"), None
        )
        if first_open is not None:
            for phase in phases[first_open + 1 :]:
                if phase["status"] in {"active", "done", "skipped"}:
                    phase["status"] = "pending"

    # 终态任务严禁继续展示任何 active「进行中」阶段：按失败/取消/待复核收敛。
    stopped_phase: dict[str, Any] | None = None
    if run_status in {"error", "cancelled", "needs_review"}:
        settled_first = False
        for phase in phases:
            if phase["status"] != "active":
                continue
            if not settled_first:
                settled_first = True
                if run_status == "error":
                    phase["status"] = "blocked"
                    phase["detail"] = "运行异常中止，未完成此阶段"
                elif run_status == "cancelled":
                    phase["status"] = "skipped"
                    phase["detail"] = "运行已取消，未继续执行"
                    phase["action"] = "none"
                    stopped_phase = phase
                else:
                    phase["status"] = "needs_review"
                    phase["detail"] = "运行已结束，此阶段待人工复核"
            else:
                phase["status"] = "pending"
                phase["action"] = "none"

    current = next(
        (phase for phase in phases if phase["status"] in {"active", "needs_review", "blocked"}),
        stopped_phase or phases[-1],
    )
    next_action = "none" if run_status == "cancelled" else current["action"]
    if next_action == "none" and current["status"] == "done":
        next_action = "none"
    result_state: dict[str, Any] = {
        "version": 1,
        "current_phase": current["id"],
        "current_label": current["label"],
        "next_action": next_action,
        "phases": phases,
        "issue_counts": {kind: len(items) for kind, items in by_action.items() if items},
        # 逐条问题归到哪一类处理方式：任务页的「下一步」据此分组，不在前端另做一套判断。
        "issue_groups": {kind: list(items) for kind, items in by_action.items() if items},
        "issue_total": len(all_issues),
    }
    if run_status == "error":
        result_state["terminal_outcome"] = "failed"
    elif run_status == "cancelled":
        result_state["terminal_outcome"] = "stopped"
    return result_state
