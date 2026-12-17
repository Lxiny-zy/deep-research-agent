"""Deterministic checks for explicit operation-to-dataset assignments."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable

_ZH_DATA = (
    r"(?:"
    r"(?:(?:独立|留出|保留|外层|内层)?"
    r"(?:测试|评估|验证|训练|开发|校准|调参)"
    r"(?:集|折|样本|队列|数据(?:集|切片|子集)?))"
    r"|"
    r"(?:(?:独立|另[一外]|不同|留出|保留|未见)"
    r"[^。！？；，,;:\n]{0,12}?"
    r"(?:样本|队列|数据(?:集|切片|子集)?|切片|子集|集))"
    r")"
)
_EN_DATA = (
    r"(?:(?:(?:independent|held[- ]out|hold[- ]?out|separate|different|unseen|outer|inner) )?"
    r"(?:(?:test|training|train|validation|evaluation|development|dev|outer|inner) )?"
    r"(?:data(?: ?sets?)?|sets?|subsets?|samples?|cohorts?|slices?|folds?|splits?))\b"
)
_DATA = re.compile(rf"(?:{_ZH_DATA}|{_EN_DATA})", re.I)
_ACTION_SEPARATOR = r"(?:[。！？；，,;]|(?<!\d)\.(?=\s|$))"


def _binding(chinese_actions: str, english_actions: str) -> tuple[re.Pattern[str], ...]:
    """Bind action and dataset within one clause; don't inherit across conjunctions."""
    return (
        re.compile(
            rf"(?P<data>{_ZH_DATA})"
            rf"(?:上|中|(?:仅|只|专门)?(?:被)?用[于来]|(?<=[集折本列据片]))"
            rf"(?:进行|开展|重新|再|模型|对模型进行|最终|最后|独立|严格|正式|仅|只){{0,3}}"
            rf"(?P<action>{chinese_actions})",
            re.I,
        ),
        re.compile(
            rf"(?P<action>{english_actions})\b"
            rf"(?: (?!and\b|or\b|then\b|but\b|not\b|to\b)[\w-]+){{0,4}}"
            rf" (?:on|using|with) (?:(?:the|an?|our|completely|entirely) ){{0,2}}"
            rf"(?P<data>{_EN_DATA})",
            re.I,
        ),
        re.compile(
            rf"(?P<data>{_EN_DATA}) "
            rf"(?:(?:is|are|was|were|only|solely|exclusively|reserved|used|for|to|"
            rf"final|model) ){{1,7}}(?P<action>{english_actions})\b",
            re.I,
        ),
    )


_FITTING = _binding(
    r"训练|拟合|调参|校准|(?:调整|选择|优化)超?参数",
    r"(?:re-?)?(?:train(?:s|ed|ing)?|fit(?:s|ted|ting)?|tun(?:e[ds]?|ing)|"
    r"calibrat(?:e[ds]?|ion|ing))|hyperparameter tuning",
)
_EVALUATION = _binding(
    r"测试|评估|评测|评分|验证",
    r"test(?:s|ed|ing)?|(?:evaluat|validat)(?:e[ds]?|ion|ing)|"
    r"scor(?:e[ds]?|ing)|assess(?:ed|ment)?",
)
_NEGATED_OR_HYPOTHETICAL = re.compile(
    r"是否|能否|建议|假设|如果|若|否认|举例|反例|相比|对比|错误|误以为|不足以|无法|不能"
    r"|(?:没有|并非|并未|未曾|未|不)(?:在|用|使用|将|把|应|可|宜)"
    r"|\b(?:not|never|no|without|whether|if|should|would|could|might|may|"
    r"avoid|unlike|instead of|rather than)\b",
    re.I,
)


def _role(name: str) -> str:
    if re.search(r"训练|开发|\b(?:training|train|development|dev)\b", name, re.I):
        return "training"
    if re.search(r"测试|\btest\b", name, re.I):
        return "test"
    if re.search(r"验证|评估|\b(?:validation|evaluation)\b", name, re.I):
        return "validation"
    return "unlabelled"


