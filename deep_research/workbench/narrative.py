"""人话进度叙述：把机器事件流压成用户读得懂的几段进展。

事件流是给系统与审计用的（每次检索、每次核验、每个 token 都是一条），直接
展示给用户就是一面滚不完的日志墙。叙述层做两件事：

1. **分段**：按阶段（理解任务 → 检索与核验证据 → 查漏补缺 → 撰写交付物 → 完成）聚合事件；
2. **摘要**：每段一句话，只报数字与结论（检索了几个子问题、保留多少条证据、
   拦截多少来源、补充了几轮检索），不复述过程细节。

叙述是事件的纯函数，不调用模型：同一份事件永远得到同一段叙述，历史回放与
实时运行看到的完全一致；按 ``after_seq`` 增量取也只需在服务端重算一次。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from ..observability import Event

_PHASES = (
    ("understand", "理解任务"),
    ("research", "检索与核验证据"),
    ("reflect", "查漏补缺"),
    ("write", "撰写交付物"),
    ("finish", "完成"),
)
_STAGE_PHASE = {
    "INTENT": "understand",
    "INTENT_ROUTER": "understand",
    "PLANNER": "understand",
    "RESEARCHER": "research",
    "PAPER_INTAKE": "research",
    "ATTACHMENT_READER": "research",
    "REFLECTOR": "reflect",
    "SYNTHESIZER": "write",
    "AGGREGATOR": "write",
    "CRITIC": "write",
    "PLAN_EXECUTOR": "write",
    "DELIVERY": "write",
    "LLM": "understand",
}
_JARGON_REPLACEMENTS: tuple[tuple[str, str], ...] = (
    ("反思补洞", "查漏补缺"),
    ("补洞", "查漏补缺"),
    ("意图门禁", "题意预检"),
    ("来源门禁", "来源质量核验"),
    ("双源门禁", "关键结论双源互证"),
    ("互证门禁", "关键结论双源互证"),
    ("质量门禁", "质量核验"),
    ("门禁", "核验"),
)


def _clean_jargon(text: str) -> str:
    cleaned = text
    for raw, replacement in _JARGON_REPLACEMENTS:
        cleaned = cleaned.replace(raw, replacement)
    return cleaned


def _norm_question(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.split())


@dataclass
class NarrativeSection:
    key: str
    title: str
    status: str = "pending"  # pending | active | done | needs_review | error
    lines: list[str] = field(default_factory=list)
    first_seq: int | None = None
    last_seq: int | None = None
    elapsed: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "title": self.title,
            "status": self.status,
            "lines": self.lines,
            "first_seq": self.first_seq,
            "last_seq": self.last_seq,
            "elapsed": round(self.elapsed, 1),
        }


def _phase(event: Event, active_phase: str | None = None) -> str | None:
    if event.stage == "ORCHESTRATOR":
        if event.type in {"done", "needs_review", "error", "cancelled"}:
            return "finish"
        if event.type == "round":
            return "reflect"
        data = event.data if isinstance(event.data, dict) else {}
        wait = data.get("resource_wait")
        if (
            (isinstance(wait, dict) and wait.get("reason") == "provider_busy")
            or data.get("reason") == "provider_busy"
            or data.get("code") == "provider_busy"
        ):
            return active_phase or "research"
        return None
    if event.stage == "LLM":
        data = event.data if isinstance(event.data, dict) else {}
        if event.type == "error" or isinstance(data.get("model_queue"), dict):
            return active_phase or _STAGE_PHASE["LLM"]
        return None
    return _STAGE_PHASE.get(
        event.stage, "research" if event.stage.startswith("RESEARCH") else None
    )


def _append_unique(lines: list[str], line: str) -> None:
    if line and line not in lines:
        lines.append(line)


def build_narrative(events: list[Event], *, run_status: str = "running") -> dict[str, Any]:
    sections = {key: NarrativeSection(key, title) for key, title in _PHASES}
    counters: dict[str, int] = {
        "sub_questions": 0,
        "verified": 0,
        "candidates": 0,
        "blocked": 0,
        "allowed": 0,
        "rounds": 0,
        "errors": 0,
        "paper_sections": 0,
    }
    by_sub_question: dict[str, tuple[int, int]] = {}
    anonymous_findings: dict[tuple[int, int], tuple[int, int]] = {}
    planned_questions: list[str] = []
    seen_rounds: set[int] = set()
    anonymous_rounds = 0
    seen_source_policy: dict[str, tuple[int, int]] = {}
    anonymous_allowed = 0
    anonymous_blocked = 0
    waiting_queue_ids: set[str] = set()
    provider_busy_retry: int | None = None
    provider_busy_active = False
    intent_checked = False
    corroboration_checked = False
    active_phase: str | None = None
    anon_seq_fallback = 0
    last_seq = -1

    for event in events:
        if event.seq is not None:
            last_seq = max(last_seq, event.seq)
        if event.type == "token":
            continue
        data = event.data if isinstance(event.data, dict) else {}
        phase = _phase(event, active_phase)
        if phase is None:
            continue
        if event.stage != "LLM" and phase != "finish":
            active_phase = phase
        section = sections[phase]
        if section.first_seq is None:
            section.first_seq = event.seq
        section.last_seq = event.seq
        section.elapsed = max(section.elapsed, event.elapsed)
        section.status = "active" if section.status == "pending" else section.status

        # 跟踪供应商限流退避（provider_busy）：一旦后续有实际阶段推进则自动解除等待提示
        raw_wait = data.get("resource_wait")
        wait_info: dict[str, Any] = raw_wait if isinstance(raw_wait, dict) else {}
        is_busy_event = (
            wait_info.get("reason") == "provider_busy"
            or data.get("reason") == "provider_busy"
            or data.get("code") == "provider_busy"
        )
        if is_busy_event:
            provider_busy_active = True
            raw_retry = wait_info.get("retry_after", data.get("retry_after"))
            provider_busy_retry = (
                int(raw_retry)
                if isinstance(raw_retry, (int, float)) and raw_retry > 0
                else None
            )
        elif event.stage != "LLM" and event.type in {"start", "finding", "report", "done"}:
            provider_busy_active = False
            provider_busy_retry = None

        # 跟踪模型并发排队（model_queue）
        model_queue = data.get("model_queue")
        if isinstance(model_queue, dict):
            call_id = str(model_queue.get("call_id") or f"seq-{event.seq or anon_seq_fallback}")
            q_status = str(model_queue.get("status") or "")
            if q_status == "waiting":
                waiting_queue_ids.add(call_id)
            elif q_status in {"acquired", "cancelled", "failed", "done"}:
                waiting_queue_ids.discard(call_id)

        if event.type == "error":
            counters["errors"] += 1
            if event.stage != "ORCHESTRATOR":
                _append_unique(
                    section.lines, f"遇到问题并已隔离：{_clean_jargon(event.message[:80])}"
                )
        if event.stage in {"INTENT", "INTENT_ROUTER"} and event.type in {"start", "info"}:
            intent_checked = True
        if event.stage == "PLANNER" and event.type == "info" and data.get("sub_questions"):
            raw_subs = data["sub_questions"]
            if isinstance(raw_subs, list):
                for item in raw_subs:
                    norm = _norm_question(item)
                    if norm and norm not in planned_questions:
                        planned_questions.append(norm)
                counters["sub_questions"] = max(counters["sub_questions"], len(planned_questions))
        if event.stage == "RESEARCHER" and event.type == "finding":
            v_count = int(data.get("verified_count", data.get("count", 0)) or 0)
            c_count = int(data.get("candidate_count", 0) or 0)
            sub_q = _norm_question(data.get("sub_question"))
            if sub_q:
                prev_v, prev_c = by_sub_question.get(sub_q, (0, 0))
                by_sub_question[sub_q] = (max(prev_v, v_count), max(prev_c, c_count))
            else:
                anon_seq_fallback += 1
                dedup_key = (
                    event.attempt,
                    event.seq if event.seq is not None else -anon_seq_fallback,
                )
                anonymous_findings[dedup_key] = (v_count, c_count)
        if data.get("category") == "source_policy":
            allowed = int(data.get("allowed", 0) or 0)
            blocked = int(data.get("blocked", 0) or 0)
            sub_q = _norm_question(data.get("sub_question"))
            if sub_q:
                prev_a, prev_b = seen_source_policy.get(sub_q, (0, 0))
                seen_source_policy[sub_q] = (max(prev_a, allowed), max(prev_b, blocked))
            else:
                anonymous_allowed += allowed
                anonymous_blocked += blocked
        if (
            data.get("category") == "corroboration"
            or "双源" in event.message
            or "互证" in event.message
        ):
            corroboration_checked = True
        if data.get("category") == "paper_intake" or event.stage == "PAPER_INTAKE":
            counters["paper_sections"] = max(
                counters["paper_sections"], int(data.get("sources", 0) or 0)
            )
        if event.stage == "ATTACHMENT_READER" and event.type in {"start", "info"} and event.message:
            _append_unique(sections["research"].lines, _clean_jargon(event.message[:80]))
        if event.stage == "DELIVERY" and event.type == "info" and event.message:
            _append_unique(sections["write"].lines, _clean_jargon(event.message[:80]))
        if event.stage == "ORCHESTRATOR" and event.type == "round":
            round_num = data.get("round")
            if isinstance(round_num, int) and round_num > 0:
                seen_rounds.add(round_num)
            else:
                anonymous_rounds += 1

    counters["verified"] = sum(v for v, _ in by_sub_question.values()) + sum(
        v for v, _ in anonymous_findings.values()
    )
    counters["candidates"] = sum(c for _, c in by_sub_question.values()) + sum(
        c for _, c in anonymous_findings.values()
    )
    counters["allowed"] = sum(a for a, _ in seen_source_policy.values()) + anonymous_allowed
    counters["blocked"] = sum(b for _, b in seen_source_policy.values()) + anonymous_blocked
    counters["rounds"] = len(seen_rounds) + anonymous_rounds

    understand = sections["understand"]
    if counters["sub_questions"]:
        understand.lines.insert(0, f"把问题拆成 {counters['sub_questions']} 个可独立检索的子问题")
    if intent_checked:
        understand.lines.insert(0, "完成题意预检与研究范围确认")

    research = sections["research"]
    if research.status != "pending":
        parts = []
        if counters["paper_sections"]:
            parts.append(f"取回指定论文的 {counters['paper_sections']} 个章节")
        if counters["allowed"] or counters["blocked"]:
            parts.append(
                f"来源质量核验放行 {counters['allowed']} 个、拦截 {counters['blocked']} 个"
            )
        if counters["candidates"]:
            parts.append(
                f"模型提出 {counters['candidates']} 条候选发现，"
                f"其中 {counters['verified']} 条通过逐字原文核验"
            )
        elif counters["verified"]:
            parts.append(f"得到 {counters['verified']} 条通过逐字核验的发现")
        if corroboration_checked:
            parts.append("已执行关键结论双源互证核查")
        research.lines = parts + research.lines

    if counters["rounds"]:
        sections["reflect"].lines.insert(
            0, f"发现证据缺口，追加 {counters['rounds']} 轮查漏补缺检索"
        )
    elif sections["reflect"].status != "pending" and not sections["reflect"].lines:
        sections["reflect"].lines.append("评估后认为证据已足够，不再追加检索")

    write = sections["write"]
    if write.status != "pending" and not write.lines:
        write.lines.append("基于已核验证据撰写正文，并复核引用编号与数值")

    if run_status == "running":
        target_key = active_phase or "understand"
        target_section = sections[target_key]
        if target_section.status == "pending":
            target_section.status = "active"
        if provider_busy_active:
            wait_suffix = (
                f"（预计约 {provider_busy_retry} 秒后自动恢复）"
                if provider_busy_retry
                else "（冷却结束后自动恢复）"
            )
            _append_unique(
                target_section.lines,
                f"供应商接口触发限流退避，已保存进度并等待自动继续{wait_suffix}",
            )
        elif waiting_queue_ids:
            _append_unique(
                target_section.lines,
                f"正在排队等待模型并发名额（{len(waiting_queue_ids)} 个请求待执行）",
            )

    finish = sections["finish"]
    # 用户主动取消属中性停止态（status="done" + 标题「已停止」），不再标红 error。
    terminal = {
        "done": "done",
        "needs_review": "needs_review",
        "error": "error",
        "cancelled": "done",
    }.get(run_status)
    # 可修订问题不阻断完成：完成记录里的待核条目数随终态事件一起展示。
    flagged = next(
        (
            len(event.data["completion"].get("flagged") or [])
            for event in reversed(events)
            if event.stage == "ORCHESTRATOR"
            and event.type == "done"
            and isinstance(event.data, dict)
            and isinstance(event.data.get("completion"), dict)
        ),
        0,
    )
    if terminal:
        finish.status = terminal
        if run_status == "needs_review":
            finish.title = "待复核"
        elif run_status == "cancelled":
            finish.title = "已停止"
        elif run_status == "error":
            finish.title = "未完成"
        finish.lines.append(
            {
                "done": f"研究完成，交付物已生成（附 {flagged} 项待核）"
                if flagged
                else "研究完成，交付物已生成",
                "needs_review": "运行已结束，报告或必需交付待复核",
                "error": "运行未能完成",
                "cancelled": "已按请求停止运行，已完成阶段进度已保留",
            }[run_status]
        )
    # 已被后续阶段越过的阶段视为完成；最后一个活跃阶段保持 active（运行中）
    ordered = [sections[key] for key, _ in _PHASES]
    reached = [s for s in ordered if s.status != "pending"]
    for s in reached[:-1]:
        if s.status == "active":
            s.status = "done"
    if terminal and reached:
        for s in reached:
            if s.status == "active":
                s.status = "done"
    analysed = any(
        isinstance(event.data, dict) and event.data.get("category") == "analysis"
        for event in events
    )
    headline = (
        {
            "done": "已完成：统计分析与图表已生成，交付物已登记",
            "needs_review": "待复核：统计分析或必需交付尚未通过验收",
            "error": "运行已结束，未完全完成",
            "cancelled": "已停止：运行已由用户取消",
        }.get(run_status, "进行中：正在执行统计分析")
        if analysed
        else _headline(
            counters,
            run_status,
            provider_busy_active=provider_busy_active,
            provider_busy_retry=provider_busy_retry,
            waiting_queue_count=len(waiting_queue_ids),
        )
    )
    if run_status == "done" and flagged:
        headline += f"（附 {flagged} 项待核）"
    return {
        "headline": headline,
        "sections": [s.to_dict() for s in ordered if s.status != "pending" or s.key == "finish"],
        "counters": counters,
        "last_seq": last_seq,
    }


def _headline(
    counters: dict[str, int],
    run_status: str,
    *,
    provider_busy_active: bool = False,
    provider_busy_retry: int | None = None,
    waiting_queue_count: int = 0,
) -> str:
    if run_status == "needs_review":
        return "待复核：报告或必需交付尚未通过验收"
    if run_status == "done":
        return f"已完成：{counters['verified']} 条已核验证据支撑最终交付物"
    if run_status == "cancelled":
        return "已停止：运行已由用户取消"
    if run_status == "error":
        return "运行已结束，未完全完成"
    if provider_busy_active:
        suffix = f"（预计约 {provider_busy_retry} 秒后恢复）" if provider_busy_retry else ""
        return f"进行中：供应商限流退避，正在等待自动继续{suffix}"
    if waiting_queue_count > 0:
        return f"进行中：正在排队等待模型并发名额（{waiting_queue_count} 项待执行）"
    if counters["verified"]:
        return f"进行中：已得到 {counters['verified']} 条已核验证据"
    return "进行中：正在理解任务并准备检索"


__all__ = ["NarrativeSection", "build_narrative"]
