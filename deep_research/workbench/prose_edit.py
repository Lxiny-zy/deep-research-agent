"""Source-bound edits of rejected paragraphs; all untouched text stays byte-for-byte."""

from __future__ import annotations

import json
import re
from difflib import SequenceMatcher
from typing import Any

from pydantic import BaseModel

from ..prompting import (
    EVIDENCE_MODALITY_RULES,
    MEASUREMENT_SCOPE_RULES,
    VERBATIM_RULE,
    PrefixPrompt,
    absence_rule,
    leaf_system_prompt,
    structured_system_prompt,
    synthesis_rules,
)
from .delivery.markdown import _parser, parse_blocks
from .delivery.math_markdown import citation_text
from .prose_review import ProseReviewer, pointed_reason
from .support import ABSENCE_WORDING_ONLY, SupportUnit


class ProseEdit(BaseModel):
    unit_id: str
    replacement: str


class ProseEdits(BaseModel):
    edits: list[ProseEdit]


class UnchangedProseError(ValueError):
    """The proposed repair repeats rejected content; another review cannot help."""


_SYSTEM = (
    "你只修订指定的报告段落，不重写全文。逐条解决 problem 指出的问题；problem 引出了具体原句时"
    "只改或删这些句子，段内其余内容逐字保留。"
    "删除或收窄无依据的解释，不加入新事实，不把相关关系写成因果。"
    # 修订稿要重新通过同一套逐句机械比对。此前局部修订者没有这条（只有写作者有），
    # 换个说法改写被退回的句子时常把专名改成同义词或并入另一条素材的数字，下一轮又被退回
    "修订后的句子同样逐句核对（素材原文即证据的 quote，对象名即 entity）：" + VERBATIM_RULE
    + "problem 指出某句的专名或数值没有出现在所引摘录里时，按顺序选一种改法："
    "它见于给定证据中另一编号的 quote，就改引或补引该编号；"
    "该句可以拆开，就拆成各自引用对应素材的短句；"
    "都不行就删去或改写这个专名或数值。不能只换说法保留它，也不能删去句子必需的专名、数字或"
    "限定条件来绕过比对。"
    "缺失类断言按 problem 给出的改法处理：problem 指出原文已有该内容的，删去该断言；"
    "problem 指定了句式或改法的，照它改；其余按下面「缺失类表述」的写法改写或删去。"
    "可以修正引用，但只能使用给定证据中的本次引用编号，不能复制引句里的原论文编号。"
    "建议、问题和待确认项若提及已报告的数值或实验设置，这部分事实仍须保留或补上对应引用；"
    "也可删去重复的已知条件，写成不夹带事实断言的简短核查建议，不能仅改句式来免除引用。"
    "每个 unit_id 恰好返回一个 replacement，保留原段的 Markdown 结构与行内格式；"
    "列表项保留原有编号/标记，表格行保留列数与顺序，不添加其他条目、行、标题或章节。"
    "保持语言与文体；仅在问题明确为文体时调整措辞或标点，事实问题不能仅改标点敷衍。"
    "相邻段落只用于理解指代，不是证据，不修改它们。"
    + EVIDENCE_MODALITY_RULES
    + MEASUREMENT_SCOPE_RULES
)


def _shape(unit: SupportUnit, text: str) -> tuple[str, ...] | None:
    blocks = parse_blocks(text)
    if unit.kind == "translation":
        if (
            not blocks
            or blocks[0].kind != "heading"
            or not any(
                block.kind not in {"heading", "rule"} and block.plain().strip() for block in blocks
            )
        ):
            return None
        lines = text.splitlines()
        headings = [
            "\n".join(lines[token.map[0] : token.map[1]])
            for token in _parser().parse(text)
            if token.type == "heading_open" and token.map
        ]
        return ("translation", *headings)
    if len(blocks) != 1:
        return None
    if "\n表头：" in unit.context:
        if len(text.splitlines()) != 1 or blocks[0].kind != "paragraph":
            return None
        # GFM treats only unescaped pipes as cell separators (also in code spans).
        separators, slashes = 0, 0
        for char in text:
            if char == "|" and slashes % 2 == 0:
                separators += 1
            slashes = slashes + 1 if char == "\\" else 0
        if not separators:
            return None
        return ("row", str(separators), str(text.startswith("|")), str(text.endswith("|")))
    if blocks[0].kind == "list" and len(blocks[0].items) == 1 and len(text.splitlines()) == 1:
        if any(
            token.type
            not in {
                "bullet_list_open",
                "bullet_list_close",
                "ordered_list_open",
                "ordered_list_close",
                "list_item_open",
                "list_item_close",
                "paragraph_open",
                "paragraph_close",
                "inline",
            }
            for token in _parser().parse(text)
        ):
            return None
        marker = re.match(r"^(?:[-+*]|\d+[.)])\s+", text)
        return ("list", marker[0]) if marker else None
    if blocks[0].kind == "paragraph" and not text.startswith("|"):
        return ("paragraph",)
    return None


