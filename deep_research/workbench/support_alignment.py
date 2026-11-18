"""Reject obvious mismatches in selected evidence; semantic review remains required."""

from __future__ import annotations

import re
import unicodedata
from typing import Any

from .delivery.math_markdown import replace_citations
from .support_numbers import normalize_scientific_numbers

_CITATIONS = re.compile(r"\[(\d+(?:\s*[,，]\s*\d+)*)\]")
_CITATION_GROUP = re.compile(r"\[\d+(?:\s*[,，]\s*\d+)*\](?:\s*\[\d+(?:\s*[,，]\s*\d+)*\])*")
_NAMES = re.compile(
    r"(?<![A-Za-z0-9\\])(?:[A-Z]{2,}[A-Za-z0-9]*|[A-Z][A-Za-z0-9]{2,})(?:\+\+)?"
)
_ORDINARY = frozenset(
    "the this these those each all using from with without where when which while "
    "however therefore hence for and but not our figure fig table equation eq "
    "claim evidence original summary introduction methods method results result "
    "discussion conclusion conclusions limitation limitations data note given "
    "according abstract appendix section chapter performance accuracy training optimization "
    "classification prediction evaluation comparison experimental experiment overall average "
    "total sample group method model network algorithm input output paragraph slide page".split()
)
_NAME_ALIASES = {
    "hsi": ("hyperspectral imaging", "高光谱成像"),
    "admm": ("alternating direction method of multipliers", "交替方向乘子法"),
    "mcfa": ("multispectral color filter array", "多光谱彩色滤波阵列"),
    "pnp": ("plug-and-play", "plug and play", "即插即用"),
    "deep unfolding": (
        "deep unrolling", "unfolding", "unrolling", "unfolded", "unrolled", "深度展开",
    ),
}
# Chinese terms whose English names appear in quotes. They only let a quote
# anchor the sentence; they never make an otherwise anchor-free sentence require one.
_TRANSLATED_NAMES = {"深度展开": "deep unfolding", "展开网络": "deep unfolding", "即插即用": "pnp"}


def _names(text: str, evidence: list[dict[str, Any]]) -> set[str]:
    text = unicodedata.normalize("NFKC", replace_citations(text, lambda _: ""))
    names = {match[0].casefold() for match in _NAMES.finditer(text)} - _ORDINARY
    # Explicit extraction entities also cover non-Latin proper names without
    # treating arbitrary Chinese word overlap as evidence support. A Latin
    # entity must be a whole word: entity "A" is not named by "coverage".
    folded = text.casefold()
    for record in evidence:
        entity = record.get("entity")
        if (
            isinstance(entity, str)
            and entity.strip()
            and re.search(
                r"(?<![a-z0-9])" + re.escape(entity.casefold()) + r"(?![a-z0-9])", folded
            )
        ):
            names.add(entity.casefold())
    return names


def _contains(text: str, name: str) -> bool:
    # 原文常写复数（the HSIs、CASSIs），正文写单数「HSI」仍是同一专名
    return any(
        re.search(r"(?<![a-z0-9])" + re.escape(alias) + r"s?(?![a-z0-9])", text) is not None
        for alias in (name, *_NAME_ALIASES.get(name, ()))
    )


_INDEX_RANGE = re.compile(
    r"(?<![A-Za-z0-9_])[a-zA-Z]\s*=\s*(?P<start>[01](?:\s*,\s*[1-3])*)\s*,\s*"
    r"(?=(?:\\[lc]?dots|\\ldots|…|\.\.\.)\s*,)"
)


def _numeric_text(text: str) -> str:
    from ..report.validation import _citation_text

    text = normalize_scientific_numbers(text)
    text = re.sub(r"(?m)^\s*#{1,6}\s+", "", text)
    # Additional document-position labels, not observations or measured values.
    labels = r"\b(?:paragraph|section|chapter|slide|page)\s+\d+(?:\.\d+)*\b|第\s*\d+\s*页"
    for match in reversed(list(re.finditer(labels, _citation_text(text), re.I))):
        text = text[: match.start()] + " " * len(match[0]) + text[match.end() :]
    # 「i = 1,\dots,12」「k=1,2,…,K」：下标的起点与列举是记号，只有上界仍需依据
    for match in reversed(list(_INDEX_RANGE.finditer(text))):
        text = text[: match.start("start")] + " " * len(match["start"]) + text[match.end("start") :]
    # 遮盖公式或标签留下的行首空白会让 Markdown 把整句当作缩进代码块，其中的 [4] 不再被认作
    # 引用而被当成数值；正文段落的行首缩进没有含义，取数前去掉
    return re.sub(r"(?m)^[ \t]+", "", text)


