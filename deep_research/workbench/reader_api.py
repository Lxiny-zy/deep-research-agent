"""Serve the same bilingual reader for a run document or a principal's own PDF upload."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, Response

from ..blocking import run_blocking
from ..http.auth import principal_for
from .attachments import read_uploaded_pdf
from .qa_admission import QaLimits
from .reader import ReaderError, load_pdf
from .reader_translation import ReaderPageTranslation, ReaderTranslationRequest, TranslationPages
from .translation_page import TranslationError, check_source, page_blocks

router = APIRouter()


async def _run_pdf(request: Request, run_id: str, document_id: str) -> bytes:
    detail = await request.app.state.repo.get_run(run_id)
    if detail is None:
        raise HTTPException(404, "run not found")
    try:
        return await load_pdf(detail, document_id, request.app.state.settings)
    except ReaderError as exc:
        raise HTTPException(404, {"code": "pdf_unavailable", "message": str(exc)}) from exc


async def _own_upload(request: Request, document_id: str) -> bytes:
    data = await run_blocking(
        read_uploaded_pdf, request.app.state.settings, principal_for(request).id, document_id
    )
    if data is None:
        raise HTTPException(404, {"code": "pdf_unavailable", "message": "找不到这份上传的 PDF。"})
    return data


def _pdf_response(data: bytes, document_id: str, *, standalone: bool = False) -> Response:
    return Response(
        content=data,
        media_type="application/pdf",
        headers={
            "Cache-Control": "private, no-store" if standalone else "private, max-age=3600",
            "Vary": "Authorization, X-API-Key" if standalone else "Authorization",
            "Content-Disposition": f'inline; filename="{document_id}.pdf"',
            "Content-Security-Policy": "default-src 'none'",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/runs/{run_id}/reader/{document_id}/pdf")
async def get_reader_pdf(run_id: str, document_id: str, request: Request) -> Response:
    """原版 PDF：只接受该任务登记过的文档；归属由鉴权依赖按 run_id 校验。"""
    return _pdf_response(await _run_pdf(request, run_id, document_id), document_id)


@router.get("/reader/uploads/{document_id}/pdf")
async def get_uploaded_reader_pdf(document_id: str, request: Request) -> Response:
    """读取本人上传的原版，不创建研究任务。"""
    return _pdf_response(await _own_upload(request, document_id), document_id, standalone=True)


async def _translate_page(
    request: Request, scope: str, document_id: str, body: ReaderTranslationRequest, data: bytes
) -> ReaderPageTranslation:
    from .reader_translation import translate_blocks

    state = request.app.state
    settings = state.settings
    try:
        # Authenticate the source and confirm its current bytes even on a cache hit.
        await run_blocking(check_source, data, body.source_sha256)

        async def translate() -> ReaderPageTranslation:
            await state.admit_reader_translation(request)
            blocks = await run_blocking(page_blocks, data, body.page)
            return await translate_blocks(blocks, body, settings, getattr(state, "catalog", None))

        pages = getattr(state, "reader_translation_pages", None)
        if not isinstance(pages, TranslationPages):
            pages = state.reader_translation_pages = TranslationPages()
        key = (principal_for(request).id, scope, document_id, body.source_sha256, body.page)
        limits = QaLimits.from_settings(settings)
        return await pages.get(
            key, translate, active=limits.active, per_owner=limits.active_per_owner
        )
    except TranslationError as exc:
        raise HTTPException(exc.status, {"code": exc.code, "message": str(exc)}) from exc


@router.post("/runs/{run_id}/reader/{document_id}/translation")
async def translate_reader_page(
    run_id: str, document_id: str, body: ReaderTranslationRequest, request: Request
) -> ReaderPageTranslation:
    """按需翻译当前原版的一页。沿用 run 属主与研究权限，不接受上传的任意文本。"""
    return await _translate_page(
        request, run_id, document_id, body, await _run_pdf(request, run_id, document_id)
    )


@router.post("/reader/uploads/{document_id}/translation")
async def translate_uploaded_page(
    document_id: str, body: ReaderTranslationRequest, request: Request
) -> ReaderPageTranslation:
    """只翻译本人上传 PDF 的指定物理页，不执行精读工作流。"""
    return await _translate_page(
        request, "", document_id, body, await _own_upload(request, document_id)
    )
