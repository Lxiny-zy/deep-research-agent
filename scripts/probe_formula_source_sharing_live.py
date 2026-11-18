"""Freeze and compare specialist prompt data flow on an independent public paper.

This evaluates a formula-verification component, not a complete research task.
Preparation performs no model calls; live execution never repairs the samples.
"""

from __future__ import annotations

import argparse
import ast
import asyncio
import hashlib
import inspect
import json
import logging
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from deep_research.document_corpus import FullTextCorpus
from deep_research.workbench import formula_review as review
from deep_research.workbench.support import SupportUnit


def baseline_payload(*args: Any) -> tuple[str | None, int | None]:
    """Use the current serializer with only the window-sharing branch removed."""
    tree = ast.parse(inspect.getsource(review._payload))
    function = tree.body[0]
    assert isinstance(function, ast.FunctionDef)
    removed = 0
    for node in ast.walk(function):
        if not isinstance(node, ast.If):
            continue
        for child in list(node.body):
            if (isinstance(child, ast.If)
                    and any(isinstance(call, ast.Name) and call.id == "_overlapping_windows"
                            for call in ast.walk(child))):
                node.body.remove(child)
                removed += 1
    if removed != 1:
        raise ValueError("Baseline reconstruction no longer matches this candidate")
    namespace = dict(vars(review))
    exec(compile(ast.fix_missing_locations(tree), "frozen-baseline-payload", "exec"), namespace)
    return namespace["_payload"](*args)


def save(path: Path, value: Any) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def prepare(root: Path) -> None:
    text = (root / "attention-is-all-you-need.txt").read_text(encoding="utf-8")
    source = json.loads((root / "source.json").read_text(encoding="utf-8"))
    if hashlib.sha256(text.encode()).hexdigest() != source["text_sha256"]:
        raise ValueError("Independent paper text changed")
    snippets = [
        "We call our particular attention",
        "The two most commonly used attention functions",
        "Instead of performing a single attention function",
    ]
    evidence = []
    for index, snippet in enumerate(snippets, 1):
        start = text.index(snippet)
        quote = text[start:text.index("\n", start)]
        evidence.append({
            "id": f"quote-{index}", "citation": 1, "source": source["source_url"],
            "quote": quote, "context": text, "locator": "public-pdf-text",
        })
    expressions = [
        ("attention-correct", r"\operatorname{Attention}(Q,K,V)="
         r"\operatorname{softmax}\left(\frac{QK^T}{\sqrt{d_k}}\right)V", True),
        ("attention-wrong-scale", r"\operatorname{Attention}(Q,K,V)="
         r"\operatorname{softmax}\left(\frac{QK^T}{d_k}\right)V", False),
        ("multihead-correct", r"\operatorname{MultiHead}(Q,K,V)="
         r"\operatorname{Concat}(head_1,\ldots,head_h)W^O", True),
        ("multihead-wrong-sum", r"\operatorname{MultiHead}(Q,K,V)="
         r"\left(\sum_{i=1}^{h}head_i\right)W^O", False),
    ]
    cases = []
    corpus = FullTextCorpus([], {})
    for index, (name, expression, expected) in enumerate(expressions):
        unit = SupportUnit(name, f"The paper defines ${expression}$ [1].", citations=[1])
        pending = review.scoped_formulas(unit)
        packets = review.source_packets(unit, evidence, corpus)
        # Source packets normally restore the original from the corpus. This
        # component harness supplies the same public original directly.
        packets = [{**packet, "context": text} for packet in packets]
        refs = review.references(packets)
        baseline, baseline_width = baseline_payload(unit, pending, packets, refs, 200000)
        candidate, candidate_width = review._payload(unit, pending, packets, refs, 200000)
        if baseline is None or candidate is None or candidate_width != baseline_width:
            raise ValueError("Comparison must keep the same source window")
        if len(candidate) > len(baseline):
            raise ValueError("Candidate input grew")
        cases.append({
            "id": name, "unit": vars(unit), "evidence": evidence,
            "expected_admitted": expected,
            "order": ["baseline", "candidate"] if index % 2 == 0 else ["candidate", "baseline"],
            "baseline": baseline, "candidate": candidate,
            "baseline_window": baseline_width, "candidate_window": candidate_width,
        })
    plan = {
        "frozen_at": datetime.now(UTC).isoformat(), "source": source,
        "scope": "formula_specialist_dataflow_not_full_task_acceptance",
        "criterion": {
            "quality": (
                "Report every first outcome; correct and adversarial cases retain their oracle"
            ),
            "input": "Compare reported provider input tokens and serialized chars separately",
            "latency": (
                "Descriptive paired times only; alternating order does not prove significance"
            ),
            "failures": "No rewriting, relaxing criteria or automatic replay of interrupted cells",
            "production_policy": (
                "Use configured model and production parse retries; count all attempts"
            ),
        },
        "serializer_sha256": hashlib.sha256(
            inspect.getsource(review._payload).encode(),
        ).hexdigest(),
        "cases": cases,
    }
    path = root / "frozen-plan.json"
    if path.exists():
        raise ValueError("Holdout plan already frozen; do not overwrite")
    save(path, plan)
    print(json.dumps({"frozen_cases": len(cases), "live_model_calls": 0,
                      "windows": [case["baseline_window"] for case in cases]}))


