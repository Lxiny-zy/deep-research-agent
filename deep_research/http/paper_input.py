"""Shared HTTP boundary for paper material versus the shorter task instructions."""

from typing import Any

from pydantic import BaseModel, Field, field_validator, model_validator

from ..workbench.contract import PAPER_TEXT_LIMIT
from .user_text import clean_question

QUESTION_LIMIT = 2000


class PaperInput(BaseModel):
    paper_text: str | None = Field(default=None, max_length=PAPER_TEXT_LIMIT)

    @field_validator("paper_text")
    @classmethod
    def _clean_paper(cls, text: str | None) -> str | None:
        return clean_question(text, label="论文正文") if text is not None else None

    @model_validator(mode="before")
    @classmethod
    def _paper_input(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        template, paper, query = data.get("template"), data.get("paper_text"), data.get("query", "")
        if template not in ("paperRead", "peerReview"):
            if paper is not None:
                raise ValueError("只有论文精读和同行评审支持粘贴论文正文")
            return data
        if isinstance(query, str) and len(query) > QUESTION_LIMIT:
            raise ValueError("关注点限 2000 字；请将论文原文放入论文正文字段 paper_text 或上传文件")
        if isinstance(query, str) and not query.strip():
            if isinstance(paper, str) and paper.strip():
                return {
                    **data,
                    "query": "请评审所附论文。" if template == "peerReview" else "请精读所附论文。",
                }
            if isinstance(data.get("attachments"), list) and data["attachments"]:
                return {
                    **data,
                    "query": "请评审上传的论文。"
                    if template == "peerReview"
                    else "请精读上传的论文。",
                }
        return data
