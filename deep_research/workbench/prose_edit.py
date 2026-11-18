"""Source-bound edits of rejected paragraphs; all untouched text stays byte-for-byte."""

from __future__ import annotations

import json
import re
from typing import Any

from pydantic import BaseModel

from ..prompting import (
    EVIDENCE_MODALITY_RULES,
    MEASUREMENT_SCOPE_RULES,
    PrefixPrompt,
    leaf_system_prompt,
    structured_system_prompt,
)
from .delivery.markdown import _parser, parse_blocks
from .delivery.math_markdown import citation_text
from .prose_review import ProseReviewer
from .support import SupportUnit


class ProseEdit(BaseModel):
    unit_id: str
    replacement: str


class ProseEdits(BaseModel):
    edits: list[ProseEdit]


class UnchangedProseError(ValueError):
    """The proposed repair repeats rejected content; another review cannot help."""


_SYSTEM = (
    "你只修订指定的报告段落，不重写全文。逐条解决核验指出的问题，保留原段已有且有依据的内容。"
    "删除或收窄无依据的解释，不加入新事实，不把相关关系写成因果。"
    "当前选用证据未包含某内容，不等于论文未报告或不存在该内容。"
    "修复无依据的缺失/全面否定断言时，应删除该断言，或明确改为后续核查/验证建议；"
    "不能仅把‘论文未报告’改成‘所给证据未涉及’，也不能把未确认内容写成论文缺陷。"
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


def _locate_problems(
    units: list[SupportUnit], problems: list[tuple[str, str]]
) -> dict[str, list[str]] | None:
    """Map deterministic excerpts only when they identify exactly one unit."""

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
            return None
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
) -> str | None:
    bound, _ = reviewer.check(markdown, record)
    if not bound or not record.get("can_revise", True):
        return None
    units, locations = reviewer.units(markdown)
    decisions = {
        d["unit_id"]: d
        for d in record.get("decisions", [])
        if d["verdict"] not in {"supported", "non_factual"}
    }
    prose_issues = record.get("prose_issues", record.get("issues", []))
    if len(prose_issues) != len(decisions):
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
        problems.setdefault(uid, []).append(decision["reason"])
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
        rules = _SYSTEM
        if any(part.get("located_fulltext_passages") for part in group):
            rules += (
                "located_fulltext_passages 是已完成的全文回查所定位的互补原文与反例，"
                "保留了来源哈希和位置；据此撤回或修正被原文反驳的缺失判断。"
                "它们不是可冒用的已有 evidence_id，不自动批准新断言；"
                "新写的事实仍必须使用已有有效证据映射重新核验，不能把一个片段扩大为全文或领域结论。"
            )
        if any(part.get("evidence_diagnostic") for part in group):
            rules += (
                "evidence_diagnostic 保留上次实际选择的摘录编号、未匹配专名/数值及引用范围。"
                "诊断只是机械拒绝原因，不是支持结论。逐条对照已核验证据里的原文，"
                "复合断言可在原段落内拆成短句，每句只绑定实际支持的引文；"
                "某项因果、条件或数值未出现在原摘录时，收窄或撤回该项。"
                "不得删去必要专名、数字或限定条件来绕过检查，不得自行编造或扩展摘录。"
                "所有替换仍须重新通过原有逐字、数值与语义核验。"
            )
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

    for edit in proposals:
        try:
            edits.append(checked(edit))
        except ValueError as exc:
            rejected.append(exc)
    if not edits:
        raise rejected[0] if rejected else ValueError("局部修订没有返回可用的段落，未替换原文")
    for start, end, replacement in sorted(edits, reverse=True):
        lines[start:end] = [replacement]
    return "".join(lines)
