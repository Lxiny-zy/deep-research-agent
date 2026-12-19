"""写作返工循环：写 → 查 → 带问题清单重写，直到合格或返工次数用尽。

为什么需要这一层：旧流程写作者一次成稿，复核发现引用或数字对不上就整篇回退成
「已核验素材摘要」——安全，但交付物质量断崖式下降；而章节缺失、文体问题、引用
不足只在交付登记里打个标记。科研交付物不能靠「发现问题但照发」过关。

循环的纪律：

* **基础检查是确定性的**：引用 / 数值复核（``validate_body``）、模板章节、学术文体与来源
  检查（``scholarly.evaluate``）。特定交付物可以加入异步证据核对，并明确记录模型判断
  的范围；不能用模型判断冒充事实真值。核验服务失败时可停止无效的内容返工。
* **只让写作者修它能修的问题**：素材本身不足（可用来源少于下限、缺少指定年份的
  文献）是检索问题，重写不会变好；这类问题交给反思补洞与交付门报告，不消耗返工次数。
* **个别段落核验没跑完不拖停其余段落**：没有核验结论的段落只重新核验、不交给写作者；
  其余有结论的问题段落照常修订。全部问题都是核验没跑完、或过半段落没有结论时才停下
  （``prose_review.revisable``）。
* **轮数按进展自适应**：保底轮数（``quality.revision_floor``：轻量 1 轮、其余 2 轮）之后，
  上一轮修订让问题数下降三分之一以上才继续，直到 ``max_revisions``；进展不明显以
  ``diminishing_returns`` 停下。轮数上限与草稿身份不变，旧任务恢复时仍按固定轮数。
* **名额排队超时不结束修订**：有持久进度时把模型名额繁忙交给执行层让出、稍后从同一轮续上。
* **取最好的一版**：每一版都记下硬性问题数，最终交付问题最少的一版（同分取后者；核验没跑完
  的条目按半个问题计入，``selection_score``），返工不会让结果变差。
* **整篇重写不改坏已通过的段落**：重写稿里未通过核验的段落，若上一稿同一章节有一段与它
  高度相似且已通过，换回原段落（``prose_edit.restore_verified``），问题确实变少才采用。
* **修不好的段落撤回，不搁置**：循环结束后仍未获证据支持、且能定位到单个段落的内容，
  由写作者在收尾时整段撤回（``prose_edit.withdraw_units``），交付稿只留核验通过的部分，
  撤回的段落与原因记入 ``RevisionLog.withdrawn``。撤回是最后手段：核验模型判为支持、
  只是所选摘录对不上的段落不撤回，先由核验者重选依据（``SupportReviewer._judge``）。
  缺章节等撤回解决不了的问题照旧留在 ``remaining``，交给交付前修复。
* **最终安全网不变**：选出的正文仍经过 ``finalize_report``；若仍有引用或数值问题，
  先删去出问题的段落，其余通过复核即照常交付；删去后仍不通过才回退为素材摘要，
  绝不交付编造的引用或改写过的数字。
"""

from __future__ import annotations

import inspect
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field, replace
from typing import Any

from ..models import ResearchResult
from ..persistence.repository import LeaseLostError
from ..report.validation import describe_problems, validate_body
from .delivery.math_markdown import citation_text
from .quality import QualityPolicy
from .scholarly import abstract_sections, evaluate, revision_brief, source_counts
from .templates import TaskTemplate

_CITE = re.compile(r"\[(\d+(?:\s*[,，]\s*\d+)*)\]")


@dataclass
class Assessment:
    hard: list[str] = field(default_factory=list)
    soft: list[str] = field(default_factory=list)
    brief: str = ""
    can_revise: bool = True
    stop_reason: str = ""
    # None means at least one issue needs a structural/full-document revision.
    local_problems: list[tuple[str, str]] | None = None
    # ``hard`` 里核验自身没跑完的条目：计入问题数，但不交给写作者修订。
    unverified: list[str] = field(default_factory=list)

    @property
    def clean(self) -> bool:
        return not self.hard


