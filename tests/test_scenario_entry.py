"""任务场景的入口层级：四个核心场景可直接新建，幻灯片与导图只从已完成任务派生。"""

from __future__ import annotations

from deep_research.workbench.contract import build_contract, provided_material
from deep_research.workbench.derivation import DERIVABLE
from deep_research.workbench.templates import (
    TASK_TEMPLATES,
    primary_templates,
    public_templates,
)

PRIMARY = {"autoResearch", "litReview", "paperRead", "peerReview"}
DERIVED = {"slides", "mindmap"}
RETIRED = {"dataAnalysis"}


def test_only_the_four_core_scenarios_are_primary_entries() -> None:
    assert {template.key for template in primary_templates()} == PRIMARY
    by_entry: dict[str, set[str]] = {}
    for template in TASK_TEMPLATES.values():
        by_entry.setdefault(template.entry, set()).add(template.key)
    assert by_entry == {"primary": PRIMARY, "derived": DERIVED, "retired": RETIRED}


def test_public_templates_keep_every_template_and_expose_its_entry() -> None:
    # 历史任务仍要展示幻灯片、导图与数据分析的模板说明；入口是否出现由 entry 决定
    public = {item["key"]: item for item in public_templates()}
    assert set(public) == set(TASK_TEMPLATES)
    for key, template in TASK_TEMPLATES.items():
        assert public[key]["entry"] == template.entry == template.to_public()["entry"]


def test_derived_entries_are_exactly_what_finished_tasks_can_generate() -> None:
    # 不再有首页入口的交付形式，必须能从已完成的核心任务生成，否则就没有入口了
    assert {target for targets in DERIVABLE.values() for target in targets} == DERIVED
    assert set(DERIVABLE) <= PRIMARY
    # 同行评审是唯一不提供派生的核心场景
    assert PRIMARY - set(DERIVABLE) == {"peerReview"}


def test_derived_entries_accept_the_closed_material_contract() -> None:
    # 指定材料综述与论文精读派生时用「仅指定材料」契约，指定材料门才会照常执行
    for key in DERIVED:
        template = TASK_TEMPLATES[key]
        assert template.supports("none")
        contract = build_contract(template, "根据指定材料整理", strategy="none")
        assert provided_material(contract)
