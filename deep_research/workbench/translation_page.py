"""The immutable, one-page text-layer input of the bilingual reader (no OCR)."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, replace
from itertools import groupby

from ..tools.oa_pdf_fulltext import OaPdfParseError, _fitz_module, _page_text
from ..tools.pdf_headings import PdfLine
from ..upload_limits import DOCUMENT_MAX_BYTES

# Never shorten a page and call the result a complete translation.
MAX_PAGE_CHARS = 16_000
MAX_PAGE_LINES = 420


class TranslationError(ValueError):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


@dataclass(frozen=True)
class TextBlock:
    text: str
    verbatim: bool


_REF_HEADING = re.compile(r"(?:\d+\.?\s*)?(?:references|bibliography|参考文献)[:：]?", re.I)
# A bracketed number opening a line is a citation-list marker.
_REF_BRACKET_ENTRY = re.compile(r"^\[\d+[a-z]?\]\s+[A-Z][\w'.-]+[ ,]")
# "1." also opens numbered headings and contribution lists ("2. Related Work",
# "1. We propose ..."): outside a references section it needs an author-list shape.
_NUMBERED = re.compile(r"^(?:\[\d+[a-z]?\]|\d+\.)\s+")
_NAME = r"[A-Z][\w'’-]+"
_INITIALS = r"(?:[A-Z]\.[\s-]?){1,3}"
_FULL_NAME = rf"{_NAME}\s+(?:[A-Z]\.\s+)*{_NAME}"
_AUTHOR_START = re.compile(
    rf"{_INITIALS}\s?{_NAME}"  # J. Smith, J.-H. Kim, A. B. Smith
    rf"|{_NAME},\s+{_INITIALS}"  # Smith, J.
    rf"|{_NAME}\s+[A-Z]{{1,2}}[,.]\s+{_NAME}\s+[A-Z]{{1,2}}\b"  # Wang X, Li Y
    rf"|{_NAME}(?:\s+{_NAME})?\s+et\s+al\."  # Smith et al.
)
_NAME_LIST = re.compile(rf"{_FULL_NAME}(?:,|\s+and\s)")
_NAME_SERIES = re.compile(rf"{_FULL_NAME}(?:,\s+(?:and\s+)?{_FULL_NAME})+(?:,|\.|\s+and\s)")
_CITATION_CUE = re.compile(rf"\b(?:19|20)\d{{2}}[a-z]?\b|\bet\s+al\.|{_NAME}\s+[A-Z]\.\s+{_NAME}")
_WORD = re.compile(r"[A-Za-z]{2,}|[\u3400-\u9fff]{2,}")
_MATH = re.compile(r"[=≈≠≤≥∑∫∏√]|\\(?:frac|sqrt|sum)\b")


def layout_digest(blocks: list[TextBlock]) -> str:
    """Identify the exact ordered original passages, including their boundaries."""
    data = json.dumps([b.text for b in blocks], ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def _prose_rows(lines: list[PdfLine], width: float) -> list[PdfLine]:
    """Reassemble justified Latin prose split into multiple native lines at one baseline.

    Do not infer a sentence merely from nearby table cells, adjacent columns, or
    coincident text boxes. Require a neighbouring prose line in the same native block.
    """
    result: list[PdfLine] = []
    for block_id, items in groupby(lines, key=lambda item: item.horizontal_block):
        block = list(items)
        if block_id is None or len(block) < 3:
            result.extend(block)
            continue
        start = 0
        while start < len(block):
            end = start + 1
            while end < len(block) and abs(block[end].baseline - block[start].baseline) < 0.3:
                end += 1
            row = sorted(block[start:end], key=lambda f: f.box[0])
            first, last = row[0], row[-1]
            if (
                len(row) > 1
                and not first.box[0] < width / 2 < last.box[2]
                and all(
                    not f.column_gaps
                    and abs(f.size - first.size) < 0.6
                    and re.search(r"[A-Za-z]{2,}", f.text)
                    and not _MATH.search(f.text)
                    for f in row
                )
                and all(
                    0 < b.box[0] - a.box[2] <= first.size
                    for a, b in zip(row, row[1:], strict=False)
                )
                and any(
                    abs(n.box[0] - first.box[0]) <= 1.5 * first.size
                    and 0.5 * first.size < abs(n.baseline - first.baseline) <= 1.8 * first.size
                    and not n.column_gaps
                    and len(re.findall(r"[A-Za-z]{2,}", n.text)) >= 4
                    for n in block[max(0, start - 1) : start] + block[end : end + 1]
                )
            ):
                result.append(
                    replace(
                        first,
                        text=" ".join(f.text.strip() for f in row),
                        bold=all(f.bold for f in row),
                        box=(
                            first.box[0],
                            min(f.box[1] for f in row),
                            last.box[2],
                            max(f.box[3] for f in row),
                        ),
                    )
                )
            else:
                result.extend(block[start:end])
            start = end
    return result


def _ordered(lines: list[PdfLine], width: float) -> list[PdfLine]:
    """Separate aligned two-column bands; full-width headings interrupt a band.

    A narrow crossing line, e.g. centred page number, is also a separator. Do not
    alternate left and right rows merely because their baselines coincide.
    """
    mid = width / 2
    pending: list[PdfLine] = []
    ordered: list[PdfLine] = []

    def finish() -> None:
        left = [line for line in pending if line.box[2] <= mid]
        right = [line for line in pending if line.box[0] >= mid]
        # Use horizontal peers as evidence for columns rather than inferring
        # one from an isolated right-aligned author name or page number.
        if (
            left
            and right
            and any(
                abs(a.baseline - b.baseline) <= max(a.size, b.size) for a in left for b in right
            )
        ):
            ordered.extend(left)
            ordered.extend(right)
        else:
            ordered.extend(pending)
        pending.clear()

    for item in sorted(lines, key=lambda line: (round(line.box[1], 1), line.box[0])):
        if item.box[0] < mid < item.box[2]:
            finish()
            ordered.append(item)
        else:
            pending.append(item)
    finish()
    return ordered


def _reference_entry(text: str) -> bool:
    """A citation-list entry recognisable by itself, e.g. on a continued references page."""
    if _REF_BRACKET_ENTRY.match(text):
        return True
    marker = _NUMBERED.match(text)
    if marker is None or text.startswith("["):
        return False
    rest = text[marker.end() :]
    return bool(
        _AUTHOR_START.match(rest)
        or (_NAME_LIST.match(rest) and (_CITATION_CUE.search(rest) or _NAME_SERIES.match(rest)))
    )


def _blocks(lines: list[PdfLine], width: float) -> list[TextBlock]:
    result: list[TextBlock] = []
    prior: PdfLine | None = None
    references = False
    for line in _ordered(lines, width):
        text = line.text.strip()
        if not text:
            continue
        if _REF_HEADING.fullmatch(text):
            references = True
        # Keep formula-only lines, numeric tables and recognisable reference
        # entries intact. Prose around inline expressions is handled separately.
        fixed = (
            references
            or _reference_entry(text)
            or not _WORD.search(text)
            or bool(_MATH.search(text) and len(re.findall(r"[A-Za-z]{3,}", text)) < 3)
        )
        adjacent = (
            not fixed
            and prior is not None
            and result
            and not result[-1].verbatim
            and 0 < line.baseline - prior.baseline <= 1.65 * max(line.size, prior.size)
            and abs(line.size - prior.size) <= 0.6
            and line.bold == prior.bold
            and abs(line.box[0] - prior.box[0]) <= max(18, line.size * 1.5)
            # A numbered marker opens a new item or heading, never a continuation.
            and not _NUMBERED.match(text)
        )
        if adjacent:
            result[-1] = TextBlock(f"{result[-1].text}\n{text}", False)
        else:
            result.append(TextBlock(text, fixed))
        prior = line
    return result


def check_source(data: bytes, expected_digest: str) -> None:
    if len(data) > DOCUMENT_MAX_BYTES:
        raise TranslationError(422, "translation_pdf_limit", "原版 PDF 超过可处理的文件大小。")
    if hashlib.sha256(data).hexdigest() != expected_digest:
        raise TranslationError(
            409, "translation_source_changed", "原版 PDF 版本不一致，请重新载入原文。"
        )


def page_blocks(data: bytes, page: int, *, unanchored_selection: bool = False) -> list[TextBlock]:
    try:
        fitz = _fitz_module()
    except OaPdfParseError as exc:
        raise TranslationError(
            503, "translation_pdf_backend", "服务端未安装 PDF 文字解析组件。"
        ) from exc
    try:
        with fitz.open(stream=data, filetype="pdf") as document:
            if document.needs_pass:
                raise TranslationError(422, "translation_pdf_locked", "加密原文不能读取文字层。")
            if not 1 <= page <= len(document):
                raise TranslationError(422, "translation_page_range", "页码不在这份 PDF 的范围内。")
            target = document[page - 1]
            layout: list[PdfLine] = []
            text = _page_text(target, fitz, MAX_PAGE_CHARS, layout=layout)
            if len(layout) > MAX_PAGE_LINES:
                raise OaPdfParseError("PDF page exceeds text limit")
            if not _WORD.search(text) and not _MATH.search(text):
                raise TranslationError(
                    422, "translation_no_text", "这页没有足够的可识别文字，当前不支持扫描页 OCR。"
                )
            if "\ufffd" in text or re.search(r"[\x00-\x08\x0e-\x1f]", text):
                raise TranslationError(
                    422, "translation_broken_text", "文字层含无法解码的字符，无法可靠翻译本页。"
                )
            # A page-sized scan with just a selectable running head or footer is
            # not a translatable page. get_image_info does not export pixel data.
            if len(text.strip()) < 120:
                area = abs(target.cropbox)
                if area and any(
                    abs(
                        fitz.Rect(img["bbox"])
                        & fitz.Rect(0, 0, target.cropbox.width, target.cropbox.height)
                    )
                    > area * 0.65
                    for img in target.get_image_info()
                ):
                    raise TranslationError(
                        422, "translation_no_text", "本页主要是扫描图像，文字层不足以翻译正文。"
                    )
            width = float(target.cropbox.width)
            rows = _prose_rows(layout, width)
            if unanchored_selection and len(rows) != len(layout):
                # A pre-upgrade tab carries no proof of which segmentation it saw.
                raise TranslationError(
                    409, "reader_layout_changed", "原页分段已更新，请刷新阅读器后重新选择译段。"
                )
            return _blocks(rows, width)
    except TranslationError:
        raise
    except OaPdfParseError as exc:
        raise TranslationError(
            422, "translation_page_limit", "本页文字过密，不能完整翻译；未截取或提交部分文字。"
        ) from exc
    except (RuntimeError, ValueError, TypeError, IndexError) as exc:
        raise TranslationError(
            422, "translation_pdf_invalid", "无法读取这份 PDF 的页面文字层。"
        ) from exc