@dataclass
class RevisionLog:
    attempts: int = 0
    history: list[dict[str, int]] = field(default_factory=list)
    remaining: list[str] = field(default_factory=list)
    advisories: list[str] = field(default_factory=list)
    chosen: int = 0
    revisions_used: int = 0
    budget_limit: int = 0
    stop_reason: str = ""
    # 修订后仍未获证据支持、已从交付稿撤回的段落：{"text", "reason", "section"}。
    withdrawn: list[dict[str, str]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "attempts": self.attempts,
            "history": self.history,
            "remaining": self.remaining,
            "advisories": self.advisories,
            "chosen": self.chosen,
            "revisions_used": self.revisions_used,
            "budget_limit": self.budget_limit,
            "stop_reason": self.stop_reason,
            **({"withdrawn": self.withdrawn} if self.withdrawn else {}),
        }


def _used_indices(body: str) -> set[int]:
    from ..bibliography import source_body

    return {
        int(number)
        for match in _CITE.findall(citation_text(source_body(body)))
        for number in re.split(r"\s*[,，]\s*", match)
    }


def _missing_sections(body: str, template: TaskTemplate) -> list[str]:
    from .gates import structure_gate

    if not template.sections or template.key in {"slides", "mindmap"}:
        return []
    result = structure_gate(body, template)
    return list(result.issues)


def formula_markup_issues(body: str) -> list[tuple[str, str]]:
    """（段落，修改要求）：正文里没有数学标记的公式写法与不会渲染的 LaTeX 文本命令。

    修订轮次内交给写作者补上标记（排成公式比按原文字符显示好看）；轮次用尽仍未补上的不算
    遗留问题——交付出口按原文字符显示（``math_residual.settle_prose_math``），写作者收尾时
    据此把这些条目从剩余问题移到说明里。
    """
    from .delivery.math_markdown import validation_paragraphs
    from .delivery.math_residual import raw_tex_fragments, tex_issue_messages

    found: list[tuple[str, str]] = []
    for paragraph in validation_paragraphs(body):
        fragments = raw_tex_fragments(citation_text(paragraph, mask_escapes=False))
        found.extend((paragraph.strip(), message) for message in tex_issue_messages(fragments))
    return found


