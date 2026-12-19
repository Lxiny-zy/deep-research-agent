"""User-named deliverables are independent of the template's default headings."""

import pytest

from deep_research.workbench.contract import TaskContract, build_contract
from deep_research.workbench.templates import get_template
from tests.test_content_revision import service as service

SC60_REQUEST = (
    "精读所附 DAUHST 完整论文，用中文形成有原文依据的精读结论报告。"
    "提炼贡献、可借鉴的设计、适用边界与待验证问题；未核实内容不能写成论文缺陷或普遍结论。"
)
SC32_REQUEST = (
    "仅根据上传的 MST、DGSMP、MST++ 三篇论文，写一份中文主题综述。"
    "对比表应覆盖三篇论文，写清输入与任务、核心机制、实验条件及证据。"
)
SC82_REQUEST = (
    "查阅公开学术文献，用中文说明 split conformal prediction 对单个未来样本的边际覆盖保证、"
    "交换性假设，以及它与给定特征值的条件覆盖有什么区别。三部分都要回答。"
)


def test_sc60_named_design_is_frozen_beyond_template_sections():
    contract = build_contract(get_template("paperRead"), SC60_REQUEST)
    assert any(item.label == "可借鉴的设计" for item in contract.requested_items)
    assert "可借鉴的设计" in contract.render()
    assert TaskContract.model_validate_json(contract.model_dump_json()) == contract


def test_sc32_freezes_table_fields_and_all_three_named_comparison_targets():
    contract = build_contract(get_template("litReview"), SC32_REQUEST, strategy="none")
    fields = {item.label for item in contract.requested_items if item.kind == "table_column"}
    assert {"核心机制", "实验条件"} <= fields
    targets = {
        item.label
        for item in contract.requested_items
        if item.kind == "comparison" and item.table_only
    }
    assert {"MST", "DGSMP", "MST++"} <= targets


def test_source_urls_are_not_exact_names_required_in_the_authored_body():
    from deep_research.workbench.requested_content import extract_requested_items

    items = extract_requested_items("Compare https://example.org/a and https://example.net/b")
    urls = [item for item in items if item.kind == "comparison"]
    assert len(urls) == 2
    assert all(not item.exact_name for item in urls)


def _coverage_record(contract, body, location_by_item):
    from deep_research.workbench.coverage_review import coverage_hash, regions

    # The reviewed material is body plus a separate reference context; the
    # record must bind the same regions, not only the prose section ids.
    parts = regions(body)
    available = {item["id"]: item for item in parts}
    decisions = []
    for item in contract.requested_items:
        location = location_by_item.get(item.label, next(iter(available)))
        decisions.append(
            {
                "requirement_id": item.id,
                "status": "covered",
                "locations": [{"region_id": location, "quote": available[location]["text"]}],
                "reason": "合成证据定位",
            }
        )
    return {"input_hash": coverage_hash(contract, body, []), "decisions": decisions}


def test_distinct_comparison_objects_cannot_share_one_unrelated_paragraph():
    from deep_research.workbench.coverage_review import coverage_issues

    query = "请对比 Northstar、Asterion、Bluejay。"
    contract = build_contract(get_template("autoResearch"), query)
    body = "Northstar reduced the synthetic residual."
    records = _coverage_record(contract, body, {})

    issues = coverage_issues(contract, body, records, [])

    assert any("Asterion" in issue and "比较对象" in issue for issue in issues)
    assert any("Bluejay" in issue and "比较对象" in issue for issue in issues)


def test_previous_coverage_policy_hash_is_not_reused_after_rule_change():
    import json

    from deep_research.document_corpus import content_hash
    from deep_research.workbench.coverage_review import _SYSTEM, coverage_issues

    contract = build_contract(get_template("autoResearch"), "比较 Cedar、Myrtle。")
    body = "Cedar uses fewer units."
    record = _coverage_record(contract, body, {})
    record["input_hash"] = content_hash(
        json.dumps(
            {
                "version": 1,
                "rules": _SYSTEM,
                "requirements": contract.requested_input_hash,
                "items": [item.model_dump(mode="json") for item in contract.requested_items],
                "body": body,
                "bases": [],
            },
            ensure_ascii=False,
            sort_keys=True,
        )
    )

    assert "缺少与用户点名要求和当前正文一致" in coverage_issues(contract, body, record, [])[0]


def test_each_explicit_comparison_object_can_be_cited_in_the_same_paragraph():
    from deep_research.workbench.coverage_review import coverage_issues, regions

    query = "请对比 Northstar、Asterion、Bluejay。"
    contract = build_contract(get_template("autoResearch"), query)
    body = (
        "Northstar reduced the residual; Asterion retained calibration; "
        "Bluejay improved stability under the synthetic protocol."
    )
    region = regions(body)[0]["id"]
    assert not coverage_issues(
        contract,
        body,
        _coverage_record(contract, body, {x.label: region for x in contract.requested_items}),
        [],
    )


