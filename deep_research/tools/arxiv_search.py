"""arXiv 检索实现：预印本一侧的一手来源。

存在的理由：本项目面向的高光谱计算成像方向，重建算法一侧的工作大量首发于 arXiv，
并且 **arXiv 提供 LaTeX e-print 源码**——论文里的 benchmark 数值表在 LaTeX 里是
``\\begin{tabular}`` 结构化文本，而 PDF 表格抽取是有损的。全文解析阶段会消费这一点，
本阶段先把元数据与 abstract 接进证据链。

**XML 安全**：arXiv 返回 Atom XML，用 stdlib ``xml.etree.ElementTree`` 解析（不引入
``defusedxml``，因为本仓库用带哈希的锁文件，加依赖要重生成两个 lock）。两道防护：

1. **拒绝带 DOCTYPE 的文档**。实体声明只能出现在 DTD 里，掐掉 DOCTYPE 就掐掉了
   实体展开类攻击（billion laughs / 二次爆破）的唯一入口——这比限制展开深度更彻底，
   而正常的 arXiv 响应从不带 DOCTYPE。
2. **响应体积上限**。防的是「超大但合法」的响应把内存吃掉，与 (1) 覆盖的攻击面不同。

expat 默认不解析外部实体，因此 XXE（读本地文件 / 打内网）不在此列。
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any
from xml.etree import ElementTree

import httpx

from ..models import ScholarlyMetadata, Source
from .arxiv_fulltext import ArxivEprintFetcher, ArxivFulltextError
from .base import SearchTool, reading_question, required_sections
from .fanout import (
    SEARCH_FULLTEXT_CHARS,
    SEARCH_FULLTEXT_PAPERS,
    cap_fulltext,
    expand_leading,
)

logger = logging.getLogger(__name__)

_ENDPOINT = "https://export.arxiv.org/api/query"
_MAX_RESULTS = 50
# arXiv 单次响应正常在几十 KB 量级；1 MB 已经是极宽松的上限。
_MAX_BYTES = 1_048_576

_ATOM = "{http://www.w3.org/2005/Atom}"
_ARXIV = "{http://arxiv.org/schemas/atom}"

# 从 abs URL 尾部取版本号：.../abs/2205.10102v2 → v2
_VERSION_RE = re.compile(r"(v\d+)$")
_WHITESPACE_RE = re.compile(r"\s+")
_QUERY_TERM_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9+.-]*")
_MAX_QUERY_TERMS = 8
# arXiv API 要求连续请求至少间隔 3 秒。
_REQUEST_GAP = 3.0
# 第六轮线上（8ad53ed）：export.arxiv.org 限流（429、响应 15 秒以上）时，精读与评审的论文导入
# 一次读超时就放弃，任务 45 秒后交出空结果。点名论文的元数据请求按退避重试，遵守 Retry-After
_LOOKUP_ATTEMPTS = 3
_LOOKUP_RETRY_CAP = 30.0
_RETRYABLE_STATUS = frozenset({429, 500, 502, 503, 504})
_STOPWORDS = frozenset(
    "a an and are as at by for from in is of on or the to versus via vs with without".split()
)


def search_expressions(query: str) -> list[str]:
    """把检索式译成 arXiv 查询，先严后宽。

    ``all:a b c`` 只把第一个词限定在字段里，其余词几乎不参与匹配，线上「deep unrolling
    coded aperture」排出了循环展开和取栓手术的论文；逐词 AND 才是原意。词多时 AND
    可能一篇都没有，再放宽到前一半的词。靠前的词由检索式生成阶段排定，通常更关键。
    """
    terms = [
        term
        for term in _QUERY_TERM_RE.findall(query)
        if term.casefold() not in _STOPWORDS and term not in {"AND", "OR", "ANDNOT"}
    ][:_MAX_QUERY_TERMS]
    if len(terms) < 2:
        return [f"all:{query}"]
    joined = [" AND ".join(f"all:{term}" for term in terms)]
    if len(terms) > 3:
        joined.append(" AND ".join(f"all:{term}" for term in terms[: len(terms) // 2 + 1]))
    return joined


class ArxivFeedError(RuntimeError):
    """响应不是一份可安全解析的 arXiv Atom feed。"""


class ArxivSearch(SearchTool):
    def __init__(
        self,
        *,
        timeout: float = 30.0,
        fulltext: bool = False,
        fulltext_max_chars: int = 12_000,
        eprint_fetcher: ArxivEprintFetcher | None = None,
        request_gap: float = _REQUEST_GAP,
    ) -> None:
        self._client = httpx.AsyncClient(
            timeout=timeout,
            headers={"Accept": "application/atom+xml"},
        )
        self._fulltext = fulltext
        self._fulltext_max_chars = fulltext_max_chars
        self._request_gap = request_gap
        self._eprint_fetcher = eprint_fetcher or (
            ArxivEprintFetcher(timeout=timeout) if fulltext else None
        )

    @property
    def backend_name(self) -> str:
        return "ArxivSearch"

    async def search(self, query: str, *, max_results: int = 5) -> list[Source]:
        if max_results <= 0:
            return []
        requested = min(max_results, _MAX_RESULTS)
        found: dict[str, Source] = {}
        for attempt, expression in enumerate(search_expressions(query)):
            if attempt:
                await asyncio.sleep(self._request_gap)
            async with self._client.stream(
                "GET",
                _ENDPOINT,
                params={
                    "search_query": expression,
                    "start": 0,
                    "max_results": requested,
                    "sortBy": "relevance",
                    "sortOrder": "descending",
                },
            ) as response:
                response.raise_for_status()
                declared = response.headers.get("content-length", "").strip()
                if declared.isascii() and declared.isdigit() and int(declared) > _MAX_BYTES:
                    raise ArxivFeedError(f"arXiv 响应超过 {_MAX_BYTES} 字节上限，已拒绝解析")
                buf = bytearray()
                async for chunk in response.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > _MAX_BYTES:
                        raise ArxivFeedError(f"arXiv 响应超过 {_MAX_BYTES} 字节上限，已拒绝解析")
                raw = bytes(buf)
            for source in map(_to_source, _parse_feed(raw)):
                if source is not None:
                    found.setdefault(source.url, source)
            if len(found) >= requested:
                break
        candidates = list(found.values())
        if self._eprint_fetcher is None:
            return candidates[:requested]

        from ..source_relevance import select_fulltext_candidates

        candidates = await select_fulltext_candidates(
            candidates[:requested], query, self.backend_name,
        )

        async def expand(source: Source) -> list[Source]:
            try:
                return await self._fulltext_sources(source, query)
            except (ArxivFulltextError, RuntimeError) as exc:
                # Metadata/abstract remains a valid fallback. Full-text coverage is
                # observable in the source section field and never claimed on failure.
                logger.warning("arXiv full-text unavailable for %s: %s", source.url, exc)
                return [source]

        return await expand_leading(candidates, expand, papers=SEARCH_FULLTEXT_PAPERS)

    async def lookup(self, identifier: str) -> list[Source]:
        """按 arXiv 编号精确取一篇论文（元数据 + 可用时的全文章节）。

        检索接口是按相关性排序的开放查询，拿「这一篇」要走 ``id_list``：
        同行评审 / 论文精读的输入是用户点名的论文，不能被相关性排序换成别的工作。
        """
        ident = identifier.strip()
        if not re.fullmatch(r"\d{4}\.\d{4,5}(?:v\d+)?", ident):
            raise ArxivFeedError(f"不是有效的 arXiv 编号：{identifier!r}")
        raw = await self._lookup_feed(ident)
        entries = _parse_feed(raw)
        candidates = [source for source in map(_to_source, entries) if source is not None]
        if not candidates:
            return candidates
        if self._eprint_fetcher is not None:
            try:
                # 精读/评审要覆盖全文骨架：摘要、引言、方法、实验、结果、结论一并取回。
                return await self._eprint_fetcher.sections(
                    candidates[0], "", max_chars=self._fulltext_max_chars * 3, required=True
                )
            except (ArxivFulltextError, RuntimeError) as exc:
                logger.warning("arXiv full-text unavailable for %s: %s", candidates[0].url, exc)
        # 元数据正文就是作者摘要：标明章节，摘要翻译和章节判断才不会把它当正文
        fallback = candidates[0]
        if fallback.scholarly is not None:
            abstract = fallback.scholarly.model_copy(update={"section": "abstract"})
            fallback = fallback.model_copy(update={"scholarly": abstract})
        return [fallback]

    async def _lookup_feed(self, ident: str) -> bytes:
        from datetime import UTC, datetime
        from email.utils import parsedate_to_datetime

        for attempt in range(_LOOKUP_ATTEMPTS):
            last = attempt == _LOOKUP_ATTEMPTS - 1
            try:
                async with self._client.stream(
                    "GET", _ENDPOINT, params={"id_list": ident, "max_results": 1}
                ) as response:
                    if response.status_code not in _RETRYABLE_STATUS or last:
                        response.raise_for_status()
                        declared = response.headers.get("content-length", "").strip()
                        if declared.isascii() and declared.isdigit() and int(declared) > _MAX_BYTES:
                            raise ArxivFeedError(
                                f"arXiv 响应超过 {_MAX_BYTES} 字节上限，已拒绝解析"
                            )
                        buf = bytearray()
                        async for chunk in response.aiter_bytes():
                            buf.extend(chunk)
                            if len(buf) > _MAX_BYTES:
                                raise ArxivFeedError(
                                    f"arXiv 响应超过 {_MAX_BYTES} 字节上限，已拒绝解析"
                                )
                        return bytes(buf)
                    retry_after = response.headers.get("Retry-After", "").strip()
            except httpx.TransportError:
                if last:
                    raise
                await asyncio.sleep(self._request_gap * 2**attempt)
                continue
            wait = self._request_gap * 2**attempt
            if retry_after.isascii() and retry_after.isdigit():
                wait = max(wait, float(retry_after))
            elif retry_after:
                try:
                    deadline = parsedate_to_datetime(retry_after)
                    if deadline.tzinfo is None:
                        deadline = deadline.replace(tzinfo=UTC)
                    delta = (deadline - datetime.now(UTC)).total_seconds()
                    if delta < float("inf"):
                        wait = max(wait, max(1.0, delta))
                except (ValueError, TypeError, OverflowError):
                    pass
            await asyncio.sleep(min(_LOOKUP_RETRY_CAP, wait))
        raise AssertionError("unreachable")

    async def aclose(self) -> None:
        try:
            await self._client.aclose()
        finally:
            if self._eprint_fetcher is not None:
                await self._eprint_fetcher.aclose()

    async def _fulltext_sources(self, source: Source, query: str) -> list[Source]:
        if source.scholarly is None or not source.scholarly.work_id:
            return [source]
        query = reading_question(query)
        required = required_sections(query)
        # The selector receives only canonical section names; it ignores a required name
        # that is absent. The fetcher also keeps an abstract section when one exists.
        fetcher = self._eprint_fetcher
        if fetcher is None:
            return [source]
        budget = min(self._fulltext_max_chars, SEARCH_FULLTEXT_CHARS)
        sections = await fetcher.sections(source, query, max_chars=budget, required=required)
        return cap_fulltext(sections, query, budget)


def _parse_feed(raw: bytes) -> list[ElementTree.Element]:
    from xml.parsers import expat

    if len(raw) > _MAX_BYTES:
        raise ArxivFeedError(f"arXiv 响应超过 {_MAX_BYTES} 字节上限，已拒绝解析")
    if b"<!DOCTYPE" in raw or b"<!ENTITY" in raw:
        raise ArxivFeedError("arXiv 响应包含 DOCTYPE/ENTITY 声明，已拒绝解析")

    def _reject_doctype(*_args: object) -> None:
        raise ArxivFeedError("arXiv 响应包含 DOCTYPE/ENTITY 声明，已拒绝解析")

    checker = expat.ParserCreate()
    checker.StartDoctypeDeclHandler = _reject_doctype
    checker.EntityDeclHandler = _reject_doctype
    try:
        checker.Parse(raw, True)
        root = ElementTree.fromstring(raw)
    except ArxivFeedError:
        raise
    except (expat.ExpatError, ElementTree.ParseError) as exc:
        raise ArxivFeedError(f"arXiv 响应不是合法 XML：{exc}") from exc
    return list(root.iter(f"{_ATOM}entry"))


def _to_source(entry: ElementTree.Element) -> Source | None:
    raw_id = _text(entry.find(f"{_ATOM}id"))
    if not raw_id:
        return None
    # arXiv 的 id 用 http；统一成 https 后再进来源策略与去重，避免同一条目
    # 因协议不同被当成两个来源。
    url = _https(raw_id)
    journal_ref = _text(entry.find(f"{_ARXIV}journal_ref"))
    meta = ScholarlyMetadata(
        doi=_text(entry.find(f"{_ARXIV}doi")),
        work_id=_arxiv_work_id(raw_id),
        authors=_authors(entry),
        # arXiv 不提供结构化机构信息；留空而不是从作者串里猜。
        venue=journal_ref[:200] or "arXiv",
        year=_year(entry),
        version=_version(raw_id),
        # 取回的这份文档本身就是预印本，与「是否另有已发表版本」是两件事：
        # journal_ref 存在只说明存在期刊版，不代表这份 arXiv 记录经过评审。
        peer_reviewed=False,
        oa_pdf_url=_pdf_url(entry),
    )
    return Source(
        title=_collapse(_text(entry.find(f"{_ATOM}title")))[:200],
        url=url,
        content=_collapse(_text(entry.find(f"{_ATOM}summary"))),
        scholarly=meta,
    )


def _authors(entry: ElementTree.Element) -> list[str]:
    names: list[str] = []
    for author in entry.findall(f"{_ATOM}author"):
        name = _collapse(_text(author.find(f"{_ATOM}name")))
        if name:
            names.append(name)
    return names[:32]


def _pdf_url(entry: ElementTree.Element) -> str:
    for link in entry.findall(f"{_ATOM}link"):
        if link.get("title") == "pdf" or link.get("type") == "application/pdf":
            href = (link.get("href") or "").strip()
            if href:
                return _https(href)
    return ""


def _year(entry: ElementTree.Element) -> int | None:
    """取首次投稿年份（published），而不是 updated——版本更新不该改变发表年份。"""
    published = _text(entry.find(f"{_ATOM}published"))
    if len(published) >= 4 and published[:4].isdigit():
        return int(published[:4])
    return None


def _version(raw_id: str) -> str:
    match = _VERSION_RE.search(raw_id.rstrip("/"))
    return match.group(1) if match else ""


def _arxiv_work_id(raw_id: str) -> str:
    """去掉版本号的稳定标识：``arxiv:2205.10102``。

    刻意剥掉 ``v2``，因为同一篇论文的 v1 与 v2 是同一份工作。跨来源判独立性时
    必须把它们算成一个，否则「同一篇的两个版本」会被当成两个独立发布方。
    """
    tail = raw_id.rstrip("/").rsplit("/abs/", 1)[-1]
    return f"arxiv:{_VERSION_RE.sub('', tail)}" if tail else ""


def _https(url: str) -> str:
    return f"https://{url[len('http://') :]}" if url.casefold().startswith("http://") else url


def _collapse(value: str) -> str:
    """折叠 arXiv 为排版插入的换行与多余空格。

    这一步必须在进 ``Source.content`` 之前完成，因为逐字证据校验匹配的对象就是
    ``Source.content``：模型看到的、被哈希留证的、被校验的必须是同一份文本。
    """
    return _WHITESPACE_RE.sub(" ", value).strip()


def _text(node: Any) -> str:
    if node is None:
        return ""
    return (node.text or "").strip()