def assess_draft(
    body: str,
    *,
    template: TaskTemplate,
    query: str,
    results: list[ResearchResult],
    url_to_idx: dict[str, int],
    policy: QualityPolicy,
    min_citations: int,
    require_corroboration: bool = False,
    check_citations: bool = True,
    section_support: dict[str, str] | None = None,
    scratch: dict[str, Any] | None = None,
) -> Assessment:
    """对一版草稿做全部确定性检查，并写成交给写作者的返工说明。"""
    hard: list[str] = []
    soft: list[str] = []
    local_problems: list[tuple[str, str]] | None = []
    if check_citations and url_to_idx:
        check = validate_body(
            body,
            results,
            url_to_idx,
            require_corroboration=require_corroboration,
            fallback=False,
            uncited_sections=abstract_sections(template.key, policy),
            section_support=section_support,
            allow_uncited=not policy.fail_on_quality,
        )
        hard += describe_problems(check)
        for code, excerpt, message in check.problems:
            if (
                code
                not in {
                    "uncited_paragraph",
                    "invalid_citation",
                    "unsupported_number",
                    "invalid_calculation",
                }
                or not excerpt
                # 标题不是正文段落单元，局部修订定位不到：交给整篇修订按清单改
                or excerpt.lstrip().startswith("#")
            ):
                local_problems = None
                break
            if local_problems is not None:
                local_problems.append((excerpt, message))
        if check.issues and not check.problems:
            local_problems = None
    missing_sections = _missing_sections(body, template)
    hard += missing_sections
    if missing_sections:
        local_problems = None
    for paragraph, message in formula_markup_issues(body):
        hard.append(message)
        if local_problems is not None:
            local_problems.append((paragraph, message))
    from .coverage_review import table_scope_issues

    table_issues = table_scope_issues(body)
    hard.extend(table_issues)
    if table_issues:
        local_problems = None
    from ..bibliography import build_bibliography, work_keys

    document_keys = work_keys(
        build_bibliography(
            "", list(url_to_idx), [finding for result in results for finding in result.findings]
        )
    )
    available = source_counts(list(url_to_idx), document_keys=document_keys)[0]
    # 可用来源不足下限是检索问题：只要求写作者用上全部可用来源，不要求它凑数。
    from .quality import effective_citation_minimum

    effective_minimum = effective_citation_minimum(min_citations, available)
    used = len(_used_indices(body) & set(url_to_idx.values()))
    idx_to_url = {index: url for url, index in url_to_idx.items()}
    cited_urls = [idx_to_url[i] for i in sorted(_used_indices(body)) if i in idx_to_url]
    if scratch is not None:
        from .corpus import corpus_issues

        missing_inputs = corpus_issues(scratch, results, cited_urls, writable_only=True)
        hard += missing_inputs
        if missing_inputs:
            local_problems = None
        soft += corpus_issues(scratch, results)
        from .review_coverage import coverage_issues

        soft += coverage_issues(scratch, results)
    report = evaluate(
        body,
        template_key=template.key,
        query=query,
        citations=cited_urls,
        used_citations=used,
        min_citations=effective_minimum,
        policy=policy,
        source_texts=None,  # 时效覆盖是检索问题，不在写作返工里判
        document_keys=document_keys,
    )
    from .gate_classification import STYLE_CODES

    # Completion already treats these as advice. Do not spend the repair
    # budget or rewrite verified paragraphs solely to remove stylistic hints.
    report.findings = [
        replace(finding, severity="warning") if finding.code in STYLE_CODES else finding
        for finding in report.findings
    ]
    report.metrics.update(errors=len(report.errors), warnings=len(report.warnings))
    hard += [finding.render() for finding in report.errors]
    if local_problems is not None:
        for finding in report.errors:
            if (
                finding.code not in {"paired-frame", "colloquial", "production-narration"}
                or not finding.excerpt
            ):
                local_problems = None
                break
            local_problems.append((finding.excerpt, finding.message))
    soft += [finding.render() for finding in report.warnings]
    if effective_minimum < min_citations:
        soft.append(
            f"可用已核验来源只有 {available} 个，低于下限 {min_citations} 个"
            "（检索不足，需扩大检索而非改写）"
        )
    assessment = Assessment(
        hard=list(dict.fromkeys(hard)),
        soft=list(dict.fromkeys(soft)),
        local_problems=local_problems,
    )
    if assessment.hard:
        assessment.brief = revision_brief(report, extra=[*hard[: len(hard) - len(report.errors)]])
    return assessment


_LINE_ISSUE = re.compile(
    r"^第\s*\d+\s*行[：:]\s*(?P<message>.*?)(?:（(?P<excerpt>[^（）]+)）)?\s*$", re.S
)


