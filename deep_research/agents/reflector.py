"""Reflector：评估证据是否充分，决定是否继续补洞。"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, cast

from ..config import Settings
from ..guardrails import report_eligible
from ..llm import LLM
from ..models import Reflection, ResearchResult, SubQuestion
from ..observability import Tracer
from ..prompting import leaf_system_prompt
from ..registry import register
from ..workflow import ATTEMPTED_SCRATCH_KEY
from .base import Blackboard, RunContext, effective_require_corroboration
from .intent_router import INTENT_RESOLVED_QUERY_KEY

if TYPE_CHECKING:
    from ..workbench.coverage import CoverageGaps

SYSTEM = (
    "你是研究质检员。结合原始问题、任务交付契约与现有证据摘要，评估证据是否全面、可靠。"
    "重点检查用户点名的必答项与交付契约要求的证据是否已覆盖；方法局限、可比实验条件和独立来源数"
    "只在原始问题或交付契约需要时才算缺口。现有证据已能回答原始问题且覆盖点名必答项时，"
    "判 is_sufficient=true，不为求全追加检索；若不足，指出具体缺口并提出最多 3 个新的子问题以补足。"
    "每个新增子问题必须在 search_queries 中提供对应的简洁学术检索式（键为新增子问题原文）；"
    "通常给出 1–3 组必要的关键词，国际学术主题优先用英文术语，地域及中文专名保留适当原名，"
    "严禁把内部统计数字或任务说明整句当作检索式。"
    "保留明确范围与年份，不把完整问题说明或多个互斥方法塞在一个查询中。"
)

_DIAGNOSTIC_NOISE_RE = re.compile(
    r"：补充证据以解决.*$|已核验的.*?(?:只有|不足).*$|交付要求至少.*$"
)


def _clean_topic_seed(query: str) -> str:
    cleaned = _DIAGNOSTIC_NOISE_RE.sub("", (query or "").strip())
    cleaned = re.sub(
        r"^(?:请(?:你)?|帮我|试着|详细|系统地?|全面地?|用中文|用英文|围绕|针对)\s*",
        "",
        cleaned,
    )
    cleaned = re.sub(
        r"(?:写一份|撰写|生成|整理一份)?(?:中文|英文)?(?:文献综述|研究报告|调研报告|综述)$",
        "",
        cleaned,
    )
    return cleaned.strip(" ，,。！？!?：:;；") or (query or "").strip()[:80]


def _fallback_queries_for_gap(query: str, sub_question_or_gap: str) -> list[str]:
    """Build clean search terms instead of leaking internal count diagnostics to search APIs."""
    seed = _clean_topic_seed(query)
    raw = (sub_question_or_gap or "").strip()
    quoted = [m.strip() for m in re.findall(r"[「“\"]([^」”\"]{2,40})[」”\"]", raw) if m.strip()]
    queries: list[str] = []
    for aspect in quoted[:2]:
        queries.append(f"{seed} {aspect}".strip())
    if re.search(r"局限|反例|边界|风险|开放问题|ablation|limitation", raw, re.I):
        queries.append(f"{seed} limitations ablation failure cases".strip())
    elif re.search(r"对比|比较|基线|benchmark|对照", raw, re.I):
        queries.append(f"{seed} benchmark comparison evaluation".strip())
    elif re.search(r"不同文献|文献只有|来源只有|篇", raw):
        queries.append(f"{seed} survey review".strip())
        queries.append(f"{seed} benchmark comparison".strip())
    else:
        tail = _clean_topic_seed(raw)
        if tail and tail != seed and not re.search(r"已核验|交付要求|补充证据", tail):
            queries.append(tail)
        else:
            queries.append(seed)
    return SubQuestion.clean_search_queries(queries) or [seed]


def _contract_summary(scratch: dict[str, Any]) -> str:
    from ..workbench.contract import contract_from_scratch
    from ..workbench.templates import get_template

    contract = contract_from_scratch(scratch)
    if contract is None:
        return ""
    lines: list[str] = []
    template = get_template(contract.template)
    if template is not None and template.evidence_needs:
        lines.append(f"- 模板取证要求：{template.evidence_needs}")
    named = [
        f"[{item.kind}] {item.label}"
        for item in contract.requested_items
        if item.kind != "overall"
    ]
    if named:
        lines.append(f"- 用户点名必答项：{'；'.join(named[:10])}")
    if contract.focus:
        lines.append(f"- 用户重点关注：{contract.focus[:200]}")
    return "\n".join(lines)


@register("reflector")
class Reflector:
    name: str  # 由 @register 注入

    def __init__(
        self, llm: LLM | None = None, tracer: Tracer | None = None, settings: Settings | None = None
    ) -> None:
        self.llm = cast(LLM, llm)
        self.tracer = cast(Tracer, tracer)
        self.settings = cast(Settings, settings)
        self.system = SYSTEM  # 可被角色卡片覆盖
        self.global_rules: str | None = None

    async def step(self, bb: Blackboard, ctx: RunContext) -> Blackboard:
        self.llm, self.tracer, self.settings = ctx.llm_for(self.name), ctx.tracer, ctx.settings
        self.global_rules = ctx.global_rules
        attempted = bb.scratch.get(ATTEMPTED_SCRATCH_KEY)
        corroboration = effective_require_corroboration(bb, ctx.settings)
        from ..workbench.coverage import coverage_gaps

        effective_query = str(bb.scratch.get(INTENT_RESOLVED_QUERY_KEY) or bb.query)
        gaps = coverage_gaps(
            bb.scratch,
            bb.results,
            effective_query,
            settings_quality=getattr(ctx.settings, "quality", None),
            require_corroboration=corroboration,
        )
        reflection = await self.run(
            effective_query,
            bb.results,
            require_corroboration=corroboration,
            attempted=attempted if isinstance(attempted, dict) else None,
            coverage=gaps,
            contract_notes=_contract_summary(bb.scratch),
            system=ctx.method_prompt(self.name, self.system),
        )
        bb.reflections.append(reflection)
        return bb

    async def run(
        self,
        query: str,
        results: list[ResearchResult],
        *,
        require_corroboration: bool | None = None,
        attempted: dict[str, int] | None = None,
        coverage: CoverageGaps | None = None,
        contract_notes: str = "",
        system: str | None = None,
    ) -> Reflection:
        self.tracer.emit("REFLECTOR", "start", "评估证据是否充分…")
        corroboration = (
            self.settings.require_corroboration
            if require_corroboration is None
            else require_corroboration
        )
        user = (
            f"原始问题：{query}\n\n现有发现：\n"
            f"{_digest(results, require_corroboration=corroboration)}"
        )
        if contract_notes:
            user += f"\n\n任务交付与必答项契约（检查现有证据是否覆盖）：\n{contract_notes}"
        fruitless = _fruitless(results, attempted, require_corroboration=corroboration)
        if fruitless:
            user += (
                "\n\n已研究但未得到合格发现的子问题（不要原样重提；如确有必要，"
                "请换一个检索角度或更具体的表述）：\n" + "\n".join(f"- {q}" for q in fruitless)
            )
        if coverage is not None and coverage.open:
            from ..workbench.coverage import gap_prompt

            user += gap_prompt(coverage)
        reflection = await self.llm.parse(
            leaf_system_prompt(system or self.system, self.global_rules), user, Reflection
        )
        if coverage is not None and coverage.open:
            reflection.is_sufficient = False
            reflection.gaps = list(dict.fromkeys([*coverage.gaps, *reflection.gaps]))
            if not reflection.new_sub_questions:
                # A missing rescue plan must not turn a measured gap into
                # success. Supply bounded, gap-directed work for this round.
                reflection.new_sub_questions = [
                    f"{query}：补充证据以解决{gap}" for gap in coverage.gaps[:3]
                ]
            self.tracer.emit(
                "REFLECTOR",
                "info",
                "交付要求尚未满足，继续补洞：" + "；".join(coverage.gaps),
                data={"coverage": coverage.metrics},
            )
        if reflection.is_sufficient:
            self.tracer.emit("REFLECTOR", "info", "证据充分，进入综合")
        else:
            reflection.new_sub_questions = reflection.new_sub_questions[:3]
            for sq in reflection.new_sub_questions:
                existing = SubQuestion.clean_search_queries(reflection.search_queries.get(sq, []))
                existing = [
                    q for q in existing if not _DIAGNOSTIC_NOISE_RE.search(q)
                ]
                if not existing:
                    existing = _fallback_queries_for_gap(query, sq)
                reflection.search_queries[sq] = existing
            self.tracer.emit(
                "REFLECTOR",
                "info",
                f"仍有缺口，新增 {len(reflection.new_sub_questions)} 个子问题",
                data={"gaps": reflection.gaps, "new_sub_questions": reflection.new_sub_questions},
            )
        return reflection


def _digest(
    results: list[ResearchResult],
    limit: int = 40,
    *,
    require_corroboration: bool = False,
    per_question: int = 5,
) -> str:
    """按子问题分组的发现摘要。

    旧实现把全部发现摊平后截断前 ``limit`` 条：发现一多，排在后面的子问题
    整组被截掉，Reflector 会误以为那些方向「还没有证据」而重复补洞。分组后
    每个子问题都保证出现，且带上合格发现总数，截断只发生在组内。
    """
    groups: dict[str, list[str]] = {}
    group_sources: dict[str, set[str]] = {}
    all_sources: set[str] = set()
    for result in results:
        statements = groups.setdefault(result.sub_question, [])
        urls = group_sources.setdefault(result.sub_question, set())
        for f in result.findings:
            if not report_eligible(f, require_corroboration=require_corroboration):
                continue
            urls.add(f.source_url)
            all_sources.add(f.source_url)
            meta: list[str] = []
            if f.entity:
                meta.append(f.entity)
            if f.conditions and f.conditions.dataset:
                meta.append(f.conditions.dataset)
            prefix = f"[{' | '.join(meta)}] " if meta else ""
            statements.append(f"{prefix}{f.statement}")
    groups = {question: items for question, items in groups.items() if items}
    if not groups:
        return "（暂无发现）"
    # 组内配额：总量不超过 limit，但每组至少 1 条。
    quota = max(1, min(per_question, limit // len(groups)))
    blocks: list[str] = [f"（累计覆盖独立文献 URL {len(all_sources)} 篇）"]
    for question, statements in groups.items():
        shown = statements[:quota]
        src_count = len(group_sources.get(question, ()))
        header = f"■ {question}（合格发现 {len(statements)} 条，来自 {src_count} 篇来源）"
        lines = [f"- {statement}" for statement in shown]
        if len(statements) > len(shown):
            lines.append(f"- …另有 {len(statements) - len(shown)} 条未列出")
        blocks.append("\n".join([header, *lines]))
    return "\n".join(blocks)


def _fruitless(
    results: list[ResearchResult],
    attempted: dict[str, int] | None,
    *,
    require_corroboration: bool = False,
) -> list[str]:
    """研究过但没有任何可进报告发现的子问题。"""
    if not attempted:
        return []
    productive = {
        result.sub_question
        for result in results
        if any(
            report_eligible(f, require_corroboration=require_corroboration) for f in result.findings
        )
    }
    return [question for question in attempted if question not in productive]
