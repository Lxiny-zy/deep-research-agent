"""Detect visible TeX syntax while preserving real math and deliberate code."""

from __future__ import annotations

import io
import re
from functools import lru_cache
from html.parser import HTMLParser
from typing import Any
from xml.etree import ElementTree as ET
from zipfile import ZipFile

_TEX = re.compile(
    r"(?:[\w)]\s*[_^]\s*\{[^{}\n]+\})"
    r"|(?:[\w)]\s*\^\s*[-+−]?\d+\b)"
    r"|(?:\\[A-Za-z]+\s*(?=\{))"
    r"|(?:\\(?:frac|dfrac|tfrac|sqrt|sum|prod|int|left|right|begin|end|"
    r"mathbf|mathrm|mathbb|mathcal|text|operatorname|alpha|beta|gamma|delta|"
    r"lambda|sigma|theta|mu|tau|Phi|phi|epsilon|varepsilon|eta|rho|varrho|"
    r"xi|psi|omega|zeta|kappa|nu|pi|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Psi|Omega|"
    r"times|cdot|infty|partial|nabla|sim|approx|le|leq|ge|geq|neq|pm|ldots|cdots|"
    r"propto|rightarrow|in)\b)"
)
# LaTeX 文本命令要改写成 Markdown，不是补数学标记；混为一谈时写作者会把网址包进公式。
_TEXT_COMMANDS = frozenset(
    {"url", "href", "textbf", "textit", "texttt", "emph", "cite", "citep", "citet", "ref",
     "eqref", "label", "footnote"}
)
_MONO = re.compile(r"consolas|courier|mono", re.I)


def raw_tex_fragments(text: str) -> list[str]:
    return list(dict.fromkeys(match.group() for match in _TEX.finditer(text)))


# 一段不含空白与中文的式子；管道符留在外面，表格会把它转义成列分隔。乘号算在式内，
# 1×10^-4 拆成两段时数值会被读成 1 与 10^-4
_RUN = re.compile(r"(?:\\[A-Za-z]+|[A-Za-z0-9α-ωΑ-Ω_^{}+\-−*/=().,×·])+")
# 带上下标的单个记号：z_{k+1}、τ_{k+1}、10^{-4}、\mathbf{x}_k
_ATOM = re.compile(
    r"(?:\\[A-Za-z]+|[A-Za-zα-ωΑ-Ω]|\d+(?:\.\d+)?)(?:\{[^{}]*\})?"
    r"(?:[_^](?:\{[^{}]*\}|[-+−]?\d+|[A-Za-zα-ωΑ-Ω]))+"
)


def mark_bare_math(text: str) -> str:
    """给引用文字中的裸 TeX 补上行内公式标记，字符本身不变。

    发现原句常写 z_{k+1}、10^-4 而不加 $；表格逐字展示这些原句时，交付文件里就是裸 TeX，
    写作者也无从修改。已含 $ 的文字不动，以免与原有公式交错；渲染器不认的片段保持原样。
    带运算符的式子会被当作要逐式核对的公式，这时只标记其中带上下标的记号。
    """
    if "$" in text or not raw_tex_fragments(text):
        return text
    return _RUN.sub(_mark_run, text)


def _mark_run(match: re.Match[str]) -> str:
    from ..formula_review import _qualifies

    run = match[0]
    core = run.rstrip(".,")
    head, tail = "", run[len(core) :]
    while core.endswith(")") and core.count(")") > core.count("("):
        core, tail = core[:-1], ")" + tail
    while core.startswith("(") and core.count("(") > core.count(")"):
        head, core = head + "(", core[1:]
    if core.count("{") != core.count("}") or not raw_tex_fragments(core):
        return run
    if core.count("(") == core.count(")") and not _qualifies(core) and _renders(_braced(core)):
        return f"{head}${_braced(core)}${tail}"
    marked = _ATOM.sub(
        lambda atom: f"${_braced(atom[0])}$" if _renders(_braced(atom[0])) else atom[0], core
    )
    return head + marked + tail


def _braced(tex: str) -> str:
    # 纯文本里的 10^-4 指 10 的 -4 次方；TeX 只把紧跟的一个字符作上标
    return re.sub(r"\^(?!\{)([-+−]?\d+)", r"^{\1}", tex)


