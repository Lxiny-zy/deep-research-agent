"""FastAPI + SSE：实时观看多 Agent 协作 + 持久化历史与回放。

端点：
  GET  /                       前端入口（构建后的 SPA；开发期前端走 Vite dev server）
  GET  /healthz                健康检查（容器探针）
  POST /api/runs               创建研究（后台执行），返回 run_id
  GET  /api/runs               历史列表
  GET  /api/runs/{id}          单次详情（计划 + 结果 + 报告）
  GET  /api/runs/{id}/events   事件回放（一次性，支持 after_seq 增量）
  GET  /api/runs/{id}/stream   SSE：进行中实时推送 / 已结束回放 DB
  GET  /api/research?q=        创建持久化运行并转发 SSE（向后兼容）

启动：uvicorn deep_research.api:app
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import mimetypes
import os
import re
import sys
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from functools import lru_cache
from importlib.metadata import PackageNotFoundError, distribution
from pathlib import Path
from typing import Any, Literal, cast
from urllib.parse import quote
from uuid import uuid4

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import (
    AliasChoices,
    BaseModel,
    Field,
    ValidationError,
    field_validator,
)
from starlette.types import Scope

from . import runtime_config
from .access import Principal
from .agents.intent_router import (
    INTENT_POLICY_KEY,
    INTENT_ROUTE_KEY,
    INTENT_SCRATCH_KEY,
    INTENT_SUB_QUESTION_KEY,
)
from .artifact_lifecycle import cleanup_artifacts
from .blocking import run_blocking
from .catalog.repository import CatalogRepository
from .config import Settings
from .config_service import (
    ConfigConflictError,
    ConfigStore,
    effective_settings,
    sync_effective_settings,
)
from .execution import (
    ExecutionContext,
    RunExecutor,
    build_demo_backends,
    demo_fake_backends_enabled,
    validate_runtime_provider_url,
)
from .execution import (
    settings_for_resume as _settings_for_resume,
)
from .http.admission import (
    RunAdmission,
    RunAdmissionLease,
    RunAdmissionLimit,  # noqa: F401  经 api 命名空间再导出，保持既有调用方与测试不变
)
from .http.admission import (
    _acquire_run_slot as _acquire_run_slot,  # compatibility helpers; HTTP admission is durable
)
from .http.admission import (
    _run_admission as _run_admission,
)
from .http.auth import principal_for, require_api_key
from .http.errors import install_error_handlers
from .http.paper_input import QUESTION_LIMIT, PaperInput
from .http.sse import (
    _SSE_EVENT_BATCH_SIZE,  # noqa: F401  经 api 命名空间再导出（既有测试依赖）
    _stream_run_sse,
)
from .http.user_text import clean_question
from .intent import readiness as readiness_module
from .intent.cascade import IntentCascade
from .intent.readiness import MAX_CLARIFY_ROUNDS
from .intent.routing import RoutingPlan, preroute_workflow
from .intent.types import ConversationTurn, IntentDecision, IntentSlots
from .llm import LLM
from .metrics import metrics
from .models import RunManifest
from .observability import Event, EventHub, Tracer
from .orchestration import WorkflowRun
from .orchestrator import (
    DeepResearchAgent,
    create_initial_execution,
    snapshot_catalog_for_execution,
)
from .persistence.db import make_engine, make_sessionmaker, prepare_sqlite_schema
from .persistence.repository import (
    RUN_ACTIVE_STATUSES,
    IdempotencyConflictError,
    ResearchRepository,
    RunDetail,
    RunHasActiveChildren,
    RunQueueFullError,
    RunQuotaExceeded,
    RunSummary,
    TagCount,
)
from .persistence.sql_repository import SqlRepository
from .planner_runtime import coerce_execution_plan
from .provider_limits import coordinator_for, current_coordinator, provider_scope
from .report import (
    ChartDataError,
    CsvTableNotFoundError,
    CsvTableSelectionError,
    ExportProfile,
    LatexExportUnavailable,
    LatexRenderError,
    LatexTemplateName,
    PdfExportUnavailable,
    PdfRenderError,
    ReportDocument,
    XlsxDependencyError,
    XlsxTableNotFoundError,
    XlsxTableSelectionError,
    assemble_document,
)
from .report.service import ReportNotFoundError, ReportService
from .report.service import requires_corroboration as _run_requires_corroboration
from .reproducibility import RUN_MANIFEST_CHECKPOINT_KEY, quality_metrics
from .security import ProviderURLPolicyError, validate_provider_url_resolved
from .tools.base import SearchTool
from .workbench.dataset_merge import DatasetMerge

logger = logging.getLogger(__name__)

_LEASE_RENEW_INTERVAL_SECONDS = 60.0
_CANCEL_POLL_SECONDS = 0.5
_RECOVERY_INTERVAL_SECONDS = 30.0
_RECOVERY_PAGE_SIZE = 1000
_RUN_DETAIL_EVENT_LIMIT = 2000
# 装配报告文档时取的事件上限。比详情用的上限更宽：source_policy 拦截数是安全
# 指标，被截断会让它偏小，而偏小的安全数字比明确缺失更糟。
_DOCUMENT_EVENT_LIMIT = 20000
_REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9._:-]{1,128}")


# 优先用构建后的 SPA（frontend/dist/index.html）；否则回退到内置静态单页 Demo（frontend/index.html）
def _bundle_root() -> Path:
    """Return the project root in source mode, or PyInstaller data root when frozen."""
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)  # type: ignore[attr-defined]
    return Path(__file__).resolve().parents[1]


def _frontend_paths() -> tuple[Path, Path]:
    """Locate SPA assets in source, frozen, or installed-wheel layouts."""
    bundle_frontend = _bundle_root() / "frontend"
    source_dist = bundle_frontend / "dist"
    if (source_dist / "index.html").is_file():
        return source_dist / "index.html", bundle_frontend / "index.html"

    candidates = [Path(sys.prefix) / "share" / "deep-research-agent" / "frontend"]
    try:
        installed = distribution("deep-research-agent")
    except PackageNotFoundError:
        installed = None
    if installed is not None:
        for entry in installed.files or ():
            if entry.as_posix().endswith("share/deep-research-agent/frontend/index.html"):
                candidates.append(Path(str(installed.locate_file(entry))).parent)
                break
    for candidate in candidates:
        index = candidate / "index.html"
        if index.is_file():
            return index, index
    return source_dist / "index.html", bundle_frontend / "index.html"


_FRONTEND_DIST, _FRONTEND_INDEX = _frontend_paths()


class ResearchParams(BaseModel):
    """per-run 研究参数覆盖（缺省字段沿用服务端 Settings）。"""

    max_sub_questions: int | None = Field(default=None, ge=1, le=12)
    max_rounds: int | None = Field(default=None, ge=0, le=5)
    max_concurrency: int | None = Field(default=None, ge=1, le=16)
    results_per_search: int | None = Field(default=None, ge=1, le=15)
    require_corroboration: bool | None = None
    max_run_seconds: int | None = Field(default=None, ge=0, le=86_400)


class DatasetSource(BaseModel):
    filename: str = Field(default="", max_length=300)
    sheet: str = Field(default="", max_length=120)
    # 上传解析时计算的原文件字节摘要；不等同于选中/合并后的分析文本摘要。
    file_sha256: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    input_sha256: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class CreateRunRequest(PaperInput):
    query: str = Field(
        default="",
        validate_default=True,
        max_length=QUESTION_LIMIT,
        description="研究要求。论文任务有 paper_text 正文或已解析附件时可留空。",
    )
    project_id: str | None = Field(default=None, max_length=36)
    params: ResearchParams | None = None
    # Optional trusted planner document. ``plan`` remains an input alias for
    # clients using the extracted Vela terminology.
    execution_plan: dict[str, Any] | str | None = Field(
        default=None,
        validation_alias=AliasChoices("execution_plan", "plan"),
    )
    workflow: str | None = Field(default=None, max_length=64)  # 任务流程选择；None＝默认 deep
    # 科研任务模板（见 workbench/templates.py）。给定模板时它决定工作流与交付契约，
    # 并把规整后的任务契约写入初始 checkpoint；与 workflow 同时给出时以模板为准。
    template: str | None = Field(default=None, max_length=40)
    # 研究策略（none / quick / deep）：任务「怎么找证据」。与模板组合决定工作流；
    # 缺省取模板的默认策略。深度检索只是一种策略，不再是独立的任务类型。
    strategy: Literal["none", "quick", "deep"] | None = None
    # 模板为数据分析时可附带的表格数据（CSV/TSV 文本）；其它模板忽略。
    dataset: str | None = Field(default=None, max_length=2_000_000)
    # 表格来自哪个文件、哪张工作表（由 POST /api/datasets 解析得到）；行列数由服务端重算
    dataset_source: DatasetSource | None = None
    dataset_merge: DatasetMerge | None = None
    # 没有数据时，用户主动选择用合成示例演示分析流程；不选则缺数据直接拒绝
    demo_data: bool = False
    # 已解析的上传文件（由 POST /api/attachments 返回，前端原样提交）。模型会先阅读这些
    # 文件再检索；片段随任务冻结进 checkpoint，与检索来源走同一套逐字核验。
    attachments: list[dict[str, Any]] = Field(default_factory=list, max_length=8)
    # 研究档位（light / standard / deep）：一组运行上限的快捷选择，显式 params 优先。
    tier: Literal["light", "standard", "deep"] | None = None
    # 多轮上下文由客户端携带，服务端不存会话：run 之间无状态是这个系统的既有性质
    # （崩溃恢复、租约 fencing、回放都建立在「一个 run 自包含」之上）；加一张会话表
    # 会把这些不变量全部拖进多轮语义里。限长 6 轮：消解只依赖最近的话题焦点。
    history: list[ConversationTurn] = Field(default_factory=list, max_length=6)
    # 客户端声明已走过 /api/intent/assess 的澄清循环（含用户显式点「直接研究」）。
    # 置位后本次创建不再复核澄清——否则用户刚跳过追问就被 422 打回，「直接研究」
    # 成了死胡同。真实性无法验证，但谎报的后果只是少一次追问建议；风险门禁
    # 不看这个字段，拒识照常拦截。
    clarified: bool = False

    @field_validator("query")
    @classmethod
    def _clean_query(cls, value: str) -> str:
        return clean_question(value)


class CreateRunResponse(BaseModel):
    run_id: str


class CancelRunResponse(BaseModel):
    run_id: str
    status: str


class AssessRequest(BaseModel):
    """澄清循环的一轮输入。服务端不存任何东西——累积的答案由客户端携带，
    因此同样的请求体永远得到同样的判定（与 ``CreateRunRequest.history`` 同源的原则）。
    """

    query: str = Field(min_length=1, max_length=2000)
    # 已经问出来的答案。本质就是槽位值（选了「性能与效率」= aspects），
    # 因此直接复用 IntentSlots，不另造类型。
    answers: IntentSlots = Field(default_factory=IntentSlots)
    # 已经问过几轮。客户端可篡改，但每轮成本极低且有独立限流，
    # 为此引入服务端状态不划算。
    round: int = Field(0, ge=0, le=MAX_CLARIFY_ROUNDS)
    history: list[ConversationTurn] = Field(default_factory=list, max_length=6)
    # 用户显式跳过追问（点了「直接研究」）。服务端仍要把已答槽位合成进最终
    # 问题——跳过的是**后续追问**，不是已经给过的答案；风险门禁也照常跑。
    skip: bool = False

    @field_validator("query")
    @classmethod
    def _clean_query(cls, value: str) -> str:
        return clean_question(value)


class AssessResponse(BaseModel):
    ready: bool
    # ready 时前端拿它去建 run：由服务端合成，前端不参与拼接。
    resolved_query: str = ""
    question: str = ""
    options: list[str] = Field(default_factory=list)
    gap: str = "none"
    # 安全拦截：前端照常走 create_run，让拒识留下审计痕迹。
    blocked: bool = False
    intent: str = ""
    reason: str = ""


class TagsUpdate(BaseModel):
    tags: list[str] = Field(default_factory=list, max_length=20)

    @field_validator("tags")
    @classmethod
    def _clean(cls, v: list[str]) -> list[str]:
        # 去空白、丢空串、去重、截断到 64 字（与 ORM run_tag.tag 长度一致）
        out: list[str] = []
        for raw in v:
            t = raw.strip()[:64]
            if t and t not in out:
                out.append(t)
        return out


class BatchDeleteRequest(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=200)


class BatchDeleteResponse(BaseModel):
    deleted: int
    skipped: int  # 进行中、跳过删除的数量
    deleted_ids: list[str] = Field(default_factory=list)


class ConfigView(BaseModel):
    """GET /api/config 响应：密钥脱敏，只透露是否已设置 + 尾部 hint。"""

    llm_model: str
    llm_base_url: str | None
    llm_api_key_set: bool
    llm_api_key_hint: str
    tavily_api_key_set: bool
    tavily_api_key_hint: str
    brave_api_key_set: bool = False
    brave_api_key_hint: str = ""
    serper_api_key_set: bool
    serper_api_key_hint: str
    xai_api_key_set: bool
    xai_api_key_hint: str
    search_backends: tuple[str, ...]
    search_profile_ids: tuple[str, ...] = ()
    max_sub_questions: int
    max_rounds: int
    max_concurrency: int
    provider_max_concurrency: int = 2
    results_per_search: int
    fulltext_enabled: bool
    fulltext_max_chars: int
    require_corroboration: bool
    request_timeout: float
    max_run_seconds: int
    # 交付质量策略（全部字段带默认值，见 workbench/quality.py）
    quality: dict[str, Any] = Field(default_factory=dict)
    access: dict[str, str] = Field(default_factory=dict)
    version: int = 0


class ConfigUpdate(BaseModel):
    """PUT /api/config 请求：全部可选，仅覆盖显式提供的字段。

    密钥空/省略＝保持不变（避免脱敏表单回写清空）；llm_base_url 显式空串＝清空。
    """

    llm_model: str | None = Field(default=None, min_length=1, max_length=100)
    llm_base_url: str | None = Field(default=None, max_length=500)
    llm_api_key: str | None = Field(default=None, max_length=500)
    tavily_api_key: str | None = Field(default=None, max_length=500)
    brave_api_key: str | None = Field(default=None, max_length=500)
    serper_api_key: str | None = Field(default=None, max_length=500)
    xai_api_key: str | None = Field(default=None, max_length=500)
    search_backends: list[str] | None = Field(default=None, min_length=1, max_length=6)
    search_profile_ids: list[str] | None = Field(default=None, max_length=12)
    max_sub_questions: int | None = Field(default=None, ge=1, le=12)
    max_rounds: int | None = Field(default=None, ge=0, le=5)
    max_concurrency: int | None = Field(default=None, ge=1, le=16)
    provider_max_concurrency: int | None = Field(default=None, ge=1, le=32)
    results_per_search: int | None = Field(default=None, ge=1, le=15)
    fulltext_enabled: bool | None = None
    fulltext_max_chars: int | None = Field(default=None, ge=1, le=200_000)
    require_corroboration: bool | None = None
    request_timeout: float | None = Field(default=None, gt=0, le=600)
    max_run_seconds: int | None = Field(default=None, ge=0, le=86_400)
    # 交付质量策略的部分字段：与当前值合并，未给出的字段保持不变
    quality: dict[str, Any] | None = None
    version: int | None = Field(default=None, ge=0)

    @field_validator(
        "llm_model",
        "max_sub_questions",
        "max_rounds",
        "max_concurrency",
        "provider_max_concurrency",
        "results_per_search",
        "fulltext_enabled",
        "fulltext_max_chars",
        "require_corroboration",
        "request_timeout",
        "max_run_seconds",
        "quality",
        mode="before",
    )
    @classmethod
    def reject_null_non_nullable_fields(cls, value: object) -> object:
        # 显式 null 非法：这些字段没有「清空」语义，None 一旦进 overrides 会污染持久化配置
        if value is None:
            raise ValueError("field cannot be null; omit it to keep the current value")
        return value


def _settings_for(base: Settings, params: ResearchParams | None) -> Settings:
    """把 per-run 覆盖合并进基础 Settings（仅覆盖显式提供的字段）。"""
    if params is None:
        return base
    overrides = {k: v for k, v in params.model_dump().items() if v is not None}
    return replace(base, **overrides) if overrides else base


def _run_request_hash(request: CreateRunRequest) -> str:
    fields = request.model_dump(mode="json")
    if request.paper_text is None:
        fields.pop("paper_text", None)  # preserve identities of pre-existing submissions
    if request.dataset_merge is None:
        fields.pop("dataset_merge", None)
    if isinstance(fields.get("dataset_source"), dict):
        for key in ("file_sha256", "input_sha256"):
            if fields["dataset_source"].get(key) is None:
                fields["dataset_source"].pop(key, None)
    payload = json.dumps(
        fields,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _workflow_consumes_library(definition: dict[str, Any]) -> bool:
    """Check executable roles, including graph nodes and dynamic research steps."""
    from .orchestrator import workflow_catalog_roles
    from .workflow import Workflow

    workflow = Workflow.model_validate(definition)
    if workflow.nodes:
        # Graph execution supersedes the legacy flat steps kept for compatibility.
        workflow = workflow.model_copy(update={"steps": []})
    return "researcher" in workflow_catalog_roles(workflow)


def _checked_dataset(contract: Any, submitted: str) -> Any:
    """数据分析任务建 run 前校验数据：缺数据、超长或无法解析都直接 422，不截断、不代换。

    通过时把服务端重算的行数与列类型写进契约的数据来源，报告据此注明数据出处。
    """
    from .workbench.analysis import DatasetError
    from .workbench.contract import DATASET_MAX_CHARS
    from .workbench.datasets import profile_csv

    if len(submitted.strip()) > DATASET_MAX_CHARS:
        raise HTTPException(
            422,
            {
                "code": "dataset_too_large",
                "message": f"数据超过 {DATASET_MAX_CHARS:,} 字符上限，请先抽样或聚合后再上传",
            },
        )
    if not contract.dataset_csv:
        if contract.demo_data:
            return contract
        raise HTTPException(
            422,
            {
                "code": "dataset_required",
                "message": "请上传 CSV / TSV / XLSX 表格或粘贴数据；只想看流程可选择示例数据演示",
            },
        )
    try:
        profile = profile_csv(contract.dataset_source.get("sheet", ""), contract.dataset_csv)
    except DatasetError as exc:
        raise HTTPException(422, {"code": "dataset_invalid", "message": str(exc)}) from exc
    input_sha256 = profile.profile()["input_sha256"]
    declared = contract.dataset_source.get("input_sha256")
    if declared and declared != input_sha256:
        raise HTTPException(
            422,
            {
                "code": "dataset_source_mismatch",
                "message": "数据与所选来源不一致，请重新上传或预览合并",
            },
        )
    source = {
        "filename": str(contract.dataset_source.get("filename", "")),
        "sheet": str(contract.dataset_source.get("sheet", "")),
        "rows": profile.rows,
        "columns": profile.columns,
        "input_sha256": input_sha256,
    }
    if contract.dataset_source.get("file_sha256"):
        source["file_sha256"] = contract.dataset_source["file_sha256"]
    if contract.dataset_source.get("merge"):
        source["merge"] = contract.dataset_source["merge"]
    return contract.model_copy(update={"dataset_source": source})


def _close_live_hub(app: FastAPI, run_id: str, hub: EventHub | None = None) -> None:
    """Close a run's SSE hub and remove only that exact registration."""
    target = hub if hub is not None else app.state.live.get(run_id)
    if target is None:
        return
    target.close()
    if app.state.live.get(run_id) is target:
        app.state.live.pop(run_id, None)


