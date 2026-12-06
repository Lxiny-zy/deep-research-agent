"""Regression fixtures from sc82/sc32, using fixed admitted source excerpts."""

import json
from copy import deepcopy

import pytest

from deep_research.models import (
    EvidenceVerification,
    ExperimentConditions,
    Finding,
    Quantity,
    ResearchResult,
)
from deep_research.workbench.support import evidence_id


def admitted(statement, *, entity="CQR", quantity=None, conditions=None, quote=None):
    return Finding(
        statement=statement,
        evidence_quote=quote or statement,
        source_url="https://example.org/paper",
        entity=entity,
        quantity=quantity,
        conditions=conditions,
        verification=EvidenceVerification(
            status="verified", semantic_status="supported", quantity_status="verified"
        ),
    )


def inputs(*findings):
    return [ResearchResult(sub_question="比较", findings=list(findings))], {
        "https://example.org/paper": 1
    }


def test_sc82_imports_actual_cqr_value_and_all_quartiles_from_verified_quote():
    from deep_research.workbench.tables import TableSpec, render_table

    quote = r"""\caption{Coverage by predicted-fatigue-strength quartile}
\begin{tabular}{lccc}
\toprule
Quartile & SCP & CQR & Unreported \\
\midrule
Q1 & $0.979 \pm 0.032$ & $0.908 \pm 0.085$ & -- \\
Q2 & $0.974 \pm 0.033$ & $0.988 \pm 0.030$ & -- \\
Q3 & $0.966 \pm 0.040$ & $0.971 \pm 0.039$ & -- \\
Q4 & $0.758 \pm 0.109$ & $0.816 \pm 0.089$ & -- \\
\bottomrule
\end{tabular}"""
    finding = admitted("SCP 在 Q1 的覆盖率为 0.979。", entity="SCP", quote=quote)
    table = render_table(
        TableSpec(id="t1", title="表 1 四分位覆盖", source_finding_id=evidence_id(finding)),
        *inputs(finding),
    )
    assert "0.908 ± 0.085" in table.markdown
    assert "Q3" in table.markdown
    assert "未报告" in table.markdown
    assert "[1]" in table.markdown
    assert len(table.units) == 12
    # The same quoted CQR value must not disappear when the model chooses the
    # generic form but omits a separately extracted numeric finding.
    missing = TableSpec.model_validate(
        {
            "id": "t2",
            "title": "表 2 coverage",
            "columns": [
                {"key": "v", "label": "coverage", "field": "quantity", "metric": "coverage"}
            ],
            "rows": [{"label": "CQR", "cells": {"v": []}}],
        }
    )
    with pytest.raises(ValueError, match="原始表格"):
        render_table(missing, *inputs(finding))


def test_quantities_are_resolved_even_when_model_omits_existing_cell_reference():
    from deep_research.workbench.tables import TableSpec, render_table

    finding = admitted(
        "CQR coverage 0.908 ± 0.085",
        quantity=Quantity(metric="coverage", value=0.908, rendered="0.908", uncertainty=0.085),
    )
    spec = TableSpec.model_validate(
        {
            "id": "t1",
            "title": "表 1 覆盖率",
            "columns": [
                {"key": "coverage", "label": "coverage", "field": "quantity", "metric": "coverage"}
            ],
            "rows": [{"label": "CQR", "cells": {"coverage": []}}],
        }
    )
    table = render_table(spec, *inputs(finding))
    assert "0.908 ± 0.085" in table.markdown


def test_sc32_spatial_size_keeps_training_scope_and_cannot_be_rewritten_by_model():
    from deep_research.workbench.tables import TableSpec, render_table

    finding = admitted(
        "MST++ 训练时裁剪 128×128 的 RGB 与 HSI 样本对。",
        entity="MST++",
        conditions=ExperimentConditions(spatial_size="128×128"),
        quote="During the training procedure, 128 × 128 RGB and HSI sample pairs are cropped.",
    )
    spec = TableSpec.model_validate(
        {
            "id": "t1",
            "title": "表 1 实验条件",
            "columns": [{"key": "size", "label": "空间尺寸", "field": "conditions.spatial_size"}],
            "rows": [{"label": "MST++", "cells": {"size": [evidence_id(finding)]}}],
        }
    )
    table = render_table(spec, *inputs(finding))
    assert "128×128" in table.markdown and "训练" in table.markdown
    bad = spec.model_dump()
    bad["rows"][0]["cells"]["size"] = [{"value": "256×256"}]
    with pytest.raises(ValueError):
        TableSpec.model_validate(bad)


