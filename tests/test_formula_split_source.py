"""Preserve the literal source equality even when its math spans are separate."""
import pytest

from deep_research.document_corpus import FullTextCorpus
from deep_research.workbench.formula_review import (
    input_hash,
    references,
    source_packets,
    validate_formula_record,
)
from deep_research.workbench.support import SupportUnit


@pytest.mark.parametrize("lhs", ["n", "m"])
@pytest.mark.parametrize("rhs", [r"H(W+d(N_\lambda-1))", r"H(W+d(N_\lambda+1))"])
@pytest.mark.parametrize("punctuation", [".", "。"])
def test_split_source_equation_proves_only_the_reported_equality(lhs, rhs, punctuation):
    quote = f"In CASSI, ${lhs}$ = ${rhs}$ is the measurement dimension."
    corpus = FullTextCorpus([], {})
    evidence = [{"id": "source", "citation": 1, "quote": quote, "source": "url"}]
    unit = SupportUnit("u", r"测量维度 $n=H(W+d(N_\lambda-1))$ [1]。", citations=[1])
    packets = source_packets(unit, evidence, corpus)
    reference = references(packets)[0]
    record = {
        "input_hash": input_hash(unit, packets),
        "decisions": [{
            "formula_id": "f1", "verdict": "matched", "source_id": "source",
            "reference_id": reference["id"], "source_quote": quote[:-1] + punctuation,
            "checks": {key: "same" for key in (
                "symbols", "coefficients", "subscripts", "superscripts", "bounds",
            )},
            "relation": "same", "reason": "Source defines the measurement dimension.",
        }],
    }
    issue = validate_formula_record(unit, record, evidence, corpus)
    assert (issue is None) == (lhs == "n" and rhs == r"H(W+d(N_\lambda-1))")