@pytest.mark.parametrize("variant", ["R2.1", "R2#", "R2-Pro", "R2++", "R20", "XR2"])
def test_named_comparison_distinguishes_a_sentence_period_from_a_model_suffix(variant):
    from deep_research.workbench.coverage_review import coverage_issues

    contract = build_contract(get_template("autoResearch"), f"Compare R2 and {variant}.")
    body = f"The fastest run used {variant}."
    issues = coverage_issues(contract, body, _coverage_record(contract, body, {}), [])
    assert len(issues) == 1 and "「R2」" in issues[0]
    body += " Its output differed from R2."
    assert not coverage_issues(contract, body, _coverage_record(contract, body, {}), [])


def test_confirmed_comparison_link_does_not_require_copying_the_address():
    from deep_research.workbench.coverage_review import contract_issue, coverage_issues

    answers = {"comparison_targets": ["  HTTPS://example.com/a.pdf ", "Vela"]}
    contract = build_contract(get_template("autoResearch"), "归纳实测差异。", answers=answers)
    items = [i for i in contract.requested_items if i.kind == "comparison"]
    assert [(i.label, i.exact_name) for i in items] == [
        ("HTTPS://example.com/a.pdf", False),
        ("Vela", True),
    ]
    assert contract.confirmed_choices == answers and not contract_issue(contract)
    body = "Vela 的实测误差低于所给材料中的基准。"
    assert not coverage_issues(contract, body, _coverage_record(contract, body, {}), [])


def test_comparison_paragraph_can_use_its_immediate_heading_only():
    from deep_research.workbench.coverage_review import coverage_issues

    contract = build_contract(get_template("autoResearch"), "比较东港、西湾。")
    body = "## 东港\n\n误差较高。\n\n### 西湾\n\n漂移更低。"
    record = _coverage_record(contract, body, {"东港": "p1", "西湾": "p3"})
    assert not coverage_issues(contract, body, record, [])
    wrong = _coverage_record(contract, body, {"东港": "p3", "西湾": "p1"})
    assert len(coverage_issues(contract, body, wrong, [])) == 2


def test_comparison_table_cannot_borrow_a_name_from_the_paragraph_before_it():
    from deep_research.workbench.coverage_review import coverage_issues

    contract = build_contract(get_template("autoResearch"), "比较南台、北岗。")
    body = "南台位于低海拔区。\n\n| 地点 | 温度 |\n|---|---|\n| 北岗 | 13 |"
    record = _coverage_record(contract, body, {"南台": "t1", "北岗": "t1"})
    issues = coverage_issues(contract, body, record, [])
    assert len(issues) == 1 and "「南台」" in issues[0]


@pytest.mark.parametrize(
    "query",
    ["比较上传的两份材料的方法与结论", "比较现有工作的优势与不足", "比较三类编码孔径的设计与标定"],
)
def test_dimensions_of_one_subject_are_not_named_comparison_targets(query):
    # “X 的 A 与 B”：A、B 是同一对象的比较维度。把“结论”“不足”“标定”当成必须逐字点名的
    # 比较对象，会让正文没逐字写出该词时用户要求门失败、正式文件被拦下。
    contract = build_contract(get_template("autoResearch"), query)
    items = [i for i in contract.requested_items if i.kind == "comparison"]
    assert not [i.label for i in items if i.exact_name]
    assert [i.label for i in items] == [query.removeprefix("比较")]


@pytest.mark.parametrize(
    ("query", "names"),
    [
        ("比较 岩松、深潭的吞吐量。", ["岩松", "深潭"]),
        ("Compare Filo and Naru on response time.", ["Filo", "Naru"]),
        ("Compare the accuracy of K39 and L40.", ["K39", "L40"]),
        ("对比J7和K8、L9的耗时（时间范围：近五年）", ["J7", "K8", "L9"]),
        ("对比 星瀚、青帆（关注侧面：延迟、内存）", ["星瀚", "青帆"]),
        ("比较百度和腾讯。", ["百度", "腾讯"]),
        ("Compare the University of Delft and Harvard.", ["the University of Delft", "Harvard"]),
        ("Compare Delta, Marlin, and Atrium.", ["Delta", "Marlin", "Atrium"]),
        ("比较 云谷、冰河的功耗、成本。", ["云谷", "冰河"]),
        ("Compare Telemark and Focus on Fire.", ["Telemark", "Focus on Fire"]),
        ("比较 MST、DGSMP 和 MST++ 的核心机制。", ["MST", "DGSMP", "MST++"]),
        ("对比 DAUHST 与 PADUT 在高噪声下的优缺点。", ["DAUHST", "PADUT"]),
        ("比较 A1、B2、C3 在 CASSI 基准上的重建精度与参数量。", ["A1", "B2", "C3"]),
        (
            "Compare MST, DGSMP, and DAUHST in terms of core mechanism.",
            ["MST", "DGSMP", "DAUHST"],
        ),
    ],
)
def test_comparison_names_are_separate_from_shared_dimensions(query, names):
    from deep_research.workbench.coverage_review import contract_issue, coverage_issues

    contract = build_contract(get_template("autoResearch"), query)
    items = [i for i in contract.requested_items if i.kind == "comparison"]
    assert [i.label for i in items if i.exact_name] == names
    assert query in contract.render() and not contract_issue(contract)
    body = "、".join(names[:-1]) + " 的测量结果相近。"
    issues = coverage_issues(contract, body, _coverage_record(contract, body, {}), [])
    assert len(issues) == 1 and f"「{names[-1]}」" in issues[0]


