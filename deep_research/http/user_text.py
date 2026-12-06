"""用户输入文本的入口规整：去掉看不见的控制字符，拦下空白或只有符号的问题。

控制字符从粘贴的 PDF、网页、终端里带进来：NUL 会让 PostgreSQL 拒绝写入（500），
\\x0b 之类会让 PPTX/DOCX 导出时报非法 XML 字符，双向文字控制符会让界面显示顺序错乱。
这些字符对研究问题没有意义，在入口去掉即可；换行与制表符保留。
"""

from __future__ import annotations

import re

_INVISIBLE = re.compile(
    "[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u200b\u2060\ufeff\u202a-\u202e\u2066-\u2069\ud800-\udfff\ufffe\uffff]"
)


def strip_nul_and_surrogates(value: str) -> str:
    """Drop NUL bytes and lone UTF-16 surrogates / non-characters that break UTF-8 or PostgreSQL."""
    return re.sub(r"[\x00\ud800-\udfff\ufffe\uffff]", "", value)


def clean_user_text(value: str) -> str:
    """Normalize newlines and drop invisible control characters; trim the ends."""
    text = value.replace("\r\n", "\n").replace("\r", "\n")
    text = text.replace(" ", "\n").replace(" ", "\n")
    return _INVISIBLE.sub("", text).strip()


def clean_question(value: str, *, label: str = "研究问题") -> str:
    """A question must keep at least one letter, digit or CJK character."""
    text = clean_user_text(value)
    if not text:
        raise ValueError(f"{label}不能为空，请写出要研究的内容")
    if not any(char.isalnum() for char in text):
        raise ValueError(f"{label}只有标点或符号，请写出要研究的对象或问题")
    return text
