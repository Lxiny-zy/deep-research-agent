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
    assert "本文正文与附录未披露" in absence_rule(False)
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
    assert _FULLTEXT_WORDING.search("本文正文与附录未披露多次随机种子的标准差 [1]。")
    assert "同一句对比两条素材的事实时" in VERBATIM_RULE


def test_p1_8_role_prompt_parts_calibrates_writer_preview_to_default_policy() -> None:
    for behavior in ("survey_writer", "research_writer", "paper_reader", "peer_reviewer"):
        preview = role_prompt_parts(behavior)
        assert REPORT_ANALYSIS_RULE in preview["effective_system_prompt"]


def test_p0_9_support_policy_v9_stem_whitelist_gloss_and_comparative_analysis() -> None:
    assert SUPPORT_POLICY_VERSION == 9

    # 1. Generic CS/STEM acronyms (Transformer, GPU, VRAM, LLM) do not trigger false missing-anchor
    #    vetoes when the quote uses phrasing without the exact acronym, while numbers stay enforced.
    generic_evidence = [
        {
            "id": "e1",
            "citation": 1,
            "quote": (
                "Self-attention architectures incur quadratic memory growth "
                "on modern accelerators."
            ),
            "statement": "自注意力架构在现代加速器上具有二次方显存开销",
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
        is None
    )
    # Hard number gate remains 100% strict!
    num_issue = alignment_issue(
        "基于 Transformer 的架构在 GPU 上降低了 42% 的 VRAM [1]。",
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
            assert payload["evidence_aliases"]["F1"] == evidence_id(f1)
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
    #    so open-evidence scope statements do not trigger closed-paper FullTextReviewer failures!
    web_finding = verified_finding(
        statement="Mamba 推理吞吐随序列线性扩展",
        source_url="https://web.example/mamba",
        evidence_quote="Mamba scales linearly with sequence length.",
    )

    class WebQaLLM(FakeLLM):
        async def stream(self, *args: Any, **kwargs: Any) -> Any:
            yield (
                "Mamba 推理吞吐随序列长度线性扩展 [1]，"
                "现有检索结果不足以回答其在超长上下文下的能耗表现。"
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