@pytest.mark.parametrize(
    ("query", "labels"),
    [
        ("请比较启动耗时和存储开销。", ["启动耗时", "存储开销"]),
        (
            "Compare average throughput and energy consumption.",
            ["average throughput", "energy consumption"],
        ),
    ],
)
def test_metric_phrases_still_need_individual_coverage_without_literal_repetition(query, labels):
    from deep_research.workbench.coverage_review import coverage_issues

    contract = build_contract(get_template("autoResearch"), query)
    items = [i for i in contract.requested_items if i.kind == "comparison"]
    assert [i.label for i in items] == labels
    assert all(not item.exact_name for item in items)
    body = "第一组在同一协议下更快，第二组所需资源更少。"
    record = _coverage_record(contract, body, {})
    assert not coverage_issues(contract, body, record, [])
    record["decisions"][1]["status"] = "partial"
    issues = coverage_issues(contract, body, record, [])
    assert len(issues) == 1 and labels[1] in issues[0]


def test_confirmed_target_takes_precedence_over_an_identical_metric_phrase():
    contract = build_contract(
        get_template("autoResearch"),
        "Compare precision and recall.",
        answers={"comparison_targets": ["precision"]},
    )
    items = [i for i in contract.requested_items if i.kind == "comparison"]
    assert [(i.label, i.exact_name) for i in items] == [("precision", True), ("recall", False)]


def test_comparison_repeated_separators_do_not_discard_the_remaining_request():
    contract = build_contract(get_template("autoResearch"), "请比较、的表现和成本。")
    assert contract.request_instructions == "请比较、的表现和成本。"
    assert any(i.kind == "overall" for i in contract.requested_items)


def test_sc82_preserves_all_three_topics_without_inventing_a_q3_question_column():
    contract = build_contract(get_template("autoResearch"), SC82_REQUEST)
    labels = [item.label for item in contract.requested_items]
    assert any("边际覆盖保证" in label for label in labels)
    assert any("交换性假设" in label for label in labels)
    assert any("条件覆盖" in label for label in labels)
    assert not any(item.kind == "table_column" for item in contract.requested_items)


def test_negations_code_samples_and_urls_do_not_create_or_hide_positive_requirements():
    from deep_research.workbench.requested_content import extract_requested_items

    text = "请阅读 https://example.org/paper.pdf，列出贡献、局限。不要输出额外图示。\n```text\n列出伪要求\n```"
    labels = {item.label for item in extract_requested_items(text)}
    assert {"贡献", "局限"} <= labels
    assert "额外图示" not in labels and "伪要求" not in labels
    fields = extract_requested_items("表格列名：X、Y")
    assert {item.label for item in fields if item.kind != "overall"} == {"X", "Y"}


def test_table_fields_do_not_swallow_a_following_content_instruction():
    from deep_research.workbench.requested_content import extract_requested_items

    items = extract_requested_items("对比表列出核心机制、实验条件，并解释适用边界。")
    assert {item.label for item in items if item.kind == "table_column"} == {"核心机制", "实验条件"}
    assert any(item.label == "适用边界" and item.kind == "content" for item in items)


def test_table_columns_distinguish_explicit_headers_from_trailing_prose_topics():
    from deep_research.workbench.requested_content import extract_requested_items

    explicit = extract_requested_items("表格包含方法、数据集、PSNR 以及参数量。")
    assert {item.label for item in explicit if item.kind == "table_column"} == {
        "方法",
        "数据集",
        "PSNR",
        "参数量",
    }

    parenthetical = extract_requested_items(
        "请给出各方法精度对比表（包含方法、数据集、PSNR）以及未来研究挑战。"
    )
    assert {item.label for item in parenthetical if item.kind == "table_column"} == {
        "方法",
        "数据集",
        "PSNR",
    }

    for prose_clause in (
        "包含各方法精度对比表以及未来研究挑战。",
        "包含各方法精度对比表以及未来研究挑战，并列出关键开放问题。",
    ):
        extracted = extract_requested_items(prose_clause)
        assert not any(item.kind == "table_column" for item in extracted), prose_clause
        assert any("未来研究挑战" in item.label and item.kind == "content" for item in extracted)
    assert not any(
        item.kind == "table_column"
        for item in extract_requested_items("报告需包含各方法精度对比表以及未来研究挑战。")
    )


