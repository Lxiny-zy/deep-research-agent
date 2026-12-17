"""Exercise procedure scope with a deliberately over-permissive local judge."""

from __future__ import annotations

import json
from copy import deepcopy

import pytest

from deep_research.agents.researcher import Researcher
from deep_research.guardrails import SemanticEvidenceDecisionList, SemanticEvidenceVerifier
from deep_research.models import ExperimentConditions
from deep_research.workbench import prose_edit, writers
from deep_research.workbench.prose_review import ProseReviewer
from deep_research.workbench.support import SupportDecisions, SupportReviewer, SupportUnit
from deep_research.workbench.templates import get_template
from tests.fakes import verified_finding

EVALUATION = "We fit a regressor and evaluated it on a separate set of samples."
MISASSIGNED = "在另一组样本上拟合回归器并评估性能"
REUSED = "We fit a regressor on a separate set of samples and evaluated it on that same set."


def evidence(quote: str, citation: int = 1) -> dict:
    # A proposed statement must not act as its own evidence.
    return {"id": f"e{citation}", "citation": citation, "quote": quote, "statement": MISASSIGNED}


class Judge:
    def __init__(self, verdict="supported"):
        self.verdict = verdict
        self.systems = []

    async def parse(self, system, user, schema, **kwargs):
        self.systems.append(system)
        if schema is SemanticEvidenceDecisionList:
            return schema(
                decisions=[
                    dict(
                        index=int(line[7:]), verdict=self.verdict, confidence=1.0, reason="fixture"
                    )
                    for line in user.splitlines()
                    if line.startswith("Index: ")
                ]
            )
        assert schema is SupportDecisions
        payload = json.loads(user)
        return schema(
            decisions=[
                {
                    "unit_id": unit["id"],
                    "verdict": self.verdict,
                    "reason": "fixture",
                    "analysis": [unit["text"]],
                    "evidence_ids": [item["id"] for item in payload["evidence"]]
                    if self.verdict == "supported"
                    else [],
                }
                for unit in payload["units"]
            ]
        )


async def test_role_rule_reaches_extraction_writing_repair_and_both_judges(monkeypatch):
    from deep_research.prompting import PROCESS_SCOPE_RULES

    judge = Judge()
    verifier = SemanticEvidenceVerifier()
    await verifier.verify_batch([verified_finding()], judge)
    await SupportReviewer(judge, [evidence(EVALUATION)], 50000).review(
        [SupportUnit("u", "已评估性能", citations=[1])]
    )
    systems = [Researcher().extraction_system(), prose_edit._SYSTEM, *judge.systems]
    for variant in ("legacy", "v2"):
        monkeypatch.setenv("DR_PROMPT_VARIANT", variant)
        systems.append(writers.ResearchWriter().system_prompt(get_template("autoResearch"), None))
    assert all(system.count(PROCESS_SCOPE_RULES) == 1 for system in systems)
    current = verifier.policy_signature()
    monkeypatch.setattr(verifier, "_SYSTEM", verifier._SYSTEM.replace(PROCESS_SCOPE_RULES, ""))
    assert verifier.policy_signature() != current


async def test_per_finding_role_scope_including_structured_training_data():
    first = verified_finding(MISASSIGNED, evidence_quote=EVALUATION)
    correct = verified_finding("在独立测试集上评分。", evidence_quote="Scored on a test set.")
    wrong_field = correct.model_copy(
        update={"conditions": ExperimentConditions(train_data="test set")}
    )
    judge = Judge()
    findings = [first, correct, wrong_field, verified_finding(MISASSIGNED, evidence_quote=REUSED)]
    original = deepcopy(findings)
    result = await SemanticEvidenceVerifier().verify_batch(findings, judge)
    assert [x.verification.semantic_status for x in result] == [
        "uncertain",
        "supported",
        "uncertain",
        "supported",
    ]
    assert "训练" in result[2].verification.semantic_reason
    assert len(judge.systems) == 1 and findings == original


@pytest.mark.parametrize("verdict", ["unsupported", "uncertain"])
async def test_existing_semantic_refusal_is_preserved(verdict):
    (extraction,) = await SemanticEvidenceVerifier().verify_batch(
        [verified_finding(MISASSIGNED, evidence_quote=EVALUATION)], Judge(verdict)
    )
    assert extraction.verification.semantic_status == verdict
    assert extraction.verification.semantic_reason == "fixture"
    (review,) = await SupportReviewer(Judge(verdict), [evidence(EVALUATION)], 50000).review(
        [SupportUnit("u", MISASSIGNED, citations=[1])]
    )
    assert review.verdict == verdict and review.reason == "fixture"


