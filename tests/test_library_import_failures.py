"""上传与导入的边界文件：加密、扫描件、损坏、伪装成 PDF 的网页、UTF-16 文本、取不到的链接。

失败原因要是用户能据此处理的中文说明，而不是解析器的英文报错或异常类名。
网络层用 httpx.MockTransport 替换，不产生任何真实请求。
"""

from __future__ import annotations

import httpx
import pytest

from deep_research.library import ingestion
from deep_research.library.ingestion import SourceImportError, prepare_source
from deep_research.workbench.attachments import AttachmentError, parse_attachment

fitz = pytest.importorskip("fitz")


def _pdf(text: str | None = None, *, password: str | None = None) -> bytes:
    document = fitz.open()
    page = document.new_page()
    if text:
        page.insert_text((72, 72), text)
    options = {}
    if password:
        options = {
            "encryption": fitz.PDF_ENCRYPT_AES_256,
            "owner_pw": password + "-owner",
            "user_pw": password,
        }
    data = document.tobytes(**options)
    document.close()
    return data


async def test_encrypted_pdf_explains_the_password():
    with pytest.raises(AttachmentError, match="已加密"):
        await parse_attachment(_pdf("secret body", password="pw"), "locked.pdf")


async def test_scanned_pdf_without_text_layer_suggests_ocr():
    with pytest.raises(AttachmentError, match="扫描件") as caught:
        await parse_attachment(_pdf(), "scan.pdf")
    assert "OCR" in str(caught.value)


@pytest.mark.parametrize(
    "raw",
    [b"%PDF-1.7\n\x00\x01 this is not really a pdf", b"%PDF-"],
)
async def test_corrupt_pdf_is_reported_in_plain_language(raw):
    with pytest.raises(AttachmentError) as caught:
        await parse_attachment(raw, "broken.pdf")
    message = str(caught.value)
    assert "PDF" in message and not any(word in message for word in ("invalid", "failed"))


async def test_html_saved_as_pdf_points_to_the_login_page():
    raw = b"<!DOCTYPE html><html><body>Please sign in</body></html>"
    with pytest.raises(AttachmentError, match="网页而不是 PDF"):
        await parse_attachment(raw, "paper.pdf")


async def test_utf16_text_with_bom_is_readable():
    attachment = await parse_attachment("实验结果：PSNR 为 35.2 dB".encode("utf-16"), "notes.txt")
    assert "PSNR 为 35.2 dB" in attachment.chunks[0].content


async def test_undecodable_text_names_supported_encodings():
    with pytest.raises(SourceImportError, match="UTF-8"):
        ingestion._decode_text(b"\x81\x30\xff\xff\xfe")


def _install(monkeypatch, handler) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(
        ingestion,
        "provider_http_client",
        lambda **_: httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )


@pytest.mark.parametrize(
    ("status", "words"),
    [
        (403, ("拒绝访问", "上传")),
        (404, ("不存在",)),
        (429, ("频率",)),
        (503, ("暂时不可用",)),
    ],
)
async def test_http_status_failures_are_actionable(monkeypatch, status, words):
    _install(monkeypatch, lambda _request: httpx.Response(status))
    with pytest.raises(SourceImportError) as caught:
        await prepare_source(title="", kind="url", origin_url="https://example.org/paper")
    message = str(caught.value)
    assert message.startswith("无法读取来源") and f"HTTP {status}" in message
    assert all(word in message for word in words)
    assert "HTTPStatusError" not in message


async def test_timeout_is_actionable(monkeypatch):
    def slow(_request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow")

    _install(monkeypatch, slow)
    with pytest.raises(SourceImportError, match="超时"):
        await prepare_source(title="", kind="url", origin_url="https://example.org/slow")


async def test_script_rendered_page_without_text_explains_why(monkeypatch):
    _install(
        monkeypatch,
        lambda _request: httpx.Response(
            200,
            headers={"content-type": "text/html"},
            content=b"<html><body><script>render()</script></body></html>",
        ),
    )
    with pytest.raises(SourceImportError, match="动态加载"):
        await prepare_source(title="", kind="url", origin_url="https://example.org/app")