_WITHDRAW_RULE = (
    "can_withdraw 为 true 的段落：删去无依据内容后已没有可保留的事实时，"
    "该 unit_id 的 replacement 返回空字符串，表示整段撤回；"
    "不要为保留篇幅留下只换了说法的无依据内容。can_withdraw 为 false 的段落必须给出修订后的文字。"
)

# 只撤回核验者明确判为不支持或存疑的段落。其余代码（证据映射越界、专门核验记录缺失、
# 归类与当前规则不一致等）说的是核验记录本身的状态，段落内容未必有问题，不能靠删正文解决。
_WITHDRAWABLE_CODES = frozenset({"unsupported"})
_LINE_PREFIX = re.compile(r"^第\s*\d+\s*行[：:]\s*")
_HEADING = re.compile(r"^#{1,6}\s")
_TABLE_NOTES_LABEL = "**口径脚注**"
_LIST_MARKER = re.compile(r"^(?:[-+*]|\d+[.)])\s+")
# 重写后的段落与它改自的那一段的最低相似度；同一章节里讲不同内容的两段远低于这个值
_SAME_PARAGRAPH = 0.5


def _pointer_only(record: dict[str, Any]) -> set[str]:
    """核验模型判为支持、只是所选摘录与句中专名或数值对不上的单元。

    这是依据指认的问题，不是内容无据：段落留在正文里继续修订或标注，不撤回。
    """
    return {
        decision["unit_id"]
        for decision in record.get("decisions", [])
        if isinstance(decision, dict)
        and isinstance(decision.get("alignment_review"), dict)
        and decision["alignment_review"].get("status") == "fail"
    }


def _wording_only(record: dict[str, Any]) -> set[str]:
    """全文回查已确认缺失、只是句子没有限定为「本次取得的全文文本中未见」的单元。

    这是措辞要求，不是事实问题：改法唯一且照做即可通过，不是撤回的理由。
    全文找到反例（原文其实有该内容）的单元不在此列，仍按不支持处理。
    """
    return {
        decision["unit_id"]
        for decision in record.get("decisions", [])
        if isinstance(decision, dict)
        and str(decision.get("reason", "")).startswith(ABSENCE_WORDING_ONLY)
    }


def revision_key(text: str) -> str:
    """认出「同一段修订稿」的键：忽略空白与程序补上的公式标记。"""
    return re.sub(r"[\s$]", "", text)


def _withdrawable(
    markdown: str, units: list[SupportUnit], locations: list[dict[str, Any]]
) -> dict[str, tuple[int, int]]:
    """可以整段撤回的正文单元 → 行范围。

    只收单个段落和单行列表项。标题、表格行、表题、代码与公式块、摘要译文不撤回：
    它们或是文档骨架，或由程序按证据渲染，删去一行会破坏结构或绑定记录。
    """
    lines = markdown.splitlines(keepends=True)
    protected = {
        token.map[0]
        for token in _parser().parse(markdown)
        if token.map and token.type in {"fence", "code_block", "math_block"}
    }
    captions = {
        unit.context.split("\n表题：", 1)[1].split("\n表头：", 1)[0].strip()
        for unit in units
        if "\n表题：" in unit.context
    }
    # 表格下方的「口径脚注」是程序随表格一起渲染的：删去一条，表格就与渲染记录对不上
    # （「表格标题、单位或口径脚注已被改写」是硬门）。线上综述因此多跑了一轮整篇重写。
    footnotes: set[int] = set()
    plain = markdown.splitlines()
    for index, line in enumerate(plain):
        if line.strip() != _TABLE_NOTES_LABEL:
            continue
        cursor = index + 1
        while cursor < len(plain) and (
            not plain[cursor].strip() or _LIST_MARKER.match(plain[cursor].lstrip())
        ):
            footnotes.add(cursor)
            cursor += 1
    spans: dict[str, tuple[int, int]] = {}
    for unit, location in zip(units, locations, strict=True):
        if unit.kind == "translation" or unit.text in captions:
            continue
        if location["start_line"] - 1 in footnotes:
            continue
        shape = _shape(unit, unit.text)
        if shape is None or shape[0] not in {"paragraph", "list"}:
            continue
        start, end = location["start_line"] - 1, location["end_line"]
        original = "".join(lines[start:end])
        if start in protected or original.strip().replace("\r\n", "\n") != unit.text:
            continue
        if shape[0] == "list" and end < len(lines) and lines[end].strip():
            # 带子项的列表项：删去父项会让子项改挂到别处。
            indent = len(original) - len(original.lstrip(" \t"))
            if len(lines[end]) - len(lines[end].lstrip(" \t")) > indent:
                continue
        spans[unit.id] = (start, end)
    return spans


