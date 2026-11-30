"""核验未通过的段落按原因分流处理，撤回只留给确实没有依据的内容。

回放 6 份真实任务记录的 45 个未通过单元：三成是核验模型判为支持、只是所选摘录与句中
专名或数值对不上；三成多是含「缺乏/未见」等词的句子被送去回查全文。这里锁住四件事：
专名比对不因实体写法、缩写全称而误拒；摘录选错时补问核验者重选，程序不代选；
转述来源自己的陈述由摘录核对，不回查全文；写作者、局部修订者与核验退回原因对缺失类
表述使用同一条写法。整篇重写改坏的已通过段落换回原文，核验判支持的段落不撤回。
"""

from __future__ import annotations

import json
from dataclasses import replace

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.document_corpus import FullTextCorpus, mark_complete_sources
from deep_research.models import Source
from deep_research.observability import Tracer
from deep_research.prompting import SYNTHESIS_RULES, absence_fix, absence_rule
from deep_research.workbench.fulltext_review import (
    _FULLTEXT_WORDING,
    FullTextChecks,
    FullTextTarget,
    FullTextTargets,
    requires_fulltext,
)
from deep_research.workbench.prose_edit import (
    ProseEdits,
    repair_paragraphs,
    restore_verified,
    withdraw_units,
)
from deep_research.workbench.quality import QualityPolicy
from deep_research.workbench.revision import Assessment, revision_prompt
from deep_research.workbench.support import (
    SupportDecision,
    SupportDecisions,
    SupportReviewer,
    SupportUnit,
)
from deep_research.workbench.support_alignment import alignment_issue
from deep_research.workbench.templates import get_template
from deep_research.workbench.writers import ResearchWriter
from deep_research.workbench.writing_prompt import HARD_RULES, compose_writer_prompt, hard_rules
from tests import test_prose_review
from tests.fakes import FakeSearch


def item(key, quote, citation=1, *, entity=None):
    record = dict(id=key, citation=citation, quote=quote, statement="", source=f"url-{citation}")
    return {**record, "entity": entity} if entity else record


# ---------------------------------------------------------------- 专名比对不误拒


@pytest.mark.parametrize(
    "text, record",
    [
        # 实体带修饰语：句中专名是其中一个完整的词
        (
            "CCoT 的平均 PSNR 为 35.26 dB [1]。",
            item("a", "the average PSNR value of our proposed algorithm is 35.26 dB",
                 entity="CCoT (Ours)"),
        ),
        (
            "传统方法以先验作正则化条件迭代求解 SCI 重建 [1]。",
            item("a", "Traditional methods are generally based on prior knowledge.",
                 entity="Traditional model-based SCI reconstruction methods"),
        ),
        # 正文写缩写，原文写全称
        (
            "该眼底相机 CASSI 系统完成了标准靶标成像 [1]。",
            item("a", "we built a coded aperture snapshot spectral imaging fundus camera, "
                 "imaging standard targets"),
        ),
        # 实体名带 TeX 记号，名字里的数字不是待核数值
        (
            "RDLUF-Mix$S^2$ 在 10 个模拟场景上评估 [1]。",
            item("a", "the corresponding outcomes for 10 simulated scenes are demonstrated",
                 entity="RDLUF-Mix$S^2$"),
        ),
    ],
)
def test_names_the_source_writes_differently_still_anchor_the_sentence(text, record):
    assert alignment_issue(text, [1], ["a"], [record]) is None


@pytest.mark.parametrize(
    "text, record",
    [
        # 实体是另一个方法：数值相同也不算对上
        ("Alpha 得分为 95 [1]。", item("a", "Beta reaches 95.", entity="Beta (Ours)")),
        # 全称拼不出这个缩写
        ("CASSI 系统完成了成像 [1]。", item("a", "Beta uses a digital micromirror device.")),
        # 实体名里没有的数字仍要在摘录里找到
        ("Alpha-9 的得分为 97 [1]。", item("a", "The score is high.", entity="Alpha-9")),
    ],
)
def test_relaxed_name_matching_still_rejects_a_different_subject(text, record):
    assert alignment_issue(text, [1], ["a"], [record]) is not None


# ---------------------------------------------------------------- 摘录选错：补问核验者重选


