"""执行一次研究：与 HTTP 传输解耦的后台执行核心。

这里的代码原先内联在 ``api.py`` 中，只能在 FastAPI 请求进程内运行。抽出来之后
同一份实现同时服务两种执行拓扑：

* ``execution_mode=inline``：API 进程自己创建 asyncio task 执行（默认，桌面版依赖）；
* ``execution_mode=worker``：独立的 ``python -m deep_research.worker`` 进程领取执行。

两种拓扑共用同一套租约续期、取消轮询、checkpoint 续跑与资源清理语义——差别只在
「谁来调用 :meth:`RunExecutor.execute`」，不在任务本身如何执行。

``ExecutionContext`` 刻意只暴露执行真正需要的三样东西（仓储 / 角色目录 / 本地事件
中心），而不是整个 ``app.state``：worker 侧没有 FastAPI 应用可传。
"""

from __future__ import annotations

import asyncio
import logging
import math
import os
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from .artifacts import ArtifactStore
from .checkpoints import SCHEMA_VERSION, SETTING_FIELDS
from .config import Settings
from .config_service import effective_settings
from .execution_policy import (
    recovery_checkpoint,
    resolved_settings,
    resource_busy,
    resource_wait_checkpoint,
    start_window,
    transient_failure,
    with_scholarly_backends,
)
from .observability import Event, EventHub
from .orchestration import WorkflowRun
from .orchestrator import RUN_SETTINGS_CHECKPOINT_KEY, DeepResearchAgent, create_initial_execution
from .persistence.repository import EXECUTION_LEASE_SECONDS, LeaseLostError, ResearchRepository
from .planning import stable_slug
from .provider_limits import coordinator_for, current_coordinator
from .runner import CommandRunner
from .security import validate_provider_url_resolved
from .skills import SkillResolver, default_skill_resolver
from .tools.base import SearchTool

logger = logging.getLogger(__name__)

_LEASE_RENEW_INTERVAL_SECONDS = 60.0
_CANCEL_POLL_SECONDS = 0.5
# A renewal that *raises* (SQLite "database is locked", a PostgreSQL connection
# blip) says nothing about ownership.  Retry it on a short interval and only
# give up once the last confirmed renewal is about to lapse; an explicit False
# (the lease really belongs to someone else) still aborts immediately.
_LEASE_RENEW_RETRY_SECONDS = 5.0
_LEASE_TTL_SECONDS = float(EXECUTION_LEASE_SECONDS)
_LEASE_EXPIRY_MARGIN_SECONDS = 15.0

# 允许从 checkpoint 还原的 per-run 行为参数。密钥与端点**不在**其中：它们来自
# 当前进程配置，恢复一个旧 run 不应复活一份旧凭据。
_CHECKPOINT_SETTING_FIELDS = SETTING_FIELDS


async def latest_event_seq(repo: ResearchRepository, run_id: str) -> int | None:
    """Return the largest durable event seq without loading the whole history.

    A repository may expose ``last_event_seq(run_id)`` directly.  Otherwise the
    ordered ``get_events(after_seq=..., limit=1)`` contract is enough for an
    exponential + binary search: O(log n) single-row reads instead of one read
    of every event a long task has ever produced.
    """
    direct = getattr(repo, "last_event_seq", None)
    if callable(direct):
        value = await direct(run_id)
        return value if isinstance(value, int) else None

    get_events = getattr(repo, "get_events", None)
    if not callable(get_events):
        return None

    async def first_at_or_after(seq: int) -> int | None:
        rows = await get_events(run_id, after_seq=seq, limit=1)
        return rows[0].seq if rows and rows[0].seq is not None else None

    low = await first_at_or_after(0)
    if low is None:
        return None
    # Invariant: an event with seq == low exists; none has seq >= high.
    step = 1
    while (found := await first_at_or_after(low + step)) is not None:
        low = found
        step *= 2
    high = low + step
    while high - low > 1:
        middle = (low + high) // 2
        found = await first_at_or_after(middle)
        if found is None:
            high = middle
        else:
            low = found
    return low



