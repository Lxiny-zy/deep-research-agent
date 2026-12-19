from __future__ import annotations

from datetime import UTC, datetime

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.researcher import Researcher
from deep_research.llm import InputCapacityError
from deep_research.models import ExtractedFindingList, ResearchPlan, SubQuestion
from deep_research.observability import Tracer
from deep_research.orchestrator import create_initial_execution
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.persistence.repository import RunDetail
from deep_research.report.service import ReportService
from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
from deep_research.workbench.extraction import processing_failures
from deep_research.workbench.publish import build_bundle
from deep_research.workbench.templates import AUTO_RESEARCH
from deep_research.workbench.writers import ResearchWriter
from tests.fakes import FakeLLM, FakeSearch


async def test_partial_search_and_empty_queries_describe_gaps_without_blocking(settings):
    from deep_research.tools.composite import MultiBackendSearch
    from deep_research.workbench.extraction import processing_gaps
    from deep_research.workbench.extraction_progress import checkpointable
    from deep_research.workbench.gates import blocking_processing_failures
    from deep_research.workbench.writers import _coverage_note

    class Search(FakeSearch):
        async def search(self, query, **kwargs):
            if query == "timeout":
                raise TimeoutError("provider-private-message")
            if query == "empty":
                return []
            return await super().search(query, **kwargs)

    researcher = Researcher(FakeLLM(), Search(), Tracer(), settings)
    partial = await researcher.run("单式失败", search_queries=["ok", "timeout"])
    empty = await researcher.run("无结果", search_queries=["empty"])
    combined = MultiBackendSearch([Search(), FakeSearch()])
    backend = await Researcher(FakeLLM(), combined, Tracer(), settings).run(
        "后端失败", search_queries=["timeout"]
    )
    for result in (partial, backend):
        assert result.findings and not checkpointable(result)
        assert "retrieval_partial" in result.extraction_audit.issues
        assert "provider-private-message" not in result.model_dump_json()
    assert not empty.findings and empty.extraction_audit.issues == ["retrieval_empty"]
    results = [partial, backend, empty]
    gaps = processing_gaps(results)
    assert len(gaps) == 3 and all(gap in _coverage_note(results) for gap in gaps)
    assert not blocking_processing_failures(results)


async def test_attachment_failure_keeps_source_and_batch_in_audit(settings, monkeypatch):
    from deep_research.workbench.attachment_reader import AttachmentReader
    from deep_research.workbench.attachments import parse_attachment

    async def broken(*args, **kwargs):
        raise ValueError("provider-private-message")

    monkeypatch.setattr(Researcher, "run", broken)
    attachment = await parse_attachment(b"A source for testing the reader.", "chapter.txt")
    bb = Blackboard(query="附件分析", scratch={"attachments": [attachment.model_dump(mode="json")]})
    ctx = RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    await AttachmentReader().step(bb, ctx)
    assert "chapter.txt" in processing_failures(bb.results)[0]
    assert bb.results[0].extraction_audit.sources
    assert "provider-private-message" not in bb.model_dump_json() + str(ctx.tracer.events)


async def test_all_failed_search_queries_are_retained_as_failure_not_absent_evidence(settings):
    class FailedSearch(FakeSearch):
        async def search(self, query, **kwargs):
            raise TimeoutError("provider-private-message")

    result = await Researcher(FakeLLM(), FailedSearch(), Tracer(), settings).run(
        "完整研究问题", search_queries=["first", "second"]
    )
    assert result is not None and result.extraction_audit is not None
    assert result.extraction_audit.issues == ["retrieval_call_failed:TimeoutError"]
    assert "检索调用未完成" in processing_failures([result])[0]
    assert "provider-private-message" not in result.model_dump_json()


