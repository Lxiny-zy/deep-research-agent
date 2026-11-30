"""验证声明式工作流引擎与可扩展性：

- 不同 workflow 走不同流程（deep vs quick vs reviewed）
- 新增 Critic 角色 + reviewed 流程：未改引擎/编排器即可被调度并发出自有事件
- 角色注册表按名解析
"""

from __future__ import annotations

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.critic import Critique
from deep_research.models import Report
from deep_research.observability import Tracer
from deep_research.orchestrator import DeepResearchAgent
from deep_research.registry import available, create
from deep_research.workflow import (
    Step,
    Workflow,
    WorkflowEngine,
    validate_workflow,
    validate_workflow_graph_terminal,
    validate_workflow_steps_terminal,
)
from deep_research.workflows import WORKFLOWS, get_workflow
from tests.fakes import FakeLLM, FakeSearch


class CriticAwareLLM(FakeLLM):
    """在 FakeLLM 基础上支持 Critique schema，让 Critic 角色可端到端运行。"""

    async def parse(self, system, user, schema, *, temperature=0.2, retries=2):
        if schema is Critique:
            return Critique(overall="可接受", issues=["X 论据偏弱"], suggestions=["补充 Y"])
        return await super().parse(system, user, schema, temperature=temperature, retries=retries)


@pytest.mark.asyncio
async def test_registry_resolves_builtin_roles():
    for name in ("planner", "researcher", "reflector", "synthesizer", "critic"):
        assert name in available()
        assert create(name).name == name


@pytest.mark.asyncio
async def test_quick_workflow_skips_reflection(settings):
    agent = DeepResearchAgent(settings, llm=FakeLLM(), search_tool=FakeSearch(), workflow="quick")
    report = await agent.run("测试问题")
    assert isinstance(report, Report)
    stages = {e.stage for e in agent.tracer.events}
    assert "REFLECTOR" not in stages  # quick 流程不含反思
    assert {"PLANNER", "RESEARCHER", "SYNTHESIZER"} <= stages


@pytest.mark.asyncio
async def test_deep_workflow_includes_reflection(settings):
    agent = DeepResearchAgent(settings, llm=FakeLLM(), search_tool=FakeSearch(), workflow="deep")
    await agent.run("测试问题")
    stages = {e.stage for e in agent.tracer.events}
    assert {"PLANNER", "RESEARCHER", "REFLECTOR", "SYNTHESIZER"} <= stages


@pytest.mark.asyncio
async def test_reviewed_workflow_runs_new_critic_role(settings):
    """新增角色 + 新增流程：引擎/编排器零改动即可调度，并发出自有 CRITIC 事件。"""
    agent = DeepResearchAgent(
        settings, llm=CriticAwareLLM(), search_tool=FakeSearch(), workflow="reviewed"
    )
    report = await agent.run("测试问题")
    assert isinstance(report, Report)
    stages = {e.stage for e in agent.tracer.events}
    assert "CRITIC" in stages  # 开放 Stage 枚举后，新角色能发自己的事件
    critic_done = [e for e in agent.tracer.events if e.stage == "CRITIC" and e.type == "info"]
    assert critic_done and critic_done[-1].data["issues"]


@pytest.mark.parametrize(
    ("name", "kinds", "terminal"),
    [
        ("brief", ["agent", "agent", "agent"], "synthesizer"),
        ("fact_check", ["agent", "agent", "reflect_loop", "agent"], "synthesizer"),
        ("monitoring", ["agent", "team_fanout"], "aggregator"),
    ],
)
def test_extended_builtin_workflow_templates_are_terminal(name, kinds, terminal):
    """新增模板必须注册、结构稳定，并由报告角色（或聚合角色）收尾。"""
    workflow = get_workflow(name)
    assert WORKFLOWS[name] is workflow
    assert [step.kind for step in workflow.steps] == kinds
    last = workflow.steps[-1]
    if last.kind == "agent":
        assert last.agent == terminal
    else:
        assert last.kind == "team_fanout"
        assert last.aggregator == terminal
    # team_fanout 的 aggregator 也属于报告终端，不能被校验器误判为未收尾。
    assert validate_workflow_steps_terminal(workflow.steps) == []


def test_hsi_review_template_reuses_reviewed_chain_and_critic() -> None:
    workflow = get_workflow("hsi_review")
    assert WORKFLOWS["hsi_review"] is workflow
    assert [step.kind for step in workflow.steps] == [
        "agent",
        "agent",
        "reflect_loop",
        "agent",
        "agent",
    ]
    assert workflow.steps[-1].agent == "critic"


