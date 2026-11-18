"""核验输出被截断时对半拆批重试，不把整批记为不可修订的失败。"""

import json

import pytest

from deep_research.llm import ModelOutputTruncated
from deep_research.workbench.prose_review import can_revise
from deep_research.workbench.support import (
    SupportDecision,
    SupportDecisions,
    SupportReviewer,
    SupportUnit,
)


class SplitOnlyVerifier:
    """模拟第六轮线上同行评审：超过 2 段一批时输出超过渠道上限。"""

    def __init__(self, limit: int | None = 2) -> None:
        self.limit = limit
        self.batches: list[int] = []

    async def parse(self, system, user, schema, **kwargs):
        units = json.loads(user)["units"]
        self.batches.append(len(units))
        if self.limit is None or len(units) > self.limit:
            raise ModelOutputTruncated(100)
        return SupportDecisions(
            decisions=[
                SupportDecision(unit_id=unit["id"], verdict="non_factual", reason="标题")
                for unit in units
            ]
        )


def _units(count: int) -> list[SupportUnit]:
    return [
        SupportUnit(id=f"u{index}", text=f"小节 {index}", kind="summary")
        for index in range(count)
    ]


async def test_truncated_batches_are_split_until_the_output_fits():
    llm = SplitOnlyVerifier(limit=2)
    reviewer = SupportReviewer(llm, [], 200000)
    output = await reviewer._judge(_units(8))
    assert all(decision.verdict == "non_factual" for decision in output.values())
    assert sorted(output) == [f"u{index}" for index in range(8)]
    assert llm.batches == [8, 4, 2, 2, 4, 2, 2]
    assert can_revise(list(output.values()))


async def test_splitting_stops_after_three_levels_and_keeps_the_failure_visible():
    llm = SplitOnlyVerifier(limit=None)
    reviewer = SupportReviewer(llm, [], 200000)
    output = await reviewer._judge(_units(16))
    # 16 → 8 → 4 → 2：三层后仍截断，如实记为核验失败
    assert len(llm.batches) == 1 + 2 + 4 + 8
    assert all(decision.reason.startswith("核验调用失败") for decision in output.values())
    assert not can_revise(list(output.values()))


class _Slots:
    def __init__(self, count: int) -> None:
        self.provider_max_concurrency = count


@pytest.mark.parametrize("slots, cap", [(2, 2), (8, 4), (1, 1)])
async def test_per_unit_checks_never_queue_beyond_the_provider_slots(monkeypatch, slots, cap):
    # 第八轮线上：名额为 2 时同时排 4 段，等名额超时被判为繁忙，整个任务反复退避空转
    import asyncio

    llm = SplitOnlyVerifier()
    llm.settings = _Slots(slots)
    reviewer = SupportReviewer(llm, [], 200000)
    active = peak = 0
    calls: list[str] = []

    async def slow_check(unit, key, checker=None):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.01)
        active -= 1
        calls.append(unit.id)
        return None

    async def no_formula(unit, key):
        return None

    monkeypatch.setattr(reviewer, "_check_fulltext", slow_check)
    monkeypatch.setattr(reviewer, "_check_formula", no_formula)
    await reviewer._prefetch_checks(_units(8), set(), None)
    if cap == 1:
        assert calls == []  # 只有一个名额时不预取，交给原有的逐段循环
    else:
        assert sorted(calls) == [f"u{index}" for index in range(8)]
        assert peak == cap


async def test_one_busy_unit_does_not_cancel_the_others(monkeypatch):
    from deep_research.provider_limits import ProviderBusyError

    llm = SplitOnlyVerifier()
    llm.settings = _Slots(2)
    reviewer = SupportReviewer(llm, [], 200000)
    done: list[str] = []

    async def check(unit, key, checker=None):
        if unit.id == "u0":
            raise ProviderBusyError(1)
        done.append(unit.id)
        return None

    async def no_formula(unit, key):
        return None

    monkeypatch.setattr(reviewer, "_check_fulltext", check)
    monkeypatch.setattr(reviewer, "_check_formula", no_formula)
    await reviewer._prefetch_checks(_units(4), set(), None)
    assert sorted(done) == ["u1", "u2", "u3"]