@pytest.mark.parametrize("verdict", ["supported", "non_factual"])
async def test_wrong_scope_does_not_pass_as_analysis_layout_or_recovered_record(verdict):
    judge = Judge(verdict)
    checker = ProseReviewer(
        judge, [evidence(EVALUATION)], 50000, source_version="frozen", accept_analysis=True
    )
    body = MISASSIGNED + " [1]。"
    record = await checker.review(body)
    assert record["status"] == "fail" and record["can_revise"]
    assert "训练" in record["issues"][0] and len(judge.systems) == 1
    previous = deepcopy(record)
    previous.update(status="pass", issues=[])
    previous["decisions"][0].update(
        verdict=verdict, evidence_ids=["e1"] if verdict == "supported" else []
    )
    original = deepcopy(previous)
    bound, issues = checker.check(body, previous)
    assert bound and any("训练" in issue for issue in issues)
    checker.reviewer.cache.clear()
    assert checker.prime(body, previous) and not checker.reviewer.cache
    assert previous == original


@pytest.mark.parametrize("wrong", [False, True])
async def test_each_clause_uses_its_own_selected_evidence(wrong):
    text = f"{MISASSIGNED} [1]，另一种方法{MISASSIGNED} [2]。"
    judge = Judge()
    reviewer = SupportReviewer(
        judge, [evidence(EVALUATION if wrong else REUSED), evidence(REUSED, 2)], 50000
    )
    (result,) = await reviewer.review([SupportUnit("u", text, citations=[1, 2], kind="prose")])
    assert (result.verdict == "supported") == (not wrong)
    assert len(judge.systems) == 1


@pytest.mark.parametrize(
    "text",
    [
        "先拟合回归器，再在另一组样本上评估",
        "在训练集上拟合模型并在独立测试集上评分",
        "研究者未在另一组样本上拟合回归器",
        "建议检查是否在另一组样本上拟合回归器",
        "“在另一组样本上拟合回归器”是一个错误示例",
        "无法从摘录推断作者在另一组样本上拟合回归器",
        "模型在测试集上评估，训练时使用的样本另行划分",
        "对比在另一组样本上拟合模型的做法，作者只做了评估",
        "研究者在不同的训练集上训练，再在另一组样本上评估",
        "研究者用独立训练集拟合模型，在独立验证集上评估",
        "各模型在独立训练数据上拟合，再在保留样本上评估",
        "若在另一组样本上训练，评估结果会失真",
        "研究者否认在另一组样本上拟合回归器",
    ],
)
async def test_caution_comparisons_and_distinct_steps_are_left_to_the_model(text):
    (result,) = await SupportReviewer(Judge(), [evidence(EVALUATION)], 50000).review(
        [SupportUnit("u", text, citations=[1], kind="prose")]
    )
    assert result.verdict == "supported"


@pytest.mark.parametrize(
    "statement,quote,allowed",
    [
        ("用验证集训练模型", "验证集用于调参，最后在验证集上评分。", False),
        ("用验证集调参", "验证集用于调参，最后在验证集上评分。", True),
        ("用验证集校准参数", "验证集用于调参，最后在验证集上评分。", False),
        ("在测试集上训练", "测试集仅用于评分，未用于训练。", False),
        ("研究者将测试数据用于调参", "使用开发数据调参，测试数据仅用于最终评估。", False),
        ("作者在测试集上调参", "The test set was used only for final evaluation.", False),
        ("在额外的训练集上拟合", "研究者在额外的训练集上拟合并在测试集上评估。", True),
        (
            "在完全不同的数据子集上训练并评估模型",
            "We trained a model and evaluated it on a completely\ndifferent subset.",
            False,
        ),
        (
            "在不同的数据子集上训练并评估模型",
            "We trained a model on a different subset, then evaluated it on a different subset.",
            True,
        ),
    ],
)
async def test_action_and_dataset_both_matter(statement, quote, allowed):
    (decision,) = await SemanticEvidenceVerifier().verify_batch(
        [verified_finding(statement, evidence_quote=quote)], Judge()
    )
    assert (decision.verification.semantic_status == "supported") == allowed