def test_clause_shaped_comparison_items_do_not_require_verbatim_entity_name_match():
    from deep_research.workbench.coverage_review import coverage_issues
    from deep_research.workbench.requested_content import extract_requested_items

    items = extract_requested_items("比较 MST 的注意力模块和 DGSMP 的先验模块。")
    comparisons = [item for item in items if item.kind == "comparison"]
    assert [item.label for item in comparisons] == ["MST 的注意力模块", "DGSMP 的先验模块"]
    assert all(not item.exact_name for item in comparisons)
    contract = build_contract(
        get_template("autoResearch"), "比较 MST 的注意力模块和 DGSMP 的先验模块。"
    )
    body = "MST 采用光谱自注意力建模长程依赖，而 DGSMP 通过高斯尺度混合学习稀疏先验。"
    assert not coverage_issues(contract, body, _coverage_record(contract, body, {}), [])


def test_sc82_quartile_table_missing_q3_is_flagged_without_confusing_research_questions():
    from deep_research.workbench.coverage_review import table_scope_issues

    table = (
        "表 1 四分位覆盖\n\n| 方法 | Q1 | Q2 | Q4 |\n"
        "|---|---|---|---|\n| SCP | 0.97 | 0.96 | 0.75 |"
    )
    assert "Q3" in table_scope_issues(table)[0]
    assert not table_scope_issues(table.replace("四分位覆盖", "研究问题回答"))
    assert not table_scope_issues(table.replace("表 1 四分位覆盖", "表 1 仅比较 Q1、Q2、Q4 四分位"))


class CoverageJudge:
    def __init__(self, *, force=None, basis_ids=()):
        self.force, self.basis_ids = force, list(basis_ids)
        self.calls = []

    async def parse(self, system, user, schema, **kwargs):
        import json

        from deep_research.workbench.coverage_review import CoverageDecisions

        assert schema is CoverageDecisions
        data = json.loads(user)
        self.calls.append(data)
        decisions = []
        for item in data["requirements"]:
            location = None
            for region in data["regions"]:
                if item["kind"] == "table_column" and region["kind"] == "table":
                    for column, header in enumerate(region["rows"][0]):
                        if item["label"] in header and len(region["rows"]) > 1:
                            location = dict(
                                region_id=region["id"],
                                column=column,
                                quote=region["rows"][1][column],
                            )
                elif item["table_only"] and region["kind"] == "table":
                    for row, cells in enumerate(region["rows"][1:], 1):
                        if item["label"] in " | ".join(cells):
                            location = dict(
                                region_id=region["id"], row=row, quote=" | ".join(cells)
                            )
                elif (
                    item["kind"] in {"section", "branch"}
                    and region["kind"] == item["kind"]
                    and item["label"] in region["title"]
                ):
                    if region["text"]:
                        location = dict(region_id=region["id"], quote=region["text"])
                elif (
                    item["kind"] not in {"section", "branch"}
                    and not item["table_only"]
                    and region["kind"] != "table"
                    and item["label"] in region["text"]
                ):
                    location = dict(region_id=region["id"], quote=region["text"])
                if location:
                    break
            if item["kind"] == "overall" and data["regions"]:
                region = next((r for r in data["regions"] if r["text"]), data["regions"][0])
                if region["text"]:
                    location = dict(region_id=region["id"], quote=region["text"])
            if self.force and data["regions"]:
                region = next((r for r in data["regions"] if r["text"]), data["regions"][0])
                location = dict(region_id=region["id"], quote=region["text"])
            decisions.append(
                dict(
                    requirement_id=item["id"],
                    status=self.force or ("covered" if location else "missing"),
                    locations=[location] if location else [],
                    basis_ids=self.basis_ids,
                    reason="controlled coverage assessment",
                )
            )
        return CoverageDecisions(decisions=decisions)


@pytest.mark.asyncio
async def test_named_content_is_missing_even_when_default_headings_are_present():
    from deep_research.workbench.coverage_review import CoverageReviewer
    from deep_research.workbench.gates import structure_gate

    template = get_template("paperRead")
    contract = build_contract(template, "请提炼可借鉴的设计。")
    body = "\n\n".join(f"## {section.title}\n已有方法事实与结果。" for section in template.sections)
    assert structure_gate(body, template).status == "pass"
    record = await CoverageReviewer(CoverageJudge(), contract, 50000).review(body, [])
    assert record["status"] == "fail" and "可借鉴的设计" in " ".join(record["issues"])
    body += "\n\n## 可迁移思路\n可借鉴的设计包括将数据保真项与先验解耦。"
    assert (await CoverageReviewer(CoverageJudge(), contract, 50000).review(body, []))[
        "status"
    ] == "pass"


@pytest.mark.asyncio
async def test_sc32_missing_table_fields_cannot_be_satisfied_by_other_prose():
    from deep_research.workbench.coverage_review import CoverageReviewer

    contract = build_contract(get_template("litReview"), SC32_REQUEST, strategy="none")
    body = (
        "核心机制与实验条件将在正文讨论。\n\n| 方法 | 输入与任务 | 证据 |\n"
        "|---|---|---|\n| MST | CASSI | 来源一 |\n| DGSMP | CASSI | 来源二 |\n"
        "| MST++ | RGB重建 | 来源三 |"
    )
    record = await CoverageReviewer(CoverageJudge(), contract, 50000).review(body, [])
    assert record["status"] == "fail"
    assert "核心机制" in " ".join(record["issues"]) and "实验条件" in " ".join(record["issues"])
    forged = await CoverageReviewer(CoverageJudge(force="covered"), contract, 50000).review(
        body, []
    )
    assert forged["status"] == "fail"


