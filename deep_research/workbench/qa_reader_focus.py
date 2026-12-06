"""Bind a question to a server-read PDF selection, not to a browser-provided translation."""

from __future__ import annotations

import json
import re
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..blocking import run_blocking
from ..http.user_text import clean_user_text
from ..models import Source
from ..persistence.repository import RunDetail
from .attachments import ATTACHMENT_URL_PREFIX
from .reader import load_pdf, reader_documents
from .support import digest
from .translation_page import (
    LayoutBlock,
    PageLayout,
    TranslationError,
    check_source,
    layout_digest,
    page_blocks,
    page_layout_blocks,
)

PRIVATE_FOCUS = "_reader_focus"
_TABLE_CAPTION_RE = re.compile(r"^(?:table|tab\.?|表)\b", re.I)
_FIGURE_CAPTION_RE = re.compile(r"^(?:fig(?:ure)?\.?|scheme|图)\b", re.I)
_CAPTION_LABEL_RE = re.compile(
    r"^\s*(?P<kind>fig(?:ure)?\.?|table|tab\.?|scheme|图|表)\s*(?P<num>S?\d+[a-z]?|[IVXLC]+)\b",
    re.I,
)
_SENTENCE_SPLIT_RE = re.compile(
    r"(?<!\bFig\.)(?<!\bFigs\.)(?<!\bTab\.)(?<!\bEq\.)(?<!\bEqs\.)"
    r"(?<!\bSec\.)(?<!\bRef\.)(?<!\bNo\.)(?<!\bal\.)(?<!\bvs\.)"
    r"(?<=[.!?。！？])\s+|(?<=[。！？])(?=\S)",
    re.I,
)


class ReaderQuestionContext(BaseModel):
    model_config = ConfigDict(extra="forbid")

    document_id: str = Field(pattern=r"^(?:att-[0-9a-f]{24}|paper-[0-9]{1,2})$")
    source_sha256: str = Field(pattern=r"^[0-9a-f]{64}$", max_length=64)
    layout_sha256: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$", max_length=64)
    page: int = Field(ge=1, strict=True)
    paragraph_index: int | None = Field(default=None, ge=0, strict=True)
    selected_translation: str | None = Field(default=None, max_length=1000)

    @field_validator("selected_translation")
    @classmethod
    def clean_note(cls, value: str | None) -> str | None:
        return (clean_user_text(value).strip() or None) if value is not None else None

    def wire(self, *, omit_note: bool = False) -> dict[str, Any]:
        # Keep original request hashes, resume fingerprints and frozen selections byte-compatible.
        exclude = {"selected_translation"} if omit_note else set()
        if self.layout_sha256 is None:
            exclude.add("layout_sha256")
        return self.model_dump(exclude=exclude)

    def hint(self) -> str:
        label = f"第 {self.page} 页"
        if self.paragraph_index is not None:
            if self.layout_sha256 is not None:
                label += f"第 {self.paragraph_index + 1} 个版面块"
            else:
                label += f"第 {self.paragraph_index + 1} 段"
        result = f"【阅读范围】优先依据所选原版 PDF 的{label}作答，不把选段当作整篇论文。"
        if self.selected_translation:
            result += "\n【用户选中的译文，仅作为提问注释，不是原文或证据】\n" + json.dumps(
                self.selected_translation, ensure_ascii=False
            )
        return result


def saved_reader_context(payload: dict[str, Any]) -> ReaderQuestionContext | None:
    """An invalid new binding is not an old, unfocused request."""
    raw = payload.get("reader_context")
    if raw is not None:
        return ReaderQuestionContext.model_validate(raw)
    if PRIVATE_FOCUS in payload:
        raise ValueError("原问题的阅读范围缺失，未改用全文材料。")
    return None


