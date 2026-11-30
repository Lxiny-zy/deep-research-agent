"""Phase D 评估对照的离线测试：用假 LLM/检索 + 假评审跑通 run_comparison / format_comparison。

只验证对照「机制」（行数、token/耗时/预算列、汇总与 markdown 渲染），不依赖网络，
也不断言真实质量分数。真实数字由用户以真实 LLM judge 自行跑出。
"""

from __future__ import annotations

import asyncio
from dataclasses import replace
from types import SimpleNamespace

import pytest

from deep_research.config import Settings
from deep_research.orchestrator import DeepResearchAgent
from deep_research.persistence.memory_repository import InMemoryRepository
from eval.dataset import CASES, CATEGORY_FACT, CATEGORY_FRESH, CATEGORY_MULTI
from eval.judge import EvalScore
from eval.run_eval import (
    EvalRow,
    benchmark_payload,
    format_comparison,
    format_markdown,
    run_comparison,
    write_results,
)
from tests.fakes import FakeLLM, FakeSearch


class FakeJudge:
    async def score(self, query: str, markdown: str, notes: str = "", *, sources=()) -> EvalScore:
        return EvalScore(coverage=4, groundedness=4, depth=3, coherence=5, justification="ok")


def _factory(settings: Settings, workflow: str) -> DeepResearchAgent:
    return DeepResearchAgent(settings, llm=FakeLLM(), search_tool=FakeSearch(), workflow=workflow)


class _StubAgent:
    """最小 agent 桩：只提供 run/tracer/aclose，用于验证耗时与预算透传机制。"""

    def __init__(self, delay: float = 0.0, tokens: int = 1234) -> None:
        self._delay = delay
        self.tracer = SimpleNamespace(total_tokens=tokens)

    async def run(self, query: str):  # noqa: ANN201 - 鸭子类型报告对象
        if self._delay:
            await asyncio.sleep(self._delay)
        return SimpleNamespace(markdown="# 报告")

    async def aclose(self) -> None:
        pass


@pytest.mark.asyncio
async def test_run_comparison_collects_rows_per_workflow(settings) -> None:
    rows = await run_comparison(
        settings, FakeJudge(), CASES[:1], ["deep", "quick"], agent_factory=_factory
    )
    assert len(rows) == 2  # 1 用例 × 2 工作流
    assert {r.workflow for r in rows} == {"deep", "quick"}
    assert all(r.tokens >= 0 for r in rows)  # token 列已填充（假实现为 0）
    assert all(r.wall_seconds >= 0.0 for r in rows)  # 墙钟列已填充
    assert all(r.budget is None for r in rows)  # 未指定预算时保持 None


@pytest.mark.asyncio
async def test_run_comparison_records_wall_clock(settings) -> None:
    delay = 0.03

    def factory(_settings: Settings, _workflow: str):
        return _StubAgent(delay=delay)

    rows = await run_comparison(settings, FakeJudge(), CASES[:1], ["deep"], agent_factory=factory)
    # 墙钟应至少覆盖 agent.run 内的 sleep（留计时器精度余量）
    assert rows[0].wall_seconds >= delay * 0.5


@pytest.mark.asyncio
async def test_run_comparison_keeps_failed_cell_and_continues_other_cells(settings) -> None:
    def factory(_settings: Settings, workflow: str):
        if workflow == "broken":
            raise RuntimeError("private prompt must not be serialized")
        return _StubAgent(tokens=20)

    rows = await run_comparison(
        settings, FakeJudge(), CASES[:1], ["broken", "deep"], agent_factory=factory
    )

    assert len(rows) == 2
    failed = rows[0]
    assert failed.run_status == "failed"
    assert failed.failure_stage == "setup"
    assert failed.error_type == "RuntimeError"
    assert failed.judge_status == "not_run"
    assert rows[1].run_status == "complete" and rows[1].score is not None

    payload = benchmark_payload(rows, ["broken", "deep"], cases=CASES[:1])
    serialized = str(payload["rows"][0])
    assert "private prompt" not in serialized
    assert payload["rows"][0]["error_type"] == "RuntimeError"


