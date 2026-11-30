"""2026-11-22 线上真实综述（74b05c0b）与 95 个历史任务的核验记录引出的四处改动。

一、报告自己的分析句不要求来源里有同样的原话（质量策略 ``accept_analysis``，新任务默认开启，
    旧任务冻结的策略里没有这一项时保持原口径）。
二、核验者把无依据的内容定位到句子：修订说明带上原句，撤回时只删这些句子，其余有据的内容留下。
三、表格下方由程序渲染的口径脚注不可撤回（删去一条会触发「脚注已被改写」硬门）。
四、表格行里程序填入的「未报告」占位符不是对来源的缺失断言。
引用越界、无依据数值仍是硬门：定位到句子不改变这两类问题的处理。
"""

from __future__ import annotations

import json

import pytest

from deep_research.models import ResearchResult
from deep_research.workbench.contract import build_contract
from deep_research.workbench.prose_edit import (
    _drop_fragment,
    _withdrawable,
    withdraw_units,
)
from deep_research.workbench.prose_review import ProseReviewer
from deep_research.workbench.quality import QualityPolicy, quality_schema, writer_policy
from deep_research.workbench.support import (
    _SYSTEM,
    ANALYSIS_RULES,
    SupportDecisions,
    SupportReviewer,
    SupportUnit,
    _verbatim,
)
from deep_research.workbench.templates import get_template
from tests.fakes import FakeLLM, verified_finding

FACT = "已核验的固定段落 [1]。"
ANALYSIS = "这说明两类方法的适用条件并不相同。"
BAD = "因此新机制必然提升全部场景的精度。"


class Pointing(FakeLLM):
    """把含「必然」的句子判为无依据并逐字指出；含「说明」的句子按分析句上报。"""

    def __init__(self, *, point: bool = True):
        super().__init__()
        self.point = point
        self.systems: list[str] = []

    async def parse(self, system, user, schema, **kwargs):
        assert schema is SupportDecisions
        self.systems.append(system)
        data = json.loads(user)
        decisions = []
        for unit in data["units"]:
            bad = "必然" in unit["text"]
            decisions.append(
                {
                    "unit_id": unit["id"],
                    "verdict": "unsupported" if bad else "supported",
                    "evidence_ids": [
                        e["id"] for e in data["evidence"] if e["citation"] in unit["citations"]
                    ],
                    "reason": "末句是新增的全称因果" if bad else "fixture",
                    "unsupported_text": [BAD] if bad and self.point else [],
                    "analysis": [ANALYSIS, "原文里没有的一句话"] if "说明" in unit["text"] else [],
                }
            )
        return SupportDecisions(decisions=decisions)


def reviewer(llm, *, quality: dict | None = None, drop: str = "") -> ProseReviewer:
    scratch = None
    if quality is not None:
        contract = build_contract(get_template("litReview"), "主题", quality=quality)
        scratch = {"task_contract": contract.model_dump(mode="json")}
        if drop:  # 该项加入之前创建的任务：冻结的策略里没有这个键
            scratch["task_contract"]["quality"].pop(drop)
    return ProseReviewer.research(
        llm,
        [ResearchResult(sub_question="q", findings=[verified_finding()])],
        {"https://a.com": 1},
        50000,
        scratch=scratch,
    )


# ---------------------------------------------------------------- 一、分析句口径


def test_analysis_rules_reach_the_verifier_only_when_the_frozen_policy_has_them():
    on = reviewer(FakeLLM(), quality=QualityPolicy().model_dump())
    off = reviewer(FakeLLM(), quality=QualityPolicy(accept_analysis=False).model_dump())
    legacy = reviewer(FakeLLM(), quality=QualityPolicy().model_dump(), drop="accept_analysis")
    bare = reviewer(FakeLLM())

    assert ANALYSIS_RULES in on.reviewer.system
    for other in (off, legacy, bare):
        assert ANALYSIS_RULES not in other.reviewer.system
    assert ANALYSIS_RULES not in _SYSTEM


