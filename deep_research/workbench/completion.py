"""Bind a task's terminal state to its frozen delivery and quality evidence."""

from __future__ import annotations

from datetime import UTC, datetime
from io import BytesIO
from typing import Any
from zipfile import ZipFile

from ..blocking import run_blocking, run_rendering
from ..config import Settings
from ..persistence.repository import RUN_TERMINAL_STATUSES, ResearchRepository, RunDetail
from .contract import contract_from_scratch
from .delivery_store import current_version, load_version
from .gate_classification import COMPLETION_POLICY_VERSION, classify_gates, flagged_items
from .gates import GateResult
from .publish import DeliveryBundle, delivery_fingerprint, resolve_template

COMPLETION_KEY = "_completion"


def file_issues(bundle: DeliveryBundle) -> list[str]:
    """Open every promised format, including formats outside prose consistency."""
    issues: list[str] = []
    for file in bundle.files:
        try:
            if not file.data:
                raise ValueError("empty file")
            if file.format == "png":
                from PIL import Image

                with Image.open(BytesIO(file.data)) as image:
                    if image.format != "PNG":
                        raise ValueError("wrong image format")
                    image.verify()
            elif file.format == "xlsx":
                from openpyxl import load_workbook

                workbook = load_workbook(BytesIO(file.data), read_only=True)
                try:
                    if not workbook.sheetnames:
                        raise ValueError("empty workbook")
                    for sheet in workbook:
                        for _ in sheet.iter_rows(values_only=True):
                            pass
                finally:
                    workbook.close()
            elif file.format in {"docx", "pptx"}:
                from xml.etree import ElementTree

                with ZipFile(BytesIO(file.data)) as archive:
                    if archive.testzip() is not None:
                        raise ValueError("corrupt archive")
                    main = "word/document.xml" if file.format == "docx" else "ppt/presentation.xml"
                    ElementTree.fromstring(archive.read(main))
                    ElementTree.fromstring(archive.read("[Content_Types].xml"))
                if file.format == "docx":
                    from docx import Document

                    Document(BytesIO(file.data))
                else:
                    from pptx import Presentation

                    Presentation(BytesIO(file.data))
            elif file.format == "pdf":
                import pymupdf

                with pymupdf.open(stream=file.data, filetype="pdf") as pdf:
                    if not len(pdf) or not any(page.get_text().strip() for page in pdf):
                        raise ValueError("no readable pages")
            elif file.format in {"md", "html", "json"}:
                text = file.data.decode("utf-8")
                if not text.strip():
                    raise ValueError("empty text")
                if file.format == "json":
                    import json

                    json.loads(text)
            else:
                raise ValueError("unvalidated format")
        except Exception:
            issues.append(f"{file.name} 无法通过文件格式与可读取性检查")
    return issues


def validate_bundle_files(bundle: DeliveryBundle) -> None:
    """Record readability failures before publishing, so format retry can repair them."""
    failures: list[str] = []
    failed_formats: set[str] = set()
    for file in bundle.files:
        isolated = DeliveryBundle(
            bundle.template, bundle.title, [file], [], "pass", bundle.generated_at
        )
        problems = file_issues(isolated)
        if not problems:
            continue
        failures.extend(problems)
        failed_formats.add(file.format)
        file.status = "fail"
        file.issues = list(dict.fromkeys([*file.issues, *problems]))
        if not any(item["format"] == file.format for item in bundle.failures):
            bundle.failures.append(
                {"format": file.format, "title": file.title, "issues": problems, "retryable": True}
            )
    bundle.gates = [gate for gate in bundle.gates if gate.name != "file_readability"]
    bundle.gates.append(
        GateResult(
            "file_readability",
            "fail" if failures else "pass",
            failures,
            {"failed_formats": sorted(failed_formats)},
        )
    )
    if failures:
        bundle.status = "fail"
    from .templates import get_template

    template = get_template(bundle.template)
    context = bundle.render_context if isinstance(bundle.render_context, dict) else {}
    classify_gates(
        bundle.gates,
        minimum_length=template.min_length if template else 0,
        strict=bool(context.get("fail_on_quality", False)),
    )


def promised_formats(detail: RunDetail) -> set[str] | None:
    scratch = detail.orchestration.checkpoint.get("scratch", {}) if detail.orchestration else {}
    contract = contract_from_scratch(scratch)
    workbench = scratch.get("workbench", {})
    # A historical/custom workflow must not inherit autoResearch's promises
    # merely because that is the delivery panel's fallback template.
    if contract is None and not (isinstance(workbench, dict) and workbench.get("template")):
        return None
    wants = (
        contract.deliverables
        if contract and contract.deliverables
        else resolve_template(detail).deliverables
    )
    expanded: set[str] = set()
    for item in wants:
        expanded.update(
            {"html", "png"} if item == "mindmap" else {"xlsx"} if item == "statistics" else {item}
        )
    return expanded


