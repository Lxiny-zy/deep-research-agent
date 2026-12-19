"""Wave 2 · Batch 2A regression tests: prompts, skills, HSI decoupling & table extraction."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest

from deep_research.agents import planner as planner_module
from deep_research.agents import reflector as reflector_module
from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.coordinator import Coordinator
from deep_research.agents.intent_router import (
    INTENT_RESOLVED_QUERY_KEY,
    INTENT_ROUTE_KEY,
)
from deep_research.agents.plan_executor import _skill_block
from deep_research.agents.planner import Planner, SearchQueryPlan, plan_search_queries
from deep_research.agents.reflector import Reflector
from deep_research.agents.researcher import Researcher, source_context
from deep_research.config import Settings
from deep_research.domain_profile import DOMAIN_PROFILE_KEY, HSI_PROFILE
from deep_research.generation_policy import generation_options, schema_task
from deep_research.guardrails import (
    ClaimConsistencyReport,
    ClaimConsistencyVerifier,
    CorroborationPair,
    EvidenceVerifier,
    SemanticEvidenceVerifier,
    report_eligible,
    slice_long_tables,
)
from deep_research.intent import clarify, readiness
from deep_research.intent.cascade import IntentCascade, QueryIntentJudgment, _guard_hsi_intent
from deep_research.intent.types import ConversationTurn, IntentDecision, normalize_query_intent
from deep_research.llm import ModelOutputTruncated
from deep_research.models import (
    EvidenceVerification,
    ExperimentConditions,
    ExtractedFindingList,
    Finding,
    FindingContent,
    Quantity,
    Reflection,
    ResearchResult,
    Source,
)
from deep_research.observability import Tracer
from deep_research.prompting import LEAF_FACT_RULES, load_global_rules
from deep_research.skills import SkillResolver, default_skill_resolver, strip_frontmatter
from deep_research.source_relevance import SourceRelevanceDecisions, SourceSelector
from deep_research.tools.model_search import SEARCH_INSTRUCTIONS, ModelSearch
from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
from deep_research.workbench.coverage_review import CoverageDecisions, CoverageReviewer
from deep_research.workbench.requested_content import extract_requested_items
from deep_research.workbench.slide_content import Slide, SlideDeck
from deep_research.workbench.slide_edit import SlideTextEdit, SlideTextEdits, repair_slides
from deep_research.workbench.templates import get_template
from tests.fakes import FakeLLM, FakeSearch, verified_finding

REPO_ROOT = Path(__file__).resolve().parents[1]


# ---------------------------------------------------------------------------
# 1. P0-5: Framework skills integrity, deep-read alias & fence isolation
# ---------------------------------------------------------------------------


def test_all_shipped_framework_skills_are_complete_closed_and_conflict_free() -> None:
    skills_dir = REPO_ROOT / "framework" / "skills"
    files = sorted(skills_dir.glob("skill_*.md"))
    assert len(files) == 12

    forbidden_markers = (
        "WebFetch",
        "WebSearch",
        "$SK/scripts/",
        "00-incremental-execution.md",
        "using its own tools (Write, Bash",
        "using its own tools (WebFetch",
    )
    for path in files:
        raw = path.read_text(encoding="utf-8")
        body = strip_frontmatter(raw).strip()
        assert len(body) >= 400, f"{path.name} body unexpectedly short/truncated"
        fence_lines = [
            line.lstrip()
            for line in body.splitlines()
            if line.lstrip().startswith(("```", "~~~"))
        ]
        assert len(fence_lines) % 2 == 0, f"{path.name} has an unclosed Markdown code fence"
        for marker in forbidden_markers:
            assert marker not in body, f"{path.name} still contains conflicting marker {marker!r}"

    overview = (REPO_ROOT / "framework" / "00_OVERVIEW.md").read_text(encoding="utf-8")
    assert "静态参考模板（非运行时加载）" in overview
    assert "活跃运行时" in overview

    resolver = default_skill_resolver(REPO_ROOT)
    deep_read = resolver.resolve("deep-read")
    legacy_alias = resolver.resolve("academic-search-v2-deep-read")
    assert deep_read.path == legacy_alias.path == skills_dir / "skill_deep-read.md"
    deduped = resolver.validate_references(
        ["deep-read", "skill_deep-read.md", "academic-search-v2-deep-read"]
    )
    assert len(deduped) == 1
    resolver.require_explicit_references(
        "Follow `framework/skills/skill_deep-read.md` to inspect the paper.",
        ["deep-read"],
    )


def test_plan_executor_skill_block_strips_frontmatter_and_closes_dangling_fences(
    tmp_path: Path, settings: Settings
) -> None:
    skill_file = tmp_path / "skill_broken-fence.md"
    skill_file.write_text(
        "---\nname: broken-fence\ndescription: demo\n---\n"
        "# Broken Skill\n\n```python\ndef demo():\n    return 1\n",
        encoding="utf-8",
    )
    resolver = SkillResolver((tmp_path,))
    ctx = RunContext(
        llm=cast(Any, FakeLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        skill_resolver=resolver,
    )
    rendered = _skill_block(ctx, ["broken-fence"])
    assert "description: demo" not in rendered
    assert rendered.startswith('<skill_card name="broken-fence">')
    assert rendered.endswith("```\n</skill_card>")


# ---------------------------------------------------------------------------
# 2. P1-8 & P1-10: Leaf verifier prompts, Coordinator deduplication & CoT policy
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_leaf_verifiers_and_coordinator_preserve_prompt_boundaries(
    settings: Settings,
) -> None:
    assert "other indices.\n\n" in SemanticEvidenceVerifier._SYSTEM

    captured: list[str] = []

    class CapturingLeafLLM(FakeLLM):
        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            captured.append(system)
            if schema is SourceRelevanceDecisions:
                data = json.loads(user)
                return SourceRelevanceDecisions(
                    decisions=[
                        {"source_id": s["id"], "verdict": "relevant", "reason": "匹配问题"}
                        for s in data["sources"]
                    ]
                )
            if schema is CoverageDecisions:
                data = json.loads(user)
                return CoverageDecisions(
                    decisions=[
                        {
                            "requirement_id": item["id"],
                            "status": "covered",
                            "locations": [
                                {"region_id": data["regions"][0]["id"], "quote": "内容"}
                            ],
                            "reason": "已覆盖",
                        }
                        for item in data["requirements"]
                    ]
                )
            if schema is SlideTextEdits:
                return SlideTextEdits(
                    edits=[
                        SlideTextEdit(
                            page=1,
                            title="修订后标题",
                            bullets=["依据充分的结论 [1]"],
                            notes="补充条件说明 [1]",
                            citations=[1],
                        )
                    ]
                )
            return await super().parse(system, user, schema)

    llm = CapturingLeafLLM()
    selector = SourceSelector(
        cast(Any, llm), "测试问题", Tracer(), context_rules="租户自定义附加边界"
    )
    await selector.select(
        [Source(url="https://example.org/p1", title="T", content="Abstract text")],
        "query",
        "openalex",
    )

    template = get_template("paperRead")
    assert template is not None
    contract = build_contract(template, "请提炼可借鉴的设计。")
    await CoverageReviewer(llm, contract, 50_000).review("## 结论\n可借鉴的设计内容。", [])

    deck = SlideDeck(
        title="演示",
        slides=[Slide(title="原页", bullets=["原句 [1]"], notes="备注", citations=[1])],
    )
    await repair_slides(
        llm,
        deck,
        "## 1. 原页\n- 原句 [1]",
        {"units": [], "decisions": []},
        [("原句 [1]", "缺少限定条件")],
        [{"id": "e1", "citation": 1, "quote": "依据充分的结论"}],
        50_000,
    )

    global_executor_rules = load_global_rules()
    assert len(captured) == 3
    for prompt in captured:
        assert LEAF_FACT_RULES in prompt
        assert global_executor_rules not in prompt
        assert "work/<slug>" not in prompt
    assert "租户自定义附加边界" in captured[0]

    # Coordinator must not double-inject load_global_rules() when RunContext supplies custom rules.
    coord_systems: list[str] = []

    class CoordLLM(FakeLLM):
        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            coord_systems.append(system)
            from deep_research.workflow import GeneratedWorkflow, Step

            return GeneratedWorkflow(
                steps=[
                    Step(kind="agent", agent="researcher"),
                    Step(kind="agent", agent="synthesizer"),
                ]
            )

    coord_ctx = RunContext(
        llm=cast(Any, CoordLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        global_rules="仅限本任务的自定义协调规则",
    )
    await Coordinator().step(Blackboard(query="测试自组合"), coord_ctx)
    assert len(coord_systems) == 1
    assert "仅限本任务的自定义协调规则" in coord_systems[0]
    assert global_executor_rules not in coord_systems[0]


@pytest.mark.parametrize(
    "schema_name",
    [
        "FullTextMultiChecks",
        "PeerReviewRetentions",
    ],
)
def test_newly_registered_structured_schemas_use_low_reasoning_effort(schema_name: str) -> None:
    task = schema_task(schema_name)
    assert task == "verification"
    reasoning_llm = SimpleNamespace(parameter_mode="reasoning", reasoning_effort="high")
    assert generation_options(reasoning_llm, task) == {"reasoning_effort": "low"}


def test_revision_and_replan_schemas_preserve_profile_reasoning_effort() -> None:
    assert (
        schema_task("ProseEdits")
        == schema_task("SlideTextEdits")
        == schema_task("NodeEdits")
        == "revision"
    )
    assert schema_task("ReplanDecision") == "research_planning"
    reasoning_llm = SimpleNamespace(parameter_mode="reasoning", reasoning_effort="high")
    assert generation_options(reasoning_llm, "revision") == {}
    for schema_name in ("ProseEdits", "SlideTextEdits", "NodeEdits", "ReplanDecision"):
        task = schema_task(schema_name)
        assert task is not None
        assert generation_options(reasoning_llm, task) == {}


# ---------------------------------------------------------------------------
# 3. P0-6: HSI intent decoupling & Planner non-optics isolation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_generic_surveys_never_drift_into_hsi_intent_or_four_table_contract() -> None:
    assert normalize_query_intent("literature") == "exploratory"
    assert normalize_query_intent("lit_review") == "exploratory"
    assert normalize_query_intent("benchmark") == "comparative"
    assert normalize_query_intent("dataset") == "exploratory"
    assert normalize_query_intent("hsi_literature_review") == "literature_review"

    class HallucinatingHsiLLM:
        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            assert "非光学/光谱课题严禁选用" in system
            return QueryIntentJudgment(intent="literature_review", confidence=0.92)

    cascade = IntentCascade(classifier=None, llm=HallucinatingHsiLLM())
    generic_decision = await cascade.classify_query("大语言模型长上下文推理机制的文献综述")
    assert generic_decision.intent == "exploratory"

    hsi_decision = await cascade.classify_query("CASSI 快照式高光谱图像重建方法综述")
    assert hsi_decision.intent == "literature_review"

    # Unapplied route snapshot on explicit lit_review workflow must never inject HSI tables.
    bb_generic = Blackboard(
        query="大语言模型幻觉检测方法综述",
        scratch={
            "requested_workflow": "lit_review",
            INTENT_ROUTE_KEY: {
                "applied": False,
                "workflow": "hsi_review",
                "execution_policy": {
                    "workflow": "hsi_review",
                    "answer_mode": "literature_review",
                },
            },
        },
    )
    assert "HSI 结构化报告策略" not in Planner._constraints(bb_generic)

    bb_hsi = Blackboard(
        query="高光谱压缩成像重建综述",
        scratch={DOMAIN_PROFILE_KEY: HSI_PROFILE, "requested_workflow": "lit_review"},
    )
    assert "HSI 结构化报告策略" in Planner._constraints(bb_hsi)


@pytest.mark.asyncio
async def test_hsi_intent_guard_uses_history_context_and_hsi_datasets() -> None:
    class HsiMethodCompareLLM:
        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            if schema is QueryIntentJudgment:
                return QueryIntentJudgment(intent="method_comparison", confidence=0.9)
            raise RuntimeError("skip followup llm")

    cascade = IntentCascade(classifier=None, llm=HsiMethodCompareLLM())

    # Follow-up with HSI history must preserve HSI intent even when current turn omits "高光谱".
    hsi_history = [
        ConversationTurn(query="CASSI 高光谱重建方法综述", intent="literature_review")
    ]
    followup = await cascade.classify(
        "那它在重建速度上比 DAUHST 好多少？",
        history=hsi_history,
        extract_slots=False,
        allow_clarification=False,
    )
    assert followup.intent == "method_comparison"

    # Explicit HSI benchmark dataset name keeps HSI intent without needing "高光谱".
    assert (
        _guard_hsi_intent("method_comparison", "MST 在 KAIST 上的 PSNR 对比")
        == "method_comparison"
    )
    dataset_rule = await cascade.classify_query("MST 在 KAIST 上的方法对比")
    assert dataset_rule.intent == "method_comparison"
    dataset_llm = await cascade.classify_query("MST 在 KAIST 上的 PSNR 表现如何")
    assert dataset_llm.intent == "method_comparison"

    # Non-HSI history must still downgrade hallucinated HSI intent to generic intent.
    generic_history = [
        ConversationTurn(query="大语言模型推理加速综述", intent="exploratory")
    ]
    generic_followup = await cascade.classify(
        "那它在长上下文上的吞吐量如何？",
        history=generic_history,
        extract_slots=False,
        allow_clarification=False,
    )
    assert generic_followup.intent == "comparative"


# ---------------------------------------------------------------------------
# 4. P0-7: Method-spec quantities vs abstract/outcome gates & long table slicing
# ---------------------------------------------------------------------------


def test_method_section_admits_architecture_specs_while_blocking_outcome_metrics() -> None:
    verifier = EvidenceVerifier(max_quote_chars=800)

    method_source = Source(
        url="https://arxiv.org/abs/2401.00001?dr_section=2",
        title="Model Paper",
        content=(
            "Our network stacks 9 unfolding stages with hidden dimension 64 "
            "and 6.15 M parameters, outperforming prior 35.18 dB PSNR baselines."
        ),
        scholarly={"section": "method"},
    )
    spec_finding = Finding(
        statement="The network uses 6.15 M parameters.",
        source_url=method_source.url,
        evidence_quote="stacks 9 unfolding stages with hidden dimension 64 and 6.15 M parameters",
        entity="Ours",
        quantity=Quantity(metric="parameters", value=6.15, unit="M", rendered="6.15"),
    )
    spec_check = verifier.verify(spec_finding, method_source)
    assert spec_check.accepted and spec_check.finding is not None
    assert spec_check.finding.verification.quantity_status == "verified"

    outcome_in_method = Finding(
        statement="Prior baseline reaches 35.18 dB PSNR.",
        source_url=method_source.url,
        evidence_quote="outperforming prior 35.18 dB PSNR baselines",
        entity="Baseline",
        quantity=Quantity(metric="PSNR", value=35.18, unit="dB", rendered="35.18"),
    )
    outcome_check = verifier.verify(outcome_in_method, method_source)
    assert outcome_check.accepted and outcome_check.finding is not None
    assert outcome_check.finding.verification.quantity_status == "unsupported"
    assert (
        outcome_check.finding.verification.quantity_reason
        == "quantity_section_not_allowed:method"
    )

    abstract_source = Source.model_validate(
        {**method_source.model_dump(), "scholarly": {"section": "abstract"}}
    )
    abs_check = verifier.verify(
        spec_finding.model_copy(update={"source_url": abstract_source.url}), abstract_source
    )
    assert abs_check.finding is not None
    assert abs_check.finding.verification.quantity_status == "unsupported"
    assert abs_check.finding.verification.quantity_reason == "quantity_section_not_allowed:abstract"

    hsi_method_source = Source(
        url="https://arxiv.org/abs/2401.00002?dr_section=3",
        title="HSI Method Paper",
        content=(
            "We capture 28 bands across 9 stages with 6.15 M params and learning rate 0.0004. "
            "Our method improves SNR to 28.4 dB, reduces spectral angle mapper to 2.41, "
            "cuts inference time to 18.5 ms, and lowers 重建误差 to 0.032."
        ),
        scholarly={"section": "method"},
    )
    for metric_name, val, unit, rendered, quote_piece in (
        ("SNR", 28.4, "dB", "28.4", "improves SNR to 28.4 dB"),
        ("spectral angle mapper", 2.41, "", "2.41", "reduces spectral angle mapper to 2.41"),
        ("inference time", 18.5, "ms", "18.5", "cuts inference time to 18.5 ms"),
        ("重建误差", 0.032, "", "0.032", "lowers 重建误差 to 0.032"),
    ):
        rejected = verifier.verify(
            Finding(
                statement=f"Method reports {metric_name} {rendered}.",
                source_url=hsi_method_source.url,
                evidence_quote=quote_piece,
                entity="Ours",
                quantity=Quantity(metric=metric_name, value=val, unit=unit, rendered=rendered),
            ),
            hsi_method_source,
        )
        assert rejected.accepted and rejected.finding is not None
        assert rejected.finding.verification.quantity_status == "unsupported", metric_name
        assert (
            rejected.finding.verification.quantity_reason == "quantity_section_not_allowed:method"
        ), metric_name

    for metric_name, val, unit, rendered, quote_piece in (
        ("bands", 28.0, "", "28", "We capture 28 bands"),
        ("stages", 9.0, "", "9", "across 9 stages"),
        ("learning rate", 0.0004, "", "0.0004", "learning rate 0.0004"),
        ("params", 6.15, "M", "6.15", "6.15 M params"),
    ):
        admitted = verifier.verify(
            Finding(
                statement=f"Architecture uses {metric_name} {rendered}.",
                source_url=hsi_method_source.url,
                evidence_quote=quote_piece,
                entity="Ours",
                quantity=Quantity(metric=metric_name, value=val, unit=unit, rendered=rendered),
            ),
            hsi_method_source,
        )
        assert admitted.accepted and admitted.finding is not None
        assert admitted.finding.verification.quantity_status == "verified", metric_name


@pytest.mark.asyncio
async def test_long_benchmark_table_slicing_preserves_bottom_ours_row_and_column_safety() -> None:
    baseline_rows = "\n".join(
        f"| Base-{i:02d} | {2.0 + i * 0.1:.2f} | {30.0 + i * 0.3:.2f} | {0.850 + i * 0.004:.3f} |"
        for i in range(1, 25)
    )
    full_table = (
        "Table 2: Quantitative comparison on ImageNet-1K validation split.\n"
        "| Method | Params (M) | Top-1 Acc (%) ↑ | ECE ↓ |\n"
        "|---|---|---|---|\n"
        f"{baseline_rows}\n"
        "| Ours (HyperViT-B) | 21.40 | 84.72 | 0.019 |"
    )
    assert len(full_table) > 950  # Exceeds max_evidence_quote_chars=800 if copied header-to-bottom.

    sliced = slice_long_tables(full_table, max_table_chars=520)
    chunks = sliced.split("\n\n")
    assert len(chunks) >= 3
    assert all(len(chunk) <= 560 for chunk in chunks)
    assert "| Method | Params (M) | Top-1 Acc (%) ↑ | ECE ↓ |" in chunks[-1]
    assert "| Ours (HyperViT-B) | 21.40 | 84.72 | 0.019 |" in chunks[-1]

    source = Source(
        url="https://example.org/benchmark",
        title="HyperViT",
        content="Results section.\n\n" + full_table + "\n\nAblation follows.",
        scholarly={"section": "results"},
    )
    ctx_text = source_context([source], max_table_chars=520)
    assert ctx_text.count("| Method | Params (M) | Top-1 Acc (%) ↑ | ECE ↓ |") >= 3

    verifier = EvidenceVerifier(max_quote_chars=800)

    # Case A: Extractor copies [Header + bottom Ours row] from the sliced sub-table view.
    sliced_quote = (
        "| Method | Params (M) | Top-1 Acc (%) ↑ | ECE ↓ |\n"
        "|---|---|---|---|\n"
        "| Ours (HyperViT-B) | 21.40 | 84.72 | 0.019 |"
    )
    finding_from_slice = Finding(
        statement="HyperViT-B achieves 84.72% Top-1 Acc on ImageNet-1K.",
        source_url=source.url,
        evidence_quote=sliced_quote,
        entity="Ours (HyperViT-B)",
        quantity=Quantity(metric="Top-1 Acc", value=84.72, unit="%", rendered="84.72"),
        conditions=ExperimentConditions(dataset="ImageNet-1K", split="validation split"),
    )
    check_a = verifier.verify(finding_from_slice, source)
    assert check_a.accepted and check_a.finding is not None
    verified_a = check_a.finding
    assert (
        source.content[verified_a.verification.quote_start : verified_a.verification.quote_end]
        == verified_a.evidence_quote
    )
    assert verified_a.verification.quantity_status == "verified"
    assert verified_a.verification.evidence_context.startswith("[Table header]\n")

    # Cross-column spoofing must still fail deterministically (0.019 is ECE, not Top-1 Acc %).
    spoofed_col = finding_from_slice.model_copy(
        update={
            "quantity": Quantity(metric="Top-1 Acc", value=0.019, unit="%", rendered="0.019")
        }
    )
    spoof_check = verifier.verify(spoofed_col, source)
    assert spoof_check.finding is not None
    assert spoof_check.finding.verification.quantity_status == "unsupported"

    # SemanticEvidenceVerifier inventory includes the verified table_header for bottom rows.
    prompt = SemanticEvidenceVerifier._prompt([(0, verified_a)])
    inventory = json.loads(prompt.split("\n", 1)[1].split("\n\nRecords", 1)[0])
    assert "Top-1 Acc (%)" in inventory[0]["table_header"]


# ---------------------------------------------------------------------------
# 5. P1-1(tail), P1-9, P1-7 & P2-1: Readiness, RequestedContent, Reflector,
#    ModelSearch, Non-HSI Condition Scrubbing & Consistency Batching
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_single_entity_vague_comparison_and_context_aware_clarify_options() -> None:
    cascade = IntentCascade(enable_llm=False)
    for single in ("对比一下 Transformer", "请比较 PostgreSQL"):
        decision = await cascade.classify(single)
        verdict = readiness.assess(decision, single)
        assert not verdict.ready and verdict.gap == "entities"

    for complete in (
        "对比 Milvus 和 Qdrant 的延迟",
        "对比主流向量数据库的读写吞吐",
        "比较 MST 的重建精度",
        "比较深度展开网络在CASSI重建中的优劣",
        "比较 Mamba 在高光谱重建中的表现",
        "对比 DAUHST 的计算开销",
        "比较 CASSI 系统的光通量",
        "比较一下近三年的掩模优化方法",
        "比较 Restormer 的推理速度",
        "比较MST和CST",
    ):
        decision = await cascade.classify(complete)
        assert readiness.assess(decision, complete).ready, f"{complete!r} should be ready"

    opts = readiness.rule_options(
        "direction", template="paperRead", attachment_titles=["Attention Is All You Need"]
    )
    assert opts[-1] == readiness.SKIP_OPTION
    assert any("Attention Is All You Need" in item and "消融" in item for item in opts)

    low_conf = IntentDecision(intent="unknown", confidence=0.2)
    req = clarify.plan_clarification(
        low_conf, "对比一下 Transformer", template="litReview"
    )
    assert req is not None and "对比" in req.question


def test_requested_content_preserves_compound_academic_clauses_without_fragments() -> None:
    items_1 = extract_requested_items("请对比 ResNet 和 ViT 的推理速度与显存开销。")
    labels_1 = [item.label for item in items_1]
    # 点名的模型是比较对象（与 “J7和K8、L9的耗时” 同一规则），共享维度不拆成残片。
    assert {"ResNet", "ViT"} <= set(labels_1)
    assert not any("的推理速度" in label or label == "显存开销" for label in labels_1)
    items_1b = extract_requested_items("请比较现有工作的优势与不足。")
    assert not any(item.label == "不足" for item in items_1b)

    items_2 = extract_requested_items("重点分析在极端噪声与跨场景迁移下的鲁棒性表现。")
    labels_2 = [item.label for item in items_2]
    assert "在极端噪声" not in labels_2
    assert any("在极端噪声与跨场景迁移下的鲁棒性表现" in label for label in labels_2)

    items_3 = extract_requested_items("对比表写清输入与任务、核心机制、实验条件及证据。")
    col_labels = [item.label for item in items_3 if item.kind == "table_column"]
    assert "输入与任务" in col_labels
    assert {"核心机制", "实验条件", "证据"} <= set(col_labels)


@pytest.mark.asyncio
async def test_reflector_uses_resolved_query_contract_and_clean_gap_search_queries(
    settings: Settings,
) -> None:
    seen_systems: list[str] = []
    seen_users: list[str] = []
    qa_systems: list[str] = []

    class EmptyGapReflectorLLM(FakeLLM):
        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            if schema is Reflection:
                seen_systems.append(system)
                seen_users.append(user)
                return Reflection(is_sufficient=True, gaps=[], new_sub_questions=[])
            if schema is SearchQueryPlan:
                qa_systems.append(system)
                return SearchQueryPlan(search_queries=["MST parameters count"])
            return await super().parse(system, user, schema)

    template = get_template("litReview")
    assert template is not None
    contract = build_contract(template, "撰写图神经网络分子性质预测综述，说明交换性假设。")
    bb = Blackboard(
        query="那这个方向呢",
        results=[
            ResearchResult(
                sub_question="GNN 分子预测",
                findings=[verified_finding("GraphNet 在 HIV 上有效", "https://a.org/1")],
            )
        ],
        scratch={
            INTENT_RESOLVED_QUERY_KEY: "图神经网络分子性质预测综述",
            CONTRACT_SCRATCH_KEY: contract.model_dump(mode="json"),
        },
    )
    ctx = RunContext(
        llm=cast(Any, EmptyGapReflectorLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
    )
    await Reflector().step(bb, ctx)
    assert seen_users and "原始问题：图神经网络分子性质预测综述" in seen_users[0]
    assert "来自 1 篇来源" in seen_users[0]
    assert "任务交付与必答项契约" in seen_users[0]
    assert "交换性假设" in seen_users[0]
    assert "不为求全追加检索" in reflector_module.SYSTEM
    assert seen_systems and "不为求全追加检索" in seen_systems[0]

    qa_queries = await plan_search_queries("MST 的参数量是多少", ctx)
    assert qa_queries == ["MST parameters count"]
    assert qa_systems
    assert "至少安排" not in qa_systems[0]
    assert "limitations" not in qa_systems[0]
    assert "问题涉及" in planner_module.SYSTEM

    reflection = bb.reflections[-1]
    assert not reflection.is_sufficient
    assert reflection.new_sub_questions
    for sq in reflection.new_sub_questions:
        queries = reflection.search_queries.get(sq, [])
        assert queries, f"missing clean search_queries for {sq!r}"
        assert all("补充证据以解决" not in q and "已核验的" not in q for q in queries)


@pytest.mark.asyncio
async def test_model_search_attaches_concise_instructions_and_bounded_default_tokens() -> None:
    captured_body: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal captured_body
        captured_body = json.loads(request.content)
        return httpx.Response(200, json={"citations": ["https://example.org/doc"]})

    tool = ModelSearch("secret", endpoint="https://api.example.org/v1/responses", model="s-model")
    assert tool._max_output_tokens == 1024
    await tool._client.aclose()
    await tool._pages.aclose()
    tool._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    tool._pages = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(
                200, headers={"content-type": "text/html"}, text="<p>Primary text</p>"
            )
        )
    )
    try:
        sources = await tool.search("graph neural network scaffold split")
        assert len(sources) == 1
        assert captured_body["instructions"] == SEARCH_INSTRUCTIONS
        assert captured_body["max_output_tokens"] == 1024
    finally:
        await tool.aclose()


@pytest.mark.asyncio
async def test_non_hsi_extraction_scrubs_hallucinated_optical_conditions_and_consistency_batches(
    settings: Settings,
) -> None:
    quote = "GraphNet achieves 84.2% ROC-AUC on MoleculeNet HIV scaffold split."
    source = Source(
        url="https://example.org/gnn",
        title="GraphNet for MoleculeNet",
        content=quote,
        scholarly={"section": "results"},
    )

    class HallucinatingOpticsExtractor(FakeLLM):
        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            if schema is ExtractedFindingList:
                return ExtractedFindingList(
                    findings=[
                        FindingContent(
                            statement="GraphNet achieves 84.2% ROC-AUC on HIV.",
                            source_url=source.url,
                            evidence_quote=quote,
                            entity="GraphNet",
                            quantity=Quantity(
                                metric="ROC-AUC", value=84.2, unit="%", rendered="84.2%"
                            ),
                            conditions=ExperimentConditions(
                                dataset="MoleculeNet HIV",
                                split="scaffold split",
                                bands=28,
                                dispersive_element="prism",
                            ),
                        )
                    ]
                )
            return await super().parse(system, user, schema)

    from deep_research.workbench.intake import _FixedSources

    researcher = Researcher(
        cast(Any, HallucinatingOpticsExtractor()), _FixedSources([source]), Tracer(), settings
    )
    result = await researcher.run("GraphNet performance on MoleculeNet HIV")
    assert result is not None and len(result.findings) == 1
    cond = result.findings[0].conditions
    assert cond is not None
    assert cond.dataset == "MoleculeNet HIV" and cond.split == "scaffold split"
    assert cond.bands is None and cond.dispersive_element == ""

    # ClaimConsistencyVerifier windowing & truncation-halving test
    claims = [
        Finding(
            statement=f"GraphNet reaches 84.2% ROC-AUC (study {i}).",
            source_url=f"https://org-{i}.edu/paper",
            evidence_quote="GraphNet reaches 84.2% ROC-AUC on HIV.",
            entity="GraphNet",
            verification=EvidenceVerification(
                status="verified",
                method="normalized_quote",
                semantic_status="supported",
                source_content_hash=f"hash-{i}",
            ),
        )
        for i in range(6)
    ]

    class WindowedConsistencyLLM:
        input_capacity_chars = 3_200

        def __init__(self) -> None:
            self.calls = 0
            self.truncated_once = False

        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            self.calls += 1
            ids = [
                line.removeprefix("Claim ID: ").strip()
                for line in user.splitlines()
                if line.startswith("Claim ID: ")
            ]
            if not self.truncated_once and len(ids) >= 3:
                self.truncated_once = True
                raise ModelOutputTruncated(4096)
            pairs = [
                CorroborationPair(
                    left_claim_id=ids[0],
                    right_claim_id=other,
                    confidence=0.9,
                    reason="independent replication",
                )
                for other in ids[1:]
            ]
            return ClaimConsistencyReport(corroborations=pairs)

    judge = WindowedConsistencyLLM()
    checked = await ClaimConsistencyVerifier().verify_batch(claims, judge)
    assert judge.calls >= 2
    assert any(f.verification.corroboration_status == "corroborated" for f in checked)
    assert all("windowed" in f.verification.contradiction_reason for f in checked)
    assert all(report_eligible(f, require_corroboration=False) for f in checked)

    # Multi-window entity-family clustering (MST vs MST-L) & windowed reason marker
    family_specs = [
        ("MST", "PSNR", "MST achieves 35.18 dB PSNR on KAIST.", "https://a.edu/mst"),
        ("MST", "SAM", "MST achieves 2.41 SAM on KAIST.", "https://b.edu/mst"),
        ("MST", "SSIM", "MST achieves 0.948 SSIM on KAIST.", "https://c.edu/mst"),
        ("MST", "ERGAS", "MST achieves 3.12 ERGAS on KAIST.", "https://d.edu/mst"),
        ("MST-L", "PSNR", "MST-L achieves 35.18 dB PSNR on KAIST.", "https://e.edu/mstl"),
    ]
    family_claims = [
        Finding(
            statement=stmt,
            source_url=url,
            evidence_quote=stmt,
            entity=ent,
            quantity=Quantity(metric=metric, value=1.0, unit="", rendered="1.0"),
            verification=EvidenceVerification(
                status="verified",
                method="normalized_quote",
                semantic_status="supported",
                quantity_status="verified",
                source_content_hash=f"fam-{idx}",
                claim_id=f"claim-{idx:02d}",
            ),
        )
        for idx, (ent, metric, stmt, url) in enumerate(family_specs)
    ]
    consistency_verifier = ClaimConsistencyVerifier()
    planned_windows = consistency_verifier._plan_windows(family_claims, room=420)
    assert len(planned_windows) >= 2
    assert any(
        {("MST", "PSNR"), ("MST-L", "PSNR")}
        <= {(item.entity, item.quantity.metric if item.quantity else "") for item in win}
        for win in planned_windows
    )

    class MultiWindowLLM:
        input_capacity_chars = 2_400

        async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
            return ClaimConsistencyReport()

    # Force _plan_windows multi-window path with longer padding statements
    padded_claims = [
        item.model_copy(
            update={
                "statement": item.statement + " " + ("benchmark context " * 25),
                "evidence_quote": item.evidence_quote + " " + ("verbatim context " * 25),
            }
        )
        for item in family_claims
    ]
    multi_checked = await consistency_verifier.verify_batch(padded_claims, MultiWindowLLM())
    assert all("windowed" in f.verification.contradiction_reason for f in multi_checked)
