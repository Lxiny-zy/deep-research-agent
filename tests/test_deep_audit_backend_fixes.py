"""Regression tests for deep audit Batch 1 & Batch 2 backend fixes."""

from __future__ import annotations

import io
import zipfile
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from openai import APIStatusError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from deep_research import api
from deep_research.access import ApiCredential, Principal
from deep_research.agents.base import RunContext
from deep_research.catalog.dto import AgentCardView
from deep_research.catalog.model_pool import ModelKeyPool
from deep_research.catalog.repository import CatalogRepository
from deep_research.catalog.runtime import terminal_roles_for_cards
from deep_research.config import Settings
from deep_research.http.user_text import clean_question, clean_user_text
from deep_research.library.ingestion import SourceImportError, prepare_source
from deep_research.library.office import OfficeParseError, validate_ooxml_zip
from deep_research.library.search import _chunk_url
from deep_research.observability import Tracer
from deep_research.persistence.db import create_all
from deep_research.persistence.memory_repository import InMemoryRepository
from deep_research.provider_limits import ProviderBusyError, current_fail_fast_on_limit
from deep_research.report.charts import render_chart_svg
from deep_research.report.document import (
    ChartBlock,
    ReferenceEntry,
    ReportDocument,
    TableBlock,
    TableCell,
    TableColumn,
    TableRow,
)
from deep_research.report.latex import _inline, _table, _url, render_latex
from deep_research.report.xlsx import render_xlsx
from deep_research.security import SecretCipher
from deep_research.tools.arxiv_search import ArxivFeedError, _parse_feed
from deep_research.tools.key_health import KeyHealth, retry_delay
from deep_research.workbench.reader_translation import ReaderTermRequest
from deep_research.workbench.workspace import _trim_utf8_prefix


def _status_err(status: int, retry_after: str | None = None) -> APIStatusError:
    headers = {"retry-after": retry_after} if retry_after is not None else {}
    req = httpx.Request("POST", "https://model.example/v1/chat/completions")
    resp = httpx.Response(status, request=req, headers=headers)
    return APIStatusError("rejected", response=resp, body={})


class _PoolFakeLLM:
    def __init__(self, key: str, result: object, *, base_url: str = "https://a.example") -> None:
        self.settings = SimpleNamespace(llm_api_key=key, llm_base_url=base_url)
        self.tracer = Tracer()
        self.seen_roles: list[str | None] = []
        self.seen_fail_fast: list[bool] = []
        self._call_role: str | None = None
        self._result = result

    def for_role(self, role: str) -> _PoolFakeLLM:
        clone = _PoolFakeLLM(
            self.settings.llm_api_key,
            self._result,
            base_url=self.settings.llm_base_url,
        )
        clone.tracer = self.tracer
        clone._call_role = role
        clone.seen_roles = self.seen_roles
        clone.seen_fail_fast = self.seen_fail_fast
        return clone

    async def complete_no_replay(self, system: str, user: str, *, temperature: float = 0.0) -> str:
        self.seen_roles.append(self._call_role)
        self.seen_fail_fast.append(current_fail_fast_on_limit.get())
        if isinstance(self._result, BaseException):
            raise self._result
        return str(self._result)

    async def aclose(self) -> None:
        return None


@pytest.mark.asyncio
async def test_model_key_pool_all_invalid_or_payment_required_does_not_raise_provider_busy():
    first = _PoolFakeLLM("k1", _status_err(401))
    second = _PoolFakeLLM("k2", _status_err(402))
    pool = ModelKeyPool(f"p-{uuid4()}", [first, second])

    with pytest.raises(APIStatusError) as exc:
        await pool.complete_no_replay("s", "u")
    assert exc.value.status_code == 402
    assert first.seen_fail_fast == [True]
    assert second.seen_fail_fast == [False]

    # Subsequent call while both keys remain cached invalid/payment_required raises RuntimeError,
    # NOT ProviderBusyError (prevents 48h _resource_wait stalls and bogus HTTP 429).
    with pytest.raises(RuntimeError):
        await pool.complete_no_replay("s", "u")


