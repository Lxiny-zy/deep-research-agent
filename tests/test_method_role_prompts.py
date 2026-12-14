"""Observe method guidance at the model boundary and across progress recovery."""

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.planner import Planner
from deep_research.agents.reflector import Reflector
from deep_research.agents.researcher import Researcher
from deep_research.agents.synthesizer import Synthesizer
from deep_research.artifacts import ArtifactStore
from deep_research.models import ResearchPlan, ResearchResult, SubQuestion
from deep_research.observability import Tracer
from deep_research.workbench.analysis import DataAnalyst
from deep_research.workbench.contract import build_contract
from deep_research.workbench.templates import get_template
from deep_research.workbench.writers import (
    MindmapWriter,
    PaperReader,
    PeerReviewer,
    ResearchWriter,
    SlideWriter,
    SurveyWriter,
)
from tests.fakes import FakeLLM, FakeSearch, verified_finding


class Capture(FakeLLM):
    def __init__(self):
        super().__init__()
        self.calls = []

    async def parse(self, system, user, schema, **kwargs):
        self.calls.append((schema.__name__, system))
        return await super().parse(system, user, schema, **kwargs)

    async def stream(self, system, user, **kwargs):
        self.calls.append(("stream", system))
        yield "## 测试\n\n发现X [1]。"


@pytest.fixture
def ctx(tmp_path, settings):
    settings.quality = {"max_revisions": 0, "register_check": False, "require_limitations": False}
    return RunContext(
        llm=Capture(),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        artifact_store=ArtifactStore(tmp_path),
        run_id="method-probe",
    )


def board():
    return Blackboard(
        query="Compare outcomes",
        results=[ResearchResult(sub_question="q", findings=[verified_finding()])],
    )


@pytest.mark.parametrize(
    ("role", "primary"),
    [
        (Planner, "ResearchPlan"),
        (Reflector, "Reflection"),
        (Synthesizer, "stream"),
        (ResearchWriter, "stream"),
        (SurveyWriter, "stream"),
        (PaperReader, "stream"),
        (PeerReviewer, "stream"),
        (SlideWriter, "SlideDeck"),
        (MindmapWriter, "Mindmap"),
    ],
)
async def test_role_method_in_primary_request_once(ctx, role, primary):
    agent = role()
    original = agent.system
    for revision in ("A", "B"):
        ctx.method_blocks = {agent.name: f"[probe:{agent.name}:{revision}]"}
        ctx.method_prompts_built.clear()
        ctx.llm.calls.clear()
        if hasattr(agent, "write"):
            await agent.write(board(), ctx, get_template(agent.template_key), None, "material")
        else:
            await agent.step(board(), ctx)
        prompts = [system for name, system in ctx.llm.calls if name == primary]
        assert prompts
        for prompt in prompts:
            assert prompt.count("[probe:") == 1
            assert f"[probe:{agent.name}:{revision}]" in prompt
        assert agent.system == original
        assert ctx.method_prompts_built == {agent.name}


@pytest.mark.parametrize(
    ("role", "primary"),
    [(Researcher, "ExtractedFindingList"), (MindmapWriter, "Mindmap"), (DataAnalyst, "stream")],
)
async def test_method_change_separates_progress_and_leaves_review_independent(ctx, role, primary):
    initial = board()
    if role is Researcher:
        initial.results = []
        initial.plan = ResearchPlan(interpretation="q", sub_questions=[SubQuestion(question="q")])
    if role is DataAnalyst:
        initial = Blackboard(query="描述数据\nmethod,value\nA,1\nA,2\nB,3\nB,4\n")
        contract = build_contract(
            get_template(role.template_key), initial.query, quality=ctx.settings.quality
        )
        initial.scratch["task_contract"] = contract.model_dump(mode="json")

    for revision, reused in [("A", False), ("A", True), ("B", False)]:
        ctx.method_blocks = {role.name: f"[probe:{role.name}:{revision}]"}
        ctx.llm.calls.clear()
        await role().step(initial.model_copy(deep=True), ctx)
        prompts = [system for name, system in ctx.llm.calls if name == primary]
        assert bool(prompts) != reused
        for name, system in ctx.llm.calls:
            if name == primary:
                assert f"[probe:{role.name}:{revision}]" in system
                assert system.count("[probe:") == 1
            else:
                assert "[probe:" not in system
