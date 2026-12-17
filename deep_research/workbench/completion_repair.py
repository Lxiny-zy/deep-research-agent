"""One checkpointed repair round before publishing a needs-review decision.

这一轮独立于写作阶段的修订次数：写作者把次数用完，恰恰说明还有问题没解决，
不能因此跳过交付前的最后一次修复。它本身只跑一次（``_completion_repair`` 记录保证
恢复后不重复），所以不会无限消耗。只在两种情况下不启动：

* 自动修订被关闭（``max_revisions == 0``）；
* 只剩待核条目、且上一轮修订已经停滞——再做一遍同样的局部修订不会有新结果；
  只剩表格单元格没通过逐格核验时同样不启动（段落修订够不着，整篇重写只会重掷已通过的正文）。
  仍有硬门问题时即使停滞也修：写作者会改用整篇重写，而不是重复同一种做法。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from copy import deepcopy
from dataclasses import replace
from typing import Any

from ..blocking import run_rendering
from ..config import Settings
from ..execution_policy import transient_failure
from ..persistence.repository import LeaseLostError, RunDetail
from .completion import assess_completion
from .content_revision import _CONTENT_GATES, revision_offer
from .prose_review import stored_review
from .publish import DeliveryBundle, delivery_fingerprint
from .quality import coerce_policy
from .revision import STALLED_STOPS, UNREVISABLE_STOPS
from .support import digest
from .writing_progress import WritingProgressError

REPAIR_KEY = "_completion_repair"
Persist = Callable[[RunDetail, bool], Awaitable[None]]
Revise = Callable[[RunDetail], Awaitable[RunDetail]]


def _scratch(detail: RunDetail) -> dict[str, Any]:
    assert detail.orchestration is not None
    return detail.orchestration.checkpoint.setdefault("scratch", {})


def content_rank(detail: RunDetail) -> tuple[int, int, int]:
    scratch = _scratch(detail)
    extras = scratch.get("workbench", {}).get("extras", {})
    audit = stored_review(scratch) or extras.get("node_review") or {}
    issues = set(audit.get("issues", []))
    issues.update(extras.get("revision", {}).get("remaining", []))
    issues.update(audit.get("requirements_review", {}).get("issues", []))
    replaced = bool(scratch.get("_report_validation", {}).get("fallback"))
    text = detail.report.markdown if detail.report else ""
    return int(replaced or not text.strip()), len(issues), -len(text)


def _repair_rank(
    detail: RunDetail, assessment: dict[str, Any]
) -> tuple[int, int, int, tuple[int, int, int]]:
    rank = content_rank(detail)
    return (
        rank[0],
        len(assessment.get("issues", [])),
        len(assessment.get("flagged", [])),
        rank,
    )


# 停滞（与写作者同一份定义），或只剩修订改不了的表格单元格：只剩待核条目时不再启动修复轮。
_STALLED = STALLED_STOPS | UNREVISABLE_STOPS


def _revision_budget(detail: RunDetail, settings: Settings) -> tuple[int, int, dict[str, Any]]:
    """（写作阶段已用修订次数, 次数上限, 修订记录）；上限为 0 表示自动修订已关闭。"""
    from .contract import contract_from_scratch

    scratch = _scratch(detail)
    contract = contract_from_scratch(scratch)
    policy = coerce_policy(contract.quality if contract is not None else settings.quality)
    revision = scratch.get("workbench", {}).get("extras", {}).get("revision", {})
    limit = min(policy.max_revisions, revision.get("budget_limit", policy.max_revisions))
    used = revision.get("revisions_used", max(0, revision.get("attempts", 1) - 1))
    return used, limit, revision


def _worth_revising_flagged(detail: RunDetail, settings: Settings) -> bool:
    """只有待核（可修订）问题时，自动修订开启且上一轮没有停滞才再修一轮。"""
    _, limit, revision = _revision_budget(detail, settings)
    return limit > 0 and revision.get("stop_reason") not in _STALLED


async def repair_completion(
    detail: RunDetail,
    settings: Settings,
    completion: dict[str, Any],
    *,
    revise: Revise,
    persist: Persist,
    emit: Callable[[str], Any],
    recover_transient: bool = False,
    repo: Any = None,
) -> tuple[RunDetail, dict[str, Any]]:
    if detail.orchestration is None:
        return detail, completion
    if completion.get("content_version") is None and completion.get("status") == "needs_review":
        # 交付文件生成中断（渲染进程被杀）时没有可修订的交付包；再渲染只会重复中断，
        # 留给用户在交付面板重新生成。
        return detail, completion
    working = deepcopy(detail)
    state = _scratch(working).get(REPAIR_KEY)
    if state is not None:
        if not isinstance(state, dict) or state.get("version") != 1:
            raise WritingProgressError("自动修复记录无法识别")
        if state.get("status") == "complete":
            return working, completion
    elif completion["status"] == "done" and not (
        completion.get("flagged") and _worth_revising_flagged(working, settings)
    ):
        # 只有建议、或待核问题上一轮已修不动时，不为它们单独启动修复轮。
        return working, completion
    else:
        state = {
            "version": 1,
            "status": "running",
            "input_version": delivery_fingerprint(working),
            "content": {"attempts": 0, "status": "pending"},
            "formats": {},
        }
        _scratch(working)[REPAIR_KEY] = state

    async def save(changed: bool = False) -> None:
        _scratch(working)[REPAIR_KEY] = state
        await persist(working, changed)
        _scratch(working)[REPAIR_KEY] = state

    await save()

    async def bundle_for(target: RunDetail | None = None) -> DeliveryBundle:
        from ..render_service import service_for

        return await service_for(repo, settings).build(
            working if target is None else target, automatic=True
        )

    bundle = await bundle_for()
    baseline_assessment = await run_rendering(
        assess_completion, working, bundle, render_root=settings.artifact_root
    )
    content = state["content"]
    if content["status"] in {"pending", "running"}:
        used, limit, revision = _revision_budget(working, settings)
        content.setdefault("budget_limit", limit)
        content.setdefault("baseline_revisions", used)
        # Use the existing eligibility rules without changing the actual run's status.
        offered = revision_offer(
            replace(working, status="needs_review"),
            [
                gate
                for gate in bundle.gates
                if (gate.blocking_issues or gate.flagged)
                and not (
                    gate.name == "citation"
                    and gate.metrics.get("retrieval_shortfall", 0) > 0
                    and gate.metrics.get("used", 0) >= gate.metrics.get("available", 0)
                )
            ],
        )
        if content["status"] == "pending":
            blocked = any(gate.blocking_issues for gate in bundle.gates)
            if limit <= 0:
                offered.update(available=False, reason="自动修订已关闭（最多返工次数为 0）。")
            elif not blocked and revision.get("stop_reason") in _STALLED:
                offered.update(
                    available=False, reason="上一轮修订没有改善，保留已有正文与待核条目。"
                )
        if offered["available"]:
            content.update(
                status="running", attempts=1, revisions_used=content["baseline_revisions"] + 1
            )
            content.setdefault(
                "issues",
                [
                    issue
                    for gate in bundle.gates
                    if gate.name in _CONTENT_GATES
                    for issue in [*(gate.blocking_issues or []), *gate.flagged]
                ],
            )
            # 阻断交付的那一部分单独交给写作者：其中有逐段改写够不着的问题
            # （篇幅、章节、任务要求）时，这一轮要整篇重写而不是只改个别段落。
            content.setdefault(
                "blocking",
                [
                    issue
                    for gate in bundle.gates
                    if gate.name in _CONTENT_GATES
                    for issue in gate.blocking_issues or []
                ],
            )
            await save()
            emit(
                "交付仍有阻断内容，自动尝试一轮定向修订…"
                if any(gate.blocking_issues for gate in bundle.gates)
                else "交付仍有待核段落，自动尝试一轮定向修订…"
            )
            try:
                candidate = await revise(deepcopy(working))
                candidate_bundle = await bundle_for(candidate)
                candidate_assessment = await run_rendering(
                    assess_completion,
                    candidate,
                    candidate_bundle,
                    render_root=settings.artifact_root,
                )
            except (LeaseLostError, WritingProgressError):
                raise
            except Exception as exc:
                if recover_transient and transient_failure(exc):
                    await save()
                    raise
                content["error"] = type(exc).__name__
                content["status"] = "failed"
                await save()
            else:
                improved = _repair_rank(candidate, candidate_assessment) < _repair_rank(
                    working, baseline_assessment
                )
                if improved:
                    working = candidate
                    _scratch(working)[REPAIR_KEY] = state
                    bundle = candidate_bundle
                content.update(status="complete", improved=improved)
                content["revisions_used"] = content["baseline_revisions"] + 1
                await save(improved)
        else:
            content.update(status="skipped", reason=offered["reason"])
            await save()

    planned = state.get("format_targets")
    if planned is None:
        planned = sorted(
            {failure["format"] for failure in bundle.failures if failure.get("retryable")}
        )
        state["format_targets"] = planned
        await save()
    for target in planned:
        attempt = state["formats"].get(target)
        if attempt is None:
            attempt = {
                "status": "running",
                "base_version": bundle.content_version,
                "request_id": "auto-" + digest([detail.id, state["input_version"], target])[:59],
            }
            state["formats"][target] = attempt
            await save()
        if attempt["status"] != "running":
            continue
        emit(f"自动重试 {target.upper()} 交付文件…")
        from ..render_service import service_for

        bundle = await service_for(repo, settings).retry(
            working, attempt["base_version"], target, attempt["request_id"], automatic=True
        )
        attempt.update(status="complete", content_version=bundle.content_version)
        await save()
    state["status"] = "complete"
    await save()
    return working, await run_rendering(
        assess_completion, working, bundle, render_root=settings.artifact_root
    )
