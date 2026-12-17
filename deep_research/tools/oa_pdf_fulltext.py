"""Bounded extraction of section-scoped text from open-access PDF files.

PyMuPDF is intentionally imported lazily.  Scholarly metadata and abstract
search must continue to work in installations that do not install the
optional PDF extra.  The parser is conservative: malformed, oversized, or
non-PDF responses raise a typed error so callers can keep the original
metadata source instead of presenting a partial document as full text.
A PDF longer than the page limit is the one degraded case: only its first
pages are parsed, and ``PdfDocument.truncation_notice`` says so explicitly.
"""

from __future__ import annotations

import importlib
import ipaddress
import re
import unicodedata
from collections.abc import Iterable
from dataclasses import dataclass
from types import ModuleType
from typing import Any
from urllib.parse import urlsplit

import httpx

from ..blocking import run_blocking
from ..models import ScholarlyMetadata, Source
from ..security import provider_http_client
from .pdf_headings import PdfLine


class OaPdfFulltextError(ValueError):
    """Base error raised for unsafe or unusable OA PDF input."""


class OaPdfParseError(OaPdfFulltextError):
    """The PDF could not be parsed or PyMuPDF is unavailable."""


class OaPdfFetchError(OaPdfFulltextError):
    """An OA PDF could not be fetched safely."""


@dataclass(frozen=True, init=False)
class OaPdfLimits:
    """Resource limits applied before and during PDF text extraction."""

    max_input_bytes: int
    max_pages: int
    max_page_chars: int
    max_total_chars: int

    def __init__(
        self,
        max_input_bytes: int = 32 * 1024 * 1024,
        max_pages: int = 128,
        max_page_chars: int = 100_000,
        max_total_chars: int = 1_000_000,
        *,
        max_pdf_bytes: int | None = None,
        max_text_chars: int | None = None,
    ) -> None:
        # The aliases make the limit names readable to callers while keeping
        # ``max_input_bytes`` / ``max_total_chars`` parallel to the arXiv
        # parser's API.
        if max_pdf_bytes is not None:
            max_input_bytes = max_pdf_bytes
        if max_text_chars is not None:
            max_total_chars = max_text_chars
        values = (max_input_bytes, max_pages, max_page_chars, max_total_chars)
        if any(value < 1 for value in values):
            raise ValueError("OA PDF limits must be positive")
        object.__setattr__(self, "max_input_bytes", max_input_bytes)
        object.__setattr__(self, "max_pages", max_pages)
        object.__setattr__(self, "max_page_chars", max_page_chars)
        object.__setattr__(self, "max_total_chars", max_total_chars)

    @property
    def max_pdf_bytes(self) -> int:
        return self.max_input_bytes

    @property
    def max_text_chars(self) -> int:
        return self.max_total_chars


# Compatibility names mirror the arXiv full-text module and make the public
# limit type discoverable without coupling callers to one spelling.
PdfLimits = OaPdfLimits
OaPdfParseLimits = OaPdfLimits
Limits = OaPdfLimits


@dataclass(frozen=True, init=False)
class PdfSection:
    """A heading-delimited portion of a PDF text stream."""

    title: str
    text: str
    index: int = 0
    page_start: int = 0
    page_end: int = 0
    canonical: str = "other"

    def __init__(
        self,
        title: str,
        text: str,
        index: int = 0,
        page_start: int = 0,
        page_end: int = 0,
        canonical: str | None = None,
        *,
        _kind: str | None = None,
    ) -> None:
        if _kind is not None:
            canonical = _kind
        if not canonical:
            canonical = _heading_kind(title) or "other"
        object.__setattr__(self, "title", title)
        object.__setattr__(self, "text", text)
        object.__setattr__(self, "index", index)
        object.__setattr__(self, "page_start", page_start)
        object.__setattr__(self, "page_end", page_end)
        object.__setattr__(self, "canonical", canonical)

    @property
    def name(self) -> str:
        return self.title

    @property
    def content(self) -> str:
        return self.text

    @property
    def heading(self) -> str:
        return self.title

    @property
    def ordinal(self) -> int:
        return self.index

    def render(self) -> str:
        return (self.title + "\n" + self.text).strip()


