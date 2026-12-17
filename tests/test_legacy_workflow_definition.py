"""「自定义工作流编排」删除之后仍须保留的行为。

用户自建流程的入口（``/api/workflows/custom``、按名回查 ``workflow_def`` 表）已删除，
新任务的流程只由内置注册表决定。但历史上用自建流程跑过的任务，其定义已冻结在各自
checkpoint 的 ``execution.definition``（``steps`` / ``nodes`` / ``edges``）里，这些任务
的恢复与回放必须照常工作。本文件锁住：

1. 冻结的旧定义（线性与图两种形态）仍由编排器原样交给引擎执行、续跑；
2. 运行期对旧定义的终端校验、「没产出报告就算失败」照常生效；
3. ``workflow_def`` 表保留但不再有访问路径：表里残留的行不会被任何入口执行或列出；
4. 角色卡的终端角色判定（``/api/roles`` 的 ``produces_report``）不受影响。
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import httpx
import pytest
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from deep_research import api
from deep_research.agents.base import Blackboard
from deep_research.catalog.repository import CatalogRepository
from deep_research.config import Settings
from deep_research.http import admission
from deep_research.models import Report, ResearchPlan, SubQuestion
from deep_research.orchestration import OrchestrationRuntime, RunStatus, StepStatus, WorkflowRun
from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
from deep_research.persistence import orm
from deep_research.persistence.db import create_all
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.workflow import Workflow
from deep_research.workflows import WORKFLOWS
from tests.fakes import FakeLLM, FakeSearch

_QUERY = "测试问题"
_STEPS = [
    {"kind": "agent", "agent": "planner"},
    {"kind": "agent", "agent": "researcher"},
    {"kind": "agent", "agent": "synthesizer"},
]


class _RoleOnlyCatalog:
    """最小 CatalogSource：只有角色卡 / 模型档案接口，没有任何流程查询入口。"""

    async def list_agents(self):  # type: ignore[no-untyped-def]
        return []

    async def get_profile_full(self, profile_id: str):  # type: ignore[no-untyped-def]
        return None

    async def get_default_profile(self):  # type: ignore[no-untyped-def]
        return None


def _frozen_execution(definition: dict, settings: Settings) -> WorkflowRun:
    """还原旧任务入队时的状态：流程名不在内置注册表里，定义已冻结进 execution。"""
    assert definition["name"] not in WORKFLOWS
    execution = create_initial_execution(_QUERY, definition["name"], settings)
    assert not execution.definition  # 非内置名不会从注册表取到定义
    execution.definition = Workflow.model_validate(definition).model_dump(mode="json")
    return execution


def _stages(agent: DeepResearchAgent) -> set[str]:
    return {event.stage for event in agent.tracer.events}


# ── 冻结的旧定义仍能执行与续跑 ────────────────────────────────────────────


@pytest.mark.asyncio
async def test_frozen_legacy_steps_definition_runs_as_authored(settings) -> None:
    """线性旧定义：按冻结的 steps 执行，而不是回退到默认 deep 流程。"""
    execution = _frozen_execution({"name": "my-quick", "steps": _STEPS}, settings)
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        workflow="my-quick",
        catalog_repo=_RoleOnlyCatalog(),
        initial_execution=execution,
    )
    try:
        report = await agent.run(_QUERY)
    finally:
        await agent.aclose()

    assert isinstance(report, Report)
    stages = _stages(agent)
    assert {"PLANNER", "RESEARCHER", "SYNTHESIZER"} <= stages
    assert "REFLECTOR" not in stages  # 旧流程没有放反思；出现即说明被换成了 deep


@pytest.mark.asyncio
async def test_frozen_legacy_graph_checkpoint_resumes_through_orchestrator(settings) -> None:
    """图形态旧 checkpoint：已完成的节点不重跑，其余节点按冻结的 nodes / edges 续跑。"""
    definition = {
        "name": "my-graph",
        "description": "构建页保存过的图流程",
        "steps": _STEPS,
        "nodes": [
            {"id": "plan", "type": "step", "position": {"x": 0, "y": 0}, "step": _STEPS[0]},
            {"id": "research", "type": "step", "position": {"x": 0, "y": 150}, "step": _STEPS[1]},
            {"id": "synth", "type": "step", "position": {"x": 0, "y": 300}, "step": _STEPS[2]},
        ],
        "edges": [
            {"id": "pr", "source": "plan", "target": "research"},
            {"id": "rs", "source": "research", "target": "synth"},
        ],
    }
    execution = _frozen_execution(definition, settings)
    frozen = dict(execution.definition)

    # 模拟「规划节点跑完后进程中断」留下的 checkpoint
    runtime = OrchestrationRuntime()
    runtime.adopt(execution)
    planned = runtime.create_step(node_id="plan", label="planner", kind="agent", agent="planner")
    runtime.start_step(planned)
    runtime.complete_step(planned)
    blackboard = Blackboard.model_validate(execution.checkpoint)
    blackboard.plan = ResearchPlan(
        interpretation="中断前的计划",
        sub_questions=[SubQuestion(question="续跑子问题")],
    )
    execution = runtime.save_checkpoint(blackboard.model_dump(mode="json"), frozen).model_copy(
        deep=True
    )

    repo = InMemoryRepository()
    run_id = await repo.create_run(_QUERY)
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        workflow="my-graph",
        catalog_repo=_RoleOnlyCatalog(),
        repo=repo,
        run_id=run_id,
        resume_execution=execution,
    )
    try:
        report = await agent.run(_QUERY)
    finally:
        await agent.aclose()

    assert report.markdown
    stages = _stages(agent)
    assert "PLANNER" not in stages  # 已完成的规划节点没有重跑
    assert {"RESEARCHER", "SYNTHESIZER"} <= stages
    assert "REFLECTOR" not in stages

    detail = await repo.get_run(run_id)
    assert detail is not None and detail.orchestration is not None
    assert detail.orchestration.status == RunStatus.SUCCEEDED
    assert detail.orchestration.definition == frozen  # 冻结定义原样保留，可回放、可展示
    latest = {step.node_id: step.status for step in detail.orchestration.steps}
    assert latest == {
        "plan": StepStatus.SUCCEEDED,
        "research": StepStatus.SUCCEEDED,
        "synth": StepStatus.SUCCEEDED,
    }


# ── 运行期对旧定义的校验照常生效 ──────────────────────────────────────────


@pytest.mark.asyncio
async def test_frozen_graph_with_nonterminal_synthesizer_fails(settings) -> None:
    execution = _frozen_execution(
        {
            "name": "invalid-order",
            "steps": [_STEPS[2], _STEPS[1]],
            "nodes": [
                {"id": "synth", "step": _STEPS[2]},
                {"id": "research", "step": _STEPS[1]},
            ],
            "edges": [{"id": "sr", "source": "synth", "target": "research"}],
        },
        settings,
    )
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        workflow="invalid-order",
        catalog_repo=_RoleOnlyCatalog(),
        initial_execution=execution,
    )

    try:
        with pytest.raises(ValueError, match="Synthesizer"):
            await agent.run(_QUERY)
    finally:
        await agent.aclose()
    assert any(
        event.stage == "ORCHESTRATOR" and event.type == "error" for event in agent.tracer.events
    )


@pytest.mark.asyncio
async def test_frozen_legacy_steps_with_nonterminal_synthesizer_fails(settings) -> None:
    execution = _frozen_execution(
        {"name": "invalid-legacy-order", "steps": [_STEPS[2], _STEPS[1]]}, settings
    )
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        workflow="invalid-legacy-order",
        catalog_repo=_RoleOnlyCatalog(),
        initial_execution=execution,
    )

    try:
        with pytest.raises(ValueError, match="收尾"):
            await agent.run(_QUERY)
    finally:
        await agent.aclose()


@pytest.mark.asyncio
async def test_frozen_graph_fails_when_terminal_condition_prevents_report(settings) -> None:
    execution = _frozen_execution(
        {
            "name": "conditional-no-report",
            "steps": _STEPS,
            "nodes": [
                {"id": "plan", "step": _STEPS[0]},
                {"id": "research", "step": _STEPS[1]},
                {"id": "synth", "step": _STEPS[2]},
            ],
            "edges": [
                {"id": "pr", "source": "plan", "target": "research"},
                {
                    "id": "rs",
                    "source": "research",
                    "target": "synth",
                    "condition": "state.scratch.never == true",
                },
            ],
        },
        settings,
    )
    repo = InMemoryRepository()
    run_id = await repo.create_run(_QUERY)
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        workflow="conditional-no-report",
        catalog_repo=_RoleOnlyCatalog(),
        repo=repo,
        run_id=run_id,
        initial_execution=execution,
    )

    try:
        with pytest.raises(RuntimeError, match="未生成报告"):
            await agent.run(_QUERY)
    finally:
        await agent.aclose()

    detail = await repo.get_run(run_id)
    assert detail is not None
    assert detail.status == "error"
    assert detail.report is None
    assert detail.orchestration is not None
    assert detail.orchestration.status == RunStatus.FAILED


# ── workflow_def 表保留，但不再有访问路径 ─────────────────────────────────


@pytest.fixture
async def leftover_catalog():
    """真实 catalog 仓储，库里留着一条功能删除前保存的自建流程。"""
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        poolclass=StaticPool,
        connect_args={"check_same_thread": False},
    )
    await create_all(engine)  # workflow_def 表与 ORM 模型仍在，建表不受影响
    sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
    async with sessionmaker() as session, session.begin():
        session.add(orm.WorkflowDefRow(name="my-quick", steps=_STEPS, enabled=1))
    yield CatalogRepository(sessionmaker)
    await engine.dispose()


@pytest.fixture
def leftover_app(leftover_catalog, monkeypatch):
    repo = InMemoryRepository()
    monkeypatch.setattr(
        api.app.state, "settings", Settings(tavily_api_key="test-tavily-key"), raising=False
    )
    monkeypatch.setattr(api.app.state, "repo", repo, raising=False)
    monkeypatch.setattr(api.app.state, "catalog", leftover_catalog, raising=False)
    monkeypatch.setattr(api.app.state, "live", {}, raising=False)
    monkeypatch.setattr(api.app.state, "tasks", set(), raising=False)
    return repo


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=ASGITransport(app=api.app), base_url="http://test")


@pytest.mark.asyncio
async def test_leftover_workflow_row_is_not_resolved_by_name(settings, leftover_catalog) -> None:
    """新任务按名取流程只认内置注册表：表里残留的同名定义不会被执行，回退 deep。"""
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        workflow="my-quick",
        catalog_repo=leftover_catalog,
    )
    try:
        await agent.run(_QUERY)
    finally:
        await agent.aclose()

    # 残留定义里没有反思步骤；跑出 REFLECTOR 说明走的是默认 deep
    assert {"PLANNER", "RESEARCHER", "REFLECTOR", "SYNTHESIZER"} <= _stages(agent)


@pytest.mark.asyncio
async def test_custom_workflow_routes_are_gone_and_listing_is_builtin_only(leftover_app) -> None:
    async with _client() as client:
        for method, path in [
            ("GET", "/api/workflows/custom"),
            ("POST", "/api/workflows/custom"),
            ("PUT", "/api/workflows/custom/some-id"),
            ("DELETE", "/api/workflows/custom/some-id"),
        ]:
            response = await client.request(method, path, json={"name": "x", "steps": _STEPS})
            assert response.status_code == 404, (method, path)

        listed = (await client.get("/api/workflows")).json()

    # 产品面只暴露内置公开流程；guarded 等实现别名与残留的自建流程都不出现
    assert {item["name"] for item in listed} == {"deep", "quick", "hsi_review"}
    assert {item["custom"] for item in listed} == {"False"}
    assert [item["name"] for item in listed if item["default"] == "True"] == ["deep"]


@pytest.mark.asyncio
async def test_create_run_freezes_builtin_definition_for_leftover_name(
    leftover_app, monkeypatch
) -> None:
    """建任务时请求里带残留的自建流程名：冻结进 checkpoint 的是内置定义。"""

    async def noop_execute(*args, **kwargs):  # type: ignore[no-untyped-def]
        return None

    monkeypatch.setattr(api, "_execute", noop_execute)
    monkeypatch.setattr(admission, "check_rate_limit", AsyncMock(return_value=None))
    async with _client() as client:
        response = await client.post(
            "/api/runs", json={"query": "比较两种方法的差异", "workflow": "my-quick"}
        )
    await asyncio.gather(*api.app.state.tasks)

    assert response.status_code == 202, response.text
    detail = await leftover_app.get_run(response.json()["run_id"])
    assert detail is not None and detail.orchestration is not None
    definition = detail.orchestration.definition
    assert definition["name"] in WORKFLOWS
    assert definition == WORKFLOWS[definition["name"]].model_dump(mode="json")
    assert detail.orchestration.workflow_name == definition["name"]


# ── 角色卡的终端角色判定（/api/roles）────────────────────────────────────


@pytest.mark.asyncio
async def test_roles_endpoint_lists_composable_builtins_and_cards(leftover_app) -> None:
    async with _client() as client:
        writer = await client.post(
            "/api/agents",
            json={
                "name": "my-writer",
                "behavior": "synthesize",
                "display_name": "Writer",
                "description": "把发现写成终稿报告",
            },
        )
        critic = await client.post(
            "/api/agents", json={"name": "my-critic", "behavior": "critique"}
        )
        disabled = await client.post(
            "/api/agents",
            json={"name": "disabled-writer", "behavior": "synthesize", "enabled": False},
        )
        assert writer.status_code == critic.status_code == disabled.status_code == 201

        by_name = {role["name"]: role for role in (await client.get("/api/roles")).json()}

    names = set(by_name)
    assert {"planner", "researcher", "synthesizer"} <= names
    assert "coordinator" not in names  # compose 专用原语，不在可编排列表
    assert by_name["synthesizer"]["produces_report"] is True
    assert by_name["my-writer"]["produces_report"] is True
    assert by_name["my-critic"]["produces_report"] is False
    assert "disabled-writer" not in names
    # 内置角色须有中文 label 与职责描述，自定义卡片的 description 必须透传
    assert by_name["planner"]["label"] == "规划师"
    for builtin_name in ("planner", "researcher", "reflector", "synthesizer", "critic"):
        assert by_name[builtin_name]["description"]
    assert by_name["my-writer"]["description"] == "把发现写成终稿报告"


@pytest.mark.asyncio
async def test_roles_endpoint_uses_effective_behavior_of_builtin_name_override(
    leftover_app,
) -> None:
    async with _client() as client:
        override = await client.post(
            "/api/agents", json={"name": "synthesizer", "behavior": "research"}
        )
        assert override.status_code == 201

        roles = {role["name"]: role for role in (await client.get("/api/roles")).json()}

    assert roles["synthesizer"]["builtin"] is False
    assert roles["synthesizer"]["produces_report"] is False
