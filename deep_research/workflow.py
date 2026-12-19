"""声明式工作流：把「控制流」从编排器代码变成可声明、可路由、可运行时生成的数据。

一个 Workflow 是一串 Step；引擎顺序解释每个 Step，对同一块 Blackboard 逐步加工。
两类控制原语覆盖了原编排器写死的全部逻辑：
  - 普通 step：调用一个角色的 step(bb, ctx)
  - loop step：带 reflect/research 的「评估→补洞」循环（原 max_rounds 循环）

新增角色无需改引擎：只要它已注册，在 steps 里写上名字即可被调度。
不同任务类型走不同流程：在 workflows/ 里声明不同的 Workflow 即可（见 L2 路由）。
运行时动态组队：Coordinator 角色可生成一个 Workflow 交给引擎执行（见 L3）。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from copy import deepcopy
from typing import TYPE_CHECKING, Any, Literal
from uuid import uuid4

from pydantic import BaseModel, Field

from .execution_policy import TaskYield, automatic_retry_blocked
from .guardrails import ClaimConsistencyVerifier, report_eligible, verify_claim_consistency
from .models import ResearchResult, SubQuestion
from .orchestration import (
    OrchestrationRuntime,
    RunStatus,
    StepRun,
    StepStatus,
    WorkflowEdge,
    WorkflowNode,
    WorkflowRun,
)
from .orchestration.blackboard import (
    GraphBlackboard,
    carry_committed_progress,
    commit_blackboard,
    merge_parallel_value,
    result_fingerprint,
)
from .orchestration.dispatch import GraphSchedule, restored_linear_steps
from .orchestration.graph_checkpoint import GRAPH_STATE_KEY, GraphJournal, read_graph_state
from .orchestration.graph_execution import GraphExecutor
from .orchestration.graph_recovery import CONDITIONS_SKIP_REASON, committed_nodes
from .orchestration.methods import invoke_role
from .orchestration.team_progress import TeamInput, TeamJournal, TeamSlot
from .persistence.repository import LeaseLostError
from .prompting import load_global_rules
from .registry import available, create
from .research_progress import ResearchProgressError
from .workbench.roles import WORKBENCH_WRITER_ROLES

# 成功收尾但有步骤被隔离失败时，失败步骤的显示名列表（见 WorkflowEngine._run_output）。
FAILED_STEPS_KEY = "failed_steps"

if TYPE_CHECKING:
    # 仅类型注解需要（本模块所有用法都在 `from __future__ import annotations` 的注解里）。
    # 放到 TYPE_CHECKING 下可切断 workflow → agents 包 → coordinator → workflow 的运行期循环导入。
    from .agents.base import Agent, Blackboard, RunContext
    from .token_budget import TokenBudget


class Step(BaseModel):
    """单个工作流步骤。

    kind="agent"：执行 `agent` 命名的角色一次。
    kind="reflect_loop"：用 `reflector` 评估，不充分则把新子问题交给 `researcher`
        再研究，最多 `max_rounds` 轮（复刻原编排器的反思补洞循环）。
    """

    kind: str = "agent"
    agent: str = ""  # kind="agent" 时：角色名
    reflector: str = "reflector"  # kind="reflect_loop" 时：评估角色名
    researcher: str = "researcher"  # kind="reflect_loop" 时：补洞研究角色名
    max_rounds: int | None = None  # None＝用 settings.max_rounds
    aggregator: str = "aggregator"  # kind="team_fanout" 时：归并各团队结果的角色名
    max_teams: int | None = None  # kind="team_fanout" 时：最多并行的子团队数（None＝不限）
    timeout_seconds: float | None = Field(None, gt=0, le=3600)
    max_attempts: int = Field(1, ge=1, le=10)
    retry_backoff: float = Field(0.5, ge=0, le=60)
    failure_policy: Literal["continue", "fail_fast"] = "continue"
    fallback_agent: str | None = None
    # Planner-driven adapters can carry declarative operation metadata without
    # changing the legacy agent fields.  The workflow engine treats this as
    # opaque data and never executes values from it as shell text.
    metadata: dict[str, Any] = Field(default_factory=dict)


class Workflow(BaseModel):
    name: str
    description: str = ""
    steps: list[Step] = Field(default_factory=list)
    nodes: list[dict] = Field(default_factory=list)
    edges: list[dict] = Field(default_factory=list)


# 自组合流程的硬上限：防止 LLM 生成超长流程烧 token，并与「可证终止」挂钩。
MAX_GENERATED_STEPS = 8
# 重试预算的硬上限：Step 字段本身允许 max_attempts≤10、retry_backoff≤60，
# 若不在校验期约束，生成/自建流程可合法产出单步小时级的最坏指数退避。
MAX_STEP_ATTEMPTS = 5
MAX_TOTAL_BACKOFF_SECONDS = 120.0
# 能产出报告的终端角色：预算耗尽时仍会执行这些步骤，保证尽力而为的报告。
_TERMINAL_ROLES = {"synthesizer", "aggregator", *WORKBENCH_WRITER_ROLES}
# 角色请求提前终止的黑板标记：任一角色把它设为真值，引擎即跳过后续非终端步骤。
# 通用原语而非「意图专用」——引擎不需要知道谁因为什么要求停下（当前使用方是
# IntentRouter 的风险拒识；将来的合规/配额检查可复用同一机制）。角色在设置它
# 之前必须自行产出 bb.report，否则 require_report 会判定运行失败。
HALT_SCRATCH_KEY = "_halt"
HALT_REASON_KEY = "_halt_reason"
# Intent routing writes a serializable execution policy into the checkpoint.  The
# engine deliberately treats this as an optional, duck-typed contract so old
# checkpoints and custom callers remain valid even when the intent package is
# disabled or unavailable.
INTENT_POLICY_SCRATCH_KEY = "intent_execution_policy"
# {子问题: 已验证发现数}：本次运行研究过的全部子问题（含零发现），由 Researcher 写入，
# 供反思循环去重、供 Reflector 看到「试过但无果」的方向。
ATTEMPTED_SCRATCH_KEY = "attempted_sub_questions"
# A generated linear subflow is part of the parent run once its coordinator
# returns a validated definition.  These two markers let a parent checkpoint
# resume the definition and its committed prefix without re-requesting it.
COMPOSED_WORKFLOW_READY_KEY = "_composed_workflow_ready"
COMPOSE_PROGRESS_KEY = "_compose_progress"
# 子团队默认内部流程：在隔离子黑板上对其 focus 做一次检索（可被 SubTask.steps 覆盖）。
_DEFAULT_TEAM_STEPS = [Step(kind="agent", agent="researcher")]
_MISSING = object()


def _policy_limit(bb: Blackboard, field: str, default: int) -> int:
    """Return a policy limit that can only tighten the caller's default."""
    raw = bb.scratch.get(INTENT_POLICY_SCRATCH_KEY)
    if not isinstance(raw, dict):
        return default
    value = raw.get(field)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    candidate = int(value)
    if candidate < 0:
        return default
    return min(default, candidate)


def _merge_parallel_sequence(base: list[Any], current: list[Any], branch: list[Any]) -> list[Any]:
    if branch == base:
        return current
    if len(branch) < len(base):
        additions = current[len(base) :] if current[: len(base)] == base else []
        return [*deepcopy(branch), *deepcopy(additions)]

    if branch[: len(base)] != base:
        if current[: len(base)] == base:
            # current 未动基线：branch 的改写整体生效，仅需保留 current 的追加段。
            return [*deepcopy(branch), *deepcopy(current[len(base) :])]
        # 双方都改写了基线前缀（如各分支的 claim consistency 均原地替换基线 Finding）：
        # 基线段以 branch 相对 base 的逐元素差异覆盖到 current 之上，再同时保留双方
        # 各自超出基线长度的追加段——破坏性改写不得抹掉兄弟分支的追加增量。
        merged = deepcopy(current[: len(base)])
        for index, base_item in enumerate(base):
            if branch[index] != base_item:
                if index < len(merged):
                    merged[index] = deepcopy(branch[index])
                else:
                    merged.append(deepcopy(branch[index]))
        merged.extend(deepcopy(current[len(base) :]))
        merged.extend(deepcopy(branch[len(base) :]))
        return merged

    merged = deepcopy(current)
    for index, base_item in enumerate(base):
        if branch[index] != base_item:
            if index < len(merged):
                merged[index] = deepcopy(branch[index])
            else:
                merged.append(deepcopy(branch[index]))
    merged.extend(deepcopy(branch[len(base) :]))
    return merged


