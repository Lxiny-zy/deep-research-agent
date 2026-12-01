"""Bind a question to a server-read PDF selection, not to a browser-provided translation."""

from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_validator

from ..blocking import run_blocking
from ..http.user_text import clean_user_text
from ..models import Source
from ..persistence.repository import RunDetail
from .attachments import ATTACHMENT_URL_PREFIX
from .reader import load_pdf, reader_documents
from .support import digest
from .translation_page import TranslationError, check_source, layout_digest, page_blocks

PRIVATE_FOCUS = "_reader_focus"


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


async def freeze_reader_focus(
    detail: RunDetail,
    settings: Any,
    context: ReaderQuestionContext,
) -> dict[str, Any]:
    raw = await load_pdf(detail, context.document_id, settings)

    def read() -> Source:
        check_source(raw, context.source_sha256)
        index = context.paragraph_index
        blocks = page_blocks(
            raw,
            context.page,
            unanchored_selection=index is not None and context.layout_sha256 is None,
        )
        if context.layout_sha256 is not None and layout_digest(blocks) != context.layout_sha256:
            raise TranslationError(
                409, "reader_layout_changed", "当前原页分段与所选译文不一致，请重新载入后选择。"
            )
        if index is not None and index >= len(blocks):
            raise TranslationError(422, "reader_paragraph_range", "原文没有这一段，请重新选择。")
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
            content=blocks[index].text
            if index is not None
            else "\n\n".join(b.text for b in blocks),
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
