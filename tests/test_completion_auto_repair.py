"""Blocking delivery defects receive one durable repair round before review."""

from copy import deepcopy

import pytest

from deep_research.agents.base import Blackboard
from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
from deep_research.workbench.templates import get_template
from deep_research.workflow import Step, Workflow
from tests.test_prose_review import CorrelationSearch, Judge, findings

GOOD = "变量存在相关关系，不能据此证明因果关系 [1]。"
BAD = "变量已经证明因果关系 [1]。"


class RepairModel(Judge):
    def __init__(self, bodies):
        super().__init__()
        self.bodies = list(bodies)

    async def stream(self, *args, **kwargs):
        self.stream_calls += 1
        yield self.bodies[min(self.stream_calls - 1, len(self.bodies) - 1)]


async def run_fixture(
    settings,
    *,
    broken=True,
    repaired=True,
    formats=None,
    short=False,
    repo=None,
    max_revisions=0,
    model_call_limit=0,
    withdraw=True,
    extra_results=(),
):
    settings.quality = {
        "max_revisions": max_revisions,
        "register_check": False,
        "require_limitations": False,
        "research_min_citations": 1,  # Repair fixture contains one verified source.
        "withdraw_unresolved": withdraw,
    }
    if model_call_limit:
        settings.quality["task_max_model_calls"] = model_call_limit
    settings.intent_enabled = False
    query = "研究变量关系，不需要配套图示"
    template = get_template("autoResearch")
    repeats = max(2, 2 * template.min_length // (len(GOOD) * len(template.sections)) + 2)
    complete = "\n\n".join(
        f"## {section.title}\n\n" + GOOD * repeats for section in template.sections
    )
    bad = (
        "\n\n".join(f"## {section.title}\n\n" + GOOD for section in template.sections)
        if short
        else complete + "\n\n" + BAD
        if broken
        else complete
    )
    model = RepairModel([bad, complete if repaired else bad])
    contract = build_contract(template, query, quality=settings.quality)
    contract = contract.model_copy(update={"deliverables": formats or ["md"]})
    workflow = Workflow(name="completion_fixture", steps=[Step(agent="research_writer")])
    execution = create_initial_execution(query, workflow.name, settings)
    execution.definition = workflow.model_dump(mode="json")
    execution.checkpoint = Blackboard(
        query=query,
        results=[*findings(), *extra_results],
        scratch={CONTRACT_SCRATCH_KEY: contract.model_dump(mode="json")},
    ).model_dump(mode="json")
    repo = repo or InMemoryRepository()
    run_id = await repo.create_run(query, execution=execution)
    agent = DeepResearchAgent(
        settings,
        llm=model,
        search_tool=CorrelationSearch(),
        workflow=workflow.name,
        repo=repo,
        run_id=run_id,
        initial_execution=execution,
    )
    await agent.run(query)
    return repo, run_id, model, agent


async def test_content_is_repaired_before_terminal_needs_review(settings):
    repo, run_id, model, _ = await run_fixture(settings, short=True, max_revisions=1)
    detail = await repo.get_run(run_id)
    assert detail.status == "done", detail.completion
    assert model.stream_calls == 2 and BAD not in detail.report.markdown
    state = detail.orchestration.checkpoint["scratch"]["_completion_repair"]
    assert state["status"] == "complete" and state["content"]["attempts"] == 1
    assert detail.orchestration.workflow_name == "completion_fixture"


async def test_unresolved_content_stops_after_one_additional_round(settings):
    repo, run_id, model, _ = await run_fixture(
        settings, repaired=False, short=True, max_revisions=1
    )
    detail = await repo.get_run(run_id)
    assert detail.status == "needs_review"
    assert model.stream_calls == 2
    assert detail.orchestration.checkpoint["scratch"]["_completion_repair"]["status"] == "complete"


async def test_verified_content_does_not_trigger_a_repair_for_advice(settings):
    repo, run_id, model, _ = await run_fixture(settings, broken=False)
    detail = await repo.get_run(run_id)
    assert detail.status == "done", detail.completion
    assert model.stream_calls == 1


async def test_delivery_length_feedback_reaches_the_additional_revision(settings):
    repo, run_id, model, _ = await run_fixture(settings, broken=False, short=True, max_revisions=1)
    assert (await repo.get_run(run_id)).status == "done"
    assert model.stream_calls == 2


@pytest.mark.parametrize("recovers", [True, False])
async def test_failed_format_gets_exactly_one_retry_without_rewriting(
    settings, monkeypatch, recovers, cooperative_render
):
    from deep_research.workbench.delivery import pdf

    calls = []
    original = pdf.render_pdf

    def render(*args, **kwargs):
        calls.append(True)
        if len(calls) == 1 or not recovers:
            raise RuntimeError("temporary PDF failure")
        return original(*args, **kwargs)

    monkeypatch.setattr(pdf, "render_pdf", render)
    repo, run_id, model, _ = await run_fixture(settings, broken=False, formats=["md", "pdf"])
    detail = await repo.get_run(run_id)
    assert detail.status == ("done" if recovers else "needs_review")
    assert len(calls) == 2 and model.stream_calls == 1
    state = detail.orchestration.checkpoint["scratch"]["_completion_repair"]
    assert state["formats"]["pdf"]["status"] == "complete"


class LostSave(InMemoryRepository):
    def __init__(self, phase):
        super().__init__()
        self.phase = phase
        self.failed = False

    async def save_orchestration(self, run_id, execution, **kwargs):
        state = execution.checkpoint.get("scratch", {}).get("_completion_repair", {})
        complete = (
            state.get("content", {}).get("status") == "complete"
            if self.phase == "content"
            else state.get("formats", {}).get("pdf", {}).get("status") == "complete"
        )
        if complete and not self.failed:
            self.failed = True
            raise OSError("lost final repair checkpoint")
        return await super().save_orchestration(run_id, execution, **kwargs)


class NoCalls(RepairModel):
    async def stream(self, *args, **kwargs):
        raise AssertionError("completed writing must not run again")
        yield ""

    async def parse(self, *args, **kwargs):
        raise AssertionError("completed verification must not run again")


@pytest.mark.parametrize("phase", ["content", "format"])
async def test_recovery_reuses_completed_repair_after_lost_checkpoint(
    settings, monkeypatch, phase, cooperative_render
):
    from deep_research.workbench.delivery import pdf

    calls = []
    original = pdf.render_pdf

    def render(*args, **kwargs):
        calls.append(True)
        if len(calls) == 1:
            raise RuntimeError("temporary PDF failure")
        return original(*args, **kwargs)

    if phase == "format":
        monkeypatch.setattr(pdf, "render_pdf", render)
    repo = LostSave(phase)
    with pytest.raises(OSError, match="lost final repair checkpoint"):
        await run_fixture(
            settings,
            broken=phase == "content",
            short=phase == "content",
            max_revisions=1,
            formats=["md", "pdf"] if phase == "format" else ["md"],
            repo=repo,
        )
    run_id = next(iter(repo._runs))
    # Recovery of a failed run goes through requeue (error -> running); a bare
    # set_status("running") may not resurrect a terminal run.
    assert await repo.requeue_failed_run(run_id)
    detail = await repo.get_run(run_id)
    agent = DeepResearchAgent(
        settings,
        llm=NoCalls([]),
        search_tool=CorrelationSearch(),
        repo=repo,
        run_id=run_id,
        resume_execution=detail.orchestration,
    )
    await agent.run(detail.query)
    resumed = await repo.get_run(run_id)
    assert resumed.status == "done", (
        resumed.orchestration.checkpoint["scratch"].get("_completion", {}).get("issues")
    )
    assert resumed.orchestration.checkpoint["scratch"]["_completion_repair"]["status"] == "complete"
    if phase == "format":
        assert len(calls) == 2


async def test_rejected_repair_does_not_publish_unconfirmed_output(settings, monkeypatch):
    from deep_research.workflow import WorkflowEngine

    outputs = []
    rejected = []
    original_output = WorkflowEngine._run_output
    original_save = WorkflowEngine.save_completed_state

    def observe_output(self, board):
        value = original_output(self, board)
        value["observation"] = len(outputs)
        outputs.append(deepcopy(value))
        return value

    async def observe_rejection(self, board, **kwargs):
        try:
            await original_save(self, board, **kwargs)
        except OSError:
            assert self.runtime.run is not None
            rejected.append(deepcopy(self.runtime.run.output))
            raise

    monkeypatch.setattr(WorkflowEngine, "_run_output", observe_output)
    monkeypatch.setattr(WorkflowEngine, "save_completed_state", observe_rejection)
    repo = LostSave("content")
    with pytest.raises(OSError, match="lost final repair checkpoint"):
        await run_fixture(settings, short=True, max_revisions=1, repo=repo)

    assert len(outputs) >= 2 and rejected
    assert rejected[-1] == outputs[-2]


async def test_rejected_repair_progress_does_not_publish_checkpoint(settings, monkeypatch):
    from deep_research.workflow import WorkflowEngine

    engines = []
    outputs = []
    original_output = WorkflowEngine._run_output

    def observe_output(self, board):
        engines.append(self)
        value = original_output(self, board)
        value["observation"] = len(outputs)
        outputs.append(deepcopy(value))
        return value

    monkeypatch.setattr(WorkflowEngine, "_run_output", observe_output)
    repo = LostSave("content")
    with pytest.raises(OSError, match="lost final repair checkpoint"):
        await run_fixture(settings, repaired=False, short=True, max_revisions=1, repo=repo)

    assert len(outputs) >= 2 and engines
    assert engines[-1].runtime.run is not None
    assert engines[-1].runtime.run.output == outputs[-2]


async def test_exhausted_budget_does_not_launch_another_writer(settings, monkeypatch):
    from deep_research.token_budget import TokenBudgetExceeded
    from deep_research.workflow import WorkflowEngine

    async def exhausted(*args, **kwargs):
        raise TokenBudgetExceeded("budget exhausted")

    monkeypatch.setattr(WorkflowEngine, "repair_step", exhausted)
    repo, run_id, model, _ = await run_fixture(settings, short=True, max_revisions=1)
    detail = await repo.get_run(run_id)
    assert detail.status == "needs_review" and model.stream_calls == 1
    state = detail.orchestration.checkpoint["scratch"]["_completion_repair"]
    assert state["content"]["error"] == "TokenBudgetExceeded" and state["status"] == "complete"


async def test_unresolved_repair_is_not_repeated_when_the_process_resumes(settings):
    repo, run_id, model, _ = await run_fixture(
        settings, repaired=False, short=True, max_revisions=1
    )
    detail = await repo.get_run(run_id)
    resumed = DeepResearchAgent(
        settings,
        llm=NoCalls([]),
        search_tool=CorrelationSearch(),
        repo=repo,
        run_id=run_id,
        resume_execution=detail.orchestration,
    )
    await resumed.run(detail.query)
    assert (await repo.get_run(run_id)).status == "needs_review"
    assert model.stream_calls == 2


async def test_repair_accepts_blocking_gate_fix_when_prose_review_issues_stay_equal(
    settings, monkeypatch
):
    from deep_research.render_service import RenderService
    from deep_research.workbench.completion_repair import content_rank

    settings.quality = {
        "max_revisions": 1,
        "register_check": False,
        "require_limitations": False,
        "research_min_citations": 1,
        "withdraw_unresolved": False,
    }
    settings.intent_enabled = False
    query = "研究变量关系，不需要配套图示"
    template = get_template("autoResearch")
    assert template is not None
    contract = build_contract(template, query, quality=settings.quality).model_copy(
        update={"deliverables": ["md"]}
    )
    repeats = max(2, 2 * template.min_length // (len(GOOD) * len(template.sections)) + 2)
    base_sections = "\n\n".join(
        f"## {section.title}\n\n" + GOOD * repeats for section in template.sections
    )
    # Raw HTML blocks delivery via markdown_gate (checked in assess_completion, not writer loop).
    # Removing the raw HTML makes candidate shorter while keeping the soft prose_review count equal!
    with_blocking_html = base_sections + "\n\n<div>" + "冗余原始标签内容" * 30 + "</div>\n\n" + BAD
    repaired_clean_html = base_sections + "\n\n" + BAD
    model = RepairModel([with_blocking_html, repaired_clean_html])
    workflow = Workflow(name="completion_upper_fixture", steps=[Step(agent="research_writer")])
    execution = create_initial_execution(query, workflow.name, settings)
    execution.definition = workflow.model_dump(mode="json")
    execution.checkpoint = Blackboard(
        query=query,
        results=findings(),
        scratch={CONTRACT_SCRATCH_KEY: contract.model_dump(mode="json")},
    ).model_dump(mode="json")

    builds: list[int] = []
    original_build = RenderService.build

    async def tracked_build(self, target, *args, **kwargs):
        builds.append(len(target.report.markdown) if target.report else 0)
        return await original_build(self, target, *args, **kwargs)

    monkeypatch.setattr(RenderService, "build", tracked_build)

    repo = InMemoryRepository()
    run_id = await repo.create_run(query, execution=execution)
    agent = DeepResearchAgent(
        settings,
        llm=model,
        search_tool=CorrelationSearch(),
        workflow=workflow.name,
        repo=repo,
        run_id=run_id,
        initial_execution=execution,
    )
    await agent.run(query)
    detail = await repo.get_run(run_id)
    assert detail is not None
    assert detail.status == "done", detail.orchestration.checkpoint["scratch"].get("_completion")
    completion_record = detail.orchestration.checkpoint["scratch"]["_completion"]
    assert completion_record["issues"] == []
    assert completion_record["flagged"]
    state = detail.orchestration.checkpoint["scratch"]["_completion_repair"]
    assert state["content"]["status"] == "complete" and state["content"]["improved"] is True
    # Old content_rank alone saw equal soft issues (1 == 1) and shorter text.
    assert content_rank(detail)[1] >= 1
    # Repaired candidate bundle (shorter than pre-repair) is built once and reused.
    assert builds.count(builds[-1]) == 1 and builds[-1] < builds[0]


async def test_seed_with_pruned_or_reordered_citations_remaps_without_touching_code_or_math(
    settings,
):
    from dataclasses import replace as dc_replace

    from deep_research.agents.base import RunContext
    from deep_research.models import Report, ResearchResult
    from deep_research.observability import Tracer
    from deep_research.workbench.content_revision import REVISION_KEY
    from deep_research.workbench.prose_review import ProseReviewer
    from deep_research.workbench.quality import QualityPolicy
    from deep_research.workbench.writers import ResearchWriter, _remap_seed_markdown
    from tests.fakes import FakeLLM, FakeSearch, verified_finding

    raw_with_code_and_math = (
        "## 分析\n\n"
        "结论 [1] 与合引 [1, 2]。行内代码 `arr[1]` 与公式 "
        "$x_{[1]} + \\sqrt[2]{y}$ 保持不变。\n\n"
        "```python\nvalue = table[1]\n```\n\n"
        "## 参考来源\n[1] https://b.com\n[2] https://c.com\n"
    )
    url_to_idx = {"https://a.com": 1, "https://b.com": 2, "https://c.com": 3}
    remapped = _remap_seed_markdown(
        raw_with_code_and_math, ["https://b.com", "https://c.com"], url_to_idx
    )
    assert "结论 [2] 与合引 [2, 3]。" in remapped
    assert "`arr[1]`" in remapped
    assert "$x_{[1]} + \\sqrt[2]{y}$" in remapped
    assert "value = table[1]" in remapped

    results = [
        ResearchResult(
            sub_question="多来源比较",
            findings=[
                verified_finding(statement="来源甲报告误差下降", source_url="https://a.com"),
                verified_finding(statement="来源乙报告速度提升", source_url="https://b.com"),
                verified_finding(
                    statement="在 1 组观测中变量存在相关关系",
                    source_url="https://c.com",
                    evidence_quote="原文确认在 1 组观测中变量存在相关关系，不能据此证明因果关系。",
                ),
            ],
        )
    ]
    stale_reviewer = ProseReviewer.research(
        Judge(), results, {"https://c.com": 1}, 50000, query="q"
    )
    stale_review = await stale_reviewer.review(
        "## 分析\n\n变量存在相关关系，不能据此证明因果关系 [1]。"
    )

    class FailIfRewrittenFromScratch(FakeLLM):
        async def stream(self, system, user, **kwargs):
            raise AssertionError("Remapped clean seed must not rewrite from scratch")
            yield ""  # pragma: no cover

    # Seed only kept https://c.com as [1] after pruning unused URLs; also includes code block [1]
    seed_md = (
        "## 分析\n\n"
        "变量存在相关关系，不能据此证明因果关系 [1, 1]。\n\n"
        "```python\nvalue = table[1]\n```\n\n"
        "## 参考来源\n[1] https://c.com\n"
    )

    bb = Blackboard(
        query="q",
        results=results,
        report=Report(query="q", markdown=seed_md, citations=["https://c.com"]),
        scratch={REVISION_KEY: {"parent_run_id": "p"}, "prose_review": stale_review},
    )
    ctx = RunContext(
        llm=FailIfRewrittenFromScratch(),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
    )
    template = dc_replace(get_template("autoResearch"), sections=(), min_length=0)
    policy = QualityPolicy(max_revisions=0, register_check=False, require_limitations=False)
    body, log = await ResearchWriter()._write_checked(
        bb,
        ctx,
        template,
        None,
        "material",
        url_to_idx,
        policy=policy,
        min_citations=1,
        require_corroboration=False,
    )
    assert "变量存在相关关系，不能据此证明因果关系 [3, 3]。" in body
    assert "value = table[1]" in body
    assert log.stop_reason == "passed" and not log.remaining

    # Unknown URL in seed.citations must still drop seed = None and rewrite cleanly.
    rewritten_calls = []

    class RewriteModel(FakeLLM):
        async def stream(self, system, user, **kwargs):
            rewritten_calls.append(str(user))
            yield "## 分析\n\n变量存在相关关系 [3]。"

    bb_unknown = Blackboard(
        query="q",
        results=results,
        report=Report(
            query="q",
            markdown="## 分析\n\n旧稿 [1]。",
            citations=["https://unknown.invalid/paper"],
        ),
        scratch={REVISION_KEY: {"parent_run_id": "p"}},
    )
    ctx_unknown = RunContext(
        llm=RewriteModel(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings
    )
    body_unknown, _ = await ResearchWriter()._write_checked(
        bb_unknown,
        ctx_unknown,
        template,
        None,
        "material",
        url_to_idx,
        policy=policy,
        min_citations=1,
        require_corroboration=False,
    )
    assert len(rewritten_calls) == 1 and "## 上一版全文" not in rewritten_calls[0]
    assert "变量存在相关关系 [3]。" in body_unknown
