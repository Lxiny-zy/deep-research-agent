"""L3 自组合（auto 流程）：Coordinator 运行时生成流程 → 引擎递归执行 → 落库可读。

覆盖：正常自组合、生成不合法的自修复、生成嵌套 compose 的拒绝+回退（保证终止）、
以及 compose 复用同一黑板使落库语义不变。
"""

from __future__ import annotations

import pytest

from deep_research.agents.base import Blackboard
from deep_research.execution_policy import TaskYield
from deep_research.models import Report, ResearchResult
from deep_research.orchestration import WorkflowRun
from deep_research.orchestrator import DeepResearchAgent
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.workflow import GeneratedWorkflow, Step, Workflow
from tests.fakes import FakeLLM, FakeSearch
from tests.test_graph_ready_scheduling import engine_for


class AutoLLM(FakeLLM):
    """对 GeneratedWorkflow 返回预置流程，其余 schema 沿用 FakeLLM。"""

    def __init__(self, steps: list[Step] | None = None) -> None:
        super().__init__()
        self._steps = steps
        self.gw_calls = 0

    async def parse(self, system, user, schema, *, temperature=0.2, retries=2):  # type: ignore[no-untyped-def]
        if schema is GeneratedWorkflow:
            self.gw_calls += 1
            steps = (
                self._steps
                if self._steps is not None
                else [
                    Step(kind="agent", agent="planner"),
                    Step(kind="agent", agent="researcher"),
                    Step(kind="agent", agent="synthesizer"),
                ]
            )
            return GeneratedWorkflow(steps=steps)
        return await super().parse(system, user, schema, temperature=temperature, retries=retries)


@pytest.mark.asyncio
async def test_auto_workflow_composes_and_runs(settings) -> None:
    agent = DeepResearchAgent(settings, llm=AutoLLM(), search_tool=FakeSearch(), workflow="auto")
    report = await agent.run("测试问题")

    assert isinstance(report, Report)
    stages = {e.stage for e in agent.tracer.events}
    assert "COORDINATOR" in stages  # 开放 Stage 后新角色发自有事件
    assert {"PLANNER", "RESEARCHER", "SYNTHESIZER"} <= stages  # 执行了生成的流程
    # Coordinator 把生成的流程作为事件 data 透出，供前端可视化
    coord = [e for e in agent.tracer.events if e.stage == "COORDINATOR" and e.type == "info"]
    assert coord and coord[0].data and coord[0].data["steps"]


@pytest.mark.asyncio
async def test_auto_workflow_persists_via_shared_blackboard(settings) -> None:
    """compose 复用同一黑板：生成流程产出的计划/结果/报告照常落库。"""
    repo = InMemoryRepository()
    run_id = await repo.create_run("测试问题")
    agent = DeepResearchAgent(
        settings, llm=AutoLLM(), search_tool=FakeSearch(), workflow="auto", repo=repo, run_id=run_id
    )
    await agent.run("测试问题")

    detail = await repo.get_run(run_id)
    assert detail is not None
    assert detail.report is not None
    assert detail.results  # 研究结果已落库
    assert detail.sub_questions  # 计划已落库


@pytest.mark.asyncio
async def test_auto_workflow_self_repairs_invalid_plan(settings) -> None:
    """首个生成不合法（引用未注册角色且无终端）→ 回灌自修复一次 → 第二次合法。"""

    class RepairLLM(AutoLLM):
        async def parse(self, system, user, schema, *, temperature=0.2, retries=2):  # type: ignore[no-untyped-def]
            if schema is GeneratedWorkflow:
                self.gw_calls += 1
                if self.gw_calls == 1:
                    return GeneratedWorkflow(steps=[Step(kind="agent", agent="不存在的角色")])
                # 修复后的流程含研究步，确保有产出（避免触发 Phase B 的零产出重规划，隔离本用例）
                return GeneratedWorkflow(
                    steps=[
                        Step(kind="agent", agent="planner"),
                        Step(kind="agent", agent="researcher"),
                        Step(kind="agent", agent="synthesizer"),
                    ]
                )
            return await FakeLLM.parse(
                self, system, user, schema, temperature=temperature, retries=retries
            )

    llm = RepairLLM()
    agent = DeepResearchAgent(settings, llm=llm, search_tool=FakeSearch(), workflow="auto")
    report = await agent.run("测试问题")

    assert isinstance(report, Report)
    assert llm.gw_calls == 2  # 恰好一次自修复
    assert any(
        e.stage == "COORDINATOR" and e.type == "info" and "自修复" in e.message
        for e in agent.tracer.events
    )