def _merge_parallel_blackboard(base: Blackboard, current: Blackboard, branch: Blackboard) -> None:
    if branch.query != base.query:
        current.query = branch.query
    if branch.plan != base.plan:
        current.plan = deepcopy(branch.plan)
    if branch.report != base.report:
        current.report = deepcopy(branch.report)
    current.results = _merge_parallel_sequence(base.results, current.results, branch.results)
    current.reflections = _merge_parallel_sequence(
        base.reflections, current.reflections, branch.reflections
    )
    current.scratch = merge_parallel_value(base.scratch, current.scratch, branch.scratch)


def _eligible_finding_count(bb: Blackboard) -> int:
    return sum(
        1 for result in bb.results for finding in result.findings if report_eligible(finding)
    )


def _normalize_question(text: str) -> str:
    return "".join(text.casefold().split()).rstrip("?？。.")


def _unseen_sub_questions(
    bb: Blackboard, questions: list[str], search_queries: dict[str, list[str]] | None = None
) -> list[SubQuestion]:
    """过滤掉本次运行已研究过的子问题（含零发现的），并对新问题自身去重。"""
    seen = {_normalize_question(sq.question) for sq in (bb.plan.sub_questions if bb.plan else [])}
    seen.update(_normalize_question(result.sub_question) for result in bb.results)
    attempted = bb.scratch.get(ATTEMPTED_SCRATCH_KEY)
    if isinstance(attempted, dict):
        seen.update(_normalize_question(str(question)) for question in attempted)
    for raw_round in bb.scratch.get("reflection_rounds", []):
        if isinstance(raw_round, dict):
            for item in raw_round.get("sub_questions", []):
                question = item.question if isinstance(item, SubQuestion) else item.get("question")
                if question:
                    seen.add(_normalize_question(str(question)))
    fresh: list[SubQuestion] = []
    for question in questions:
        key = _normalize_question(question)
        if not key or key in seen:
            continue
        seen.add(key)
        fresh.append(
            SubQuestion(question=question, search_queries=(search_queries or {}).get(question, []))
        )
    return fresh


def _carry_replan_ledger(target: Blackboard, failed: Blackboard) -> None:
    """失败尝试的候选黑板会被丢弃，但其中的重规划账本不能跟着丢。

    账本记录已经花掉的补救额度与审计日志；若随失败的尝试一起消失，下一次重试
    又从零开始计数，``MAX_REPLANS`` / 每步一次补救的上限就形同虚设。
    """
    from .workbench.replan import REPLAN_SCRATCH_KEY

    ledger = failed.scratch.get(REPLAN_SCRATCH_KEY)
    if ledger is not None:
        target.scratch[REPLAN_SCRATCH_KEY] = deepcopy(ledger)


class GeneratedWorkflow(BaseModel):
    """Coordinator 运行时生成的流程（Workflow 的可生成子集，无需 name）。

    经 model_dump() 落到 Blackboard.scratch，再由引擎 model_validate 回来递归执行。
    """

    description: str = ""
    steps: list[Step] = Field(default_factory=list)


class SubTask(BaseModel):
    """L4 一个子团队的任务：聚焦点 focus + 该团队自己的内部流程（空＝默认仅检索）。"""

    focus: str
    steps: list[Step] = Field(default_factory=list)


def validate_workflow_graph_terminal(
    nodes: list[dict],
    edges: list[dict],
    *,
    terminal_roles: set[str] | None = None,
) -> list[str]:
    """Require every graph branch to end at a report-producing node."""
    terminals = terminal_roles if terminal_roles is not None else _TERMINAL_ROLES
    parsed_nodes = [WorkflowNode.model_validate(node) for node in nodes]
    parsed_edges = [WorkflowEdge.model_validate(edge) for edge in edges]
    outgoing = {edge.source for edge in parsed_edges}
    terminal_steps: list[Step] = []
    report_steps: list[tuple[str, Step]] = []
    for node in parsed_nodes:
        step = Step.model_validate(node.step)
        if node.id not in outgoing:
            terminal_steps.append(step)
        if _step_produces_report(step, terminals):
            report_steps.append((node.id, step))
    if len(terminal_steps) == 1 and len(report_steps) == 1 and report_steps[0][0] not in outgoing:
        return []
    return ["所有工作流分支都必须汇入唯一的终端报告角色（如 Synthesizer）"]


def validate_workflow_steps_terminal(
    steps: list[Step], *, terminal_roles: set[str] | None = None
) -> list[str]:
    terminals = terminal_roles if terminal_roles is not None else _TERMINAL_ROLES
    report_indexes = [
        index for index, step in enumerate(steps) if _step_produces_report(step, terminals)
    ]
    if report_indexes == [len(steps) - 1]:
        return []
    return ["流程必须由唯一的终端角色（如 synthesizer）收尾"]


def _step_produces_report(step: Step, terminal_roles: set[str]) -> bool:
    """Return whether a step owns the report-producing terminal role.

    ``team_fanout`` invokes its aggregator after merging child blackboards, so the
    control step is terminal when that aggregator is a configured terminal role.
    Treating it like an explicit terminal agent keeps validation and budget
    exhaustion semantics consistent for both ``teams`` and bounded fan-out
    templates such as ``monitoring``.
    """
    if step.kind == "agent":
        # Generic external-plan executors are only report producers on the
        # authored terminal step.  Earlier steps use the same role name but
        # must remain subject to the normal budget/skip rules.
        if (
            step.agent in {"plan_executor", "operation_runner"}
            and step.metadata.get("is_terminal") is False
        ):
            return False
        return step.agent in terminal_roles
    if step.kind == "team_fanout":
        return step.aggregator in terminal_roles
    return False


