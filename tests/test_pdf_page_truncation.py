"""PDFs over the page limit degrade to their first pages with an explicit notice."""

from __future__ import annotations

import pytest

from deep_research.library.ingestion import _chunks_for_text, prepare_source
from deep_research.tools.oa_pdf_fulltext import OaPdfLimits, PdfDocument, parse_oa_pdf
from deep_research.workbench.attachments import parse_attachment


def _long_pdf(pages: int) -> bytes:
    fitz = pytest.importorskip("fitz")
    document = fitz.open()
    for number in range(1, pages + 1):
        page = document.new_page()
        page.insert_text((50, 60), f"Page marker {number}")
    return document.tobytes()


def test_parser_keeps_the_first_pages_and_records_the_source_length():
    document = parse_oa_pdf(_long_pdf(6), OaPdfLimits(max_pages=4))
    assert document.page_count == 4 and document.source_page_count == 6
    assert document.pages_truncated
    assert "Page marker 4" in document.text and "Page marker 5" not in document.text
    assert document.truncation_notice == "PDF 共 6 页，超过单份页数上限，已截断，仅解析前 4 页"
    full = parse_oa_pdf(_long_pdf(3), OaPdfLimits(max_pages=4))
    assert not full.pages_truncated and full.truncation_notice == ""
    # Older callers construct documents without the new field.
    assert not PdfDocument(text="x", sections=()).pages_truncated


async def test_library_import_and_attachment_label_the_truncation(monkeypatch):
    import deep_research.library.ingestion as ingestion

    real = ingestion.OaPdfLimits
    monkeypatch.setattr(
        ingestion, "OaPdfLimits", lambda **kwargs: real(**kwargs, max_pages=4)
    )
    raw = _long_pdf(6)
    prepared = await prepare_source(kind="pdf", title="长报告", raw_bytes=raw)
    assert prepared.metadata["pages_truncated"] is True
    assert prepared.metadata["source_page_count"] == 6 and prepared.metadata["page_count"] == 4
    assert prepared.title == "长报告（PDF 共 6 页，超过单份页数上限，已截断，仅解析前 4 页）"

    attachment = await parse_attachment(raw, "long.pdf", "application/pdf")
    assert not attachment.truncated
    assert attachment.notice.endswith("仅解析前 4 页")
    assert attachment.summary()["notice"] == attachment.notice
    sources = attachment.sources()
    assert sources and all("仅解析前 4 页" in source.title for source in sources)
    # 只读了前几页：不能标记为完整读过的文档
    assert all(not source.document_content_hash for source in sources)


def test_chunks_drop_xml_illegal_control_characters_but_keep_layout():
    chunks = _chunks_for_text("第一行\x0b含控制符\x00\n\t缩进行\x0c结束")
    assert chunks[0]["content"] == "第一行含控制符\n\t缩进行结束"