def _segments(text: str) -> list[str]:
    from ..report.validation import _citation_text

    # Keep consecutive [1][2] as a joint scope, but do not let the next
    # assertion borrow it merely because a conjunction replaced punctuation.
    boundaries = [0, *(m.end() for m in _CITATION_GROUP.finditer(_citation_text(text))), len(text)]
    parts = [
        part
        for start, end in zip(boundaries, boundaries[1:], strict=False)
        for part in re.split(r"[。！？；\n]|(?<!\d)\.(?=\s|$)", text[start:end])
        if part.strip(" ,，.;；")
    ]
    sentences: list[str] = []
    for part in parts:
        # Citations after sentence-final punctuation still bind that sentence.
        if sentences and not replace_citations(part, lambda _: "").strip():
            sentences[-1] += " " + part
        else:
            sentences.append(part)
    expanded: list[str] = []
    for sentence in sentences:
        # A coordinated list may cite a named model, a derivation and unnamed
        # implementation details together. Keep the same printed citations on
        # each listed assertion instead of requiring every source excerpt to
        # repeat the proper names from the other assertions.
        masked = _citation_text(sentence)
        separators = [match.start() for match in re.finditer("、", masked)]
        if len(separators) < 2:
            expanded.append(sentence)
            continue
        citations = "".join(match[0] for match in _CITATION_GROUP.finditer(masked))
        if not citations:
            expanded.append(sentence)
            continue
        starts, ends = [0, *[at + 1 for at in separators]], [*separators, len(sentence)]
        for start, end in zip(starts, ends, strict=True):
            clause = sentence[start:end].strip()
            expanded.append(clause if _CITATIONS.search(clause) else clause + " " + citations)
    return expanded


def numeric_fact(text: str) -> bool:
    """A cited numerical assertion cannot be exempted as report layout.

    Explicit questions, proposals and subjective scores remain reviewable as
    non-factual. This guard is not a general natural-language fact classifier.
    """
    from ..report.validation import _citation_text, _numbers

    for segment in _segments(text):
        if not _CITATIONS.search(_citation_text(segment)):
            continue
        # A proposal in an adjacent clause must not exempt a numerical fact.
        # Strip citation groups first and retain thousands separators.
        for clause in re.split(
            r"(?<!\d)[,，]|[,，](?!\d)", replace_citations(segment, lambda _: "")
        ):
            if re.search(
                r"是否|能否|建议|考虑|主观|评分\s*[:：]|如果|假设"
                r"|\b(?:whether|should|recommend|suggest|if|assuming)\b",
                _citation_text(clause),
                re.I,
            ):
                continue
            if _numbers(_numeric_text(clause)):
                return True
    return False