def test_raw_numeric_table_without_bound_spec_is_rejected():
    from deep_research.workbench.tables import table_issues

    assert table_issues("| 方法 | 覆盖率 |\n|---|---|\n| CQR | 0.908 [1] |", [], {}, None)


class TableJudge:
    def __init__(self, *, verdict="supported"):
        self.verdict = verdict
        self.calls = []

    async def parse(self, system, user, schema, **kwargs):
        payload = json.loads(user)
        self.calls.append(payload)
        return schema.model_validate(
            {
                "decisions": [
                    {
                        "unit_id": unit["id"],
                        "verdict": self.verdict,
                        "evidence_ids": unit.get(
                            "allowed_evidence_ids", [item["id"] for item in payload["evidence"]]
                        ),
                        "reason": "fixed cell judgement",
                    }
                    for unit in payload["units"]
                ]
            }
        )


def quantity_spec(finding):
    return {
        "id": "t1",
        "title": "表 1 coverage",
        "columns": [{"key": "v", "label": "coverage", "field": "quantity", "metric": "coverage"}],
        "rows": [{"label": finding.entity, "cells": {"v": [evidence_id(finding)]}}],
    }


def test_wrong_quantity_metric_identifies_the_table_cell_and_referenced_finding():
    from deep_research.workbench.tables import TableSpec, render_table

    finding = admitted("CQR improvement 1.2 dB", quantity=Quantity(
        metric="PSNR improvement", value=1.2, rendered="1.2", unit="dB",
    ))
    spec = quantity_spec(finding)
    spec["columns"][0].update(label="绝对 PSNR", metric="PSNR")
    with pytest.raises(ValueError, match="其他指标") as rejected:
        render_table(TableSpec.model_validate(spec), *inputs(finding))
    message = str(rejected.value)
    assert "CQR" in message and "绝对 PSNR" in message
    assert "PSNR improvement" in message and evidence_id(finding) in message


@pytest.mark.asyncio
async def test_bound_table_rechecks_values_citations_scope_and_reviews():
    from deep_research.workbench.tables import render_specs, review_tables, table_issues

    finding = admitted(
        "CQR coverage 0.908", quantity=Quantity(metric="coverage", value=0.908, rendered="0.908")
    )
    results, mapping = inputs(finding)
    raw = "```evidence-table\n" + json.dumps(quantity_spec(finding)) + "\n```\n"
    body, record = render_specs(raw, results, mapping)
    assert table_issues(body, results, mapping, record)
    judge = TableJudge()
    assert not await review_tables(body, record, results, mapping, judge, 50000)
    assert len(judge.calls) == 1
    assert not await review_tables(body, record, results, mapping, judge, 50000)
    assert len(judge.calls) == 1
    for bad_body in [
        body.replace("0.908", "0.988"),
        body.replace("[1]", "[2]"),
        body.replace("口径脚注", "备注"),
    ]:
        assert table_issues(bad_body, results, mapping, record)
    changed = deepcopy(results)
    changed[0].findings[0].quantity.unit = "%"
    assert table_issues(body, changed, mapping, record)
    bad = deepcopy(record)
    bad["decisions"] = []
    assert table_issues(body, results, mapping, bad)
    bad = deepcopy(record)
    bad["decisions"][0]["evidence_ids"] = ["other"]
    assert table_issues(body, results, mapping, bad)
    bad = deepcopy(record)
    bad["decisions"][0]["verdict"] = "non_factual"
    assert table_issues(body, results, mapping, bad)