@lru_cache(maxsize=512)
def _renders(tex: str) -> bool:
    from .math import checked_mathml

    try:
        checked_mathml(tex)
    except Exception:  # noqa: BLE001 - 渲染器不认的片段保持原样，交给公式标记门禁
        return False
    return True


def tex_issue_messages(
    fragments: list[str], *, formula_prefix: str = "为未渲染公式补齐数学标记，保留原表达式及条件"
) -> list[str]:
    """把未渲染片段分成文本命令与公式，各自给出能照做的修改要求。"""
    commands = [item for item in fragments if item.strip().lstrip("\\") in _TEXT_COMMANDS]
    formulas = [item for item in fragments if item not in commands]
    messages = []
    if commands:
        messages.append(
            "LaTeX 文本命令不会渲染，改写为 Markdown（网址直接写出或写成 [文字](网址)，"
            "强调用 **…**，删去引用与标签命令）："
            + "、".join(item.strip() for item in commands[:3])
        )
    if formulas:
        messages.append(formula_prefix + "：" + "、".join(formulas[:3]))
    return messages


class _VisibleHTML(HTMLParser):
    def __init__(self, *, article_only: bool) -> None:
        super().__init__(convert_charrefs=True)
        self.article_only = article_only
        self.stack: list[str] = []
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"p", "div", "li", "tr", "br", "pre", "code"}:
            self.parts.append("\n")
        if tag not in {"br", "hr", "img", "meta", "link", "input", "wbr"}:
            self.stack.append(tag)

    def handle_endtag(self, tag: str) -> None:
        if tag in self.stack:
            last = len(self.stack) - 1 - self.stack[::-1].index(tag)
            del self.stack[last:]
        if tag in {"p", "div", "li", "tr", "pre", "code", "math", "svg"}:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self.article_only and "article" not in self.stack:
            return
        if not {"style", "script", "math", "svg", "pre", "code"}.intersection(self.stack):
            self.parts.append(data)


def visible_format_text(fmt: str, data: bytes) -> str:
    if fmt == "html":
        text = data.decode("utf-8")
        # The source-reading apparatus preserves verbatim original quotations;
        # inspect the authored report, not those independently displayed sources.
        parser = _VisibleHTML(article_only=bool(re.search(r"<article\b", text, re.I)))
        parser.feed(text)
        parser.close()
        return "".join(parser.parts)
    if fmt == "docx":
        with ZipFile(io.BytesIO(data)) as archive:
            root = ET.fromstring(archive.read("word/document.xml"))
        ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        paragraphs = []
        for paragraph in root.findall(".//w:p", ns):
            parts = []
            for run in paragraph.findall(".//w:r", ns):
                font = run.find("w:rPr/w:rFonts", ns)
                if font is not None and any(_MONO.search(name) for name in font.attrib.values()):
                    parts.append("\n")
                    continue
                # Office Math has m:t elements, which are not raw rendered TeX.
                parts.append("".join(text.text or "" for text in run.findall(".//w:t", ns)))
            paragraphs.append("".join(parts))
        return "\n".join(paragraphs)
    if fmt == "pdf":
        import pymupdf

        with pymupdf.open(stream=data, filetype="pdf") as document:
            return "\n".join(
                "".join(
                    "".join(chr(char[0]) for char in span["chars"])
                    if span["type"] != 3 and not _MONO.search(span["font"])
                    else "\n"
                    for span in page.get_texttrace()
                )
                for page in document
            )
    raise ValueError(f"不支持的公式残留检查格式：{fmt}")


def residual_math_issues(fmt: str, data: bytes) -> list[str]:
    found = raw_tex_fragments(visible_format_text(fmt, data))
    if not found:
        return []
    sample = "、".join(fragment[:60] for fragment in found[:3])
    return [f"{fmt.upper()} 正文存在未渲染的公式语法（{sample}），需修订公式标记或修复渲染"]


# 紧贴数字的 $…$（1$\times$1、S1$\sim$S10、10$^{-4}$）不被解析为公式，交付时成了裸 TeX。
# 第九轮线上精读因此整篇停在待复核；这是排版问题，确定性规整，不花模型修订轮次。
_GLUED_SYMBOL = {
    "times": "×", "sim": "～", "cdot": "·", "pm": "±", "approx": "≈",
    "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "mu": "μ",
}
_GLUED_OP = re.compile(r"\$\s*\\(" + "|".join(_GLUED_SYMBOL) + r")\s*\$")
_GLUED_SCRIPT = re.compile(r"(\d+(?:\.\d+)?)\$\s*(\^\{[^{}$\n]+\}|\^[-+−]?\d+)\s*\$")


