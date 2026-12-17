"""Durable run submission shared by the root API and workbench routers.

Persistence happens before any consumer takes a lease, in both execution
topologies.  Keeping this protocol here lets a workbench route enqueue a
derived run without importing the root routing module.
"""

from __future__ import annotations

from fastapi import FastAPI, HTTPException, Request, Response

from ..orchestration import WorkflowRun
from ..persistence.repository import (
    IdempotencyConflictError,
    ResearchRepository,
    RunQueueFullError,
    RunQuotaExceeded,
)
from .auth import principal_for


def wake_inline_worker(app: FastAPI) -> None:
    """Wake the embedded consumer after a run becomes claimable."""

    consumer = getattr(app.state, "inline_worker", None)
    if consumer is not None:
        consumer.settings = app.state.settings
        consumer.wake()


async def enqueue_run(
    request: Request,
    repo: ResearchRepository,
    *,
    query: str,
    project_id: str | None,
    execution: WorkflowRun,
    idempotency_key: str | None,
    request_hash: str,
    response: Response,
) -> str:
    """Persist an unleased run for either the embedded or external consumer."""

    try:
        run_id, created = await repo.create_run_once(
            query,
            request_hash=request_hash,
            idempotency_key=idempotency_key,
            execution=execution,
            claimable=True,
            owner_id=principal_for(request).id,
            project_id=project_id,
            max_inflight=request.app.state.settings.max_active_runs
            + request.app.state.settings.max_queued_runs,
            max_inflight_per_identity=request.app.state.settings.identity_inflight_limit,
            daily_run_quota=request.app.state.settings.daily_run_quota,
        )
    except RunQuotaExceeded as exc:
        raise HTTPException(429, {"code": "quota_exhausted", "message": str(exc)}) from exc
    except RunQueueFullError as exc:
        raise HTTPException(503, str(exc), headers={"Retry-After": "5"}) from exc
    except IdempotencyConflictError as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "idempotency_conflict",
                "message": "Idempotency-Key 已用于不同的请求",
            },
        ) from exc
    if not created:
        response.headers["Idempotency-Replayed"] = "true"
    return run_id


async def submit_prepared_run(
    request: Request,
    response: Response,
    *,
    query: str,
    project_id: str | None,
    execution: WorkflowRun,
    idempotency_key: str | None,
    request_hash: str,
) -> str:
    """Persist a prepared run and wake the embedded consumer when present."""

    run_id = await enqueue_run(
        request,
        request.app.state.repo,
        query=query,
        project_id=project_id,
        execution=execution,
        idempotency_key=idempotency_key,
        request_hash=request_hash,
        response=response,
    )
    wake_inline_worker(request.app)
    return run_id
