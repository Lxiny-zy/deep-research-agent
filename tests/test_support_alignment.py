import json
from copy import deepcopy
from dataclasses import asdict

import pytest

from deep_research.bibliography import build_bibliography
from deep_research.models import ResearchResult
from deep_research.workbench.citation_binding import bind_review
from deep_research.workbench.prose_review import ProseReviewer
from deep_research.workbench.support import (
    SupportDecision,
    SupportDecisions,
    SupportReviewer,
    SupportUnit,
    digest,
)
from deep_research.workbench.support_alignment import numeric_fact
from tests.fakes import verified_finding


class SelectedJudge:
    def __init__(self, ids):
        self.ids = ids

    async def parse(self, system, user, schema, **kwargs):
        data = json.loads(user)
        return SupportDecisions(decisions=[
            SupportDecision(
                unit_id=u["id"], verdict="supported", evidence_ids=self.ids, reason="fake"
            )
            for u in data["units"]
        ])


def item(key, quote, citation=1, statement=""):
    return dict(
        id=key, citation=citation, quote=quote, statement=statement, source=f"url-{citation}"
    )


@pytest.mark.parametrize("wrong", [False, True])
async def test_cited_coordinated_list_anchors_each_assertion_separately(wrong):
    text = "CASSI 退化模型、MAP/HQS 推导、参数估计器结构与迭代方案均有明确描述 [1]。"
    evidence = [
        item("model", "Beta uses another measurement model." if wrong
             else "CASSI measurement model."),
        item("derivation", "MAP uses HQS to split the two subproblems."),
        item("structure", r"It consists of $conv1\times1$ and three fully connected layers."),
        item("iteration", r"$(\alpha,\beta)=\mathcal{E}(y,\Phi)$ defines the iteration."),
    ]
    reviewer = SupportReviewer(SelectedJudge([e["id"] for e in evidence]), evidence, 50000)
    decision = (await reviewer.review([SupportUnit("u", text, citations=[1])]))[0]
    assert (decision.verdict == "supported") == (not wrong)


@pytest.mark.parametrize("value", [90, 91])
async def test_coordinated_list_does_not_lend_numbers_between_named_methods(value):
    text = f"Alpha 得分为95、Beta 得分为{value}、两者的训练结构均有记录 [1]。"
    evidence = [item("a", "Alpha score 95."), item("b", "Beta score 90."),
                item("structure", "The training uses two layers.")]
    reviewer = SupportReviewer(SelectedJudge([e["id"] for e in evidence]), evidence, 50000)
    decision = (await reviewer.review([SupportUnit("u", text, citations=[1])]))[0]
    assert (decision.verdict == "supported") == (value == 90)


@pytest.mark.parametrize("verdict", ["supported", "unsupported"])
@pytest.mark.parametrize("malformed_ids", [False, True])
async def test_resolved_legacy_anchor_failure_requires_a_fresh_semantic_judgement(
    verdict, malformed_ids,
):
    text = "CASSI 退化模型、MAP/HQS 推导、参数估计器结构均有明确描述 [1]。"
    evidence = [item("model", "CASSI measurement model."),
                item("derivation", "MAP uses HQS to split the two subproblems."),
                item("structure", "The estimator consists of three fully connected layers.")]
    original_reviewer = ProseReviewer(SelectedJudge([e["id"] for e in evidence]), evidence,
                                     50000, source_version="frozen")
    record = await original_reviewer.review(text)
    assert record["status"] == "pass"
    legacy = deepcopy(record)
    legacy["status"] = "fail"
    legacy["issues"] = ["旧逐句锚点规则未通过"]
    legacy["decisions"][0].update(verdict="unsupported", evidence_ids=[], reason="旧锚点问题",
        alignment_review={"status": "fail", "code": "selected_excerpt_missing_anchor",
                          "selected_evidence_ids": [e["id"] for e in evidence]})
    if malformed_ids:
        legacy["decisions"][0]["alignment_review"]["selected_evidence_ids"] = [{"id": "model"}]
    frozen = deepcopy(legacy)

    class FreshJudge(SelectedJudge):
        calls = 0

        async def parse(self, system, user, schema, **kwargs):
            self.calls += 1
            result = await super().parse(system, user, schema, **kwargs)
            for decision in result.decisions:
                decision.verdict = verdict
                if verdict == "unsupported":
                    decision.evidence_ids = []
                    decision.reason = "当前语义核验仍拒绝"
            return result

    judge = FreshJudge([e["id"] for e in evidence])
    current = ProseReviewer(judge, evidence, 50000, source_version="frozen")
    assert current.prime(text, legacy)
    checked = await current.review(text)
    assert judge.calls == (0 if malformed_ids else 1)
    assert checked["decisions"][0]["verdict"] == ("unsupported" if malformed_ids else verdict)
    assert legacy == frozen


