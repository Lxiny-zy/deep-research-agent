"""Content-bound final-prose review; every paragraph, heading, row and code block.

The model judges support, while code owns coverage, source scope and version
binding. Nothing is sampled or silently cut to fit a context window.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from dataclasses import asdict
from typing import Any

from ..document_corpus import FullTextCorpus, corpus_from_inputs
from ..models import ResearchResult, Source
from ..prompting import accepts_report_analysis
from .delivery.markdown import _parser, framing_paragraphs, parse_blocks
from .delivery.math_markdown import citation_text, equation_prose_spans, only_math
from .gates import _body_without_references
from .support import (
    COMPATIBLE_SUPPORT_POLICIES,
    SUPPORT_POLICY_VERSION,
    SupportDecision,
    SupportReviewer,
    SupportUnit,
    asserted_comparison,
    compatible_support_policies,
    digest,
    evidence_records,
)
from .support_alignment import mismatched_sentences, numeric_fact, reselectable

PROSE_REVIEW_KEY = "prose_review"
_CITE = re.compile(r"\[(\d+(?:\s*[,，]\s*\d+)*)\]")
_TABLE_REF = re.compile(
    r"(?<![A-Za-z])(?:Tables?|Tab\.?|表)\s*(\d+[a-z]?|(?-i:[A-Z])\d*|[一二三四五六七八九十百]+)"
    r"(?![A-Za-z0-9])",
    re.I,
)


def _report_tables(markdown: str) -> dict[str, list[dict[str, str]]]:
    """Own table labels require an adjacent caption and an actual Markdown table."""
    tokens = _parser().parse(markdown)
    lines = markdown.splitlines()
    captions = [
        token
        for token in tokens
        if token.type in {"paragraph_open", "heading_open"} and token.level == 0 and token.map
    ]
    tables: dict[str, list[dict[str, str]]] = {}
    for token in tokens:
        if token.type != "table_open" or token.level != 0 or not token.map:
            continue
        caption = next(
            (
                candidate
                for candidate in reversed(captions)
                if candidate.map and candidate.map[1] <= token.map[0]
            ),
            None,
        )
        if caption is None or caption.map is None:
            continue
        if any(line.strip() for line in lines[caption.map[1] : token.map[0]]):
            continue
        title = "\n".join(lines[caption.map[0] : caption.map[1]])
        plain_title = " ".join(block.plain() for block in parse_blocks(title))
        match = _TABLE_REF.match(plain_title.strip())
        if match is None:
            continue
        tables.setdefault(match[1].casefold(), []).append(
            {"caption": title, "table": "\n".join(lines[token.map[0] : token.map[1]])}
        )
    return tables


def _table_context(text: str, tables: dict[str, list[dict[str, str]]]) -> str:
    mentioned = {m[1].casefold() for m in _TABLE_REF.finditer(citation_text(text))}
    selected = {label: entries for label, entries in tables.items() if label in mentioned}
    if not selected:
        return ""
    return (
        "\n本报告内的表格编号与内容（只用于辨认报告自身的表号、排布和内部对应关系，"
        "不是来源论文中的表号或新增事实证据；明确提到原文/作者的表格仍须按来源证据核对）：\n"
        + json.dumps(selected, ensure_ascii=False)
    )


def body_text(markdown: str, *, strip_references: bool = True) -> str:
    from .territory import normalize

    text = markdown.replace("\r\n", "\n")
    return normalize((_body_without_references(text) if strip_references else text).strip())


def bibliography_sources(
    results: list[ResearchResult],
    scratch: dict[str, Any] | None = None,
    sources: list[Source] | None = None,
) -> list[Source]:
    from .reader import paper_sources_from_scratch

    collected = [
        source
        for result in results
        if result.extraction_audit
        for source in result.extraction_audit.sources
    ]
    collected.extend(sources or [])
    if scratch:
        collected.extend(paper_sources_from_scratch(scratch))
    return collected


def prose_units(
    markdown: str,
    available: list[int],
    *,
    uncited_sections: tuple[str, ...] = (),
    implicit: bool = False,
    translation_citations: list[int] | None = None,
) -> tuple[list[SupportUnit], list[dict[str, Any]]]:
    body = body_text(markdown, strip_references=not implicit)
    lines = body.splitlines()
    units: list[SupportUnit] = []
    locations: list[dict[str, Any]] = []
    duplicates: Counter[str] = Counter()
    headings: list[tuple[int, str]] = []
    table_header = ""
    table_caption = ""
    table_text = ""
    previous = ""
    in_header = False
    tokens = _parser().parse(body)
    framing_lines = framing_paragraphs(body)
    equation_spans = equation_prose_spans(body)
    report_tables = _report_tables(body)
    translation_ranges: dict[int, int] = {}
    if translation_citations is not None:
        from .paper_abstract import translation_title

        for index, token in enumerate(tokens):
            if (
                token.type != "heading_open"
                or not token.map
                or not translation_title(tokens[index + 1].content)
            ):
                continue
            stop = next(
                (
                    other.map[0]
                    for other in tokens[index + 1 :]
                    if other.type == "heading_open"
                    and other.map
                    and int(other.tag[1:]) <= int(token.tag[1:])
                ),
                len(lines),
            )
            translation_ranges[token.map[0]] = stop
    translation_segments: list[tuple[int, int]] = []
    for start, end in sorted(translation_ranges.items()):
        if not translation_segments or start >= translation_segments[-1][1]:
            translation_segments.append((start, end))
    first_translation = translation_segments[0][0] if translation_segments else None
    for index, token in enumerate(tokens):
        if token.map and any(start < token.map[0] < end for start, end in equation_spans.items()):
            continue
        if (
            token.map
            and any(start <= token.map[0] < end for start, end in translation_segments)
            and not (token.type == "heading_open" and token.map[0] == first_translation)
        ):
            continue
        if token.type == "table_open" and token.map:
            table_caption = previous
            table_text = "\n".join(lines[token.map[0] : token.map[1]])
        if token.type == "thead_open":
            in_header = True
        elif token.type == "thead_close":
            in_header = False
        elif token.type == "table_close":
            table_header = ""
            previous = table_text
        if (
            token.type
            not in {
                "heading_open",
                "paragraph_open",
                "tr_open",
                "fence",
                "code_block",
                "math_block",
            }
            or not token.map
        ):
            continue
        start, end = token.map
        if token.type == "paragraph_open":
            end = equation_spans.get(start, end)
        is_translation = token.type == "heading_open" and start == first_translation
        if is_translation:
            end = translation_segments[-1][1]
        text = (
            "\n\n".join("\n".join(lines[a:b]) for a, b in translation_segments)
            if is_translation
            else "\n".join(lines[start:end])
        ).strip()
        if not text:
            continue
        if token.type == "heading_open":
            level = int(token.tag[1:])
            title = tokens[index + 1].content
            headings = [(depth, name) for depth, name in headings if depth < level]
            headings.append((level, title))
            previous = ""
        if token.type == "tr_open" and in_header:
            table_header = text
        section = " / ".join(name for _, name in headings)
        kind = "translation" if is_translation else "prose"
        # Code literals and code spans are not bibliography references.
        cite_text = (
            "" if token.type in {"fence", "code_block", "math_block"} else citation_text(text)
        )
        cited = sorted(
            {int(n) for group in _CITE.findall(cite_text) for n in re.split(r"\s*[,，]\s*", group)}
        )
        if is_translation:
            cited = list(translation_citations or [])
        implicit_here = (
            implicit
            or token.type in {"heading_open", "math_block"}
            or only_math(text)
            or start in framing_lines
            or any(word.casefold() in section.casefold() for word in uncited_sections)
        )
        if not cited and implicit_here and not is_translation:
            cited, kind = list(available), "summary"
        context = section
        if token.type == "tr_open" and not in_header:
            context += "\n表题：" + table_caption + "\n表头：" + table_header
        elif previous and token.type != "heading_open":
            context += "\n前文（只用于理解指代，不是新证据）：" + previous
        if token.type not in {"fence", "code_block", "math_block"} and not is_translation:
            context += _table_context(text, report_tables)
        key = digest([text, context, kind, cited])
        ordinal = duplicates[key]
        duplicates[key] += 1
        uid = f"p-{key[:20]}-{ordinal}"
        units.append(SupportUnit(uid, text, context=context, kind=kind, citations=cited))
        locations.append(
            {
                "id": uid,
                "start_line": start + 1,
                "end_line": end,
                "section": section,
                "kind": kind,
                "citations": cited,
            }
        )
        if token.type != "heading_open":
            previous = text
    return units, locations


# 核验自身没有跑完（服务失败、容量不足、专门核验中断）时给出的原因开头。
# 这类单元不是内容有问题：改写或撤回正文都无济于事，只能重新核验。
VERIFICATION_INCOMPLETE = (
    "核验调用失败",
    "完整证据超过核验模型输入容量",
    "核验节点缺失或重复",
    "核验未提供本节点可用的证据映射",
    "缺少完整摘要原文",
    "公式专门核验未完成",
    "全文核查未完成",
)


def verification_incomplete(reason: str) -> bool:
    return reason.startswith(VERIFICATION_INCOMPLETE)


def pointed_reason(reason: str, fragments: list[str]) -> str:
    """核验者把问题定位到了个别句子时，把原句附在理由后面交给修订者。

    线上被判不支持的段落里四成是「其余事实有据，只有一句无据」；修订者只拿到一段话的理由时
    往往整段换说法，把原本有据的内容也改掉。没有定位时原样返回理由。
    """
    if not fragments:
        return reason
    quoted = "；".join(f"「{fragment}」" for fragment in fragments)
    return f"{reason}（无依据的原句：{quoted}；段内其余内容已获支持，只改或删这些句子）"


# 问题条目括注里的原文上限：与此前「段首 100 字」同长，返工清单不因定位到句子而变长。
_EXCERPT_CHARS = 100
_QUOTED = re.compile(r"[「“\"]([^」”\"]{4,})[」”\"]")
_LATIN_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9\-]+|\d+(?:\.\d+)?")
_CJK_RUN = re.compile(r"[一-鿿]{4,}")
_ABSENCE_WORDS = re.compile(
    r"未报告|未见|未给出|未提供|未涉及|缺乏|缺少|没有|尚无|不存在|\black\b|\babsent\b|not report",
    re.I,
)


def _compact(text: str) -> str:
    return "".join(_CITE.sub("", text).split())


def _matching_segment(text: str, reason: str, decision: SupportDecision) -> str:
    """按程序逐句复核时切出的句子，找出理由所说的那一句；找不到返回空串。

    依次看：理由里引号括起的原文、公式核验未通过时带公式的句子、缺失判断未通过时带缺失
    措辞的句子、与理由共享专名/数字/四字词最多且唯一领先的句子。都对不上时不猜。
    """
    from .support_alignment import _segments

    segments = [segment.strip() for segment in _segments(text) if segment.strip()]
    if len(segments) < 2:
        return ""
    for quote in _QUOTED.findall(reason):
        needle = _compact(quote)
        for segment in segments:
            if needle and needle in _compact(segment):
                return segment
    if decision.formula_review and decision.formula_review.get("status") != "pass":
        for segment in segments:
            if "$" in segment or "\\(" in segment or "\\[" in segment:
                return segment
    if decision.fulltext_review or re.search(r"缺失|未见|全称否定", reason):
        flagged = [segment for segment in segments if _ABSENCE_WORDS.search(segment)]
        if len(flagged) == 1:
            return flagged[0]
    tokens = {token.casefold() for token in _LATIN_TOKEN.findall(reason) if len(token) >= 2}
    grams = {
        run[index : index + 4] for run in _CJK_RUN.findall(reason) for index in range(len(run) - 3)
    }
    scores = []
    for segment in segments:
        folded = segment.casefold()
        scores.append(
            2 * sum(token in folded for token in tokens) + sum(gram in segment for gram in grams)
        )
    best = max(scores)
    if best >= 2 and scores.count(best) == 1:
        return segments[scores.index(best)]
    return ""


def problem_excerpt(unit: SupportUnit, decision: SupportDecision) -> str:
    """问题条目括注里给修订者的原文：出问题的那一句；定位不到时退回段首截断。

    此前一律截段落前 100 字，长段落里出问题的句子常不在其中，整篇重写的写作者只好整段换说法。
    句子来源依次是核验者逐字指出的原句、程序比对对不上的句子、按理由定位的句子。
    括号换成尖括号：条目末尾的括注须不含括号，返工清单与待核标注才能把它与原因分开。
    """
    sentence = ""
    if decision.unsupported_text:
        sentence = decision.unsupported_text[0]
    elif rows := mismatched_sentences(decision.alignment_review or {}):
        sentence = str(rows[0].get("excerpt") or "")
    if not sentence:
        sentence = _matching_segment(unit.text, decision.reason, decision) or unit.text
    flat = " ".join(sentence.split())
    flat = flat.translate(str.maketrans("（）()", "〈〉〈〉"))
    return flat if len(flat) <= _EXCERPT_CHARS else flat[: _EXCERPT_CHARS - 1] + "…"


def issue_line(position: int, unit: SupportUnit, decision: SupportDecision) -> str:
    """逐段核验问题条目：「第 N 行：理由（出问题的原文）」。

    ``issues`` 与 ``unverified_issues`` 共用本函数，两者逐字相同，修订循环才能把没跑完的
    条目从写作者的清单里剔除。
    """
    reason = pointed_reason(decision.reason, decision.unsupported_text)
    return f"第 {position} 行：{reason}（{problem_excerpt(unit, decision)}）"


def can_revise(decisions: list[SupportDecision]) -> bool:
    return not any(verification_incomplete(d.reason) for d in decisions)


def revisable(decisions: list[SupportDecision], *, other_problems: int = 0) -> bool:
    """个别段落的核验没跑完时，其余有结论的段落照常修订。

    线上以「核验未完成」结束修订的任务里，有 10 个真正没有核验结论的只有 1–15 个段落
    （每份 31–101 个），其余有明确结论的问题段落因此一轮都没有再改，最近一份综述是 101 段里
    1 段没跑完。只有全部问题都是核验没跑完、或过半段落都没有结论（核验服务整体不可用）时，
    改写才无济于事；没跑完的段落不交给写作者（``unverified_issues``），只重新核验。

    ``other_problems``：逐段核验之外的问题数（缺章节、公式、表格、任务要求等）。它们同样是
    「全部问题」的一部分：唯一的逐段问题是核验没跑完、但缺一个章节时，照常修订。
    """
    problems = [d for d in decisions if d.verdict not in {"supported", "non_factual"}]
    incomplete = sum(verification_incomplete(d.reason) for d in problems)
    return not incomplete or (
        incomplete < len(problems) + max(0, other_problems) and incomplete * 2 <= len(decisions)
    )


def incomplete_only(decisions: list[SupportDecision]) -> bool:
    """逐段核验不能修订、只因为它的问题全都是核验没跑完（不是核验服务整体不可用）。

    这时逐段核验之外还有问题（缺章节、表格、任务要求等）就照常修订，由调用方按全部问题
    判定（``revisable(..., other_problems=...)``）；记录里没有这一项的旧核验记录按原行为停下。
    """
    return not revisable(decisions) and revisable(decisions, other_problems=1)


class ProseReviewer:
    def __init__(
        self,
        llm: Any,
        evidence: list[dict[str, Any]],
        capacity: int,
        *,
        source_version: str,
        query: str = "",
        uncited_sections: tuple[str, ...] = (),
        implicit: bool = False,
        corroboration: bool = False,
        translation_citations: list[int] | None = None,
        statistics: dict[str, Any] | None = None,
        fulltext_corpus: FullTextCorpus | None = None,
        contract: Any = None,
        material_scratch: dict[str, Any] | None = None,
        open_evidence: bool | None = None,
        accept_analysis: bool | None = None,
        reference_context: str = "",
        results: list[ResearchResult] | None = None,
        citations: list[str] | None = None,
        bibliography_sources: list[Source] | None = None,
    ) -> None:
        self.evidence = evidence
        self.source_version = source_version
        self.query = query
        self.uncited_sections = uncited_sections
        self.implicit = implicit
        self.corroboration = corroboration
        self.capacity = capacity
        self.translation_citations = translation_citations
        self.statistics = statistics
        from .coverage_review import CoverageReviewer, effective_contract

        self.contract = effective_contract(contract, material_scratch)
        self.material_scratch = material_scratch or {}
        self.reference_context = reference_context.strip()
        self.results = list(results or [])
        self.citations = list(citations or [])
        self._bibliography_sources = list(bibliography_sources or [])
        self.coverage = (
            CoverageReviewer(llm, self.contract, capacity) if self.contract is not None else None
        )
        from .analysis_review import STATISTICS_RULES
        from .contract import open_evidence as contract_open_evidence

        effective_open = (
            contract_open_evidence(self.contract) if open_evidence is None else open_evidence
        )
        effective_analysis = (
            accepts_report_analysis(self.contract) if accept_analysis is None else accept_analysis
        )
        self.reviewer = SupportReviewer(
            llm,
            evidence,
            capacity,
            context=f"用户问题：{query}",
            system_rules=STATISTICS_RULES if statistics is not None else "",
            fulltext_corpus=fulltext_corpus,
            check_fulltext=statistics is None,
            check_formulas=statistics is None,
            open_evidence=effective_open,
            # 任务创建时冻结的策略里有这一项才启用：旧任务续写时口径不中途改变。
            # 写作者与局部修订者按同一个判定取分析句的写法（prompting.accepts_report_analysis）。
            accept_analysis=statistics is None and effective_analysis,
        )
        self.records: dict[str, dict[str, Any]] = {}
        self.peer = None
        if self.contract is not None and self.contract.template == "peerReview":
            from .peer_review_items import PeerReviewChecker

            self.peer = PeerReviewChecker(
                llm,
                evidence,
                capacity,
                query=query,
                fulltext_support=self.reviewer.fulltext_supports,
                source_version=digest([source_version, self.reviewer.fulltext_corpus.fingerprint]),
            )

    def reference_context_for(self, markdown: str) -> str:
        if self.citations:
            from ..bibliography import build_bibliography, reference_context

            catalog = build_bibliography(
                markdown,
                self.citations,
                [finding for result in self.results for finding in result.findings],
                self._bibliography_sources,
            )
            return reference_context(catalog)
        return self.reference_context

    def requirement_bases(self, markdown: str, record: dict[str, Any]) -> list[dict[str, Any]]:
        from .coverage_review import material_bases

        return material_bases(self.material_scratch, record, self.units(markdown)[0])

    async def _with_requirements(self, markdown: str, record: dict[str, Any]) -> dict[str, Any]:
        if self.coverage is not None:
            bases = self.requirement_bases(markdown, record)
            coverage = await self.coverage.review(
                markdown, bases, self.reference_context_for(markdown)
            )
            record = {**record, "requirements_review": coverage}
        if self.peer is not None:
            units, locations = self.units(markdown)
            decisions = [SupportDecision.model_validate(d) for d in record.get("decisions", [])]
            previous = record.get("peer_review")
            bound, _ = self.peer.bound_check(markdown, units, locations, decisions, previous)
            peer = (
                previous
                if bound and isinstance(previous, dict)
                else await self.peer.review(markdown, units, locations, decisions)
            )
            original_issues = record.get("prose_issues", record["issues"])
            original_status = record.get("prose_status", record["status"])
            original_revise = record.get("prose_can_revise", record["can_revise"])
            record = {
                **record,
                "peer_review": peer,
                "prose_issues": original_issues,
                "prose_status": original_status,
                "prose_can_revise": original_revise,
                "issues": list(dict.fromkeys([*original_issues, *peer["issues"]])),
                "status": "fail" if peer["status"] == "fail" else original_status,
                "can_revise": peer["can_revise"] and (original_status == "pass" or original_revise),
            }
            if not peer["can_revise"]:
                record.pop("incomplete_only", None)
        return record

    def check_requirements(self, markdown: str, record: Any) -> list[str]:
        from .coverage_review import coverage_issues

        raw = record if isinstance(record, dict) else {}
        return coverage_issues(
            self.contract,
            markdown,
            raw.get("requirements_review"),
            self.requirement_bases(markdown, raw),
            self.reference_context_for(markdown),
        )

    def prime(self, markdown: str, record: dict[str, Any] | None) -> bool:
        """Reuse only bound, valid decisions; uncertain results never become facts."""
        if not isinstance(record, dict) or record.get("model_review_skipped"):
            return False
        bound, _ = self.check(markdown, record)
        if not bound:
            return False
        units, _ = self.units(markdown)
        if self.peer is not None and isinstance(record.get("peer_review"), dict):
            self.peer.prime(
                markdown,
                *self.units(markdown),
                [SupportDecision.model_validate(d) for d in record.get("decisions", [])],
                record["peer_review"],
            )
        decisions = {
            item["unit_id"]: SupportDecision.model_validate(item) for item in record["decisions"]
        }
        for unit in units:
            if unit.id in record.get("deferred_units", []):
                continue
            decision = decisions[unit.id]
            selected = [e for e in self.evidence if e["citation"] in unit.citations]
            allowed = {e["id"] for e in selected}
            if decision.verdict == "uncertain":
                if decision.formula_review:
                    from .formula_review import validate_formula_record

                    if (
                        validate_formula_record(
                            unit,
                            decision.formula_review,
                            self.evidence,
                            self.reviewer.fulltext_corpus,
                        )
                        is None
                    ):
                        # Preserve a complete specialist witness independently
                        # of the unresolved general prose judgement.
                        self.reviewer.formula_records[unit.id] = decision.formula_review
                continue
            prior_alignment = decision.alignment_review or {}
            # 摘录缺专名与缺数值都按同一办法处理：专名比对规则放宽后（实体写法、缩写全称、
            # 方法名里的数字），旧记录里因此被拒的段落重新判定，不带着旧结论继续修订。
            if decision.verdict == "unsupported" and reselectable(prior_alignment):
                previous_ids = prior_alignment.get("selected_evidence_ids")
                if (
                    isinstance(previous_ids, list)
                    and previous_ids
                    and all(isinstance(key, str) for key in previous_ids)
                    and set(previous_ids).issubset(allowed)
                    and self.reviewer.alignment_issue(
                        unit,
                        decision.model_copy(
                            update={
                                "verdict": "supported",
                                "evidence_ids": previous_ids,
                            }
                        ),
                    )
                    is None
                ):
                    # Rejudge only this resolved mechanical failure. Do not
                    # promote the discarded semantic verdict to supported.
                    continue
            if decision.verdict in {"supported", "non_factual"} and self.reviewer.record_issue(
                unit, decision
            ):
                continue
            fulltext_only = not decision.evidence_ids and self.reviewer.fulltext_supports(
                unit, decision
            )
            if decision.verdict == "supported" and (
                (not decision.evidence_ids and not fulltext_only)
                or not set(decision.evidence_ids).issubset(allowed)
                or (not fulltext_only and self.reviewer.alignment_issue(unit, decision))
            ):
                continue
            if decision.verdict == "non_factual" and unit.kind in {"claim", "translation"}:
                continue
            if decision.verdict == "non_factual" and asserted_comparison(unit.text):
                continue
            if decision.verdict == "non_factual" and numeric_fact(unit.text):
                continue
            self.reviewer.cache[digest([asdict(unit), selected])] = decision
            if decision.fulltext_review:
                self.reviewer.fulltext_records[unit.id] = decision.fulltext_review
            if decision.formula_review:
                self.reviewer.formula_records[unit.id] = decision.formula_review
        return True

    @classmethod
    def research(
        cls,
        llm: Any,
        results: list[ResearchResult],
        mapping: dict[str, int],
        capacity: int,
        *,
        query: str = "",
        uncited_sections: tuple[str, ...] = (),
        corroboration: bool = False,
        abstracts: list[dict[str, Any]] | None = None,
        scratch: dict[str, Any] | None = None,
        sources: list[Source] | None = None,
        open_evidence: bool | None = None,
        accept_analysis: bool | None = None,
        reference_context: str = "",
    ) -> ProseReviewer:
        from .contract import contract_from_scratch

        evidence = evidence_records(results, mapping, corroboration=corroboration)
        for index, abstract in enumerate(abstracts or [], 1):
            evidence.append(
                {
                    "id": "abstract-" + digest(abstract),
                    "citation": -index,
                    "statement": "完整摘要原文，仅用于忠实翻译检查，不供其他章节引用",
                    "quote": abstract["text"],
                    "source": abstract["source_url"],
                    "reference": abstract["source_title"],
                }
            )
        return cls(
            llm,
            evidence,
            capacity,
            source_version=digest([r.material_data() for r in results]),
            query=query,
            uncited_sections=uncited_sections,
            corroboration=corroboration,
            translation_citations=list(range(-1, -len(abstracts) - 1, -1))
            if abstracts is not None
            else None,
            fulltext_corpus=corpus_from_inputs(results, mapping, scratch, sources),
            contract=contract_from_scratch(scratch or {}),
            material_scratch=scratch,
            open_evidence=open_evidence,
            accept_analysis=accept_analysis,
            reference_context=reference_context,
            results=results,
            citations=[url for url, _ in sorted(mapping.items(), key=lambda kv: kv[1])],
            bibliography_sources=bibliography_sources(results, scratch, sources),
        )

    def signature(self, markdown: str, *, policy_version: int | None = None) -> str:
        from .analysis_review import STATISTICS_POLICY_VERSION

        if policy_version is None:
            policy_version = SUPPORT_POLICY_VERSION
        uses_fulltext = any(self.reviewer.needs_fulltext(unit) for unit in self.units(markdown)[0])

        return digest(
            {
                "version": 4 if self.translation_citations is not None else 3,
                "support_policy": policy_version,
                **(
                    {"peer_review_policy": self.peer.policy_version}
                    if self.peer is not None
                    else {}
                ),
                "body": body_text(markdown, strip_references=False),
                "evidence": self.evidence,
                "source_version": self.source_version,
                "formula_scopes": [
                    scope
                    for unit in self.units(markdown)[0]
                    if (scope := self.reviewer.formula_scope_hash(unit)) is not None
                ],
                "fulltext_corpus": self.reviewer.fulltext_corpus.fingerprint
                if uses_fulltext
                else None,
                "query": self.query,
                "uncited_sections": self.uncited_sections,
                "implicit": self.implicit,
                **(
                    {"statistics_policy": STATISTICS_POLICY_VERSION}
                    if self.statistics is not None
                    else {}
                ),
                **(
                    {"translation_citations": self.translation_citations}
                    if self.translation_citations is not None
                    else {}
                ),
            }
        )

    def matched_policy(self, markdown: str, record: Any) -> int | None:
        if not isinstance(record, dict):
            return None
        recorded = record.get("input_hash")
        if not isinstance(recorded, str) or not recorded:
            return None
        for version in compatible_support_policies(
            SUPPORT_POLICY_VERSION, COMPATIBLE_SUPPORT_POLICIES
        ):
            if recorded == self.signature(markdown, policy_version=version):
                return version
        return None

    def record_matches(self, markdown: str, record: Any) -> bool:
        return self.matched_policy(markdown, record) is not None

    def units(self, markdown: str) -> tuple[list[SupportUnit], list[dict[str, Any]]]:
        return prose_units(
            markdown,
            sorted({e["citation"] for e in self.evidence if e["citation"] >= 0}),
            uncited_sections=self.uncited_sections,
            implicit=self.implicit,
            translation_citations=self.translation_citations,
        )

    def forget(self, markdown: str) -> None:
        """丢弃这份正文的整篇核验备忘，下次 ``review`` 只重判没有结论的单元。

        逐单元的确定结论仍留在 ``SupportReviewer.cache`` 里（存疑的从不入缓存），
        所以核验服务偶发失败后重试一次，不会把已判定的段落重新抽签。
        """
        self.records.pop(
            self.signature(body_text(markdown, strip_references=not self.implicit)), None
        )
        if self.coverage is not None:
            # 要求覆盖核验的失败记录同样只是「没跑完」，不是结论。
            for signature, record in list(self.coverage.records.items()):
                if record.get("error"):
                    del self.coverage.records[signature]

    def cached_review(self, markdown: str) -> dict[str, Any] | None:
        key = self.signature(body_text(markdown, strip_references=not self.implicit))
        cached = self.records.get(key)
        if cached is None:
            return None
        return self.refresh_statistics(markdown, {**cached, "input_hash": self.signature(markdown)})

    def refresh_statistics(self, markdown: str, record: Any) -> Any:
        """Reapply upgraded numeric bindings to unchanged, already judged prose.

        Semantic evidence, body, scope and policy must still match. Current
        binding corruption remains an error; this only migrates the older
        binding format and preserves its previous findings for the audit.
        """
        from .analysis_review import statistic_scope_issues
        from .statistic_bindings import STATISTIC_BINDINGS_VERSION, bind_statistics

        if (
            self.statistics is None
            or not isinstance(record, dict)
            or not self.record_matches(markdown, record)
            or record.get("model_review_skipped")
            or record.get("scope")
            not in (
                "model_assessed_final_prose_support",
                "model_assessed_partial_prose_support",
            )
        ):
            return record
        previous = record.get("statistics_bindings")
        previous_version = previous.get("version") if isinstance(previous, dict) else None
        recorded_version = record.get("statistics_binding_version")
        if (
            not isinstance(previous, dict)
            or not (
                previous_version is None or type(previous_version) is int and previous_version == 1
            )
            or not (
                recorded_version is None or type(recorded_version) is int and recorded_version == 1
            )
            or not isinstance(previous.get("claims"), list)
            or not previous["claims"]
            or not isinstance(previous.get("issues"), list)
            or not all(isinstance(item, str) for item in previous["issues"])
        ):
            return record
        issues = list(
            dict.fromkeys(
                [
                    *[
                        issue
                        for issue in record.get("issues", [])
                        if issue not in previous["issues"]
                    ],
                    *statistic_scope_issues(markdown, self.statistics),
                ]
            )
        )
        refreshed = {
            **record,
            "statistics_binding_version": STATISTIC_BINDINGS_VERSION,
            "statistics_bindings": bind_statistics(markdown, self.statistics),
            "issues": issues,
            "status": "fail" if issues or not record.get("decisions") else "pass",
            "statistics_revalidation": {
                "version": STATISTIC_BINDINGS_VERSION,
                "previous_issues": list(previous["issues"]),
            },
        }
        bound, findings = self.check_findings(markdown, refreshed)
        if not bound or findings:
            refreshed["status"] = "fail"
            refreshed["issues"] = list(
                dict.fromkeys(
                    [
                        *issues,
                        *[finding["message"] for finding in findings],
                    ]
                )
            )
        return refreshed

    def diagnostic_record(self, markdown: str) -> dict[str, Any]:
        """Bind an explicit failure to diagnostic material without another model call."""
        return {
            "version": 4 if self.translation_citations is not None else 3,
            "input_hash": self.signature(markdown),
            "status": "fail",
            "scope": "unreviewed_diagnostic_material",
            "model_review_skipped": True,
            "mechanically_finalized": True,
            "body_replaced": True,
            "issues": ["任务正文未通过，证据摘录仅用于诊断，未作为正式成品重新核验"],
            "can_revise": False,
            "require_corroboration": self.corroboration,
            "uncited_sections": list(self.uncited_sections),
        }

    async def review(
        self, markdown: str, *, deferred: dict[str, str] | None = None
    ) -> dict[str, Any]:
        deferred = deferred or {}
        signature = self.signature(markdown)
        content_key = self.signature(body_text(markdown, strip_references=not self.implicit))
        if not deferred and (cached := self.cached_review(markdown)):
            # Adding code-owned bibliography text does not require rejudging
            # the same prose. The public record still binds the complete file.
            return await self._with_requirements(markdown, cached)
        units, locations = self.units(markdown)
        if not set(deferred).issubset(unit.id for unit in units):
            raise ValueError("机械问题定位包含未知正文单元")
        checked = await self.reviewer.review([unit for unit in units if unit.id not in deferred])
        by_unit = {decision.unit_id: decision for decision in checked}
        decisions = [
            SupportDecision(unit_id=unit.id, verdict="unsupported", reason=deferred[unit.id])
            if unit.id in deferred
            else by_unit[unit.id]
            for unit in units
        ]
        problems = [d for d in decisions if d.verdict not in {"supported", "non_factual"}]
        by_id = {unit.id: unit for unit in units}
        positions = {loc["id"]: loc["start_line"] for loc in locations}
        record: dict[str, Any] = {
            "version": 4 if self.translation_citations is not None else 3,
            "input_hash": signature,
            "status": "fail" if problems or not units else "pass",
            "scope": "model_assessed_partial_prose_support"
            if deferred
            else "model_assessed_final_prose_support",
            "reviewer": self.reviewer.provenance,
            "units": locations,
            "decisions": [d.model_dump(mode="json") for d in decisions],
            "issues": [issue_line(positions[d.unit_id], by_id[d.unit_id], d) for d in problems],
            "can_revise": revisable(decisions),
            # 只因问题全是核验没跑完而不能修订：逐段核验之外另有问题时由写作者照常修订
            **({"incomplete_only": True} if incomplete_only(decisions) else {}),
            "require_corroboration": self.corroboration,
            "uncited_sections": list(self.uncited_sections),
            "protocol_repairs": list(self.reviewer.protocol_repairs),
            # 核验自身没跑完的段落：不是内容问题，不进入写作者的修订清单
            **(
                {
                    "unverified_issues": [
                        issue_line(positions[d.unit_id], by_id[d.unit_id], d)
                        for d in problems
                        if verification_incomplete(d.reason)
                    ]
                }
                if any(verification_incomplete(d.reason) for d in problems)
                else {}
            ),
            **({"deferred_units": list(deferred)} if deferred else {}),
        }
        if not units:
            record["issues"] = ["正文没有可核对内容"]
        if self.translation_citations is not None and not any(
            u.kind == "translation" for u in units
        ):
            record["status"] = "fail"
            record["issues"].append("缺少摘要翻译章节")
        if self.translation_citations == []:
            record["status"] = "fail"
            record["can_revise"] = False
            record.pop("incomplete_only", None)
            if not any("缺少完整摘要原文" in issue for issue in record["issues"]):
                record["issues"].append("缺少完整摘要原文，不能核验摘要翻译")
        if self.statistics is not None:
            from .analysis_review import statistic_scope_issues
            from .statistic_bindings import STATISTIC_BINDINGS_VERSION, bind_statistics

            record["statistics_bindings"] = bind_statistics(markdown, self.statistics)
            record["statistics_binding_version"] = STATISTIC_BINDINGS_VERSION
            scope_issues = statistic_scope_issues(markdown, self.statistics)
            if scope_issues:
                record["status"] = "fail"
                record["issues"].extend(scope_issues)
        # This memo exists only for one revision loop. Unknown remains unknown;
        # do not reroll a judgement just because finalization added references.
        record = await self._with_requirements(markdown, record)
        if not deferred:
            self.records[content_key] = record
        return record

    async def review_settled(self, markdown: str) -> dict[str, Any]:
        """终稿复核：核验调用失败、没跑完的单元重试一次再定稿。

        修订循环里同一正文的整篇备忘（``records``）带着「核验没跑完」的结论，直接 ``review``
        会命中它而不再重试；这里先丢弃该备忘再判一次。逐单元已有确定结论的段落仍从
        ``SupportReviewer.cache`` 复用，只有没跑完的单元重新调用模型。
        """
        record = await self.review(markdown)
        if record.get("unverified_issues"):
            self.forget(markdown)
            record = await self.review(markdown)
        return record

    def check(self, markdown: str, record: Any) -> tuple[bool, list[str]]:
        bound, findings = self.check_findings(markdown, record)
        return bound, [finding["message"] for finding in findings]

    def check_findings(
        self,
        markdown: str,
        record: Any,
        *,
        include_advisories: bool = False,
    ) -> tuple[bool, list[dict[str, Any]]]:
        """同 ``check``，但每条问题带检查代码与所在正文单元，供交付分级与待核标注。

        代码含义与分级见 ``issue_tiers.REVISABLE_PROSE_CODES``；``unit`` 为 None
        表示问题不落在某一段（如统计绑定、缺少章节）。
        """

        def finding(code: str, message: str, unit: str | None = None) -> dict[str, Any]:
            return {"code": code, "message": message, "unit": unit}

        matched = self.matched_policy(markdown, record)
        if not isinstance(record, dict) or matched is None:
            return False, [
                finding("record_stale", "正文、证据或核验规则已变更，原终稿核验记录不再适用")
            ]
        record = self.refresh_statistics(markdown, record)
        if record.get("model_review_skipped"):
            return True, [
                finding("diagnostic_only", "诊断摘录未进行成品核验，不能作为正式报告交付")
            ]
        units, locations = self.units(markdown)
        try:
            decisions = [SupportDecision.model_validate(d) for d in record.get("decisions", [])]
        except (TypeError, ValueError):
            return False, [finding("record_unparseable", "终稿核验记录无法解析")]
        expected = {u.id: u for u in units}
        deferred = record.get("deferred_units", [])
        if not isinstance(deferred, list) or any(
            not isinstance(uid, str) or uid not in expected for uid in deferred
        ):
            return False, [finding("deferred_mismatch", "机械问题定位与正文不一致")]
        if (
            not units
            or len(decisions) != len(expected)
            or {d.unit_id for d in decisions} != set(expected)
        ):
            return False, [finding("coverage_incomplete", "终稿核验未覆盖全部正文单元")]
        if record.get("units") != locations:
            return False, [finding("location_mismatch", "终稿核验定位与正文不一致")]
        from .analysis_review import statistic_scope_issues

        problems = [
            finding("statistic_scope", issue)
            for issue in (
                statistic_scope_issues(markdown, self.statistics)
                if self.statistics is not None
                else []
            )
        ]
        if self.statistics is not None:
            from .statistic_bindings import bind_statistics

            if record.get("statistics_bindings") != bind_statistics(markdown, self.statistics):
                problems.append(
                    finding("statistic_binding", "统计数值绑定记录缺失或与当前正文/台账不一致")
                )
        if self.translation_citations is not None and not any(
            u.kind == "translation" for u in units
        ):
            problems.append(finding("missing_translation", "缺少摘要翻译章节"))
        if self.translation_citations == []:
            problems.append(
                finding("missing_abstract_source", "缺少完整摘要原文，不能核验摘要翻译")
            )
        positions = {location["id"]: location["start_line"] for location in locations}
        for d in decisions:
            unit = expected[d.unit_id]
            line = f"第 {positions[d.unit_id]} 行："
            if d.unit_id in deferred:
                # 机械修订（引用或数值）尚未完成的单元，无论模型如何判断都不能放行。
                if d.verdict in {"supported", "non_factual"}:
                    problems.append(
                        finding("deferred", line + "此单元仍待机械修订后的断言核验", d.unit_id)
                    )
                else:
                    problems.append(finding("deferred", line + d.reason, d.unit_id))
                continue
            fulltext_only = not d.evidence_ids and self.reviewer.fulltext_supports(unit, d)
            allowed = {
                e["id"] for e in self.evidence if e["citation"] in expected[d.unit_id].citations
            }
            if d.verdict not in {"supported", "non_factual"}:
                problems.append(
                    finding(
                        "unsupported",
                        line + pointed_reason(d.reason, d.unsupported_text),
                        d.unit_id,
                    )
                )
            elif d.verdict == "non_factual" and expected[d.unit_id].kind == "translation":
                problems.append(
                    finding(
                        "translation_unchecked", line + "译文未完成忠实性与完整性核对", d.unit_id
                    )
                )
            elif d.verdict == "non_factual" and asserted_comparison(expected[d.unit_id].text):
                problems.append(
                    finding(
                        "misclassified_comparison",
                        line + "事实性比较被错误归类为纯编排说明",
                        d.unit_id,
                    )
                )
            elif d.verdict == "non_factual" and numeric_fact(expected[d.unit_id].text):
                problems.append(
                    finding(
                        "misclassified_number", line + "数值事实被错误归类为纯编排说明", d.unit_id
                    )
                )
            elif d.verdict == "supported" and (
                (not d.evidence_ids and not fulltext_only)
                or not set(d.evidence_ids).issubset(allowed)
            ):
                problems.append(
                    finding("evidence_scope", line + "终稿证据映射超出该单元引用范围", d.unit_id)
                )
            elif d.verdict == "supported" and not fulltext_only:
                issue = self.reviewer.alignment_issue(unit, d)
                if issue:
                    problems.append(finding("alignment", line + issue, d.unit_id))
            if d.verdict in {"supported", "non_factual"}:
                if issue := self.reviewer.record_issue(unit, d):
                    problems.append(finding("record_issue", line + issue, d.unit_id))
        if self.peer is not None:
            bound, peer_issues = self.peer.bound_check(
                markdown,
                units,
                locations,
                decisions,
                record.get("peer_review"),
            )
            if not bound:
                return False, [finding("peer_record", issue) for issue in peer_issues]
            problems.extend(finding("peer_review", issue) for issue in peer_issues)
        if include_advisories and matched != SUPPORT_POLICY_VERSION:
            problems.append(
                finding(
                    "legacy_policy",
                    f"本报告的核验结论形成于核验规则 v{matched}，内容未变，继续有效",
                )
            )
        return True, problems


def reviewer_for_report(
    llm: Any,
    query: str,
    results: list[ResearchResult],
    citations: list[str],
    scratch: dict,
    capacity: int,
    *,
    corroboration: bool = False,
    sources: list[Source] | None = None,
    reference_context: str = "",
) -> ProseReviewer | None:
    from .contract import contract_from_scratch
    from .paper_abstract import checked_abstracts
    from .scholarly import uncited_sections_for

    workbench = scratch.get("workbench", {})
    if workbench.get("template") == "mindmap":
        return None
    ledger = scratch.get("analysis")
    if workbench.get("template") == "dataAnalysis" and isinstance(ledger, dict) and ledger:
        from .analysis import ledger_facts
        from .analysis_review import sample_size_scopes

        version = digest(ledger)
        payload = {
            "computed_facts": ledger_facts(ledger),
            "sample_size_scopes": sample_size_scopes(ledger),
            "user_input_description": query,
            "data_origin": "程序生成的演示数据" if ledger.get("synthetic") else "用户提供的数据",
            "origin_semantics": (
                "是否由程序生成演示数据，不判断用户数据来自真实测量还是合成；"
                "数据性质须保留用户声明范围。"
            ),
            "analysis_scope": "本次已执行的计算均列在台账中；未列出的统计分析未执行。",
        }
        text = "本次任务冻结的计算记录（不是外部研究结论）：\n" + json.dumps(
            payload, ensure_ascii=False
        )
        evidence = [
            {
                "id": version,
                "citation": 0,
                "statement": "本次统计台账",
                "quote": text,
                "source": "computed-run-statistics",
            }
        ]
        return ProseReviewer(
            llm,
            evidence,
            capacity,
            source_version=version,
            query=query,
            implicit=True,
            statistics=ledger,
            contract=contract_from_scratch(scratch),
            material_scratch=scratch,
        )
    contract = contract_from_scratch(scratch)
    paper_read = workbench.get("template") == "paperRead" or bool(
        contract and contract.template == "paperRead"
    )
    if (not results or not citations) and not paper_read:
        return None
    corroboration = corroboration or bool(
        (stored_review(scratch) or {}).get("require_corroboration")
    )
    uncited = uncited_sections_for(scratch)
    if contract_from_scratch(scratch) is None:
        raw_sections = (stored_review(scratch) or {}).get("uncited_sections", [])
        if isinstance(raw_sections, list) and all(isinstance(item, str) for item in raw_sections):
            uncited = tuple(raw_sections)
    return ProseReviewer.research(
        llm,
        results,
        {url: i for i, url in enumerate(citations, 1)},
        capacity,
        query=query,
        uncited_sections=uncited,
        corroboration=corroboration,
        abstracts=checked_abstracts(scratch) if paper_read else None,
        scratch=scratch,
        sources=sources,
        reference_context=reference_context,
    )


def stored_review(scratch: dict) -> dict[str, Any] | None:
    record = scratch.get(PROSE_REVIEW_KEY)
    if record is None:
        record = scratch.get("workbench", {}).get("extras", {}).get(PROSE_REVIEW_KEY)
    # A malformed record is not a legacy absence: fail the binding check.
    return record if record is None or isinstance(record, dict) else {}
