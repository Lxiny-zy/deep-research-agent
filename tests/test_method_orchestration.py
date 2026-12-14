"""Offline method dispatch, request visibility, branch isolation and recovery."""

import asyncio
import json

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.artifacts import ArtifactStore
from deep_research.config import Settings
from deep_research.observability import Tracer
from deep_research.orchestration.methods import bind_methods, invoke_role, select_methods
from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.planner_runtime import build_execution_plan, coerce_execution_plan
from deep_research.skills import SkillContractError, SkillResolver, default_skill_resolver
from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
from deep_research.workbench.templates import TASK_TEMPLATES
from deep_research.workflows import WORKFLOWS
from tests.fakes import FakeLLM, FakeSearch, verified_finding


def test_all_template_routes_have_methods_without_mutating_shared_workflows():
    resolver = default_skill_resolver()
    names = {name for t in TASK_TEMPLATES.values() for name in t.strategies.values()}
    for name in names:
        workflow = WORKFLOWS[name]
        original = workflow.model_dump()
        plan = build_execution_plan("offline", workflow)
        select_methods(plan, "比较方法，检查消融，不要推导")
        bound = bind_methods(plan, {}, resolver, resume=False)
        assert workflow.steps[-1].agent in bound
        assert workflow.model_dump() == original
        for role, method in bound.items():
            assert "derivation" not in method.record["resources"]
            if role in {"planner", "peer_reviewer", "paper_reader"}:
                assert method.record["resources"][1:] == ["comparison", "ablation"]
        assert bind_methods(plan, {}, resolver, resume=True) == bound


def test_old_projection_and_changed_resource_on_resume(tmp_path):
    plan = build_execution_plan("Q", WORKFLOWS["paper_read"])
    root = tmp_path / "research-methods"
    (root / "references").mkdir(parents=True)
    (root / "SKILL.md").write_text("Rules", encoding="utf8")
    card = root / "references/reading.md"
    card.write_text("Old", encoding="utf8")
    resolver = SkillResolver([tmp_path])
    assert not bind_methods(plan, {}, resolver, resume=True)
    select_methods(plan, "精读")
    store = ArtifactStore(tmp_path / "workspace")
    old = bind_methods(plan, {}, resolver, resume=False, store=store)
    card.write_text("Changed", encoding="utf8")
    assert "Old" in old["paper_reader"].block
    with pytest.raises(SkillContractError, match="frozen method changed"):
        bind_methods(plan, {}, resolver, resume=True)
    assert bind_methods(plan, {}, resolver, resume=True, store=store) == old
    sha = old["paper_reader"].record["sha256"]
    store.write_control_text(f"methods/{sha}.md", "other content")
    with pytest.raises(SkillContractError, match="frozen method changed"):
        bind_methods(plan, {}, resolver, resume=True, store=store)


class Capture(FakeLLM):
    def __init__(self):
        super().__init__()
        self.prompts = {}

    async def parse(self, system, user, schema, **kwargs):
        self.prompts[schema.__name__] = system + user
        return await super().parse(system, user, schema, **kwargs)

    async def complete(self, system, user, **kwargs):
        self.prompts["complete"] = system + user
        return "# Offline fixture"

    async def stream(self, system, user, **kwargs):
        self.prompts["stream"] = system + user
        yield "## 摘要\n\n发现X [1]。"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("query", "writes"),
    [
        ("比较文献中的实验条件，不做消融分析", False),
        ("compare experiments", True),
    ],
)
async def test_workbench_contract_reaches_research_and_receipts(settings, query, writes):
    initial = create_initial_execution(query, "lit_review", settings)
    initial.checkpoint["scratch"][CONTRACT_SCRATCH_KEY] = build_contract(
        TASK_TEMPLATES["litReview"], query, strategy="deep"
    ).model_dump(mode="json")
    llm = Capture()
    agent = DeepResearchAgent(
        settings,
        llm=llm,
        search_tool=FakeSearch(),
        workflow="lit_review",
        initial_execution=initial,
    )
    try:
        report = await agent.run(query)
        path = next((agent._artifact_store.workspace_root / ".framework/plans").glob("*.json"))
        steps = json.loads(path.read_text(encoding="utf8"))["steps"]
    finally:
        await agent.aclose()
    receipts = {
        s["metadata"]["workflow_agent"]: s["metadata"]["method_receipt"]
        for s in steps
        if s["skills"]
    }
    assert set(receipts) == {"planner", "researcher", "reflector", "survey_writer"}
    for role, receipt in receipts.items():
        assert receipt["prompt_constructed"], role
        assert "comparison" in receipt["resources"] and "ablation" not in receipt["resources"]
        assert receipt["observation"]["artifact"], role
    for key in ("ResearchPlan", "Reflection", "ExtractedFindingList"):
        assert "# 实验可比性" in llm.prompts[key]
    assert "# 实验可比性" not in llm.prompts["SemanticEvidenceDecisionList"]
    if writes:
        assert "# 实验可比性" in llm.prompts["stream"]
        assert llm.prompts["stream"].count("专项线索仅供内部定位") == 1
        assert report.citations
    else:
        assert "没有通过证据门禁" in report.markdown
        assert not report.citations and "stream" not in llm.prompts