# 确定性检查（引用复核、学术文体）的条目写作「问题：「段落摘录」」
_QUOTED_ISSUE = re.compile(r"^(?P<message>.+?)：「(?P<excerpt>[^「」]+)」\s*$", re.S)
# ``prose_review.pointed_reason`` 附在理由后的核验者逐字指出的原句
_POINTED = re.compile(
    r"（无依据的原句：(?P<quotes>.+)；(?P<fix>段内其余内容已获支持，只改或删这些句子)）$", re.S
)
# 理由里已写明的改法从这里起：核验退回的改法（``prompting.absence_fix``、
# ``SupportReviewer._anchor_reason``、公式与全文回查的退回原因）都以这些说法开头。
_FIX_START = re.compile(
    r"[。；;，,]?\s*(?=改法[：:]|请(?:改|删|按|明确|限定|补|核对|仅|将|把)"
    r"|按所引原文的写法|原文已有该内容)"
    # 「X 见于 [3] 的摘录，可改引或补引。」这类改引提示整句归入改法
    r"|(?<=。)(?=[^。]{0,300}可改引)"
)
# 确定性检查条目没有写改法时，按问题类别给出的改法（与引用、数值硬门的要求一致）
_CHECK_FIXES = (
    ("没有任何引用角标", "补上支持这一段的已核验来源角标；没有来源支持的内容删去"),
    ("不存在的素材编号", "只用素材清单里已有的编号，改成实际支持该句的来源，或删去该引用与断言"),
    ("找不到", "改成所引素材原文里的数值，或删去该数字及依赖它的结论"),
)
_NORMALIZE = re.compile(r"[\s*_`()（）〈〉…\[\]「」]")
# 每条的字数上限与整份清单的总量上限：清单与上一版全文同在一个提示词里，不能挤占上下文
_ITEM_LIMITS = {"excerpt": 100, "problem": 220, "fix": 160}
_WORKLIST_CHARS = 7000
_WORKLIST_ITEMS = 20
# 理由里没写改法时的默认改法：与写作者、局部修订者同一口径（只改出问题的句子，不扩写）
_SENTENCE_FIX = (
    "只改这一句：按所引摘录收窄或改正说法，或改引含该依据的已核验来源；"
    "素材里没有依据的内容删去，同段其余内容不动"
)


def _clip(text: str, limit: int) -> str:
    flat = " ".join(text.split())
    return flat if len(flat) <= limit else flat[: limit - 1] + "…"


def _normalized(text: str) -> str:
    return _NORMALIZE.sub("", _CITE.sub("", text))


def _paragraph_position(previous: str, excerpt: str) -> str:
    """出问题的原文在上一版全文里的位置：「章节」一节第 k 段；找不到返回空串。

    写作者拿到的上一版全文没有行号，同行评审的核验正文还删去了评分行，行号对不上；
    按原文在上一版全文里查找，章节与段落序号就是写作者看到的那份全文里的位置。
    """
    needle = _normalized(excerpt)
    if len(needle) < 4:
        return ""
    heading, index, fenced = "", 0, False
    block: list[str] = []

    def check() -> str:
        if block and needle in _normalized("".join(block)):
            kind = "（表格）" if block[0].lstrip().startswith("|") else ""
            where = f"「{heading}」一节" if heading else "正文开头"
            return f"{where}第 {index} 段{kind}"
        return ""

    for line in previous.splitlines():
        stripped = line.strip()
        if stripped.startswith("```"):
            fenced = not fenced
        if not fenced and re.match(r"#{1,6}\s", stripped):
            if found := check():
                return found
            heading, index, block = stripped.lstrip("#").strip(), 0, []
            continue
        if not stripped and not fenced:
            if found := check():
                return found
            block = []
            continue
        if not block:
            index += 1
        block.append(line)
    return check()


def _split_fix(message: str) -> tuple[str, str]:
    """把理由拆成「问题」与「改法」：理由里已写明改法时原样取出，不另编一条。"""
    match = _FIX_START.search(message)
    if match is None or match.start() == 0:
        return message.rstrip("；;，,。 "), ""
    fix = re.sub(r"^\s*[。；;，,]?\s*(?:改法[：:])?", "", message[match.start() :])
    return (
        message[: match.start()].rstrip("；;，,。 "),
        re.sub(r"[。；;]\s*改法[：:]", "；", fix).rstrip("；;，, "),
    )


