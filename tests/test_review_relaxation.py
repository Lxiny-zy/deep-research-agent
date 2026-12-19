"""写作与审校环节放宽口径的回归：终稿复核与写作者 / 修订循环同一口径，问题标注后交付。

1. 论文类模板的交叉印证豁免在编排器终稿复核中同样生效（正文不被整篇替换）。
2. 标题里的数字与正文段落走同一套数值判定，无依据时进入修订循环。
3. 终稿复核与修订循环对未引用段落同一口径。
4. 表格挽救 / 省略后按最终正文重算确定性问题，已解决的不再作为待核项交付。
5. 选最好一版时计入核验未完成的段落；终稿复核前重试核验未完成的单元。
6. 不落段落的可修订问题不让整篇句级引文绑定作废。
"""

from __future__ import annotations

import tempfile

import pytest

from deep_research.config import Settings
from deep_research.models import ExtractedFindingList, ResearchResult
from deep_research.report.validation import validate_body
from deep_research.workbench.attachments import (
    ATTACHMENT_URL_PREFIX,
    ATTACHMENTS_SCRATCH_KEY,
    parse_attachment,
)
from deep_research.workbench.revision import Assessment, write_with_revisions
from tests.fakes import FakeLLM, FakeSearch, verified_finding

# ---------------------------------------------------------------- 1. 论文类模板的交叉印证豁免


def _docx() -> bytes:
    import io

    from docx import Document

    document = Document()
    document.add_heading("实验结果", 1)
    document.add_paragraph("在 CAVE 数据集上，重建 PSNR 达到 38.4 dB，优于基线 1.2 dB。")
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


class _PaperLLM(FakeLLM):
    async def parse(self, system, user, schema, *, temperature=0.2, retries=2):  # type: ignore[no-untyped-def]
        if schema is ExtractedFindingList and ATTACHMENT_URL_PREFIX in user:
            start = user.index(ATTACHMENT_URL_PREFIX)
            url = user[start:].split()[0].rstrip("）)]，,")
            return ExtractedFindingList(
                findings=[
                    {
                        "statement": "方法在 CAVE 数据集上达到 38.4 dB PSNR",
                        "source_url": url,
                        "evidence_quote": "重建 PSNR 达到 38.4 dB",
                        "confidence": 0.9,
                    }
                ]
            )
        return await super().parse(system, user, schema, temperature=temperature, retries=retries)


class _NoSearch(FakeSearch):
    async def search(self, query, *, max_results=5):  # type: ignore[no-untyped-def]
        raise AssertionError("paper tasks with uploaded papers must not open-search")


def test_report_corroboration_exempts_paper_templates_like_the_writer():
    from deep_research.agents.base import Blackboard
    from deep_research.workbench.writers import corroboration_for_report

    strict = Settings(require_corroboration=True)
    for key in ("paperRead", "peerReview"):
        bb = Blackboard(query="q", scratch={"workbench": {"template": key}})
        assert corroboration_for_report(bb, strict) is False
    topic = Blackboard(query="q", scratch={"workbench": {"template": "litReview"}})
    assert corroboration_for_report(topic, strict) is True
    # 非工作台工作流沿用原有判定
    plain = Blackboard(query="q")
    assert corroboration_for_report(plain, strict) is True
    assert corroboration_for_report(plain, Settings(require_corroboration=False)) is False