class Reselecting:
    """第一次指向不相干的摘录；被告知对不上之后按 ``second`` 作答。"""

    def __init__(self, first, second, *, fail_second=False):
        self.first, self.second, self.fail_second = first, second, fail_second
        self.requests: list[dict] = []

    async def parse(self, system, user, schema, **kwargs):
        assert schema is SupportDecisions
        data = json.loads(user)
        self.requests.append(data)
        if "repair_issues" in data and self.fail_second:
            raise RuntimeError("verifier unavailable")
        answer = self.second if "repair_issues" in data else self.first
        return SupportDecisions(decisions=[{"unit_id": u["id"], **answer} for u in data["units"]])


EVIDENCE = [
    item("wrong", "Beta uses spatial filters."),
    item("right", "Alpha reaches a score of 95."),
    item("other", "Alpha was introduced in 2021.", 2),
]
UNIT = SupportUnit("u", "Alpha 得分为 95 [1]。", citations=[1])
SUPPORTED_WRONG = {"verdict": "supported", "evidence_ids": ["wrong"], "reason": "支持"}


async def test_verifier_is_asked_once_to_reselect_and_a_matching_excerpt_passes():
    judge = Reselecting(
        SUPPORTED_WRONG, {"verdict": "supported", "evidence_ids": ["right"], "reason": "重选"}
    )
    reviewer = SupportReviewer(judge, EVIDENCE, 50000)

    decision = (await reviewer.review([UNIT]))[0]

    assert decision.verdict == "supported" and decision.evidence_ids == ["right"]
    assert len(judge.requests) == 2
    request = judge.requests[1]["repair_issues"]["u"]
    # 补问里写明是哪一句、缺什么，核验者据此重选，而不是由程序代选一条「含该数值」的摘录
    assert "「Alpha 得分为 95」（95）" in request
    assert reviewer.protocol_repairs == [
        {"kind": "evidence_reselection", "issues": {"u": request}, "attempted": True,
         "remaining": []}
    ]


async def test_a_verifier_that_changes_its_mind_gives_the_writer_its_own_reason():
    judge = Reselecting(
        SUPPORTED_WRONG,
        {"verdict": "unsupported", "evidence_ids": [], "reason": "所引摘录没有给出 Alpha 的得分"},
    )
    decision = (await SupportReviewer(judge, EVIDENCE, 50000).review([UNIT]))[0]

    assert decision.verdict == "unsupported" and decision.alignment_review is None
    assert decision.reason == "所引摘录没有给出 Alpha 的得分"


async def test_reselection_without_a_matching_excerpt_stays_pointer_only():
    # 补问后核验者仍判支持、但仍指不准摘录：保持「依据待定位」，不被改判成内容无据
    judge = Reselecting(SUPPORTED_WRONG, SUPPORTED_WRONG)
    reviewer = SupportReviewer(judge, EVIDENCE, 50000)

    decision = (await reviewer.review([UNIT]))[0]

    assert len(judge.requests) == 2
    request = judge.requests[1]["repair_issues"]["u"]
    # 补问不再要求「没有这样的摘录时判 unsupported」，核验者系统提示词同一口径
    assert "保持 supported" in request and "没有这样的摘录时判 unsupported" not in request
    assert "没有这样的摘录时判 unsupported" not in reviewer.system
    assert "保持 supported" in reviewer.system
    # 程序逐句复核仍拦下对不上的摘录：不通过，但带着 alignment_review，收尾时只标注不撤回
    assert decision.verdict == "unsupported"
    assert decision.alignment_review is not None
    assert decision.alignment_review["status"] == "fail"
    assert "Alpha 得分为 95" in decision.reason


async def test_a_name_no_cited_excerpt_contains_goes_straight_to_the_writer():
    unit = SupportUnit("u", "Gamma 采用稀疏编码 [1]。", citations=[1])
    evidence = [*EVIDENCE, item("elsewhere", "Gamma uses sparse coding.", 3)]
    judge = Reselecting(SUPPORTED_WRONG, SUPPORTED_WRONG)
    reviewer = SupportReviewer(judge, evidence, 50000)

    decision = (await reviewer.review([unit]))[0]

    # 所引 [1] 的摘录里都没有 Gamma：重选也选不出来，不为此多问核验者一次
    assert decision.verdict == "unsupported" and len(judge.requests) == 1
    assert decision.alignment_review["code"] == "selected_excerpt_missing_anchor"
    # 写给修订者：哪一句、缺什么、别的来源里有没有。原先只有一句写给核验者的「请重新选择」
    assert decision.reason.startswith("所选摘录缺少对应句中的数值或专名：")
    assert "「Gamma 采用稀疏编码」一句的 gamma 没有出现在所引 [1] 的摘录原文里" in decision.reason
    assert "gamma 见于 [3] 的摘录，可改引或补引" in decision.reason
    assert "请重新选择" not in decision.reason
    assert reviewer.protocol_repairs == []


