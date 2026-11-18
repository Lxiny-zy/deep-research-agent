"""Diagnostic identities must distinguish retries, generation and missing evidence."""

from scripts.analyze_orchestration_runs import profile_input_identity


def call(key, operation, **overrides):
    return {
        "call_id": key, "operation_id": operation, "attempt": 1,
        "input_fingerprint": "input", "request_fingerprint": "request",
        "status": "succeeded", "run_id": "run", "request_id": "turn", "trace_id": "trace",
        **overrides,
    }


def hit(origin, **overrides):
    return {"seq": 8, "data": {"verification_reuse": {
        "source_call_id": origin["call_id"],
        "source_operation_id": origin["operation_id"],
        "input_fingerprint": origin["input_fingerprint"],
        "request_fingerprint": origin["request_fingerprint"],
        **overrides,
    }}}


def test_transport_retry_and_distinct_generations_are_separate_diagnostic_categories():
    first = call("a", "op", status="failed")
    retry = call("b", "op", attempt=2, retry_reason="transport_retry")
    retry_only = profile_input_identity([first, retry], [])
    assert retry_only["identical_input_groups"][0]["kind"] == "retry_only"
    same = call("c", "other")
    repeated = profile_input_identity([first, retry, same], [])
    assert repeated["identical_input_groups"][0]["kind"] == "cross_operation_same_request"
    stronger = call("d", "stronger", request_fingerprint="high-reasoning")
    changed = profile_input_identity([first, retry, stronger], [])
    assert changed["identical_input_groups"][0]["kind"] == "cross_operation_different_request"
    assert changed["identical_input_groups"][0]["calls"][0]["status"] == "failed"


def test_schema_retry_origin_links_to_corrected_input_and_mismatch_stays_visible():
    first = call("a", "op")
    repaired = call("b", "op", input_fingerprint="corrected", request_fingerprint="repaired")
    result = profile_input_identity([first, repaired], [
        hit(repaired), hit(repaired, input_fingerprint=first["input_fingerprint"]),
    ])
    assert not result["identical_input_groups"]
    assert result["verification_reuse"]["provenance_statuses"] == {
        "matched": 1, "metadata_mismatch": 1,
    }


def test_unknown_historical_identity_and_missing_origin_do_not_imply_zero_cost():
    unknown = call("a", "op", input_fingerprint=None, request_fingerprint=None)
    absent = call("not-in-ledger", "other")
    result = profile_input_identity([unknown], [hit(absent)])
    assert result["unobserved_calls"] == 1 and result["calls_with_fingerprint"] == 0
    assert result["verification_reuse"]["provenance_statuses"] == {
        "origin_not_in_call_ledger": 1,
    }
    assert "partial historical coverage" in result["warning"]


def test_distinct_run_turn_and_trace_scopes_are_not_grouped_as_repeated_inputs():
    first = call("a", "op")
    other_run = call("b", "op2", run_id="other")
    other_turn = call("c", "op3", request_id="later")
    other_trace = call("d", "op4", trace_id="different")
    result = profile_input_identity([first, other_run, other_turn, other_trace], [])
    assert result["calls_with_fingerprint"] == 4
    assert not result["identical_input_groups"]


def test_failed_origin_is_not_counted_as_a_linked_successful_result():
    failed = call("a", "op", status="failed")
    result = profile_input_identity([failed], [hit(failed)])
    assert result["verification_reuse"]["provenance_statuses"] == {
        "origin_not_succeeded": 1,
    }
