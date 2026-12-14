from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import pytest

from deep_research.config import Settings
from deep_research.orchestrator import DeepResearchAgent
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.persistence.repository import LeaseLostError
from deep_research.planner_runtime import ARTIFACT_MANIFEST_SCRATCH_KEY, PLAN_SCRATCH_KEY
from deep_research.planning import stable_slug
from deep_research.workflow import WorkflowEngine
from tests.fakes import FakeLLM, FakeSearch


@pytest.mark.asyncio
async def test_planner_driven_run_persists_plan_manifest_and_handoffs(tmp_path: Path) -> None:
    query = "offline planner integration"
    settings = Settings(
        orchestration_mode="planner-driven",
        artifact_root=str(tmp_path / "artifacts"),
        runner_enabled=False,
    )
    settings.max_rounds = 1
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        workflow="quick",
    )
    try:
        report = await agent.run(query)
    finally:
        await agent.aclose()

    assert agent._artifact_store is not None
    root = agent._artifact_store.workspace_root
    assert root.parent == Path(settings.artifact_root) / "runs"
    slug = stable_slug(query)
    plan_path = root / ".framework" / "plans" / f"{slug}.json"
    manifest_path = root / ".framework" / "manifests" / f"{slug}.json"
    assert report.markdown
    assert plan_path.is_file()
    assert manifest_path.is_file()
    assert (root / "work" / slug / "planner" / "plan.json").is_file()
    assert (root / "work" / slug / "researcher" / "results.json").is_file()
    assert (root / "output" / slug / "final" / "report.md").is_file()
    assert (root / "output" / slug / "final" / "report.md").read_text(
        encoding="utf-8"
    ) == report.markdown

    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert plan["slug"] == slug
    assert plan["status"] == "done"
    assert {step["status"] for step in plan["steps"]} == {"done"}
    assert any(item["path"].startswith(f"output/{slug}/final/") for item in manifest["artifacts"])


async def test_checkpoint_does_not_publish_join_before_dispatch(settings, monkeypatch):
    query = "Combine two observations"
    repo = InMemoryRepository()
    run_id = await repo.create_run(query)
    saved = []
    persist = repo.save_orchestration

    async def capture(run_id, execution, **kwargs):
        await persist(run_id, execution, **kwargs)
        saved.append(execution.model_copy(deep=True))

    monkeypatch.setattr(repo, "save_orchestration", capture)
    plan = {
        "slug": "ordered-checkpoint",
        "title": query,
        "steps": [
            {"id": "join", "name": "Join", "prompt": query, "depends_on": ["east", "west"]},
            {"id": "east", "name": "East", "prompt": "Check the eastern reading"},
            {"id": "west", "name": "West", "prompt": "Check the western reading"},
        ],
    }
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        run_id=run_id,
        repo=repo,
        execution_plan=plan,
    )
    try:
        await agent.run(query)
    finally:
        await agent.aclose()

    before_join = [
        run.checkpoint["scratch"]["_execution_plan"]
        for run in saved
        if run.steps and all(s.node_id != "node-join" for s in run.steps)
    ]
    assert before_join
    for snapshot in before_join:
        assert snapshot["status"] == "running"
        join = snapshot["steps"][0]
        assert join["id"] == "join" and join["status"] == "pending"
        assert not join["artifacts"] and "failure" not in join["metadata"]
    assert saved[-1].checkpoint["scratch"]["_execution_plan"]["status"] == "done"


@pytest.mark.parametrize("accepted", [0, 1])
async def test_rejected_planner_write_keeps_last_confirmed_projection(
    settings, monkeypatch, accepted
):
    settings.orchestration_mode = "planner-driven"
    query = "offline checkpoint ownership"
    repo = InMemoryRepository()
    run_id = await repo.create_run(query)
    persist = repo.save_orchestration
    execute = WorkflowEngine.run
    stages, roots = [], []

    def projection(scratch):
        return deepcopy((scratch[PLAN_SCRATCH_KEY], scratch[ARTIFACT_MANIFEST_SCRATCH_KEY]))

    async def observe(self, workflow, bb, **kwargs):
        roots.append((self, bb, projection(bb.scratch)))
        return await execute(self, workflow, bb, **kwargs)

    async def reject(run_id, execution, **kwargs):
        if len(stages) == accepted:
            raise LeaseLostError("write rejected")
        await persist(run_id, execution, **kwargs)
        stages.append(projection(execution.checkpoint["scratch"]))

    monkeypatch.setattr(WorkflowEngine, "run", observe)
    monkeypatch.setattr(repo, "save_orchestration", reject)
    agent = DeepResearchAgent(
        settings,
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        workflow="quick",
        repo=repo,
        run_id=run_id,
    )
    try:
        with pytest.raises(LeaseLostError, match="write rejected"):
            await agent.run(query)
    finally:
        await agent.aclose()
    engine, board, initial = roots[0]
    assert len(stages) == accepted
    expected = stages[-1] if stages else initial
    assert projection(board.scratch) == expected
    assert projection(engine.runtime.run.checkpoint["scratch"]) == expected
    if stages:
        detail = await repo.get_run(run_id)
        assert projection(detail.orchestration.checkpoint["scratch"]) == expected
