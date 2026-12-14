"""Planner：把研究问题拆解为若干可独立检索的子问题（可带依赖关系）。"""

from __future__ import annotations

from typing import cast

from pydantic import BaseModel, Field, ValidationError, field_validator

from ..config import Settings
from ..domain_profile import HSI_PROFILE, stored_domain_profile
from ..generation_policy import generation_options
from ..intent import rules as intent_rules
from ..intent.types import IntentSlots
from ..llm import LLM
from ..models import ResearchPlan, SubQuestion
from ..observability import Tracer
from ..prompting import leaf_system_prompt
from ..registry import register
from ..report.hsi_tables import hsi_table_schemas
from .base import Blackboard, RunContext
from .intent_router import (
    INTENT_POLICY_KEY,
    INTENT_RESOLVED_QUERY_KEY,
    INTENT_ROUTE_KEY,
    INTENT_SCRATCH_KEY,
    INTENT_SLOTS_KEY,
    INTENT_SUB_QUESTION_KEY,
)

SEARCH_QUERY_BASE = (
    "search_queries 是实际发送给搜索引擎的检索式。通常用 1–3 条简洁、互补的关键词组，"
    "不要把长问句、回答格式说明或所有细节塞进一个查询。"
    "国际学术主题优先使用通行的英文术语；地域性事务和中文专名保留合适的中文关键词。"
    "明确指定的年份、地域、对象与任务范围不能丢失；不同具名方法需要分别检索时分成不同查询，"
    "不要把它们强行组合成必须同时出现的条件，不猜论文标题、作者或 DOI。"
)

SEARCH_QUERY_BOUNDARY = (
    "问题涉及方法比较、方案选型、综述或结论可靠性时，再安排一组检索适用边界、消融或失效情形的检索式"
    "（如 limitations / ablation / failure cases）；单点事实或定义类问题不加。"
)

SEARCH_QUERY_RULES = SEARCH_QUERY_BASE + SEARCH_QUERY_BOUNDARY

SYSTEM = (
    "你是一名资深研究规划师。把用户的研究问题拆解为若干互补、可独立检索的子问题，"
    "按问题所属文体覆盖核心维度（如学术综述与课题探索聚焦问题定义与理论脉络、方法分类学、"
    "同基准可比实验证据、局限/失效边界与开放问题；方法或工程选型聚焦核心机制权衡、性能与资源开销、"
    "适用条件与迁移风险；事实核查聚焦原始出处、成立条件与反证），避免套用空泛商业竞品八股，子问题之间尽量不重叠。"
    "若某子问题必须先得到另一子问题的检索结果才能展开（例如先确定主流框架，再逐一比较其取舍），"
    "在其 depends_on 中填写所依赖子问题的序号（基于本次输出列表的 0 起始下标）；无依赖则留空。"
    "依赖关系应尽量简单且无环。"
    "question 保留完整的研究问题与条件；每个子问题另外给出 search_queries。"
    + SEARCH_QUERY_RULES
)

_TEMPLATE_PLANNING_HINTS: dict[str, str] = {
    "litReview": (
        "当前交付为学术文献综述：子问题应按技术分类学脉络、相同数据集/协议下的横向实验对比、"
        "代表性方法的假设与失效边界及未决开放问题展开，不要拆成商业市场趋势。"
    ),
    "autoResearch": (
        "当前交付为课题深度调研：子问题应围绕核心科学/工程瓶颈、候选技术路线的机制异同、"
        "关键实证指标与成立条件、以及已知反例与待验证风险展开。"
    ),
    "slides": (
        "当前交付为研究汇报幻灯片：子问题应聚焦结论清晰的核心机制、关键定量对照证据与明确适用边界。"
    ),
    "mindmap": (
        "当前交付为结构化知识导图：子问题应按正交层级分支（概念框架、方法谱系、关键证据、边界问题）拆解。"
    ),
}


class SearchQueryPlan(BaseModel):
    search_queries: list[str] = Field(min_length=1, description="本轮问答实际检索的关键词组")

    @field_validator("search_queries")
    @classmethod
    def clean_queries(cls, queries: list[str]) -> list[str]:
        cleaned = SubQuestion.clean_search_queries(queries)
        if not cleaned:
            raise ValueError("检索计划必须包含非空检索式")
        return cleaned


async def plan_search_queries(query: str, ctx: RunContext) -> list[str]:
    """Apply research query planning to one QA turn without expanding its scope."""
    llm = ctx.llm_for("planner")
    plan = await llm.parse(
        leaf_system_prompt(
            "为本轮学术问答规划检索式，不拆解为新的研究任务，也不生成答案。"
            "问题包含前文指代时，结合给出的原问题理解当前所问对象。"
            + SEARCH_QUERY_BASE,
            ctx.global_rules,
        ),
        f"【本轮检索问题】\n{query}",
        SearchQueryPlan,
        **generation_options(llm, "search_query"),
    )
    return plan.search_queries


