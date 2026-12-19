"""HTTP metadata for report downloads and export gates.

These helpers sit at the HTTP boundary: they turn one assembled report
document into response headers or a client error.  Workbench routers and the
root API both consume them without importing each other.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING
from urllib.parse import quote

from fastapi import HTTPException, Request

if TYPE_CHECKING:
    from ..report.document import ReportDocument


def download_headers(run_id: str, document: ReportDocument, suffix: str) -> dict[str, str]:
    """导出下载头：ASCII 文件名兜底 + RFC 5987 ``filename*`` 带上报告标题。

    只给 ``research-<uuid>.md`` 时，用户下载一批报告后根本分不清哪份是哪份；
    带 ``filename*`` 的中文标题由浏览器 / 前端 ``downloadFilename`` 优先采用。
    """

    safe_run_id = re.sub(r"[^A-Za-z0-9._-]", "_", run_id).strip("._-")[:80] or "run"
    disposition = f'attachment; filename="research-{safe_run_id}{suffix}"'
    title = re.sub(r"^\s*#{1,6}\s+", "", document.title or document.query)
    title = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", title).strip(" ._")[:60]
    if title:
        disposition += f"; filename*=UTF-8''{quote(title + suffix, safe='')}"
    # 报告内容受鉴权保护，不允许共享缓存或磁盘缓存留存
    return {
        "Content-Disposition": disposition,
        "Cache-Control": "private, no-store",
        "X-Content-Version": document.content_version,
    }


def render_retry_token(request: Request) -> str | None:
    """Read the explicit export retry token, rejecting malformed values."""

    token = request.headers.get("x-render-retry")
    if token is not None and not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", token):
        raise HTTPException(422, "渲染重试标识无效")
    return token


def require_supported_report(document: ReportDocument) -> None:
    """Refuse a formal PDF export only for hard support failures.

    逐段支持存疑等可修订问题与交付包同级处理：照常导出并标注待核（COMPLETION_POLICY v3）。
    没有逐条分级的历史校验记录（只有 support_status）沿用旧规则拒绝。
    """

    validation = document.final_validation
    if validation is None or validation.support_status != "fail":
        return
    if validation.only_flagged:
        return
    raise HTTPException(
        409,
        {
            "code": "report_support_failed",
            "message": "正文结论依据未通过核验，暂不生成正式 PDF",
            "issues": validation.blocking_issues or validation.issues,
        },
    )