@pytest.mark.parametrize("text, evidence, selected", [
    ("Alpha 得分为 95 [1]。", [item("a", "Alpha score 90"), item("b", "Alpha score 95")], ["a"]),
    ("Alpha 得分为 95 [1]。", [item("a", "Alpha score 90", statement="Alpha 得分为95")], ["a"]),
    (
        "Alpha 得分为 95 [1]。",
        [item("a", "Alpha score 95"), item("b", "Beta latency 30")], ["a", "b"],
    ),
    ("Alpha 使用稀疏编码 [1]。", [item("a", "Beta uses convolution")], ["a"]),
    ("Alpha 得分95 [1]。", [item("a", "Beta score 95")], ["a"]),
    ("Alpha 得分95。 [1]", [item("a", "Beta score 95")], ["a"]),
    (
        "Alpha scored 95 [1]. The result is discussed [1].",
        [item("a", "Beta score 95")], ["a"],
    ),
    (
        "Alpha uses spectral attention. [1][2]",
        [item("a", "Alpha uses spectral attention."), item("b", "Beta uses spatial filters.", 2)],
        ["a", "b"],
    ),
    (
        "Alpha 得分为95 [1]。Beta 得分为90 [2]。",
        [item("a", "Alpha score 90"), item("b", "Beta score 95", 2)], ["a", "b"],
    ),
    (
        "Alpha 得分为95 [1]，Beta 得分为90 [2]。",
        [item("a", "Alpha score 90"), item("b", "Beta score 95", 2)], ["a", "b"],
    ),
    (
        "Alpha scored 95 [1] while Beta scored 90 [2].",
        [item("a", "Alpha score 90"), item("b", "Beta score 95", 2)], ["a", "b"],
    ),
    (
        "Alpha 得分95 [1]而Beta 得分90 [2]。",
        [item("a", "Alpha score 90"), item("b", "Beta score 95", 2)], ["a", "b"],
    ),
    # 科学计数的底数 10 不是论文写出的数值
    ("Alpha 的学习率降为 10 [1]。", [item("a", "Alpha uses a rate of $4\\times10^{-4}$.")], ["a"]),
    ("Alpha 有 7 个分支 [1]。", [item("a", "Alpha has three-four stages.")], ["a"]),
])
async def test_optimistic_verdict_cannot_bind_unrelated_evidence(text, evidence, selected):
    reviewer = SupportReviewer(SelectedJudge(selected), evidence, 50000)
    decisions = await reviewer.review([
        SupportUnit("u", text, citations=[1, 2] if "[2]" in text else [1])
    ])
    assert decisions[0].verdict == "unsupported"
    assert not decisions[0].evidence_ids


@pytest.mark.parametrize("text, quote", [
    ("Alpha 得分95 [1]。", "Alpha score 95.0"),
    ("Alpha 增量为 95-90=5 [1]。", "Alpha scores 95 and 90"),
    ("Alpha 误差为1e-3 [1]。", "Alpha error 0.001"),
    ("如表2所示，Alpha 使用稀疏编码 [1]。", "Alpha uses sparse coding"),
    ("变量相关 [1]。", "The variables are correlated."),
    ("Performance improved [1].", "The results improve."),
    ("Accuracy improved [1].", "Classification performance improved."),
    ("Training remains stable [1].", "Optimization remains stable."),
    ("## 3. Alpha 的结果 [1]", "Alpha results"),
    ("Paragraph 20", "Some original text."),
    ("Alpha error is $10^{-3}$ [1].", "Alpha error is 0.001."),
    ("Alpha error is $1 \\times 10^{-3}$ [1].", "Alpha error is 1e-3."),
    # 线上精读的原句：论文用英文数词和 $conv3\times3$ 写出同一数值
    (
        "真实实验使用由 CASSI 系统采集的 5 个真实 HSI 进行测试 [1]。",
        "Five real HSIs collected by the CASSI system are used for testing.",
    ),
    (
        "Alpha 的估计器含一个带步长的 $3\\times3$ 卷积与三个全连接层 [1]。",
        "Alpha consists of a $conv1\\times1$, a strided $conv3\\times3$, and three fully"
        " connected layers.",
    ),
    ("Alpha 的光谱维共 28 个波段 [1]。", "Alpha keeps twenty-eight spectral bands."),
    ("Alpha 共采集 5 个场景 [1]。", "Alpha 共采集五个场景。"),
    # 线上精读的原句：LaTeX 源码把科学计数法拆进三段行内公式
    (
        "Alpha 的初始学习率为 $4\\times10^{-4}$ [1]。",
        "The initial learning rate is 4$\\times$10$^{-4}$.",
    ),
    # 线上派生幻灯片：原文写复数 HSIs，正文写 HSI
    (
        "端到端方法直接学习压缩图像到 HSI 的映射 [1]。",
        "Deep learning based methods learning the mappings between the compressive images"
        " and the HSIs directly achieved much better results.",
    ),
])
async def test_alignment_preserves_supported_values_arithmetic_and_translated_prose(text, quote):
    reviewer = SupportReviewer(SelectedJudge(["a"]), [item("a", quote)], 50000)
    decision = (await reviewer.review([SupportUnit("u", text, citations=[1])]))[0]
    assert decision.verdict == "supported"