async def test_a_selection_that_still_mismatches_after_the_reask_stays_rejected():
    judge = Reselecting(SUPPORTED_WRONG, SUPPORTED_WRONG)
    reviewer = SupportReviewer(judge, EVIDENCE, 50000)

    decision = (await reviewer.review([UNIT]))[0]

    assert decision.verdict == "unsupported" and len(judge.requests) == 2
    assert reviewer.protocol_repairs[0]["remaining"] == ["u"]
    assert "「Alpha 得分为 95」一句的 95 没有出现在所引 [1] 的摘录原文里" in decision.reason


async def test_a_failed_reselection_call_keeps_the_content_finding_revisable():
    judge = Reselecting(SUPPORTED_WRONG, SUPPORTED_WRONG, fail_second=True)
    decision = (await SupportReviewer(judge, EVIDENCE, 50000).review([UNIT]))[0]

    # 补问失败不能把一个可修订的内容问题变成「核验未完成」（那会让整篇停止修订）
    assert decision.verdict == "unsupported" and len(judge.requests) == 2
    assert decision.reason.startswith(
        "所选依据不支持句中数值或显式计算：「Alpha 得分为 95」一句的 95 没有出现在所引 [1]"
    )


async def test_a_wrong_calculation_is_the_writers_problem_and_is_not_sent_back_for_reselection():
    unit = SupportUnit("u", "Alpha 的增量为 95 − 90 = 6 [1]。", citations=[1])
    evidence = [item("a", "Alpha scores 95 and 90.")]
    judge = Reselecting(
        {"verdict": "supported", "evidence_ids": ["a"], "reason": "支持"}, SUPPORTED_WRONG
    )
    decision = (await SupportReviewer(judge, evidence, 50000).review([unit]))[0]

    # 算式本身算错了：换哪条摘录都救不了，不为此多问一次
    assert decision.verdict == "unsupported" and len(judge.requests) == 1


# ---------------------------------------------------------------- 转述来源自己的陈述


class Relaying:
    """全文目标判定固定为 ``kind``；证据核对按 ``verdict`` 作答。"""

    def __init__(self, kind, verdict="supported"):
        self.kind, self.verdict = kind, verdict
        self.scans = 0
        self.checks: dict = {}

    async def parse(self, system, user, schema, **kwargs):
        data = json.loads(user)

        def target(documents):
            scanned = [] if self.kind == "source_statement" else [documents[0]["id"]]
            return {"kind": self.kind, "document_ids": scanned, "keywords": [], "reason": "判定"}

        if schema is FullTextTargets:
            return FullTextTargets.model_validate({"targets": [
                {"unit_id": u["unit"]["id"], "target": target(u["documents"])}
                for u in data["units"]
            ]})
        if schema is FullTextTarget:
            return FullTextTarget.model_validate(target(data["documents"]))
        if schema is FullTextChecks:
            self.scans += 1
            return FullTextChecks.model_validate({"checks": [
                {"part_id": p["id"], "verdict": "not_relevant", "reason": "无"}
                for p in data["parts"]
            ]})
        assert schema is SupportDecisions
        self.checks = data.get("fulltext_checks", {})
        return SupportDecisions(decisions=[
            {"unit_id": u["id"], "verdict": self.verdict,
             "evidence_ids": [e["id"] for e in data["evidence"]] if self.verdict == "supported"
             else [], "reason": "摘录原文直接表达了这一局限"}
            for u in data["units"]
        ])


def snippet_corpus(*, complete=False):
    sources = [Source(url="https://a.com", title="A", content="End-to-end networks lack "
                      "interpretability.", locator="snippet")]
    if complete:
        sources = mark_complete_sources(sources)
    return FullTextCorpus(sources, {"https://a.com": 1})