def _strict_quality(detail: RunDetail) -> bool:
    scratch = detail.orchestration.checkpoint.get("scratch", {}) if detail.orchestration else {}
    contract = contract_from_scratch(scratch)
    return bool(contract and contract.quality.get("fail_on_quality", False))


def assess_completion(detail: RunDetail, bundle: DeliveryBundle) -> dict[str, Any]:
    required = promised_formats(detail)
    if required is None:
        raise ValueError("task has no frozen delivery contract")
    issues = file_issues(bundle)
    template = resolve_template(detail)
    strict = _strict_quality(detail)
    classify_gates(bundle.gates, minimum_length=template.min_length, strict=strict)
    advisories = [message for gate in bundle.gates for message in gate.advisories]
    # 可修订问题（非硬门）不阻断完成：任务以 done 结束，条目附在 flagged 中待核。
    flagged = flagged_items(bundle.gates)
    required_gates = {"markdown", "structure", "length", "consistency", "file_readability"}
    required_gates.add("node_evidence" if template.key == "mindmap" else "prose_evidence")
    if template.key == "dataAnalysis":
        required_gates.add("analysis")
    if template.key == "peerReview":
        required_gates.add("review")
    scratch = detail.orchestration.checkpoint.get("scratch", {}) if detail.orchestration else {}
    contract = contract_from_scratch(scratch)
    if contract is not None and contract.requirements_version:
        required_gates.update(
            {"user_requirements", "table_evidence", "table_scope", "evidence_quote_length"}
        )
    actual_gates = {gate.name for gate in bundle.gates}
    if required_gates - actual_gates:
        issues.append("缺少必需验收记录：" + "、".join(sorted(required_gates - actual_gates)))
    for gate in bundle.gates:
        issues.extend(gate.blocking_issues or [])
        if gate.name == "prose_evidence" and gate.metrics.get("method") == "not_reviewed":
            issues.append("最终正文尚未完成模型支持关系核验")
    for failure in bundle.failures:
        issues.extend(failure.get("issues") or [f"{failure.get('format', '文件')} 尚未生成"])
    for fmt in sorted(required):
        files = [file for file in bundle.files if file.format == fmt]
        if not files:
            issues.append(f"缺少承诺的 {fmt.upper()} 交付文件")
        elif any(
            not file.data
            or (
                file.status != "pass"
                and not (
                    file.status == "warn"
                    and file.issues
                    and (not strict or set(file.issues) <= set(advisories))
                )
            )
            for file in files
        ):
            issues.append(f"{fmt.upper()} 交付文件尚未通过验收")
    if not issues and (
        bundle.status == "fail" or (bundle.status != "pass" and not advisories and not flagged)
    ):
        issues.append("交付整体检查尚未通过")
    source = delivery_fingerprint(detail)
    if bundle.input_version != source:
        issues.append("交付文件与当前定稿版本不一致")
    status = "needs_review" if issues else "done"
    from .workflow_state import derive_workflow_state

    workflow = derive_workflow_state(detail, bundle, list(dict.fromkeys(issues)))
    checked_at = datetime.now(UTC).isoformat()
    previous = detail.completion or scratch.get(COMPLETION_KEY)
    previous = previous if isinstance(previous, dict) else {}
    first_result = previous.get("first_result")
    if not (
        isinstance(first_result, dict)
        and first_result.get("version") == 1
        and first_result.get("run_id") == detail.id
        and first_result.get("status") in {"done", "needs_review"}
    ):
        first_result = None
        # Historical final states cannot prove their first delivery outcome.
        # Capture only the first assessment of a newly executing task.
        if not previous.get("status") and detail.status == "running":
            first_result = {
                "version": 1, "run_id": detail.id, "status": status,
                "input_version": source, "checked_at": checked_at,
            }
    return {
        "policy_version": COMPLETION_POLICY_VERSION,
        "status": status,
        "workflow": workflow,
        "scope": "frozen_task_delivery",
        "input_version": source,
        "content_version": bundle.content_version,
        "required_formats": sorted(required),
        "required_gates": sorted(required_gates),
        "issues": list(dict.fromkeys(issues)),
        # 有硬门问题时任务停在 needs_review，待核条目仍一并列出，便于一次修订。
        "flagged": [item for item in flagged if item["issue"] not in issues],
        "advisories": list(dict.fromkeys(advisories)),
        "gates": [gate.to_dict() for gate in bundle.gates],
        "checked_at": checked_at,
        "first_result": first_result,
    }