def test_analysis_rules_keep_the_factual_boundaries():
    # 放宽的是「要不要原话」，不是事实门：数值、专名、来源归属、全称判断仍须证据
    for phrase in ("不引入证据中没有的数值", "没有写成来源的结论", "‘多数’", "反推"):
        assert phrase in ANALYSIS_RULES
    assert "claim、translation 的单元不适用" in ANALYSIS_RULES


def test_policy_field_is_adjustable_and_old_runs_keep_the_strict_reading():
    assert QualityPolicy().accept_analysis is True
    assert "accept_analysis" in {field["key"] for field in quality_schema()}
    legacy = QualityPolicy().model_dump(exclude={"accept_analysis"})
    assert writer_policy(legacy, {}).accept_analysis is False
    assert writer_policy(QualityPolicy().model_dump(), {}).accept_analysis is True


async def test_reported_analysis_is_recorded_verbatim_and_only_when_enabled():
    body = f"## 结果\n\n{FACT}{ANALYSIS}\n"
    record = await reviewer(Pointing(), quality=QualityPolicy().model_dump()).review(body)
    assert record["status"] == "pass"
    kept = [d["analysis"] for d in record["decisions"] if d["analysis"]]
    assert kept == [[ANALYSIS]]  # 不在原文里的那一句被丢弃

    strict = await reviewer(Pointing()).review(body)
    assert all(not d["analysis"] for d in strict["decisions"])


async def test_claim_units_never_carry_analysis():
    llm = Pointing()
    checker = SupportReviewer(
        llm,
        [{"id": "e1", "citation": 1, "statement": "s", "quote": "内容A提供了可核验的原文证据"}],
        50000,
        accept_analysis=True,
        check_fulltext=False,
        check_formulas=False,
    )
    unit = SupportUnit("u1", "内容A " + ANALYSIS, kind="claim", citations=[1])
    (decision,) = await checker.review([unit])
    assert decision.analysis == []


# ---------------------------------------------------------------- 二、定位到句子


def test_only_verbatim_fragments_survive():
    text = "甲方法达到 38.36 dB [3]。因此它 必然更优。"
    assert _verbatim(text, ["因此它必然更优。", "因此它必然更优。", "编造的句子。", "更优"]) == [
        "因此它必然更优。"
    ]


@pytest.mark.parametrize(
    ("text", "fragment", "expected"),
    [
        # 整句：连同句号一起删
        ("甲有据 [3]。因此乙必然成立。丙 [4]。", "因此乙必然成立。", "甲有据 [3]。丙 [4]。"),
        # 整句、核验者没抄句号和角标：角标与句号随句子删去
        ("甲有据 [3]。因此乙必然成立 [5]。丙 [4]。", "因此乙必然成立", "甲有据 [3]。丙 [4]。"),
        # 句末分句：前面的逗号去掉，前半句保留自己的角标
        ("甲乙系统不同 [7][8]，二者必然不可比。", "二者必然不可比。", "甲乙系统不同 [7][8]。"),
        # 句末分句自带角标：角标是这个分句的，随它删去
        ("甲有据 [1]，因此乙必然成立 [2]。丙。", "因此乙必然成立", "甲有据 [1]。丙。"),
        # 列表项
        ("- 条目有据 [1]；另一面必然无据。", "另一面必然无据。", "- 条目有据 [1]。"),
    ],
)
def test_dropping_a_fragment_leaves_clean_punctuation(text, fragment, expected):
    assert _drop_fragment(text, fragment) == expected


@pytest.mark.parametrize(
    ("text", "fragment"),
    [
        ("甲有据 [1]，保留算子先验，并降低显存 [2]。", "保留算子先验"),  # 句中：挖掉会改句意
        ("甲必然成立 [1]。乙。甲必然成立 [1]。", "甲必然成立"),  # 出现两次，无法确定是哪一句
        ("甲有据 [1]。", "不在原文里"),
    ],
)
def test_ambiguous_or_mid_sentence_fragments_are_not_cut(text, fragment):
    assert _drop_fragment(text, fragment) is None


