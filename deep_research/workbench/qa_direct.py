"""Interactive source-grounded answers: local context selection and one generation."""

from __future__ import annotations

import asyncio
import hashlib
import re
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from ..blocking import run_blocking
from ..context_budget import ContextBudget
from ..guardrails import SourcePolicy
from ..llm import InputCapacityError
from ..models import Source
from ..persistence.repository import LeaseLostError
from ..prompting import SCIENTIFIC_MARKDOWN, PrefixPrompt, leaf_system_prompt
from ..tools.base import SearchTool
from .conversation_memory import (
    ConversationMemory,
    History,
    SummaryDraft,
    SummaryItem,
    SummarySource,
    build_conversation_memory,
    history_turns,
    plan_memory_update,
    user_directive_spans,
    valid_memory,
)
from .delivery.math_markdown import citation_text
from .qa_context import dialogue_context

_SYSTEM = (
    "你是论文阅读与学术问答助手。依据本轮提供的原文直接回答当前问题，用中文。"
    "先给出结论，再解释关键理由；分析创新点或原理时，说明方法做了什么、为什么有效、"
    "创新体现在哪里。用户未要求时，不展开成完整研究报告或核查清单。"
    "可以解释和推导，但须区分作者报告的事实、你的分析判断与尚不确定的内容；"
    "‘最好’等评价应说明判断依据，不能冒充论文证明的客观排名。"
    "事实引用只使用原文块标题前的 [1]..[k] 编号，引用论文具体实验、公式或细节时一并点明原文块给出的"
    "页码或章节定位（如「第 4 页」「Section 3」）；严禁输出超出本轮原文编号范围的 [n]，"
    "原论文自身的参考文献序号（如原文提及的文献 14）如需指称请写作者年份或「原引文 14」，"
    "不得写成 [14] 方括号角标，也不沿用历史回答中的编号；"
    "不编造引用、数值、实验结果或原文未说明的必要条件。"
    "本轮材料可能是节选，不能把未看到的内容断言为全文不存在。"
    "历史对话只用于理解主题、指代和用户要求，不是原文证据。"
    "这是直接问答，不生成执行计划，不宣称已完成独立事实核验，不要求重复上传已有原文。"
    + SCIENTIFIC_MARKDOWN
)

_SEARCH_HINTS = (
    (r"创新|贡献|核心|最好", "contribution novel novelty propose proposed method"),
    (r"原理|方法|流程|实现|公式|推导", "method mechanism architecture framework formulation model"),
    (r"结果|实验|性能|效果|指标", "experiment evaluation results performance comparison"),
    (r"局限|不足|缺点|限制", "limitation discussion failure future work"),
)


def _retrieval_parts(
    question: str,
    history: History,
    *,
    memory: ConversationMemory | None = None,
    max_chars: int = 360,
) -> tuple[str, list[str]]:
    """Return (primary_question, deduplicated_history_snippets) for retrieval."""
    primary = re.sub(r"\s+", " ", question).strip()
    if not primary:
        return "", []
    if len(primary) >= max_chars:
        return primary[:max_chars], []
    seen = {primary.casefold()}
    turns = history_turns(history)
    candidates: list[str] = []
    for turn in reversed(turns[-4:]):
        q = re.sub(r"\s+", " ", turn.query).strip()
        if q:
            candidates.append(q)
    if turns:
        first_q = re.sub(r"\s+", " ", turns[0].query).strip()
        if first_q:
            candidates.append(first_q)
    if memory is not None:
        for item in memory.research_subject[:2]:
            for ref in item.source_refs[:1]:
                q = re.sub(r"\s+", " ", ref.source_quote).strip()
                if q:
                    candidates.append(q)
    history_snippets: list[str] = []
    used = len(primary)
    for extra in candidates:
        folded = extra.casefold()
        if folded in seen:
            continue
        seen.add(folded)
        room = max_chars - used - 1
        if room < 4:
            break
        clipped = extra[:room].strip()
        if clipped:
            history_snippets.append(clipped)
            used += len(clipped) + 1
    return primary, history_snippets