@pytest.mark.asyncio
async def test_research_failure_keeps_partial_call_trace_and_continues(settings) -> None:
    from deep_research.model_calls import ModelCall

    class FailsAfterCall(_StubAgent):
        def __init__(self) -> None:
            super().__init__(tokens=11)
            self.tracer.tokens_estimated = True

        async def run(self, query: str):
            call = ModelCall(
                None,
                "fixture-model",
                request={
                    "model": "fixture-model",
                    "messages": [{"role": "user", "content": "private"}],
                },
            )
            call.finish(error=TimeoutError("private transport details"), usage={"total_tokens": 11})
            raise TimeoutError("private transport details")

    agents = iter([FailsAfterCall(), _StubAgent(tokens=15)])
    rows = await run_comparison(
        settings,
        FakeJudge(),
        CASES[:1],
        ["deep"],
        agent_factory=lambda _settings, _workflow: next(agents),
        repetitions=2,
    )

    failed = rows[0]
    assert failed.run_status == "failed"
    assert failed.judge_status == "not_run"
    assert failed.error_type == "TimeoutError"
    assert failed.tokens == 11 and failed.tokens_estimated is True
    assert failed.research_model_calls[0]["status"] == "failed"
    payload = benchmark_payload(rows, ["deep"], cases=CASES[:1], repetitions=2)
    assert "private transport details" not in str(payload["rows"][0])
    assert rows[1].score is not None


@pytest.mark.asyncio
async def test_judge_failure_preserves_research_output_and_attempt_metadata(settings) -> None:
    class BrokenJudge:
        async def score(self, *args, **kwargs):
            raise RuntimeError("judge failure must not erase the report")

    rows = await run_comparison(
        settings,
        BrokenJudge(),
        CASES[:1],
        ["deep"],
        agent_factory=lambda _settings, _workflow: _StubAgent(tokens=55),
    )
    row = rows[0]

    assert row.run_status == "complete"
    assert row.judge_status == "failed"
    assert row.failure_stage == "judge"
    assert row.error_type == "RuntimeError"
    assert row.score is None
    assert row.report_markdown == "# 报告"
    assert row.tokens == 55
    assert "judge failure" not in str(benchmark_payload(rows, ["deep"]))
    assert "n/a" in format_markdown(rows, ["deep"])


@pytest.mark.asyncio
async def test_repetitions_receive_stable_independent_indexes(settings) -> None:
    rows = await run_comparison(
        settings,
        FakeJudge(),
        CASES[:1],
        ["deep"],
        agent_factory=lambda _settings, _workflow: _StubAgent(),
        repetitions=3,
    )

    assert [row.repeat_index for row in rows] == [0, 1, 2]
    payload = benchmark_payload(rows, ["deep"], cases=CASES[:1], repetitions=3)
    assert payload["repetitions"] == 3
    assert [row["repeat_index"] for row in payload["rows"]] == [0, 1, 2]


@pytest.mark.asyncio
async def test_invalid_repetition_count_is_rejected(settings) -> None:
    with pytest.raises(ValueError, match="at least 1"):
        await run_comparison(settings, FakeJudge(), CASES[:1], ["deep"], repetitions=0)


@pytest.mark.asyncio
async def test_cleanup_failure_is_recorded_without_losing_later_cells(settings) -> None:
    class CloseFails(_StubAgent):
        async def aclose(self) -> None:
            raise RuntimeError("private cleanup detail")

    agents = iter([CloseFails(tokens=12), _StubAgent(tokens=15)])
    rows = await run_comparison(
        settings,
        FakeJudge(),
        CASES[:1],
        ["deep"],
        agent_factory=lambda _settings, _workflow: next(agents),
        repetitions=2,
    )

    assert rows[0].cleanup_error_type == "RuntimeError"
    assert rows[0].score is not None
    assert rows[1].cleanup_error_type == ""
    assert rows[1].score is not None


