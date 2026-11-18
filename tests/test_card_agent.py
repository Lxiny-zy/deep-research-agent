"""数据驱动角色端到端：DB 角色卡片 → CardAgent → 引擎调度，验证自定义 prompt 与专属模型。"""

from __future__ import annotations

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.card_agent import CardAgent, behavior_impls
from deep_research.catalog.dto import AgentCardView, ModelProfileFull
from deep_research.catalog.runtime import CatalogRuntime
from deep_research.config import Settings
from deep_research.observability import Tracer
from deep_research.prompting import LEAF_FACT_RULES, load_global_rules
from tests.fakes import FakeLLM, FakeSearch


@pytest.mark.parametrize("behavior", ["plan", "research", "reflect", "synthesize", "critique"])
@pytest.mark.parametrize("mode", ["append", "replace"])
def test_role_preview_uses_the_same_prompt_as_runtime(behavior, mode):
    from deep_research.prompting import leaf_system_prompt, role_prompt_parts

    preview = role_prompt_parts(behavior, "domain instruction", mode)
    agent = CardAgent(
        name="custom", behavior=behavior, system_prompt="domain instruction", prompt_mode=mode
    )
    actual = (
        agent._impl.extraction_system()
        if behavior == "research"
        else leaf_system_prompt(agent._impl.system, load_global_rules())
    )
    assert preview["effective_system_prompt"].startswith(actual)
    assert "固定行为契约" in actual
    assert "domain instruction" in actual
    if mode == "append":
        assert preview["default_prompt"] in actual
    else:
        assert preview["default_prompt"] not in actual


def test_behavior_impls_cover_all_behaviors():
    from deep_research.catalog.dto import BEHAVIORS

    impls = behavior_impls()
    assert set(impls) == set(BEHAVIORS)


@pytest.mark.parametrize(
    "behavior",
    [
        "survey_writer",
        "paper_reader",
        "peer_reviewer",
        "research_writer",
        "slide_writer",
        "mindmap_writer",
    ],
)
@pytest.mark.parametrize("mode", ["append", "replace"])
def test_specialized_cards_keep_executor_and_template_contracts(behavior, mode):
    from deep_research.catalog.runtime import terminal_roles_for_cards
    from deep_research.prompting import leaf_system_prompt, role_prompt_parts
    from deep_research.workbench.templates import get_template
    from deep_research.workbench.writers import TemplateWriter

    agent = CardAgent(
        name="domain-writer",
        behavior=behavior,
        system_prompt="DOMAIN_RULE",
        prompt_mode=mode,
    )
    assert isinstance(agent._impl, TemplateWriter)
    assert type(agent._impl) is behavior_impls()[behavior]
    template = get_template(agent._impl.template_key)
    assert template is not None
    actual = leaf_system_prompt(agent._impl.system_prompt(template, None), load_global_rules())
    preview = role_prompt_parts(behavior, "DOMAIN_RULE", mode)
    assert actual == preview["effective_system_prompt"]
    assert "DOMAIN_RULE" in actual and "固定行为契约" in actual
    if template.sections:
        assert template.sections[0].title in actual
    assert "domain-writer" in terminal_roles_for_cards(
        [
            AgentCardView(id="card", name="domain-writer", behavior=behavior),
        ]
    )


@pytest.mark.asyncio
async def test_card_agent_uses_custom_prompt_and_named_model():
    """卡片自定义 prompt 覆盖内置默认；llm_for(卡片名) 解析到专属 LLM。"""
    captured = {}

    class CapturingLLM(FakeLLM):
        async def parse(self, system, user, schema, *, temperature=0.2, retries=2):
            captured["system"] = system
            return await super().parse(
                system, user, schema, temperature=temperature, retries=retries
            )

    special_llm = CapturingLLM()
    default_llm = FakeLLM()

    # CardAgent：plan 行为 + 自定义提示词，名为 "my-planner"
    card = CardAgent(name="my-planner", behavior="plan", system_prompt="用海盗口吻拆解问题")

    # RunContext 的 llm_resolver：只为 "my-planner" 返回专属 LLM
    def resolver(name: str):
        return special_llm if name == "my-planner" else None

    ctx = RunContext(
        llm=default_llm,
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=Settings(),
        llm_resolver=resolver,
    )
    bb = await card.step(Blackboard(query="测试"), ctx)

    assert bb.plan is not None  # plan 行为产出了计划
    assert "用海盗口吻拆解问题" in captured["system"]  # 自定义 prompt 生效
    assert LEAF_FACT_RULES in captured["system"]
    assert load_global_rules() not in captured["system"]  # 编排状态不传给内容生成模型
    assert special_llm.parse_calls == 1  # 用了专属模型
    assert default_llm.parse_calls == 0  # 没用默认模型