async def _settle_prestart_cancellation(
    app: FastAPI,
    run_id: str,
    lease_owner: str | None,
    hub: EventHub | None,
) -> None:
    """Settle and release a task cancelled before normal cleanup completed.

    Cancelling a freshly-created asyncio task can prevent ``_execute`` from
    entering its ``try/finally`` block at all.  The done callback invokes this
    durable fallback; normally ``_execute`` has already released the lease and
    changed the status to ``cancelled``, making those operations no-ops.
    """
    repo: ResearchRepository = app.state.repo
    try:
        try:
            status = await repo.get_run_status(run_id)
            attempt = await repo.get_run_attempt(run_id) or 1
        except Exception:
            logger.exception("run %s failed to inspect cancelled task state", run_id)
            return
        if status != "cancelling":
            return
        event = Event(
            attempt=attempt,
            stage="ORCHESTRATOR",
            type="cancelled",
            message="运行已取消",
            data={"status": "cancelled"},
        )
        published = event
        try:
            stored = await repo.append_events(run_id, [event], lease_owner=lease_owner)
            if stored:
                published = stored[0]
        except Exception:
            logger.exception("run %s failed to persist pre-start cancellation event", run_id)
        try:
            await repo.set_status(run_id, "cancelled", lease_owner=lease_owner)
        except Exception:
            logger.exception("run %s failed to persist pre-start cancellation status", run_id)
            return
        if hub is not None:
            hub.publish(published)
    except Exception:
        logger.exception("run %s pre-start cancellation fallback failed", run_id)
    finally:
        # A shutdown cancellation may leave the durable status active rather
        # than ``cancelling``. It is intentionally recoverable, but the dead
        # worker must still give up its lease immediately instead of waiting
        # for the TTL to expire.
        if lease_owner is not None:
            try:
                await repo.release_lease(run_id, lease_owner)
            except Exception:
                logger.exception("run %s failed to release cancelled task lease", run_id)
        if hub is not None:
            _close_live_hub(app, run_id, hub)


def _track_run_task(
    app: FastAPI,
    run_id: str,
    task: asyncio.Task[None],
    *,
    lease_owner: str | None = None,
    admission: RunAdmissionLease | None = None,
) -> None:
    """Keep strong references and a direct run-to-task cancellation index."""
    tasks: set[asyncio.Task[None]] = app.state.tasks
    stored_run_tasks: object = getattr(app.state, "run_tasks", None)
    if stored_run_tasks is None:
        run_tasks: dict[str, asyncio.Task[None]] = {}
        app.state.run_tasks = run_tasks
    else:
        run_tasks = cast(dict[str, asyncio.Task[None]], stored_run_tasks)
    tasks.add(task)
    run_tasks[run_id] = task
    live: dict[str, EventHub] = getattr(app.state, "live", {})
    tracked_hub = live.get(run_id)

    def discard(done: asyncio.Task[None]) -> None:
        tasks.discard(done)
        if run_tasks.get(run_id) is done:
            run_tasks.pop(run_id, None)
        if admission is not None:
            admission.release()
        requested_cancellations: set[str] = getattr(app.state, "cancellation_requested", set())
        cancellation_requested = run_id in requested_cancellations
        if cancellation_requested:
            requested_cancellations.discard(run_id)
        if done.cancelled() and (tracked_hub is None or live.get(run_id) is tracked_hub):
            # RunExecutor closes its own exact hub after cleanup. A cancelled
            # task whose hub is gone already entered that cleanup; preserve its
            # lease TTL on shutdown rather than running the pre-start fallback.
            cleanup_coro = _settle_prestart_cancellation(app, run_id, lease_owner, tracked_hub)
            try:
                cleanup = done.get_loop().create_task(cleanup_coro)
            except BaseException:
                cleanup_coro.close()
                logger.exception("run %s failed to schedule pre-start cancellation cleanup", run_id)
            else:
                cleanup_tasks: set[asyncio.Task[None]] = getattr(app.state, "cleanup_tasks", set())
                if not hasattr(app.state, "cleanup_tasks"):
                    app.state.cleanup_tasks = cleanup_tasks
                tasks.add(cleanup)
                cleanup_tasks.add(cleanup)

                def discard_cleanup(completed: asyncio.Task[None]) -> None:
                    tasks.discard(completed)
                    cleanup_tasks.discard(completed)

                cleanup.add_done_callback(discard_cleanup)

    task.add_done_callback(discard)


def _mask_secret(secret: str) -> str:
    """密钥脱敏：只露尾 4 位（不足 4 位整体视为短密钥，仍只露尾部）。"""
    if not secret:
        return ""
    tail = secret[-4:] if len(secret) >= 4 else secret
    return f"…{tail}"


def _sanitized_overrides(overrides: dict) -> dict:
    """丢弃 overrides 中非法的 None 值（llm_base_url 除外：None＝清空回默认端点）。

    兜底旧版本可能写坏的持久化文件：None 覆盖到 Settings 会让 ConfigView 构造失败。
    """
    return {k: v for k, v in overrides.items() if v is not None or k == "llm_base_url"}


def _config_lock(request: Request) -> asyncio.Lock:
    """Return the per-process lock used for runtime configuration updates."""
    lock = getattr(request.app.state, "config_lock", None)
    if lock is None:
        lock = asyncio.Lock()
        request.app.state.config_lock = lock
    return cast(asyncio.Lock, lock)


def _config_view(s: Settings) -> ConfigView:
    return ConfigView(
        llm_model=s.llm_model,
        llm_base_url=s.llm_base_url,
        llm_api_key_set=bool(s.llm_api_key),
        llm_api_key_hint=_mask_secret(s.llm_api_key),
        tavily_api_key_set=bool(s.tavily_api_key),
        tavily_api_key_hint=_mask_secret(s.tavily_api_key),
        brave_api_key_set=bool(s.brave_api_key),
        brave_api_key_hint=_mask_secret(s.brave_api_key),
        serper_api_key_set=bool(s.serper_api_key),
        serper_api_key_hint=_mask_secret(s.serper_api_key),
        xai_api_key_set=bool(s.xai_api_key),
        xai_api_key_hint=_mask_secret(s.xai_api_key),
        search_backends=s.search_backends,
        search_profile_ids=s.search_profile_ids,
        max_sub_questions=s.max_sub_questions,
        max_rounds=s.max_rounds,
        max_concurrency=s.max_concurrency,
        provider_max_concurrency=s.provider_max_concurrency,
        results_per_search=s.results_per_search,
        fulltext_enabled=s.fulltext_enabled,
        fulltext_max_chars=s.fulltext_max_chars,
        require_corroboration=s.require_corroboration,
        request_timeout=s.request_timeout,
        max_run_seconds=s.max_run_seconds,
        quality=_quality_view(s),
    )


def _quality_view(s: Settings) -> dict[str, Any]:
    from .workbench.quality import policy_from

    return policy_from(s).model_dump()


def _merge_quality(current: Settings, patch: dict[str, Any]) -> dict[str, Any]:
    """部分更新质量策略：与当前生效值合并后整体校验（越界值 422）。"""
    from .workbench.quality import QualityPolicy, policy_from

    merged = {**policy_from(current).model_dump(), **patch}
    return QualityPolicy.model_validate(merged).model_dump()


async def _validate_runtime_provider_url(settings: Settings) -> None:
    await validate_runtime_provider_url(settings)


class _RateLimiter:
    """每 IP 滑动窗口限流（进程内）。只挡「触发 LLM 调用」的昂贵端点。"""

    # key 总量上限：超过即全量清理过期条目，防止海量来源 IP 让 _hits 无界增长
    _MAX_KEYS = 10_000

    def __init__(self, max_calls: int, window_seconds: float) -> None:
        self.max_calls = max_calls
        self.window = window_seconds
        self._hits: dict[str, list[float]] = {}

    def check(self, key: str) -> bool:
        now = time.monotonic()
        hits = [t for t in self._hits.get(key, []) if now - t < self.window]
        if len(hits) >= self.max_calls:
            # Refresh insertion order so capacity eviction retains recently
            # active clients.
            self._hits.pop(key, None)
            self._hits[key] = hits
            return False
        hits.append(now)
        self._hits.pop(key, None)
        self._hits[key] = hits
        if len(self._hits) > self._MAX_KEYS:
            self._prune(now)
        return True

    def _prune(self, now: float) -> None:
        """删除窗口内已无命中的 key（含清理后变空的条目），回收内存。"""
        for stale_key in list(self._hits):
            live = [t for t in self._hits[stale_key] if now - t < self.window]
            if live:
                self._hits[stale_key] = live
            else:
                del self._hits[stale_key]
        # Every key can remain live for the full window. Enforce the advertised
        # cap even when expiry cannot reclaim entries; check() refreshes dict
        # order on access, so the oldest entry is the least recently used one.
        while len(self._hits) > self._MAX_KEYS:
            del self._hits[next(iter(self._hits))]


_run_limiter = _RateLimiter(max_calls=10, window_seconds=60.0)
# Explicit contextual lookups and page translations must not spend the research-creation allowance.
_reader_lookup_limiter = _RateLimiter(max_calls=10, window_seconds=60.0)
_reader_translate_limiter = _RateLimiter(max_calls=15, window_seconds=60.0)
# 澄清判定独立限流：一次澄清循环最多 3 轮，与建 run 共用配额的话，
# 用户问三个问题就能把 10 次/分钟的建 run 额度耗掉大半。这条路径只跑
# 规则 + 本地模型（零 token、毫秒级），配额可以宽得多。
_assess_limiter = _RateLimiter(max_calls=30, window_seconds=60.0)


