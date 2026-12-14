"""Resolve explicit prose-length instructions once, before creating the checkpoint."""

from __future__ import annotations

import re
import unicodedata
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, PositiveInt, model_validator

LengthKind = Literal["template", "target", "minimum", "maximum", "range"]


class BodyLengthRule(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)

    kind: LengthKind
    lower: PositiveInt | None = None
    upper: PositiveInt | None = None
    unit: Literal["字", "词"] = "字"

    @model_validator(mode="after")
    def check_bounds(self) -> Self:
        if self.kind in {"target", "minimum", "range"} and self.lower is None:
            raise ValueError("missing body length")
        if (self.kind in {"maximum", "range"}) != (self.upper is not None):
            raise ValueError("invalid upper bound")
        if self.lower and (self.kind == "maximum" or (self.upper and self.upper < self.lower)):
            raise ValueError("invalid lower bound")
        return self

    def instruction(self) -> str:
        if self.kind == "template":
            return f"正文不少于约 {self.lower} 字。" if self.lower else ""
        if self.kind == "range":
            return f"正文控制在 {self.lower} 至 {self.upper} {self.unit}。"
        if self.kind == "maximum":
            return f"正文不超过 {self.upper} {self.unit}。"
        prefix = "不少于" if self.kind == "minimum" else "约"
        return f"正文{prefix} {self.lower} {self.unit}。"


# Deliberately limit parsing to instructions. A quoted requirement, pasted source or
# a word limit on a component cannot replace the task's overall length contract.
_MATERIAL = re.compile(
    r"(?:参考材料|原始材料|材料(?:如下)?|原文|附件(?:摘录)?|摘录|引文|示例|"
    r"\b(?:source(?: material)?|excerpt|example|quoted text))\s*:",
    re.I,
)
_QUOTED = re.compile(
    r"```.*?(?:```|\Z)|`[^`\n]*`|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"
    r'"[^"\n]*"|'
    r"(?<!\w)'[^'\n]*'(?!\w)|^[ \t]*>[^\n]*",
    re.M | re.S,
)
_CLAUSE = re.compile(r"[。;!?\n]|(?<!\d),|,(?!\d{3})|\.(?=\s|$)")
_COMPONENT = re.compile(
    r"摘要|标题|引言|前言|结论|各章|每|章节|第.{1,4}[章节]|[一二三四五六七八九十]节|"
    r"部分|段落|小节|图注|附录|原文|原稿|原报告|材料|例文|摘录|原论文|这篇|该文|投稿要求|"
    r"\b(?:abstract|introduction|conclusion|section|chapter|paragraph|caption|appendix|"
    r"excerpt|source|original|quoted|each|per)\b",
    re.I,
)
_TRANSFORM = re.compile(
    r"(?:整理|改写|编写|撰写|浓缩|压缩|总结|概括|改编)(?:为|成)|^(?:请|帮我)?用"
)
_INPUT_OBJECT = re.compile(
    r"(?:附件|上传的?|所给|所附|提供的)(?:里|中)?(?:的)?(?:论文|报告|文稿|文章)|"
    r"\b(?:asked|required|instructed|told|assigned)\b.{0,60}\bto (?:write|prepare|draft)\b|"
    r"\b(?:summari[sz]e|read|analy[sz]e|examine|translate|review)\s+(?:this|the|an?|that)$|"
    r"\b(?:about|of|on)\s+(?:this|the|an?|that)$",
    re.I,
)
_REQUEST = re.compile(
    r"正文|全文|篇幅|总字数|字数|全篇|报告|综述|简报|撰写|写|生成|输出|控制在|限制在|"
    r"\b(?:main (?:text|body)|body|full text|report|review|brief|essay|word count|length|"
    r"write|draft|produce|compose|prepare|deliver|output|keep|limit)\b",
    re.I,
)
_NEGATED = re.compile(
    r"不要求|不必|别限制|无需|不需要|不要(?!超过|少于|低于|多于)|不限|"
    r"\b(?:do not|don't|no need to|without)\s+(?:limit|restrict|require|write)",
    re.I,
)
_NUMBER = r"(?:[0-9]{1,3}(?:,[0-9]{3}){1,2}|[0-9]{1,7})"
_UNIT = r"字(?!节|符)|词|words?\b"
_SIZE = re.compile(
    rf"(?<![\d.,])(?P<first>{_NUMBER})"
    rf"(?:\s*(?P<first_unit>{_UNIT})?\s*(?:至|到|[-–—~]|to|and)\s*(?P<last>{_NUMBER}))?"
    rf"\s*[-‐‑]?\s*(?P<unit>{_UNIT})",
    re.I,
)
_MAXIMUM = re.compile(
    r"(?:不(?:得|要)?(?:超过|多于|高于)|至多|最多|限|上限(?:为)?|≤|"
    r"\b(?:at most|no more than|not exceed(?:ing)?|up to|maximum(?: of)?|limit(?:ed)? to))\s*$",
    re.I,
)
_MINIMUM = re.compile(
    r"(?:不(?:得|要)?(?:少于|低于)|至少|最少|下限(?:为)?|≥|"
    r"\b(?:at least|no (?:less|fewer) than|minimum(?: of)?))\s*$",
    re.I,
)


