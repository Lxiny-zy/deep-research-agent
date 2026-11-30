"""Long user text in workbench/library requests loses invisible control characters."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from deep_research.library.api import CreateCorpusRequest, ImportSourceRequest, UpdateProjectRequest
from deep_research.workbench.api import AttachmentUpload, ContractPreviewRequest
from deep_research.workbench.qa_api import AskRequest, CreateConversation


def test_contract_preview_query_drops_control_characters_and_keeps_layout():
    body = ContractPreviewRequest(template="paperRead", query="标题\x00\n\t正文\x0b第二段\r\n结束")
    assert body.query == "标题\n\t正文第二段\n结束"
    with pytest.raises(ValidationError):
        ContractPreviewRequest(template="paperRead", query="\x00\x0b")


def test_other_text_requests_are_cleaned():
    assert AskRequest(query="什么是\x0bCASSI？").query == "什么是CASSI？"
    with pytest.raises(ValidationError):
        AskRequest(query="\x00 ")
    assert CreateConversation(title="会话\x00一").title == "会话一"
    assert AttachmentUpload(filename="a\x00.pdf", data_base64="QQ==").filename == "a.pdf"
    source = ImportSourceRequest(
        corpus_id="c", kind="text", title="题\x1b目", text="第一行\x0c\n第二行"
    )
    assert (source.title, source.text) == ("题目", "第一行\n第二行")
    assert CreateCorpusRequest(name="库", description="说\x00明").description == "说明"
    assert UpdateProjectRequest(name="项目", description=None).description is None
