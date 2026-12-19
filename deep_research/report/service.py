"""Load one consistent report projection for every HTTP export format."""

from __future__ import annotations

from collections.abc import Callable

from ..blocking import run_blocking
from ..domain_profile import hsi_tables_enabled
from ..persistence.repository import ResearchRepository, RunDetail
from .assemble import assemble_document, table_citations
from .document import FinalReportValidation, ReportDocument


class ReportNotFoundError(LookupError):
    pass


def requires_corroboration(detail: RunDetail) -> bool:
    from ..workbench.publish import resolve_template
    from ..workbench.quality import input_corroboration

    execution = detail.orchestration
    checkpoint = execution.checkpoint if execution is not None else None
    scratch = checkpoint.get("scratch") if isinstance(checkpoint, dict) else None
    return input_corroboration(
        scratch if isinstance(scratch, dict) else {},
        single_paper=resolve_template(detail).input_kind == "paper",
        enabled=detail.manifest is not None
        and detail.manifest.settings.get("require_corroboration") is True,
    )


def include_hsi_tables_for(detail: RunDetail, requested: bool | None = None) -> bool:
    """把「是否附高光谱固定表」解析成确定的布尔值；所有文档入口共用这一处。

    显式的 true / false 原样返回，``None``（未指定）才读该任务 checkpoint 里冻结的
    领域档案。验收记录与渲染回执登记的是这里的返回值而不是 ``None``：文档版本由它
    决定，登记时与回读时必须指向同一份文档。
    """
    execution = detail.orchestration
    checkpoint = execution.checkpoint if execution is not None else None
    scratch = checkpoint.get("scratch") if isinstance(checkpoint, dict) else None
    return hsi_tables_enabled(scratch, requested)


