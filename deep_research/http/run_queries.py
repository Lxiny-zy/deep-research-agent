"""Read-only run and tag queries shared by the root API."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from ..persistence.repository import ResearchRepository, RunSummary, TagCount
from .auth import principal_for, require_api_key

router = APIRouter()


@router.get("/api/runs", dependencies=[Depends(require_api_key)])
async def list_runs(
    request: Request,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0, le=1_000_000),
    status: str | None = Query(None),
    q: str | None = Query(None, max_length=200),
    tag: str | None = Query(None, max_length=64),
) -> list[RunSummary]:
    repo: ResearchRepository = request.app.state.repo
    principal = principal_for(request)
    return await repo.list_runs(
        limit=limit,
        offset=offset,
        status=status,
        q=q,
        tag=tag,
        owner_id=None if principal.can_manage else principal.id,
    )


@router.get("/api/tags", dependencies=[Depends(require_api_key)])
async def list_tags(request: Request) -> list[TagCount]:
    repo: ResearchRepository = request.app.state.repo
    principal = principal_for(request)
    return await repo.list_tags(owner_id=None if principal.can_manage else principal.id)
