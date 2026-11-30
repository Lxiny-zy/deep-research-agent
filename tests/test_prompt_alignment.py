"""写作者、局部修订者、核验者、抽取者对同一句话的要求一致（提示词与核验口径同源）。

线上审计：未通过段落约三分之一是核验判支持、程序逐句比对摘录对不上；约四分之一是三个角色对
同一类表述的要求互相矛盾。这里锁定的是「各角色拿到同一条规则」与「规则与程序判定同一个开关」，
不锁定具体措辞。
"""

from __future__ import annotations

from deep_research.agents.researcher import SYSTEM as EXTRACTION_SYSTEM
from deep_research.prompting import (
    REPORT_ANALYSIS_RULE,
    STRICT_ANALYSIS_RULE,
    SYNTHESIS_RULES,
    VERBATIM_RULE,
    absence_rule,
    accepts_report_analysis,
    role_prompt_parts,
    synthesis_rules,
)
from deep_research.workbench import support
from deep_research.workbench.contract import build_contract
from deep_research.workbench.prose_edit import ProseEdits, repair_paragraphs
from deep_research.workbench.prose_review import ProseReviewer
from deep_research.workbench.quality import QualityPolicy
from deep_research.workbench.templates import get_template
from deep_research.workbench.writers import PaperReader, ResearchWriter, SlideWriter
from deep_research.workbench.writing_prompt import HARD_RULES, compose_writer_prompt, hard_rules
from tests.fakes import FakeLLM


def _template(key: str):
    template = get_template(key)
    assert template is not None
    return template


def _contract(key: str, *, accept_analysis: bool | None):
    quality = QualityPolicy(accept_analysis=bool(accept_analysis)).model_dump()
    contract = build_contract(_template(key), "高光谱压缩成像重建方法的研究进展", quality=quality)
    if accept_analysis is None:
        # 旧任务冻结的策略里没有这一项
        frozen = {k: v for k, v in contract.quality.items() if k != "accept_analysis"}
        contract = contract.model_copy(update={"quality": frozen})
    return contract


# ---------------------------------------------------------------- 逐字比对口径


def test_writer_and_local_editor_get_the_same_sentence_level_rule():
    v2 = compose_writer_prompt(_template("paperRead"), brief="")
    assert VERBATIM_RULE in v2
    # 局部修订者此前没有这条：换说法改写被退回的句子时常改掉专名、并入别的素材的数字
    assert VERBATIM_RULE in repair_rules()
    # 不走 v2 组装的提示（legacy 变体、幻灯片）也是同一条
    assert VERBATIM_RULE in SlideWriter().system_prompt(_template("slides"), None)


def test_verifier_is_told_how_its_selection_is_checked_afterwards():
    # 核验者选 evidence_ids 的口径与程序逐句机械复核一致，减少「判支持、摘录对不上」与补问
    assert "按引用角标与句号切分句子逐句复核所选证据" in support._SYSTEM
    assert "与各句都对不上的证据不要列入" in support._SYSTEM


def test_the_open_evidence_gap_wording_writers_use_is_one_the_verifier_accepts():
    sentence = absence_rule(True).split("「", 1)[1].split("」", 1)[0].rstrip("…")
    assert sentence == "本次核验的证据未给出"
    assert f"‘{sentence}……’" in support._SYSTEM


# ---------------------------------------------------------------- 分析句与核验策略同一开关


def test_analysis_switch_is_the_one_the_verifier_reads():
    on = _contract("litReview", accept_analysis=True)
    off = _contract("litReview", accept_analysis=False)
    legacy = _contract("litReview", accept_analysis=None)
    assert accepts_report_analysis(on) is True
    assert accepts_report_analysis(off) is False
    assert accepts_report_analysis(legacy) is False
    assert accepts_report_analysis(None) is False
    for contract in (on, off, legacy):
        checker = ProseReviewer(FakeLLM(), [], 50_000, source_version="v", contract=contract)
        assert checker.reviewer.accept_analysis is accepts_report_analysis(contract)


def test_writer_is_not_invited_to_write_analysis_the_verifier_will_reject():
    template = _template("litReview")
    on = ResearchWriter().system_prompt(template, _contract("litReview", accept_analysis=True))
    off = ResearchWriter().system_prompt(template, _contract("litReview", accept_analysis=False))

    assert REPORT_ANALYSIS_RULE in on and STRICT_ANALYSIS_RULE not in on
    assert STRICT_ANALYSIS_RULE in off and REPORT_ANALYSIS_RULE not in off
    # 归纳句的事实要求两种口径都在
    assert SYNTHESIS_RULES in on and SYNTHESIS_RULES in off
    # 默认组装（策略接受分析）与 HARD_RULES 一致；只换分析句这一条
    assert hard_rules() == HARD_RULES
    strict = hard_rules(accept_analysis=False)
    assert [rule.id for rule in strict] == [rule.id for rule in HARD_RULES]
    changed = [a.id for a, b in zip(strict, HARD_RULES, strict=True) if a.text != b.text]
    assert changed == ["synthesis"]


async def test_local_editor_gets_the_analysis_rule_matching_its_verifier():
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

    system = llm.systems[0]
    assert synthesis_rules(check.reviewer.accept_analysis) in system
    assert VERBATIM_RULE in system


# ---------------------------------------------------------------- 缺失类表述：旧提示与幻灯片


def test_legacy_and_slide_prompts_use_the_shared_absence_wording(monkeypatch):
    monkeypatch.setenv("DR_PROMPT_VARIANT", "legacy")
    survey = ResearchWriter().system_prompt(_template("litReview"), None)
    reading = PaperReader().system_prompt(_template("paperRead"), None)
    slides = SlideWriter().system_prompt(
        _template("slides"), _contract("slides", accept_analysis=True)
    )

    assert absence_rule(True) in survey
    assert absence_rule(False) in reading
    assert absence_rule(True) in slides and REPORT_ANALYSIS_RULE in slides
    # 此前旧提示要求另一种写法，与局部修订者、核验退回的改法不一致
    for prompt in (survey, reading, slides):
        assert "缺口须准确表述为「现有证据不足以确认" not in prompt


# ---------------------------------------------------------------- F34：陈述不超出引句


def test_extractor_keeps_statements_within_their_quotes():
    assert "statement 不超出 evidence_quote" in EXTRACTION_SYSTEM
    assert "原样进入报告对照表的单元格" in EXTRACTION_SYSTEM
    # 角色卡片预览与实际抽取提示同样带上
    assert "statement 不超出 evidence_quote" in role_prompt_parts("research")[
        "effective_system_prompt"
    ]


def repair_rules() -> str:
    from deep_research.workbench import prose_edit

    return prose_edit._SYSTEM