def _rate_limit_key(request: Request) -> str:
    """限流 key：默认直连对端 IP；信任代理时优先取其覆盖写入的 X-Real-IP。

    开关直读环境变量（部署拓扑属性，不进 config.Settings 的研究行为配置）。
    默认关闭：直连部署下该头可被客户端伪造，信任它等于放开限流。
    """
    if os.environ.get("APP_TRUST_PROXY", "").strip().lower() in {"1", "true", "yes"}:
        real_ip = request.headers.get("x-real-ip", "").strip()
        if real_ip:
            return real_ip
        forwarded = request.headers.get("x-forwarded-for", "")
        first_hop = forwarded.split(",")[0].strip() if forwarded else ""
        if first_hop:
            return first_hop
    return request.client.host if request.client else "unknown"


def _request_id(request: Request) -> str:
    """Use a safe upstream correlation id or create one for this request."""
    candidate = request.headers.get("x-request-id", "").strip()
    if _REQUEST_ID_PATTERN.fullmatch(candidate):
        return candidate
    return uuid4().hex


def _route_label(request: Request) -> str:
    route = request.scope.get("route")
    path = getattr(route, "path", None)
    if isinstance(path, str) and path:
        return path
    return "__unmatched__"


async def _check_rate_limit(request: Request) -> None:
    if not await _shared_rate_limit(request, "create", _run_limiter):
        raise HTTPException(status_code=429, detail="too many requests, slow down")


async def _check_assess_rate_limit(request: Request) -> None:
    if not await _shared_rate_limit(request, "assess", _assess_limiter):
        raise HTTPException(status_code=429, detail="too many requests, slow down")


async def _admit_reader_lookup(request: Request) -> None:
    if not await _shared_rate_limit(request, "reader-lookup", _reader_lookup_limiter):
        raise HTTPException(
            429, {"code": "reader_lookup_busy", "message": "请求过于频繁，请稍后再试。"}
        )


async def _admit_reader_translate(request: Request) -> None:
    if not await _shared_rate_limit(request, "reader-translate", _reader_translate_limiter):
        raise HTTPException(
            429,
            {"code": "reader_translation_busy", "message": "整页翻译请求过于频繁，请稍后再试。"},
        )


async def _shared_rate_limit(request: Request, action: str, limiter: _RateLimiter) -> bool:
    coordinator = current_coordinator.get()
    principal = principal_for(request)
    identity = principal.id if principal.id != "local" else _rate_limit_key(request)
    if coordinator is None:
        return limiter.check(identity)
    return await coordinator.admit_request(
        f"{action}:{identity}", limit=limiter.max_calls, window=limiter.window
    )


async def _recover_orphaned_runs(app: FastAPI, settings: Settings) -> None:
    """Wake the durable consumer; recovery must never bypass fair admission."""
    consumer = getattr(app.state, "inline_worker", None)
    if consumer is not None:
        consumer.settings = settings
        consumer.wake()


async def _recovery_loop(app: FastAPI) -> None:
    while True:
        await asyncio.sleep(_RECOVERY_INTERVAL_SECONDS)
        try:
            await _recover_orphaned_runs(app, app.state.settings)
            await cleanup_artifacts(app.state.repo, app.state.settings)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("周期恢复未完成任务失败")


async def _shutdown_application(
    app: FastAPI,
    settings: Settings,
    engine: Any,
    *,
    render_dispatcher: asyncio.Task | None = None,
    render_service: Any = None,
    recovery_task: asyncio.Task | None = None,
    inline_task: asyncio.Task | None = None,
    inline_worker: Any = None,
) -> None:
    from .shutdown import cancel, wait_until
    from .worker import _CLEANUP_SECONDS

    deadline = time.monotonic() + settings.worker_shutdown_grace_seconds + _CLEANUP_SECONDS
    if inline_worker is not None:
        inline_worker.request_stop(reason="api_shutdown")
        deadline = min(deadline, inline_worker.shutdown_deadline)
    running = set(inline_worker._running) if inline_worker is not None else set()
    cleanup: set[asyncio.Task] = getattr(app.state, "cleanup_tasks", set())
    tasks = set(getattr(app.state, "tasks", set())) - running - set(cleanup)
    tasks.update(getattr(app.state, "qa_tasks", set()))
    tasks.update(task for task in (render_dispatcher, recovery_task) if task is not None)
    # Initiate every shutdown phase before waiting for any one of them. A stuck
    # dispatcher must not postpone cancellation of QA or native render work.
    cancel(tasks)
    if inline_task is not None:
        tasks.add(inline_task)
    if render_service is not None:
        tasks.add(asyncio.create_task(render_service.close(deadline=deadline)))
    pending = await wait_until(tasks, deadline)
    cancel(pending)
    # A producer's cancellation handler can register a worker, whose own done
    # callback can register resource cleanup. Re-snapshot every registry after
    # each wave; one initial task snapshot misses these descendants entirely.
    observed = set(tasks)
    while True:
        await asyncio.sleep(0)
        cleanup = set(getattr(app.state, "cleanup_tasks", set()))
        registered = (
            set(getattr(app.state, "tasks", set()))
            | set(getattr(app.state, "qa_tasks", set()))
            | cleanup
        )
        late = registered - observed
        if not late:
            break
        observed.update(late)
        # Lease/client cleanup gets its remaining cooperative budget. Newly
        # handed-off work is stopped immediately and cannot get a fresh grace.
        cancel(late - cleanup)
        pending.update(await wait_until(late, deadline))
        cancel(pending)
        if time.monotonic() >= deadline:
            break
    disposal = asyncio.create_task(engine.dispose())
    pending.update(await wait_until({disposal}, deadline))
    cancel(pending)
    pending = {task for task in pending if not task.done()}
    disposal_error = disposal.exception() if disposal.done() and not disposal.cancelled() else None
    app.state.shutdown_incomplete = (
        bool(pending)
        or bool(inline_worker is not None and inline_worker.requires_hard_exit)
        or bool(render_service is not None and render_service.requires_hard_exit)
        or disposal_error is not None
    )
    if app.state.shutdown_incomplete:
        logger.error(
            "API shutdown incomplete; supervisor termination required; "
            "unfinished leases remain recoverable"
        )
    if disposal_error is not None:
        raise disposal_error


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = Settings()
    # 叠加前端持久化的全局配置；内容损坏/非法回退，权限与 I/O 错误 fail-fast。
    overrides = _sanitized_overrides(runtime_config.load_overrides())
    if overrides:
        try:
            settings = runtime_config.apply_overrides(settings, overrides)
        except Exception:
            logger.exception("应用持久化配置失败，回退到环境变量配置")
    settings.validate_deployment()
    await _validate_runtime_provider_url(settings)
    engine = make_engine(settings.database_url)
    recovery_task: asyncio.Task[None] | None = None
    inline_task: asyncio.Task[None] | None = None
    inline_worker = None
    render_dispatcher: asyncio.Task[None] | None = None
    render_service = None
    try:
        # SQLite 本地启动也准备 schema，避免旧 create_all 库升级后缺列；
        # PostgreSQL 由 entrypoint 迁移。
        if settings.database_url.startswith("sqlite"):
            await prepare_sqlite_schema(engine, settings.database_url)
        app.state.settings = settings
        app.state.engine = engine
        sessions = make_sessionmaker(engine)
        app.state.repo = SqlRepository(sessions)
        app.state.catalog = CatalogRepository(sessions)  # 角色广场 catalog 仓储
        from .library.repository import SqlLibraryRepository

        app.state.library = SqlLibraryRepository(sessions)
        from .workbench.qa_store import SqlQaStore

        app.state.qa_store = SqlQaStore(sessions)
        settings = await effective_settings(settings, app.state.catalog)
        if settings.runtime_config_version == 0 and isinstance(
            getattr(app.state.catalog, "config_store", None), ConfigStore
        ):
            try:
                settings = await app.state.catalog.config_store.save(settings, expected_version=0)
            except ConfigConflictError:
                settings = await effective_settings(settings, app.state.catalog)
        await _validate_runtime_provider_url(settings)
        app.state.settings = settings
        encrypt_legacy = getattr(app.state.catalog, "encrypt_legacy_secrets", None)
        if encrypt_legacy is not None:
            migrated = await encrypt_legacy()
            if migrated:
                logger.info("encrypted %s legacy catalog credentials", migrated)
        from .render_service import service_for

        render_service = service_for(app.state.repo, settings)
        app.state.repo._render_dispatcher_managed = render_service.consumes
        if render_service.consumes:
            render_dispatcher = asyncio.create_task(render_service.poll_pending())
        app.state.live = {}  # run_id -> EventHub：进行中 run 的实时事件中枢（向多端 SSE 扇出）
        app.state.tasks = set()  # 持有后台任务引用，避免被 GC 提前回收
        app.state.cleanup_tasks = set()  # 任务 done callback 派生的异步资源收尾
        app.state.run_tasks = {}  # run_id -> local execution task，用于精确取消
        app.state.cancellation_requested = set()  # 本实例主动取消、供 pre-start 收尾识别
        app.state.run_admission = RunAdmission(settings.max_active_runs, settings.max_queued_runs)
        app.state.config_lock = asyncio.Lock()
        app.state.inline_worker = None
        app.state.inline_worker_task = None
        if not _worker_mode(app):
            inline_worker = _make_inline_worker(app, settings)
            inline_coro = inline_worker.run_forever()
            try:
                inline_task = asyncio.create_task(inline_coro, name="inline-queue-consumer")
            except BaseException:
                inline_coro.close()
                raise
            app.state.inline_worker_task = inline_task
        recovery_coro = _recovery_loop(app)
        try:
            recovery_task = asyncio.create_task(recovery_coro)
        except BaseException:
            recovery_coro.close()
            raise
        app.state.tasks.add(recovery_task)
        recovery_task.add_done_callback(app.state.tasks.discard)
        from .workbench.qa_jobs import pending_loop

        qa_dispatcher = asyncio.create_task(pending_loop(app))
        app.state.tasks.add(qa_dispatcher)
        qa_dispatcher.add_done_callback(app.state.tasks.discard)
        yield
    finally:
        await _shutdown_application(
            app,
            settings,
            engine,
            render_dispatcher=render_dispatcher,
            render_service=render_service,
            recovery_task=recovery_task,
            inline_task=inline_task,
            inline_worker=inline_worker,
        )


app = FastAPI(title="Science Research", lifespan=lifespan)
app.state.admit_reader_lookup = _admit_reader_lookup
app.state.admit_reader_translate = _admit_reader_translate
install_error_handlers(app)

# 角色广场 catalog 路由（模型档案 / 角色卡片 / 搜索 key），统一套用 API key 鉴权
from .catalog_api import router as catalog_router  # noqa: E402 避免与 app 定义循环
from .library.api import router as library_router  # noqa: E402
from .workbench.acceptance_api import router as acceptance_router  # noqa: E402
from .workbench.api import router as workbench_router  # noqa: E402
from .workbench.operations_api import router as operations_router  # noqa: E402
from .workbench.qa_api import router as qa_router  # noqa: E402

app.include_router(catalog_router, dependencies=[Depends(require_api_key)])
app.include_router(library_router, dependencies=[Depends(require_api_key)])
app.include_router(workbench_router, dependencies=[Depends(require_api_key)])
app.include_router(acceptance_router, dependencies=[Depends(require_api_key)])
app.include_router(operations_router, dependencies=[Depends(require_api_key)])
app.include_router(qa_router, dependencies=[Depends(require_api_key)])


app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)


@app.middleware("http")
async def security_headers(request: Request, call_next):  # type: ignore[no-untyped-def]
    """Attach security/correlation headers and record bounded HTTP metrics."""
    request_id = _request_id(request)
    request.state.request_id = request_id
    started = time.perf_counter()
    response = None
    status = 500
    try:
        settings = getattr(request.app.state, "settings", None)
        coordinator = (
            coordinator_for(getattr(request.app.state, "repo", None), settings)
            if settings
            else None
        )
        with provider_scope(coordinator):
            response = await call_next(request)
        status = response.status_code
        return response
    except Exception:
        logger.exception(
            "http_request_failed request_id=%s method=%s path=%s",
            request_id,
            request.method,
            request.url.path,
        )
        raise
    finally:
        elapsed = time.perf_counter() - started
        labels = {
            "method": request.method,
            "route": _route_label(request),
            "status": str(status),
        }
        metrics.inc("deep_research_http_requests_total", labels)
        metrics.observe("deep_research_http_request_duration_seconds", elapsed, labels)
        logger.info(
            "http_request request_id=%s method=%s path=%s status=%s duration_ms=%.1f",
            request_id,
            request.method,
            request.url.path,
            status,
            elapsed * 1000,
        )
        if response is not None:
            response.headers.setdefault("X-Request-ID", request_id)
            response.headers.setdefault("X-Content-Type-Options", "nosniff")
            response.headers.setdefault("X-Frame-Options", "DENY")
            response.headers.setdefault("Referrer-Policy", "same-origin")
            response.headers.setdefault(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; "
                "object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
            )
            # HSTS is meaningful only after TLS has been established.  A TLS
            # terminator can add the header at the edge when the app receives
            # plain HTTP internally.
            forwarded_proto = request.headers.get("x-forwarded-proto", "")
            forwarded_https = (
                os.environ.get("APP_TRUST_PROXY", "").strip().lower() in {"1", "true", "yes"}
                and forwarded_proto.split(",", 1)[0].strip().casefold() == "https"
            )
            if request.url.scheme == "https" or forwarded_https:
                response.headers.setdefault(
                    "Strict-Transport-Security",
                    "max-age=31536000; includeSubDomains",
                )