@pytest.mark.asyncio
async def test_model_key_pool_fails_over_on_provider_busy_and_isolates_base_url():
    first = _PoolFakeLLM("k1", ProviderBusyError(30.0), base_url="https://bad.example/v1")
    second = _PoolFakeLLM("k2", "ok", base_url="https://bad.example/v1")
    pid = f"p-{uuid4()}"
    pool = ModelKeyPool(pid, [first, second])
    assert await pool.complete_no_replay("s", "u") == "ok"

    # Fixing base_url must not inherit the old cooldown for k1.
    fixed_first = _PoolFakeLLM("k1", "recovered", base_url="https://good.example/v1")
    pool_fixed = ModelKeyPool(pid, [fixed_first])
    assert await pool_fixed.complete_no_replay("s", "u") == "recovered"


@pytest.mark.asyncio
async def test_run_context_llm_for_propagates_role_and_tracer_to_model_key_pool():
    first = _PoolFakeLLM("k1", "hello")
    second = _PoolFakeLLM("k2", "world")
    pool = ModelKeyPool(f"p-{uuid4()}", [first, second])
    run_tracer = Tracer()
    ctx = RunContext(
        settings=Settings(),
        llm=pool,  # type: ignore[arg-type]
        search_tool=AsyncMock(),  # type: ignore[arg-type]
        tracer=run_tracer,
    )
    bound = ctx.llm_for("researcher")
    assert ctx.tracer.budget is not None
    assert bound.tracer is run_tracer
    assert await bound.complete_no_replay("s", "u") == "hello"
    assert first.seen_roles == ["researcher"]
    # Underlying cached client must not be mutated with run_tracer.
    assert first.tracer is not run_tracer


@pytest.mark.asyncio
async def test_catalog_repository_update_profile_key_precedence_and_no_reencrypt_on_startup():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    await create_all(engine)
    cipher = SecretCipher(Fernet(Fernet.generate_key()))
    repo = CatalogRepository(
        async_sessionmaker(engine, expire_on_commit=False), secret_cipher=cipher
    )
    try:
        created = await repo.create_profile(
            name="multi",
            base_url="https://api.example/v1",
            api_key="",
            api_keys=["sk-alpha-1111", "sk-beta-2222"],
            model="demo",
            temperature=0.2,
            is_default=False,
        )
        # Already encrypted rows must not be rewritten on startup.
        assert await repo.encrypt_legacy_secrets() == 0

        # Order-independent precedence: api_key="sk-new" with api_keys=[] keeps ["sk-new"].
        await repo.update_profile(created.id, {"api_key": "sk-new-3333", "api_keys": []})
        full = await repo.get_profile_full(created.id)
        assert full is not None
        assert full.api_key_pool == ["sk-new-3333"]

        # Whitespace-only api_key is a no-op (does not overwrite stored key).
        await repo.update_profile(created.id, {"api_key": "   "})
        full2 = await repo.get_profile_full(created.id)
        assert full2 is not None
        assert full2.api_key_pool == ["sk-new-3333"]

        # Explicit api_keys=[] without api_key clears keys.
        await repo.update_profile(created.id, {"api_keys": []})
        full3 = await repo.get_profile_full(created.id)
        assert full3 is not None
        assert full3.api_key_pool == []
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_update_primary_key_only_preserves_backup_keys():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    await create_all(engine)
    cipher = SecretCipher(Fernet(Fernet.generate_key()))
    repo = CatalogRepository(
        async_sessionmaker(engine, expire_on_commit=False), secret_cipher=cipher
    )
    try:
        created = await repo.create_profile(
            name="legacy-patch-multi",
            base_url="https://api.example/v1",
            api_key="",
            api_keys=["sk-alpha-1111", "sk-beta-2222", "sk-gamma-3333"],
            model="demo",
            temperature=0.2,
            is_default=False,
        )

        # Updating only primary api_key (without api_keys) must preserve backup keys.
        updated = await repo.update_profile(created.id, {"api_key": "sk-new-4444"})
        assert updated is not None
        assert updated.api_key_count == 3
        full = await repo.get_profile_full(created.id)
        assert full is not None
        assert full.api_key_pool == ["sk-new-4444", "sk-beta-2222", "sk-gamma-3333"]

        # Promoting an existing backup key to primary deduplicates it out of backups.
        await repo.update_profile(created.id, {"api_key": "sk-beta-2222"})
        full2 = await repo.get_profile_full(created.id)
        assert full2 is not None
        assert full2.api_key_pool == ["sk-beta-2222", "sk-gamma-3333"]
    finally:
        await engine.dispose()


