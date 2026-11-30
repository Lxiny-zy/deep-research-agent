"""修订后仍未获证据支持的内容整段撤回，而不是搁置在交付稿里。

三处保证：局部修订时模型可以撤回一段；修订循环结束后写作者确定性地撤回剩下的；
交付前修复不再因为写作阶段把修订次数用完而跳过。硬门的含义不变——出问题的内容
不进任何交付文件——变的是其余正文照常交付。
"""

from __future__ import annotations

import json
from dataclasses import replace

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.observability import Tracer
from deep_research.workbench.gates import revision_gate
from deep_research.workbench.prose_edit import (
    ProseEdits,
    _withdrawable,
    repair_paragraphs,
    withdraw_units,
)
from deep_research.workbench.quality import QualityPolicy, writer_policy
from deep_research.workbench.support import SupportDecisions
from deep_research.workbench.templates import get_template
from deep_research.workbench.writers import ResearchWriter
from tests import test_prose_review
from tests.fakes import FakeSearch
from tests.test_prose_edit import BODY, Judge, reviewer

KEPT = "## 结果\n\n已核验的固定段落 [1]。\n\n后续固定段落 [1]。\n"


# ---------------------------------------------------------------- 确定性撤回


async def test_unsupported_paragraph_is_withdrawn_and_the_rest_stays_byte_for_byte():
    llm = Judge()
    check = reviewer(llm)
    record = await check.review(BODY)

    body, withdrawn = withdraw_units(check, BODY, record)

    assert body == KEPT
    assert withdrawn == [
        {"text": "已经证明因果 [1]。", "reason": "仅有相关证据", "section": "结果"}
    ]
    assert (await check.review(body))["status"] == "pass"


async def test_withdrawal_never_empties_a_section():
    check = reviewer(Judge())
    alone = "## 结果\n\n已经证明因果 [1]。\n\n## 讨论\n\n后续固定段落 [1]。\n"
    assert withdraw_units(check, alone, await check.review(alone)) is None

    # 一节里全是不支持的段落：撤回到只剩一段为止，剩下的留给后续修订。
    both = "## 结果\n\n已经证明因果 [1]。\n\n另一处也证明因果 [1]。\n"
    body, withdrawn = withdraw_units(check, both, await check.review(both))
    assert body == "## 结果\n\n另一处也证明因果 [1]。\n" and len(withdrawn) == 1


async def test_list_item_is_withdrawn_without_gluing_the_neighbours():
    check = reviewer(Judge())
    body = (
        "## 结果\n\n- 已核验的固定条目 [1]\n- 已经证明因果 [1]\n- 后续固定条目 [1]\n\n"
        "收尾段落 [1]。\n"
    )
    result = withdraw_units(check, body, await check.review(body))
    assert result is not None
    assert result[0] == (
        "## 结果\n\n- 已核验的固定条目 [1]\n- 后续固定条目 [1]\n\n收尾段落 [1]。\n"
    )


def test_only_plain_paragraphs_and_single_line_items_can_be_withdrawn():
    check = reviewer(Judge())
    body = (
        "## 结果\n\n表题段落 [1]。\n\n| 指标 | 结论 |\n| --- | --- |\n| 关系 | 相关 [1] |\n\n"
        "普通段落 [1]。\n\n- 单行条目 [1]\n- 父条目 [1]\n  - 子条目 [1]\n\n"
        "```python\nprint(1)\n```\n"
    )
    units, locations = check.units(body)
    spans = _withdrawable(body, units, locations)
    # 标题、表题、表格行、带子项的列表项和代码块都不在可撤回之列。
    assert {unit.text for unit in units if unit.id in spans} == {
        "普通段落 [1]。",
        "- 单行条目 [1]",
        "- 子条目 [1]",
    }


async def test_units_the_verifier_never_finished_are_not_withdrawn():
    class Unavailable(Judge):
        async def parse(self, system, user, schema, **kwargs):
            if schema is SupportDecisions:
                raise RuntimeError("verifier unavailable")
            return await super().parse(system, user, schema, **kwargs)

    check = reviewer(Unavailable())
    record = await check.review(BODY)
    assert record["status"] == "fail" and not record["can_revise"]
    # 核验没跑完不是内容问题：删正文解决不了，只能重新核验。
    assert withdraw_units(check, BODY, record) is None


