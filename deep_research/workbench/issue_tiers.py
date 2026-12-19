"""交付剩余问题的唯一分级表：硬门 / 可修订 / 建议。

修订轮次用尽后仍残留的问题分三级：

* 硬门（hard）——引用越界或未知编号、正文数值在证据中无依据、算式错误、统计数值
  绑定不一致、正文/证据/核验规则版本冲突、文件损坏或不可读、权限与地名边界、
  必需验收记录缺失、终稿未经任何核验、正文为空或整篇只剩素材摘要。任务停在
  ``needs_review``，正式文件（HTML/DOCX/PDF）不生成。
* 可修订（revisable）——逐段支持关系判定不支持/存疑、摘录与句子对齐不足、公式核对
  不一致、核验调用失败导致该段未核验、评审结构与覆盖、导图节点证据、修订记录
  中的剩余问题、章节结构缺失、用户点名要求/指定材料/逐篇文献/表格范围的逐项覆盖缺口等。任务完成（``done``），正式文件照常生成，受影响
  段落原文保留并追加 ``〔待核：原因〕``，全部条目附在完成记录的 ``flagged`` 中。
* 建议（advisory）——文体类代码，沿用 ``gate_classification.STYLE_CODES``。

排版问题不是硬门：正文里没有数学标记的公式写法、交付文件里残留的公式语法，交付出口会
排成公式或按原文字符显示（``math_residual.settle_prose_math``），仍剩下的只标注待核。
线上审计（2026-11-21）里这一项是近期拦下交付最多的硬门，而它既不涉及事实也不涉及文件完整性。

分级处理的是「修了仍没修好」的剩余问题，不是问题的第一道处理。写作者在分级之前先收尾：
修订用尽后仍未获证据支持、且能定位到单个段落的内容整段撤回（``prose_edit.withdraw_units``，
质量策略 ``withdraw_unresolved``，默认开启），终稿复核删去个别引用或数值有问题的段落后
其余通过也照常交付。所以到这里还剩下的，是撤回解决不了的问题——缺章节、任务要求未覆盖、
表格结构、核验自身没跑完的段落、核验模型判为支持但所选摘录对不上的段落（内容未必无据，
不撤回）——以及关闭撤回时保留下来的待核段落。

分级只按检查器给出的问题代码、门名与记录结构判断，不做关键词匹配；
未登记的代码、门与无法解析的记录一律按硬门处理（宁可多停一次，也不放过事实问题）。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .gates import GateResult

# 只有这些代码的段落在终稿中原文保留并标注待核；段内数值仍须在已核验素材中找到。
REVISABLE_VALIDATION_CODES = frozenset({"uncited_paragraph"})

# 终稿逐段支持关系核验（prose_review.check_findings）中可修订的代码；
# 其余代码（记录过期、覆盖不全、统计绑定、诊断摘录、待机械修订等）是硬门。
REVISABLE_PROSE_CODES = frozenset(
    {
        "unsupported",  # 模型判定不支持或存疑，含核验调用失败导致的未核验
        "translation_unchecked",
        "misclassified_comparison",
        "misclassified_number",
        "evidence_scope",
        "alignment",
        "record_issue",  # 公式、全文核查与字段缺失说明
        "missing_translation",
        "missing_abstract_source",
        "peer_review",
    }
)

# 终稿核验中仅作兼容说明的建议级代码：既不进 blocking_issues（硬门），也不进 flagged（待核）。
ADVISORY_PROSE_CODES = frozenset({"legacy_policy"})

# 导图节点核对（mindmap_contract.checked_review_findings）中可修订的代码。
REVISABLE_NODE_CODES = frozenset(
    {"structure", "node_unsupported", "node_evidence_scope", "node_unverified_fact", "node_record"}
)

# 学术检查中非文体、但也不涉及事实真伪的代码：来源覆盖、时效与局限说明。
REVISABLE_SCHOLARLY_CODES = frozenset(
    {"duplicate-source", "citation-shortfall", "recency-gap", "missing-limitations"}
)

# 整门可修订：结构、评审格式、检索充分性与终稿中保留的未引用段落，均不改变任何已核验事实。
REVISABLE_GATES = frozenset(
    {
        "structure",
        "structured_content",
        "review",
        "research_sufficiency",
        "research_progress",
        "uncited_paragraphs",
        # 有步骤被隔离失败：交付照常，缺口写进待核清单（见 publish.build_bundle）。
        "workflow_steps",
    }
)

# 公式写法类代码：排版问题，标注待核，不拦截交付。
MATH_MARKUP = "math_markup"  # 正文里的公式写法没有数学标记
MATH_RESIDUAL = "math_residual"  # 交付文件里残留未排版的公式语法
QUOTE_EXCLUDED = "quote_excluded"  # 超长摘录未进入交付物（quote_recovery.quote_length_findings）

# 逐条问题记录门：门名 → 可修订代码。
_FINDING_GATES = {
    "citation": frozenset({"citation_shortfall", "retrieval_shortfall"}),
    "prose_evidence": REVISABLE_PROSE_CODES,
    "node_evidence": REVISABLE_NODE_CODES,
    "scholarly": REVISABLE_SCHOLARLY_CODES,
    # 表格逐格支持判定与正文段落同级；表格未渲染、内容被改写、依据越界等结构问题仍是硬门
    "table_evidence": frozenset({"cell_unsupported"}),
    # 裸 HTML、页内锚点、未闭合代码块、图数不一致、文件自检失败仍是硬门
    "markdown": frozenset({MATH_MARKUP}),
    "consistency": frozenset({MATH_RESIDUAL}),
    # 引文超长：未进入交付物的超长摘录（重新核验未成功、或来源未被正文引用）只标注；
    # 被正文引用的超长引文（quote_overlong_cited）仍是硬门。
    # 见 quote_recovery.quote_length_findings。
    "evidence_quote_length": frozenset({QUOTE_EXCLUDED}),
    # 覆盖类：用户点名要求、指定材料、逐篇文献覆盖、表格范围的逐项缺口不涉及事实真伪，
    # 用户要求未核对也标注待核；冻结要求被改动、逐篇材料记录无法核对、
    # 材料登记整份丢失仍是硬门（代码 requirement_record / material_registry /
    # coverage_record 不在可修订集合内）。
    "user_requirements": frozenset({"requirement_gap", "requirement_unchecked"}),
    "provided_corpus": frozenset({"material_gap"}),
    "review_coverage": frozenset({"coverage_gap"}),
    "table_scope": frozenset({"table_scope_gap"}),
}

_ADVISORY_FINDING_GATES = {
    "prose_evidence": ADVISORY_PROSE_CODES,
}


def _finding_codes(gate: GateResult) -> dict[str, set[str]] | None:
    """消息 → 代码集合；记录缺失或任一条无法解析时返回 None（整门按硬门）。"""
    findings = gate.metrics.get("findings")
    if not isinstance(findings, list):
        return None
    codes: dict[str, set[str]] = {}
    for item in findings:
        if (
            not isinstance(item, dict)
            or not isinstance(item.get("code"), str)
            or not isinstance(item.get("message"), str)
            or not item["message"]
        ):
            return None
        codes.setdefault(item["message"], set()).add(item["code"])
        codes.setdefault("（建议）" + item["message"], set()).add(item["code"])
    return codes


def _record_trusted(gate: GateResult) -> bool:
    """核验记录与当前正文绑定且确实经过模型核验，逐条分级才有意义。"""
    if gate.name == "prose_evidence":
        return (
            gate.metrics.get("review_bound") is True
            and gate.metrics.get("method") != "not_reviewed"
        )
    if gate.name == "node_evidence":
        return gate.metrics.get("review_bound") is True
    return True


def split_blocked(gate: GateResult, blocked: list[str]) -> tuple[list[str], list[str]]:
    """把一道门的非建议问题分成（硬门, 可修订）。"""
    if not blocked:
        return [], []
    peer_scope = gate.name == "review_coverage" and gate.metrics.get("scope") == "peer_review"
    if gate.name in _FINDING_GATES and not peer_scope:
        codes = _finding_codes(gate)
        if codes is None or not _record_trusted(gate):
            return list(blocked), []
        allowed = _FINDING_GATES[gate.name]
        advisory = _ADVISORY_FINDING_GATES.get(gate.name, frozenset())
        non_advisory = [m for m in blocked if not (codes.get(m) and codes[m] <= advisory)]
        hard = [m for m in non_advisory if not codes.get(m) or not codes[m] <= (allowed | advisory)]
        return hard, [m for m in non_advisory if m not in hard]
    revisable_gate = (
        gate.name in REVISABLE_GATES
        or (gate.name == "figure_evidence" and gate.status == "warn")
        or (gate.name == "analysis" and gate.status == "warn")
        # 幻灯片 warn 只含要点密度、讲稿与时长等版式问题（图表与数据不一致时为 fail，仍是硬门）。
        # 第十四轮线上幻灯片正文与 PPTX 均已生成，仅因 3 页要点偏密、1 页缺备注停在待复核。
        or (gate.name == "slides" and gate.status == "warn")
        or (gate.name == "review_coverage" and gate.metrics.get("scope") == "peer_review")
        # 部分子问题未完成、其余有可用证据：标注缺口后交付，缺乏可用证据仍是硬门。
        or (
            gate.name == "source_processing"
            and gate.status == "warn"
            and gate.metrics.get("partial") is True
        )
    )
    # 没有具体问题文本的失败（只剩兜底说明）无法定位，按硬门处理。
    if revisable_gate and gate.issues:
        return [], list(blocked)
    return list(blocked), []


def split_revision(remaining: list[str], malformed: bool) -> tuple[list[str], list[str]]:
    """修订记录的剩余问题：结构完整时可修订；记录缺失或无法分类时是硬门。"""
    return (list(remaining), []) if malformed else ([], list(remaining))


def hard_issues(gate: GateResult) -> list[str]:
    """不改动门记录，只取出其中的硬门问题（用于决定是否拒绝正式导出）。"""
    blocked = gate.issues or [f"交付检查 {gate.name} 尚未通过"]
    return split_blocked(gate, blocked)[0]


def revisable_code(gate_name: str, code: Any) -> bool:
    allowed = _FINDING_GATES.get(gate_name)
    return allowed is not None and isinstance(code, str) and code in allowed


__all__ = [
    "ADVISORY_PROSE_CODES",
    "MATH_MARKUP",
    "MATH_RESIDUAL",
    "REVISABLE_GATES",
    "REVISABLE_NODE_CODES",
    "REVISABLE_PROSE_CODES",
    "REVISABLE_SCHOLARLY_CODES",
    "REVISABLE_VALIDATION_CODES",
    "hard_issues",
    "revisable_code",
    "split_blocked",
    "split_revision",
]
