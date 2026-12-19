"""用本结果继续：把已完成任务的已核验证据交给幻灯片、思维导图写作者。

派生任务是新任务，原任务保持不变。新任务只复用原任务已通过核验的发现与来源快照，
不重新检索；按目标模板的契约与验收门独立检查，缺口在新任务里如实报告。

指定材料类原任务（论文精读、仅指定文献的综述）派生出的仍是「仅指定材料」任务：
原任务登记的上传文件与指定链接随任务带走，验收照常逐份核对，一份都不能少。
派生不重新读取材料，原任务里就缺的那份材料在新任务里补不回来，因此创建之前就说明。
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import replace
from typing import Any

from ..config import Settings
from ..orchestration import WorkflowRun
from ..persistence.repository import RunDetail
from .content_revision import (
    REVISION_SOURCES_KEY,
    WRITERS,
    content_state,
    effective_question,
    source_version,
)
from .contract import (
    CONTRACT_SCRATCH_KEY,
    TaskContract,
    build_contract,
    contract_from_scratch,
    provided_material,
)
from .gates import blocking_processing_failures
from .templates import get_template

DERIVATION_KEY = "derived_from"
_TARGETS = ("slides", "mindmap")
# 原任务类型 → 可以直接生成的交付形式
DERIVABLE = {"autoResearch": _TARGETS, "litReview": _TARGETS, "paperRead": _TARGETS}
_NOT_DERIVABLE = "只有课题调研、文献综述和论文精读可以直接生成幻灯片或思维导图。"
# 明确不提供派生的任务类型：说明原因，能改道的指出改道办法
_EXCLUDED = {
    "peerReview": (
        "同行评审交付的是评审意见与评分，不是可以直接讲解的研究结论，"
        "不能直接生成幻灯片或思维导图；需要讲解这篇论文时，请先做论文精读，再从精读结果生成。"
    ),
    "dataAnalysis": "数据分析的结论来自统计计算，没有可供幻灯片或思维导图复用的已核验文献证据。",
}
# 「仅指定材料」的幻灯片与导图只认上传文件和指定链接。粘贴的论文文本两者都不是，原任务
# 没有把它登记成一份材料；它又是原始请求本身，幻灯片会把论文正文当成汇报要求来读
# （时长、页数、点名内容都从原始请求里取）。所以不从这类任务派生
_PASTED = (
    "原任务的论文是粘贴的文本，没有可以逐份核对的文件或链接；"
    "请上传论文文件或提供论文链接重新精读，再生成幻灯片或思维导图。"
)
# 与模板无关、随任务带走的资料库归属
_CARRIED = ("project_id", "project_owner_id")
# 原任务登记的材料。指定材料门与写作者都从 scratch 读它们，不带上就等于换了一批材料：
#   attachments    —— 上传文件及其片段：指定材料门逐份登记，幻灯片从中选原文图页，
#                     全文核查与参考文献条目也靠它还原文件来源
#   intake_sources —— 指定链接的导入登记：指定材料门读 documents，要求核对读 failures
#   paper_sources  —— 指定链接取回的正文：全文核查与参考文献条目
#   attachment_originals —— 建原任务时服务端核对过的 PDF 原件登记（属主、哈希）；
#                     不带上时派生任务按旧任务处理，幻灯片读不到原文图页
# 摘要原文（paper_abstracts）与逐篇覆盖记录（review_coverage）只供精读、综述写作者使用，
# 幻灯片与导图不读，不带。
_MATERIAL = ("attachments", "intake_sources", "paper_sources", "attachment_originals")


def _derived_contract(old: TaskContract, target: str) -> TaskContract:
    """目标模板的任务契约；原任务只读指定材料时，新任务同样「仅指定材料」。"""
    template, parent = get_template(target), get_template(old.template)
    assert template is not None
    contract = build_contract(
        template,
        old.original_request,
        answers=old.confirmed_choices,
        tier=old.tier,
        # 论文精读的证据全部来自指定论文，没有开放检索这一说
        strategy="none" if parent is not None and parent.input_kind == "paper" else old.strategy,
        quality=old.quality,
    )
    if provided_material(contract):
        # 指定论文以原任务冻结的清单为准：验收逐份核对的就是原任务读过的那一批
        contract = contract.model_copy(update={"papers": [p.model_copy() for p in old.papers]})
    return contract


def _material_gaps(detail: RunDetail, state: dict[str, Any], old: TaskContract) -> list[str]:
    """新任务必然过不了指定材料门的缺口：材料未登记、未完整导入或没有已核验证据。

    派生不重新读取材料，这些缺口在新任务里补不回来，所以在创建之前说明。
    正文是否引用了每份材料取决于新写的内容，仍由新任务的验收门检查。
    """
    contract = _derived_contract(old, _TARGETS[0])
    if not provided_material(contract):
        return []
    intake = state.get("intake_sources")
    if isinstance(intake, dict) and intake.get("mode") == "pasted":
        return [_PASTED]
    from .corpus import corpus_issues

    scratch = {key: state[key] for key in _MATERIAL if key in state}
    scratch[CONTRACT_SCRATCH_KEY] = contract.model_dump(mode="json")
    return [
        "指定材料尚不完整，生成的内容通不过逐份核对：" + issue + "。"
        for issue in corpus_issues(scratch, detail.results)
    ]


def derivation_offer(detail: RunDetail, version: str | None = None) -> dict[str, Any]:
    """``version`` 可传入同一请求里已算好的 ``source_version``，免得对全部材料再求一次摘要。"""
    from ..guardrails import report_eligible
    from ..report.service import requires_corroboration

    state = content_state(detail)
    contract = contract_from_scratch(state)
    reason = ""
    if detail.status not in {"done", "needs_review"} or detail.report is None:
        reason = "请先完成当前任务。"
    elif contract is None:
        reason = "此历史任务缺少任务信息，不能直接生成。"
    elif contract.template not in DERIVABLE:
        reason = _EXCLUDED.get(contract.template, _NOT_DERIVABLE)
    elif blocking_processing_failures(
        detail.results,
        strict=contract.quality.get("fail_on_quality") is True,
        require_corroboration=requires_corroboration(detail),
    ):
        reason = "材料处理尚未完成，请先处理检索或抽取错误。"
    elif not any(
        report_eligible(finding, require_corroboration=requires_corroboration(detail))
        for result in detail.results
        for finding in result.findings
    ):
        reason = "没有已通过核验的研究证据。"
    elif gaps := _material_gaps(detail, state, contract):
        reason = gaps[0]
    return {
        "available": not reason,
        "reason": reason,
        "targets": [] if reason or contract is None else list(DERIVABLE[contract.template]),
        "source_version": version or source_version(detail),
    }


def prepare_derivation(
    detail: RunDetail, settings: Settings, target: str
) -> tuple[WorkflowRun, Settings]:
    from ..agents.base import Blackboard
    from ..orchestrator import create_initial_execution
    from ..report.service import requires_corroboration
    from ..workflow import Step, Workflow

    offer = derivation_offer(detail)
    if target not in offer["targets"]:
        raise ValueError(offer["reason"] or "该任务不能生成这种交付形式")
    state = content_state(detail)
    old = contract_from_scratch(state)
    assert old is not None
    contract = _derived_contract(old, target)
    current = replace(
        settings, quality=old.quality, require_corroboration=requires_corroboration(detail)
    )
    writer = WRITERS[target]
    name = f"derived_{writer}"
    query = effective_question(detail)
    execution = create_initial_execution(query, name, current, requested_workflow=name)
    execution.definition = Workflow(
        name=name,
        description="复用原任务已核验的证据生成新的交付形式",
        steps=[Step(agent=writer)],
    ).model_dump(mode="json")
    scratch = execution.checkpoint["scratch"]
    scratch.update({key: deepcopy(state[key]) for key in (*_CARRIED, *_MATERIAL) if key in state})
    scratch[CONTRACT_SCRATCH_KEY] = contract.model_dump(mode="json")
    scratch[DERIVATION_KEY] = {
        "version": 1,
        "parent_run_id": detail.id,
        "source_version": offer["source_version"],
        "from_template": old.template,
        "template": target,
    }
    scratch[REVISION_SOURCES_KEY] = [source.model_dump(mode="json") for source in detail.sources]
    bb = Blackboard(query=query, results=deepcopy(detail.results), scratch=scratch)
    execution.checkpoint = bb.model_dump(mode="json")
    return execution, current


__all__ = ["DERIVABLE", "DERIVATION_KEY", "derivation_offer", "prepare_derivation"]