def settings_for_resume(base: Settings, execution: WorkflowRun) -> Settings:
    """Restore the original non-secret run limits from a durable checkpoint."""
    scratch = execution.checkpoint.get("scratch", {})
    if isinstance(scratch, dict) and scratch.get("_schema_version", 0) > SCHEMA_VERSION:
        raise ValueError("checkpoint was created by a newer incompatible service version")
    raw = scratch.get(RUN_SETTINGS_CHECKPOINT_KEY, {}) if isinstance(scratch, dict) else {}
    if not isinstance(raw, dict):
        return resolved_settings(base, execution.workflow_name)
    overrides = {name: raw[name] for name in _CHECKPOINT_SETTING_FIELDS if name in raw}
    if not overrides:
        return resolved_settings(base, execution.workflow_name)
    try:
        return resolved_settings(replace(base, **overrides), execution.workflow_name)
    except (TypeError, ValueError):
        logger.warning("run checkpoint contains invalid settings; using current defaults")
        return resolved_settings(base, execution.workflow_name)


@dataclass
class ExecutionContext:
    """执行一次研究所需的进程级依赖。

    ``live`` 是本进程的 SSE 加速层，不是正确性依赖：事件同时落库，跨进程订阅者
    经仓储读取（见 ``api._stream_run_sse`` 的 durable tail 分支）。worker 进程没有
    订阅者，传入空字典即可。
    """

    repo: ResearchRepository
    catalog: Any | None = None
    library: Any | None = None
    live: dict[str, EventHub] = field(default_factory=dict)
    # Planner/artifact capabilities are initialized lazily by ``RunExecutor``
    # so an explicitly legacy deployment can still avoid artifact folders and
    # subprocess infrastructure.
    artifact_store: ArtifactStore | None = None
    command_runner: CommandRunner | None = None
    skill_resolver: SkillResolver | None = None

    def close_hub(self, run_id: str, hub: EventHub | None = None) -> None:
        """Close a run's SSE hub and remove only that exact registration."""
        target = hub if hub is not None else self.live.get(run_id)
        if target is None:
            return
        target.close()
        if self.live.get(run_id) is target:
            self.live.pop(run_id, None)


def executor_for_app(app: Any) -> RunExecutor:
    """Return the process-local executor wired to the app's current services.

    The configuration center can replace the repository or catalog at runtime,
    so an existing executor is refreshed instead of keeping stale references.
    """

    executor = getattr(app.state, "executor", None)
    if not isinstance(executor, RunExecutor):
        executor = RunExecutor(
            ExecutionContext(
                repo=app.state.repo,
                catalog=getattr(app.state, "catalog", None),
                library=getattr(app.state, "library", None),
                live=app.state.live,
            )
        )
        app.state.executor = executor
    else:
        executor.ctx.repo = app.state.repo
        executor.ctx.catalog = getattr(app.state, "catalog", None)
        executor.ctx.library = getattr(app.state, "library", None)
        executor.ctx.live = app.state.live
    return executor


async def validate_runtime_provider_url(settings: Settings) -> None:
    await validate_provider_url_resolved(
        settings.llm_base_url,
        allow_private=settings.allow_private_provider_urls,
        allowlist=settings.provider_host_allowlist,
    )


# --- Chaos 演示注入钩子（仅供演示/测试，见 scripts/chaos_demo.py） -----------------
# 设 DR_DEMO_FAKE_BACKENDS=1 后，build_agent 改用仓库内 tests/fakes 的假 LLM/检索：
# 完全离线运行，并按 DR_DEMO_STEP_DELAY 秒放慢每次后端调用（让 kill -9 能精确落在
# 中间步骤）、按 DR_DEMO_TOKENS_PER_CALL 计入模拟 token（度量断点续跑节省占比）。
# 未设置该环境变量时本钩子完全不生效，生产/默认行为零变化。


def demo_fake_backends_enabled() -> bool:
    return os.environ.get("DR_DEMO_FAKE_BACKENDS", "").strip().lower() in {"1", "true", "yes"}