@pytest.mark.asyncio
async def test_external_role_and_executor_receive_declared_method_once(tmp_path):
    async def run(enabled):
        shared = {"prompt": "Read skill_deep-read.md", "skills": ["deep-read"] if enabled else []}
        plan = {
            "title": "Compare",
            "slug": "compare",
            "steps": [
                {
                    "id": "searchplan",
                    "name": "Plan",
                    **shared,
                    "operation": {"kind": "agent", "agent": "planner"},
                },
                {
                    "id": "summary",
                    "name": "Summary",
                    **shared,
                    "output_paths": ["output/compare/final/report.md"],
                },
            ],
        }
        llm = Capture()
        agent = DeepResearchAgent(
            Settings(artifact_root=str(tmp_path), runner_enabled=False),
            llm=llm,
            search_tool=FakeSearch(),
            execution_plan=plan,
        )
        try:
            await agent.run("Compare published methods")
            path = agent._artifact_store.workspace_root / ".framework/plans/compare.json"
            saved = json.loads(path.read_text(encoding="utf8"))
        finally:
            await agent.aclose()
        for step in saved["steps"]:
            assert (
                bool(step["metadata"].get("method_receipt", {}).get("prompt_constructed"))
                == enabled
            )
        return llm.prompts

    baseline, candidate = await run(False), await run(True)
    for request in ("ResearchPlan", "complete"):
        assert "Four-Pass Analytical Protocol" not in baseline[request]
        assert candidate[request].count("Four-Pass Analytical Protocol") == 1
    assert candidate.get("QueryIntentJudgment") == baseline.get("QueryIntentJudgment")


@pytest.mark.asyncio
async def test_two_parallel_planners_do_not_share_method_state(settings):
    ctx = RunContext(settings=settings, llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer())
    plan = coerce_execution_plan(
        {
            "title": "parallel",
            "steps": [
                {"id": name, "name": name, "skills": [name], "prompt": f"Read skill_{name}.md"}
                for name in ("deep-read", "pdf")
            ],
        }
    )
    ctx.method_bindings = bind_methods(
        plan, {s.id: "planner" for s in plan.steps}, default_skill_resolver(), resume=False
    )

    class Probe:
        async def step(self, bb, local):
            await asyncio.sleep(0)
            text = local.method_prompt("planner", "task")
            assert f'"{bb.query}"' in text and text.count("<skill_card ") == 1
            assert local.method_prompt("evidence_verifier", "check") == "check"
            return bb

    await asyncio.gather(
        *(invoke_role(ctx, Blackboard(query=s.id), "planner", Probe(), s.id) for s in plan.steps)
    )
    assert not ctx.method_blocks and not ctx.method_prompts_built


@pytest.mark.asyncio
@pytest.mark.parametrize("declared", [True, False])
async def test_parallel_method_receipts_survive_checkpoint_and_resume(settings, declared):
    query = "Summarize the evidence"
    repo = InMemoryRepository()
    run_id = await repo.create_run(query)
    branches = ["deep-read", "pdf"]
    plan = {
        "slug": "parallel",
        "title": query,
        "steps": [
            {
                "id": name,
                "name": name,
                "skills": [name],
                "prompt": f"Read skill_{name}.md",
                "artifacts": [f"work/parallel/{name}/notes.md"] if declared else [],
            }
            for name in branches
        ]
        + [
            {
                "id": "join",
                "name": "Summary",
                "prompt": "Summarize both notes",
                "depends_on": branches,
                "artifacts": ["output/parallel/final/report.md"],
            }
        ],
    }
    calls = []

    class Interrupted(Capture):
        async def complete(self, system, user, **kwargs):
            step = user.split("Step ID: ", 1)[1].splitlines()[0]
            calls.append(step)
            if step == "join" and calls.count(step) == 1:
                raise asyncio.CancelledError
            return f"# Result for {step}"

    async def run(**kwargs):
        agent = DeepResearchAgent(
            settings,
            repo=repo,
            run_id=run_id,
            llm=Interrupted(),
            search_tool=FakeSearch(),
            **kwargs,
        )
        try:
            return await agent.run(query)
        finally:
            await agent.aclose()

    with pytest.raises(asyncio.CancelledError):
        await run(execution_plan=plan)
    saved = (await repo.get_run(run_id)).orchestration
    receipts = saved.checkpoint["scratch"]["method_receipts"]
    assert {key: r["skills"] for key, r in receipts.items()} == {k: [k] for k in branches}
    assert len(saved.checkpoint["_graph_state"]["deltas"]) == 2
    original_steps = saved.checkpoint["scratch"]["_execution_plan"]["steps"]
    assert all(step["artifacts"] for step in original_steps[:2])
    await run(resume_execution=saved)
    assert sorted(calls) == sorted([*branches, "join", "join"])
    final = (await repo.get_run(run_id)).orchestration.checkpoint
    assert final["scratch"]["method_receipts"] == receipts
    final_steps = final["scratch"]["_execution_plan"]["steps"]
    for previous, current in zip(original_steps[:2], final_steps[:2], strict=True):
        assert current["artifacts"] == previous["artifacts"]
        assert current["metadata"]["method_receipt"] == receipts[current["id"]]
    assert "_graph_state" not in final


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("query", "excluded", "reflects"),
    [
        ("Avoid comparing these models", True, True),
        ("Explain the validation setup", False, False),
        ("Investigate the validation setup across studies", False, True),
    ],
)
async def test_confirmed_targets_route_without_reading_paper_text(
    settings, query, excluded, reflects
):
    initial = create_initial_execution(query, "lit_review", settings)
    contract = build_contract(
        TASK_TEMPLATES["litReview"],
        query,
        strategy="deep",
        answers={"comparison_targets": ["Model A", "Model B"]},
        paper_text="Ablation study and derivation",
    )
    initial.checkpoint["scratch"][CONTRACT_SCRATCH_KEY] = contract.model_dump(mode="json")
    llm = Capture()
    agent = DeepResearchAgent(
        settings,
        llm=llm,
        search_tool=FakeSearch(),
        workflow="lit_review",
        initial_execution=initial,
    )
    try:
        await agent.run(query)
    finally:
        await agent.aclose()
    assert ("Reflection" in llm.prompts) == reflects
    for key in ("ResearchPlan", "ExtractedFindingList", *(["Reflection"] if reflects else [])):
        assert ("# 实验可比性" in llm.prompts[key]) == (not excluded)
        assert "# 消融分析" not in llm.prompts[key] and "# 数学推导" not in llm.prompts[key]
    assert ("专项取证" in llm.prompts["ResearchPlan"]) == (not excluded)
    if reflects:
        assert ("专项线索仅供内部定位" in llm.prompts["Reflection"]) == (not excluded)
    assert "专项线索仅供内部定位" not in llm.prompts["SemanticEvidenceDecisionList"]


