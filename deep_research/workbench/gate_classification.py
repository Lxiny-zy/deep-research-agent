"""Classify completion issues using their checker codes, never prose keywords."""

from __future__ import annotations

from .body_length import BodyLengthRule
from .gates import GateResult, length_gate
from .issue_tiers import hard_issues, split_blocked, split_revision
from .scholarly import ADVISORY_CODES
from .templates import TaskTemplate

# 3：剩余问题分为硬门 / 可修订 / 建议，可修订问题不再阻断完成。
COMPLETION_POLICY_VERSION = 3
ADVISORY_LENGTH_RATIO = 0.6
STYLE_CODES = frozenset(
    {
        "paired-frame",
        "colloquial",
        "production-narration",
        "overlong-sentence",
        "cjk-ascii-punctuation",
        "citation-cluster",
        "abstract-citation",
        *ADVISORY_CODES,
    }
)


def blocks_formal_export(gate: GateResult, template: str) -> bool:
    """Evidence failures keep diagnostic source/data but cannot publish formal files.

    只有硬门问题拒绝正式导出；同一道门里只剩可修订问题时（如导图节点支持关系存疑、
    评审覆盖不足、数据分析正文的逐段支持判定），正式文件照常生成并标注待核。
    """
    return (
        gate.status == "fail"
        and (
            gate.name
            in {
                "citation",
                "source_processing",
                "node_evidence",
                "provided_corpus",
                "review_coverage",
                "evidence_quote_length",
                "user_requirements",
                "task_content",
                "table_evidence",
                "table_scope",
            }
            or (template == "dataAnalysis" and gate.name == "prose_evidence")
        )
        and bool(hard_issues(gate))
    )


def _messages(value: object) -> list[str] | None:
    return (
        list(value) if isinstance(value, list) and all(isinstance(x, str) for x in value) else None
    )


def classify_gates(
    gates: list[GateResult], *, minimum_length: int = 0, strict: bool = False
) -> None:
    """Recompute classifications even when a registry already contains labels.

    ``blocking_issues`` 只放硬门问题，``flagged`` 放可修订问题，``advisories`` 放建议。
    严格模式（任务契约 ``fail_on_quality``）沿用旧的失败即阻断：可修订问题并入阻断。
    """

    def settle(gate: GateResult, hard: list[str], soft: list[str]) -> None:
        if strict:
            hard, soft = [*hard, *soft], []
        gate.blocking_issues = list(dict.fromkeys(hard))
        gate.flagged = [m for m in dict.fromkeys(soft) if m not in gate.blocking_issues]

    known_advisories: set[str] = set()
    for gate in gates:
        if gate.name == "revision":
            continue
        blocked: list[str] = []
        advice: list[str] = []
        fallback = gate.issues or [f"交付检查 {gate.name} 尚未通过"]
        findings = gate.metrics.get("findings")
        if (
            gate.name == "scholarly"
            and "findings" in gate.metrics
            and not isinstance(findings, list)
        ):
            blocked.append("学术检查问题记录无法分类")
        elif gate.name == "scholarly" and isinstance(findings, list) and findings:
            covered = set()
            for item in findings:
                if (
                    not isinstance(item, dict)
                    or not isinstance(item.get("code"), str)
                    or not isinstance(item.get("message"), str)
                    or not item["message"]
                ):
                    blocked.append("学术检查问题记录无法分类")
                    continue
                message = item["message"]
                covered.update({message, "（建议）" + message})
                (advice if item["code"] in STYLE_CODES else blocked).append(message)
            # Unknown or omitted checker output cannot disappear behind known style codes.
            blocked.extend(message for message in gate.issues if message not in covered)
            if gate.status == "fail" and not blocked:
                blocked.extend(fallback)
        elif gate.name == "length" and gate.status == "warn":
            length = gate.metrics.get("length")
            # Render retries may only have the saved gates. Historical entries without
            # a rule retain the caller's template threshold.
            kind = gate.metrics.get("kind")
            minimum = gate.metrics.get("minimum") if kind else minimum_length
            if (
                kind in (None, "template", "target")
                and isinstance(length, int)
                and not isinstance(length, bool)
                and isinstance(minimum, int)
                and not isinstance(minimum, bool)
                and minimum > 0
                and length >= minimum * ADVISORY_LENGTH_RATIO
            ):
                advice.extend(fallback)
            else:
                blocked.extend(fallback)
        elif gate.status == "pass":
            advice.extend(gate.issues)
        else:
            blocked.extend(fallback)
        hard, soft = split_blocked(gate, list(dict.fromkeys(blocked)))
        settle(gate, hard, soft)
        gate.advisories = list(dict.fromkeys(advice))
        if gate.status == "warn" and not gate.blocking_issues and not gate.flagged:
            gate.status = "pass"
        known_advisories.update(advice)
    for gate in gates:
        if gate.name != "revision":
            continue
        remaining = _messages(gate.metrics.get("remaining_issues"))
        malformed = "remaining_issues" in gate.metrics and remaining is None
        if remaining is None:
            remaining = list(gate.issues) if gate.status != "pass" else []
        soft_record = _messages(gate.metrics.get("advisory_issues"))
        malformed = malformed or ("advisory_issues" in gate.metrics and soft_record is None)
        soft = soft_record or []
        open_items = [message for message in remaining if message not in known_advisories]
        gate.advisories = list(
            dict.fromkeys(
                [*soft, *(message for message in remaining if message in known_advisories)]
            )
        )
        if gate.status == "pass" and not remaining:
            gate.advisories = list(dict.fromkeys([*gate.advisories, *gate.issues]))
        declared = gate.metrics.get("remaining")
        # 旧记录没有 remaining_issues 结构、或声明条数多于实际条目，都无法确认剩余问题的性质。
        unclassified = (
            malformed
            or not isinstance(gate.metrics.get("remaining_issues"), list)
            or (isinstance(declared, int) and declared > len(remaining))
        )
        hard, revisable = split_revision(open_items, unclassified)
        if gate.status != "pass" and not remaining:
            hard = ["修订检查未通过且缺少可分类的问题记录"]
        if gate.status == "fail" and not hard and not revisable:
            hard = gate.issues or ["修订检查失败"]
        if malformed or (isinstance(declared, int) and declared > len(remaining)):
            hard.append("修订问题记录缺失或无法完整分类")
        settle(gate, hard, revisable)
        if gate.status == "warn" and not gate.blocking_issues and not gate.flagged:
            gate.status = "pass"


def classified_length(
    markdown: str, template: TaskTemplate, rule: BodyLengthRule | None
) -> GateResult:
    """Use the same severity for revision and delivery, including the legacy floor."""
    gate = length_gate(markdown, template, rule=rule)
    classify_gates([gate], minimum_length=template.min_length)
    return gate


def blocking_status(gates: list[GateResult]) -> str:
    blockers = [gate for gate in gates if gate.blocking_issues]
    if any(g.status == "fail" for g in blockers):
        return "fail"
    return "warn" if blockers or any(gate.flagged for gate in gates) else "pass"


def flagged_items(gates: list[GateResult]) -> list[dict[str, str]]:
    """完成记录附带的待核清单：每条注明来自哪道门。"""
    seen: set[str] = set()
    items: list[dict[str, str]] = []
    for gate in gates:
        for message in gate.flagged:
            if message in seen:
                continue
            seen.add(message)
            items.append({"gate": gate.name, "issue": message})
    return items
