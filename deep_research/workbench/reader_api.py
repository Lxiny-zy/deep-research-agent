"""Serve original PDFs, explicit contextual term lookups, and visual-fidelity page translations."""

from __future__ import annotations

from typing import NoReturn

from fastapi import APIRouter, HTTPException, Request, Response

from ..blocking import run_blocking
from ..http.auth import principal_for
from .attachments import read_uploaded_pdf
from .reader import ReaderError, load_pdf
from .reader_translation import (
    ReaderPageTranslateRequest,
    ReaderPageTranslation,
    ReaderTermExplanation,
    ReaderTermRequest,
    TranslationError,
    explain_reader_term,
    translate_reader_page,
)

router = APIRouter()


def _raise_translation_http(exc: TranslationError) -> NoReturn:
    retry_after = getattr(exc, "retry_after", None)
    headers = {"Retry-After": str(retry_after)} if retry_after else None
    raise HTTPException(
        exc.status, {"code": exc.code, "message": str(exc)}, headers=headers
    ) from exc


@router.post("/reader/lookup", response_model=ReaderTermExplanation)
async def explain_selected_reader_term(
    body: ReaderTermRequest, request: Request
) -> ReaderTermExplanation:
    """Translate a selected term with its PDF context only after an explicit UI request."""
    state = request.app.state
    try:
        await state.admit_reader_lookup(request)
        return await explain_reader_term(body, state.settings, getattr(state, "catalog", None))
    except TranslationError as exc:
        _raise_translation_http(exc)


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


async def _translate_pdf_page(
    data: bytes, body: ReaderPageTranslateRequest, request: Request
) -> ReaderPageTranslation:
    state = request.app.state
    admit_fn = getattr(state, "admit_reader_translate", None)

    async def _admit() -> None:
        if admit_fn is not None:
            await admit_fn(request)

    try:
        return await translate_reader_page(
            data,
            body,
            state.settings,
            getattr(state, "catalog", None),
            principal_id=principal_for(request).id,
            admit=_admit if admit_fn is not None else None,
        )
    except TranslationError as exc:
        _raise_translation_http(exc)


def _pdf_response(data: bytes, document_id: str, *, standalone: bool = False) -> Response:
    return Response(
        content=data,
        media_type="application/pdf",
        headers={
            "Cache-Control": "private, no-store" if standalone else "private, max-age=3600",
            "Vary": "Authorization, X-API-Key",
            "Content-Disposition": f'inline; filename="{document_id}.pdf"',
            "Content-Security-Policy": "default-src 'none'",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/runs/{run_id}/reader/{document_id}/pdf")
async def get_reader_pdf(run_id: str, document_id: str, request: Request) -> Response:
    """原版 PDF：只接受该任务登记过的文档；归属由鉴权依赖按 run_id 校验。"""
    return _pdf_response(await _run_pdf(request, run_id, document_id), document_id)


@router.post(
    "/runs/{run_id}/reader/{document_id}/translation",
    response_model=ReaderPageTranslation,
)
async def translate_run_reader_page(
    run_id: str,
    document_id: str,
    body: ReaderPageTranslateRequest,
    request: Request,
) -> ReaderPageTranslation:
    """按页提取原版 PDF 空间版面并执行视觉保真对照翻译（显式触发）。"""
    data = await _run_pdf(request, run_id, document_id)
    return await _translate_pdf_page(data, body, request)


@router.get("/reader/uploads/{document_id}/pdf")
async def get_uploaded_reader_pdf(document_id: str, request: Request) -> Response:
    """读取本人上传的原版，不创建研究任务。"""
    return _pdf_response(await _own_upload(request, document_id), document_id, standalone=True)


@router.post(
    "/reader/uploads/{document_id}/translation",
    response_model=ReaderPageTranslation,
)
async def translate_uploaded_reader_page(
    document_id: str,
    body: ReaderPageTranslateRequest,
    request: Request,
) -> ReaderPageTranslation:
    """对本人上传的独立 PDF 执行按页版面对照翻译（显式触发，不创建研究任务）。"""
    data = await _own_upload(request, document_id)
    return await _translate_pdf_page(data, body, request)
