"""Project workflow attempts and committed outputs onto the plan without doing I/O."""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import TYPE_CHECKING, Any

from ..planning import ArtifactSpec, ExecutionPlan, ExecutionStep, PlanStatus, StepStatus
from .types import StepRun, WorkflowRun

if TYPE_CHECKING:
    from ..workflow import Workflow


PLAN_SCRATCH_KEY = "_execution_plan"
ARTIFACT_SLUG_SCRATCH_KEY = "_artifact_slug"
ARTIFACT_MANIFEST_SCRATCH_KEY = "_artifact_manifest"


# Generic planner steps can produce a useful overall report even when a model
# refuses or times out on one intermediate step.  Those task-level gaps map to
# Vela's ``partial`` state.  Failures that clearly belong to the execution
# substrate (storage, authorization, leasing, or command dispatch) remain
# ``failed`` so they can trigger retry/alert handling.
_INFRA_FAILURE_MARKERS = (
    "artifact",
    "storage",
    "permission",
    "unauthorized",
    "authentication",
    "forbidden",
    "lease",
    "scheduling",
    "scheduler",
    "command runner",
    "operation runner",
    "required operation output",
    "path escapes",
    "control file",
    "control json",
)


def _is_infrastructure_step_failure(error: object) -> bool:
    message = str(error or "").casefold()
    return any(marker in message for marker in _INFRA_FAILURE_MARKERS)


def _bindings(
    plan: ExecutionPlan, step_mapping: Mapping[str, str] | None
) -> dict[str, ExecutionStep] | None:
    """Only an entirely unbound legacy plan can use positions in the run log."""
    if step_mapping:
        return {step_mapping[s.id]: s for s in plan.steps if s.id in step_mapping}
    by_node = {
        node_id: step
        for step in plan.steps
        if isinstance(node_id := step.metadata.get("source_node_id"), str) and node_id
    }
    return by_node or None


def plan_step_for_runtime(
    plan: ExecutionPlan,
    workflow: Workflow,
    runtime_step: StepRun,
    *,
    index: int | None = None,
    step_mapping: Mapping[str, str] | None = None,
) -> ExecutionStep | None:
    """Resolve an individual attempt using the same bindings as the checkpoint writer."""
    bindings = _bindings(plan, step_mapping)
    if bindings is not None:
        return bindings.get(runtime_step.node_id)
    if index is not None and 0 <= index < len(plan.steps):
        return plan.steps[index]
    return None


def _latest_attempts(
    plan: ExecutionPlan, run: WorkflowRun, bindings: Mapping[str, ExecutionStep] | None
) -> dict[str, StepRun]:
    if bindings is None:
        return {step.id: row for step, row in zip(plan.steps, run.steps, strict=False)}
    # Retries append attempts for the same node. Nested roles and repairs have
    # independent IDs and must never consume a top-level plan slot.
    return {bindings[row.node_id].id: row for row in run.steps if row.node_id in bindings}


def _matches_definition(run: WorkflowRun, bindings: Mapping[str, ExecutionStep]) -> bool:
    """Only a complete, matching root workflow can establish absence of an attempt."""
    definition = run.definition
    if definition.get("name") != run.workflow_name:
        return False
    if nodes := definition.get("nodes"):
        return set(bindings) == {node["id"] for node in nodes}
    steps = definition.get("steps", [])
    return set(bindings) == {f"step-{i + 1}" for i in range(len(steps))}