def _action_data(patterns: tuple[re.Pattern[str], ...], text: str) -> list[tuple[str, str, str]]:
    result = []
    # Extractors may wrap a sentence at a newline; treat line wrapping as
    # whitespace while keeping punctuation as the actual clause boundary.
    normalized_text = " ".join(text.split())
    for clause in re.split(_ACTION_SEPARATOR, normalized_text):
        if _NEGATED_OR_HYPOTHETICAL.search(clause):
            continue
        for pattern in patterns:
            for match in pattern.finditer(clause):
                name = unicodedata.normalize("NFKC", match["data"]).casefold()
                result.append((_role(name), name, match["action"].casefold()))
    return result


def _distinguishers(name: str) -> set[str]:
    markers: set[str] = set()
    if re.search(r"外层|\bouter\b", name, re.I):
        markers.add("outer")
    if re.search(r"内层|\binner\b", name, re.I):
        markers.add("inner")
    if re.search(
        r"独立|另[一外]|不同|留出|保留|未见|"
        r"\b(?:independent|held[- ]out|hold[- ]?out|separate|different|unseen)\b",
        name,
        re.I,
    ):
        markers.add("distinct")
    return markers


def _same_data(left: tuple[str, str], right: tuple[str, str]) -> bool:
    left_role, left_name = left
    right_role, right_name = right
    if left_role != right_role:
        return False

    # Named train/validation/test partitions are meaningful data roles, but
    # explicit, conflicting split identifiers still denote different sets.
    left_markers = _distinguishers(left_name)
    right_markers = _distinguishers(right_name)
    if left_markers and right_markers and not left_markers.intersection(right_markers):
        return False
    if left_markers.intersection(right_markers):
        return True
    if left_role in {"training", "test", "validation"}:
        return True
    return re.sub(r"\b(?:the|a|an)\b|[\s_-]+", "", left_name) == re.sub(
        r"\b(?:the|a|an)\b|[\s_-]+", "", right_name
    )


def mentions_fitting_data(text: str) -> bool:
    """Avoid sentence-to-evidence binding for units without a fitted-data claim."""
    normalized = " ".join(text.split())
    return any(pattern.search(normalized) for pattern in _FITTING)


def _operation(action: str) -> str:
    if re.search(r"调参|调整|选择|优化|tune|hyperparameter", action, re.I):
        return "tune"
    if re.search(r"校准|calibrat", action, re.I):
        return "calibrate"
    return "model_fit"


def data_role_issue(
    statement: str,
    quotes: Iterable[str],
    *,
    train_data: str = "",
    non_factual: bool = False,
) -> str | None:
    """Flag a fitted-data claim when its cited source assigns that set elsewhere."""
    claimed = [
        (role, name, _operation(action)) for role, name, action in _action_data(_FITTING, statement)
    ]
    if train_data.strip():
        for match in _DATA.finditer(unicodedata.normalize("NFKC", train_data)):
            claimed.append((_role(match[0].casefold()), match[0].casefold(), "model_fit"))
    if not claimed:
        return None
    if non_factual:
        return "训练、拟合或调参所用的数据属于实验事实，不能作为编排说明免检"
    source_quotes = tuple(quotes)
    for candidate in claimed:
        fitted = any(
            _same_data(candidate[:2], item[:2]) and _operation(item[2]) == candidate[2]
            for quote in source_quotes
            for item in _action_data(_FITTING, quote)
        )
        evaluated = any(
            _same_data(candidate[:2], item[:2])
            for quote in source_quotes
            for item in _action_data(_EVALUATION, quote)
        )
        if evaluated and not fitted:
            return (
                "所引原文将该批数据绑定到评估步骤，未支持将它改作训练、拟合、调参或校准数据。"
                "请分开表述操作和数据，只保留原文明确的对应关系。"
            )
    return None