@pytest.mark.asyncio
async def test_independent_cell_judge_cannot_borrow_sibling_evidence():
    from deep_research.workbench.tables import render_specs, review_tables

    a = admitted(
        "A coverage 0.908",
        entity="A",
        quantity=Quantity(metric="coverage", value=0.908, rendered="0.908"),
    )
    b = admitted(
        "B coverage 0.979",
        entity="B",
        quantity=Quantity(metric="coverage", value=0.979, rendered="0.979"),
    )
    results, mapping = inputs(a, b)
    spec = quantity_spec(a)
    spec["rows"].append({"label": "B", "cells": {"v": [evidence_id(b)]}})
    body, record = render_specs(
        "```evidence-table\n" + json.dumps(spec) + "\n```", results, mapping
    )
    judge = TableJudge()
    assert not await review_tables(body, record, results, mapping, judge, 50000)
    assert len(judge.calls) == 1
    assert [unit["allowed_evidence_ids"] for unit in judge.calls[0]["units"]] == [
        ["F1"], ["F2"],
    ]
    assert [d["evidence_ids"] for d in record["decisions"]] == [
        [evidence_id(a)], [evidence_id(b)],
    ]
    record.pop("review_hash")
    record.pop("unit_reviews")
    assert await review_tables(
        body, record, results, mapping, TableJudge(verdict="unsupported"), 50000
    )


@pytest.mark.asyncio
async def test_table_batches_eighteen_cells_and_reuses_only_unchanged_scopes():
    from deep_research.workbench.tables import render_specs, review_tables

    findings = [
        admitted(f"Method{i} coverage 0.908", entity=f"Method{i}",
                 quantity=Quantity(metric="coverage", value=0.908, rendered="0.908"))
        for i in range(18)
    ]
    results, mapping = inputs(*findings)
    spec = quantity_spec(findings[0])
    spec["rows"] = [
        {"label": f.entity, "cells": {"v": [evidence_id(f)]}} for f in findings
    ]
    raw = "```evidence-table\n" + json.dumps(spec) + "\n```"
    body, record = render_specs(raw, results, mapping)
    judge = TableJudge()
    assert not await review_tables(body, record, results, mapping, judge, 50000)
    assert len(judge.calls) == 2
    assert sum(len(call["units"]) for call in judge.calls) == 18
    assert record["review_stats"] == {"units": 18, "reused": 0, "requests": 2}

    # The source snapshot changes for one cell, even though its wording is identical.
    changed = deepcopy(results)
    changed[0].findings[-1].verification.source_content_hash = "new-snapshot"
    body, revised = render_specs(raw, changed, mapping, previous=record)
    assert not await review_tables(body, revised, changed, mapping, judge, 50000)
    assert len(judge.calls) == 3 and len(judge.calls[-1]["units"]) == 1
    assert revised["review_stats"] == {"units": 18, "reused": 17, "requests": 1}


@pytest.mark.asyncio
async def test_batched_table_rejects_sibling_evidence_with_the_same_citation():
    from deep_research.workbench.tables import render_specs, review_tables

    a = admitted("A coverage 0.908", entity="A",
                 quantity=Quantity(metric="coverage", value=0.908, rendered="0.908"))
    b = admitted("B coverage 0.908", entity="B",
                 quantity=Quantity(metric="coverage", value=0.908, rendered="0.908"))
    results, mapping = inputs(a, b)
    spec = quantity_spec(a)
    spec["rows"].append({"label": "B", "cells": {"v": [evidence_id(b)]}})
    body, record = render_specs(
        "```evidence-table\n" + json.dumps(spec) + "\n```", results, mapping,
    )

    class LeakyJudge(TableJudge):
        async def parse(self, system, user, schema, **kwargs):
            response = await super().parse(system, user, schema, **kwargs)
            for decision in response.decisions:
                decision.evidence_ids = [evidence_id(a), evidence_id(b)]
            return response

    judge = LeakyJudge()
    assert await review_tables(body, record, results, mapping, judge, 50000)
    assert all(decision["verdict"] == "uncertain" for decision in record["decisions"])
    assert len(judge.calls) == 2  # One bounded protocol repair, still scoped per cell.


