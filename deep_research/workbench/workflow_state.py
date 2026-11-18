"""User-facing workflow state derived from durable research checkpoints.

The execution engine still exposes low-level agents and gates for recovery and
auditing. This module provides the stable product-level view above them: a
small set of phases, actionable issue classes, and one next action. It is
derived rather than stored as a second source of truth, so old runs remain
readable while new UI flows can stop depending on agent names.
"""

from __future__ import annotations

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


def derive_workflow_state(
    detail: Any,
    bundle: Any | None = None,
    completion_issues: list[str] | None = None,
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
    phases.append(
        _phase(
            "draft",
            "正文生成",
            "done" if has_report else "active",
            detail="已生成正文" if has_report else "正在生成正文",
            issues=by_action["rewrite"],
            action="rewrite" if not has_report else "none",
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
    review_status: PhaseStatus = "pending" if not has_report else "done"
    if review_gate is not None:
        review_status = "needs_review"
    phases.append(
        _phase(
            "review",
            "内容核验",
            review_status,
            detail="正文已完成支持关系检查" if review_status == "done" else "正文存在待处理核验项",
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
    repair_status: PhaseStatus = "pending"
    revision_gate = _gate(gates, "revision")
    if revision_gate:
        current_remaining = revision_gate.get("metrics", {}).get("remaining_issues")
        if isinstance(current_remaining, list):
            revision_remaining = current_remaining
    if revision_remaining:
        repair_status = "needs_review"
    elif has_report and review_status == "done":
        repair_status = "skipped"
    phases.append(
        _phase(
            "repair",
            "定向修订",
            repair_status,
            detail=(
                f"剩余 {len(revision_remaining)} 项待修订"
                if revision_remaining
                else "当前无待执行修订"
            ),
            issues=[str(item) for item in revision_remaining if isinstance(item, str)],
            action="rewrite" if revision_remaining else "none",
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
    current = next(
        (phase for phase in phases if phase["status"] in {"active", "needs_review", "blocked"}),
        phases[-1],
    )
    next_action = current["action"]
    if next_action == "none" and current["status"] == "done":
        next_action = "none"
    return {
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