def build_demo_backends() -> tuple[Any, SearchTool]:
    """构造「放慢 + 计量」的离线假后端；仅在 DR_DEMO_FAKE_BACKENDS=1 时被调用。"""
    import importlib

    fakes = importlib.import_module("tests.fakes")  # 演示需从仓库根目录启动服务
    delay = float(os.environ.get("DR_DEMO_STEP_DELAY", "2.0") or 0.0)
    tokens_per_call = int(os.environ.get("DR_DEMO_TOKENS_PER_CALL", "1000") or 0)

    class _PacedFakeLLM:
        """包装 FakeLLM：每次调用先 sleep 模拟真实延迟，并向 tracer 计入模拟 token。"""

        def __init__(self) -> None:
            self._inner = fakes.FakeLLM()
            self.tracer: Any = None  # 由 build_agent 在 agent 构造后回填

        async def _pace(self) -> None:
            if delay > 0:
                await asyncio.sleep(delay)
            if self.tracer is not None and tokens_per_call > 0:
                self.tracer.add_tokens(tokens_per_call)

        async def complete(self, system: str, user: str, *, temperature: float = 0.3) -> str:
            await self._pace()
            return await self._inner.complete(system, user, temperature=temperature)

        async def parse(
            self, system: str, user: str, schema: Any, *, temperature: float = 0.2, retries: int = 2
        ) -> Any:
            await self._pace()
            return await self._inner.parse(
                system, user, schema, temperature=temperature, retries=retries
            )

        async def stream(
            self,
            system: str,
            user: str,
            *,
            temperature: float = 0.4,
            reasoning_effort: str | None = None,
        ) -> AsyncIterator[str]:
            await self._pace()
            options = {"reasoning_effort": reasoning_effort} if reasoning_effort else {}
            async for piece in self._inner.stream(
                system, user, temperature=temperature, **options
            ):
                yield piece

        async def aclose(self) -> None:
            return None

    class _PacedFakeSearch(SearchTool):
        def __init__(self) -> None:
            self._inner = fakes.FakeSearch()

        async def search(self, query: str, *, max_results: int = 5) -> list[Any]:
            if delay > 0:
                await asyncio.sleep(delay)
            return await self._inner.search(query, max_results=max_results)

    return _PacedFakeLLM(), _PacedFakeSearch()


