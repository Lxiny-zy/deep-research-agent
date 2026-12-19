"""被隔离的失败步骤不能被静默吞掉：交付照常，但缺口写进完成记录和交付文件。"""

from deep_research.agents.base import Blackboard
from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
from deep_research.workbench.templates import get_template
from deep_research.workflow import FAILED_STEPS_KEY, Step, Workflow
from tests.test_completion_auto_repair import GOOD, RepairModel
from tests.test_prose_review import CorrelationSearch, findings


def test_isolated_step_is_also_visible_without_a_delivery_contract(settings):
    from deep_research.models import Report
    from deep_research.persistence.repository import RunDetail
    from deep_research.workbench.completion import assess_uncontracted_completion

    execution = create_initial_execution("q", "quick", settings)
    execution.checkpoint["scratch"][FAILED_STEPS_KEY] = ["检索", "检索"]
    detail = RunDetail(
        id="steps",
        query="q",
        status="running",
        orchestration=execution,
        report=Report(query="q", markdown="保留已完成的内容。"),
    )
    record = assess_uncontracted_completion(detail)
    assert record["status"] == "done"
    assert len(record["flagged"]) == 1 and record["flagged"][0]["gate"] == "workflow_steps"


async def test_isolated_step_failure_is_flagged_in_delivery(settings, monkeypatch):
    from deep_research.agents.planner import Planner

    async def broken(self, bb, ctx):
        raise ValueError("planner input exceeded capacity")

    monkeypatch.setattr(Planner, "step", broken)
    settings.quality = {
        "max_revisions": 0,
        "register_check": False,
        "require_limitations": False,
        "research_min_citations": 1,
    }
    settings.intent_enabled = False
    query = "研究变量关系，不需要配套图示"
    template = get_template("autoResearch")
    repeats = max(2, 2 * template.min_length // (len(GOOD) * len(template.sections)) + 2)
    body = "\n\n".join(f"## {s.title}\n\n" + GOOD * repeats for s in template.sections)
    contract = build_contract(template, query, quality=settings.quality).model_copy(
        update={"deliverables": ["md", "html"]}
    )
    workflow = Workflow(
        name="failed_step_fixture", steps=[Step(agent="planner"), Step(agent="research_writer")]
    )
    execution = create_initial_execution(query, workflow.name, settings)
    execution.definition = workflow.model_dump(mode="json")
    execution.checkpoint = Blackboard(
        query=query,
        results=findings(),
        scratch={CONTRACT_SCRATCH_KEY: contract.model_dump(mode="json")},
    ).model_dump(mode="json")
    repo = InMemoryRepository()
    run_id = await repo.create_run(query, execution=execution)
    agent = DeepResearchAgent(
        settings,
        llm=RepairModel([body]),
        search_tool=CorrelationSearch(),
        workflow=workflow.name,
        repo=repo,
        run_id=run_id,
        initial_execution=execution,
    )
    await agent.run(query)
    detail = await repo.get_run(run_id)
    scratch = detail.orchestration.checkpoint["scratch"]
    assert scratch[FAILED_STEPS_KEY]
    completion = detail.completion or scratch["_completion"]
    # 不阻断交付，但完成记录里说明了缺口。
    assert detail.status == "done", completion
    assert any(item["gate"] == "workflow_steps" for item in completion["flagged"])

    from deep_research.workbench.publish import build_bundle

    bundle = build_bundle(detail)
    assert {"md", "html"} <= {file.format for file in bundle.files}
    md = next(file for file in bundle.files if file.format == "md").data.decode("utf-8")
    assert "未完成的处理步骤" in md and "未能完成" in md