@dataclass(frozen=True)
class PdfDocument:
    """Text and deterministic sections extracted from an OA PDF."""

    text: str
    sections: tuple[PdfSection, ...]
    page_count: int = 0
    title: str = ""
    authors: tuple[str, ...] = ()
    scholarly: ScholarlyMetadata | None = None
    # 原文件的总页数；超过页数上限时只解析前 ``page_count`` 页（0 表示与 page_count 相同）
    source_page_count: int = 0

    @property
    def content(self) -> str:
        return self.text

    @property
    def pages_truncated(self) -> bool:
        return self.source_page_count > self.page_count

    @property
    def truncation_notice(self) -> str:
        """对用户与下游取证的截断说明；未截断时为空。"""
        if not self.pages_truncated:
            return ""
        return (
            f"PDF 共 {self.source_page_count} 页，超过单份页数上限，"
            f"已截断，仅解析前 {self.page_count} 页"
        )


# A few callers use the resource-oriented spelling; keep it as a harmless
# alias while the canonical public name remains ``PdfDocument``.
OaPdfDocument = PdfDocument
OaPdfSection = PdfSection


_ALIASES: dict[str, str] = {
    "abstract": "abstract",
    "summary": "abstract",
    "introduction": "introduction",
    "intro": "introduction",
    "background": "introduction",
    "related work": "introduction",
    "method": "method",
    "methods": "method",
    "methodology": "method",
    "approach": "method",
    "materials and methods": "method",
    "proposed method": "method",
    "proposed approach": "method",
    "experiment": "experiment",
    "experiments": "experiment",
    "experimental setup": "experiment",
    "experimental results": "experiment",
    "result": "results",
    "results": "results",
    "evaluation": "results",
    "findings": "results",
    "analysis": "results",
    "conclusion": "conclusion",
    "conclusions": "conclusion",
    "discussion": "conclusion",
    "references": "references",
    "bibliography": "references",
    "acknowledgments": "other",
    "acknowledgements": "other",
    "appendix": "other",
    "摘要": "abstract",
    "引言": "introduction",
    "方法": "method",
    "实验": "experiment",
    "结果": "results",
    "讨论": "conclusion",
    "结论": "conclusion",
    "参考文献": "references",
}
_CANONICAL_KINDS = frozenset(
    {"abstract", "introduction", "method", "experiment", "results", "conclusion"}
)
_NUMBERING_RE = re.compile(
    r"^(?:(?:\d+|[IVXLC]+)(?:\s*[.:-]\s*(?:\d+|[IVXLC]+))*[.)]?\s+)+",
    re.IGNORECASE,
)
_WHITESPACE_RE = re.compile(r"\s+")


def _fitz_module() -> ModuleType:
    try:
        return importlib.import_module("fitz")
    except (ImportError, ModuleNotFoundError) as exc:
        raise OaPdfParseError(
            "PyMuPDF is not installed; install the optional 'fulltext' extra to parse OA PDFs"
        ) from exc


def _normalise_heading(value: str) -> str:
    value = _NUMBERING_RE.sub("", value.strip())
    value = re.sub(r"[\W_]+", " ", value.casefold()).strip()
    return _WHITESPACE_RE.sub(" ", value)


def _heading_kind(value: str) -> str | None:
    normalized = _normalise_heading(value)
    if not normalized:
        return None
    direct = _ALIASES.get(normalized)
    if direct:
        return direct
    # Headings such as "3 Experiments and Results" are common in papers.  A
    # known leading phrase is enough to classify them without treating prose
    # containing the word "results" as a section boundary.
    for alias, kind in sorted(_ALIASES.items(), key=lambda item: -len(item[0])):
        if normalized.startswith(alias + " "):
            return kind
    return None