class _FrontendAssetsStaticFiles(StaticFiles):
    """Serve Vite hashed assets with immutable caching and PDF.js sidecars with 7-day caching."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            normalized = path.replace("\\", "/").lstrip("/")
            cache_control = (
                "public, max-age=604800"
                if normalized.startswith("pdfjs/")
                else "public, max-age=31536000, immutable"
            )
            response.headers.setdefault("Cache-Control", cache_control)
        return response


# 生产同源托管：把 Vite 构建产物的静态资源挂在 /assets/*（须在末尾 catch-all SPA 路由
# 之前注册）。dist 未构建时跳过——开发期前端走 Vite dev server，不经后端静态服务。
_FRONTEND_ASSETS = _FRONTEND_DIST.parent / "assets"
# PDF.js 的 worker 是 .mjs；模块 worker 要求 JavaScript MIME，而 Windows 注册表和
# 旧版 Python 的 mimetypes 未必认得这个扩展名。
mimetypes.add_type("text/javascript", ".mjs")
if _FRONTEND_ASSETS.is_dir():
    app.mount(
        "/assets",
        _FrontendAssetsStaticFiles(directory=str(_FRONTEND_ASSETS)),
        name="assets",
    )


def _worker_mode(app: FastAPI) -> bool:
    """True 表示执行由独立 worker 进程负责，本进程只入队。

    默认 ``inline``：改成 worker 是一次显式的部署决定，回滚只需改回环境变量。
    """
    settings = getattr(app.state, "settings", None)
    return getattr(settings, "execution_mode", "inline") == "worker"


async def _enqueue_run(
    request: Request,
    repo: ResearchRepository,
    req: CreateRunRequest,
    execution: WorkflowRun,
    idempotency_key: str | None,
    response: Response,
    *,
    request_hash: str | None = None,
) -> CreateRunResponse:
    """Persist an unleased run for either the embedded or external queue consumer."""
    try:
        run_id, created = await repo.create_run_once(
            req.query,
            request_hash=request_hash or _run_request_hash(req),
            idempotency_key=idempotency_key,
            execution=execution,
            claimable=True,
            owner_id=principal_for(request).id,
            project_id=req.project_id,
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
    return CreateRunResponse(run_id=run_id)


def _executor(app: FastAPI) -> RunExecutor:
    """本进程的执行器。执行核心住在 ``execution.py``，与 HTTP 传输无关。"""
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
        # 配置中心可在运行期换掉仓储/目录（见 update_config），执行器必须跟着更新。
        executor.ctx.repo = app.state.repo
        executor.ctx.catalog = getattr(app.state, "catalog", None)
        executor.ctx.library = getattr(app.state, "library", None)
        executor.ctx.live = app.state.live
    return executor


def _make_inline_worker(app: FastAPI, settings: Settings | None = None):  # type: ignore[no-untyped-def]
    """Use exactly the external worker's durable claim protocol inside the API."""
    from .persistence.repository import ClaimedRun
    from .worker import Worker

    tracked_hubs: dict[asyncio.Task[None], EventHub] = {}

    async def execute(*args: Any, **kwargs: Any) -> None:
        await _execute(app, *args, **kwargs)

    def started(claimed: ClaimedRun, task: asyncio.Task[None]) -> None:
        if not hasattr(app.state, "tasks"):
            app.state.tasks = set()
        if not hasattr(app.state, "run_tasks"):
            app.state.run_tasks = {}
        app.state.tasks.add(task)
        app.state.run_tasks[claimed.run_id] = task
        hub = app.state.live.setdefault(claimed.run_id, EventHub())
        tracked_hubs[task] = hub

    def finished(claimed: ClaimedRun, task: asyncio.Task[None]) -> None:
        getattr(app.state, "tasks", set()).discard(task)
        tasks = getattr(app.state, "run_tasks", {})
        if tasks.get(claimed.run_id) is task:
            tasks.pop(claimed.run_id, None)
        getattr(app.state, "cancellation_requested", set()).discard(claimed.run_id)
        hub = tracked_hubs.pop(task, None)
        if hub is not None:
            _close_live_hub(app, claimed.run_id, hub)

    consumer = Worker(
        app.state.repo,
        _executor(app),
        settings or app.state.settings,
        name=f"inline-{uuid4().hex[:12]}",
        execute=execute,
        on_task_started=started,
        on_task_finished=finished,
    )
    app.state.inline_worker = consumer
    return consumer


def _wake_inline_worker(app: FastAPI) -> None:
    consumer = getattr(app.state, "inline_worker", None)
    if consumer is not None:
        consumer.settings = app.state.settings
        consumer.wake()


async def _build_agent(
    app: FastAPI, settings: Settings, **agent_kwargs: object
) -> tuple[DeepResearchAgent, SearchTool | None]:
    return await _executor(app).build_agent(settings, **agent_kwargs)


async def _execute(
    app: FastAPI,
    run_id: str,
    query: str,
    settings: Settings,
    workflow: str | None = None,
    resume_execution: WorkflowRun | None = None,
    lease_owner: str | None = None,
    initial_execution: WorkflowRun | None = None,
    requested_workflow: str | None = None,
    execution_plan: dict[str, Any] | str | None = None,
) -> None:
    await _executor(app).execute(
        run_id,
        query,
        settings,
        workflow=workflow,
        resume_execution=resume_execution,
        lease_owner=lease_owner,
        initial_execution=initial_execution,
        requested_workflow=requested_workflow,
        execution_plan=execution_plan,
    )


async def _execute_with_admission(
    admission: RunAdmissionLease,
    *args: Any,
    **kwargs: Any,
) -> None:
    """Wait for a queued slot while keeping the durable run lease alive.

    A run obtains its database lease before it enters the process-local queue.
    Without this heartbeat, a saturated process could hold a queued run for
    longer than the 120-second lease and another instance would recover it.
    The wait is shielded so a renewal timeout cannot cancel the admission
    waiter; cancellation remains explicit in the ``finally`` block.
    """
    if len(args) < 2:
        raise TypeError("_execute_with_admission requires app and run_id")
    app = cast(FastAPI, args[0])
    run_id = cast(str, args[1])
    lease_owner = kwargs.get("lease_owner")
    if lease_owner is None and len(args) > 6:
        lease_owner = args[6]
    live: dict[str, EventHub] = getattr(app.state, "live", {})
    queued_hub = live.get(run_id)
    wait_coro = admission.wait()
    try:
        wait_task = asyncio.create_task(wait_coro)
    except BaseException:
        wait_coro.close()
        admission.release()
        if isinstance(lease_owner, str):
            try:
                await app.state.repo.release_lease(run_id, lease_owner)
            except Exception:
                logger.exception("run %s queued task setup failed to release lease", run_id)
        if queued_hub is not None:
            _close_live_hub(app, run_id, queued_hub)
        raise
    execution_started = False
    next_renewal = time.monotonic() + _LEASE_RENEW_INTERVAL_SECONDS
    try:
        while not wait_task.done():
            timeout = _LEASE_RENEW_INTERVAL_SECONDS
            if isinstance(lease_owner, str):
                timeout = max(
                    0.0,
                    min(_CANCEL_POLL_SECONDS, next_renewal - time.monotonic()),
                )
            try:
                await asyncio.wait_for(asyncio.shield(wait_task), timeout=timeout)
            except TimeoutError:
                if not isinstance(lease_owner, str):
                    continue
                get_status = getattr(app.state.repo, "get_run_status", None)
                if get_status is not None:
                    try:
                        status = await get_status(run_id)
                    except asyncio.CancelledError:
                        raise
                    except Exception:
                        logger.exception("run %s queued cancellation poll failed", run_id)
                    else:
                        if status not in {"pending", "running"}:
                            wait_task.cancel()
                            await asyncio.gather(wait_task, return_exceptions=True)
                            return
                if time.monotonic() < next_renewal:
                    continue
                try:
                    renewed = await app.state.repo.renew_lease(run_id, lease_owner)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("run %s queued lease renewal failed", run_id)
                    next_renewal = time.monotonic() + _CANCEL_POLL_SECONDS
                    continue
                if renewed:
                    next_renewal = time.monotonic() + _LEASE_RENEW_INTERVAL_SECONDS
                    continue
                # Another worker owns the run now.  Cancel the local waiter;
                # the recovery loop can safely pick it up after this task exits.
                logger.warning("run %s lost its lease while queued", run_id)
                wait_task.cancel()
                await asyncio.gather(wait_task, return_exceptions=True)
                return
        await wait_task
        if isinstance(lease_owner, str):
            # Admission can become available after the last periodic renewal.
            # Fence once more before any provider calls so an expired lease
            # acquired by another instance cannot result in duplicate work.
            try:
                still_owned = await app.state.repo.renew_lease(run_id, lease_owner)
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("run %s final queued lease check failed", run_id)
                still_owned = False
            if not still_owned:
                logger.warning("run %s lost its lease before admission", run_id)
                return
            get_status = getattr(app.state.repo, "get_run_status", None)
            if get_status is not None:
                try:
                    status = await get_status(run_id)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    logger.exception("run %s final queued status check failed", run_id)
                    return
                if status not in {"pending", "running"}:
                    return
        # Keep compatibility with integrations/tests that still provide the
        # pre-planner ``_execute`` signature.  ``None`` carries no additional
        # contract and should not be forwarded as an unexpected keyword.
        invoke_kwargs = dict(kwargs)
        if invoke_kwargs.get("execution_plan") is None:
            invoke_kwargs.pop("execution_plan", None)
        execution_coro = _execute(*args, **invoke_kwargs)
        execution_started = True
        await execution_coro
    finally:
        if not wait_task.done():
            wait_task.cancel()
            await asyncio.gather(wait_task, return_exceptions=True)
        admission.release()
        if not execution_started:
            await _settle_prestart_cancellation(app, run_id, lease_owner, queued_hub)


@lru_cache(maxsize=8)
def _read_frontend(path_str: str, mtime: float) -> str:
    """带 mtime 失效的入口页缓存：catch-all SPA 路由每个请求都要它，避免反复读盘。"""
    return Path(path_str).read_text(encoding="utf-8")


