"""Numeric source attribution with a deliberately overconfident semantic reviewer."""

from __future__ import annotations

import json
from copy import deepcopy

import pytest

from deep_research.workbench.prose_edit import ProseEdit, ProseEdits, repair_paragraphs
from deep_research.workbench.prose_review import ProseReviewer
from deep_research.workbench.support import SupportDecisions, SupportReviewer, SupportUnit


def excerpt(citation, quote, key=None):
    return {
        "id": key or f"r{citation}",
        "citation": citation,
        "quote": quote,
        "source": f"url-{citation}",
    }


class Optimist:
    async def parse(self, system, user, schema, **kwargs):
        assert schema is SupportDecisions
        data = json.loads(user)
        return SupportDecisions.model_validate(
            {
                "decisions": [
                    {
                        "unit_id": unit["id"],
                        "verdict": "supported",
                        "evidence_ids": [
                            item["id"]
                            for item in data["evidence"]
                            if item["citation"] in unit["citations"]
                        ],
                        "reason": "fixture",
                    }
                    for unit in data["units"]
                ]
            }
        )


@pytest.mark.parametrize(
    ("body", "quotes"),
    [
        ("电池保持率从 72.8% 降为 66.3% [1]。", ["retention: 72.8% to 66.3%"]),
        ("入组时为 72.8% [1]，复测为 66.3% [2]。", ["start 72.8%", "end 66.3%"]),
        ("保持率从 72.8% 降为 66.3% [1][2]。", ["start 72.8%", "end 66.3%"]),
        ("保持率从 72.8% 降为 66.3% [1,2]。", ["start 72.8%", "end 66.3%"]),
        ("两次差值为 72.8 − 66.3 = 6.5 个百分点 [1][2]。", ["start 72.8%", "end 66.3%"]),
        ("两次差值为 72.8 − 66.3 = 6.5 个百分点 [1]。", ["72.8%, 66.3%, error 6.5 ms"]),
        ("延迟 14 毫秒 [1]。", ["duration 14 milliseconds"]),
        ("增幅为 6.5 个百分点 [1]。", ["gain 6.50 percentage points"]),
        ("遮挡率 18％ [1]。", [r"occlusion 18\%"]),
        ("延迟 14 ms [1]。", ["delay 14 ms, length 14 mm"]),
        ("延迟 14 ms [1]。", ["delay 0.014 s, length 14 mm"]),
        ("测得误差 2.3 mm [1]。", ["observed error: 2.3"]),
        (r"配方得 $f(x)=(x-4)^2$ [1]。", [r"$f(x)=(x-4)^2$"]),
    ],
)
async def test_admitted_measurements_and_checked_results(body, quotes):
    evidence = [excerpt(i, quote) for i, quote in enumerate(quotes, 1)]
    unit = SupportUnit("u", body, citations=list(range(1, len(quotes) + 1)))
    reviewer = SupportReviewer(Optimist(), evidence, 50000, check_formulas=False)
    (decision,) = await reviewer.review([unit])
    assert decision.verdict == "supported", decision.reason
    assert reviewer.request_count == 1


@pytest.mark.parametrize(
    ("text", "quote"),
    [
        ("耗时 23 ms", "duration 23 s"),
        ("间距为 23 mm", "latency 23 ms"),
        ("增幅 7.2%", "increased by 7.2 percentage points"),
        ("增幅 7.2 个百分点", "increased by 7.2%"),
        ("摄取率为 42％", "上升 42 个百分点"),
        ("前后为 18% 和 7.2%", "rate 18%, latency 7.2 ms"),
        ("两次差值为 72.8 − 66.3 = 6.6 个百分点", "72.8%, 66.3%"),
        ("差值为 30 − 25 = 5 毫秒，另有 5 毫秒的损耗", "30 ms, 25 ms, 5 cm"),
    ],
)
async def test_incompatible_units_and_bad_arithmetic_are_not_endorsed(text, quote):
    reviewer = SupportReviewer(Optimist(), [excerpt(1, quote)], 50000)
    (decision,) = await reviewer.review([SupportUnit("u", text + " [1]。", citations=[1])])
    assert decision.verdict == "unsupported"
    assert not decision.evidence_ids
    assert reviewer.request_count == 1


async def test_equal_numbers_cannot_borrow_a_unit_from_a_neighbouring_citation():
    reviewer = SupportReviewer(Optimist(), [excerpt(1, "40 ms"), excerpt(2, "40 mm")], 50000)
    unit = SupportUnit("u", "耗时 40 ms [1]，另一次耗时 40 ms [2]。", citations=[1, 2])
    (decision,) = await reviewer.review([unit])
    assert decision.verdict == "unsupported"
    assert "40 ms" in decision.reason and "[2]" in decision.reason and "[1]" in decision.reason
    assert reviewer.request_count == 1


