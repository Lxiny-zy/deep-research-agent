"""检索接口的边界：超长检索式、空检索式、Brave 摘要里的高亮标签与 HTML 实体。"""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from deep_research.tools import tavily_search
from deep_research.tools.base import MAX_QUERY_CHARS, bounded_query
from deep_research.tools.brave_search import BraveSearch
from deep_research.tools.tavily_search import TavilySearch


def test_short_queries_only_collapse_whitespace():
    assert bounded_query("  CASSI \n 重建   方法 ") == "CASSI 重建 方法"


def test_long_english_query_is_cut_at_a_word_boundary():
    query = " ".join(["hyperspectral"] * 60)
    bounded = bounded_query(query)
    assert len(bounded) <= MAX_QUERY_CHARS
    assert bounded.split() == ["hyperspectral"] * len(bounded.split())


def test_long_chinese_query_prefers_a_clause_boundary():
    clause = "比较深度展开网络在编码孔径光谱成像中的重建精度"
    bounded = bounded_query("，".join([clause] * 30))
    assert len(bounded) <= MAX_QUERY_CHARS
    assert bounded.endswith(clause)


class _FakeTavily:
    def __init__(self) -> None:
        self.queries: list[str] = []

    async def search(self, query: str, **kwargs: Any) -> Any:
        self.queries.append(query)
        return {"results": []}


async def test_tavily_never_receives_an_over_long_or_empty_query(monkeypatch):
    fake = _FakeTavily()
    monkeypatch.setattr(tavily_search, "AsyncTavilyClient", lambda api_key: fake)
    tool = TavilySearch("tvly-test-key")
    await tool.search("长问题" * 300)
    assert await tool.search("   \n ") == []
    assert len(fake.queries) == 1 and len(fake.queries[0]) <= MAX_QUERY_CHARS


async def test_brave_snippets_are_plain_text():
    payload = {
        "web": {
            "results": [
                {
                    "title": "Snapshot <strong>CASSI</strong> &amp; DOE",
                    "url": "https://a.com/1",
                    "description": (
                        "The <strong>PSNR</strong> reached 35.2 dB &#x27;on CAVE&#x27; &lt;5%"
                    ),
                }
            ]
        }
    }
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.params["q"])
        return httpx.Response(200, json=payload)

    tool = BraveSearch("b-key")
    tool._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        sources = await tool.search("q " * 400)
    finally:
        await tool.aclose()
    assert sources[0].title == "Snapshot CASSI & DOE"
    assert sources[0].content == "The PSNR reached 35.2 dB 'on CAVE' <5%"
    assert len(seen[0]) <= MAX_QUERY_CHARS


@pytest.mark.parametrize("query", ["", "  "])
async def test_brave_skips_empty_queries_without_a_request(query):
    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover - must not run
        raise AssertionError("no request expected")

    tool = BraveSearch("b-key")
    tool._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        assert await tool.search(query) == []
    finally:
        await tool.aclose()