@app.get("/", response_class=HTMLResponse)
async def index() -> HTMLResponse:
    for path in (_FRONTEND_DIST, _FRONTEND_INDEX):
        if path.exists():
            return HTMLResponse(
                _read_frontend(str(path), path.stat().st_mtime),
                headers={"Cache-Control": "no-cache"},
            )
    return HTMLResponse(
        "<h1>Science Research</h1><p>未找到前端页面（缺少 <code>frontend/index.html</code>）。</p>",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/healthz")
async def healthz() -> dict[str, str]:
    """Backward-compatible liveness probe."""
    return {"status": "ok"}


@app.get("/livez")
async def livez() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/readyz")
async def readyz(request: Request) -> dict[str, str]:
    repo = getattr(request.app.state, "repo", None)
    if repo is None:
        raise HTTPException(status_code=503, detail="repository is not initialized")
    try:
        ready = await repo.healthcheck()
    except Exception as exc:
        logger.exception("readiness database check failed")
        raise HTTPException(status_code=503, detail="database is unavailable") from exc
    if not ready:
        raise HTTPException(status_code=503, detail="database is unavailable")
    if _worker_mode(request.app):
        status = await repo.service_status()
        if not status["workers"]:
            raise HTTPException(503, "no healthy research worker")
    return {"status": "ready"}


@app.get("/metrics", dependencies=[Depends(require_api_key)])
async def metrics_endpoint(request: Request) -> PlainTextResponse:
    """Prometheus text exposition for internal service monitoring."""
    for name, value in (await request.app.state.repo.service_status()).items():
        metrics.set_gauge(f"deep_research_service_{name}", float(value))
    return PlainTextResponse(metrics.render(), media_type="text/plain; version=0.0.4")


@asynccontextmanager
async def _intent_llm(app: FastAPI, settings: Settings) -> AsyncIterator[Any | None]:
    """为多轮消解临时借一个 LLM，用完必关。

    只有带 history 的请求才会走到这里。自建 client 必须显式 aclose——
    AsyncOpenAI 不关只能靠 GC 兜底，在 HTTP 处理路径上逐请求泄漏 FD 会很快耗尽。

    缺 key 或构造失败时返回 None：多轮消解是**增强**而非必需，退化成不消解
    （拿原始残句去分类，大概率弃权走默认流程）也比让创建研究整个失败好。
    """
    if demo_fake_backends_enabled():  # 演示/测试：复用假后端，不建真连接
        demo_llm, demo_search = build_demo_backends()
        try:
            yield demo_llm
        finally:
            await demo_search.aclose()
        return
    from .catalog.runtime import load_catalog_runtime

    runtime = None
    owns_llm = False
    try:
        tracer = Tracer()
        runtime = await load_catalog_runtime(
            getattr(app.state, "catalog", None),
            tracer,
            settings,
            required_roles=("intent_router",),
            include_search=False,
        )
        llm = runtime.resolve_llm("intent_router") if runtime is not None else None
        if llm is None:
            settings.validate_llm()
            await _validate_runtime_provider_url(settings)
            llm = LLM(settings, tracer)
            owns_llm = True
    except Exception:
        logger.warning("intent llm unavailable; multi-turn resolution degraded", exc_info=True)
        if runtime is not None:
            try:
                await runtime.aclose()
            except Exception:
                logger.exception("failed to close intent catalog runtime")
        yield None
        return
    try:
        bind = getattr(llm, "for_role", None)
        yield bind("intent_router") if callable(bind) else llm
    finally:
        try:
            if owns_llm:
                await llm.aclose()
        except Exception:
            logger.exception("failed to close intent llm")
        finally:
            if runtime is not None:
                try:
                    await runtime.aclose()
                except Exception:
                    logger.exception("failed to close intent catalog runtime")


@asynccontextmanager
async def _no_llm() -> AsyncIterator[Any | None]:
    """与 ``_intent_llm`` 同形状的空实现：不构造任何连接，直接给 None。

    让「要不要 LLM」这个判断留在调用点的一行三元里，而不是散进
    ``_intent_llm`` 内部再加一个参数——后者会让那个函数同时负责
    「构造 LLM」和「决定要不要构造」两件事。
    """
    yield None


@app.post("/api/intent/assess", dependencies=[Depends(require_api_key)])
async def assess_intent(req: AssessRequest, request: Request) -> AssessResponse:
    """澄清循环的一轮：判断信息够不够开始研究，不够就给出追问与候选项。

    **这个端点不创建任何 run，也不写库。** 这正是它存在的理由——旧实现让澄清
    走完整的建 run 流程再 halt，于是历史列表里躺着一条状态 done、却什么都没
    研究的记录。把判定挪到建 run 之前，既不脏历史，也不需要引入「挂起态」
    （那会把崩溃恢复、租约 fencing、事件回放全部拖进多轮语义里）。

    成本纪律：第一轮只跑规则 + 本地模型（零 token）。只有进入第二轮才让 LLM
    生成贴合具体提问的候选项——能走到第二轮说明情况确实复杂，值得花这次钱。
    """
    await _check_assess_rate_limit(request)
    settings = request.app.state.settings
    if not settings.intent_enabled:
        # 意图识别关掉了就不该由它拦路：直接放行，让用户照常提问。
        return AssessResponse(ready=True, resolved_query=req.query, reason="意图识别已关闭")

    # 累积到的答案先并进 query，再判定——判定必须作用在「补充之后」的问题上，
    # 否则每一轮看到的都是最初那句残缺的话，gap 永远消不掉。
    composed = readiness_module.compose_query(req.query, req.answers)

    # 只有真要用 LLM 时才构造它：第一轮纯规则 + 本地模型，多轮消解也只在带
    # history 时才需要。无谓地构造既白付一次连接开销，在没配 key 的环境里
    # 还会刷一串「llm unavailable」告警，把真正的问题淹掉。
    # skip 请求同理：它不再生成候选项，第二轮起的 LLM 只为选项服务——
    # 除非带 history 要做消解，否则纯属白建。
    needs_llm = (req.round >= 1 and not req.skip) or bool(req.history)

    async with _intent_llm(request.app, settings) if needs_llm else _no_llm() as intent_llm:
        cascade = IntentCascade(llm=intent_llm, enable_llm=intent_llm is not None)
        decision = await cascade.classify(
            composed,
            history=req.history,
            extract_entities=False,  # 与预路由同理：实体留给异步段抽
            allow_clarification=False,  # 澄清由 readiness 判，不走 clarify 那条兜底路径
        )
        # 已抽到的槽位要并回累积答案：用户这轮填的「医疗」既是答案也是槽位，
        # 下一轮的 gap 判定要看到它。
        merged = readiness_module.merge_slots_for_assess(req.answers, decision.slots)
        decision.slots = merged
        verdict = readiness_module.assess(decision, composed)

        if decision.blocked:
            # 拒识不在这里终止：前端照常走 create_run，让这条请求留下
            # 「为什么被拒」的审计记录。澄清是产品交互，拒识是安全事件。
            # resolved_query 保持 composed 原样：留痕要的是用户提交的内容，
            # 而不是消解器改写后的版本。
            return AssessResponse(
                ready=True,
                resolved_query=composed,
                blocked=True,
                intent=decision.intent,
                reason=verdict.reason,
            )

        # 用户显式跳过：不再追问，但已答的槽位必须并进最终问题——
        # 「直接研究”跳过的是后续追问，不是用户已经给过的答案。曾经前端
        # 对跳过直接拿**最初的残句**建 run，第一轮答的实体全被扔掉。
        if req.skip:
            return AssessResponse(
                ready=True,
                resolved_query=decision.effective_query(composed),
                intent=decision.intent,
                gap=verdict.gap,
                reason="用户选择跳过追问，带现有信息开始研究",
            )

        # 轮次上限：到顶强制放行。把用户问烦的代价，高于跑一次信息不全的研究。
        # 判据是 >= MAX：round 是「已答过几轮」，第 N 轮的提问在 round=N-1 时发出，
        # 用 MAX-1 会让 UI 里「第 3/3 轮」永远问不出来——分母成了谎言。
        if verdict.ready or req.round >= MAX_CLARIFY_ROUNDS:
            return AssessResponse(
                ready=True,
                # 消解过就返回消解结果：前端拿它去建 run，create_run 的二次消解
                # 在完整问题上不会再触发，同一条追问不必付两次消解调用——
                # 也不必把最终效果押在第二次消解恰好也成功上。
                resolved_query=decision.effective_query(composed),
                intent=decision.intent,
                gap=verdict.gap,
                reason=verdict.reason if verdict.ready else "已达追问上限，带现有信息开始研究",
            )

        options: list[str] = []
        question = verdict.question
        if req.round >= 1:
            generated = await readiness_module.llm_options(
                composed, verdict, merged, llm=intent_llm
            )
            if generated is not None:
                question, options = generated.question, generated.options
        if not options:
            # 第一轮，或 LLM 不可用/失败：退回零成本的规则模板。
            options = readiness_module.rule_options(verdict.gap)

    return AssessResponse(
        ready=False,
        resolved_query=composed,
        question=question,
        options=options,
        gap=verdict.gap,
        intent=decision.intent,
        reason=verdict.reason,
    )


@app.post("/api/runs", status_code=202, dependencies=[Depends(require_api_key)])
async def create_run(
    req: CreateRunRequest,
    request: Request,
    response: Response,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key", max_length=128),
) -> CreateRunResponse:
    repo: ResearchRepository = request.app.state.repo
    # Idempotency must describe the caller's submitted request.  Template and
    # intent routing below enrich ``req`` with derived workflow/clarified
    # fields; hashing the mutated model at enqueue time made a retry of the
    # same HTTP request look different after the first attempt.
    submitted_request_hash = _run_request_hash(req)
    raw_key = idempotency_key.strip() if isinstance(idempotency_key, str) else None
    raw_key = raw_key or None
    principal = principal_for(request)
    normalized_key = (
        f"p:{hashlib.sha256(f'{principal.id}:{raw_key}'.encode()).hexdigest()}"
        if raw_key
        else None
    )
    if normalized_key:
        from .http.idempotency import legacy_template_update

        legacy_update = legacy_template_update(req.template, req.strategy, req.workflow)
        legacy_hash = (
            _run_request_hash(req.model_copy(update=legacy_update))
            if legacy_update is not None
            else None
        )
        candidate_keys = [normalized_key]
        if raw_key is not None:
            if principal.id in {"local", "admin"}:
                candidate_keys.append(raw_key)
            elif not principal.can_manage:
                candidate_keys.append(
                    hashlib.sha256(f"{principal.id}:{raw_key}".encode()).hexdigest()
                )
        existing_id = None
        try:
            for candidate in candidate_keys:
                existing_id = await repo.find_run_once(
                    candidate,
                    submitted_request_hash,
                    legacy_hash=legacy_hash,
                    owner_id=principal.id,
                )
                if existing_id:
                    break
        except IdempotencyConflictError as exc:
            raise HTTPException(409, {"code": "idempotency_conflict", "message": str(exc)}) from exc
        if existing_id:
            response.headers["Idempotency-Replayed"] = "true"
            return CreateRunResponse(run_id=existing_id)
    project = None
    if req.project_id is not None:
        library = getattr(request.app.state, "library", None)
        project = await library.get_project(req.project_id) if library is not None else None
        if project is None or (not principal.can_manage and project.owner_id != principal.id):
            raise HTTPException(
                404,
                {"code": "project_not_found", "message": "所选资料库项目不存在或无权使用"},
            )
    await _check_rate_limit(request)
    base_settings = await _sync_app_settings(request.app)
    if base_settings.daily_run_quota is not None:
        from .workbench.usage import quota_view, usage_today

        quota = quota_view(await usage_today(repo, principal.id), base_settings)
        if quota["exhausted"]:
            raise HTTPException(
                429,
                {
                    "code": "quota_exhausted",
                    "message": "今日研究额度已用完，将于 UTC 零点重置",
                    "quota": quota,
                },
            )
    tier_key = req.tier
    if tier_key is None and req.template:
        from .workbench.templates import get_template as _template_for_tier

        chosen_template = _template_for_tier(req.template)
        from .workbench.tiers import default_tier

        tier_key = (
            default_tier(
                chosen_template.tier_default,
                req.strategy or chosen_template.default_strategy,
            )
            if chosen_template
            else None
        )
    if tier_key is not None:
        from .workbench.tiers import tier_overrides

        base_settings = replace(base_settings, research_tier=tier_key)
        explicit = req.params.model_dump() if req.params is not None else {}
        overrides = tier_overrides(tier_key, explicit=explicit, ceilings={})
        if overrides:
            base_settings = replace(base_settings, **overrides)
    settings = _settings_for(base_settings, req.params)
    supplied_plan = None
    if req.execution_plan is not None:
        try:
            supplied_plan = coerce_execution_plan(
                req.execution_plan,
                query=req.query,
                initial=True,
            )
        except (TypeError, ValueError, ValidationError) as exc:
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "invalid_execution_plan",
                    "message": str(exc),
                },
            ) from exc
        gpu_steps = [step.id for step in supplied_plan.steps if step.resource.gpu.value != "none"]
        if gpu_steps:
            # 部署形态只调用云端 LLM API，没有本地 GPU 运行时。
            raise HTTPException(
                422,
                {
                    "code": "gpu_unsupported",
                    "message": "本部署只调用云端模型，不支持声明 GPU 的计划步骤",
                    "steps": gpu_steps,
                },
            )
        # An explicit plan upgrades an explicitly legacy deployment to the
        # artifact/planner runtime so the caller's execution contract is honored.
        if settings.orchestration_mode == "legacy":
            settings = replace(settings, orchestration_mode="planner-driven")
    lease_owner = uuid4().hex

    from .workbench.contract import (
        CONTRACT_SCRATCH_KEY,
        build_contract,
        pasted_paper_text,
        provided_material,
    )
    from .workbench.templates import get_template

    task_template = get_template(req.template) if req.template else None
    if req.template and task_template is None:
        raise HTTPException(
            422, {"code": "unknown_template", "message": f"未知任务模板：{req.template}"}
        )
    if (
        project is not None
        and task_template is not None
        and (not task_template.supports_library or req.strategy == "none")
    ):
        raise HTTPException(
            422,
            {
                "code": "library_unsupported",
                "message": f"「{task_template.title}」使用论文或数据输入，请取消资料库项目选择",
                "template": task_template.key,
            },
        )
    if task_template is not None and not task_template.supports(req.strategy):
        raise HTTPException(
            422,
            {
                "code": "unsupported_strategy",
                "message": f"「{task_template.title}」不支持检索策略 {req.strategy}",
                "strategies": list(task_template.strategies),
            },
        )
    if task_template is not None and (
        task_template.key != "autoResearch" or req.strategy is not None or not req.workflow
    ):
        # 模板 + 策略是用户显式选择的任务：它们决定的工作流优先于 workflow 字段。
        # 课题调研在未显式选策略时仍沿用请求里点名的内置流程（旧 API 的直接调用方式）。
        update: dict[str, Any] = {"workflow": task_template.workflow_for(req.strategy)}
        if task_template.key != "autoResearch":
            update["clarified"] = True
        req = req.model_copy(update=update)

    # 意图预路由必须在 create_initial_execution 之前：工作流定义会被写进初始
    # checkpoint 且崩溃恢复直接读它，等流程跑起来再路由就改不动执行路径了。
    # 单轮请求只跑规则 + 本地模型——这里在 HTTP 同步段上，升级到 LLM 会把
    # 创建研究的响应从毫秒级拉到秒级。带 history 的多轮请求是例外（见 preroute_workflow）。
    from .workflows import WORKFLOWS, get_workflow

    workflow_name: str | None
    intent_decision: IntentDecision | None
    route: RoutingPlan | None
    if supplied_plan is not None:
        # A caller-authored plan is already routed.  Do not spend an intent
        # classifier call or let clarification rewrite its execution contract.
        workflow_name, intent_decision, route = (
            req.workflow or "deep",
            None,
            None,
        )
    elif req.history:
        # 借一个 LLM 做指代消解，用完立刻归还——作用域只包住预路由这一步，
        # 不能让它跨越后面的落库与任务派发（那会把连接白白占住）。
        async with _intent_llm(request.app, settings) as intent_llm:
            workflow_name, intent_decision, route = await preroute_workflow(
                req.query,
                requested_workflow=req.workflow,
                available_workflows=set(WORKFLOWS),
                enabled=settings.intent_enabled,
                llm=intent_llm,
                history=req.history,
                allow_clarification=not req.clarified,
            )
    else:
        workflow_name, intent_decision, route = await preroute_workflow(
            req.query,
            requested_workflow=req.workflow,
            available_workflows=set(WORKFLOWS),
            enabled=settings.intent_enabled,
            allow_clarification=not req.clarified,
        )
    if intent_decision is not None and intent_decision.needs_clarification:
        # 信息不全的请求不建 run：旧实现会建一个 run、跑到 IntentRouter 再 halt，
        # 于是历史里留下一条状态 done、却什么都没研究的记录。
        #
        # 注意这里**只拦澄清，不拦拒识**——拒识必须照常建 run，把「这条请求
        # 为什么被拒」留成审计痕迹。二者今天共用 halt 路径，但产品语义不同：
        # 拒识是安全事件（要留痕），澄清是产品交互（不该脏历史）。
        #
        # 正常前端不会撞到这个 422（它会先调 /api/intent/assess）。这是兜底：
        # 防止绕过 assess 的调用方把一个信息不全的请求直接送进研究。
        clarification = intent_decision.clarification
        raise HTTPException(
            status_code=422,
            detail={
                "code": "needs_clarification",
                # 这条文案会经前端错误框直达用户（assess 不可用时的兜底路径），
                # 不能是「请调用 /api/intent/assess」这种开发者语言。
                "message": "请求信息不足，请把问题说得更具体一些",
                "question": clarification.question if clarification else "",
                "options": list(clarification.options) if clarification else [],
            },
        )

    # 黑板 query 用消解后的完整问题：它是 Planner 拆解、Reflector 补洞、
    # Synthesizer 综合共同的靶子——只把消解结果放进 scratch 键的话，读键的
    # 只有 Planner，反思与综合仍对着「那第二个呢」进行。用户敲的原文保留在
    # run 记录里（下面的 repo.create_run），审计与历史列表不受影响。
    effective_query = (
        intent_decision.effective_query(req.query) if intent_decision is not None else req.query
    )
    execution = create_initial_execution(
        effective_query,
        workflow_name,
        settings,
        requested_workflow=req.workflow,
        execution_plan=supplied_plan,
    )
    if intent_decision is not None:
        if route is None:
            raise RuntimeError("intent route is missing for a classified request")
        # 把判定写进初始 checkpoint：流程内的 IntentRouter 复用它而不重判，
        # 恢复后的运行也拿到与首次完全一致的意图结论。
        scratch = execution.checkpoint.setdefault("scratch", {})
        if isinstance(scratch, dict):
            scratch[INTENT_SCRATCH_KEY] = intent_decision.model_dump(mode="json")
            if route.applied and route.max_sub_questions is not None:
                # 子问题预算也必须在这里落盘。意图门禁在所有入口统一执行，而路由
                # 结果通常是 deep/quick/teams——这些流程共享同一份 checkpoint；预算
                # 若只由某个角色写入就永远到不了 Planner。预算只能收紧：
                # 与用户配置取 min，绝不放宽。
                scratch[INTENT_SUB_QUESTION_KEY] = min(
                    route.max_sub_questions, settings.max_sub_questions
                )
            route_policy = route.execution_policy
            scratch[INTENT_ROUTE_KEY] = {
                "applied": route.applied,
                "workflow": route.workflow,
                "max_sub_questions": route.max_sub_questions,
                "reason": route.reason,
                "strategy": getattr(route, "strategy", ""),
                "execution_policy": route_policy.model_dump(mode="json") if route_policy else None,
            }
            # Persist the full execution policy alongside the legacy route
            # fields.  Checkpoint recovery must not re-derive behavior from a
            # newer classifier or model bundle.
            # A user-selected workflow remains authoritative.  Keep the policy
            # inside IntentDecision for audit, but only activate route-derived
            # runtime limits when automatic routing was actually applied.
            policy = route_policy if route.applied else None
            if policy is not None:
                scratch[INTENT_POLICY_KEY] = policy.model_dump(mode="json")
    if req.dataset_merge is not None and (
        task_template is None or task_template.input_kind != "dataset"
    ):
        raise HTTPException(422, "多表合并只能用于数据分析任务")
    if task_template is not None:
        dataset_csv = req.dataset or ""
        dataset_source = req.dataset_source.model_dump() if req.dataset_source else {}
        dataset_tables = []
        if req.dataset_merge is not None:
            from .workbench.analysis import DatasetError
            from .workbench.dataset_merge import merge_tables

            if dataset_csv.strip() or req.demo_data:
                raise HTTPException(422, "多表合并不能同时提交另一份数据或示例数据")
            try:
                merged = await run_blocking(merge_tables, req.dataset_merge)
            except DatasetError as exc:
                raise HTTPException(422, {"code": "dataset_invalid", "message": str(exc)}) from exc
            dataset_csv = merged["csv"]
            dataset_source.update(sheet="合并结果", merge=merged["merge"])
            dataset_tables = [table.model_dump() for table in req.dataset_merge.tables]
        contract = build_contract(
            task_template,
            effective_query,
            attachments_csv=dataset_csv,
            dataset_source=dataset_source,
            demo_data=req.demo_data,
            strategy=req.strategy,
            tier=settings.research_tier or None,
            # 契约里的质量策略会覆盖 settings.quality，这里必须带上用户的设置
            quality=settings.quality,
            request_is_document=False if req.attachments else None,
            paper_text=(req.paper_text or "") if task_template.input_kind == "paper" else None,
        )
        if (
            (task_template.input_kind == "paper" or provided_material(contract))
            and not contract.papers
            and not req.attachments
            and (task_template.input_kind != "paper" or not pasted_paper_text(contract))
        ):
            # 评审 / 精读的对象是一篇具体论文：没有论文就不建 run，
            # 否则只会得到一份空转的交付，或被换成检索到的另一篇论文。
            raise HTTPException(
                422,
                {
                    "code": "paper_required",
                    "message": "请上传本次任务使用的材料，或粘贴 arXiv / DOI / 指定材料链接"
                    if provided_material(contract)
                    else f"请提供要{task_template.title}的论文："
                    "请提供论文链接、上传文件，或将原文粘贴到论文正文栏（API 字段 paper_text）",
                },
            )
        if task_template.input_kind == "dataset":
            contract = _checked_dataset(contract, dataset_csv)
            if dataset_tables:
                contract = contract.model_copy(update={"dataset_tables": dataset_tables})
        scratch = execution.checkpoint.setdefault("scratch", {})
        if isinstance(scratch, dict):
            # 契约与模板一起冻结进初始 checkpoint：恢复后的尝试、worker 与交付层
            # 读到的都是创建时的同一份任务理解，不会因模板表后续调整而漂移。
            scratch[CONTRACT_SCRATCH_KEY] = contract.model_dump(mode="json")
            if effective_query != req.query:
                scratch["raw_query"] = req.query
            # 领域档案与工作流正交：题目显式落在高光谱 / 计算光学领域的调研与综述，
            # 自动启用该学科的取证约定和固定表，不再要求用户另选一条专属流程。
            from .domain_profile import DOMAIN_PROFILE_KEY, resolve_domain_profile

            profile = resolve_domain_profile(task_template.key, req.query, effective_query)
            if profile is not None:
                scratch[DOMAIN_PROFILE_KEY] = profile
    if req.attachments:
        from .workbench.attachments import (
            ATTACHMENTS_SCRATCH_KEY,
            ORIGINALS_SCRATCH_KEY,
            Attachment,
            AttachmentError,
            limit_attachments,
            verify_submitted_originals,
        )

        try:
            parsed = [Attachment.model_validate(item) for item in req.attachments]
            parsed = limit_attachments(parsed)
            # 内容 id 会出现在引用 URL 与导出文件里，不能证明持有原件：只认本人的上传登记
            parsed, originals = await run_blocking(
                verify_submitted_originals, request.app.state.settings, principal.id, parsed
            )
        except AttachmentError as exc:
            raise HTTPException(422, {"code": "invalid_attachment", "message": str(exc)}) from exc
        except ValidationError as exc:
            raise HTTPException(
                422, {"code": "invalid_attachment", "message": "附件数据无效，请重新上传"}
            ) from exc
        scratch = execution.checkpoint.setdefault("scratch", {})
        if isinstance(scratch, dict):
            scratch[ATTACHMENTS_SCRATCH_KEY] = [item.model_dump(mode="json") for item in parsed]
            scratch[ORIGINALS_SCRATCH_KEY] = originals
    if project is not None:
        scratch = execution.checkpoint.setdefault("scratch", {})
        if isinstance(scratch, dict):
            # The project binding is part of the immutable run checkpoint so
            # external workers and resumed attempts query the same corpus.
            scratch["project_id"] = project.id
            scratch["project_owner_id"] = project.owner_id
    catalog = getattr(request.app.state, "catalog", None)
    if not execution.definition:
        # 工作流完全由「场景 × 取证策略」决定，只从内置注册表取；不再有用户自建的流程。
        execution.definition = get_workflow(workflow_name).model_dump(mode="json")
        execution.workflow_name = str(execution.definition["name"])
    try:
        if project is not None and not _workflow_consumes_library(execution.definition):
            raise HTTPException(
                422,
                {
                    "code": "library_unsupported",
                    "message": "当前工作流没有资料检索步骤，请取消资料库项目选择或更换工作流",
                    "workflow": execution.workflow_name,
                },
            )
        await snapshot_catalog_for_execution(execution, catalog, settings)
    except ValueError as exc:
        raise HTTPException(
            422, detail={"code": "resource_unavailable", "message": str(exc)}
        ) from exc
    if (
        catalog is not None
        and hasattr(catalog, "list_search_profiles")
        and not (intent_decision is not None and intent_decision.blocked)
    ):
        from .catalog.dto import CatalogRuntimeSnapshot
        from .catalog.preflight import inspect_snapshot
        from .orchestrator import RUN_CATALOG_CHECKPOINT_KEY, workflow_catalog_roles
        from .workflow import Workflow

        raw_catalog = execution.checkpoint.get("scratch", {}).get(RUN_CATALOG_CHECKPOINT_KEY)
        if raw_catalog is not None:
            preflight = await inspect_snapshot(
                catalog,
                settings,
                CatalogRuntimeSnapshot.model_validate(raw_catalog),
                workflow_catalog_roles(Workflow.model_validate(execution.definition)),
            )
            if not preflight.ok:
                raise HTTPException(
                    422,
                    detail={
                        "code": "resource_unavailable",
                        "message": "配置检查未通过：" + "；".join(preflight.errors),
                    },
                )
    return await _submit_prepared_run(
        request,
        response,
        req,
        execution,
        settings,
        effective_query,
        workflow_name,
        normalized_key=normalized_key,
        lease_owner=lease_owner,
        supplied_plan=supplied_plan,
        request_hash=submitted_request_hash,
    )