async def test_prefetch_failures_keep_their_original_type(monkeypatch):
    from deep_research.persistence.repository import LeaseLostError

    llm = SplitOnlyVerifier()
    llm.settings = _Slots(2)
    reviewer = SupportReviewer(llm, [], 200000)

    async def lost(unit, key, checker=None):
        raise LeaseLostError("lease lost")

    monkeypatch.setattr(reviewer, "_check_fulltext", lost)
    import pytest

    with pytest.raises(LeaseLostError):
        await reviewer._prefetch_checks(_units(3), set(), None)


class _SlowVerifier(SplitOnlyVerifier):
    """记录同时在途的判定调用数；首批最慢，用来检验合并顺序不随完成先后变化。"""

    def __init__(self, slots: int) -> None:
        super().__init__(limit=16)
        self.settings = _Slots(slots)
        self.active = self.peak = 0

    async def parse(self, system, user, schema, **kwargs):
        import asyncio

        units = json.loads(user)["units"]
        self.active += 1
        self.peak = max(self.peak, self.active)
        await asyncio.sleep(0.03 if units[0]["id"] == "u0" else 0.005)
        self.active -= 1
        return await super().parse(system, user, schema, **kwargs)


@pytest.mark.parametrize("slots, width", [(1, 1), (2, 2), (8, 4)])
async def test_support_batches_run_within_the_provider_slots(slots, width):
    # 逐段回查已并发，引用支持判定此前仍一批等一批；并发不改变批次、调用次数与结果顺序
    llm = _SlowVerifier(slots)
    reviewer = SupportReviewer(llm, [], 200000)
    progress: list[str] = []
    reviewer.on_progress = progress.append
    units = _units(12)
    batches = [units[index : index + 2] for index in range(0, 12, 2)]
    output = await reviewer._judge_batches(batches)
    assert list(output) == [unit.id for unit in units]
    assert sorted(llm.batches) == [2] * 6
    assert llm.peak == width
    assert progress[-1].endswith("6/6 批）…")


async def test_concurrent_batches_record_protocol_repairs_in_batch_order():
    import asyncio

    class DropsFirstUnit(SplitOnlyVerifier):
        settings = _Slots(2)

        async def parse(self, system, user, schema, **kwargs):
            payload = json.loads(user)
            units = payload["units"]
            # 首批更慢才返回；修复记录仍应排在第二批之前
            await asyncio.sleep(0.03 if units[0]["id"] in {"u0", "u1"} else 0.0)
            kept = units if "repair_issues" in user or len(units) == 1 else units[1:]
            return SupportDecisions(
                decisions=[
                    SupportDecision(unit_id=unit["id"], verdict="non_factual", reason="标题")
                    for unit in kept
                ]
            )

    reviewer = SupportReviewer(DropsFirstUnit(), [], 200000)
    units = _units(4)
    output = await reviewer._judge_batches([units[:2], units[2:]])
    assert list(output) == ["u0", "u1", "u2", "u3"]
    assert [list(item["issues"]) for item in reviewer.protocol_repairs] == [["u0"], ["u2"]]


async def test_a_busy_batch_keeps_its_original_type_when_batches_run_together():
    from deep_research.provider_limits import ProviderBusyError

    class Busy(SplitOnlyVerifier):
        settings = _Slots(2)

        async def parse(self, system, user, schema, **kwargs):
            if json.loads(user)["units"][0]["id"] == "u2":
                raise ProviderBusyError(1)
            return await super().parse(system, user, schema, **kwargs)

    reviewer = SupportReviewer(Busy(), [], 200000)
    units = _units(4)
    with pytest.raises(ProviderBusyError):
        await reviewer._judge_batches([units[:2], units[2:]])
