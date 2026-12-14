"""Bounded, eligibility-aware evidence clues for specialist methods."""

from __future__ import annotations

import re
from collections import Counter
from typing import Any

from ..guardrails import report_eligible
from ..models import Finding, ResearchResult
from .support import evidence_id

_FIELDS = {
    "metric": "指标",
    "unit": "单位",
    "dataset": "数据集",
    "split": "数据划分",
    "protocol": "评测协议",
    "train_data": "训练数据",
}
_CHECKS = {
    "comparison": "若需比较数值，核对指标方向、单位及实验条件，不能据此排名。",
    "derivation": "核对推导的前提、符号和相邻步骤。",
    "ablation": "核对基线、变体和控制变量，避免把联合改动的影响归给单个因素。",
}
_WRITERS = {"paper_reader", "survey_writer", "research_writer", "peer_reviewer", "synthesizer"}
_SENTENCE = re.compile(r"[。！？!?；;\n]|\.(?!\d)")
_CHANGE = re.compile(
    r"移除|去掉|去除|消融|禁用|关闭|剔除|替换|"
    r"\b(?:remov(?:al|ed?|ing)|ablat(?:ion|ed?|ing)|disabl(?:ed?|ing)|without|w/o)\b",
    re.I,
)
_OUTCOME = re.compile(
    r"下降|降低|提高|提升|不变|增加|减少|上升|退化|改善|"
    r"\b(?:decreas|increas|reduc|degrad|improv|drop|lower|unchanged|worsen)\w*\b",
    re.I,
)
_STEP = re.compile(
    r"代入|化简|变形|求导|两边|由此|可得|推出|推得|因此|"
    r"\b(?:substitut\w*|simplif\w*|differentiating|hence|thus|yields?|implies|obtain\w*)\b",
    re.I,
)
_RELATION = re.compile(r"[\w)}\]]\s*(?:[=≈≤≥⇒]|\\(?:approx|leq|geq|Rightarrow))\s*[\w({\\+-]")


def _candidate(finding: Finding, name: str) -> bool:
    if name == "comparison":
        return finding.quantity is not None and finding.quantity.value is not None
    # Require two signals in one admitted source sentence. A method name in a
    # generated statement or an unrelated neighboring sentence is insufficient.
    first, second = (_CHANGE, _OUTCOME) if name == "ablation" else (_STEP, _RELATION)
    return any(
        first.search(s) and second.search(s) for s in _SENTENCE.split(finding.evidence_quote)
    )


def method_evidence(
    results: list[ResearchResult], specialties: list[str], *, require_corroboration: bool
) -> dict[str, dict[str, Any]]:
    """Count unique candidate evidence IDs, never infer support for the method itself."""
    groups: dict[str, dict[str, Any]] = {}
    for name in _CHECKS:
        if name in specialties:
            groups[name] = {"scope": "clues_only", "eligible_candidates": 0, "sample": []}
    if not groups:
        return {}
    seen: dict[str, set[str]] = {name: set() for name in groups}
    missing: Counter[str] = Counter()
    for result in results:
        for finding in result.findings:
            if not finding.evidence_quote.strip() or not report_eligible(
                finding, require_corroboration=require_corroboration
            ):
                continue
            key = evidence_id(finding)
            for name, group in groups.items():
                if key in seen[name] or not _candidate(finding, name):
                    continue
                seen[name].add(key)
                group["eligible_candidates"] += 1
                if len(group["sample"]) < 6:
                    group["sample"].append(key)
                if name == "comparison":
                    for field in _FIELDS:
                        obj = (
                            finding.quantity if field in {"metric", "unit"} else finding.conditions
                        )
                        if not getattr(obj, field, "").strip():
                            missing[field] += 1
    for group in groups.values():
        group["omitted"] = group["eligible_candidates"] - len(group["sample"])
    if "comparison" in groups:
        groups["comparison"]["unrecorded_counts"] = dict(missing)
    return groups


def evidence_handoff(summary: dict[str, Any], role: str) -> str:
    """Render only fixed guidance and integer counts, never source or generated text."""
    if role != "reflector" and role not in _WRITERS:
        return ""
    lines = []
    for name, check in _CHECKS.items():
        group = summary.get(name)
        if not isinstance(group, dict):
            continue
        count = group.get("eligible_candidates")
        if type(count) is not int or count < 0:
            continue
        lines.append(f"- {check}候选线索 {count} 条。")
        missing = group.get("unrecorded_counts")
        if name == "comparison" and isinstance(missing, dict):
            fields = [
                f"{label}（{n} 条）"
                for key, label in _FIELDS.items()
                if type(n := missing.get(key)) is int and 0 < n <= count
            ]
            if fields:
                lines.append("  已抽取的数值记录中未填字段为" + "、".join(fields) + "。")
    if not lines:
        return ""
    action = (
        "仅当用户要求确有证据缺口且来源范围允许时，提出针对性的补证问题。"
        if role == "reflector"
        else "只采用已核实且与当前结论相关的材料，按实际证据限定表述。"
    )
    return (
        "\n\n专项线索仅供内部定位，不写入正文，不代表方法已经核验。"
        "零条或空字段不能推断论文未报告。" + action + "\n" + "\n".join(lines)
    )