def test_monitoring_template_caps_team_fanout_and_keeps_legacy_default():
    monitoring = get_workflow("monitoring")
    fanout = monitoring.steps[-1]
    assert fanout.kind == "team_fanout"
    assert fanout.max_teams == 4
    assert get_workflow(None).name == "deep"
    assert get_workflow("does-not-exist").name == "deep"


def test_team_fanout_aggregator_is_a_graph_terminal():
    node = {
        "id": "fanout",
        "step": Step(kind="team_fanout", aggregator="aggregator").model_dump(mode="json"),
    }
    assert validate_workflow_graph_terminal([node], []) == []


@pytest.mark.asyncio
async def test_unknown_workflow_falls_back_to_default(settings):
    agent = DeepResearchAgent(
        settings, llm=FakeLLM(), search_tool=FakeSearch(), workflow="does-not-exist"
    )
    await agent.run("测试问题")
    stages = {e.stage for e in agent.tracer.events}
    assert {"PLANNER", "RESEARCHER", "REFLECTOR", "SYNTHESIZER"} <= stages  # 回退到 deep


def test_validate_workflow_rules_and_custom_terminal():
    """校验器：拒未注册角色 / 无终端 / 嵌套 compose；terminal_roles 可把自定义角色计为终端。"""
    avail = {"planner", "researcher", "synthesizer", "my_writer"}

    # 合法：以内置 synthesizer 收尾
    ok = [Step(kind="agent", agent="researcher"), Step(kind="agent", agent="synthesizer")]
    assert validate_workflow(ok, avail, max_rounds_cap=2) == []

    # 引用未注册角色
    assert validate_workflow(
        [Step(kind="agent", agent="ghost"), Step(kind="agent", agent="synthesizer")],
        avail,
        max_rounds_cap=2,
    )

    # 缺终端角色
    assert any(
        "终端" in e
        for e in validate_workflow([Step(kind="agent", agent="planner")], avail, max_rounds_cap=2)
    )

    # 报告角色存在但不收尾：会在研究结果写入前生成空报告
    wrong_order = [Step(agent="synthesizer"), Step(agent="researcher")]
    assert any("收尾" in e for e in validate_workflow(wrong_order, avail, max_rounds_cap=2))

    # 禁止顶层编排原语出现在自建流程里
    assert validate_workflow([Step(kind="compose", agent="coordinator")], avail, max_rounds_cap=2)

    # 自定义 synthesize 卡片经 terminal_roles 计为终端 → 通过
    custom = [Step(kind="agent", agent="researcher"), Step(kind="agent", agent="my_writer")]
    assert validate_workflow(custom, avail, max_rounds_cap=2) != []  # 默认不认 my_writer
    assert validate_workflow(custom, avail, max_rounds_cap=2, terminal_roles={"my_writer"}) == []


def test_card_behavior_decides_terminal_roles_for_validation():
    """终端角色按角色卡最终生效的 behavior 判定，再交给校验器：

    - 已启用的 synthesize 卡片可以收尾；critique 卡片与已停用的卡片不行；
    - 与内置角色同名的卡片若改了 behavior，该内置名就不再是终端角色。
    """
    from deep_research.catalog.dto import AgentCardView
    from deep_research.catalog.runtime import terminal_roles_for_cards

    def card(name: str, behavior: str, *, enabled: bool = True) -> AgentCardView:
        return AgentCardView(id=name, name=name, behavior=behavior, enabled=enabled)

    cards = [
        card("my-writer", "synthesize"),
        card("my-critic", "critique"),
        card("disabled-writer", "synthesize", enabled=False),
    ]
    terminals = terminal_roles_for_cards(cards)
    assert {"synthesizer", "my-writer"} <= terminals
    assert not {"my-critic", "disabled-writer"} & terminals

    avail = {"planner", "researcher", "synthesizer", "my-writer", "my-critic"}
    custom_terminal = [Step(agent="researcher"), Step(agent="my-writer")]
    assert (
        validate_workflow(custom_terminal, avail, max_rounds_cap=2, terminal_roles=terminals) == []
    )
    not_terminal = [Step(agent="researcher"), Step(agent="my-critic")]
    assert any(
        "终端" in e
        for e in validate_workflow(not_terminal, avail, max_rounds_cap=2, terminal_roles=terminals)
    )

    # 同名覆盖：synthesizer 卡片改成 research 行为后，标准三步流程失去终端
    overridden = terminal_roles_for_cards([card("synthesizer", "research")])
    assert "synthesizer" not in overridden
    standard = [Step(agent="planner"), Step(agent="researcher"), Step(agent="synthesizer")]
    assert validate_workflow(standard, avail, max_rounds_cap=2) == []
    assert any(
        "终端" in e
        for e in validate_workflow(standard, avail, max_rounds_cap=2, terminal_roles=overridden)
    )