def _match_associated_caption(layout: PageLayout, target: LayoutBlock) -> LayoutBlock | None:
    """Find the closest matching figure/table caption on the same page."""
    captions = [b for b in layout.blocks if b.kind == "caption" and b.text.strip()]
    if not captions:
        return None
    if target.kind == "figure":
        typed = [c for c in captions if not _TABLE_CAPTION_RE.match(c.text.strip())]
    elif target.kind == "table":
        typed = [c for c in captions if not _FIGURE_CAPTION_RE.match(c.text.strip())]
    else:
        typed = captions
    candidates = typed or captions

    def _score(cap: LayoutBlock) -> tuple[int, float, int]:
        same_band = cap.column == target.column or "full" in {cap.column, target.column}
        v_gap = max(0.0, cap.box[1] - target.box[3], target.box[1] - cap.box[3])
        return (0 if same_band else 1, v_gap, abs(cap.index - target.index))

    best = min(candidates, key=_score)
    _, best_gap, _ = _score(best)
    if best_gap <= 0.28 or len(candidates) == 1:
        return best
    return None


def _referencing_sentences(layout: PageLayout, caption_text: str, *, limit: int = 3) -> list[str]:
    """Extract up to ``limit`` same-page prose sentences referencing the figure/table label."""
    match = _CAPTION_LABEL_RE.match(caption_text.strip())
    if match is None:
        return []
    kind_raw = match.group("kind").lower()
    num = match.group("num")
    if kind_raw.startswith(("fig", "图")):
        prefix = r"(?:fig(?:ure)?\.?|图)"
    elif kind_raw.startswith(("tab", "表")):
        prefix = r"(?:tab(?:le)?\.?|表)"
    else:
        prefix = r"(?:scheme|图)"
    ref_re = re.compile(rf"{prefix}\s*{re.escape(num)}(?![A-Za-z0-9])", re.I)

    sentences: list[str] = []
    seen: set[str] = set()
    for block in layout.blocks:
        if block.kind != "prose" or not block.text.strip():
            continue
        collapsed = " ".join(block.text.split())
        for sentence in _SENTENCE_SPLIT_RE.split(collapsed):
            cleaned = sentence.strip()
            if not cleaned or cleaned in seen:
                continue
            if ref_re.search(cleaned):
                seen.add(cleaned)
                sentences.append(cleaned)
                if len(sentences) >= limit:
                    return sentences
    return sentences


def _focus_page_content(layout: PageLayout) -> str:
    """Freeze readable full-page text; reject zero-text pages instead of placeholder metadata."""
    parts = [b.text.strip() for b in layout.blocks if b.text.strip()]
    if parts:
        return "\n\n".join(parts)
    raise TranslationError(
        422,
        "translation_no_text",
        "这页没有可读文字层，当前不支持图像内容问答。",
    )


def _focus_block_content(layout: PageLayout, index: int) -> tuple[str, bool]:
    """Extract target block text, enriching figure/table blocks with captions & prose references.

    Returns ``(content, fell_back_to_page)``. When a selected figure/table block has no readable
    caption, labels, or prose references, gracefully falls back to the full page text (with an
    annotated locator); if the whole page has no text layer either, raises 422 instead of freezing
    synthetic coordinate placeholders.
    """
    target = layout.blocks[index]
    raw_text = target.text.strip()
    if target.kind in {"figure", "table"}:
        caption = _match_associated_caption(layout, target)
        caption_text = caption.text.strip() if caption is not None else ""
        parts: list[str] = []
        if caption_text and caption_text not in raw_text:
            parts.append(caption_text)
        if raw_text:
            parts.append(f"图表文字标签：{raw_text}" if target.kind == "figure" else raw_text)
        if caption_text:
            refs = _referencing_sentences(layout, caption_text, limit=3)
            if refs:
                parts.append("同页正文引用：\n" + "\n".join(refs))
        if parts:
            return "\n\n".join(parts), False
        return _focus_page_content(layout), True
    if raw_text:
        return raw_text, False
    return _focus_page_content(layout), True


