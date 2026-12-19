"""修订调度：轮数按进展自适应、名额繁忙不结束修订、个别子问题抽取失败不株连交付。"""

from __future__ import annotations

import pytest

from deep_research.artifacts import ArtifactStore
from deep_research.models import ExtractionAudit, ResearchResult
from deep_research.provider_limits import ProviderBusyError, current_coordinator
from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
from deep_research.workbench.gates import (
    blocking_processing_failures,
    source_processing_gate,
)
from deep_research.workbench.issue_tiers import hard_issues, split_blocked
from deep_research.workbench.quality import QualityPolicy, revision_floor, writer_policy
from deep_research.workbench.revision import Assessment, write_with_revisions
from deep_research.workbench.templates import get_template
from deep_research.workbench.writing_progress import WritingProgress
from tests.fakes import verified_finding


def scripted(counts: list[int], *, unverified: int = 0):
    """第 n 版草稿有 counts[n] 个问题；返回 write、assess 与写作调用记录。"""
    calls: list[str | None] = []

    async def write(revision):
        calls.append(revision)
        return f"draft {len(calls) - 1}"

    def assess(body):
        index = int(body.split()[-1])
        hard = [f"draft {index} issue {n}" for n in range(counts[index])]
        return Assessment(hard=hard, unverified=hard[:unverified])

    return write, assess, calls


async def test_progress_keeps_revising_until_the_drop_flattens():
    write, assess, calls = scripted([29, 16, 10, 9, 1])
    body, log = await write_with_revisions(write, assess, max_revisions=4, min_revisions=1)
    # 29→16、16→10 都下降了三分之一以上；10→9 没有，停在第 3 轮，不再做第 4 轮。
    assert len(calls) == 4 and log.stop_reason == "diminishing_returns"
    assert body == "draft 3" and log.revisions_used == 3
    assert [row["hard"] for row in log.history] == [29, 16, 10, 9]


async def test_small_first_round_gain_stops_after_the_guaranteed_round():
    write, assess, calls = scripted([20, 17, 1])
    body, log = await write_with_revisions(write, assess, max_revisions=4, min_revisions=1)
    assert len(calls) == 2 and log.stop_reason == "diminishing_returns" and body == "draft 1"


async def test_fixed_rounds_without_a_floor_keep_the_old_behaviour():
    write, assess, calls = scripted([20, 17, 16])
    _, log = await write_with_revisions(write, assess, max_revisions=2)
    assert len(calls) == 3 and log.stop_reason == "revision_limit"


async def test_floor_rounds_are_always_used_before_progress_is_judged():
    write, assess, calls = scripted([20, 19, 18, 1])
    _, log = await write_with_revisions(write, assess, max_revisions=4, min_revisions=2)
    assert len(calls) == 3 and log.stop_reason == "diminishing_returns"


async def test_unfinished_verification_does_not_count_as_remaining_problems():
    # 30 个问题里 18 个是核验没跑完：内容问题 12 → 7，下降超过三分之一，继续修订。
    write, assess, calls = scripted([30, 25, 25], unverified=18)
    _, log = await write_with_revisions(write, assess, max_revisions=2, min_revisions=1)
    assert len(calls) == 3 and log.stop_reason == "revision_limit"


async def test_progress_rule_survives_recovery_with_saved_drafts(tmp_path):
    write, assess, calls = scripted([29, 16, 10, 9])
    interrupted = {"done": False}

    def flaky(body):
        if body == "draft 2" and not interrupted["done"]:
            interrupted["done"] = True
            raise RuntimeError("controlled interruption")
        return assess(body)

    def progress():
        saved = WritingProgress(ArtifactStore(tmp_path), {"task": "progressive"})
        saved.min_revisions = 1
        return saved

    with pytest.raises(RuntimeError):
        await write_with_revisions(write, flaky, max_revisions=4, progress=progress())
    assert len(calls) == 3
    body, log = await write_with_revisions(write, flaky, max_revisions=4, progress=progress())
    # 第 2 版不重写，只补做核验；进展按恢复出的上一版问题数判断。
    assert len(calls) == 4 and log.stop_reason == "diminishing_returns" and body == "draft 3"
    again, repeated = await write_with_revisions(write, flaky, max_revisions=4, progress=progress())
    assert len(calls) == 4 and again == body and repeated.stop_reason == "diminishing_returns"