def test_graph_terminal_validation_requires_every_branch_to_reach_the_report_node():
    """图流程（旧 checkpoint 冻结的定义、外部计划编译结果）必须汇入唯一的报告节点。"""
    from deep_research.orchestration import WorkflowEdge, WorkflowNode, graph_topo_layers

    def node(node_id: str, agent: str) -> dict:
        return {"id": node_id, "step": {"kind": "agent", "agent": agent}}

    def edge(source: str, target: str) -> dict:
        return {"id": f"{source}{target}", "source": source, "target": target}

    plan, research, synth = node("a", "planner"), node("b", "researcher"), node("c", "synthesizer")
    second_research = node("d", "researcher")

    # 线性、以及「分叉后汇合」的图都合法
    assert (
        validate_workflow_graph_terminal([plan, research, synth], [edge("a", "b"), edge("b", "c")])
        == []
    )
    diamond = [edge("a", "b"), edge("a", "d"), edge("b", "c"), edge("d", "c")]
    assert validate_workflow_graph_terminal([plan, research, second_research, synth], diamond) == []

    # 分叉后有一支没有汇入报告节点
    unmerged = validate_workflow_graph_terminal(
        [plan, research, synth], [edge("a", "b"), edge("a", "c")]
    )
    assert unmerged and "Synthesizer" in unmerged[0]

    # 报告节点不是终点：会在研究结果写入前生成报告
    early = validate_workflow_graph_terminal(
        [node("synth", "synthesizer"), node("research", "researcher")], [edge("synth", "research")]
    )
    assert early and "Synthesizer" in early[0]

    # 自定义终端角色经 terminal_roles 生效
    writer_graph = [plan, node("w", "my-writer")]
    assert validate_workflow_graph_terminal(writer_graph, [edge("a", "w")]) != []
    assert (
        validate_workflow_graph_terminal(
            writer_graph, [edge("a", "w")], terminal_roles={"my-writer"}
        )
        == []
    )

    # 执行顺序由边决定，而不是节点在列表里的先后
    layers = graph_topo_layers(
        [WorkflowNode.model_validate(n) for n in (plan, research, synth)],
        [WorkflowEdge.model_validate(e) for e in (edge("b", "a"), edge("a", "c"))],
    )
    assert [[n.id for n in layer] for layer in layers] == [["b"], ["a"], ["c"]]


def test_validate_workflow_caps_retry_budget():
    """字段级合法（max_attempts≤10、retry_backoff≤60）也不许组合出小时级最坏退避。"""
    avail = {"researcher", "synthesizer"}

    # 单步重试次数超上限
    too_many = [
        Step(agent="researcher", max_attempts=10, retry_backoff=0),
        Step(agent="synthesizer"),
    ]
    assert any("重试次数" in e for e in validate_workflow(too_many, avail, max_rounds_cap=2))

    # 全流程最坏退避总时长超上限：30 * (2^4 - 1) = 450s > 120s
    too_long = [
        Step(agent="researcher", max_attempts=5, retry_backoff=30),
        Step(agent="synthesizer"),
    ]
    assert any("退避总时长" in e for e in validate_workflow(too_long, avail, max_rounds_cap=2))

    # 合理的重试配置照常通过：5 * (2^2 - 1) = 15s ≤ 120s
    ok = [
        Step(agent="researcher", max_attempts=3, retry_backoff=5),
        Step(agent="synthesizer"),
    ]
    assert validate_workflow(ok, avail, max_rounds_cap=2) == []


@pytest.mark.asyncio
async def test_step_named_orchestrator_error_does_not_use_reserved_stage(settings):
    """用户角色卡可叫 "orchestrator"：其失败事件不得占用保留 Stage（运行终态判定）。"""

    class BrokenOrchestratorCard:
        name = "orchestrator"

        async def step(self, bb: Blackboard, ctx: RunContext) -> Blackboard:
            raise RuntimeError("card failure")

    tracer = Tracer()
    ctx = RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=tracer, settings=settings)
    engine = WorkflowEngine(ctx, resolver={"orchestrator": BrokenOrchestratorCard()}.__getitem__)

    await engine.run(
        Workflow(name="user-card", steps=[Step(agent="orchestrator")]),
        Blackboard(query="Q"),
    )

    errors = [e for e in tracer.events if e.type == "error"]
    assert errors  # 单步失败被隔离并记录……
    assert all(e.stage != "ORCHESTRATOR" for e in errors)  # ……但不冒充运行终态 Stage
    assert any(e.stage == "STEP_ORCHESTRATOR" for e in errors)
