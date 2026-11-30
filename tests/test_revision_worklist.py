"""整篇重写的返工清单：每条写明位置 / 原文 / 问题 / 改法，原文是出问题的那一句。

此前逐段核验条目只附段落前 100 字，长段落里出问题的句子常不在其中；返工清单又是一行
纯文字，写作者分不清哪是问题、哪是改法，往往整段换说法，把已获支持的内容也改掉。
"""

from __future__ import annotations

from deep_research.workbench.prose_review import issue_line, problem_excerpt
from deep_research.workbench.revision import Assessment, revision_prompt
from deep_research.workbench.support import SupportDecision, SupportUnit

HEAD = "压缩光谱成像以编码孔径调制入射光，再由色散元件把不同波长错位叠加到探测器上 [1]。"
LONG = (
    HEAD
    + "这一设计让单次曝光即可获得三维数据立方体的二维投影，重建依赖先验与优化算法，"
    "而先验的形式决定了重建在噪声与压缩比变化时的稳定程度 [1]。"
    + "深度展开网络 DAUHST 在 KAIST 仿真数据上达到 38.36 dB 的 PSNR [2]。"
)
UNIT = SupportUnit("u", LONG, citations=[1, 2])
PREVIOUS = f"## 引言\n\n开头一段 [1]。\n\n## 方法对比\n\n首段 [1]。\n\n{LONG}\n"


def decision(reason: str, **extra) -> SupportDecision:
    return SupportDecision(unit_id="u", verdict="unsupported", reason=reason, **extra)


def test_excerpt_is_the_sentence_the_reason_talks_about_not_the_paragraph_head():
    assert len(LONG) > 100 and "DAUHST" not in LONG[:100]
    excerpt = problem_excerpt(UNIT, decision("所引摘录没有给出 DAUHST 的 PSNR 数值"))
    assert excerpt.startswith("深度展开网络 DAUHST") and HEAD[:20] not in excerpt


def test_excerpt_prefers_verifier_fragments_then_mechanical_mismatch():
    fragment = "重建依赖先验与优化算法"
    pointed = decision("无依据", unsupported_text=[fragment])
    assert problem_excerpt(UNIT, pointed) == fragment
    aligned = decision(
        "摘录对不上",
        alignment_review={
            "status": "fail",
            "sentences": [{"excerpt": "深度展开网络 DAUHST 在 KAIST", "missing_numbers": ["38.36"],
                           "citations": [2]}],
        },
    )
    assert problem_excerpt(UNIT, aligned) == "深度展开网络 DAUHST 在 KAIST"


def test_unlocatable_problems_fall_back_to_a_truncated_head_without_brackets():
    unit = SupportUnit("u", "（注）" + LONG, citations=[1, 2])
    excerpt = problem_excerpt(unit, decision("与证据不符"))
    assert len(excerpt) <= 100 and excerpt.startswith("〈注〉")
    # 括注里没有括号，返工清单能把原文与理由分开
    assert "（" not in excerpt and "）" not in excerpt


def test_worklist_item_has_position_excerpt_problem_and_fix():
    issue = issue_line(9, UNIT, decision("所引摘录没有给出 DAUHST 的 PSNR 数值"))
    prompt = revision_prompt(PREVIOUS, Assessment(hard=[issue])).split("## 上一版全文")[0]
    assert "第 9 行" not in prompt
    assert "- 位置：「方法对比」一节第 2 段" in prompt
    assert "原文：「深度展开网络 DAUHST 在 KAIST 仿真数据上达到 38.36 dB 的 PSNR [2]」" in prompt
    assert "问题：所引摘录没有给出 DAUHST 的 PSNR 数值" in prompt
    assert "改法：只改这一句" in prompt


def test_verifier_pointed_sentences_are_listed_once_with_their_fix():
    fragment = "重建依赖先验与优化算法"
    issue = issue_line(9, UNIT, decision("该句无依据", unsupported_text=[fragment]))
    prompt = revision_prompt(PREVIOUS, Assessment(hard=[issue])).split("## 上一版全文")[0]
    assert f"原文：「{fragment}」" in prompt and prompt.count(fragment) == 1
    assert "问题：该句无依据" in prompt
    assert "改法：段内其余内容已获支持，只改或删这些句子" in prompt
    assert "「方法对比」一节第 2 段" in prompt


def test_fix_already_in_the_reason_is_split_out_not_invented():
    reason = (
        "所选摘录缺少对应句中的数值或专名：「深度展开网络 DAUHST 在 KAIST」一句的 38.36 "
        "没有出现在所引 [2] 的摘录原文里。DAUHST 见于 [3] 的摘录，可改引或补引。"
        "请改引原文含有这些专名或数值的素材，或删去、改写它们"
    )
    aligned = decision(
        reason,
        alignment_review={
            "status": "fail",
            "sentences": [{"excerpt": "深度展开网络 DAUHST 在 KAIST", "missing_numbers": ["38.36"],
                           "citations": [2]}],
        },
    )
    prompt = revision_prompt(PREVIOUS, Assessment(hard=[issue_line(9, UNIT, aligned)]))
    head = prompt.split("## 上一版全文")[0]
    assert "问题：所选摘录缺少对应句中的数值或专名" in head
    assert "改法：DAUHST 见于 [3] 的摘录，可改引或补引。请改引" in head
    # 理由里已逐字带着这句原文，不再单列「原文」
    assert "原文：" not in head
    assert "「方法对比」一节第 2 段" in head


def test_deterministic_check_items_get_position_and_category_fix():
    issue = "这一段没有任何引用角标：「首段没有引用的一句话…」"
    head = revision_prompt(
        "## 方法对比\n\n首段没有引用的一句话，后面还有内容。\n", Assessment(hard=[issue])
    ).split("## 上一版全文")[0]
    assert "- 位置：「方法对比」一节第 1 段" in head
    assert "问题：这一段没有任何引用角标" in head and "改法：补上支持这一段" in head


def test_worklist_stays_bounded():
    issues = [
        issue_line(i, UNIT, decision(f"第 {i} 条：所引摘录没有给出 DAUHST 的数值" + "说明" * 60))
        for i in range(40)
    ]
    head = revision_prompt(PREVIOUS, Assessment(hard=issues)).split("## 上一版全文")[0]
    assert head.count("- 位置：") <= 20
    assert "条问题未列出" in head
    assert len(head) < 9000