async def run(root: Path, alias: str) -> None:
    from deep_research.llm import LLM
    from deep_research.models import Source
    from deep_research.observability import Tracer
    from scripts.accept_delivery_live import remote_profile

    plan_path = root / "frozen-plan.json"
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    text = (root / "attention-is-all-you-need.txt").read_text(encoding="utf-8")
    if hashlib.sha256(text.encode()).hexdigest() != plan["source"]["text_sha256"]:
        raise ValueError("Frozen independent source changed")
    if (hashlib.sha256(inspect.getsource(review._payload).encode()).hexdigest()
            != plan["serializer_sha256"]):
        raise ValueError("Frozen candidate serializer changed")
    results_path = root / "live-results.json"
    if results_path.exists():
        raise ValueError("Live ledger already exists; preserve first outcomes, do not rerun")
    logging.disable(logging.CRITICAL)
    profile = remote_profile(alias)
    tracer = Tracer()
    tracer.cache_scope = "independent-formula-sharing:" + plan["source"]["text_sha256"]
    llm = LLM.from_params(
        tracer, api_key=profile["api_key"], base_url=profile["base_url"], model=profile["model"],
        timeout=max(180, profile.get("request_timeout", 180)),
        user_agent="deep-research-system-design-evaluation",
        temperature=profile.get("temperature", 0.3),
        parameter_mode=profile.get("parameter_mode", "temperature"),
        reasoning_effort=profile.get("reasoning_effort", "medium"),
        context_window_tokens=profile.get("context_window_tokens"),
        max_output_tokens=profile.get("max_output_tokens"),
    ).for_role("evidence_verifier")
    result: dict[str, Any] = {
        "started_at": datetime.now(UTC).isoformat(),
        "plan_sha256": hashlib.sha256(plan_path.read_bytes()).hexdigest(),
        "model": profile["model"], "scope": plan["scope"], "cells": [],
    }
    save(results_path, result)
    corpus = FullTextCorpus([Source(
        title="Attention Is All You Need", url=plan["source"]["source_url"], content=text,
    )], {})
    try:
        for case in plan["cases"]:
            for variant in case["order"]:
                cell = {"case": case["id"], "variant": variant, "status": "started",
                        "expected_admitted": case["expected_admitted"],
                        "serialized_input_chars": len(case[variant])}
                result["cells"].append(cell)
                save(results_path, result)
                started, offset = time.monotonic(), len(tracer.events)
                try:
                    response = await llm.parse(
                        review._SYSTEM, case[variant], review.FormulaDecisions, temperature=0.0,
                    )
                    unit = SupportUnit(**case["unit"])
                    packets = review.source_packets(unit, case["evidence"], corpus)
                    record = {"input_hash": review.input_hash(unit, packets),
                              "decisions": response.model_dump(mode="json")["decisions"]}
                    issue = review.validate_formula_record(unit, record, case["evidence"], corpus)
                    cell.update(status="completed", admitted=issue is None,
                                oracle_matches=(issue is None) == case["expected_admitted"],
                                issue=issue, decisions=record["decisions"])
                except Exception as exc:
                    cell.update(status="error", error_type=type(exc).__name__)
                    # An interrupted request is never automatically restarted.
                    from deep_research.execution_policy import automatic_retry_blocked

                    if automatic_retry_blocked(exc):
                        raise
                finally:
                    cell["seconds"] = round(time.monotonic() - started, 3)
                    cell["model_calls"] = [(event.data or {})["model_call"]
                                           for event in tracer.events[offset:]
                                           if (event.data or {}).get("model_call")]
                    serialized = json.dumps(result, ensure_ascii=False)
                    if profile["api_key"] in serialized:
                        raise RuntimeError("Credential must not be persisted")
                    save(results_path, result)
                print(json.dumps({key: cell.get(key) for key in (
                    "case", "variant", "status", "admitted", "oracle_matches", "seconds",
                )}), flush=True)
    finally:
        await llm.aclose()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--holdout", type=Path, required=True)
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--authorized-ssh")
    args = parser.parse_args()
    if args.prepare:
        prepare(args.holdout)
    elif args.authorized_ssh:
        asyncio.run(run(args.holdout, args.authorized_ssh))
    else:
        parser.error("Live execution requires the authorized SSH alias")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Probe stopped: {type(exc).__name__}", file=sys.stderr)
        sys.exit(1)
