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


def _focus_block_content(layout: PageLayout, index: int) -> str:
    """Extract target block text, enriching figure/table blocks with adjacent captions."""
    target = layout.blocks[index]
    raw_text = target.text.strip()
    if target.kind == "figure":
        caption = _match_associated_caption(layout, target)
        parts: list[str] = []
        if raw_text:
            parts.append(f"图表文字标签：{raw_text}")
        if caption is not None and caption.text.strip() not in raw_text:
            parts.append(caption.text.strip())
        if parts:
            return "\n\n".join(parts)
        x0, y0, x1, y1 = target.box
        return (
            f"[第 {layout.page} 页图表区域（块 #{target.index + 1}，"
            f"版面坐标 {x0:.2f},{y0:.2f}–{x1:.2f},{y1:.2f}）：原图不含内嵌文字层标签]"
        )
    if target.kind == "table":
        caption = _match_associated_caption(layout, target)
        parts = []
        if caption is not None and caption.text.strip() not in raw_text:
            parts.append(caption.text.strip())
        if raw_text:
            parts.append(raw_text)
        if parts:
            return "\n\n".join(parts)
        return (
            f"[第 {layout.page} 页表格区域（块 #{target.index + 1}）："
            "原表不含可提取文字层单元格]"
        )
    if raw_text:
        return raw_text
    return f"[第 {layout.page} 页版面块 #{target.index + 1}（{target.kind}）]"


def _focus_page_content(layout: PageLayout) -> str:
    """Freeze full-page text or structured figure/layout metadata for figure-only pages."""
    parts = [b.text.strip() for b in layout.blocks if b.text.strip()]
    if parts:
        return "\n\n".join(parts)
    figures = [b for b in layout.blocks if b.kind == "figure"]
    count = len(figures) or len(layout.blocks)
    return (
        f"[第 {layout.page} 页版面元数据：本页包含 {count} 处原版图表区域，"
        "不含可提取的正文文字层标签]"
    )


def _extract_focus_content(raw: bytes, context: ReaderQuestionContext) -> str:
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
            return (
                _focus_block_content(layout, index)
                if index is not None
                else _focus_page_content(layout)
            )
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
        )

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
        return legacy_blocks[index].text

    layout = page_layout_blocks(raw, context.page)
    return _focus_page_content(layout)


async def freeze_reader_focus(
    detail: RunDetail,
    settings: Any,
    context: ReaderQuestionContext,
) -> dict[str, Any]:
    raw = await load_pdf(detail, context.document_id, settings)

    def read() -> Source:
        check_source(raw, context.source_sha256)
        index = context.paragraph_index
        content = _extract_focus_content(raw, context)
        document = next(doc for doc in reader_documents(detail) if doc["id"] == context.document_id)
        base = str(
            document.get("url") or ATTACHMENT_URL_PREFIX + context.document_id.removeprefix("att-")
        )
        locator = f"第 {context.page} 页" + (f" · 第 {index + 1} 段" if index is not None else "")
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