def _heading_phrase(value: str) -> bool:
    text = value.strip()
    return bool(
        text and len(text) <= 140 and text[0].isalpha() and not text[0].islower()
        and not re.search(r"[=+*/^{}\[\]<>|]|[.!?。]$", text)
    )


def _line_heading_kind(value: str) -> str | None:
    """Recognize boundaries more conservatively than classifying known titles.

    PDF line breaks are layout, not paragraphs. A continuation such as
    'method using covariance ...' must remain in its surrounding abstract.
    """
    kind = _heading_kind(value)
    if _normalise_heading(value) in _ALIASES:
        return kind
    if numbered := _NUMBERING_RE.match(value):
        return (kind or "other") if _heading_phrase(value[numbered.end():]) else None
    if kind is None:
        return None
    # Abstract labels commonly share their first line with prose.
    if re.match(r"^(?:abstract|summary)\s*[:—–-]", value, re.I):
        return kind
    # Unnumbered expanded headings are accepted in title case. Sentence-case
    # prose containing a leading alias is kept intact rather than guessed apart.
    words = re.findall(r"[A-Za-z][A-Za-z0-9-]*", value)
    joiners = {"and", "or", "of", "on", "for", "in", "the", "a", "an", "to", "with"}
    if (
        words
        and words[0][0].isupper()
        and all(word[0].isupper() or word in joiners for word in words[1:])
    ):
        return kind
    return None


def _sections_from_pages(
    pages: list[str], layouts: list[list[PdfLine]] | None = None,
) -> tuple[PdfSection, ...]:
    from .pdf_headings import body_font_size, heading_allowed

    lines: list[str] = []
    line_pages: list[int] = []
    hints: list[PdfLine | None] = []
    for page_index, page in enumerate(pages):
        page_lines = page.replace("\x00", "").splitlines()
        if page_index and lines and lines[-1].strip():
            lines.append("")
            line_pages.append(page_index)
            hints.append(None)
        lines.extend(page_lines)
        line_pages.extend([page_index] * len(page_lines))
        page_hints = layouts[page_index] if layouts else []
        hints.extend(page_hints if len(page_hints) == len(page_lines) else [None] * len(page_lines))

    boundaries: list[tuple[int, str, str]] = []
    body_size = body_font_size(layouts) if layouts else 0
    for index, line in enumerate(lines):
        title = _WHITESPACE_RE.sub(" ", line.strip())
        kind = _line_heading_kind(title)
        hint = hints[index]
        if kind is not None and hint is not None and layouts and not heading_allowed(
            hint, layouts[line_pages[index]], body_size, custom=_heading_kind(title) is None,
        ):
            continue
        if kind is not None and len(title) <= 160:
            boundaries.append((index, title, kind))

    if not boundaries:
        text = "\n".join(lines).strip()
        if not text:
            return ()
        page_end = max(0, len(pages) - 1)
        return (PdfSection("Full text", text, 0, 0, page_end, "other"),)

    sections: list[PdfSection] = []
    # Text before the first recognized heading is useful (it often contains an
    # unlabelled abstract), so retain it as an ``other`` section.
    first_start = boundaries[0][0]
    if "\n".join(lines[:first_start]).strip():
        sections.append(
            PdfSection(
                "Preamble",
                "\n".join(lines[:first_start]).strip(),
                len(sections),
                next(line_pages[i] for i in range(first_start) if lines[i].strip()),
                next(line_pages[i] for i in range(first_start - 1, -1, -1) if lines[i].strip()),
                "other",
            )
        )
    for boundary_index, (start, title, kind) in enumerate(boundaries):
        end = (
            boundaries[boundary_index + 1][0]
            if boundary_index + 1 < len(boundaries)
            else len(lines)
        )
        body = "\n".join(lines[start + 1 : end]).strip()
        page_start = line_pages[start] if start < len(line_pages) else 0
        page_end = next(
            (line_pages[i] for i in range(end - 1, start, -1) if lines[i].strip()), page_start,
        )
        sections.append(PdfSection(title, body, len(sections), page_start, page_end, kind))
    return tuple(sections)