async def test_located_mechanical_problem_is_withdrawn_and_unlocatable_ones_are_skipped():
    check = reviewer(Judge())
    body = "## 结果\n\n已核验的固定段落 [1]。\n\n数字四十二没有依据 [1]。\n\n后续固定段落 [1]。\n"
    record = await check.review(body)
    assert record["status"] == "pass"

    result = withdraw_units(
        check,
        body,
        record,
        evidence_problems=[
            ("数字四十二没有依据 [1]。", "数字在所引素材中找不到"),
            ("正文里不存在的摘录", "定位不到的问题不影响其它段落"),
        ],
    )

    assert result is not None and result[0] == KEPT
    assert result[1][0]["reason"] == "数字在所引素材中找不到"


async def test_a_broken_review_record_is_not_grounds_for_withdrawing_supported_text():
    check = reviewer(Judge())
    body = KEPT
    record = await check.review(body)
    assert record["status"] == "pass"
    # 核验者判为支持，但记录里的证据映射指向了别处：这是记录的问题，不是段落内容的问题。
    record["decisions"][1]["evidence_ids"] = ["not-an-evidence-id"]
    bound, findings = check.check_findings(body, record)
    assert bound and [finding["code"] for finding in findings] == ["evidence_scope"]

    assert withdraw_units(check, body, record) is None


# ---------------------------------------------------------------- 模型在局部修订中撤回


async def test_model_may_withdraw_a_paragraph_only_when_allowed():
    llm = Judge()
    check = reviewer(llm)
    record = await check.review(BODY)
    llm.mode = "empty"

    withdrawn: list[dict[str, str]] = []
    patched = await repair_paragraphs(
        llm, check, BODY, record, allow_withdrawal=True, withdrawn=withdrawn
    )
    assert patched == KEPT
    assert [item["text"] for item in withdrawn] == ["已经证明因果 [1]。"]

    # 没有开放撤回时，空替换仍是不合格的修订，原文不动。
    with pytest.raises(ValueError):
        await repair_paragraphs(llm, check, BODY, record)


async def test_model_withdrawal_cannot_empty_a_section():
    llm = Judge()
    check = reviewer(llm)
    alone = "## 结果\n\n已经证明因果 [1]。\n"
    record = await check.review(alone)
    llm.mode = "empty"
    with pytest.raises(ValueError, match="清空所在章节"):
        await repair_paragraphs(llm, check, alone, record, allow_withdrawal=True)


# ---------------------------------------------------------------- 写作者收尾

GOOD = "变量存在相关关系，不能据此证明因果关系 [1]。"
BAD = "变量已经证明因果关系 [1]。"
DRAFT = f"## 分析\n\n{GOOD}\n\n{BAD}"


class Writer(test_prose_review.Judge):
    """写作与核验用同一个替身：按给定正文成稿，局部修订按 ``edit`` 回答。"""

    def __init__(self, *bodies, edit=lambda unit: unit["text"]):
        super().__init__()
        self.bodies = list(bodies)
        self.prompts: list[str] = []
        self.edit = edit
        self.offers: list[list[bool | None]] = []
        self.failing_reviews = 0

    async def stream(self, system, user, **kwargs):
        self.prompts.append(user)
        yield self.bodies[min(len(self.prompts) - 1, len(self.bodies) - 1)]

    async def parse(self, system, user, schema, **kwargs):
        if schema is ProseEdits:
            units = json.loads(user.split("【只修订以下段落】\n", 1)[1])["paragraphs"]
            self.offers.append([unit.get("can_withdraw") for unit in units])
            return ProseEdits(
                edits=[{"unit_id": u["unit_id"], "replacement": self.edit(u)} for u in units]
            )
        if schema is SupportDecisions and self.failing_reviews:
            self.failing_reviews -= 1
            raise RuntimeError("verifier unavailable")
        return await super().parse(system, user, schema, **kwargs)