@pytest.mark.asyncio
async def test_paper_read_with_corroboration_enabled_keeps_the_written_body():  # type: ignore[no-untyped-def]
    from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
    from deep_research.persistence.memory_repository import InMemoryRepository
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
    from deep_research.workbench.templates import get_template

    attachment = await parse_attachment(_docx(), "待精读论文.docx")
    settings = Settings(artifact_root=tempfile.mkdtemp(), require_corroboration=True)
    template = get_template("paperRead")
    assert template is not None
    query = "重点看实验部分"
    execution = create_initial_execution(query, template.workflow, settings)
    scratch = execution.checkpoint.setdefault("scratch", {})
    scratch[CONTRACT_SCRATCH_KEY] = build_contract(template, query).model_dump(mode="json")
    scratch[ATTACHMENTS_SCRATCH_KEY] = [attachment.model_dump(mode="json")]
    repo = InMemoryRepository()
    run_id = await repo.create_run(query, execution=execution)
    agent = DeepResearchAgent(
        settings,
        llm=_PaperLLM(),
        search_tool=_NoSearch(),
        workflow=template.workflow,
        repo=repo,
        run_id=run_id,
        initial_execution=execution,
    )
    await agent.run(query)
    detail = await repo.get_run(run_id)
    assert detail is not None and detail.report is not None
    final_scratch = detail.orchestration.checkpoint["scratch"]
    validation = final_scratch.get("_report_validation") or {}
    # 单篇论文的证据不需要第二来源：终稿复核不得以 no_eligible_evidence 替换整篇正文
    assert "no_eligible_evidence" not in validation.get("issues", [])
    assert not validation.get("fallback")
    assert "没有通过证据门禁的可用素材" not in detail.report.markdown
    assert "已验证素材摘要" not in detail.report.markdown


# ---------------------------------------------------------------- 2. 标题里的数字


def _material(quote: str = "方法A将精度提升到 95.2%，比基线高 3 个百分点") -> list[ResearchResult]:
    return [
        ResearchResult(
            sub_question="q",
            findings=[verified_finding(statement="方法A在2021年提出", evidence_quote=quote)],
        )
    ]


_MAP = {"https://a.com": 1}


def test_heading_number_without_evidence_is_an_unsupported_number():
    body = "## 精度提升 40%\n\n方法A将精度提升到 95.2% [1]。"
    check = validate_body(body, _material(), _MAP, fallback=False, allow_uncited=True)
    assert check.issues == ("unsupported_number",)
    code, excerpt, message = check.problems[0]
    # 与正文段落同一种问题代码与说明格式，修订循环按无依据数值处理
    assert code == "unsupported_number" and message == "数字 40 在素材中找不到"
    assert excerpt == "## 精度提升 40%"


@pytest.mark.parametrize(
    "heading", ["## 87.3% 的提升", "# 精度提升 87.3%", "## 3.2 dB 增益", "# 3.2 dB增益"]
)
def test_heading_measurement_is_not_a_section_number(heading):
    body = f"{heading}\n\n方法A将精度提升到 95.2% [1]。"
    check = validate_body(body, _material(), _MAP, fallback=False, allow_uncited=True)
    assert check.issues == ("unsupported_number",)


def test_heading_number_with_evidence_passes():
    body = "## 精度提升到 95.2%\n\n方法A将精度提升到 95.2% [1]。"
    check = validate_body(body, _material(), _MAP, fallback=False, allow_uncited=True)
    assert not check.issues


@pytest.mark.parametrize(
    "heading",
    [
        "## 3. 方法比较",
        "## 3.2 方法比较",
        "### 3.2.1 实验设置",
        "## 第三章 方法比较",
        "## 第3章 方法比较",
        "## 一、研究背景",
        "## （二）方法比较",
        "## 三种方法比较",
        "## 2020 年以来的进展",
        "## 2018—2023 年的研究",
        "## 图 3 所示结构",
        "# 2024 年高光谱成像综述",
    ],
)
def test_ordinary_headings_are_not_blocked(heading: str):
    body = f"{heading}\n\n方法A将精度提升到 95.2% [1]。"
    check = validate_body(body, _material(), _MAP, fallback=False, allow_uncited=True)
    assert not check.issues, heading