@pytest.mark.asyncio
async def test_auto_workflow_rejects_nested_compose_and_terminates(settings) -> None:
    """生成里塞入 compose（自指）→ 校验拒绝 → 回退 deep → 仍产出报告且不无限递归。"""
    llm = AutoLLM(steps=[Step(kind="compose", agent="coordinator")])
    agent = DeepResearchAgent(settings, llm=llm, search_tool=FakeSearch(), workflow="auto")
    report = await agent.run("测试问题")

    assert isinstance(report, Report)
    stages = {e.stage for e in agent.tracer.events}
    assert "SYNTHESIZER" in stages  # 回退 deep 后仍走到综合


@pytest.mark.asyncio
async def test_auto_workflow_replans_on_zero_findings(settings) -> None:
    """首个生成只含 synthesizer（零检索→零产出）→ 有界重规划一次 → 第二次含研究并产出。"""

    class ReplanLLM(AutoLLM):
        async def parse(self, system, user, schema, *, temperature=0.2, retries=2):  # type: ignore[no-untyped-def]
            if schema is GeneratedWorkflow:
                self.gw_calls += 1
                if self.gw_calls == 1:
                    return GeneratedWorkflow(steps=[Step(kind="agent", agent="synthesizer")])
                return GeneratedWorkflow(
                    steps=[
                        Step(kind="agent", agent="planner"),
                        Step(kind="agent", agent="researcher"),
                        Step(kind="agent", agent="synthesizer"),
                    ]
                )
            return await FakeLLM.parse(
                self, system, user, schema, temperature=temperature, retries=retries
            )

    settings.max_replans = 1
    llm = ReplanLLM()
    agent = DeepResearchAgent(settings, llm=llm, search_tool=FakeSearch(), workflow="auto")
    report = await agent.run("测试问题")

    assert isinstance(report, Report)
    assert llm.gw_calls == 2  # 恰好一次重规划
    assert report.citations  # 第二次流程做了研究，报告有引用
    assert any(
        e.stage == "COORDINATOR" and e.type == "round" for e in agent.tracer.events
    )  # 重规划事件已透出


async def test_composed_workflow_resume_does_not_repeat_completed_inner_step(settings) -> None:
    calls: list[str] = []
    second_attempts = 0

    async def action(name, bb):
        nonlocal second_attempts
        calls.append(name)
        if name == "coordinator":
            bb.scratch["composed_workflow"] = {
                "description": "resume probe",
                "steps": [
                    {"agent": "planner"},
                    {"agent": "researcher"},
                    {"agent": "synthesizer"},
                ],
            }
        elif name == "planner":
            bb.scratch["inner_planner_runs"] = bb.scratch.get("inner_planner_runs", 0) + 1
            bb.results.append(ResearchResult(sub_question="inner"))
        elif name == "researcher":
            second_attempts += 1
            if second_attempts == 1:
                raise TaskYield("inner stage checkpoint")
            bb.scratch["inner_research_done"] = True

    parent = Workflow(name="dynamic-parent", steps=[Step(kind="compose", agent="coordinator")])
    first = engine_for(settings, action)
    with pytest.raises(TaskYield, match="inner stage checkpoint"):
        await first.run(parent, Blackboard(query="q"))
    saved = WorkflowRun.model_validate_json(first.runtime.run.model_dump_json())
    assert saved.checkpoint["scratch"].get("_composed_workflow_ready")
    assert saved.checkpoint["scratch"].get("_compose_progress", {}).get("next_step") == 1

    resumed = engine_for(settings, action, resume_run=saved)
    result = await resumed.run(parent, Blackboard.model_validate(saved.checkpoint))

    assert calls.count("coordinator") == 1
    assert calls.count("planner") == 1
    assert calls.count("researcher") == 2
    assert result.scratch["inner_planner_runs"] == 1
    assert result.scratch["inner_research_done"] is True
    assert "_composed_workflow_ready" not in result.scratch
    assert "_compose_progress" not in result.scratch


