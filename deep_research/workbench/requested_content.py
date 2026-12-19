"""Freeze explicit user requirements independently of a template's default outline."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Literal

from pydantic import BaseModel, Field

REQUIREMENTS_VERSION = 1
_ACTIONS = (
    r"解释|说明|提炼|比较|对比|讨论|回答|分析|总结|写清|列出|包含|包括|覆盖|明确|关注|核对|处理|"
    r"explain|describe|compare|discuss|answer|include|summari[sz]e|analy[sz]e|list"
)
_PREFIX = (
    r"(?:请(?:你)?|务必|需要|要求|必须|重点|准确|详细|简要|同时|并|进一步|用中文|用英文|"
    r"please|also|and|briefly|specifically|in Chinese|in English|I want you to|"
    r"I would like you to|could you|can you|the report should|the table should|\s)*"
)
_COMMAND = re.compile(
    r"(?:^|[，,]\s*)"
    + _PREFIX
    + rf"(?P<action>{_ACTIONS})\s*(?P<items>.+?)"
    + rf"(?=[，,]\s*{_PREFIX}(?:{_ACTIONS})|$)",
    re.I,
)
_TABLE = re.compile(r"对比表|比较表|表格|表\s*\d+|\btable\b", re.I)
_NEGATIVE = re.compile(
    r"^(?:不需要|无需|不要(?!遗漏|漏掉)|不得(?!遗漏)|不能|不必|避免|do not\b|don't\b|without\b)",
    re.I,
)
_KIND_LABEL = {
    "overall": "整体目标",
    "content": "需说明",
    "question": "需回答",
    "comparison": "需比较",
    "section": "指定章节",
    "branch": "指定分支",
    "table_column": "表格字段",
}


class RequestedItem(BaseModel):
    id: str
    kind: Literal[
        "overall", "content", "question", "comparison", "section", "branch", "table_column"
    ]
    label: str = Field(min_length=1)
    source_quote: str
    origin: Literal["request", "confirmed_choice"] = "request"
    choice_key: str = ""
    group: str = ""
    table_hint: str = ""
    table_only: bool = False
    exact_name: bool = False


def _hash(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()


_EXPLICIT_LIST_SEP = re.compile(r"[、，,|]|以及|并且")
_CONJUNCTION_SEP = re.compile(r"^(?P<left>.+?)(?:及|与|和|\band\b)(?P<right>.+)$", re.I)
_PREPOSITION_START = re.compile(r"^(?:在|对|从|向|将|把|随|按|围绕|针对|关于|基于|当|若|如果)")
_QUESTION_MARKER = re.compile(
    r"如何|为何|为什么|是否|能否|什么|区别|[?？]|\b(?:what|why|how|whether|difference)\b",
    re.I,
)
_PRONOUN_START = re.compile(r"^(?:它|其|这|那|该|二者|两者|\bit\b|\bthey\b)", re.I)


def _clean_piece(value: str) -> str:
    value = value.strip(" \t\r\n：:。.;；‘’“”\"'「」【】（）()")
    return re.sub(r"(?:等内容|等方面|等)$", "", value).strip()


def _can_split_conjunction(segment: str, *, allow_internal: bool) -> list[str]:
    """Split binary '与/和/及/and' only for standalone parallel noun phrases.

    Compound academic clauses such as '在真实噪声与跨场景迁移下的表现',
    'A 和 B 的推理速度与显存开销', or '它与给定特征值的条件覆盖有什么区别'
    bind a shared preposition, possessive head ('的'), or question predicate
    across the conjunction; splitting them creates ungrammatical fragments
    that fail downstream coverage checks and force full-report rewrites.
    """
    if not allow_internal:
        return [segment]
    if _PREPOSITION_START.search(segment) or _QUESTION_MARKER.search(segment):
        return [segment]
    match = _CONJUNCTION_SEP.match(segment)
    if not match:
        return [segment]
    left = _clean_piece(match.group("left"))
    right = _clean_piece(match.group("right"))
    if not left or not right:
        return [segment]
    if _PRONOUN_START.search(left) or _PRONOUN_START.search(right):
        return [segment]
    if _PREPOSITION_START.search(left) or _PREPOSITION_START.search(right):
        return [segment]
    # '[A 和 B] 的 [Head]' shares '的' only on the right branch -> keep as one clause.
    if "的" in right and "的" not in left:
        return [segment]
    return [left, right]


def _items(text: str, *, explicit_list_only: bool = False) -> list[str]:
    text = re.sub(
        r"^(?:以下|这些|至少|包括|包含|如下|the following)\s*[:：]?\s*", "", text, flags=re.I
    )
    primary = [_clean_piece(part) for part in _EXPLICIT_LIST_SEP.split(text)]
    primary = [part for part in primary if part]
    if not primary:
        return []
    if explicit_list_only:
        # Inside an explicit comma/dunhao list (e.g. '输入与任务、核心机制、实验条件及证据'),
        # keep internal '与/和' intact on earlier items and only split a trailing '及/与/和'
        # on the final enumerated item when syntactically independent.
        if len(primary) > 1:
            return [
                *primary[:-1],
                *_can_split_conjunction(primary[-1], allow_internal=True),
            ]
        return _can_split_conjunction(primary[0], allow_internal=True)
    if len(primary) > 1:
        return [
            *primary[:-1],
            *_can_split_conjunction(primary[-1], allow_internal=True),
        ]
    return _can_split_conjunction(primary[0], allow_internal=True)


_METRIC_PHRASE = re.compile(
    r"[\u4e00-\u9fff]*(?:准确率|召回率|效率|功率|吞吐量|耗时|时长|时间|延迟|开销|占用|"
    r"功耗|能耗|成本|价格|性能|容量|误差|速度|精度|内存|显存|耗电量)"
    r"|(?:[a-z]+ )*(?:rates?|time|duration|latency|throughput|accuracy|precision|recall|cost|price|"
    r"performance|efficiency|usage|use|consumption|capacity|life|error|speed)",
    re.I,
)


def _split_entity_head(head: str) -> list[str]:
    primary = [_clean_piece(part) for part in _EXPLICIT_LIST_SEP.split(head)]
    primary = [part for part in primary if part]
    if not primary:
        return []
    items: list[str] = []
    for index, part in enumerate(primary):
        if index == len(primary) - 1:
            items.extend(_can_split_conjunction(part, allow_internal=True))
        elif re.fullmatch(
            r"[a-zA-Z0-9_+#.-]+\s*(?:和|与|及|and\b)\s*[a-zA-Z0-9_+#.-]+", part, re.I
        ) or re.search(r"\s+(?:和|与|及|and)\s+", part, re.I):
            items.extend(_can_split_conjunction(part, allow_internal=True))
        else:
            items.append(part)
    if items:
        items[-1] = re.sub(r"^and\s+", "", items[-1], flags=re.I).strip()
    return [item for item in items if item]


def _is_bare_entity(label: str) -> bool:
    stripped = label.strip()
    if not stripped or len(stripped) > 32:
        return False
    if (
        _PREPOSITION_START.search(stripped)
        or _PRONOUN_START.search(stripped)
        or _QUESTION_MARKER.search(stripped)
        or _METRIC_PHRASE.fullmatch(stripped)
        or re.search(
            r"的|在.+(?:上|下|中|内|里|方面)|(?:以及|并且|或者|还是)|\s+(?:和|与|及)\s+",
            stripped,
        )
    ):
        return False
    return True


def _shared_owner_dimensions(labels: list[str]) -> bool:
    """``["X 的 A", "B"]``：B 是 X 的另一个侧面（纯中文短词），而不是另一个比较对象。"""
    first, rest = labels[0], labels[1:]
    owner, sep, _aspect = first.rpartition("的")
    if not sep or not owner.strip():
        return False
    return all(
        "的" not in label and len(label) <= 8 and re.fullmatch(r"[\u4e00-\u9fff]+", label)
        for label in rest
    )


def _comparison_labels(content: str) -> list[str]:
    """Keep shared dimensions in the request without making them part of a model name."""
    # compose_query can append a list of constraints with its own separators.
    names = re.split(
        r"（(?:时间范围|领域|语料语言|关注侧面|输出格式|面向读者|地域范围|来源类型|新鲜度|证据要求)：",
        content,
        maxsplit=1,
    )[0].strip()
    if _QUESTION_MARKER.search(names):
        return _items(names)  # Preserve compound academic clauses and questions.

    scoped = re.match(
        r"^(?P<head>.+?)\s*在[^、，,|]{1,30}?(?:上|下|中|内|里|方面)(?:的)?(?P<dim>.+)$",
        names,
    )
    if scoped and _clean_piece(scoped.group("dim")):
        targets = _split_entity_head(scoped.group("head"))
        if len(targets) >= 2 and all(_is_bare_entity(t) for t in targets):
            return targets

    head, sep, dimension = names.partition("的")
    if sep and _clean_piece(dimension):
        targets = _split_entity_head(head)
        if len(targets) >= 2 and all(_is_bare_entity(t) for t in targets):
            return targets

    labels = _items(names)
    if len(labels) < 2:
        return labels
    if _shared_owner_dimensions(labels):
        # “X 的方法与结论”“现有工作的优势与不足”：与/和连接的是同一对象的比较维度，
        # 不是两个比较对象。拆开会把“结论”“不足”当成必须逐字点名的对象。
        return [names]
    # A clarification can extend an existing pair, e.g. “J7和K8、L9的耗时”.
    if re.fullmatch(r"[a-zA-Z0-9_+#.-]+\s*(?:和|与|及|and\b)\s*[a-zA-Z0-9_+#.-]+", labels[0]):
        labels = [*_can_split_conjunction(labels[0], allow_internal=True), *labels[1:]]
    prefix = re.fullmatch(r"the (.+?) of (.+)", labels[0], re.I)
    if prefix and _METRIC_PHRASE.fullmatch(prefix[1]):
        labels[0] = prefix[2]
    labels[-1] = re.sub(r"^and\s+", "", labels[-1], flags=re.I)
    explicit_dim = re.fullmatch(r"(.+?) (?:in terms of|with respect to) (.+)", labels[-1], re.I)
    if explicit_dim and explicit_dim[2].strip():
        labels[-1] = explicit_dim[1]
    else:
        suffix = re.fullmatch(r"(.+?) on (.+)", labels[-1], re.I)
        if suffix and _METRIC_PHRASE.fullmatch(suffix[2]):
            labels[-1] = suffix[1]
    return labels


def _comparison_name(label: str, *, confirmed: bool = False) -> bool:
    # Explicit choices outrank a metric interpretation. Links identify sources only.
    stripped = label.strip()
    if not stripped or re.match(r"https?://", stripped, re.I):
        return False
    if confirmed:
        return True
    return _is_bare_entity(stripped)


_COLUMN_HEADER_CUE = re.compile(
    r"(?:(?:表(?:格)?的?)?(?:字段|列名|表头)(?:为|包括|包含|有|是|[:：])"
    r"|columns?(?:\s+(?:are|include))?\s*[:：]?)\s*",
    re.I,
)
_TABLE_INCLUDE_CUE = re.compile(
    rf"(?:{_TABLE.pattern})(?:中|内|里)?\s*(?P<paren>[（(]\s*)?"
    r"(?:应|需|要|须|必须|至少|分别|主要|依次)?\s*"
    r"(?P<verb>包含|包括|\bincludes?\b)\s*[:：]?\s*",
    re.I,
)
_TABLE_LIST_VERB = re.compile(r"(?P<verb>写清|列出|\blists?\b)\s*[:：]?\s*", re.I)
_TRAILING_CLAUSE_BREAK = re.compile(
    rf"[，,]\s*(?:以及|并且|同时|并|此外|另外)?\s*{_PREFIX}"
    rf"(?:{_ACTIONS}|给出|探讨|展望|指出|提出|补充|撰写)"
    rf"|\s+(?:以及|并且|同时)\s*{_PREFIX}"
    rf"(?:{_ACTIONS}|给出|探讨|展望|指出|提出|补充|撰写)",
    re.I,
)


def _explicit_table_columns(
    sentence: str, commands: list[re.Match[str]]
) -> tuple[list[str], set[int]]:
    table = _TABLE.search(sentence)
    if not table:
        return [], set()
    cues: list[tuple[int, int, bool]] = [
        (m.start(), m.end(), False) for m in _COLUMN_HEADER_CUE.finditer(sentence)
    ]
    if not cues:
        for m in _TABLE_LIST_VERB.finditer(sentence, table.end()):
            between = sentence[table.end() : m.start()]
            if re.match(r"^\s*(?:以及|和|与|及|、)", between):
                continue
            in_paren = bool(re.search(r"[（(][^）)]*$", between))
            cues.append((m.start("verb"), m.end(), in_paren))
    if not cues:
        for m in _TABLE_INCLUDE_CUE.finditer(sentence):
            cues.append((m.start("verb"), m.end(), bool(m.group("paren"))))
    if not cues:
        return [], set()
    columns: list[str] = []
    handled: set[int] = set()
    for verb_start, field_end, in_paren in cues:
        end = min(
            (command.start() for command in commands if command.start("action") >= field_end),
            default=len(sentence),
        )
        if in_paren:
            close = re.search(r"[）)]", sentence[field_end:end])
            if close:
                end = field_end + close.start()
        if clause_break := _TRAILING_CLAUSE_BREAK.search(sentence[field_end:end]):
            end = field_end + clause_break.start()
        for label in _items(sentence[field_end:end]):
            if not _TABLE.search(label):
                columns.append(label)
        handled.update(
            command.start("action")
            for command in commands
            if verb_start <= command.start("action") < field_end
        )
    return columns, handled


def _choice_labels(value: Any) -> list[str]:
    if isinstance(value, str):
        return _items(value)
    if isinstance(value, list):
        return [label for label in value if isinstance(label, str) and label.strip()]
    return []


def extract_requested_items(
    request: str, choices: dict[str, Any] | None = None
) -> list[RequestedItem]:
    result: list[RequestedItem] = []
    seen: set[tuple[str, str, str]] = set()
    targets = _choice_labels((choices or {}).get("comparison_targets"))
    confirmed = {target.strip().casefold() for target in targets}

    def add(kind: str, label: str, quote: str, **options: Any) -> None:
        label = label.strip()
        if kind == "content" and re.fullmatch(
            r"(?:规范|中文|可阅读的)?(?:PDF|Word|Markdown|HTML|报告|图示|图表|示意图)", label, re.I
        ):
            return  # Existing format/figure contracts own these outputs.
        key = (kind, label.casefold(), options.get("group", ""))
        if not label or key in seen:
            return
        seen.add(key)
        result.append(
            RequestedItem(
                id="r-" + _hash([kind, label, quote, options])[:16],
                kind=kind,
                label=label,
                source_quote=quote,
                **options,
            )
        )

    # URLs and fenced document examples are not authored coverage instructions.
    masked = re.sub(r"```[\s\S]*?```", lambda match: " " * len(match[0]), request)
    masked = re.sub(r"https?://[^\s<>，。；！？、,]+", lambda match: " " * len(match[0]), masked)
    table_groups: list[tuple[str, str]] = []
    for match in re.finditer(r"[^。！？!?；;\n]+[？?]?", masked):
        raw = request[match.start() : match.end()].strip()
        sentence = re.sub(r"^\s*(?:[-*]|\d+[.)、]|[一二三四五六七八九十]+[、.])\s*", "", raw)
        sentence = re.sub(r"[ \t]+", " ", sentence)
        if not sentence or _NEGATIVE.match(sentence):
            continue
        commands = list(_COMMAND.finditer(sentence))
        handled_actions: set[int] = set()
        table_hint = ""
        if number := re.search(r"(?:表|Table)\s*(\d+)", sentence, re.I):
            table_hint = "表" + number[1]
        table_columns, table_handled = _explicit_table_columns(sentence, commands)
        if table_columns:
            group = "t-" + _hash(raw)[:12]
            table_groups.append((group, table_hint))
            for label in table_columns:
                add(
                    "table_column",
                    label,
                    raw,
                    group=group,
                    table_hint=table_hint,
                    table_only=True,
                )
            handled_actions.update(table_handled)
        if re.search(r"章节|小节|分支|\b(?:sections?|branches)\b", sentence, re.I):
            section_kind = (
                "branch" if re.search(r"分支|\bbranches\b", sentence, re.I) else "section"
            )
            titles = re.findall(r"[「‘“\"]([^」’”\"]+)[」’”\"]", sentence)
            if not titles:
                listing = re.search(
                    r"(?:章节|小节|分支|sections?|branches)(?:包括|包含|为|分别为|\s+include|\s+are)\s*[:：]?\s*(.+)|(?:章节|小节|分支|sections?|branches)\s*[:：]\s*(.+)",
                    sentence,
                    re.I,
                )
                listed = listing[1] or listing[2] if listing else ""
                listed = re.split(
                    rf"[，,]\s*{_PREFIX}(?:{_ACTIONS})", listed, maxsplit=1, flags=re.I
                )[0]
                titles = _items(listed)
            for title in titles:
                add(section_kind, title, raw, exact_name=True)
            if titles:
                handled_actions.update(
                    command.start("action")
                    for command in commands
                    if re.match(r"章节|小节|分支|sections?\b|branches\b", command["items"], re.I)
                )
        if not commands and sentence.startswith("结合"):
            nested = re.search(r"(?P<action>核对|说明|分析)\s*(?P<items>.+)", sentence)
            if nested:
                commands.append(nested)
        for command in commands:
            if command.start("action") in handled_actions:
                continue
            content = command["items"]
            # Stop at a later explicit command, but retain ordinary list commas.
            content = re.split(
                rf"[，,]\s*{_PREFIX}(?:{_ACTIONS})", content, maxsplit=1, flags=re.I
            )[0]
            kind = (
                "comparison"
                if command["action"].casefold() in {"比较", "对比", "compare"}
                else "content"
            )
            labels = _comparison_labels(content) if kind == "comparison" else _items(content)
            for label in labels:
                item_kind = (
                    "question"
                    if re.search(
                        r"如何|为何|为什么|是否|能否|什么|区别|[?？]|\b(?:what|why|how)\b",
                        label,
                        re.I,
                    )
                    else kind
                )
                chosen = label.casefold() in confirmed
                if (
                    item_kind == "comparison"
                    and (chosen or len(labels) > 1)
                    and _comparison_name(label, confirmed=chosen)
                ):
                    add(item_kind, label, raw, exact_name=True)
                else:
                    add(item_kind, label, raw)
        if not commands and re.match(
            r"(?:Q\d+\s*[:：]|如何|为何|为什么|什么|是否|能否|what\b|why\b|how\b)", sentence, re.I
        ):
            add("question", sentence, raw)
        elif re.match(r"(?:重点|关注点|必须覆盖|不要遗漏)\s*[:：]", sentence):
            for label in _items(sentence.split("：", 1)[-1].split(":", 1)[-1]):
                add("content", label, raw)

    # A named supplied-paper list is a concrete set of comparison targets.
    if table_groups:
        for match in re.finditer(
            r"上传的\s*(.+?)\s*(?:[一二三四五六七八九十\d]+篇)?(?:论文|文献)", request
        ):
            names = _items(match[1])
            for group, hint in table_groups:
                for name in names:
                    add(
                        "comparison",
                        name,
                        match[0],
                        group=group,
                        table_hint=hint,
                        table_only=True,
                        exact_name=True,
                    )
    kinds = {
        "sections": "section",
        "required_sections": "section",
        "branches": "branch",
        "columns": "table_column",
        "table_columns": "table_column",
        "comparison_targets": "comparison",
        "questions": "question",
    }
    for key, kind in kinds.items():
        values = targets if kind == "comparison" else _choice_labels((choices or {}).get(key))
        for label in values:
            add(
                kind,
                label,
                label,
                origin="confirmed_choice",
                choice_key=key,
                table_only=kind == "table_column",
                exact_name=kind == "section"
                or (kind == "comparison" and _comparison_name(label, confirmed=True)),
            )
    if result and request.strip():
        add("overall", "整体内容目标", request)
    return result


def requirements_hash(
    request: str,
    choices: dict[str, Any],
    items: list[RequestedItem],
    instructions: str | None = None,
) -> str:
    return _hash(
        {
            "version": REQUIREMENTS_VERSION,
            "request": request,
            "choices": choices,
            "items": [item.model_dump(mode="json") for item in items],
            "instructions": request if instructions is None else instructions,
        }
    )


def instruction_text(request: str, *, document: bool = False) -> str:
    marker = re.search(
        r"(?:以下(?:是|为)?(?:论文|文献)(?:原文|正文)|(?:论文|文献)(?:原文|正文)(?:如下)?|"
        r"paper text|source text)\s*[:：]",
        request,
        re.I,
    )
    if marker:
        return request[: marker.start()].strip()
    return "" if document else request


def render_requested_items(items: list[RequestedItem]) -> list[str]:
    return [
        f"- [{_KIND_LABEL[item.kind]}] "
        + (item.table_hint + "：" if item.table_hint else "")
        + item.label
        for item in items
        if item.kind != "overall"
    ]