def test_heading_numbers_go_into_the_revision_brief():
    from deep_research.workbench.quality import writer_policy
    from deep_research.workbench.revision import assess_draft
    from deep_research.workbench.templates import get_template

    template = get_template("litReview")
    assert template is not None
    body = "## 精度提升 40%\n\n方法A将精度提升到 95.2% [1]。"
    assessment = assess_draft(
        body,
        template=template,
        query="q",
        results=_material(),
        url_to_idx=_MAP,
        policy=writer_policy({}, {}),
        min_citations=1,
    )
    assert any("数字 40 在素材中找不到" in item for item in assessment.hard)
    # 标题不是正文段落单元：交给整篇修订而不是段落局部修订
    assert assessment.local_problems is None


def test_final_check_withdraws_only_the_unsupported_heading():
    from deep_research.models import Report
    from deep_research.report.validation import finalize_report

    body = "## 精度提升 40%\n\n方法A将精度提升到 95.2% [1]。\n\n## 结论\n\n方法A有效 [1]。"
    report = Report(query="q", markdown=body, citations=["https://a.com"])
    final, check = finalize_report(report, _material(), preserve_valid=True, keep_revisable=True)
    assert check.partial
    assert "40%" not in final.markdown
    assert "方法A将精度提升到 95.2% [1]。" in final.markdown


# ---------------------------------------------------------------- 5. 选最好一版计入未核验段落


async def test_unverified_paragraphs_count_when_choosing_the_best_draft():
    drafts = iter(["v1", "v2"])
    unfinished = [f"未完成{n}" for n in range(10)]
    assessments = {
        "v1": Assessment(hard=["问题一", "问题二", "问题三", "问题四", "问题五"]),
        "v2": Assessment(hard=["问题甲", "问题乙", "问题丙", *unfinished], unverified=unfinished),
    }

    async def draft(_revision):
        return next(drafts)

    body, log = await write_with_revisions(draft, assessments.__getitem__, max_revisions=1)
    # 3 个实际问题 + 10 段没有核验结论，不比 5 个已核验问题的草稿更好
    assert body == "v1" and log.chosen == 1


async def test_few_unverified_paragraphs_do_not_outweigh_real_progress():
    drafts = iter(["v1", "v2"])
    assessments = {
        "v1": Assessment(hard=["问题一", "问题二", "问题三", "问题四"]),
        "v2": Assessment(hard=["问题甲", "未完成"], unverified=["未完成"]),
    }

    async def draft(_revision):
        return next(drafts)

    body, log = await write_with_revisions(draft, assessments.__getitem__, max_revisions=1)
    assert body == "v2" and log.chosen == 2


# ---------------------------------------------------------------- 4. 表格省略后重算遗留问题


async def test_dropped_table_issues_are_not_delivered_as_remaining(settings):
    import tests.test_completion_auto_repair as fixture

    original = fixture.BAD
    # 修订用尽仍渲染不了的表格规格：交付前整表省略，原处注明
    fixture.BAD = '```evidence-table\n{"columns": "broken"}\n```'
    try:
        repo, run_id, _, _ = await fixture.run_fixture(settings, max_revisions=0)
    finally:
        fixture.BAD = original
    detail = await repo.get_run(run_id)
    assert detail is not None and detail.report is not None
    assert "evidence-table" not in detail.report.markdown
    revision = detail.orchestration.checkpoint["scratch"]["workbench"]["extras"]["revision"]
    stale = [
        item
        for item in revision["remaining"]
        if item.startswith(("表格规格未能渲染", "表格规格尚未成功渲染"))
    ]
    # 表格已从正文省略：它的「规格未能渲染」不再作为待核项交付
    assert not stale, revision["remaining"]


# ---------------------------------------------------------------- 5b. 终稿复核前重试没跑完的单元


class _FlakyJudge:
    """第一次核验调用失败，之后正常判定；记录每次送审的单元。"""

    def __init__(self) -> None:
        self.calls = 0
        self.units: list[list[str]] = []

    async def parse(self, system, user, schema, **kwargs):  # type: ignore[no-untyped-def]
        import json

        from deep_research.workbench.support import SupportDecisions

        self.calls += 1
        data = json.loads(user)
        self.units.append([unit["id"] for unit in data["units"]])
        if self.calls == 1:
            raise RuntimeError("controlled verifier outage")
        return SupportDecisions(
            decisions=[
                {
                    "unit_id": unit["id"],
                    "verdict": "supported",
                    "evidence_ids": [e["id"] for e in data["evidence"]],
                    "reason": "controlled review fixture",
                }
                for unit in data["units"]
            ]
        )