def assess_uncontracted_completion(detail: RunDetail) -> dict[str, Any] | None:
    """Assess built-in/custom workflows without a frozen delivery contract.

    Healthy uncontracted runs keep ``None`` so legacy callers see unchanged
    metadata, while fallback-replaced or failed-prose-review outputs settle as
    ``needs_review`` instead of falsely reporting ``done``.
    """
    scratch = detail.orchestration.checkpoint.get("scratch", {}) if detail.orchestration else {}
    if not isinstance(scratch, dict):
        return None
    validation = scratch.get("_report_validation")
    prose_review = scratch.get("prose_review")
    fallback = isinstance(validation, dict) and bool(validation.get("fallback"))
    prose_failed = isinstance(prose_review, dict) and prose_review.get("status") == "fail"
    incomplete = scratch.get("_research_incomplete")
    has_incomplete = isinstance(incomplete, list) and bool(incomplete)
    if not (fallback or prose_failed or has_incomplete):
        return None
    issues: list[str] = []
    if has_incomplete and isinstance(incomplete, list):
        issues.extend(str(item) for item in incomplete if str(item).strip())
    if isinstance(validation, dict):
        issues.extend(str(item) for item in validation.get("issues", []) if str(item).strip())
    if isinstance(prose_review, dict):
        issues.extend(str(item) for item in prose_review.get("issues", []) if str(item).strip())
    if not issues:
        issues.append("正文未通过事实或引用核验，需复核后使用")
    deduped = list(dict.fromkeys(issues))
    from .workflow_state import derive_workflow_state

    checked_at = datetime.now(UTC).isoformat()
    source = delivery_fingerprint(detail)
    return {
        "policy_version": COMPLETION_POLICY_VERSION,
        "status": "needs_review",
        "workflow": derive_workflow_state(detail, None, deduped),
        "scope": "uncontracted_prose_verification",
        "input_version": source,
        "content_version": None,
        "required_formats": [],
        "required_gates": [],
        "issues": deduped,
        "flagged": [],
        "advisories": [],
        "gates": [],
        "checked_at": checked_at,
        "first_result": {
            "version": 1,
            "run_id": detail.id,
            "status": "needs_review",
            "input_version": source,
            "checked_at": checked_at,
        }
        if detail.status == "running"
        else None,
    }


async def prepare_completion(
    detail: RunDetail, settings: Settings, *, repo: Any = None
) -> dict[str, Any] | None:
    if promised_formats(detail) is None:
        return assess_uncontracted_completion(detail)
    from ..render_queue import RenderFailed
    from ..render_service import service_for

    try:
        bundle = await service_for(repo, settings).build(detail, automatic=True)
    except RenderFailed as exc:
        # 第十三轮线上课题调研：正文已写好（72 分钟），渲染子进程在内存紧张时被连续杀掉，
        # 整个任务被记为出错、用量记为 0。文件生成失败不否定已完成的研究：停在待复核，
        # 保留正文，交付面板可重新生成文件。
        return render_failure_record(detail, str(exc))
    return await run_rendering(
        assess_completion, detail, bundle, render_root=settings.artifact_root
    )


def render_failure_record(detail: RunDetail, reason: str) -> dict[str, Any]:
    from .workflow_state import derive_workflow_state

    required = promised_formats(detail) or set()
    issue = f"交付文件生成中断（{reason}）：正文已保存，可在交付面板重新生成文件"
    template = resolve_template(detail)
    required_gates = {"markdown", "structure", "length", "consistency", "file_readability"}
    required_gates.add("node_evidence" if template.key == "mindmap" else "prose_evidence")
    return {
        "policy_version": COMPLETION_POLICY_VERSION,
        "status": "needs_review",
        "workflow": derive_workflow_state(detail, None, [issue]),
        "scope": "frozen_task_delivery",
        "input_version": delivery_fingerprint(detail),
        "content_version": None,
        "required_formats": sorted(required),
        "required_gates": sorted(required_gates),
        "issues": [issue],
        "flagged": [],
        "advisories": [],
        "gates": [],
        "checked_at": datetime.now(UTC).isoformat(),
        "first_result": None,
    }


async def synchronize_completion(repo: ResearchRepository, run_id: str, settings: Settings) -> bool:
    """Reconcile a committed file version after a lost DB write, without rerendering."""
    for _ in range(3):
        detail = await repo.get_run(run_id)
        if detail is None or detail.status not in RUN_TERMINAL_STATUSES:
            return False
        if detail.orchestration is None:
            return True
        previous = detail.orchestration.checkpoint.get("scratch", {}).get(COMPLETION_KEY)
        if not isinstance(previous, dict) or promised_formats(detail) is None:
            return True  # Historical/uncontracted records keep their non-bundle lifecycle contract.
        if detail.status not in {"done", "needs_review"}:
            return False
        version = await run_blocking(current_version, detail, settings.artifact_root)
        if version is None:
            return False
        if previous.get("content_version") == version:
            return True
        bundle = await run_rendering(
            load_version,
            detail,
            settings.artifact_root,
            version,
            render_root=settings.artifact_root,
        )
        record = await run_rendering(
            assess_completion, detail, bundle, render_root=settings.artifact_root
        )
        if bundle.input_version != record["input_version"]:
            return False  # The published assessment must belong to current frozen inputs.
        if await repo.update_completion(
            run_id, record, expected_version=previous["content_version"],
            expected_input_version=previous.get("input_version"),
        ):
            # A concurrent format retry may have published while we committed.
            if await run_blocking(current_version, detail, settings.artifact_root) == version:
                return True
    return False