def _keeping_sections(
    wanted: list[str], units: list[SupportUnit], locations: list[dict[str, Any]]
) -> list[str]:
    """撤回不清空章节：每个章节至少留下一段正文，剩下的那一段留给后续修订。"""
    sections = {location["id"]: location["section"] for location in locations}
    remaining: dict[str, int] = {}
    for unit in units:
        if not _HEADING.match(unit.text):
            remaining[sections[unit.id]] = remaining.get(sections[unit.id], 0) + 1
    chosen = []
    for uid in wanted:
        if remaining.get(sections[uid], 0) > 1:
            remaining[sections[uid]] -= 1
            chosen.append(uid)
    return chosen


def _apply(lines: list[str], edits: list[tuple[int, int, str]]) -> str:
    """自后向前替换；空替换表示撤回该段，前后只留一个空行，不让相邻块粘连。"""
    for start, end, replacement in sorted(edits, reverse=True):
        if replacement:
            lines[start:end] = [replacement]
            continue
        del lines[start:end]
        while (
            start < len(lines)
            and not lines[start].strip()
            and (start == 0 or not lines[start - 1].strip())
        ):
            del lines[start]
    return "".join(lines)


_CITES_THEN_STOP = re.compile(r"\s*((?:\[\d+(?:\s*[,，]\s*\d+)*\]\s*)*)([。！？.!?；;]?)")
_CITE_MARK = re.compile(r"\[\d+(?:\s*[,，]\s*\d+)*\]")
_SENTENCE_END = "。！？.!?"
_CLAUSE_JOIN = "，,；;、：:"
# 删去无据句子后至少要剩下这么多正文字符，否则整段已无内容可留
_MIN_REMAINDER = 16


def _drop_fragment(text: str, fragment: str) -> str | None:
    """从段落里删去一个逐字片段，并收拾它留下的标点。删不干净时返回 None。

    片段是整句时连同它句末的引用角标与句号一起删；是句中靠后的分句时，前面的逗号、分号
    一并去掉，句末的引用角标与句号留给前半句。
    """
    at = text.find(fragment)
    if at < 0 or text.find(fragment, at + 1) >= 0:
        return None
    head, tail = text[:at], text[at + len(fragment) :]
    kept = head.rstrip()
    whole_sentence = not kept or kept[-1] in _SENTENCE_END or bool(_LIST_MARKER.fullmatch(head))
    follow = _CITES_THEN_STOP.match(tail)
    assert follow is not None
    if whole_sentence:
        rest = tail if fragment.rstrip()[-1] in _SENTENCE_END else tail[follow.end() :]
        return head + rest.lstrip()
    if kept[-1] not in _CLAUSE_JOIN:
        return None
    kept = kept.rstrip(_CLAUSE_JOIN).rstrip()
    stop = fragment.rstrip()[-1]
    if stop in _SENTENCE_END:
        return kept + stop + tail
    if not follow.group(2):
        # 片段后面还接着同一句的其他分句：从中间挖掉会改变句意，交给整段处理。
        return None
    # 分句后面的引用角标是给这个分句的，随它一起删；前半句保留自己的角标与句末标点。
    return kept + follow.group(2) + tail[follow.end() :]


