"""子问题的 DAG 并行调度器（从 orchestrator 抽出，供编排器与工作流引擎共用）。

只负责「依赖就绪即并发启动、前驱发现作后继上下文」这一调度策略，
不关心「研究一个子问题」具体怎么做——后者由调用方以 research_one 回调注入。
这样 orchestrator._research_dag 与引擎的 fanout 原语共享同一份调度逻辑，
且测试替换 researcher 时仍然生效。
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from .dag import build_dag, detect_cycle, topo_layers
from .models import ExtractionAudit, Finding, ResearchResult, SubQuestion
from .observability import Tracer
from .persistence.repository import LeaseLostError
from .research_progress import ResearchProgressError

# 研究单个子问题：给定问题与（可选）前驱发现作上下文，返回结果或 None
ResearchOne = Callable[[str, "list[Finding] | None"], Awaitable["ResearchResult | None"]]

# 子问题步骤内瞬时失败重试退避（秒）；模块级常量便于测试覆盖。
TRANSIENT_RETRY_BACKOFF = 5.0


def planned_search_queries(sub_questions: list[SubQuestion], question: str) -> list[str]:
    return list(
        dict.fromkeys(
            query
            for item in sub_questions
            if item.question == question
            for query in item.search_queries
        )
    )


async def research_dag(
    sub_questions: list[SubQuestion],
    research_one: ResearchOne,
    tracer: Tracer,
    *,
    defer_transient: bool = True,
    transient_retry_backoff: float | None = None,
) -> list[ResearchResult]:
    """依赖就绪即检索，不等待同一拓扑层中的无关慢分支。

    无依赖时退化为单层全并行，行为与纯并行 fan-out 等价。
    """
    if not sub_questions:
        return []

    dag = build_dag([sq.depends_on for sq in sub_questions])
    cycle = detect_cycle(dag)
    if cycle:  # 破环降级为纯并行，保证永不死锁
        tracer.emit("ORCHESTRATOR", "info", f"子问题依赖存在环（{cycle}），降级为纯并行检索")
        dag = {i: [] for i in dag}

    layers = topo_layers(dag)
    if len(layers) > 1:
        tracer.emit(
            "ORCHESTRATOR",
            "info",
            f"按依赖就绪调度 {len(dag)} 个子问题（依赖深度 {len(layers)}）",
            data={
                "dag": {
                    "layers": layers,
                    "deps": {str(i): dag[i] for i in dag},
                    "strategy": "ready",
                }
            },
        )

    collected: dict[int, ResearchResult] = {}
    backoff = (
        TRANSIENT_RETRY_BACKOFF if transient_retry_backoff is None else transient_retry_backoff
    )
    # 名额繁忙 / 阶段让出 / 预算停止（以及托管且有恢复预算时的持续瞬时异常）：
    # 不再启动新子问题，但在途子问题照常跑完——
    # 它们的生成已经计费，结果由 research_one 落盘后，续跑直接复用。
    deferred: Exception | None = None

    async def _run_idx(i: int) -> tuple[int, ResearchResult | None]:
        # 汇集前驱已得到的发现，作为本子问题的背景上下文
        ctx: list[Finding] = []
        for p in dag[i]:
            prev = collected.get(p)
            if prev:
                ctx.extend(prev.findings)
        question = sub_questions[i].question
        from .execution_policy import (
            TaskYield,
            automatic_retry_blocked,
            resource_busy,
            transient_failure,
        )
        from .token_budget import TokenBudgetExceeded
        from .workbench.extraction_progress import has_transient_failure

        # 异常路径与审计瞬时失败路径共用同一次步骤内有界重试，避免对同一子问题重复重试。
        for attempt in range(2):
            try:
                res = await research_one(question, ctx or None)
            except Exception as exc:
                if (
                    attempt == 0
                    and deferred is None
                    and not isinstance(
                        exc,
                        (LeaseLostError, ResearchProgressError, TaskYield, TokenBudgetExceeded),
                    )
                    and resource_busy(exc) is None
                    and not automatic_retry_blocked(exc)
                    and transient_failure(exc)
                ):
                    tracer.emit(
                        "RESEARCHER",
                        "info",
                        f"子问题遇到瞬时异常（{type(exc).__name__}），步骤内等待后重试一次："
                        f"{question}",
                        data={
                            "category": "subquestion_transient_retry",
                            "error": type(exc).__name__,
                        },
                    )
                    if backoff > 0:
                        await asyncio.sleep(backoff)
                    if deferred is not None:
                        raise
                    continue
                raise
            if (
                attempt == 0
                and deferred is None
                and isinstance(res, ResearchResult)
                and has_transient_failure(res)
            ):
                tracer.emit(
                    "RESEARCHER",
                    "info",
                    f"子问题出现瞬时调用失败，步骤内等待后重试一次：{question}",
                    data={"category": "subquestion_transient_retry"},
                )
                if backoff > 0:
                    await asyncio.sleep(backoff)
                if deferred is not None:
                    return i, res
                continue
            return i, res
        raise AssertionError("unreachable")  # pragma: no cover

    pending = set(dag)
    finished: set[int] = set()
    running: dict[asyncio.Task[tuple[int, ResearchResult | None]], int] = {}
    try:
        while pending or running:
            if deferred is None:
                for index in sorted(pending):
                    if all(parent in finished for parent in dag[index]):
                        running[asyncio.create_task(_run_idx(index))] = index
                        pending.remove(index)
            if not running:
                if deferred is not None:
                    break
                raise RuntimeError("子问题依赖无法继续调度")
            completed, _ = await asyncio.wait(running, return_when=asyncio.FIRST_COMPLETED)
            # Process this completion set before admitting successors, so a
            # lost lease never starts additional work in the same iteration.
            for task in sorted(completed, key=lambda item: running[item]):
                index = running.pop(task)
                finished.add(index)
                try:
                    idx, res = task.result()
                except (LeaseLostError, ResearchProgressError):
                    raise
                except Exception as exc:
                    from .execution_policy import (
                        TaskYield,
                        automatic_retry_blocked,
                        resource_busy,
                        transient_failure,
                    )
                    from .token_budget import TokenBudgetExceeded

                    if (
                        isinstance(exc, (TaskYield, TokenBudgetExceeded))
                        or resource_busy(exc) is not None
                        or (defer_transient and transient_failure(exc))
                    ):
                        if deferred is None:
                            deferred = exc
                            if running:
                                tracer.emit(
                                    "ORCHESTRATOR",
                                    "info",
                                    f"暂停启动新的子问题，等待 {len(running)} 个在途"
                                    "子问题完成后让出",
                                    data={"category": "research_deferred", "running": len(running)},
                                )
                        continue
                    # 瞬时异常让出仅在托管且仍有恢复预算（defer_transient=True）时发生；
                    # 其余情况（非托管运行、恢复预算将尽、确定性异常或输出中途断开）
                    # 不能静默丢弃：丢掉的子问题既不计失败、也不在交付物里注明缺口，
                    # 读者会把「没跑完」误读为「来源里没有」。记成抽取调用失败，进入
                    # F32 的分级（少数失败标注后交付、过半失败才拦截）。只记异常类名，
                    # 异常消息可能含服务商私有内容，不进结果、事件与交付物。
                    # 输出中途断开（计费状态未知、不可重放）同样只记在本子问题上，
                    # 不取消其余子问题，也不让整个任务进入错误终态。
                    kind = type(exc).__name__
                    question = sub_questions[index].question
                    tracer.emit(
                        "RESEARCHER",
                        "error",
                        (
                            f"子问题的模型输出中途断开（{kind}），计费状态未知，未重放，"
                            f"已记为处理未完成：{question}"
                            if automatic_retry_blocked(exc)
                            else f"子问题执行出现未预期异常（{kind}），已记为处理未完成：{question}"
                        ),
                        data={"category": "extraction_failure", "error": kind},
                    )
                    collected[index] = ResearchResult(
                        sub_question=question,
                        extraction_audit=ExtractionAudit(
                            question=question, issues=[f"extraction_call_failed:{kind}"]
                        ),
                    )
                    continue
                if isinstance(res, ResearchResult) and (res.findings or res.extraction_audit):
                    collected[idx] = res
    except BaseException:
        for task in running:
            if not task.done():
                task.cancel()
        await asyncio.gather(*running, return_exceptions=True)
        raise

    if deferred is not None:
        raise deferred
    return [collected[i] for i in sorted(collected)]