async def test_separate_compose_steps_generate_separate_workflows(settings) -> None:
    calls: list[str] = []

    async def action(name, bb):
        calls.append(name)
        if name == "coordinator":
            bb.scratch["composed_workflow"] = {
                "steps": [{"agent": "planner"}, {"agent": "synthesizer"}]
            }
        elif name == "planner":
            bb.results.append(ResearchResult(sub_question=f"inner-{len(bb.results)}"))

    parent = Workflow(
        name="two-dynamic-steps",
        steps=[
            Step(kind="compose", agent="coordinator"),
            Step(kind="compose", agent="coordinator"),
        ],
    )
    engine = engine_for(settings, action)
    result = await engine.run(parent, Blackboard(query="q"))

    assert calls.count("coordinator") == 2
    assert calls.count("planner") == 2
    assert len(result.results) == 2


async def test_graph_compose_resume_keeps_inner_prefix_and_definition(settings) -> None:
    """A yielded graph compose node must not regenerate its coordinator prefix."""
    calls: list[str] = []
    researcher_attempts = 0

    async def action(name, bb):
        nonlocal researcher_attempts
        calls.append(name)
        if name == "coordinator":
            bb.scratch["composed_workflow"] = {
                "steps": [
                    {"agent": "planner"},
                    {"agent": "researcher"},
                    {"agent": "synthesizer"},
                ]
            }
        elif name == "planner":
            bb.results.append(ResearchResult(sub_question="inner"))
        elif name == "researcher":
            researcher_attempts += 1
            if researcher_attempts == 1:
                raise TaskYield("inner graph checkpoint")
            bb.scratch["inner_research_done"] = True
        elif name == "synthesizer":
            bb.report = Report(query=bb.query, markdown="done")
        elif name == "after":
            assert bb.report is not None

    parent = Workflow(
        name="graph-dynamic-parent",
        nodes=[
            {"id": "compose", "step": {"kind": "compose", "agent": "coordinator"}},
            {"id": "after", "step": {"agent": "after"}},
        ],
        edges=[{"id": "compose-after", "source": "compose", "target": "after"}],
    )
    first = engine_for(settings, action)
    with pytest.raises(TaskYield, match="inner graph checkpoint"):
        await first.run(parent, Blackboard(query="q"))

    saved = WorkflowRun.model_validate_json(first.runtime.run.model_dump_json())
    pending = saved.checkpoint["_graph_state"]["pending_compose"]["compose"]
    pending_scratch = pending["changes"]["scratch"][1]
    assert pending_scratch["_composed_workflow_ready"]
    assert pending_scratch["_compose_progress"]["next_step"] == 1
    assert pending["changes"]["results"][1][0]["sub_question"] == "inner"
    assert "composed_workflow" not in saved.checkpoint["scratch"]

    resumed = engine_for(settings, action, resume_run=saved)
    result = await resumed.run(parent, Blackboard.model_validate(saved.checkpoint))

    assert calls == [
        "coordinator",
        "planner",
        "researcher",
        "researcher",
        "synthesizer",
        "after",
    ]
    assert len(result.results) == 1
    assert result.scratch["inner_research_done"] is True


