"""Bounded document fetching, extraction and locator-aware chunking."""

from __future__ import annotations

import base64
import binascii
import hashlib
import re
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Any
from urllib.parse import quote, urljoin, urlsplit, urlunsplit

import httpx

from ..blocking import run_blocking
from ..http.user_text import strip_nul_and_surrogates
from ..security import ProviderURLPolicyError, provider_http_client, validate_provider_url
from ..tools.oa_pdf_fulltext import OaPdfLimits, OaPdfParseError, parse_oa_pdf
from ..upload_limits import DOCUMENT_LIMIT_LABEL, DOCUMENT_MAX_BYTES
from .office import MIME_BY_KIND, OfficeParseError, parse_office, sniff_office

MAX_SOURCE_BYTES = DOCUMENT_MAX_BYTES
MAX_SOURCE_CHARS = 1_000_000
CHUNK_CHARS = 3_600
CHUNK_OVERLAP = 320
MAX_REDIRECTS = 4
DOCUMENT_ACCEPT = "text/html,text/plain,text/markdown,application/pdf;q=0.9,*/*;q=0.1"
_CONTROL_CHARS = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff\ufffe\uffff]")


class SourceImportError(ValueError):
    pass


@dataclass(frozen=True)
class PreparedSource:
    title: str
    kind: str
    origin_url: str
    mime_type: str
    content_hash: str
    char_count: int
    metadata: dict[str, object]
    chunks: list[dict[str, object]]