async def test_multiple_sentences_can_each_use_their_own_selected_excerpt():
    reviewer = SupportReviewer(SelectedJudge(["a", "b"]), [
        item("a", "Alpha uses spectral attention."),
        item("b", "Beta uses spatial filters.", 2),
    ], 50000)
    unit = SupportUnit(
        "slide", "Alpha uses spectral attention. Beta uses spatial filters.", citations=[1, 2]
    )
    decision = (await reviewer.review([unit]))[0]
    assert decision.verdict == "supported"
    assert decision.evidence_ids == ["a", "b"]


async def test_forged_stored_pass_cannot_seed_cache_or_bind_export():
    url = "https://example.org/paper"
    results = [ResearchResult(sub_question="q", findings=[
        verified_finding("Alpha 得分90", url, "Alpha score 90"),
        verified_finding("Alpha 得分95", url, "Alpha score 95"),
    ])]
    checker = ProseReviewer.research(None, results, {url: 1}, 50000)
    good_id, bad_id = checker.evidence[1]["id"], checker.evidence[0]["id"]
    checker.reviewer.llm = SelectedJudge([good_id])
    body = "Alpha 得分95 [1]。"
    record = await checker.review(body)
    assert record["status"] == "pass"
    forged = deepcopy(record)
    for d in forged["decisions"]:
        d["evidence_ids"] = [bad_id]
    assert checker.check(body, forged)[1]
    checker.reviewer.cache.clear()
    checker.prime(body, forged)
    assert not checker.reviewer.cache
    catalog = build_bibliography(body, [url], results[0].findings)
    assert not bind_review(catalog, checker, body, forged)
    assert not catalog.occurrences


@pytest.mark.parametrize("body", [
    "Alpha 得分95 [1]。",
    "Alpha 得分95 [1]，建议复测。",
    "建议复测，Alpha 得分95 [1]。",
    "Alpha 得分95，建议复测 [1]。",
    "We recommend replication, Alpha scored 95 [1].",
    "Alpha scored 95. [1]",
])
async def test_numeric_fact_cannot_be_relabelled_non_factual_in_old_record(body):
    url = "https://example.org/paper"
    results = [ResearchResult(sub_question="q", findings=[
        verified_finding("Alpha 得分95", url, "Alpha score 95"),
    ])]
    checker = ProseReviewer.research(None, results, {url: 1}, 50000)
    checker.reviewer.llm = SelectedJudge([checker.evidence[0]["id"]])
    record = await checker.review(body)
    assert record["status"] == "pass"
    for decision in record["decisions"]:
        decision.update(verdict="non_factual", evidence_ids=[])
    assert checker.check(body, record)[1]
    checker.reviewer.cache.clear()
    checker.prime(body, record)
    assert not checker.reviewer.cache
    catalog = build_bibliography(body, [url], results[0].findings)
    assert not bind_review(catalog, checker, body, record)


@pytest.mark.parametrize("body", [
    "建议复测95次 [1]。",
    "是否达到95分 [1]？",
    "如果样本数为95 [1]。",
    "主观评分：95 [1]。",
    "We recommend 95 trials [1].",
    "Should Alpha reach 95 [1]?",
])
def test_proposals_and_questions_are_not_forced_into_numeric_facts(body):
    assert not numeric_fact(body)


