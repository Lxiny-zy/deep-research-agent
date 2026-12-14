"""Check explicit measurement units and locate possible sources for a revision.

Bare-number support and arithmetic stay with report.validation. A unit omitted
in a quote can be implicit in a table or its context. Only explicit conflicts
are grounds for a new rejection here. A candidate never confers support.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Iterator
from decimal import Decimal, InvalidOperation, localcontext
from typing import Any, NamedTuple

from ..quantities import _UNIT_PATTERN, normalize_unit
from .delivery.math_markdown import replace_citations
from .support_numbers import normalize_scientific_numbers

_ALIASES = {
    "毫秒": "ms",
    "秒": "s",
    "分钟": "min",
    "小时": "h",
    "纳米": "nm",
    "微米": "μm",
    "毫米": "mm",
    "厘米": "cm",
    "分贝": "db",
    "percent": "%",
    "per cent": "%",
    "个百分点": "pp",
    "百分点": "pp",
    "percentage points": "pp",
    "percentage point": "pp",
    "p.p.": "pp",
    "公斤": "kg",
    "千克": "kg",
    "赫兹": "hz",
}
_LITERAL_UNITS = "pp|kg|mb|gb|tb|fps|hz|khz|mhz|ghz"
_UNIT = re.compile(
    rf"[ \t]*(?P<unit>{'|'.join(map(re.escape, _ALIASES))}|{_LITERAL_UNITS}|{_UNIT_PATTERN})"
    r"(?![a-zA-Z])",
    re.I,
)


class _Reading(NamedTuple):
    value: Decimal
    unit: tuple[str, float] | None
    label: str

    def physical_value(self) -> tuple[str, Decimal] | None:
        if not self.unit:
            return None
        dimension, scale = self.unit
        with localcontext() as context:
            context.prec = 160
            return dimension, self.value * Decimal(str(scale))


def _readings(text: str, *, claim: bool = False) -> Iterator[_Reading]:
    from ..report.validation import _CALCULATION, _NUMBER

    text = replace_citations(normalize_scientific_numbers(text), lambda _: " ")
    text = unicodedata.normalize("NFKC", text).replace("−", "-").replace(r"\%", "%")
    # Exclude the result at its own position only. The ordinary numeric gate
    # still checks the operation and its inputs, including invalid equations.
    if claim:
        for latex, symbol in ((r"\times", "×"), (r"\cdot", "*"), (r"\div", "÷"), (r"\approx", "≈")):
            text = text.replace(latex, symbol)
    computed = {m.start("result") for m in _CALCULATION.finditer(text)} if claim else set()
    for match in _NUMBER.finditer(text):
        if match.start() in computed or len(match[0]) > 128:
            continue
        try:
            number = Decimal(match[0].replace(",", ""))
        except InvalidOperation:
            continue
        if abs(number.adjusted()) > 10_000:
            continue
        found = _UNIT.match(text, match.end())
        raw = found["unit"].casefold() if found else ""
        unit = normalize_unit(_ALIASES.get(raw, raw))
        # M, K and similar scale suffixes may be names or symbols in prose.
        label = text[match.start() : found.end()] if found else match[0]
        yield _Reading(number, unit if unit[0] else None, label)


def missing_measurements(
    sentence: str,
    numbers: set[Decimal],
    missing: set[Decimal],
    quotes: Iterable[str],
) -> list[str]:
    """Return explicit measurements missing or contradicted in selected quotes."""
    required = [
        item for item in _readings(sentence, claim=True) if item.unit and item.value in numbers
    ]
    if not required:
        return []
    explicit: set[Decimal] = set()
    physical: set[tuple[str, Decimal]] = set()
    for quote in quotes:
        for item in _readings(quote):
            if measurement := item.physical_value():
                explicit.add(item.value)
                physical.add(measurement)
    rejected = []
    for item in required:
        if item.value in missing or (
            item.value in explicit and item.physical_value() not in physical
        ):
            rejected.append(item.label)
    # Keep the existing missing-number diagnostic intact, including bare
    # numbers next to a measurement. Group by value, not string precision.
    labelled = {item.value for item in required}
    rejected.extend(str(value) for value in sorted(missing - labelled))
    return list(dict.fromkeys(rejected))


def measurement_candidates(
    labels: list[str], evidence: list[dict[str, Any]], citations: list[int]
) -> dict[str, list[int]]:
    """Suggest only matching quoted measurements outside the sentence's citations."""
    required = {(item.value, item.unit): item.label for item in _readings("\n".join(labels))}
    if not required:
        return {}
    found: dict[str, set[int]] = {}
    for record in evidence:
        citation = record.get("citation")
        if not isinstance(citation, int) or citation <= 0 or citation in citations:
            continue
        for item in _readings(str(record.get("quote", ""))):
            if label := required.get((item.value, item.unit)):
                found.setdefault(label, set()).add(citation)
    # A common bare integer occurring in many other sources is a poor lead.
    return {label: sorted(matches) for label, matches in found.items() if len(matches) <= 4}
