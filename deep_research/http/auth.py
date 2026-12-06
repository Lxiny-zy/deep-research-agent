"""Authorization at the HTTP boundary, including every run download and SSE route."""

from __future__ import annotations

from typing import Any

from fastapi import Header, HTTPException, Request

from ..access import Principal, authenticate
from ..config import Settings
from ..config_service import sync_effective_settings


async def sync_app_settings(app: Any) -> Settings:
    """Refresh in-memory Settings when another replica committed a newer ConfigStore version."""
    current: Settings = app.state.settings
    catalog = getattr(app.state, "catalog", None)
    if catalog is None:
        return current
    synced = await sync_effective_settings(current, catalog)
    latest_current: Settings = app.state.settings
    if (
        synced is not current
        and synced.runtime_config_version > latest_current.runtime_config_version
    ):
        app.state.settings = synced
        consumer = getattr(app.state, "inline_worker", None)
        if consumer is not None:
            consumer.settings = synced
        return synced
    return latest_current


def principal_for(request: Request) -> Principal:
    return getattr(request.state, "principal", Principal("local", "admin"))


async def require_api_key(
    request: Request,
    x_api_key: str | None = Header(default=None),
    authorization: str | None = Header(default=None),
) -> Principal:
    settings = request.app.state.settings
    scheme, _, credential = (authorization or "").partition(" ")
    bearer = credential.strip() if scheme.casefold() == "bearer" else ""
    principal = authenticate(
        settings.api_key,
        settings.api_credentials,
        [value for value in (bearer, x_api_key or "") if value],
    )
    if principal is None:
        raise HTTPException(
            401, "invalid or missing API key", headers={"WWW-Authenticate": "Bearer"}
        )
    request.state.principal = principal
    path = request.url.path
    mutation = request.method not in {"GET", "HEAD", "OPTIONS"}
    # Operation submission performs its kind-specific authorization in the
    # handler; readers retain the existing ability to export their own runs.
    render_operation = (
        mutation and path.startswith("/api/runs/") and path.endswith("/render-operations")
    )
    direct_reader = path.startswith("/api/reader/uploads/") or path == "/api/reader/lookup"
    admin_only_read = (
        path == "/metrics"
        or path == "/api/models"
        or path.startswith("/api/models/")
        or path == "/api/search-keys"
        or path.startswith("/api/search-keys/")
        or path == "/api/search-profiles"
        or path.startswith("/api/search-profiles/")
        or path == "/api/agents"
        or path.startswith("/api/agents/")
        or path == "/api/search-resources/impact"
    )
    research_action = (
        direct_reader
        or path in {"/api/research", "/api/intent/assess"}
        or (
            mutation
            and (
                path == "/api/runs"
                or path.startswith("/api/runs/")
                or path == "/api/projects"
                or path.startswith("/api/projects/")
                or path.startswith("/api/qa/")
                # 契约预览只读地解析输入，但它是研究发起流程的一部分，研究员身份即可调用
                or path == "/api/templates/contract"
                # 上传附件、解析与合并数据表只处理用户自己的文件，同属发起研究的一步
                or path == "/api/attachments"
                or path == "/api/attachments/file"
                or path == "/api/datasets"
                or path == "/api/datasets/merge"
            )
        )
    )
    if research_action and not render_operation and not principal.can_research:
        raise HTTPException(403, "当前身份为只读，无法创建或修改研究")
    if not principal.can_manage and (admin_only_read or (mutation and not research_action)):
        raise HTTPException(403, "此操作需要管理员权限")
    run_id = request.path_params.get("run_id")
    if run_id and not principal.can_manage:
        if await request.app.state.repo.get_run_owner(run_id) != principal.id:
            raise HTTPException(404, "run not found")
    await sync_app_settings(request.app)
    return principal