def _page_text(
    page: Any, fitz: ModuleType, max_chars: int, *, layout: list[PdfLine] | None = None,
) -> str:
    """Keep numeric exponents that the plain text extractor flattens.

    Use the same text flags and reading order as plain extraction, without
    materializing embedded images. Only a superscript after a scientific
    mantissa × 10 is rewritten; author footnotes and other math stay intact.
    """
    flags = fitz.TEXTFLAGS_TEXT & ~fitz.TEXT_PRESERVE_IMAGES
    from dataclasses import replace

    from .pdf_headings import line_layout

    data = page.get_text("dict", flags=flags)
    lines: list[str] = []
    line_data: list[PdfLine] = []
    size = 0
    previous_spans: list[dict[str, Any]] = []
    for block_id, block in enumerate(data.get("blocks", [])):
        for line in block.get("lines", []):
            horizontal_block = (
                block_id if not line.get("wmode") and line.get("dir") in ((1, 0), [1, 0]) else None
            )
            spans = line.get("spans", [])
            text = ""
            index = 0
            while index < len(spans):
                span = spans[index]
                if span.get("flags", 0) & 1 and re.search(
                    r"[-+]?(?:\d+(?:\.\d*)?|\.\d+)\s*[×xX*·]\s*10\s*$", text
                ):
                    end = index
                    superscript = ""
                    while end < len(spans) and spans[end].get("flags", 0) & 1:
                        superscript += spans[end].get("text", "").replace("\x00", "")
                        end += 1
                    exponent = superscript.strip().replace("−", "-")
                    if re.fullmatch(r"[-+]?\d+", exponent):
                        text = text.rstrip() + "^" + exponent
                        index = end
                        continue
                text += span.get("text", "").replace("\x00", "")
                index += 1
            size += len(text) + 1
            if size > max_chars:
                raise OaPdfParseError("PDF page exceeds text limit")
            # PDF extraction may place a heading number and its title in
            # separate text lines even though they share the same baseline.
            # Join only that geometric case, so the number does not become
            # the last sentence of the preceding abstract or other section.
            same_heading_line = False
            if (
                lines
                and previous_spans
                and spans
                and re.fullmatch(r"(?:\d+(?:\.\d+)*|[IVXLC]+)\.?", lines[-1].strip())
                and (_line_heading_kind(text.strip()) is not None or _heading_phrase(text))
            ):
                previous, current = previous_spans[-1], spans[0]
                a, b = previous.get("origin"), current.get("origin")
                box = previous.get("bbox")
                if a and b and box:
                    same_heading_line = (
                        abs(a[1] - b[1]) <= 0.5
                        and 0 <= b[0] - box[2] <= 80
                        and abs(previous.get("size", 0) - current.get("size", 0)) <= 0.5
                    )
            if same_heading_line:
                lines[-1] = lines[-1].rstrip("\n") + " " + text + "\n"
                current_line = line_layout(text, spans, horizontal_block)
                previous_line = line_data[-1]
                line_data[-1] = replace(
                    previous_line, text=lines[-1].rstrip("\n"),
                    box=(previous_line.box[0], min(previous_line.box[1], current_line.box[1]),
                         current_line.box[2], max(previous_line.box[3], current_line.box[3])),
                    bold=previous_line.bold and current_line.bold,
                    horizontal_block=(
                        horizontal_block if horizontal_block == previous_line.horizontal_block
                        else None
                    ),
                )
            else:
                lines.append(text + "\n")
                line_data.append(line_layout(text, spans, horizontal_block))
            previous_spans = spans
    if layout is not None:
        for item in line_data:
            layout.extend(replace(item, text=part) for part in item.text.splitlines() or [""])
    return "".join(lines)