def _without_unsupported(unit: SupportUnit, fragments: list[str]) -> str | None:
    """段落删去核验者指出的无据句子后的文字；剩不下实质内容或结构变了则返回 None。"""
    shape = _shape(unit, unit.text)
    if shape is None or shape[0] not in {"paragraph", "list"} or "\n" in unit.text:
        return None
    text = unit.text
    for fragment in fragments:
        trimmed = _drop_fragment(text, fragment)
        if trimmed is None:
            return None
        text = trimmed
    text = text.rstrip()
    if _CITE_MARK.search(unit.text) and not _CITE_MARK.search(text):
        # 删完之后整段没有引用了：剩下的内容失去出处，不能当作已核验内容留下。
        return None
    plain =_LIST_MARKER.sub("", re.sub(r"\[\d+(?:\s*[,，]\s*\d+)*\]", "", text))
    if len("".join(plain.split())) < _MIN_REMAINDER or _shape(unit, text) != shape:
        return None
    return text


def withdraw_units(
    reviewer: ProseReviewer,
    markdown: str,
    record: dict[str, Any],
    *,
    evidence_problems: list[tuple[str, str]] | None = None,
) -> tuple[str, list[dict[str, str]]] | None:
    """修订用尽后仍未获证据支持的段落整段撤回，其余正文逐字不变。

    这是修订循环之后的确定性收尾，不调用模型：正式交付物里只留核验通过的内容，
    撤回的段落连同原因记入修订记录。两类段落会被撤回：核验者判为不支持或存疑的，
    以及 ``evidence_problems``（段落摘录, 原因）指出的引用越界、数值无依据、算式错误——
    调用方只应传入这类证据问题，文体与排版问题不是撤回的理由。
    核验自身没有跑完的段落不在此列（那不是内容问题），核验模型判为支持、只是所选摘录
    对不上的段落不在此列（见 ``_pointer_only``），无法定位到单个段落的问题
    （缺章节、表格、任务要求覆盖）也不在此列。返回 ``None`` 表示没有可撤回的段落。
    """
    from .prose_review import verification_incomplete

    bound, findings = reviewer.check_findings(markdown, record)
    if not bound:
        return None
    units, locations = reviewer.units(markdown)
    kept = _pointer_only(record) | _wording_only(record)
    reasons: dict[str, list[str]] = {}
    for finding in findings:
        uid = finding.get("unit")
        if uid is None or uid in kept or finding.get("code") not in _WITHDRAWABLE_CODES:
            continue
        message = _LINE_PREFIX.sub("", str(finding.get("message", "")))
        if not verification_incomplete(message):
            reasons.setdefault(uid, []).append(message)
    located = _locate_problems(units, list(evidence_problems or []), strict=False) or {}
    for uid, messages in located.items():
        reasons.setdefault(uid, []).extend(messages)
    spans = _withdrawable(markdown, units, locations)
    by_id = {unit.id: unit for unit in units}
    sections = {location["id"]: location["section"] for location in locations}
    # 核验者把问题定位到了个别句子、且该段没有引用越界或无依据数值时，只删这些句子：
    # 线上被判不支持的段落里四成是「其余事实有据，只有一句无据」，整段撤回会连带删掉有据的内容。
    pointed = {
        decision["unit_id"]: [str(item) for item in decision["unsupported_text"]]
        for decision in record.get("decisions", [])
        if isinstance(decision, dict)
        and decision.get("verdict") in {"unsupported", "uncertain"}
        and decision.get("unsupported_text")
    }
    trimmed: dict[str, tuple[str, list[str]]] = {}
    for uid in reasons:
        if uid in spans and uid in pointed and uid not in located:
            text = _without_unsupported(by_id[uid], pointed[uid])
            if text is not None:
                trimmed[uid] = (text, pointed[uid])
    chosen = _keeping_sections(
        [u.id for u in units if u.id in reasons and u.id in spans and u.id not in trimmed],
        units,
        locations,
    )
    if not chosen and not trimmed:
        return None
    withdrawn = [
        {
            "text": by_id[uid].text,
            "reason": "；".join(dict.fromkeys(reasons[uid])),
            "section": sections[uid],
        }
        for uid in chosen
    ] + [
        {
            "text": fragment,
            "reason": "；".join(dict.fromkeys(reasons[uid])),
            "section": sections[uid],
            "scope": "sentence",
        }
        for uid, (_, fragments) in trimmed.items()
        for fragment in fragments
    ]
    lines = markdown.splitlines(keepends=True)
    edits = [(*spans[uid], "") for uid in chosen]
    for uid, (text, _) in trimmed.items():
        start, end = spans[uid]
        original = "".join(lines[start:end])
        indent = original[: len(original) - len(original.lstrip(" \t"))]
        ending = original[len(original.rstrip("\r\n")) :]
        edits.append((start, end, indent + text + ending))
    return _apply(lines, edits), withdrawn