def contract_scratch(template: str, quality: dict, tier: str = "light"):
    contract = build_contract(get_template(template), "主题", tier=tier, quality=quality)
    return contract.quality, {CONTRACT_SCRATCH_KEY: contract.model_dump(mode="json")}


def test_light_tasks_get_the_configured_cap_with_a_one_round_floor():
    quality, scratch = contract_scratch("litReview", {"max_revisions": 2})
    assert writer_policy(quality, scratch).max_revisions == 2
    assert revision_floor(quality, scratch) == 1
    # 关闭按进展继续修订：回到轻量任务固定修订一次。
    off = {**quality, "progressive_revisions": False}
    assert writer_policy(off, scratch).max_revisions == 1 and revision_floor(off, scratch) is None
    # 旧任务冻结的策略里没有这一项：轮数口径与草稿身份不变。
    legacy = {key: value for key, value in quality.items() if key != "progressive_revisions"}
    assert writer_policy(legacy, scratch).max_revisions == 1
    assert revision_floor(legacy, scratch) is None


def test_full_tasks_keep_two_guaranteed_rounds():
    quality, scratch = contract_scratch("peerReview", {"max_revisions": 4})
    assert writer_policy(quality, scratch).max_revisions == 4
    assert revision_floor(quality, scratch) == 2
    quality, scratch = contract_scratch("litReview", {"max_revisions": 4}, tier="standard")
    assert revision_floor(quality, scratch) == 2


async def test_writer_progress_carries_the_floor_without_changing_old_identities(
    settings, tmp_path
):
    from deep_research.agents.base import Blackboard, RunContext
    from deep_research.checkpoints import RUN_SETTINGS_KEY
    from deep_research.observability import Tracer
    from deep_research.workbench.writing_progress import for_writer
    from tests.fakes import FakeLLM, FakeSearch

    quality, scratch = contract_scratch("litReview", {"max_revisions": 2})
    legacy = {key: value for key, value in quality.items() if key != "progressive_revisions"}
    ctx = RunContext(
        llm=FakeLLM(),
        search_tool=FakeSearch(),
        tracer=Tracer(),
        settings=settings,
        artifact_store=ArtifactStore(tmp_path),
        run_id="run",
    )
    new = for_writer(
        Blackboard(query="q", scratch={**scratch, RUN_SETTINGS_KEY: {"quality": quality}}),
        ctx,
        "survey_writer",
        "system",
    )
    old_scratch = {
        CONTRACT_SCRATCH_KEY: {**scratch[CONTRACT_SCRATCH_KEY], "quality": legacy},
        RUN_SETTINGS_KEY: {"quality": legacy},
    }
    settings.quality = dict(legacy)
    old = for_writer(Blackboard(query="q", scratch=old_scratch), ctx, "survey_writer", "system")
    assert new is not None and old is not None
    assert new.min_revisions == 1 and old.min_revisions is None
    # 设置规整会补上新增项的默认值；旧任务的草稿身份里不出现它，恢复时仍能找到已付费的草稿。
    settings.quality = {**legacy, "progressive_revisions": True}
    assert QualityPolicy.model_validate(settings.quality).progressive_revisions
    again = for_writer(Blackboard(query="q", scratch=old_scratch), ctx, "survey_writer", "system")
    assert again is not None and again.path(1) == old.path(1)


async def test_provider_backpressure_yields_instead_of_ending_revisions(tmp_path):
    calls: list[str | None] = []
    busy = {"left": 1}

    async def write(revision):
        if revision is not None and busy["left"]:
            busy["left"] -= 1
            raise ProviderBusyError(30)
        calls.append(revision)
        return f"draft {len(calls) - 1}"

    def assess(body):
        return Assessment() if body == "draft 1" else Assessment(hard=["unsupported"])

    def progress():
        return WritingProgress(ArtifactStore(tmp_path), {"task": "busy"})

    token = current_coordinator.set(object())  # type: ignore[arg-type]
    try:
        with pytest.raises(ProviderBusyError):
            await write_with_revisions(write, assess, max_revisions=2, progress=progress())
        body, log = await write_with_revisions(write, assess, max_revisions=2, progress=progress())
    finally:
        current_coordinator.reset(token)
    # 首稿不重写；恢复后在同一轮继续修订并通过。
    assert len(calls) == 2 and body == "draft 1" and log.stop_reason == "passed"


