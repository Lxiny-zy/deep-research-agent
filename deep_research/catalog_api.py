"""角色广场 catalog 的 REST API：模型档案 / 角色卡片 / 搜索 key 的 CRUD。

挂载在 /api 下，复用主 app 的 require_api_key 鉴权与 app.state.catalog 仓储。
密钥一律脱敏回显、空值不覆盖（与全局配置同语义）。
"""

from __future__ import annotations

import asyncio
import time
from typing import Annotated, NoReturn
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.exc import IntegrityError

from .catalog.dto import (
    BEHAVIORS,
    AgentCardCreate,
    AgentCardUpdate,
    AgentCardView,
    ModelCapacity,
    ModelProfileFull,
    ModelProfileView,
    SearchKeyView,
    SearchProfileInput,
    SearchProfileView,
)
from .catalog.repository import CatalogRepository
from .catalog.search import build_profile_tool, list_search_profiles, validate_search_bindings
from .config import Settings
from .observability import Tracer
from .security import (
    ProviderURLPolicyError,
    provider_http_client,
    validate_provider_url,
    validate_provider_url_resolved,
)

_PROBE_TIMEOUT_SECONDS = 20.0


class _ProbeLimiter:
    """Bound upstream connectivity probes per direct client address."""

    _MAX_KEYS = 10_000

    def __init__(self, max_calls: int = 10, window_seconds: float = 60.0) -> None:
        self.max_calls = max_calls
        self.window_seconds = window_seconds
        self._hits: dict[str, list[float]] = {}

    def check(self, key: str) -> bool:
        now = time.monotonic()
        if len(self._hits) >= self._MAX_KEYS and key not in self._hits:
            self._hits = {
                stored_key: stamps
                for stored_key, stamps in self._hits.items()
                if any(now - stamp < self.window_seconds for stamp in stamps)
            }
            if len(self._hits) >= self._MAX_KEYS:
                return False
        hits = [stamp for stamp in self._hits.get(key, []) if now - stamp < self.window_seconds]
        if len(hits) >= self.max_calls:
            self._hits[key] = hits
            return False
        hits.append(now)
        self._hits[key] = hits
        return True


_probe_limiter = _ProbeLimiter()


def _check_probe_limit(request: Request) -> None:
    key = request.client.host if request.client else "unknown"
    if not _probe_limiter.check(key):
        raise HTTPException(
            status_code=429,
            detail="too many upstream probes; retry later",
            headers={"Retry-After": "5"},
        )


class ProfileCreate(ModelCapacity):
    name: str = Field(min_length=1, max_length=64)
    base_url: str | None = Field(None, max_length=500)
    api_key: str = Field("", max_length=500)
    api_keys: list[Annotated[str, Field(max_length=500)]] = Field(
        default_factory=list, max_length=100
    )
    model: str = Field("gpt-4o-mini", min_length=1, max_length=100)
    temperature: float = Field(0.3, ge=0.0, le=2.0)
    parameter_mode: str = Field("temperature", pattern="^(temperature|reasoning)$")
    reasoning_effort: str = Field("medium", pattern="^(low|medium|high)$")
    is_default: bool = False

    @field_validator("name", "model")
    @classmethod
    def require_non_blank_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("字段不能为空白")
        return cleaned

    @field_validator("api_key")
    @classmethod
    def strip_api_key(cls, value: str) -> str:
        return value.strip()

    @field_validator("api_keys")
    @classmethod
    def normalize_api_keys(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(key.strip() for key in value if key.strip()))


