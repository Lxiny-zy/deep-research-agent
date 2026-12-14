"""Synthetic observations, not claims about the validity of a scientific method."""

import json

import pytest

from deep_research.models import ExperimentConditions, Quantity, ResearchResult
from deep_research.workbench.method_evidence import evidence_handoff, method_evidence
from deep_research.workbench.support import evidence_id
from tests.fakes import verified_finding


def observe(*findings, strict=False):
    return method_evidence(
        [ResearchResult(sub_question="private", findings=[f]) for f in findings],
        ["comparison", "derivation", "ablation", "planning"],
        require_corroboration=strict,
    )


def test_measurement_candidates_preserve_alignment_and_unknown_conditions():
    item = verified_finding("private", evidence_quote="Score = 5")
    item.quantity = Quantity(metric="private", value=5)
    item.conditions = ExperimentConditions(dataset="private", split="test")
    item.verification.quantity_status = "verified"
    unsupported = item.model_copy(deep=True)
    unsupported.statement = "other"
    unsupported.verification.quantity_status = "unsupported"
    before = item.model_dump_json()
    result = observe(unsupported, item, item)["comparison"]
    assert item.model_dump_json() == before
    assert result["eligible_candidates"] == 1
    assert result["sample"] == [evidence_id(item)]
    assert result["unrecorded_counts"] == {"unit": 1, "train_data": 1, "protocol": 1}
    assert "private" not in json.dumps(result)
    assert observe(item, strict=True)["comparison"]["eligible_candidates"] == 0
    item.verification.corroboration_status = "corroborated"
    item.verification.independent_source_count = 2
    item.verification.corroborates_claim_ids = ["another"]
    assert observe(item, strict=True)["comparison"]["eligible_candidates"] == 1


@pytest.mark.parametrize(
    ("quote", "expected"),
    [
        ("Removing the gate decreased recall.", "ablation"),
        ("移除解码器后性能下降。", "ablation"),
        ("By substituting $a=b+c$, we obtain the bound.", "derivation"),
        ("代入后可得 y=x+1。", "derivation"),
        ("We plan to discuss ablation studies and derivations.", None),
        ("Equation 3 presents the model.", None),
        ("该论文未报告消融实验。其他模型性能下降。", None),
        ("The color was removed. Separately, performance improved.", None),
        ("", None),
    ],
)
def test_only_eligible_quote_clues_count(quote, expected):
    item = verified_finding(
        "private: removing a module reduced recall, hence y=x+1", evidence_quote=quote
    )
    summary = observe(item, item)
    assert set(summary) == {"comparison", "derivation", "ablation"}
    for name, group in summary.items():
        assert group["eligible_candidates"] == int(name == expected)
        assert group["scope"] == "clues_only"
    item.verification.status = "unverified"
    assert not any(g["eligible_candidates"] for g in observe(item).values())


def test_bounded_private_handoff_is_advisory_and_role_scoped():
    items = [
        verified_finding(f"private {i}", evidence_quote="移除特征后准确率下降。") for i in range(20)
    ]
    summary = observe(*items)
    group = summary["ablation"]
    assert group["eligible_candidates"] == 20
    assert len(group["sample"]) <= 6
    assert group["omitted"] == 20 - len(group["sample"])
    assert "private" not in json.dumps(summary)
    assert evidence_handoff({}, "reflector") == ""
    assert evidence_handoff(summary, "planner") == ""
    summary["comparison"]["unrecorded_counts"]["private"] = 5
    summary["derivation"]["eligible_candidates"] = "private"
    summary["private"] = group
    review = evidence_handoff(summary, "reflector")
    write = evidence_handoff(summary, "paper_reader")
    assert "20" in review and "20" in write and review != write
    assert "private" not in review + write
    assert "线索" in review and "线索" in write
    assert "未报告" in review and "未报告" in write


def test_no_unrequested_methods_or_empty_evidence_claims():
    assert method_evidence([], ["reading"], require_corroboration=False) == {}
    empty = observe()
    assert empty["comparison"]["unrecorded_counts"] == {}
    assert all(group["eligible_candidates"] == 0 for group in empty.values())
    assert "线索" in evidence_handoff(empty, "survey_writer")
