"""Tests for ProviderCoordinator 402 payment_required handling and shielded lease cleanup."""

from __future__ import annotations

import asyncio
import logging
from uuid import uuid4

import httpx
import pytest
from openai import APIStatusError
from sqlalchemy import select

from deep_research.http import user_text
from deep_research.persistence.db import create_all, make_engine, make_sessionmaker
from deep_research.persistence.orm import ProviderLeaseRow, ProviderStateRow
from deep_research.provider_limits import ProviderCoordinator, fingerprint, provider_request
from deep_research.tools.key_health import failure_kind


@pytest.fixture
async def sessions(tmp_path):
    engine = make_engine(f"sqlite+aiosqlite:///{tmp_path / 'provider_limits.sqlite'}")
    await create_all(engine)
    yield make_sessionmaker(engine)
    await engine.dispose()


def _openai_status(status: int) -> APIStatusError:
    req = httpx.Request("POST", "https://provider.example/v1/chat/completions")
    resp = httpx.Response(status, request=req)
    return APIStatusError("insufficient balance", response=resp, body={})


@pytest.mark.asyncio
async def test_payment_required_does_not_set_shared_cooldown(sessions):
    coordinator = ProviderCoordinator(sessions, concurrency=1, wait_seconds=5)
    key = fingerprint("https://provider.example/v1", f"secret-{uuid4()}")

    err_402 = _openai_status(402)
    assert failure_kind(err_402) == "payment_required"
    msg = user_text.provider_error_message(err_402)
    assert msg is not None and "余额不足" in msg

    with pytest.raises(APIStatusError) as exc_info:
        async with coordinator.slot(key):
            raise err_402
    assert exc_info.value.status_code == 402

    async with sessions() as session:
        state = await session.get(ProviderStateRow, key)
        assert state is not None
        assert state.retry_at == 0
        assert state.limited == 0

    # Follow-up task on the same single-key credential does not stall in a 30s cooldown;
    # it immediately enters the slot and receives the provider's terminal 402 response.
    async with coordinator.slot(key):
        pass

    # Process-local fallback path (without SQL coordinator) also must not convert 402
    # into a subsequent ProviderBusyError cooldown.
    local_secret = f"local-{uuid4()}"
    with pytest.raises(APIStatusError):
        async with provider_request("https://provider.example/v1", local_secret):
            raise _openai_status(402)
    async with provider_request("https://provider.example/v1", local_secret):
        pass


@pytest.mark.asyncio
async def test_lease_release_survives_second_native_cancel(sessions, monkeypatch):
    coordinator = ProviderCoordinator(sessions, concurrency=1, wait_seconds=5)
    key = fingerprint("https://provider.example/v1", f"cancel-{uuid4()}")
    in_slot = asyncio.Event()
    release_started = asyncio.Event()
    allow_release = asyncio.Event()
    original_release = coordinator.release

    async def gated_release(lease: str) -> None:
        release_started.set()
        await allow_release.wait()
        await original_release(lease)

    monkeypatch.setattr(coordinator, "release", gated_release)

    async def worker() -> None:
        async with coordinator.slot(key):
            in_slot.set()
            await asyncio.Event().wait()

    task = asyncio.create_task(worker())
    await asyncio.wait_for(in_slot.wait(), 2.0)

    # First native cancellation interrupts the body and enters finally -> release().
    task.cancel()
    await asyncio.wait_for(release_started.wait(), 2.0)

    # Second native cancellation arrives while release() is mid-flight.
    task.cancel()
    await asyncio.sleep(0.02)
    allow_release.set()

    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, 2.0)

    async with sessions() as session:
        leases = list(
            await session.scalars(
                select(ProviderLeaseRow).where(ProviderLeaseRow.fingerprint == key)
            )
        )
    assert leases == []


@pytest.mark.asyncio
async def test_lease_release_failure_logs_warning(sessions, monkeypatch, caplog):
    coordinator = ProviderCoordinator(sessions, concurrency=1, wait_seconds=5)
    key = fingerprint("https://provider.example/v1", f"log-{uuid4()}")

    async def broken_release(_lease: str) -> None:
        raise RuntimeError("database is locked")

    monkeypatch.setattr(coordinator, "release", broken_release)

    with caplog.at_level(logging.WARNING, logger="deep_research.provider_limits"):
        async with coordinator.slot(key):
            pass

    assert "provider lease release failed" in caplog.text