class _ReadableHtml(HTMLParser):
    _SKIP = {"script", "style", "noscript", "svg", "canvas", "template"}
    _BLOCK = {
        "article",
        "aside",
        "blockquote",
        "br",
        "dd",
        "div",
        "dl",
        "dt",
        "figcaption",
        "figure",
        "footer",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "header",
        "li",
        "main",
        "nav",
        "ol",
        "p",
        "pre",
        "section",
        "table",
        "td",
        "th",
        "tr",
        "ul",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.title_parts: list[str] = []
        self._skip_depth = 0
        self._in_title = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        normalized = tag.casefold()
        if normalized in self._SKIP:
            self._skip_depth += 1
        if normalized == "title":
            self._in_title = True
        if normalized in self._BLOCK and not self._skip_depth:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        normalized = tag.casefold()
        if normalized in self._SKIP and self._skip_depth:
            self._skip_depth -= 1
        if normalized == "title":
            self._in_title = False
        if normalized in self._BLOCK and not self._skip_depth:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        if self._in_title:
            self.title_parts.append(data)
        self.parts.append(data)

    def text(self) -> str:
        lines = [re.sub(r"\s+", " ", line).strip() for line in "".join(self.parts).splitlines()]
        return "\n\n".join(line for line in lines if line)

    def title(self) -> str:
        return re.sub(r"\s+", " ", " ".join(self.title_parts)).strip()


def _validate_origin_url(url: str) -> str:
    """校验随文本/文件附带的来源 URL 元数据：只允许 http/https，禁止控制字符与账号凭据。"""
    value = _CONTROL_CHARS.sub("", url).strip()
    if not value:
        return ""
    try:
        parsed = urlsplit(value)
    except ValueError as exc:
        raise SourceImportError("来源 URL 格式无效") from exc
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname:
        raise SourceImportError("来源 URL 必须使用 HTTP 或 HTTPS")
    if parsed.username is not None or parsed.password is not None:
        raise SourceImportError("来源 URL 不允许包含账号信息")
    if parsed.fragment:
        parsed = parsed._replace(fragment="")
        value = urlunsplit(parsed)
    return value


def _validate_document_url(url: str) -> str:
    value = url.strip()
    try:
        parsed = urlsplit(value)
    except ValueError as exc:
        raise SourceImportError("来源 URL 格式无效") from exc
    if parsed.scheme != "https" or not parsed.hostname:
        raise SourceImportError("来源 URL 必须使用 HTTPS")
    if parsed.username is not None or parsed.password is not None:
        raise SourceImportError("来源 URL 不允许包含账号信息")
    if parsed.fragment:
        parsed = parsed._replace(fragment="")
        value = urlunsplit(parsed)
    # Provider validation plus the pinned network backend reject loopback,
    # private and rebinding targets. Queries remain allowed for document URLs.
    base = urlunsplit((parsed.scheme, parsed.netloc, parsed.path or "/", "", ""))
    try:
        validate_provider_url(base)
    except ProviderURLPolicyError as exc:
        raise SourceImportError(str(exc).replace("provider endpoint", "来源 URL")) from exc
    return value


def normalize_doi(value: str) -> str:
    doi = value.strip()
    doi = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", doi, flags=re.I)
    doi = re.sub(r"^doi:\s*", "", doi, flags=re.I)
    if not re.fullmatch(r"10\.\d{4,9}/\S+", doi, flags=re.I):
        raise SourceImportError("DOI 格式无效")
    return doi.rstrip(".,; ")


async def _fetch(url: str) -> tuple[bytes, str, str]:
    current = _validate_document_url(url)
    async with provider_http_client(timeout=30.0) as client:
        for _ in range(MAX_REDIRECTS + 1):
            try:
                async with client.stream(
                    "GET",
                    current,
                    headers={"Accept": DOCUMENT_ACCEPT},
                ) as response:
                    if response.is_redirect:
                        location = response.headers.get("location", "")
                        if not location:
                            raise SourceImportError("来源重定向缺少目标地址")
                        current = _validate_document_url(urljoin(current, location))
                        continue
                    response.raise_for_status()
                    declared = response.headers.get("content-length", "")
                    if (
                        declared.isascii()
                        and declared.isdigit()
                        and int(declared) > MAX_SOURCE_BYTES
                    ):
                        raise SourceImportError(f"来源文件超过 {DOCUMENT_LIMIT_LABEL} 限制")
                    pieces: list[bytes] = []
                    total = 0
                    async for piece in response.aiter_bytes():
                        total += len(piece)
                        if total > MAX_SOURCE_BYTES:
                            raise SourceImportError(f"来源文件超过 {DOCUMENT_LIMIT_LABEL} 限制")
                        pieces.append(piece)
                    mime = (
                        response.headers.get("content-type", "application/octet-stream")
                        .split(";", 1)[0]
                        .strip()
                        .lower()
                    )
                    return b"".join(pieces), mime, current
            except SourceImportError:
                raise
            except (httpx.HTTPError, OSError) as exc:
                raise SourceImportError(f"无法读取来源：{_fetch_failure(exc)}") from exc
    raise SourceImportError("来源重定向次数过多")


_MANUAL_IMPORT = "可以下载 PDF 后上传，或直接粘贴正文"


def _fetch_failure(exc: BaseException) -> str:
    """把网络层异常说成用户能处理的话；不回显 URL 与响应内容。"""
    name = type(exc).__name__
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
        if status in {401, 402, 403}:
            return f"来源拒绝访问（HTTP {status}），常见于需要登录或订阅的页面；{_MANUAL_IMPORT}"
        if status in {404, 410}:
            return f"来源地址不存在（HTTP {status}），请检查链接是否完整"
        if status == 429:
            return f"来源站点限制了访问频率（HTTP {status}），请稍后再试；{_MANUAL_IMPORT}"
        if status >= 500:
            return f"来源站点暂时不可用（HTTP {status}），请稍后再试"
        return f"来源返回错误（HTTP {status}）；{_MANUAL_IMPORT}"
    if isinstance(exc, httpx.TimeoutException):
        return f"读取来源超时（{name}），请稍后再试；{_MANUAL_IMPORT}"
    if isinstance(exc, httpx.ConnectError):
        return f"无法连接到来源站点（{name}），请检查链接或稍后再试"
    if isinstance(exc, httpx.RemoteProtocolError | httpx.ReadError):
        return f"来源站点中途断开连接（{name}），请稍后再试"
    return f"{name}；{_MANUAL_IMPORT}"


# 解析器的英文原因 → 用户能据此处理的说明。按出现顺序匹配第一条。
_PDF_FAILURES = (
    ("encrypted", "PDF 已加密，需要打开密码才能读取。请在 PDF 阅读器中去掉密码后重新上传"),
    (
        "no extractable text",
        "PDF 中没有可提取的文字，可能是扫描件或纯图片。"
        "请上传带文字层的版本（可先用 OCR 识别），或直接粘贴正文",
    ),
    ("no pages", "PDF 没有任何页面，文件可能不完整，请重新下载后上传"),
    ("text limit", "PDF 文字量超过单份 100 万字符上限，请拆分成几份分别上传"),
    ("input size limit", f"来源文件超过 {DOCUMENT_LIMIT_LABEL} 限制"),
    ("not a PDF", "文件不是有效的 PDF（文件头不符），请确认文件完整，或改用原始文件"),
    ("PyMuPDF", "服务器暂未安装 PDF 解析组件，暂时无法读取 PDF；可以先粘贴正文"),
)


def _pdf_failure(exc: OaPdfParseError, limits: OaPdfLimits) -> str:
    reason = str(exc)
    for marker, message in _PDF_FAILURES:
        if marker.casefold() in reason.casefold():
            return message.format(pages=limits.max_pages)
    return "PDF 文件已损坏或格式不受支持，无法解析。请重新导出或重新下载后上传"


def _decode_text(raw: bytes) -> str:
    # 记事本另存为「Unicode」得到带 BOM 的 UTF-16；按 UTF-8/GB18030 解码会整份失败
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return raw.decode("utf-16")
        except UnicodeDecodeError:
            pass
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise SourceImportError(
        "文档编码无法识别（支持 UTF-8、UTF-16、GB18030/GBK）；请另存为 UTF-8 文本后重新上传"
    )


def _chunks_for_text(
    text: str,
    *,
    section: str = "",
    page_start: int | None = None,
    page_end: int | None = None,
    ordinal_start: int = 0,
) -> list[dict[str, object]]:
    # NUL 让 PostgreSQL 拒绝写入，\x0b 等控制符写进 DOCX/PPTX 是非法 XML；换行与制表符保留
    cleaned = _CONTROL_CHARS.sub("", text).strip()
    if not cleaned:
        return []
    chunks: list[dict[str, object]] = []
    start = 0
    ordinal = ordinal_start
    while start < len(cleaned):
        hard_end = min(len(cleaned), start + CHUNK_CHARS)
        end = hard_end
        if hard_end < len(cleaned):
            candidates = [
                cleaned.rfind("\n\n", start + CHUNK_CHARS // 2, hard_end),
                cleaned.rfind("。", start + CHUNK_CHARS // 2, hard_end),
                cleaned.rfind(". ", start + CHUNK_CHARS // 2, hard_end),
            ]
            boundary = max(candidates)
            if boundary > start:
                end = boundary + (1 if cleaned[boundary] != "." else 2)
        content = cleaned[start:end].strip()
        if content:
            locator_parts = []
            if section:
                locator_parts.append(section)
            if page_start is not None:
                page_label = f"第 {page_start + 1} 页"
                if page_end is not None and page_end != page_start:
                    page_label = f"第 {page_start + 1}-{page_end + 1} 页"
                locator_parts.append(page_label)
            locator_parts.append(f"片段 {ordinal + 1}")
            chunks.append(
                {
                    "ordinal": ordinal,
                    "content": content,
                    "content_hash": hashlib.sha256(content.encode("utf-8")).hexdigest(),
                    "locator": " / ".join(locator_parts),
                    "start_char": start,
                    "end_char": end,
                    "page_start": page_start,
                    "page_end": page_end,
                    "section": section,
                }
            )
            ordinal += 1
        if end >= len(cleaned):
            break
        start = max(start + 1, end - CHUNK_OVERLAP)
    return chunks


def _decode_base64(value: str) -> bytes:
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise SourceImportError("文件内容不是有效的 Base64") from exc
    if len(raw) > MAX_SOURCE_BYTES:
        raise SourceImportError(f"来源文件超过 {DOCUMENT_LIMIT_LABEL} 限制")
    return raw


def _first(value: object) -> str:
    if isinstance(value, list):
        value = value[0] if value else ""
    return str(value or "").strip()


async def _fetch_doi_metadata(doi: str) -> dict[str, Any]:
    """Best-effort Crossref lookup; any failure yields no metadata."""
    try:
        async with provider_http_client(timeout=8.0) as client:
            response = await client.get(f"https://api.crossref.org/works/{quote(doi, safe='')}")
        if not response.is_success:
            return {}
        data = response.json().get("message") or {}
        authors = []
        for author in data.get("author") or []:
            name = ", ".join(
                part for part in (author.get("family"), author.get("given")) if part
            ) or str(author.get("name") or "").strip()
            if name:
                authors.append(name)
        date_parts = (data.get("issued") or {}).get("date-parts") or [[None]]
        year = date_parts[0][0] if date_parts and date_parts[0] else None
        return {
            "title": _first(data.get("title")),
            "authors": authors,
            "year": year,
            "venue": _first(data.get("container-title")),
            "abstract": re.sub(r"<[^>]+>", "", str(data.get("abstract") or "")).strip(),
            "doi": doi,
        }
    except Exception:
        return {}


async def _fetch_with_doi_fallback(doi: str, url: str) -> tuple[bytes, str, str, dict[str, Any]]:
    """Fetch the DOI landing page; fall back to the Crossref abstract when it is unreadable.

    Crossref is consulted only after the landing page fails, so a readable DOI
    costs exactly one request and is still resolved through doi.org.
    """
    try:
        raw, mime, resolved = await _fetch(url)
        if raw:
            return raw, mime, resolved, {}
        failure: SourceImportError | None = None
    except SourceImportError as exc:
        failure = exc
    metadata = await _fetch_doi_metadata(doi)
    if metadata.get("abstract"):
        parts = [metadata["title"], "; ".join(metadata["authors"]), metadata["abstract"]]
        text = "\n\n".join(part for part in parts if part)
        return text.encode("utf-8"), "text/plain", url, metadata
    if failure is not None:
        raise failure
    raise SourceImportError(f"无法读取 DOI 来源：{url}")


async def prepare_source(
    *,
    kind: str,
    title: str,
    text: str = "",
    data_base64: str = "",
    origin_url: str = "",
    mime_type: str = "",
    filename: str = "",
    raw_bytes: bytes | None = None,
) -> PreparedSource:
    resolved_url = origin_url.strip()
    resolved_mime = strip_nul_and_surrogates(mime_type).strip().lower()[:100]
    raw: bytes
    doi_metadata: dict[str, Any] = {}
    if kind == "doi":
        doi = normalize_doi(origin_url)
        resolved_url = f"https://doi.org/{doi}"
    if raw_bytes is not None:
        if len(raw_bytes) > MAX_SOURCE_BYTES:
            raise SourceImportError(f"来源文件超过 {DOCUMENT_LIMIT_LABEL} 限制")
        if resolved_url and kind != "doi":
            resolved_url = _validate_origin_url(resolved_url)
        raw = raw_bytes
    elif text.strip():
        if resolved_url and kind != "doi":
            resolved_url = _validate_origin_url(resolved_url)
        raw = strip_nul_and_surrogates(text).encode("utf-8")
        resolved_mime = resolved_mime or ("text/markdown" if kind == "markdown" else "text/plain")
    elif data_base64:
        if resolved_url and kind != "doi":
            resolved_url = _validate_origin_url(resolved_url)
        raw = await run_blocking(_decode_base64, data_base64)
    elif kind in {"url", "doi", "pdf"} and resolved_url:
        if kind == "doi":
            raw, fetched_mime, resolved_url, doi_metadata = await _fetch_with_doi_fallback(
                doi, resolved_url
            )
            resolved_mime = fetched_mime
        else:
            raw, fetched_mime, resolved_url = await _fetch(resolved_url)
            resolved_mime = resolved_mime or fetched_mime
    else:
        raise SourceImportError("请提供文档内容或可访问的来源地址")

    resolved_mime = strip_nul_and_surrogates(resolved_mime).strip().lower()[:100]
    is_pdf = (
        kind == "pdf"
        or resolved_mime == "application/pdf"
        or (kind not in {"text", "markdown"} and raw.startswith(b"%PDF"))
    )
    office_kind = None if is_pdf else sniff_office(raw, resolved_mime, filename)
    metadata: dict[str, object] = {}
    resolved_title = strip_nul_and_surrogates(title).strip()
    chunks: list[dict[str, object]]
    if office_kind is not None:
        try:
            office_sections = await run_blocking(parse_office, raw, office_kind)
        except OfficeParseError as exc:
            raise SourceImportError(str(exc)) from exc
        full_text = strip_nul_and_surrogates("\n\n".join(part.text for part in office_sections))
        if len(full_text) > MAX_SOURCE_CHARS:
            raise SourceImportError("提取后的文档超过 100 万字符限制")
        chunks = []
        for part in office_sections:
            chunks.extend(
                _chunks_for_text(
                    strip_nul_and_surrogates(part.text),
                    section=strip_nul_and_surrogates(part.title),
                    ordinal_start=len(chunks),
                )
            )
        metadata = {"format": office_kind, "sections": len(office_sections)}
        resolved_mime = MIME_BY_KIND[office_kind]
    elif is_pdf:
        if not raw.startswith(b"%PDF") and b"<html" in raw[:4096].lower():
            raise SourceImportError(
                "下载得到的是网页而不是 PDF，常见于需要登录或订阅的下载链接；"
                "请在浏览器中下载 PDF 后上传"
            )
        limits = OaPdfLimits(max_input_bytes=MAX_SOURCE_BYTES, max_total_chars=MAX_SOURCE_CHARS)
        try:
            document = await run_blocking(parse_oa_pdf, raw, limits)
        except OaPdfParseError as exc:
            raise SourceImportError(_pdf_failure(exc, limits)) from exc
        full_text = strip_nul_and_surrogates(document.text)
        chunks = []
        for section in document.sections:
            chunks.extend(
                _chunks_for_text(
                    strip_nul_and_surrogates(section.render()),
                    section=strip_nul_and_surrogates(section.title),
                    page_start=section.page_start,
                    page_end=section.page_end,
                    ordinal_start=len(chunks),
                )
            )
        metadata = {
            "page_count": document.page_count,
            "document_title": strip_nul_and_surrogates(document.title),
            "authors": [strip_nul_and_surrogates(a) for a in document.authors],
            "scholarly": document.scholarly.model_dump(mode="json") if document.scholarly else None,
        }
        if document.pages_truncated:
            # 超长 PDF 降级继续：只解析前 N 页，元数据与提示里明确写出截断范围
            metadata.update(
                source_page_count=document.source_page_count,
                pages_truncated=True,
                parse_notice=document.truncation_notice,
            )
        resolved_title = resolved_title or strip_nul_and_surrogates(document.title)
        resolved_mime = "application/pdf"
    else:
        decoded = strip_nul_and_surrogates(_decode_text(raw))
        if (
            resolved_mime in {"text/html", "application/xhtml+xml"}
            or "<html" in decoded[:1000].casefold()
        ):
            parser = _ReadableHtml()
            parser.feed(decoded)
            full_text = strip_nul_and_surrogates(parser.text())
            resolved_title = resolved_title or strip_nul_and_surrogates(parser.title())
            resolved_mime = "text/html"
        else:
            full_text = decoded
            resolved_mime = resolved_mime or "text/plain"
        if len(full_text) > MAX_SOURCE_CHARS:
            raise SourceImportError("提取后的文档超过 100 万字符限制")
        chunks = _chunks_for_text(full_text)

    if not full_text.strip() or not chunks:
        if resolved_mime == "text/html":
            raise SourceImportError(
                "网页中没有可提取的正文，可能需要登录或由脚本动态加载；"
                + _MANUAL_IMPORT
            )
        raise SourceImportError("来源中没有可提取的正文（内容为空或只有空白）")
    if doi_metadata:
        metadata = {**metadata, "doi_metadata": doi_metadata}
        resolved_title = resolved_title or strip_nul_and_surrogates(
            str(doi_metadata.get("title") or "")
        )
    resolved_title = strip_nul_and_surrogates(
        resolved_title
        or (urlsplit(resolved_url).hostname if resolved_url else "未命名来源")
        or "未命名来源"
    )
    resolved_url = strip_nul_and_surrogates(resolved_url)
    resolved_mime = resolved_mime[:100]
    notice = str(metadata.get("parse_notice") or "")
    suffix = f"（{notice}）" if notice else ""
    return PreparedSource(
        # 截断说明随标题进入资料库列表、检索来源与参考文献，取证时模型也看得到
        title=resolved_title[: 300 - len(suffix)] + suffix,
        kind=kind,
        origin_url=resolved_url,
        mime_type=resolved_mime,
        content_hash=hashlib.sha256(full_text.encode("utf-8")).hexdigest(),
        char_count=len(full_text),
        metadata=metadata,
        chunks=chunks,
    )
