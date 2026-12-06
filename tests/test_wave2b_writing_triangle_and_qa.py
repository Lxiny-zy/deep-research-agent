"""Wave 2 · Batch 2B regression suite: writing-verification-revision triangle & QA dual-mode."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import pytest

from deep_research import api as api_module
from deep_research.agents.aggregator import SYSTEM as AGGREGATOR_SYSTEM
from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.synthesizer import SYSTEM as SYNTHESIZER_SYSTEM
from deep_research.agents.synthesizer import Synthesizer
from deep_research.artifacts import ArtifactStore
from deep_research.config import Settings
from deep_research.library.models import SearchChunk
from deep_research.library.search import _rank_chunks, _terms
from deep_research.llm import LLM
from deep_research.models import ExperimentConditions, Quantity, ResearchResult, Source
from deep_research.observability import Tracer
from deep_research.orchestrator import DeepResearchAgent
from deep_research.prompting import (
    REPORT_ANALYSIS_RULE,
    VERBATIM_RULE,
    absence_rule,
    role_prompt_parts,
)
from deep_research.provider_limits import ProviderBusyError
from deep_research.workbench.contract import build_contract
from deep_research.workbench.fulltext_review import (
    _FULLTEXT_WORDING,
    requires_fulltext,
)
from deep_research.workbench.prose_review import ProseReviewer
from deep_research.workbench.qa import _compose_answer
from deep_research.workbench.qa_direct import (
    _clean_retrieval_query,
    _prepare_direct_memory,
    _sanitize_direct_citations,
)
from deep_research.workbench.qa_revision_state import QaRevisionState
from deep_research.workbench.quality import QualityPolicy
from deep_research.workbench.revision import Assessment, write_with_revisions
from deep_research.workbench.scholarly import ScholarlyReport, check_register, revision_brief
from deep_research.workbench.support import (
    SUPPORT_POLICY_VERSION,
    SupportDecision,
    SupportDecisions,
    SupportUnit,
    evidence_id,
    finding_short_id_map,
)
from deep_research.workbench.support_alignment import alignment_issue
from deep_research.workbench.tables import TABLE_INSTRUCTIONS, render_specs
from deep_research.workbench.templates import get_template
from deep_research.workbench.writers import eligible_material
from deep_research.workbench.writing_progress import for_writer
from tests.fakes import FakeLLM, FakeSearch, verified_finding
from tests.test_paper_reader import ALICE, _headers
from tests.test_paper_reader import reader_client as reader_client


def test_p0_8_unified_absence_citation_contract_and_writer_dedup() -> None:
    lit = get_template("litReview")
    read = get_template("paperRead")
    assert lit is not None and read is not None

    contract = build_contract(lit, "对比 Transformer 与状态空间模型在长序列建模中的效率")
    full_rendered = contract.render()
    compact_rendered = contract.render(compact_for_writer=True)

    # Obsolete conflicting instructions are completely removed.
    assert "未核实" not in full_rendered
    assert "每个事实性段落都要带 [n] 引用" not in full_rendered
    # Full contract keeps sections for Planner/UI; compact writer view deduplicates static parts.
    assert "## 必须包含的章节（按顺序）" in full_rendered
    assert "## 必须包含的章节（按顺序）" not in compact_rendered
    assert "## 证据纪律" not in compact_rendered
    assert lit.writer_brief not in compact_rendered
    assert "## 原始请求" in compact_rendered

    # Revision brief never induces forbidden production narration "素材未覆盖".
    brief = revision_brief(ScholarlyReport())
    assert "素材未覆盖" not in brief

    # Natural academic scope expressions align across absence_rule and fulltext_review.
    assert "在本文纳入的公开文献中，尚未见" in absence_rule(True)
    assert "该文正文与附录未披露" in absence_rule(False)
    assert "本文正文与附录" not in absence_rule(False)
    natural_open = SupportUnit(
        "u1",
        "Mamba 在长文本上吞吐更高 [1]，在本文纳入的公开文献中，"
        "尚未见关于极端长上下文量化能耗的定量报道。",
        kind="prose",
        citations=[1],
    )
    assert not requires_fulltext(natural_open, open_evidence=True)
    cited_claim = SupportUnit(
        "u2",
        "该工作未报告推理延迟方差 [1]。",
        kind="prose",
        citations=[1],
    )
    assert requires_fulltext(cited_claim, open_evidence=True)
    assert _FULLTEXT_WORDING.search("该文正文与附录未披露多次随机种子的标准差 [1]。")
    assert _FULLTEXT_WORDING.search("本文正文与附录未披露多次随机种子的标准差 [1]。")
    assert "同一句对比两条素材的事实时" in VERBATIM_RULE

    # BE-PROMPT-11: clean remaining legacy/heterogeneous prompt copy without breaking old data.
    from deep_research.prompting import absence_qualify_fix
    from deep_research.workbench import quality as quality_module
    from deep_research.workbench import support as support_module
    from deep_research.workbench import writers as writers_module

    legacy_contract = contract.model_copy(
        update={
            "evidence_rules": [
                "只使用通过逐字证据核验的发现；每个事实性段落都要带 [n] 引用。",
                "区分论文事实、归纳判断与待验证假设；无法确认的信息标注「未核实」。",
            ]
        }
    )
    legacy_rendered = legacy_contract.render()
    assert "未核实" not in legacy_rendered
    assert "每个事实性段落都要带 [n] 引用" not in legacy_rendered
    assert "按当前任务的范围限定规范交代边界" in legacy_rendered
    # Raw frozen field remains untouched for backward compatibility.
    assert any("未核实" in item for item in legacy_contract.evidence_rules)

    assert "写成待核查" not in writers_module._PAPER_TRIAGE
    assert "不含缺失判断的核查建议" in writers_module._PAPER_TRIAGE

    register_field = next(f for f in quality_module.QUALITY_FIELDS if f.key == "register_check")
    assert "不是……而是……" not in register_field.help
    assert "不在于……而在于……" in register_field.help

    assert "本文正文与附录" not in absence_qualify_fix()
    assert "该文正文与附录未披露" in absence_qualify_fix()
    assert "本文正文与附录" not in support_module._SYSTEM
    assert "该文正文与附录未披露" in support_module._SYSTEM
    assert "「本系统」「素材」「用户上传」" in brief


def test_p1_8_role_prompt_parts_calibrates_writer_preview_to_default_policy() -> None:
    for behavior in ("survey_writer", "research_writer", "paper_reader", "peer_reviewer"):
        preview = role_prompt_parts(behavior)
        assert REPORT_ANALYSIS_RULE in preview["effective_system_prompt"]


def test_p0_9_support_policy_v9_stem_whitelist_gloss_and_comparative_analysis() -> None:
    assert SUPPORT_POLICY_VERSION == 9

    # 1. Generic tech acronyms (Transformer, GPU, VRAM) act as secondary proper names:
    #    - When they are the ONLY anchors in a sentence and absent from the quote, they MUST be
    #      rejected so ungrounded implementation details (like RGB/GPU) cannot slip past review.
    #    - When paired with a grounded primary proper name or verified number, they do not trigger
    #      false missing-anchor vetoes, while numbers stay 100% strictly enforced.
    generic_evidence = [
        {
            "id": "e1",
            "citation": 1,
            "quote": (
                "MST self-attention architectures incur quadratic memory growth "
                "on modern accelerators."
            ),
            "statement": "MST 自注意力架构在现代加速器上具有二次方显存开销",
            "source": "https://a.test",
        }
    ]
    assert (
        alignment_issue(
            "基于 Transformer 的架构在 GPU 上面临二次方 VRAM 增长 [1]。",
            [1],
            ["e1"],
            generic_evidence,
        )
        is not None
    )
    assert (
        alignment_issue(
            "MST 基于 Transformer 架构在 GPU 上面临二次方 VRAM 增长 [1]。",
            [1],
            ["e1"],
            generic_evidence,
        )
        is None
    )
    # Hard number gate remains 100% strict!
    num_issue = alignment_issue(
        "MST 基于 Transformer 的架构在 GPU 上降低了 42% 的 VRAM [1]。",
        [1],
        ["e1"],
        generic_evidence,
    )
    assert num_issue is not None and "42" in num_issue

    # When a generic acronym IS an explicit benchmarked entity, entity anchoring remains enforced!
    entity_evidence = [
        {
            "id": "e_vit",
            "citation": 1,
            "entity": "ViT",
            "quote": "ViT achieves 81.2 accuracy.",
            "statement": "ViT 达到 81.2",
            "source": "https://a.test",
        },
        {
            "id": "e_cnn",
            "citation": 1,
            "entity": "CNN",
            "quote": "CNN achieves 78.5 accuracy.",
            "statement": "CNN 达到 78.5",
            "source": "https://a.test",
        },
    ]
    assert (
        alignment_issue("ViT 的准确率为 78.5 [1]。", [1], ["e_cnn"], entity_evidence) is not None
    )

    # 2. First-mention parenthetical bilingual gloss ("中文译名（English Name, ACRONYM）")
    #    anchors subsequent Chinese mentions in the same paragraph.
    gloss_evidence = [
        {
            "id": "g1",
            "citation": 1,
            "quote": "We introduce Cross-Stage Feature Fusion to propagate multi-scale priors.",
            "statement": "提出跨阶段特征融合传递多尺度先验",
            "source": "https://p1.test",
        },
        {
            "id": "g2",
            "citation": 2,
            "quote": "CSFF reduces boundary artifacts under low-photon noise.",
            "statement": "CSFF 在低光子噪声下减轻边界伪影",
            "source": "https://p2.test",
        },
    ]
    gloss_para = (
        "方法提出了跨阶段特征融合（Cross-Stage Feature Fusion, CSFF）以传递先验 [1]。"
        "实验表明跨阶段特征融合在低光子噪声下能减轻边界伪影 [2]。"
    )
    assert alignment_issue(gloss_para, [1, 2], ["g1", "g2"], gloss_evidence) is None

    # 3. Verifier-approved `analysis` comparative synthesis across [1] and [2] passes when grounded,
    #    but STILL rejects fabricated numbers or ungrounded third-party method names.
    comp_evidence = [
        {
            "id": "c1",
            "citation": 1,
            "entity": "DAUHST",
            "quote": "DAUHST reaches 38.36 dB by modeling half-quadratic stages.",
            "statement": "DAUHST 达到 38.36 dB",
            "source": "https://dauhst.test",
        },
        {
            "id": "c2",
            "citation": 2,
            "entity": "MST-L",
            "quote": "MST-L reaches 35.18 dB via mask-guided spectral attention.",
            "statement": "MST-L 达到 35.18 dB",
            "source": "https://mst.test",
        },
    ]
    synthesis_sent = "综合来看，DAUHST 与 MST-L 分别从半二次展开与掩膜引导注意力两条路线改进重建。"
    para = (
        "DAUHST 通过半二次阶段建模达到 38.36 dB [1]，而 MST-L 借助掩膜引导注意力达到 35.18 dB [2]。"
        + synthesis_sent
    )
    assert (
        alignment_issue(
            para,
            [1, 2],
            ["c1", "c2"],
            comp_evidence,
            analysis_sentences=[synthesis_sent],
        )
        is None
    )
    # Fabricated method "Restormer" inside an analysis sentence is STILL rejected!
    bad_analysis = "综合来看，DAUHST、MST-L 与 Restormer 构成了三条技术路线 [1, 2]。"
    assert (
        alignment_issue(
            "DAUHST 达到 38.36 dB [1]，MST-L 达到 35.18 dB [2]。" + bad_analysis,
            [1, 2],
            ["c1", "c2"],
            comp_evidence,
            analysis_sentences=[bad_analysis],
        )
        is not None
    )

    # 4. Normal Chinese logical connectives are no longer flagged as paired-frame clichés.
    clean_academic = (
        "## 方法对比\n\n"
        "一方面，展开架构保留了物理退化约束 [1]；另一方面，注意力模块增强了长程依赖建模 [2]。\n\n"
        "该设计不仅降低了参数冗余，而且既保持了收敛稳定又兼顾了推理效率，"
        "不是简单堆叠层数而是耦合先验 [1]。\n"
    )
    assert check_register(clean_academic, QualityPolicy()) == []
    cliche = "## 分析\n\n该方案看似复杂，实则有效 [1]。\n"
    assert [f.code for f in check_register(cliche, QualityPolicy())] == ["paired-frame"]


@pytest.mark.asyncio
async def test_p1_10_short_f_tokens_empty_conditions_and_incremental_unit_verdicts(
    tmp_path: Path,
) -> None:
    f1 = verified_finding(
        statement="Alpha 在 CIFAR-10 上达到 94.5%",
        source_url="https://alpha.test/p1",
        evidence_quote="Alpha achieves 94.5% accuracy on CIFAR-10.",
    ).model_copy(
        update={
            "entity": "Alpha",
            "quantity": Quantity(metric="accuracy", value=94.5, unit="%", rendered="94.5"),
            "conditions": ExperimentConditions(dataset="CIFAR-10"),
            "verification": verified_finding().verification.model_copy(
                update={"quantity_status": "verified"}
            ),
        }
    )
    f2 = verified_finding(
        statement="Beta 采用轻量化分组卷积",
        source_url="https://beta.test/p2",
        evidence_quote="Beta adopts lightweight grouped convolutions.",
    ).model_copy(update={"entity": "Beta", "conditions": ExperimentConditions()})
    results = [ResearchResult(sub_question="对比", findings=[f1, f2])]

    material, mapping = eligible_material(results)
    short_map = finding_short_id_map(results)
    assert short_map[evidence_id(f1)] == "F1"
    assert short_map[evidence_id(f2)] == "F2"
    assert "发现ID：F1；对象：Alpha" in material
    assert "发现ID：F2；对象：Beta" in material
    assert evidence_id(f1) not in material
    # Non-HSI empty condition fields are omitted completely!
    assert "dispersive_element" not in material
    assert "coding_mode" not in material
    assert '"dataset": "CIFAR-10"' in material
    # Purely qualitative finding with empty conditions omits 结构化字段 line altogether.
    assert material.count("结构化字段：") == 1
    assert '"cells":{"m":["F1"]}' in TABLE_INSTRUCTIONS

    # Table spec authored with short token "F1" renders cleanly and persists canonical SHA-256 ID!
    spec_md = (
        "```evidence-table\n"
        + json.dumps(
            {
                "id": "t1",
                "title": "表 1 精度对比",
                "columns": [
                    {"key": "acc", "label": "准确率", "field": "quantity", "metric": "accuracy"}
                ],
                "rows": [{"label": "Alpha", "cells": {"acc": ["F1"]}}],
            },
            ensure_ascii=False,
        )
        + "\n```\n"
    )
    rendered_md, table_record = render_specs(spec_md, results, mapping)
    assert not table_record["errors"]
    assert "94.5%" in rendered_md
    assert table_record["specs"][0]["rows"][0]["cells"]["acc"] == [evidence_id(f1)]

    # SupportReviewer resolves "F1" returned by the judge model back to canonical 64-char SHA-256,
    # and persists batch verdicts incrementally into WritingProgress.unit_verdicts!
    class ShortTokenJudge:
        def __init__(self) -> None:
            self.calls = 0

        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            self.calls += 1
            payload = json.loads(user)
            assert "evidence_aliases" not in payload
            assert evidence_id(f1) not in user
            assert payload["evidence"][0]["id"] == "F1"
            return SupportDecisions(
                decisions=[
                    SupportDecision(
                        unit_id=u["id"],
                        verdict="supported",
                        evidence_ids=["F1"],
                        reason="supported via short token",
                    )
                    for u in payload["units"]
                ]
            )

    settings = Settings(llm_api_key="k", artifact_root=str(tmp_path))
    store = ArtifactStore(tmp_path)
    bb = Blackboard(query="测试增量核验", results=results)
    ctx = RunContext(
        llm=cast(LLM, FakeLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        artifact_store=store,
        run_id="run-w2b",
    )
    progress = for_writer(bb, ctx, "research_writer", "sys")
    assert progress is not None
    judge = ShortTokenJudge()
    checker = ProseReviewer.research(judge, results, mapping, 50_000, query="对比")
    draft_text = "## 分析\n\nAlpha 在 CIFAR-10 上达到 94.5% [1]。"

    async def write_fn(_rev: str | None) -> str:
        return draft_text

    async def assess_fn(body: str) -> Assessment:
        audit = await checker.review(body)
        # Simulate crash right after SupportReviewer finishes, before assess returns on first run!
        if judge.calls == 1 and not getattr(assess_fn, "crashed_once", False):
            assess_fn.crashed_once = True  # type: ignore[attr-defined]
            raise ProviderBusyError(3, context="verifier")
        return Assessment(hard=list(audit["issues"]))

    with pytest.raises(ProviderBusyError):
        await write_with_revisions(write_fn, assess_fn, max_revisions=1, progress=progress)

    # Reload a fresh WritingProgress and fresh ProseReviewer (empty in-memory cache):
    # saved unit_verdicts in WritingProgress must be reused with ZERO extra LLM judge calls!
    resumed_progress = for_writer(bb, ctx, "research_writer", "sys")
    fresh_checker = ProseReviewer.research(judge, results, mapping, 50_000, query="对比")

    async def resumed_assess(body: str) -> Assessment:
        audit = await fresh_checker.review(body)
        assert audit["decisions"][0]["evidence_ids"] == [evidence_id(f1)]
        return Assessment(hard=list(audit["issues"]))

    final_body, log = await write_with_revisions(
        write_fn, resumed_assess, max_revisions=1, progress=resumed_progress
    )
    assert final_body == draft_text
    assert log.stop_reason == "passed"
    assert judge.calls == 1  # Reused from unit_verdicts without calling LLM again!


@pytest.mark.asyncio
async def test_p1_3_synthesizer_explicit_formula_prompt_and_preserve_valid_paragraphs(
    settings: Settings,
) -> None:
    assert "显式二元算式" in SYNTHESIZER_SYSTEM
    assert "显式二元算式" in AGGREGATOR_SYSTEM

    f1 = verified_finding(
        statement="方法 A 达到 38.36 dB",
        source_url="https://a.com",
        evidence_quote="Method A achieves 38.36 dB.",
    )
    results = [ResearchResult(sub_question="Q", findings=[f1])]

    class MixedDraftLLM(FakeLLM):
        async def stream(self, *args: Any, **kwargs: Any) -> Any:
            yield (
                "# 研究报告\n\n"
                "## 摘要\n本报告分析重建性能。\n\n"
                "## 详细分析\n方法 A 达到 38.36 dB [1]。\n\n"
                "这一段心算了未验证差值 4.12 dB [1]。\n"
            )

    synth = Synthesizer(cast(LLM, MixedDraftLLM()), Tracer(), settings)
    report = await synth.run("测试", results)
    assert "方法 A 达到 38.36 dB [1]。" in report.markdown
    assert "4.12" not in report.markdown
    assert "已验证素材摘要" not in report.markdown


@pytest.mark.asyncio
async def test_p1_7_verified_qa_open_evidence_direct_qa_citation_guard_and_search_terms(
    settings: Settings,
) -> None:
    # 1. Verified web QA passes open_evidence=True & accept_analysis=True to ProseReviewer,
    #    and shares the same writing contract (VERBATIM_RULE + absence_rule + synthesis_rules).
    from deep_research.workbench import qa as qa_module

    assert "现有检索结果不足以回答" not in qa_module._SYSTEM
    assert "本次核验的证据不足以回答……" in qa_module._SYSTEM

    web_finding = verified_finding(
        statement="Mamba 推理吞吐随序列线性扩展",
        source_url="https://web.example/mamba",
        evidence_quote="Mamba scales linearly with sequence length.",
    )
    writer_systems: list[str] = []

    class WebQaLLM(FakeLLM):
        async def stream(self, system: str, user: str, **kwargs: Any) -> Any:
            writer_systems.append(system)
            yield (
                "Mamba 推理吞吐随序列长度线性扩展 [1]，"
                "本次核验的证据不足以回答其在超长上下文下的能耗表现。"
            )

        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            if schema is SupportDecisions:
                data = json.loads(user)
                return SupportDecisions(
                    decisions=[
                        SupportDecision(
                            unit_id=u["id"],
                            verdict="supported",
                            evidence_ids=[data["evidence"][0]["id"]],
                            reason="supported",
                        )
                        for u in data["units"]
                    ]
                )
            from deep_research.workbench.fulltext_review import FullTextTargets

            if schema is FullTextTargets:
                raise AssertionError("Open-evidence web QA must not run closed full-text checks!")
            return await super().parse(system, user, schema, **kwargs)

    class FixedFindingSearch(FakeSearch):
        async def search(self, query: str, **kwargs: Any) -> list[Source]:
            return [
                Source(
                    url="https://web.example/mamba",
                    title="Mamba",
                    content="Mamba scales linearly with sequence length.",
                )
            ]

    llm = WebQaLLM()
    ctx = RunContext(
        llm=cast(LLM, llm),
        search_tool=FixedFindingSearch(),
        tracer=Tracer(),
        settings=settings,
    )
    material_state = QaRevisionState(
        question="Mamba 在百万上下文能耗如何？",
        contextual_query="Mamba 在百万上下文能耗如何？",
        findings=[web_finding],
        sources=[
            Source(
                url="https://web.example/mamba",
                title="Mamba",
                content="Mamba scales linearly with sequence length.",
            )
        ],
        origins={"https://web.example/mamba": "web"},
        scoped=False,
        scope_kind="paper",
        scope_query="",
        unresolved_topics=[],
        admission_key="adm-1",
    )
    ans = await _compose_answer(
        material_state,
        ctx=ctx,
        history=[],
        thoughts=[],
        on_delta=None,
        on_event=None,
        include_web=True,
    )
    assert not ans.fallback
    assert "线性扩展 [1]" in ans.answer
    assert writer_systems
    assert VERBATIM_RULE.split("。")[0] in writer_systems[0]
    assert "本次核验的证据未给出" in writer_systems[0]
    assert REPORT_ANALYSIS_RULE in writer_systems[0]

    # Closed paper-scoped QA writer prompt uses fulltext absence wording + VERBATIM_RULE.
    paper_systems: list[str] = []

    class PaperQaLLM(FakeLLM):
        async def stream(self, system: str, user: str, **kwargs: Any) -> Any:
            paper_systems.append(system)
            yield "Mamba 推理吞吐随序列长度线性扩展 [1]。"

        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            if schema is SupportDecisions:
                data = json.loads(user)
                return SupportDecisions(
                    decisions=[
                        SupportDecision(
                            unit_id=u["id"],
                            verdict="supported",
                            evidence_ids=[data["evidence"][0]["id"]],
                            reason="supported",
                        )
                        for u in data["units"]
                    ]
                )
            return await super().parse(system, user, schema, **kwargs)

    paper_ctx = RunContext(
        llm=cast(LLM, PaperQaLLM()),
        search_tool=FixedFindingSearch(),
        tracer=Tracer(),
        settings=settings,
    )
    paper_state = QaRevisionState(
        question="论文结论是什么？",
        contextual_query="论文结论是什么？",
        findings=[web_finding],
        sources=[
            Source(
                url="https://web.example/mamba",
                title="Mamba",
                content="Mamba scales linearly with sequence length.",
            )
        ],
        origins={"https://web.example/mamba": "paper"},
        scoped=True,
        scope_kind="paper",
        scope_query="",
        unresolved_topics=[],
        admission_key="adm-paper-1",
    )
    paper_ans = await _compose_answer(
        paper_state,
        ctx=paper_ctx,
        history=[],
        thoughts=[],
        on_delta=None,
        on_event=None,
        include_web=False,
    )
    assert not paper_ans.fallback
    assert paper_systems
    assert VERBATIM_RULE.split("。")[0] in paper_systems[0]
    assert "本次取得的全文文本中未见" in paper_systems[0]
    assert "该文正文与附录未披露" in paper_systems[0]

    # 2. Direct QA zero-LLM memory build, clean retrieval query, and [n] citation sanitization!
    mem_thoughts: list[dict[str, Any]] = []
    long_turns = [
        {"query": f"第 {i} 轮讨论 DAUHST 重建，只分析 CAVE 数据集。", "answer": "回答。" * 80}
        for i in range(8)
    ]
    built_mem = await _prepare_direct_memory(
        long_turns, None, mem_thoughts, max_chars=600
    )
    assert built_mem is not None and built_mem.covered_turns >= 1
    assert any(t.get("tool") == "conversation_memory" for t in mem_thoughts)
    clean_q = _clean_retrieval_query(
        "消融实验掉了多少点？",
        [{"query": "阅读 DAUHST 高光谱重建论文", "answer": "助手历史回答不应进入检索词"}],
    )
    assert clean_q.startswith("消融实验掉了多少点？")
    assert "DAUHST" in clean_q
    assert "助手历史回答" not in clean_q
    assert "结合历史用户问题" not in clean_q

    sanitized, stripped = _sanitize_direct_citations(
        "如第 4 页所述，精度提升明显 [1]，优于原论文引用的基线 [14] 与 [2, 99]，区间为 $[0, 14]$。",
        2,
    )
    assert stripped == [14, 99]
    assert "[1]" in sanitized and "[2]" in sanitized
    assert "[14]" not in sanitized.replace("$[0, 14]$", "")
    assert "$[0, 14]$" in sanitized

    # 3. library/search.py:_terms prioritizes current question lexemes over 60+ history lexemes!
    long_history = " ".join(f"histterm{i}" for i in range(80))
    wrapped_query = (
        f"【对话背景：只用于理解指代】\n{long_history}\n\n"
        "【本轮问题】\nspectral_calibration_target 标定误差\n"
        "结合历史用户问题补全省略的主题、对象和条件；只检索并回答本轮所问。"
    )
    extracted_terms = _terms(wrapped_query)
    assert len(extracted_terms) <= 64
    assert "spectral_calibration_target" in extracted_terms
    assert "标定" in extracted_terms
    assert "补全" not in extracted_terms

    chunks = [
        SearchChunk(
            id="c1",
            project_id="p",
            source_id="s1",
            source_title="Calibration Note",
            source_kind="markdown",
            origin_url="https://cal.test",
            ordinal=0,
            section="Experiments",
            locator="p.5",
            content="The spectral_calibration_target reduces 标定误差 to 0.02 nm.",
            content_hash="a" * 64,
        ),
        SearchChunk(
            id="c2",
            project_id="p",
            source_id="s2",
            source_title="Old Topic",
            source_kind="markdown",
            origin_url="https://old.test",
            ordinal=0,
            section="Intro",
            locator="p.1",
            content=" ".join(f"histterm{i}" for i in range(10)),
            content_hash="b" * 64,
        ),
    ]
    ranked = _rank_chunks(wrapped_query, chunks)
    assert ranked and ranked[0].chunk.id == "c1"


@pytest.mark.asyncio
async def test_p1_7_qa_api_surfaces_429_and_retry_after_on_provider_busy(
    reader_client: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, _repo, _settings = reader_client

    class BusyLLM(FakeLLM):
        async def stream(self, *args: Any, **kwargs: Any) -> Any:
            raise ProviderBusyError(9, context="synthesizer")
            yield ""  # pragma: no cover

    async def busy_build_agent(_app: Any, current: Settings, **_kwargs: Any) -> Any:
        return (
            DeepResearchAgent(current, llm=cast(LLM, BusyLLM()), search_tool=FakeSearch()),
            None,
        )

    monkeypatch.setattr(api_module, "_build_agent", busy_build_agent)

    conv = await client.post("/api/qa/conversations", headers=_headers(ALICE), json={})
    assert conv.status_code == 201
    cid = conv.json()["id"]

    resp = await client.post(
        f"/api/qa/conversations/{cid}/messages",
        headers=_headers(ALICE),
        json={"query": "解释自注意力复杂度", "request_id": "busy-req-0001"},
    )
    assert resp.status_code == 429, resp.text
    assert resp.headers.get("Retry-After") == "9"
    detail = resp.json()["detail"]
    assert detail["code"] == "provider_busy"
    assert detail["retry_after"] == 9


@pytest.mark.asyncio
async def test_completed_records_from_compatible_policy_remain_deliverable() -> None:
    from dataclasses import asdict

    from deep_research.workbench.figure_review import (
        check_figure,
        figure_signature,
        figure_units,
    )
    from deep_research.workbench.figures import ConceptEdge, ConceptFigure, ConceptNode
    from deep_research.workbench.gate_classification import classify_gates
    from deep_research.workbench.gates import GateResult
    from deep_research.workbench.issue_tiers import ADVISORY_PROSE_CODES, split_blocked
    from deep_research.workbench.mindmap_contract import (
        Mindmap,
        MindmapNode,
        checked_review_findings,
    )
    from deep_research.workbench.mindmap_contract import (
        input_hash as mindmap_input_hash,
    )
    from deep_research.workbench.mindmap_contract import (
        units as mindmap_units,
    )
    from deep_research.workbench.support import (
        COMPATIBLE_SUPPORT_POLICIES,
        evidence_records,
    )
    from deep_research.workbench.tables import _compiled, _signature, table_issues
    from deep_research.workbench.writers import mindmap_to_markdown

    assert SUPPORT_POLICY_VERSION == 9
    assert COMPATIBLE_SUPPORT_POLICIES == frozenset({8, 9})
    assert ADVISORY_PROSE_CODES == frozenset({"legacy_policy"})

    f1 = verified_finding(
        statement="Alpha 在 CIFAR-10 上达到 94.5%",
        source_url="https://alpha.test/p1",
        evidence_quote="Alpha achieves 94.5% accuracy on CIFAR-10.",
    ).model_copy(
        update={
            "entity": "Alpha",
            "quantity": Quantity(metric="accuracy", value=94.5, unit="%", rendered="94.5"),
            "conditions": ExperimentConditions(dataset="CIFAR-10"),
            "verification": verified_finding().verification.model_copy(
                update={"quantity_status": "verified"}
            ),
        }
    )
    results = [ResearchResult(sub_question="对比", findings=[f1])]
    mapping = {"https://alpha.test/p1": 1}
    eid = evidence_id(f1)

    class SupportingJudge:
        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            payload = json.loads(user)
            return SupportDecisions(
                decisions=[
                    SupportDecision(
                        unit_id=u["id"],
                        verdict="supported",
                        evidence_ids=[eid],
                        reason="supported",
                    )
                    for u in payload["units"]
                ]
            )

    reviewer = ProseReviewer.research(SupportingJudge(), results, mapping, 50_000, query="对比")
    body = "## 分析\n\nAlpha 在 CIFAR-10 上达到 94.5% [1]。"
    v9_record = await reviewer.review(body)
    v8_record = {**v9_record, "input_hash": reviewer.signature(body, policy_version=8)}

    # 1. Unchanged v8 prose record: matched_policy == 8, default check_findings returns (True, []),
    #    and include_advisories=True returns only the advisory legacy_policy finding.
    assert reviewer.matched_policy(body, v8_record) == 8
    assert reviewer.record_matches(body, v8_record) is True
    assert reviewer.check_findings(body, v8_record) == (True, [])
    assert reviewer.check_findings(body, v9_record, include_advisories=True) == (True, [])

    bound, advisories = reviewer.check_findings(body, v8_record, include_advisories=True)
    assert bound is True
    assert len(advisories) == 1
    assert advisories[0]["code"] == "legacy_policy"
    assert "v8" in advisories[0]["message"]
    assert advisories[0]["unit"] is None

    # 2. issue_tiers: legacy_policy is advisory — enters neither blocking_issues nor flagged.
    msg = advisories[0]["message"]
    gate = GateResult(
        "prose_evidence",
        "warn",
        [msg],
        {"review_bound": True, "method": "model_assessment", "findings": advisories},
    )
    assert split_blocked(gate, [msg]) == ([], [])
    for strict_mode in (False, True):
        copied = GateResult(**gate.to_dict())
        classify_gates([copied], strict=strict_mode)
        assert copied.blocking_issues == []
        assert copied.flagged == []

    # 3. Mutating 1 character in v8 body or using an incompatible policy (v7) returns record_stale.
    mutated_body = body.replace("达到", "取得", 1)
    for include_adv in (False, True):
        stale_bound, stale_findings = reviewer.check_findings(
            mutated_body, v8_record, include_advisories=include_adv
        )
        assert stale_bound is False
        assert [item["code"] for item in stale_findings] == ["record_stale"]

    v7_record = {**v9_record, "input_hash": reviewer.signature(body, policy_version=7)}
    v7_bound, v7_findings = reviewer.check_findings(body, v7_record, include_advisories=True)
    assert v7_bound is False
    assert [item["code"] for item in v7_findings] == ["record_stale"]

    # 4. Tables, figures, and mindmap records from compatible policy v8 remain valid when
    #    unchanged, and still fail when content changes or policy is outside compatible set.
    spec_md = (
        "```evidence-table\n"
        + json.dumps(
            {
                "id": "t1",
                "title": "表 1 精度对比",
                "columns": [
                    {"key": "acc", "label": "准确率", "field": "quantity", "metric": "accuracy"}
                ],
                "rows": [{"label": "Alpha", "cells": {"acc": [eid]}}],
            },
            ensure_ascii=False,
        )
        + "\n```\n"
    )
    rendered_table_md, table_record = render_specs(spec_md, results, mapping)
    compiled_tables = _compiled(table_record, results, mapping, False)
    v8_table_record = {
        **table_record,
        "review_hash": _signature(compiled_tables, policy_version=8),
        "decisions": [
            SupportDecision(
                unit_id=u.id, verdict="supported", evidence_ids=[eid], reason="ok"
            ).model_dump(mode="json")
            for t in compiled_tables
            for u in t.units
        ],
    }
    assert table_issues(rendered_table_md, results, mapping, v8_table_record) == []
    assert table_issues(
        rendered_table_md.replace("94.5%", "95.5%"), results, mapping, v8_table_record
    )
    v7_table_record = {
        **v8_table_record,
        "review_hash": _signature(compiled_tables, policy_version=7),
    }
    assert table_issues(rendered_table_md, results, mapping, v7_table_record)

    records = evidence_records(results, mapping)
    figure = ConceptFigure(
        title="Alpha 流程",
        nodes=[
            ConceptNode(id="n1", label="输入", kind="concept", citations=[1]),
            ConceptNode(id="n2", label="Alpha", kind="concept", citations=[1]),
        ],
        edges=[ConceptEdge(source="n1", target="n2", label="送入", kind="concept", citations=[1])],
        citations=[1],
        evidence_mode="scoped",
    )
    fig_units = figure_units(figure, [1])
    v8_fig_record = {
        "version": 2,
        "input_hash": figure_signature(figure, records, policy_version=8),
        "status": "pass",
        "issues": [],
        "can_revise": False,
        "units": [asdict(u) for u in fig_units],
        "decisions": [
            SupportDecision(unit_id=u.id, verdict="non_factual", reason="结构").model_dump(
                mode="json"
            )
            for u in fig_units
        ],
    }
    assert check_figure(figure, records, v8_fig_record) == []
    changed_figure = figure.model_copy(
        update={"nodes": [figure.nodes[0], figure.nodes[1].model_copy(update={"label": "Beta"})]}
    )
    assert check_figure(changed_figure, records, v8_fig_record)
    assert check_figure(
        figure,
        records,
        {**v8_fig_record, "input_hash": figure_signature(figure, records, policy_version=7)},
    )

    raw_mindmap = {
        "root": "Alpha 精度分析",
        "branches": [
            {
                "label": "实验结果",
                "kind": "concept",
                "relation": "包含",
                "citations": [1],
                "children": [],
            }
        ],
        "links": [],
    }
    mm_model = Mindmap.model_validate(raw_mindmap)
    mm_body = mindmap_to_markdown(mm_model)
    mm_units = mindmap_units(mm_model)
    assert isinstance(mm_model.branches[0], MindmapNode)
    v8_mm_record = {
        "version": 1,
        "input_hash": mindmap_input_hash(
            raw_mindmap, ["https://alpha.test/p1"], results, policy_version=8
        ),
        "status": "pass",
        "decisions": [
            SupportDecision(unit_id=u.id, verdict="non_factual", reason="主题").model_dump(
                mode="json"
            )
            for u in mm_units
        ],
        "issues": [],
        "scope": "model_assessed_node_evidence_and_relations",
    }
    assert checked_review_findings(
        raw_mindmap, ["https://alpha.test/p1"], results, v8_mm_record, mm_body
    ) == (True, [])
    changed_raw = {**raw_mindmap, "root": "Beta 精度分析"}
    changed_mm_body = mindmap_to_markdown(Mindmap.model_validate(changed_raw))
    mm_stale_bound, mm_stale = checked_review_findings(
        changed_raw, ["https://alpha.test/p1"], results, v8_mm_record, changed_mm_body
    )
    assert mm_stale_bound is False and [f["code"] for f in mm_stale] == ["record_stale"]
    v7_mm_record = {
        **v8_mm_record,
        "input_hash": mindmap_input_hash(
            raw_mindmap, ["https://alpha.test/p1"], results, policy_version=7
        ),
    }
    mm_v7_bound, mm_v7 = checked_review_findings(
        raw_mindmap, ["https://alpha.test/p1"], results, v7_mm_record, mm_body
    )
    assert mm_v7_bound is False and [f["code"] for f in mm_v7] == ["record_stale"]


def test_gloss_list_does_not_alias_distinct_methods() -> None:
    from deep_research.workbench.support_alignment import _inline_gloss_aliases

    mst_evidence = [
        {
            "id": "e1",
            "citation": 1,
            "quote": "MST achieves 34.26 dB PSNR on the KAIST simulation benchmark.",
            "statement": "MST 在 KAIST 上达到 34.26 dB",
            "source": "https://mst.test",
        }
    ]
    # Parenthetical list of distinct methods must NOT alias MST <-> CST.
    issue = alignment_issue(
        "基线（MST, CST）对比如下。CST 达到 34.26 dB [1]。",
        [1],
        ["e1"],
        mst_evidence,
    )
    assert issue is not None and "所选摘录缺少对应句中的数值或专名" in issue

    # Non-category Chinese prefix with distinct English names must also NOT alias MST <-> CST.
    issue_non_cat = alignment_issue(
        "主干（MST, CST）对比如下。CST 达到 34.26 dB [1]。",
        [1],
        ["e1"],
        mst_evidence,
    )
    assert issue_non_cat is not None and "所选摘录缺少对应句中的数值或专名" in issue_non_cat

    # Three or more items in parentheses are a list, not a bilingual gloss.
    issue_three = alignment_issue(
        "代表方法（MST, CST, DAUHST）对比如下。CST 达到 34.26 dB [1]。",
        [1],
        ["e1"],
        mst_evidence,
    )
    assert issue_three is not None and "所选摘录缺少对应句中的数值或专名" in issue_three

    # Category-word prefix does not register zh_to_en aliases.
    zh_aliases, en_aliases = _inline_gloss_aliases("主流方法（MST）与基线（MST, CST）")
    assert zh_aliases == {}
    assert en_aliases == {}

    # Positive 1: single bilingual gloss "自注意力（self-attention）" still passes.
    sa_evidence = [
        {
            "id": "sa1",
            "citation": 1,
            "quote": "The module adopts self-attention to capture long-range correlations.",
            "statement": "模块采用自注意力捕获长程相关性",
            "source": "https://sa.test",
        }
    ]
    assert (
        alignment_issue(
            "自注意力（self-attention）用于捕获长程相关性 [1]。",
            [1],
            ["sa1"],
            sa_evidence,
        )
        is None
    )

    # Positive 2: full-name + acronym 2-tuple gloss still links full <-> acronym and passes.
    cassi_evidence = [
        {
            "id": "ca1",
            "citation": 1,
            "quote": (
                "Coded aperture snapshot spectral imaging encodes 3D cubes into 2D measurements."
            ),
            "statement": "编码孔径快照光谱成像将三维数据立方编码为二维测量",
            "source": "https://cassi.test",
        }
    ]
    assert (
        alignment_issue(
            "快照光谱成像（coded aperture snapshot spectral imaging, CASSI）用于三维编码 [1]。"
            "CASSI 将立方编码为二维测量 [1]。",
            [1],
            ["ca1"],
            cassi_evidence,
        )
        is None
    )


def test_analysis_fragment_must_cover_sentence() -> None:
    evidence = [
        {
            "id": "e1",
            "citation": 1,
            "entity": "CST",
            "quote": "CST introduces coarse-to-fine sparse attention.",
            "statement": "CST 引入稀疏注意力",
            "source": "https://cst.test",
        },
        {
            "id": "e3",
            "citation": 3,
            "quote": "Dense convolutions process local spatial neighborhoods.",
            "statement": "稠密卷积处理局部空间邻域",
            "source": "https://conv.test",
        },
        {
            "id": "e3_cst",
            "citation": 3,
            "entity": "CST",
            "quote": "CST uses sparse spatial-spectral attention.",
            "statement": "CST 采用稀疏注意力",
            "source": "https://conv.test",
        },
    ]
    # Short fragment "相比之下" (<60% of sentence) must not activate the analysis bypass.
    issue = alignment_issue(
        "相比之下，CST 采用了稀疏注意力 [3]。",
        [3],
        ["e3"],
        evidence,
        analysis_sentences=["相比之下"],
    )
    assert issue is not None and "所选摘录缺少对应句中的数值或专名" in issue

    # Even when [3] has one anchored excerpt (e3_cst), an unanchored excerpt (e3) must NOT
    # be hosted via a <60% analysis fragment match.
    issue_extra = alignment_issue(
        "相比之下，CST 采用了稀疏注意力 [3]。",
        [3],
        ["e3_cst", "e3"],
        evidence,
        analysis_sentences=["相比之下"],
    )
    assert issue_extra is not None and "所选摘录缺少对应句中的数值或专名" in issue_extra

    # And a short fragment must not let [3] borrow CST from [1].
    issue_cross = alignment_issue(
        "CST 引入稀疏机制 [1]。相比之下，CST 采用了稀疏注意力 [3]。",
        [1, 3],
        ["e1", "e3"],
        evidence,
        analysis_sentences=["相比之下"],
    )
    assert issue_cross is not None and "所选摘录缺少对应句中的数值或专名" in issue_cross


def test_analysis_names_grounded_within_sentence_scope() -> None:
    evidence = [
        {
            "id": "e1",
            "citation": 1,
            "entity": "MST",
            "quote": "MST introduces mask-guided spectral-wise attention.",
            "statement": "MST 引入掩膜引导光谱注意力",
            "source": "https://mst.test",
        },
        {
            "id": "e3",
            "citation": 3,
            "entity": "DenseConv",
            "quote": "DenseConv relies on local convolutional priors.",
            "statement": "DenseConv 依赖局部卷积先验",
            "source": "https://conv.test",
        },
    ]
    # Explicit [3] sentence mentions MST, which only appears in [1]: must be rejected!
    sent = "MST 在该任务上表现最好 [3]。"
    issue = alignment_issue(
        "MST 引入了掩膜引导注意力 [1]。" + sent,
        [1, 3],
        ["e1", "e3"],
        evidence,
        analysis_sentences=[sent],
    )
    assert issue is not None and "分析归纳句" in issue

    # Uncited cross-source synthesis sentence grounded in unit's selected [1, 3] still passes.
    synthesis = "综合来看，MST 与 DenseConv 采用了不同的特征建模机制。"
    assert (
        alignment_issue(
            "MST 引入了掩膜引导注意力 [1]，而 DenseConv 依赖局部卷积先验 [3]。" + synthesis,
            [1, 3],
            ["e1", "e3"],
            evidence,
            analysis_sentences=[synthesis],
        )
        is None
    )


def test_metric_and_tech_term_alignment_matches_verbatim_rule() -> None:
    from deep_research.prompting import GENERIC_METRIC_TERMS, GENERIC_TECH_TERMS
    from deep_research.workbench.support_alignment import (
        _GENERIC_METRIC_TERMS,
        _GENERIC_TECH_TERMS,
    )

    assert "通用学科基础缩写可直接使用" not in VERBATIM_RULE
    assert _GENERIC_METRIC_TERMS is GENERIC_METRIC_TERMS
    assert _GENERIC_TECH_TERMS is GENERIC_TECH_TERMS
    assert {"psnr", "ssim", "sam", "ergas", "snr"}.issubset(GENERIC_METRIC_TERMS)
    assert {"rgb", "gpu", "transformer"}.issubset(GENERIC_TECH_TERMS)
    assert GENERIC_METRIC_TERMS.isdisjoint(GENERIC_TECH_TERMS)

    optical_evidence = [
        {
            "id": "o1",
            "citation": 1,
            "quote": "The optical system combines a detector, a prism, and a lithographic mask.",
            "statement": "光学系统由探测器、棱镜和光刻掩膜组成",
            "source": "https://opt.test",
        }
    ]
    # Tech term as sole anchor must be rejected when absent from the quote.
    assert (
        alignment_issue("该系统使用 GPU 加速重建 [1]。", [1], ["o1"], optical_evidence) is not None
    )
    assert (
        alignment_issue("编码孔径经棱镜成像到 CMOS 探测器上 [1]。", [1], ["o1"], optical_evidence)
        is not None
    )
    assert (
        alignment_issue("系统的 PSF 由棱镜色散决定 [1]。", [1], ["o1"], optical_evidence)
        is not None
    )

    # Secondary tech term is not required verbatim when a primary proper name is already anchored.
    mst_evidence = [
        {
            "id": "m1",
            "citation": 1,
            "entity": "MST",
            "quote": "MST achieves 34.26 dB with lower spectral angle mapper on KAIST.",
            "statement": "MST 在 KAIST 上达到 34.26 dB 且光谱角更低",
            "source": "https://mst.test",
        }
    ]
    assert alignment_issue("MST 基于 Transformer [1]。", [1], ["m1"], mst_evidence) is None
    # Metric acronyms (SAM/PSNR) are exempt from proper-name anchoring;
    # subject mismatch still fails.
    assert alignment_issue("MST 的 SAM 更低 [1]。", [1], ["m1"], mst_evidence) is None
    assert alignment_issue("CST 的 PSNR 为 34.26 dB [1]。", [1], ["m1"], mst_evidence) is not None


@pytest.mark.asyncio
@pytest.mark.parametrize("accept_analysis", [True, False])
async def test_contractless_writer_and_verifier_share_analysis_policy(
    tmp_path: Path,
    accept_analysis: bool,
) -> None:
    from deep_research.prompting import STRICT_ANALYSIS_RULE
    from deep_research.workbench.support import ANALYSIS_RULES
    from deep_research.workbench.writers import ResearchWriter, _accept_analysis_for

    policy = QualityPolicy(accept_analysis=accept_analysis, max_revisions=0)
    assert _accept_analysis_for(None, policy) is accept_analysis

    f1 = verified_finding(
        statement="Alpha 在基准上达到 94.5%",
        source_url="https://alpha.test/p1",
        evidence_quote="Alpha achieves 94.5% accuracy on the benchmark.",
    ).model_copy(
        update={
            "entity": "Alpha",
            "quantity": Quantity(metric="accuracy", value=94.5, unit="%", rendered="94.5"),
            "verification": verified_finding().verification.model_copy(
                update={"quantity_status": "verified"}
            ),
        }
    )
    f2 = verified_finding(
        statement="Beta 在同一基准上达到 92.1%",
        source_url="https://beta.test/p2",
        evidence_quote="Beta achieves 92.1% accuracy on the same benchmark.",
    ).model_copy(
        update={
            "entity": "Beta",
            "quantity": Quantity(metric="accuracy", value=92.1, unit="%", rendered="92.1"),
            "verification": verified_finding().verification.model_copy(
                update={"quantity_status": "verified"}
            ),
        }
    )
    results = [ResearchResult(sub_question="对比", findings=[f1, f2])]

    writer_systems: list[str] = []
    verifier_systems: list[str] = []

    class RecordingLLM(FakeLLM):
        async def stream(self, system: str, user: str, **kwargs: Any) -> Any:
            writer_systems.append(system)
            yield (
                "# 对比分析\n\n"
                "## 执行摘要\nAlpha 与 Beta 均在基准上完成评测。\n\n"
                "## 研究范围与证据基础\n本次纳入两项公开基准评测 [1][2]。\n\n"
                "## 核心发现\nAlpha 达到 94.5% [1]，而 Beta 达到 92.1% [2]。\n\n"
                "## 证据局限与待验证问题\n"
                "在本文纳入的公开文献中，尚未见关于推理延迟的定量报道。\n\n"
                "## 结论与建议\nAlpha 准确率高于 Beta [1][2]。\n"
            )

        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            if schema is SupportDecisions:
                verifier_systems.append(system)
                payload = json.loads(user)
                ev_ids = [item["id"] for item in payload["evidence"]]
                return SupportDecisions(
                    decisions=[
                        SupportDecision(
                            unit_id=u["id"],
                            verdict="supported" if u.get("citations") else "non_factual",
                            evidence_ids=(
                                [
                                    item["id"]
                                    for item in payload["evidence"]
                                    if item["citation"] in u["citations"]
                                ]
                                if u.get("citations")
                                else []
                            ),
                            reason="ok" if ev_ids else "non_factual",
                        )
                        for u in payload["units"]
                    ]
                )
            return await super().parse(system, user, schema, **kwargs)

    settings = Settings(
        llm_api_key="k",
        artifact_root=str(tmp_path),
        quality=policy.model_dump(),
    )
    bb = Blackboard(query="对比 Alpha 与 Beta", results=results)  # No task_contract in scratch!
    ctx = RunContext(
        llm=cast(LLM, RecordingLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        artifact_store=ArtifactStore(tmp_path),
        run_id=f"run-contractless-{accept_analysis}",
    )

    writer = ResearchWriter()
    await writer.step(bb, ctx)

    assert writer_systems, "Writer LLM was not invoked"
    assert verifier_systems, "Verifier LLM was not invoked"
    if accept_analysis:
        assert REPORT_ANALYSIS_RULE in writer_systems[0]
        assert STRICT_ANALYSIS_RULE not in writer_systems[0]
        assert ANALYSIS_RULES in verifier_systems[0]
    else:
        assert STRICT_ANALYSIS_RULE in writer_systems[0]
        assert REPORT_ANALYSIS_RULE not in writer_systems[0]
        assert ANALYSIS_RULES not in verifier_systems[0]


@pytest.mark.asyncio
async def test_resume_keeps_open_evidence_policy(settings: Settings) -> None:
    from dataclasses import replace

    from deep_research.agents.researcher import Researcher
    from deep_research.workbench.fulltext_review import FullTextTargets
    from deep_research.workbench.prose_edit import ProseEdits
    from deep_research.workbench.qa import _PAPER_EXTRACTION, answer_question
    from deep_research.workbench.qa_cache import evidence_cache_key

    paper_source = Source(
        url="https://paper.example/mamba",
        title="Mamba Paper",
        content="Mamba scales linearly with sequence length.",
    )
    paper_finding = verified_finding(
        statement="Mamba 推理吞吐随序列线性扩展",
        source_url="https://paper.example/mamba",
        evidence_quote="Mamba scales linearly with sequence length.",
    )

    checkpoints: list[dict[str, Any]] = []

    async def capture_checkpoint(raw: dict[str, Any]) -> None:
        checkpoints.append(raw)

    streamed_systems: list[str] = []
    edit_systems: list[str] = []

    class ResumeOpenQaLLM(FakeLLM):
        def __init__(self, *, reject_first: bool = False) -> None:
            super().__init__()
            self.reject_first = reject_first
            self.support_calls = 0

        async def stream(self, system: str, user: str, **kwargs: Any) -> Any:
            streamed_systems.append(system)
            yield (
                "Mamba 推理吞吐随序列长度线性扩展 [1]，"
                "本次核验的证据未给出其在超长上下文下的能耗表现。"
            )

        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            if schema is FullTextTargets:
                raise AssertionError(
                    "Resumed/revised open-evidence QA must NOT run closed full-text checks!"
                )
            if schema is ProseEdits:
                edit_systems.append(system)
                data = json.loads(user.split("【只修订以下段落】\n", 1)[1])
                return ProseEdits(
                    edits=[
                        {
                            "unit_id": part["unit_id"],
                            "replacement": (
                                "Mamba 推理吞吐随序列长度线性扩展 [1]，"
                                "在本文纳入的公开文献中，尚未见关于超长上下文能耗的定量报道。"
                            ),
                        }
                        for part in data["paragraphs"]
                    ]
                )
            if schema is SupportDecisions:
                self.support_calls += 1
                data = json.loads(user)
                is_bad = self.reject_first and self.support_calls == 1
                verdict = "unsupported" if is_bad else "supported"
                ev_ids = [] if is_bad else [data["evidence"][0]["id"]]
                return SupportDecisions(
                    decisions=[
                        SupportDecision(
                            unit_id=u["id"],
                            verdict=verdict,
                            evidence_ids=ev_ids,
                            reason="needs revision" if is_bad else "ok",
                        )
                        for u in data["units"]
                    ]
                )
            return await super().parse(system, user, schema, **kwargs)

    # Compute the real admission_key matching Researcher for paper-scoped revision reuse.
    probe_llm = ResumeOpenQaLLM()
    probe_researcher = Researcher(settings=settings)
    probe_researcher.llm = cast(LLM, probe_llm)
    probe_researcher.verification_llm = cast(LLM, probe_llm)
    probe_researcher.system += "\n\n" + _PAPER_EXTRACTION
    real_admission_key = evidence_cache_key(
        "qa-revision", "", [paper_source], probe_researcher
    )

    # Paper-scoped QA with include_web=True, but web search yielded no web-origin findings
    # (origins only has "paper", so open_evidence depends solely on persisted include_web).
    material_state = QaRevisionState(
        question="Mamba 在超长上下文下能耗如何？",
        contextual_query="Mamba 在超长上下文下能耗如何？",
        findings=[paper_finding],
        sources=[paper_source],
        origins={"https://paper.example/mamba": "paper"},
        scoped=True,
        scope_kind="paper",
        scope_query="",
        unresolved_topics=[],
        admission_key=real_admission_key,
    )

    # 1. Initial run with include_web=True persists include_web in checkpoints.
    ctx1 = RunContext(
        llm=cast(LLM, ResumeOpenQaLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
    )
    first_ans = await _compose_answer(
        material_state,
        ctx=ctx1,
        history=[],
        thoughts=[],
        on_delta=None,
        on_event=None,
        on_checkpoint=capture_checkpoint,
        include_web=True,
    )
    assert not first_ans.fallback
    assert checkpoints
    evidence_cp = next(cp for cp in checkpoints if cp["stage"] == "evidence")
    draft_cp = next(cp for cp in checkpoints if cp["stage"] == "draft")
    assert evidence_cp["progress"].get("include_web") is True
    assert draft_cp["progress"].get("include_web") is True

    # 2. Resuming from evidence checkpoint WITHOUT passing include_web keeps open_evidence=True
    #    for BOTH writer system prompt and ProseReviewer (no FullTextTargets invoked).
    streamed_systems.clear()
    ctx2 = RunContext(
        llm=cast(LLM, ResumeOpenQaLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
    )
    resumed_evidence = await answer_question(
        material_state.question,
        history=[],
        ctx=ctx2,
        answer_mode="verified",
        resume_checkpoint=evidence_cp,
    )
    assert not resumed_evidence.fallback
    assert streamed_systems and "本次核验的证据未给出" in streamed_systems[0]

    # 3. Resuming from draft checkpoint WITHOUT passing include_web keeps open_evidence=True.
    ctx3 = RunContext(
        llm=cast(LLM, ResumeOpenQaLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
    )
    resumed_draft = await answer_question(
        material_state.question,
        history=[],
        ctx=ctx3,
        answer_mode="verified",
        resume_checkpoint=draft_cp,
    )
    assert not resumed_draft.fallback

    # 4. Revision seed path (after fallback) WITHOUT include_web keeps open_evidence=True.
    no_rev_settings = replace(
        settings,
        quality=QualityPolicy(qa_max_revisions=0, qa_claim_max_revisions=0).model_dump(),
    )
    ctx4 = RunContext(
        llm=cast(LLM, ResumeOpenQaLLM(reject_first=True)),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=no_rev_settings,
    )
    fallback_ans = await _compose_answer(
        material_state,
        ctx=ctx4,
        history=[],
        thoughts=[],
        on_delta=None,
        on_event=None,
        include_web=True,
    )
    assert fallback_ans.fallback and fallback_ans.revision_state is not None
    assert fallback_ans.revision_state["audit"].get("qa_include_web") is True

    ctx5 = RunContext(
        llm=cast(LLM, ResumeOpenQaLLM(reject_first=False)),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
    )
    revised_ans = await answer_question(
        material_state.question,
        history=[],
        ctx=ctx5,
        answer_mode="verified",
        revision_seed=fallback_ans.revision_state,
    )
    assert not revised_ans.fallback
    assert edit_systems and "本次核验的证据未给出" in edit_systems[0]


@pytest.mark.asyncio
async def test_short_f_tokens_replace_hashes_in_prompt_and_handle_bounds_and_duplicates() -> None:
    import re

    from deep_research.workbench.support import (
        SupportReviewer,
        _evidence_short_aliases,
        evidence_records,
    )

    shared_quote = (
        "Alpha and Beta were both evaluated on the same KAIST hyperspectral benchmark "
        "under identical coded-aperture snapshot spectral imaging protocols."
    )
    f1 = verified_finding(
        statement="Alpha 在 KAIST 上完成评测",
        source_url="https://alpha.test/p1",
        evidence_quote=shared_quote,
    ).model_copy(update={"entity": "Alpha"})
    f2 = verified_finding(
        statement="Beta 在 KAIST 上完成评测",
        source_url="https://alpha.test/p1",
        evidence_quote=shared_quote,
    ).model_copy(update={"entity": "Beta"})
    f3 = verified_finding(
        statement="Gamma 采用轻量化卷积",
        source_url="https://gamma.test/p2",
        evidence_quote="Gamma adopts lightweight convolutions.",
    ).model_copy(update={"entity": "Gamma"})
    results = [ResearchResult(sub_question="对比", findings=[f1, f2, f3])]
    _material, mapping = eligible_material(results)
    records = evidence_records(results, mapping)

    # 1. Writer finding_short_id_map and verifier _evidence_short_aliases stay 100% identical.
    writer_map = finding_short_id_map(results)
    verifier_aliases = _evidence_short_aliases(records)
    verifier_reverse = {eid: alias for alias, eid in verifier_aliases.items()}
    assert writer_map == verifier_reverse
    assert writer_map == {
        evidence_id(f1): "F1",
        evidence_id(f2): "F2",
        evidence_id(f3): "F3",
    }

    # Include a non-hash record (e.g. abstract-* / fixture id) to confirm it is preserved verbatim.
    mixed_records = [
        *records,
        {
            "id": "abstract-demo-1",
            "citation": -1,
            "statement": "完整摘要原文",
            "quote": "Abstract body text.",
            "source": "https://alpha.test/p1",
        },
    ]
    u1 = SupportUnit("u1", "Alpha 与 Beta 在 KAIST 上评测 [1]。", kind="prose", citations=[1, -1])
    reviewer = SupportReviewer(
        FakeLLM(),
        mixed_records,
        50_000,
        evidence_scopes={"u1": [evidence_id(f1), evidence_id(f2), "abstract-demo-1"]},
    )
    prompt_str = reviewer._prompt([u1])
    payload = json.loads(prompt_str)

    # 2. Prompt replaces 64-hex id, quote_from, and allowed_evidence_ids with F1..Fn,
    #    removes evidence_aliases, preserves non-hash ids, and leaks zero 64-hex evidence ids.
    assert "evidence_aliases" not in payload
    assert evidence_id(f1) not in prompt_str
    assert evidence_id(f2) not in prompt_str
    assert evidence_id(f3) not in prompt_str
    ev_by_id = {item["id"]: item for item in payload["evidence"]}
    assert set(ev_by_id) == {"F1", "F2", "abstract-demo-1"}
    assert all(
        re.fullmatch(r"F\d+", item["id"])
        for item in payload["evidence"]
        if item["id"] != "abstract-demo-1"
    )
    assert ev_by_id["F2"].get("quote_from") == "F1"
    assert payload["units"][0]["allowed_evidence_ids"] == ["F1", "F2", "abstract-demo-1"]

    # 3. Duplicate aliases ("F2", "f2", "F2") resolve cleanly to a single canonical 64-hex id.
    class DupAliasJudge:
        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            data = json.loads(user)
            return SupportDecisions(
                decisions=[
                    SupportDecision(
                        unit_id=u["id"],
                        verdict="supported",
                        evidence_ids=["F2", "f2", "F2"],
                        reason="ok",
                    )
                    for u in data["units"]
                ]
            )

    dup_reviewer = SupportReviewer(DupAliasJudge(), records, 50_000)
    u_beta = SupportUnit("ub", "Beta 在 KAIST 上评测 [1]。", kind="prose", citations=[1])
    dup_decisions = await dup_reviewer.review([u_beta])
    assert dup_decisions[0].verdict == "supported"
    assert dup_decisions[0].evidence_ids == [evidence_id(f2)]

    # 4. Out-of-bounds alias ("F99") is rejected as invalid mapping (never accepted as supported)
    #    and triggers protocol repair; returning "F99" again stays uncertain.
    class OutOfBoundsJudge:
        def __init__(self, *, fix_on_repair: bool) -> None:
            self.fix_on_repair = fix_on_repair
            self.calls = 0

        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            self.calls += 1
            data = json.loads(user)
            chosen = ["F2"] if (self.fix_on_repair and self.calls > 1) else ["F99"]
            return SupportDecisions(
                decisions=[
                    SupportDecision(
                        unit_id=u["id"],
                        verdict="supported",
                        evidence_ids=chosen,
                        reason="attempt",
                    )
                    for u in data["units"]
                ]
            )

    oob_stay = OutOfBoundsJudge(fix_on_repair=False)
    oob_reviewer = SupportReviewer(oob_stay, records, 50_000)
    oob_decisions = await oob_reviewer.review([u_beta])
    assert oob_stay.calls == 2  # initial + 1 protocol repair
    assert oob_decisions[0].verdict == "uncertain"
    assert oob_decisions[0].reason == "核验未提供本节点可用的证据映射"
    assert oob_decisions[0].evidence_ids == []

    oob_fix = OutOfBoundsJudge(fix_on_repair=True)
    oob_fix_reviewer = SupportReviewer(oob_fix, records, 50_000)
    fixed_decisions = await oob_fix_reviewer.review([u_beta])
    assert oob_fix.calls == 2
    assert fixed_decisions[0].verdict == "supported"
    assert fixed_decisions[0].evidence_ids == [evidence_id(f2)]


@pytest.mark.asyncio
async def test_persisted_unit_verdicts_bound_to_reviewer_rules(tmp_path: Path) -> None:
    from deep_research.workbench.support import SupportReviewer, evidence_records
    from deep_research.workbench.writing_progress import (
        SavedDraft,
        WritingState,
        current_writing_progress,
    )

    f1 = verified_finding(
        statement="Alpha 在 CIFAR-10 上达到 94.5%",
        source_url="https://alpha.test/p1",
        evidence_quote="Alpha achieves 94.5% accuracy on CIFAR-10.",
    ).model_copy(update={"entity": "Alpha"})
    results = [ResearchResult(sub_question="对比", findings=[f1])]
    mapping = {"https://alpha.test/p1": 1}
    records = evidence_records(results, mapping)
    unit = SupportUnit("u1", "Alpha 在 CIFAR-10 上达到 94.5% [1]。", kind="prose", citations=[1])

    settings = Settings(llm_api_key="k", artifact_root=str(tmp_path))
    store = ArtifactStore(tmp_path)
    bb = Blackboard(query="测试规则绑定缓存", results=results)
    ctx = RunContext(
        llm=cast(LLM, FakeLLM()),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        artifact_store=store,
        run_id="run-rules-key",
    )
    progress = for_writer(bb, ctx, "research_writer", "sys")
    assert progress is not None
    await progress.save(WritingState(max_revisions=1, drafts=[SavedDraft(body=unit.text)]))

    class CountingJudge:
        def __init__(self, verdict: str = "supported") -> None:
            self.verdict = verdict
            self.calls = 0

        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            self.calls += 1
            data = json.loads(user)
            return SupportDecisions(
                decisions=[
                    SupportDecision(
                        unit_id=u["id"],
                        verdict=self.verdict,
                        evidence_ids=["F1"] if self.verdict == "supported" else [],
                        reason="judged",
                    )
                    for u in data["units"]
                ]
            )

    token = current_writing_progress.set(progress)
    try:
        # 1. Reviewer A runs and persists verdict with its rules_key.
        judge_a = CountingJudge("supported")
        rev_a = SupportReviewer(
            judge_a, records, 50_000, system_rules="核验规则 A", accept_analysis=False
        )
        res_a = await rev_a.review([unit])
        assert res_a[0].verdict == "supported"
        assert judge_a.calls == 1

        saved_map = progress.current_unit_verdicts()
        assert saved_map
        assert any(
            isinstance(v, dict) and v.get("rules_key") == rev_a._rules_key
            for v in saved_map.values()
        )

        # 2. Reviewer B (different system_rules) shares the same WritingProgress:
        #    MUST NOT reuse Reviewer A's verdict.
        judge_b = CountingJudge("unsupported")
        rev_b = SupportReviewer(
            judge_b, records, 50_000, system_rules="核验规则 B", accept_analysis=False
        )
        assert rev_b._rules_key != rev_a._rules_key
        res_b = await rev_b.review([unit])
        assert judge_b.calls == 1
        assert res_b[0].verdict == "unsupported"

        # 3. Reviewer C (different accept_analysis / open_evidence) also MUST NOT reuse A or B.
        judge_c = CountingJudge("supported")
        rev_c = SupportReviewer(
            judge_c, records, 50_000, system_rules="核验规则 A", accept_analysis=True
        )
        assert rev_c._rules_key != rev_a._rules_key
        res_c = await rev_c.review([unit])
        assert judge_c.calls == 1
        assert res_c[0].verdict == "supported"

        # 4. Reviewer A2 (same rules as Reviewer A) DOES reuse Reviewer A's verdict with 0 calls.
        judge_a2 = CountingJudge("unsupported")
        rev_a2 = SupportReviewer(
            judge_a2, records, 50_000, system_rules="核验规则 A", accept_analysis=False
        )
        res_a2 = await rev_a2.review([unit])
        assert judge_a2.calls == 0
        assert res_a2[0].verdict == "supported"
    finally:
        current_writing_progress.reset(token)

    # 5. Legacy persisted entry missing rules_key must NOT be reused.
    legacy_progress = for_writer(bb, ctx, "research_writer", "sys-legacy")
    assert legacy_progress is not None
    await legacy_progress.save(WritingState(max_revisions=1, drafts=[SavedDraft(body=unit.text)]))
    from dataclasses import asdict

    from deep_research.workbench.support import digest as support_digest

    legacy_key = support_digest([asdict(unit), records])
    await legacy_progress.save_unit_verdicts(
        {
            legacy_key: {
                "verdict": "supported",
                "policy_version": SUPPORT_POLICY_VERSION,
                "decision": SupportDecision(
                    unit_id=unit.id,
                    verdict="supported",
                    evidence_ids=[evidence_id(f1)],
                    reason="legacy without rules_key",
                ).model_dump(mode="json"),
            }
        }
    )
    tok2 = current_writing_progress.set(legacy_progress)
    try:
        judge_leg = CountingJudge("unsupported")
        rev_leg = SupportReviewer(judge_leg, records, 50_000, system_rules="核验规则 A")
        res_leg = await rev_leg.review([unit])
        assert judge_leg.calls == 1
        assert res_leg[0].verdict == "unsupported"
    finally:
        current_writing_progress.reset(tok2)




