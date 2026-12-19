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


_HARD_VALIDATION_CODES = frozenset(
    {
        "no_eligible_evidence",
        "invalid_citation",
        "unrendered_table",
        "unsupported_number",
        "invalid_calculation",
        "empty_report",
    }
)


def _uncontracted_uncited_sections(scratch: dict[str, Any]) -> tuple[str, ...]:
    from .prose_review import stored_review
    from .scholarly import uncited_sections_for

    sections = list(uncited_sections_for(scratch))
    synthesis = scratch.get("_synthesis_validation")
    if isinstance(synthesis, dict):
        raw = synthesis.get("uncited_sections")
        if isinstance(raw, list):
            sections.extend(item for item in raw if isinstance(item, str) and item)
    review = stored_review(scratch)
    if isinstance(review, dict):
        raw_rev = review.get("uncited_sections")
        if isinstance(raw_rev, list):
            sections.extend(item for item in raw_rev if isinstance(item, str) and item)
    return tuple(dict.fromkeys(sections))


def assess_uncontracted_completion(detail: RunDetail) -> dict[str, Any] | None:
    """Assess built-in/custom workflows without a frozen delivery contract.

    Healthy uncontracted runs keep ``None`` so legacy callers see unchanged
    metadata.  Extractive fallback or hard-gate violations (out-of-range
    citations, ungrounded numbers, stale/unbound review records) settle as
    ``needs_review``; soft prose-support findings settle as ``done`` with
    ``flagged`` items; isolated research gaps or trimmed paragraphs attach as
    ``advisories``.
    """
    if detail.orchestration is None:
        return None
    scratch = detail.orchestration.checkpoint.get("scratch", {})
    if not isinstance(scratch, dict):
        return None
    validation = scratch.get("_report_validation")
    prose_review = scratch.get("prose_review")
    synthesis = scratch.get("_synthesis_validation")
    incomplete = scratch.get("_research_incomplete")

    fallback = (isinstance(validation, dict) and bool(validation.get("fallback"))) or (
        isinstance(prose_review, dict) and bool(prose_review.get("body_replaced"))
    )
    skipped_diagnostic = (
        isinstance(prose_review, dict)
        and bool(prose_review.get("model_review_skipped"))
        and bool(prose_review.get("body_replaced", True))
    )
    trimmed = not fallback and (
        (isinstance(validation, dict) and bool(validation.get("trimmed")))
        or (
            isinstance(synthesis, dict)
            and bool(synthesis.get("trimmed"))
            and not bool(synthesis.get("fallback"))
        )
    )
    prose_failed = isinstance(prose_review, dict) and (
        prose_review.get("status") == "fail" or bool(prose_review.get("model_review_skipped"))
    )
    from .extraction import processing_gaps

    advisories = processing_gaps(detail.results)
    if isinstance(incomplete, list):
        advisories.extend(str(item) for item in incomplete if str(item).strip())
    if trimmed:
        withdrawn_list = synthesis.get("withdrawn") if isinstance(synthesis, dict) else None
        if isinstance(withdrawn_list, list) and withdrawn_list:
            advisories.append(
                f"已移除 {len(withdrawn_list)} 段未通过引用或数值检查的段落，其余正文已通过核验"
            )
        else:
            advisories.append("已移除未通过引用或数值检查的段落，其余正文已通过核验")
    raw_withdrawn = scratch.get("_uncontracted_withdrawn")
    if isinstance(raw_withdrawn, list):
        for item in raw_withdrawn:
            if isinstance(item, dict) and item.get("reason"):
                advisories.append(f"已撤回未获证据支持的段落：{item['reason']}")

    gates: list[GateResult] = []
    if fallback or skipped_diagnostic:
        fb_issues: list[str] = []
        if isinstance(validation, dict):
            fb_issues.extend(str(x) for x in validation.get("issues", []) if str(x).strip())
        if isinstance(prose_review, dict):
            fb_issues.extend(str(x) for x in prose_review.get("issues", []) if str(x).strip())
        if not fb_issues:
            fb_issues.append("正文未通过事实或引用核验，需复核后使用")
        gates.append(GateResult("task_content", "fail", list(dict.fromkeys(fb_issues))))
    else:
        hard_val_issues: list[str] = []
        if isinstance(validation, dict) and not trimmed:
            for item in validation.get("issues", []):
                code = str(item).strip()
                if code in _HARD_VALIDATION_CODES:
                    hard_val_issues.append(code)
        if detail.report is not None and (detail.results or detail.report.citations):
            from ..report.service import requires_corroboration
            from ..report.validation import validate_body

            body_check = validate_body(
                detail.report.markdown,
                detail.results,
                {url: idx for idx, url in enumerate(detail.report.citations, 1)},
                require_corroboration=requires_corroboration(detail),
                fallback=False,
                uncited_sections=_uncontracted_uncited_sections(scratch),
                allow_uncited=True,
            )
            for code in body_check.issues:
                if code in _HARD_VALIDATION_CODES:
                    hard_val_issues.append(code)
        if hard_val_issues:
            gates.append(GateResult("citation", "fail", list(dict.fromkeys(hard_val_issues))))

        if prose_failed and isinstance(prose_review, dict):
            from ..report.service import requires_corroboration
            from .prose_review import reviewer_for_report

            checker = (
                reviewer_for_report(
                    None,
                    detail.query,
                    detail.results,
                    detail.report.citations,
                    scratch,
                    0,
                    corroboration=requires_corroboration(detail),
                    sources=detail.sources,
                )
                if detail.report is not None
                else None
            )
            explicit_findings = prose_review.get("findings")
            if checker is not None and detail.report is not None:
                bound, findings = checker.check_findings(detail.report.markdown, prose_review)
                if not bound and isinstance(explicit_findings, list) and explicit_findings:
                    findings = [*explicit_findings, *findings]
            elif isinstance(explicit_findings, list) and explicit_findings:
                bound = not bool(prose_review.get("model_review_skipped"))
                findings = list(explicit_findings)
            else:
                bound = False
                raw_issues = [
                    str(x) for x in prose_review.get("issues", []) if str(x).strip()
                ] or ["正文未通过事实或引用核验，需复核后使用"]
                findings = [
                    {"code": "unclassified", "message": msg, "unit": None} for msg in raw_issues
                ]
            for raw in prose_review.get("issues", []):
                text = str(raw).strip()
                if text in _HARD_VALIDATION_CODES and not any(
                    f.get("message") == text for f in findings if isinstance(f, dict)
                ):
                    findings.append({"code": text, "message": text, "unit": None})
            prose_issues = [
                str(item["message"])
                for item in findings
                if isinstance(item, dict) and str(item.get("message", "")).strip()
            ]
            if not prose_issues and prose_review.get("status") == "fail":
                prose_issues = [
                    str(x) for x in prose_review.get("issues", []) if str(x).strip()
                ] or ["正文未通过事实或引用核验，需复核后使用"]
                findings = [
                    {"code": "unclassified", "message": msg, "unit": None} for msg in prose_issues
                ]
            gates.append(
                GateResult(
                    "prose_evidence",
                    "fail" if prose_issues or not bound else "pass",
                    prose_issues,
                    {
                        "review_bound": bound,
                        "units": len(prose_review.get("units", [])),
                        "method": "not_reviewed"
                        if prose_review.get("model_review_skipped")
                        else "model_assessment",
                        "findings": findings,
                    },
                )
            )

    from .gates import failed_steps_gate

    if (steps_gate := failed_steps_gate(scratch)) is not None:
        gates.append(steps_gate)
    if not gates and not advisories:
        return None

    strict = _strict_quality(detail)
    classify_gates(gates, strict=strict)
    issues = list(
        dict.fromkeys(msg for gate in gates for msg in (gate.blocking_issues or []) if msg)
    )
    flagged = [item for item in flagged_items(gates) if item["issue"] not in issues]
    all_advisories = list(
        dict.fromkeys(
            [*advisories, *(msg for gate in gates for msg in gate.advisories if msg)]
        )
    )
    if not issues and not flagged and not all_advisories:
        return None
    status = "needs_review" if issues else "done"
    from .workflow_state import derive_workflow_state

    checked_at = datetime.now(UTC).isoformat()
    source = delivery_fingerprint(detail)
    previous = detail.completion or scratch.get(COMPLETION_KEY)
    previous = previous if isinstance(previous, dict) else {}
    first_result = previous.get("first_result")
    if not (
        isinstance(first_result, dict)
        and first_result.get("version") == 1
        and first_result.get("run_id") == detail.id
        and first_result.get("status") in {"done", "needs_review"}
    ):
        first_result = (
            {
                "version": 1,
                "run_id": detail.id,
                "status": status,
                "input_version": source,
                "checked_at": checked_at,
            }
            if not previous.get("status") and detail.status == "running"
            else None
        )
    return {
        "policy_version": COMPLETION_POLICY_VERSION,
        "status": status,
        "workflow": derive_workflow_state(detail, None, issues),
        "scope": "uncontracted_prose_verification",
        "input_version": source,
        "content_version": None,
        "required_formats": [],
        "required_gates": [],
        "issues": issues,
        "flagged": flagged,
        "advisories": all_advisories,
        "gates": [gate.to_dict() for gate in gates],
        "checked_at": checked_at,
        "first_result": first_result,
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