def validate_workflow(
    steps: list[Step],
    available_roles: set[str],
    *,
    max_rounds_cap: int,
    max_steps: int = MAX_GENERATED_STEPS,
    terminal_roles: set[str] | None = None,
    require_terminal_last: bool = True,
) -> list[str]:
    """校验「运行时生成 / 用户自建的流程」是否安全可执行，返回错误列表（空＝通过）。

    规则（缺一不可，保证自主编排不炸穿 / 可终止 / 能产出）：
      - 非空且步数 ≤ max_steps；
      - 只引用已注册角色（白名单 available_roles）；
      - 禁止 compose / team_fanout（顶层编排原语，不允许出现在生成/自建流程里，杜绝无限递归）；
      - reflect_loop 轮数 ≤ max_rounds_cap；
      - 单步重试次数 ≤ MAX_STEP_ATTEMPTS，且全流程最坏重试退避总时长
        ≤ MAX_TOTAL_BACKOFF_SECONDS（防止合法字段组合出小时级的空转等待）；
      - 必须由终端角色收尾（默认 synthesizer/aggregator；自定义可经 terminal_roles 扩展，
        如把 behavior=synthesize 的自定义卡片计为终端），否则产不出报告。
    """
    terminals = terminal_roles if terminal_roles is not None else _TERMINAL_ROLES
    errors: list[str] = []
    if not steps:
        return ["流程为空"]
    if len(steps) > max_steps:
        errors.append(f"步骤数 {len(steps)} 超过上限 {max_steps}")
    has_terminal = False
    worst_backoff = 0.0
    for i, step in enumerate(steps):
        if step.fallback_agent and step.fallback_agent not in available_roles:
            errors.append(f"第 {i} 步引用未注册 fallback 角色：{step.fallback_agent}")
        if step.max_attempts > MAX_STEP_ATTEMPTS:
            errors.append(f"第 {i} 步重试次数 {step.max_attempts} 超上限 {MAX_STEP_ATTEMPTS}")
        # 单步最坏退避：retry_backoff * (2^0 + 2^1 + … + 2^(max_attempts-2))，
        # 与引擎的指数退避实现（retry_backoff * 2**attempt）一致。
        worst_backoff += step.retry_backoff * (2 ** (step.max_attempts - 1) - 1)
        if step.kind in ("compose", "team_fanout"):
            errors.append(f"第 {i} 步禁止在生成流程中使用顶层编排原语 {step.kind}")
        elif step.kind == "reflect_loop":
            for role in (step.reflector, step.researcher):
                if role not in available_roles:
                    errors.append(f"第 {i} 步引用未注册角色：{role}")
            if step.max_rounds is not None and step.max_rounds > max_rounds_cap:
                errors.append(f"第 {i} 步反思轮数 {step.max_rounds} 超上限 {max_rounds_cap}")
        elif step.kind == "agent":
            if step.agent not in available_roles:
                errors.append(f"第 {i} 步引用未注册角色：{step.agent}")
            if step.agent in terminals:
                has_terminal = True
        else:
            errors.append(f"第 {i} 步未知步骤类型：{step.kind}")
    if worst_backoff > MAX_TOTAL_BACKOFF_SECONDS:
        errors.append(
            f"全流程最坏重试退避总时长 {worst_backoff:.1f}s "
            f"超上限 {MAX_TOTAL_BACKOFF_SECONDS:.0f}s，请调低 max_attempts 或 retry_backoff"
        )
    if not has_terminal:
        errors.append("流程缺少终端角色（如 synthesizer），无法产出报告")
    elif require_terminal_last:
        errors.extend(validate_workflow_steps_terminal(steps, terminal_roles=terminals))
    return errors


