"""交付发布：为一次已完成的运行生成全部承诺格式、跑验收门、写交付登记。

流程固定为「生成候选 → 验收 → 发布」：

1. 报告格式由定稿 Markdown 生成，幻灯片结构须与定稿一致，统计沿用任务计算记录；
2. 对候选跑验收门，得到每道门的结论与总体结论；
3. 把成品写入 ``output/<slug>/deliverables/``，把门结论写入
   ``output/<slug>/deliverables/qa.json``，并更新交付登记 ``deliverables.json``。

验收失败的格式**仍然发布**但在登记里标为 ``status=fail`` 并附问题清单——
用户需要知道「PDF 自检失败」，而不是看到一个少了 PDF 的交付列表却不知道为什么。
fail 级引用越界和导图节点证据失败不生成正式格式：只保留标记 fail 的 Markdown
用于排查，不把错误引用或未获支持的图当成正式交付。

HTTP 入口通过 delivery_store 持久化不可变交付版本，后续下载核对登记并读取原文件，
跨进程重启不重新渲染。publish() 保留为工作流显式发布的兼容入口。
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from functools import partial
from typing import Any, cast

from ..persistence.repository import RunDetail
from .contract import contract_from_scratch, open_evidence
from .gate_classification import blocks_formal_export
from .gates import (
    GateResult,
    citation_gate,
    length_gate,
    markdown_gate,
    review_gate,
    revision_gate,
    scholarly_gate,
    structure_gate,
)
from .templates import (
    DEFAULT_TEMPLATE,
    DeliverableFormat,
    SectionSpec,
    TaskTemplate,
    get_template,
    template_for_workflow,
)
from .writers import WORKBENCH_SCRATCH_KEY

logger = logging.getLogger(__name__)

DELIVERY_STAGE = "deliverables"
_MIME = {
    "md": "text/markdown",
    "html": "text/html",
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "png": "image/png",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "json": "application/json",
}


@dataclass
class DeliveryFile:
    name: str
    format: str
    title: str
    role: str
    data: bytes
    status: str = "pass"
    issues: list[str] = field(default_factory=list)

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.data).hexdigest()

    def record(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "format": self.format,
            "title": self.title,
            "role": self.role,
            "size": len(self.data),
            "sha256": self.sha256,
            "mime_type": _MIME.get(self.format, "application/octet-stream"),
            "status": self.status,
            "issues": self.issues,
        }


@dataclass
class DeliveryBundle:
    template: str
    title: str
    files: list[DeliveryFile]
    gates: list[GateResult]
    status: str
    generated_at: str
    content_version: str = ""
    input_version: str = ""
    parent_version: str = ""
    attempt: int = 1
    failures: list[dict[str, Any]] = field(default_factory=list)
    render_context: dict[str, Any] = field(default_factory=dict, repr=False)

    def registry(self) -> dict[str, Any]:
        usable = [file for file in self.files if file.status != "fail"]
        primary = next(
            (f for f in usable if f.role in {"report", "slides"} and f.format in {"pdf", "pptx"}),
            next((f for f in usable if f.format == "html"), usable[0] if usable else None),
        )
        return {
            "version": 1,
            "content_version": self.content_version,
            "input_version": self.input_version or self.content_version,
            "parent_version": self.parent_version,
            "attempt": self.attempt,
            "failures": self.failures,
            "template": self.template,
            "title": self.title,
            "status": self.status,
            "generated_at": self.generated_at,
            "primary": primary.name if primary else None,
            "items": [f.record() for f in self.files],
            "gates": [g.to_dict() for g in self.gates],
        }


def resolve_template(detail: RunDetail) -> TaskTemplate:
    scratch = _scratch(detail)
    contract = contract_from_scratch(scratch)
    if contract is not None:
        template = get_template(contract.template)
        if template is not None:
            # The task's promised sections and formats were frozen at creation.
            # Keep current aliases for equivalent headings without introducing
            # requirements added to the template while this task was running.
            sections = []
            for index, title in enumerate(contract.required_sections):
                matched = next(
                    (
                        section
                        for section in template.sections
                        if title.strip().casefold()
                        in {
                            heading.strip().casefold()
                            for heading in (section.title, *section.aliases)
                        }
                    ),
                    None,
                )
                sections.append(
                    replace(
                        matched,
                        title=title,
                        aliases=tuple(dict.fromkeys((matched.title, *matched.aliases))),
                        required=True,
                    )
                    if matched is not None
                    else SectionSpec(key=f"contract-{index}", title=title, guidance="")
                )
            return replace(
                template,
                sections=tuple(sections) if contract.required_sections else template.sections,
                deliverables=cast("tuple[DeliverableFormat, ...]", tuple(contract.deliverables))
                if contract.deliverables
                else template.deliverables,
            )
    workbench = scratch.get(WORKBENCH_SCRATCH_KEY)
    if isinstance(workbench, dict):
        template = get_template(str(workbench.get("template", "")))
        if template is not None:
            return template
    workflow = detail.orchestration.workflow_name if detail.orchestration else None
    template = template_for_workflow(workflow)
    return template or get_template(DEFAULT_TEMPLATE)  # type: ignore[return-value]


def _scratch(detail: RunDetail) -> dict[str, Any]:
    execution = detail.orchestration
    checkpoint = execution.checkpoint if execution is not None else None
    scratch = checkpoint.get("scratch") if isinstance(checkpoint, dict) else None
    return scratch if isinstance(scratch, dict) else {}


def _file_stem(title: str) -> str:
    ascii_part = re.sub(r"[^A-Za-z0-9]+", "-", title).strip("-").lower()[:40]
    digest = hashlib.sha256(title.encode("utf-8")).hexdigest()[:8]
    return f"{ascii_part or 'report'}-{digest}"


def _insert_concept(markdown: str, block: str) -> str:
    method = re.search(
        r"(?im)^##\s+(?:方法[^\n]*|研究方法[^\n]*|Methods?[^\n]*|Approach[^\n]*)\n", markdown
    )
    if method:
        return markdown[: method.end()] + block + markdown[method.end() :]
    parts = re.split(r"(?m)(^##\s[^\n]*\n(?:(?!^##\s)[^\n]*\n)*)", markdown, maxsplit=1)
    return parts[0] + parts[1] + block + parts[2] if len(parts) == 3 else markdown + block


def _insert_analysis_figures(markdown: str, figure_md: str) -> str:
    markdown = re.sub(
        r"(\n##\s*图表[^\n]*\n)",
        lambda m: m.group(1) + "\n" + figure_md + "\n\n",
        markdown,
        count=1,
    )
    return markdown if "![" in markdown else markdown + "\n\n## 图表\n\n" + figure_md + "\n"


_DELIVERY_RUNTIME_KEYS = frozenset(
    {
        "_completion",
        "_completion_repair",
        # Workspace bookkeeping changes when checkpoints are reprojected.
        # Rendering reads the bound report/material below, not this index.
        "_artifact_manifest",
        "_runtime_metrics",
        "_deadline_at",
        "_task_deadline_at",
        "_attempt_elapsed_origin",
        "_recovery",
        "_resource_wait",
        "_orchestration_run",
        "_committed_research_progress",
    }
)


# 覆盖类门的问题代码：逐项缺口可修订（正式文件照常生成并标注待核）；
# 材料或覆盖记录本身缺失时无法判断，按硬门处理（见 issue_tiers._FINDING_GATES）。
TABLE_SCOPE_GAP = "table_scope_gap"
MATERIAL_GAP = "material_gap"
COVERAGE_GAP = "coverage_gap"


def _coverage_findings(
    issues: list[str], code: str, *, hard: dict[str, str] | None = None
) -> dict[str, Any]:
    if not issues:
        return {}
    hard = hard or {}
    return {
        "findings": [
            {"code": hard.get(message, code), "message": message}
            for message in dict.fromkeys(issues)
        ]
    }


def content_failure(title: str, markdown: str, validation: Any, prose: Any) -> str:
    """说清交付稿实际保留了什么：整篇换成素材摘要，与只删去或标记个别段落，是两回事。"""
    if "## 已验证素材摘要" in markdown:
        outcome = "目前仅保留证据摘录"
    elif any(
        isinstance(record, dict) and record.get("partial") is True for record in (validation, prose)
    ):
        outcome = "有段落未通过引用或数值复核，交付稿只保留了通过的段落"
    elif "本段结论待进一步核验" in markdown:
        outcome = "有段落未通过引用或数值复核，已标为待核验"
    else:
        outcome = "未通过引用或数值复核"
    return f"{title}正文{outcome}，修订通过前不生成正式文件"


def delivery_fingerprint(detail: RunDetail) -> str:
    """Every persisted input consumed by build_bundle, not just report Markdown."""
    from .mindmap_contract import MINDMAP_POLICY_VERSION
    from .slide_content import SLIDE_POLICY_VERSION
    from .support import SUPPORT_POLICY_VERSION

    payload = {
        # 81：支持受限范围交付并标明覆盖情况；旧文件仍可按原版本读取。
        "format_version": 81,
        "support_policy": SUPPORT_POLICY_VERSION,
        "mindmap_policy": MINDMAP_POLICY_VERSION,
        "query": detail.query,
        "created_at": detail.created_at.isoformat() if detail.created_at else None,
        "report": detail.report.model_dump(mode="json") if detail.report else None,
        "results": [result.model_dump(mode="json") for result in detail.results],
        "workflow": detail.orchestration.workflow_name if detail.orchestration else None,
        # Exact operational keys only: evidence, quality policy, frozen settings,
        # source material and unknown future content fields remain cache inputs.
        "scratch": {
            key: value
            for key, value in _scratch(detail).items()
            if key not in _DELIVERY_RUNTIME_KEYS
        },
        "sources": [source.model_dump(mode="json") for source in detail.sources],
    }
    if "pptx" in resolve_template(detail).deliverables:
        payload["slide_policy"] = SLIDE_POLICY_VERSION
    if resolve_template(detail).key in {"autoResearch", "litReview", "peerReview", "paperRead"}:
        from .presentation_notes import PRESENTATION_POLICY_VERSION

        payload["presentation_policy"] = PRESENTATION_POLICY_VERSION
    if isinstance(_scratch(detail).get("analysis"), dict):
        from .analysis_review import STATISTICS_POLICY_VERSION
        from .statistic_bindings import STATISTIC_BINDINGS_VERSION

        payload["statistics_policy"] = STATISTICS_POLICY_VERSION
        payload["statistics_binding_policy"] = STATISTIC_BINDINGS_VERSION
    return hashlib.sha256(
        json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()


def build_bundle(detail: RunDetail) -> DeliveryBundle:
    """纯函数：从一次运行的持久化数据生成交付包（不写盘）。"""
    # 各格式的第三方依赖（python-docx 等）在各自的 build_* 里延迟导入：
    # 缺一个可选依赖只让该格式缺席，不拖垮整个交付包
    template = resolve_template(detail)
    scratch = _scratch(detail)
    workbench = (
        scratch.get(WORKBENCH_SCRATCH_KEY)
        if isinstance(scratch.get(WORKBENCH_SCRATCH_KEY), dict)
        else {}
    )
    extras = workbench.get("extras", {}) if isinstance(workbench, dict) else {}
    report = detail.report
    from .render_progress import RenderProgressError, current_progress, render_file

    render_progress = current_progress()
    markdown = report.markdown if report is not None else "（本次运行没有生成正文）"
    # 地名规范在生成任何格式之前统一改写一次：所有格式派生自同一份定稿，
    # 改写只做一次就能保证 DOCX / PDF / HTML 一致；地名门随后逐格式把关。
    from .territory import normalize as normalize_territory

    markdown = normalize_territory(markdown)
    extras = _normalize_extras(extras, normalize_territory)
    citations = list(report.citations) if report is not None else []
    contract = contract_from_scratch(scratch)
    title = (contract.title if contract else "") or f"{template.title}：{detail.query[:40]}"
    if template.key in {"paperRead", "autoResearch", "litReview"}:
        from .titles import paper_report_title

        title = paper_report_title(markdown, title, detail.query, label=template.title)
    created_at = detail.created_at
    created = created_at.isoformat() if created_at is not None else ""
    from ..bibliography import (
        build_bibliography,
        present_markdown,
        project_citations,
        reference_context,
        work_keys,
    )
    from .prose_review import bibliography_sources
    from .scholarly import source_counts

    catalog_sources = bibliography_sources(detail.results, scratch, detail.sources)
    catalog = build_bibliography(
        markdown,
        citations,
        [f for result in detail.results for f in result.findings],
        catalog_sources,
    )
    # 终稿逐段核验只算一次：同一结果既用于验收门，也用于在展示稿上标注待核段落。
    prose_check: tuple[bool, list[dict[str, Any]]] | None = None
    flag_targets: list[tuple[str, str]] = []
    flagged_nodes: dict[str, str] = {}
    if report is not None:
        from ..report.service import requires_corroboration
        from .citation_binding import bind_review
        from .prose_review import reviewer_for_report, stored_review

        citation_reviewer = reviewer_for_report(
            None,
            detail.query,
            detail.results,
            citations,
            scratch,
            0,
            corroboration=requires_corroboration(detail),
            sources=detail.sources,
            reference_context=reference_context(catalog),
        )
        bind_review(catalog, citation_reviewer, report.markdown, stored_review(scratch))
        prose_record = stored_review(scratch)
        if template.key != "mindmap" and citation_reviewer is not None and prose_record is not None:
            refreshed = citation_reviewer.refresh_statistics(report.markdown, prose_record)
            if refreshed is not prose_record and isinstance(refreshed, dict):
                prior = prose_record.get("statistics_bindings", {}).get("issues", [])
                resolved = set(prior) - set(refreshed.get("issues", []))
                extras = {**extras, "prose_review": refreshed}
                if isinstance(extras.get("revision"), dict):
                    revision = extras["revision"]
                    extras["revision"] = {
                        **revision,
                        "remaining": [
                            issue
                            for issue in revision.get("remaining", [])
                            if issue not in resolved
                        ],
                        "statistics_revalidated_issues": sorted(resolved),
                    }
            prose_check = citation_reviewer.check_findings(report.markdown, prose_record)
            if prose_check[0]:
                from .flag_markers import prose_targets

                flag_targets = prose_targets(citation_reviewer, report.markdown, prose_check[1])
    report_validation = scratch.get("_report_validation")
    validation_flagged = (
        [
            item
            for item in report_validation.get("flagged") or []
            if isinstance(item, dict)
            and isinstance(item.get("paragraph"), str)
            and isinstance(item.get("message"), str)
        ]
        if isinstance(report_validation, dict) and report_validation.get("fallback") is not True
        else []
    )
    known_targets = {needle.strip() for needle, _ in flag_targets}
    for item in validation_flagged:
        needle = normalize_territory(item["paragraph"]).strip()
        if needle and not any(needle in known or known in needle for known in known_targets):
            flag_targets.append((needle, item["message"]))
            known_targets.add(needle)
    from .flag_markers import mark_paragraphs

    # 展示稿保留写作者原文，只在待核段落末尾追加标注；验收门仍检查未加标注的定稿。
    shown_markdown = mark_paragraphs(markdown, flag_targets)
    display_markdown = (
        present_markdown(shown_markdown, catalog, standalone=False) if citations else shown_markdown
    )
    document_keys = work_keys(catalog)
    if template.key == "peerReview":
        from .titles import paper_report_title

        title = paper_report_title(
            markdown,
            title,
            detail.query,
            label=template.title,
            reference_title=catalog.documents[0].title if len(catalog.documents) == 1 else "",
        )
    distinct_sources = source_counts(citations, document_keys=document_keys)[0]
    meta = f"{template.title} · {distinct_sources} 个已核验来源"
    if len(citations) > distinct_sources:
        meta += f" · {len(citations)} 处引用定位"
    meta += f" · {created[:10]}" if created else ""
    if template.key == "dataAnalysis" and isinstance(scratch.get("analysis"), dict):
        from .titles import analysis_meta, analysis_title

        title = analysis_title(scratch["analysis"])
        meta = analysis_meta(scratch["analysis"]) + (f" · {created[:10]}" if created else "")
    if template.key == "mindmap" and isinstance(extras.get("mindmap"), dict):
        from .titles import mindmap_title

        title = mindmap_title(extras["mindmap"])
    stem = _file_stem(title)
    images: dict[str, bytes] = {}
    files: list[DeliveryFile] = []
    statistics: dict[str, Any] | None = None
    input_gates: list[GateResult] = []
    if template.key == "slides" and extras.get("deck"):
        from ..report.service import requires_corroboration
        from .gates import _body_without_references
        from .slide_content import compile_deck
        from .tables import TABLES_KEY

        tables = scratch.get(TABLES_KEY)
        reviewed = _body_without_references(markdown).strip()
        matched = None
        # 2026-11-01 之前审核过的正文按当时的写法核对（副标题与要点的角标写法不同）
        for legacy in (False, True):
            try:
                compiled_deck, projected = compile_deck(
                    extras["deck"],
                    detail.results,
                    {url: i for i, url in enumerate(citations, 1)},
                    corroboration=requires_corroboration(detail),
                    image_sources=extras.get("slide_image_sources"),
                    statement_citations=int(tables.get("statement_citations_version") or 0)
                    if isinstance(tables, dict)
                    else 0,
                    legacy=legacy,
                )
            except ValueError:
                break
            if projected.strip() == reviewed:
                matched = compiled_deck
                break
        if matched is not None:
            extras = {**extras, "deck": matched}
        else:
            extras = {**extras}
            extras.pop("deck", None)
            extras["structured_output_issue"] = (
                "幻灯片结构与审核正文不一致，已改用审核后的正文重新生成"
            )
    if extras.get("structured_output_issue"):
        input_gates.append(
            GateResult("structured_content", "warn", [str(extras["structured_output_issue"])])
        )

    if template.key == "slides" and extras.get("deck"):
        from .slide_images import render_registered_page

        for slide in extras["deck"].get("slides", []):
            visual = slide.get("visual_data")
            if not visual or visual.get("kind") != "source_image":
                continue
            asset = visual["asset"]
            if asset in images:
                visual["sha256"] = hashlib.sha256(images[asset]).hexdigest()
                continue
            try:

                def source_page(key: str = visual["id"]) -> bytes:
                    return render_registered_page(extras["slide_image_sources"], key)

                source_file = render_file(
                    "figures/" + asset,
                    "png",
                    visual["caption"],
                    "figure",
                    source_page,
                )
                images[asset] = source_file.data
                files.append(source_file)
                visual["sha256"] = hashlib.sha256(source_file.data).hexdigest()
            except RenderProgressError:
                raise
            except (ValueError, KeyError, OSError) as exc:
                input_gates.append(
                    GateResult("figure_evidence", "fail", ["原文图页未生成：" + str(exc)])
                )

    # 概念图：写作者整理的结构描述 → 确定性示意图，插在正文第一个二级标题之后
    raw_figure = extras.get("concept_figure") if isinstance(extras, dict) else None
    if isinstance(raw_figure, dict):
        from ..report.service import requires_corroboration
        from .figure_review import FIGURE_REVIEW_KEY, check_figure
        from .figures import ConceptFigure, present_figure, render_concept_png
        from .support import evidence_records

        concept: ConceptFigure | None = None
        try:
            concept = ConceptFigure.model_validate(raw_figure)
            figure_evidence = evidence_records(
                detail.results,
                {url: i for i, url in enumerate(citations, 1)},
                corroboration=requires_corroboration(detail),
            )
            from ..document_corpus import corpus_from_inputs

            issues = check_figure(
                concept,
                figure_evidence,
                extras.get(FIGURE_REVIEW_KEY),
                corpus=corpus_from_inputs(
                    detail.results,
                    {url: i for i, url in enumerate(citations, 1)},
                    scratch,
                    detail.sources,
                ),
                open_evidence=open_evidence(contract),
            )
            if issues:
                input_gates.append(
                    GateResult(
                        "figure_evidence", "warn", ["图示未纳入交付：" + issue for issue in issues]
                    )
                )
                concept = None
            else:
                shown_concept = present_figure(concept, catalog)
                concept_file = render_file(
                    "figures/fig_concept.png",
                    "png",
                    f"概念图：{concept.title}",
                    "figure",
                    lambda: render_concept_png(shown_concept),
                )
                png = concept_file.data
                input_gates.append(GateResult("figure_evidence", "pass"))
        except RenderProgressError:
            raise
        except Exception as exc:
            input_gates.append(
                GateResult("figure_evidence", "warn", [f"图示生成未完成：{type(exc).__name__}"])
            )
            concept = None
        if concept is not None:
            name = "fig_concept.png"
            images[name] = png
            files.append(concept_file)
            caption = concept.caption or concept.title
            block = f"\n\n![{concept.title}（{caption}）]({name})\n\n"
            markdown = _insert_concept(markdown, block)
            shown_caption = shown_concept.caption or shown_concept.title
            shown_block = f"\n\n![{shown_concept.title}（{shown_caption}）]({name})\n\n"
            display_markdown = _insert_concept(display_markdown, shown_block)

    computed_fallback = False
    # 数据分析：确定性地重算图表（与运行时同一函数、同一数据），把图挂进正文
    if template.key == "dataAnalysis":
        from .analysis import (
            ANALYSIS_SCRATCH_KEY,
            AnalysisResult,
            DatasetError,
            Figure,
            allows_synthetic,
            analyse,
            fallback_report,
        )

        cached_pngs = render_progress.assets("png", "figure") if render_progress else {}
        saved_analysis = render_progress.load_state("analysis") if render_progress else None
        result = None
        if saved_analysis is not None:
            from dataclasses import fields

            try:
                figure_specs = saved_analysis["figures"]
                if all("figures/" + spec["name"] in cached_pngs for spec in figure_specs):
                    result = AnalysisResult(
                        question=contract.focus if contract else "",
                        **{
                            f.name: saved_analysis[f.name]
                            for f in fields(AnalysisResult)
                            if f.name not in {"question", "figures"} and f.name in saved_analysis
                        },
                        figures=[
                            Figure(**spec, png=cached_pngs["figures/" + spec["name"]].data)
                            for spec in figure_specs
                        ],
                    )
            except (KeyError, TypeError, ValueError) as exc:
                raise RenderProgressError("统计交付检查点无法恢复") from exc

        def checkpoint_figure(figure: Any) -> None:
            render_file(f"figures/{figure.name}", "png", figure.title, "figure", lambda: figure.png)

        try:
            if result is None:
                result = analyse(
                    contract.dataset_csv if contract else "",
                    contract.focus if contract else "",
                    allow_synthetic=allows_synthetic(contract),
                    source=contract.dataset_source if contract else None,
                    frozen=scratch.get(ANALYSIS_SCRATCH_KEY),
                    png_cache={
                        name.removeprefix("figures/"): file.data
                        for name, file in cached_pngs.items()
                    },
                    on_figure=checkpoint_figure if render_progress else None,
                )
        except DatasetError as exc:
            result = None
            input_gates.append(GateResult("analysis", "fail", [str(exc)]))
        if result is not None:
            if render_progress:
                render_progress.save_state(
                    "analysis",
                    {key: value for key, value in result.snapshot().items() if key != "facts"},
                )
            computed_fallback = (
                report is not None
                and normalize_territory(report.markdown).strip()
                == normalize_territory(fallback_report(result)).strip()
            )
            input_gates.append(
                GateResult(
                    "analysis",
                    "warn" if result.issues else "pass",
                    result.issues,
                    {
                        "tests": len(result.tests),
                        "unavailable": sum(t.get("significant") is None for t in result.tests),
                    },
                )
            )
            for figure in result.figures:
                images[figure.name] = figure.png
                files.append(
                    render_file(
                        f"figures/{figure.name}",
                        "png",
                        figure.title,
                        "figure",
                        partial(bytes, figure.png),
                    )
                )
            if result.figures and "![" not in markdown:
                figure_md = "\n\n".join(
                    f"![{f.title}（{f.caption}）]({f.name})" for f in result.figures
                )
                markdown = _insert_analysis_figures(markdown, figure_md)
                display_markdown = _insert_analysis_figures(display_markdown, figure_md)
            statistics = {
                key: getattr(result, key)
                for key in (
                    "describe",
                    "tests",
                    "correlations",
                    "issues",
                    "scope",
                    "composition",
                    "columns",
                    "rows",
                    "missing",
                    "source",
                    "synthetic",
                    "input_sha256",
                    "design",
                    "lineage",
                )
            }
            statistics["report_markdown"] = report.markdown if report is not None else markdown

    from .quality import coerce_policy

    policy = coerce_policy(contract.quality if contract is not None else None)
    from .contract import provided_material, provided_review

    min_citations = (
        contract.min_citations
        if contract is not None and (contract.min_citations or provided_review(contract))
        else policy.min_citations_for(template.key, template.min_citations)
    )
    # 公式写法在交付出口统一规整（见下方 settle_prose_math）：门检查的是规整后的正文，
    # 排不成公式、按原文字符显示的片段数作为说明列出。幻灯片标题与要点、导图节点由结构化
    # 内容渲染，按同一规则单独规整（演讲备注是纯文本，不规整）；交付文件与门检查用的都是
    # 规整后的展示稿，定稿原文、节点核验与待核定位仍按原文进行。
    from .delivery.math_residual import settle_deck_math, settle_mindmap_math, settle_prose_math

    checked_markdown, math_literals = settle_prose_math(markdown)
    settled_structure: tuple[str, dict[str, Any]] | None = None
    structure_literals = 0
    if template.key == "slides" and isinstance(extras.get("deck"), dict):
        settled_deck, structure_literals = settle_deck_math(extras["deck"])
        settled_structure = ("deck", settled_deck)
    elif template.key == "mindmap" and isinstance(extras.get("mindmap"), dict):
        settled_map, structure_literals = settle_mindmap_math(extras["mindmap"])
        settled_structure = ("mindmap", settled_map)
    markdown_check = markdown_gate(checked_markdown)
    if math_literals and markdown_check.status == "pass":
        markdown_check.issues.append(
            f"（建议）{math_literals} 处公式写法未能排成公式，交付文件中按原文字符显示"
        )
    if structure_literals and markdown_check.status == "pass":
        part = "幻灯片标题或要点" if template.key == "slides" else "导图节点"
        markdown_check.issues.append(
            f"（建议）{structure_literals} 处{part}的公式无法按版面排成公式，"
            "交付文件中按原文字符显示"
        )
    gates: list[GateResult] = [
        *input_gates,
        markdown_check,
        length_gate(markdown, template, rule=contract.length_rule if contract else None),
    ]
    if scratch.get("task_contract") is not None and contract is None:
        gates.append(
            GateResult("user_requirements", "fail", ["研究任务契约无法解析，不能跳过用户要求"])
        )
    from .quote_recovery import QUOTE_CITED, quote_length_findings
    from .revision import _used_indices

    # 引文超长不是事实安全硬门：没进入交付物的超长摘录（重新核验未成功、或来源未被正文
    # 引用）只标注，证据附录里也略去；被正文引用的仍拦截正式导出（见 quote_length_findings）。
    quote_limit = policy.max_evidence_quote_chars
    cited_urls = {
        citations[index - 1] for index in _used_indices(markdown) if 0 < index <= len(citations)
    }
    quote_findings = quote_length_findings(detail.results, quote_limit, cited_urls)
    quote_issues = [item["message"] for item in quote_findings]
    gates.append(
        GateResult(
            "evidence_quote_length",
            "fail"
            if any(item["code"] == QUOTE_CITED for item in quote_findings)
            else "warn"
            if quote_findings
            else "pass",
            quote_issues,
            {"findings": quote_findings, "limit": quote_limit},
        )
    )
    from ..report.service import requires_corroboration
    from .extraction import processing_gaps
    from .gates import source_processing_gate

    processing_gate = source_processing_gate(
        detail.results,
        strict=policy.fail_on_quality,
        require_corroboration=requires_corroboration(detail),
    )
    if processing_gate is not None:
        gates.append(processing_gate)
    research_incomplete = scratch.get("_research_incomplete")
    progress_notes = processing_gaps(detail.results)
    if isinstance(research_incomplete, list):
        progress_notes.extend(research_incomplete)
    if progress_notes:
        gates.append(GateResult("research_progress", "warn", list(dict.fromkeys(progress_notes))))
    gates.append(structure_gate(markdown, template, extras))
    from .coverage_review import coverage_findings as requested_coverage_findings
    from .coverage_review import effective_contract, material_bases, table_scope_issues

    canonical_body = report.markdown if report is not None else markdown
    from .tables import TABLES_KEY
    from .tables import table_issues as rendered_table_issues

    rendered_issues = rendered_table_issues(
        canonical_body,
        detail.results,
        {url: i for i, url in enumerate(citations, 1)},
        scratch.get(TABLES_KEY),
        corroboration=requires_corroboration(detail),
        ledger=scratch.get("analysis"),
    )
    from .tables import cell_support_issue, omitted_table_notes

    gates.append(
        GateResult(
            "table_evidence",
            "fail" if rendered_issues else "pass",
            # 没能生成而省略的表格、放弃了个别单元格的表格只作说明，不是其余表格的问题
            rendered_issues
            or [f"（建议）{note}" for note in omitted_table_notes(scratch.get(TABLES_KEY))],
            {
                "findings": [
                    {
                        "code": "cell_unsupported"
                        if cell_support_issue(issue)
                        else "table_structure",
                        "message": issue,
                    }
                    for issue in rendered_issues
                ]
            }
            if rendered_issues
            else {},
        )
    )
    table_issues = table_scope_issues(canonical_body)
    gates.append(
        GateResult(
            "table_scope",
            "fail" if table_issues else "pass",
            table_issues,
            _coverage_findings(table_issues, TABLE_SCOPE_GAP),
        )
    )
    validation = scratch.get("_report_validation")
    prose = extras.get("prose_review")
    if not computed_fallback and (
        (isinstance(validation, dict) and validation.get("fallback") is True)
        or (isinstance(prose, dict) and prose.get("body_replaced") is True)
    ):
        gates.append(
            GateResult(
                "task_content",
                "fail",
                [content_failure(template.title, markdown, validation, prose)],
            )
        )
    if provided_material(contract):
        from .corpus import corpus_issues
        from .revision import _used_indices

        selected = _used_indices(markdown)
        issues = corpus_issues(
            scratch, detail.results, [u for i, u in enumerate(citations, 1) if i in selected]
        )
        from .corpus import NO_PROVIDED_MATERIAL

        gates.append(
            GateResult(
                "provided_corpus",
                "fail" if issues else "pass",
                issues,
                _coverage_findings(
                    issues, MATERIAL_GAP, hard={NO_PROVIDED_MATERIAL: "material_registry"}
                ),
            )
        )
        if provided_review(contract):
            from .review_coverage import COVERAGE_RECORD_ISSUES, coverage_issues

            coverage = coverage_issues(scratch, detail.results)
            gates.append(
                GateResult(
                    "review_coverage",
                    "fail" if coverage else "pass",
                    coverage,
                    _coverage_findings(
                        coverage,
                        COVERAGE_GAP,
                        hard=dict.fromkeys(COVERAGE_RECORD_ISSUES, "coverage_record"),
                    ),
                )
            )
    if template.key == "peerReview":
        from .peer_coverage import coverage_issues as peer_coverage_issues

        coverage = peer_coverage_issues(scratch, detail.results)
        gates.append(
            GateResult(
                "review_coverage",
                "fail" if coverage else "pass",
                coverage,
                {"scope": "peer_review"},
            )
        )
    if template.key == "mindmap" and extras.get("mindmap"):
        from .gates import mindmap_composition_gate, node_evidence_gate
        from .mindmap_contract import Mindmap

        raw = extras["mindmap"]
        gates.append(mindmap_composition_gate(Mindmap.model_validate(raw)))
        node_gate = node_evidence_gate(detail, scratch)
        gates.append(node_gate)
        if node_gate.metrics["review_bound"]:
            from .flag_markers import node_targets

            flagged_nodes = node_targets(node_gate.metrics["findings"])
    if template.key != "mindmap" and report is not None:
        from ..report.service import requires_corroboration
        from .prose_review import reviewer_for_report, stored_review

        prose = reviewer_for_report(
            None,
            detail.query,
            detail.results,
            citations,
            scratch,
            0,
            corroboration=requires_corroboration(detail),
            sources=detail.sources,
        )
        record = stored_review(scratch)
        if prose is not None:
            if record is None:
                gates.append(
                    GateResult("prose_evidence", "warn", ["该历史正文没有终稿支持关系核验记录"])
                )
            else:
                bound, findings = (
                    prose_check
                    if prose_check is not None
                    else prose.check_findings(report.markdown, record)
                )
                from .gates import prose_evidence_gate

                gates.append(prose_evidence_gate(record, bound, findings))
    if contract is not None:
        required_contract = effective_contract(contract, scratch)
        if template.key == "mindmap" and extras.get("mindmap"):
            from .mindmap_edit import review_units
            from .writers import Mindmap

            original = workbench["extras"]
            node_review = original.get("node_review")
            required_record = node_review if isinstance(node_review, dict) else {}
            required_units = review_units(Mindmap.model_validate(original["mindmap"]), detail.query)
            required_ref_context = ""
        else:
            from .prose_review import reviewer_for_report, stored_review

            required_record = stored_review(scratch) or {}
            checker = reviewer_for_report(
                None,
                detail.query,
                detail.results,
                citations,
                scratch,
                0,
                sources=detail.sources,
            )
            required_units = checker.units(canonical_body)[0] if checker is not None else []
            if template.key == "mindmap":
                required_ref_context = ""
            elif checker is not None:
                required_ref_context = checker.reference_context_for(canonical_body)
            elif citations:
                required_ref_context = reference_context(
                    build_bibliography(
                        canonical_body,
                        citations,
                        [f for result in detail.results for f in result.findings],
                        catalog_sources,
                    )
                )
            else:
                required_ref_context = ""
        required_findings = requested_coverage_findings(
            required_contract,
            canonical_body,
            required_record.get("requirements_review"),
            material_bases(scratch, required_record, required_units),
            # The writer's record binds the canonical body; rendering may
            # reorder or append presentation text afterwards.
            required_ref_context,
        )
        required_issues = [item["message"] for item in required_findings]
        gates.append(
            GateResult(
                "user_requirements",
                "fail" if required_issues else "pass",
                required_issues,
                {
                    "required": len(required_contract.requested_items),
                    **({"findings": required_findings} if required_findings else {}),
                },
            )
        )
    if min_citations or citations:
        citations_checked = citation_gate(
            markdown, citations, template, min_citations, document_keys=document_keys
        )
        gates.append(citations_checked)
        if contract is not None and contract.strategy in {"quick", "deep"}:
            available = citations_checked.metrics["available"]
            shortfall = max(0, contract.min_citations - available)
            gates.append(
                GateResult(
                    "research_sufficiency",
                    "warn" if shortfall else "pass",
                    [
                        f"检索证据不足：已核验 {available} 个来源，"
                        f"任务要求 {contract.min_citations} 个"
                    ]
                    if shortfall
                    else [],
                    {
                        "required": contract.min_citations,
                        "available": available,
                        "retrieval_shortfall": shortfall,
                    },
                )
            )
    if template.key not in {"slides", "mindmap"}:
        gates.append(
            scholarly_gate(
                markdown,
                template=template,
                query=contract.original_request if contract else detail.query,
                citations=citations,
                min_citations=min_citations,
                policy=policy,
                source_texts=_source_texts(detail, citations),
                references=_references(detail),
                document_keys=document_keys,
            )
        )
    revision = revision_gate(extras)
    if revision is not None:
        gates.append(revision)
    if template.key == "peerReview":
        gates.append(review_gate(extras))
    if validation_flagged:
        from ..report.validation import _excerpt

        gates.append(
            GateResult(
                "uncited_paragraphs",
                "warn",
                list(
                    dict.fromkeys(
                        f"{item['message']}：「{_excerpt(item['paragraph'])}」"
                        for item in validation_flagged
                    )
                ),
                {"paragraphs": len(validation_flagged)},
            )
        )
    from .gates import failed_steps_gate

    if (steps_gate := failed_steps_gate(scratch)) is not None:
        gates.append(steps_gate)
    quality_failed = any(
        g.name
        in {
            "citation",
            "node_evidence",
            "prose_evidence",
            "provided_corpus",
            "task_content",
            "review_coverage",
            "source_processing",
            "evidence_quote_length",
            "user_requirements",
            "table_scope",
            "table_evidence",
            "review",
        }
        and g.status == "fail"
        for g in gates
    )
    # In the default repair-friendly mode, semantic/coverage failures still
    # produce a complete report and remain visible in the acceptance record.
    # Missing required material, invalid node evidence and unsupported statistical
    # interpretations cannot become formal exports even in repair-friendly mode.
    hard_failed = any(blocks_formal_export(g, template.key) for g in gates)
    citation_failed = hard_failed or (policy.fail_on_quality and quality_failed)

    from ..report.service import requires_corroboration
    from .delivery_render import render_bundle
    from .presentation_notes import presentation_markdown
    from .support import evidence_records

    notes = presentation_markdown(detail)
    if notes:
        markdown = markdown.rstrip() + "\n\n" + notes + "\n"
        display_notes = project_citations(notes, catalog) if citations else notes
        display_markdown = display_markdown.rstrip() + "\n\n" + display_notes + "\n"
    bibliography = None
    canonical_markdown = markdown
    if citations:
        bibliography = catalog
    # 交付展示稿：带引用投影（有引用时）与待核标注；canonical_markdown 保持定稿原文。
    markdown = display_markdown

    from ..reading_limits import append_reading_limits, collect_reading_limits

    reading_limits = collect_reading_limits(detail.sources, detail.results)
    markdown = append_reading_limits(markdown, reading_limits)
    from .flag_markers import flagged_appendix, slide_targets
    from .gate_classification import classify_gates, flagged_items

    # 待核清单与完成记录同源：用同一分级规则在副本上计算，不改动登记的门记录。
    preview = [GateResult(**gate.to_dict()) for gate in gates]
    classify_gates(preview, minimum_length=template.min_length, strict=policy.fail_on_quality)
    flagged = flagged_items(preview)
    scope_notice = processing_gate.metrics.get("scope_notice") if processing_gate else ""
    if scope_notice:
        # 交付展示稿醒目标明范围，不写回定稿或干扰已绑定的引用。
        first, _, rest = markdown.lstrip().partition("\n")
        notice = f"**{scope_notice}** 未覆盖范围见文末待核事项。"
        if first.startswith("# "):
            markdown = f"{first}\n\n{notice}\n\n{rest.lstrip()}"
        else:
            markdown = f"{notice}\n\n{markdown}"
    if flagged:
        appendix = flagged_appendix(flagged)
        # 附录理由里的 [n] 是引用位置编号；与正文一样按文献重新编号，读者才能对照参考文献。
        if citations:
            appendix = project_citations(appendix, catalog, links=False)
        markdown = markdown.rstrip() + "\n\n" + appendix
    from .flag_markers import unresolved_appendix

    # 不拦正式导出的门里仍有硬门问题（如核验记录过期、覆盖不全）：任务停在待复核，
    # 文件照常生成，但必须在文件里写明尚未定稿，而不是看起来像一份干净的正式稿。
    shown_flags = {item["issue"] for item in flagged}
    unresolved = [
        {"gate": gate.name, "issue": message}
        for gate in preview
        if not blocks_formal_export(gate, template.key)
        for message in gate.blocking_issues or []
        if message not in shown_flags
    ]
    if unresolved:
        unresolved_text = unresolved_appendix(list({i["issue"]: i for i in unresolved}.values()))
        if citations:
            unresolved_text = project_citations(unresolved_text, catalog, links=False)
        markdown = markdown.rstrip() + "\n\n" + unresolved_text
    # 交付出口：正文、附录与待核清单里没有数学标记的公式写法，能排的排成公式，
    # 排不了的按原文字符显示。只改展示稿，定稿原文（canonical_markdown）与核验记录不动。
    markdown, _ = settle_prose_math(markdown)
    # 待核页按原文要点定位（待核段落是定稿原文），定位后再换成规整后的结构交给渲染
    flagged_slides = (
        slide_targets(extras["deck"], flag_targets)
        if template.key == "slides" and isinstance(extras.get("deck"), dict)
        else {}
    )
    # 演示文稿和导图不读取 Markdown 附录；在讲稿/根节点提示全局覆盖缺口。
    gap_gates = {
        "user_requirements", "provided_corpus", "review_coverage", "table_scope",
        "workflow_steps", "research_progress", "source_processing",
    }
    gaps = [item for item in flagged if item["gate"] in gap_gates]
    if gaps and template.key in {"slides", "mindmap"}:
        notice = scope_notice or f"{len(gaps)} 项覆盖或处理缺口，详见 Markdown 待核事项"
        target, key = (flagged_slides, "0") if template.key == "slides" else (flagged_nodes, "root")
        target[key] = "；".join(filter(None, (notice, target.get(key))))
    if settled_structure is not None:
        extras = {**extras, settled_structure[0]: settled_structure[1]}

    context = {
        "markdown": markdown,
        "presentation_notes": notes,
        "review_bound": next(
            (bool(g.metrics.get("review_bound")) for g in gates if g.name == "prose_evidence"),
            False,
        ),
        "canonical_markdown": canonical_markdown,
        "reading_limits": reading_limits,
        "bibliography": bibliography.model_dump(mode="json") if bibliography else None,
        "title": title,
        "meta": meta,
        "stem": stem,
        "template": template.key,
        "kicker": template.title,
        "wants": list(template.deliverables),
        "extras": extras,
        "citations": citations,
        "references": _references(detail),
        # 超长摘录不进交付物（evidence_quote_length 门里已标注）
        "evidence": [
            record
            for record in evidence_records(
                detail.results,
                {url: i for i, url in enumerate(citations, 1)},
                corroboration=requires_corroboration(detail),
            )
            if len(str(record.get("quote", "")).strip()) <= quote_limit
        ],
        "statistics": statistics,
        "base_gates": [gate.to_dict() for gate in gates],
        "blocked": citation_failed,
        "hard_blocked": hard_failed,
        "fail_on_quality": policy.fail_on_quality,
        "generated_at": (created_at or datetime.now(UTC)).astimezone(UTC).isoformat(),
        **({"flagged_nodes": flagged_nodes} if flagged_nodes else {}),
        **({"flagged_slides": flagged_slides} if flagged_slides else {}),
    }
    return render_bundle(context, files)


def _source_texts(detail: RunDetail, citations: list[str]) -> list[str]:
    """被引来源的可比对文本（学术引用 + 标题 + 证据），用于时效覆盖检查。"""
    cited = set(citations)
    texts: dict[str, list[str]] = {}
    for result in detail.results:
        for finding in result.findings:
            if finding.source_url not in cited:
                continue
            verification = finding.verification
            texts.setdefault(finding.source_url, []).extend(
                [verification.source_reference, verification.source_title, finding.source_url]
            )
    return [" ".join(filter(None, parts)) for parts in texts.values()]


def _references(detail: RunDetail) -> dict[str, str]:
    references: dict[str, str] = {}
    for result in detail.results:
        for finding in result.findings:
            reference = finding.verification.source_reference
            if reference:
                references.setdefault(finding.source_url, reference)
    return references


def _normalize_extras(value: Any, fix: Any) -> Any:
    """幻灯片页面与导图节点不经 Markdown，同样逐个字符串规范化。"""
    if isinstance(value, str):
        return fix(value)
    if isinstance(value, list):
        return [_normalize_extras(item, fix) for item in value]
    if isinstance(value, dict):
        return {key: _normalize_extras(item, fix) for key, item in value.items()}
    return value


def _deck_from_markdown(markdown: str, title: str) -> dict[str, Any]:
    """没有结构化幻灯片时的兜底：按二级标题切页，列表项作要点。"""
    from .delivery.markdown import parse_blocks

    slides: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    for block in parse_blocks(markdown):
        if block.kind == "heading" and block.level >= 2:
            text = plain(block.inlines)
            if re.match(r"^(参考来源|参考文献|References)$", text):
                break
            current = {"title": text, "bullets": [], "notes": "", "citations": []}
            slides.append(current)
        elif current is not None and block.kind == "list":
            current["bullets"] += [plain(item.inlines) for item in block.items]
        elif current is not None and block.kind == "paragraph":
            text = plain(block.inlines)
            current["bullets"].append(text)
    return {"title": title, "subtitle": "", "slides": slides}


def plain(inlines):  # type: ignore[no-untyped-def]
    from .delivery.markdown import plain as _plain

    return _plain(inlines)


def _xlsx_input_sheets(workbook: Any, result: Any) -> None:
    """Export frozen provenance and all columns, including those outside the analysis scope."""
    unknown = "未记录"
    source = getattr(result, "source", {}) or {}
    synthetic = bool(getattr(result, "synthetic", False))
    columns = getattr(result, "columns", [])
    rows = getattr(result, "rows", None)
    overview = workbook.create_sheet("输入概况", 0)
    overview.append(["项目", "值"])
    for key, value in (
        ("数据类型", "合成示例数据" if synthetic else "用户提供的数据"),
        ("来源文件", source.get("filename") or unknown),
        ("工作表", source.get("sheet") or unknown),
        ("总行数", rows if rows is not None else unknown),
        ("总列数", len(columns)),
        ("行数口径", "解析后的分析输入表行数，不含表头；不代表独立样本量或每项检验的有效样本量"),
        ("原始文件字节 SHA-256", source.get("file_sha256") or unknown),
        ("文件哈希口径", "上传解析时按原文件字节计算并随来源提交；未上传文件或历史未记录时不补造"),
        ("分析输入文本 SHA-256", getattr(result, "input_sha256", "") or unknown),
        ("文本哈希口径", "实际分析的 CSV/TSV 文本去除首尾空白后按 UTF-8 编码；多表时为合并结果"),
        ("缺失统计口径", "按每列本身计数，包含背景列和未选列；不同变量或检验的有效行可能不同"),
    ):
        overview.append([key, value])
    missing_sheet = workbook.create_sheet("缺失概况", 1)
    missing_sheet.append(["列名", "总行数", "非缺失数", "缺失数"])
    missing = getattr(result, "missing", {}) or {}
    for column in columns:
        count = missing.get(column)
        observed: int | str = unknown
        if isinstance(count, int) and isinstance(rows, int) and 0 <= count <= rows:
            observed = rows - count
        else:
            count = unknown
        missing_sheet.append(
            [
                column,
                rows if rows is not None else unknown,
                observed,
                count,
            ]
        )
    merge = source.get("merge")
    if merge:
        overview.append(["合并主表", merge.get("base", unknown)])
        tables = workbook.create_sheet("合并来源")
        tables.append(["工作表", "总行数", "输入文本 SHA-256"])
        for table in merge.get("tables", []):
            tables.append([table.get(key, unknown) for key in ("name", "rows", "input_sha256")])
        joins = workbook.create_sheet("连接计划")
        joins.append(
            [
                "步骤",
                "右表",
                "主表键",
                "右表键",
                "连接方式",
                "关系",
                "连接前主表行数",
                "右表行数",
                "结果行数",
                "主表未匹配行数",
                "右表未匹配行数",
            ]
        )
        for index, join in enumerate(merge.get("joins", []), 1):
            joins.append(
                [
                    index,
                    join.get("sheet", unknown),
                    *[
                        json.dumps(join[key], ensure_ascii=False) if key in join else unknown
                        for key in ("left_keys", "right_keys")
                    ],
                    *[
                        join.get(key, unknown)
                        for key in (
                            "how",
                            "relationship",
                            "left_rows",
                            "right_rows",
                            "rows",
                            "unmatched_left",
                            "unmatched_right",
                        )
                    ],
                ]
            )


def _stats_xlsx(result: Any) -> bytes:
    import io

    from openpyxl import Workbook

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "描述统计"
    headers = ["variable", "n", "mean", "std", "median", "min", "max"]
    sheet.append(headers)
    for row in result.describe:
        sheet.append([row.get(key) for key in headers])
    tests = workbook.create_sheet("显著性检验")
    test_headers = [
        "variable",
        "group",
        "method",
        "statistic",
        "p_value",
        "significant",
        "robust_method",
        "robust_p",
        "paired",
        "left",
        "right",
        "n_pairs",
        "excluded_pairs",
        "mean_difference",
        "difference_std",
        "df",
        "ci_low",
        "ci_high",
        "reason",
        "n_total",
        "df_between",
        "df_within",
        "eta_squared",
    ]
    tests.append(test_headers)
    for row in result.tests:
        tests.append([row.get(key) for key in test_headers])
    if any(row.get("group_summaries") for row in result.tests):
        groups = workbook.create_sheet("分组统计")
        groups.append(["variable", "group", "label", "n", "mean", "std", "median"])
        for test in result.tests:
            for summary in test.get("group_summaries", []):
                groups.append(
                    [
                        test["variable"],
                        test["group"],
                        *[summary.get(key) for key in ("label", "n", "mean", "std", "median")],
                    ]
                )
    corr = workbook.create_sheet("相关性")
    correlation_headers = ["a", "b", "r", "p_value", "n", "group_column", "group", "adjustment"]
    corr.append(correlation_headers)
    for row in result.correlations:
        corr.append([row.get(key) for key in correlation_headers])
    if any(row.get("assumptions") for row in result.tests):
        assumptions = workbook.create_sheet("统计前提")
        assumption_headers = [
            "kind",
            "group",
            "method",
            "n",
            "statistic",
            "p_value",
            "status",
            "reason",
        ]
        assumptions.append(["variable", "group_column", *assumption_headers])
        for test in result.tests:
            for item in test.get("assumptions", []):
                assumptions.append(
                    [
                        test["variable"],
                        test["group"],
                        *[item.get(key) for key in assumption_headers],
                    ]
                )
    if any(row.get("posthoc") for row in result.tests):
        comparisons = workbook.create_sheet("事后比较")
        comparison_headers = [
            "left_group",
            "right_group",
            "method",
            "n_left",
            "n_right",
            "mean_difference",
            "p_value",
            "significant",
            "ci_low",
            "ci_high",
            "confidence_level",
            "adjustment",
            "reason",
        ]
        comparisons.append(["variable", "group_column", *comparison_headers])
        for test in result.tests:
            for item in test.get("posthoc", []):
                comparisons.append(
                    [
                        test["variable"],
                        test["group"],
                        *[item.get(key) for key in comparison_headers],
                    ]
                )
    if getattr(result, "scope", None) is not None:
        scope = workbook.create_sheet("分析范围")
        scope.append(["列名", "用途"])
        for role, label in (
            ("measures", "测量变量"),
            ("groups", "比较分组"),
            ("background", "样本背景（不自动检验）"),
        ):
            for column in result.scope[role]:
                scope.append([column, label])
        selected = set(
            result.scope["measures"] + result.scope["groups"] + result.scope["background"]
        )
        for column in result.columns:
            if column not in selected:
                scope.append([column, "保留在原始数据，本次未分析"])
        composition = workbook.create_sheet("样本构成")
        composition.append(["按每列本身计数，不代表每项测量的有效分组样本量"])
        composition.append(["列名", "有效数", "缺失数", "不同取值数", "取值", "构成数"])
        for item in result.composition:
            totals = [item[k] for k in ("column", "n", "missing", "distinct")]
            omitted = {
                "withheld_identifiers": "标识取值未展示，仅保留计数",
                "not_expanded": "类别较多，未逐项展开",
            }.get(item.get("levels_status"))
            for level in item["levels"] or [{"label": omitted, "n": None}]:
                composition.append([*totals, level["label"], level["n"]])
    if result.issues:
        notices = workbook.create_sheet("分析提示")
        notices.append(["说明"])
        for issue in result.issues:
            notices.append([issue])
    _xlsx_input_sheets(workbook, result)
    from .analysis_lineage import add_xlsx_traceability

    add_xlsx_traceability(workbook, result)
    # Every string is data, including names beginning with '='; never execute it as a formula.
    for worksheet in workbook:
        for cells in worksheet:
            for cell in cells:
                if isinstance(cell.value, str):
                    cell.data_type = "s"
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def publish(store: Any, slug: str, bundle: DeliveryBundle) -> dict[str, Any]:
    """把交付包写进 ``output/<slug>/deliverables/`` 并返回登记。"""
    for file in bundle.files:
        store.write(
            slug,
            DELIVERY_STAGE,
            file.name,
            file.data,
            area="output",
            mime_type=_MIME.get(file.format, "application/octet-stream"),
            metadata={"role": file.role, "title": file.title, "status": file.status},
        )
    registry = bundle.registry()
    store.write(
        slug,
        DELIVERY_STAGE,
        "deliverables.json",
        json.dumps(registry, ensure_ascii=False, indent=2),
        area="output",
        mime_type="application/json",
    )
    return registry


__all__ = [
    "DELIVERY_STAGE",
    "DeliveryBundle",
    "DeliveryFile",
    "build_bundle",
    "publish",
    "resolve_template",
]