_HSI_WORKFLOW = "hsi_review"
_HSI_ANSWER_MODES = frozenset(
    {
        "literature_review",
        "method_comparison",
        "benchmark_survey",
        "reproducibility_check",
        "dataset_discovery",
    }
)


def _hsi_schema_contract() -> str:
    """Render the code-owned HSI report schema as a Planner-only contract.

    The Planner can use this to target evidence collection, but it never owns
    table values.  Keeping the text derived from ``hsi_table_schemas`` makes a
    schema change fail loudly in prompt-focused tests instead of silently
    leaving the planning instructions stale.
    """
    lines = [
        "HSI 结构化报告策略（表格由代码按固定 schema 渲染，不能由模型自由生成）：",
        "规划检索问题时覆盖下列四张表所需的证据；只记录来源明确报告的字段，缺失值保留为未报告，不补猜。",
    ]
    for table in hsi_table_schemas():
        columns = ", ".join(
            f"{column.key}（{column.label}）" + (f" [{column.unit}]" if column.unit else "")
            for column in table.columns
        )
        lines.append(f"- {table.id}（{table.title}）：{columns}")
    lines.extend(
        (
            "数值必须连同数据集、波段/光谱范围、场景、采集方式、划分和评测 protocol 等条件检索；",
            "区分同一 work 与独立 work、同组与非同组、预印本与同行评审，并显式保留冲突；"
            "不要把伪双源当作独立印证。",
            "Planner 只拆分可检索的证据问题，不输出表格、数字或未经来源支持的列值。",
        )
    )
    return "\n".join(lines)


def _is_hsi_context(bb: Blackboard) -> bool:
    """Return whether the checkpoint explicitly selects the HSI report path."""
    if stored_domain_profile(bb.scratch) == HSI_PROFILE:
        return True
    if bb.scratch.get("requested_workflow") == _HSI_WORKFLOW:
        return True

    effective_query = str(bb.scratch.get(INTENT_RESOLVED_QUERY_KEY) or bb.query or "")
    has_hsi_qualifier = intent_rules.has_hsi_domain_qualifier(effective_query)

    policy = bb.scratch.get(INTENT_POLICY_KEY)
    if isinstance(policy, dict):
        if policy.get("workflow") == _HSI_WORKFLOW:
            return True
        if policy.get("answer_mode") in _HSI_ANSWER_MODES and has_hsi_qualifier:
            return True

    route = bb.scratch.get(INTENT_ROUTE_KEY)
    if isinstance(route, dict) and route.get("applied") is True:
        if route.get("workflow") == _HSI_WORKFLOW:
            return True
        nested_policy = route.get("execution_policy")
        if isinstance(nested_policy, dict):
            if nested_policy.get("workflow") == _HSI_WORKFLOW:
                return True
            if nested_policy.get("answer_mode") in _HSI_ANSWER_MODES and has_hsi_qualifier:
                return True

    return False