class ProfileUpdate(ModelCapacity):
    name: str | None = Field(None, min_length=1, max_length=64)
    base_url: str | None = Field(None, max_length=500)
    api_key: str | None = Field(None, max_length=500)  # 空/省略＝不改
    api_keys: list[Annotated[str, Field(max_length=500)]] | None = Field(None, max_length=100)
    model: str | None = Field(None, min_length=1, max_length=100)
    temperature: float | None = Field(None, ge=0.0, le=2.0)
    parameter_mode: str | None = Field(None, pattern="^(temperature|reasoning)$")
    reasoning_effort: str | None = Field(None, pattern="^(low|medium|high)$")
    is_default: bool | None = None

    @field_validator(
        "name",
        "model",
        "temperature",
        "parameter_mode",
        "reasoning_effort",
        "is_default",
        "api_keys",
        mode="before",
    )
    @classmethod
    def reject_null_non_nullable_fields(cls, value: object) -> object:
        if value is None:
            raise ValueError("field cannot be null; omit it to keep the current value")
        return value

    @field_validator("name", "model")
    @classmethod
    def require_non_blank_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("字段不能为空白")
        return cleaned

    @field_validator("api_key")
    @classmethod
    def strip_optional_api_key(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None

    @field_validator("api_keys")
    @classmethod
    def normalize_api_keys(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return list(dict.fromkeys(key.strip() for key in value if key.strip()))


class KeyCreate(BaseModel):
    provider: str = Field("tavily", pattern="^(tavily|brave|serper|grok|responses|chat_search)$")
    label: str = Field("", max_length=64)
    api_key: str = Field(min_length=1, max_length=500)
    priority: int = Field(0, ge=0, le=1000)
    enabled: bool = True

    @field_validator("api_key")
    @classmethod
    def require_non_blank_key(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("API Key 不能为空白")
        return cleaned


class KeyUpdate(BaseModel):
    provider: str | None = Field(None, pattern="^(tavily|brave|serper|grok|responses|chat_search)$")
    label: str | None = Field(None, max_length=64)
    api_key: str | None = Field(None, max_length=500)
    priority: int | None = Field(None, ge=0, le=1000)
    enabled: bool | None = None

    @field_validator("provider", "label", "priority", "enabled", mode="before")
    @classmethod
    def reject_null_non_nullable_fields(cls, value: object) -> object:
        if value is None:
            raise ValueError("field cannot be null; omit it to keep the current value")
        return value

    @field_validator("api_key")
    @classmethod
    def strip_optional_key(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None


class TestResult(BaseModel):
    """「测试连接」结果：ok=是否可用、latency_ms=往返耗时、detail=失败原因。"""

    ok: bool
    latency_ms: int
    detail: str = ""


class ProfileProbe(ModelCapacity):
    profile_id: str | None = None
    base_url: str | None = Field(None, max_length=500)
    api_key: str = Field("", max_length=500)
    model: str = Field("gpt-4o-mini", max_length=100)
    parameter_mode: str | None = Field(None, pattern="^(temperature|reasoning)$")
    reasoning_effort: str | None = Field(None, pattern="^(low|medium|high)$")


class ModelDiscoveryResult(BaseModel):
    models: list[str]
    latency_ms: int


# ── 连通性探针（网络调用隔离到此，便于单测 monkeypatch）────────────────────
async def _probe_llm(profile: ModelProfileFull, settings: Settings) -> None:
    """用档案参数发最小补全；主 Key 限流/欠费时沿凭据池验证后备 Key。"""
    from .llm import LLM

    await validate_provider_url_resolved(
        profile.base_url,
        allow_private=settings.allow_private_provider_urls,
        allowlist=settings.provider_host_allowlist,
    )
    from .catalog.model_pool import ModelKeyPool

    keys = list(dict.fromkeys(k for k in (profile.api_key_pool or [profile.api_key]) if k))
    if not keys:
        keys = [profile.api_key]

    def make_client(api_key: str) -> LLM:
        return LLM.from_params(
            Tracer(),
            api_key=api_key,
            base_url=profile.base_url,
            model=profile.model,
            timeout=min(settings.request_timeout, _PROBE_TIMEOUT_SECONDS),
            user_agent=settings.llm_user_agent,
            temperature=profile.temperature,
            parameter_mode=profile.parameter_mode,
            reasoning_effort=profile.reasoning_effort,
            context_window_tokens=profile.context_window_tokens,
            max_output_tokens=profile.max_output_tokens,
            allow_private_provider_urls=settings.allow_private_provider_urls,
            base_settings=settings,
        )

    llm = (
        make_client(keys[0])
        if len(keys) == 1
        else ModelKeyPool(
            profile.id,
            keys=keys,
            factory=make_client,
            base_url=profile.base_url,
            health_scope="model-profile-probe",
        )
    )
    try:
        async with asyncio.timeout(_PROBE_TIMEOUT_SECONDS):
            await llm.complete("connectivity test", "ping", temperature=0.0)
    finally:
        await llm.aclose()


async def _probe_search_for_provider(provider: str, api_key: str, settings: Settings) -> None:
    """使用对应来源发起一次最小检索。"""
    from .tools.base import SearchTool

    client: SearchTool
    if provider == "tavily":
        # Keep the legacy Tavily probe path compatible with existing integrations
        # (and with clients that only implement the public ``max_results`` arg).
        await _probe_search(api_key)
        return
    elif provider == "brave":
        from .tools.brave_search import BraveSearch

        client = BraveSearch(api_key, timeout=settings.request_timeout)
    elif provider == "serper":
        from .tools.serper_search import SerperSearch

        client = SerperSearch(api_key, timeout=settings.request_timeout)
    elif provider == "grok":
        from .tools.xai_search import XaiGrokSearch

        client = XaiGrokSearch(
            api_key,
            model=settings.xai_model,
            endpoint=settings.xai_base_url,
            timeout=settings.request_timeout,
            allow_private=settings.allow_private_provider_urls,
        )
    else:
        raise ValueError(f"unsupported search provider: {provider}")
    try:
        async with asyncio.timeout(_PROBE_TIMEOUT_SECONDS):
            await client.search("ping", max_results=1)
    finally:
        await client.aclose()


async def _probe_search(api_key: str) -> None:
    """向后兼容的 Tavily 探针（旧集成仍使用单参数）。"""
    from tavily import AsyncTavilyClient

    client = AsyncTavilyClient(api_key=api_key)
    try:
        async with asyncio.timeout(_PROBE_TIMEOUT_SECONDS):
            await client.search("ping", max_results=1)
    finally:
        await client.close()


def _exception_detail(exc: BaseException) -> str:
    """Return a bounded exception chain so connection failures remain diagnosable."""
    parts: list[str] = []
    current: BaseException | None = exc
    while current is not None and len(parts) < 4:
        message = str(current).strip() or current.__class__.__name__
        item = f"{current.__class__.__name__}: {message}"
        if item not in parts:
            parts.append(item)
        current = current.__cause__ or current.__context__
    return " <- ".join(parts)[:600]


async def _resolve_probe(req: ProfileProbe, catalog: CatalogRepository) -> ModelProfileFull:
    stored = await catalog.get_profile_full(req.profile_id) if req.profile_id else None
    supplied_key = (req.api_key or "").strip()
    if stored is not None and not supplied_key and req.base_url is not None:
        stored_host = (
            (urlsplit(stored.base_url).hostname or "").casefold() if stored.base_url else ""
        )
        target_host = (
            (urlsplit(req.base_url).hostname or "").casefold() if req.base_url else ""
        )
        if target_host != stored_host:
            raise HTTPException(
                422,
                "更改接口地址（base_url）后，请重新输入 API Key 再测试，"
                "不能将已保存的密钥发送到其他主机。",
            )
    return ModelProfileFull(
        id=req.profile_id or "probe",
        name=stored.name if stored else "probe",
        base_url=(
            req.base_url if req.base_url is not None else (stored.base_url if stored else None)
        ),
        api_key=supplied_key or (stored.api_key if stored else ""),
        api_key_pool=(
            [supplied_key]
            if supplied_key
            else list(stored.api_key_pool)
            if stored
            else []
        ),
        model=req.model or (stored.model if stored else "gpt-4o-mini"),
        temperature=stored.temperature if stored else 0.0,
        parameter_mode=req.parameter_mode or (stored.parameter_mode if stored else "temperature"),
        reasoning_effort=req.reasoning_effort or (stored.reasoning_effort if stored else "medium"),
        context_window_tokens=(
            req.context_window_tokens
            if "context_window_tokens" in req.model_fields_set
            else stored.context_window_tokens
            if stored
            else None
        ),
        max_output_tokens=(
            req.max_output_tokens
            if "max_output_tokens" in req.model_fields_set
            else stored.max_output_tokens
            if stored
            else None
        ),
    )


async def _run_probe(coro) -> TestResult:  # type: ignore[no-untyped-def]
    """统一计时 + 异常归一:成功 ok=true,异常 ok=false 并截断 detail。"""
    start = time.perf_counter()
    try:
        await coro
    except Exception as e:  # noqa: BLE001 —— 任何失败都归一为不可用,不向上抛
        elapsed = int((time.perf_counter() - start) * 1000)
        return TestResult(ok=False, latency_ms=elapsed, detail=str(e)[:300])
    elapsed = int((time.perf_counter() - start) * 1000)
    return TestResult(ok=True, latency_ms=elapsed)


def _catalog(request: Request) -> CatalogRepository:
    return request.app.state.catalog


async def _validate_profile_url(base_url: str | None, settings: Settings) -> None:
    try:
        await validate_provider_url_resolved(
            base_url,
            allow_private=settings.allow_private_provider_urls,
            allowlist=settings.provider_host_allowlist,
        )
    except ProviderURLPolicyError as exc:
        raise HTTPException(status_code=422, detail=f"base_url 无效：{exc}") from exc


def _raise_for_integrity(exc: IntegrityError, *, duplicate_detail: str, fk_detail: str) -> NoReturn:
    """把数据库完整性错误翻译为语义化 HTTP 状态：唯一约束 → 409，外键缺失 → 422。

    仓储写方法的 ``async with s.begin()`` 在异常时已回滚并关闭会话，
    此处只做错误翻译，无残留事务状态需要处理。无法识别的完整性错误原样上抛。
    """
    message = str(getattr(exc, "orig", None) or exc).lower()
    if "unique" in message or "duplicate" in message:
        raise HTTPException(status_code=409, detail=duplicate_detail) from exc
    if "foreign key" in message:
        raise HTTPException(status_code=422, detail=fk_detail) from exc
    raise exc


_PROFILE_DUPLICATE = "同名模型档案已存在，请改名"
_AGENT_DUPLICATE = "同名角色卡片已存在，请改名"
_AGENT_BAD_PROFILE = "绑定的模型档案不存在（model_profile_id 无效）"


def _reject_reserved_agent_name(name: str) -> None:
    """角色名 "orchestrator"（大小写不敏感）为系统保留：与运行终态事件的保留 Stage 冲突。"""
    if name.strip().lower() == "orchestrator":
        raise HTTPException(
            status_code=422,
            detail=f"名称「{name}」为系统保留（与运行终态事件的 ORCHESTRATOR Stage 冲突），请改名",
        )


router = APIRouter(prefix="/api")


@router.get("/resource-preflight")
async def resource_preflight(request: Request, workflow: str = "deep") -> dict:
    from .catalog.preflight import preflight_workflow

    result = await preflight_workflow(_catalog(request), request.app.state.settings, workflow)
    return result.model_dump()


@router.get("/search-resources/impact")
async def search_resource_impact(request: Request) -> dict:
    """Explain current references before a resource is edited or disabled."""
    from .catalog.search import default_search_ids

    catalog = _catalog(request)
    profiles = await list_search_profiles(catalog, request.app.state.settings)
    cards = await catalog.list_agents()
    defaults = default_search_ids(request.app.state.settings)
    profile_uses = {
        profile.id: (["全局默认"] if profile.id in defaults else [])
        + [
            card.display_name or card.name
            for card in cards
            if card.behavior == "research"
            and profile.id
            in (card.search_profile_ids if card.search_profile_ids is not None else defaults)
        ]
        for profile in profiles
    }
    keys = await catalog.list_keys()
    return {
        "profiles": profile_uses,
        "keys": {
            key.id: list(
                dict.fromkeys(
                    name
                    for profile in profiles
                    if profile.provider == key.provider
                    and (profile.key_ids is None or key.id in profile.key_ids)
                    for name in [profile.name, *profile_uses[profile.id]]
                )
            )
            for key in keys
        },
    }


@router.get("/search-profiles")
async def get_search_profiles(request: Request) -> list[SearchProfileView]:
    return await list_search_profiles(_catalog(request), request.app.state.settings)


async def _save_search_profile(
    req: SearchProfileInput, request: Request, profile_id: str | None = None
) -> SearchProfileView:
    settings = request.app.state.settings
    try:
        validate_provider_url(
            req.endpoint,
            allow_private=settings.allow_private_provider_urls,
            allowlist=settings.provider_host_allowlist,
        )
        view = await _catalog(request).save_search_profile(req, profile_id)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except IntegrityError as exc:
        raise HTTPException(409, "检索档案名称已存在") from exc
    if view is None:
        raise HTTPException(404, "检索档案不存在；内置档案请复制后修改")
    return view


@router.post("/search-profiles", status_code=201)
async def create_search_profile(req: SearchProfileInput, request: Request) -> SearchProfileView:
    return await _save_search_profile(req, request)


@router.put("/search-profiles/{profile_id}")
async def update_search_profile(
    profile_id: str, req: SearchProfileInput, request: Request
) -> SearchProfileView:
    return await _save_search_profile(req, request, profile_id)


@router.delete("/search-profiles/{profile_id}", status_code=204)
async def delete_search_profile(profile_id: str, request: Request) -> Response:
    if profile_id in request.app.state.settings.search_profile_ids:
        raise HTTPException(409, "检索档案仍是全局默认，请先修改设置")
    try:
        removed = await _catalog(request).delete_search_profile(profile_id)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    if not removed:
        raise HTTPException(404, "检索档案不存在；内置档案不能删除")
    return Response(status_code=204)


@router.post("/search-profiles/{profile_id}/test")
async def test_search_profile(profile_id: str, request: Request) -> TestResult:
    _check_probe_limit(request)
    profile = next((p for p in await get_search_profiles(request) if p.id == profile_id), None)
    if profile is None:
        raise HTTPException(404, "检索档案不存在")

    async def probe() -> None:
        settings = request.app.state.settings
        if profile.endpoint:
            await validate_provider_url_resolved(
                profile.endpoint,
                allow_private=settings.allow_private_provider_urls,
                allowlist=settings.provider_host_allowlist,
            )
        tool = await build_profile_tool(profile, _catalog(request), settings)
        try:
            async with asyncio.timeout(_PROBE_TIMEOUT_SECONDS):
                sources = await tool.search("Open research", max_results=1)
            if not sources:
                raise ValueError("服务未返回来源")
            if profile.provider in {"grok", "responses", "chat_search"} and not any(
                s.content for s in sources
            ):
                raise ValueError("服务返回了引用，但无法获取可验证的网页正文")
        finally:
            await tool.aclose()

    return await _run_probe(probe())


class PromptPreviewRequest(BaseModel):
    behavior: str
    system_prompt: str = Field("", max_length=8000)
    prompt_mode: str = Field("append", pattern="^(append|replace)$")


@router.post("/agents/prompt-preview")
async def preview_role_prompt(req: PromptPreviewRequest) -> dict[str, str]:
    from .prompting import role_prompt_parts

    try:
        return role_prompt_parts(req.behavior, req.system_prompt, req.prompt_mode)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


# ── 元信息 ──────────────────────────────────────────────────────────────
@router.get("/behaviors")
async def list_behaviors() -> list[str]:
    """可选的角色行为模板（新建角色卡片时从中选一）。"""
    return list(BEHAVIORS)


# ── 模型档案 ────────────────────────────────────────────────────────────
@router.get("/models")
async def list_models(request: Request) -> list[ModelProfileView]:
    return await _catalog(request).list_profiles()


@router.post("/models", status_code=201)
async def create_model(req: ProfileCreate, request: Request) -> ModelProfileView:
    await _validate_profile_url(req.base_url, request.app.state.settings)
    try:
        return await _catalog(request).create_profile(
            name=req.name,
            base_url=req.base_url,
            api_key=req.api_key,
            api_keys=req.api_keys,
            model=req.model,
            temperature=req.temperature,
            parameter_mode=req.parameter_mode,
            reasoning_effort=req.reasoning_effort,
            context_window_tokens=req.context_window_tokens,
            max_output_tokens=req.max_output_tokens,
            is_default=req.is_default,
        )
    except IntegrityError as exc:
        _raise_for_integrity(exc, duplicate_detail=_PROFILE_DUPLICATE, fk_detail=_AGENT_BAD_PROFILE)


@router.put("/models/{profile_id}")
async def update_model(profile_id: str, req: ProfileUpdate, request: Request) -> ModelProfileView:
    if "base_url" in req.model_fields_set:
        await _validate_profile_url(req.base_url, request.app.state.settings)
    try:
        view = await _catalog(request).update_profile(
            profile_id, req.model_dump(exclude_unset=True)
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except IntegrityError as exc:
        _raise_for_integrity(exc, duplicate_detail=_PROFILE_DUPLICATE, fk_detail=_AGENT_BAD_PROFILE)
    if view is None:
        raise HTTPException(status_code=404, detail="model profile not found")
    return view


@router.delete("/models/{profile_id}", status_code=204)
async def delete_model(profile_id: str, request: Request) -> Response:
    if not await _catalog(request).delete_profile(profile_id):
        raise HTTPException(status_code=404, detail="model profile not found")
    return Response(status_code=204)


@router.post("/models/{profile_id}/test")
async def test_model(profile_id: str, request: Request) -> TestResult:
    """对模型档案发一个最小补全,验证 base_url/key/model 可用。"""
    _check_probe_limit(request)
    profile = await _catalog(request).get_profile_full(profile_id)
    if profile is None:
        raise HTTPException(status_code=404, detail="model profile not found")
    keys = [k for k in (profile.api_key_pool or [profile.api_key]) if k]
    if not keys:
        return TestResult(ok=False, latency_ms=0, detail="未设置 API Key")
    return await _run_probe(_probe_llm(profile, request.app.state.settings))


@router.post("/models/test-config")
async def test_model_config(req: ProfileProbe, request: Request) -> TestResult:
    _check_probe_limit(request)
    profile = await _resolve_probe(req, _catalog(request))
    keys = [k for k in (profile.api_key_pool or [profile.api_key]) if k]
    if not keys:
        return TestResult(ok=False, latency_ms=0, detail="未设置 API Key")
    return await _run_probe(_probe_llm(profile, request.app.state.settings))


@router.post("/models/discover")
async def discover_models(req: ProfileProbe, request: Request) -> ModelDiscoveryResult:
    _check_probe_limit(request)
    from openai import AsyncOpenAI

    profile = await _resolve_probe(req, _catalog(request))
    keys = list(dict.fromkeys(k for k in (profile.api_key_pool or [profile.api_key]) if k))
    if not keys:
        raise HTTPException(status_code=422, detail="请先填写 API Key")
    try:
        await validate_provider_url_resolved(
            profile.base_url,
            allow_private=request.app.state.settings.allow_private_provider_urls,
            allowlist=request.app.state.settings.provider_host_allowlist,
        )
    except ProviderURLPolicyError as exc:
        raise HTTPException(status_code=422, detail=f"base_url 无效：{exc}") from exc
    started = time.perf_counter()
    last_exc: Exception | None = None
    page = None
    for index, api_key in enumerate(keys):
        client = AsyncOpenAI(
            api_key=api_key,
            base_url=profile.base_url,
            timeout=20.0,
            max_retries=0,
            http_client=provider_http_client(
                allow_private=request.app.state.settings.allow_private_provider_urls,
                timeout=20.0,
            ),
        )
        try:
            async with asyncio.timeout(_PROBE_TIMEOUT_SECONDS):
                page = await client.models.list()
            break
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            status = getattr(exc, "status_code", None)
            if status not in {401, 402, 403, 429} or index == len(keys) - 1:
                raise HTTPException(
                    status_code=502,
                    detail=f"拉取模型列表失败：{_exception_detail(exc)}",
                ) from exc
        finally:
            await client.close()
    if page is None:
        raise HTTPException(
            status_code=502,
            detail=f"拉取模型列表失败：{_exception_detail(last_exc or RuntimeError('unknown'))}",
        )
    models = sorted({item.id for item in page.data if item.id}, key=str.lower)
    latency_ms = int((time.perf_counter() - started) * 1000)
    return ModelDiscoveryResult(models=models, latency_ms=latency_ms)


# ── 角色卡片 ────────────────────────────────────────────────────────────
@router.get("/agents")
async def list_agents(request: Request) -> list[AgentCardView]:
    return await _catalog(request).list_agents()


@router.post("/agents", status_code=201)
async def create_agent(req: AgentCardCreate, request: Request) -> AgentCardView:
    if req.behavior not in BEHAVIORS:
        raise HTTPException(status_code=422, detail=f"behavior 必须是 {list(BEHAVIORS)} 之一")
    _reject_reserved_agent_name(req.name)
    if req.search_profile_ids is not None:
        try:
            await validate_search_bindings(
                _catalog(request), request.app.state.settings, req.search_profile_ids
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    try:
        return await _catalog(request).create_agent(req)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except IntegrityError as exc:
        _raise_for_integrity(exc, duplicate_detail=_AGENT_DUPLICATE, fk_detail=_AGENT_BAD_PROFILE)


@router.put("/agents/{agent_id}")
async def update_agent(agent_id: str, req: AgentCardUpdate, request: Request) -> AgentCardView:
    if req.behavior is not None and req.behavior not in BEHAVIORS:
        raise HTTPException(status_code=422, detail=f"behavior 必须是 {list(BEHAVIORS)} 之一")
    if req.search_profile_ids is not None:
        try:
            await validate_search_bindings(
                _catalog(request), request.app.state.settings, req.search_profile_ids
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    try:
        view = await _catalog(request).update_agent(agent_id, req)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except IntegrityError as exc:
        _raise_for_integrity(exc, duplicate_detail=_AGENT_DUPLICATE, fk_detail=_AGENT_BAD_PROFILE)
    if view is None:
        raise HTTPException(status_code=404, detail="agent card not found")
    return view


@router.delete("/agents/{agent_id}", status_code=204)
async def delete_agent(agent_id: str, request: Request) -> Response:
    if not await _catalog(request).delete_agent(agent_id):
        raise HTTPException(status_code=404, detail="agent card not found")
    return Response(status_code=204)


# ── 搜索 key 池 ─────────────────────────────────────────────────────────
@router.get("/search-keys")
async def list_keys(request: Request) -> list[SearchKeyView]:
    return await _catalog(request).list_keys()


@router.post("/search-keys", status_code=201)
async def create_key(req: KeyCreate, request: Request) -> SearchKeyView:
    return await _catalog(request).create_key(
        provider=req.provider,
        label=req.label,
        api_key=req.api_key,
        priority=req.priority,
        enabled=req.enabled,
    )


@router.put("/search-keys/{key_id}")
async def update_key(key_id: str, req: KeyUpdate, request: Request) -> SearchKeyView:
    try:
        view = await _catalog(request).update_key(key_id, req.model_dump(exclude_unset=True))
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    if view is None:
        raise HTTPException(status_code=404, detail="search key not found")
    return view


@router.delete("/search-keys/{key_id}", status_code=204)
async def delete_key(key_id: str, request: Request) -> Response:
    try:
        removed = await _catalog(request).delete_key(key_id)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    if not removed:
        raise HTTPException(status_code=404, detail="search key not found")
    return Response(status_code=204)


@router.post("/search-keys/{key_id}/test")
async def test_key(key_id: str, request: Request) -> TestResult:
    """对搜索 key 发一次最小检索,验证 key 可用。"""
    _check_probe_limit(request)
    key = await _catalog(request).get_key_secret(key_id)
    if key is None:
        raise HTTPException(status_code=404, detail="search key not found")
    provider, secret = key
    if provider in {"responses", "chat_search"}:
        raise HTTPException(422, "此 Key 需要端点与模型，请在对应检索档案上测试")
    probe = (
        _probe_search(secret)
        if provider == "tavily"
        else _probe_search_for_provider(provider, secret, request.app.state.settings)
    )
    return await _run_probe(probe)
