"""Body length is a task instruction, independent of source and section lengths."""

from dataclasses import replace

import pytest

from deep_research.agents.base import Blackboard, RunContext
from deep_research.models import Report
from deep_research.observability import Tracer
from deep_research.persistence.repository import RunDetail
from deep_research.workbench.completion import validate_bundle_files
from deep_research.workbench.content_revision import prepare_revision
from deep_research.workbench.contract import build_contract, contract_from_scratch
from deep_research.workbench.gate_classification import classify_gates
from deep_research.workbench.gates import GateResult, body_length, length_gate
from deep_research.workbench.publish import build_bundle
from deep_research.workbench.quality import QualityPolicy
from deep_research.workbench.templates import AUTO_RESEARCH, DATA_ANALYSIS, PAPER_READ, SLIDES
from deep_research.workbench.writers import ResearchWriter
from tests.fakes import FakeSearch
from tests.test_delivery_input_snapshot import task
from tests.test_prose_review import findings
from tests.test_unresolved_withdrawal import DRAFT, GOOD, Writer
from tests.test_workbench import _client, api_repo  # noqa: F401


@pytest.mark.parametrize(
    ("query", "kind", "lower", "upper"),
    [
        ("分析海冰的季节变化，正文约 450 字。", "target", 450, None),
        ("请写一篇 1,200 字的调研报告", "target", 1200, None),
        ("比较两种回收工艺。全文不少于 900 字。", "minimum", 900, None),
        ("正文控制在 250 字以内，摘要限 45 字。", "maximum", None, 250),
        ("调研路线，报告正文 420–550 字。", "range", 420, 550),
        ("正文控制在 650 字至 800 字。", "range", 650, 800),
        ("Use 320 words to 390 words for the report.", "range", 320, 390),
        ("分析预算，正文至少写 720 字，最多 950 字。", "range", 720, 950),
        ("全文最多写650字，至少520字。", "range", 520, 650),
        ("正文不少于540字且不超过740字。", "range", 540, 740),
        ("摘要用150字概述结果，正文不少于460字。", "minimum", 460, None),
        ("请用不超过240字概述评估流程。", "maximum", None, 240),
        ("把以下材料整理成约 700 字的报告（含摘要）。", "target", 700, None),
        ("Write a 410-word report on ocean tides.", "target", 410, None),
        ("Keep the report under 280 words.", "maximum", None, 279),
        ("Main text: at least 1,350 words.", "minimum", 1350, None),
        ("Write a report of between 260 and 340 words.", "range", 260, 340),
    ],
)
def test_explicit_report_instruction_survives_serialization(query, kind, lower, upper):
    contract = build_contract(AUTO_RESEARCH, query)
    raw = contract.model_dump(mode="json")
    rule = raw["length_rule"]
    assert (rule["kind"], rule["lower"], rule["upper"]) == (kind, lower, upper)
    restored = contract_from_scratch({"task_contract": raw})
    assert restored == contract
    prompt = ResearchWriter().user_prompt(Blackboard(query=query), AUTO_RESEARCH, restored, "")
    for text in (contract.render(), prompt):
        assert query in text and "正文不少于约 600 字" not in text
        assert str(lower or upper) in text.split("## 明确约束")[-1]


@pytest.mark.parametrize(
    "query",
    [
        "研究电池老化，摘要控制在 180 字以内。每个章节至少 400 字。",
        "请用 200 字介绍方法部分，然后展开论证。",
        "概括这篇正文约 900 字的论文。",
        "附件摘录：正文不要超过 250 字。",
        "讨论‘正文约 700 字’是否适合作为投稿要求。",
        "示例：\n```text\n正文限 170 字\n```",
        "Write a report. Limit the abstract to 130 words.",
        "Analyse the 700-word paper. Source text: Main text: 820 words.",
        "Summarize this 800-word report.",
        "The editor wrote: 'Main text should be limited to 410 words.'",
        "摘要用175字。",
        "所附文稿全文有3600字，概括其中的研究假设。",
        "The tutor asked the class to draft a 750-word review. Discuss the rubric.",
        "报告正文 350 词到 900 字。",
        "摘要不少于65字且不超过145字。",
        "Write about the impact of a 400 word dictionary on learning.",
        "每个省份写 240 字介绍，再汇总省际差异。",
        "每个案例至少写 210 字。",
        "报告最多 250 字，最少 370 字。",
        "正文不少于 270 字，最多 310 词。",
        "不要限制正文在 350 字以内。",
        "评估长度为 256 字节的数据帧。",
        "正文 850 至 400 字。",
        "比较方案。",
    ],
)
def test_sections_material_and_ambiguous_inputs_keep_default(query):
    contract = build_contract(AUTO_RESEARCH, query)
    assert "正文不少于约 600 字。" in contract.constraints
    assert contract.length_rule.kind == "template"


def test_paper_and_legacy_contract_are_never_reparsed_on_restore():
    contract = build_contract(PAPER_READ, "重点解释结果", paper_text="正文限 240 字。")
    assert "正文不少于约 800 字。" in contract.constraints
    raw = contract.model_dump(mode="json")
    raw.pop("length_rule", None)
    raw["original_request"] = "请精读，正文 370 字左右。"
    old = contract_from_scratch({"task_contract": raw})
    assert old.model_dump(mode="json") == raw
    assert "正文不少于约 800 字。" in old.render()
    assert length_gate("字" * 370, PAPER_READ, rule=old.length_rule).status == "warn"