@pytest.mark.asyncio
async def test_empty_named_section_and_unjustified_material_gap_do_not_pass():
    from deep_research.workbench.coverage_review import CoverageReviewer

    section = build_contract(get_template("paperRead"), "请增加章节「可借鉴的设计」。")
    assert (
        await CoverageReviewer(CoverageJudge(), section, 50000).review("## 可借鉴的设计\n", [])
    )["status"] == "fail"
    contract = build_contract(get_template("autoResearch"), "请说明实验条件。")
    body = "实验条件目前无法确认：附件 A 读取失败。"
    assert (
        await CoverageReviewer(CoverageJudge(force="insufficient"), contract, 50000).review(
            body, []
        )
    )["status"] == "fail"
    bases = [dict(id="failed-A", kind="input_unavailable", reason="A 读取失败", source="A")]
    result = await CoverageReviewer(
        CoverageJudge(force="insufficient", basis_ids=["failed-A"]), contract, 50000
    ).review(body, bases)
    assert result["status"] == "pass"


@pytest.mark.asyncio
async def test_coverage_binding_rejects_changed_body_or_changed_frozen_requirements():
    from deep_research.workbench.coverage_review import CoverageReviewer, coverage_issues

    contract = build_contract(get_template("paperRead"), "请说明可借鉴的设计。")
    body = "可借鉴的设计包括将数据项与先验分离。"
    record = await CoverageReviewer(CoverageJudge(), contract, 50000).review(body, [])
    assert record["status"] == "pass"
    assert coverage_issues(contract, "内容已经删除。", record, [])
    changed = contract.model_copy(update={"requested_items": []})
    assert coverage_issues(changed, body, record, [])


def test_pasted_source_is_not_reinterpreted_as_user_requirements():
    request = (
        "Abstract\n"
        + "We describe a method, include additional experiments and discuss limitations. " * 5
    )
    contract = build_contract(get_template("paperRead"), "", paper_text=request)
    assert contract.requested_items == [] and contract.request_instructions == ""
    contract = build_contract(get_template("paperRead"), "请说明贡献与局限。", paper_text=request)
    assert {item.label for item in contract.requested_items if item.kind != "overall"} == {
        "贡献",
        "局限",
    }
    assert "We describe" not in contract.request_instructions


@pytest.mark.asyncio
async def test_named_mindmap_branches_need_more_than_their_titles():
    from deep_research.workbench.coverage_review import CoverageReviewer

    contract = build_contract(get_template("mindmap"), "分支包括方法、局限。")
    assert {item.kind for item in contract.requested_items} == {"branch", "overall"}
    empty = "# 主题\n\n- 方法\n- 局限"
    assert (await CoverageReviewer(CoverageJudge(), contract, 50000).review(empty, []))[
        "status"
    ] == "fail"
    full = (
        "# 主题\n\n- 方法\n  - 使用已知数据与先验分离的方式。\n"
        "- 局限\n  - 适用范围需要受测试条件约束。"
    )
    assert (await CoverageReviewer(CoverageJudge(), contract, 50000).review(full, []))[
        "status"
    ] == "pass"


