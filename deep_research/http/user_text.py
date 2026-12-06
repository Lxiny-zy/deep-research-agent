"""用户输入文本的入口规整：去掉看不见的控制字符，拦下空白或只有符号的问题。

控制字符从粘贴的 PDF、网页、终端里带进来：NUL 会让 PostgreSQL 拒绝写入（500），
\\x0b 之类会让 PPTX/DOCX 导出时报非法 XML 字符，双向文字控制符会让界面显示顺序错乱。
这些字符对研究问题没有意义，在入口去掉即可；换行与制表符保留。
"""

from __future__ import annotations

import re
from collections.abc import Mapping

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


PROVIDER_STATUS_MESSAGES: dict[int, str] = {
    401: "供应商凭据无效或已过期，请检查或更换 API Key",
    402: "供应商账户余额不足，请充值或更换 API Key",
    403: "供应商凭据无权访问该模型或接口，请检查权限或更换 API Key",
    429: "供应商凭据正在限流或冷却，请稍后重试",
}


def format_model_keys_unavailable(profile_id: str, statuses: Mapping[int, str]) -> str:
    """Format a user-facing summary when every key in a model profile is unavailable."""
    values = {str(status) for status in statuses.values()}
    active_failures = values - {"disabled"}
    label = f"模型档案 {profile_id}" if profile_id else "当前模型档案"
    if values and not active_failures:
        return f"{label}的全部 API Key 均已手动停用，请在模型设置中启用或补充可用 Key"
    if active_failures == {"payment_required"}:
        return f"{label}的可用 API Key 均余额不足（HTTP 402），请充值或更换 API Key"
    if active_failures == {"invalid"}:
        return f"{label}的可用 API Key 均已失效或鉴权失败（HTTP 401），请检查或更换 API Key"
    if active_failures == {"limited"}:
        return f"{label}的可用 API Key 均正在限流冷却（HTTP 429），请稍后重试"
    return (
        f"{label}的全部 API Key 均不可用（鉴权失败、余额不足或已停用），"
        "请检查、充值或启用可用 Key"
    )


def provider_error_message(exc: BaseException) -> str | None:
    """Map provider status errors (including HTTP 402 and exhausted key pools) to clear text."""
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        statuses = getattr(current, "statuses", None)
        if isinstance(statuses, Mapping) and statuses:
            profile_id = str(getattr(current, "profile_id", "") or "")
            return format_model_keys_unavailable(profile_id, statuses)
        status = getattr(current, "status_code", None)
        if not isinstance(status, int):
            response = getattr(current, "response", None)
            status = getattr(response, "status_code", None)
        if isinstance(status, int) and status in PROVIDER_STATUS_MESSAGES:
            return PROVIDER_STATUS_MESSAGES[status]
        current = current.__cause__ or current.__context__
    return None
