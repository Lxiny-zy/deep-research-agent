"""Wave 1 · Batch 1A regression suite: orchestration durability, SSE cursor, and config sync."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from cryptography.fernet import Fernet
from httpx import ASGITransport
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from deep_research import api, runtime_config
from deep_research.access import ApiCredential, Principal
from deep_research.agents.base import Blackboard, RunContext
from deep_research.agents.researcher import ATTEMPTED_SCRATCH_KEY, Researcher
from deep_research.artifacts import ArtifactStore
from deep_research.catalog.model_pool import ModelKeyPool
from deep_research.catalog.preflight import preflight_workflow
from deep_research.catalog.repository import CatalogRepository
from deep_research.config import Settings
from deep_research.config_service import ConfigStore
from deep_research.execution import ExecutionContext, RunExecutor
from deep_research.execution_policy import (
    COMMITTED_RESEARCH_PROGRESS_KEY,
    COMMITTED_WRITING_PROGRESS_KEY,
)
from deep_research.llm import LLM
from deep_research.models import (
    ExtractionAudit,
    Finding,
    Report,
    ResearchPlan,
    ResearchResult,
    Source,
    SubQuestion,
)
from deep_research.observability import EventHub, Tracer
from deep_research.orchestrator import DeepResearchAgent, create_initial_execution
from deep_research.persistence.db import create_all
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.persistence.repository import RunDetail
from deep_research.persistence.sql_repository import SqlRepository
from deep_research.reproducibility import RecordingSearchTool
from deep_research.research_progress import ResearchProgress
from deep_research.scheduler import research_dag
from deep_research.security import SecretCipher
from deep_research.workbench.attachments import (
    ORIGINALS_SCRATCH_KEY,
    Attachment,
    AttachmentChunk,
    read_task_original,
    register_reader_upload,
    save_original,
    verify_submitted_originals,
)
from deep_research.workbench.contract import contract_from_scratch
from deep_research.workbench.research_continuation import prepare_continuation
from deep_research.workbench.support import SupportDecisions
from deep_research.workbench.writing_progress import SavedDraft, WritingState, for_writer
from deep_research.worker import Worker
from tests.fakes import FakeLLM, FakeSearch, verified_finding


def _make_ctx(store: ArtifactStore, run_id: str = "run-w1a") -> RunContext:
    return RunContext(
        llm=cast(LLM, FakeLLM()),
        search_tool=RecordingSearchTool(FakeSearch()),
        tracer=Tracer(),
        settings=Settings(max_concurrency=2),
        artifact_store=store,
        run_id=run_id,
    )


@pytest.mark.asyncio
async def test_p0_1_transient_subquestion_failure_not_cached_and_retried_on_resume(
    tmp_path: Path,
) -> None:
    store = ArtifactStore(tmp_path)
    plan = ResearchPlan(
        interpretation="q",
        sub_questions=[SubQuestion(question="transient-q"), SubQuestion(question="ok-q")],
    )
    bb = Blackboard(query="q", plan=plan)
    attempts: list[str] = []

    class FlakyOnceResearcher(Researcher):
        async def run(
            self,
            sub_question: str,
            context_findings: list[Finding] | None = None,
            *,
            require_corroboration: bool | None = None,
            search_queries: list[str] | None = None,
        ) -> ResearchResult | None:
            attempts.append(sub_question)
            if sub_question == "transient-q" and attempts.count("transient-q") == 1:
                return ResearchResult(
                    sub_question=sub_question,
                    extraction_audit=ExtractionAudit(
                        question=sub_question,
                        issues=["retrieval_call_failed:TimeoutError"],
                    ),
                )
            return ResearchResult(
                sub_question=sub_question,
                findings=[verified_finding(statement=f"verified:{sub_question}")],
                extraction_audit=ExtractionAudit(
                    question=sub_question,
                    sources=[Source(url="https://a.com", content="内容A提供了可核验的原文证据")],
                ),
            )

    first_bb = await FlakyOnceResearcher().step(bb.model_copy(deep=True), _make_ctx(store))
    # Transiently failed subquestion must NOT enter attempted_sub_questions or durable progress.
    first_attempted = first_bb.scratch.get(ATTEMPTED_SCRATCH_KEY, {})
    assert "transient-q" not in first_attempted
    assert first_attempted == {"ok-q": 1}
    committed = first_bb.scratch.get(COMMITTED_RESEARCH_PROGRESS_KEY, {})
    assert len(committed) == 1

    # On resume/second pass, ok-q is loaded from ResearchProgress while transient-q runs again.
    resumed_bb = await FlakyOnceResearcher().step(
        Blackboard(query="q", plan=plan),
        _make_ctx(ArtifactStore(tmp_path)),
    )
    assert attempts.count("ok-q") == 1
    assert attempts.count("transient-q") == 2
    assert attempts[-1] == "transient-q"
    assert resumed_bb.scratch.get(ATTEMPTED_SCRATCH_KEY, {}) == {"ok-q": 1, "transient-q": 1}
    assert len(resumed_bb.scratch.get(COMMITTED_RESEARCH_PROGRESS_KEY, {})) == 2


@pytest.mark.asyncio
async def test_p0_1_research_progress_load_ignores_legacy_transient_snapshot(
    tmp_path: Path,
) -> None:
    store = ArtifactStore(tmp_path)
    progress = ResearchProgress(store, {"run_id": "legacy"})
    key = progress.key("q1", None)
    bad = ResearchResult(
        sub_question="q1",
        extraction_audit=ExtractionAudit(question="q1", issues=["extraction_call_failed:Timeout"]),
    )
    assert progress.save(key, bad) is False

    # Simulate an older release having written a failed result with valid digest.
    raw = bad.model_dump(mode="json")
    from deep_research.research_progress import _digest

    store.write_control_json(
        f"research/{key}.json",
        {"key": key, "digest": _digest(raw), "result": raw},
    )
    assert progress.load(key, "q1") is None


@pytest.mark.asyncio
async def test_p0_1_scheduler_defers_transient_transport_error_after_settling_peers() -> None:
    hit = asyncio.Event()
    peer_finished = False

    async def work(question: str, context):  # type: ignore[no-untyped-def]
        nonlocal peer_finished
        if question == "net-blip":
            hit.set()
            raise httpx.ConnectError("temporary gateway reset")
        await hit.wait()
        await asyncio.sleep(0.01)
        peer_finished = True
        return ResearchResult(sub_question=question, findings=[verified_finding()])

    subs = [
        SubQuestion(question="net-blip"),
        SubQuestion(question="peer"),
        SubQuestion(question="child", depends_on=[1]),
    ]
    with pytest.raises(httpx.ConnectError):
        await research_dag(subs, work, Tracer())
    assert peer_finished is True


@pytest.mark.asyncio
async def test_p0_2_fresh_run_sse_sequence_aligns_past_dispatch_event(tmp_path: Path) -> None:
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'w1a_sse.sqlite').as_posix()}")
    await create_all(engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    repo = SqlRepository(sessions)
    settings = Settings(artifact_root=str(tmp_path / "artifacts"))
    live: dict[str, EventHub] = {}

    class StubExecutor(RunExecutor):
        async def build_agent(  # type: ignore[override]
            self, run_settings: Settings, **kwargs: Any
        ) -> tuple[DeepResearchAgent, FakeSearch]:
            search = FakeSearch()
            agent = DeepResearchAgent(
                run_settings, llm=cast(LLM, FakeLLM()), search_tool=search, **kwargs
            )
            return agent, search

    try:
        executor = StubExecutor(ExecutionContext(repo=repo, catalog=None, library=None, live=live))
        execution = create_initial_execution("测试首轮SSE序号", "quick", settings)
        run_id, _ = await repo.create_run_once(
            "测试首轮SSE序号", request_hash="", execution=execution, claimable=True
        )

        observed_live_seqs: list[tuple[int | None, str, str]] = []
        collect_tasks: list[asyncio.Task[None]] = []

        def on_started(claimed: Any, _task: Any) -> None:
            hub = EventHub()
            live[claimed.run_id] = hub

            async def collect() -> None:
                async for ev in hub.stream(after_seq=0):
                    observed_live_seqs.append((ev.seq, ev.stage, ev.type))

            collect_tasks.append(asyncio.create_task(collect()))

        worker = Worker(
            repo,
            executor,
            replace(settings, worker_poll_seconds=0.01),
            name="w1a-sse",
            on_task_started=on_started,
        )
        claimed = await repo.claim_next_run("lease-1", max_active_runs=4)
        assert claimed is not None
        await worker._execute_claimed(claimed)
        await asyncio.gather(*collect_tasks)

        durable = await repo.get_events(run_id, limit=200)
        assert durable[0].seq == 0
        assert (durable[0].data or {}).get("category") == "schedule_dispatch"
        assert durable[1].seq == 1
        assert (durable[1].stage, durable[1].type) == ("ORCHESTRATOR", "start")

        # Live EventHub emitted strictly monotonic IDs matching durable sequence numbers.
        assert observed_live_seqs[0] == (0, "ORCHESTRATOR", "info")
        assert observed_live_seqs[1] == (1, "ORCHESTRATOR", "start")
        assert [seq for seq, _, _ in observed_live_seqs] == [ev.seq for ev in durable]
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_p0_3_preflight_eliminates_false_green_and_exposes_readiness_flags(
    tmp_path: Path,
) -> None:
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'w1a_preflight.sqlite').as_posix()}"
    )
    await create_all(engine)
    catalog = CatalogRepository(async_sessionmaker(engine, expire_on_commit=False))
    try:
        zero_cfg = Settings(
            llm_api_key="",
            tavily_api_key="",
            brave_api_key="",
            search_backends=("tavily",),
            search_profile_ids=(),
        )
        cold = await preflight_workflow(catalog, zero_cfg, "deep")
        assert cold.ok is False
        assert cold.model_ready is False
        assert cold.search_ready is False
        assert any("没有可用 Key" in err for err in cold.errors)

        env_cfg = replace(zero_cfg, llm_api_key="sk-env-llm", tavily_api_key="tvly-env-key")
        warm = await preflight_workflow(catalog, env_cfg, "deep")
        assert warm.ok is True
        assert warm.model_ready is True
        assert warm.search_ready is True
        assert any("将使用环境配置" in warn for warn in warm.warnings)
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_p0_3_brave_api_key_and_multi_instance_worker_config_sync(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CATALOG_ENCRYPTION_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv("RUNTIME_CONFIG_PATH", str(tmp_path / "runtime_config.json"))
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'w1a_config_sync.sqlite').as_posix()}"
    )
    await create_all(engine)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    cipher = SecretCipher.from_env()
    catalog_a = CatalogRepository(sessions, secret_cipher=cipher)
    catalog_a.config_store = ConfigStore(sessions, cipher)
    catalog_b = CatalogRepository(sessions, secret_cipher=cipher)
    catalog_b.config_store = ConfigStore(sessions, cipher)

    admin_token = "admin-secret-token"
    researcher_token = "researcher-secret-token"
    base = Settings(
        api_key=admin_token,
        api_credentials=(ApiCredential(Principal("alice", "researcher"), researcher_token),),
    )

    try:
        # Replica A writes brave_api_key + max_concurrency via PUT /api/config.
        monkeypatch.setattr(api.app.state, "catalog", catalog_a, raising=False)
        monkeypatch.setattr(api.app.state, "settings", base, raising=False)
        monkeypatch.setattr(api.app.state, "repo", InMemoryRepository(), raising=False)
        monkeypatch.setattr(api.app.state, "config_lock", asyncio.Lock(), raising=False)

        async def noop_validate(*_args: Any, **_kwargs: Any) -> None:
            return None

        monkeypatch.setattr(api, "_validate_runtime_provider_url", noop_validate)

        async with httpx.AsyncClient(
            transport=ASGITransport(app=api.app), base_url="http://test"
        ) as client:
            put_res = await client.put(
                "/api/config",
                headers={"X-API-Key": admin_token},
                json={
                    "brave_api_key": "BSA-brave-9876",
                    "search_backends": ["brave"],
                    "max_concurrency": 7,
                },
            )
            assert put_res.status_code == 200, put_res.text
            put_body = put_res.json()
            assert put_body["brave_api_key_set"] is True
            assert put_body["brave_api_key_hint"] == "…9876"
            assert put_body["version"] == 1

            # Researcher role gets brave_api_key_set=True but redacted hint.
            res_view = await client.get(
                "/api/config", headers={"X-API-Key": researcher_token}
            )
            assert res_view.status_code == 200
            assert res_view.json()["brave_api_key_set"] is True
            assert res_view.json()["brave_api_key_hint"] == ""

            # Simulate Replica B with stale in-memory version=0: GET /api/config syncs version=1.
            api.app.state.catalog = catalog_b
            api.app.state.settings = base
            synced_res = await client.get(
                "/api/config", headers={"X-API-Key": admin_token}
            )
            assert synced_res.status_code == 200
            assert synced_res.json()["version"] == 1
            assert synced_res.json()["max_concurrency"] == 7
            assert synced_res.json()["brave_api_key_hint"] == "…9876"

        # Standalone Worker refreshes stale settings on _tick().
        repo = SqlRepository(sessions)
        executor = RunExecutor(
            ExecutionContext(repo=repo, catalog=catalog_b, library=None, live={})
        )
        worker = Worker(repo, executor, replace(base, worker_poll_seconds=0.05), name="w1a-sync")
        assert worker.settings.runtime_config_version == 0
        await worker._tick()
        assert worker.settings.runtime_config_version == 1
        assert worker.settings.max_concurrency == 7
        assert worker.settings.brave_api_key == "BSA-brave-9876"
        assert "brave_api_key" in runtime_config.SECRET_FIELDS
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_p1_1_create_run_passes_resolved_effective_query_to_task_contract(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    repo = InMemoryRepository()
    monkeypatch.setattr(api.app.state, "catalog", None, raising=False)
    monkeypatch.setattr(api.app.state, "repo", repo, raising=False)
    monkeypatch.setattr(api.app.state, "settings", Settings(execution_mode="worker"), raising=False)
    monkeypatch.setattr(api.app.state, "live", {}, raising=False)
    monkeypatch.setattr(api.app.state, "tasks", set(), raising=False)
    monkeypatch.setattr(api.app.state, "run_tasks", {}, raising=False)
    monkeypatch.setattr(api.app.state, "cleanup_tasks", set(), raising=False)

    class CorefLLM(FakeLLM):
        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            if schema.__name__ == "ResolvedQuery":
                return schema(
                    resolved="精读论文 arXiv:2402.01234 的核心方法与消融实验",
                    reason="补全上文第二篇论文 arXiv 标识",
                )
            return await super().parse(system, user, schema, **kwargs)

    @asynccontextmanager
    async def fake_intent_llm(*_args: Any, **_kwargs: Any) -> Any:
        yield CorefLLM()

    monkeypatch.setattr(api, "_intent_llm", fake_intent_llm)

    async with httpx.AsyncClient(
        transport=ASGITransport(app=api.app), base_url="http://test"
    ) as client:
        resp = await client.post(
            "/api/runs",
            json={
                "query": "那第二篇呢？",
                "template": "paperRead",
                "history": [
                    {"query": "第一篇是 2301.00001，第二篇是 arXiv:2402.01234", "answer": "好的"}
                ],
            },
        )
    assert resp.status_code == 202, resp.text
    detail = await repo.get_run(resp.json()["run_id"])
    assert detail is not None and detail.orchestration is not None
    scratch = detail.orchestration.checkpoint["scratch"]
    contract = contract_from_scratch(scratch)
    assert contract is not None
    assert "2402.01234" in contract.original_request
    assert [p.value for p in contract.papers] == ["2402.01234"]
    assert scratch["raw_query"] == "那第二篇呢？"


@pytest.mark.asyncio
async def test_p1_2_base_url_binding_and_incremental_unit_verdicts(tmp_path: Path) -> None:
    s1 = Settings(
        llm_api_key="k1",
        llm_base_url="https://gateway-a.example/v1",
        llm_model="shared-model",
    )
    s2 = replace(s1, llm_base_url="https://gateway-b.example/v1")
    llm_a = LLM(s1, Tracer())
    llm_b = LLM(s2, Tracer())
    pool = ModelKeyPool(
        "prof-pool",
        keys=["k1", "k2"],
        factory=lambda key: LLM(replace(s2, llm_api_key=key), Tracer()),
        base_url="https://pool-gateway.example/v1",
    )
    try:
        assert llm_a.base_url == "https://gateway-a.example/v1"
        assert llm_b.base_url == "https://gateway-b.example/v1"
        assert pool.base_url == "https://pool-gateway.example/v1"

        store = ArtifactStore(tmp_path)
        bb_a = Blackboard(query="综述")
        bb_b = Blackboard(query="综述")
        ctx_a = RunContext(
            llm=llm_a,
            search_tool=FakeSearch(),
            tracer=Tracer(),
            settings=s1,
            artifact_store=store,
            run_id="r1",
        )
        ctx_b = RunContext(
            llm=llm_b,
            search_tool=FakeSearch(),
            tracer=Tracer(),
            settings=s2,
            artifact_store=store,
            run_id="r1",
        )
        wp_a = for_writer(bb_a, ctx_a, "research_writer", "sys")
        wp_b = for_writer(bb_b, ctx_b, "research_writer", "sys")
        assert wp_a is not None and wp_b is not None
        assert wp_a.scope != wp_b.scope

        state = WritingState(max_revisions=2, drafts=[SavedDraft(body="## 结论\n测试段落 [1]。")])
        await wp_a.save(state)
        before_digest = dict(bb_a.scratch[COMMITTED_WRITING_PROGRESS_KEY])

        # Incremental unit verdict save skips uncertain entries and commits valid ones.
        saved = await wp_a.save_unit_verdicts(
            {
                "u1": {"unit_id": "u1", "verdict": "supported", "evidence_ids": ["e1"]},
                "u2": {"unit_id": "u2", "verdict": "uncertain", "reason": "timeout"},
            },
            body="## 结论\n测试段落 [1]。",
        )
        assert saved is True
        after_digest = dict(bb_a.scratch[COMMITTED_WRITING_PROGRESS_KEY])
        assert after_digest != before_digest

        reloaded = for_writer(bb_a, ctx_a, "research_writer", "sys")
        assert reloaded is not None
        await reloaded.load(2)
        verdicts = reloaded.current_unit_verdicts(body="## 结论\n测试段落 [1]。")
        assert list(verdicts) == ["u1"]
        assert verdicts["u1"]["verdict"] == "supported"
    finally:
        await llm_a.aclose()
        await llm_b.aclose()
        await pool.aclose()


@pytest.mark.asyncio
async def test_p1_3_uncontracted_fallback_skips_prose_review_and_settles_needs_review(
    tmp_path: Path,
) -> None:
    support_calls = 0

    class HallucinatingSynthesizerLLM(FakeLLM):
        async def stream(  # type: ignore[override]
            self, system: str, user: str, *, temperature: float = 0.4
        ) -> Any:
            # Emit out-of-range citation [99] to trigger Synthesizer fallback.
            yield "# 报告\n\n## 分析\n未核实结论 [99]。"

        async def parse(self, system: str, user: str, schema: Any, **kwargs: Any) -> Any:
            nonlocal support_calls
            if schema is SupportDecisions:
                support_calls += 1
            return await super().parse(system, user, schema, **kwargs)

    repo = InMemoryRepository()
    settings = Settings(artifact_root=str(tmp_path / "artifacts"), max_rounds=0)
    execution = create_initial_execution("测试非模板回退终态", "quick", settings)
    run_id, _ = await repo.create_run_once(
        "测试非模板回退终态", request_hash="", execution=execution
    )
    agent = DeepResearchAgent(
        settings,
        llm=cast(LLM, HallucinatingSynthesizerLLM()),
        search_tool=FakeSearch(),
        repo=repo,
        run_id=run_id,
        workflow="quick",
        initial_execution=execution,
    )
    report: Report = await agent.run("测试非模板回退终态")
    assert "已验证素材摘要" in report.markdown
    # Extractive fallback must NOT be sent through paid SupportDecisions LLM review.
    assert support_calls == 0

    detail = await repo.get_run(run_id)
    assert detail is not None and detail.orchestration is not None
    assert detail.status == "needs_review"
    saved_completion = detail.orchestration.checkpoint["scratch"].get("_completion")
    assert isinstance(saved_completion, dict)
    assert saved_completion["status"] == "needs_review"
    assert saved_completion["scope"] == "uncontracted_prose_verification"


@pytest.mark.asyncio
async def test_p1_5_research_continuation_preserves_attachment_originals(
    tmp_path: Path,
) -> None:
    settings = Settings(artifact_root=str(tmp_path / "artifacts"))
    pdf_bytes = b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
    att_id = __import__("hashlib").sha256(pdf_bytes).hexdigest()[:24]
    save_original(settings, att_id, pdf_bytes)
    register_reader_upload(settings, "alice", att_id, pdf_bytes)

    attachment = Attachment(
        id=att_id,
        filename="paper.pdf",
        kind="pdf",
        size=len(pdf_bytes),
        char_count=20,
        stored=True,
        chunks=[AttachmentChunk(ordinal=0, locator="p.1", content="Original text", page=1)],
    )
    verified, originals = verify_submitted_originals(settings, "alice", [attachment])

    parent_exec = create_initial_execution("原问题", "research", settings)
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
    from deep_research.workbench.templates import get_template

    tmpl = get_template("autoResearch")
    assert tmpl is not None
    contract = build_contract(tmpl, "原问题")
    parent_exec.checkpoint["scratch"] = {
        CONTRACT_SCRATCH_KEY: contract.model_dump(mode="json"),
        "attachments": [item.model_dump(mode="json") for item in verified],
        ORIGINALS_SCRATCH_KEY: originals,
    }
    parent_detail = RunDetail(
        id="parent-run",
        owner_id="alice",
        query="原问题",
        status="needs_review",
        report=Report(query="原问题", markdown="## 结论\n内容 [1]。", citations=["https://a.com"]),
        results=[
            ResearchResult(
                sub_question="q1",
                extraction_audit=ExtractionAudit(
                    question="q1", issues=["retrieval_call_failed:TimeoutError"]
                ),
            )
        ],
        sources=[],
        orchestration=parent_exec,
        completion={"status": "needs_review", "issues": ["检索未完成"]},
    )

    cont_exec, _ = await prepare_continuation(parent_detail, settings, ["检索未完成"])
    cont_scratch = cont_exec.checkpoint["scratch"]
    assert ORIGINALS_SCRATCH_KEY in cont_scratch
    assert cont_scratch[ORIGINALS_SCRATCH_KEY] == originals
    # Even if continuation run is owned by admin, original uploader's PDF remains readable.
    loaded = read_task_original(settings, cont_scratch, att_id, run_owner="admin")
    assert loaded == pdf_bytes