def parse_oa_pdf(raw: bytes, limits: OaPdfLimits | None = None) -> PdfDocument:
    """Extract bounded text from a PDF byte string."""
    lim = limits or OaPdfLimits()
    if not isinstance(raw, (bytes, bytearray, memoryview)):
        raise TypeError("raw must be bytes-like")
    data = bytes(raw)
    if len(data) > lim.max_input_bytes:
        raise OaPdfParseError("OA PDF exceeds input size limit")
    if not data.startswith(b"%PDF"):
        raise OaPdfParseError("response is not a PDF")

    fitz = _fitz_module()
    document = None
    try:
        document = fitz.open(stream=data, filetype="pdf")
        # 只有权限密码的 PDF 会被自动以空密码打开；needs_pass 表示必须输入打开密码
        if getattr(document, "needs_pass", False):
            raise OaPdfParseError("PDF is encrypted and needs a password")
        page_count = len(document)
        if page_count < 1:
            raise OaPdfParseError("PDF contains no pages")
        # 页数超过上限时降级继续：只解析前 max_pages 页，截断写进 PdfDocument，由调用方标注
        pages: list[str] = []
        layouts: list[list[PdfLine]] = []
        total = 0
        for page_index in range(min(page_count, lim.max_pages)):
            page = document[page_index]
            layout: list[PdfLine] = []
            try:
                text = _page_text(page, fitz, lim.max_page_chars, layout=layout)
            except Exception as exc:  # fitz raises backend-specific exceptions
                raise OaPdfParseError(f"PDF text extraction failed: {exc}") from exc
            if len(text) > lim.max_page_chars:
                raise OaPdfParseError("PDF page exceeds text limit")
            total += len(text)
            if total > lim.max_total_chars:
                raise OaPdfParseError("PDF text exceeds total text limit")
            pages.append(text)
            layouts.append(layout)
        title, authors = _confirmed_metadata(document.metadata or {}, pages[0])
        from .pdf_metadata import first_page_metadata

        title, authors, scholarly = first_page_metadata(document[0], pages[0], title, authors)
    except OaPdfParseError:
        raise
    except Exception as exc:
        raise OaPdfParseError(f"invalid PDF: {exc}") from exc
    finally:
        if document is not None:
            document.close()

    text = "\n\n".join(page.strip() for page in pages if page.strip()).strip()
    sections = _sections_from_pages(pages, layouts)
    if not text or not sections:
        raise OaPdfParseError("PDF contains no extractable text")
    return PdfDocument(
        text=text,
        sections=sections,
        page_count=len(pages),
        title=title,
        authors=authors,
        scholarly=scholarly,
        source_page_count=page_count,
    )


def _confirmed_metadata(metadata: dict[str, Any], first_page: str) -> tuple[str, tuple[str, ...]]:
    """Use explicit PDF metadata only when also present on its first page.

    PDF creation dates and subject fields are not publication years or venues.
    Metadata from an old document template must not become a new bibliography.
    """

    def normalized(value: str) -> str:
        return "".join(c for c in unicodedata.normalize("NFKC", value).casefold() if c.isalnum())

    page = normalized(first_page)
    title = re.sub(r"\s+", " ", str(metadata.get("title") or "")).strip()
    if not 8 <= len(title) <= 300 or normalized(title) not in page:
        return "", ()
    raw = str(metadata.get("author") or "")
    names = [name.strip() for name in raw.split(";") if name.strip()]
    if len(names) == 1 and "," in raw:
        comma_names = [name.strip() for name in raw.split(",") if name.strip()]
        if all(len(name.split()) >= 2 for name in comma_names):
            names = comma_names
    authors = tuple(
        dict.fromkeys(name for name in names if 3 <= len(name) <= 150 and normalized(name) in page)
    )
    return title, authors[:32]