async def _submit_prepared_run(
    request: Request,
    response: Response,
    req: CreateRunRequest,
    execution: WorkflowRun,
    settings: Settings,
    effective_query: str,
    workflow_name: str | None,
    *,
    normalized_key: str | None,
    lease_owner: str,
    supplied_plan: Any | None = None,
    request_hash: str | None = None,
) -> CreateRunResponse:
    """Both topologies persist first; only a fair queue consumer takes a lease."""
    result = await _enqueue_run(
        request,
        request.app.state.repo,
        req,
        execution,
        normalized_key,
        response,
        request_hash=request_hash,
    )
    _wake_inline_worker(request.app)
    return result


@app.post(
    "/api/runs/{run_id}/cancel",
    status_code=202,
    dependencies=[Depends(require_api_key)],
)
async def cancel_run(run_id: str, request: Request) -> CancelRunResponse:
    repo: ResearchRepository = request.app.state.repo
    status = await repo.request_cancel(run_id)
    if status is None:
        raise HTTPException(status_code=404, detail="run not found")
    if status in {"done", "error", "needs_review"}:
        raise HTTPException(status_code=409, detail=f"run is already {status}")
    if status == "cancelled":
        return CancelRunResponse(run_id=run_id, status=status)

    run_tasks: dict[str, asyncio.Task[None]] = getattr(request.app.state, "run_tasks", {})
    task = run_tasks.get(run_id)
    if task is not None and not task.done():
        requested_cancellations: set[str] = getattr(
            request.app.state, "cancellation_requested", set()
        )
        if not hasattr(request.app.state, "cancellation_requested"):
            request.app.state.cancellation_requested = requested_cancellations
        requested_cancellations.add(run_id)
        task.cancel()
    _wake_inline_worker(request.app)
    return CancelRunResponse(run_id=run_id, status="cancelling")


@app.post(
    "/api/runs/{run_id}/resume",
    status_code=202,
    dependencies=[Depends(require_api_key)],
)
async def resume_run(run_id: str, request: Request) -> CreateRunResponse:
    repo = request.app.state.repo
    detail = await repo.get_run(run_id)
    if detail is None:
        raise HTTPException(404, "run not found")
    execution = detail.orchestration
    if execution is None or not execution.checkpoint:
        raise HTTPException(409, "run has no recoverable checkpoint")
    if detail.status in {"done", "needs_review", "cancelled", "cancelling"}:
        raise HTTPException(409, "terminal or cancelling run cannot be resumed")
    settings = request.app.state.settings
    try:
        if detail.status == "error":
            accepted = await repo.requeue_failed_run(
                run_id,
                max_inflight=settings.max_active_runs + settings.max_queued_runs,
                max_inflight_per_identity=settings.identity_inflight_limit,
                restart_seconds=_settings_for_resume(settings, execution).max_run_seconds,
            )
        else:
            accepted = await repo.enqueue_run(run_id)
    except RunQueueFullError as exc:
        raise HTTPException(503, str(exc), headers={"Retry-After": "5"}) from exc
    if not accepted:
        raise HTTPException(409, "run is already queued, active or no longer resumable")
    _wake_inline_worker(request.app)
    return CreateRunResponse(run_id=run_id)


@app.get("/api/workflows", dependencies=[Depends(require_api_key)])
async def list_workflows() -> list[dict[str, str]]:
    """内置任务流程列表，供直接调用方查询；工作台入口按「场景 × 取证策略」选流程，不读这里。"""
    from .workflows import DEFAULT_WORKFLOW, PUBLIC_WORKFLOWS

    return [
        {
            "name": wf.name,
            "description": wf.description,
            "default": str(wf.name == DEFAULT_WORKFLOW),
            "custom": "False",
        }
        for wf in PUBLIC_WORKFLOWS.values()
    ]


# 角色广场里可定制的内置角色（排除 coordinator/aggregator——它们是 compose/fanout 专用原语）。
# label/description 供角色广场展示——裸英文标识符对不熟悉本系统术语的用户过于晦涩。
# 声明顺序即管线执行序（规划→研究→反思→综合→评审），角色列表按此展示而非字母序。
# 内置可组合角色名 → 其 behavior（工作台写作者角色名与 behavior 同名）
_BUILTIN_BEHAVIOR = {
    "planner": "plan",
    "researcher": "research",
    "reflector": "reflect",
    "synthesizer": "synthesize",
    "critic": "critique",
    "reader_translation": "paper_reader",
}
_COMPOSABLE_BUILTINS: dict[str, tuple[str, str]] = {
    "planner": (
        "规划师",
        "把研究问题拆解为若干可独立检索的子问题，并标注子问题间的依赖关系。",
    ),
    "researcher": (
        "研究员",
        "对子问题并行检索网络，只保留带逐字证据、通过程序验证的发现。",
    ),
    "reflector": (
        "反思者",
        "评估现有证据是否充分，不足时提出补洞子问题（通常配合反思循环使用）。",
    ),
    "synthesizer": (
        "综合者",
        "把已验证的发现综合成带 [n] 引用的最终报告；必须是工作流的唯一终端节点。",
    ),
    "critic": (
        "评审员",
        "对综合后的报告做批判性复核，指出遗漏、矛盾与修订建议。",
    ),
}


@app.get("/api/roles", dependencies=[Depends(require_api_key)])
async def list_roles(request: Request) -> list[dict[str, object]]:
    """角色广场的角色列表：内置角色 + 已启用的角色卡。"""
    from .catalog.runtime import terminal_roles_for_cards
    from .registry import available
    from .workbench.roles import CARD_WRITER_BEHAVIORS

    specialized = {
        "research_writer": ("课题调研写作", "保留调研模板与证据检查，配置专业写作要求。"),
        "survey_writer": ("文献综述写作", "组织论文比较、研究脉络与方向，保留综述交付流程。"),
        "paper_reader": ("论文精读", "保留原文读取、摘要翻译与创新点分析流程。"),
        "reader_translation": (
            "论文对照翻译",
            "为 PDF 双栏版面对照翻译与划词语境解释单独配置模型渠道。",
        ),
        "peer_reviewer": ("论文审稿", "保留审稿结构、评分与依据核对流程。"),
        "slide_writer": ("汇报幻灯片", "保留幻灯片结构、内容核验与生成流程。"),
        "mindmap_writer": ("研究思维导图", "保留节点关系、引用与导图生成流程。"),
        "data_analyst": ("数据分析写作", "保留确定性统计计算与图表生成，配置统计解读要求。"),
    }
    metadata = {**_COMPOSABLE_BUILTINS, **specialized}
    builtin = {n for n in available() if n in metadata}
    builtin.add("reader_translation")
    roles: dict[str, dict[str, object]] = {
        name: {
            "name": name,
            "label": metadata[name][0],
            "description": metadata[name][1],
            "icon": "◆",
            "builtin": True,
            "produces_report": name == "synthesizer" or name in CARD_WRITER_BEHAVIORS,
        }
        for name in metadata
        if name in builtin
    }
    try:
        cards = [card for card in await request.app.state.catalog.list_agents() if card.enabled]
        terminal_roles = terminal_roles_for_cards(cards)
        for card in cards:
            # 同名卡片只调提示词或模型时仍是内置角色；改了 behavior 就是另一个角色
            is_builtin = card.name in builtin and card.behavior == _BUILTIN_BEHAVIOR.get(
                card.name, card.name
            )
            roles[card.name] = {
                "name": card.name,
                "label": card.display_name or (metadata[card.name][0] if is_builtin else card.name),
                "description": card.description or (metadata[card.name][1] if is_builtin else ""),
                "icon": roles[card.name]["icon"] if is_builtin else card.icon,
                "builtin": is_builtin,
                "produces_report": card.name in terminal_roles,
            }
    except Exception:
        logger.exception("读取自定义角色卡片失败，仅返回内置角色")
    return list(roles.values())


