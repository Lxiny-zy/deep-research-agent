"""Formula witnesses restore only whitespace and terminal sentence punctuation."""
import pytest

from deep_research.workbench.formula_review import _literal_source_quote


@pytest.mark.parametrize("quote", [
    r"The feature is $\mathbf{X}_0$.",
    r"The feature is $\mathbf{X}_0$。",
    "The feature\nis $\\mathbf{X}_0$。",
])
def test_source_witness_is_saved_as_original_literal_text(quote):
    context = r"First. The feature is $\mathbf{X}_0$. Next."
    assert _literal_source_quote(context, quote) == r"The feature is $\mathbf{X}_0$."


@pytest.mark.parametrize("quote", [
    r"The feature is $\mathbf{x}_0$。",
    r"The feature is $\mathbf{X}_1$。",
    r"The feature is not $\mathbf{X}_0$。",
    r"Another source says $\mathbf{X}_0$。",
])
def test_symbol_case_index_or_conditions_are_not_normalized_away(quote):
    assert _literal_source_quote(r"The feature is $\mathbf{X}_0$.", quote) is None


async def test_complete_specialist_record_is_revalidated_before_general_prose_review():
    import copy
    import json

    from deep_research.document_corpus import FullTextCorpus
    from deep_research.workbench.formula_review import input_hash, references, source_packets
    from deep_research.workbench.support import (
        SupportDecision,
        SupportDecisions,
        SupportReviewer,
        SupportUnit,
    )

    quote = r"The width is $n$ = $H(W+d(N_\lambda-1))$."
    evidence = [{"id": "source", "citation": 1, "quote": quote, "source": "url"}]
    corpus = FullTextCorpus([], {})
    unit = SupportUnit("u", r"宽度 $n=H(W+d(N_\lambda-1))$ [1]。", citations=[1])
    packets = source_packets(unit, evidence, corpus)
    reference = references(packets)[0]
    record = {
        "version": 1, "input_hash": input_hash(unit, packets), "status": "fail",
        "reason": "公式核验原文不属于本单元引用范围", "decisions": [{
            "formula_id": "f1", "verdict": "matched", "source_id": "source",
            "reference_id": reference["id"], "source_quote": quote[:-1] + "。",
            "checks": {key: "same" for key in (
                "symbols", "coefficients", "subscripts", "superscripts", "bounds",
            )}, "relation": "same", "reason": "Source defines the width.",
        }],
    }
    original = copy.deepcopy(record)

    class GeneralJudge:
        async def parse(self, system, user, schema, **kwargs):
            # No specialist reroll; the current semantic judgement is still
            # required and must explicitly bind the cited source.
            assert schema is SupportDecisions
            return SupportDecisions(decisions=[SupportDecision(
                unit_id=item["id"], verdict="supported", evidence_ids=["source"],
                reason="The source states the width definition.",
            ) for item in json.loads(user)["units"]])

    reviewer = SupportReviewer(GeneralJudge(), evidence, 50000, fulltext_corpus=corpus)
    reviewer.formula_records[unit.id] = record
    decision = (await reviewer.review([unit]))[0]
    assert decision.verdict == "supported"
    assert record == original and record["status"] == "fail"
    assert decision.formula_review["witness_revalidation"]["previous_status"] == "fail"