class RunExecutor:
    """执行一次持久化研究运行。

    与传输层无关：调用方负责决定何时执行（HTTP 请求内派发 / worker 领取），
    以及并发准入。本类只负责「拿到 run_id 之后到终态之前」的全部语义。
    """

    def __init__(self, ctx: ExecutionContext) -> None:
        self.ctx = ctx

    async def build_search_tool(
        self, settings: Settings, *, workflow: str | None = None
    ) -> SearchTool | None:
        """按配置组装检索后端。

        返回 ``None`` 表示交给 ``DeepResearchAgent`` 用 ``settings.tavily_api_key``
        自建默认单后端——这是既有行为，只有显式配置了 key 池或多后端时才接管。

        ``workflow`` 为学术工作流时补齐学术后端：见 ``_scholarly_backends``。
        """
        if settings.search_profile_ids:
            # CatalogRuntime restores frozen profile definitions and owns their clients.
            from .catalog.search import MissingSearchTool

            return MissingSearchTool()
        settings = with_scholarly_backends(settings, workflow)
        backends: list[SearchTool] = []
        tavily = await self._build_tavily(settings)
        if tavily is not None:
            backends.append(tavily)
        brave_keys = await self._active_keys("brave")
        if not brave_keys and settings.brave_api_key:
            brave_keys = [settings.brave_api_key]
        if "brave" in settings.search_backends and brave_keys:
            from .tools.brave_search import BraveSearch
            from .tools.key_pool import ApiKeyPoolSearch

            backends.append(
                ApiKeyPoolSearch(
                    "brave",
                    brave_keys,
                    lambda key: BraveSearch(key, timeout=settings.request_timeout),
                )
            )
        elif "brave" in settings.search_backends:
            logger.warning("检索后端 brave 已启用但缺少 BRAVE_API_KEY，本次跳过该后端")
        # 学术源不需要密钥，因此没有「缺 key 退化」这条分支：启用即可用。
        # OPENALEX_MAILTO 只影响配额档位（礼貌池），缺失不影响可用性。
        serper_keys = await self._active_keys("serper")
        if not serper_keys and settings.serper_api_key:
            serper_keys = [settings.serper_api_key]
        if "serper" in settings.search_backends and serper_keys:
            from .tools.key_pool import ApiKeyPoolSearch
            from .tools.serper_search import SerperSearch

            backends.append(
                ApiKeyPoolSearch(
                    "serper",
                    serper_keys,
                    lambda key: SerperSearch(key, timeout=settings.request_timeout),
                )
            )
        elif "serper" in settings.search_backends:
            logger.warning("search backend serper enabled but SERPER_API_KEY is missing; skipping")
        grok_keys = await self._active_keys("grok")
        if not grok_keys and settings.xai_api_key:
            grok_keys = [settings.xai_api_key]
        if "grok" in settings.search_backends and grok_keys:
            from .tools.key_pool import ApiKeyPoolSearch
            from .tools.xai_search import XaiGrokSearch

            backends.append(
                ApiKeyPoolSearch(
                    "grok",
                    grok_keys,
                    lambda key: XaiGrokSearch(
                        key,
                        model=settings.xai_model,
                        endpoint=settings.xai_base_url,
                        timeout=settings.request_timeout,
                        allow_private=settings.allow_private_provider_urls,
                        max_input_chars=settings.llm_max_input_chars,
                        max_output_tokens=settings.llm_max_output_tokens,
                    ),
                    display_name="XaiGrokSearch",
                )
            )
        elif "grok" in settings.search_backends:
            logger.warning("search backend grok enabled but XAI_API_KEY is missing; skipping")
        if "openalex" in settings.search_backends:
            from .tools.openalex import OpenAlexSearch

            backends.append(
                OpenAlexSearch(
                    mailto=settings.openalex_mailto,
                    fulltext=settings.fulltext_enabled,
                    fulltext_max_chars=settings.fulltext_max_chars,
                    timeout=settings.request_timeout,
                )
            )
        if "arxiv" in settings.search_backends:
            from .tools.arxiv_search import ArxivSearch

            backends.append(
                ArxivSearch(
                    fulltext=settings.fulltext_enabled,
                    fulltext_max_chars=settings.fulltext_max_chars,
                    timeout=settings.request_timeout,
                )
            )

        if not backends:
            return None
        if len(backends) == 1:
            return backends[0]
        from .tools.composite import MultiBackendSearch

        return MultiBackendSearch(backends)

    async def _active_keys(self, provider: str) -> list[str]:
        catalog = self.ctx.catalog
        if catalog is not None:
            try:
                return await catalog.active_keys(provider)
            except TypeError:
                if provider == "tavily":
                    return await catalog.active_keys()
            except Exception:
                logger.exception("读取 %s 搜索 key 池失败", provider)
        return []

    async def _build_tavily(self, settings: Settings) -> SearchTool | None:
        """优先用搜索 key 池（主备故障转移）；池为空则回退到全局单 key。"""
        if "tavily" not in settings.search_backends:
            return None
        keys: list[str] = []
        catalog = self.ctx.catalog
        if catalog is not None:
            try:
                keys = await self._active_keys("tavily")
            except Exception:
                logger.exception("读取搜索 key 池失败，回退单 key")
        if keys:
            from .tools.tavily_pool import TavilyKeyPoolSearch

            return TavilyKeyPoolSearch(keys)
        # None＝让 DeepResearchAgent 用 settings.tavily_api_key 自建（保持既有行为）；
        # 但只有在没有其他后端时这个「交还」才成立，因此由调用方决定。
        if settings.tavily_api_key and len(settings.search_backends) > 1:
            from .tools.tavily_search import TavilySearch

            return TavilySearch(settings.tavily_api_key)
        return None

    async def build_agent(
        self, settings: Settings, **agent_kwargs: object
    ) -> tuple[DeepResearchAgent, SearchTool | None]:
        """统一 agent 构造：为持久化执行注入搜索 key 池与 catalog。

        注入的 search_tool 不归 agent 所有（aclose 不会关它），调用方须负责关闭。
        """
        if demo_fake_backends_enabled():  # 仅供演示/测试：见上方钩子注释
            demo_llm, demo_search = build_demo_backends()
            agent = DeepResearchAgent(
                settings,
                catalog_repo=self.ctx.catalog,
                llm=demo_llm,
                search_tool=demo_search,
                **agent_kwargs,  # type: ignore[arg-type]  # 与下方既有 **agent_kwargs 模式一致
            )
            demo_llm.tracer = agent.tracer
            return agent, demo_search
        await validate_runtime_provider_url(settings)
        if hasattr(self.ctx.catalog, "list_search_profiles"):
            from .catalog.search import MissingSearchTool

            # Resolve defaults and role overrides from the same run snapshot.
            search_tool: SearchTool | None = MissingSearchTool()
        else:
            # Read the workflow without consuming it: DeepResearchAgent needs it too.
            requested = agent_kwargs.get("workflow")
            search_tool = await self.build_search_tool(
                settings, workflow=requested if isinstance(requested, str) else None
            )
        try:
            agent = DeepResearchAgent(
                settings,
                catalog_repo=self.ctx.catalog,
                search_tool=search_tool,
                **agent_kwargs,  # type: ignore[arg-type]
            )
        except BaseException:
            # 构造期异常（缺 key 等）时归还 search client，避免连接池泄漏
            if search_tool is not None:
                await search_tool.aclose()
            raise
        return agent, search_tool

    async def execute(
        self,
        run_id: str,
        query: str,
        settings: Settings,
        workflow: str | None = None,
        resume_execution: WorkflowRun | None = None,
        lease_owner: str | None = None,
        initial_execution: WorkflowRun | None = None,
        requested_workflow: str | None = None,
        execution_plan: object | None = None,
    ) -> None:
        """后台执行一次研究：事件经 EventHub 实时扇出给 SSE 订阅者，全程落库。"""
        ctx = self.ctx
        hub: EventHub | None = ctx.live.get(run_id)
        if hub is None:
            # A task must still release its lease and close subscribers if setup
            # raced with cancellation or a process-level state reset.
            hub = EventHub()
            ctx.live[run_id] = hub
        agent: DeepResearchAgent | None = None
        heartbeat: asyncio.Task[None] | None = None
        search_tool: SearchTool | None = None
        release_lease = True
        provider_token = current_coordinator.set(coordinator_for(ctx.repo, settings))
        # The claim granted (or last renewed) the lease no later than this point;
        # used as the baseline for tolerating failed renewal attempts.
        lease_baseline = time.monotonic()

        async def defer_failure(error: BaseException) -> tuple[bool, str]:
            from .execution_policy import TaskYield
            if lease_owner is None or not transient_failure(error):
                return False, "execution_failed"
            detail = await ctx.repo.get_run(run_id)
            if detail is None or detail.orchestration is None:
                return False, "checkpoint_missing"
            saved_metrics = detail.orchestration.checkpoint.get("scratch", {}).get(
                "_runtime_metrics", {}
            )
            saved_elapsed = saved_metrics.get("elapsed", 0)
            if not isinstance(saved_elapsed, (float, int)) or not math.isfinite(saved_elapsed):
                saved_elapsed = 0
            elapsed = (
                agent.tracer.elapsed if agent is not None else max(0, detail.elapsed, saved_elapsed)
            )
            busy = resource_busy(error)
            yielding = isinstance(error, TaskYield)
            if busy is not None or yielding:
                updated, reason = resource_wait_checkpoint(
                    detail.orchestration, settings,
                    retry_after=busy.retry_after if busy is not None else 1,
                    elapsed=elapsed, reason="stage_yield" if yielding else "provider_busy",
                )
            else:
                updated, reason = recovery_checkpoint(
                    detail.orchestration,
                    settings,
                    reason="attempt_timeout"
                    if isinstance(error, TimeoutError)
                    else "transport_error",
                    elapsed=elapsed,
                )
            if updated is None:
                return False, reason
            if agent is not None:
                updated.checkpoint["scratch"]["_runtime_metrics"].update(
                    total_tokens=agent.tracer.total_tokens,
                    estimated_tokens=agent.tracer.estimated_tokens,
                )
            state_key = "_resource_wait" if busy is not None or yielding else "_recovery"
            recovery = updated.checkpoint["scratch"][state_key]
            if not await ctx.repo.defer_run(
                run_id, updated, lease_owner=lease_owner, not_before=recovery["not_before"]
            ):
                # Cancellation wins a race with automatic recovery.
                if await ctx.repo.get_run_status(run_id) == "cancelling":
                    await persist_cancellation()
                return True, "not_active"
            event = Event(
                stage="ORCHESTRATOR",
                type="info",
                message=(
                    "阶段结果已保存，已让出执行机会，稍后继续"
                    if yielding else "正在等待供应商资源，已保存进度并安排继续执行"
                    if busy is not None
                    else "本次尝试中断，已保存进度并安排自动恢复"
                ),
                data={"status": "running", state_key.removeprefix("_"): recovery},
            )
            await ctx.repo.append_events(run_id, [event], lease_owner=lease_owner)
            hub.publish(event)
            return True, "scheduled"

        async def persist_cancellation() -> None:
            event = Event(
                stage="ORCHESTRATOR",
                type="cancelled",
                message="运行已取消",
                data={"status": "cancelled"},
            )
            hub.publish(event)
            try:
                await ctx.repo.append_events(run_id, [event], lease_owner=lease_owner)
            finally:
                await ctx.repo.set_status(run_id, "cancelled", lease_owner=lease_owner)

        try:
            current_settings = await effective_settings(settings, ctx.catalog)
            source_execution = resume_execution or initial_execution
            if source_execution is not None:
                restored = settings_for_resume(current_settings, source_execution)
                if (
                    current_settings.runtime_config_version
                    and restored.llm_base_url != current_settings.llm_base_url
                ):
                    raise ValueError("全局模型端点已变更，请重新创建研究以使用新配置")
                settings = restored
            else:
                settings = current_settings
            settings = resolved_settings(settings, workflow)
            if source_execution is None:
                initial_execution = create_initial_execution(
                    query,
                    workflow,
                    settings,
                    requested_workflow=requested_workflow,
                    execution_plan=execution_plan,
                )
                source_execution = initial_execution
            start_window(source_execution, settings.max_run_seconds, settings.max_task_seconds)
            await ctx.repo.save_orchestration(run_id, source_execution, lease_owner=lease_owner)
            artifact_store: ArtifactStore | None = self.ctx.artifact_store
            command_runner: CommandRunner | None = self.ctx.command_runner
            skill_resolver: SkillResolver | None = self.ctx.skill_resolver
            if artifact_store is None:
                scratch = source_execution.checkpoint.get("scratch", {}) if source_execution else {}
                root = Path(settings.artifact_root)
                if isinstance(scratch, dict) and scratch.get("_artifact_run_scoped"):
                    root = root / "runs" / run_id
                artifact_store = ArtifactStore(
                    root,
                    max_bytes=settings.artifact_max_bytes,
                    max_total_bytes=settings.artifact_total_bytes,
                    quota_root=settings.artifact_root,
                )
            if settings.orchestration_mode != "legacy":
                if settings.runner_enabled and command_runner is None:
                    command_runner = CommandRunner(
                        workspace_root=artifact_store.workspace_root,
                        allowed_operations=settings.runner_allowed_operations,
                        default_timeout_seconds=settings.runner_default_timeout,
                        max_output_bytes=settings.runner_max_output_bytes,
                        max_processes=settings.runner_max_processes,
                        isolation=settings.runner_isolation,
                        memory_bytes=settings.runner_memory_bytes,
                    )
                if skill_resolver is None:
                    skill_resolver = default_skill_resolver(Path.cwd())
                    self.ctx.skill_resolver = skill_resolver
            artifact_slug = None
            if settings.orchestration_mode != "legacy":
                source_execution = resume_execution or initial_execution
                checkpoint = source_execution.checkpoint if source_execution is not None else {}
                scratch = checkpoint.get("scratch", {}) if isinstance(checkpoint, dict) else {}
                if isinstance(scratch, dict) and isinstance(scratch.get("_artifact_slug"), str):
                    artifact_slug = scratch["_artifact_slug"]
                artifact_slug = artifact_slug or stable_slug(query)
            if lease_owner is not None:
                execution_task = asyncio.current_task()

                async def monitor_execution() -> None:
                    lease_confirmed_at = lease_baseline
                    next_renewal = time.monotonic() + _LEASE_RENEW_INTERVAL_SECONDS
                    while True:
                        await asyncio.sleep(
                            max(
                                0.0,
                                min(_CANCEL_POLL_SECONDS, next_renewal - time.monotonic()),
                            )
                        )
                        get_status = getattr(ctx.repo, "get_run_status", None)
                        if get_status is not None:
                            try:
                                status = await get_status(run_id)
                            except asyncio.CancelledError:
                                raise
                            except Exception:
                                logger.exception("run %s cancellation poll failed", run_id)
                            else:
                                if status == "cancelling":
                                    if execution_task is not None:
                                        execution_task.cancel()
                                    return
                        if time.monotonic() < next_renewal:
                            continue
                        try:
                            renewed = await ctx.repo.renew_lease(run_id, lease_owner)
                        except asyncio.CancelledError:
                            raise
                        except Exception:
                            # Infrastructure jitter is not proof of a lost lease.
                            # Keep executing while the confirmed lease is still
                            # comfortably valid and retry soon.
                            unconfirmed = time.monotonic() - lease_confirmed_at
                            if unconfirmed < _LEASE_TTL_SECONDS - _LEASE_EXPIRY_MARGIN_SECONDS:
                                logger.warning(
                                    "run %s lease renewal failed; retrying "
                                    "(%.0fs since last confirmed renewal)",
                                    run_id,
                                    unconfirmed,
                                    exc_info=True,
                                )
                                next_renewal = time.monotonic() + _LEASE_RENEW_RETRY_SECONDS
                                continue
                            logger.exception(
                                "run %s lease renewal kept failing until expiry", run_id
                            )
                            renewed = False
                        if renewed:
                            lease_confirmed_at = time.monotonic()
                            next_renewal = lease_confirmed_at + _LEASE_RENEW_INTERVAL_SECONDS
                            continue
                        hub.publish(
                            Event(
                                stage="ORCHESTRATOR",
                                type="info",
                                message="执行租约已失效，等待其他执行进程接管",
                                data={"status": "running", "reason": "lease_lost"},
                            )
                        )
                        if execution_task is not None:
                            execution_task.cancel()
                        return

                heartbeat_coro = monitor_execution()
                try:
                    heartbeat = asyncio.create_task(heartbeat_coro)
                except BaseException:
                    heartbeat_coro.close()
                    raise
            # 构造必须在 try 内：缺 API key 等构造期异常同样要走 finally 收尾，
            # 否则 EventHub 泄漏、SSE 订阅者永久挂起、run 卡死在 pending
            search_overlay = None
            source_scratch = (
                source_execution.checkpoint.get("scratch", {}) if source_execution else {}
            )
            if self.ctx.library is not None and isinstance(source_scratch, dict):
                project_id = source_scratch.get("project_id")
                project_owner_id = source_scratch.get("project_owner_id")
                if isinstance(project_id, str) and isinstance(project_owner_id, str):
                    from .library.search import ProjectCorpusSearch

                    search_overlay = ProjectCorpusSearch(
                        self.ctx.library, project_id, project_owner_id
                    )
            agent, search_tool = await self.build_agent(
                settings,
                repo=ctx.repo,
                run_id=run_id,
                workflow=workflow,
                requested_workflow=requested_workflow,
                resume_execution=resume_execution,
                initial_execution=initial_execution,
                lease_owner=lease_owner,
                artifact_store=artifact_store,
                command_runner=command_runner,
                skill_resolver=skill_resolver,
                artifact_slug=artifact_slug,
                execution_plan=execution_plan,
                search_overlay=search_overlay,
            )
            agent.managed_recovery = lease_owner is not None
            # 无论首轮或续跑，均让实时序号接在已落库事件（如 schedule_dispatch）之后，
            # 消除首帧 seq=0 碰撞与 Last-Event-ID 断线重连偏移。
            last_seq = await latest_event_seq(ctx.repo, run_id)
            if last_seq is not None:
                hub.prime_sequence([Event(seq=last_seq, stage="ORCHESTRATOR", type="info")])
            agent.tracer.add_sink(hub.publish)
            from .resume_window import remaining_seconds

            scratch = source_execution.checkpoint.get("scratch", {}) if source_execution else {}
            remaining = remaining_seconds(settings.max_run_seconds, agent.tracer.elapsed, scratch)
            async with asyncio.timeout(max(0, remaining)):
                await agent.run(query)
            status_reader = getattr(ctx.repo, "get_run_status", None)
            if status_reader is not None and await status_reader(run_id) == "cancelling":
                await persist_cancellation()
        except asyncio.CancelledError:
            # User cancellation is durable and terminal.  Process shutdown and
            # lease fencing leave the active state untouched so recovery can resume.
            get_status = getattr(ctx.repo, "get_run_status", None)
            status = await get_status(run_id) if get_status is not None else None
            if status == "cancelling":
                try:
                    await persist_cancellation()
                except Exception:
                    logger.exception("run %s failed to persist cancellation", run_id)
                return
            release_lease = False
            raise
        except LeaseLostError:
            # The successor owns durable state. Do not publish a task terminal
            # event or try to requeue an attempt whose fence has been revoked.
            release_lease = False
            hub.publish(
                Event(
                    stage="ORCHESTRATOR",
                    type="info",
                    message="执行权已交接，后续进度由接管进程继续提供",
                    data={"status": "running", "reason": "lease_lost"},
                )
            )
        except TimeoutError as exc:
            deferred, reason = await defer_failure(exc)
            if deferred:
                return
            event = Event(
                stage="ORCHESTRATOR",
                type="error",
                message="执行期限或自动恢复上限已到，已保留进度，需复核后继续",
                data={"status": "error", "reason": reason if lease_owner else "deadline_exceeded"},
            )
            hub.publish(event)
            try:
                await ctx.repo.append_events(run_id, [event], lease_owner=lease_owner)
            except Exception:
                logger.exception("run %s failed to persist deadline event", run_id)
            try:
                await ctx.repo.set_status(run_id, "error", lease_owner=lease_owner)
            except Exception:
                logger.exception("run %s failed to persist deadline status", run_id)
        except Exception as exc:
            deferred, reason = await defer_failure(exc)
            if deferred:
                return
            # run() 内部正常路径已 emit error 事件并置 status=error；
            # 落到这里的是构造期异常或落库自身失败，必须留痕并兜底状态
            logger.exception("run %s 执行失败", run_id)
            event = Event(
                stage="ORCHESTRATOR",
                type="error",
                message="运行已停止，已保留可用进度",
                data={"status": "error", "reason": reason},
            )
            hub.publish(event)
            try:
                await ctx.repo.append_events(run_id, [event], lease_owner=lease_owner)
            except Exception:
                logger.exception("run %s 兜底事件落库失败", run_id)
            try:
                await ctx.repo.set_status(run_id, "error", lease_owner=lease_owner)
            except Exception:
                logger.exception("run %s 兜底置 error 状态失败", run_id)
        finally:
            current_coordinator.reset(provider_token)

            async def cleanup_resources() -> None:
                if heartbeat is not None:
                    heartbeat.cancel()
                    try:
                        await asyncio.gather(heartbeat, return_exceptions=True)
                    except BaseException:
                        logger.exception("run %s lease heartbeat cleanup failed", run_id)
                if agent is not None:
                    try:
                        await agent.aclose()
                    except BaseException:
                        logger.exception("run %s 释放 LLM client 失败", run_id)
                if search_tool is not None:
                    try:
                        await search_tool.aclose()
                    except BaseException:
                        logger.exception("run %s 释放搜索 client 失败", run_id)
                # A successor may start as soon as this lease is released.
                # Close all attempt-owned resources before allowing that handoff.
                if lease_owner is not None and release_lease:
                    try:
                        await ctx.repo.release_lease(run_id, lease_owner)
                    except BaseException:
                        logger.exception("run %s release lease failed", run_id)

            # A second task.cancel() must not interrupt resource cleanup. Shielding
            # an independent task lets this task retain cancellation semantics while
            # cleanup runs to completion.
            cleanup_coro = cleanup_resources()
            try:
                cleanup_task = asyncio.create_task(cleanup_coro)
            except BaseException:
                # Event-loop shutdown or an injected scheduler failure must not
                # skip lease/client cleanup. Run it inline as the last resort.
                logger.exception("run %s failed to schedule resource cleanup", run_id)
                cleanup_coro.close()
                await cleanup_resources()
                ctx.close_hub(run_id, hub)
                raise
            cleanup_interrupted = False
            try:
                while not cleanup_task.done():
                    try:
                        await asyncio.shield(cleanup_task)
                    except asyncio.CancelledError:
                        cleanup_interrupted = True
                cleanup_task.result()
            except BaseException:
                logger.exception("run %s resource cleanup failed", run_id)
            finally:
                ctx.close_hub(run_id, hub)
            if cleanup_interrupted:
                raise asyncio.CancelledError