async def write(settings, model, *, min_length=0, bb=None, **policy):
    bb = bb or Blackboard(query="q", results=test_prose_review.findings())
    ctx = RunContext(llm=model, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    template = replace(get_template("autoResearch"), sections=(), min_length=min_length)
    quality = QualityPolicy(
        **{"max_revisions": 1, "register_check": False, "require_limitations": False, **policy}
    )
    body, log = await ResearchWriter()._write_checked(
        bb,
        ctx,
        template,
        None,
        "material",
        {"https://a.com": 1},
        policy=quality,
        min_citations=1,
        require_corroboration=False,
    )
    categories = [event.data.get("category") for event in ctx.tracer.events if event.data]
    return body, log, categories


async def test_writer_withdraws_what_revision_could_not_fix(settings):
    model = Writer(DRAFT)  # 局部修订原样交回：一段也没改好

    body, log, categories = await write(settings, model)

    assert body.strip() == f"## 分析\n\n{GOOD}"
    assert log.stop_reason == "revision_failed" and not log.remaining
    assert [item["text"] for item in log.withdrawn] == [BAD]
    assert "因果" in log.withdrawn[0]["reason"]
    # 撤回是确定性的收尾，不为此再让模型整篇重写。
    assert len(model.prompts) == 1 and "withdrawn_unsupported" in categories
    gate = revision_gate({"revision": log.to_dict()})
    assert gate.status == "pass" and gate.metrics["withdrawn"] == 1
    assert "已撤回未获证据支持的段落" in gate.issues[0]


async def test_model_withdrawal_in_a_revision_round_is_recorded(settings):
    model = Writer(DRAFT, edit=lambda unit: "")

    body, log, _ = await write(settings, model)

    assert model.offers == [[True]] and len(model.prompts) == 1
    assert body.strip() == f"## 分析\n\n{GOOD}"
    assert log.stop_reason == "passed" and [item["text"] for item in log.withdrawn] == [BAD]


async def test_withdrawal_that_opens_a_new_gap_keeps_the_draft(settings):
    # 唯一带引用的段落撤回后，引用数会低于下限：问题没有减少，保留原稿交给后续修复。
    draft = f"## 分析\n\n这一段是不含事实的过渡说明。\n\n{BAD}"
    model = Writer(draft)

    body, log, categories = await write(settings, model)

    assert BAD in body and log.remaining and not log.withdrawn
    assert "withdrawn_unsupported" not in categories


async def test_formatting_problem_never_costs_a_supported_paragraph(settings):
    # 这一段有证据支持，只是夹了不会渲染的 LaTeX 文本命令。排版问题修不好就留给后续修复，
    # 不能用删掉已核验内容的办法让检查通过；模型也不被允许撤回它。
    styled = "变量存在相关关系 \\textbf{重要} [1]。"
    model = Writer(f"## 分析\n\n{GOOD}\n\n{styled}")

    body, log, categories = await write(settings, model)

    assert styled in body and not log.withdrawn
    assert log.remaining and "LaTeX" in log.remaining[0]
    assert model.offers == [[False]] and "withdrawn_unsupported" not in categories


async def test_paragraph_with_a_number_the_evidence_lacks_is_withdrawn(settings):
    invented = "变量之间的相关系数为 0.87 [1]。"
    model = Writer(f"## 分析\n\n{GOOD}\n\n{invented}")

    body, log, _ = await write(settings, model)

    # 无依据数值是硬门：所在段落不进交付稿，其余正文照常交付。
    assert body.strip() == f"## 分析\n\n{GOOD}" and not log.remaining
    assert [item["text"] for item in log.withdrawn] == [invented]
    assert "0.87" in log.withdrawn[0]["reason"]


async def test_withdrawal_never_cuts_the_body_below_the_hard_length_floor(settings):
    # 篇幅只在交付检查里判。正文 30 字、下限 40 字时只是提示；撤回后剩 20 字会跌破
    # 硬门（下限的六成），整份交付反而停在待复核：保留原稿，交给交付前修复。
    body, log, categories = await write(settings, Writer(DRAFT), min_length=40)
    assert BAD in body and log.remaining and not log.withdrawn
    assert "withdrawn_unsupported" not in categories

    body, log, _ = await write(settings, Writer(DRAFT), min_length=30)
    assert BAD not in body and not log.remaining


async def test_switch_off_keeps_the_paragraph_for_flagging(settings):
    model = Writer(DRAFT)

    body, log, _ = await write(settings, model, withdraw_unresolved=False)

    assert BAD in body and log.remaining and not log.withdrawn
    assert model.offers == [[None]]  # 也不向模型开放撤回


def test_runs_frozen_before_the_switch_existed_keep_flagging():
    legacy = QualityPolicy().model_dump(exclude={"withdraw_unresolved"})
    assert writer_policy(legacy, {}).withdraw_unresolved is False
    assert writer_policy(QualityPolicy().model_dump(), {}).withdraw_unresolved is True


# ---------------------------------------------------------------- 核验未完成先重试


async def test_incomplete_verification_is_retried_before_the_loop_gives_up(settings):
    model = Writer(f"## 分析\n\n{GOOD}")
    model.failing_reviews = 1

    body, log, categories = await write(settings, model)

    assert log.stop_reason == "passed" and not log.remaining
    assert len(model.prompts) == 1 and categories.count("verification_retry") == 1


async def test_verification_that_keeps_failing_is_retried_once_and_nothing_is_withdrawn(settings):
    model = Writer(f"## 分析\n\n{GOOD}")
    model.failing_reviews = 99

    body, log, categories = await write(settings, model)

    assert log.stop_reason == "verification_incomplete" and log.remaining
    assert GOOD in body and not log.withdrawn
    assert len(model.prompts) == 1 and categories.count("verification_retry") == 1


# ---------------------------------------------------------------- 交付前修复


def repair_inputs(settings, record, issues, blocking=()):
    """交付前修复轮里写作者拿到的黑板：原稿、原核验记录与交付检查的反馈。"""
    from deep_research.models import Report

    bb = Blackboard(query="q", results=test_prose_review.findings())
    bb.report = Report(query="q", markdown=SEED, citations=["https://a.com"])
    bb.scratch["content_revision"] = {}
    bb.scratch["prose_review"] = record
    bb.scratch["_active_step_metadata"] = {
        "completion_repair": True,
        "completion_repair_issues": list(issues),
        "completion_repair_blocking": list(blocking),
    }
    return bb


SEED = f"## 分析\n\n{GOOD}"


async def unfinished_review(settings):
    """核验服务当时不可用留下的记录：每一段都是「核验调用失败」。"""
    from deep_research.workbench.prose_review import ProseReviewer

    down = Writer(SEED)
    down.failing_reviews = 99
    checker = ProseReviewer.research(
        down,
        test_prose_review.findings(),
        {"https://a.com": 1},
        settings.llm_max_input_chars,
        query="q",
    )
    record = await checker.review(SEED)
    assert record["status"] == "fail" and not record["can_revise"]
    return record


async def test_issues_the_reverification_resolved_do_not_trigger_a_rewrite(settings):
    record = await unfinished_review(settings)
    stale = [*record["issues"], "第 3 行：核验调用失败：RuntimeError"]
    model = Writer("不应出现的整篇重写 [1]。")

    body, log, _ = await write(
        settings, model, max_revisions=0, bb=repair_inputs(settings, record, stale)
    )

    # 这一轮核验服务已恢复，原稿重新核验通过：旧的逐段问题不再交给写作者，
    # 不为已经解决的问题整篇重写，原稿原样保留。
    assert body.strip() == SEED and not model.prompts
    assert log.stop_reason == "passed" and not log.remaining


async def test_delivery_only_issue_still_reaches_the_writer_without_stale_items(settings):
    record = await unfinished_review(settings)
    length = "正文约 20 字，少于模板下限 2000 字"
    model = Writer(SEED + "\n\n" + GOOD)

    body, log, _ = await write(
        settings,
        model,
        max_revisions=0,
        bb=repair_inputs(settings, record, [*record["issues"], length], [length]),
    )

    assert len(model.prompts) == 1 and length in model.prompts[0]
    assert "核验调用失败" not in model.prompts[0]


async def test_delivery_repair_runs_after_the_writer_used_every_revision(settings, monkeypatch):
    from tests import test_completion_auto_repair as completion

    class UsesItsRevision(completion.RepairModel):
        async def stream(self, *args, **kwargs):
            self.stream_calls += 1
            yield (
                self.bodies[0] + "\n\n" + completion.BAD
                if self.stream_calls == 1
                else self.bodies[1]
            )

        async def parse(self, system, user, schema, **kwargs):
            if schema is not ProseEdits:
                return await super().parse(system, user, schema, **kwargs)
            units = json.loads(user.split("【只修订以下段落】\n", 1)[1])["paragraphs"]
            return ProseEdits(
                edits=[{"unit_id": u["unit_id"], "replacement": completion.GOOD} for u in units]
            )

    monkeypatch.setattr(completion, "RepairModel", UsesItsRevision)
    repo, run_id, model, _ = await completion.run_fixture(settings, short=True, max_revisions=1)
    detail = await repo.get_run(run_id)
    scratch = detail.orchestration.checkpoint["scratch"]
    # 写作阶段唯一的一次修订用在了不支持的段落上；篇幅不足是交付检查才发现的硬门。
    # 次数用完不再挡住交付前的那一轮修复。
    assert detail.status == "done", scratch["_completion"]["issues"]
    assert model.stream_calls == 2
    assert scratch["_completion_repair"]["content"]["status"] == "complete"


async def test_blocking_issue_beyond_paragraph_repair_gets_a_rewrite_with_the_feedback(
    settings, monkeypatch
):
    from tests import test_completion_auto_repair as completion

    still_bad = "变量已经证明因果关系，且证据充分 [1]。"

    class Mixed(completion.RepairModel):
        edits = 0
        prompts: list[str] = []

        async def stream(self, system, user, **kwargs):
            self.stream_calls += 1
            type(self).prompts.append(user)
            # 不支持的段落独占一节（撤回会清空该节），正文同时篇幅不足。
            yield (
                self.bodies[0] + "\n\n## 补充\n\n" + completion.BAD
                if self.stream_calls == 1
                else self.bodies[1]
            )

        async def parse(self, system, user, schema, **kwargs):
            if schema is not ProseEdits:
                return await super().parse(system, user, schema, **kwargs)
            type(self).edits += 1
            units = json.loads(user.split("【只修订以下段落】\n", 1)[1])["paragraphs"]
            return ProseEdits(
                edits=[{"unit_id": u["unit_id"], "replacement": still_bad} for u in units]
            )

    monkeypatch.setattr(completion, "RepairModel", Mixed)
    repo, run_id, model, _ = await completion.run_fixture(settings, short=True, max_revisions=1)
    detail = await repo.get_run(run_id)
    scratch = detail.orchestration.checkpoint["scratch"]
    blocking = scratch["_completion_repair"]["content"]["blocking"]
    assert detail.status == "done", scratch["_completion"]["issues"]
    # 写作阶段改过一次仍不支持（不算停滞）。交付检查拦下的是篇幅——逐段改写够不着，
    # 所以修复轮带着交付检查的问题整篇重写，而不是再改一遍那一段。
    assert model.stream_calls == 2 and Mixed.edits == 1
    assert blocking and all(issue in Mixed.prompts[1] for issue in blocking)


async def test_stalled_local_revision_switches_to_a_rewrite_for_blocking_issues(
    settings, monkeypatch
):
    from tests import test_completion_auto_repair as completion

    class Stalls(completion.RepairModel):
        edits = 0

        async def stream(self, *args, **kwargs):
            self.stream_calls += 1
            # 不支持的段落独占一节，撤回会清空该节，所以留到交付前修复。
            yield (
                self.bodies[0] + "\n\n## 补充\n\n" + completion.BAD
                if self.stream_calls == 1
                else self.bodies[1]
            )

        async def parse(self, system, user, schema, **kwargs):
            if schema is not ProseEdits:
                return await super().parse(system, user, schema, **kwargs)
            type(self).edits += 1
            units = json.loads(user.split("【只修订以下段落】\n", 1)[1])["paragraphs"]
            return ProseEdits(
                edits=[{"unit_id": u["unit_id"], "replacement": u["text"]} for u in units]
            )

    monkeypatch.setattr(completion, "RepairModel", Stalls)
    repo, run_id, model, _ = await completion.run_fixture(settings, short=True, max_revisions=1)
    detail = await repo.get_run(run_id)
    scratch = detail.orchestration.checkpoint["scratch"]
    assert detail.status == "done", scratch["_completion"]["issues"]
    # 局部修订已经停滞过一次：修复轮改为整篇重写，不再重复同一种做法。
    assert model.stream_calls == 2 and Stalls.edits == 1
    assert completion.BAD.rstrip("。") not in detail.report.markdown