def test_scopes_must_be_separated_and_missing_values_are_explicit():
    from deep_research.workbench.tables import TableSpec, render_table

    a = admitted(
        "CQR coverage 0.908 in Q1",
        quantity=Quantity(metric="coverage", value=0.908, rendered="0.908"),
        conditions=ExperimentConditions(split="Q1"),
    )
    b = admitted(
        "CQR coverage 0.971 in Q3",
        quantity=Quantity(metric="coverage", value=0.971, rendered="0.971"),
        conditions=ExperimentConditions(split="Q3"),
    )
    spec = quantity_spec(a)
    spec["rows"][0]["cells"]["v"] = []
    with pytest.raises(ValueError, match="不同单位或实验口径"):
        render_table(TableSpec.model_validate(spec), *inputs(a, b))
    spec["columns"][0]["scope"] = {"split": "Q1"}
    table = render_table(TableSpec.model_validate(spec), *inputs(a, b))
    assert "0.908" in table.markdown and "0.971" not in table.markdown
    spec["columns"][0]["scope"] = {"split": "Q2"}
    assert "未报告" in render_table(TableSpec.model_validate(spec), *inputs(a, b)).markdown


def test_unverified_findings_and_ambiguous_source_tables_are_rejected():
    from deep_research.workbench.tables import TableSpec, render_specs, render_table

    finding = admitted(
        "CQR coverage 0.908", quantity=Quantity(metric="coverage", value=0.908, rendered="0.908")
    )
    spec = TableSpec.model_validate(quantity_spec(finding))
    finding.verification.semantic_status = "unsupported"
    with pytest.raises(ValueError, match="未通过核验"):
        render_table(spec, *inputs(finding))
    finding.verification.semantic_status = "supported"
    finding.quantity.value = None
    with pytest.raises(ValueError, match="缺少有效数值"):
        render_table(spec, *inputs(finding))
    body, record = render_specs('```evidence-table\n{"id":"x","value":1}\n```', [], {})
    assert record["errors"] and "evidence-table" in body
    finding = admitted("source table", quote=r"\begin{tabular}{lcc}Row & A & B \\ Q1 & 0.908 \\")
    with pytest.raises(ValueError, match="行列不完整"):
        render_table(
            TableSpec(id="t1", title="表 1", source_finding_id=evidence_id(finding)),
            *inputs(finding),
        )


@pytest.mark.asyncio
async def test_analysis_table_uses_exact_ledger_records_and_invalidates_changes():
    from deep_research.workbench.tables import render_specs, review_tables, table_issues

    ledger = {"describe": [{"variable": "x", "n": 12, "mean": 3.25, "std": None}]}
    raw = '```evidence-table\n{"id":"t1","title":"表 1 描述统计","ledger_path":["describe"]}\n```'
    body, record = render_specs(raw, [], {}, ledger=ledger)
    assert "3.25" in body and "未报告" in body
    assert not await review_tables(body, record, [], {}, TableJudge(), 50000, ledger=ledger)
    changed = {"describe": [{"variable": "x", "n": 12, "mean": 4.25, "std": None}]}
    assert table_issues(body, [], {}, record, ledger=changed)