class ReportService:
    def __init__(
        self,
        repo: ResearchRepository,
        *,
        assembler: Callable[..., ReportDocument] = assemble_document,
        event_limit: int = 20_000,
    ) -> None:
        self.repo, self.assembler, self.event_limit = repo, assembler, event_limit

    async def document(
        self, run_id: str, *, include_hsi_tables: bool | None = None
    ) -> ReportDocument:
        """装配该任务的结构化报告文档。

        ``include_hsi_tables`` 显式给出时照办；未指定（``None``）时按任务冻结的领域档案
        决定，没有档案记录的历史任务等同 ``False``。
        """
        detail = await self.repo.get_run(run_id)
        if detail is None:
            raise ReportNotFoundError(run_id)
        events = await self.repo.get_events(run_id, limit=self.event_limit)
        from ..reading_limits import (
            append_reading_limits,
            append_scope_note,
            collect_reading_limits,
        )
        from ..workbench.contract import contract_from_scratch
        from ..workbench.gates import source_processing_gate
        from ..workbench.quality import coerce_policy

        scratch = detail.orchestration.checkpoint.get("scratch", {}) if detail.orchestration else {}
        contract = contract_from_scratch(scratch) if isinstance(scratch, dict) else None
        policy = coerce_policy(contract.quality if contract else None)
        corroboration = requires_corroboration(detail)
        processing = source_processing_gate(
            detail.results,
            strict=policy.fail_on_quality,
            require_corroboration=corroboration,
        )
        reading_limits = await run_blocking(collect_reading_limits, detail.sources, detail.results)
        from ..workbench.presentation_notes import append_presentation

        displayed_markdown = (
            await run_blocking(append_presentation, detail.report.markdown, detail)
            if detail.report is not None
            else ""
        )
        if processing and processing.metrics.get("scope_notice"):
            displayed_markdown = append_scope_note(
                displayed_markdown, "## 研究覆盖范围\n\n" + processing.metrics["scope_notice"]
            )
        displayed_report = (
            detail.report.model_copy(
                update={
                    "markdown": append_reading_limits(displayed_markdown, reading_limits),
                }
            )
            if detail.report is not None
            else None
        )
        document = await run_blocking(
            self.assembler,
            displayed_report,
            detail.results,
            events=events,
            query=detail.query,
            require_corroboration=corroboration,
            # 装配器收到的始终是解析后的布尔值，显式传参的调用与改动前完全一致。
            include_hsi_tables=include_hsi_tables_for(detail, include_hsi_tables),
        )
        from ..persistence.event_metrics import blocked_source_count

        document.overview.blocked_sources = await blocked_source_count(self.repo, run_id)
        if displayed_report is not None:
            from ..bibliography import build_bibliography
            from ..workbench.reader import paper_sources

            document.bibliography = build_bibliography(
                displayed_report.markdown,
                displayed_report.citations,
                [finding for result in detail.results for finding in result.findings],
                [*detail.sources, *paper_sources(detail)],
                extra_citations=table_citations(document.blocks),
            )
        validation = scratch.get("_report_validation") if isinstance(scratch, dict) else None
        if isinstance(validation, dict):
            document.final_validation = FinalReportValidation.model_validate(
                {**validation, "blocking_issues": None}
            )
        if detail.report is not None and isinstance(scratch, dict):
            from ..workbench.gate_classification import classify_gates
            from ..workbench.prose_review import reviewer_for_report, stored_review

            checker = reviewer_for_report(
                None,
                detail.query,
                detail.results,
                detail.report.citations,
                scratch,
                0,
                corroboration=corroboration,
                sources=detail.sources,
            )
            record = stored_review(scratch)
            if document.bibliography is not None:
                from ..workbench.citation_binding import bind_review
                from ..workbench.prose_review import body_text

                original_body = body_text(detail.report.markdown)
                displayed_body = body_text(document.bibliography.source_body)
                # The source report remains the only audited body. Only our
                # exact append-only, citation-free record display may follow it.
                suffix = (
                    displayed_body[len(original_body) :]
                    if displayed_body.startswith(original_body)
                    else None
                )
                bind_review(
                    document.bibliography,
                    checker,
                    detail.report.markdown,
                    record,
                    trusted_display_suffix=suffix,
                )
            if checker is not None and record is not None:
                from ..workbench.gates import prose_evidence_gate

                bound, found = checker.check_findings(detail.report.markdown, record)
                gate = prose_evidence_gate(record, bound, found)
                classify_gates([gate], strict=policy.fail_on_quality)
                document.final_validation = FinalReportValidation(
                    scope="citation_and_numbers"
                    if record.get("model_review_skipped")
                    else "model_assessed_final_prose_support",
                    issues=gate.issues,
                    fallback=bool(record.get("body_replaced")),
                    semantic_verification=not bool(record.get("model_review_skipped")),
                    support_status="fail" if gate.status == "fail" else "pass",
                    blocking_issues=gate.blocking_issues,
                )
            workbench = scratch.get("workbench", {})
            if workbench.get("template") in {
                "paperRead",
                "peerReview",
                "autoResearch",
                "litReview",
            }:
                from ..workbench.templates import get_template
                from ..workbench.titles import paper_report_title

                template = get_template(workbench["template"])
                assert template is not None
                documents = document.bibliography.documents if document.bibliography else []
                document.title = paper_report_title(
                    detail.report.markdown,
                    (contract.title if contract else "")
                    or f"{template.title}：{detail.query[:40]}",
                    detail.query,
                    label=template.title,
                    reference_title=documents[0].title
                    if template.key == "peerReview" and len(documents) == 1
                    else "",
                )
            if workbench.get("template") == "dataAnalysis" and isinstance(
                scratch.get("analysis"), dict
            ):
                from ..workbench.titles import analysis_title

                document.title = analysis_title(scratch["analysis"])
            if workbench.get("template") == "mindmap":
                from ..workbench.gates import node_evidence_gate
                from ..workbench.titles import mindmap_title

                extras = workbench.get("extras", {})
                if isinstance(extras.get("mindmap"), dict):
                    document.title = mindmap_title(extras["mindmap"])
                if extras.get("node_review") is not None and extras.get("mindmap"):
                    gate = node_evidence_gate(detail, scratch)
                    classify_gates([gate], strict=policy.fail_on_quality)
                    document.final_validation = FinalReportValidation(
                        scope="model_assessed_node_evidence_and_relations",
                        issues=gate.issues,
                        semantic_verification=True,
                        support_status="fail" if gate.status == "fail" else "pass",
                        blocking_issues=gate.blocking_issues,
                    )
        if processing is not None and processing.status == "fail":
            document.final_validation = FinalReportValidation(
                scope="source_processing",
                issues=processing.issues,
                fallback=True,
                semantic_verification=False,
                support_status="fail",
            )
        from ..workbench.publish import delivery_fingerprint
        from .versioning import stamp_document

        document.source_version = delivery_fingerprint(detail)
        return stamp_document(document)
