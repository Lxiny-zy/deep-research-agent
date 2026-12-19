"""Controlled academic LaTeX projection for :class:`ReportDocument`.

The report model is the only source of content.  This module owns the fixed
template, escaping, and compiler invocation; neither an LLM nor a request can
choose a package, shell flag, or executable argument.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Literal

from ..models import Source
from .document import ChartBlock, PaperSection, ProseBlock, ReportDocument, TableBlock
from .templates import LatexTemplateName, get_latex_template

ExportProfile = Literal["academic", "technical", "executive", "appendix"]


class LatexExportError(RuntimeError):
    """Base error for LaTeX exports."""


class LatexExportUnavailable(LatexExportError):
    """Raised when XeLaTeX/latexmk is not installed."""


class LatexRenderError(LatexExportError):
    """Raised when the controlled compiler cannot produce a PDF."""


class LatexSource(str):
    """Rendered LaTeX source carrying non-blocking math fallback advisories."""

    math_fallbacks: list[str]

    def __new__(
        cls,
        content: str,
        *,
        math_fallbacks: list[str] | None = None,
    ) -> LatexSource:
        obj = super().__new__(cls, content)
        obj.math_fallbacks = list(math_fallbacks or ())
        return obj

    def __reduce__(self) -> tuple[type[str], tuple[str]]:
        return (str, (str(self),))


def _format_math_fallback(formula: str, exc: Exception) -> str:
    snippet = re.sub(r"\s+", " ", formula).strip()
    if len(snippet) > 120:
        snippet = snippet[:117] + "..."
    reason = str(exc).strip() or type(exc).__name__
    return f"公式 `{snippet}` 无法排版（{reason}），已按原文字符显示"


_SPECIAL = {
    "\\": r"\textbackslash{}",
    "&": r"\&",
    "%": r"\%",
    "$": r"\$",
    "#": r"\#",
    "_": r"\_",
    "{": r"\{",
    "}": r"\}",
    "~": r"\textasciitilde{}",
    "^": r"\textasciicircum{}",
}


def _escape(value: str) -> str:
    return "".join(_SPECIAL.get(char, char) for char in value)


def _url(value: str) -> str:
    # 顶层 \url{...} 按原文读取；% 和 # 用 TeX 转义（hyperref 会还原成原字符），
    # 不能做 URL 百分号编码，否则 %2F 会变成 %252F、#frag 会变成路径。
    cleaned = value.replace("\r", "").replace("\n", "")
    replacements = {
        "\\": "%5C",  # URL 中的反斜杠语义等同 %5C，且会破坏 TeX
        "{": "%7B",
        "}": "%7D",
        " ": "%20",
        "%": r"\%",
        "#": r"\#",
    }
    return "".join(replacements.get(ch, ch) for ch in cleaned)


def _display_title(document: ReportDocument) -> str:
    return document.title.strip() or document.query.strip() or "Deep Research Report"


def _inline(value: str, *, math_fallbacks: list[str] | None = None) -> str:
    """Escape Markdown-ish inline text while preserving basic emphasis/code."""

    # 行内参数（\title、表格单元格、标题）里的空行会结束段落，LaTeX 直接报错；
    # 多行正文走 ``_prose`` 逐行调用，这里折叠换行不影响段落结构。
    if any(marker in value for marker in ("$", r"\(", r"\[")):
        from ..workbench.delivery.markdown import _inlines, _parser
        from ..workbench.delivery.math import MathRenderError, native_tex

        tokens = _parser().parseInline(value)
        items = _inlines(tokens[0]) if tokens else []
        if any(item.math for item in items):
            parts = []
            for item in items:
                if item.math:
                    try:
                        parts.append(r"\(" + native_tex(item.text) + r"\)")
                    except MathRenderError as exc:
                        if math_fallbacks is not None:
                            math_fallbacks.append(_format_math_fallback(item.text, exc))
                        parts.append(_escape(item.text))
                else:
                    text = _escape(item.text)
                    if item.code:
                        text = r"\texttt{" + text + "}"
                    elif item.bold:
                        text = r"\textbf{" + text + "}"
                    elif item.italic:
                        text = r"\emph{" + text + "}"
                    parts.append(text)
            return "".join(parts)
    collapsed = re.sub(r"\s*[\r\n]+\s*", " ", value)
    # Tokenize inline code spans before applying emphasis regexes so overlapping
    # ``**a `b** c` `` never produces unbalanced LaTeX braces.
    code_tokens: list[str] = []

    def stash_code(match: re.Match[str]) -> str:
        idx = len(code_tokens)
        code_tokens.append(rf"\texttt{{{_escape(match.group(1))}}}")
        return f"\x00CODE{idx}\x00"

    tokenized = re.sub(r"`([^`]+)`", stash_code, collapsed)
    escaped = _escape(tokenized)
    escaped = re.sub(r"\*\*(?=\S)(.+?)(?<=\S)\*\*", lambda m: rf"\textbf{{{m.group(1)}}}", escaped)
    escaped = re.sub(
        r"(?<!\w)\*(?=\S)([^*]+?)(?<=\S)\*(?!\w)",
        lambda m: rf"\emph{{{m.group(1)}}}",
        escaped,
    )
    for idx, rendered_code in enumerate(code_tokens):
        escaped = escaped.replace(f"\x00CODE{idx}\x00", rendered_code)
    # Citation markers stay human-readable and deterministic.  The reference
    # list below uses the same numeric order, so no model-generated cite key is
    # ever accepted by the template.
    return escaped


def _prose(markdown: str, *, math_fallbacks: list[str] | None = None) -> str:
    """Project the portable Markdown subset to safe LaTeX paragraphs."""

    from ..workbench.delivery.math import MathRenderError, native_tex
    from ..workbench.delivery.math_markdown import math_blocks

    equations = math_blocks(markdown)
    lines = markdown.replace("\r\n", "\n").splitlines()
    out: list[str] = []
    list_kind: str | None = None
    code: list[str] | None = None

    def close_list() -> None:
        nonlocal list_kind
        if list_kind:
            out.append(rf"\end{{{list_kind}}}")
            list_kind = None

    def close_code() -> None:
        nonlocal code
        if code is not None:
            # Literal code cannot terminate a TeX environment and execute a
            # following command. Preserve spaces while escaping every line.
            rendered = "\n".join((_escape(line) if line else r"\mbox{}") + r"\par" for line in code)
            out.append(
                r"\begin{quote}\ttfamily\obeyspaces" + "\n" + rendered + "\n" + r"\end{quote}"
            )
            code = None

    skip_until = 0
    for line_index, raw in enumerate(lines):
        if line_index < skip_until:
            continue
        if line_index in equations:
            close_list()
            skip_until, formula = equations[line_index]
            try:
                out.append(r"\[" + native_tex(formula) + r"\]")
            except MathRenderError as exc:
                if math_fallbacks is not None:
                    math_fallbacks.append(_format_math_fallback(formula, exc))
                out.append(_escape(formula))
            continue
        line = raw.strip()
        if line.startswith("```") or line.startswith("~~~"):
            close_list()
            if code is None:
                code = []
            else:
                close_code()
            continue
        if code is not None:
            code.append(raw)
            continue
        heading = re.match(r"^(#{1,6})\s+(.+)$", line)
        if heading:
            close_list()
            level = min(len(heading.group(1)), 3)
            command = ("section", "subsection", "subsubsection")[level - 1]
            out.append(rf"\{command}{{{_inline(heading.group(2), math_fallbacks=math_fallbacks)}}}")
            continue
        bullet = re.match(r"^[-*+]\s+(.+)$", line)
        numbered = re.match(r"^\d+[.)]\s+(.+)$", line)
        if bullet or numbered:
            wanted = "itemize" if bullet else "enumerate"
            if list_kind != wanted:
                close_list()
                out.append(rf"\begin{{{wanted}}}")
                list_kind = wanted
            item_match = bullet or numbered
            assert item_match is not None
            out.append(rf"\item {_inline(item_match.group(1), math_fallbacks=math_fallbacks)}")
            continue
        if not line:
            close_list()
            if out and out[-1] != "":
                out.append("")
            continue
        quote = re.match(r"^>\s?(.*)$", line)
        if quote:
            close_list()
            out.extend(
                [
                    r"\begin{quote}",
                    _inline(quote.group(1), math_fallbacks=math_fallbacks),
                    r"\end{quote}",
                ]
            )
            continue
        if re.match(r"^([-*_])(?:\s*\1){2,}$", line):
            close_list()
            out.append(r"\medskip\hrule\medskip")
            continue
        close_list()
        out.append(_inline(line, math_fallbacks=math_fallbacks))
    close_code()
    close_list()
    return "\n\n".join(part for part in out if part != "")


def _cell(value: str, *, math_fallbacks: list[str] | None = None) -> str:
    return _inline(value.strip() or "未报告", math_fallbacks=math_fallbacks)


def _table(table: TableBlock, *, math_fallbacks: list[str] | None = None) -> str:
    if not table.columns:
        return ""
    columns = "l" + "".join("r" if column.numeric else "l" for column in table.columns)
    lines = [rf"\begin{{longtable}}{{@{{}}{columns}@{{}}}}"]
    if table.title:
        lines.append(rf"\caption{{{_inline(table.title, math_fallbacks=math_fallbacks)}}}\\")
    lines.append(r"\toprule")
    headers = ["对象"] + [
        column.label + (f" ({column.unit})" if column.unit else "") for column in table.columns
    ]
    header_line = " & ".join(_cell(header, math_fallbacks=math_fallbacks) for header in headers)
    lines.append(header_line + r" \\")
    lines.append(r"\midrule")
    lines.append(r"\endfirsthead")
    lines.append(r"\toprule")
    lines.append(header_line + r" \\")
    lines.append(r"\midrule\endhead")
    for row in table.rows:
        # 行标签来自检索到的实体名，必须转义；行首 `[` 须保护避免被 \\[...] 当作行距参数
        label = _cell(row.label, math_fallbacks=math_fallbacks) + (
            f" [{row.citation}]" if row.citation else ""
        )
        if label.startswith("["):
            label = "{[}" + label[1:]
        values = [label]
        for column in table.columns:
            cell = row.cell(column.key)
            citation_suffix = (
                f" [{', '.join(str(c) for c in cell.citations)}]"
                if cell.citations and not cell.cited_inline
                else ""
            )
            values.append(_cell(cell.value, math_fallbacks=math_fallbacks) + citation_suffix)
        lines.append(" & ".join(values) + r" \\")
    lines.append(r"\bottomrule")
    lines.append(r"\end{longtable}")
    if table.caption:
        lines.append(rf"\noindent\emph{{{_inline(table.caption, math_fallbacks=math_fallbacks)}}}")
    if table.notes:
        lines.append(r"\begin{small}")
        for index, note in enumerate(table.notes, 1):
            lines.append(
                rf"\noindent\textsuperscript{{{index}}} "
                + _inline(note, math_fallbacks=math_fallbacks)
                + r"\\"
            )
        lines.append(r"\end{small}")
    return "\n".join(lines)


def _chart_asset_name(chart: ChartBlock, index: int) -> str:
    slug = re.sub(r"[^A-Za-z0-9._-]", "_", chart.id).strip("._-") or f"chart-{index}"
    return f"figures/{index:02d}-{slug}.pdf"


def _chart_label(chart: ChartBlock, index: int) -> str:
    slug = re.sub(r"[^A-Za-z0-9:_-]", "-", chart.id).strip("-_") or f"chart-{index}"
    return f"fig:{index}-{slug}"


def _render_block(
    block: object,
    chart_assets: dict[str, tuple[str, str]] | None = None,
    *,
    math_fallbacks: list[str] | None = None,
) -> str:
    if isinstance(block, ProseBlock):
        return _prose(block.markdown, math_fallbacks=math_fallbacks)
    if isinstance(block, TableBlock):
        return _table(block, math_fallbacks=math_fallbacks)
    if isinstance(block, ChartBlock):
        asset = chart_assets.get(block.id) if chart_assets else None
        if asset is None:
            title_tex = _inline(block.title or block.id, math_fallbacks=math_fallbacks)
            source_tex = _inline(block.source_table, math_fallbacks=math_fallbacks)
            text = (
                rf"\subsection{{{title_tex}}}"
                + "\n"
                + rf"\noindent 图表数据见源表 ``{source_tex}''。"
            )
            if block.caption:
                text += " " + _inline(block.caption, math_fallbacks=math_fallbacks)
            return text
        asset_name, label = asset
        caption = block.caption or f"数据取自源表 {block.source_table}，完整数值与引用见表格。"
        missing = (
            r"\fbox{\parbox{0.86\linewidth}{图形资产缺失；请查看源表 ``"
            + _inline(block.source_table, math_fallbacks=math_fallbacks)
            + r"''。}}"
        )
        return "\n".join(
            [
                r"\begin{figure}[htbp]",
                r"\centering",
                rf"\IfFileExists{{{asset_name}}}"
                rf"{{\includegraphics[width=\linewidth]{{{asset_name}}}}}{{{missing}}}",
                rf"\caption{{{_inline(caption, math_fallbacks=math_fallbacks)}}}",
                rf"\label{{{label}}}",
                r"\end{figure}",
            ]
        )
    return ""


def _section_command(section: PaperSection) -> str:
    return ("section", "subsection", "subsubsection")[min(section.level, 3) - 1]


def latex_math_fallbacks(markdown: str) -> list[str]:
    """Collect non-blocking LaTeX math fallback warnings for a Markdown body."""
    if not markdown.strip():
        return []
    fallbacks: list[str] = []
    _prose(markdown, math_fallbacks=fallbacks)
    return fallbacks


def document_latex_math_fallbacks(
    document: ReportDocument,
    *,
    profile: ExportProfile = "academic",
) -> list[str]:
    """Collect non-blocking LaTeX math fallback warnings across a ReportDocument."""
    from .presentation import presentation_document

    presented = presentation_document(document)
    fallbacks: list[str] = []
    _inline(_display_title(presented), math_fallbacks=fallbacks)
    if presented.authors:
        _inline(", ".join(presented.authors), math_fallbacks=fallbacks)
    if presented.institution:
        _inline(presented.institution, math_fallbacks=fallbacks)
    if presented.abstract:
        _prose(presented.abstract, math_fallbacks=fallbacks)
    if presented.keywords:
        _inline("；".join(presented.keywords), math_fallbacks=fallbacks)
    if presented.disclaimer:
        _inline(presented.disclaimer, math_fallbacks=fallbacks)
    if presented.sections:
        for section in presented.sections:
            _inline(section.title, math_fallbacks=fallbacks)
            for block in section.blocks:
                _render_block(block, math_fallbacks=fallbacks)
    else:
        for block in presented.blocks:
            _render_block(block, math_fallbacks=fallbacks)
    if profile in {"academic", "appendix"} and presented.evidence:
        for record in presented.evidence:
            if record.statement:
                _inline(record.statement, math_fallbacks=fallbacks)
            if record.quote:
                _inline(record.quote, math_fallbacks=fallbacks)
    return fallbacks


def render_latex(
    document: ReportDocument,
    *,
    profile: ExportProfile = "academic",
    template: LatexTemplateName = "ctexart",
    math_fallbacks: list[str] | None = None,
) -> LatexSource:
    """Render a deterministic XeLaTeX source from the whitelisted template registry."""
    from .presentation import presentation_document
    from .versioning import document_version

    version = document.content_version or document_version(document)
    document = presentation_document(document)

    if profile not in {"academic", "technical", "executive", "appendix"}:
        raise ValueError(f"unknown LaTeX export profile: {profile}")
    recorded_fallbacks: list[str] = []
    spec = get_latex_template(template)
    title = _display_title(document)
    chart_assets = {
        chart.id: (_chart_asset_name(chart, index), _chart_label(chart, index))
        for index, chart in enumerate(document.chart_blocks(), 1)
    }
    lines = [
        r"% Generated by Deep Research Agent. Edit the structured report, not this file.",
        spec.documentclass,
    ]
    if spec.uses_geometry:
        lines.append(r"\usepackage[left=25mm,right=25mm,top=24mm,bottom=24mm]{geometry}")
    lines.extend(spec.preamble)
    lines.extend(
        [
            rf"\usepackage{{{','.join(spec.packages)}}}",
            r"\usepackage{graphicx}",
            r"\usepackage{amsmath,amssymb}",
            r"\hypersetup{hidelinks}",
            r"\setlength{\parindent}{2em}",
            r"\setlength{\parskip}{0.35em}",
            r"\setlist{nosep}",
        ]
    )
    if "fancyhdr" in spec.packages:
        lines.extend([r"\pagestyle{fancy}", r"\fancyhf{}", r"\fancyfoot[C]{\thepage}"])
    lines.extend(
        [
            rf"\title{{{_inline(title, math_fallbacks=recorded_fallbacks)}}}",
            rf"\date{{{_inline('生成于 Deep Research Agent')}}}",
        ]
    )
    if document.authors:
        lines.append(
            rf"\author{{{_inline(', '.join(document.authors), math_fallbacks=recorded_fallbacks)}}}"
        )
    else:
        lines.append(r"\author{}")
    lines.extend([r"\begin{document}", r"\maketitle"])
    lines.append(rf"\noindent{{\scriptsize Document version: \texttt{{{_escape(version)}}}}}\par")
    if document.institution:
        institution_tex = _inline(document.institution, math_fallbacks=recorded_fallbacks)
        lines.append(rf"\begin{{center}}\small {institution_tex}\end{{center}}")
    if document.abstract:
        lines.extend(
            [
                r"\begin{abstract}",
                _prose(document.abstract, math_fallbacks=recorded_fallbacks),
                r"\end{abstract}",
            ]
        )
    if document.keywords:
        keywords_tex = _inline("；".join(document.keywords), math_fallbacks=recorded_fallbacks)
        lines.append(rf"\noindent\textbf{{关键词：}}{keywords_tex}")
    if document.disclaimer:
        lines.extend(
            [
                r"\begin{quote}\small",
                _inline(document.disclaimer, math_fallbacks=recorded_fallbacks),
                r"\end{quote}",
            ]
        )
    validation = document.final_validation
    if validation and validation.support_status == "fail":
        notice = _inline(f"{validation.support_label}：{validation.support_notice}")
        lines.extend([r"\begin{quote}", notice, r"\end{quote}"])
    if document.sections:
        for section in document.sections:
            section_title = _inline(section.title, math_fallbacks=recorded_fallbacks)
            lines.append(rf"\{_section_command(section)}{{{section_title}}}")
            for block in section.blocks:
                rendered = _render_block(block, chart_assets, math_fallbacks=recorded_fallbacks)
                if rendered:
                    lines.append(rendered)
    else:
        for block in document.blocks:
            rendered = _render_block(block, chart_assets, math_fallbacks=recorded_fallbacks)
            if rendered:
                lines.append(rendered)
    if document.references:
        lines.extend([r"\begin{thebibliography}{99}", r"\small"])
        for reference in document.references:
            reference_text = reference.reference or reference.url
            if reference.url and reference_text.endswith(reference.url):
                reference_text = reference_text[: -len(reference.url)].rstrip()
            rendered = _escape(reference_text)
            lines.append(
                rf"\bibitem{{ref{reference.index}}} {rendered}"
                + (rf" \url{{{_url(reference.url)}}}" if reference.url else "")
            )
        lines.append(r"\end{thebibliography}")
    if profile in {"academic", "appendix"} and document.evidence:
        from .presentation import evidence_label

        lines.extend([r"\appendix", r"\section{证据附录}"])
        for record in document.evidence:
            lines.append(rf"\subsection{{{_escape(evidence_label(document, record.citation))}}}")
            if record.statement:
                statement_tex = _inline(record.statement, math_fallbacks=recorded_fallbacks)
                lines.append(rf"\textbf{{论断：}}{statement_tex}\\")
            if record.quote:
                quote_tex = _inline(record.quote, math_fallbacks=recorded_fallbacks)
                lines.append(rf"\begin{{quote}}{quote_tex}\end{{quote}}")
            status = "；".join(
                value
                for value in (
                    "原文匹配" if record.verbatim_verified else "未通过原文匹配",
                    record.semantic_status,
                    record.consistency_status,
                    record.corroboration_status,
                )
                if value
            )
            lines.append(
                rf"\small 验证状态：{_inline(status, math_fallbacks=recorded_fallbacks)}\\"
            )
            if record.source_url:
                lines.append(rf"\small 来源：\url{{{_url(record.source_url)}}}")
    lines.append(r"\end{document}")
    if math_fallbacks is not None:
        math_fallbacks.extend(recorded_fallbacks)
    return LatexSource("\n\n".join(lines) + "\n", math_fallbacks=recorded_fallbacks)


def _bib_value(value: str, *, url: bool = False) -> str:
    """Keep a BibTeX field single-line and protect structural delimiters.

    BibTeX 按花括号配对界定字段、不认反斜杠转义，``\\}`` 照样会提前闭合字段，
    所以字段里不留任何裸花括号：URL 用等价的百分号编码，文本字段换成圆括号。
    """

    single_line = value.replace("\r", " ").replace("\n", " ").strip()
    if url:
        return single_line.replace("{", "%7B").replace("}", "%7D")
    return single_line.replace("{", "(").replace("}", ")")


def render_bibtex(document: ReportDocument, *, sources: list[Source] | None = None) -> str:
    """Render the report references as a deterministic, importable BibTeX file.

    Metadata is intentionally never invented.  Sources with only a URL become
    ``@misc`` records; DOI values are copied only when they are already present
    in the persisted reference text or URL.
    """

    from ..bibliography import document_identity
    from .presentation import presentation_document

    document = presentation_document(document)
    entries: list[str] = []
    source_by_url = {source.url: source for source in sources or []}
    for candidate in sources or []:
        _, canonical = document_identity(
            candidate.url, candidate.scholarly.doi if candidate.scholarly else ""
        )
        if canonical:
            source_by_url.setdefault(canonical, candidate)
    doi_re = re.compile(r"10\.\d{4,9}/[^\s,}]+", re.IGNORECASE)
    for reference in document.references:
        rendered = reference.reference or reference.url
        doi_match = doi_re.search(rendered) or doi_re.search(reference.url)
        source = source_by_url.get(reference.url)
        scholarly = source.scholarly if source is not None else None
        title = source.title if source is not None and source.title else rendered
        fields = [f"  title = {{{_bib_value(title)}}},"]
        if scholarly is not None and scholarly.authors:
            fields.append(f"  author = {{{_bib_value(' and '.join(scholarly.authors))}}},")
        if scholarly is not None and scholarly.venue:
            fields.append(f"  journal = {{{_bib_value(scholarly.venue)}}},")
        if scholarly is not None and scholarly.year:
            fields.append(f"  year = {{{scholarly.year}}},")
        scholarly_doi = scholarly.doi if scholarly is not None else ""
        if doi_match or scholarly_doi:
            doi = (doi_match.group(0) if doi_match else scholarly_doi).rstrip(".")
            fields.append(f"  doi = {{{_bib_value(doi)}}},")
        if reference.url:
            fields.append(f"  url = {{{_bib_value(reference.url, url=True)}}},")
        entries.append("@misc{ref" + str(reference.index) + ",\n" + "\n".join(fields) + "\n}")
    return "\n\n".join(entries) + ("\n" if entries else "")


def render_latex_pdf(
    document: ReportDocument,
    *,
    profile: ExportProfile = "academic",
    template: LatexTemplateName = "ctexart",
    timeout_seconds: float = 120.0,
) -> bytes:
    """Compile source with a fixed XeLaTeX command and return the PDF bytes."""

    latexmk = shutil.which("latexmk")
    if not latexmk:
        raise LatexExportUnavailable(
            "论文版 PDF 需要安装 latexmk 与 XeLaTeX（例如 TeX Live）；可先下载 .tex 源文件"
        )
    if timeout_seconds <= 0:
        raise ValueError("timeout_seconds must be positive")
    source = render_latex(document, profile=profile, template=template)
    with tempfile.TemporaryDirectory(prefix="deep-research-latex-") as raw_dir:
        workdir = Path(raw_dir)
        tex_path = workdir / "research.tex"
        tex_path.write_text(source, encoding="utf-8")
        # XeLaTeX reads only generated PDF snapshots; no shell escape or
        # external converter command is involved.
        figures = workdir / "figures"
        figures.mkdir()
        for index, chart in enumerate(document.chart_blocks(), 1):
            table = document.table(chart.source_table)
            if table is None:
                continue
            try:
                from .charts import render_chart_pdf

                (workdir / _chart_asset_name(chart, index)).write_bytes(
                    render_chart_pdf(chart, table)
                )
            except (ValueError, OSError, RuntimeError):
                # The source contains the fixed missing-asset fallback.
                continue
        argv = [
            latexmk,
            "-xelatex",
            "-pdf",
            "-no-shell-escape",
            "-interaction=nonstopmode",
            "-halt-on-error",
            "-file-line-error",
            "-outdir=" + str(workdir),
            str(tex_path),
        ]
        env = {
            key: value
            for key, value in os.environ.items()
            if key in {"PATH", "HOME", "TEMP", "TMP", "LANG", "LC_ALL", "TEXMFVAR"}
        }
        env.update(openin_any="p", openout_any="p")
        try:
            completed = subprocess.run(
                argv,
                cwd=workdir,
                env=env,
                capture_output=True,
                text=True,
                timeout=timeout_seconds,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise LatexRenderError(f"LaTeX 编译超时（{timeout_seconds:.0f}s）") from exc
        pdf_path = workdir / "research.pdf"
        if completed.returncode != 0 or not pdf_path.is_file():
            detail = (completed.stderr or completed.stdout or "unknown compiler error")[-2000:]
            # 编译日志会回给 HTTP 客户端，隐去服务器上的临时目录路径
            detail = detail.replace(str(workdir), "<workdir>")
            raise LatexRenderError(f"LaTeX 编译失败：{detail}")
        return pdf_path.read_bytes()


__all__ = [
    "ExportProfile",
    "LatexTemplateName",
    "LatexExportError",
    "LatexExportUnavailable",
    "LatexRenderError",
    "LatexSource",
    "document_latex_math_fallbacks",
    "latex_math_fallbacks",
    "render_latex",
    "render_latex_pdf",
    "render_bibtex",
]