async def test_final_review_retries_unfinished_units_instead_of_reusing_the_failed_memo():
    from deep_research.workbench.prose_review import ProseReviewer

    results = [
        ResearchResult(
            sub_question="q",
            findings=[verified_finding("A", source_url="https://example.org/a")],
        )
    ]
    judge = _FlakyJudge()
    reviewer = ProseReviewer.research(judge, results, {"https://example.org/a": 1}, 50000)
    text = "CLAIM-A [1]."
    failed = await reviewer.review(text)
    assert failed.get("unverified_issues")
    # 同一正文直接 review 命中带失败结论的整篇备忘，不再调用模型
    assert (await reviewer.review(text)).get("unverified_issues") and judge.calls == 1
    settled = await reviewer.review_settled(text)
    assert judge.calls == 2
    assert not settled.get("unverified_issues") and settled["status"] == "pass"


# ---------------------------------------------------------------- 6. 不落段落的可修订问题


async def test_unit_less_revisable_finding_keeps_sentence_level_binding():
    from deep_research.bibliography import build_bibliography
    from deep_research.workbench.citation_binding import bind_review
    from deep_research.workbench.prose_review import ProseReviewer
    from tests.test_citation_binding import Judge, material

    results = material()
    url = results[0].findings[0].source_url
    text = "CLAIM-A [1]."
    checker = ProseReviewer.research(Judge(), results, {url: 1}, 50000)
    record = await checker.review(text)
    original = checker.check_findings

    def with_peer_finding(markdown, rec, **kwargs):  # type: ignore[no-untyped-def]
        bound, findings = original(markdown, rec, **kwargs)
        # 评审意见不落在某一段（peer_review 的 finding 一律不带段落）
        return bound, [*findings, {"code": "peer_review", "message": "评审意见", "unit": None}]

    checker.check_findings = with_peer_finding  # type: ignore[method-assign]
    failing = {**record, "status": "fail"}
    catalog = build_bibliography(text, [url], results[0].findings)
    assert bind_review(catalog, checker, text, failing)
    assert catalog.binding_status == "bound"
    assert catalog.occurrences[0].scope == "reviewed_unit"


async def test_hard_gate_and_forged_pass_records_still_reject_binding():
    from deep_research.bibliography import build_bibliography
    from deep_research.workbench.citation_binding import bind_review
    from deep_research.workbench.prose_review import ProseReviewer
    from tests.test_citation_binding import Judge, material

    results = material()
    url = results[0].findings[0].source_url
    text = "CLAIM-A [1]."
    checker = ProseReviewer.research(Judge(), results, {url: 1}, 50000)
    record = await checker.review(text)
    original = checker.check_findings
    extra: list[dict] = []

    def patched(markdown, rec, **kwargs):  # type: ignore[no-untyped-def]
        bound, findings = original(markdown, rec, **kwargs)
        return bound, [*findings, *extra]

    checker.check_findings = patched  # type: ignore[method-assign]
    # 硬门代码（不在可修订集合内）不落段落时仍让整篇绑定作废
    extra[:] = [{"code": "statistic_binding", "message": "绑定缺失", "unit": None}]
    catalog = build_bibliography(text, [url], results[0].findings)
    assert not bind_review(catalog, checker, text, {**record, "status": "fail"})
    assert catalog.binding_status == "invalid"
    # 记为 pass 却带问题的记录（伪造的 pass）同样拒绝
    extra[:] = [{"code": "peer_review", "message": "评审意见", "unit": None}]
    catalog = build_bibliography(text, [url], results[0].findings)
    assert not bind_review(catalog, checker, text, {**record, "status": "pass"})
    assert catalog.binding_status == "invalid"