@pytest.mark.parametrize("ids", [[], ["missing"], ["outside"]])
async def test_cached_support_with_invalid_evidence_is_rejudged(ids):
    evidence = [item("a", "The variables correlate"), item("outside", "The variables correlate", 2)]
    reviewer = SupportReviewer(SelectedJudge(["a"]), evidence, 50000)
    unit = SupportUnit("u", "变量相关 [1]。", citations=[1])
    key = digest([asdict(unit), evidence[:1]])
    reviewer.cache[key] = SupportDecision(
        unit_id="u", verdict="supported", evidence_ids=ids, reason="historical"
    )
    decision = (await reviewer.review([unit]))[0]
    assert decision.verdict == "supported"
    assert decision.evidence_ids == ["a"]
    assert decision.reason != "historical"


async def _judged(text, evidence, ids, *, kind="claim"):
    reviewer = SupportReviewer(SelectedJudge(ids), evidence, 50000)
    unit = SupportUnit("u", text, kind=kind, citations=sorted({e["citation"] for e in evidence}))
    return (await reviewer.review([unit]))[0]


async def test_excerpt_extracted_for_an_entity_anchors_that_name():
    # 线上课题调研：论文原文写 "The network ..."，发现的实体才是 DAUNet
    quote = "The network introduces an adaptive parameter estimation strategy."
    own = {**item("a", quote), "entity": "DAUNet"}
    other = {**item("a", quote), "entity": "FlowNet"}
    text = "DAUNet 引入自适应参数估计策略 [1]。"
    assert (await _judged(text, [own], ["a"])).verdict == "supported"
    assert (await _judged(text, [other], ["a"])).verdict == "unsupported"
    assert (await _judged(text, [item("a", quote)], ["a"])).verdict == "unsupported"
    # 实体只锚定专名：摘录没有的数值仍被拦下
    assert (await _judged("DAUNet 提升 3 dB [1]。", [own], ["a"])).verdict == "unsupported"
    # 摘录点名别的方法时，实体一致的发现才算数
    named = {**item("a", "Beta introduces parameter estimation."), "entity": "Beta"}
    assert (await _judged(text, [named], ["a"])).verdict == "unsupported"


async def test_table_cell_row_label_and_value_are_one_statement():
    from deep_research.workbench.tables import RenderedTable, TableBlock, _unit

    rendered = RenderedTable(TableBlock(id="t1", title="表 1"))
    _unit(rendered, "Ours", "PSNR", "37.92 dB", ["a"], [1])
    unit = rendered.units[0]
    quote = "The proposed network achieves 37.92 dB PSNR."
    reviewer = SupportReviewer(SelectedJudge(["a"]), [item("a", quote)], 50000)
    assert (await reviewer.review([unit]))[0].verdict == "supported"


async def test_excerpt_for_an_unnamed_sentence_need_not_carry_a_sibling_sentences_name():
    # 线上结论段：同一来源的两条摘录各支持一句，不应要求两条都含第一句的专名
    evidence = [
        item("a", "Alpha networks unroll iterative optimization."),
        item("b", "Inaccurate priors lead to uncontrollable reconstruction."),
    ]
    text = "Alpha 网络把迭代优化展开为可学习网络 [1]。先验不准确会导致重建不可控 [1]。"
    assert (await _judged(text, evidence, ["a", "b"])).verdict == "supported"


async def test_unnamed_sentence_cannot_hide_a_subject_mismatch_in_a_named_one():
    decision = await _judged(
        "Alpha 得分为 95 [1]。该结果来自仿真数据 [1]。", [item("b", "Beta score 95")], ["b"]
    )
    assert decision.verdict == "unsupported"
    assert decision.alignment_review["unanchored_evidence_ids"] == ["b"]


async def test_chinese_method_family_is_anchored_by_its_english_name_only():
    text = "在 CASSI 中，深度展开网络保持了可解释性 [1]。"
    same = [item("a", "Deep unfolding networks keep interpretability grounded in optimization.")]
    assert (await _judged(text, same, ["a"])).verdict == "supported"
    other = [item("a", "Plug-and-play priors rely on pretrained denoisers.")]
    assert (await _judged(text, other, ["a"])).verdict == "unsupported"