@pytest.mark.asyncio
@pytest.mark.parametrize("revisions", [0, 1])
async def test_writer_repairs_named_content_and_delivery_blocks_an_unresolved_gap(
    settings, revisions
):
    from deep_research.agents.base import Blackboard, RunContext
    from deep_research.models import ResearchResult
    from deep_research.observability import Tracer
    from deep_research.orchestrator import create_initial_execution
    from deep_research.persistence.repository import RunDetail
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY
    from deep_research.workbench.coverage_review import CoverageDecisions
    from deep_research.workbench.publish import build_bundle
    from deep_research.workbench.writers import ResearchWriter
    from tests.fakes import FakeLLM, FakeSearch, verified_finding

    query = "请说明可借鉴的设计。"
    body = (
        "## 摘要\n\n研究关注变量关系。\n\n## 分析\n\n"
        + ("观测数据支持相关关系，解释时应保留研究条件与适用范围。" * 28)
        + " [1]。\n\n## 结论\n\n目前结论只涉及相关关系 [1]。"
    )

    class WriterLLM(FakeLLM):
        def __init__(self):
            super().__init__()
            self.prompts = []
            self.coverage = CoverageJudge()

        async def parse(self, system, user, schema, **kwargs):
            if schema is CoverageDecisions:
                return await self.coverage.parse(system, user, schema, **kwargs)
            return await super().parse(system, user, schema, **kwargs)

        async def stream(self, system, user, **kwargs):
            self.prompts.append(user)
            yield body + (
                "\n\n可借鉴的设计是将观测结果与因果解释分开，以保留适用边界 [1]。"
                if len(self.prompts) > 1
                else ""
            )

    settings.quality = {
        "research_min_citations": 1,
        "max_revisions": revisions,
        "register_check": False,
    }
    contract = build_contract(get_template("autoResearch"), query, quality=settings.quality)
    bb = Blackboard(
        query=query,
        results=[ResearchResult(sub_question="q", findings=[verified_finding()])],
        scratch={CONTRACT_SCRATCH_KEY: contract.model_dump(mode="json")},
    )
    llm = WriterLLM()
    ctx = RunContext(llm=llm, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    bb = await ResearchWriter().step(bb, ctx)
    assert len(llm.prompts) == revisions + 1
    if revisions:
        assert "可借鉴的设计" in llm.prompts[1]
    execution = create_initial_execution(query, "research_quick", settings)
    execution.checkpoint = bb.model_dump(mode="json")
    detail = RunDetail(
        id="required-content",
        query=query,
        status="done",
        results=bb.results,
        report=bb.report,
        orchestration=execution,
    )
    bundle = build_bundle(detail)
    assert next(g for g in bundle.gates if g.name == "prose_evidence").status == "pass"
    gate = next(g for g in bundle.gates if g.name == "user_requirements")
    if revisions:
        assert gate.status == "pass"
        assert {"md", "html", "docx", "pdf"} <= {file.format for file in bundle.files}
    else:
        # 要求未覆盖是可修订缺口：正式文件照常生成，缺口标注待核，不阻断交付。
        assert gate.status == "fail"
        assert {"md", "html", "docx", "pdf"} <= {file.format for file in bundle.files}
        from deep_research.workbench.gate_classification import classify_gates

        classify_gates([gate])
        assert gate.flagged and not gate.blocking_issues
        md = next(file for file in bundle.files if file.format == "md").data.decode("utf-8")
        assert gate.issues[0] in md


@pytest.mark.asyncio
async def test_legacy_contract_freezes_and_malformed_requirements_fail(
    settings,
):
    from deep_research.agents.base import Blackboard, RunContext
    from deep_research.observability import Tracer
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY, contract_from_scratch
    from deep_research.workflow import Step, Workflow, WorkflowEngine
    from tests.fakes import FakeLLM, FakeSearch

    contract = build_contract(get_template("autoResearch"), "请说明实验条件。")
    old = contract.model_dump(mode="json")
    for key in (
        "requested_items",
        "requirements_version",
        "requested_input_hash",
        "request_instructions",
    ):
        old.pop(key)

    class Observe:
        async def step(self, bb, ctx):
            current = contract_from_scratch(bb.scratch)
            assert current.requirements_version == 1 and current.requested_items
            return bb

    ctx = RunContext(llm=FakeLLM(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    workflow = Workflow(name="requirements", steps=[Step(agent="observe")])
    engine = WorkflowEngine(ctx, resolver=lambda _: Observe())
    await engine.run(
        workflow, Blackboard(query=contract.original_request, scratch={CONTRACT_SCRATCH_KEY: old})
    )
    assert (
        engine.runtime.run.checkpoint["scratch"][CONTRACT_SCRATCH_KEY]["requirements_version"] == 1
    )
    broken = contract.model_dump(mode="json")
    broken["requested_items"] = [{"kind": "content"}]
    with pytest.raises(ValueError, match="契约无法解析"):
        await WorkflowEngine(ctx, resolver=lambda _: Observe()).run(
            workflow, Blackboard(query="q", scratch={CONTRACT_SCRATCH_KEY: broken})
        )


@pytest.mark.asyncio
async def test_table_field_with_an_empty_required_cell_is_not_complete():
    from deep_research.workbench.coverage_review import CoverageReviewer

    contract = build_contract(get_template("litReview"), "对比表列出核心机制。")
    body = "| 方法 | 核心机制 |\n|---|---|\n| A | 光谱注意力 |\n| B | — |"
    record = await CoverageReviewer(CoverageJudge(), contract, 50000).review(body, [])
    assert record["status"] == "fail" and "未填" in " ".join(record["issues"])


@pytest.mark.asyncio
async def test_late_named_content_in_a_long_report_is_not_dropped():
    from deep_research.workbench.coverage_review import CoverageReviewer, coverage_issues

    contract = build_contract(get_template("paperRead"), "请说明可借鉴的设计。")
    body = "\n\n".join("这是已知背景材料，用来说明研究范围。" * 30 for _ in range(30))
    body += "\n\n可借鉴的设计是模块化地分离数据与先验。"
    judge = CoverageJudge()
    record = await CoverageReviewer(judge, contract, 7000).review(body, [])
    assert record["status"] == "pass" and len(judge.calls) > 1
    assert not coverage_issues(contract, body, record, [])


@pytest.mark.asyncio
async def test_api_freezes_requested_items_before_queue_execution(service):
    client, repo, settings = service
    response = await client.post(
        "/api/runs",
        json={
            "query": "请说明实验条件，并提炼可借鉴的设计。",
            "template": "autoResearch",
            "strategy": "quick",
            "clarified": True,
        },
    )
    assert response.status_code == 202, response.text
    detail = await repo.get_run(response.json()["run_id"])
    frozen = detail.orchestration.checkpoint["scratch"]["task_contract"]
    assert frozen["requirements_version"] == 1
    assert {item["label"] for item in frozen["requested_items"] if item["kind"] != "overall"} == {
        "实验条件",
        "可借鉴的设计",
    }
    before = frozen["requested_input_hash"]
    settings.quality = {"max_revisions": 3}
    assert (await repo.get_run(detail.id)).orchestration.checkpoint["scratch"]["task_contract"][
        "requested_input_hash"
    ] == before


class QuotingJudge:
    """Answers one covered decision per call with the quotes it is given."""

    def __init__(self, *quotes, region="p0"):
        self.quotes = list(quotes)
        self.region = region
        self.prompts = []

    async def parse(self, system, user, schema, **kwargs):
        import json

        self.prompts.append(user)
        data = json.loads(user[: user.rindex("}") + 1])
        quote = self.quotes.pop(0) if len(self.quotes) > 1 else self.quotes[0]
        return schema(
            decisions=[
                dict(
                    requirement_id=item["id"],
                    status="covered",
                    locations=[dict(region_id=self.region, quote=quote)],
                    reason="controlled",
                )
                for item in data["requirements"]
            ]
        )


COVERED_BODY = "可借鉴的设计 是 模块化地分离**数据**与先验。"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("quote", "region"),
    [
        ("可借鉴的设计是模块化地分离数据与先验。", "p0"),  # 模型去掉了空白和强调
        ("可借鉴的设计 是 模块化地分离数据与先验", "p9"),  # 区域编号写错
    ],
)
async def test_coverage_quote_with_only_copying_differences_is_restored(quote, region):
    from deep_research.workbench.coverage_review import CoverageReviewer, coverage_issues

    contract = build_contract(get_template("paperRead"), "请说明可借鉴的设计。")
    judge = QuotingJudge(quote, region=region)
    record = await CoverageReviewer(judge, contract, 50000).review(COVERED_BODY, [])
    assert record["status"] == "pass" and len(judge.prompts) == 1
    assert not coverage_issues(contract, COVERED_BODY, record, [])


@pytest.mark.asyncio
async def test_coverage_quote_outside_the_body_is_asked_again_once():
    from deep_research.workbench.coverage_review import CoverageReviewer

    contract = build_contract(get_template("paperRead"), "请说明可借鉴的设计。")
    judge = QuotingJudge("正文里没有这句话", "模块化地分离")
    record = await CoverageReviewer(judge, contract, 50000).review(COVERED_BODY, [])
    assert record["status"] == "pass" and len(judge.prompts) == 2
    assert "连续原文" in judge.prompts[1] and "连续原文" not in judge.prompts[0]


@pytest.mark.asyncio
async def test_coverage_quote_that_stays_unplaced_is_a_revisable_gap_not_a_failed_review():
    from deep_research.workbench.coverage_review import CoverageReviewer

    contract = build_contract(get_template("paperRead"), "请说明可借鉴的设计。")
    judge = QuotingJudge("正文里没有这句话")
    record = await CoverageReviewer(judge, contract, 50000).review(COVERED_BODY, [])
    assert record["status"] == "fail" and record["can_revise"] and "error" not in record
    assert "对不上" in " ".join(record["issues"]) and len(judge.prompts) == 2


@pytest.mark.asyncio
async def test_open_retrieval_scope_basis_allows_explicit_gap_but_blocks_closed_or_silent():
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY
    from deep_research.workbench.coverage_review import CoverageReviewer, material_bases
    from deep_research.workbench.prose_review import prose_units

    open_contract = build_contract(
        get_template("autoResearch"), "请说明推理显存开销。", strategy="quick"
    )
    open_scratch = {CONTRACT_SCRATCH_KEY: open_contract.model_dump(mode="json")}
    honest_body = "推理显存开销：本次核验的证据未给出该项定量报道 [1]。"
    units, _ = prose_units(honest_body, [1])
    bases = material_bases(open_scratch, {}, units)
    assert [b["id"] for b in bases] == ["open-retrieval-scope"]

    passed = await CoverageReviewer(
        CoverageJudge(force="insufficient", basis_ids=["open-retrieval-scope"]),
        open_contract,
        50000,
    ).review(honest_body, bases)
    assert passed["status"] == "pass"

    # Silent or placeholder prose without explicit limitation wording must still fail.
    silent_body = "推理显存开销：待补充 [1]。"
    silent_units, _ = prose_units(silent_body, [1])
    silent_bases = material_bases(open_scratch, {}, silent_units)
    failed_silent = await CoverageReviewer(
        CoverageJudge(force="insufficient", basis_ids=["open-retrieval-scope"]),
        open_contract,
        50000,
    ).review(silent_body, silent_bases)
    assert failed_silent["status"] == "fail"
    assert "具体材料限制" in " ".join(failed_silent["issues"])

    # Closed-document runs (paperRead / peerReview / strategy="none") get no open-retrieval basis.
    for template_key, strategy in (("paperRead", None), ("litReview", "none")):
        closed_contract = build_contract(
            get_template(template_key), "请说明推理显存开销。", strategy=strategy
        )
        closed_scratch = {CONTRACT_SCRATCH_KEY: closed_contract.model_dump(mode="json")}
        assert material_bases(closed_scratch, {}, units) == []


@pytest.mark.asyncio
async def test_reference_context_stays_consistent_across_progress_restore_acceptance_and_publish(
    settings,
):
    import hashlib

    from deep_research.models import (
        ExtractionAudit,
        Report,
        ResearchResult,
        ScholarlyMetadata,
        Source,
    )
    from deep_research.orchestrator import create_initial_execution
    from deep_research.persistence.repository import RunDetail
    from deep_research.report.assemble import assemble_document
    from deep_research.report.versioning import stamp_document
    from deep_research.workbench.acceptance_context import build_context
    from deep_research.workbench.contract import CONTRACT_SCRATCH_KEY
    from deep_research.workbench.prose_review import PROSE_REVIEW_KEY, ProseReviewer
    from deep_research.workbench.publish import build_bundle
    from deep_research.workbench.writing_progress import restore_prose
    from tests.fakes import FakeLLM, verified_finding

    class AllCoveredLLM(FakeLLM):
        def __init__(self):
            super().__init__()
            self.coverage = CoverageJudge()

        async def parse(self, system, user, schema, **kwargs):
            from deep_research.workbench.coverage_review import CoverageDecisions

            if schema is CoverageDecisions:
                return await self.coverage.parse(system, user, schema, **kwargs)
            return await super().parse(system, user, schema, **kwargs)

    query = "请说明可借鉴的设计。"
    settings.quality = {"research_min_citations": 1, "register_check": False}
    contract = build_contract(get_template("autoResearch"), query, quality=settings.quality)
    url = "https://arxiv.org/abs/2401.01234v1"
    source = Source(
        url=url,
        title="Modular Prior Decoupling",
        content="We separate data fidelity and learned priors.",
        scholarly=ScholarlyMetadata(authors=["Alice Smith"], year=2024, venue="CVPR"),
    )
    finding = verified_finding(
        "将数据保真项与先验解耦", url, "We separate data fidelity and learned priors."
    )
    finding.verification.source_content_hash = hashlib.sha256(source.content.encode()).hexdigest()
    finding.verification.source_title = source.title
    # Simulate a fresh run where ctx.evidence_sources is empty and source lives in extraction_audit,
    # while publish/acceptance later also receives detail.sources from repo.save_sources.
    results = [
        ResearchResult(
            sub_question="q",
            findings=[finding],
            extraction_audit=ExtractionAudit(question="q", sources=[source]),
        )
    ]
    scratch = {
        CONTRACT_SCRATCH_KEY: contract.model_dump(mode="json"),
        "workbench": {"template": "autoResearch", "extras": {}},
    }
    body = (
        "\n\n".join(
            f"## {section.title}\n可借鉴的设计是将数据保真项与先验解耦 [1]。"
            for section in get_template("autoResearch").sections
        )
        + "\n\n"
        + ("可借鉴的设计是将数据保真项与先验解耦 [1]。" * 20)
    )
    llm = AllCoveredLLM()
    writer_reviewer = ProseReviewer.research(
        llm, results, {url: 1}, 50000, query=query, scratch=scratch, sources=[]
    )
    record = await writer_reviewer.review(body)
    assert record["requirements_review"]["status"] == "pass"
    assert not writer_reviewer.check_requirements(body, record)

    # Restore into a fresh reviewer (WritingProgress path) -> reuses cached coverage without error.
    fresh_reviewer = ProseReviewer.research(
        llm, results, {url: 1}, 50000, query=query, scratch=scratch, sources=[]
    )
    assert restore_prose(fresh_reviewer, body, record)
    calls_before = len(llm.coverage.calls)
    reused = await fresh_reviewer.review(body + "\n\n## 参考来源\n[1] old")
    assert len(llm.coverage.calls) == calls_before
    assert reused["requirements_review"]["status"] == "pass"

    scratch[PROSE_REVIEW_KEY] = reused
    scratch["workbench"]["extras"][PROSE_REVIEW_KEY] = reused
    execution = create_initial_execution(query, "research_quick", settings)
    execution.checkpoint = {
        "query": query,
        "results": [r.model_dump(mode="json") for r in results],
        "scratch": scratch,
    }
    report = Report(query=query, markdown=body + "\n\n## 参考来源\n[1] old", citations=[url])
    detail = RunDetail(
        id="consistent-ref-ctx",
        query=query,
        status="done",
        results=results,
        sources=[source],
        report=report,
        orchestration=execution,
    )
    bundle = build_bundle(detail)
    req_gate = next(g for g in bundle.gates if g.name == "user_requirements")
    assert req_gate.status == "pass", req_gate.issues

    doc = stamp_document(assemble_document(report, results))
    acc = build_context(detail, doc)
    assert acc["coverage_review_bound"] is True
    assert acc["coverage_issues"] == []
