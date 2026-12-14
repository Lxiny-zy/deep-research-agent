"""Select optional methods from explicit requests, without reading source documents."""

from __future__ import annotations

import re

from ..workbench.requested_content import instruction_text

_METHODS = {
    "comparison": re.compile(
        r"比较(?!难|容易|简单|复杂|好|差|大|小|高|低|多|少)|对比|可比性|排名|基准测试|"
        r"\b(?:compar(?:e[ds]?|ing|isons?|ative|ability|able)|benchmarks?|versus|vs)\b",
        re.I,
    ),
    "derivation": re.compile(
        r"推导|推演|数学证明|公式|\b(?:derivations?|deriv(?:e[ds]?|ing)|equations?|proofs?)\b",
        re.I,
    ),
    "ablation": re.compile(r"消融|\bablat(?:ions?|e[ds]?|ing)\b", re.I),
}

# A removal alone may be a document edit. Require a component and a reported
# outcome in the same clause, in either order, before inferring ablation.
_COMPONENT = (
    r"(?:模块|组件|分支|特征|注意力|编码器|解码器|损失项|层|跳连|"
    r"\b(?:module|component|branch|feature|attention|encoder|decoder|block|layer|loss term)s?\b)"
)
_REMOVAL = (
    r"(?:移除|去掉|去除|删除|拿掉|禁用|关闭|\b(?:remov(?:e[ds]?|ing|al)|disabl(?:e[ds]?|ing))\b)"
)
_INTERVENTION = re.compile(
    rf"{_REMOVAL}.{{0,32}}?{_COMPONENT}|{_COMPONENT}.{{0,20}}?{_REMOVAL}", re.I
)
_OUTCOME = re.compile(
    r"性能|效果|精度|准确率|误差|召回率|得分|指标|影响|贡献|"
    r"\b(?:performance|accuracy|precision|recall|error|score|metrics?|impact|effect|contribution)\b",
    re.I,
)
_CLAUSE = re.compile(
    r"[，,。！？!?；;\n]|\.(?=\s|$)|但是?|然而|而是|\b(?:but|instead|however)\b", re.I
)
_EXCLUSION = re.compile(
    r"(?:不必|不要|无需|不需要|不得|不能|禁止|不含|不用|不要求|避免|排除|跳过|省略|"
    r"不(?=做|分析|进行|比较|对比|推导|消融)|"
    r"\b(?:without|skip|avoid|omit|exclude|no|never|do not|don['’]t|not(?! only))\b)",
    re.I,
)
_KEEP = re.compile(
    r"(?:不要|不得|不能)(?:遗漏|漏掉|跳过|省略)|\b(?:do not|don['’]t)\s+(?:skip|omit|exclude)\b",
    re.I,
)
# Keep a bare list item under the same negation, but split a fresh imperative
# with its own object ("do not compare models, compare datasets instead").
_LIST_SEPARATOR = re.compile(
    r"[，,][ \t]*(?=or\b|(?:derive|derivations?|compare|comparisons?|ablate|ablations?)\b"
    r"[ \t]*(?:,|or\b)|(?:推导|消融|比较|对比)[ \t]*(?:[，,]|或|和|以及))",
    re.I,
)


def select_specialties(instructions: str, *, confirmed_comparison: bool = False) -> list[str]:
    """A scoped request can coexist with an exclusion about another target."""
    requested: set[str] = set()
    excluded: set[str] = set()
    implicit_ablation = False
    text = _LIST_SEPARATOR.sub(" ", instruction_text(instructions))
    for clause in _CLAUSE.split(text):
        clause = _KEEP.sub("", clause)
        negation = _EXCLUSION.search(clause)
        boundary = negation.start() if negation else len(clause)
        for method, pattern in _METHODS.items():
            match = pattern.search(clause)
            if match:
                (requested if match.start() < boundary else excluded).add(method)
        if _INTERVENTION.search(clause[:boundary]) and _OUTCOME.search(clause[:boundary]):
            implicit_ablation = True
    if implicit_ablation and "ablation" not in excluded:
        requested.add("ablation")
    if confirmed_comparison and "comparison" not in excluded:
        requested.add("comparison")
    return [method for method in _METHODS if method in requested]