async def test_uncited_summary_needs_an_anchored_excerpt_for_each_named_sentence():
    text = "在 CASSI 中，深度展开网络结合物理模型与学习。泛化能力受训练数据影响。"
    family = item("a", "Deep unfolding networks combine physics and learning.", 1)
    data = item("b", "Learning-based methods depend on the training data.", 2)
    assert (await _judged(text, [family, data], ["a", "b"], kind="summary")).verdict == "supported"
    decision = await _judged(text, [family, data], ["b"], kind="summary")
    assert decision.verdict == "unsupported"


def test_single_letter_entity_is_not_found_inside_ordinary_words():
    from deep_research.workbench.support_alignment import _names

    evidence = [dict(item("a", "A coverage 0.908"), entity="A")]
    assert _names("coverage：0.908", evidence) == set()
    assert _names("A；coverage：0.908", evidence) == {"a"}


_LEDGER_EVIDENCE = [
    {"id": "ledger", "citation": 0, "quote": '{"n_pairs": 12, "mean_difference": 0.765}'}
]


@pytest.mark.parametrize(
    "text",
    [
        # 第四轮线上数据分析（a429f6bb）第 48 行原句
        r"$$d_i = \text{proposed\_psnr}_i - \text{baseline\_psnr}_i,\quad i = 1,\dots,12$$",
        r"$$d_i = x_i - y_i,\quad i = 1, \ldots, 12$$",
        r"对 $i=1,2,\dots,12$ 求和",
    ],
)
def test_index_range_start_is_notation_not_a_value(text):
    from deep_research.workbench.support_alignment import alignment_issue

    assert alignment_issue(text, [0], ["ledger"], _LEDGER_EVIDENCE) is None


@pytest.mark.parametrize(
    ("text", "missing"),
    [
        (r"共 13 个配对 $i = 1,\dots,13$", "13"),
        ("第 1 个场景的差值为 0.9", "0.9"),
    ],
)
def test_index_range_upper_bound_and_plain_values_still_need_support(text, missing):
    from deep_research.workbench.support_alignment import alignment_issue

    issue = alignment_issue(text, [0], ["ledger"], _LEDGER_EVIDENCE)
    assert issue is not None and missing in issue


def test_masked_formula_at_sentence_start_keeps_citations():
    # 第四轮线上精读（7a04dc52）：公式核验遮盖整段公式后，句首留下长串空白，
    # Markdown 把整句当作缩进代码块，[4] 被当成数值
    from deep_research.workbench.support_alignment import alignment_issue

    evidence = [{"id": "e", "citation": 4, "quote": "HST uses 3 stages"}]
    padded = " " * 40 + "进入分支，建模非局部依赖 [4]。"
    assert alignment_issue(padded, [4], ["e"], evidence) is None
    issue = alignment_issue(" " * 40 + "进入 7 个分支 [4]。", [4], ["e"], evidence)
    assert issue is not None and "7" in issue


async def test_uncited_layout_lines_do_not_block_revision_when_evidence_overflows():
    # 第四轮线上幻灯片（af771ca4）：527 条发现，未标引用的标题默认对照全部证据，
    # 超过核验容量后整份正文被判为不可修订
    from deep_research.workbench.prose_review import can_revise

    class Small:
        input_capacity_chars = 3000
        enforced_input_capacity_chars = 3000

        async def parse(self, *args, **kwargs):
            raise AssertionError("overflowing units must not be sent")

    evidence = [
        {"id": f"e{n}", "citation": 1, "quote": "Unfolding networks " * 20, "source": "u"}
        for n in range(20)
    ]
    reviewer = SupportReviewer(Small(), evidence, 3000)
    units = [
        SupportUnit("h", "## 6. 关键结果（一）：精度与开销的权衡", kind="summary", citations=[1]),
        SupportUnit("t", "### 表 1 消融（3 个展开阶段）", kind="summary", citations=[1]),
        SupportUnit("c", "展开网络更快 [1]。", kind="prose", citations=[1]),
    ]
    decisions = {d.unit_id: d for d in await reviewer.review(units)}
    assert decisions["h"].verdict == "non_factual"
    assert decisions["t"].verdict == "uncertain" and "补上具体引用角标" in decisions["t"].reason
    assert decisions["c"].reason.startswith("完整证据超过核验模型输入容量")
    assert can_revise([decisions["h"], decisions["t"]])
    assert not can_revise([decisions["c"]])
