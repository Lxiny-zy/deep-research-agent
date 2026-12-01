"""Shared HTTP boundary for paper material versus the shorter task instructions."""

import unicodedata
from typing import Any

from pydantic import BaseModel, Field, field_validator, model_validator

from ..workbench.contract import PAPER_TEXT_LIMIT, extract_papers
from .user_text import clean_question

QUESTION_LIMIT = 2000
_LABEL_LIMIT = 60


def _material_label(value: object) -> str:
    """A short, printable name for the default prompt; empty when unusable.

    The label only tells runs apart in the task list. It must not add a paper reference
    (arXiv id, DOI, link) to the task, which would change what the template reads.
    """
    if not isinstance(value, str):
        return ""
    line = next((item for item in value[:2000].splitlines() if item.strip()), "")
    label = " ".join(
        "".join(
            " " if char.isspace() else char
            for char in line
            if char.isspace() or not unicodedata.category(char).startswith("C")
        ).split()
    )
    label = label.replace("《", "").replace("》", "").strip()
    if len(label) > _LABEL_LIMIT:
        label = label[: _LABEL_LIMIT - 1].rstrip() + "…"
    if not any(char.isalnum() for char in label) or extract_papers(label):
        return ""
    return label


def _default_query(template: str, data: dict[str, Any], *, pasted: bool) -> str:
    verb = "评审" if template == "peerReview" else "精读"
    if pasted:
        label = _material_label(data.get("paper_text"))
        return f"请{verb}所附论文《{label}》。" if label else f"请{verb}所附论文。"
    files = data["attachments"]
    first = files[0] if isinstance(files[0], dict) else {}
    label = _material_label(first.get("filename"))
    if not label:
        return f"请{verb}上传的论文。"
    more = f"等 {len(files)} 个文件" if len(files) > 1 else ""
    return f"请{verb}上传的论文《{label}》{more}。"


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
                return {**data, "query": _default_query(template, data, pasted=True)}
            if isinstance(data.get("attachments"), list) and data["attachments"]:
                return {**data, "query": _default_query(template, data, pasted=False)}
        return data
