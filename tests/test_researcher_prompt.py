"""Researcher 提示词中立性、自定义角色卡叠加与质量配置说明回归测试。"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.researcher import SYSTEM, Researcher, apply_researcher_role_card
from deep_research.catalog.dto import AgentCardView
from deep_research.catalog.runtime import CatalogRuntime
from deep_research.models import (
    ExtractedFindingList,
    FindingContent,
    ResearchResult,
)
from deep_research.observability import Tracer
from deep_research.prompting import ROLE_CONTRACTS, load_global_rules, structured_system_prompt
from deep_research.workbench.attachment_reader import AttachmentReader
from deep_research.workbench.attachments import Attachment, AttachmentChunk
from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
from deep_research.workbench.intake import PaperIntake
from deep_research.workbench.paper_evidence import PaperEvidenceSelection
from deep_research.workbench.quality import QualityPolicy, quality_schema
from deep_research.workbench.review_coverage import ReviewEvidenceCoverage
from deep_research.workbench.templates import LIT_REVIEW, PAPER_READ
from tests.fakes import FakeLLM, FakeSearch, verified_finding


def _researcher_card(
    system_prompt: str,
    *,
    prompt_mode: str = "append",
    enabled: bool = True,
    behavior: str = "research",
) -> AgentCardView:
    now = datetime.now(UTC)
    return AgentCardView(
        id="card-researcher",
        name="researcher",
        display_name="自定义研究员",
        description="",
        behavior=behavior,  # type: ignore[arg-type]
        system_prompt=system_prompt,
        prompt_mode=prompt_mode,  # type: ignore[arg-type]
        model_profile_id=None,
        search_profile_ids=None,
        enabled=enabled,
        created_at=now,
        updated_at=now,
    )


class _PromptCapturingLLM(FakeLLM):
    def __init__(self, quote: str, url: str) -> None:
        super().__init__()
        self.quote = quote
        self.url = url
        self.extraction_systems: list[str] = []

    async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
        if schema is PaperEvidenceSelection:
            first_call = not self.extraction_systems
            return PaperEvidenceSelection(
                sufficient=not first_call,
                finding_ids=["e1"],
                missing_topics=["补齐核心实验设置"] if first_call else [],
                source_urls=[self.url] if first_call else [],
            )
        if schema is ExtractedFindingList:
            self.extraction_systems.append(system)
            return ExtractedFindingList(
                findings=[
                    FindingContent(
                        statement=self.quote,
                        source_url=self.url,
                        evidence_quote=self.quote,
                    )
                ]
            )
        return await super().parse(system, user, schema, **kwargs)


def test_researcher_system_prompt_is_domain_neutral_with_conditional_optics_fields() -> None:
    assert "数据集/样本规模" in SYSTEM
    assert "评测协议或划分" in SYSTEM
    assert "对照基线" in SYSTEM
    assert "若属光学/光谱成像课题" in SYSTEM
    assert "非光学/光谱课题切勿猜测或填写光学专属字段" in SYSTEM
    for field in (
        "entity",
        "quantity",
        "conditions",
        "evidence_quote",
        "findings",
        "repairs",
        "spectral_range",
        "scenes",
        "acquisition",
        "calibration",
        "prototype_validation",
        "coding_mode",
        "dispersive_element",
    ):
        assert field in SYSTEM


def test_apply_researcher_role_card_preserves_extraction_schema_and_ignores_disabled(
    settings,
) -> None:
    bb = Blackboard(query="大语言模型对齐评测")
    card = _researcher_card("优先抽取临床队列入组标准与置信区间。", prompt_mode="append")
    rt = CatalogRuntime(
        cards=[card],
        profiles={},
        default_profile=None,
        tracer=Tracer(),
        settings=settings,
    )
    ctx = RunContext(
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        llm_resolver=rt.resolve_llm,
        global_rules=load_global_rules(),
    )
    researcher = Researcher(settings=settings)
    researcher.global_rules = ctx.global_rules
    apply_researcher_role_card(researcher, bb, ctx)

    effective = structured_system_prompt(researcher.extraction_system(), ExtractedFindingList)
    assert SYSTEM in effective
    assert "【角色补充指令】\n优先抽取临床队列入组标准与置信区间。" in effective
    assert ROLE_CONTRACTS["research"] in effective
    assert "evidence_quote" in effective
    assert "ExtractedFindingList" in effective or '"findings"' in effective

    disabled = _researcher_card("不应生效的禁用指令", enabled=False)
    rt_disabled = CatalogRuntime(
        cards=[disabled],
        profiles={},
        default_profile=None,
        tracer=Tracer(),
        settings=settings,
    )
    unchanged = Researcher(settings=settings)
    apply_researcher_role_card(
        unchanged,
        Blackboard(query="test"),
        RunContext(
            llm=FakeLLM(),
            search_tool=FakeSearch(),
            tracer=Tracer(),
            settings=settings,
            llm_resolver=rt_disabled.resolve_llm,
        ),
    )
    assert unchanged.system == SYSTEM


@pytest.mark.asyncio
async def test_attachment_reader_and_paper_intake_apply_custom_researcher_card(settings) -> None:
    chunk_text = "Model-X achieves 91.4% accuracy on MMLU-Pro under 5-shot evaluation."
    attachment = Attachment(
        id="b" * 24,
        filename="mmlu.txt",
        kind="text",
        size=len(chunk_text),
        char_count=len(chunk_text),
        chunks=[AttachmentChunk(ordinal=0, locator="Results", content=chunk_text)],
    )
    source_url = attachment.sources()[0].url
    llm_attach = _PromptCapturingLLM(chunk_text, source_url)
    card = _researcher_card("重点保留 few-shot 设置与评测子集划分。", prompt_mode="append")
    rt = CatalogRuntime(
        cards=[card],
        profiles={},
        default_profile=None,
        tracer=Tracer(),
        settings=settings,
    )
    bb_attach = Blackboard(
        query="梳理上传论文的实验结果",
        scratch={"attachments": [attachment.model_dump()]},
    )
    ctx_attach = RunContext(
        llm=llm_attach,
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        llm_resolver=rt.resolve_llm,
        global_rules=load_global_rules(),
    )
    await AttachmentReader().step(bb_attach, ctx_attach)
    assert len(llm_attach.extraction_systems) == 1
    assert "重点保留 few-shot 设置与评测子集划分。" in llm_attach.extraction_systems[0]
    assert SYSTEM in llm_attach.extraction_systems[0]

    pasted_text = (
        "Abstract\n\n"
        "We evaluate GraphNet on MoleculeNet HIV and report 84.2 ROC-AUC on scaffold split.\n\n"
        + ("Experimental protocol details and baseline comparisons. " * 12)
    )
    contract = build_contract(PAPER_READ, "精读所附论文。", paper_text=pasted_text)
    pasted_quote = (
        "We evaluate GraphNet on MoleculeNet HIV and report 84.2 ROC-AUC on scaffold split."
    )

    class _AnyUrlCapturingLLM(_PromptCapturingLLM):
        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            if schema is ExtractedFindingList:
                for line in user.splitlines():
                    if line.startswith("URL: "):
                        self.url = line.removeprefix("URL: ").strip()
                        break
            return await super().parse(system, user, schema, **kwargs)

    llm_intake = _AnyUrlCapturingLLM(pasted_quote, "")
    bb_intake = Blackboard(
        query=contract.original_request,
        scratch={
            CONTRACT_SCRATCH_KEY: contract.model_dump(),
            "_catalog_runtime": {
                "cards": [
                    {
                        "name": "researcher",
                        "behavior": "research",
                        "system_prompt": "严格记录分子数据集划分方式（scaffold / random split）。",
                        "prompt_mode": "replace",
                    }
                ]
            },
        },
    )
    ctx_intake = RunContext(
        llm=llm_intake,
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        global_rules=load_global_rules(),
    )
    await PaperIntake().step(bb_intake, ctx_intake)
    assert len(llm_intake.extraction_systems) >= 1
    intake_sys = llm_intake.extraction_systems[0]
    assert "严格记录分子数据集划分方式（scaffold / random split）。" in intake_sys
    assert ROLE_CONTRACTS["research"] in intake_sys
    assert '"findings"' in structured_system_prompt(intake_sys, ExtractedFindingList)


@pytest.mark.asyncio
async def test_review_coverage_applies_custom_researcher_card_with_leaf_prompt(settings) -> None:
    intro = "The paper introduces an adaptive KV-cache eviction policy."
    method = "Eviction scores combine cumulative attention and recency decay."
    attachment = Attachment(
        id="c" * 24,
        filename="kvcache.txt",
        kind="text",
        size=200,
        char_count=200,
        chunks=[
            AttachmentChunk(ordinal=0, locator="Intro", content=intro),
            AttachmentChunk(ordinal=1, locator="Method", content=method),
        ],
    )
    sources = attachment.sources()
    initial = verified_finding(intro, sources[0].url, intro)
    initial.verification.source_content_hash = hashlib.sha256(intro.encode()).hexdigest()
    contract = build_contract(
        LIT_REVIEW,
        "综述自适应 KV-Cache 淘汰策略",
        strategy="none",
        quality={"review_evidence_rounds": 1},
    )
    bb = Blackboard(
        query=contract.original_request,
        results=[ResearchResult(sub_question="initial", findings=[initial])],
        scratch={
            CONTRACT_SCRATCH_KEY: contract.model_dump(),
            "attachments": [attachment.model_dump()],
            "_catalog_runtime": {
                "cards": [
                    {
                        "name": "researcher",
                        "behavior": "research",
                        "system_prompt": "补读时重点抽取缓存淘汰打分公式与复杂度。",
                        "prompt_mode": "append",
                    }
                ]
            },
        },
    )
    llm = _PromptCapturingLLM(method, sources[1].url)
    ctx = RunContext(
        llm=llm,
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        global_rules=load_global_rules(),
    )
    await ReviewEvidenceCoverage().step(bb, ctx)
    assert len(llm.extraction_systems) == 1
    sys_prompt = llm.extraction_systems[0]
    assert "补读时重点抽取缓存淘汰打分公式与复杂度。" in sys_prompt
    assert load_global_rules() not in sys_prompt
    assert "XeLaTeX" not in sys_prompt


def test_qa_max_revisions_help_text_matches_field_default() -> None:
    policy = QualityPolicy()
    assert policy.qa_max_revisions == 2
    schema = {item["key"]: item for item in quality_schema()}
    qa_entry = schema["qa_max_revisions"]
    assert qa_entry["default"] == 2
    assert f"默认 {policy.qa_max_revisions} 次" in qa_entry["help"]
    assert "默认一次" not in qa_entry["help"]
