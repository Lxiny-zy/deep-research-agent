"""Project one durable run into the bounded detail payload used by HTTP."""

from __future__ import annotations

import logging

from pydantic import ValidationError

from ..agents.intent_router import INTENT_SCRATCH_KEY
from ..intent.types import IntentDecision
from ..models import RunManifest
from ..persistence.event_metrics import blocked_source_count
from ..persistence.repository import ResearchRepository, RunDetail
from ..report.service import requires_corroboration
from ..reproducibility import RUN_MANIFEST_CHECKPOINT_KEY, quality_metrics
from .workflow_state import derive_workflow_state

logger = logging.getLogger(__name__)

# Keep the browser detail payload bounded; full history has its own endpoint.
RUN_DETAIL_EVENT_LIMIT = 2000


async def enrich_run_detail(repo: ResearchRepository, detail: RunDetail) -> RunDetail:
    """Attach the derived view fields shared by every run-detail response."""
    from ..cancellation import cancellation_notice

    detail.status_notice = cancellation_notice(detail)
    # Keep the detail payload bounded; callers that need the complete history
    # can page through the dedicated events endpoint.
    detail.events = await repo.get_events(detail.id, limit=RUN_DETAIL_EVENT_LIMIT)
    scratch = detail.orchestration.checkpoint.get("scratch", {}) if detail.orchestration else {}
    completion = scratch.get("_completion") if isinstance(scratch, dict) else None
    detail.completion = completion if isinstance(completion, dict) else None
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
    require_corroboration = requires_corroboration(detail)
    # The event list in the response is intentionally bounded for browser
    # payloads.  Quality and safety counters must use the complete durable
    # event stream; otherwise a late source-policy event disappears from the
    # displayed metrics merely because the run produced more than 2,000
    # earlier progress events.
    detail.metrics = quality_metrics(detail, require_corroboration=require_corroboration)
    detail.metrics.blocked_sources = await blocked_source_count(repo, detail.id) or 0
    return detail