def test_terminal_roles_for_cards_keeps_reader_translation_non_terminal():
    cards = [
        AgentCardView(
            id="c1",
            name="reader_translation",
            display_name="论文翻译",
            description="",
            icon="book",
            behavior="paper_reader",
            system_prompt="",
            prompt_mode="append",
            model_profile_id=None,
            search_profile_ids=None,
            enabled=True,
        )
    ]
    assert "reader_translation" not in terminal_roles_for_cards(cards)


@pytest.mark.asyncio
async def test_xss_origin_url_rejected_and_chunk_url_falls_back():
    with pytest.raises(SourceImportError):
        await prepare_source(
            kind="text",
            title="note",
            text="valid study content",
            origin_url="javascript:alert(1)",
        )
    assert _chunk_url("javascript:alert(1)", "src-1", 0) == (
        "https://workspace.invalid/sources/src-1?chunk=1"
    )
    prepared = await prepare_source(
        kind="text",
        title="note",
        text="%PDF-1.7 this is plain text discussing PDF header syntax",
    )
    assert prepared.mime_type == "text/plain"


def test_ooxml_zip_bomb_rejected():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("word/document.xml", b"A" * (33 * 1024 * 1024))
    with pytest.raises(OfficeParseError):
        validate_ooxml_zip(buf.getvalue())


def test_lone_surrogates_stripped_and_utf8_preview_never_splits_chars():
    assert clean_user_text("\ud800hello\x00world\ufffe") == "helloworld"
    assert clean_question("\ud800研究问题") == "研究问题"
    data = "深度研究智能体".encode()  # 21 bytes (7 * 3)
    sliced = _trim_utf8_prefix(data, 10)
    assert sliced.decode("utf-8") == "深度研"


def test_reader_term_request_rejects_blank_input():
    with pytest.raises(ValueError):
        ReaderTermRequest(term="   ", context="valid sentence")
    with pytest.raises(ValueError):
        ReaderTermRequest(term="term", context="\t\n")


def test_xlsx_latex_and_chart_export_boundaries():
    table = TableBlock(
        id="t1",
        title=("A" * 30) + "'suffix\x0b",
        columns=[TableColumn(key="m", label="PSNR", numeric=True)],
        rows=[
            TableRow(
                label="[Baseline]\x0b",
                cells={"m": TableCell(value="35.1", numeric=35.1)},
            )
        ],
    )
    doc = ReportDocument(
        run_id="r1",
        query="q",
        title="Test",
        markdown="Bad math $50%$ and **a `b** c` text.",
        blocks=[table],
        references=[],
    )
    raw_xlsx = render_xlsx(doc)
    assert raw_xlsx.startswith(b"PK")

    tex = render_latex(doc)
    assert r"\url{" not in tex or "%7D" not in tex  # renders without MathRenderError crash
    assert _url("https://a.example/{x}\\y#z") == r"https://a.example/%7Bx%7D%5Cy\#z"
    inline = _inline("**a `b** c`")
    assert inline.count("{") == inline.count("}")
    tbl = _table(table)
    assert "{[}Baseline" in tbl

    chart = ChartBlock(
        id="c1", source_table="t1", form="bar", title="Title\x0bBad", metric_keys=["m"]
    )
    svg = render_chart_svg(chart, table)
    assert "\x0b" not in svg


def test_latex_url_preserves_percent_encoding_and_fragment():
    encoded = _url("https://a/b%2Fc#S2")
    assert encoded == r"https://a/b\%2Fc\#S2"
    assert "%25" not in encoded
    assert "%23" not in encoded

    springer = _url("https://link.springer.com/content/pdf/10.1007%2Fs11263-020-01234-5.pdf")
    assert springer == r"https://link.springer.com/content/pdf/10.1007\%2Fs11263-020-01234-5.pdf"
    assert _url("https://ex.org/a b#frag") == r"https://ex.org/a%20b\#frag"

    doc = ReportDocument(
        run_id="r-url",
        query="q",
        title="URL Test",
        markdown="See reference [1].",
        references=[
            ReferenceEntry(
                index=1,
                url="https://a/b%2Fc#S2",
                reference="Author (2024). Example.",
            )
        ],
    )
    tex = render_latex(doc)
    assert r"\url{https://a/b\%2Fc\#S2}" in tex
    assert "%252F" not in tex
    assert "%23S2" not in tex


