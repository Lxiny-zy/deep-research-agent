from __future__ import annotations

import asyncio
import json
import re

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.researcher import Researcher
from deep_research.artifacts import ArtifactStore
from deep_research.config import Settings
from deep_research.llm import ModelOutputTruncated
from deep_research.models import (
    ExtractedFindingList,
    FindingContent,
    ResearchPlan,
    Source,
    SubQuestion,
)
from deep_research.observability import Tracer
from deep_research.provider_limits import ProviderBusyError
from deep_research.research_progress import ResearchProgressError
from deep_research.workbench.intake import _FixedSources
from tests.fakes import FakeLLM
from tests.test_extraction_repair import Semantic


class Extractor(FakeLLM):
    def __init__(self, *, fail_url=None, truncated=False):
        super().__init__()
        self.requests = []
        self.fail_url = fail_url
        self.truncated = truncated

    async def parse(self, system, user, schema, **kwargs):
        if schema is not ExtractedFindingList:
            return await super().parse(system, user, schema, **kwargs)
        urls = re.findall(r"\nURL: (https://[^\n]+)", user)
        self.requests.append(urls)
        if self.fail_url in urls:
            raise ProviderBusyError(12)
        if self.truncated and len(urls) > 1:
            raise ModelOutputTruncated(8192)
        return ExtractedFindingList(
            findings=[
                FindingContent(
                    statement="A measured observation is available.",
                    source_url=url,
                    evidence_quote="A measured observation is available.",
                )
                for url in urls
            ]
        )