def restore_verified(
    reviewer: ProseReviewer,
    previous: str,
    previous_record: dict[str, Any],
    rewritten: str,
    rewritten_record: dict[str, Any],
) -> tuple[str, int] | None:
    """整篇重写把原本通过核验的段落改坏时，换回原来通过的那一段。

    整篇重写是为了解决章节、篇幅、任务要求这类只改个别段落解决不了的问题，但模型会顺手
    改写没有问题的段落：线上精读第二轮修订把未通过的段落从 3 个改成 12 个。这里只处理
    一种情况——新稿里未通过核验的段落，在上一稿同一章节有一段与它高度相似且已通过核验——
    把这一段换回去。通过核验的新内容、新增的段落、被删去的段落都不动；换回之后的正文由
    调用方重新核验，问题确实变少才采用。返回（新正文, 换回的段落数），无可换回时返回 None。
    """
    for body, record in ((previous, previous_record), (rewritten, rewritten_record)):
        if not reviewer.check(body, record)[0]:
            return None
    old_units, old_locations = reviewer.units(previous)
    new_units, new_locations = reviewer.units(rewritten)
    passed = {
        decision["unit_id"]
        for decision in previous_record.get("decisions", [])
        if decision["verdict"] in {"supported", "non_factual"}
    }
    passed -= {
        finding["unit"]
        for finding in reviewer.check_findings(previous, previous_record)[1]
        if finding.get("unit")
    }
    failed = {
        decision["unit_id"]
        for decision in rewritten_record.get("decisions", [])
        if decision["verdict"] not in {"supported", "non_factual"}
    }

    def nearest(section: str) -> str:
        return section.rsplit(" / ", 1)[-1]

    old_sections = {location["id"]: nearest(location["section"]) for location in old_locations}
    new_sections = {location["id"]: nearest(location["section"]) for location in new_locations}
    present = {unit.text for unit in new_units}
    candidates: list[tuple[SupportUnit, str]] = []
    for unit in old_units:
        if unit.id not in passed or unit.text in present or unit.kind == "translation":
            continue
        shape = _shape(unit, unit.text)
        if shape is not None and shape[0] in {"paragraph", "list"}:
            candidates.append((unit, shape[0]))
    spans = _withdrawable(rewritten, new_units, new_locations)
    lines = rewritten.splitlines(keepends=True)
    used: set[str] = set()
    edits: list[tuple[int, int, str]] = []
    for unit in new_units:
        if unit.id not in failed or unit.id not in spans:
            continue
        shape = _shape(unit, unit.text)
        assert shape is not None
        best: tuple[float, SupportUnit] | None = None
        for old, kind in candidates:
            if old.id in used or kind != shape[0] or old_sections[old.id] != new_sections[unit.id]:
                continue
            ratio = SequenceMatcher(None, old.text, unit.text, autojunk=False).ratio()
            if ratio >= _SAME_PARAGRAPH and (best is None or ratio > best[0]):
                best = (ratio, old)
        if best is None:
            continue
        used.add(best[1].id)
        start, end = spans[unit.id]
        original = "".join(lines[start:end])
        replacement = best[1].text
        indent = ""
        if shape[0] == "list":
            # 列表项沿用新稿的缩进与编号，只换回内容
            indent = original[: len(original) - len(original.lstrip(" \t"))]
            replacement = shape[1] + _LIST_MARKER.sub("", replacement, count=1)
        edits.append((start, end, indent + replacement + original[len(original.rstrip()) :]))
    if not edits:
        return None
    return _apply(lines, edits), len(edits)