async def test_failed_extraction_keeps_sources_and_blocks_official_delivery(settings):
    class Failed(FakeLLM):
        async def parse(self, system, user, schema, **kwargs):
            if schema is ExtractedFindingList:
                raise InputCapacityError("provider-private-message")
            return await super().parse(system, user, schema, **kwargs)

        async def stream(self, *args, **kwargs):
            raise AssertionError("An incomplete input must not be rewritten into a report")
            yield ""  # pragma: no cover

    tracer, llm = Tracer(), Failed()
    ctx = RunContext(llm=llm, search_tool=FakeSearch(), tracer=tracer, settings=settings)
    bb = Blackboard(
        query="研究原始问题",
        plan=ResearchPlan(
            interpretation="范围", sub_questions=[SubQuestion(question="未处理完的关键方法")]
        ),
        scratch={
            CONTRACT_SCRATCH_KEY: build_contract(
                AUTO_RESEARCH, "研究原始问题", strategy="quick"
            ).model_dump()
        },
    )
    await Researcher().step(bb, ctx)
    assert len(bb.results) == 1
    audit = bb.results[0].extraction_audit
    assert audit and audit.sources and not audit.candidates
    assert audit.issues == ["extraction_call_failed:InputCapacityError"]
    assert "provider-private-message" not in bb.model_dump_json() + str(tracer.events)
    await ResearchWriter().step(bb, ctx)
    assert "材料处理未完成" in bb.report.markdown and llm.stream_calls == 0
    execution = create_initial_execution(bb.query, "research_quick", settings)
    execution.checkpoint.update(bb.model_dump(mode="json"))
    detail = RunDetail(
        id="failed-input",
        query=bb.query,
        status="done",
        created_at=datetime.now(UTC),
        orchestration=execution,
        results=bb.results,
        report=bb.report,
    )
    bundle = build_bundle(detail)
    assert bundle.status == "fail" and {f.format for f in bundle.files} == {"md"}
    assert next(g for g in bundle.gates if g.name == "source_processing").status == "fail"

    class Store:
        async def get_run(self, run_id):
            return detail

        async def get_events(self, run_id, **kwargs):
            return []

    document = await ReportService(Store()).document(detail.id)
    assert document.final_validation.scope == "source_processing"
    assert document.final_validation.support_status == "fail"
    repo = InMemoryRepository()
    run_id = await repo.create_run(bb.query)
    await repo.save_result(run_id, bb.results[0])
    retained = await repo.get_run(run_id)
    assert retained.results[0].extraction_audit.sources == audit.sources


async def test_minority_extraction_failure_is_annotated_not_blocking(settings):
    """F32：三个子问题中一个抽取失败，其余素材照常写作交付，缺口作为标注列出。"""
    from deep_research.workbench.gates import blocking_processing_failures, source_processing_gate

    class Failed(FakeLLM):
        async def parse(self, system, user, schema, **kwargs):
            if schema is ExtractedFindingList:
                raise InputCapacityError("provider-private-message")
            return await super().parse(system, user, schema, **kwargs)

    tracer = Tracer()
    good = Researcher(FakeLLM(), FakeSearch(), tracer, settings)
    bad = Researcher(Failed(), FakeSearch(), tracer, settings)
    results = [
        await good.run("可用子问题一", search_queries=["a"]),
        await good.run("可用子问题二", search_queries=["b"]),
        await bad.run("失败子问题", search_queries=["c"]),
    ]
    assert all(result is not None for result in results)
    assert any(result.findings for result in results[:2])
    assert processing_failures(results)
    assert blocking_processing_failures(results) == []
    gate = source_processing_gate(results)
    assert gate is not None and gate.status == "warn" and gate.metrics["partial"]
    assert "其余 2 个子问题" in gate.issues[0]
    assert source_processing_gate(results[2:]).status == "fail"
    second_failure = await bad.run("失败子问题二", search_queries=["d"])
    majority = [results[0], results[2], second_failure]
    assert blocking_processing_failures(majority, strict=True)
    assert not blocking_processing_failures(majority)
    assert "仅部分覆盖" in source_processing_gate(majority).metrics["scope_notice"]


async def test_limited_delivery_keeps_verified_body_and_discloses_missing_scope(
    settings, cooperative_render
):
    from deep_research.models import ExtractionAudit, ResearchResult
    from deep_research.report.markdown import render_markdown
    from tests.test_completion_auto_repair import GOOD, run_fixture

    failed = [
        ResearchResult(
            sub_question=q,
            extraction_audit=ExtractionAudit(
                question=q, issues=["retrieval_call_failed:TimeoutError"]
            ),
        )
        for q in ("长期观察", "其他样本")
    ]
    repo, run_id, model, _ = await run_fixture(
        settings,
        broken=False,
        formats=["md", "html"],
        extra_results=failed,
        max_revisions=1,
    )
    detail = await repo.get_run(run_id)
    assert detail.status == "done" and model.stream_calls == 1
    scratch = detail.orchestration.checkpoint["scratch"]
    assert "_completion_repair" not in scratch
    assert GOOD in detail.report.markdown and "仅部分覆盖" not in detail.report.markdown
    completion = detail.completion or scratch["_completion"]
    assert any(item["gate"] == "source_processing" for item in completion["flagged"])
    files = {
        file.format: file.data.decode()
        for file in build_bundle(detail).files
        if file.format in {"md", "html"}
    }
    for fmt in ("md", "html"):
        assert "仅部分覆盖" in files[fmt]
        assert all(item.sub_question in files[fmt] for item in failed)
    document = await ReportService(repo).document(run_id)
    assert "仅部分覆盖" in render_markdown(document)