def sources(count=3, chars=20000):
    return [
        Source(
            url=f"https://example.org/paper-{index}",
            content="A measured observation is available. " + "material " * (chars // 9),
        )
        for index in range(count)
    ]


def initial():
    return Blackboard(
        query="q",
        plan=ResearchPlan(
            interpretation="q",
            sub_questions=[SubQuestion(question="Compare the observations")],
        ),
    )


def setup(store, llm, papers=None, *, run_id="run-a", semantic=None):
    semantic = semantic or Semantic()
    settings = Settings(
        max_concurrency=1, intent_source_screening=False, quality={"extraction_max_revisions": 0}
    )
    return (
        Researcher(semantic_verifier=semantic),
        RunContext(
            llm=llm,
            search_tool=_FixedSources(papers or sources()),
            tracer=Tracer(),
            settings=settings,
            artifact_store=store,
            run_id=run_id,
        ),
        semantic,
    )


async def test_later_batch_failure_does_not_discard_verified_material(tmp_path):
    from deep_research.workbench.extraction import processing_gaps
    from deep_research.workbench.extraction_progress import checkpointable
    from deep_research.workbench.gates import blocking_processing_failures

    class SecondRejected(Extractor):
        async def parse(self, system, user, schema, **kwargs):
            if schema is ExtractedFindingList and len(self.requests) == 1:
                raise ValueError("batch rejected")
            return await super().parse(system, user, schema, **kwargs)

    researcher, ctx, _ = setup(ArtifactStore(tmp_path), SecondRejected())
    result = (await researcher.step(initial(), ctx)).results[0]
    assert "extraction_call_failed:ValueError" in result.extraction_audit.issues
    assert [b["status"] for b in result.extraction_audit.context_batches] == [
        "checked",
        "error",
        "not_attempted",
    ]
    assert not checkpointable(result) and not blocking_processing_failures([result])
    assert "部分批次抽取失败" in processing_gaps([result])[0]
    without_evidence = result.model_copy(update={"findings": []})
    assert blocking_processing_failures([without_evidence])


async def test_bad_verifier_input_does_not_abandon_other_batches(tmp_path):
    from deep_research.workbench.extraction import processing_gaps

    class FirstRejected(Semantic):
        async def verify_batch(self, findings, llm, **kwargs):
            if not self.calls:
                self.calls.append([])
                raise ValueError("batch rejected")
            return await super().verify_batch(findings, llm, **kwargs)

    researcher, ctx, verifier = setup(
        ArtifactStore(tmp_path), Extractor(), semantic=FirstRejected()
    )
    result = (await researcher.step(initial(), ctx)).results[0]
    assert len(verifier.calls) == 3
    assert [b["status"] for b in result.extraction_audit.context_batches] == [
        "verification_incomplete",
        "checked",
        "checked",
    ]
    assert sum(f.verification.semantic_status == "supported" for f in result.findings) == 2
    assert "未完成语义核验" in processing_gaps([result])[0]


async def test_completed_batch_survives_discarded_subquestion_and_new_context(tmp_path):
    store = ArtifactStore(tmp_path)
    llm = Extractor(fail_url="https://example.org/paper-1")
    researcher, ctx, semantic = setup(store, llm)
    with pytest.raises(ProviderBusyError):
        await researcher.step(initial(), ctx)
    assert llm.requests == [["https://example.org/paper-0"], ["https://example.org/paper-1"]]
    assert len(semantic.calls) == 1

    resumed = Extractor()
    researcher, ctx, semantic = setup(ArtifactStore(tmp_path), resumed)
    result = await researcher.step(initial(), ctx)
    assert resumed.requests == [["https://example.org/paper-1"], ["https://example.org/paper-2"]]
    assert len(semantic.calls) == 2
    assert len(result.results[0].findings) == 3
    assert len(result.results[0].extraction_audit.sources) == 3
    assert any((event.data or {}).get("checked") for event in ctx.tracer.events)
    for path in store.framework_root.glob("extraction-batches/*.json"):
        saved = json.loads(path.read_text(encoding="utf-8"))
        if saved["state"]["checked"]:
            assert saved["state"]["checked"]["extraction_audit"]["sources"] == []


@pytest.mark.parametrize("graph", [False, True])
async def test_saved_batches_count_as_progress_without_committing_failed_step_content(
    tmp_path, graph
):
    from deep_research.execution_policy import (
        COMMITTED_EXTRACTION_PROGRESS_KEY,
        recovery_checkpoint,
    )
    from deep_research.workflow import Workflow, WorkflowEngine

    workflow = Workflow(
        name="batch-progress",
        **(
            {"nodes": [{"id": "read", "step": {"agent": "researcher"}}]}
            if graph
            else {"steps": [{"agent": "researcher"}]}
        ),
    )
    runs = []
    for fail_at in (1, 2):
        researcher, ctx, _ = setup(
            ArtifactStore(tmp_path),
            Extractor(
                fail_url=f"https://example.org/paper-{fail_at}",
            ),
        )
        bb = initial()
        engine = WorkflowEngine(
            ctx, resolver=lambda _, role=researcher: role, recover_transient=True
        )
        with pytest.raises(ProviderBusyError):
            await engine.run(workflow, bb)
        assert bb.results == []
        run = engine.runtime.run
        assert len(run.checkpoint["scratch"][COMMITTED_EXTRACTION_PROGRESS_KEY]) == fail_at
        runs.append(run)
    settings = Settings(max_no_progress_attempts=1)
    first, _ = recovery_checkpoint(runs[0], settings, reason="timeout", elapsed=10)
    assert recovery_checkpoint(first, settings, reason="timeout", elapsed=20)[1] == "no_progress"
    runs[1].checkpoint["scratch"]["_recovery"] = first.checkpoint["scratch"]["_recovery"]
    assert recovery_checkpoint(runs[1], settings, reason="timeout", elapsed=20)[1] == "scheduled"


async def test_raw_extraction_survives_verifier_busy_without_reextracting(tmp_path):
    class BusySemantic(Semantic):
        fail = True

        async def verify_batch(self, findings, llm, **kwargs):
            if self.fail:
                raise ProviderBusyError(12)
            return await super().verify_batch(findings, llm, **kwargs)

    semantic = BusySemantic()
    llm = Extractor()
    researcher, ctx, _ = setup(ArtifactStore(tmp_path), llm, sources(1), semantic=semantic)
    with pytest.raises(ProviderBusyError):
        await researcher.step(initial(), ctx)
    assert len(llm.requests) == 1
    semantic.fail = False
    resumed = Extractor()
    researcher, ctx, _ = setup(ArtifactStore(tmp_path), resumed, sources(1), semantic=semantic)
    result = await researcher.step(initial(), ctx)
    assert resumed.requests == []
    assert len(semantic.calls) == 1 and result.results[0].findings


async def test_truncated_parent_batch_is_not_called_again_after_a_later_failure(tmp_path):
    papers = sources(2, 3000)
    llm = Extractor(fail_url=papers[1].url, truncated=True)
    # Fail only after the parent has been split.
    original = llm.parse

    async def split_first(system, user, schema, **kwargs):
        if schema is ExtractedFindingList and len(re.findall(r"\nURL:", user)) > 1:
            llm.requests.append([paper.url for paper in papers])
            raise ModelOutputTruncated(8192)
        return await original(system, user, schema, **kwargs)

    llm.parse = split_first
    researcher, ctx, _ = setup(ArtifactStore(tmp_path), llm, papers)
    with pytest.raises(ProviderBusyError):
        await researcher.step(initial(), ctx)
    assert llm.requests == [[p.url for p in papers], [papers[0].url], [papers[1].url]]
    resumed = Extractor(truncated=True)
    researcher, ctx, _ = setup(ArtifactStore(tmp_path), resumed, papers)
    result = await researcher.step(initial(), ctx)
    assert resumed.requests == [[papers[1].url]]
    assert len(result.results[0].findings) == 2


@pytest.mark.parametrize("change", ["source", "run", "quality", "model"])
async def test_batch_reuse_does_not_cross_changed_inputs_or_model_policy(tmp_path, change):
    llm = Extractor(fail_url="https://example.org/paper-1")
    researcher, ctx, _ = setup(ArtifactStore(tmp_path), llm)
    with pytest.raises(ProviderBusyError):
        await researcher.step(initial(), ctx)
    papers = sources()
    if change == "source":
        papers[0].content += "changed source version"
    resumed = Extractor()
    researcher, ctx, _ = setup(
        ArtifactStore(tmp_path), resumed, papers, run_id="run-b" if change == "run" else "run-a"
    )
    if change == "quality":
        ctx.settings.quality = {"extraction_max_revisions": 1}
    if change == "model":
        resumed.model = "another-model"
    await researcher.step(initial(), ctx)
    assert resumed.requests[0] == [papers[0].url]


async def test_corrupt_batch_record_stops_before_any_new_model_request(tmp_path):
    store = ArtifactStore(tmp_path)
    llm = Extractor(fail_url="https://example.org/paper-1")
    researcher, ctx, _ = setup(store, llm)
    with pytest.raises(ProviderBusyError):
        await researcher.step(initial(), ctx)
    path = next(store.framework_root.glob("extraction-batches/*.json"))
    saved = json.loads(path.read_text(encoding="utf-8"))
    saved["state"]["raw"]["findings"][0]["statement"] = "tampered"
    path.write_text(json.dumps(saved), encoding="utf-8")
    resumed = Extractor()
    researcher, ctx, _ = setup(ArtifactStore(tmp_path), resumed)
    with pytest.raises(ResearchProgressError, match="校验失败"):
        await researcher.step(initial(), ctx)
    assert resumed.requests == []


async def test_changed_check_code_reuses_raw_but_rechecks_completed_batches(tmp_path, monkeypatch):
    from deep_research.workbench import extraction_progress

    researcher, ctx, _ = setup(
        ArtifactStore(tmp_path), Extractor(fail_url="https://example.org/paper-1")
    )
    with pytest.raises(ProviderBusyError):
        await researcher.step(initial(), ctx)
    monkeypatch.setattr(extraction_progress, "_checked_policy", lambda: "new-check-code")
    resumed = Extractor()
    researcher, ctx, semantic = setup(ArtifactStore(tmp_path), resumed)
    await researcher.step(initial(), ctx)
    assert resumed.requests == [["https://example.org/paper-1"], ["https://example.org/paper-2"]]
    assert len(semantic.calls) == 3


async def test_batch_write_failure_stops_before_verification_and_next_batch(tmp_path, monkeypatch):
    store, llm = ArtifactStore(tmp_path), Extractor()
    researcher, ctx, semantic = setup(store, llm)

    def full(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(store, "write_control_json", full)
    with pytest.raises(ResearchProgressError, match="保存失败"):
        await researcher.step(initial(), ctx)
    assert len(llm.requests) == 1 and semantic.calls == []


@pytest.mark.parametrize("reader", ["attachment", "paper"])
async def test_attachment_and_named_paper_readers_resume_without_reextracting_finished_batches(
    tmp_path, monkeypatch, reader
):
    from deep_research.workbench import attachment_reader, intake
    from deep_research.workbench.attachments import Attachment, AttachmentChunk
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
    from deep_research.workbench.templates import get_template

    papers = sources(3, 3000)
    attachment = Attachment(
        id="fixture-paper",
        filename="paper.txt",
        kind="text",
        size=sum(len(p.content.encode()) for p in papers),
        char_count=sum(len(p.content) for p in papers),
        chunks=[AttachmentChunk(ordinal=i, content=p.content) for i, p in enumerate(papers)],
    )
    if reader == "attachment":
        papers = attachment.sources()
    template = get_template("paperRead")
    assert template is not None
    query = "Read https://arxiv.org/abs/2205.10102" if reader == "paper" else "Read this paper"
    original = Blackboard(
        query=query,
        scratch={
            CONTRACT_SCRATCH_KEY: build_contract(template, query).model_dump(mode="json"),
            **(
                {"attachments": [attachment.model_dump(mode="json")]}
                if reader == "attachment"
                else {}
            ),
        },
    )
    settings = Settings(intent_source_screening=False, quality={"extraction_max_revisions": 0})
    module = attachment_reader if reader == "attachment" else intake
    monkeypatch.setattr(
        module, "Researcher", lambda **kw: Researcher(semantic_verifier=Semantic(), **kw)
    )
    monkeypatch.setattr(
        attachment_reader, "source_batches", lambda sources, *_: [[p] for p in sources]
    )

    async def fetch(paper, ctx):
        return papers

    monkeypatch.setattr(intake, "fetch_paper", fetch)
    role = attachment_reader.AttachmentReader() if reader == "attachment" else intake.PaperIntake()

    def ctx(llm):
        return RunContext(
            llm=llm,
            search_tool=_FixedSources(papers),
            tracer=Tracer(),
            settings=settings,
            artifact_store=ArtifactStore(tmp_path),
            run_id="reader-a",
        )

    failed = Extractor(fail_url=papers[1].url)
    with pytest.raises(ProviderBusyError):
        await role.step(original.model_copy(deep=True), ctx(failed))
    resumed = Extractor()
    result = await role.step(original.model_copy(deep=True), ctx(resumed))
    assert resumed.requests == [[papers[1].url], [papers[2].url]]
    assert len(result.results) == 3


async def test_cancelled_batch_keeps_earlier_results_and_clears_context_scope(tmp_path):
    from deep_research.research_progress import current_extraction_progress

    llm = Extractor()
    original = llm.parse

    async def cancelled(system, user, schema, **kwargs):
        if "https://example.org/paper-1" in user:
            raise asyncio.CancelledError
        return await original(system, user, schema, **kwargs)

    llm.parse = cancelled
    researcher, ctx, _ = setup(ArtifactStore(tmp_path), llm)
    with pytest.raises(asyncio.CancelledError):
        await researcher.step(initial(), ctx)
    assert current_extraction_progress.get() is None
    resumed = Extractor()
    researcher, ctx, _ = setup(ArtifactStore(tmp_path), resumed)
    await researcher.step(initial(), ctx)
    assert resumed.requests == [["https://example.org/paper-1"], ["https://example.org/paper-2"]]
