"""任务附件：用户随任务上传的文件（PDF / Word / PPT / Excel / Markdown / 文本 / CSV）。

流程分两步，都是确定性的：

1. **上传即解析**（``POST /api/attachments``）：复用资料库的同一条解析链（PDF 按章节、
   Office 按标题 / 幻灯片 / 工作表、文本按段落），返回带定位的片段与摘要信息；
   前端展示解析结果，用户确认后随创建任务一起提交。PDF 原文件按内容哈希保存，
   供精读工作区读取原版；其他格式只保留解析结果。
2. **任务内阅读**：片段冻结进任务契约所在的 checkpoint（``scratch.attachments``），
   ``AttachmentReader`` 角色把它们交给 Researcher 的「抽取 → 逐字核验 → 语义核验」链，
   和论文、检索来源走同一套证据纪律——模型读到的每句话都能指回文件里的具体位置。

每个附件片段一个独立 URL（``https://workspace.invalid/attachments/<id>?chunk=<n>``，与资料库
非网页来源同一约定，保留域名 ``.invalid`` 永不可解析），逐字核验按 URL 定位来源，
片段共用 URL 会让引文锚错位置。
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Mapping
from copy import deepcopy
from typing import Annotated, Any, Self

from pydantic import BaseModel, Field, model_validator

from ..models import ScholarlyMetadata, Source
from ..upload_limits import DOCUMENT_LIMIT_LABEL, DOCUMENT_MAX_BYTES

ATTACHMENTS_SCRATCH_KEY = "attachments"
MAX_ATTACHMENTS = 8
# Resource bounds apply to complete inputs, never to a silently shortened copy.
MAX_CHUNKS_PER_FILE = 2048
MAX_PARSED_CHARS_PER_FILE = (
    2_000_000  # Includes chunk overlap; import text itself is bounded to 1M.
)
MAX_TOTAL_PARSED_CHARS = 8_000_000
MAX_FILE_BYTES = DOCUMENT_MAX_BYTES

SUPPORTED_EXTENSIONS = {
    ".pdf": "pdf",
    ".docx": "docx",
    ".pptx": "pptx",
    ".xlsx": "xlsx",
    ".md": "markdown",
    ".markdown": "markdown",
    ".txt": "text",
    ".csv": "text",
    ".tsv": "text",
    ".json": "text",
    ".tex": "text",
    ".html": "text",
    ".htm": "text",
}


class AttachmentChunk(BaseModel):
    ordinal: int
    locator: str = Field(default="", max_length=300)
    content: str = Field(max_length=8000)
    section_title: str = Field(default="", max_length=300)
    section_start: bool = False
    section_end: bool = False
    # PDF 片段的起始页（从 1 开始）；精读工作区据此把引用跳到原文对应页
    page: int | None = Field(default=None, ge=1)


class ImageRegion(BaseModel):
    """Explicit user selection in visible-page coordinates; never model output."""

    model_config = {"extra": "forbid"}
    page: int = Field(ge=1)
    figure_label: str = Field(
        min_length=2, max_length=40,
        pattern=r"(?i)^(?:fig(?:ure)?\.?\s*\d+[a-z]?|图\s*\d+[a-z]?)$",
    )
    bounds: tuple[
        Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)],
        Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)],
        Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)],
        Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)],
    ]

    @model_validator(mode="after")
    def ordered_bounds(self) -> Self:
        x0, y0, x1, y1 = self.bounds
        if x1 - x0 < 0.01 or y1 - y0 < 0.01:
            raise ValueError("图片区域须有正面积，且宽高不少于页面的 1%")
        return self


def figure_label_key(label: str) -> str:
    return re.sub(r"[\s.]", "", label).casefold().replace("figure", "fig")


class Attachment(BaseModel):
    """一个已解析的上传文件。``id`` 是内容摘要，同一文件重复上传得到同一 id。"""

    id: str = Field(min_length=8, max_length=64)
    filename: str = Field(max_length=300)
    kind: str = Field(max_length=20)
    mime_type: str = Field(default="", max_length=120)
    size: int = Field(ge=0)
    char_count: int = Field(ge=0)
    truncated: bool = False
    # 已知范围的降级解析说明（超长 PDF 只解析前 N 页）。与 ``truncated``（未完整导入、不能
    # 用于任务）不同：任务照常进行，片段来源标题带上这句说明，取证与交付都看得到。
    notice: str = Field(default="", max_length=200)
    # 原文件是否已保存（目前仅 PDF），精读工作区据此决定能否显示原版版面
    stored: bool = False
    title: str = Field(default="", max_length=300)
    authors: list[str] = Field(default_factory=list, max_length=32)
    scholarly: ScholarlyMetadata | None = None
    chunks: list[AttachmentChunk] = Field(default_factory=list, max_length=MAX_CHUNKS_PER_FILE)
    image_regions: list[ImageRegion] = Field(default_factory=list, max_length=4)

    @model_validator(mode="after")
    def image_selection(self) -> Self:
        if self.image_regions and (self.kind != "pdf" or not self.stored):
            raise ValueError("只能在已保存的 PDF 附件上选择图片区域")
        keys = [
            (region.page, figure_label_key(region.figure_label)) for region in self.image_regions
        ]
        if len(keys) != len(set(keys)):
            raise ValueError("同一页的同一图号只能指定一个图片区域")
        return self

    def preview(self, limit: int = 240) -> str:
        text = self.chunks[0].content if self.chunks else ""
        flat = re.sub(r"\s+", " ", text).strip()
        return flat if len(flat) <= limit else flat[:limit] + "…"

    def summary(self) -> dict[str, Any]:
        """前端展示用：不含全部正文。"""
        return {
            "id": self.id,
            "filename": self.filename,
            "kind": self.kind,
            "mime_type": self.mime_type,
            "size": self.size,
            "char_count": self.char_count,
            "chunk_count": len(self.chunks),
            "truncated": self.truncated,
            "notice": self.notice,
            "stored": self.stored,
            "preview": self.preview(),
            "sections": list(dict.fromkeys(c.locator.split(" / ")[0] for c in self.chunks))[:12],
        }

    def sources(self) -> list[Source]:
        from ..document_corpus import mark_complete_sources

        title = self.title or self.filename
        if self.notice:
            title = f"{title}（{self.notice}）"
        sources = [
            Source(
                title=title,
                url=attachment_url(self.id, chunk.ordinal),
                content=chunk.content,
                locator=chunk.locator,
                section_title=chunk.section_title,
                section_start=chunk.section_start,
                section_end=chunk.section_end,
                document_authors=self.authors,
                scholarly=self.scholarly,
            )
            for chunk in self.chunks
        ]
        # 只读了一部分（未完整导入或按页截断）的文件不能当作完整读过
        return sources if self.truncated or self.notice else mark_complete_sources(sources)


ATTACHMENT_URL_PREFIX = "https://workspace.invalid/attachments/"


def attachment_url(attachment_id: str, ordinal: int) -> str:
    return f"{ATTACHMENT_URL_PREFIX}{attachment_id}?chunk={ordinal + 1}"


def kind_for(filename: str, mime_type: str = "") -> str | None:
    lowered = filename.casefold()
    for extension, kind in SUPPORTED_EXTENSIONS.items():
        if lowered.endswith(extension):
            return kind
    if mime_type == "application/pdf":
        return "pdf"
    if mime_type.startswith("text/"):
        return "text"
    return None


class AttachmentError(ValueError):
    pass


async def parse_attachment(raw: bytes, filename: str, mime_type: str = "") -> Attachment:
    """解析一个上传文件为带定位的片段；不支持或无法解析时抛 ``AttachmentError``。"""
    from ..library.ingestion import SourceImportError, prepare_source

    if len(raw) > MAX_FILE_BYTES:
        raise AttachmentError(f"文件超过 {DOCUMENT_LIMIT_LABEL} 限制")
    if not raw:
        raise AttachmentError("文件为空")
    kind = kind_for(filename, mime_type)
    if kind is None:
        raise AttachmentError(
            "不支持的文件类型；支持 PDF、Word、PowerPoint、Excel、Markdown、TXT、CSV 等"
        )
    try:
        prepared = await prepare_source(
            kind="pdf" if kind == "pdf" else ("markdown" if kind == "markdown" else "text"),
            title=filename,
            raw_bytes=raw,
            mime_type=mime_type,
            filename=filename,
        )
    except SourceImportError as exc:
        raise AttachmentError(str(exc)) from exc
    chunks = [
        AttachmentChunk(
            ordinal=int(str(chunk.get("ordinal", index))),
            locator=str(chunk.get("locator", ""))[:300],
            content=str(chunk.get("content", "")),
            section_title=str(chunk.get("section", ""))[:300],
            section_start=bool(chunk.get("section")) and chunk.get("start_char") == 0,
            section_end=bool(chunk.get("section"))
            and (
                index + 1 == len(prepared.chunks)
                or prepared.chunks[index + 1].get("start_char") == 0
            ),
            page=_page_of(chunk.get("page_start")),
        )
        for index, chunk in enumerate(prepared.chunks)
        if str(chunk.get("content", "")).strip()
    ]
    if (
        len(chunks) > MAX_CHUNKS_PER_FILE
        or sum(len(c.content) for c in chunks) > MAX_PARSED_CHARS_PER_FILE
    ):
        raise AttachmentError("完整解析结果超过文件处理容量，未截断文件；请拆分材料后重试")
    authors = prepared.metadata.get("authors")
    return Attachment(
        id=hashlib.sha256(raw).hexdigest()[:24],
        filename=filename[:300] or "未命名文件",
        kind=str(prepared.metadata.get("format") or kind),
        mime_type=prepared.mime_type,
        size=len(raw),
        char_count=prepared.char_count,
        title=str(prepared.metadata.get("document_title") or ""),
        authors=authors if isinstance(authors, list) else [],
        scholarly=prepared.metadata.get("scholarly"),
        notice=str(prepared.metadata.get("parse_notice") or "")[:200],
        chunks=chunks,
    )


def _page_of(page_start: object) -> int | None:
    return page_start + 1 if isinstance(page_start, int) and page_start >= 0 else None


# ---- 原文件保存：精读工作区显示原版 PDF --------------------------------------
# 按内容哈希一文件一个产物目录（``<artifact_root>/attachments/att-<id>/``），
# 复用 ArtifactStore 的原子写入、清单哈希与全局配额；同一文件重复上传只保存一次。

ATTACHMENT_STORE_DIR = "attachments"
_ATTACHMENT_ID_RE = re.compile(r"^[0-9a-f]{24}$")
_ORIGINAL_STAGE = "source"
_ORIGINAL_NAME = "original.pdf"


def _original_store(settings: Any) -> Any:
    from pathlib import Path

    from ..artifacts import ArtifactStore

    return ArtifactStore(
        Path(settings.artifact_root) / ATTACHMENT_STORE_DIR,
        max_bytes=MAX_FILE_BYTES,
        max_total_bytes=settings.artifact_total_bytes,
        quota_root=settings.artifact_root,
    )


def _slug(attachment_id: str) -> str:
    # id 随创建任务的请求体回传，属于客户端可控数据：只接受内容哈希格式，杜绝路径注入
    if not _ATTACHMENT_ID_RE.fullmatch(attachment_id):
        raise AttachmentError("附件标识无效")
    return f"att-{attachment_id}"


def save_original(settings: Any, attachment_id: str, raw: bytes) -> None:
    """保存上传的 PDF 原文件；已保存过同一内容时不重复写入。"""
    if load_original(settings, attachment_id) is not None:
        return
    _original_store(settings).write(
        _slug(attachment_id),
        _ORIGINAL_STAGE,
        _ORIGINAL_NAME,
        raw,
        mime_type="application/pdf",
        max_size=MAX_FILE_BYTES,
    )


def _upload_grant(owner: str, attachment_id: str) -> str:
    # A content id is public information, not proof of possession. Only the server's
    # successful upload handler registers the current principal, never create_run input.
    identity = hashlib.sha256(owner.encode()).hexdigest()
    return f"reader-uploads/{identity}/{_slug(attachment_id)}.sha256"


def register_reader_upload(settings: Any, owner: str, attachment_id: str, raw: bytes) -> None:
    _original_store(settings).write_control_text(
        _upload_grant(owner, attachment_id), hashlib.sha256(raw).hexdigest(), max_bytes=64
    )


def read_uploaded_pdf(settings: Any, owner: str, attachment_id: str) -> bytes | None:
    from ..artifacts import ArtifactError

    try:
        digest = _original_store(settings).read_control_text(_upload_grant(owner, attachment_id))
    except (AttachmentError, ArtifactError, OSError, UnicodeError):
        return None
    data = load_original(settings, attachment_id)
    return data if data is not None and hashlib.sha256(data).hexdigest() == digest else None


# Server-written at run creation: {id: {"owner", "sha256", "size"}} for every stored PDF the
# creating principal provably uploaded. Clients never supply it; an empty dict marks a run
# created under this rule, its absence marks a legacy run.
ORIGINALS_SCRATCH_KEY = "attachment_originals"


def verify_submitted_originals(
    settings: Any, owner: str, items: list[Attachment]
) -> tuple[list[Attachment], dict[str, dict[str, Any]]]:
    """Keep ``stored`` only for PDFs this principal uploaded; size comes from the file itself.

    ``stored``、``size`` 都由建任务的请求体携带，属于客户端可控数据。没有本人上传登记的
    原件降为「未保存」，任务照常用已解析的文本；在这样的文件上选图片区域则直接拒绝。
    """
    kept: list[Attachment] = []
    registry: dict[str, dict[str, Any]] = {}
    for item in items:
        if not item.stored:
            kept.append(item)
            continue
        data = read_uploaded_pdf(settings, owner, item.id) if item.kind == "pdf" else None
        if data is None:
            if item.image_regions:
                raise AttachmentError(
                    f"未能确认「{item.filename}」的 PDF 原件由你上传，不能在其上选择图片区域；"
                    "请重新上传该文件后再创建任务"
                )
            kept.append(item.model_copy(update={"stored": False}))
            continue
        registry[item.id] = {
            "owner": owner,
            "sha256": hashlib.sha256(data).hexdigest(),
            "size": len(data),
        }
        kept.append(item.model_copy(update={"size": len(data)}))
    return kept, registry


def original_registered(scratch: dict[str, Any], attachment_id: str) -> bool | None:
    """True/False for runs created under the registry rule; None for legacy runs."""
    registry = scratch.get(ORIGINALS_SCRATCH_KEY)
    if registry is None:
        return None
    return isinstance(registry, dict) and isinstance(registry.get(attachment_id), dict)


def read_task_original(
    settings: Any, scratch: dict[str, Any], attachment_id: str, run_owner: str | None
) -> bytes | None:
    """The only way task code reads a stored PDF: an upload registration must back it.

    New runs use the owner frozen by the server at creation (also after revision by an
    administrator); legacy runs fall back to the run owner's own upload registration, so a
    run forged before this rule existed still cannot open someone else's file.
    """
    registry = scratch.get(ORIGINALS_SCRATCH_KEY)
    expected: str | None = None
    if registry is None:
        owner = run_owner
    else:
        entry = registry.get(attachment_id) if isinstance(registry, dict) else None
        if not isinstance(entry, dict):
            return None
        owner, expected = entry.get("owner"), entry.get("sha256")
        if not isinstance(expected, str):
            return None
    if not isinstance(owner, str) or not owner:
        return None
    data = read_uploaded_pdf(settings, owner, attachment_id)
    if data is None or (expected is not None and hashlib.sha256(data).hexdigest() != expected):
        return None
    return data


def load_original(settings: Any, attachment_id: str) -> bytes | None:
    """读取已保存的 PDF 原文件，并按清单哈希复核；不存在或校验失败时返回 None。"""
    from ..artifacts import ArtifactError

    store = _original_store(settings)
    slug = _slug(attachment_id)
    try:
        manifest = store.load_manifest(slug)
    except (ArtifactError, OSError, ValueError):
        return None
    record = next((item for item in manifest.files if item.name == _ORIGINAL_NAME), None)
    if record is None:
        return None
    try:
        store.verify(
            record.path,
            expected_sha256=record.sha256,
            expected_size=record.size_bytes,
            raise_on_error=True,
        )
        data: bytes = store.read_bytes(record.path)
    except (ArtifactError, OSError, ValueError):
        return None
    # 内容寻址：原文件的摘要必须与 id 对上，防止被替换成别的文件
    if hashlib.sha256(data).hexdigest()[:24] != attachment_id:
        return None
    return data


def limit_attachments(items: list[Attachment]) -> list[Attachment]:
    """Deduplicate complete files; reject excess inputs before creating a task."""
    seen: set[str] = set()
    kept: list[Attachment] = []
    total_chars = 0
    region_count = 0
    for item in items:
        if item.id in seen:
            previous = next(kept_item for kept_item in kept if kept_item.id == item.id)
            if previous.image_regions != item.image_regions:
                raise AttachmentError("重复附件的图片区域不一致，请保留一个明确版本")
            continue
        if len(kept) >= MAX_ATTACHMENTS:
            raise AttachmentError(f"最多提交 {MAX_ATTACHMENTS} 个文件，请减少文件数量后重试")
        if item.truncated or not item.chunks:
            raise AttachmentError(f"「{item.filename}」未完整解析，请重新上传；未创建任务")
        chars = sum(len(chunk.content) for chunk in item.chunks)
        if chars > MAX_PARSED_CHARS_PER_FILE:
            raise AttachmentError(f"「{item.filename}」完整文本超过文件处理容量，未创建任务")
        total_chars += chars
        if total_chars > MAX_TOTAL_PARSED_CHARS:
            raise AttachmentError("附件合计文本超过 800 万字符，未创建任务；请减少文件或分批处理")
        region_count += len(item.image_regions)
        if region_count > 4:
            raise AttachmentError("每个任务最多指定四个原文图片区域")
        seen.add(item.id)
        kept.append(item)
    return kept


def copy_attachment_provenance(
    source_scratch: Mapping[str, Any], target_scratch: dict[str, Any]
) -> None:
    """Copy frozen attachment records and server-verified original PDF provenance together."""
    for key in (ATTACHMENTS_SCRATCH_KEY, ORIGINALS_SCRATCH_KEY):
        if key in source_scratch:
            target_scratch[key] = deepcopy(source_scratch[key])


def attachments_from_scratch(scratch: dict[str, Any]) -> list[Attachment]:
    raw = scratch.get(ATTACHMENTS_SCRATCH_KEY)
    if not isinstance(raw, list):
        return []
    result: list[Attachment] = []
    for item in raw:
        try:
            result.append(Attachment.model_validate(item))
        except ValueError:
            continue
    return result


__all__ = [
    "ATTACHMENTS_SCRATCH_KEY",
    "ATTACHMENT_URL_PREFIX",
    "ORIGINALS_SCRATCH_KEY",
    "copy_attachment_provenance",
    "load_original",
    "original_registered",
    "read_task_original",
    "verify_submitted_originals",
    "save_original",
    "attachment_url",
    "Attachment",
    "AttachmentChunk",
    "AttachmentError",
    "MAX_ATTACHMENTS",
    "attachments_from_scratch",
    "kind_for",
    "limit_attachments",
    "parse_attachment",
]