def _canonical_required(value: str) -> str:
    return _heading_kind(value) or _normalise_heading(value)


def _required_pdf_indices(sections: tuple[PdfSection, ...], names: set[str]) -> set[int]:
    selected: set[int] = set()
    parent: tuple[str, ...] | None = None
    active = False
    for section in sections:
        match = _NUMBERING_RE.match(section.title.strip())
        number = tuple(re.findall(r"\d+|[IVXLC]+", match[0].upper())) if match else None
        descendant = (
            active
            and parent is not None
            and number is not None
            and len(number) > len(parent)
            and number[: len(parent)] == parent
        )
        unnumbered_child = (
            active
            and number is None
            and section.canonical == "other"
            and not _normalise_heading(section.title).startswith(
                ("references", "bibliography", "acknowledg", "参考文献", "致谢")
            )
        )
        if descendant or unnumbered_child:
            selected.add(section.index)
            continue
        required = section.canonical in names
        active = required and section.canonical != "abstract"
        parent = number
        if required:
            selected.add(section.index)
    return selected


def select_pdf_sections(
    document: PdfDocument,
    query: str,
    max_chars: int = 12_000,
    required: Iterable[str] | bool = (),
) -> list[PdfSection]:
    """Keep required sections whole; max_chars targets additional related text."""
    if max_chars <= 0 or not document.sections:
        return []
    if required is True:
        required_names = set(_CANONICAL_KINDS) | {"other"}
    elif required is False:
        required_names = set()
    elif isinstance(required, str):
        required_names = {_canonical_required(required)}
    else:
        required_names = {_canonical_required(str(item)) for item in required}
    required_indices = _required_pdf_indices(document.sections, required_names)
    query_terms = [term for term in re.findall(r"[a-z0-9]+", query.casefold()) if len(term) > 1]
    scored: list[tuple[float, int, PdfSection]] = []
    for section in document.sections:
        title_terms = set(re.findall(r"[a-z0-9]+", section.title.casefold()))
        body_terms = re.findall(r"[a-z0-9]+", section.text.casefold())
        score = (
            (1000.0 if section.index in required_indices else 0.0)
            + sum(4 for term in query_terms if term in title_terms)
            + sum(1 for term in query_terms if term in body_terms)
        )
        if score:
            scored.append((score, section.index, section))
    if not scored:
        scored = [(0.0, section.index, section) for section in document.sections]
    scored.sort(key=lambda item: (-item[0], item[1]))
    chosen = [
        section
        for section in document.sections
        if section.index in required_indices and section.render()
    ]
    used = sum(len(section.render()) for section in chosen)
    for _, _, section in scored:
        rendered = section.render()
        if not rendered:
            continue
        if section.index in required_indices:
            continue
        remaining = max_chars - used
        if remaining <= 0 and chosen:
            break
        if chosen and len(rendered) > remaining:
            continue
        chosen.append(section)
        used += len(rendered)
    chosen.sort(key=lambda section: section.index)
    return chosen


def _section_source(source: Source, section: PdfSection, document: PdfDocument) -> Source:
    scholarly = source.scholarly
    if scholarly is None:
        return source
    base_url = source.url.split("#", 1)[0]
    separator = "&" if "?" in base_url else "?"
    notice = document.truncation_notice
    return Source(
        title=f"{source.title}（{notice}）" if notice else source.title,
        url=f"{base_url}{separator}dr_section=pdf-{section.index}",
        content=section.render(),
        locator=f"PDF 第 {section.page_start + 1}–{section.page_end + 1} 页"
        + (f"；{notice}" if notice else ""),
        section_title=section.title,
        scholarly=scholarly.model_copy(update={"section": section.canonical}),
    )