def _extract_focus_content(raw: bytes, context: ReaderQuestionContext) -> tuple[str, bool]:
    """Resolve page/block focus against Scheme B PageLayout with legacy backward compatibility."""
    index = context.paragraph_index
    if context.layout_sha256 is not None:
        layout: PageLayout | None = None
        try:
            layout = page_layout_blocks(raw, context.page)
        except TranslationError as exc:
            if exc.code in {"translation_page_range", "translation_pdf_locked"}:
                raise
        if layout is not None and layout.layout_digest == context.layout_sha256:
            if index is not None and index >= len(layout.blocks):
                raise TranslationError(
                    422, "reader_paragraph_range", "原文没有这一段，请重新选择。"
                )
            if index is not None:
                return _focus_block_content(layout, index)
            return _focus_page_content(layout), False
        try:
            legacy_blocks = page_blocks(raw, context.page)
        except TranslationError as exc:
            if exc.code == "translation_no_text":
                raise TranslationError(
                    409,
                    "reader_layout_changed",
                    "当前原页分段与所选译文不一致，请重新载入后选择。",
                ) from exc
            raise
        if layout_digest(legacy_blocks) != context.layout_sha256:
            raise TranslationError(
                409, "reader_layout_changed", "当前原页分段与所选译文不一致，请重新载入后选择。"
            )
        if index is not None and index >= len(legacy_blocks):
            raise TranslationError(422, "reader_paragraph_range", "原文没有这一段，请重新选择。")
        return (
            legacy_blocks[index].text
            if index is not None
            else "\n\n".join(b.text for b in legacy_blocks)
        ), False

    if index is not None:
        # Unanchored selection without layout_sha256: preserve legacy page_blocks index semantics,
        # falling back to page_layout_blocks only on pure-figure pages without prose text.
        try:
            legacy_blocks = page_blocks(raw, context.page, unanchored_selection=True)
        except TranslationError as exc:
            if exc.code != "translation_no_text":
                raise
            layout = page_layout_blocks(raw, context.page)
            if index >= len(layout.blocks):
                raise TranslationError(
                    422, "reader_paragraph_range", "原文没有这一段，请重新选择。"
                ) from None
            return _focus_block_content(layout, index)
        if index >= len(legacy_blocks):
            raise TranslationError(422, "reader_paragraph_range", "原文没有这一段，请重新选择。")
        return legacy_blocks[index].text, False

    layout = page_layout_blocks(raw, context.page)
    return _focus_page_content(layout), False


async def freeze_reader_focus(
    detail: RunDetail,
    settings: Any,
    context: ReaderQuestionContext,
) -> dict[str, Any]:
    raw = await load_pdf(detail, context.document_id, settings)

    def read() -> Source:
        check_source(raw, context.source_sha256)
        index = context.paragraph_index
        content, fell_back_to_page = _extract_focus_content(raw, context)
        document = next(doc for doc in reader_documents(detail) if doc["id"] == context.document_id)
        base = str(
            document.get("url") or ATTACHMENT_URL_PREFIX + context.document_id.removeprefix("att-")
        )
        if index is None:
            locator = f"第 {context.page} 页"
        elif fell_back_to_page:
            locator = f"第 {context.page} 页（所选图表无文字层，按整页作答）"
        elif context.layout_sha256 is not None:
            locator = f"第 {context.page} 页 · 第 {index + 1} 个版面块"
        else:
            locator = f"第 {context.page} 页 · 第 {index + 1} 段"
        fragment = f"#page={context.page}&source_sha256={context.source_sha256}"
        return Source(
            title=document["title"],
            locator=locator,
            url=base.split("#", 1)[0]
            + fragment
            + (f"&paragraph={index + 1}" if index is not None else "")
            + (f"&layout_sha256={context.layout_sha256}" if context.layout_sha256 else ""),
            content=content,
        )

    part = await run_blocking(read)
    value = {
        "run": detail.id,
        "selection": context.wire(omit_note=True),
        "note_hash": digest(context.selected_translation),
        "source": part.model_dump(mode="json"),
    }
    return {**value, "checksum": digest(value)}


def read_reader_focus(raw: Any, run_id: str, context: ReaderQuestionContext) -> Source:
    if isinstance(raw, dict):
        value = {k: v for k, v in raw.items() if k != "checksum"}
        if (
            raw.get("checksum") == digest(value)
            and value.get("run") == run_id
            and value.get("selection") == context.wire(omit_note=True)
            and value.get("note_hash") == digest(context.selected_translation)
        ):
            source = Source.model_validate(value.get("source"))
            if source.content.strip():
                return source
    raise ValueError("该问题绑定的原页快照缺失或不匹配，未扩大为全文问答。")