def test_incomplete_rows_are_visible_to_cli_gate() -> None:
    from eval.run_eval import _has_failed_cells

    good = EvalRow("c1", "deep", EvalScore(coverage=4, depth=4, coherence=4), 10)
    assert not _has_failed_cells([good])
    assert _has_failed_cells([good, EvalRow("c2", "deep", None, None, run_status="failed")])


@pytest.mark.asyncio
async def test_safe_provider_call_trace_is_captured_without_prompt_text(settings) -> None:
    from deep_research.model_calls import ModelCall

    class TracedAgent(_StubAgent):
        async def run(self, query: str):
            self.tracer.tokens_estimated = True
            call = ModelCall(
                None,
                "fixture-model",
                request={
                    "model": "fixture-model",
                    "messages": [{"role": "user", "content": "sensitive prompt body"}],
                    "temperature": 0,
                },
            )
            call.finish(usage={"input_tokens": 17, "output_tokens": 4, "total_tokens": 21})
            return SimpleNamespace(markdown="# safe")

    rows = await run_comparison(
        settings,
        FakeJudge(),
        CASES[:1],
        ["deep"],
        agent_factory=lambda _settings, _workflow: TracedAgent(tokens=21),
    )
    row = rows[0]

    assert len(row.research_model_calls) == 1
    call = row.research_model_calls[0]
    assert call["usage"]["input_tokens"] == 17
    assert len(call["input_fingerprint"]) == 64
    assert row.tokens_estimated is True
    assert "sensitive prompt body" not in str(benchmark_payload(rows, ["deep"]))


@pytest.mark.asyncio
async def test_run_comparison_ignores_legacy_budget(settings) -> None:
    seen: list[Settings] = []

    def factory(run_settings: Settings, _workflow: str):
        seen.append(run_settings)
        return _StubAgent()

    rows = await run_comparison(
        settings, FakeJudge(), CASES[:2], ["deep"], agent_factory=factory, budget=5000
    )
    # 兼容旧参数但不收紧实际执行，也不记录误导性的预算声明。
    assert all(s.max_tokens is None for s in seen)
    assert all(r.budget is None for r in rows)
    # 原 settings 不被就地修改（replace 生成副本）
    assert settings.max_tokens != 5000 or seen[0] is not settings


@pytest.mark.asyncio
async def test_run_comparison_without_budget_keeps_settings(settings) -> None:
    seen: list[Settings] = []

    def factory(run_settings: Settings, _workflow: str):
        seen.append(run_settings)
        return _StubAgent()

    await run_comparison(settings, FakeJudge(), CASES[:1], ["deep"], agent_factory=factory)
    assert seen[0] is settings  # 不指定预算时直接沿用原 settings


@pytest.mark.asyncio
async def test_run_comparison_persists_traceable_run(settings) -> None:
    repo = InMemoryRepository()

    def persistent_factory(run_settings, workflow, repository, run_id, execution):
        return DeepResearchAgent(
            run_settings,
            llm=FakeLLM(),
            search_tool=FakeSearch(),
            repo=repository,
            run_id=run_id,
            workflow=workflow,
            initial_execution=execution,
        )

    rows = await run_comparison(
        settings,
        FakeJudge(),
        CASES[:1],
        ["deep"],
        repository=repo,
        persistent_agent_factory=persistent_factory,
    )

    row = rows[0]
    detail = await repo.get_run(row.run_id)
    assert detail is not None
    assert detail.status == "done"
    assert row.manifest is not None
    assert row.manifest.workflow_name == "deep"
    assert row.metrics is not None
    assert row.metrics.source_snapshots >= 1