async def test_without_managed_slots_backpressure_keeps_the_best_draft():
    async def write(revision):
        if revision is not None:
            raise ProviderBusyError(30)
        return "draft"

    body, log = await write_with_revisions(
        write, lambda _: Assessment(hard=["unsupported"]), max_revisions=2
    )
    assert body == "draft" and log.stop_reason == "revision_failed"


def result(question: str, *, failed: bool = False, findings: bool = True) -> ResearchResult:
    return ResearchResult(
        sub_question=question,
        findings=[verified_finding(statement=f"{question}的发现")] if findings else [],
        extraction_audit=ExtractionAudit(
            question=question,
            issues=["extraction_call_failed:LengthFinishReasonError"] if failed else [],
        ),
    )


def test_a_minority_of_failed_subquestions_is_flagged_not_blocking():
    results = [result("甲", failed=True), result("乙"), result("丙")]
    assert blocking_processing_failures(results) == []
    gate = source_processing_gate(results)
    assert gate is not None and gate.status == "warn" and gate.metrics["partial"] is True
    assert "子问题「甲」" in gate.issues[0] and "其余 2 个子问题" in gate.issues[0]
    hard, revisable = split_blocked(gate, gate.issues)
    assert hard == [] and revisable == gate.issues and hard_issues(gate) == []


@pytest.mark.parametrize(
    ("results", "has_other_material"),
    [
        ([result("甲", failed=True)], False),
        ([result("甲", failed=True), result("乙", failed=True), result("丙")], True),
        ([result("甲", failed=True), result("乙", findings=False)], False),
    ],
    ids=["only-subquestion", "majority", "no-other-material"],
)
def test_strict_majority_or_materialless_failures_still_block(results, has_other_material):
    assert blocking_processing_failures(results, strict=True)
    gate = source_processing_gate(results, strict=True)
    assert gate is not None and gate.status == "fail"
    assert hard_issues(gate) == gate.issues
    if has_other_material:
        assert not blocking_processing_failures(results)
        assert source_processing_gate(results).status == "warn"
    else:
        assert blocking_processing_failures(results)
        assert source_processing_gate(results).status == "fail"


def test_partial_delivery_requires_evidence_eligible_under_the_effective_policy():
    results = [
        result("甲", failed=True, findings=False),
        result("乙", failed=True, findings=False),
        result("丙"),
    ]
    gate = source_processing_gate(results)
    assert gate.status == "warn" and not hard_issues(gate)
    assert "仅部分覆盖" in gate.metrics["scope_notice"]
    assert blocking_processing_failures(results, require_corroboration=True)


def test_no_failures_means_no_gate():
    assert source_processing_gate([result("甲"), result("乙")]) is None


async def test_diminishing_returns_does_not_abort_when_mechanical_or_table_hard_errors_decrease():
    # 总问题数 20 → 19 → 18（降幅均小于 1/3），但每一轮都消除了确定性机械/表格硬错误：
    # 不应在保底轮数后以 diminishing_returns 提前中止，而应继续修到第 3 轮通过。
    rounds = [
        [
            "数字 42 在所引素材中找不到：「段落甲」",
            "表格缺少代码渲染规格，不能交付模型直接写出的表格",
            *[f"第 {n} 行：语义支持不足" for n in range(1, 19)],
        ],
        [
            "表格缺少代码渲染规格，不能交付模型直接写出的表格",
            *[f"第 {n} 行：语义支持不足" for n in range(1, 19)],
        ],
        [f"第 {n} 行：语义支持不足" for n in range(1, 19)],
        [],
    ]
    calls: list[str | None] = []

    async def write(revision):
        calls.append(revision)
        return f"draft {len(calls) - 1}"

    def assess(body):
        idx = int(body.split()[-1])
        return Assessment(hard=list(rounds[idx]))

    body, log = await write_with_revisions(write, assess, max_revisions=3, min_revisions=1)
    assert len(calls) == 4
    assert body == "draft 3" and log.stop_reason == "passed"