def alignment_issue(
    text: str,
    citations: list[int],
    ids: list[str],
    evidence: list[dict[str, Any]],
    *,
    check_numbers: bool = True,
    anchored_ids: set[str] | None = None,
    diagnostics: dict[str, Any] | None = None,
) -> str | None:
    """Check actual selected quotes, never other findings or the proposed statement.

    Numbers use the same citation/figure masking and explicit arithmetic policy
    as final-report validation. A sentence with a number/name and its own
    citation needs at least one selected quote carrying one of them. Every
    selected quote cited by such a sentence needs an anchor there or in another
    sentence, unless a sentence citing it has no number or name: that sentence
    may be what the quote supports, and only semantic review can tell. Without
    any explicit citation in the unit, every sentence binds the unit's citations.
    Anchor-free prose remains model-reviewed; lexical matching is not a
    substitute for entailment or cross-language NER.
    """
    from ..report.validation import _computed_numbers, _numbers, evidence_numbers

    def fail(code: str, message: str) -> str:
        if diagnostics is not None:
            diagnostics.update(code=code, message=message)
        return message

    if diagnostics is not None:
        diagnostics.update(version=1, selected_evidence_ids=list(ids), sentences=[])
    allowed = {record["id"] for record in evidence if record["citation"] in citations}
    if not ids or not set(ids).issubset(allowed):
        return fail("invalid_evidence_scope", "核验未提供本单元引用范围内的有效依据")
    selected = [record for record in evidence if record["id"] in ids]
    sentences = [
        (
            sentence,
            {
                int(n)
                for match in _CITATIONS.finditer(sentence)
                for n in re.findall(r"\d+", match[1])
            },
        )
        for sentence in _segments(text)
    ]
    implicit_unit = not any(explicit for _, explicit in sentences)
    preanchored: set[str] = set(anchored_ids or ())
    anchored: set[str] = set(preanchored)
    requires_anchor: set[str] = set()
    hosted: set[str] = set()
    unsupported: set[str] = set()
    for sentence, explicit in sentences:
        scope = explicit or set(citations)
        binds = bool(explicit) or implicit_unit
        records = [record for record in selected if record["citation"] in scope]
        numeric_sentence = _numeric_text(sentence)
        names, numbers = _names(sentence, evidence), _numbers(numeric_sentence)
        support_numbers = set().union(
            *(
                evidence_numbers(normalize_scientific_numbers(str(record.get("quote", ""))))
                for record in records
            )
        )
        missing, calculations = _computed_numbers(numeric_sentence, support_numbers)
        if diagnostics is not None:
            diagnostics["sentences"].append({
                "citations": sorted(scope),
                "required_names": sorted(names),
                "required_numbers": sorted(str(n) for n in numbers),
                "selected_evidence_ids": [record["id"] for record in records],
                "missing_numbers": sorted(str(n) for n in missing),
                "calculation_issues": calculations,
            })
        if (check_numbers and missing) or calculations:
            values = "、".join(str(n) for n in sorted(missing))
            return fail(
                "unsupported_number_or_calculation",
                "所选依据不支持句中数值或显式计算" + (f"：{values}" if values else ""),
            )
        if not numbers and not names:
            if binds:
                hosted.update(record["id"] for record in records)
            continue
        matches = names | {
            name for term, name in _TRANSLATED_NAMES.items() if term in sentence
        }
        sentence_anchored = False
        for record in records:
            raw_quote = str(record.get("quote", ""))
            quote = unicodedata.normalize(
                "NFKC", normalize_scientific_numbers(raw_quote)
            ).casefold()
            key = record["id"]
            requires_anchor.add(key)
            # 论文常写 "the proposed network"：发现的实体已随陈述一起对照摘录核验过，
            # 摘录不必再逐字写出方法名
            name_match = str(record.get("entity") or "").casefold() in names or any(
                _contains(quote, name) for name in matches
            )
            # Coincidentally equal values must not hide an explicit subject
            # mismatch. Unnamed excerpts still rely on semantic review.
            if names and _names(raw_quote, evidence) and not name_match:
                sentence_anchored = sentence_anchored or key in preanchored
                continue
            if numbers.intersection(evidence_numbers(quote)) or name_match:
                anchored.add(key)
                sentence_anchored = True
            sentence_anchored = sentence_anchored or key in preanchored
        if binds and records and not sentence_anchored:
            unsupported.update(record["id"] for record in records)
    unanchored = (requires_anchor - anchored - hosted) | unsupported
    if unanchored:
        if diagnostics is not None:
            diagnostics["unanchored_evidence_ids"] = sorted(unanchored)
        return fail(
            "selected_excerpt_missing_anchor",
            "所选摘录缺少对应句中的数值或专名，请重新选择实际支持该句的依据",
        )
    return None


def alignment_diagnostics(
    text: str, citations: list[int], ids: list[str], evidence: list[dict[str, Any]],
) -> dict[str, Any]:
    """Explain the existing gate without changing its acceptance criteria."""
    diagnostics: dict[str, Any] = {}
    issue = alignment_issue(text, citations, ids, evidence, diagnostics=diagnostics)
    diagnostics["status"] = "fail" if issue else "pass"
    return diagnostics