@pytest.mark.asyncio
async def test_ledger_table_reads_as_a_report_and_old_records_keep_their_format():
    from deep_research.workbench.analysis import analyse
    from deep_research.workbench.prose_review import reviewer_for_report
    from deep_research.workbench.support import SupportDecision
    from deep_research.workbench.tables import render_specs, review_tables, table_issues
    from tests.test_analysis_pairing import paired_scope

    result = analyse(
        "before_mm,after_mm\n10,12\n20,21\n30,34\n40,47", scope=paired_scope().model_dump()
    )
    ledger = result.snapshot()
    raw = (
        '```evidence-table\n{"id":"t1","title":"表 1 配对检验","ledger_path":["tests"]}\n```\n\n'
        '```evidence-table\n{"id":"t2","title":"表 2 相关","ledger_path":["correlations"]}\n```'
    )
    body, record = render_specs(raw, [], {}, ledger=ledger, ledger_columns=True)
    header = next(line for line in body.splitlines() if "完整配对数" in line)
    # 内部字段、嵌套 JSON、与行名重复的字段和空列都不进表
    assert "assumptions" not in body and '"kind"' not in body and "paired" not in body
    assert "| 变量 |" not in header and "说明" not in header and "| 分组依据 |" in header
    assert "p 值" in header and "p_value" not in body and "| 否 |" in body
    assert "| after_mm − before_mm |" in body and "| before_mm 与 after_mm |" in body
    assert "| Pearson | 4 |" in body and "| 未校正 |" in body
    assert "tests" not in body and "（显著性检验）" in body and "（相关性）" in body
    assert record["ledger_columns_version"] == 1
    assert not await review_tables(body, record, [], {}, TableJudge(), 50000, ledger=ledger)
    # 表里每个数字都能在冻结台账里找到，逐行依据检查不会把内部字段判成无依据
    checker = reviewer_for_report(
        TableJudge(),
        "比较",
        [],
        [],
        {"workbench": {"template": "dataAnalysis"}, "analysis": ledger},
        50000,
    )
    units, _ = checker.units(body)
    rows = [unit for unit in units if unit.text.startswith("| ")]
    assert len(rows) == 4
    for unit in rows:
        decision = SupportDecision(
            unit_id=unit.id,
            verdict="supported",
            evidence_ids=[checker.evidence[0]["id"]],
            reason="ok",
        )
        assert checker.reviewer.alignment_issue(unit, decision) is None

    legacy, old = render_specs(raw, [], {}, ledger=ledger)
    assert "p_value" in legacy and "ledger_columns_version" not in old
    assert not table_issues(legacy, [], {}, old, ledger=ledger, require_review=False)
    assert table_issues(body, [], {}, old, ledger=ledger, require_review=False)
    record["ledger_columns_version"] = 2
    assert table_issues(body, [], {}, record, ledger=ledger, require_review=False)


def test_ledger_table_covers_grouped_tests_and_pairwise_comparisons():
    from deep_research.workbench.tables import render_specs

    ledger = {
        "tests": [
            {
                "variable": "mass",
                "group": "species",
                "method": "Welch ANOVA",
                "statistic": "NA",
                "p_value": "NA",
                "significant": None,
                "groups": 3,
                "reason": "样本无有效变异",
                "assumptions": [],
                "posthoc": [
                    {
                        "left_group": "A",
                        "right_group": "B",
                        "method": "Games-Howell",
                        "n_left": 3,
                        "n_right": 4,
                        "mean_difference": 1.5,
                        "p_value": 0.03,
                        "significant": True,
                        "ci_low": 0.2,
                        "ci_high": 2.8,
                        "confidence_level": 0.95,
                        "adjustment": "familywise",
                        "direction": "right-left",
                    }
                ],
                "group_summaries": [{"label": "A", "n": 3, "mean": 1.0}],
            }
        ],
        "correlations": [
            {
                "a": "x",
                "b": "y",
                "r": 0.5,
                "p_value": 0.1,
                "n": 9,
                "method": "Pearson",
                "group_column": "species",
                "group": "A",
            }
        ],
    }
    spec = '```evidence-table\n{"id":"t%d","title":"表 %d","ledger_path":%s}\n```\n\n'
    raw = "".join(
        spec % (index, index, path)
        for index, path in enumerate(
            [
                '["tests"]',
                '["tests",0,"posthoc"]',
                '["tests",0,"group_summaries"]',
                '["correlations"]',
            ],
            1,
        )
    )
    body, record = render_specs(raw, [], {}, ledger=ledger, ledger_columns=True)
    assert record["errors"] == []
    assert "| 样本无有效变异 |" in body and "NA" not in body and "groups" not in body
    assert "| A 与 B | A | B | Games-Howell | 3 | 4 | 0.03 | 是 | 1.5 | 0.2 | 2.8 |" in body
    assert "族错误率校正" in body and "（事后比较）" in body and "（分组统计）" in body
    assert "| x 与 y（species=A） |" in body and "| 分组依据 | 方法 | 样本量 |" not in body