RELAYED = SupportUnit("u", "端到端网络直接但缺乏可解释性 [1]。", kind="prose", citations=[1])
RELAYED_EVIDENCE = [item("e", "End-to-end networks lack interpretability.")]


async def test_a_limitation_the_source_states_is_checked_against_its_excerpt_not_the_full_text():
    judge = Relaying("source_statement")
    reviewer = SupportReviewer(
        judge, RELAYED_EVIDENCE, 50000, fulltext_corpus=snippet_corpus(), open_evidence=True
    )
    assert reviewer.needs_fulltext(RELAYED)  # 「缺乏」仍触发判定，由模型分辨是不是缺失判断

    decision = (await reviewer.review([RELAYED]))[0]

    # 检索片段不是完整全文，回查永远确认不了「缺失」；这句话本来也不是缺失判断
    assert decision.verdict == "supported" and decision.evidence_ids == ["e"]
    assert decision.fulltext_review["status"] == "source_statement" and judge.scans == 0
    assert judge.checks["u"]["status"] == "source_statement"


async def test_a_relayed_statement_cannot_pass_as_layout_or_without_an_excerpt():
    reviewer = SupportReviewer(
        Relaying("source_statement", "non_factual"), RELAYED_EVIDENCE, 50000,
        fulltext_corpus=snippet_corpus(), open_evidence=True,
    )
    decision = (await reviewer.review([RELAYED]))[0]

    assert decision.verdict == "unsupported"
    assert "须由所引摘录直接支持" in decision.reason


@pytest.mark.parametrize("open_evidence", [True, False])
async def test_an_unverifiable_absence_claim_comes_back_with_a_fix_that_can_pass(open_evidence):
    claim = SupportUnit("u", "该工作未报告推理时间 [1]。", kind="prose", citations=[1])
    reviewer = SupportReviewer(
        Relaying("absence"), RELAYED_EVIDENCE, 50000,
        fulltext_corpus=snippet_corpus(), open_evidence=open_evidence,
    )
    decision = (await reviewer.review([claim]))[0]

    assert decision.verdict == "uncertain"
    assert decision.reason.startswith("全文来源不完整或检查仍有不确定项")
    assert decision.reason.endswith(absence_fix(open_evidence))


# ---------------------------------------------------------------- 三方同一条写法


def unit_of(text):
    return SupportUnit("u", text, kind="prose", citations=[3])


def test_the_wording_each_role_is_told_to_use_is_the_wording_the_checker_accepts():
    # 开放检索：交代证据范围的分句不带引用，不触发全文回查；不单独成段（否则整段没有引用）
    assert "「本次核验的证据未给出……」" in absence_rule(True)
    assert "不单独成段" in absence_rule(True)
    scoped = "CCoT 报告了 35.26 dB [3]，本次核验的证据未给出二者共享的数据划分。"
    assert not requires_fulltext(unit_of(scoped), open_evidence=True)
    # 点名某篇文献的缺失判断仍要回查
    assert requires_fulltext(unit_of("该工作未报告推理时间 [3]。"), open_evidence=True)
    # 取得全文的任务：全文范围内的缺失判断，回查确认后这一写法即通过
    assert "「本次取得的全文文本中未见……」" in absence_rule(False)
    assert _FULLTEXT_WORDING.search("本次取得的全文文本中未见重复实验的方差报告 [3]。")
    # 两种任务都说明：来源自己指出的局限照原文转述
    assert all("照原文转述并引用该来源" in absence_rule(mode) for mode in (True, False))


def test_writer_prompt_carries_the_rule_for_its_kind_of_task():
    survey = compose_writer_prompt(get_template("litReview"), brief="", open_evidence=True)
    reading = compose_writer_prompt(get_template("paperRead"), brief="")

    assert absence_rule(True) in survey and absence_rule(False) not in survey
    assert absence_rule(False) in reading and absence_rule(True) not in reading
    assert SYNTHESIS_RULES in survey and SYNTHESIS_RULES in reading
    # 摘要按规范不带引用角标，归纳句规则不能反过来要求摘要带引用
    assert "摘要、对比、结论里重述" not in SYNTHESIS_RULES
    assert [rule.id for rule in hard_rules(open_evidence=True)] == [rule.id for rule in HARD_RULES]

    # 写作者按任务契约取规则；预览提示词（无契约）时综述与调研按开放检索
    assert absence_rule(True) in ResearchWriter().system_prompt(get_template("litReview"), None)