async def _sync_app_settings(app: Any) -> Settings:
    """Refresh in-memory Settings when another replica committed a newer ConfigStore version."""
    current: Settings = app.state.settings
    catalog = getattr(app.state, "catalog", None)
    if catalog is None:
        return current
    synced = await sync_effective_settings(current, catalog)
    if synced is not current:
        app.state.settings = synced
        consumer = getattr(app.state, "inline_worker", None)
        if consumer is not None:
            consumer.settings = synced
    return synced


def _config_view_for_principal(settings: Settings, principal: Principal) -> ConfigView:
    view = _config_view(settings)
    view.version = settings.runtime_config_version
    view.access = {"id": principal.id, "role": principal.role}
    if not principal.can_manage:
        for name in (
            "llm_api_key_hint",
            "tavily_api_key_hint",
            "brave_api_key_hint",
            "serper_api_key_hint",
            "xai_api_key_hint",
        ):
            setattr(view, name, "")
    return view


@app.get("/api/config", dependencies=[Depends(require_api_key)])
async def get_config(request: Request) -> ConfigView:
    """当前全局配置（密钥脱敏）。"""
    principal = principal_for(request)
    try:
        current = await _sync_app_settings(request.app)
        return _config_view_for_principal(current, principal)
    except ValidationError:
        # 自愈：内存里的 Settings 被历史污染的 overrides（如 llm_model=null）弄脏时，
        # 以「环境变量 + 清洗后覆盖」重建并回写文件，端点恢复可用而非永久 500
        overrides = _sanitized_overrides(runtime_config.load_overrides())
        settings = runtime_config.apply_overrides(Settings(), overrides)
        request.app.state.settings = settings
        try:
            runtime_config.save_overrides(overrides)
        except OSError:
            logger.exception("回写清洗后的持久化配置失败")
        return _config_view_for_principal(settings, principal)


@app.get("/api/capabilities", dependencies=[Depends(require_api_key)])
async def get_capabilities() -> dict[str, dict[str, bool]]:
    from .report.capabilities import export_capabilities

    return {"exports": await run_blocking(export_capabilities)}


@app.put("/api/config", dependencies=[Depends(require_api_key)])
async def update_config(req: ConfigUpdate, request: Request) -> ConfigView:
    # Serialize read/validate/write/switch as one transaction. Without this,
    # concurrent PUTs can lose fields and a failed disk write leaves memory
    # using a configuration that was never persisted.
    async with _config_lock(request):
        return await _update_config_unlocked(req, request)


async def _update_config_unlocked(req: ConfigUpdate, request: Request) -> ConfigView:
    """更新并持久化全局配置；对后续创建的 run 生效。"""
    store = getattr(getattr(request.app.state, "catalog", None), "config_store", None)
    if isinstance(store, ConfigStore):
        current = await store.load(request.app.state.settings)
        changes = req.model_dump(exclude_unset=True, exclude={"version"})
        if "quality" in changes:
            try:
                changes["quality"] = _merge_quality(current, changes["quality"])
            except ValueError as exc:
                raise HTTPException(422, f"配置非法：{exc}") from exc
        changes = {
            name: value
            for name, value in changes.items()
            if name not in runtime_config.SECRET_FIELDS or value
        }
        if "llm_base_url" in changes:
            changes["llm_base_url"] = changes["llm_base_url"] or None
        try:
            updated = runtime_config.apply_overrides(current, changes)
            await _validate_runtime_provider_url(updated)
            if updated.search_profile_ids:
                from .catalog.search import validate_search_bindings

                await validate_search_bindings(
                    request.app.state.catalog, updated, list(updated.search_profile_ids)
                )
            updated = await store.save(
                updated,
                expected_version=req.version
                if req.version is not None
                else current.runtime_config_version,
                secrets_changed=bool(set(changes) & runtime_config.SECRET_FIELDS),
            )
        except ConfigConflictError as exc:
            raise HTTPException(409, str(exc)) from exc
        except (ValueError, TypeError) as exc:
            raise HTTPException(422, f"配置非法：{exc}") from exc
        request.app.state.settings = updated
        return await get_config(request)
    overrides = _sanitized_overrides(runtime_config.load_overrides())
    # Runtime-entered credentials are intentionally absent from the JSON
    # file. Preserve them across later non-secret settings updates.
    for secret_field in runtime_config.SECRET_FIELDS:
        current_secret = getattr(request.app.state.settings, secret_field, "")
        if current_secret:
            overrides[secret_field] = current_secret
    payload = req.model_dump(exclude_unset=True, exclude={"version"})
    for key, value in payload.items():
        if key in runtime_config.SECRET_FIELDS:
            if value:  # 空＝保持不变（不被脱敏表单覆盖清空）
                overrides[key] = value
        elif key == "llm_base_url":
            overrides[key] = value or None  # 显式空串＝清空回默认端点
        elif key == "quality":
            try:
                overrides[key] = _merge_quality(request.app.state.settings, value)
            except ValueError as e:
                raise HTTPException(status_code=422, detail=f"配置非法：{e}") from e
        else:
            overrides[key] = value
    # 以「环境变量 + 新覆盖」重建，复用 Settings.__post_init__ 范围校验；
    # 响应视图也必须先构造成功——全部校验通过后才允许提交内存状态与落盘
    try:
        new_settings = runtime_config.apply_overrides(Settings(), overrides)
        if new_settings.search_profile_ids:
            from .catalog.search import validate_search_bindings

            await validate_search_bindings(
                getattr(request.app.state, "catalog", None),
                new_settings,
                list(new_settings.search_profile_ids),
            )
        try:
            await validate_provider_url_resolved(
                new_settings.llm_base_url,
                allow_private=new_settings.allow_private_provider_urls,
                allowlist=new_settings.provider_host_allowlist,
            )
        except ProviderURLPolicyError as exc:
            raise ValueError(f"llm_base_url 无效：{exc}") from exc
        view = _config_view(new_settings)
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=422, detail=f"配置非法：{e}") from e
    # Persist first. A failed replace must leave the running process on the
    # previous settings so a 500 response does not create split-brain state.
    try:
        runtime_config.save_overrides(overrides)
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail="failed to persist runtime configuration"
        ) from exc
    request.app.state.settings = new_settings
    return view


@app.get("/api/runs", dependencies=[Depends(require_api_key)])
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


@app.get("/api/tags", dependencies=[Depends(require_api_key)])
async def list_tags(request: Request) -> list[TagCount]:
    repo: ResearchRepository = request.app.state.repo
    principal = principal_for(request)
    return await repo.list_tags(owner_id=None if principal.can_manage else principal.id)


async def _delete_run_if_idle(repo: ResearchRepository, run_id: str, qa_store: Any = None) -> str:
    from .workbench.qa_store import InMemoryQaStore

    try:
        if isinstance(qa_store, InMemoryQaStore):
            async with qa_store._request_lock:
                bound = [c for c in qa_store._items.values() if c.run_id == run_id]
                if any(m.status in {"pending", "running"} for c in bound for m in c.messages):
                    return "leased"
                result = await _delete_idle_run(repo, run_id)
                if result == "deleted":
                    for conversation in bound:
                        await qa_store.delete(conversation.id)
                return result
        return await _delete_idle_run(repo, run_id)
    except RunHasActiveChildren:
        return "leased"


async def _delete_idle_run(repo: ResearchRepository, run_id: str) -> str:
    detail = await repo.get_run(run_id)
    if detail is None:
        return "missing"
    if detail.status in RUN_ACTIVE_STATUSES:
        return "leased"
    if detail.orchestration is None:
        if detail.status in RUN_ACTIVE_STATUSES:
            # Legacy workers created the workflow row after the research row,
            # so these states can still represent active work without a lease.
            return "leased"
        return "deleted" if await repo.delete_run(run_id) else "missing"

    owner = uuid4().hex
    if not await repo.acquire_lease(run_id, owner):
        return "leased"
    try:
        return "deleted" if await repo.delete_run(run_id) else "missing"
    finally:
        # Deletion cascades the lease row; release remains useful if a
        # concurrent delete won after acquisition or deletion raised.
        try:
            await repo.release_lease(run_id, owner)
        except Exception:
            logger.exception("failed to release delete lease for %s", run_id)


@app.delete("/api/runs/{run_id}", status_code=204, dependencies=[Depends(require_api_key)])
async def delete_run(run_id: str, request: Request) -> Response:
    app_ = request.app
    if app_.state.live.get(run_id) is not None:
        raise HTTPException(status_code=409, detail="运行进行中，无法删除")
    outcome = await _delete_run_if_idle(
        app_.state.repo, run_id, getattr(app_.state, "qa_store", None)
    )
    if outcome == "leased":
        raise HTTPException(status_code=409, detail="任务或关联问答、导出仍在处理中，无法删除")
    if outcome == "missing":
        raise HTTPException(status_code=404, detail="run not found")
    await cleanup_artifacts(app_.state.repo, app_.state.settings)
    return Response(status_code=204)


@app.post("/api/runs/batch_delete", dependencies=[Depends(require_api_key)])
async def batch_delete(req: BatchDeleteRequest, request: Request) -> BatchDeleteResponse:
    app_ = request.app
    deleted = skipped = 0
    deleted_ids: list[str] = []
    principal = principal_for(request)
    for run_id in dict.fromkeys(req.ids):
        if not principal.can_manage and await app_.state.repo.get_run_owner(run_id) != principal.id:
            skipped += 1
            continue
        if app_.state.live.get(run_id) is not None:
            skipped += 1  # 进行中：跳过而非报错，批量操作尽量推进
            continue
        outcome = await _delete_run_if_idle(
            app_.state.repo, run_id, getattr(app_.state, "qa_store", None)
        )
        if outcome == "leased":
            skipped += 1
        elif outcome == "deleted":
            deleted += 1
            deleted_ids.append(run_id)
        else:
            skipped += 1
    await cleanup_artifacts(app_.state.repo, app_.state.settings)
    return BatchDeleteResponse(deleted=deleted, skipped=skipped, deleted_ids=deleted_ids)