@pytest.mark.asyncio
async def test_catalog_runtime_resolves_card_and_falls_back():
    """CatalogRuntime：已注册卡片名 → CardAgent；未知名 → 回退内置注册表。"""
    cards = [
        AgentCardView(
            id="1",
            name="my-critic",
            behavior="critique",
            system_prompt="挑刺",
            enabled=True,
            model_profile_id="p1",
        ),
        AgentCardView(id="2", name="disabled-one", behavior="plan", enabled=False),
        AgentCardView(id="3", name="synthesizer", behavior="research", enabled=True),
        AgentCardView(id="4", name="my-writer", behavior="synthesize", enabled=True),
    ]
    profiles = {
        "p1": ModelProfileFull(id="p1", name="cheap", base_url=None, api_key="k", model="m")
    }
    rt = CatalogRuntime(
        cards=cards,
        profiles=profiles,
        default_profile=None,
        tracer=Tracer(),
        settings=Settings(),
    )

    # 启用的卡片 → CardAgent
    agent = rt.resolve_agent("my-critic")
    assert isinstance(agent, CardAgent) and agent.behavior == "critique"

    # 禁用的卡片不进解析 → 回退内置注册表（planner 是内置角色）
    assert not isinstance(rt.resolve_agent("planner"), CardAgent)

    # 绑定档案的卡片 → 解析出专属 LLM；未知角色 → None（回退默认）
    assert rt.resolve_llm("my-critic") is not None
    assert rt.resolve_llm("unknown") is None
    from deep_research.workbench.roles import WORKBENCH_WRITER_ROLES

    # 内置终端角色 = synthesizer / aggregator / 工作台写作者；
    # 被同名卡片覆盖的 synthesizer 让位给卡片
    assert rt.terminal_roles == {"aggregator", "my-writer", *WORKBENCH_WRITER_ROLES}
    await rt.aclose()


@pytest.mark.asyncio
async def test_catalog_runtime_close_attempts_all_cached_llms():
    class Closable:
        def __init__(self, error: Exception | None = None) -> None:
            self.error = error
            self.closed = False

        async def aclose(self) -> None:
            self.closed = True
            if self.error is not None:
                raise self.error

    rt = CatalogRuntime(
        cards=[],
        profiles={},
        default_profile=None,
        tracer=Tracer(),
        settings=Settings(),
    )
    first = Closable(RuntimeError("first close failed"))
    second = Closable()
    rt._llm_cache = {"first": first, "second": second}  # type: ignore[dict-item]

    with pytest.raises(RuntimeError, match="first close failed"):
        await rt.aclose()
    assert first.closed and second.closed


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("behavior", "marker"),
    [("slide_writer", "CUSTOM_SLIDE_RULE"), ("mindmap_writer", "CUSTOM_MAP_RULE")],
)
async def test_slide_and_mindmap_cards_apply_custom_prompt_at_runtime(behavior, marker):
    from deep_research.models import ResearchResult
    from deep_research.workbench.support import digest
    from deep_research.workbench.templates import get_template
    from tests.fakes import verified_finding

    captured_systems: list[str] = []

    class CapturingParseLLM(FakeLLM):
        async def parse(self, system, user, schema, *, temperature=0.2, retries=2):
            captured_systems.append(system)
            return await super().parse(
                system, user, schema, temperature=temperature, retries=retries
            )

    card = CardAgent(name=f"card-{behavior}", behavior=behavior, system_prompt=marker)
    llm = CapturingParseLLM()
    ctx = RunContext(llm=llm, search_tool=FakeSearch(), tracer=Tracer(), settings=Settings())
    finding = verified_finding(
        statement="Alpha achieves 32 dB.",
        source_url="https://example.com/a",
        evidence_quote="Alpha achieves 32 dB.",
    )
    bb = Blackboard(
        query="测试主题",
        results=[ResearchResult(sub_question="q", findings=[finding], summary="s")],
    )
    template = get_template(card._impl.template_key)
    assert template is not None
    await card._impl.write(bb, ctx, template, None, "- [1] Alpha achieves 32 dB.")
    assert captured_systems
    assert marker in captured_systems[0]
    assert "JSON" in captured_systems[0]
    assert digest(card._impl.system_prompt(template, None)) != digest(
        type(card._impl)().system_prompt(template, None)
    )


def test_single_paper_writers_exempt_corroboration_and_slide_postprocess_reads_run_settings():
    from deep_research.models import Quantity, Report, ResearchResult
    from deep_research.workbench.support import evidence_id
    from deep_research.workbench.templates import get_template
    from deep_research.workbench.writers import SlideWriter, _corroboration_for_template
    from tests.fakes import verified_finding

    single_finding = verified_finding(
        statement="Method X reaches 34.5 dB on KAIST.",
        source_url="https://arxiv.org/abs/2205.10102",
        evidence_quote="Method X reaches 34.5 dB on KAIST.",
    ).model_copy(
        update={
            "entity": "Method X",
            "quantity": Quantity(metric="PSNR", value=34.5, unit="dB", raw="34.5 dB"),
            "corroborating_urls": [],
        }
    )
    strict_settings = Settings(require_corroboration=True)
    bb = Blackboard(
        query="https://arxiv.org/abs/2205.10102",
        results=[ResearchResult(sub_question="paper", findings=[single_finding], summary="s")],
        scratch={"_run_settings": {"require_corroboration": True}},
    )
    for key in ("peerReview", "paperRead"):
        template = get_template(key)
        assert template is not None
        assert _corroboration_for_template(bb, template, strict_settings) is False

    slides_template = get_template("slides")
    assert slides_template is not None
    plain_settings = Settings(require_corroboration=False)
    assert _corroboration_for_template(bb, slides_template, plain_settings) is True

    finding_id = evidence_id(single_finding)
    bb.scratch["_slide_deck"] = {
        "title": "Deck",
        "subtitle": "",
        "slides": [
            {
                "title": "结果",
                "bullets": ["关键对比 [1]"],
                "notes": "备注 [1]",
                "citations": [1],
                "visual": {
                    "kind": "table",
                    "title": "对比",
                    "table": {
                        "columns": ["方法", "PSNR"],
                        "rows": [{"entity": "Method X", "finding_ids": [finding_id]}],
                    },
                },
            }
        ],
    }
    report = Report(
        query="q",
        markdown="# Deck\n\n## 1. 结果\n\n- 关键对比 [1]\n",
        citations=["https://arxiv.org/abs/2205.10102"],
    )
    extras = SlideWriter().postprocess(bb, report, slides_template)
    assert "structured_output_issue" in extras
