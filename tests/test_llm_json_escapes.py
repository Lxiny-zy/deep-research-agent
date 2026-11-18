"""模型在 JSON 字符串里照抄公式时的反斜杠：解析前补全，不靠重新生成。"""

from __future__ import annotations

import json

import pytest
from pydantic import BaseModel

from deep_research.config import Settings
from deep_research.llm import LLM, extract_json
from deep_research.observability import Tracer


def raw(value: str) -> str:
    """模型写出的 JSON 原文：字符串内容照抄 ``value``，反斜杠没有转义。"""
    return '{"q": "' + value + '"}'


@pytest.mark.parametrize(
    "value",
    [
        # 合法转义：此前被静默读成制表符、换页、退格、换行、回车
        r"步长 \tau_k 与 \theta",
        r"卷积核 $3\times3$，\text{PSNR}",
        r"\frac{a}{b} 与 \tfrac{1}{2}",
        r"\beta 与 \begin{aligned} x \end{aligned}，\boldsymbol{x}，\bar{x}",
        r"\nabla f(\mathbf{x})，\rho 与 \left( x \right)",
        r"x \rightarrow y，\tilde{x}，x^\top",
        # 非法转义：此前整次输出解析失败
        r"\alpha_k、\mathbf{x}_k、\sigma、\lambda、\Phi、\cdot、\hat{x}、\ell_1",
        r"\underline{x} 与 \uparrow",
        # 短命令：后面紧跟公式记号
        r"$\nu_k$、$a \neq\rho$、$x \to\infty$、$\tan(\theta)$、$\not\in$",
        r"C:\Users\data\paper.pdf",
    ],
)
def test_single_backslash_commands_survive_parsing(value):
    assert extract_json(raw(value)) == {"q": value}


@pytest.mark.parametrize(
    ("written", "meant"),
    [
        # 写对的转义照常解析，不会被补成四个反斜杠
        (r"\\tau_k 与 \\alpha", r"\tau_k 与 \alpha"),
        (r"第一行\n第二行\t缩进", "第一行\n第二行\t缩进"),
        (r"他说：\"可以\"，路径 a\/b", '他说："可以"，路径 a/b'),
        (r"\u4e2d\u6587", "中文"),
        # 换行后是普通内容：行首的变量 u、e，缩写 eq.，单词 an、not
        (r"结论如下：\nu 表示位移，\ne 为自然常数", "结论如下：\nu 表示位移，\ne 为自然常数"),
        (r"见下式\neq. (3) 给出", "见下式\neq. (3) 给出"),
        (r"a\tan apple\nnot found", "a\tan apple\nnot found"),
        (r"表头\tname\tright\nrow", "表头\tname\tright\nrow"),
    ],
)
def test_real_escapes_and_plain_words_are_left_alone(written, meant):
    assert extract_json(raw(written)) == {"q": meant}


def test_code_fence_and_surrounding_text_still_work():
    assert extract_json('```json\n{"a": "\\\\tau"}\n```') == {"a": "\\tau"}
    assert extract_json("好的：" + raw(r"\alpha") + " 完毕") == {"q": r"\alpha"}
    with pytest.raises(json.JSONDecodeError):
        extract_json('{"a": }')


class Quote(BaseModel):
    q: str


async def test_structured_call_keeps_a_copied_formula_without_a_second_request(monkeypatch):
    """逐字摘录里的公式命令既不触发重试，也不变成控制字符。"""
    llm = LLM(Settings(llm_api_key="k", llm_model="m"), Tracer())
    quote = r"the step size \tau_k and \alpha_k follow \frac{1}{L}"
    calls = []

    async def once(system, user, temperature, **options):
        calls.append(user)
        return raw(quote)

    monkeypatch.setattr(llm, "_complete_once", once)
    result = await llm.parse("system", "user", Quote)

    assert result.q == quote
    assert len(calls) == 1
    assert not any(ord(char) < 32 for char in result.q)