@pytest.mark.asyncio
async def test_method_handoff_obeys_policy_and_retains_legacy_input(settings):
    from deep_research.models import ResearchResult

    plan = build_execution_plan("Q", WORKFLOWS["paper_read"])
    select_methods(plan, "Explain the ablation study")
    ctx = RunContext(settings=settings, llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer())
    resolver = default_skill_resolver()
    ctx.method_bindings = bind_methods(plan, {}, resolver, resume=False)
    role = "paper_reader"
    step = plan.steps[-1]
    finding = verified_finding(evidence_quote="Removing the encoder reduced accuracy.")
    bb = Blackboard(query="Q", results=[ResearchResult(sub_question="Q", findings=[finding])])

    class Probe:
        async def step(self, board, local):
            self.prompt = local.method_prompt(role, "read")
            return board

    probe = Probe()
    for strict, expected in [(False, 1), (True, 0)]:
        bb.scratch["intent_execution_policy"] = {"requires_corroboration": strict}
        await invoke_role(ctx, bb, role, probe)
        receipt = bb.scratch["method_receipts"][step.id]
        assert (
            receipt["observation"]["method_evidence"]["ablation"]["eligible_candidates"] == expected
        )
        assert f"候选线索 {expected} 条" in probe.prompt
        assert finding.evidence_quote not in probe.prompt
    step.metadata.pop("method_evidence_version")
    with pytest.raises(SkillContractError, match="frozen method changed"):
        bind_methods(plan, {}, resolver, resume=True)
    step.metadata.pop("method_binding")
    ctx.method_bindings = bind_methods(plan, {}, resolver, resume=True)
    await invoke_role(ctx, bb, role, probe)
    assert "专项线索仅供内部定位" not in probe.prompt


@pytest.mark.asyncio
@pytest.mark.parametrize(("workflow", "expected"), [("paper_read", 1), ("lit_review", 0)])
async def test_specialty_matches_writer_corroboration(settings, tmp_path, workflow, expected):
    from deep_research.models import ResearchResult
    from deep_research.workbench.writers import PaperReader, SurveyWriter

    plan = build_execution_plan("Q", WORKFLOWS[workflow])
    select_methods(plan, "Explain ablation")
    store = ArtifactStore(tmp_path / "workspace")
    resolver = default_skill_resolver()
    bindings = bind_methods(plan, {}, resolver, resume=False, store=store)
    ctx = RunContext(settings=settings, llm=Capture(), search_tool=FakeSearch(), tracer=Tracer())
    ctx.method_bindings = bind_methods(plan, {}, resolver, resume=True, store=store)
    assert ctx.method_bindings == bindings
    writer = PaperReader() if workflow == "paper_read" else SurveyWriter()
    finding = verified_finding(evidence_quote="Removing the encoder reduced accuracy.")
    bb = Blackboard(query="Q", results=[ResearchResult(sub_question="Q", findings=[finding])])
    bb.scratch["require_corroboration"] = True
    result = await invoke_role(ctx, bb, writer.name, writer)
    receipt = result.scratch["method_receipts"][bindings[writer.name].step_id]
    summary = receipt["observation"]["method_evidence"]
    assert summary["ablation"]["eligible_candidates"] == expected
    assert ("stream" in ctx.llm.prompts) == bool(expected)
