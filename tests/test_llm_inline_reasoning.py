"""模型输出的边界形态：思考块混进正文、JSON 夹在说明文字中、空回复、末尾逗号。"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from pydantic import BaseModel

from deep_research.llm import LLM, _InlineReasoning, extract_json
from deep_research.observability import Tracer


def test_leading_think_block_is_not_parsed_as_json():
    raw = '<think>先想想 {"draft": 1} 是否合适</think>\n{"a": 1}'
    assert extract_json(raw) == {"a": 1}


def test_closing_tag_without_opening_tag_drops_the_reasoning():
    assert extract_json('模型在想 {x}</think>{"a": 2}') == {"a": 2}


def test_fenced_json_inside_prose_and_trailing_braces():
    raw = '下面是结果：\n```json\n{"a": 1}\n```\n注意 {x} 只是说明。'
    assert extract_json(raw) == {"a": 1}
    assert extract_json('结果 {"a": 1} 补充说明里有花括号 {b}') == {"a": 1}


def test_trailing_comma_is_tolerated():
    assert extract_json('{"a": [1, 2,], "b": 3,}') == {"a": [1, 2], "b": 3}


def test_empty_reply_has_a_readable_error():
    with pytest.raises(json.JSONDecodeError, match="空回复"):
        extract_json("   ")
    with pytest.raises(json.JSONDecodeError, match="空回复"):
        extract_json("<think>只有思考</think>")


def test_top_level_array_is_not_silently_reduced_to_its_first_item():
    with pytest.raises(json.JSONDecodeError):
        extract_json('[{"a": 1}, {"a": 2}]')


def split(parts: list[str]) -> tuple[str, str]:
    splitter = _InlineReasoning()
    content, reasoning = "", ""
    for part in parts:
        c, r = splitter.feed(part)
        content, reasoning = content + c, reasoning + r
    c, r = splitter.finish()
    return content + c, reasoning + r


@pytest.mark.parametrize(
    "parts",
    [
        ["<think>推理过程</think>\n\n正文第一段"],
        ["<th", "ink>推理", "过程</th", "ink>", "\n", "正文", "第一段"],
        ["  <THINK>推理过程</think>正文第一段"],
        ["<thinking>推理过程</thinking>正文第一段"],
    ],
)
def test_streamed_think_block_is_split_across_chunk_boundaries(parts):
    content, reasoning = split(parts)
    assert content.endswith("正文第一段") and content.startswith("正文")
    assert reasoning == "推理过程"


def test_text_that_mentions_the_tag_later_is_left_alone():
    assert split(["正文提到 <think> 标签", "</think> 也照常"]) == (
        "正文提到 <think> 标签</think> 也照常",
        "",
    )
    assert split(["<", "html>页面"]) == ("<html>页面", "")
    assert split(["<thi"]) == ("<thi", "")


def test_unclosed_think_block_yields_no_content():
    assert split(["<think>一直在想", "，没有写正文"]) == ("", "一直在想，没有写正文")


class FakeStream:
    def __init__(self, parts: list[str]) -> None:
        self.parts = parts

    def __aiter__(self):
        async def iterate():
            for part in self.parts:
                yield SimpleNamespace(
                    choices=[SimpleNamespace(delta=SimpleNamespace(content=part))], usage=None
                )

        return iterate()


def fake_llm(settings, parts: list[str]) -> tuple[LLM, Tracer]:
    tracer = Tracer()
    settings.llm_api_key = "test-key"
    llm = LLM(settings, tracer)

    async def create(**kwargs):
        return FakeStream(parts)

    llm.client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    return llm, tracer


async def test_stream_routes_inline_think_to_reasoning_events(settings):
    llm, tracer = fake_llm(settings, ["<think>先", "列提纲</think>\n", "报告正文"])
    answer = "".join([part async for part in llm.stream("system", "question")])
    assert answer == "报告正文"
    reasoning = "".join(
        event.data["reasoning_delta"]
        for event in tracer.events
        if event.data and "reasoning_delta" in event.data
    )
    assert reasoning == "先列提纲"


class Answer(BaseModel):
    a: int


async def test_structured_call_with_inline_think_succeeds_first_time(settings):
    llm, _ = fake_llm(settings, ['<think>{"a": 0} 不对</think>', '{"a": 5}'])
    assert (await llm.parse("system", "user", Answer)).a == 5