async def test_withdrawal_removes_only_the_pointed_sentence():
    mixed = f"这一段先给出有据的事实并保留下来 [1]。{BAD}"
    body = f"## 结果\n\n{FACT}\n\n{mixed}\n\n后续固定段落 [1]。\n"
    check = reviewer(Pointing())
    record = await check.review(body)
    assert record["status"] == "fail"
    assert any(BAD in issue and "只改或删这些句子" in issue for issue in record["issues"])

    trimmed, withdrawn = withdraw_units(check, body, record)

    assert trimmed == body.replace(BAD, "")
    assert withdrawn == [
        {"text": BAD, "reason": withdrawn[0]["reason"], "section": "结果", "scope": "sentence"}
    ]
    assert "末句是新增的全称因果" in withdrawn[0]["reason"]
    assert (await check.review(trimmed))["status"] == "pass"


async def test_without_a_pointer_the_whole_paragraph_is_still_withdrawn():
    mixed = f"这一段先给出有据的事实并保留下来 [1]。{BAD}"
    body = f"## 结果\n\n{FACT}\n\n{mixed}\n"
    check = reviewer(Pointing(point=False))
    trimmed, withdrawn = withdraw_units(check, body, await check.review(body))
    assert trimmed.rstrip() == f"## 结果\n\n{FACT}"
    assert withdrawn[0]["text"] == mixed and "scope" not in withdrawn[0]


async def test_a_paragraph_that_would_lose_all_citations_goes_as_a_whole():
    # 删掉无据句子后剩下的内容没有引用：不能把它当已核验内容留下
    mixed = f"{BAD.rstrip('。')} [1]。这一句没有任何引用但是篇幅足够长可以留下来。"
    body = f"## 结果\n\n{FACT}\n\n{mixed}\n"

    class WholeSentence(Pointing):
        async def parse(self, system, user, schema, **kwargs):
            result = await super().parse(system, user, schema, **kwargs)
            for decision in result.decisions:
                if decision.unsupported_text:
                    decision.unsupported_text = [BAD.rstrip("。")]
            return result

    check = reviewer(WholeSentence())
    trimmed, withdrawn = withdraw_units(check, body, await check.review(body))
    assert trimmed.rstrip() == f"## 结果\n\n{FACT}" and "scope" not in withdrawn[0]


async def test_evidence_problems_still_take_the_whole_paragraph():
    # 引用越界、无依据数值是硬门：即使核验者只指了一句，也不留下这一段的其余内容
    mixed = f"这一段先给出有据的事实并保留下来 [1]。{BAD}"
    body = f"## 结果\n\n{FACT}\n\n{mixed}\n"
    check = reviewer(Pointing())
    trimmed, withdrawn = withdraw_units(
        check, body, await check.review(body), evidence_problems=[(mixed, "数值无依据")]
    )
    assert trimmed.rstrip() == f"## 结果\n\n{FACT}"
    assert "scope" not in withdrawn[0] and "数值无依据" in withdrawn[0]["reason"]


# ---------------------------------------------------------------- 三、口径脚注不可撤回


async def test_program_rendered_table_footnotes_are_never_withdrawn():
    note = "1. 甲 / PSNR：本次数值必然没有已记录的实验条件。 [1]"
    body = (
        f"## 结果\n\n{FACT}\n\n| 对象 | PSNR |\n| --- | --- |\n| 甲 | 38.36 [1] |\n\n"
        f"**口径脚注**\n\n{note}\n2. 甲 / PSNR：另一条脚注 [1]\n\n后续固定段落 [1]。\n"
    )
    check = reviewer(Pointing(point=False))
    record = await check.review(body)
    assert record["status"] == "fail"
    units, locations = check.units(body)
    spans = _withdrawable(body, units, locations)
    assert all(not unit.text.startswith(("1. 甲", "2. 甲")) for unit in units if unit.id in spans)
    assert withdraw_units(check, body, record) is None

    # 同样写法的普通列表项（不在口径脚注下）照常可以撤回
    plain = f"## 结果\n\n{FACT}\n\n{note}\n\n后续固定段落 [1]。\n"
    trimmed, _ = withdraw_units(check, plain, await check.review(plain))
    assert note not in trimmed


# ---------------------------------------------------------------- 四、占位符


def test_placeholder_rule_is_part_of_the_shared_verifier_prompt():
    assert "是程序为空栏填入的占位符" in _SYSTEM
    assert "不能因为证据里另有该字段的数值而否定这一行" in _SYSTEM
