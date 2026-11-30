"""批量评估 + 工作流对照：对用例集逐条研究并打分，横向对比不同工作流的质量/成本/耗时。

不止「能产出报告」，还能量化「动态自组合 vs 静态深度流程」的质量/成本取舍——
这是把编排能力变成可写进简历的工程结论的关键一步。

维度：
  - 质量：LLM-as-judge 四维打分（覆盖/可靠/深度/可读）
  - 成本：单次研究累计 token，附估算状态与逐请求安全用量记录
  - 耗时：agent.run 的墙钟时间（time.monotonic）
  - token 只统计消耗，不设置累计预算，不因用量缩减研究内容

运行：
  python -m eval.run_eval                                        # 默认对比 deep vs auto
  # 评估公共模板与内部编排策略
  python -m eval.run_eval --workflows deep,quick,reviewed,auto,teams --output
  python -m eval.run_eval --workflows deep --output eval/results/deep.md
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from sqlalchemy.ext.asyncio import AsyncEngine

from deep_research.config import Settings
from deep_research.model_calls import capture_model_calls
from deep_research.models import QualityMetrics, RunManifest, Source
from deep_research.orchestrator import (
    DeepResearchAgent,
    create_initial_execution,
)
from deep_research.persistence.db import make_engine, make_sessionmaker, prepare_sqlite_schema
from deep_research.persistence.repository import ResearchRepository
from deep_research.persistence.sql_repository import SqlRepository
from deep_research.reproducibility import (
    RUN_MANIFEST_CHECKPOINT_KEY,
    RecordingSearchTool,
    quality_metrics,
)

from .dataset import CASES, EvalCase
from .judge import EvalScore, Judge
from .regression import (
    RegressionPolicy,
    evaluate_regression,
    format_regression,
    load_benchmark,
)

# 可注入的 agent 工厂：生产用真实 DeepResearchAgent；测试注入假 LLM/检索以离线跑通对照逻辑。
AgentFactory = Callable[[Settings, str], DeepResearchAgent]
PersistentAgentFactory = Callable[
    [Settings, str, ResearchRepository, str, object], DeepResearchAgent
]
# 评审协议：只需 score(query, markdown, notes) -> EvalScore，便于测试用假评审替换。
Scorer = Callable[[str, str, str], "object"]

# --output 不带值时的哨兵：写入 eval/results/<date>.md
_AUTO_OUTPUT = "__auto__"


@dataclass
class EvalRow:
    case_id: str
    workflow: str
    score: EvalScore | None
    tokens: int | None
    wall_seconds: float = 0.0  # agent.run 墙钟耗时（不含 judge 打分）
    budget: int | None = None  # 只保留旧评测记录兼容字段；新运行恒为 None
    run_id: str = ""
    manifest: RunManifest | None = None
    metrics: QualityMetrics | None = None
    report_markdown: str = ""
    source_snapshots: list[Source] = field(default_factory=list)
    repeat_index: int = 0
    run_status: str = "complete"
    judge_status: str = "complete"
    failure_stage: str = ""
    error_type: str = ""
    cleanup_error_type: str = ""
    metrics_error_type: str = ""
    tokens_estimated: bool | None = None
    source_snapshot_sha256: str = ""
    research_model_calls: list[dict[str, Any]] = field(default_factory=list)
    judge_model_calls: list[dict[str, Any]] = field(default_factory=list)


def _default_agent_factory(settings: Settings, workflow: str) -> DeepResearchAgent:
    return DeepResearchAgent(settings, workflow=workflow)


def _default_persistent_agent_factory(
    settings: Settings,
    workflow: str,
    repository: ResearchRepository,
    run_id: str,
    execution: object,
) -> DeepResearchAgent:
    from deep_research.orchestration import WorkflowRun

    initial_execution = WorkflowRun.model_validate(execution)
    return DeepResearchAgent(
        settings,
        repo=repository,
        run_id=run_id,
        workflow=workflow,
        initial_execution=initial_execution,
    )


async def run_comparison(
    settings: Settings,
    judge: object,
    cases: list[EvalCase],
    workflow_names: list[str],
    *,
    agent_factory: AgentFactory = _default_agent_factory,
    progress: Callable[[EvalCase, str], None] | None = None,
    budget: int | None = None,
    repetitions: int = 1,
    repository: ResearchRepository | None = None,
    persistent_agent_factory: PersistentAgentFactory = _default_persistent_agent_factory,
    progress_detail: Callable[[EvalCase, str, int, int], None] | None = None,
) -> list[EvalRow]:
    """Run independent workflow × case × repetition cells and preserve failures.

    budget 参数仅为旧调用方兼容保留，不限制新运行或写入新的预算声明。
    """
    if repetitions < 1:
        raise ValueError("repetitions must be at least 1")
    run_settings = settings
    rows: list[EvalRow] = []
    for wf in workflow_names:
        for case in cases:
            for repeat_index in range(repetitions):
                if progress_detail is not None:
                    progress_detail(case, wf, repeat_index + 1, repetitions)
                elif progress is not None:
                    progress(case, wf)
                run_id = ""
                agent: Any | None = None
                report_markdown = ""
                snapshots: list[Source] = []
                score: EvalScore | None = None
                metrics: QualityMetrics | None = None
                manifest: RunManifest | None = None
                wall = 0.0
                started: float | None = None
                run_status = "complete"
                judge_status = "not_run"
                failure_stage = ""
                error_type = ""
                cleanup_error_type = ""
                metrics_error_type = ""
                research_model_calls: list[dict[str, Any]] = []
                judge_model_calls: list[dict[str, Any]] = []

                try:
                    try:
                        if repository is None:
                            agent = agent_factory(run_settings, wf)
                        else:
                            execution = create_initial_execution(case.query, wf, run_settings)
                            run_id = await repository.create_run(case.query, execution=execution)
                            agent = persistent_agent_factory(
                                run_settings, wf, repository, run_id, execution
                            )
                    except Exception as exc:
                        run_status = "failed"
                        failure_stage = "setup"
                        error_type = type(exc).__name__

                    if agent is not None:
                        recorder = getattr(agent, "search_tool", None)
                        if repository is None and isinstance(recorder, RecordingSearchTool):

                            async def collect(
                                sources: list[Source], target: list[Source] = snapshots
                            ) -> None:
                                target.extend(sources)

                            recorder.set_sink(collect)

                        started = time.monotonic()
                        try:
                            with capture_model_calls() as captured:
                                try:
                                    report = await agent.run(case.query)
                                finally:
                                    research_model_calls.extend(captured)
                            report_markdown = getattr(report, "markdown", "")
                            if not isinstance(report_markdown, str):
                                raise TypeError("agent result has no markdown report")
                        except Exception as exc:
                            run_status = "failed"
                            failure_stage = "run"
                            error_type = type(exc).__name__
                        finally:
                            wall = time.monotonic() - started

                        detail = None
                        if repository is not None and run_id:
                            try:
                                detail = await repository.get_run(run_id)
                            except Exception as exc:
                                run_status = "failed"
                                failure_stage = failure_stage or "load_run"
                                error_type = error_type or type(exc).__name__
                            if detail is None and run_status == "complete":
                                run_status = "failed"
                                failure_stage = "load_run"
                                error_type = "MissingPersistedRun"
                            if detail is not None:
                                snapshots = detail.sources
                                try:
                                    detail.events = await repository.get_events(run_id)
                                    scratch = (
                                        detail.orchestration.checkpoint.get("scratch", {})
                                        if detail.orchestration is not None
                                        else {}
                                    )
                                    raw_manifest = (
                                        scratch.get(RUN_MANIFEST_CHECKPOINT_KEY)
                                        if isinstance(scratch, dict)
                                        else None
                                    )
                                    if raw_manifest is not None:
                                        manifest = RunManifest.model_validate(raw_manifest)
                                    metrics = quality_metrics(
                                        detail,
                                        require_corroboration=run_settings.require_corroboration,
                                    )
                                except Exception as exc:
                                    metrics_error_type = type(exc).__name__

                        if run_status == "complete":
                            judge_status = "complete"
                            try:
                                with capture_model_calls() as captured:
                                    try:
                                        score = await judge.score(  # type: ignore[attr-defined]
                                            case.query,
                                            report_markdown,
                                            case.notes,
                                            sources=snapshots,
                                        )
                                    finally:
                                        judge_model_calls.extend(captured)
                            except Exception as exc:
                                judge_status = "failed"
                                failure_stage = "judge"
                                error_type = type(exc).__name__
                finally:
                    if agent is not None:
                        try:
                            await agent.aclose()
                        except Exception as exc:
                            cleanup_error_type = type(exc).__name__

                tracer = getattr(agent, "tracer", None)
                raw_tokens = getattr(tracer, "total_tokens", None)
                tokens = raw_tokens if type(raw_tokens) is int and raw_tokens >= 0 else None
                raw_tokens_estimated = getattr(tracer, "tokens_estimated", None)
                tokens_estimated = (
                    raw_tokens_estimated if isinstance(raw_tokens_estimated, bool) else None
                )
                rows.append(
                    EvalRow(
                        case.id,
                        wf,
                        score,
                        tokens,
                        wall_seconds=wall,
                        budget=None,
                        run_id=run_id,
                        manifest=manifest,
                        metrics=metrics,
                        report_markdown=report_markdown,
                        source_snapshots=snapshots,
                        repeat_index=repeat_index,
                        run_status=run_status,
                        judge_status=judge_status,
                        failure_stage=failure_stage,
                        error_type=error_type,
                        cleanup_error_type=cleanup_error_type,
                        metrics_error_type=metrics_error_type,
                        tokens_estimated=tokens_estimated,
                        source_snapshot_sha256=_source_snapshot_sha256(snapshots),
                        research_model_calls=research_model_calls,
                        judge_model_calls=judge_model_calls,
                    )
                )
    return rows


def _source_snapshot_sha256(sources: list[Source]) -> str:
    identities = sorted(
        (source.url, hashlib.sha256(source.content.encode("utf-8")).hexdigest())
        for source in sources
    )
    encoded = json.dumps(identities, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _pct(value: float | None, base: float | None) -> str:
    if value is None or base is None:
        return "n/a"
    if base == 0:
        return "n/a"
    return f"{(value - base) / base * 100:+.0f}%"


def _summarize(
    rows: list[EvalRow], workflow_names: list[str]
) -> dict[str, tuple[float | None, float | None, float]]:
    """按工作流汇总：均分 / 均 token / 均耗时（秒）。"""
    summary: dict[str, tuple[float | None, float | None, float]] = {}
    for wf in workflow_names:
        wf_rows = [r for r in rows if r.workflow == wf]
        if not wf_rows:
            continue
        scored = [
            row
            for row in wf_rows
            if row.run_status == "complete" and row.judge_status == "complete" and row.score
        ]
        token_values = [row.tokens for row in wf_rows if row.tokens is not None]
        summary[wf] = (
            round(sum(row.score.average for row in scored if row.score) / len(scored), 2)
            if scored
            else None,
            round(sum(token_values) / len(token_values), 1)
            if len(token_values) == len(wf_rows)
            else None,
            round(sum(r.wall_seconds for r in wf_rows) / len(wf_rows), 1),
        )
    return summary


def _metric_average(rows: list[EvalRow], field: str) -> float | None:
    values = [float(getattr(row.metrics, field)) for row in rows if row.metrics is not None]
    return round(sum(values) / len(values), 4) if values else None


def _quality_summary(rows: list[EvalRow], workflow_names: list[str]) -> dict[str, dict[str, float]]:
    summary: dict[str, dict[str, float]] = {}
    fields = (
        "verified_finding_rate",
        "supported_finding_rate",
        "eligible_finding_rate",
        "cited_source_snapshot_coverage",
        "independent_publishers",
        "blocked_sources",
        "conflicted",
    )
    for workflow in workflow_names:
        workflow_rows = [
            row
            for row in rows
            if row.workflow == workflow and row.run_status == "complete" and row.metrics is not None
        ]
        values = {
            field: value
            for field in fields
            if (value := _metric_average(workflow_rows, field)) is not None
        }
        if values:
            summary[workflow] = values
    return summary


def _delta_lines(
    summary: dict[str, tuple[float | None, float | None, float]], workflow_names: list[str]
) -> list[str]:
    """每个非基线工作流相对首个工作流（基线）的质量/token/耗时相对差。"""
    if not workflow_names or workflow_names[0] not in summary:
        return []
    base = workflow_names[0]
    bs, bt, bw = summary[base]
    lines: list[str] = []
    for wf in workflow_names[1:]:
        if wf not in summary:
            continue
        s, t, w = summary[wf]
        quality_delta = _pct(s, bs)
        lines.append(
            f"对照：{wf} 相对 {base} → 质量 {quality_delta}，"
            f"token {_pct(t, bt)}，耗时 {_pct(w, bw)}"
        )
    return lines


def format_comparison(rows: list[EvalRow], workflow_names: list[str]) -> str:
    """渲染逐用例明细 + 工作流汇总；两个以上工作流时给出相对基线的质量/成本/耗时差。"""
    lines: list[str] = ["=== 逐用例明细 ==="]
    header = (
        f"{'用例':<22}{'流程':<10}{'轮次':>5}{'运行':>10}{'评分':>10}"
        f"{'覆盖':>5}{'可靠':>5}{'深度':>5}{'可读':>5}{'均分':>7}{'token':>9}{'耗时s':>8}"
    )
    lines.append(header)
    for r in rows:
        s = r.score
        case_name = f"{r.case_id}#{r.repeat_index + 1}"
        score_fields = (
            (s.coverage, str(s.groundedness or "n/a"), s.depth, s.coherence, s.average)
            if s is not None
            else ("n/a", "n/a", "n/a", "n/a", "n/a")
        )
        lines.append(
            f"{case_name:<22}{r.workflow:<10}{r.repeat_index + 1:>5}"
            f"{r.run_status:>10}{r.judge_status:>10}"
            f"{score_fields[0]:>5}{score_fields[1]:>5}{score_fields[2]:>5}"
            f"{score_fields[3]:>5}{score_fields[4]:>7}"
            f"{str(r.tokens if r.tokens is not None else 'n/a'):>9}{r.wall_seconds:>8.1f}"
            + (f"  {r.failure_stage}:{r.error_type}" if r.error_type else "")
            + (f"  cleanup:{r.cleanup_error_type}" if r.cleanup_error_type else "")
        )

    lines += [
        "",
        "=== 工作流汇总（均分 / 均 token / 均耗时）===",
        f"{'流程':<10}{'均分':>8}{'均token':>10}{'均耗时s':>9}",
    ]
    summary = _summarize(rows, workflow_names)
    for wf, (avg_score, avg_tokens, avg_wall) in summary.items():
        score_text = str(avg_score) if avg_score is not None else "n/a"
        token_text = str(avg_tokens) if avg_tokens is not None else "n/a"
        lines.append(f"{wf:<10}{score_text:>8}{token_text:>10}{avg_wall:>9}")

    deltas = _delta_lines(summary, workflow_names)
    if deltas:
        lines += [""] + deltas
    return "\n".join(lines)


def format_markdown(
    rows: list[EvalRow],
    workflow_names: list[str],
    *,
    cases: list[EvalCase] | None = None,
    budget: int | None = None,
    run_date: str | None = None,
) -> str:
    """渲染 markdown 结果文档：元信息 + 明细表 + 汇总表 + 对照结论行。"""
    md: list[str] = [
        f"# 编排对照实验结果（{run_date or date.today().isoformat()}）",
        "",
        f"- 工作流：{', '.join(workflow_names)}",
    ]
    if cases:
        counts = Counter(c.category or "未分类" for c in cases)
        detail = "，".join(f"{cat} {n}" for cat, n in counts.items())
        md.append(f"- 用例：{len(cases)} 条（{detail}）")
    md += [
        "",
        "## 逐用例明细",
        "",
        (
            "| 用例 | 流程 | Run ID | 覆盖 | 可靠 | 深度 | 可读 | 均分 | 验证率 | "
            "支持率 | 准入率 | 引用快照覆盖 | token | 耗时(s) | 重复索引 | 运行状态 | 评分状态 | "
            "失败阶段 | 错误类型 | 清理错误 | token 来源 | 来源快照 SHA256 |"
        ),
        (
            "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | "
            "---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- | --- | ---: | --- |"
        ),
    ]
    for r in rows:
        s = r.score
        metrics = r.metrics
        score_fields = (
            (s.coverage, s.groundedness or "n/a", s.depth, s.coherence, s.average)
            if s is not None
            else ("n/a", "n/a", "n/a", "n/a", "n/a")
        )
        verified_rate = f"{metrics.verified_finding_rate:.1%}" if metrics else "n/a"
        supported_rate = f"{metrics.supported_finding_rate:.1%}" if metrics else "n/a"
        eligible_rate = f"{metrics.eligible_finding_rate:.1%}" if metrics else "n/a"
        snapshot_coverage = f"{metrics.cited_source_snapshot_coverage:.1%}" if metrics else "n/a"
        token_source = (
            "estimated"
            if r.tokens_estimated is True
            else "reconciled_or_reported"
            if r.tokens_estimated is False
            else "unknown"
        )
        md.append(
            f"| {r.case_id} | {r.workflow} | {r.run_id or '-'} | {score_fields[0]} "
            f"| {score_fields[1]} | {score_fields[2]} | {score_fields[3]} | {score_fields[4]} "
            f"| {verified_rate} | {supported_rate} | {eligible_rate} | {snapshot_coverage} "
            f"| {r.tokens if r.tokens is not None else 'n/a'} "
            f"| {r.wall_seconds:.1f} | {r.repeat_index} | {r.run_status} | {r.judge_status} "
            f"| {r.failure_stage or '-'} | {r.error_type or '-'} | {r.cleanup_error_type or '-'} "
            f"| {token_source} "
            f"| {r.source_snapshot_sha256 or '-'} |"
        )

    summary = _summarize(rows, workflow_names)
    md += [
        "",
        "## 工作流汇总",
        "",
        "| 流程 | 均分 | 均 token | 均耗时(s) |",
        "| --- | ---: | ---: | ---: |",
    ]
    for wf, (avg_score, avg_tokens, avg_wall) in summary.items():
        md.append(
            f"| {wf} | {avg_score if avg_score is not None else 'n/a'} "
            f"| {avg_tokens if avg_tokens is not None else 'n/a'} | {avg_wall} |"
        )

    deterministic = _quality_summary(rows, workflow_names)
    if deterministic:
        md += [
            "",
            "## 确定性质量指标",
            "",
            (
                "| 流程 | 逐字验证率 | 语义支持率 | 报告准入率 | 引用快照覆盖率 | "
                "平均发布方 | 平均拦截来源 | 平均冲突 |"
            ),
            "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ]
        for workflow, values in deterministic.items():
            md.append(
                f"| {workflow} | {values['verified_finding_rate']:.1%} "
                f"| {values['supported_finding_rate']:.1%} "
                f"| {values['eligible_finding_rate']:.1%} "
                f"| {values['cited_source_snapshot_coverage']:.1%} "
                f"| {values['independent_publishers']:.2f} "
                f"| {values['blocked_sources']:.2f} | {values['conflicted']:.2f} |"
            )

    md += ["", "## 对照结论", ""]
    deltas = _delta_lines(summary, workflow_names)
    if deltas:
        md += [f"- {line}" for line in deltas]
    else:
        md.append("- （不足两个工作流，无对照结论）")
    md.append("")
    return "\n".join(md)


def write_results(path: Path | str, content: str) -> Path:
    """把结果写入 markdown 文件；父目录不存在则创建。返回实际路径。"""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    return target


def benchmark_payload(
    rows: list[EvalRow],
    workflow_names: list[str],
    *,
    cases: list[EvalCase] | None = None,
    budget: int | None = None,
    run_date: str | None = None,
    repetitions: int | None = None,
) -> dict[str, Any]:
    generated_at = run_date or datetime.now(UTC).isoformat()
    dataset_records = (
        [
            {
                "id": case.id,
                "query": case.query,
                "notes": case.notes,
                "category": case.category,
            }
            for case in cases
        ]
        if cases
        else []
    )
    dataset_encoded = json.dumps(
        dataset_records, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    )
    payload: dict[str, Any] = {
        "schema_version": 1,
        "judge_protocol": "source-snapshots-v2",
        "review_status": "unreviewed",
        "generated_at": generated_at,
        "workflows": workflow_names,
        "repetitions": repetitions or (max((row.repeat_index for row in rows), default=0) + 1),
        "budget": None,
        "dataset": [record["id"] for record in dataset_records],
        "dataset_sha256": hashlib.sha256(dataset_encoded.encode("utf-8")).hexdigest(),
        "rows": [
            {
                "case_id": row.case_id,
                "workflow": row.workflow,
                "repeat_index": row.repeat_index,
                "run_status": row.run_status,
                "judge_status": row.judge_status,
                "failure_stage": row.failure_stage,
                "error_type": row.error_type,
                "cleanup_error_type": row.cleanup_error_type,
                "metrics_error_type": row.metrics_error_type,
                "run_id": row.run_id,
                "score": row.score.model_dump(mode="json") if row.score else None,
                "score_average": row.score.average if row.score else None,
                "tokens": row.tokens,
                "tokens_estimated": row.tokens_estimated,
                "wall_seconds": round(row.wall_seconds, 3),
                "budget": row.budget,
                "manifest": row.manifest.model_dump(mode="json") if row.manifest else None,
                "metrics": row.metrics.model_dump(mode="json") if row.metrics else None,
                "source_snapshot_sha256": row.source_snapshot_sha256,
                "research_model_calls": row.research_model_calls,
                "judge_model_calls": row.judge_model_calls,
                "report_markdown": row.report_markdown,
                "source_snapshots": [
                    source.model_dump(mode="json") for source in row.source_snapshots
                ],
            }
            for row in rows
        ],
        "judge_summary": {
            workflow: {
                "average_score": values[0],
                "average_tokens": values[1],
                "average_wall_seconds": values[2],
            }
            for workflow, values in _summarize(rows, workflow_names).items()
        },
        "deterministic_summary": _quality_summary(rows, workflow_names),
    }
    encoded_rows = json.dumps(payload["rows"], ensure_ascii=False, sort_keys=True)
    payload["rows_sha256"] = hashlib.sha256(encoded_rows.encode("utf-8")).hexdigest()
    return payload


def write_json_results(path: Path | str, payload: dict[str, Any]) -> Path:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True),
        encoding="utf-8",
    )
    return target


def _has_failed_cells(rows: list[EvalRow]) -> bool:
    return any(
        row.run_status != "complete"
        or row.judge_status != "complete"
        or row.score is None
        or bool(row.cleanup_error_type)
        or bool(row.metrics_error_type)
        for row in rows
    )


def _resolve_output_path(raw: str) -> Path:
    if raw == _AUTO_OUTPUT:
        return Path(__file__).resolve().parent / "results" / f"{date.today().isoformat()}.md"
    return Path(raw)


async def _open_benchmark_repository(settings: Settings) -> tuple[SqlRepository, AsyncEngine]:
    engine = make_engine(settings.database_url)
    if settings.database_url.startswith("sqlite"):
        await prepare_sqlite_schema(engine, settings.database_url)
    return SqlRepository(make_sessionmaker(engine)), engine


async def _amain() -> None:
    parser = argparse.ArgumentParser(description="批量评估 + 工作流对照")
    parser.add_argument(
        "--workflows", default="deep,auto", help="逗号分隔的工作流名（默认 deep,auto）"
    )
    parser.add_argument(
        "--budget",
        type=int,
        default=None,
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--output",
        nargs="?",
        const=_AUTO_OUTPUT,
        default=None,
        metavar="PATH",
        help="把结果写入 markdown 文件；不带值时默认 eval/results/<date>.md",
    )
    parser.add_argument(
        "--persist-runs",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="把每个 benchmark cell 持久化并关联 run_id（默认开启）",
    )
    parser.add_argument(
        "--repetitions",
        type=int,
        default=1,
        help="每个工作流与用例的独立重复样本数（默认 1）",
    )
    parser.add_argument("--baseline", type=Path, help="与历史 benchmark JSON 比较并执行回归门禁")
    parser.add_argument("--min-citation-coverage", type=float, default=0.95, metavar="RATE")
    parser.add_argument("--max-unsupported-rate", type=float, default=0.05, metavar="RATE")
    parser.add_argument("--max-conflict-rate", type=float, default=0.10, metavar="RATE")
    parser.add_argument("--max-score-drop", type=float, default=0.25, metavar="POINTS")
    parser.add_argument("--max-token-increase", type=float, default=0.25, metavar="RATE")
    parser.add_argument(
        "--require-same-source-snapshots",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="回归比较时要求每个配对用例的来源快照哈希完全一致",
    )
    args = parser.parse_args()
    workflow_names = [w.strip() for w in args.workflows.split(",") if w.strip()]
    if args.repetitions < 1:
        parser.error("--repetitions 必须 >= 1")
    if args.budget is not None:
        parser.error("任务累计 token 预算已移除，请省略 --budget")
    rate_values = (
        args.min_citation_coverage,
        args.max_unsupported_rate,
        args.max_conflict_rate,
        args.max_token_increase,
    )
    if any(value < 0 or value > 1 for value in rate_values):
        parser.error("质量门禁 RATE 参数必须在 0~1 之间")
    if args.max_score_drop < 0:
        parser.error("--max-score-drop 必须 >= 0")

    settings = Settings()
    settings.validate()
    judge = Judge(settings)
    repository: SqlRepository | None = None
    engine: AsyncEngine | None = None
    try:
        if args.persist_runs:
            repository, engine = await _open_benchmark_repository(settings)
        print(
            f"▶ 对照工作流：{', '.join(workflow_names)}（{len(CASES)} 用例，"
            f"每例 {args.repetitions} 次）…"
        )
        rows = await run_comparison(
            settings,
            judge,
            CASES,
            workflow_names,
            progress_detail=lambda case, wf, repeat, total: print(
                f"  · [{wf}] {case.id}（第 {repeat}/{total} 次）"
            ),
            repetitions=args.repetitions,
            budget=args.budget,
            repository=repository,
        )
        print("\n" + format_comparison(rows, workflow_names))
        payload = benchmark_payload(
            rows,
            workflow_names,
            cases=CASES,
            budget=args.budget,
            repetitions=args.repetitions,
        )
        if args.output is not None:
            markdown = format_markdown(rows, workflow_names, cases=CASES, budget=args.budget)
            target = write_results(_resolve_output_path(args.output), markdown)
            json_target = write_json_results(target.with_suffix(".json"), payload)
            print(f"\n✔ 结果已写入 {target} 与 {json_target}")
        if args.baseline is not None:
            policy = RegressionPolicy(
                min_citation_snapshot_coverage=args.min_citation_coverage,
                max_unsupported_claim_rate=args.max_unsupported_rate,
                max_conflict_rate=args.max_conflict_rate,
                max_judge_score_drop=args.max_score_drop,
                max_token_increase_rate=args.max_token_increase,
                require_same_source_snapshots=args.require_same_source_snapshots,
            )
            regression = evaluate_regression(payload, load_benchmark(args.baseline), policy=policy)
            print("\n" + format_regression(regression))
            if not regression.passed:
                raise SystemExit(2)
        elif _has_failed_cells(rows):
            raise SystemExit(3)
    finally:
        await judge.aclose()
        if engine is not None:
            await engine.dispose()


if __name__ == "__main__":
    asyncio.run(_amain())