async def test_local_editor_gets_the_same_rule_instead_of_a_ban_on_it():
    from tests.test_prose_edit import BODY, Judge, reviewer

    class Recording(Judge):
        systems: list[str] = []

        async def parse(self, system, user, schema, **kwargs):
            if schema is ProseEdits:
                self.systems.append(system)
            return await super().parse(system, user, schema, **kwargs)

    llm = Recording()
    check = reviewer(llm)
    await repair_paragraphs(llm, check, BODY, await check.review(BODY))

    assert absence_rule(check.reviewer.open_evidence) in llm.systems[0]
    # 写作者被要求写「现有证据未给出」，修订者此前被禁止这样改
    assert "不能仅把" not in llm.systems[0]


def test_full_rewrite_is_told_to_leave_passed_paragraphs_alone():
    prompt = revision_prompt("## 分析\n\n正文 [1]。", Assessment(hard=["缺少章节：结论"]))
    assert "问题清单没有涉及的段落逐字保留" in prompt


# ---------------------------------------------------------------- 撤回收窄


POINTER = "## 结果\n\n已核验的固定段落 [1]。\n\nGamma 得分为 77 [1]。\n\n后续固定段落 [1]。\n"


class PointerJudge(test_prose_review.Judge):
    """对「Gamma」一段判支持，但指向的摘录里没有这个专名和数值。"""

    def __init__(self):
        super().__init__()
        self.offers: list[bool | None] = []

    async def parse(self, system, user, schema, **kwargs):
        if schema is ProseEdits:
            units = json.loads(user.split("【只修订以下段落】\n", 1)[1])["paragraphs"]
            self.offers.extend(unit.get("can_withdraw") for unit in units)
            return ProseEdits(edits=[
                {"unit_id": u["unit_id"], "replacement": "变量存在相关关系 [1]。"} for u in units
            ])
        return await super().parse(system, user, schema, **kwargs)


async def test_a_paragraph_the_verifier_supported_is_never_withdrawn():
    llm = PointerJudge()
    check = test_prose_review.reviewer(llm)
    record = await check.review(POINTER)
    failed = [d for d in record["decisions"] if d["verdict"] == "unsupported"]
    assert len(failed) == 1 and failed[0]["alignment_review"]["status"] == "fail"

    # 核验模型判的是「支持」，对不上的是摘录的指认：删正文不是处理办法
    assert withdraw_units(check, POINTER, record) is None
    await repair_paragraphs(llm, check, POINTER, record, allow_withdrawal=True)
    assert llm.offers == [False]

    # 同一段若还有无依据的数值，那是硬门，照常撤回
    removed = withdraw_units(
        check,
        POINTER,
        record,
        evidence_problems=[("Gamma 得分为 77 [1]。", "数字 77 在素材中找不到")],
    )
    assert removed is not None and "Gamma" not in removed[0]


# ---------------------------------------------------------------- 整篇重写不改坏已通过的段落


GOOD = "变量存在相关关系，不能据此证明因果关系 [1]。"
KEPT = "两个变量之间只观察到相关关系 [1]。"
BROKEN = "两个变量之间已经证明因果关系 [1]。"
BEFORE = f"## 分析\n\n{GOOD}\n\n{KEPT}\n"
AFTER = f"## 分析\n\n{GOOD}\n\n{BROKEN}\n\n## 结论\n\n相关关系成立 [1]。\n"


async def test_a_verified_paragraph_broken_by_a_rewrite_is_put_back():
    check = test_prose_review.reviewer(test_prose_review.Judge())
    before, after = await check.review(BEFORE), await check.review(AFTER)
    assert before["status"] == "pass" and after["status"] == "fail"

    restored, count = restore_verified(check, BEFORE, before, AFTER, after)

    # 只换回被改坏的那一段；重写新增的章节原样保留
    assert count == 1
    assert restored == f"## 分析\n\n{GOOD}\n\n{KEPT}\n\n## 结论\n\n相关关系成立 [1]。\n"
    assert (await check.review(restored))["status"] == "pass"