@register("planner")
class Planner:
    name: str  # 由 @register 注入

    def __init__(
        self, llm: LLM | None = None, tracer: Tracer | None = None, settings: Settings | None = None
    ) -> None:
        # 依赖可选：经注册表无参构造时为 None，step() 时从 RunContext 绑定；经 orchestrator
        # 直接构造时照旧传入。属性按非 Optional 标注——使用前必经 step/构造绑定真实依赖。
        self.llm = cast(LLM, llm)
        self.tracer = cast(Tracer, tracer)
        self.settings = cast(Settings, settings)
        self.system = SYSTEM  # 可被角色卡片的 system_prompt 覆盖（数据驱动角色）
        self.global_rules: str | None = None

    async def step(self, bb: Blackboard, ctx: RunContext) -> Blackboard:
        self.llm, self.tracer, self.settings = ctx.llm_for(self.name), ctx.tracer, ctx.settings
        self.global_rules = ctx.global_rules
        # 意图路由给出的子问题预算。它由 API 层的全局预路由写入 checkpoint；直接
        # 入口也会在运行前补判，确保所有工作流共享同一份策略快照。写入前已与用户
        # 配置取过 min。
        # 这里再做一次 `< limit` 校验：这个键来自 checkpoint，可能被旧版本或
        # 手工编辑写脏，预算只能收紧的不变量不该依赖写入方全都守规矩。
        limit = self.settings.max_sub_questions
        policy = bb.scratch.get(INTENT_POLICY_KEY)
        if isinstance(policy, dict):
            policy_budget = policy.get("max_sub_questions")
            if (
                isinstance(policy_budget, int)
                and not isinstance(policy_budget, bool)
                and policy_budget >= 1
            ):
                limit = min(limit, policy_budget)
        budget = bb.scratch.get(INTENT_SUB_QUESTION_KEY)
        if isinstance(budget, int) and not isinstance(budget, bool) and 1 <= budget < limit:
            limit = budget
        # 多轮追问的原文（「那第二个呢」）无法独立检索，必须用消解后的完整问题。
        query = bb.scratch.get(INTENT_RESOLVED_QUERY_KEY) or bb.query
        user_constraints, policy_notes = self._split_constraints(bb)
        bb.plan = await self.run(
            str(query),
            max_sub_questions=limit,
            constraints=user_constraints,
            policy_notes=policy_notes,
            evidence_needs=self._evidence_needs(bb),
            genre_hint=self._genre_hint(bb),
            system=ctx.method_prompt(self.name, self.system),
        )
        return bb

    @staticmethod
    def _genre_hint(bb: Blackboard) -> str:
        from ..workbench.contract import contract_from_scratch

        contract = contract_from_scratch(bb.scratch)
        if contract is not None and contract.template in _TEMPLATE_PLANNING_HINTS:
            return _TEMPLATE_PLANNING_HINTS[contract.template]
        return ""

    @staticmethod
    def _evidence_needs(bb: Blackboard) -> str:
        """交付物各章节需要的证据类型（模板自带），没有任务契约的普通研究为空。

        规划者此前不知道交付物有「方法对比」「开放问题」这些章节，子问题只覆盖现状与方法；
        写作者到了这几节没有素材，只能归纳，核验未通过的段落也集中在这里。
        """
        from ..workbench.contract import contract_from_scratch
        from ..workbench.templates import get_template

        contract = contract_from_scratch(bb.scratch)
        template = get_template(contract.template) if contract is not None else None
        return template.evidence_needs if template is not None else ""

    @staticmethod
    def _split_constraints(bb: Blackboard) -> tuple[str, str]:
        """将用户明确槽位约束与系统内部调度策略分离，避免内部代号混充用户原话。"""
        user_pieces: list[str] = []
        policy_pieces: list[str] = []
        raw_slots = bb.scratch.get(INTENT_SLOTS_KEY)
        if not isinstance(raw_slots, dict):
            raw_intent = bb.scratch.get(INTENT_SCRATCH_KEY)
            if isinstance(raw_intent, dict):
                candidate = raw_intent.get("slots")
                if isinstance(candidate, dict):
                    raw_slots = candidate
        if isinstance(raw_slots, dict):
            try:
                slots = IntentSlots.model_validate(raw_slots)
            except ValidationError:
                pass
            else:
                if not slots.is_empty():
                    user_pieces.append(slots.describe())

        policy = bb.scratch.get(INTENT_POLICY_KEY)
        if isinstance(policy, dict):
            answer_mode = policy.get("answer_mode")
            source_strategy = policy.get("source_strategy")
            freshness = policy.get("freshness")
            if isinstance(answer_mode, str) and answer_mode:
                policy_pieces.append(f"回答模式：{answer_mode}")
            if isinstance(source_strategy, str) and source_strategy:
                policy_pieces.append(f"检索策略：{source_strategy}")
            if isinstance(freshness, str) and freshness and freshness != "any":
                policy_pieces.append(f"时效要求：{freshness}")
        if _is_hsi_context(bb):
            policy_pieces.append(_hsi_schema_contract())
        return "；".join(user_pieces), "；".join(policy_pieces)

    @staticmethod
    def _constraints(bb: Blackboard) -> str:
        """把意图槽位与生效策略渲染成完整约束快照（保留向后兼容单字符串视图）。"""
        user_part, policy_part = Planner._split_constraints(bb)
        return "；".join(part for part in (user_part, policy_part) if part)

    async def run(
        self,
        query: str,
        *,
        max_sub_questions: int | None = None,
        constraints: str = "",
        policy_notes: str = "",
        evidence_needs: str = "",
        genre_hint: str = "",
        system: str | None = None,
    ) -> ResearchPlan:
        limit = max_sub_questions or self.settings.max_sub_questions
        self.tracer.emit("PLANNER", "start", "拆解研究问题…")
        constraint_block = (
            f"\n\n用户明确给出的约束（拆解时必须遵守，不要扩大范围）：\n{constraints}"
            if constraints
            else ""
        )
        policy_block = (
            f"\n\n执行与领域取证策略（系统调度口径，非用户新增主题）：\n{policy_notes}"
            if policy_notes
            else ""
        )
        needs_block = (
            f"\n\n交付物的取证需要（安排子问题时覆盖到，不扩大研究范围）：\n{evidence_needs}"
            if evidence_needs
            else ""
        )
        base_system = system or self.system
        if genre_hint:
            base_system += f"\n{genre_hint}"
        plan = await self.llm.parse(
            leaf_system_prompt(base_system, self.global_rules),
            (
                f"研究问题：{query}{constraint_block}{policy_block}{needs_block}"
                f"\n\n请给出不超过 {limit} 个子问题。"
            ),
            ResearchPlan,
        )
        plan.sub_questions = plan.sub_questions[:limit]
        # 清洗依赖：剔除越界 / 自环 / 重复（基于截断后的子问题数量）
        n = len(plan.sub_questions)
        for i, sq in enumerate(plan.sub_questions):
            sq.depends_on = [d for d in dict.fromkeys(sq.depends_on) if 0 <= d < n and d != i]
        self.tracer.emit(
            "PLANNER",
            "info",
            f"拆解出 {len(plan.sub_questions)} 个子问题",
            data={"sub_questions": [s.question for s in plan.sub_questions]},
        )
        return plan