def unglue_digit_math(text: str) -> str:
    """把与数字相邻、解析器不认的单符号公式改成等价字符或合并进同一公式。"""
    text = _GLUED_SCRIPT.sub(lambda m: f"${m[1]}{m[2]}$", text)

    def symbol(match: re.Match[str]) -> str:
        before = text[match.start() - 1 : match.start()]
        after = text[match.end() : match.end() + 1]
        glued = before.isalnum() or after.isalnum() or after == "$" or before == "$"
        return _GLUED_SYMBOL[match[1]] if glued else match[0]

    text = _GLUED_OP.sub(symbol, text)
    # 第十四轮线上课题调研：正文写 RDLUF-MixS^2-9stg、附录照录原文 \cite{GAP-Net, …}，
    # 都是公式外的裸 TeX，整份交付因此停住。只改公式外的文字：名称内上标改为 Unicode 上标，
    # 引用命令改为方括号文字（原文出处照留）。
    parts = text.split("$")
    for index in range(0, len(parts), 2):
        part = _NAME_SUPERSCRIPT.sub(lambda m: m[1].translate(_SUPERSCRIPTS), parts[index])
        parts[index] = _CITE_COMMAND.sub(lambda m: f"[{m[1].strip()}]", part)
    return "$".join(parts)


_SUPERSCRIPTS = str.maketrans("0123456789", "⁰¹²³⁴⁵⁶⁷⁸⁹")
_NAME_SUPERSCRIPT = re.compile(r"(?<=[A-Za-z])\^(\d)(?=[-A-Za-z0-9])")
_CITE_COMMAND = re.compile(r"\\cite[pt]?\*?\{([^{}\n]+)\}")


# 线上 95 个任务的审计（2026-11-21）：「正文存在未渲染的公式语法」是近期拦下交付最多的硬门，
# 而拦下的只是排版——z_{k+1}、4×10^-4、R^{n×nN_λ} 写在正文里没有加 $。排版问题由程序收尾：
# 能排的补上公式标记，排不了的按原文字符显示，不再让整份交付停在待复核。


def _prose(text: str) -> str:
    """正文中公式、代码、链接以外的部分（位置不变），即交付门检查裸 TeX 的范围。"""
    from .math_markdown import citation_text

    return citation_text(text, mask_escapes=False)


def mark_prose_math(text: str, *, formulas: bool = False) -> str:
    """给正文里没有数学标记的 TeX 记号补上行内公式标记。已有的公式、代码、链接与表格规格不动。

    写作阶段（``formulas=False``）只标记不构成待核公式的记号：字符不变，只加 ``$``，数值复核
    看到的数字不变；带运算符的整段算式留给写作者修订，程序替它加标记会凭空多出要逐式核对的
    公式。交付出口（``formulas=True``）核验已经结束，只剩排版：整段算式能排就排成公式，
    连字符连接的方法名（RDLUF-MixS^2）不是算式，只把上标改成 Unicode 上标。
    """
    masked = _prose(text)
    if not raw_tex_fragments(masked):
        return text
    parts: list[str] = []
    last = 0
    for match in _RUN.finditer(masked):
        start, end = match.span()
        if not raw_tex_fragments(match[0]):
            continue
        # 紧贴已有公式或代码的记号不标记：$a$$b$ 会被解析成另一种公式
        if text[start - 1 : start] in {"$", "`"} or text[end : end + 1] in {"$", "`"}:
            continue
        parts += [text[last:start], _mark_prose_run(text[start:end], formulas)]
        last = end
    parts.append(text[last:])
    return "".join(parts)


def _paren_gaps(text: str) -> tuple[int, int]:
    """（缺左括号的右括号数，缺右括号的左括号数），按出现顺序配对：``)(`` 两项都是 1。"""
    unopened = unclosed = 0
    for char in text:
        if char == "(":
            unclosed += 1
        elif char == ")" and unclosed:
            unclosed -= 1
        elif char == ")":
            unopened += 1
    return unopened, unclosed