class WorkflowEngine:
    """执行一份根工作流及其子流程，由根流程统一投递检查点和终态。"""

    def __init__(
        self,
        ctx: RunContext,
        resolver: Callable[[str], Agent] | None = None,
        *,
        budget: TokenBudget | None = None,
        checkpoint_sink: Callable[[WorkflowRun], Awaitable[dict[str, Any] | None]] | None = None,
        resume_run: WorkflowRun | None = None,
        initial_run: WorkflowRun | None = None,
        require_report: bool = False,
        terminal_roles: set[str] | None = None,
        recover_transient: bool = False,
        yield_probe: Callable[[], Awaitable[bool]] | None = None,
    ) -> None:
        self.ctx = ctx
        self._recover_transient = recover_transient
        self._slice_started = time.monotonic()
        self._teams = TeamJournal()
        # 时间片到期后是否真的让出：None 保持旧语义（到期即让出）；托管执行注入
        # 「是否有其他任务在等名额」的探针，无人等待时继续跑，省掉一次
        # 重建 agent / 连接池 / 恢复 checkpoint 的完整续跑。
        self._yield_probe = yield_probe
        self._yield_wanted = False
        # 角色解析器：默认从代码注册表取；编排器可注入「先查 DB 角色卡片，再回退注册表」
        # 的解析器，实现数据驱动角色与内置角色统一调度。
        self._resolve = resolver or create
        # token 预算（None＝不限）；以 ctx.tracer.total_tokens 为唯一真相源，避免双重计数。
        self.budget = budget
        self.runtime = OrchestrationRuntime(self._emit_runtime_event)
        self._root_active = False
        self._checkpoint_sink = checkpoint_sink
        self._graph_journal: GraphJournal | None = None
        self._graph_repairs: dict[str, ResearchResult] = {}
        if resume_run is not None and initial_run is not None:
            raise ValueError("resume_run and initial_run are mutually exclusive")
        self._resuming = resume_run is not None
        self._require_report = require_report
        self._terminal_roles = terminal_roles if terminal_roles is not None else _TERMINAL_ROLES
        if resume_run is not None:
            self.runtime.restore(resume_run)
        elif initial_run is not None:
            self.runtime.adopt(initial_run)

    async def _checkpoint(
        self, wf: Workflow, bb: Blackboard, *, publish_event: bool = True
    ) -> None:
        # Keep cumulative observability counters with the durable root state so
        # a resumed agent does not reset its budget or elapsed-time accounting.
        bb.scratch["_runtime_metrics"] = {
            "total_tokens": self.ctx.tracer.total_tokens,
            "estimated_tokens": self.ctx.tracer.estimated_tokens,
            "elapsed": self.ctx.tracer.elapsed,
        }
        definition = wf.model_dump(mode="json")
        self._teams.publish_progress(bb)
        checkpoint = bb.model_dump(mode="json")
        assert self.runtime.run is not None
        self._teams.save(checkpoint, self.runtime.run, definition)
        if self._graph_journal is not None:
            checkpoint[GRAPH_STATE_KEY] = self._graph_journal.snapshot()
        run = self.runtime.save_checkpoint(checkpoint, definition, publish_event=publish_event)
        await self._deliver_checkpoint(run, bb)

    async def save_completed_state(
        self, bb: Blackboard, *, output: dict[str, Any] | None = None
    ) -> None:
        """Persist a post-workflow update without announcing another stage."""
        run = self.runtime.run
        if self._root_active or run is None or run.status != RunStatus.SUCCEEDED:
            raise RuntimeError("workflow has not completed successfully")
        updates: dict[str, Any] = {"checkpoint": bb.model_dump(mode="json")}
        if output is not None:
            updates["output"] = deepcopy(output)
        candidate = run.model_copy(update=updates)
        await self._deliver_checkpoint(candidate, bb)
        self.runtime.save_checkpoint(candidate.checkpoint, publish_event=False)
        if output is not None:
            assert self.runtime.run is not None
            self.runtime.run.output = deepcopy(candidate.output)

    async def _deliver_checkpoint(self, run: WorkflowRun, bb: Blackboard) -> None:
        if self._checkpoint_sink is not None:
            # A sink may retain a stage past the next dispatch or a terminal
            # snapshot past a repair. Only explicit scratch projections flow back.
            projection = await self._checkpoint_sink(run.model_copy(deep=True))
            if projection:
                run.checkpoint["scratch"].update(deepcopy(projection))
                bb.scratch.update(deepcopy(projection))

    def _emit_runtime_event(self, name: str, data: dict) -> None:
        """把统一运行时生命周期桥接到已有 SSE/持久化事件流。"""
        if name == "checkpoint.saved":
            # Event.tokens 顶层字段不落库（见 observability.Event），跨进程回放一律读到 0。
            # 断点处的累计 token 是「续跑省了多少」的唯一依据，必须放进会持久化的 data，
            # 否则 execution_mode=worker 下这个数字永远无法审计。
            data = {**data, "total_tokens": self.ctx.tracer.total_tokens}
        self.ctx.tracer.emit("ORCHESTRATOR", "info", name, data={"event_name": name, **data})

    def _emit_workflow_plan(self, wf: Workflow) -> None:
        """在首个步骤开始前公布总阶段数，供前端计算可信的总体阶段进度。"""
        if wf.nodes:
            planned = [Step.model_validate(node["step"]) for node in wf.nodes]
        else:
            planned = list(wf.steps)
        self.ctx.tracer.emit(
            "ORCHESTRATOR",
            "info",
            f"研究流程已就绪，共 {len(planned)} 个阶段",
            data={
                "event_name": "workflow.plan",
                "workflow": wf.name,
                "total_steps": len(planned),
                "steps": [self._step_label(step) for step in planned],
            },
        )

    async def _invoke_step(
        self, step: Step, bb: Blackboard, node_id: str, *, agent_override: str | None = None
    ) -> Blackboard:
        # A planner-driven operation adapter reads this short-lived envelope
        # from the blackboard.  Keeping it on the candidate blackboard makes
        # parallel branches isolated; it is removed before the candidate is
        # committed so arbitrary planner metadata cannot accumulate forever.
        metadata_key = "_active_step_metadata"
        previous_metadata = bb.scratch.get(metadata_key, _MISSING)
        if step.metadata:
            bb.scratch[metadata_key] = deepcopy(step.metadata)
        result = bb
        try:
            if agent_override is not None:
                result = await self._resolve(agent_override).step(bb, self.ctx)
            elif step.kind == "reflect_loop":
                await self._reflect_loop(step, bb)
            elif step.kind == "compose":
                await self._compose(step, bb)
            elif step.kind == "team_fanout":
                await self._team_fanout(step, bb, node_id)
            else:
                result = await invoke_role(
                    self.ctx, bb, step.agent, self._resolve(step.agent),
                    step.metadata.get("plan_step_id"),
                )
            return result
        finally:
            # An agent is allowed to return a replacement Blackboard.  Clean
            # the transient metadata envelope on both objects; otherwise a
            # returned candidate could leak the previous step's prompt into a
            # checkpoint or a parallel branch.
            if previous_metadata is _MISSING:
                bb.scratch.pop(metadata_key, None)
                if result is not bb:
                    result.scratch.pop(metadata_key, None)
            else:
                bb.scratch[metadata_key] = previous_metadata
                if result is not bb:
                    result.scratch[metadata_key] = previous_metadata

    async def _invoke_with_timeout(
        self, step: Step, bb: Blackboard, node_id: str, *, agent_override: str | None = None
    ) -> Blackboard:
        if step.timeout_seconds is None:
            return await self._invoke_step(step, bb, node_id, agent_override=agent_override)
        async with asyncio.timeout(step.timeout_seconds):
            return await self._invoke_step(step, bb, node_id, agent_override=agent_override)

    async def _slice_yield_due(self) -> bool:
        """Yield at a durable boundary only when the slice expired and someone waits."""
        quantum = self.ctx.settings.run_slice_seconds
        if not self._recover_transient or quantum <= 0:
            return False
        if self._yield_wanted:
            return True
        if time.monotonic() - self._slice_started < quantum:
            return False
        if self._yield_probe is None:
            self._yield_wanted = True
            return True
        try:
            wanted = await self._yield_probe()
        except (asyncio.CancelledError, LeaseLostError):
            raise
        except Exception:
            # 读不到队列状态时保守让出：与改动前的行为一致。
            wanted = True
        if wanted:
            self._yield_wanted = True
            return True
        # 无人等待：开启下一个时间片，到期再问一次，探针每片至多一次。
        self._slice_started = time.monotonic()
        return False

    async def _execute_with_policy(
        self, step: Step, bb: Blackboard, step_run: StepRun
    ) -> Blackboard:
        try:
            last_error: Exception | None = None
            for attempt in range(step.max_attempts):
                self.runtime.start_step(step_run)
                candidate = bb.model_copy(deep=True)
                try:
                    candidate = await self._invoke_with_timeout(step, candidate, step_run.node_id)
                except (LeaseLostError, ResearchProgressError):
                    raise
                except Exception as exc:
                    last_error = exc
                    _carry_replan_ledger(bb, candidate)
                    if (
                        isinstance(exc, TaskYield)
                        and step.kind == "compose"
                        and COMPOSE_PROGRESS_KEY in candidate.scratch
                    ):
                        # A nested generated step has already committed its
                        # prefix to this candidate. Preserve that prefix at
                        # the parent checkpoint, while the failing inner
                        # attempt itself was discarded by the nested runner.
                        commit_blackboard(bb, candidate)
                    if automatic_retry_blocked(exc):
                        raise
                    from .execution_policy import resource_busy

                    if isinstance(exc, TaskYield) or (
                        self._recover_transient and resource_busy(exc) is not None
                    ):
                        raise
                    if attempt + 1 < step.max_attempts:
                        delay = step.retry_backoff * (2**attempt)
                        self.runtime.retry_step(step_run, exc, delay)
                        if delay:
                            await asyncio.sleep(delay)
                        continue
                    break
                else:
                    bb = commit_blackboard(bb, candidate)
                    self.runtime.complete_step(step_run)
                    return bb
                finally:
                    carry_committed_progress(bb, candidate)

            if step.fallback_agent:
                candidate = bb.model_copy(deep=True)
                try:
                    candidate = await self._invoke_with_timeout(
                        step, candidate, step_run.node_id, agent_override=step.fallback_agent
                    )
                except (LeaseLostError, ResearchProgressError):
                    raise
                except Exception as exc:
                    if automatic_retry_blocked(exc):
                        raise
                    last_error = exc
                else:
                    bb = commit_blackboard(bb, candidate)
                    self.runtime.complete_step(step_run)
                    return bb
                finally:
                    carry_committed_progress(bb, candidate)
            assert last_error is not None
            raise last_error
        except asyncio.CancelledError:
            if step_run.status in {
                StepStatus.READY,
                StepStatus.RUNNING,
                StepStatus.RETRYING,
            }:
                self.runtime.cancel_step(step_run)
            raise

    async def _execute_scheduled_step(
        self, step: Step, bb: Blackboard, step_run: StepRun
    ) -> Blackboard:
        """Apply the same interruption and failure policy to linear and graph steps."""
        from .execution_policy import transient_failure

        try:
            result = await self._execute_with_policy(step, bb, step_run)
        except TaskYield as exc:
            # The scheduler will resume this step after the durable checkpoint.
            self.runtime.retry_step(step_run, exc, delay=0)
            raise
        except Exception as exc:
            self.runtime.fail_step(step_run, exc)
            if (
                isinstance(exc, (LeaseLostError, ResearchProgressError))
                or automatic_retry_blocked(exc)
                or (self._recover_transient and transient_failure(exc))
            ):
                raise
            self.ctx.tracer.emit(
                self._stage_for(step), "error", f"{self._step_label(step)} 失败，已隔离：{exc}"
            )
            if step.failure_policy == "fail_fast":
                raise
            result = bb
        if step.kind == "team_fanout":
            self._teams.discard(step_run.node_id)
        return result

    def _run_output(self, bb: Blackboard) -> dict[str, Any]:
        """运行终态摘要；有步骤被隔离失败时显式标记 degraded。

        failure_policy=continue 让单步失败不拖垮整条链路，但代价是「Planner 挂了、
        报告只剩一句无可用素材」的运行仍以 succeeded 收尾。监控只看状态会以为一切
        正常，所以把失败步骤列进 output，并发一条可检索的告警事件。
        """
        run = self.runtime.run
        # steps 是只追加的历史：瞬时失败重抛前会先记一条 FAILED，恢复后同一
        # node_id 再次成功。只看每个节点的最新记录，避免把已恢复的运行判为降级。
        latest = {step.node_id: step for step in (run.steps if run is not None else [])}
        failed = [
            step.label or step.node_id
            for step in latest.values()
            if step.status == StepStatus.FAILED
        ]
        if failed:
            self.ctx.tracer.emit(
                "ORCHESTRATOR",
                "info",
                f"运行以降级方式完成，失败步骤：{'、'.join(failed)}",
                data={"event_name": "run.degraded", "failed_steps": failed},
            )
        return {
            "has_report": bb.report is not None,
            "result_count": len(bb.results),
            "degraded": bool(failed),
            "failed_steps": failed,
        }

    async def repair_step(self, step: Step, bb: Blackboard) -> Blackboard:
        """Execute one auxiliary repair using this workflow's frozen resolver and budget."""
        run = self.runtime.run
        if run is None:
            raise RuntimeError("自动修订缺少工作流状态")
        if self._exhausted():
            from .token_budget import TokenBudgetExceeded

            raise TokenBudgetExceeded("总 token 预算已用尽")
        previous = run.status
        run.status = RunStatus.RUNNING
        attempt = self.runtime.create_step(
            node_id=f"completion-repair-{uuid4().hex[:12]}",
            label="交付前自动修订",
            kind="agent",
            agent=step.agent,
        )
        try:
            return await self._execute_with_policy(step, bb, attempt)
        except Exception as exc:
            self.runtime.fail_step(attempt, exc)
            raise
        finally:
            run.status = previous

    def _exhausted(self) -> bool:
        if self.budget is None:
            return False
        self.budget.update(self.ctx.tracer.total_tokens)
        return self.budget.exhausted

    def _is_terminal(self, step: Step) -> bool:
        """能产出报告的终端步骤：预算耗尽时仍执行，保证尽力而为的报告。"""
        return _step_produces_report(step, self._terminal_roles)

    @staticmethod
    def _halted(bb: Blackboard) -> bool:
        """是否有角色请求提前终止本次运行。

        与预算耗尽的区别：预算耗尽仍跑终端角色以产出尽力而为的报告，而 halt
        跳过**包括终端在内**的全部剩余步骤——请求终止的角色已经写好了 bb.report，
        再跑 synthesizer 只会拿着空结果集覆盖掉那份说明。
        """
        return bool(bb.scratch.get(HALT_SCRATCH_KEY))

    @staticmethod
    def _step_label(step: Step) -> str:
        if step.kind == "reflect_loop":
            return "反思补洞"
        if step.kind == "compose":
            return "自组合"
        if step.kind == "team_fanout":
            return "多团队并行"
        return step.agent or step.kind

    @staticmethod
    def _stage_for(step: Step) -> str:
        """步骤失败时归属的事件 Stage（刻意避开 ORCHESTRATOR——它的 error 是运行终态，
        会让 run_stream 提前断流；单步失败是被隔离的，应挂在各自的非终态 Stage 上）。"""
        if step.kind == "agent" and step.agent:
            stage = step.agent.upper()
            # 用户可自建名为 "orchestrator" 的角色卡：派生 Stage 一旦命中保留值
            # ORCHESTRATOR，其 error 会被 run_stream 误判为运行终态而提前断流，
            # 必须降级为非保留 Stage（catalog 侧另有名称保留校验，这里是运行时兜底）。
            if stage == "ORCHESTRATOR":
                return "STEP_ORCHESTRATOR"
            return stage
        if step.kind == "compose":
            return "COORDINATOR"
        if step.kind == "team_fanout":
            return "AGGREGATOR"
        if step.kind == "reflect_loop":
            return "REFLECTOR"
        return "ENGINE"

    async def run(
        self,
        wf: Workflow,
        bb: Blackboard,
        *,
        _team: TeamSlot | None = None,
        _compose_key: str | None = None,
    ) -> Blackboard:
        is_root = not self._root_active
        if is_root and self._resuming and self.runtime.run is not None:
            self._teams.restore(self.runtime.run, wf.model_dump(mode="json"))
        # Every engine entry point gets the same Vela-derived rules. The
        # orchestrator supplies this eagerly for normal runs; lazy injection
        # keeps direct WorkflowEngine integrations consistent as well.
        if getattr(self.ctx, "global_rules", None) is None:
            self.ctx.global_rules = load_global_rules()
        from .workbench.quote_recovery import recover_blackboard_quotes

        previous = deepcopy(bb.results) if wf.nodes and is_root else []
        await recover_blackboard_quotes(bb, self.ctx)
        if wf.nodes and is_root:
            self._graph_repairs = {
                result_fingerprint(old): new.model_copy(deep=True)
                for old, new in zip(previous, bb.results, strict=True)
                if old != new
            }
        from .workbench.contract import CONTRACT_SCRATCH_KEY, contract_from_scratch
        from .workbench.coverage_review import effective_contract

        contract = contract_from_scratch(bb.scratch)
        if bb.scratch.get(CONTRACT_SCRATCH_KEY) is not None and contract is None:
            raise ValueError("研究任务契约无法解析，不能跳过冻结的用户要求")
        if contract is not None and contract.requirements_version == 0:
            bb.scratch[CONTRACT_SCRATCH_KEY] = effective_contract(contract, bb.scratch).model_dump(
                mode="json"
            )
        # run 级共享限流：并行图的 K 个检索型节点 / 多团队并行若各自建
        # Semaphore(max_concurrency)，总并发会被放大为 K×max_concurrency。
        # 引擎在 run 入口把信号量挂到 ctx 上（已存在则沿用，嵌套子流程共用同一把），
        # 角色未被注入时才自建，保证单测可脱离引擎独立运行。
        if getattr(self.ctx, "run_semaphore", None) is None:
            # A routed intent may request a narrower parallelism budget (for
            # example, fact checking should avoid a wide fan-out).  It can
            # never widen the user/run setting; the checkpoint value is
            # validated defensively because it may come from an older version.
            concurrency = _policy_limit(bb, "parallelism", self.ctx.settings.max_concurrency)
            self.ctx.run_semaphore = asyncio.Semaphore(  # type: ignore[attr-defined]
                max(1, concurrency)
            )
        if wf.nodes:
            return await self._run_graph(wf, bb)
        return await self._run_steps(wf, bb, _team, compose_key=_compose_key)

    @asynccontextmanager
    async def _lifecycle(
        self, wf: Workflow, bb: Blackboard, journal: GraphJournal | None = None
    ) -> AsyncIterator[bool]:
        """Only the root owns run transitions, even when several children overlap."""
        if self._root_active:
            yield False
            return
        self.runtime.start(wf.name, {"query": bb.query})
        self._emit_workflow_plan(wf)
        self._root_active = True
        self._graph_journal = journal
        try:
            yield True
            if self._require_report and bb.report is None:
                raise RuntimeError("工作流结束但未生成报告")
        except TaskYield:
            # Schedulers publish their own last settled stage before yielding.
            raise
        except (asyncio.CancelledError, Exception) as error:
            cancelled = isinstance(error, asyncio.CancelledError)
            self.runtime.finish(RunStatus.CANCELLED if cancelled else RunStatus.FAILED)
            try:
                await self._checkpoint(wf, bb)
            except LeaseLostError:
                # A successor owns the run. Preserve the original interruption.
                pass
            raise
        else:
            run = self.runtime.finish(RunStatus.SUCCEEDED, output=self._run_output(bb))
            bb.scratch["_orchestration_run"] = run.model_dump(
                mode="json", exclude={"checkpoint", "definition", "steps"}
            )
            # 被隔离的失败步骤是交付内容的一部分（附件没读、规划或修订失败），不是运行元数据：
            # 写入交付指纹覆盖的键，交付门据此在完成记录和交付文件里说明缺口。
            failed_steps = list((run.output or {}).get("failed_steps") or [])
            if failed_steps:
                bb.scratch[FAILED_STEPS_KEY] = failed_steps
            else:
                bb.scratch.pop(FAILED_STEPS_KEY, None)
            self._graph_journal = None
            await self._checkpoint(wf, bb, publish_event=False)
        finally:
            self._root_active = False
            self._resuming = False
            self._graph_journal = None
            self._graph_repairs = {}
            self._teams = TeamJournal()

    async def _run_steps(
        self,
        wf: Workflow,
        bb: Blackboard,
        team: TeamSlot | None = None,
        *,
        compose_key: str | None = None,
    ) -> Blackboard:
        async with self._lifecycle(wf, bb) as is_root:
            restored_steps: set[str] = set()
            if is_root and self._resuming and self.runtime.run is not None:
                restored_steps = restored_linear_steps(
                    len(wf.steps), self.runtime.run.steps, bound_inputs=self._teams.bound_inputs
                )
            compose_index = 0
            if compose_key is not None:
                raw_progress = bb.scratch.get(COMPOSE_PROGRESS_KEY)
                if raw_progress is not None:
                    if not isinstance(raw_progress, dict):
                        raise ResearchProgressError("动态子流程进度无法恢复")
                    if (
                        raw_progress.get("version") != 1
                        or raw_progress.get("workflow") != compose_key
                    ):
                        raise ResearchProgressError("动态子流程定义与进度不一致")
                    compose_index = raw_progress.get("next_step", -1)
                    if not isinstance(compose_index, int) or not 0 <= compose_index <= len(
                        wf.steps
                    ):
                        raise ResearchProgressError("动态子流程游标无法恢复")
                bb.scratch[COMPOSE_PROGRESS_KEY] = {
                    "version": 1,
                    "workflow": compose_key,
                    "next_step": compose_index,
                }
            for index, step in enumerate(wf.steps):
                if team is not None and index < team.next_step:
                    continue
                if compose_key is not None and index < compose_index:
                    continue
                node_id = f"step-{index + 1}"
                if node_id in restored_steps:
                    continue
                if not is_root:
                    node_id = team.step_id(index) if team is not None else f"nested-{uuid4()}"
                step_run = self.runtime.create_step(
                    node_id=node_id,
                    label=self._step_label(step),
                    kind=step.kind,
                    agent=step.agent,
                )
                # 角色请求提前终止（如意图门禁拒识）：跳过全部剩余步骤，
                # 记为 skipped 而非消失，保证运行历史仍然完整可回放。
                if self._halted(bb):
                    reason = str(bb.scratch.get(HALT_REASON_KEY) or "halted by agent")
                    self.runtime.skip_step(step_run, reason)
                    if compose_key is not None:
                        bb.scratch[COMPOSE_PROGRESS_KEY]["next_step"] = index + 1
                    continue
                # 预算耗尽：显式记录 skipped，而不是让步骤从运行历史中消失。
                if self._exhausted() and not self._is_terminal(step):
                    self.runtime.skip_step(step_run, "token budget exhausted")
                    self.ctx.tracer.emit(
                        "ORCHESTRATOR", "info", f"token 预算耗尽，跳过 {self._step_label(step)}"
                    )
                    if compose_key is not None:
                        bb.scratch[COMPOSE_PROGRESS_KEY]["next_step"] = index + 1
                    continue
                try:
                    bb = await self._execute_scheduled_step(step, bb, step_run)
                except TaskYield:
                    if is_root:
                        await self._checkpoint(wf, bb)
                    raise
                if team is not None and index + 1 < len(wf.steps):
                    team.commit(index, bb)
                if compose_key is not None:
                    bb.scratch[COMPOSE_PROGRESS_KEY]["next_step"] = index + 1
                if is_root:
                    await self._checkpoint(wf, bb)
                    if index + 1 < len(wf.steps) and await self._slice_yield_due():
                        raise TaskYield("stage checkpoint saved")
        return bb

    async def _run_graph(self, wf: Workflow, bb: Blackboard) -> Blackboard:
        """Run dependency-ready nodes with bounded tasks and deterministic inputs."""
        from .orchestration import evaluate_condition

        is_root = not self._root_active
        resumed = self.runtime.run if is_root and self._resuming else None
        history = resumed.steps if resumed is not None else []
        saved = read_graph_state(resumed.checkpoint) if resumed is not None else None
        schedule = GraphSchedule(
            [WorkflowNode.model_validate(raw) for raw in wf.nodes],
            [WorkflowEdge.model_validate(raw) for raw in wf.edges],
            history,
            committed=committed_nodes(saved) if saved is not None else frozenset(),
            bound_inputs=self._teams.bound_inputs if resumed is not None else frozenset(),
        )
        journal = GraphJournal(
            wf.name,
            wf.nodes,
            wf.edges,
            bb,
            saved=saved,
            history=history,
            active={name for name in schedule.completed if schedule.active(name)},
        )
        if is_root:
            journal.repairs.update(self._graph_repairs)
        board = GraphBlackboard(bb, journal, schedule.ordered, schedule.ancestors)

        verification_lock = asyncio.Lock()
        verified: dict[str, Any] = {}

        async def verify_scope(state: Blackboard, scope: set[str] | frozenset[str]) -> None:
            if not board.has_parallel_results(scope):
                return

            def signature() -> str:
                return hashlib.sha256(
                    json.dumps(
                        [result.model_dump(mode="json") for result in state.results],
                        sort_keys=True,
                    ).encode()
                ).hexdigest()

            async with verification_lock:
                key = signature()
                if key in verified:
                    state.results = deepcopy(verified[key])
                    return
                state.results = deepcopy(state.results)
                await verify_claim_consistency(
                    state.results,
                    ClaimConsistencyVerifier(),
                    self.ctx.llm_for("evidence_verifier"),
                    self.ctx.tracer,
                    stage="ORCHESTRATOR",
                )
                verified[key] = deepcopy(state.results)
                verified[signature()] = verified[key]
                while len(verified) > 8:
                    verified.pop(next(iter(verified)))

        limit = self.ctx.settings.workflow_max_concurrency
        repair_lock = asyncio.Lock()

        async def repair_input(state: Blackboard) -> None:
            from .workbench.quality import policy_from
            from .workbench.quote_recovery import needs_quote_repair, recover_blackboard_quotes

            if not self._resuming:
                return
            async with repair_lock:
                board.normalize(state)
                maximum = policy_from(self.ctx.settings).max_evidence_quote_chars
                if not any(needs_quote_repair(result, maximum) for result in state.results):
                    return
                old = deepcopy(state.results)
                state.results = deepcopy(state.results)
                await recover_blackboard_quotes(state, self.ctx)
                for before, after in zip(old, state.results, strict=True):
                    if before != after:
                        journal.repairs[result_fingerprint(before)] = after.model_copy(deep=True)

        async def execute_node(node: WorkflowNode, child: Blackboard) -> tuple[Blackboard, StepRun]:
            step = Step.model_validate(node.step)
            step_run = self.runtime.create_step(
                node_id=node.id if is_root else f"nested-{uuid4()}",
                label=self._step_label(step),
                kind=step.kind,
                agent=step.agent,
            )

            def edge_active(edge: WorkflowEdge) -> bool:
                try:
                    return evaluate_condition(edge.condition, child)
                except Exception as exc:
                    self.ctx.tracer.emit(
                        "ORCHESTRATOR",
                        "info",
                        f"边 {edge.id} 条件求值失败，按不激活处理：{exc}",
                        data={
                            "event_name": "edge.condition_error",
                            "edge": edge.id,
                            "condition": edge.condition,
                            "error": str(exc),
                        },
                    )
                    return False

            # Conditions and consumers must see the same verified dependency set.
            await repair_input(child)
            await verify_scope(child, schedule.ancestors[node.id])
            if not schedule.should_run(node.id, edge_active):
                self.runtime.skip_step(step_run, CONDITIONS_SKIP_REASON)
                return child, step_run
            if self._halted(bb):
                self.runtime.skip_step(
                    step_run, str(bb.scratch.get(HALT_REASON_KEY) or "halted by agent")
                )
                return child, step_run
            if self._exhausted() and not self._is_terminal(step):
                self.runtime.skip_step(step_run, "token budget exhausted")
                return child, step_run
            child = await self._execute_scheduled_step(step, child, step_run)
            return child, step_run

        def emit_layer(level: int, nodes: list[str], active: int) -> None:
            self.ctx.tracer.emit(
                "ORCHESTRATOR",
                "info",
                f"图层 {level + 1} 就绪节点 {len(nodes)} 个",
                data={
                    "graph_layer": level,
                    "nodes": nodes,
                    "active_nodes": active,
                    "max_nodes": limit,
                },
            )

        # Nested graphs finish their enclosing step before a queue time slice
        # can publish the parent workflow's checkpoint.
        executor = GraphExecutor(
            schedule,
            board,
            concurrency=limit,
            execute=execute_node,
            emit_layer=emit_layer,
            checkpoint=(lambda: self._checkpoint(wf, bb)) if is_root else None,
            yield_probe=self._slice_yield_due if is_root else None,
        )
        async with self._lifecycle(wf, bb, journal):
            await executor.run()
            await verify_scope(bb, schedule.completed)
        return bb

    async def _compose(self, step: Step, bb: Blackboard) -> None:
        """L3 运行时自组合：Coordinator 生成一份流程，校验后在同一黑板上递归执行。

        复用同一个 bb（与 _reflect_loop 一致）：生成流程产出的 plan/results/report 都落在
        编排器持有的那个黑板上，落库逻辑无需改动。深度守卫 + 禁止嵌套 compose 保证终止。

        自纠错：生成流程「零产出」时，Coordinator 至多重规划 settings.max_replans 次，
        每次受 token 预算约束。终止性 = 重规划上限 ∨ 预算耗尽 ∨ 有产出（缺一不可）。
        """
        depth = bb.scratch.get("_compose_depth", 0)
        if depth >= 1 and COMPOSED_WORKFLOW_READY_KEY not in bb.scratch:
            self.ctx.tracer.emit("COORDINATOR", "info", "已达自组合深度上限，跳过嵌套 compose")
            return
        bb.scratch["_compose_depth"] = depth + 1

        attempts = max(0, self.ctx.settings.max_replans) + 1
        for attempt in range(attempts):
            if attempt > 0:
                self.ctx.tracer.emit("COORDINATOR", "round", f"第 {attempt} 次重规划（上次零产出）")
                bb.scratch["replan_hint"] = (
                    "上次生成的流程没有产出任何研究结果；请改用更充分的流程"
                    "（至少包含 planner 与 researcher，必要时加 reflect_loop 补洞）。"
                )
                bb.scratch.pop(COMPOSED_WORKFLOW_READY_KEY, None)
                bb.scratch.pop(COMPOSE_PROGRESS_KEY, None)
            generated = self._restored_composed_workflow(bb) if attempt == 0 else None
            if generated is None:
                generated = await self._generate(step.agent, bb)
            if generated is None:  # 校验失败已回退执行 deep
                bb.scratch.pop(COMPOSED_WORKFLOW_READY_KEY, None)
                bb.scratch.pop(COMPOSE_PROGRESS_KEY, None)
                bb.scratch.pop("_compose_depth", None)
                return
            await self.run(
                generated,
                bb,
                _compose_key=self._composed_workflow_key(generated),
            )  # run 内部已逐步隔离失败
            if bb.results:  # 有研究产出即视为成功
                bb.scratch.pop(COMPOSED_WORKFLOW_READY_KEY, None)
                bb.scratch.pop(COMPOSE_PROGRESS_KEY, None)
                bb.scratch.pop("_compose_depth", None)
                return
            if self._exhausted():  # 预算耗尽：不再重规划
                break
        # 重规划预算用尽仍零产出：保留已生成的（可能为空的）报告，不再强行
        bb.scratch.pop(COMPOSED_WORKFLOW_READY_KEY, None)
        bb.scratch.pop(COMPOSE_PROGRESS_KEY, None)
        bb.scratch.pop("_compose_depth", None)

    async def _generate(self, coordinator: str, bb: Blackboard) -> Workflow | None:
        """运行 Coordinator 产出并校验一份流程；不合法则回退执行内置 deep 并返回 None。"""
        await self._resolve(coordinator).step(bb, self.ctx)  # 写 bb.scratch["composed_workflow"]
        raw = bb.scratch.get("composed_workflow") or {}
        gen = GeneratedWorkflow.model_validate(raw) if raw else GeneratedWorkflow()
        errors = validate_workflow(
            gen.steps, set(available()), max_rounds_cap=self.ctx.settings.max_rounds
        )
        if errors:
            from .workflows import DEEP

            self.ctx.tracer.emit(
                "COORDINATOR", "info", f"生成流程未通过校验，回退 deep：{'；'.join(errors)}"
            )
            await self.run(DEEP, bb)
            return None
        workflow = Workflow(name="generated", description=gen.description, steps=gen.steps)
        bb.scratch[COMPOSED_WORKFLOW_READY_KEY] = self._composed_workflow_key(workflow)
        bb.scratch[COMPOSE_PROGRESS_KEY] = {
            "version": 1,
            "workflow": bb.scratch[COMPOSED_WORKFLOW_READY_KEY],
            "next_step": 0,
        }
        return workflow

    def _restored_composed_workflow(self, bb: Blackboard) -> Workflow | None:
        """Recover a validated generated definition, if its coordinator committed it."""
        raw = bb.scratch.get("composed_workflow")
        ready = bb.scratch.get(COMPOSED_WORKFLOW_READY_KEY)
        if raw is None or ready is None:
            return None
        try:
            generated = GeneratedWorkflow.model_validate(raw)
            workflow = Workflow(
                name="generated", description=generated.description, steps=generated.steps
            )
            errors = validate_workflow(
                workflow.steps, set(available()), max_rounds_cap=self.ctx.settings.max_rounds
            )
            if errors or ready != self._composed_workflow_key(workflow):
                raise ValueError("generated workflow identity mismatch")
        except Exception as exc:
            raise ResearchProgressError("已保存的动态流程无法恢复") from exc
        return workflow

    @staticmethod
    def _composed_workflow_key(workflow: Workflow) -> str:
        payload = json.dumps(workflow.model_dump(mode="json"), sort_keys=True).encode()
        return hashlib.sha256(payload).hexdigest()

    def _collect_subtasks(self, bb: Blackboard, max_teams: int | None) -> list[SubTask]:
        """子任务来源：优先 bb.scratch["subtasks"]（Coordinator/Planner 显式产出），
        否则把已有 plan 的每个子问题各作为一个团队的聚焦点。受 max_teams 上限约束。"""
        raw = bb.scratch.get("subtasks")
        tasks: list[SubTask] = []
        if raw:
            tasks = [SubTask.model_validate(item) for item in raw]
        elif bb.plan is not None:
            tasks = [SubTask(focus=sq.question) for sq in bb.plan.sub_questions]
        cap = max_teams if max_teams is not None else len(tasks)
        return tasks[: max(0, cap)]

    async def _team_fanout(self, step: Step, bb: Blackboard, node_id: str) -> None:
        """Run isolated team workflows, then verify and aggregate in declaration order."""
        from .agents.base import Blackboard

        if self._exhausted() and node_id not in self._teams:
            self.ctx.tracer.emit(
                "ORCHESTRATOR",
                "info",
                "token 预算耗尽，跳过团队检索并直接执行归并终端",
            )
            await self._resolve(step.aggregator).step(bb, self.ctx)
            return

        try:
            subtasks = self._collect_subtasks(bb, step.max_teams)
        except (TypeError, ValueError) as exc:
            if node_id in self._teams:
                raise ResearchProgressError("无法解析已有进度对应的子任务") from exc
            raise
        policy = bb.scratch.get(INTENT_POLICY_SCRATCH_KEY)
        teams = []
        for index, task in enumerate(subtasks):
            child = Blackboard(query=task.focus)
            if isinstance(policy, dict):
                child.scratch[INTENT_POLICY_SCRATCH_KEY] = deepcopy(policy)
            child.scratch["pending_sub_questions"] = [SubQuestion(question=task.focus)]
            workflow = Workflow(name=f"team-{index}", steps=task.steps or _DEFAULT_TEAM_STEPS)
            teams.append(TeamInput(workflow, child))

        progress = self._teams.bind(
            node_id,
            {
                "step": step.model_dump(mode="json"),
                "parent": bb.model_dump(mode="json", exclude={"scratch"}),
                "contract": bb.scratch.get("task_contract"),
                "policy": policy,
                "methods": {
                    key: binding.record["sha256"]
                    for key, binding in getattr(self.ctx, "method_bindings", {}).items()
                },
            },
            teams,
        )
        if not subtasks:
            self.ctx.tracer.emit("ORCHESTRATOR", "info", "无子任务可分派，直接生成归并报告")
            # team_fanout 的 aggregator 是声明上的报告终端。即使 Planner
            # 返回空计划或前序步骤因预算被跳过，也必须实际执行终端角色，
            # 让 require_report 得到一份说明性而非直接失败的结果。
            await self._resolve(step.aggregator).step(bb, self.ctx)
            return
        pending = [
            subtasks[i].focus for i, slot in enumerate(progress.slots) if slot.results is None
        ]
        if pending:
            self.ctx.tracer.emit(
                "ORCHESTRATOR",
                "info",
                f"分派 {len(pending)} 个子团队并行研究",
                data={"teams": pending},
            )

        async def execute(team: TeamInput, slot: TeamSlot) -> None:
            await self.run(team.workflow, team.board, _team=slot)

        def isolated(index: int, error: Exception) -> None:
            self.ctx.tracer.emit("AGGREGATOR", "error", f"子团队 {index} 失败，已隔离：{error}")

        await progress.collect(
            bb, teams, execute, isolated, recover_transient=self._recover_transient
        )
        if progress.verified is None:
            await verify_claim_consistency(
                bb.results,
                ClaimConsistencyVerifier(),
                self.ctx.llm_for("evidence_verifier"),
                self.ctx.tracer,
                stage="AGGREGATOR",
            )
            progress.save_verified(bb.results)
        await self._resolve(step.aggregator).step(bb, self.ctx)

    async def _reflect_loop(self, step: Step, bb: Blackboard) -> None:
        reflector = self._resolve(step.reflector)
        researcher = self._resolve(step.researcher)
        configured_rounds = (
            step.max_rounds if step.max_rounds is not None else self.ctx.settings.max_rounds
        )
        rounds = _policy_limit(bb, "max_rounds", configured_rounds)
        from .agents.base import Blackboard
        from .artifacts import ArtifactStore
        from .blocking import run_blocking
        from .execution_policy import transient_failure
        from .reflection_progress import ReflectionProgress

        methods = {
            role: method.record["sha256"]
            for role, method in getattr(self.ctx, "method_bindings", {}).items()
            if role in {step.reflector, step.researcher}
        }
        progress = ReflectionProgress(self.ctx.artifact_store, {
            "version": 1, "run_id": self.ctx.run_id,
            **({"methods": methods} if methods else {}),
            "step": step.model_dump(mode="json"), "rounds": rounds,
            "input": bb.model_dump(mode="json", exclude={"scratch"}),
            "contract": bb.scratch.get("task_contract"),
        }) if isinstance(self.ctx.artifact_store, ArtifactStore) and self.ctx.run_id else None
        start = 0
        pending = False
        saved = await run_blocking(progress.load) if progress else None
        if saved is not None:
            try:
                start = saved["round"]
                if not 0 <= start <= rounds or type(saved["pending"]) is not bool:
                    raise ValueError("invalid reflection state")
                restored = Blackboard.model_validate(saved["blackboard"])
                if restored.query != bb.query:
                    raise ValueError("reflection query mismatch")
                # Preserve current leases, metrics and recovery metadata.
                for key in (
                    ATTEMPTED_SCRATCH_KEY, "reflection_rounds", "pending_sub_questions",
                    "_research_incomplete", "method_receipts",
                ):
                    if key in restored.scratch:
                        bb.scratch[key] = restored.scratch[key]
                bb.results, bb.reflections = restored.results, restored.reflections
                carry_committed_progress(bb, restored)
                pending = saved["pending"]
                if saved.get("complete"):
                    return
            except Exception as exc:
                raise ResearchProgressError("反思进度内容无法恢复") from exc

        async def save(round_no: int, state: Blackboard, *, pending: bool = False,
                       complete: bool = False) -> None:
            if progress:
                await run_blocking(progress.save, {
                    "round": round_no, "pending": pending, "complete": complete,
                    "blackboard": state.model_dump(mode="json"),
                })

        for rnd in range(start, rounds):
            if self._exhausted():
                break
            before = _eligible_finding_count(bb)
            candidate = bb.model_copy(deep=True)
            if not pending:
                try:
                    candidate = await invoke_role(self.ctx, candidate, step.reflector, reflector)
                except (LeaseLostError, ResearchProgressError):
                    raise
                except Exception as exc:
                    if automatic_retry_blocked(exc) or (
                        self._recover_transient and transient_failure(exc)
                    ):
                        raise
                    bb.scratch["_research_incomplete"] = [
                        "反思阶段未完成，需继续研究后判断证据是否充分。"
                    ]
                    self.ctx.tracer.emit(
                        "REFLECTOR",
                        "error",
                        f"第 {rnd + 1} 轮反思失败，保留已有证据进入综合：{exc}",
                    )
                    break
                reflection = candidate.reflections[-1] if candidate.reflections else None
                if (
                    reflection is None
                    or reflection.is_sufficient
                    or not reflection.new_sub_questions
                ):
                    await save(rnd, candidate, complete=True)
                    commit_blackboard(bb, candidate)
                    break
                new_subs = _unseen_sub_questions(
                    candidate, reflection.new_sub_questions, reflection.search_queries
                )
                if not new_subs:
                    await save(rnd, candidate, complete=True)
                    commit_blackboard(bb, candidate)
                    self.ctx.tracer.emit("REFLECTOR", "info", "未提出新的补洞方向，保留未满足项")
                    break
                candidate.scratch.setdefault("reflection_rounds", []).append(
                    {"round": rnd + 1, "sub_questions": new_subs}
                )
                candidate.scratch["pending_sub_questions"] = new_subs
                # Store the exact plan before research; recovery must not ask
                # the model to invent a different set and lose saved results.
                await save(rnd, candidate, pending=True)
            self.ctx.tracer.emit("ORCHESTRATOR", "round", f"第 {rnd + 1} 轮补洞")
            try:
                candidate = await invoke_role(self.ctx, candidate, step.researcher, researcher)
            except (LeaseLostError, ResearchProgressError):
                raise
            except Exception as exc:
                carry_committed_progress(bb, candidate)
                if automatic_retry_blocked(exc) or (
                    self._recover_transient and transient_failure(exc)
                ):
                    raise
                bb.scratch["_research_incomplete"] = [
                    "补洞检索未完成，需继续研究后判断证据是否充分。"
                ]
                self.ctx.tracer.emit("RESEARCHER", "error", f"补洞未完成，保留证据：{exc}")
                break
            gained = _eligible_finding_count(candidate) - before
            await save(rnd + 1, candidate, complete=gained <= 0 or rnd + 1 == rounds)
            commit_blackboard(bb, candidate)
            pending = False
            if gained <= 0:
                self.ctx.tracer.emit(
                    "ORCHESTRATOR", "info", "本轮未新增合格证据，保留缺口并停止补洞"
                )
                break
            if (
                progress is not None
                and rnd + 1 < rounds
                and await self._slice_yield_due()
            ):
                raise TaskYield("reflection round saved")