async def test_graph_compose_consecutive_yields_keep_original_prefix(settings) -> None:
    """A second interruption extends, rather than replaces, the first envelope."""
    calls: list[str] = []
    researcher_attempts = 0

    async def action(name, bb):
        nonlocal researcher_attempts
        calls.append(name)
        if name == "coordinator":
            bb.scratch["composed_workflow"] = {
                "steps": [{"agent": "planner"}, {"agent": "researcher"}, {"agent": "synthesizer"}]
            }
        elif name == "planner":
            bb.results.append(ResearchResult(sub_question="inner"))
        elif name == "researcher":
            researcher_attempts += 1
            if researcher_attempts < 3:
                raise TaskYield(f"inner graph checkpoint {researcher_attempts}")
            bb.scratch["inner_research_done"] = True
        elif name == "synthesizer":
            bb.report = Report(query=bb.query, markdown="done")

    parent = Workflow(
        name="graph-dynamic-parent-twice",
        nodes=[
            {"id": "compose", "step": {"kind": "compose", "agent": "coordinator"}},
            {"id": "after", "step": {"agent": "after"}},
        ],
        edges=[{"id": "compose-after", "source": "compose", "target": "after"}],
    )

    first = engine_for(settings, action)
    with pytest.raises(TaskYield):
        await first.run(parent, Blackboard(query="q"))
    saved = WorkflowRun.model_validate_json(first.runtime.run.model_dump_json())

    second = engine_for(settings, action, resume_run=saved)
    with pytest.raises(TaskYield):
        await second.run(parent, Blackboard.model_validate(saved.checkpoint))
    saved_again = WorkflowRun.model_validate_json(second.runtime.run.model_dump_json())
    pending = saved_again.checkpoint["_graph_state"]["pending_compose"]["compose"]
    assert pending["changes"]["results"][1][0]["sub_question"] == "inner"

    third = engine_for(settings, action, resume_run=saved_again)
    result = await third.run(parent, Blackboard.model_validate(saved_again.checkpoint))

    assert calls == [
        "coordinator",
        "planner",
        "researcher",
        "researcher",
        "researcher",
        "synthesizer",
        "after",
    ]
    assert len(result.results) == 1


async def test_parallel_graph_compose_progress_is_node_local(settings) -> None:
    """One yielded compose branch cannot resume another branch's definition."""
    settings.workflow_max_concurrency = 2
    calls: list[str] = []
    coordinator_calls = 0
    first_research_attempts = 0

    async def action(name, bb):
        nonlocal coordinator_calls, first_research_attempts
        calls.append(name)
        if name == "coordinator":
            coordinator_calls += 1
            branch = f"branch-{coordinator_calls}"
            bb.scratch["branch"] = branch
            bb.scratch["composed_workflow"] = {
                "steps": [
                    {"agent": "planner"},
                    {"agent": "researcher"},
                    {"agent": "synthesizer"},
                ]
            }
        elif name == "planner":
            bb.results.append(ResearchResult(sub_question=bb.scratch["branch"]))
        elif name == "researcher":
            if bb.scratch["branch"] == "branch-1":
                first_research_attempts += 1
                if first_research_attempts == 1:
                    raise TaskYield("first branch checkpoint")
        elif name == "synthesizer":
            bb.scratch["inner_done"] = bb.scratch["branch"]
        elif name == "join":
            bb.report = Report(
                query=bb.query,
                markdown=",".join(sorted(result.sub_question for result in bb.results)),
            )

    parent = Workflow(
        name="parallel-dynamic-parent",
        nodes=[
            {"id": "compose-a", "step": {"kind": "compose", "agent": "coordinator"}},
            {"id": "compose-b", "step": {"kind": "compose", "agent": "coordinator"}},
            {"id": "join", "step": {"agent": "join"}},
        ],
        edges=[
            {"id": "a-join", "source": "compose-a", "target": "join"},
            {"id": "b-join", "source": "compose-b", "target": "join"},
        ],
    )

    first = engine_for(settings, action)
    with pytest.raises(TaskYield, match="first branch checkpoint"):
        await first.run(parent, Blackboard(query="q"))
    saved = WorkflowRun.model_validate_json(first.runtime.run.model_dump_json())
    pending = saved.checkpoint["_graph_state"]["pending_compose"]
    assert set(pending) == {"compose-a"}

    resumed = engine_for(settings, action, resume_run=saved)
    result = await resumed.run(parent, Blackboard.model_validate(saved.checkpoint))

    assert coordinator_calls == 2
    assert calls.count("planner") == 2
    assert calls.count("researcher") == 3
    assert result.report is not None
    assert result.report.markdown == "branch-1,branch-2"