# 连字符两侧是字母、且至少一侧是两个以上字母的词：方法名或型号，不是减法
_HYPHENATED_NAME = re.compile(r"[A-Za-z]{2,}-[A-Za-z0-9]|[A-Za-z0-9]-[A-Za-z]{2,}")
_LETTER_SUPERSCRIPT = re.compile(r"(?<=[A-Za-z])\^(?:\{(\d)\}|(\d))(?![\d.])")


def _mark_prose_run(run: str, formulas: bool) -> str:
    from ..formula_review import _qualifies

    core = run.rstrip(".,")
    head, tail = "", run[len(core) :]
    while core.endswith(")") and core.count(")") > core.count("("):
        core, tail = core[:-1], ")" + tail
    while core.startswith("(") and core.count("(") > core.count(")"):
        head, core = head + "(", core[1:]
    if core.count("{") != core.count("}") or not raw_tex_fragments(core):
        return run
    if _HYPHENATED_NAME.search(re.sub(r"\\[A-Za-z]+|\{[^{}]*\}", "", core)):
        if not formulas:
            return run
        named = _LETTER_SUPERSCRIPT.sub(
            lambda m: (m[1] or m[2]).translate(_SUPERSCRIPTS), core
        )
        return run if raw_tex_fragments(named) else head + named + tail
    formula = _qualifies(core)
    if formula and not formulas:
        return run
    whole = _braced(core)
    if _paren_gaps(core) == (0, 0) and _renders(whole):
        return f"{head}${whole}${tail}"
    if formula:
        return run  # 整段排不出来的算式不拆开标记，按原文字符显示

    def atom(match: re.Match[str]) -> str:
        tex = _braced(match[0])
        return f"${tex}$" if _renders(tex) and not _qualifies(tex) else match[0]

    return head + _ATOM.sub(atom, core) + tail


# 原样显示的范围在这些字符处停下：空白、中文与全角标点、表格竖线、已有的公式与代码、
# 引用角标的方括号（角标包进代码后不再是引用）、强调记号。
_LITERAL_STOP = re.compile(r"[\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef|`$\[\]*]")


_LITERAL_REACH = 80


def _balanced(text: str, start: int, end: int) -> tuple[int, int]:
    """括号没配平时越过空格延伸到配平处：(Φ^T Φ + µI)^{-1} 整体显示，不从括号中间截开。

    只在同一行、不越过中文、已有公式与代码的范围内延伸，找不到配对就保持原范围。
    """

    def reach(position: int, step: int, opening: str, closing: str) -> int | None:
        depth = 1
        index = position
        while 0 <= index < len(text) and abs(index - position) < _LITERAL_REACH:
            char = text[index]
            if char != " " and _LITERAL_STOP.match(char):
                return None
            if char == closing:
                depth += 1
            elif char == opening:
                depth -= 1
                if not depth:
                    return index
            index += step
        return None

    for _ in range(6):
        unopened, unclosed = _paren_gaps(text[start:end])
        if unopened:
            found = reach(start - 1, -1, "(", ")")
            if found is None:
                break
            start = found
        elif unclosed:
            found = reach(end, 1, ")", "(")
            if found is None:
                break
            end = found + 1
        else:
            break
    return start, end


def literal_prose_math(text: str) -> tuple[str, int]:
    """把仍没有数学标记的 TeX 片段连同所在的记号改成行内代码，按原文字符显示。

    返回（改后的正文，处理的片段数）。字符一个不改，只在两侧加反引号：读者看到的是等宽字体的
    原文写法，而不是排了一半的公式；数值复核与引用角标不受影响。
    """
    masked = _prose(text)
    spans: list[tuple[int, int]] = []
    for match in _TEX.finditer(masked):
        start, end = match.span()
        while start > 0 and not _LITERAL_STOP.match(masked[start - 1]):
            start -= 1
        while end < len(masked) and not _LITERAL_STOP.match(masked[end]):
            end += 1
        while end > match.end() and masked[end - 1] in ".,;:!?\\":
            # 句末标点留在代码外；表格里转义竖线的反斜杠也留在外面，否则竖线变回列分隔
            end -= 1
        start, end = _balanced(text, start, end)
        if text[start - 1 : start] == "`" or text[end : end + 1] == "`":
            continue  # 紧贴已有代码：再加反引号会拼成另一种代码定界，保持原样
        spans.append((start, end))
    merged: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    for start, end in reversed(merged):
        text = f"{text[:start]}`{text[start:end]}`{text[end:]}"
    return text, len(merged)