@pytest.mark.parametrize(
    ("query", "size", "outcome"),
    [
        ("正文约 450 字", 450, "pass"),
        ("正文约 450 字", 270, "advisory"),
        ("正文约 450 字", 269, "blocked"),
        ("正文约 450 字", 910, "advisory"),
        ("全文最多 410 字", 410, "pass"),
        ("全文最多 410 字", 411, "blocked"),
        ("全文最少 410 字", 409, "blocked"),
        ("正文 390 到 440 字", 390, "pass"),
        ("正文 390 到 440 字", 441, "blocked"),
        ("正文 390 到 440 字", 389, "blocked"),
        ("没有具体篇幅要求", 360, "advisory"),
        ("没有具体篇幅要求", 359, "blocked"),
    ],
)
def test_delivery_uses_frozen_rule_even_if_render_template_changes(query, size, outcome):
    contract = build_contract(AUTO_RESEARCH, query)
    changed = replace(AUTO_RESEARCH, min_length=1800)
    text = "雪" * size + "\n\n## 参考文献\n\n" + "雪" * 100
    result = length_gate(text, changed, rule=contract.length_rule)
    assert result.metrics["length"] == size
    fact = GateResult("citation", "fail", ["引用越界"])
    for minimum in (1800, 600, 0):
        classify_gates([result, fact], minimum_length=minimum)
        assert fact.blocking_issues == ["引用越界"]
        assert bool(result.blocking_issues) == (outcome == "blocked")
        assert bool(result.advisories) == (outcome == "advisory")


async def test_preview_creation_and_actual_delivery_share_the_same_rule(api_repo):  # noqa: F811
    api, repo = api_repo
    payload = {"query": "调研沿海风场选址，正文约 480 字。", "template": "autoResearch"}
    async with _client(api.app) as client:
        preview = await client.post("/api/templates/contract", json=payload)
        created = await client.post("/api/runs", json=payload)
    assert preview.status_code == 200 and created.status_code == 202
    detail: RunDetail = await repo.get_run(created.json()["run_id"])
    raw = detail.orchestration.checkpoint["scratch"]["task_contract"]
    assert preview.json()["length_rule"] == raw["length_rule"]
    assert raw["length_rule"]["lower"] == 480
    raw["deliverables"] = ["md"]
    detail.report = Report(query=detail.query, markdown="帆" * 310)
    bundle = build_bundle(detail)
    validate_bundle_files(bundle)
    gate = next(g for g in bundle.gates if g.name == "length")
    assert gate.advisories and not gate.blocking_issues
    assert "480" in gate.advisories[0]


def test_dataset_instruction_boundary_and_non_prose_templates():
    contract = build_contract(DATA_ANALYSIS, "分析数据，正文最多 450 字。\nid,text\n1,正文约12字")
    assert contract.length_rule.upper == 450
    assert (
        build_contract(DATA_ANALYSIS, "分析数据\nid,text\n1,正文约12字").length_rule.lower is None
    )
    assert build_contract(SLIDES, "正文约450字").length_rule is None


@pytest.mark.parametrize("legacy", [True, False])
async def test_revision_does_not_reinterpret_parent_length(settings, legacy):
    detail = task(settings)
    raw = build_contract(AUTO_RESEARCH, "正文约 280 字").model_dump(mode="json")
    if legacy:
        raw.pop("length_rule")
    else:
        raw["length_rule"]["lower"] = 275
    detail.orchestration.checkpoint["scratch"]["task_contract"] = raw
    revision, _ = await prepare_revision(detail, settings)
    restored = contract_from_scratch(revision.checkpoint["scratch"])
    assert restored.length_rule.lower == (600 if legacy else 275)
    assert restored.length_rule.instruction() in restored.constraints


async def _write(settings, query, model, **policy):
    template = replace(AUTO_RESEARCH, sections=())
    contract = build_contract(template, query)
    bb = Blackboard(query=query, results=findings())
    ctx = RunContext(llm=model, search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    return await ResearchWriter()._write_checked(
        bb,
        ctx,
        template,
        contract,
        "material",
        {"https://a.com": 1},
        policy=QualityPolicy(register_check=False, require_limitations=False, **policy),
        min_citations=1,
        require_corroboration=False,
    )


async def test_only_blocking_length_triggers_revision(settings):
    size = body_length(GOOD)
    model = Writer(GOOD, GOOD + "\n\n" + GOOD)
    body, log = await _write(settings, f"正文至少 {size + 1} 字", model, max_revisions=1)
    assert len(model.prompts) == 2 and "少于用户要求的下限" in model.prompts[1]
    assert body_length(body) >= size + 1 and not log.remaining
    near = Writer(GOOD)
    _, log = await _write(settings, f"正文约 {size + 1} 字", near, max_revisions=1)
    assert len(near.prompts) == 1 and any("用户目标" in note for note in log.advisories)


async def test_withdrawal_respects_user_floor_even_below_template(settings):
    body, log = await _write(
        settings, f"全文至少 {body_length(DRAFT)} 字", Writer(DRAFT), max_revisions=0
    )
    assert body.strip() == DRAFT and not log.withdrawn
    body, log = await _write(settings, "全文最多 90 字", Writer(DRAFT), max_revisions=0)
    assert body.strip() == f"## 分析\n\n{GOOD}" and log.withdrawn