def _work_item(issue: str, previous: str) -> str:
    """一条返工问题：位置 / 原文 / 问题 / 改法。

    逐段核验条目「第 N 行：理由（出问题的原文）」与确定性检查条目「问题：「摘录」」按原文
    在上一版全文里定位；没有原文的条目（缺章节、篇幅、任务要求覆盖等）原样列出。
    """
    text = issue.strip()
    match = _LINE_ISSUE.match(text)
    if match is not None and match["excerpt"]:
        message, excerpt = match["message"], match["excerpt"]
    elif (quoted := _QUOTED_ISSUE.match(text)) is not None:
        message, excerpt = quoted["message"], quoted["excerpt"]
    else:
        return f"- {issue}"
    excerpt = " ".join(excerpt.split()).rstrip("…")
    fix = ""
    if pointed := _POINTED.search(message):
        # 核验者逐字指出了原句：原句作为「原文」，不在理由里再抄一遍
        message, excerpt, fix = message[: pointed.start()], pointed["quotes"], pointed["fix"]
    problem, stated = _split_fix(message.rstrip("；;，, "))
    fix = stated or fix
    if not fix and match is not None:
        fix = _SENTENCE_FIX
    if not fix:
        fix = next((text for key, text in _CHECK_FIXES if key in problem), "")
    first = re.match(r"「([^」]+)」", excerpt)
    position = _paragraph_position(previous, first[1] if first else excerpt)
    lines = [f"- 位置：{position or '含下列原文的段落'}"]
    # 理由里已逐字带着这句原文时（摘录对不上专名或数值的退回原因）不重复列出
    if not _normalized(excerpt) or _normalized(excerpt) not in _normalized(problem):
        quoted_excerpt = excerpt if excerpt.startswith("「") else f"「{excerpt}」"
        lines.append(f"  原文：{_clip(quoted_excerpt, _ITEM_LIMITS['excerpt'])}")
    lines.append(f"  问题：{_clip(problem, _ITEM_LIMITS['problem'])}")
    if fix:
        lines.append(f"  改法：{_clip(fix, _ITEM_LIMITS['fix'])}")
    return "\n".join(lines)


def _worklist(lines: list[str], previous: str) -> str:
    items: list[str] = []
    used = 0
    for line in lines[:_WORKLIST_ITEMS]:
        item = _work_item(line, previous)
        if items and used + len(item) > _WORKLIST_CHARS:
            break
        items.append(item)
        used += len(item) + 1
    rest = len(lines) - len(items)
    if rest > 0:
        items.append(f"- 另有 {rest} 条问题未列出，先解决上面这些，下一轮检查会再列出")
    return "\n".join(items)


def revision_prompt(previous: str, assessment: Assessment) -> str:
    """附在用户提示词末尾的返工材料：上一版全文 + 逐条问题（位置 / 原文 / 问题 / 改法）。"""
    # 核验没跑完的段落不是内容问题：不列给写作者，下面「清单没有涉及的段落逐字保留」已覆盖它们
    skipped = set(assessment.unverified)
    listed = [line for line in assessment.hard if line not in skipped]
    items = _worklist(listed, previous)
    advice = "\n".join(f"- （建议）{line}" for line in assessment.soft[:5])
    return (
        "\n\n## 返工要求\n"
        "上一版未通过交付质量检查。请输出修订后的**完整全文**（不是修改说明），"
        "保持所有引用角标与数字忠实于上面的已核验素材；删除无法支持的断言，"
        "必要时改为后续核查或验证建议，不把未选用的证据说成论文缺失，"
        "不得为凑数引入素材外的文献或事实。"
        "下面的问题清单没有涉及的段落逐字保留，不改写措辞，不增删其中的事实与引用，"
        "除非解决清单里的问题确有需要。"
        "每条问题给出位置（上一版全文中的章节与段落序号）、出问题的原文、问题与改法："
        "按原文找到那一句，优先只改这一句，同段已获支持的内容不动。需要解决的问题：\n"
        f"{items}\n" + (f"{advice}\n" if advice else "") + "\n## 上一版全文\n" + previous
    )


