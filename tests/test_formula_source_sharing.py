"""Independent source windows must retain all witnesses and citation scopes."""

import json
from dataclasses import asdict

from deep_research.document_corpus import FullTextCorpus
from deep_research.workbench import formula_review as review
from deep_research.workbench.support import SupportUnit


def packet(key, citation, context, quote):
    return {
        "id": key, "citation": citation, "source": f"https://example.org/{key}",
        "quote": quote, "context": context, "locator": f"source-{key}",
    }


def resolve_sources(payload):
    sources = {source["id"]: source for source in payload["sources"]}
    return {
        key: source.get("context", sources.get(source.get("context_same_as"), {}).get("context"))
        for key, source in sources.items()
    }


def test_overlapping_source_windows_share_text_without_merging_citations(monkeypatch):
    monkeypatch.setattr(review, "_SOURCE_WINDOWS", (120,))
    monkeypatch.setattr(review, "_FULL_SOURCE_CHARS", 100)
    original = "a" * 350 + "EQUATION_ONE" + "b" * 60 + "EQUATION_TWO" + "c" * 350
    sources = [packet("one", 1, original, "EQUATION_ONE"),
               packet("two", 2, original, "EQUATION_TWO")]
    unit = SupportUnit("u", "$y=x^2$ [1] and $z=t^2$ [2]", citations=[1, 2])
    pending = review.scoped_formulas(unit)
    refs = [{"id": "r1", "source_id": "one", "tex": "EQUATION_ONE"},
            {"id": "r2", "source_id": "two", "tex": "EQUATION_TWO"}]
    text, width = review._payload(unit, pending, sources, refs, 20000)
    assert width == 120
    payload = json.loads(text)
    assert payload["unit"] == asdict(unit)
    assert payload["formulas"] == pending
    assert payload["reference_formulas"] == refs
    assert sum("context" in source for source in payload["sources"]) == 1
    decoded = resolve_sources(payload)
    assert decoded["one"] == decoded["two"]
    assert decoded["one"] in original
    for source in payload["sources"]:
        original_packet = next(item for item in sources if item["id"] == source["id"])
        assert source["citation"] == original_packet["citation"]
        assert source["source"] == original_packet["source"]
        assert source["quote"] in decoded[source["id"]]
        assert review._windowed(original_packet, width)["context"] in decoded[source["id"]]


def test_disjoint_windows_do_not_insert_unrequested_gap_text():
    original = "a" * 200 + "LEFT" + "DO_NOT_SEND_GAP" * 100 + "RIGHT" + "z" * 200
    sources = [packet("left", 1, original, "LEFT"), packet("right", 1, original, "RIGHT")]
    combined = review._overlapping_windows(sources, 40)
    for source in combined:
        assert "DO_NOT_SEND_GAP" * 10 not in source["context"]
        assert source["context"] in original
    assert combined[0]["context"] != combined[1]["context"]


def test_similar_source_versions_are_not_combined():
    first = "a" * 200 + "quote" + "x" * 200
    second = "a" * 200 + "quote" + "y" * 200
    combined = review._overlapping_windows(
        [packet("v1", 1, first, "quote"), packet("v2", 2, second, "quote")], 40,
    )
    assert combined[0]["context"] in first
    assert combined[1]["context"] in second
    assert combined[0]["context"] != combined[1]["context"]


def test_shared_original_text_does_not_admit_a_formula_from_another_citation():
    original = "Equation $y=x^2$ and equation $z=t^2$."
    evidence = [packet("one", 1, original, "$y=x^2$"),
                packet("two", 2, original, "$z=t^2$")]
    unit = SupportUnit("u", "$y=x^2$ [1] and $z=t^2$ [2]", citations=[1, 2])
    sources = review.source_packets(unit, evidence, FullTextCorpus([], {}))
    refs = review.references(sources)
    wrong = next(ref for ref in refs if ref["source_id"] == "two" and ref["tex"] == "z=t^2")
    record = {
        "input_hash": review.input_hash(unit, sources),
        "decisions": [
            review.FormulaDecision(
                formula_id="f1", verdict="matched", source_id="two", reference_id=wrong["id"],
                source_quote="z=t^2", reason="wrong citation despite identical source text",
                checks=review.FormulaAspects(**{
                    key: "same" for key in review.FormulaAspects.model_fields
                }),
            ).model_dump(),
            review.FormulaDecision(
                formula_id="f2", verdict="uncertain", reason="not checked",
                checks=review.FormulaAspects(**{
                    key: "uncertain" for key in review.FormulaAspects.model_fields
                }),
            ).model_dump(),
        ],
    }
    issue = review.validate_formula_record(unit, record, evidence, FullTextCorpus([], {}))
    assert issue is not None and "引用范围" in issue
