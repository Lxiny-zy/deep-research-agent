"""Read-only resource checks. Never send a provider request or expose secrets."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from ..config import Settings
from ..execution import demo_fake_backends_enabled
from .dto import CatalogRuntimeSnapshot
from .search import build_profile_tool


class ResourcePreflight(BaseModel):
    ok: bool = True
    workflow: str = ""
    model_ready: bool = True
    search_ready: bool = True
    roles: list[dict[str, Any]] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


async def inspect_snapshot(
    catalog: Any,
    settings: Settings,
    snapshot: CatalogRuntimeSnapshot,
    required_roles: set[str],
    *,
    workflow: str = "",
) -> ResourcePreflight:
    result = ResourcePreflight(workflow=workflow)
    demo_mode = demo_fake_backends_enabled()
    cards = {card.name: card for card in snapshot.cards}
    profiles = {profile.id: profile for profile in snapshot.search_profiles}
    models = {profile.id: profile for profile in snapshot.profiles}
    checked: dict[str, str | None] = {}
    key_counts: dict[str, int] = {}
    model_key_ready: dict[str, bool] = {}

    async def profile_has_key(profile_id: str | None) -> bool:
        if demo_mode:
            return True
        if not profile_id:
            return bool(settings.llm_api_key.strip())
        if profile_id in model_key_ready:
            return model_key_ready[profile_id]
        get_full = getattr(catalog, "get_profile_full", None)
        if callable(get_full):
            full = await get_full(profile_id)
            ready = bool(
                full is not None
                and any(k for k in (full.api_key_pool or [full.api_key]) if k and k.strip())
            )
        else:
            ready = profile_id in models
        model_key_ready[profile_id] = ready
        return ready

    if not required_roles:
        result.model_ready = await profile_has_key(snapshot.default_profile_id)

    for role in sorted(required_roles):
        card = cards.get(role)
        research = card.behavior == "research" if card else role == "researcher"
        model_id = (
            card.model_profile_id if card and card.model_profile_id else snapshot.default_profile_id
        )
        model = models.get(model_id) if model_id else None
        role_model_ready = await profile_has_key(model_id)
        if not role_model_ready:
            result.model_ready = False
        ids = (
            (
                card.search_profile_ids
                if card and card.search_profile_ids is not None
                else snapshot.default_search_profile_ids or []
            )
            if research
            else []
        )
        row: dict[str, Any] = {
            "role": role,
            "model": model.model if model else settings.llm_model,
            "model_profile": model.name if model else "全局默认模型",
            "model_ready": role_model_ready,
            "search_profiles": [],
            "inherits_search": card is None or card.search_profile_ids is None,
        }
        if research and not ids:
            result.search_ready = False
            result.errors.append(f"角色 {role} 未配置检索服务")
        for profile_id in ids:
            profile = profiles.get(profile_id)
            if profile_id not in checked:
                error = None
                if profile is None:
                    error = f"检索档案不存在：{profile_id}"
                elif demo_mode:
                    key_counts[profile_id] = 0
                else:
                    try:
                        # Construction resolves live credentials (including env fallback
                        # for built-in profiles); clients are closed immediately without probing.
                        tool = await build_profile_tool(profile, catalog, settings)
                        key_counts[profile_id] = getattr(tool, "credential_count", 0)
                        await tool.aclose()
                        if (
                            profile.builtin
                            and profile.provider not in {"openalex", "arxiv"}
                            and not profile.key_ids
                        ):
                            active_keys = getattr(catalog, "active_keys", None)
                            catalog_keys = (
                                await active_keys(profile.provider) if callable(active_keys) else []
                            )
                            if not catalog_keys:
                                result.warnings.append(
                                    f"内置档案 {profile.name} 未找到 Catalog Key，将使用环境配置。"
                                )
                    except ValueError as exc:
                        error = str(exc)
                checked[profile_id] = error
            row["search_profiles"].append(
                {
                    "id": profile_id,
                    "name": profile.name if profile else profile_id,
                    "ready": checked[profile_id] is None,
                    "key_count": key_counts.get(profile_id, 0),
                }
            )
            if checked[profile_id]:
                result.search_ready = False
                result.errors.append(f"角色 {role}：{checked[profile_id]}")
        result.roles.append(row)
    if not result.model_ready:
        result.warnings.append("尚未检测到可用的模型 API Key，请先在设置或角色与模型中配置凭据。")
    result.errors = list(dict.fromkeys(result.errors))
    result.warnings = list(dict.fromkeys(result.warnings))
    result.ok = not result.errors
    result.warnings.append("配置检查不发起联网请求；端点连通性和账号额度请在检索档案中测试。")
    return result


async def preflight_workflow(
    catalog: Any, settings: Settings, workflow_name: str
) -> ResourcePreflight:
    from ..orchestrator import workflow_catalog_roles
    from ..workflows import WORKFLOWS, get_workflow
    from .runtime import create_catalog_runtime_snapshot

    try:
        # 预检只面向内置流程；get_workflow 对未知名会静默回退到默认流程，
        # 这里必须显式拒绝，否则拼错的名字会得到一份「deep 流程可用」的假结论。
        if workflow_name not in WORKFLOWS:
            raise ValueError("工作流不存在")
        workflow = get_workflow(workflow_name)
        required = workflow_catalog_roles(workflow)
        snapshot = await create_catalog_runtime_snapshot(catalog, required, settings)
        return await inspect_snapshot(catalog, settings, snapshot, required, workflow=workflow_name)
    except ValueError as exc:
        return ResourcePreflight(ok=False, workflow=workflow_name, errors=[str(exc)])