def countable_issues(assessment: Assessment) -> int:
    """衡量修订进展、挑选最好一版的问题数：核验自身没跑完的条目不是内容问题，不计入。"""
    skipped = set(assessment.unverified)
    return sum(1 for item in assessment.hard if item not in skipped)


_countable = countable_issues


def selection_score(assessment: Assessment) -> int:
    """挑选最好一版的分数（越小越好）：已核验问题记 2 分，核验没跑完的段落记 1 分。

    没跑完的段落不是内容问题，不交给写作者，也不计入修订进展（``countable_issues``）；
    但它同样没有获得证据支持，不能当作通过。按半个问题计入，「3 个实际问题 + 10 段
    核验调用失败」（16 分）不再胜过「5 个已核验问题」（10 分）。
    """
    skipped = set(assessment.unverified)
    unverified = sum(1 for item in assessment.hard if item in skipped)
    return 2 * countable_issues(assessment) + unverified

_HARD_VALIDATION_CODES = frozenset(
    {
        "no_eligible_evidence",
        "invalid_citation",
        "unrendered_table",
        "unsupported_number",
        "invalid_calculation",
        "empty_report",
    }
)
_UNSUPPORTED_NUMBER_RE = re.compile(
    r"^(?:未引用段落中的)?数字 .+ 在(?:本节原文|素材|所引素材)中找不到$"
)
_TABLE_SCOPE_OUT_OF_BOUNDS_RE = re.compile(r"^表格 \S+ 的依据越出本格可用发现：")


def _is_mechanical_hard_issue(issue: str) -> bool:
    """是否为确定性结构/机械硬错误（``validate_body`` 硬错误代码或 ``table_issues``）。"""
    head = issue.split("：「", 1)[0].strip()
    if head in _HARD_VALIDATION_CODES:
        return True
    if head in {
        "没有通过证据门禁的可用素材，无法生成事实性结论。",
        "正文为空",
        "复杂算式需拆为逐步可核对的二元计算",
        "算式数值过长，未验证",
        "正文含未绑定规格的 HTML/LaTeX 表格",
        "表格缺少代码渲染规格，不能交付模型直接写出的表格",
        "表格内容与代码按已核验发现渲染的结果不同",
        "表格标题、单位或口径脚注已被改写",
        "缺少与当前表格和来源一致的逐格核验",
        "表格逐格核验记录无法解析",
        "表格核验未处理每一个有依据的单元格",
    }:
        return True
    if head.startswith(
        (
            "引用了不存在的素材编号",
            "表格规格未能渲染，规格原文不能交付",
            "算式结果不正确或无法精确验证：",
            "表格规格尚未成功渲染",
            "表格规格不能从当前已核验发现重建：",
        )
    ):
        return True
    if _UNSUPPORTED_NUMBER_RE.match(head) or _TABLE_SCOPE_OUT_OF_BOUNDS_RE.match(head):
        return True
    return "声明汇总四分位覆盖，但缺少 " in head


def mechanical_hard_issues(assessment: Assessment) -> int:
    """确定性机械/表格硬错误计数（不计核验未完成项），用于防止硬错误改善时提前中止。"""
    skipped = set(assessment.unverified)
    return sum(
        1 for item in assessment.hard if item not in skipped and _is_mechanical_hard_issue(item)
    )


# 修订已经停滞的停止原因：再做一遍同样的局部修订不会有新结果。写作者（交付前修复改用
# 整篇重写）与交付前修复（只剩待核条目时不再启动）共用这一份定义。
STALLED_STOPS = frozenset({"no_progress", "revision_failed", "diminishing_returns"})
# 修订本身改不了的剩余问题：只剩表格单元格没通过逐格核验。段落修订够不着表格，整篇重写
# 又会把已通过的正文重掷一遍；这类问题标注后交付，交付前修复也不为它们单独启动。
UNREVISABLE_STOPS = frozenset({"table_cells"})


