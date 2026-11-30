"""HTTP error metadata while preserving legacy FastAPI detail payloads."""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

_CODES = {
    400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found",
    409: "conflict", 413: "payload_too_large", 422: "invalid_request",
    429: "rate_limited", 503: "service_unavailable",
}


# 前端把 detail 渲染成「字段: 原因」；pydantic 的英文原因（String should have at
# most 2000 characters）用户看不懂也不知道该怎么改，这里换成中文说明与可操作的上限。
_FIELD_LABELS = {
    "query": "研究问题",
    "filename": "文件名",
    "data_base64": "文件内容",
    "attachments": "附件",
    "history": "对话历史",
    "dataset": "数据表",
    "template": "任务模板",
    "strategy": "研究策略",
    "tier": "研究档位",
    "tags": "标签",
    "ids": "选中的任务",
    "title": "标题",
    "request_id": "请求编号",
}


# 这些说明不含字段名，汇总成一句话时在前面补上字段
_NEEDS_FIELD = ("不能", "缺少", "至少", "最多", "需要", "取值", "格式", "类型")


def _field(loc: tuple[Any, ...] | list[Any]) -> str:
    names = [str(part) for part in loc if part not in {"body", "query", "path", "header"}]
    if not names and loc and loc[-1] == "query":
        names = ["query"]
    for name in reversed(names):
        if name in _FIELD_LABELS:
            return _FIELD_LABELS[name]
    return names[-1] if names else "请求"


def readable_validation_message(error: dict[str, Any]) -> str:
    kind = str(error.get("type", ""))
    ctx = error.get("ctx") or {}
    msg = str(error.get("msg", ""))
    if kind == "value_error":
        return msg.removeprefix("Value error, ")
    if kind == "missing":
        return "缺少必填内容"
    if kind == "string_too_short":
        minimum = ctx.get("min_length")
        return "不能为空" if minimum == 1 else f"至少需要 {minimum} 个字符"
    if kind == "string_too_long":
        return f"不能超过 {ctx.get('max_length')} 个字符，请精简后再提交"
    if kind == "too_long":
        return f"最多 {ctx.get('max_length')} 项"
    if kind == "too_short":
        return f"至少需要 {ctx.get('min_length')} 项"
    if kind in {"greater_than_equal", "greater_than"}:
        return f"不能小于{'等于' if kind == 'greater_than' else ''} {ctx.get('ge', ctx.get('gt'))}"
    if kind in {"less_than_equal", "less_than"}:
        return f"不能大于{'等于' if kind == 'less_than' else ''} {ctx.get('le', ctx.get('lt'))}"
    if kind == "literal_error":
        return f"取值无效，可选：{ctx.get('expected', '')}"
    if kind == "string_pattern_mismatch":
        return "格式不正确"
    if kind in {"int_parsing", "int_type", "float_parsing", "float_type"}:
        return "需要填写数字"
    if kind in {"string_type", "bool_type", "bool_parsing", "list_type", "dict_type"}:
        return "类型不正确"
    if kind in {"json_invalid", "model_attributes_type"}:
        return "请求内容不是有效的 JSON"
    return msg


def install_error_handlers(app: FastAPI) -> None:
    async def http_error(request: Request, exc: HTTPException) -> JSONResponse:
        payload: dict[str, Any] = {
            "detail": exc.detail,
            "code": _CODES.get(exc.status_code, "http_error"),
            "request_id": getattr(request.state, "request_id", None),
            "retryable": exc.status_code in {408, 429, 502, 503, 504},
        }
        if isinstance(exc.detail, dict):
            payload["code"] = exc.detail.get("code", payload["code"])
            if isinstance(exc.detail.get("message"), str):
                payload["message"] = exc.detail["message"]
        elif isinstance(exc.detail, str):
            payload["message"] = exc.detail
        return JSONResponse(
            jsonable_encoder(payload), status_code=exc.status_code, headers=exc.headers,
        )

    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        # Do not echo request input (which can contain provider credentials or
        # entire uploaded documents) in validation error responses.
        detail = [
            {
                **{key: error[key] for key in ("loc", "type") if key in error},
                "msg": readable_validation_message(dict(error)),
            }
            for error in exc.errors()
        ]
        message = "；".join(
            dict.fromkeys(
                f"{_field(error.get('loc', ()))}{item['msg']}"
                if item["msg"].startswith(_NEEDS_FIELD)
                else item["msg"]
                for error, item in zip(exc.errors(), detail, strict=True)
            )
        )
        return JSONResponse(status_code=422, content=jsonable_encoder({
            "detail": detail, "message": message, "code": "validation_error", "retryable": False,
            "request_id": getattr(request.state, "request_id", None),
        }))

    app.add_exception_handler(HTTPException, http_error)  # type: ignore[arg-type]
    app.add_exception_handler(RequestValidationError, validation_error)  # type: ignore[arg-type]
