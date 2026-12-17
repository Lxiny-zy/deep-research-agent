"""Reject obvious mismatches in selected evidence; semantic review remains required."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Collection
from typing import Any

from ..prompting import GENERIC_METRIC_TERMS, GENERIC_TECH_TERMS
from .delivery.math_markdown import replace_citations
from .numeric_attribution import missing_measurements
from .support_numbers import normalize_scientific_numbers

_CITATIONS = re.compile(r"\[(\d+(?:\s*[,，]\s*\d+)*)\]")
_CITATION_GROUP = re.compile(r"\[\d+(?:\s*[,，]\s*\d+)*\](?:\s*\[\d+(?:\s*[,，]\s*\d+)*\])*")
_NAMES = re.compile(
    r"(?<![A-Za-z0-9\\])(?:[A-Z]{2,}[A-Za-z0-9]*|[A-Z][A-Za-z0-9]{2,})(?:\+\+)?"
)
# 与 prompting.VERBATIM_RULE 同源：指标词并入 _ORDINARY，技术词仅作为次级专名处理。
_GENERIC_METRIC_TERMS = GENERIC_METRIC_TERMS
_GENERIC_TECH_TERMS = GENERIC_TECH_TERMS
_ORDINARY = (
    frozenset(
        "the this these those each all using from with without where when which while "
        "however therefore hence for and but not our ours proposed baseline baselines "
        "figure fig table equation eq "
        "claim evidence original summary introduction methods method results result "
        "discussion conclusion conclusions limitation limitations data note given "
        "according abstract appendix section chapter performance accuracy training optimization "
        "classification prediction evaluation comparison experimental experiment overall average "
        "total sample group method model network algorithm input output paragraph slide "
        "page".split()
    )
    | _GENERIC_METRIC_TERMS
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
_TRANSLATED_NAMES = {
    "深度展开": "deep unfolding",
    "展开网络": "deep unfolding",
    "即插即用": "pnp",
    "自注意力": "self-attention",
    "交叉注意力": "cross-attention",
    "多头注意力": "multi-head attention",
    "残差连接": "residual connection",
    "对比学习": "contrastive learning",
    "知识蒸馏": "knowledge distillation",
    "扩散模型": "diffusion",
    "混合专家": "mixture of experts",
}
_INLINE_GLOSS = re.compile(
    r"(?P<zh>[\u4e00-\u9fff][\u4e00-\u9fff·—\-]{1,24})\s*[（(]\s*"
    r"(?P<en>[A-Za-z][A-Za-z0-9\s\-/,+]{1,80})\s*[）)]"
)
_GLOSS_CATEGORY = re.compile(r"(?:方法|基线|模型|网络|算法|数据集|指标|工作)$")


def _inline_gloss_aliases(
    text: str,
) -> tuple[dict[str, tuple[str, ...]], dict[str, tuple[str, ...]]]:
    """Extract paragraph-local '中文译名（English Name, ACRONYM）' bilingual mappings.

    Only accepts a single English translation or an explicit 2-tuple where one
    entry is the acronym of the other; parenthetical lists of distinct methods
    (e.g. '基线（MST, CST）') must never alias each other, and category-word
    prefixes do not register ``zh_to_en`` aliases.
    """
    normalized = unicodedata.normalize("NFKC", replace_citations(text, lambda _: ""))
    zh_to_en: dict[str, list[str]] = {}
    en_to_en: dict[str, list[str]] = {}
    for match in _INLINE_GLOSS.finditer(normalized):
        zh = match.group("zh").strip()
        parts = [
            re.sub(r"\s+", " ", part).strip().casefold()
            for part in re.split(r"[,;/，；]", match.group("en"))
        ]
        english = [
            part
            for part in dict.fromkeys(parts)
            if len(part) >= 2 and part not in _FUNCTION_WORDS
        ]
        if not zh or not english:
            continue
        is_category = bool(_GLOSS_CATEGORY.search(zh))
        if len(english) == 1:
            if not is_category:
                zh_to_en.setdefault(zh, []).extend(english)
        elif len(english) == 2:
            full, short = sorted(english, key=len, reverse=True)
            if re.fullmatch(r"[a-z0-9]{2,8}", short) and _spelled_out(full, short):
                if not is_category:
                    zh_to_en.setdefault(zh, []).extend(english)
                en_to_en.setdefault(full, []).append(short)
                en_to_en.setdefault(short, []).append(full)
        # 三个及以上或非全称-缩写配对：并列列表，不是译名，不登记
    return (
        {k: tuple(dict.fromkeys(v)) for k, v in zh_to_en.items()},
        {k: tuple(dict.fromkeys(v)) for k, v in en_to_en.items()},
    )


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


def _contains(
    text: str, name: str, extra_aliases: dict[str, tuple[str, ...]] | None = None
) -> bool:
    # 原文常写复数（the HSIs、CASSIs），正文写单数「HSI」仍是同一专名
    aliases = (name, *_NAME_ALIASES.get(name, ()), *((extra_aliases or {}).get(name, ())))
    return any(
        re.search(r"(?<![a-z0-9])" + re.escape(alias) + r"s?(?![a-z0-9])", text) is not None
        for alias in dict.fromkeys(aliases)
    )


_ACRONYM = re.compile(r"(?<![A-Za-z0-9])[A-Z]{3,8}(?![A-Za-z0-9])")
_FUNCTION_WORDS = frozenset("a an and for in of on the to with".split())


def _entity_text(record: dict[str, Any]) -> str:
    """发现的实体名，去掉 TeX 记号后与正文同样归一化：RDLUF-Mix$S^2$ ↔ RDLUF-MixS²。"""
    entity = re.sub(r"[$^{}\\]", "", str(record.get("entity") or ""))
    return unicodedata.normalize("NFKC", entity).casefold()


def _spelled_out(text: str, acronym: str) -> bool:
    """正文用缩写、原文写全称：CASSI ↔ coded aperture snapshot spectral imaging。

    只比对连续单词的首字母（另算一遍去掉虚词的），不按领域维护缩写表。三到八个字母的
    全大写缩写才参与；这是机械预检，语义是否支持仍由核验模型判断。
    """
    words = re.findall(r"[a-z][a-z0-9]*", text)
    return any(
        acronym in "".join(word[0] for word in group)
        for group in (words, [word for word in words if word not in _FUNCTION_WORDS])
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


def citation_sentences(text: str) -> list[tuple[str, set[int]]]:
    """Bind each assertion to its own printed citations before checking the selected quotes."""
    return [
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


def _covers(approved: str, sentence: str) -> bool:
    if sentence in approved:
        return True
    return approved in sentence and len(approved) >= 0.6 * len(sentence)


def alignment_issue(
    text: str,
    citations: list[int],
    ids: list[str],
    evidence: list[dict[str, Any]],
    *,
    check_numbers: bool = True,
    anchored_ids: set[str] | None = None,
    analysis_sentences: Collection[str] = (),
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
    zh_glosses, en_glosses = _inline_gloss_aliases(text)
    compact_analysis = {
        cleaned
        for item in analysis_sentences
        if (
            cleaned := "".join(replace_citations(item, lambda _: "").split()).strip(
                "，,。！？；;.!? "
            )
        )
    }
    sentences = citation_sentences(text)
    implicit_unit = not any(explicit for _, explicit in sentences)
    explicit_entities = {
        record["entity"].strip().casefold()
        for record in evidence
        if isinstance(record.get("entity"), str) and record["entity"].strip()
    }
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
        names_all, numbers = _names(sentence, evidence), _numbers(numeric_sentence)
        # 通用技术词作为次级专名：若本身是显式评测实体则按主专名核对；
        # 否则有其他主专名或数值时不单独要求其逐字出现，作为唯一锚点时仍严格核对。
        primary_names = (names_all - _GENERIC_TECH_TERMS) | (names_all & explicit_entities)
        if primary_names:
            names = primary_names
        elif numbers:
            names = set()
        else:
            names = names_all
        # 方法名里的数字（RDLUF-Mix$S^2$、DAUHST-9stg）是名字的一部分：发现的实体名已随陈述
        # 核验过，其中的数字不必再在摘录里出现一次。回放的 3 段「数值无依据：2」都是这种情况。
        support_numbers = set().union(
            *(
                evidence_numbers(
                    normalize_scientific_numbers(
                        str(record.get("quote", "")) + "\n" + str(record.get("entity") or "")
                    )
                )
                for record in records
            )
        )
        missing, calculations = _computed_numbers(numeric_sentence, support_numbers)
        measurements = (
            missing_measurements(
                numeric_sentence, numbers, missing, (str(row.get("quote", "")) for row in records)
            )
            if check_numbers and numbers and not calculations
            else []
        )
        entry: dict[str, Any] = {
            "citations": sorted(scope),
            "required_names": sorted(names),
            "required_numbers": sorted(str(n) for n in numbers),
            "selected_evidence_ids": [record["id"] for record in records],
            "missing_numbers": sorted(str(n) for n in missing),
            **({"missing_measurements": measurements} if measurements else {}),
            "calculation_issues": calculations,
            # 供修订者定位：是哪一句、它自己带不带引用、所选摘录里有没有它的专名或数值
            "excerpt": " ".join(replace_citations(sentence, lambda _: "").split())[:60],
            "binds": binds,
        }
        if diagnostics is not None:
            diagnostics["sentences"].append(entry)
        if (check_numbers and missing) or calculations or measurements:
            values = "、".join(measurements or [str(n) for n in sorted(missing)])
            return fail(
                "unsupported_number_or_calculation",
                "所选依据不支持句中数值或显式计算" + (f"：{values}" if values else ""),
            )
        clean_sentence = "".join(replace_citations(sentence, lambda _: "").split()).strip(
            "，,。！？；;.!? "
        )
        is_analysis = bool(
            clean_sentence
            and not numbers
            and any(_covers(approved, clean_sentence) for approved in compact_analysis)
        )
        if is_analysis:
            # 显式角标句的专名只能在本句角标对应的 records 内锚定，不得借用句外引用；
            # 仅无显式角标的归纳句或隐式单元才在全单元 selected 范围内锚定。
            name_scope = records if explicit else selected
            grounded_all = True
            for name in names:
                if not any(
                    str(record.get("entity") or "").casefold() == name
                    or _contains(
                        unicodedata.normalize(
                            "NFKC", normalize_scientific_numbers(str(record.get("quote", "")))
                        ).casefold(),
                        name,
                        en_glosses,
                    )
                    or _contains(_entity_text(record), name, en_glosses)
                    or (
                        len(name) >= 3
                        and name.isalpha()
                        and (
                            _spelled_out(
                                unicodedata.normalize(
                                    "NFKC",
                                    normalize_scientific_numbers(str(record.get("quote", ""))),
                                ).casefold(),
                                name,
                            )
                            or _spelled_out(_entity_text(record), name)
                        )
                    )
                    for record in name_scope
                ):
                    grounded_all = False
                    break
            if not grounded_all:
                entry["anchored"] = False
                return fail(
                    "selected_excerpt_missing_anchor",
                    "分析归纳句出现了所选依据未提及的具名专名，请收窄为已核验对象",
                )
            entry["anchored"] = True
            if binds:
                hosted.update(record["id"] for record in records)
            continue
        if not numbers and not names:
            if binds:
                hosted.update(record["id"] for record in records)
            continue
        matches = (
            names
            | {name for term, name in _TRANSLATED_NAMES.items() if term in sentence}
            | {
                alias
                for term, aliases in zh_glosses.items()
                if term in sentence
                for alias in aliases
            }
        )
        acronyms = {
            match[0].casefold()
            for match in _ACRONYM.finditer(
                unicodedata.normalize("NFKC", replace_citations(sentence, lambda _: ""))
            )
        } & names
        sentence_anchored = False
        for record in records:
            raw_quote = str(record.get("quote", ""))
            quote = unicodedata.normalize(
                "NFKC", normalize_scientific_numbers(raw_quote)
            ).casefold()
            key = record["id"]
            requires_anchor.add(key)
            # 论文常写 "the proposed network"：发现的实体已随陈述一起对照摘录核验过，
            # 摘录不必再逐字写出方法名。实体常带修饰（"CCoT (Ours)"、"Traditional model-based
            # SCI reconstruction methods"）或 TeX 记号，句中专名是其中一个完整的词即算对上；
            # 原文写全称、正文写缩写（CASSI）同样算对上。第十七轮回放的 6 段此类拒绝
            # 都是核验模型判断正确、专名比对过严。
            entity = _entity_text(record)
            name_match = (
                str(record.get("entity") or "").casefold() in names
                or any(
                    _contains(quote, name, en_glosses) or _contains(entity, name, en_glosses)
                    for name in matches
                )
                or any(_spelled_out(quote, name) or _spelled_out(entity, name) for name in acronyms)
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
        entry["anchored"] = sentence_anchored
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
    text: str,
    citations: list[int],
    ids: list[str],
    evidence: list[dict[str, Any]],
    *,
    analysis_sentences: Collection[str] = (),
) -> dict[str, Any]:
    """Explain the existing gate without changing its acceptance criteria."""
    diagnostics: dict[str, Any] = {}
    issue = alignment_issue(
        text,
        citations,
        ids,
        evidence,
        analysis_sentences=analysis_sentences,
        diagnostics=diagnostics,
    )
    diagnostics["status"] = "fail" if issue else "pass"
    return diagnostics


MISSING_ANCHOR = "selected_excerpt_missing_anchor"
MISSING_NUMBER = "unsupported_number_or_calculation"


def reselectable(diagnostics: dict[str, Any] | None) -> bool:
    """这次拒绝是不是「摘录指错了」：换一组摘录有可能通过，值得让核验者重选一次。

    所选摘录缺专名或数值都算；显式算式本身算错了不算——那是正文的错，重选摘录无济于事。
    """
    if not isinstance(diagnostics, dict) or diagnostics.get("status") != "fail":
        return False
    if diagnostics.get("code") == MISSING_ANCHOR:
        return True
    return diagnostics.get("code") == MISSING_NUMBER and not any(
        entry.get("calculation_issues") for entry in diagnostics.get("sentences", [])
    )


def mismatched_sentences(diagnostics: dict[str, Any]) -> list[dict[str, Any]]:
    """所选摘录对不上的句子：``{"excerpt", "anchors", "names", "citations"}``。

    两种情况：句中数值不在所选摘录里；带专名或数值、自己有引用的句子，所选摘录里一个
    都对不上。只是多选了一条无关摘录（每句都已有对得上的摘录）时返回空列表。
    """
    rows = []
    for entry in diagnostics.get("sentences", []):
        names = list(entry.get("required_names") or [])
        if entry.get("missing_measurements") or entry.get("missing_numbers"):
            anchors = list(entry.get("missing_measurements") or entry["missing_numbers"])
            names = []
        elif (
            entry.get("binds")
            and entry.get("selected_evidence_ids")
            and entry.get("anchored") is False
            and (names or entry.get("required_numbers"))
        ):
            anchors = [*names, *entry.get("required_numbers", [])]
        else:
            continue
        rows.append(
            {
                "excerpt": entry.get("excerpt", ""),
                "anchors": anchors[:6],
                "names": names,
                "measurements": list(
                    entry.get("missing_measurements") or entry.get("missing_numbers") or []
                )[:6],
                "citations": list(entry.get("citations") or [])[:6],
            }
        )
    return rows


def names_elsewhere(
    names: list[str], evidence: list[dict[str, Any]], citations: list[int]
) -> dict[str, list[int]]:
    """句中专名出现在哪些「本单元没有引用」的已核验摘录里：专名 → 引用编号。

    只用来提示修订者改引或补引。提示不是支持结论，改后的句子照常重新核验。
    """
    found: dict[str, list[int]] = {}
    for record in evidence:
        citation = record.get("citation")
        if not isinstance(citation, int) or citation < 0 or citation in citations:
            continue
        quote = unicodedata.normalize(
            "NFKC", normalize_scientific_numbers(str(record.get("quote", "")))
        ).casefold()
        for name in names:
            if citation not in found.get(name, []) and _contains(quote, name):
                found.setdefault(name, []).append(citation)
    return {name: sorted(values) for name, values in found.items()}
