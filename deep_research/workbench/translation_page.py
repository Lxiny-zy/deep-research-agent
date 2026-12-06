"""PDF text-layer and spatial layout extraction for reader QA and bilingual translation (no OCR)."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, replace
from itertools import groupby
from typing import Any, Literal

from ..tools.oa_pdf_fulltext import OaPdfParseError, _fitz_module, _page_text
from ..tools.pdf_headings import PdfLine, _cell, _table_label, body_font_size, heading_allowed
from ..upload_limits import DOCUMENT_MAX_BYTES

# Never shorten a page and call the result a complete translation.
MAX_PAGE_CHARS = 16_000
MAX_PAGE_LINES = 420
_MAX_RAW_PAGE_LINES = MAX_PAGE_LINES * 8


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


def _page_viewport(target: Any) -> tuple[float, float, float, float]:
    """Return ``(origin_x, origin_y, width, height)`` aligned with the visible CropBox.

    PyMuPDF shifts ``get_text('dict')``, ``get_drawings()``, and ``get_image_info()``
    into ``target.rect`` when ``target.rect`` already matches the rotated ``cropbox``
    dimensions (origin ``0, 0``). When ``target.rect`` is unshifted (e.g. raw MediaBox
    coordinates or custom page stubs), subtract ``(cropbox.x0, cropbox.y0)`` explicitly.
    """
    cropbox = getattr(target, "cropbox", None)
    rect = getattr(target, "rect", None)
    rotation = int(getattr(target, "rotation", 0) or 0) % 360
    if cropbox is not None:
        cw = float(getattr(cropbox, "width", 0.0) or 0.0)
        ch = float(getattr(cropbox, "height", 0.0) or 0.0)
        if cw > 0.0 and ch > 0.0:
            exp_w, exp_h = (ch, cw) if rotation in {90, 270} else (cw, ch)
            if rect is not None:
                rw = float(getattr(rect, "width", 0.0) or 0.0)
                rh = float(getattr(rect, "height", 0.0) or 0.0)
                if abs(rw - exp_w) < 0.5 and abs(rh - exp_h) < 0.5:
                    return (
                        float(getattr(rect, "x0", 0.0) or 0.0),
                        float(getattr(rect, "y0", 0.0) or 0.0),
                        rw,
                        rh,
                    )
            return (
                float(getattr(cropbox, "x0", 0.0) or 0.0),
                float(getattr(cropbox, "y0", 0.0) or 0.0),
                exp_w,
                exp_h,
            )
    if rect is not None:
        return (
            float(getattr(rect, "x0", 0.0) or 0.0),
            float(getattr(rect, "y0", 0.0) or 0.0),
            float(getattr(rect, "width", 0.0) or 0.0),
            float(getattr(rect, "height", 0.0) or 0.0),
        )
    return (0.0, 0.0, 0.0, 0.0)


def _analysis_frame(target: Any) -> tuple[float, float, float, float]:
    """Return unrotated ``(origin_x, origin_y, width, height)`` matching ``get_text`` space."""
    cropbox = getattr(target, "cropbox", None)
    rect = getattr(target, "rect", None)
    rotation = int(getattr(target, "rotation", 0) or 0) % 360
    if cropbox is not None:
        cw = float(getattr(cropbox, "width", 0.0) or 0.0)
        ch = float(getattr(cropbox, "height", 0.0) or 0.0)
        if cw > 0.0 and ch > 0.0:
            exp_w, exp_h = (ch, cw) if rotation in {90, 270} else (cw, ch)
            if rect is not None:
                rw = float(getattr(rect, "width", 0.0) or 0.0)
                rh = float(getattr(rect, "height", 0.0) or 0.0)
                if abs(rw - exp_w) < 0.5 and abs(rh - exp_h) < 0.5:
                    return (
                        float(getattr(rect, "x0", 0.0) or 0.0),
                        float(getattr(rect, "y0", 0.0) or 0.0),
                        cw,
                        ch,
                    )
            return (
                float(getattr(cropbox, "x0", 0.0) or 0.0),
                float(getattr(cropbox, "y0", 0.0) or 0.0),
                cw,
                ch,
            )
    if rect is not None:
        rw = float(getattr(rect, "width", 0.0) or 0.0)
        rh = float(getattr(rect, "height", 0.0) or 0.0)
        uw, uh = (rh, rw) if rotation in {90, 270} else (rw, rh)
        return (
            float(getattr(rect, "x0", 0.0) or 0.0),
            float(getattr(rect, "y0", 0.0) or 0.0),
            uw,
            uh,
        )
    return (0.0, 0.0, 0.0, 0.0)


def _shift_lines(lines: list[PdfLine], origin_x: float, origin_y: float) -> list[PdfLine]:
    if abs(origin_x) < 1e-6 and abs(origin_y) < 1e-6:
        return lines
    return [
        replace(
            line,
            baseline=line.baseline - origin_y,
            box=(
                line.box[0] - origin_x,
                line.box[1] - origin_y,
                line.box[2] - origin_x,
                line.box[3] - origin_y,
            ),
        )
        for line in lines
    ]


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
            if len(layout) > _MAX_RAW_PAGE_LINES:
                raise OaPdfParseError("PDF page exceeds text limit")
            if not _WORD.search(text) and not _MATH.search(text):
                raise TranslationError(
                    422, "translation_no_text", "这页没有足够的可识别文字，当前不支持扫描页 OCR。"
                )
            if "\ufffd" in text or re.search(r"[\x00-\x08\x0e-\x1f]", text):
                raise TranslationError(
                    422, "translation_broken_text", "文字层含无法解码的字符，无法可靠翻译本页。"
                )
            origin_x, origin_y, width, height = _page_viewport(target)
            # A page-sized scan with just a selectable running head or footer is
            # not a translatable page. get_image_info does not export pixel data.
            if len(text.strip()) < 120:
                area = width * height
                crop_rect = fitz.Rect(origin_x, origin_y, origin_x + width, origin_y + height)
                if area > 0 and any(
                    abs(fitz.Rect(img["bbox"]) & crop_rect) > area * 0.65
                    for img in target.get_image_info()
                    if img.get("bbox")
                ):
                    raise TranslationError(
                        422, "translation_no_text", "本页主要是扫描图像，文字层不足以翻译正文。"
                    )
            shifted = _shift_lines(layout, origin_x, origin_y)
            rows = _prose_rows(shifted, width)
            if len(rows) > MAX_PAGE_LINES:
                raise OaPdfParseError("PDF page exceeds text limit")
            if unanchored_selection and len(rows) != len(shifted):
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


LayoutKind = Literal["heading", "prose", "formula", "figure", "table", "caption", "reference"]
LayoutColumn = Literal["full", "left", "right"]


@dataclass(frozen=True)
class LayoutBlock:
    """A spatial block on a PDF page.

    ``box`` is normalized to ``[0, 1]`` in the displayed (post-crop, post-rotation)
    page viewport, whereas ``column`` preserves reading-flow column semantics
    (``"full"``, ``"left"``, ``"right"``) from the unrotated analysis frame.
    """

    index: int
    kind: LayoutKind
    column: LayoutColumn
    box: tuple[float, float, float, float]
    text: str
    verbatim: bool


@dataclass(frozen=True)
class PageLayout:
    page: int
    total_pages: int
    width: float
    height: float
    layout_digest: str
    blocks: list[LayoutBlock]


@dataclass
class _DraftBlock:
    kind: LayoutKind
    raw_box: tuple[float, float, float, float]
    text: str
    verbatim: bool
    lines: list[PdfLine]


_CAPTION_START = re.compile(
    r"^(?:fig(?:ure)?\.?|table|tab\.?|algorithm|alg\.?|scheme|listing|图|表|算法)\s*"
    r"(?:[S]?\d+(?:[.\-]\d+)?|[IVXLC]+)\s*(?:[:：.—–-]|\s|$)",
    re.I,
)
_CAPTION_PROSE = re.compile(
    r"^(?i:fig(?:ure)?\.?|table|tab\.?|algorithm|alg\.?|scheme|listing|图|表|算法)\s*"
    r"(?:[S]?\d+(?:[.\-]\d+)?[a-z]?|[IVXLC]+)\s+"
    r"(?:(?:shows?|illustrates?|presents?|compares?|lists?|reports?|summari[sz]es?|"
    r"demonstrates?|depicts?|gives?|provides?|indicates?|displays?|contains?|plots?|"
    r"reveals?|highlights?|describes?|details?|outlines?|captures?|visuali[sz]es?|"
    r"evaluates?|confirms?|verifies?|validates?|exhibits?|includes?|tabulates?|"
    r"contrasts?|analy[sz]es?|explains?|suggests?|has|have|had|can|could|will|would|"
    r"may|might|also|further|and|or|in|of|on|from|with|for|is|are|was|were)\b|"
    r"(?:展示|显示|给出|比较|对比|列出|总结|表明|说明|描绘|呈现|包含|汇总|记录))"
)


def _is_caption(text: str) -> bool:
    return bool(_CAPTION_START.match(text)) and not _CAPTION_PROSE.match(text)


_EQUATION_TAG = re.compile(r"^(?:\(\d+[a-z]?\)|\[\d+[a-z]?\])$", re.I)
_TRAILING_EQ_TAG = re.compile(r"(?:\s+\(\d+[a-z]?\)|\(\d+[a-z]?\))$", re.I)
_MATH_EXT = re.compile(
    r"[=≈≠≤≥∑∫∏√∂∇∞±×÷∈∉⊂⊃∪∩→←⇒⇔∀∃α-ωΑ-ΩΦΨΩΔλθσμ]|\\(?:frac|sqrt|sum|int|min|max|arg)\b"
)
_CANONICAL_HEADING = re.compile(
    r"^(?:(?:\d+(?:\.\d+)*\.?|[IVXLC]+\.)\s+)?(?:"
    r"abstract|introduction|background|related\s+work|preliminaries|method|methodology|"
    r"approach|architecture|model|formulation|experiments?|experimental\s+setup|"
    r"evaluation|results?|ablation(?:\s+study)?|discussion|limitations?|conclusion|conclusions|"
    r"acknowledg(?:e)?ments?|references|bibliography|appendix|supplementary(?:\s+material)?|"
    r"摘要|引言|相关工作|方法|实验|结果|讨论|结论|致谢|参考文献|附录"
    r")[:：]?$",
    re.I,
)
_NUMBERED_HEADING = re.compile(r"^(?:\d+(?:\.\d+)*\.?|[IVXLC]+\.)\s+[A-Z\u4e00-\u9fff]")
# Strictly case-sensitive lowercase start so capitalized headings ("Where", "Given") never match.
_ORPHAN_CONNECTOR = re.compile(
    r"^(?:where|with|and|or|for|if|then|here|while|whereas|namely|otherwise|"
    r"denoting|satisfying|given|under|using|"
    r"in\s+which|such\s+that|subject\s+to|s\.t\.|i\.e\.|e\.g\.)[,:]?$"
)
_SHORT_LOWER_WORD = re.compile(r"^[a-z]{1,10}[,:]?$")


def _join_prose_text(existing: str, addition: str) -> str:
    if not existing:
        return addition
    if existing.endswith("-") and len(existing) >= 2 and existing[-2].isalpha():
        if addition and addition[0].islower():
            return existing[:-1] + addition
    # Keep CJK lines seamless without inserting artificial spaces.
    if re.search(r"[\u3400-\u9fff]$", existing) and re.match(r"^[\u3400-\u9fff]", addition):
        return existing + addition
    return f"{existing} {addition}"


def _union_box(
    a: tuple[float, float, float, float], b: tuple[float, float, float, float]
) -> tuple[float, float, float, float]:
    return (min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]))


def _boxes_close(
    a: tuple[float, float, float, float],
    b: tuple[float, float, float, float],
    margin: float,
) -> bool:
    return (
        a[0] - margin <= b[2]
        and b[0] - margin <= a[2]
        and a[1] - margin <= b[3]
        and b[1] - margin <= a[3]
    )


def _norm_box(
    box: tuple[float, float, float, float],
    width: float,
    height: float,
    *,
    pad_x: float = 0.0,
    pad_y: float = 0.0,
    origin_x: float = 0.0,
    origin_y: float = 0.0,
) -> tuple[float, float, float, float]:
    if width <= 0 or height <= 0:
        return (0.0, 0.0, 1.0, 1.0)
    x0 = max(0.0, min(1.0, (box[0] - origin_x - pad_x) / width))
    y0 = max(0.0, min(1.0, (box[1] - origin_y - pad_y) / height))
    x1 = max(x0, min(1.0, (box[2] - origin_x + pad_x) / width))
    y1 = max(y0, min(1.0, (box[3] - origin_y + pad_y) / height))
    return (round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4))


def _column_for(box: tuple[float, float, float, float], width: float) -> LayoutColumn:
    mid = width / 2
    if box[0] < mid - 12 and box[2] > mid + 12:
        return "full"
    return "left" if (box[0] + box[2]) / 2 < mid else "right"


def _two_column_band(line: PdfLine, lines: list[PdfLine], width: float) -> bool:
    """Return whether ``line`` sits in a vertical band with parallel left and right columns."""
    mid = width / 2
    near = [o for o in lines if abs(o.baseline - line.baseline) <= max(line.size, o.size, 8.0)]
    left = [o for o in near if o.box[2] <= mid]
    right = [o for o in near if o.box[0] >= mid]
    return bool(left and right)


def _same_flow(
    prev_box: tuple[float, float, float, float],
    line: PdfLine,
    width: float,
    lines: list[PdfLine],
    *,
    prev_line: PdfLine | None = None,
) -> bool:
    a, b = _column_for(prev_box, width), _column_for(line.box, width)
    if a == b:
        return True
    if "full" not in {a, b}:
        return False
    if _two_column_band(line, lines, width):
        return False
    if prev_line is not None and _two_column_band(prev_line, lines, width):
        return False
    return True


def _cluster_boxes(
    boxes: list[tuple[float, float, float, float]], margin: float
) -> list[tuple[float, float, float, float]]:
    merged = list(boxes)
    changed = True
    while changed:
        changed = False
        next_list: list[tuple[float, float, float, float]] = []
        while merged:
            current = merged.pop(0)
            idx = 0
            while idx < len(merged):
                if _boxes_close(current, merged[idx], margin):
                    current = _union_box(current, merged.pop(idx))
                    changed = True
                else:
                    idx += 1
            next_list.append(current)
        merged = next_list
    return merged


def _extract_visual_regions(
    target: Any,
    fitz: Any,
    rows: list[PdfLine],
    table_indices: set[int],
    width: float,
    height: float,
    *,
    origin_x: float = 0.0,
    origin_y: float = 0.0,
) -> tuple[list[tuple[float, float, float, float]], list[tuple[float, float, float, float]]]:
    """Detect figure crop boxes (embedded rasters + vector plots) and horizontal table rules."""
    page_rect = fitz.Rect(origin_x, origin_y, origin_x + width, origin_y + height)
    page_area = max(1.0, width * height)

    raster_boxes: list[tuple[float, float, float, float]] = []
    for img in target.get_image_info() or []:
        bbox = img.get("bbox")
        if not bbox:
            continue
        clipped = fitz.Rect(bbox) & page_rect
        if clipped.is_empty:
            continue
        w, h = float(clipped.width), float(clipped.height)
        if w >= 36.0 and h >= 28.0 and (w * h) < page_area * 0.72:
            raster_boxes.append(
                (
                    float(clipped.x0) - origin_x,
                    float(clipped.y0) - origin_y,
                    float(clipped.x1) - origin_x,
                    float(clipped.y1) - origin_y,
                )
            )

    horizontal_rules: list[tuple[float, float, float, float]] = []
    vector_primitives: list[tuple[tuple[float, float, float, float], bool]] = []
    get_drawings = getattr(target, "get_drawings", None)
    if callable(get_drawings):
        try:
            drawings = get_drawings() or []
        except Exception:  # noqa: BLE001
            drawings = []
        for drawing in drawings:
            raw_rect = drawing.get("rect")
            if raw_rect is None:
                continue
            clipped = fitz.Rect(raw_rect) & page_rect
            if clipped.is_empty:
                continue
            w, h = float(clipped.width), float(clipped.height)
            # Ignore page borders / full-bleed background tints.
            if w > width * 0.92 and h > height * 0.85:
                continue
            box = (
                float(clipped.x0) - origin_x,
                float(clipped.y0) - origin_y,
                float(clipped.x1) - origin_x,
                float(clipped.y1) - origin_y,
            )
            if h <= 4.0 and w >= 36.0:
                horizontal_rules.append(box)
                vector_primitives.append((box, False))
            elif (w >= 4.0 or h >= 4.0) and (w * h) < page_area * 0.65:
                vector_primitives.append((box, True))

    # Cluster vector primitives and keep only clusters with genuine graphic structure
    # (not bare horizontal table rules and not boxes wrapping long body prose).
    vector_clusters: list[tuple[float, float, float, float]] = []
    if vector_primitives:
        # Group indices via union-find / iterative merge so we keep primitive counts.
        groups: list[tuple[tuple[float, float, float, float], int, int]] = [
            (box, 1, 1 if non_rule else 0) for box, non_rule in vector_primitives
        ]
        changed = True
        while changed:
            changed = False
            next_groups: list[tuple[tuple[float, float, float, float], int, int]] = []
            while groups:
                box, count, non_rule_count = groups.pop(0)
                idx = 0
                while idx < len(groups):
                    other_box, other_count, other_non_rule = groups[idx]
                    if _boxes_close(box, other_box, 10.0):
                        box = _union_box(box, other_box)
                        count += other_count
                        non_rule_count += other_non_rule
                        groups.pop(idx)
                        changed = True
                    else:
                        idx += 1
                next_groups.append((box, count, non_rule_count))
            groups = next_groups

        for box, count, non_rule_count in groups:
            w = box[2] - box[0]
            h = box[3] - box[1]
            if w < 54.0 or h < 40.0 or (w * h) >= page_area * 0.65:
                continue
            if non_rule_count == 0 or (count < 2 and h < 60.0):
                continue
            # Reject clusters that wrap tables or multi-line body prose blocks.
            inside_prose = 0
            inside_table = 0
            for idx, line in enumerate(rows):
                cx = (line.box[0] + line.box[2]) / 2
                cy = (line.box[1] + line.box[3]) / 2
                if box[0] - 2 <= cx <= box[2] + 2 and box[1] - 2 <= cy <= box[3] + 2:
                    if idx in table_indices:
                        inside_table += 1
                    elif len(line.text.strip()) >= 52 and not _is_caption(line.text.strip()):
                        inside_prose += 1
            if inside_table >= 2 or inside_prose >= 2:
                continue
            vector_clusters.append(box)

    figure_boxes = _cluster_boxes(raster_boxes + vector_clusters, 8.0)
    return figure_boxes, horizontal_rules


def _is_formula_line(text: str, line: PdfLine, body_size: float) -> bool:
    if _is_caption(text) or _CANONICAL_HEADING.match(text):
        return False
    words = re.findall(r"[A-Za-z]{3,}", text)
    cjk_words = re.findall(r"[\u3400-\u9fff]{2,}", text)
    if _MATH.search(text) and len(words) < 4 and len(cjk_words) == 0:
        return True
    if _MATH_EXT.search(text) and len(words) <= 2 and len(cjk_words) == 0 and len(text) <= 110:
        return True
    if (
        _TRAILING_EQ_TAG.search(text)
        and len(text) <= 95
        and len(words) <= 4
        and len(cjk_words) == 0
        and not text.endswith(".")
    ):
        return True
    # Pure symbol / variable expressions (e.g. "x ∈ R^{n×m}")
    if not _WORD.search(text) and _MATH_EXT.search(text):
        return True
    if body_size > 0 and line.size <= body_size + 1.0 and _EQUATION_TAG.fullmatch(text):
        return True
    return False


def _is_heading_line(text: str, line: PdfLine, rows: list[PdfLine], body_size: float) -> bool:
    if len(text) > 180 or _is_caption(text) or _reference_entry(text):
        return False
    if _CANONICAL_HEADING.match(text) and heading_allowed(line, rows, body_size, custom=False):
        return True
    if body_size > 0 and line.size >= body_size + 1.0 and not _table_label(line, rows):
        return True
    if (
        line.bold
        and len(text) <= 140
        and not text.endswith((".", "。", ";", "；", ","))
        and not _table_label(line, rows)
        and (body_size <= 0 or line.size >= body_size * 0.92)
    ):
        return True
    if (
        _NUMBERED_HEADING.match(text)
        and len(text) <= 140
        and heading_allowed(line, rows, body_size, custom=True)
    ):
        return True
    return False


def _cell_like(line: PdfLine, body_size: float, *, has_row_peer: bool = False) -> bool:
    text = line.text.strip()
    if (
        not _cell(line)
        or _is_caption(text)
        or _CAPTION_PROSE.match(text)
        or _REF_HEADING.fullmatch(text)
        or _NUMBERED_HEADING.match(text)
        or _CANONICAL_HEADING.match(text)
    ):
        return False
    if body_size > 0 and line.size >= body_size + 1.0:
        return False
    if line.bold and body_size > 0 and line.size >= body_size and not has_row_peer:
        return False
    if line.column_gaps:
        return True
    words = re.findall(r"[A-Za-z]{3,}", text)
    if len(words) <= 3:
        return True
    return bool(re.search(r"\d", text)) and len(words) <= 4


def _detect_table_indices(rows: list[PdfLine], body_size: float = 0.0) -> set[int]:
    raw_table: set[int] = set()
    for idx, line in enumerate(rows):
        text = line.text.strip()
        if not text or _is_caption(text) or _REF_HEADING.fullmatch(text):
            continue
        if _table_label(line, rows):
            raw_table.add(idx)

    # Pull short aligned cell-like rows directly adjacent above/below or sandwiched inside
    # detected seed tables (catches bottom rows where _table_label sees fewer than 2 rows below),
    # bounded by actual table row pitch so adjacent headings and prose are never swallowed.
    if len(raw_table) >= 2:
        seeds = set(raw_table)
        seed_ys: list[float] = []
        for b_y in sorted(rows[i].baseline for i in seeds):
            if not seed_ys or b_y - seed_ys[-1] > 2.0:
                seed_ys.append(b_y)
        diffs = sorted(
            b - a for a, b in zip(seed_ys, seed_ys[1:], strict=False) if 2.0 < b - a <= 40.0
        )
        global_pitch = diffs[len(diffs) // 2] if diffs else 0.0

        changed = True
        while changed:
            changed = False
            for idx, line in enumerate(rows):
                if idx in raw_table:
                    continue
                local_ys: list[float] = []
                for s_idx in sorted(seeds, key=lambda i: rows[i].baseline):
                    s_line = rows[s_idx]
                    if abs(s_line.baseline - line.baseline) <= 120.0 and (
                        abs(line.box[0] - s_line.box[0]) <= 60.0
                        or min(line.box[2], s_line.box[2]) > max(line.box[0], s_line.box[0]) - 60.0
                    ):
                        if not local_ys or s_line.baseline - local_ys[-1] > 2.0:
                            local_ys.append(s_line.baseline)
                local_diffs = sorted(
                    b - a
                    for a, b in zip(local_ys, local_ys[1:], strict=False)
                    if 2.0 < b - a <= 40.0
                )
                pitch = (
                    local_diffs[len(local_diffs) // 2]
                    if local_diffs
                    else (global_pitch if global_pitch > 0 else line.size * 1.4)
                )
                max_v = max(pitch * 1.6, line.size * 1.8)
                has_peer = any(
                    t != idx
                    and abs(rows[t].baseline - line.baseline) <= max(1.0, line.size * 0.15)
                    and abs(min(rows[t].box[2], line.box[2]) - max(rows[t].box[0], line.box[0]))
                    <= 240.0
                    for t in raw_table
                )
                if not _cell_like(line, body_size, has_row_peer=has_peer):
                    continue
                if any(
                    abs(line.baseline - rows[t].baseline) <= max_v
                    and (
                        abs(line.box[0] - rows[t].box[0]) <= 20.0
                        or min(line.box[2], rows[t].box[2])
                        > max(line.box[0], rows[t].box[0]) - 18.0
                    )
                    for t in raw_table
                ):
                    raw_table.add(idx)
                    changed = True
    return raw_table


def _detect_ruled_table_bands(
    horizontal_rules: list[tuple[float, float, float, float]],
    rows: list[PdfLine],
    absorbed_indices: set[int],
    height: float,
) -> list[tuple[tuple[float, float, float, float], list[int]]]:
    """Detect academic booktabs tables bounded by aligned horizontal rules."""
    candidates = [r for r in horizontal_rules if (r[2] - r[0]) >= 90.0]
    if len(candidates) < 2:
        return []
    candidates.sort(key=lambda r: (r[1], r[0]))
    used: set[int] = set()
    bands: list[tuple[tuple[float, float, float, float], list[int]]] = []
    for i, top in enumerate(candidates):
        if i in used:
            continue
        cluster = [i]
        for j in range(i + 1, len(candidates)):
            if j in used:
                continue
            other = candidates[j]
            if abs(other[0] - top[0]) <= 22.0 and abs(other[2] - top[2]) <= 22.0:
                prev_y = candidates[cluster[-1]][3]
                if 8.0 <= other[1] - prev_y <= max(180.0, height * 0.35):
                    cluster.append(j)
        if len(cluster) < 2:
            continue
        x0 = min(candidates[k][0] for k in cluster)
        y0 = min(candidates[k][1] for k in cluster)
        x1 = max(candidates[k][2] for k in cluster)
        y1 = max(candidates[k][3] for k in cluster)
        if not (24.0 <= (y1 - y0) <= height * 0.65):
            continue
        inside: list[int] = []
        has_long_prose = False
        for idx, line in enumerate(rows):
            if idx in absorbed_indices:
                continue
            ltext = line.text.strip()
            if not ltext or _is_caption(ltext):
                continue
            cx = (line.box[0] + line.box[2]) / 2
            cy = (line.box[1] + line.box[3]) / 2
            if x0 - 8.0 <= cx <= x1 + 8.0 and y0 - 4.0 <= cy <= y1 + 4.0:
                if len(ltext) >= 85 and len(re.findall(r"[A-Za-z]{3,}", ltext)) >= 8:
                    has_long_prose = True
                    break
                inside.append(idx)
        if has_long_prose or len(inside) < 4:
            continue
        # Confirm multi-column tabular layout inside the rules.
        baseline_buckets: dict[int, int] = {}
        for idx in inside:
            bucket = round(rows[idx].baseline / 4.0)
            baseline_buckets[bucket] = baseline_buckets.get(bucket, 0) + 1
        multi_cell_rows = sum(1 for count in baseline_buckets.values() if count >= 2)
        if multi_cell_rows < 2 and not any(rows[idx].column_gaps for idx in inside):
            continue
        used.update(cluster)
        box = (x0, y0, x1, y1)
        for idx in inside:
            box = _union_box(box, rows[idx].box)
        bands.append((box, inside))
    return bands


def _attach_equation_tags(rows: list[PdfLine], body_size: float) -> list[PdfLine]:
    """Attach right-aligned equation numbers like '(1)' to their display formula line."""
    consumed: set[int] = set()
    attached: dict[int, list[PdfLine]] = {}
    for idx, line in enumerate(rows):
        if idx in consumed:
            continue
        text = line.text.strip()
        if _is_formula_line(text, line, body_size) and not _EQUATION_TAG.fullmatch(text):
            for peer_idx, peer in enumerate(rows):
                if peer_idx == idx or peer_idx in consumed:
                    continue
                peer_text = peer.text.strip()
                if (
                    _EQUATION_TAG.fullmatch(peer_text)
                    and abs(peer.baseline - line.baseline) <= max(4.0, line.size * 0.45)
                    and peer.box[0] >= line.box[2] - 4
                ):
                    consumed.add(peer_idx)
                    attached.setdefault(idx, []).append(peer)

    result: list[PdfLine] = []
    for idx, line in enumerate(rows):
        if idx in consumed:
            continue
        merged = line
        for peer in attached.get(idx, ()):
            merged = replace(
                merged,
                text=f"{merged.text.strip()} {peer.text.strip()}",
                box=_union_box(merged.box, peer.box),
            )
        result.append(merged)
    return result


def _order_draft_blocks(
    drafts: list[_DraftBlock], width: float
) -> list[tuple[_DraftBlock, LayoutColumn]]:
    """Order blocks in natural reading sequence (full-width bands split left/right columns)."""
    tagged = [(block, _column_for(block.raw_box, width)) for block in drafts]
    left_blocks = [b for b, col in tagged if col == "left"]
    right_blocks = [b for b, col in tagged if col == "right"]
    two_column = bool(
        left_blocks
        and right_blocks
        and any(
            min(a.raw_box[3], b.raw_box[3]) > max(a.raw_box[1], b.raw_box[1]) - 12
            for a in left_blocks
            for b in right_blocks
        )
    )
    if not two_column:
        return [
            (block, "full")
            for block, _ in sorted(
                tagged, key=lambda item: (round(item[0].raw_box[1], 1), item[0].raw_box[0])
            )
        ]

    ordered: list[tuple[_DraftBlock, LayoutColumn]] = []
    pending: list[tuple[_DraftBlock, LayoutColumn]] = []

    def flush() -> None:
        if not pending:
            return
        left = [item for item in pending if item[1] == "left"]
        right = [item for item in pending if item[1] == "right"]
        left.sort(key=lambda item: (round(item[0].raw_box[1], 1), item[0].raw_box[0]))
        right.sort(key=lambda item: (round(item[0].raw_box[1], 1), item[0].raw_box[0]))
        ordered.extend(left)
        ordered.extend(right)
        pending.clear()

    for item in sorted(tagged, key=lambda pair: (round(pair[0].raw_box[1], 1), pair[0].raw_box[0])):
        if item[1] == "full":
            flush()
            ordered.append(item)
        else:
            pending.append(item)
    flush()
    return ordered


def _merge_orphan_formula_connectors(
    drafts: list[_DraftBlock], width: float, lines: list[PdfLine]
) -> list[_DraftBlock]:
    """Fold isolated post-formula lowercase connectors ('where', 'with', 'and') into next prose."""
    if len(drafts) < 2:
        return drafts
    merged: list[_DraftBlock] = []
    idx = 0
    while idx < len(drafts):
        cur = drafts[idx]
        stripped = cur.text.strip()
        prev_is_formula = bool(merged and merged[-1].kind == "formula")
        is_connector = (
            cur.kind == "prose"
            and not cur.verbatim
            and len(cur.lines) == 1
            and (
                bool(_ORPHAN_CONNECTOR.fullmatch(stripped))
                or (prev_is_formula and bool(_SHORT_LOWER_WORD.fullmatch(stripped)))
            )
        )
        if is_connector and idx + 1 < len(drafts):
            nxt = drafts[idx + 1]
            max_sz = max(
                (cur.lines[0].size if cur.lines else 10.0),
                (nxt.lines[0].size if nxt.lines else 10.0),
                8.0,
            )
            v_dist = nxt.raw_box[1] - cur.raw_box[3]
            if (
                nxt.kind == "prose"
                and not nxt.verbatim
                and bool(nxt.lines)
                and _same_flow(
                    cur.raw_box,
                    nxt.lines[0],
                    width,
                    lines,
                    prev_line=cur.lines[0] if cur.lines else None,
                )
                and -4.0 <= v_dist <= max(42.0, max_sz * 3.5)
            ):
                drafts[idx + 1] = _DraftBlock(
                    kind="prose",
                    raw_box=_union_box(cur.raw_box, nxt.raw_box),
                    text=_join_prose_text(stripped, nxt.text),
                    verbatim=False,
                    lines=[*cur.lines, *nxt.lines],
                )
                idx += 1
                continue
        merged.append(cur)
        idx += 1
    return merged


def page_layout_blocks(data: bytes, page: int) -> PageLayout:
    """Extract normalized spatial blocks for visual-fidelity bilingual translation."""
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
            total_pages = len(document)
            if not 1 <= page <= total_pages:
                raise TranslationError(422, "translation_page_range", "页码不在这份 PDF 的范围内。")
            target = document[page - 1]
            layout: list[PdfLine] = []
            text = _page_text(target, fitz, MAX_PAGE_CHARS, layout=layout)
            if len(layout) > _MAX_RAW_PAGE_LINES:
                raise OaPdfParseError("PDF page exceeds text limit")
            if "\ufffd" in text or re.search(r"[\x00-\x08\x0e-\x1f]", text):
                raise TranslationError(
                    422, "translation_broken_text", "文字层含无法解码的字符，无法可靠翻译本页。"
                )
            origin_x, origin_y, width, height = _analysis_frame(target)
            _, _, disp_w, disp_h = _page_viewport(target)
            rotation = int(getattr(target, "rotation", 0) or 0) % 360
            rot_m = getattr(target, "rotation_matrix", None) if rotation else None
            area = max(1.0, width * height)
            crop_rect = fitz.Rect(origin_x, origin_y, origin_x + width, origin_y + height)
            if len(text.strip()) < 120:
                if any(
                    abs(fitz.Rect(img["bbox"]) & crop_rect) > area * 0.65
                    for img in (target.get_image_info() or [])
                    if img.get("bbox")
                ):
                    raise TranslationError(
                        422, "translation_no_text", "本页主要是扫描图像，文字层不足以翻译正文。"
                    )

            shifted = _shift_lines(layout, origin_x, origin_y)
            rows = _prose_rows(shifted, width)
            body_size = body_font_size([rows])
            rows = _attach_equation_tags(rows, body_size)
            table_indices = _detect_table_indices(rows, body_size)
            figure_boxes, horizontal_rules = _extract_visual_regions(
                target,
                fitz,
                rows,
                table_indices,
                width,
                height,
                origin_x=origin_x,
                origin_y=origin_y,
            )

            # Absorb plot axis/legend labels inside figure boxes so they are rendered via
            # the crisp PDF vector crop rather than garbled into orphan translated prose.
            figure_drafts: list[_DraftBlock] = []
            absorbed_indices: set[int] = set()
            for fbox in figure_boxes:
                expanded = fbox
                labels: list[str] = []
                for idx, line in enumerate(rows):
                    if idx in absorbed_indices or idx in table_indices:
                        continue
                    ltext = line.text.strip()
                    if not ltext or _CAPTION_START.match(ltext):
                        continue
                    cx = (line.box[0] + line.box[2]) / 2
                    cy = (line.box[1] + line.box[3]) / 2
                    if (
                        fbox[0] - 6 <= cx <= fbox[2] + 6
                        and fbox[1] - 6 <= cy <= fbox[3] + 6
                        and len(ltext) < 55
                    ):
                        absorbed_indices.add(idx)
                        expanded = _union_box(expanded, line.box)
                        labels.append(ltext)
                figure_drafts.append(
                    _DraftBlock(
                        kind="figure",
                        raw_box=expanded,
                        text=" ".join(labels[:8]),
                        verbatim=True,
                        lines=[],
                    )
                )

            # Build table blocks from booktabs horizontal rule bands, then remaining table cells.
            table_drafts: list[_DraftBlock] = []
            confirmed_table_indices: set[int] = set()
            for band_box, members in _detect_ruled_table_bands(
                horizontal_rules, rows, absorbed_indices, height
            ):
                confirmed_table_indices.update(members)
                table_lines = [rows[m] for m in members]
                table_drafts.append(
                    _DraftBlock(
                        kind="table",
                        raw_box=band_box,
                        text="\n".join(
                            item.text.strip() for item in table_lines if item.text.strip()
                        ),
                        verbatim=True,
                        lines=table_lines,
                    )
                )

            table_groups: list[list[int]] = []
            for idx in sorted(
                table_indices, key=lambda i: (round(rows[i].box[1], 1), rows[i].box[0])
            ):
                if idx in absorbed_indices or idx in confirmed_table_indices:
                    continue
                line = rows[idx]
                placed = False
                for group in table_groups:
                    gbox = rows[group[0]].box
                    for member in group[1:]:
                        gbox = _union_box(gbox, rows[member].box)
                    same_row = any(
                        abs(line.baseline - rows[m].baseline) <= max(5.0, line.size * 0.5)
                        for m in group
                    )
                    same_band = (
                        same_row
                        or _column_for(gbox, width) == _column_for(line.box, width)
                        or min(gbox[2], line.box[2]) > max(gbox[0], line.box[0]) - 28
                    )
                    if same_band and line.box[1] <= gbox[3] + 28.0:
                        group.append(idx)
                        placed = True
                        break
                if not placed:
                    table_groups.append([idx])

            for group in table_groups:
                if len(group) < 2 and not (
                    len(group) == 1
                    and rows[group[0]].column_gaps
                    and bool(re.search(r"\d", rows[group[0]].text))
                ):
                    continue
                confirmed_table_indices.update(group)
                tbox = rows[group[0]].box
                for member in group[1:]:
                    tbox = _union_box(tbox, rows[member].box)
                # Include nearby booktabs horizontal rules belonging to this table.
                for rule in horizontal_rules:
                    if (
                        rule[1] >= tbox[1] - 12.0
                        and rule[3] <= tbox[3] + 12.0
                        and min(rule[2], tbox[2]) > max(rule[0], tbox[0]) - 12.0
                    ):
                        tbox = _union_box(tbox, rule)
                table_lines = [rows[m] for m in group]
                table_drafts.append(
                    _DraftBlock(
                        kind="table",
                        raw_box=tbox,
                        text="\n".join(
                            item.text.strip() for item in table_lines if item.text.strip()
                        ),
                        verbatim=True,
                        lines=table_lines,
                    )
                )

            # Classify and group remaining text lines in column-aware reading order.
            # Check MAX_PAGE_LINES only after verbatim table cells and figure labels are absorbed,
            # so dense benchmark tables never trigger a false 422 translation_page_limit.
            remaining_lines = [
                line
                for idx, line in enumerate(rows)
                if idx not in absorbed_indices and idx not in confirmed_table_indices
            ]
            if len(remaining_lines) > MAX_PAGE_LINES:
                raise OaPdfParseError("PDF page exceeds text limit")
            prose_body_size = body_font_size([remaining_lines]) or body_size
            ordered_lines = _ordered(remaining_lines, width)
            text_drafts: list[_DraftBlock] = []
            in_references = False

            for line in ordered_lines:
                ltext = line.text.strip()
                if not ltext:
                    continue
                if _REF_HEADING.fullmatch(ltext):
                    in_references = True
                    text_drafts.append(_DraftBlock("heading", line.box, ltext, False, [line]))
                    continue

                if in_references or _reference_entry(ltext):
                    kind: LayoutKind = "reference"
                    verbatim = True
                elif _is_caption(ltext):
                    kind = "caption"
                    verbatim = False
                elif _is_formula_line(ltext, line, prose_body_size):
                    kind = "formula"
                    verbatim = True
                elif _is_heading_line(ltext, line, remaining_lines, prose_body_size):
                    kind = "heading"
                    verbatim = False
                elif _WORD.search(ltext):
                    kind = "prose"
                    verbatim = False
                else:
                    # Isolated math symbols outside formula/table context stay verbatim.
                    if _MATH_EXT.search(ltext):
                        kind = "formula"
                        verbatim = True
                    else:
                        continue

                can_merge = False
                if text_drafts and text_drafts[-1].lines:
                    prev_block = text_drafts[-1]
                    prev_line = prev_block.lines[-1]
                    max_sz = max(line.size, prev_line.size, 8.0)
                    v_gap = line.baseline - prev_line.baseline
                    same_col = _same_flow(
                        prev_block.raw_box,
                        line,
                        width,
                        remaining_lines,
                        prev_line=prev_line,
                    )

                    if prev_block.kind == "caption" and kind in {"prose", "caption"}:
                        if (
                            not _is_caption(ltext)
                            and same_col
                            and 0 < v_gap <= 1.7 * max_sz
                            and abs(line.size - prev_line.size) <= 0.7
                        ):
                            can_merge = True
                    elif prev_block.kind == "formula" and kind == "formula":
                        if same_col and -4.0 <= v_gap <= 2.8 * max_sz:
                            can_merge = True
                    elif prev_block.kind == "heading" and kind == "heading":
                        if (
                            same_col
                            and 0 < v_gap <= 1.6 * max_sz
                            and abs(line.size - prev_line.size) <= 0.8
                            and line.bold == prev_line.bold
                            and len(prev_block.text) + len(ltext) <= 240
                            and not _NUMBERED_HEADING.match(ltext)
                        ):
                            can_merge = True
                    elif prev_block.kind == "reference" and kind == "reference":
                        if (
                            same_col
                            and 0 < v_gap <= 1.65 * max_sz
                            and not _reference_entry(ltext)
                            and not _NUMBERED.match(ltext)
                        ):
                            can_merge = True
                    elif prev_block.kind == "prose" and kind == "prose":
                        para_left = min(item.box[0] for item in prev_block.lines)
                        # A fresh first-line indent (> 7.5pt) starts a new paragraph;
                        # line 2 returning left of an indented line 1 continues the same one.
                        starts_new_indent = (
                            len(prev_block.lines) >= 1
                            and line.box[0] - para_left >= max(7.5, line.size * 0.72)
                            and abs(line.box[0] - prev_line.box[0]) >= 5.0
                        )
                        if (
                            same_col
                            and 0 < v_gap <= 1.72 * max_sz
                            and abs(line.size - prev_line.size) <= 0.65
                            and line.bold == prev_line.bold
                            and abs(line.box[0] - para_left) <= max(28.0, line.size * 2.4)
                            and not starts_new_indent
                            and not _NUMBERED.match(ltext)
                        ):
                            can_merge = True

                if can_merge:
                    prev_block = text_drafts[-1]
                    prev_block.raw_box = _union_box(prev_block.raw_box, line.box)
                    prev_block.lines.append(line)
                    if prev_block.kind == "formula":
                        prev_block.text = f"{prev_block.text}\n{ltext}"
                    else:
                        prev_block.text = _join_prose_text(prev_block.text, ltext)
                else:
                    text_drafts.append(_DraftBlock(kind, line.box, ltext, verbatim, [line]))

            text_drafts = _merge_orphan_formula_connectors(text_drafts, width, remaining_lines)
            all_drafts = figure_drafts + table_drafts + text_drafts
            if not all_drafts:
                raise TranslationError(
                    422,
                    "translation_no_text",
                    "这页没有足够的可识别文字或图表，当前不支持扫描页 OCR。",
                )

            def _display_norm(
                raw: tuple[float, float, float, float], pad_x: float, pad_y: float
            ) -> tuple[float, float, float, float]:
                if rot_m is None:
                    return _norm_box(raw, disp_w, disp_h, pad_x=pad_x, pad_y=pad_y)
                r = (
                    fitz.Rect(raw[0] - pad_x, raw[1] - pad_y, raw[2] + pad_x, raw[3] + pad_y)
                    * rot_m
                )
                r.normalize()
                return _norm_box(
                    (float(r.x0), float(r.y0), float(r.x1), float(r.y1)), disp_w, disp_h
                )

            ordered = _order_draft_blocks(all_drafts, width)
            blocks: list[LayoutBlock] = []
            for index, (draft, column) in enumerate(ordered):
                if draft.kind == "formula":
                    pad_x, pad_y = 6.0, 5.0
                elif draft.kind in {"figure", "table"}:
                    pad_x, pad_y = 6.0, 6.0
                else:
                    pad_x, pad_y = 2.0, 1.5
                blocks.append(
                    LayoutBlock(
                        index=index,
                        kind=draft.kind,
                        column=column,
                        box=_display_norm(draft.raw_box, pad_x, pad_y),
                        text=draft.text,
                        verbatim=draft.verbatim,
                    )
                )

            digest_payload = json.dumps(
                [[b.kind, b.column, list(b.box), b.text, b.verbatim] for b in blocks],
                ensure_ascii=False,
                separators=(",", ":"),
            )
            digest = hashlib.sha256(digest_payload.encode()).hexdigest()
            return PageLayout(
                page=page,
                total_pages=total_pages,
                width=round(disp_w, 2),
                height=round(disp_h, 2),
                layout_digest=digest,
                blocks=blocks,
            )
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