async def test_repair_sees_matching_quote_only_then_rechecks_the_proposed_citation():
    evidence = [
        excerpt(1, "采样前溶解率为 61.7%。"),
        excerpt(2, "采样后溶解率为 53.2%。"),
        excerpt(3, "变化了 61.7 个百分点。"),
        {**excerpt(4, "unrelated"), "statement": "61.7%", "entity": "61.7%"},
        excerpt(-1, "translation only: 61.7%"),
    ]
    body = "溶解率由 61.7% 降至 53.2% [2]。"
    corrected = "溶解率由 61.7% [1] 降至 53.2% [2]。"

    class Repair(Optimist):
        async def parse(self, system, user, schema, **kwargs):
            if schema is ProseEdits:
                material, content = user.split("【只修订以下段落】\n")
                sources = json.loads(material.split("【已核验证据】\n")[1])
                assert {item["citation"] for item in sources} == {1, 2}
                paragraph = json.loads(content)["paragraphs"][0]
                assert "61.7%" in paragraph["problem"]
                return ProseEdits(
                    edits=[ProseEdit(unit_id=paragraph["unit_id"], replacement=corrected)]
                )
            return await super().parse(system, user, schema, **kwargs)

    judge = Repair()
    reviewer = ProseReviewer(judge, evidence, 50000, source_version="same")
    rejected = await reviewer.review(body)
    assert rejected["status"] == "fail"
    assert reviewer.reviewer.request_count == 1
    original = deepcopy(rejected)
    assert await repair_paragraphs(judge, reviewer, body, rejected) == corrected
    assert rejected == original
    assert (await reviewer.review(corrected))["status"] == "pass"
    assert reviewer.reviewer.request_count == 2


async def test_restricted_evidence_does_not_supply_a_hint_out_of_scope():
    evidence = [excerpt(1, "31 ms"), excerpt(2, "28 ms")]
    reviewer = SupportReviewer(Optimist(), evidence, 50000, evidence_scopes={"u": ["r2"]})
    (decision,) = await reviewer.review(
        [SupportUnit("u", "延迟从 31 ms 到 28 ms [2]。", citations=[2])]
    )
    assert decision.verdict == "unsupported"
    assert "[1]" not in decision.reason


async def test_same_source_reselection_uses_matching_measurement_and_keeps_other_units():
    class Reselect(Optimist):
        async def parse(self, system, user, schema, **kwargs):
            result = await super().parse(system, user, schema, **kwargs)
            retry = "repair_issues" in json.loads(user)
            if retry:
                assert [d.unit_id for d in result.decisions] == ["u"]
                assert "26 ms" in json.loads(user)["repair_issues"]["u"]
            for decision in result.decisions:
                if decision.unit_id == "u":
                    decision.evidence_ids = ["correct" if retry else "wrong"]
            return result

    reviewer = SupportReviewer(
        Reselect(),
        [excerpt(1, "26 s", "wrong"), excerpt(1, "26 ms", "correct"), excerpt(2, "19 ms")],
        50000,
    )
    units = [
        SupportUnit("u", "延迟 26 ms [1]。", citations=[1]),
        SupportUnit("v", "用时 19 ms [2]。", citations=[2]),
    ]
    decisions = await reviewer.review(units)
    assert [d.evidence_ids for d in decisions] == [["correct"], ["r2"]]
    assert await reviewer.review(units) == decisions
    assert reviewer.request_count == 2


async def test_bare_number_and_explicit_unit_appear_in_the_same_diagnostic():
    evidence = [excerpt(1, "score 37.5"), excerpt(2, "latency 29 ms"), excerpt(3, "score 37.5%")]
    reviewer = SupportReviewer(Optimist(), evidence, 50000)
    unit = SupportUnit("u", "得分 37.5，耗时 19 ms [2]。", citations=[2])
    (decision,) = await reviewer.review([unit])
    assert decision.verdict == "unsupported"
    assert "[1]" in decision.reason and "[3]" not in decision.reason
    assert "19 ms" in decision.reason and "37.5" in decision.reason


async def test_cached_positive_decision_is_revalidated_against_units_without_mutation():
    checker = ProseReviewer(Optimist(), [excerpt(1, "delay 79 ms")], 50000, source_version="same")
    body = "延迟 79 秒 [1]。"
    record = await checker.review(body)
    record["status"] = "pass"
    record["issues"] = []
    record["input_hash"] = checker.signature(body, policy_version=8)
    record["decisions"][0].update(verdict="supported", evidence_ids=["r1"], alignment_review=None)
    untouched = deepcopy(record)
    fresh = ProseReviewer(Optimist(), checker.evidence, 50000, source_version="same")
    assert fresh.check(body, record)[1]
    assert fresh.prime(body, record)
    assert not fresh.reviewer.cache
    assert record == untouched