def _parse_clause(clause: str) -> BodyLengthRule | None:
    clause = re.sub(r"\((?:不?含|包括|不包括)摘要\)", "", clause)
    match = _SIZE.search(clause)
    if not match or _NEGATED.search(clause):
        return None
    before = clause[: match.start()].strip()
    after = clause[match.end() :].strip()
    # In “把材料整理成 … 字的报告” the preceding material is the input object.
    scope = _TRANSFORM.split(before)[-1]
    if _COMPONENT.search(scope) or _COMPONENT.search(after) or _INPUT_OBJECT.search(scope):
        return None
    if not _REQUEST.search(clause) and not re.fullmatch(
        r"(?:约|大约|至少|最少|不少于|不超过|最多|about|around|at least|at most)?", scope, re.I
    ):
        return None
    if _SIZE.search(after) or re.match(r"(?:的)?总结段", after):
        return None
    unit: Literal["字", "词"] = "字" if match["unit"] == "字" else "词"
    first = int(match["first"].replace(",", ""))
    if first <= 0:
        return None
    if match["last"]:
        if match["first_unit"] and (match["first_unit"] == "字") != (unit == "字"):
            return None
        last = int(match["last"].replace(",", ""))
        if last < first:
            return None
        return BodyLengthRule(kind="range", lower=first, upper=last, unit=unit)
    before = re.sub(r"(?:撰写|写作|写|输出|生成|达到|为|:)$", "", before).rstrip()
    if _MAXIMUM.search(before) or re.match(r"(?:以内|以下|之内|maximum\b|or less\b)", after, re.I):
        return BodyLengthRule(kind="maximum", upper=first, unit=unit)
    if _MINIMUM.search(before) or re.match(r"(?:以上|起|minimum\b|or more\b)", after, re.I):
        return BodyLengthRule(kind="minimum", lower=first, unit=unit)
    if re.search(r"(?:\bunder|\bless than|\bfewer than|少于|低于|<)$", before, re.I):
        return BodyLengthRule(kind="maximum", upper=first - 1, unit=unit) if first > 1 else None
    if re.search(r"(?:\bover|\bmore than|超过|多于|>)$", before, re.I):
        return BodyLengthRule(kind="minimum", lower=first + 1, unit=unit)
    return BodyLengthRule(kind="target", lower=first, unit=unit)


def resolve_body_length(instructions: str, template_minimum: int) -> BodyLengthRule:
    """Use the template if there is no single unambiguous whole-document request."""
    text = _QUOTED.sub(" ", unicodedata.normalize("NFKC", instructions))
    text = _MATERIAL.split(text, maxsplit=1)[0]
    rules: set[BodyLengthRule] = set()
    for part in _CLAUSE.split(text):
        # A clause can supply both bounds, e.g. “正文至少 … 字且不超过 … 字”.
        parts = re.split(r"(?<=[字词])\s*(?:并且|并|且)(?=不|至|最)", part, maxsplit=1)
        if rule := _parse_clause(parts[0].strip()):
            rules.add(rule)
            if len(parts) == 2 and (second := _parse_clause(parts[1].strip())):
                rules.add(second)
    if len(rules) == 1:
        return rules.pop()
    if len(rules) == 2 and {r.kind for r in rules} == {"minimum", "maximum"}:
        low, high = sorted(rules, key=lambda r: r.lower is None)
        if low.unit == high.unit and low.lower and high.upper and low.lower <= high.upper:
            return BodyLengthRule(kind="range", lower=low.lower, upper=high.upper, unit=low.unit)
    return BodyLengthRule(kind="template", lower=template_minimum or None)