def _locate_problems(
    units: list[SupportUnit], problems: list[tuple[str, str]], *, strict: bool = True
) -> dict[str, list[str]] | None:
    """Map deterministic excerpts only when they identify exactly one unit.

    ``strict=False`` skips an excerpt that matches no unit or several, instead of
    giving up on every problem.
    """

    def compact(text: str) -> str:
        return re.sub(r"\s+", "", text)

    variants = {
        unit.id: (
            compact(unit.text),
            compact("\n".join(b.plain() for b in parse_blocks(unit.text))),
        )
        for unit in units
    }
    located: dict[str, list[str]] = {}
    for excerpt, message in problems:
        if excerpt in variants:
            located.setdefault(excerpt, []).append(message)
            continue
        needle = compact(excerpt.removesuffix("…"))
        matches = [
            uid for uid, texts in variants.items() if needle and any(needle in t for t in texts)
        ]
        if len(matches) != 1:
            if strict:
                return None
            continue
        located.setdefault(matches[0], []).append(message)
    return located


async def repair_paragraphs(
    llm: Any,
    reviewer: ProseReviewer,
    markdown: str,
    record: dict[str, Any],
    *,
    local_problems: list[tuple[str, str]] | None = None,
    only_units: set[str] | None = None,
    allow_withdrawal: bool = False,
    withdrawn: list[dict[str, str]] | None = None,
    withdrawable: set[str] | None = None,
    revised: list[str] | None = None,
) -> str | None:
    """只改写未通过核验的段落。

    ``allow_withdrawal``：模型可以用空替换撤回一个整段都没有依据的段落（仅单个段落或
    单行列表项，且不清空所在章节）；撤回的段落追加到 ``withdrawn``。
    ``withdrawable``：给定时只向其中的段落开放撤回（键见 ``revision_key``）——上一轮已经
    修订过、仍判不支持的段落；第一次修订只能改写。``revised``：采用的替换文字的键追加于此。
    """
    bound, _ = reviewer.check(markdown, record)
    # 唯一的逐段问题是核验没跑完（``incomplete_only``）时，其余已定位的问题照常局部修订
    if not bound or not (record.get("can_revise", True) or record.get("incomplete_only")):
        return None
    from .prose_review import verification_incomplete

    units, locations = reviewer.units(markdown)
    failing = [
        d for d in record.get("decisions", [])
        if d["verdict"] not in {"supported", "non_factual"}
    ]
    # 核验自身没跑完的段落不是内容问题：不改写，留给重新核验
    decisions = {
        d["unit_id"]: d
        for d in failing
        if not verification_incomplete(str(d.get("reason", "")))
    }
    # 只有核验者判为不支持的段落才向模型开放撤回；只有文体、排版或数值问题的段落必须改好，
    # 核验判支持、只是摘录对不上的段落也必须改好（改引或改写专名），不能一删了之。
    # 全文回查已确认缺失、只差限定写法的句子同样必须改写（``_wording_only``）。
    pointer_only = _pointer_only(record) | _wording_only(record)
    removable = (
        {uid: span for uid, span in _withdrawable(markdown, units, locations).items()
         if uid in decisions and uid not in pointer_only}
        if allow_withdrawal
        else {}
    )
    if withdrawable is not None:
        texts = {unit.id: revision_key(unit.text) for unit in units}
        removable = {uid: span for uid, span in removable.items() if texts[uid] in withdrawable}
    prose_issues = record.get("prose_issues", record.get("issues", []))
    if len(prose_issues) != len(failing):
        return None
    peer = record.get("peer_review") or {}
    if peer.get("requires_full_revision"):
        return None
    problems = _locate_problems(
        units, [*(local_problems or []), *(tuple(p) for p in peer.get("local_problems", []))],
    )
    if problems is None:
        return None
    for uid, decision in decisions.items():
        problems.setdefault(uid, []).append(
            pointed_reason(decision["reason"], list(decision.get("unsupported_text") or []))
        )
    targets = [
        unit
        for unit in units
        if unit.id in problems and (only_units is None or unit.id in only_units)
    ]
    if not targets:
        return None
    by_id = {loc["id"]: loc for loc in locations}
    protected = {
        token.map[0]
        for token in _parser().parse(markdown)
        if token.map and token.type in {"fence", "code_block", "math_block"}
    }
    lines = markdown.splitlines(keepends=True)
    spans = {}
    payload = []
    known = {item["citation"] for item in reviewer.evidence if item["citation"] >= 0}
    abstract_known = {item["citation"] for item in reviewer.evidence if item["citation"] < 0}
    needed: dict[bool, set[int]] = {}
    shapes = {}
    for unit in targets:
        from .fulltext_review import located_passages

        shape = _shape(unit, unit.text)
        if shape is None:
            return None
        shapes[unit.id] = shape
        translation = unit.kind == "translation"
        allowed = abstract_known if translation else known
        if (translation and (not unit.citations or not set(unit.citations).issubset(allowed))) or (
            not translation and only_units is None and not set(unit.citations).issubset(allowed)
        ):
            return None
        # Missing printed citations can be repaired against existing admitted
        # evidence; the replacement still undergoes full semantic/numeric checks.
        group_needed = needed.setdefault(translation, set())
        group_needed.update(set(unit.citations).intersection(allowed) or allowed)
        # A checker may point to a specific existing source missing from the
        # paragraph. Include it without resending unrelated parts of the paper.
        group_needed.update(
            int(n)
            for group in re.findall(r"\[(\d+(?:\s*[,，]\s*\d+)*)\]", "\n".join(problems[unit.id]))
            for n in re.split(r"\s*[,，]\s*", group)
            if not translation and int(n) in known
        )
        location = by_id[unit.id]
        start, end = location["start_line"] - 1, location["end_line"]
        if start in protected:
            return None
        original = "".join(lines[start:end])
        if original.strip().replace("\r\n", "\n") != unit.text:
            return None
        spans[unit.id] = (start, end, original)
        payload.append(
            {
                "unit_id": unit.id,
                "text": unit.text,
                "context": unit.context,
                "problem": "\n".join(problems[unit.id]),
                "structure": shape[0],
                **({"can_withdraw": unit.id in removable} if allow_withdrawal else {}),
                "located_fulltext_passages": located_passages(
                    unit, decisions.get(unit.id, {}).get("fulltext_review"),
                    reviewer.reviewer.fulltext_corpus,
                ),
                **(
                    {"evidence_diagnostic": decisions[unit.id]["alignment_review"]}
                    if decisions.get(unit.id, {}).get("alignment_review")
                    else {}
                ),
            }
        )
    # Translation-only evidence never enters the request that edits body claims.
    requests = []
    capacity = getattr(llm, "input_capacity_chars", reviewer.capacity)
    allowed_edits = {}
    for translation, group_needed in needed.items():
        group = [part for part in payload if (part["structure"] == "translation") == translation]
        evidence = [item for item in reviewer.evidence if item["citation"] in group_needed]
        fixed = "【已核验证据】\n" + json.dumps(evidence, ensure_ascii=False)
        dynamic = "\n\n【只修订以下段落】\n" + json.dumps(
            {"query": reviewer.query, "paragraphs": group}, ensure_ascii=False
        )
        # 与写作者同一条写法（prompting.absence_rule）。此前这里禁止把「论文未报告」改成
        # 「所给证据未涉及」，而写作者的硬性规则恰恰要求那样写。
        # 归纳句与分析句的写法也与写作者同源，按核验是否接受报告自己的分析取对应一条。
        rules = (
            _SYSTEM
            + "缺失类表述："
            + absence_rule(reviewer.reviewer.open_evidence)
            + synthesis_rules(reviewer.reviewer.accept_analysis)
        )
        if any(part.get("located_fulltext_passages") for part in group):
            rules += (
                "located_fulltext_passages 是已完成的全文回查所定位的互补原文与反例，"
                "保留了来源哈希和位置；据此撤回或修正被原文反驳的缺失判断。"
                "它们不是可冒用的已有 evidence_id，不自动批准新断言；"
                "新写的事实仍必须使用已有有效证据映射重新核验，不能把一个片段扩大为全文或领域结论。"
            )
        if any(part.get("evidence_diagnostic") for part in group):
            rules += (
                "evidence_diagnostic 保留上次实际选择的摘录编号、未匹配专名/数值及引用范围，"
                "只是机械拒绝原因，不是支持结论；据此按上面的改法逐句处理，"
                "某项因果或条件未出现在摘录时收窄或撤回该项，不得自行编造或扩展摘录。"
            )
        if allow_withdrawal and not translation:
            rules += _WITHDRAW_RULE
        if translation:
            rules += (
                "translation 是完整摘要翻译章节，replacement 包含原有标题与全部修订译文。"
                "标题逐字保留，译文段落可调整；只能逐句依据给定完整原摘要，不得概述或省略限定条件。"
                "负号 citation 是内部摘要标识，不是文献编号，不得输出这些编号或添加正文引用。"
                "修订后仍会对照完整原文重新检查译文。"
            )
        system = leaf_system_prompt(rules)
        if len(structured_system_prompt(system, ProseEdits)) + len(fixed) + len(dynamic) > capacity:
            return None
        ids = {part["unit_id"] for part in group}
        requests.append((system, PrefixPrompt(fixed, dynamic), ids))
        allowed_edits.update({uid: group_needed for uid in ids})
    # 一次请求改多段时，逐段检查、逐段采用：一段的替换不合格（改了结构、没改内容、
    # 用了未提供的来源）只丢弃这一段，原文保留，下一轮核验仍会指出它；其余合格的替换
    # 照常生效。此前任一段不合格就整批作废，并以「修订失败」结束全部自动修订。
    # 一段都没有采用时仍按原样抛出，调用方据此停止，不重复提交同样的修订。
    proposals = []
    rejected: list[ValueError] = []
    for system, prompt, ids in requests:
        response = await llm.parse(system, prompt, ProseEdits, temperature=0.2)
        returned: set[str] = set()
        for edit in response.edits:
            if edit.unit_id in ids and edit.unit_id not in returned:
                returned.add(edit.unit_id)
                proposals.append(edit)
        if returned != ids:
            rejected.append(ValueError("局部修订缺少段落或包含未知段落，未替换原文"))
    edits = []
    by_unit = {unit.id: unit for unit in targets}

    def checked(edit: ProseEdit) -> tuple[int, int, str]:
        replacement = edit.replacement.strip()
        start, end, original = spans[edit.unit_id]
        if not replacement and edit.unit_id in removable:
            return start, end, ""
        if not replacement or _shape(by_unit[edit.unit_id], replacement) != shapes[edit.unit_id]:
            raise ValueError("局部修订改变了段落结构，未替换原文")
        if re.sub(r"\W", "", replacement) == re.sub(r"\W", "", original):
            raise UnchangedProseError("局部修订未修改被拒绝的内容，未重新抽签核验")
        cited = {
            int(n)
            for group in re.findall(r"\[(\d+(?:\s*[,，]\s*\d+)*)\]", citation_text(replacement))
            for n in re.split(r"\s*[,，]\s*", group)
        }
        if not cited.issubset(allowed_edits[edit.unit_id]):
            raise ValueError("局部修订使用了未提供的来源编号，未替换原文")
        if by_unit[edit.unit_id].kind == "translation" and re.search(
            r"\[\s*-\d+(?:\s*[,，]\s*-\d+)*\s*\]", citation_text(replacement)
        ):
            raise ValueError("摘要译文不能输出内部来源编号，未替换原文")
        indent = (
            original[: len(original) - len(original.lstrip(" \t"))]
            if shapes[edit.unit_id][0] == "list"
            else ""
        )
        trailing = original[len(original.rstrip()) :]
        return start, end, indent + replacement + trailing

    dropped: list[str] = []
    accepted: list[str] = []
    for edit in proposals:
        try:
            start, end, replacement = checked(edit)
        except ValueError as exc:
            rejected.append(exc)
            continue
        if replacement:
            edits.append((start, end, replacement))
            accepted.append(edit.replacement.strip())
        else:
            dropped.append(edit.unit_id)
    # 模型提出的撤回同样不能清空章节；超出的那一段保留原文，留给下一轮核验。
    kept = set(_keeping_sections([u.id for u in units if u.id in dropped], units, locations))
    for uid in dropped:
        if uid in kept:
            edits.append((spans[uid][0], spans[uid][1], ""))
        else:
            rejected.append(ValueError("撤回会清空所在章节，未替换原文"))
    if not edits:
        raise rejected[0] if rejected else ValueError("局部修订没有返回可用的段落，未替换原文")
    if withdrawn is not None:
        sections = {location["id"]: location["section"] for location in locations}
        withdrawn.extend(
            {
                "text": by_unit[uid].text,
                "reason": "；".join(dict.fromkeys(problems[uid])),
                "section": sections[uid],
            }
            for uid in dropped
            if uid in kept
        )
    if revised is not None:
        revised.extend(revision_key(text) for text in accepted)
    return _apply(lines, edits)