def project_checkpoint(
    plan: ExecutionPlan,
    run: WorkflowRun,
    *,
    step_mapping: Mapping[str, str],
    scratch: Mapping[str, Any],
    output_paths: Sequence[str],
    has_useful_output: bool,
) -> None:
    """Attribute gaps, method receipts and paths to the same attempts as their statuses."""
    bindings = _bindings(plan, step_mapping)
    attempts = _latest_attempts(plan, run, bindings)
    complete_history = (
        bindings is not None
        and len(bindings) == len(plan.steps)
        and _matches_definition(run, bindings)
    )
    partial: set[str] = set()
    outputs: dict[str, list[str]] = {}
    raw = scratch.get("plan_step_results")
    results = raw if isinstance(raw, dict) else {}
    receipts = scratch.get("method_receipts", {})
    for index, step in enumerate(plan.steps):
        attempt = attempts.get(step.id)
        if attempt is None:
            # Old snapshots used the attempt at this index even if it belonged
            # to another node. Only undo states that could have come from it.
            if complete_history and index < len(run.steps):
                step.status = StepStatus.PENDING
                step.metadata.pop("failure", None)
                step.metadata.pop("gap_note", None)
            continue
        if (
            attempt.status == "failed"
            and attempt.agent in {"researcher", "reflector", "planner", "plan_executor"}
            and has_useful_output
            and not _is_infrastructure_step_failure(attempt.error)
        ):
            partial.add(step.id)
        if receipt := receipts.get(step.id):
            step.metadata["method_receipt"] = receipt
        result = results.get(step.id, {})
        if attempt.status == "succeeded" and result.get("status") == "partial":
            partial.add(step.id)
            step.metadata["gap_note"] = "; ".join(result.get("gaps", []))
        paths = list(result.get("paths", []))
        stage = step.metadata.get("workflow_agent") or step.metadata.get("workflow_kind")
        if stage:
            folder = str(stage).lower().replace(" ", "-")
            paths.extend(path for path in output_paths if f"/{folder}/" in path)
        if paths:
            outputs[step.id] = paths
    _update_plan(plan, attempts, outputs, partial)


def sync_plan_from_workflow(
    plan: ExecutionPlan,
    workflow_run: WorkflowRun | None,
    *,
    output_paths_by_step: Mapping[str, Iterable[str]] | None = None,
    step_mapping: Mapping[str, str] | None = None,
    partial_step_ids: Iterable[str] = (),
) -> ExecutionPlan:
    """Project runtime step statuses into planner statuses without guessing."""

    if workflow_run is None:
        return plan
    return _update_plan(
        plan,
        _latest_attempts(plan, workflow_run, _bindings(plan, step_mapping)),
        output_paths_by_step,
        set(partial_step_ids),
    )


def _update_plan(
    plan: ExecutionPlan,
    attempts: Mapping[str, StepRun],
    output_paths_by_step: Mapping[str, Iterable[str]] | None,
    partial_ids: set[str],
) -> ExecutionPlan:
    status_map = {
        "pending": StepStatus.PENDING,
        "ready": StepStatus.PENDING,
        "succeeded": StepStatus.DONE,
        "failed": StepStatus.FAILED,
        "skipped": StepStatus.SKIPPED,
        "cancelled": StepStatus.FAILED,
        "running": StepStatus.RUNNING,
        "retrying": StepStatus.RUNNING,
    }
    for plan_step in plan.steps:
        runtime_step = attempts.get(plan_step.id)
        if runtime_step is None:
            continue
        target = status_map.get(runtime_step.status)
        if target is None:
            continue
        if target in {StepStatus.FAILED, StepStatus.DONE} and plan_step.id in partial_ids:
            target = StepStatus.PARTIAL
        # Direct assignment is intentional here: the runtime may recover from
        # a prior ``partial``/``running`` snapshot, while transition rules are
        # enforced at plan authoring and worker boundaries.
        plan_step.status = target
        if target == StepStatus.FAILED:
            plan_step.metadata["failure"] = runtime_step.error or "workflow step failed"
            plan_step.metadata.pop("gap_note", None)
        elif target == StepStatus.PARTIAL:
            plan_step.metadata["gap_note"] = (
                runtime_step.error or plan_step.metadata.get("gap_note") or "incomplete output"
            )
            plan_step.metadata.pop("failure", None)
        else:
            plan_step.metadata.pop("failure", None)
            plan_step.metadata.pop("gap_note", None)
        if output_paths_by_step and plan_step.id in output_paths_by_step:
            existing = {artifact.path for artifact in plan_step.artifacts}
            for path in output_paths_by_step[plan_step.id]:
                artifact = ArtifactSpec(path=path, required=False)
                if artifact.path not in existing:
                    plan_step.artifacts.append(artifact)
                    existing.add(artifact.path)
    plan.status = (
        PlanStatus.DONE
        if all(step.status in {StepStatus.DONE, StepStatus.SKIPPED} for step in plan.steps)
        else PlanStatus.FAILED
        if any(step.status == StepStatus.FAILED for step in plan.steps)
        else PlanStatus.PARTIAL
        if any(step.status == StepStatus.PARTIAL for step in plan.steps)
        else PlanStatus.RUNNING
    )
    return plan