def _busy_yield(exc: BaseException, progress: Any | None) -> bool:
    """模型名额排队超时：交给执行层让出并稍后从同一轮续上，而不是就此结束修订。

    只在有持久写作进度、且由执行层管理名额（``provider_limits`` 协调器）时这样做：
    恢复后已保存的草稿与核验结论原样复用，不重复付费；否则沿用「保留已有最好版本」。
    """
    from ..execution_policy import resource_busy
    from ..provider_limits import current_coordinator

    return (
        progress is not None
        and current_coordinator.get() is not None
        and resource_busy(exc) is not None
    )


async def write_with_revisions(
    write: Callable[[str | None], Awaitable[str]],
    assess: Callable[[str], Assessment | Awaitable[Assessment]],
    *,
    max_revisions: int,
    on_event: Callable[[str, dict[str, Any]], None] | None = None,
    progress: Any | None = None,
    min_revisions: int | None = None,
    min_progress: float | None = None,
) -> tuple[str, RevisionLog]:
    """执行返工循环，返回问题最少的一版正文与返工记录。

    ``write(revision)``：revision 为 None 表示首稿，否则是附加到提示词的返工材料。
    写作本身抛出的异常（预算耗尽等）向上传播给调用方，已有的最好版本不会丢失——
    调用方在首稿之后失败时，本函数返回已有最好版本。

    ``min_revisions``（默认取 ``progress.min_revisions``）为 None 时固定用满
    ``max_revisions``；给定时为保底轮数：做满保底轮数之后，上一轮修订让问题数下降
    ``min_progress``（默认三分之一）以上才继续，否则以 ``diminishing_returns`` 停下。
    """
    from .quality import REVISION_PROGRESS_RATIO
    from .writing_progress import (
        SavedAssessment,
        SavedDraft,
        WritingProgressError,
        WritingState,
        writing_progress_scope,
    )

    if min_revisions is None:
        floor = getattr(progress, "min_revisions", None)
        min_revisions = floor if isinstance(floor, int) and not isinstance(floor, bool) else None
    ratio = REVISION_PROGRESS_RATIO if min_progress is None else min_progress
    state = (
        await progress.load(max_revisions)
        if progress
        else WritingState(max_revisions=max_revisions)
    )
    # A stopped verifier can be retried after restart without rewriting its draft.
    if state.drafts and state.drafts[-1].assessment is not None:
        previous = state.drafts[-1].assessment
        if (
            previous.hard
            and not previous.can_revise
            and state.final is None
            and state.stop_reason in {"", "verification_incomplete"}
        ):
            state.drafts[-1].assessment = None
            state.complete = False
    log = RevisionLog(budget_limit=max_revisions)
    best: tuple[int, str, Assessment] | None = None
    best_index = 0
    revision: str | None = None
    previous_issues: tuple[str, ...] | None = None
    previous_count: int | None = None
    previous_mechanical: int | None = None

    def issue_signature(assessment: Assessment) -> tuple[str, ...]:
        return tuple(sorted({re.sub(r"\s+", " ", item).strip() for item in assessment.hard}))

    for index, draft in enumerate(state.drafts):
        if progress:
            valid = await progress.restore_draft(draft)
            if not valid:
                if index != len(state.drafts) - 1:
                    raise WritingProgressError("较早草稿的核验记录无法恢复，未重复生成正文")
                draft.assessment = None
                state.complete = False
        if draft.assessment is None:
            continue
        assessment = draft.assessment.restore()
        log.attempts = index + 1
        log.history.append({"attempt": index + 1, "hard": len(assessment.hard)})
        # 核验没跑完的段落按半个问题计入（``selection_score``），与恢复前同一口径
        if best is None or selection_score(assessment) <= best[0]:
            best = (selection_score(assessment), draft.body, assessment)
            best_index, log.chosen = index, index + 1
        revision = revision_prompt(draft.body, assessment)
        previous_issues = issue_signature(assessment)
        previous_count = _countable(assessment)
        previous_mechanical = mechanical_hard_issues(assessment)
    start = len(state.drafts)
    if state.drafts and state.drafts[-1].assessment is None:
        start -= 1
    for attempt in range(start, max_revisions + 1) if not state.complete else ():
        if attempt < len(state.drafts):
            draft = state.drafts[attempt]
            body = draft.body
        else:
            # A resumed attempt keeps its original slot. Failed edits also use
            # the shared revision allowance, even if no new draft was saved.
            state.revisions_used = max(state.revisions_used, attempt)
            if progress and attempt:
                await progress.save(state)
            try:
                body = await write(revision)
            except (LeaseLostError, WritingProgressError):
                raise
            except Exception as exc:
                if best is None or _busy_yield(exc, progress):
                    raise
                state.complete = True
                state.stop_reason = "revision_failed"
                if progress:
                    await progress.save(state)
                break
            draft = SavedDraft(body=body, context=progress.snapshot() if progress else {})
            state.drafts.append(draft)
            if progress:
                await progress.save(state)
        with writing_progress_scope(progress):
            result = assess(body)
            assessment = await result if inspect.isawaitable(result) else result
        draft.assessment = SavedAssessment.capture(assessment)
        if progress:
            draft.context = progress.snapshot()
        log.attempts = attempt + 1
        log.history.append({"attempt": attempt + 1, "hard": len(assessment.hard)})
        if best is None or selection_score(assessment) <= best[0]:
            best = (selection_score(assessment), body, assessment)
            best_index = attempt
            log.chosen = attempt + 1
        issues = issue_signature(assessment)
        no_progress = bool(issues and previous_issues == issues)
        count = _countable(assessment)
        mechanical = mechanical_hard_issues(assessment)
        mechanical_improved = previous_mechanical is not None and mechanical < previous_mechanical
        # 保底轮数之后只在上一轮有明显进展时继续：29→16 继续，20→17、28→28 停下；
        # 若确定性结构/机械硬错误（引用越界、无据数值、算式或表格硬错误）减少，则继续修订。
        diminishing = (
            min_revisions is not None
            and attempt >= max(1, min_revisions)
            and previous_count is not None
            and count > previous_count * (1 - ratio)
            and not mechanical_improved
        )
        state.stop_reason = (
            "passed"
            if assessment.clean
            else assessment.stop_reason
            if assessment.stop_reason
            else "verification_incomplete"
            if not assessment.can_revise
            else "no_progress"
            if no_progress
            else "revision_limit"
            if attempt == max_revisions
            else "diminishing_returns"
            if diminishing
            else ""
        )
        state.complete = bool(state.stop_reason)
        if progress:
            await progress.save(state)
        if on_event is not None:
            on_event(
                "quality.check",
                {
                    "attempt": attempt + 1,
                    "hard": assessment.hard[:8],
                    "soft": assessment.soft[:5],
                },
            )
        if state.complete:
            break
        revision = revision_prompt(body, assessment)
        previous_issues = issues
        previous_count = count
        previous_mechanical = mechanical
    assert best is not None
    if progress:
        await progress.restore_draft(state.drafts[best_index])
    log.remaining = best[2].hard
    log.advisories = best[2].soft
    log.revisions_used = max(state.revisions_used, len(state.drafts) - 1)
    log.stop_reason = state.stop_reason
    return best[1], log


__all__ = [
    "STALLED_STOPS",
    "UNREVISABLE_STOPS",
    "Assessment",
    "RevisionLog",
    "assess_draft",
    "countable_issues",
    "formula_markup_issues",
    "mechanical_hard_issues",
    "revision_prompt",
    "selection_score",
    "write_with_revisions",
]