def settle_prose_math(text: str) -> tuple[str, int]:
    """交付出口的公式规整：能排的排成公式，排不了的按原文字符显示。

    返回（规整后的正文，按原文字符显示的片段数）。对已经规整过的正文再做一次不产生变化。
    """
    return literal_prose_math(mark_prose_math(unglue_digit_math(text), formulas=True))


# 幻灯片与导图由结构化内容渲染，正文的出口规整碰不到它们（F33）。标题、要点与节点文字按同一
# 规则规整；演讲备注写进 PPTX 的是纯文本，加 $ 只会多出符号，不规整。


def settle_deck_math(deck: dict[str, Any]) -> tuple[dict[str, Any], int]:
    """幻灯片标题、副标题与要点的公式规整，返回（规整后的副本，按原文字符显示的段数）。

    每段规整后先按演示文稿的版面规则检查（公式行宽、Office Math 转换）：排不下就退回原文；
    原文里已有的公式本身也排不下时，改成按原文字符显示，不让整份演示文稿生成失败。
    图表的 Markdown 数据表与正文按同一规则规整，二者保持一致。传入的结构不被修改。
    """
    from .pptx import _CHARS_PER_LINE, literal_math, slide_text_fits

    shown = 0

    def settle(
        text: object, *, width: int = _CHARS_PER_LINE * 2, reference: bool = False
    ) -> object:
        nonlocal shown
        if not isinstance(text, str) or not text.strip():
            return text
        settled, literals = settle_prose_math(text)
        for candidate, literal in ((settled, bool(literals)), (text, settled != text)):
            if slide_text_fits(candidate, width=width, reference=reference):
                shown += literal
                return candidate
        shown += 1
        return literal_math(text)

    value = dict(deck)
    for key, width, reference in (("title", 60, False), ("subtitle", 140, True)):
        if key in value:
            value[key] = settle(value[key], width=width, reference=reference)
    slides = []
    for raw in deck.get("slides", []):
        if not isinstance(raw, dict):
            slides.append(raw)
            continue
        slide = dict(raw)
        if "title" in slide:
            slide["title"] = settle(slide["title"], width=60)
        if isinstance(slide.get("bullets"), list):
            slide["bullets"] = [settle(item) for item in slide["bullets"]]
        visual = slide.get("visual_data")
        if isinstance(visual, dict) and isinstance(visual.get("markdown"), str):
            slide["visual_data"] = {**visual, "markdown": settle_prose_math(visual["markdown"])[0]}
        slides.append(slide)
    if "slides" in value:
        value["slides"] = slides
    return value, shown


def settle_mindmap_math(mindmap: dict[str, Any]) -> tuple[dict[str, Any], int]:
    """导图中心主题、节点标题与说明的公式规整，返回（规整后的副本，按原文字符显示的段数）。

    交互 HTML 与大纲按正文的公式渲染显示，规整只补上能渲染的数学标记；静态 PNG 另有一道
    退回（``mindmap.render_mindmap_png``），matplotlib 排不出的公式按原文字符画出。
    节点路径、层级、引用与关系不变；传入的结构不被修改。
    """
    shown = 0

    def settle(text: object, limit: int = 240) -> object:
        nonlocal shown
        if not isinstance(text, str) or not text.strip():
            return text
        settled, literals = settle_prose_math(text)
        if len(settled) > limit:
            # 补上标记后超出节点字数上限：交付结构校验会失败，按原文显示
            shown += settled != text
            return text
        shown += bool(literals)
        return settled

    def walk(nodes: object) -> object:
        if not isinstance(nodes, list):
            return nodes
        out = []
        for raw in nodes:
            if not isinstance(raw, dict):
                out.append(raw)
                continue
            node = dict(raw)
            for key, limit in (("label", 240), ("details", 2400)):
                if key in node:
                    node[key] = settle(node[key], limit)
            if "children" in node:
                node["children"] = walk(node["children"])
            out.append(node)
        return out

    value = dict(mindmap)
    if "root" in value:
        value["root"] = settle(value["root"])
    if "branches" in value:
        value["branches"] = walk(value["branches"])
    return value, shown