async def test_new_or_unrelated_failing_paragraphs_are_left_to_revision():
    check = test_prose_review.reviewer(test_prose_review.Judge())
    before = await check.review(BEFORE)
    # 新稿里未通过的是一段新内容，上一稿没有与它相似的已通过段落
    fresh = f"## 分析\n\n{GOOD}\n\n{KEPT}\n\n另有研究已经证明因果机制来自遗传 [1]。\n"
    assert restore_verified(check, BEFORE, before, fresh, await check.review(fresh)) is None
    # 相似的那一段在另一章节：不跨章节搬运
    moved = f"## 分析\n\n{GOOD}\n\n## 结论\n\n{BROKEN}\n"
    assert restore_verified(check, BEFORE, before, moved, await check.review(moved)) is None


class Rewriter(test_prose_review.Judge):
    def __init__(self, *bodies):
        super().__init__()
        self.bodies, self.prompts = list(bodies), []

    async def stream(self, system, user, **kwargs):
        self.prompts.append(user)
        yield self.bodies[min(len(self.prompts) - 1, len(self.bodies) - 1)]


async def test_writer_restores_verified_paragraphs_after_a_full_rewrite(settings):
    # 首稿缺「结论」一节，只能整篇重写；重写补上了章节，却顺手把通过核验的一段改成了因果断言
    model = Rewriter(BEFORE, AFTER)
    template = replace(
        get_template("autoResearch"),
        sections=tuple(
            section for section in get_template("autoResearch").sections
            if section.title in {"分析", "结论"}
        ),
        min_length=0,
    )
    ctx = RunContext(llm=model, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    body, log = await ResearchWriter()._write_checked(
        Blackboard(query="q", results=test_prose_review.findings()),
        ctx,
        template,
        None,
        "material",
        {"https://a.com": 1},
        policy=QualityPolicy(max_revisions=1, register_check=False, require_limitations=False),
        min_citations=1,
        require_corroboration=False,
    )
    categories = [event.data.get("category") for event in ctx.tracer.events if event.data]

    assert len(model.prompts) == 2 and "verified_restored" in categories
    assert KEPT in body and BROKEN not in body and "## 结论" in body
    assert log.stop_reason == "passed" and not log.remaining and not log.withdrawn


def test_decision_schema_sent_to_the_verifier_only_adds_optional_sentence_lists():
    # 程序侧记录不进输出格式；2026-11-22 起核验者可另外逐字指出分析句与无依据的原句，两项均可省略
    schema = SupportDecision.model_json_schema()
    assert set(schema["properties"]) == {
        "unit_id", "verdict", "evidence_ids", "reason", "analysis", "unsupported_text",
    }
    assert set(schema["required"]) == {"unit_id", "verdict", "reason"}


# ---------------------------------------------------------------- 取证覆盖局限与对比


async def test_planner_learns_which_evidence_the_deliverable_needs(settings):
    from deep_research.agents.planner import Planner
    from deep_research.models import ResearchPlan
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, build_contract
    from tests.fakes import FakeLLM

    class Capture(FakeLLM):
        prompts: list[str] = []

        async def parse(self, system, user, schema, **kwargs):
            if schema is ResearchPlan:
                self.prompts.append(user)
            return await super().parse(system, user, schema, **kwargs)

    template = get_template("litReview")
    scratch = {
        CONTRACT_SCRATCH_KEY: build_contract(template, "快照光谱成像重建方法综述").model_dump(
            mode="json"
        )
    }
    llm = Capture()
    ctx = RunContext(llm=llm, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)

    await Planner().step(Blackboard(query="快照光谱成像重建方法综述", scratch=scratch), ctx)
    await Planner().step(Blackboard(query="普通研究问题"), ctx)

    # 规划者此前不知道交付物有「方法对比」「开放问题」，子问题只覆盖现状与方法
    assert "交付物的取证需要" in llm.prompts[0] and template.evidence_needs in llm.prompts[0]
    assert "来源自己指出的局限" in template.evidence_needs
    # 没有任务契约的普通研究不加这一段
    assert "交付物的取证需要" not in llm.prompts[1]


def test_extractor_is_asked_for_limitations_and_comparisons_the_source_states():
    from deep_research.agents.researcher import SYSTEM

    assert "局限、失效情形或适用条件、与其他方法的比较结论" in SYSTEM
    assert "原文没有写的局限或比较不要推断" in SYSTEM