@pytest.mark.asyncio
@pytest.mark.parametrize("revisions", [0, 1])
async def test_writer_rebuilds_raw_table_and_delivery_blocks_unfixed_table(settings, revisions):
    from dataclasses import replace

    from deep_research.agents.base import Blackboard, RunContext
    from deep_research.models import Report
    from deep_research.observability import Tracer
    from deep_research.orchestrator import create_initial_execution
    from deep_research.persistence.repository import RunDetail
    from deep_research.workbench.publish import build_bundle
    from deep_research.workbench.quality import QualityPolicy
    from deep_research.workbench.tables import TABLES_KEY
    from deep_research.workbench.templates import get_template
    from deep_research.workbench.writers import ResearchWriter
    from tests.fakes import FakeSearch

    finding = admitted(
        "CQR coverage 0.908", quantity=Quantity(metric="coverage", value=0.908, rendered="0.908")
    )
    results, mapping = inputs(finding)
    raw = "| 方法 | coverage |\n|---|---|\n| CQR | 0.908 [1] |"
    corrected = "```evidence-table\n" + json.dumps(quantity_spec(finding)) + "\n```"

    class Writer(ResearchWriter):
        calls = []

        async def write(self, bb, ctx, template, contract, material, revision=None):
            self.calls.append(revision)
            return corrected if revision else raw

    class ProseStub:
        async def review(self, body):
            return {"status": "pass", "issues": [], "can_revise": True}

    bb = Blackboard(query="coverage", results=results)
    writer = Writer()
    ctx = RunContext(llm=TableJudge(), search_tool=FakeSearch(), tracer=Tracer(), settings=settings)
    body, log = await writer._write_checked(
        bb,
        ctx,
        replace(get_template("autoResearch"), sections=(), min_length=0),
        None,
        "",
        mapping,
        policy=QualityPolicy(
            max_revisions=revisions, register_check=False, require_limitations=False
        ),
        min_citations=1,
        require_corroboration=False,
        reviewer=ProseStub(),
    )
    assert len(writer.calls) == revisions + 1
    if revisions:
        assert "表格" in writer.calls[1]
        assert not log.remaining, log.remaining
        assert bb.scratch[TABLES_KEY]["decisions"]
    execution = create_initial_execution(bb.query, "research_quick", settings)
    execution.checkpoint = bb.model_dump(mode="json")
    detail = RunDetail(
        id="table-test",
        query=bb.query,
        status="done",
        results=results,
        report=Report(query=bb.query, markdown=body, citations=list(mapping)),
        orchestration=execution,
    )
    bundle = build_bundle(detail)
    gate = next(g for g in bundle.gates if g.name == "table_evidence")
    assert (gate.status == "pass") == bool(revisions), gate.issues
    if not revisions:
        assert {f.format for f in bundle.files} == {"md"}


@pytest.mark.asyncio
async def test_sc32_mislabelled_training_size_fails_cell_review():
    from deep_research.workbench.tables import render_specs, review_tables

    finding = admitted(
        "MST++ 训练时裁剪 128×128 图像块。",
        entity="MST++",
        conditions=ExperimentConditions(spatial_size="128×128"),
    )
    spec = {
        "id": "t1",
        "title": "表 1 实验输入",
        "columns": [{"key": "size", "label": "仿真输入尺寸", "field": "conditions.spatial_size"}],
        "rows": [{"label": "MST++", "cells": {"size": [evidence_id(finding)]}}],
    }

    class ScopeJudge(TableJudge):
        async def parse(self, system, user, schema, **kwargs):
            assert "训练" in user and "仿真输入尺寸" in user
            return await super().parse(system, user, schema, **kwargs)

    results, mapping = inputs(finding)
    body, record = render_specs(
        "```evidence-table\n" + json.dumps(spec) + "\n```", results, mapping
    )
    assert await review_tables(
        body, record, results, mapping, ScopeJudge(verdict="unsupported"), 50000
    )


def test_rendered_values_are_shared_by_document_formats():
    from deep_research.workbench.delivery.docx import docx_stats, render_docx
    from deep_research.workbench.delivery.html import render_html
    from deep_research.workbench.delivery.pdf import pdf_text, render_pdf
    from deep_research.workbench.tables import TableSpec, render_table

    finding = admitted(
        "CQR coverage 0.908 ± 0.085",
        quantity=Quantity(metric="coverage", value=0.908, rendered="0.908", uncertainty=0.085),
    )
    body = render_table(TableSpec.model_validate(quantity_spec(finding)), *inputs(finding)).markdown
    assert "0.908" in render_html(body, title="t")
    assert docx_stats(render_docx(body, title="t"))["tables"] == 1
    _, text = pdf_text(render_pdf(body, title="t"))
    assert "0.908" in text and "0.085" in text


