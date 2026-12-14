from __future__ import annotations

import re

from deep_research.orchestration import StepRun, StepStatus, WorkflowRun
from deep_research.orchestration.projection import project_checkpoint
from deep_research.planner_runtime import (
    build_execution_plan,
    plan_step_for_runtime,
    sync_plan_from_workflow,
)
from deep_research.workflow import Step, Workflow


def test_projection_keeps_declared_skills_in_canonical_field() -> None:
    workflow = Workflow(
        name="skill projection",
        steps=[Step(agent="researcher", metadata={"prompt": "search"})],
    )

    plan = build_execution_plan(
        "skill projection",
        workflow,
        skills_by_step={"step-1-researcher": ["academic-search"]},
    )

    assert plan.steps[0].skills == ["academic-search"]
    assert plan.steps[0].metadata["skills"] == ["academic-search"]


def test_projection_sanitizes_non_ascii_role_names_for_step_ids() -> None:
    workflow = Workflow(name="custom role", steps=[Step(agent="研究员")])

    plan = build_execution_plan("custom role", workflow)

    assert re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", plan.steps[0].id)
    assert plan.steps[0].id == "step-1-step"


def _attempt(
    node: str, status: StepStatus = StepStatus.SUCCEEDED, error: str | None = None
) -> StepRun:
    return StepRun(node_id=node, label=node, kind="agent", status=status, error=error)


def test_retry_and_nested_history_cannot_complete_an_unstarted_step() -> None:
    workflow = Workflow(
        name="retry", steps=[Step(agent=role) for role in ("planner", "researcher", "synthesizer")]
    )
    plan = build_execution_plan("retry", workflow)
    run = WorkflowRun(workflow_name=workflow.name)
    run.steps.extend(
        [
            _attempt("step-1", StepStatus.FAILED, "failed"),
            _attempt("step-1"),
            _attempt("nested-abc"),
        ]
    )
    sync_plan_from_workflow(plan, run)
    assert [step.status for step in plan.steps] == ["done", "pending", "pending"]
    assert plan.status == "running"
    assert plan_step_for_runtime(plan, workflow, run.steps[-1], index=2) is None
    assert plan_step_for_runtime(plan, workflow, run.steps[1], index=1) is plan.steps[0]
    run.steps.append(_attempt("step-2"))
    sync_plan_from_workflow(plan, run)
    assert [step.status for step in plan.steps] == ["done", "done", "pending"]
    assert plan.status == "running"


def test_compiler_binding_wins_over_conflicting_metadata_even_before_dispatch() -> None:
    workflow = Workflow(name="out-of-order", steps=[Step(agent="join"), Step(agent="source")])
    plan = build_execution_plan("out-of-order", workflow)
    join, source = plan.steps
    mapping = {join.id: "node-join", source.id: "node-source"}
    join.metadata["source_node_id"] = "node-source"
    run = WorkflowRun(workflow_name=workflow.name, steps=[_attempt("node-source")])
    sync_plan_from_workflow(plan, run, step_mapping=mapping)
    assert (join.status, source.status, plan.status) == ("pending", "done", "running")


def test_unbound_legacy_plan_retains_authored_index_lookup() -> None:
    workflow = Workflow(name="legacy", steps=[Step(agent="researcher")])
    plan = build_execution_plan("legacy", workflow)
    plan.steps[0].metadata.pop("source_node_id")
    result = _attempt("legacy-id")
    run = WorkflowRun(workflow_name=workflow.name, steps=[result])
    assert plan_step_for_runtime(plan, workflow, result, index=0) is plan.steps[0]
    sync_plan_from_workflow(plan, run)
    assert plan.status == "done"


def test_checkpoint_attributes_partial_attempt_after_retry_to_the_right_node() -> None:
    workflow = Workflow(
        name="retry", steps=[Step(agent=role) for role in ("planner", "researcher", "synthesizer")]
    )
    plan = build_execution_plan("retry", workflow)
    failed = _attempt("step-2", StepStatus.FAILED, "incomplete evidence")
    failed.agent = "researcher"
    run = WorkflowRun(
        workflow_name=workflow.name,
        steps=[_attempt("step-1", StepStatus.FAILED), _attempt("step-1"), failed],
    )

    def project() -> None:
        project_checkpoint(
            plan, run, step_mapping={}, scratch={}, output_paths=[], has_useful_output=True
        )

    project()
    assert [s.status for s in plan.steps] == ["done", "partial", "pending"]
    assert plan.steps[1].metadata["gap_note"] == "incomplete evidence"
    run.steps.append(failed.model_copy(update={"error": "storage failure"}))
    project()
    assert plan.steps[1].status == "failed" and "gap_note" not in plan.steps[1].metadata
    run.steps.append(_attempt("step-2"))
    project()
    assert [s.status for s in plan.steps] == ["done", "done", "pending"]
    assert not {"gap_note", "failure"} & plan.steps[1].metadata.keys()


def test_full_checkpoint_corrects_a_stale_positionally_completed_step() -> None:
    from deep_research.planning import StepStatus as PlanStepStatus

    workflow = Workflow(name="prior", steps=[Step(agent="planner"), Step(agent="researcher")])
    plan = build_execution_plan("prior", workflow)
    plan.steps[1].status = PlanStepStatus.DONE
    run = WorkflowRun(
        workflow_name=workflow.name,
        definition=workflow.model_dump(mode="json"),
        steps=[_attempt("step-1", StepStatus.FAILED), _attempt("step-1")],
    )
    project_checkpoint(
        plan, run, step_mapping={}, scratch={}, output_paths=[], has_useful_output=True
    )
    assert [s.status for s in plan.steps] == ["done", "pending"]
    assert plan.status == "running"