def test_format_comparison_renders_summary_and_delta() -> None:
    score = EvalScore(coverage=4, groundedness=4, depth=4, coherence=4)
    rows = [
        EvalRow("c1", "deep", score, 12000, wall_seconds=20.0),
        EvalRow("c1", "auto", score, 8000, wall_seconds=10.0),
    ]
    table = format_comparison(rows, ["deep", "auto"])
    assert "工作流汇总" in table
    assert "deep" in table and "auto" in table
    assert "耗时" in table  # 明细与汇总带耗时列
    assert "对照：auto 相对 deep" in table
    assert "token -33%" in table  # (8000-12000)/12000 = -33%
    assert "耗时 -50%" in table  # (10-20)/20 = -50%


def test_format_markdown_renders_tables_and_conclusion() -> None:
    score = EvalScore(coverage=4, groundedness=4, depth=4, coherence=4)
    rows = [
        EvalRow("c1", "deep", score, 12000, wall_seconds=20.0, budget=30000),
        EvalRow("c1", "quick", score, 6000, wall_seconds=5.0, budget=30000),
    ]
    md = format_markdown(rows, ["deep", "quick"], cases=CASES, budget=30000, run_date="2026-07-26")
    assert "# 编排对照实验结果（2026-07-26）" in md
    assert "预算" not in md
    assert f"用例：{len(CASES)} 条" in md
    assert "| c1 | deep | - | 4 | 4 | 4 | 4 | 4.0 | n/a | n/a | n/a | n/a | 12000" in md
    assert "## 工作流汇总" in md
    assert "## 对照结论" in md
    assert "quick 相对 deep" in md and "耗时 -75%" in md


def test_format_markdown_single_workflow_has_no_delta() -> None:
    score = EvalScore(coverage=3, groundedness=3, depth=3, coherence=3)
    rows = [EvalRow("c1", "deep", score, 1000, wall_seconds=1.0)]
    md = format_markdown(rows, ["deep"], run_date="2026-07-26")
    assert "无对照结论" in md
    assert "预算" not in md
    table = [
        line for line in md.splitlines() if line.startswith("| 用例 |") or line.startswith("| c1 |")
    ]
    assert len(table) == 2
    assert len(table[0].split("|")) == len(table[1].split("|"))


def test_write_results_creates_missing_directories(tmp_path) -> None:
    target = tmp_path / "results" / "nested" / "2026-07-26.md"
    written = write_results(target, "# 结果\n")
    assert written == target
    assert target.read_text(encoding="utf-8") == "# 结果\n"


def test_benchmark_payload_is_machine_readable_and_hashed() -> None:
    score = EvalScore(coverage=4, groundedness=4, depth=3, coherence=5)
    row = EvalRow("c1", "deep", score, 100, run_id="run-1")
    payload = benchmark_payload(
        [row], ["deep"], cases=CASES[:1], budget=5000, run_date="2026-07-28"
    )

    assert payload["schema_version"] == 1
    assert payload["rows"][0]["run_id"] == "run-1"
    assert payload["dataset"] == [CASES[0].id]
    assert len(payload["dataset_sha256"]) == 64
    assert len(payload["rows_sha256"]) == 64


def test_dataset_covers_three_categories_with_enough_cases() -> None:
    assert len(CASES) >= 10
    assert len({c.id for c in CASES}) == len(CASES)  # id 唯一
    categories = {c.category for c in CASES}
    assert {CATEGORY_FACT, CATEGORY_MULTI, CATEGORY_FRESH} <= categories
    assert all(c.query and c.notes for c in CASES)  # 每条都有判分要点


@pytest.mark.asyncio
async def test_judge_aclose_closes_underlying_llm(settings) -> None:
    from eval.judge import Judge

    # OpenAI >=2.54 rejects an empty key during client construction even though
    # this test never sends a request; use an explicit non-secret test value.
    judge = Judge(replace(settings, llm_api_key="test-key"))
    real_llm = judge.llm

    closed = False

    class _ClosableLLM:
        async def aclose(self) -> None:
            nonlocal closed
            closed = True

    judge.llm = _ClosableLLM()  # type: ignore[assignment]
    await judge.aclose()  # aclose 必须转发到底层 LLM，否则连接池泄漏
    assert closed is True

    await real_llm.aclose()  # 清理测试中真实构造的客户端