@app.put("/api/runs/{run_id}/tags", dependencies=[Depends(require_api_key)])
async def set_tags(run_id: str, req: TagsUpdate, request: Request) -> RunDetail:
    repo: ResearchRepository = request.app.state.repo
    if await repo.get_run(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")
    await repo.set_tags(run_id, req.tags)
    detail = await repo.get_run(run_id)
    if detail is None:  # 理论不可达（上面已校验）；类型收敛
        raise HTTPException(status_code=404, detail="run not found")
    return await _enrich_run_detail(repo, detail)


async def _enrich_run_detail(repo: ResearchRepository, detail: RunDetail) -> RunDetail:
    from .cancellation import cancellation_notice

    detail.status_notice = cancellation_notice(detail)
    # Keep the detail payload bounded; callers that need the complete history
    # can page through the dedicated events endpoint.
    detail.events = await repo.get_events(detail.id, limit=_RUN_DETAIL_EVENT_LIMIT)
    scratch = detail.orchestration.checkpoint.get("scratch", {}) if detail.orchestration else {}
    completion = scratch.get("_completion") if isinstance(scratch, dict) else None
    detail.completion = completion if isinstance(completion, dict) else None
    from .workbench.workflow_state import derive_workflow_state

    detail.workflow = (
        detail.completion.get("workflow")
        if (
            isinstance(detail.completion, dict)
            and isinstance(detail.completion.get("workflow"), dict)
        )
        else derive_workflow_state(
            detail,
            None,
            detail.completion.get("issues", []) if isinstance(detail.completion, dict) else [],
        )
    )
    if detail.completion is not None and "workflow" not in detail.completion:
        detail.completion["workflow"] = detail.workflow
    raw_manifest = scratch.get(RUN_MANIFEST_CHECKPOINT_KEY) if isinstance(scratch, dict) else None
    if raw_manifest is not None:
        detail.manifest = RunManifest.model_validate(raw_manifest)
    raw_intent = scratch.get(INTENT_SCRATCH_KEY) if isinstance(scratch, dict) else None
    if raw_intent is not None:
        try:
            detail.intent = IntentDecision.model_validate(raw_intent)
        except ValidationError:
            # 旧 checkpoint 的意图结构可能与当前 schema 不符；不能让历史详情整体 500。
            logger.warning("run %s has an unreadable intent decision", detail.id)
    require_corroboration = _run_requires_corroboration(detail)
    # The event list in the response is intentionally bounded for browser
    # payloads.  Quality and safety counters must use the complete durable
    # event stream; otherwise a late source-policy event disappears from the
    # displayed metrics merely because the run produced more than 2,000
    # earlier progress events.
    from .persistence.event_metrics import blocked_source_count

    detail.metrics = quality_metrics(detail, require_corroboration=require_corroboration)
    detail.metrics.blocked_sources = await blocked_source_count(repo, detail.id) or 0
    return detail


async def _load_report_document(
    request: Request, run_id: str, *, include_hsi_tables: bool | None
) -> ReportDocument:
    # ``include_hsi_tables`` 为 None 表示调用方没有带这个查询参数：由 ReportService 按
    # 任务冻结的领域档案决定是否附高光谱固定表。显式的 true / false 原样下传。
    service = ReportService(
        request.app.state.repo, assembler=assemble_document, event_limit=_DOCUMENT_EVENT_LIMIT
    )
    try:
        document = await service.document(run_id, include_hsi_tables=include_hsi_tables)
    except ReportNotFoundError as exc:
        raise HTTPException(404, "run not found") from exc
    expected = request.query_params.get("version")
    if expected is not None:
        if not re.fullmatch(r"[0-9a-f]{64}", expected):
            raise HTTPException(422, "文档版本标识无效")
        if expected != document.content_version:
            raise HTTPException(
                409,
                {
                    "code": "document_version_changed",
                    "message": "报告内容已变化，请刷新预览后再导出；未下载其他版本",
                    "expected_version": expected,
                    "current_version": document.content_version,
                },
            )
    return document


def _download_headers(run_id: str, document: ReportDocument, suffix: str) -> dict[str, str]:
    """导出下载头：ASCII 文件名兜底 + RFC 5987 ``filename*`` 带上报告标题。

    只给 ``research-<uuid>.md`` 时，用户下载一批报告后根本分不清哪份是哪份；
    带 ``filename*`` 的中文标题由浏览器 / 前端 ``downloadFilename`` 优先采用。
    """

    safe_run_id = re.sub(r"[^A-Za-z0-9._-]", "_", run_id).strip("._-")[:80] or "run"
    disposition = f'attachment; filename="research-{safe_run_id}{suffix}"'
    title = re.sub(r"^\s*#{1,6}\s+", "", document.title or document.query)
    title = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", title).strip(" ._")[:60]
    if title:
        disposition += f"; filename*=UTF-8''{quote(title + suffix, safe='')}"
    # 报告内容受鉴权保护，不允许共享缓存或磁盘缓存留存
    return {
        "Content-Disposition": disposition,
        "Cache-Control": "private, no-store",
        "X-Content-Version": document.content_version,
    }


@app.get("/api/runs/{run_id}", dependencies=[Depends(require_api_key)])
async def get_run(run_id: str, request: Request) -> RunDetail:
    repo: ResearchRepository = request.app.state.repo
    detail = await repo.get_run(run_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="run not found")
    return await _enrich_run_detail(repo, detail)


@app.get("/api/runs/{run_id}/document", dependencies=[Depends(require_api_key)])
async def get_run_document(
    run_id: str,
    request: Request,
    response: Response,
    include_hsi_tables: bool | None = Query(default=None),
) -> ReportDocument:
    """结构化报告文档：证据装置随报告一起交付，不再只存在于前端的即时 join。

    这是 Markdown / HTML / 打印三种导出的共同数据源。它与 ``GET /api/runs/{id}``
    并列而不是取代后者——``RunDetail`` 仍按原样返回 ``report.citations`` 等字段，
    既有前端与质量指标链路不受影响。
    """
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    response.headers["X-Content-Version"] = document.content_version
    response.headers["Cache-Control"] = "private, no-store"
    return document


def _render_retry_token(request: Request) -> str | None:
    token = request.headers.get("x-render-retry")
    if token is not None and not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", token):
        raise HTTPException(422, "渲染重试标识无效")
    return token


async def _queued_document_render(
    request: Request, run_id: str, document: ReportDocument, format: str, **options: Any
) -> Any:
    from .render_service import service_for

    detail = await request.app.state.repo.get_run(run_id)
    if detail is None:
        raise HTTPException(404, "run not found")
    from .workbench.publish import delivery_fingerprint

    if document.source_version != delivery_fingerprint(detail):
        raise HTTPException(
            409,
            {
                "code": "document_version_changed",
                "message": "导出期间研究定稿已变化，请刷新预览后再导出",
            },
        )
    # Export sidecars must come from this same checked source snapshot, even
    # when a handler read a different revision before reaching the queue.
    if "sources" in options:
        options["sources"] = detail.sources
    if "manifest" in options:
        options["manifest"] = (await _enrich_run_detail(request.app.state.repo, detail)).manifest
    try:
        return await service_for(request.app.state.repo, request.app.state.settings).export(
            detail, document, format, retry_token=_render_retry_token(request), **options
        )
    except FileNotFoundError as exc:
        raise HTTPException(404, "渲染任务或文件已删除") from exc
    except TimeoutError as exc:
        raise HTTPException(503, str(exc)) from exc
    except OSError as exc:
        raise HTTPException(503, "导出文件读写失败，请稍后重试") from exc


@app.get("/api/runs/{run_id}/document.md", dependencies=[Depends(require_api_key)])
async def get_run_document_markdown(
    run_id: str,
    request: Request,
    include_hsi_tables: bool | None = Query(default=None),
) -> PlainTextResponse:
    """Download the report as Markdown, with the evidence apparatus included.

    This is deliberately not the same bytes as ``report.markdown``.  That field
    is the synthesizer's prose alone; downloading it drops the very things that
    make the report auditable — the per-claim verification status, the quote
    that was matched, the snapshot hash.  ``render_markdown`` projects the same
    assembled document the CSV/XLSX/PDF exports use, so every format makes the
    same claims about the same run.
    """
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    try:
        markdown_text = await _queued_document_render(request, run_id, document, "md")
    except ChartDataError as exc:
        # A chart whose source table is missing means assembly produced an
        # inconsistent document.  Surface it rather than shipping a file with
        # a silently dropped section.
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return PlainTextResponse(
        markdown_text,
        media_type="text/markdown; charset=utf-8",
        headers=_download_headers(run_id, document, ".md"),
    )


@app.get("/api/runs/{run_id}/document.csv", dependencies=[Depends(require_api_key)])
async def get_run_document_csv(
    run_id: str,
    request: Request,
    table_id: str | None = Query(default=None, min_length=1, max_length=128),
    include_hsi_tables: bool | None = Query(default=None),
) -> PlainTextResponse:
    """Download one structured report table as UTF-8 CSV.

    Reports can contain heterogeneous tables, so ``table_id`` is required
    when more than one ``TableBlock`` is present.  A run without a table (for
    example, while it is still streaming) returns an empty CSV body.
    """
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    try:
        csv_text = await _queued_document_render(
            request, run_id, document, "csv", table_id=table_id
        )
    except CsvTableNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except CsvTableSelectionError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # 下载到本地后没有 HTTP 头可依，中文 Windows 的 Excel 会按 GBK 打开；
    # UTF-8 BOM 让它识别编码。只加在下载端点，render_csv 本身保持纯文本。
    return PlainTextResponse(
        "﻿" + csv_text if csv_text else csv_text,
        media_type="text/csv",
        headers=_download_headers(run_id, document, ".csv"),
    )


@app.get("/api/runs/{run_id}/document.xlsx", dependencies=[Depends(require_api_key)])
async def get_run_document_xlsx(
    run_id: str,
    request: Request,
    table_id: str | None = Query(default=None, min_length=1, max_length=128),
    include_hsi_tables: bool | None = Query(default=None),
) -> Response:
    """Download one structured report table as an XLSX workbook.

    ``openpyxl`` is an optional installation extra.  Delaying its import to
    ``render_xlsx`` keeps the API usable in minimal deployments; those
    deployments receive a clear 501 response only when this endpoint is
    requested.
    """
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    try:
        xlsx_bytes = await _queued_document_render(
            request, run_id, document, "xlsx", table_id=table_id
        )
    except XlsxDependencyError as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except XlsxTableNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except XlsxTableSelectionError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers=_download_headers(run_id, document, ".xlsx"),
    )


@app.get("/api/runs/{run_id}/document.pdf", dependencies=[Depends(require_api_key)])
async def get_run_document_pdf(
    run_id: str,
    request: Request,
    include_hsi_tables: bool | None = Query(default=None),
) -> Response:
    """Download a server-rendered PDF when the optional PDF extra is installed."""
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    _require_supported_report(document)
    try:
        pdf_bytes = await _queued_document_render(request, run_id, document, "pdf")
    except PdfExportUnavailable as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except PdfRenderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers=_download_headers(run_id, document, ".pdf"),
    )


@app.get("/api/runs/{run_id}/document.tex", dependencies=[Depends(require_api_key)])
async def get_run_document_latex(
    run_id: str,
    request: Request,
    profile: str = Query(default="academic", pattern="^(academic|technical|executive|appendix)$"),
    template: str = Query(default="ctexart", pattern="^(ctexart|ctexrep|ieeetran|acmart)$"),
    include_hsi_tables: bool | None = Query(default=None),
) -> PlainTextResponse:
    """Download the reproducible LaTeX source for an academic-style report."""
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    latex_options: dict[str, object] = {"profile": cast(ExportProfile, profile)}
    if template != "ctexart":
        latex_options["template"] = cast(LatexTemplateName, template)
    try:
        source = await _queued_document_render(request, run_id, document, "tex", **latex_options)
    except LatexRenderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return PlainTextResponse(
        source,
        media_type="application/x-tex; charset=utf-8",
        headers=_download_headers(run_id, document, ".tex"),
    )


@app.get("/api/runs/{run_id}/document.bib", dependencies=[Depends(require_api_key)])
async def get_run_document_bib(
    run_id: str,
    request: Request,
    include_hsi_tables: bool | None = Query(default=None),
) -> PlainTextResponse:
    """Download the same run's references as a deterministic BibTeX file."""
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    detail = await request.app.state.repo.get_run(run_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="run not found")
    bibtex = await _queued_document_render(request, run_id, document, "bib", sources=detail.sources)
    return PlainTextResponse(
        bibtex,
        media_type="application/x-bibtex; charset=utf-8",
        headers=_download_headers(run_id, document, ".bib"),
    )


@app.get("/api/runs/{run_id}/document.bundle.zip", dependencies=[Depends(require_api_key)])
async def get_run_document_bundle(
    run_id: str,
    request: Request,
    profile: str = Query(default="academic", pattern="^(academic|technical|executive|appendix)$"),
    template: str = Query(default="ctexart", pattern="^(ctexart|ctexrep|ieeetran|acmart)$"),
    include_hsi_tables: bool | None = Query(default=None),
) -> Response:
    """Download the complete non-secret reproducibility bundle for a run."""
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    detail = await request.app.state.repo.get_run(run_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="run not found")
    detail = await _enrich_run_detail(request.app.state.repo, detail)
    try:
        bundle = await _queued_document_render(
            request,
            run_id,
            document,
            "bundle",
            manifest=detail.manifest,
            sources=detail.sources,
            profile=cast(ExportProfile, profile),
            template=cast(LatexTemplateName, template),
        )
    except LatexRenderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return Response(
        content=bundle,
        media_type="application/zip",
        headers=_download_headers(run_id, document, "-bundle.zip"),
    )


@app.get("/api/runs/{run_id}/document.paper.pdf", dependencies=[Depends(require_api_key)])
async def get_run_document_paper_pdf(
    run_id: str,
    request: Request,
    profile: str = Query(default="academic", pattern="^(academic|technical|executive|appendix)$"),
    template: str = Query(default="ctexart", pattern="^(ctexart|ctexrep|ieeetran|acmart)$"),
    include_hsi_tables: bool | None = Query(default=None),
) -> Response:
    """Compile a paper-style PDF from the fixed XeLaTeX template."""
    document = await _load_report_document(request, run_id, include_hsi_tables=include_hsi_tables)
    _require_supported_report(document)
    try:
        pdf_bytes = await _queued_document_render(
            request,
            run_id,
            document,
            "paper-pdf",
            profile=cast(ExportProfile, profile),
            template=cast(LatexTemplateName, template),
        )
    except LatexExportUnavailable as exc:
        raise HTTPException(status_code=501, detail=str(exc)) from exc
    except LatexRenderError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers=_download_headers(run_id, document, "-paper.pdf"),
    )


def _require_supported_report(document: ReportDocument) -> None:
    validation = document.final_validation
    if validation is not None and validation.support_status == "fail":
        raise HTTPException(
            409,
            {
                "code": "report_support_failed",
                "message": "正文结论依据未通过核验，暂不生成正式 PDF",
                "issues": validation.issues,
            },
        )


@app.get("/api/runs/{run_id}/events", dependencies=[Depends(require_api_key)])
async def get_events(
    run_id: str,
    request: Request,
    after_seq: int = Query(0, ge=0, le=2_147_483_647),
    limit: int = Query(500, ge=1, le=2000),
) -> list[Event]:
    """事件回放。after_seq 为「跳过前 N 条」的偏移语义（客户端传已收到的条数）。"""
    repo: ResearchRepository = request.app.state.repo
    # 与 /stream 一致：未知 run 返回 404，而非 200 + 空列表（区分「不存在」与「无事件」）
    if request.app.state.live.get(run_id) is None and await repo.get_run_status(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")
    return await repo.get_events(run_id, after_seq=after_seq, limit=limit)


@app.get("/api/runs/{run_id}/stream", dependencies=[Depends(require_api_key)])
async def stream_run(
    run_id: str,
    request: Request,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
) -> StreamingResponse:
    app_ = request.app
    # 未知 run 返回 404，而非 200 + 空流（让客户端能区分「不存在」与「无事件」）
    if app_.state.live.get(run_id) is None and await app_.state.repo.get_run_status(run_id) is None:
        raise HTTPException(status_code=404, detail="run not found")

    after_seq = 0
    if last_event_id:
        try:
            after_seq = int(last_event_id) + 1
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="invalid Last-Event-ID") from exc
        if after_seq < 0 or after_seq > 2_147_483_647:
            raise HTTPException(status_code=400, detail="invalid Last-Event-ID")

    async def gen() -> AsyncIterator[str]:
        async for chunk in _stream_run_sse(app_, run_id, after_seq=after_seq):
            yield chunk

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.get("/api/research", dependencies=[Depends(require_api_key)], deprecated=True)
async def research(
    request: Request,
    q: str = Query(..., description="研究问题", min_length=1, max_length=2000),
) -> StreamingResponse:
    """兼容旧 SSE 客户端，但执行统一走持久化 run 交付链路。"""
    try:
        req = CreateRunRequest(query=q, clarified=True)
    except ValidationError as exc:
        errors = exc.errors()
        first = errors[0].get("msg", "研究问题格式无效") if errors else "研究问题格式无效"
        raise HTTPException(422, first.removeprefix("Value error, ")) from exc
    created = await create_run(
        req,
        request,
        Response(),
        idempotency_key=None,
    )
    response = await stream_run(created.run_id, request, last_event_id=None)
    response.headers["X-Run-ID"] = created.run_id
    return response


@app.api_route(
    "/api/{full_path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    include_in_schema=False,
    dependencies=[Depends(require_api_key)],
)
async def unknown_api_route(full_path: str) -> None:
    """Keep unknown API paths JSON/unauthenticated instead of SPA HTML."""
    raise HTTPException(status_code=404, detail="not found")


@app.get("/{full_path:path}", response_class=HTMLResponse, include_in_schema=False)
async def spa_fallback(full_path: str) -> Response:
    """SPA history 路由回退：非 /api 路径一律返回前端入口，支持深链接刷新。

    具体路由（/、/healthz、/api/*）按声明顺序优先匹配；此 catch-all 只接管
    其余未注册的 GET 路径（如 /history、/runs/{id}）。
    """
    if full_path.startswith("api/") or "\x00" in full_path:
        raise HTTPException(status_code=404, detail="not found")
    root = _FRONTEND_DIST.parent.resolve()
    candidate = (root / full_path).resolve()
    # Serve only public build assets. Never let SPA fallback disguise a missing asset as HTML.
    if not candidate.is_relative_to(root) or any(
        part.startswith(".") for part in Path(full_path).parts
    ):
        raise HTTPException(404, "not found")
    if candidate.suffix.lower() in {
        ".js",
        ".svg",
        ".png",
        ".ico",
        ".webp",
        ".jpg",
        ".jpeg",
        ".woff2",
        ".txt",
        ".json",
    }:
        if candidate.is_file():
            return FileResponse(candidate, headers={"Cache-Control": "public, max-age=3600"})
        raise HTTPException(404, "asset not found")
    if candidate.suffix and not full_path.startswith("runs/"):
        raise HTTPException(404, "asset not found")
    return await index()