class OaPdfFetcher:
    """Fetch OA PDF bytes and turn them into section-scoped ``Source`` values."""

    def __init__(
        self,
        *,
        timeout: float = 30.0,
        limits: OaPdfLimits | None = None,
        max_bytes: int | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        if timeout <= 0:
            raise ValueError("timeout must be positive")
        if max_bytes is not None:
            limits = OaPdfLimits(max_input_bytes=max_bytes)
        self._limits = limits or OaPdfLimits()
        self._client = client or provider_http_client(timeout=timeout)
        self._owns_client = client is None

    async def fetch(self, url: str) -> bytes:
        value = (url or "").strip()
        try:
            parts = urlsplit(value)
            _ = parts.port
            host = (parts.hostname or "").rstrip(".").casefold()
        except ValueError as exc:
            raise OaPdfFetchError("OA PDF URL is invalid") from exc
        if parts.scheme.lower() not in {"http", "https"} or not parts.netloc:
            raise OaPdfFetchError("OA PDF URL must be an absolute HTTP(S) URL")
        if parts.username is not None or parts.password is not None:
            raise OaPdfFetchError("OA PDF URL must not contain credentials")
        if not host or host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
            raise OaPdfFetchError("OA PDF URL host is not public")
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            address = None
        if address is not None and not address.is_global:
            raise OaPdfFetchError("OA PDF URL host is not public")
        try:
            async with self._client.stream("GET", value) as response:
                if not 200 <= response.status_code < 300:
                    raise OaPdfFetchError(f"OA PDF request returned HTTP {response.status_code}")
                content_length = response.headers.get("content-length", "").strip()
                if (
                    content_length.isascii()
                    and content_length.isdigit()
                    and int(content_length) > self._limits.max_input_bytes
                ):
                    raise OaPdfFetchError("OA PDF exceeds input size limit")
                media_type = (
                    response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
                )
                if media_type not in {
                    "application/pdf",
                    "application/octet-stream",
                    "binary/octet-stream",
                }:
                    raise OaPdfFetchError(f"unexpected OA PDF content type: {media_type}")
                chunks: list[bytes] = []
                total = 0
                async for chunk in response.aiter_bytes():
                    total += len(chunk)
                    if total > self._limits.max_input_bytes:
                        raise OaPdfFetchError("OA PDF exceeds input size limit")
                    chunks.append(chunk)
                content = b"".join(chunks)
        except (httpx.HTTPError, OSError) as exc:
            raise OaPdfFetchError(f"OA PDF request failed: {exc}") from exc
        if not content.startswith(b"%PDF"):
            raise OaPdfFetchError("OA PDF response does not contain a PDF")
        return content

    async def sections(
        self,
        source: Source,
        query: str,
        *,
        max_chars: int = 12_000,
        required: Iterable[str] | bool = (),
    ) -> list[Source]:
        scholarly = source.scholarly
        if scholarly is None or not scholarly.oa_pdf_url:
            return [source]
        raw = await self.fetch(scholarly.oa_pdf_url)
        document = await run_blocking(parse_oa_pdf, raw, self._limits)
        required_names: set[str]
        if required is True:
            required_names = set(_CANONICAL_KINDS) | {"other"}
        elif required is False:
            required_names = set()
        elif isinstance(required, str):
            required_names = {_canonical_required(required)}
        else:
            required_names = {_canonical_required(str(item)) for item in required}
        if any(section.canonical == "abstract" for section in document.sections):
            required_names.add("abstract")
        selected = select_pdf_sections(
            document, query, max_chars=max_chars, required=required_names
        )
        if not selected:
            return [source]
        return [_section_source(source, section, document) for section in selected]

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()


__all__ = [
    "OaPdfFetcher",
    "OaPdfFetchError",
    "OaPdfFulltextError",
    "OaPdfLimits",
    "OaPdfParseLimits",
    "OaPdfParseError",
    "PdfLimits",
    "PdfDocument",
    "PdfSection",
    "OaPdfDocument",
    "OaPdfSection",
    "Limits",
    "parse_oa_pdf",
    "select_pdf_sections",
]