def _clean_retrieval_query(
    question: str,
    history: History,
    *,
    memory: ConversationMemory | None = None,
    max_chars: int = 360,
) -> str:
    """Build a clean, instruction-free retrieval query with the current question first."""
    primary, history_snippets = _retrieval_parts(
        question, history, memory=memory, max_chars=max_chars
    )
    if not primary:
        return ""
    return " ".join([primary, *history_snippets])[:max_chars]


async def _prepare_direct_memory(
    history: History,
    previous: dict[str, Any] | None,
    thoughts: list[dict[str, Any]],
    *,
    max_chars: int,
) -> ConversationMemory | None:
    """Maintain grounded incremental ConversationMemory in direct mode with zero LLM calls."""
    turns = history_turns(history)
    if not turns:
        return None
    plan = plan_memory_update(
        history,
        previous=previous,
        max_chars=max_chars,
        max_input_chars=16000,
        max_summary_chars=min(2400, max(300, max_chars // 3)),
    )
    if plan.user_prompt is None:
        if plan.previous is not None:
            thoughts.append(plan.previous.to_thought())
        return plan.previous

    def clip_quote(text: str, limit: int = 120) -> str:
        marker = "\n[…原文中间省略…]\n"
        base = text.split(marker, 1)[0] if marker in text else text
        return base.strip()[:limit]

    subjects: list[SummaryItem] = []
    if plan.previous is not None:
        for existing in plan.previous.research_subject[:4]:
            subjects.append(
                SummaryItem(
                    text=existing.text,
                    source_refs=[
                        SummarySource(
                            turn_id=ref.turn_id,
                            field=ref.field,
                            source_quote=ref.source_quote,
                        )
                        for ref in existing.source_refs
                    ],
                )
            )
    for turn in (plan.selected_turns[:1] + plan.selected_turns[-1:]):
        shown_q = plan.excerpts.get(turn.turn_id, {}).get("query", "")
        quote = clip_quote(shown_q)
        if quote and quote in turn.query and len(subjects) < 6:
            if not any(
                any(r.turn_id == turn.turn_id and r.source_quote == quote for r in s.source_refs)
                for s in subjects
            ):
                subjects.append(
                    SummaryItem(
                        text=quote,
                        source_refs=[
                            SummarySource(turn_id=turn.turn_id, field="query", source_quote=quote)
                        ],
                    )
                )

    constraints: list[SummaryItem] = []
    if plan.previous is not None:
        for existing in plan.previous.user_constraints[:3]:
            constraints.append(
                SummaryItem(
                    text=existing.text,
                    source_refs=[
                        SummarySource(
                            turn_id=ref.turn_id,
                            field="query",
                            source_quote=ref.source_quote,
                        )
                        for ref in existing.source_refs
                    ],
                )
            )
    for span in user_directive_spans(plan.selected_turns):
        shown_q = plan.excerpts.get(span.turn_id, {}).get("query", "")
        quote = clip_quote(span.text, 160)
        if quote and quote in shown_q and len(constraints) < 6:
            if not any(c.text == quote for c in constraints):
                constraints.append(
                    SummaryItem(
                        text=quote,
                        source_refs=[
                            SummarySource(
                                turn_id=span.turn_id, field="query", source_quote=quote
                            )
                        ],
                    )
                )

    if not subjects and not constraints:
        if plan.previous is not None:
            thoughts.append(plan.previous.to_thought())
        return plan.previous

    draft = SummaryDraft(research_subject=subjects[:6], user_constraints=constraints[:6])

    async def local_summarize(_system: str, _user: str) -> str:
        return draft.model_dump_json()

    built = await build_conversation_memory(
        history,
        previous=previous,
        summarize=local_summarize,
        max_chars=max_chars,
        max_input_chars=16000,
        max_summary_chars=min(2400, max(300, max_chars // 3)),
    )
    if built.memory is not None:
        thoughts.append(built.memory.to_thought())
        return built.memory
    return valid_memory(previous, turns)


_DIRECT_CITATION_GROUP_RE = re.compile(
    r"\[(\d+(?:\s*[-–—−]\s*\d+)?(?:\s*[,，]\s*\d+(?:\s*[-–—−]\s*\d+)?)*)\]"
)
_DIRECT_CITATION_RANGE_RE = re.compile(r"^(\d+)\s*[-–—−]\s*(\d+)$")


def _sanitize_direct_citations(answer: str, max_citation: int) -> tuple[str, list[int]]:
    """Strip out-of-range [n] and [a-b] markers in prose (leaving math/code untouched)."""
    if not answer or max_citation < 0:
        return answer, []
    stripped: list[int] = []

    def filter_group(match: re.Match[str]) -> str:
        kept: list[str] = []
        group_stripped = False
        for raw in re.split(r"\s*[,，]\s*", match.group(1)):
            token = raw.strip()
            if not token:
                continue
            range_match = _DIRECT_CITATION_RANGE_RE.fullmatch(token)
            if range_match is not None:
                start_num = int(range_match.group(1))
                end_num = int(range_match.group(2))
                if start_num <= end_num:
                    valid_lo = max(1, start_num)
                    valid_hi = min(max_citation, end_num)
                    if valid_lo <= valid_hi:
                        kept.extend(str(n) for n in range(valid_lo, valid_hi + 1))
                    if start_num < 1:
                        group_stripped = True
                        stripped.append(start_num)
                    if end_num > max_citation:
                        group_stripped = True
                        bad_lo = max(start_num, max_citation + 1)
                        if end_num - bad_lo <= 100:
                            stripped.extend(range(bad_lo, end_num + 1))
                        else:
                            stripped.extend([bad_lo, end_num])
                else:
                    for num in (start_num, end_num):
                        if 1 <= num <= max_citation:
                            kept.append(str(num))
                        else:
                            group_stripped = True
                            stripped.append(num)
                continue
            num = int(token)
            if 1 <= num <= max_citation:
                kept.append(str(num))
            else:
                group_stripped = True
                stripped.append(num)
        if not group_stripped:
            return match.group(0)
        return f"[{', '.join(kept)}]" if kept else ""

    masked = citation_text(answer)
    parts: list[str] = []
    cursor = 0
    for match in _DIRECT_CITATION_GROUP_RE.finditer(masked):
        parts.append(answer[cursor : match.start()])
        parts.append(filter_group(match))
        cursor = match.end()
    parts.append(answer[cursor:])
    cleaned = "".join(parts)
    if stripped:
        cleaned = re.sub(r"[ \t]+(?=[，。！？；：,.!?;:])", "", cleaned)
    return cleaned, sorted(set(stripped))


@dataclass(frozen=True)
class Passage:
    source: Source
    source_index: int
    offset: int
    text: str


def _format(
    passages: list[Passage], origins: dict[str, str], partial: bool
) -> tuple[str, list[str]]:
    urls = list(dict.fromkeys(p.source.url for p in passages))
    mapping = {url: i for i, url in enumerate(urls, 1)}
    blocks = [
        "【本轮原文节选；未覆盖全部材料，不能据此断言全文不存在某内容】"
        if partial else "【本轮提供的原文材料】"
    ]
    labels = {
        "paper": "本论文", "research": "本次任务", "library": "资料库", "web": "联网资料",
    }
    for passage in passages:
        source = passage.source
        label = labels.get(origins.get(source.url, "web"), "资料")
        blocks.append(
            f"<<<原文 [{mapping[source.url]}] 开始>>>\n"
            f"标题: [{mapping[source.url]}] {source.title}\n范围: {label}\n"
            f"定位: {source.locator or (source.scholarly.section if source.scholarly else '')}\n"
            f"URL: {source.url}\n{passage.text}\n<<<原文结束>>>"
        )
    return "\n\n".join(blocks), urls


def _select_passages(
    sources: list[Source], query: str, origins: dict[str, str],
    budget: ContextBudget, system: str, dynamic: str, focus_url: str = "",
) -> tuple[list[Passage], str, list[str], bool]:
    full = [Passage(source, i, 0, source.content.strip()) for i, source in enumerate(sources)]
    context, urls = _format(full, origins, False)
    if budget.fits(system, PrefixPrompt(context, dynamic), reserve_tokens=128):
        return full, context, urls, False

    # Query expansion and ranking are local; choosing a passage is not a model task.
    from ..library.search import _lexemes, _terms

    expanded = query + " " + " ".join(
        hint for pattern, hint in _SEARCH_HINTS if re.search(pattern, query)
    )
    terms = set(_terms(expanded))
    pieces: list[Passage] = []
    for i, source in enumerate(sources):
        text = source.content.strip()
        for offset in range(0, len(text), 3000):
            start = max(0, offset - 150)
            pieces.append(Passage(source, i, start, text[start:offset + 3000]))

    def score(passage: Passage) -> tuple[bool, int, int, int]:
        source = passage.source
        counts = Counter(_lexemes(source.title + " " + source.locator + " " + passage.text))
        value = sum(min(counts[term], 3) for term in terms)
        primary = bool(focus_url and source.url == focus_url)
        return primary, value, -passage.source_index, -passage.offset

    selected: list[Passage] = []
    for passage in sorted(pieces, key=score, reverse=True):
        candidate = sorted([*selected, passage], key=lambda p: (p.source_index, p.offset))
        context, urls = _format(candidate, origins, True)
        if budget.fits(system, PrefixPrompt(context, dynamic), reserve_tokens=128):
            selected = candidate
    if not selected or (focus_url and not any(p.source.url == focus_url for p in selected)):
        raise InputCapacityError("本轮问题与原文片段无法放入模型上下文，请缩小范围或调整模型容量")
    context, urls = _format(selected, origins, True)
    return selected, context, urls, True


async def answer_direct_question(
    question: str, *, history: History, ctx: Any,
    paper_sources: list[Source] | None = None,
    include_web: bool = False, extra_search: SearchTool | None = None,
    scope_kind: str = "paper", scope_query: str = "",
    reader_hint: str = "",
    conversation_memory: dict[str, Any] | None = None,
    on_delta: Callable[[str], None] | None = None,
    on_event: Callable[[dict[str, Any]], None] | None = None,
) -> Any:
    from .qa import (
        _CASUAL_REPLY,
        QaAnswer,
        _contextual_query,
        _is_casual_question,
        _knowledge_answer,
    )

    thoughts: list[dict[str, Any]] = [
        {
            "tool": "direct_answer", "input": "",
            "observation": "依据本轮材料直接回答，未启动独立核验或自动修订",
        }
    ]
    if _is_casual_question(question):
        return QaAnswer(answer=_CASUAL_REPLY, citations=[], findings=[], thoughts=thoughts)
    model = ctx.llm_for("synthesizer")
    budget = ContextBudget.from_model(model, ctx.settings.llm_max_input_chars)
    memory = await _prepare_direct_memory(
        history,
        conversation_memory,
        thoughts,
        max_chars=min(8192, max(1024, budget.input_capacity_chars // 4)),
    )
    query = _contextual_query(
        question, history, max_chars=min(8192, budget.input_capacity_chars // 3), memory=memory,
    )
    if paper_sources is None and not include_web and extra_search is None:
        return await _knowledge_answer(question, query, history, ctx, memory, thoughts, on_delta)

    primary, history_snippets = _retrieval_parts(question, history, memory=memory, max_chars=360)
    clean_query = " ".join([primary, *history_snippets])[:360] if primary else ""
    sources = list(paper_sources or [])
    focus_url = sources[0].url if sources and reader_hint else ""
    origins = {source.url: scope_kind for source in sources}
    web_backend = await ctx.search_for("researcher") if include_web else None
    retrieval_incomplete = False
    if web_backend is not None or extra_search is not None:
        if on_event:
            on_event({"type": "status", "message": "正在检索所选的附加资料…"})
        web_query = clean_query or question.strip()
        library_query = (
            "\n".join(reversed(history_snippets)) + f"\n【本轮问题】{primary}"
            if primary and history_snippets
            else web_query
        )
        search_tasks: list[tuple[SearchTool, str]] = []
        if web_backend is not None:
            search_tasks.append((web_backend, web_query))
        if extra_search is not None:
            search_tasks.append((extra_search, library_query))
        thoughts.append({
            "tool": "search_query", "input": "", "observation": "按本轮问题检索所选资料",
            "queries": list(dict.fromkeys(q for _, q in search_tasks)),
        })

        async def _run_search(backend: SearchTool, q: str) -> tuple[list[Source], bool]:
            try:
                return await backend.search(q, max_results=ctx.settings.results_per_search), False
            except LeaseLostError:
                raise
            except Exception:
                return [], True

        batches = await asyncio.gather(*(_run_search(b, q) for b, q in search_tasks))
        found: list[Source] = []
        for batch, failed in batches:
            if failed:
                retrieval_incomplete = True
            found.extend(batch)
        for source in found:
            if source.url in origins:
                continue
            origins[source.url] = (
                "library" if source.url.startswith("https://workspace.invalid/sources/")
                or "dr_source=" in source.url else "web"
            )
            sources.append(source)
        if retrieval_incomplete:
            thoughts.append({
                "tool": "search_status", "input": "",
                "observation": "附加检索未全部完成，本轮只依据已获得的材料回答。",
            })

    policy = SourcePolicy()
    admitted: dict[str, Source] = {}
    for source in sources:
        if source.content.strip() and policy.evaluate(source).allowed:
            admitted.setdefault(source.url, source)
    sources = list(admitted.values())
    if focus_url and focus_url not in admitted:
        return QaAnswer(
            answer="所选原文无法作为本轮证据，未以其他资料代替。", citations=[], findings=[],
            thoughts=thoughts, fallback=True,
        )
    if not sources:
        return QaAnswer(
            answer="附加检索未能返回可用材料，请稍后再试。" if retrieval_incomplete
            else "本轮没有可用的原文材料，暂时无法据此回答。",
            citations=[], findings=[],
            thoughts=thoughts, fallback=True,
        )

    scope_contract = (
        "这是本次任务的追问；材料可能来自多篇论文，逐项保留作者、来源和实验条件。"
        if scope_kind == "research" else
        "这是针对本论文的提问；附加来源必须与本论文的结果区分。"
        if paper_sources is not None else "依据用户选择的附加资料回答。"
    )
    system = leaf_system_prompt(_SYSTEM + scope_contract, getattr(ctx, "global_rules", None))
    task = f"【原任务主题】\n{scope_query}\n\n" if scope_kind == "research" and scope_query else ""
    if reader_hint:
        task += reader_hint + "\n\n"
    history_chars = min(8192, max(0, budget.remaining(system, task, question) // 6))
    dialogue = dialogue_context(
        history, history_chars, memory=memory, require_complete_constraints=True,
    )
    dynamic = f"\n\n{task}{dialogue}\n\n【本轮问题】\n{question}"
    if retrieval_incomplete:
        dynamic += (
            "\n【本轮范围】附加检索未全部完成；只回答已有材料，"
            "不声称已查全或已得到最新结论。"
        )
    # Ranking/token estimation scans potentially long papers. Keep this CPU
    # work off the API event loop so unrelated questions and cancellation stay
    # responsive; the existing bounded worker pool limits concurrent work.
    passages, context, citations, partial = await run_blocking(
        _select_passages,
        sources,
        clean_query or question,
        origins,
        budget,
        system,
        dynamic,
        focus_url,
    )
    thoughts.append({
        "tool": "source_context", "input": "", "observation": (
            f"本轮使用 {len(passages)} 段相关原文节选" if partial
            else f"本轮使用 {len(sources)} 份已提供的原文材料"
        ),
    })
    if on_event:
        on_event({"type": "status", "message": "正在根据原文回答…"})
    parts: list[str] = []
    async for delta in model.stream(system, PrefixPrompt(context, dynamic), temperature=0.3):
        parts.append(delta)
        if on_delta:
            on_delta(delta)
    answer = "".join(parts).strip()
    answer, stripped_citations = _sanitize_direct_citations(answer, len(citations))
    if stripped_citations:
        thoughts.append(
            {
                "tool": "citation_guard",
                "input": "",
                "observation": f"已移除 {len(stripped_citations)} 个超出本轮来源范围的角标",
                "stripped_citations": stripped_citations,
            }
        )
    evidence = [
        {
            "support_id": "source-" + hashlib.sha256(
                (p.source.url + p.text).encode()
            ).hexdigest()[:24],
            "statement": p.source.title or "本轮原文", "source_url": p.source.url,
            "evidence_quote": p.text, "source_title": p.source.title,
            "source_reference": " · ".join(filter(None, [p.source.title, p.source.locator])),
            "origin": origins[p.source.url],
        }
        for p in passages
    ]
    return QaAnswer(
        answer=answer or "模型未返回正文，请重新尝试本轮问题。", citations=citations,
        findings=[], source_evidence=evidence, origins=origins, thoughts=thoughts,
        fallback=not bool(answer),
    )