def test_live_preview_hides_partial_and_complete_model_table_specs():
    from deep_research.workbench.tables import table_preview

    raw = '正文\n\n```evidence-table\n{"finding_id":"private-spec"}\n```\n后文'
    for end in range(raw.index("{") + 1, len(raw) + 1):
        preview = table_preview(raw[:end])
        assert "finding_id" not in preview and "private-spec" not in preview
        assert "正文" in preview
    assert "后文" in table_preview(raw)


def test_cell_with_several_statements_cites_each_statement_in_place():
    from deep_research.workbench.tables import render_specs, table_issues

    a = admitted("A 把迭代优化展开为可学习网络。", entity="A")
    b = admitted("A 的先验不足会导致重建不可控。", entity="A").model_copy(
        update={"source_url": "https://example.org/other"}
    )
    results = [ResearchResult(sub_question="比较", findings=[a, b])]
    mapping = {"https://example.org/paper": 1, "https://example.org/other": 2}
    spec = {
        "id": "t1",
        "title": "表 1 定性比较",
        "columns": [{"key": "s", "label": "要点", "field": "statement"}],
        "rows": [{"label": "A", "cells": {"s": [evidence_id(a), evidence_id(b)]}}],
    }
    raw = "```evidence-table\n" + json.dumps(spec, ensure_ascii=False) + "\n```\n"
    body, record = render_specs(raw, results, mapping, statement_citations=True)
    # 逐格核验按句切分：角标只挂格末时，第一条陈述会被当成没有出处的句子
    assert "可学习网络 [1]；A 的先验不足会导致重建不可控 [2] |" in body
    assert not table_issues(body, results, mapping, record, require_review=False)
    legacy_body, legacy = render_specs(raw, results, mapping)
    assert "重建不可控。 [1] [2] |" in legacy_body and "statement_citations_version" not in legacy
    # 旧记录仍按旧格式重算，不会因为新渲染规则判为失配；两种格式也不能混用
    assert not table_issues(legacy_body, results, mapping, legacy, require_review=False)
    assert table_issues(body, results, mapping, legacy, require_review=False)


def test_bare_tex_in_statements_is_marked_as_math_only_for_new_tables():
    from deep_research.workbench.gates import markdown_gate
    from deep_research.workbench.tables import (
        STATEMENT_CITATIONS_VERSION,
        render_specs,
        table_issues,
    )

    # 2026-11-01 线上精读：发现原句带 z_{k+1}，表格逐字展示后整篇过不了公式标记门禁
    a = admitted("A 的 z_{k+1} 子问题以噪声水平 √(τ_{k+1}/μ_{k+1}) 去噪。", entity="A")
    b = admitted(r"A 的初始学习率为 4\times10^{-4}。", entity="A").model_copy(
        update={"source_url": "https://example.org/other"}
    )
    results = [ResearchResult(sub_question="比较", findings=[a, b])]
    mapping = {"https://example.org/paper": 1, "https://example.org/other": 2}
    spec = {
        "id": "t1",
        "title": "表 1 方法要点",
        "columns": [{"key": "s", "label": "要点", "field": "statement"}],
        "rows": [
            {"label": "A", "cells": {"s": [evidence_id(a), evidence_id(b)]}},
            {"label": "A 去噪", "cells": {"s": [evidence_id(a)]}},
        ],
    }
    raw = "```evidence-table\n" + json.dumps(spec, ensure_ascii=False) + "\n```\n"
    body, record = render_specs(
        raw, results, mapping, statement_citations=STATEMENT_CITATIONS_VERSION
    )
    assert "$z_{k+1}$ 子问题以噪声水平 √($τ_{k+1}$/$μ_{k+1}$)" in body
    assert r"$4\times10^{-4}$" in body
    assert markdown_gate(body).status == "pass"
    assert record["statement_citations_version"] == STATEMENT_CITATIONS_VERSION
    assert not table_issues(body, results, mapping, record, require_review=False)
    # 之前审核过的表格（版本 1）仍按原句重算，不会与已审核的正文失配
    old_body, old = render_specs(raw, results, mapping, statement_citations=1)
    assert "z_{k+1}" in old_body and "$z_{k+1}$" not in old_body
    assert old["statement_citations_version"] == 1
    assert not table_issues(old_body, results, mapping, old, require_review=False)


