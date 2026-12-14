"""Bind reviewed methods to a run, leaving the shared workflow definition immutable."""

from __future__ import annotations

import hashlib
import re
from copy import copy
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ..skills import SkillContractError, SkillResolver, render_skill_block

if TYPE_CHECKING:
    from ..agents.base import Blackboard, RunContext
    from ..artifacts import ArtifactStore
    from ..planning import ExecutionPlan

_ROLE_METHODS = {
    "planner": "planning",
    "researcher": "extraction",
    "reflector": "planning",
    "synthesizer": "synthesis",
    "research_writer": "synthesis",
    "survey_writer": "survey",
    "paper_reader": "reading",
    "peer_reviewer": "peer",
    "slide_writer": "slides",
    "mindmap_writer": "mindmap",
    "data_analyst": "statistics",
}
_EVIDENCE_VERSION = 1
_TARGETS = {
    "comparison": "同一指标的数值、单位、数据划分和评测条件",
    "derivation": "假设、符号定义和关键等式的原文依据",
    "ablation": "基线、单项变动、控制条件和结果",
}


def select_methods(
    plan: ExecutionPlan, instructions: str, *, confirmed_comparison: bool = False
) -> None:
    """Only called for new projections of built-in workbench workflows."""
    from .method_routing import select_specialties

    requested = select_specialties(instructions, confirmed_comparison=confirmed_comparison)
    for step in plan.steps:
        role = step.metadata["workflow_agent"]
        if role not in _ROLE_METHODS or step.metadata["workflow_kind"] not in {
            "agent",
            "reflect_loop",
        }:
            continue
        resources = [_ROLE_METHODS[role]]
        if requested and role not in {"data_analyst", "mindmap_writer", "slide_writer"}:
            resources.extend(requested)
            step.metadata["method_evidence_version"] = _EVIDENCE_VERSION
        step.skills = ["research-methods"]
        step.prompt += "\nRead research-methods/SKILL.md."
        step.metadata.update(skills=step.skills, method_resources=resources)


@dataclass(frozen=True)
class MethodBinding:
    step_id: str
    role: str
    block: str
    record: dict[str, Any]


def bind_methods(
    plan: ExecutionPlan,
    roles: dict[str, str],
    resolver: SkillResolver,
    *,
    resume: bool,
    store: ArtifactStore | None = None,
) -> dict[str, MethodBinding]:
    """Load once per run. Only project-owned plans select reference files."""
    external = plan.metadata.get("source") == "external"
    bindings: dict[str, MethodBinding] = {}
    for step in plan.steps:
        if not resume:
            # These fields are runtime observations, not caller-supplied attestations.
            step.metadata.pop("method_receipt", None)
            step.metadata.pop("method_binding", None)
        if not step.skills:
            continue
        role = roles[step.id] if external else step.metadata["workflow_agent"]
        if role not in _ROLE_METHODS and role != "plan_executor":
            raise SkillContractError(f"step {step.id}: {role} cannot consume declared methods")
        resources = [] if external else step.metadata.get("method_resources", [])
        version = None if external else step.metadata.get("method_evidence_version")
        if version is not None and (type(version) is not int or version != _EVIDENCE_VERSION):
            raise SkillContractError(f"step {step.id}: unsupported method evidence version")
        previous = step.metadata.get("method_binding")
        snapshot = store if not external and step.skills == ["research-methods"] else None
        block = None
        if snapshot and previous is not None:
            expected = previous.get("sha256") if isinstance(previous, dict) else None
            if not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected):
                raise SkillContractError(f"step {step.id}: invalid method snapshot identity")
            try:
                block = snapshot.read_control_text(f"methods/{expected}.md")
            except FileNotFoundError:
                # Recover from a checkpoint copy only if installed content is identical.
                pass
        else:
            resolver.require_explicit_references(step.prompt, step.skills)
        if block is None:
            block = render_skill_block(resolver, step.skills, resources)
            if version and role in {"planner", "researcher"}:
                targets = "；".join(_TARGETS[key] for key in resources if key in _TARGETS)
                block += (
                    f"\n\n专项取证：在允许的来源范围内定位{targets}。保留出处，不猜测缺失条件。"
                )
        record = {
            "role": role,
            "skills": list(step.skills),
            "resources": resources,
            "selection": "explicit" if external else "role_and_request",
            "sha256": hashlib.sha256(block.encode()).hexdigest(),
        }
        if version is not None:
            record["method_evidence_version"] = version
        if resume and previous is not None and previous != record:
            raise SkillContractError(
                f"step {step.id}: frozen method changed; restore the original skill version"
            )
        if snapshot:
            path = f"methods/{record['sha256']}.md"
            if not snapshot.control_path(path).is_file():
                snapshot.write_control_text(path, block)
        step.metadata["method_binding"] = record
        key = step.id if external else role
        if key in bindings:
            raise SkillContractError(f"ambiguous method binding: {key}")
        bindings[key] = MethodBinding(step.id, role, block, record)
    return bindings


async def invoke_role(
    ctx: RunContext, bb: Blackboard, role: str, agent: Any, step_id: str | None = None
) -> Blackboard:
    """Bind only this branch. Shared run semaphores, trace and storage retain identity."""
    binding = getattr(ctx, "method_bindings", {}).get(step_id or role)
    if not binding or binding.role != role:
        return await agent.step(bb, ctx)
    from ..agents.base import effective_require_corroboration
    from ..workbench.method_evidence import evidence_handoff, method_evidence
    from ..workbench.method_review import comparison_handoff, review_method_output

    local = copy(ctx)
    block = binding.block
    resources = binding.record["resources"]
    current = binding.record.get("method_evidence_version") == _EVIDENCE_VERSION
    evidence = {}
    if current and role not in {"planner", "researcher"}:
        corroboration = effective_require_corroboration(bb, ctx.settings)
        if template_key := getattr(agent, "template_key", None):
            from ..workbench.templates import get_template
            from ..workbench.writers import _corroboration_for_template

            template = get_template(template_key)
            if template is not None:
                corroboration = _corroboration_for_template(bb, template, ctx.settings)
        evidence = method_evidence(bb.results, resources, require_corroboration=corroboration)
        block += evidence_handoff(evidence, role)
    elif "comparison" in resources and role not in {"planner", "researcher"}:
        block += comparison_handoff(bb.results)
    local.method_blocks = {role: block}
    local.method_prompts_built = set()
    result: Blackboard = await agent.step(bb, local)
    observation = review_method_output(result, role, resources)
    if current and role == "researcher":
        evidence = method_evidence(
            result.results,
            resources,
            require_corroboration=effective_require_corroboration(result, ctx.settings),
        )
    if evidence:
        observation["method_evidence"] = evidence
    receipt = {
        **binding.record,
        "context_sha256": hashlib.sha256(block.encode()).hexdigest(),
        "prompt_constructed": role in local.method_prompts_built,
        "observation": observation,
    }
    result.scratch.setdefault("method_receipts", {})[binding.step_id] = receipt
    ctx.tracer.emit(
        "METHOD",
        "info",
        f"{role} 方法与成果结构核对",
        data={
            "event_name": "method.observed",
            "step_id": binding.step_id,
            **receipt,
        },
    )
    return result
