"""Profile frozen real-run evidence without submitting, revising or judging reports.

Final model-call files contain one latest transition per call_id. Reported
tokens, aggregate request duration and wall time are distinct measurements.
The output describes the recorded audit results, not independent truth labels.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

BASELINES = ("dataAnalysis", "paperRead", "peerReview", "litReview")


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def freeze(root: Path, output: Path) -> dict[str, Any]:
    """Refuse silently replacing baseline files after the first analysis."""
    manifest_path = output / "frozen-baselines.json"
    files: list[Path] = []
    for template in BASELINES:
        files.extend([
            root / f"{template}-input.json",
            root / template / "state.json",
            root / template / "detail.json",
            root / template / "model-calls-final.json",
        ])
        originals = sorted((root / template).glob("report-original.*"))
        if not originals:
            raise ValueError(f"No retained original report for {template}")
        files.extend(originals)
    fingerprints = {str(path.relative_to(root)): sha256(path) for path in files}
    if manifest_path.exists():
        manifest = read_json(manifest_path)
        if manifest["files"] != fingerprints:
            raise ValueError("Frozen baseline evidence changed; retain it and investigate")
        return manifest
    manifest = {
        "frozen_at": datetime.now(UTC).isoformat(),
        "root": str(root.resolve()),
        "files": fingerprints,
        "purpose": "diagnostic_baseline_not_holdout_or_same_snapshot_comparison",
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def call_totals(calls: list[dict[str, Any]]) -> dict[str, Any]:
    def usage(key: str) -> int:
        return sum((call.get("usage") or {}).get(key) or 0 for call in calls)

    return {
        "calls": len(calls),
        "statuses": dict(Counter(call["status"] for call in calls)),
        "reported_total_tokens": usage("total_tokens"),
        "reported_input_tokens": usage("input_tokens"),
        "reported_output_tokens": usage("output_tokens"),
        "reported_cached_input_tokens": usage("cached_input_tokens"),
        "reported_reasoning_tokens": usage("reasoning_tokens"),
        "calls_without_reported_usage": sum(not call.get("usage") for call in calls),
        "sum_request_duration_ms": sum(call.get("duration_ms") or 0 for call in calls),
        "sum_provider_wait_ms": sum(call.get("provider_wait_ms") or 0 for call in calls),
    }


def profile_input_identity(
    calls: list[dict[str, Any]], events: list[dict[str, Any]],
) -> dict[str, Any]:
    """Describe repeated inputs and reuse provenance without inferring waste.

    Each caller supplies the latest transition per actual call. A missing
    origin may reflect event/ledger coverage and is not proof of invalid reuse.
    """
    groups: dict[tuple[Any, ...], list[dict[str, Any]]] = defaultdict(list)
    for call in calls:
        if call.get("input_fingerprint"):
            scope = tuple(call.get(key) for key in ("run_id", "request_id", "trace_id"))
            groups[(*scope, call["input_fingerprint"])].append(call)
    repeated = []
    for group in groups.values():
        if len(group) < 2:
            continue
        operations = {call["operation_id"] for call in group}
        requests = {call.get("request_fingerprint") for call in group}
        kind = (
            "retry_only" if len(operations) == 1 else
            "request_identity_unavailable" if None in requests else
            "cross_operation_same_request" if len(requests) == 1 else
            "cross_operation_different_request"
        )
        repeated.append({
            "input_fingerprint": group[0]["input_fingerprint"],
            "kind": kind,
            "operation_ids": sorted(operations),
            "call_ids": [call["call_id"] for call in group],
            "calls": [{key: call.get(key) for key in (
                "call_id", "operation_id", "attempt", "retry_reason", "status",
                "role", "schema", "request_fingerprint",
            )} for call in group],
        })
    by_id = {call["call_id"]: call for call in calls}
    hits = []
    for event in events:
        reuse = (event.get("data") or {}).get("verification_reuse")
        if not isinstance(reuse, dict):
            continue
        origin = by_id.get(reuse.get("source_call_id"))
        if origin is None:
            status = "origin_not_in_call_ledger"
        elif origin.get("status") != "succeeded":
            status = "origin_not_succeeded"
        elif any(
            not reuse.get(key) or reuse[key] != origin.get(field)
            for key, field in (
                ("source_operation_id", "operation_id"),
                ("input_fingerprint", "input_fingerprint"),
                ("request_fingerprint", "request_fingerprint"),
            )
        ):
            status = "metadata_mismatch"
        else:
            status = "matched"
        hits.append({
            "event_seq": event.get("seq"),
            "source_call_id": reuse.get("source_call_id"),
            "source_operation_id": reuse.get("source_operation_id"),
            "role": reuse.get("role"), "schema": reuse.get("schema"),
            "provenance_status": status,
        })
    return {
        "calls_with_fingerprint": sum(len(group) for group in groups.values()),
        "unobserved_calls": sum(not call.get("input_fingerprint") for call in calls),
        "identical_input_groups": repeated,
        "verification_reuse": {
            "observed_events": len(hits),
            "provenance_statuses": dict(Counter(hit["provenance_status"] for hit in hits)),
            "events": hits,
        },
        "warning": (
            "Identical input and cross-operation requests do not establish unnecessary work; "
            "reuse events require origin linkage and do not measure avoided provider tokens. "
            "Missing origin or events may reflect partial historical coverage."
        ),
    }


def profile_case(root: Path, template: str) -> dict[str, Any]:
    folder = root / template
    state = read_json(folder / "state.json")
    detail = read_json(folder / "detail.json")
    transitions = read_json(folder / "model-calls-final.json")
    latest: dict[str, dict[str, Any]] = {}
    for call in transitions:
        if call.get("run_id") != state["run_id"]:
            raise ValueError(f"Model-call evidence belongs to another run: {template}")
        latest[call["call_id"]] = call
    calls = list(latest.values())
    roles: dict[str, list[dict[str, Any]]] = defaultdict(list)
    schemas: dict[str, list[dict[str, Any]]] = defaultdict(list)
    operations: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for call in calls:
        roles[call.get("role") or "unattributed"].append(call)
        schemas[f"{call.get('role') or 'unattributed'}/{call.get('schema') or 'text'}"].append(call)
        operations[call["operation_id"]].append(call)
    orchestration = detail.get("orchestration") or {}
    scratch = orchestration.get("checkpoint", {}).get("scratch", {})
    review = scratch.get("prose_review", {})
    decisions = review.get("decisions", [])
    events = detail.get("events", [])
    scanned = [row for decision in decisions
               for row in (decision.get("fulltext_review") or {}).get("scanned", [])]
    parts = Counter((row["document"], row["source_hash"], row["start"], row["end"],
                     row["part_hash"]) for row in scanned)
    return {
        "template": template,
        "run_id": state["run_id"],
        "snapshot_id": state["snapshot_id"],
        "first_run_status": state["status"],
        "detail_status": detail["status"],
        "wall_elapsed_seconds": detail["elapsed"],
        "detail_total_tokens": detail["total_tokens"],
        "totals": call_totals(calls),
        "by_role": {key: call_totals(value) for key, value in roles.items()},
        "by_schema": {key: call_totals(value) for key, value in schemas.items()},
        "retried_operations": [
            {"operation_id": key, "calls": [
                {field: call.get(field) for field in (
                    "call_id", "attempt", "role", "schema", "status",
                    "retry_reason", "error_type", "duration_ms",
                )} for call in value
            ]}
            for key, value in operations.items() if len(value) > 1
        ],
        "input_identity": profile_input_identity(calls, events),
        "steps": [{key: step.get(key) for key in (
            "node_id", "label", "kind", "agent", "status", "attempt",
            "started_at", "finished_at", "error",
        )} for step in orchestration.get("steps", [])],
        "recorded_review": {
            "status": review.get("status"),
            "can_revise": review.get("can_revise"),
            "unit_count": len(review.get("units", [])),
            "decision_count": len(decisions),
            "verdicts": dict(Counter(row["verdict"] for row in decisions)),
            "issues": review.get("issues", []),
            "protocol_repairs": review.get("protocol_repairs", []),
            "specialist_statuses": {
                specialist: dict(Counter(
                    row[specialist].get("status", "missing_status")
                    for row in decisions if isinstance(row.get(specialist), dict)
                )) for specialist in ("fulltext_review", "formula_review")
            },
            "fulltext_part_presentations": {
                "rows": len(scanned), "unique_source_parts": len(parts),
                "repeated_presentations": sum(count - 1 for count in parts.values()),
                "warning": "Different assertions require separate judgments of shared source text",
            },
        },
        "event_detail_coverage": {
            "count": len(events),
            "first_seq": min((event["seq"] for event in events), default=None),
            "last_seq": max((event["seq"] for event in events), default=None),
            "warning": (
                "HTTP detail events may be truncated; "
                "use complete persisted call metadata for counts"
            ),
        },
    }


def render(cases: list[dict[str, Any]]) -> str:
    lines = [
        "# 首轮运行的编排诊断数据",
        "",
        "本表来自冻结的原始输入、首轮记录和完整持久化调用元数据。",
        "各样本快照不同，不能据此作同版优劣对照；审核记录不是独立事实真值。",
        "累计请求耗时与等待可能并行重叠，不能相加作为墙钟耗时或浪费量。",
        "未报告用量不按零成本处理。恢复、修订和派生不计入这些首轮样本。",
        "",
        "| 类型 | 首轮状态 | 请求 | 已报告 token | 审核 token 占比 | 墙钟秒 | 审核记录 |",
        "| --- | --- | ---: | ---: | ---: | ---: | --- |",
    ]
    for case in cases:
        total = case["totals"]["reported_total_tokens"]
        verification = case["by_role"].get("evidence_verifier", {}).get("reported_total_tokens", 0)
        lines.append(
            f"| {case['template']} | {case['first_run_status']} | {case['totals']['calls']} "
            f"| {total:,} | {verification / total:.1%} | {case['wall_elapsed_seconds']:.2f} "
            f"| {case['recorded_review']['status']} |"
        )
    for case in cases:
        lines.extend(["", f"## {case['template']}", "",
                      f"运行 `{case['run_id']}`；快照 `{case['snapshot_id']}`。", "",
                      "| 角色 / 输出协议 | 请求 | 已报告 token | 输入 token | 缓存输入 token |",
                      "| --- | ---: | ---: | ---: | ---: |"])
        ordered = sorted(
            case["by_schema"].items(), key=lambda item: -item[1]["reported_total_tokens"],
        )
        for name, totals in ordered:
            lines.append(
                f"| {name} | {totals['calls']} | {totals['reported_total_tokens']:,} "
                f"| {totals['reported_input_tokens']:,} "
                f"| {totals['reported_cached_input_tokens']:,} |"
            )
        lines.extend(["", "该样本的原始审核问题、重试和步骤时间见 `run-profiles.json`。"])
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    manifest = freeze(args.evidence_root, args.output)
    cases = [profile_case(args.evidence_root, template) for template in BASELINES]
    result = {
        "profiled_at": datetime.now(UTC).isoformat(),
        "frozen_at": manifest["frozen_at"],
        "cases": cases,
        "scope": "first_run_system_diagnosis_no_report_revisions_no_truth_labels",
    }
    (args.output / "run-profiles.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
    )
    (args.output / "run-profiles.md").write_text(render(cases), encoding="utf-8")
    print(json.dumps({"cases": len(cases), "frozen_files": len(manifest["files"]),
                      "output": str(args.output)}, ensure_ascii=True))


if __name__ == "__main__":
    main()