def _flops_spec(cell_id):
    return {
        "id": "t1",
        "title": "表 1 计算量",
        "columns": [{"key": "flops", "label": "FLOPS", "field": "quantity", "metric": "FLOPS"}],
        "rows": [{"label": "CQR", "cells": {"flops": [cell_id]}}],
    }


def test_a_finding_id_copied_with_one_character_missing_still_renders_its_table():
    from deep_research.workbench.tables import render_specs

    finding = admitted(
        "CQR FLOPS 79.5", quantity=Quantity(metric="FLOPS", value=79.5, rendered="79.50")
    )
    key = evidence_id(finding)
    # 线上精读终稿：模型把 64 位编号抄成了 63 位，整张表因此没有渲染
    body = "```evidence-table\n" + json.dumps(_flops_spec(key[:20] + key[21:])) + "\n```\n"
    markdown, record = render_specs(body, *inputs(finding))
    assert "79.50" in markdown and "evidence-table" not in markdown
    assert record["errors"] == []
    assert record["specs"][0]["rows"][0]["cells"]["flops"] == [key]


def test_an_unknown_finding_id_names_the_cell_and_blocks_delivery_of_the_spec():
    from deep_research.report.validation import validate_body
    from deep_research.workbench.tables import render_specs, table_issues

    finding = admitted(
        "CQR FLOPS 79.5", quantity=Quantity(metric="FLOPS", value=79.5, rendered="79.50")
    )
    key = evidence_id(finding)
    wrong = key[:10] + ("0" if key[10] != "0" else "1") + key[11:30] + key[32:]
    body = "CQR 的计算量见表 1 [1]。\n\n```evidence-table\n" + json.dumps(_flops_spec(wrong))
    body += "\n```\n"
    markdown, record = render_specs(body, *inputs(finding))
    assert "evidence-table" in markdown
    issues = table_issues(markdown, *inputs(finding), record)
    assert issues[0].startswith("表格规格尚未成功渲染：表格引用了不存在或未通过核验的发现")
    assert "行「CQR」列「flops」" in issues[0]
    results, mapping = inputs(finding)
    check = validate_body(markdown, results, mapping, fallback=False)
    assert "unrendered_table" in check.issues and "unsupported_number" not in check.issues
    final = validate_body(markdown, results, mapping, preserve_valid=True)
    assert "evidence-table" not in final.body


def test_ledger_paths_are_listed_and_a_single_test_renders_as_one_row():
    from deep_research.workbench.tables import ledger_paths, render_specs

    ledger = {
        "composition": [{"column": "scene", "n": 12, "missing": 0, "distinct": 12}],
        "describe": [{"variable": "x", "n": 12, "mean": 1.0}],
        "tests": [{
            "paired": True, "variable": "y − x", "group": "同一行配对", "method": "配对 t 检验",
            "statistic": 17.4981, "p_value": 2.2300848e-09, "significant": True, "n_pairs": 12,
            "excluded_pairs": 0, "mean_difference": 0.765, "difference_std": 0.1514,
            "assumptions": [],
        }],
        "correlations": [],
        "figures": [{"name": "fig.png"}],
    }
    assert ledger_paths(ledger) == [["describe"], ["composition"], ["tests"], ["tests", 0]]

    def render(path):
        spec = {"id": "t1", "title": "表 1 配对检验", "ledger_path": path}
        body = "```evidence-table\n" + json.dumps(spec, ensure_ascii=False) + "\n```\n"
        return render_specs(body, [], {}, ledger=ledger, ledger_columns=True)

    # 线上数据分析：单条检验路径与不存在的顶层路径都让表格整张失败
    body, record = render(["tests", 0])
    assert record["errors"] == [] and "0.1514" in body and "17.4981" in body
    _, record = render(["group_summaries"])
    assert record["errors"] == [
        '统计表路径 ["group_summaries"] 不在当前台账中；可用路径：'
        '["describe"]、["composition"]、["tests"]、["tests", 0]'
    ]
