"""Runtime resilience regressions: manual-resume budgets, lease-renewal jitter,
guarded status transitions and stage-yield deadlines.

Repository contracts run against both the in-memory and the SQLite repository
(the ``repo``/``clock`` fixtures from ``test_run_recovery_repository``).
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from deep_research import api
from deep_research import execution as execution_module
from deep_research.config import Settings
from deep_research.execution_policy import (
    recovery_checkpoint,
    resource_wait_checkpoint,
    start_window,
)
from deep_research.observability import EventHub, Tracer
from deep_research.orchestrator import create_initial_execution
from deep_research.resume_window import remaining_seconds, renewed_checkpoint
from deep_research.worker import unexplained_claims
from tests.test_run_recovery_repository import _claimed
from tests.test_run_recovery_repository import clock as clock  # noqa: F401
from tests.test_run_recovery_repository import repo as repo  # noqa: F401

# --------------------------------------------------------------------------
# 1. Manual resume resets claim_attempts together with recovery counters.
# --------------------------------------------------------------------------


async def _failed_with_counters(repo, *, recoveries: int, waits: int):
    claimed = await _claimed(repo)
    execution = claimed.execution.model_copy(deep=True)
    scratch = execution.checkpoint["scratch"]
    scratch["_recovery"] = {
        "count": recoveries,
        "no_progress": 2,
        "progress": "stale-fingerprint",
        "reason": "transport_error",
        "not_before": 0,
    }
    scratch["_resource_wait"] = {
        "count": waits,
        "reason": "provider_busy",
        "not_before": 0,
        "streak": 3,
    }
    await repo.save_orchestration(claimed.run_id, execution, lease_owner=claimed.lease_owner)
    assert await repo.set_status(claimed.run_id, "error", lease_owner=claimed.lease_owner)
    await repo.release_lease(claimed.run_id, claimed.lease_owner)
    return claimed


async def test_manual_resume_resets_failure_budgets_but_keeps_usage(repo, clock):
    claimed = await _failed_with_counters(repo, recoveries=5, waits=40)

    assert await repo.requeue_failed_run(claimed.run_id, restart_seconds=60)
    resumed = await repo.claim_next_run("after-resume")

    assert resumed is not None and resumed.run_id == claimed.run_id
    assert resumed.claim_attempts == 1
    scratch = resumed.execution.checkpoint["scratch"]
    assert scratch["_recovery"]["count"] == 0
    assert scratch["_recovery"]["no_progress"] == 0
    assert "progress" not in scratch["_recovery"]
    assert scratch["_resource_wait"]["count"] == 0
    # Cumulative usage survives the explicit retry.
    assert scratch["_runtime_metrics"] == {"total_tokens": 1234, "elapsed": 42.5}
    assert unexplained_claims(resumed) == 1


async def test_manual_resume_after_many_waits_still_detects_crash_loops(repo, clock):
    # Before the fix the stale 40 resource waits hid ~40 crashes from the
    # poison check after claim_attempts was reset.
    claimed = await _failed_with_counters(repo, recoveries=0, waits=40)
    assert await repo.requeue_failed_run(claimed.run_id, restart_seconds=60)
    limit = Settings().max_claim_attempts
    current = None
    for _ in range(limit + 1):
        current = await repo.claim_next_run("crashing-worker")
        assert current is not None
        clock.advance(121)  # Worker crashed: the lease simply expires.
    assert current is not None
    assert unexplained_claims(current) > limit


async def test_manual_resume_after_recovery_limit_grants_fresh_recovery_budget(repo, clock):
    settings = Settings(max_run_recoveries=3)
    claimed = await _failed_with_counters(repo, recoveries=3, waits=0)
    detail = await repo.get_run(claimed.run_id)
    assert (
        recovery_checkpoint(detail.orchestration, settings, reason="transport_error", elapsed=1)[1]
        == "recovery_limit_exceeded"
    )

    assert await repo.requeue_failed_run(claimed.run_id, restart_seconds=60)
    resumed = await repo.claim_next_run("after-resume")
    assert resumed is not None
    updated, reason = recovery_checkpoint(
        resumed.execution, settings, reason="transport_error", elapsed=1
    )
    assert reason == "scheduled" and updated is not None
    assert updated.checkpoint["scratch"]["_recovery"]["count"] == 1


def test_renewed_checkpoint_keeps_counters_unless_budget_reset_requested():
    checkpoint = {
        "scratch": {
            "_recovery": {"count": 2, "no_progress": 1, "progress": "p", "not_before": 9},
            "_resource_wait": {"count": 7, "not_before": 9, "deadline_remaining": 5},
        }
    }
    kept = renewed_checkpoint(checkpoint, 30)["scratch"]
    assert kept["_recovery"]["count"] == 2 and kept["_resource_wait"]["count"] == 7
    assert kept["_recovery"]["not_before"] == 0
    assert "deadline_remaining" not in kept["_resource_wait"]
    reset = renewed_checkpoint(checkpoint, 30, reset_budgets=True)["scratch"]
    assert reset["_recovery"] == {"count": 0, "no_progress": 0, "not_before": 0}
    assert reset["_resource_wait"] == {"count": 0, "not_before": 0}
    # The source checkpoint is never mutated.
    assert checkpoint["scratch"]["_recovery"]["count"] == 2


# --------------------------------------------------------------------------
# 3. set_status guards: no resurrection, no overwrite of terminal/cancel states.
# --------------------------------------------------------------------------


async def test_running_does_not_overwrite_cancelling(repo, clock):
    claimed = await _claimed(repo)
    assert await repo.request_cancel(claimed.run_id) == "cancelling"
    assert not await repo.set_status(claimed.run_id, "running", lease_owner=claimed.lease_owner)
    assert await repo.get_run_status(claimed.run_id) == "cancelling"


@pytest.mark.parametrize("current", ["cancelling", "cancelled", "done", "needs_review", "error"])
async def test_error_does_not_overwrite_terminal_or_cancel_states(repo, clock, current):
    claimed = await _claimed(repo)
    if current == "cancelling":
        assert await repo.request_cancel(claimed.run_id) == "cancelling"
    else:
        assert await repo.set_status(claimed.run_id, current, lease_owner=claimed.lease_owner)
    # A late failure handler must be a silent no-op, never an exception.
    assert not await repo.set_status(claimed.run_id, "error", lease_owner=claimed.lease_owner)
    assert not await repo.set_status(claimed.run_id, "error")
    assert await repo.get_run_status(claimed.run_id) == current


@pytest.mark.parametrize("current", ["error", "done", "cancelled", "needs_review"])
async def test_running_cannot_resurrect_a_finished_run(repo, clock, current):
    run_id = await repo.create_run("Q")
    assert await repo.set_status(run_id, current)
    assert not await repo.set_status(run_id, "running")
    assert await repo.get_run_status(run_id) == current


async def test_allowed_transitions_still_apply(repo, clock):
    run_id = await repo.create_run("Q")
    assert await repo.get_run_status(run_id) == "pending"
    assert await repo.set_status(run_id, "running")
    assert await repo.set_status(run_id, "running")
    assert await repo.set_status(run_id, "error")
    assert await repo.get_run_status(run_id) == "error"
    pending = await repo.create_run("Q2")
    assert await repo.set_status(pending, "error")
    assert await repo.get_run_status(pending) == "error"


# --------------------------------------------------------------------------
# 2. Lease renewal: exceptions are retried; only False / near-expiry aborts.
# --------------------------------------------------------------------------


def _patch_executor(monkeypatch, agent_cls):
    monkeypatch.setattr(execution_module, "DeepResearchAgent", agent_cls)
    monkeypatch.setattr(
        execution_module.RunExecutor,
        "build_search_tool",
        lambda self, settings, **kwargs: asyncio.sleep(0, None),
    )
    monkeypatch.setattr(execution_module, "_LEASE_RENEW_INTERVAL_SECONDS", 0.001)
    monkeypatch.setattr(execution_module, "_LEASE_RENEW_RETRY_SECONDS", 0.001)


async def test_transient_lease_renewal_errors_do_not_cancel_execution(monkeypatch) -> None:
    run_id = "renew-jitter"
    hub = EventHub()
    renewals: list[str] = []
    enough_renewals = asyncio.Event()

    class Repo:
        async def save_orchestration(self, run_id, execution, *, lease_owner=None):  # type: ignore[no-untyped-def]
            return None

        async def renew_lease(self, run_id, owner):  # type: ignore[no-untyped-def]
            if len(renewals) < 3:
                renewals.append("raised")
                raise RuntimeError("database is locked")
            renewals.append("renewed")
            if renewals.count("renewed") >= 2:
                enough_renewals.set()
            return True

        async def release_lease(self, run_id, owner):  # type: ignore[no-untyped-def]
            renewals.append("released")

    class Agent:
        def __init__(self, *args, **kwargs):  # type: ignore[no-untyped-def]
            self.tracer = Tracer()

        async def run(self, query):  # type: ignore[no-untyped-def]
            await asyncio.wait_for(enough_renewals.wait(), timeout=5)

        async def aclose(self) -> None:
            return None

    _patch_executor(monkeypatch, Agent)
    app = SimpleNamespace(state=SimpleNamespace(repo=Repo(), catalog=object(), live={run_id: hub}))

    await api._execute(app, run_id, "Q", Settings(), lease_owner="lease")

    assert renewals[:3] == ["raised"] * 3
    assert "renewed" in renewals and renewals[-1] == "released"
    events = [event async for event in hub.stream()]
    assert not any(event.data.get("reason") == "lease_lost" for event in events)


async def test_lease_renewal_errors_abort_before_the_lease_lapses(monkeypatch) -> None:
    run_id = "renew-outage"
    hub = EventHub()
    attempts: list[int] = []

    class Repo:
        async def save_orchestration(self, run_id, execution, *, lease_owner=None):  # type: ignore[no-untyped-def]
            return None

        async def renew_lease(self, run_id, owner):  # type: ignore[no-untyped-def]
            attempts.append(1)
            raise RuntimeError("connection reset")

        async def release_lease(self, run_id, owner):  # type: ignore[no-untyped-def]
            return None

    class Agent:
        def __init__(self, *args, **kwargs):  # type: ignore[no-untyped-def]
            self.tracer = Tracer()

        async def run(self, query):  # type: ignore[no-untyped-def]
            await asyncio.Event().wait()

        async def aclose(self) -> None:
            return None

    _patch_executor(monkeypatch, Agent)
    monkeypatch.setattr(execution_module, "_LEASE_TTL_SECONDS", 0.2)
    monkeypatch.setattr(execution_module, "_LEASE_EXPIRY_MARGIN_SECONDS", 0.05)
    app = SimpleNamespace(state=SimpleNamespace(repo=Repo(), catalog=object(), live={run_id: hub}))

    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(
            api._execute(app, run_id, "Q", Settings(), lease_owner="lease"), timeout=5
        )

    assert len(attempts) > 1  # retried instead of aborting on the first error
    events = [event async for event in hub.stream()]
    assert any(event.data.get("reason") == "lease_lost" for event in events)
    assert not any(event.type in {"error", "done", "cancelled"} for event in events)


# --------------------------------------------------------------------------
# 4. Stage yield pauses the attempt window instead of charging queue time.
# --------------------------------------------------------------------------


def test_stage_yield_rebuilds_deadline_from_remaining_time(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr("deep_research.execution_policy.time.time", lambda: now[0])
    settings = Settings(max_run_seconds=30, max_task_seconds=10_000)
    execution = create_initial_execution("Q", "quick", settings)
    start_window(execution, 30, 10_000)
    assert execution.checkpoint["scratch"]["_deadline_at"] == 1030

    now[0] = 1010
    queued, reason = resource_wait_checkpoint(
        execution, settings, retry_after=1, elapsed=10, reason="stage_yield"
    )
    assert reason == "scheduled" and queued is not None
    scratch = queued.checkpoint["scratch"]
    assert "_deadline_at" not in scratch
    assert scratch["_resource_wait"]["deadline_remaining"] == 20

    # Ten minutes in the worker queue must not consume the remaining 20 s.
    now[0] = 1610
    start_window(queued, 30, 10_000)
    assert scratch["_deadline_at"] == 1630
    assert "deadline_remaining" not in scratch["_resource_wait"]
    assert remaining_seconds(30, 10, scratch) == 20
    # The rebuilt window keeps ticking; another start (crash replay) cannot reset it.
    now[0] = 1625
    start_window(queued, 30, 10_000)
    assert scratch["_deadline_at"] == 1630


def test_provider_busy_wait_still_grants_a_fresh_window(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr("deep_research.execution_policy.time.time", lambda: now[0])
    settings = Settings(max_run_seconds=30, max_task_seconds=10_000)
    execution = create_initial_execution("Q", "quick", settings)
    start_window(execution, 30, 10_000)
    now[0] = 1025
    queued, _ = resource_wait_checkpoint(execution, settings, retry_after=1, elapsed=25)
    assert queued is not None
    assert "deadline_remaining" not in queued.checkpoint["scratch"]["_resource_wait"]
    now[0] = 2000
    start_window(queued, 30, 10_000)
    assert queued.checkpoint["scratch"]["_deadline_at"] == 2030