def test_retry_after_header_is_clamped_and_arxiv_rejects_utf16_doctype():
    req = httpx.Request("GET", "https://api.example/")
    huge = httpx.HTTPStatusError(
        "429",
        request=req,
        response=httpx.Response(429, request=req, headers={"retry-after": "999999999"}),
    )
    assert retry_delay(huge, "limited") == 86400.0
    health = KeyHealth()
    assert health.fail(huge, "limited") == 86400.0

    utf16_doctype = '<?xml version="1.0" encoding="utf-16"?><!DOCTYPE a><feed/>'.encode("utf-16")
    with pytest.raises(ArxivFeedError):
        _parse_feed(utf16_doctype)


@pytest.mark.asyncio
async def test_auth_boundaries_datasets_merge_catalog_reads_and_manual_resume(monkeypatch):
    repo = InMemoryRepository()
    admin = "admin-secret-1"
    admin2 = "admin-secret-2"
    alice = "alice-secret"
    reader = "reader-secret"
    settings = Settings(
        api_key=admin,
        api_credentials=(
            ApiCredential(Principal("admin2", "admin"), admin2),
            ApiCredential(Principal("alice", "researcher"), alice),
            ApiCredential(Principal("viewer", "reader"), reader),
        ),
        execution_mode="worker",
    )
    for name, value in {
        "settings": settings,
        "repo": repo,
        "catalog": None,
        "live": {},
        "tasks": set(),
        "run_tasks": {},
        "cancellation_requested": set(),
    }.items():
        monkeypatch.setattr(api.app.state, name, value, raising=False)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=api.app), base_url="http://test"
    ) as client:
        # Non-admin blocked from reading catalog endpoints
        for key in (alice, reader):
            for path in ("/api/models", "/api/search-keys", "/api/search-profiles", "/api/agents"):
                res = await client.get(path, headers={"Authorization": f"Bearer {key}"})
                assert res.status_code == 403, (key, path, res.status_code)

        # Researcher allowed to call /api/datasets/merge (validation 422, not 403)
        merge_res = await client.post(
            "/api/datasets/merge",
            headers={"Authorization": f"Bearer {alice}"},
            json={"tables": []},
        )
        assert merge_res.status_code == 422

        # GET /api/research whitespace returns 422 (not 500)
        bad_q = await client.get(
            "/api/research?q=%20%20%20",
            headers={"Authorization": f"Bearer {alice}"},
        )
        assert bad_q.status_code == 422

        # Unbounded offset / after_seq rejected with 422; SPA null byte returns 404
        assert (
            await client.get(
                "/api/runs?offset=9999999999999999999",
                headers={"Authorization": f"Bearer {alice}"},
            )
        ).status_code == 422
        assert (await client.get("/%00")).status_code == 404

        # Distinct admins do not collide on Idempotency-Key
        r1 = await client.post(
            "/api/runs",
            headers={"Authorization": f"Bearer {admin}", "Idempotency-Key": "same-key"},
            json={"query": "first admin research topic", "clarified": True},
        )
        r2 = await client.post(
            "/api/runs",
            headers={"Authorization": f"Bearer {admin2}", "Idempotency-Key": "same-key"},
            json={"query": "second admin research topic", "clarified": True},
        )
        assert r1.status_code == 202 and r2.status_code == 202
        assert r1.json()["run_id"] != r2.json()["run_id"]

    # Manual resume resets claim_attempts so previously poisoned run can be claimed again
    from deep_research.orchestrator import create_initial_execution

    run_id = await repo.create_run(
        "resume test", execution=create_initial_execution("resume test", "quick", settings)
    )
    repo._runs[run_id].claim_attempts = 5
    await repo.set_status(run_id, "error")
    assert await repo.requeue_failed_run(run_id, restart_seconds=60) is True
    assert repo._runs[run_id].claim_attempts == 0
