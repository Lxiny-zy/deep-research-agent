"""Deterministic benchmark regression gates for CI and release checks."""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class RegressionPolicy:
    min_citation_snapshot_coverage: float = 0.95
    max_unsupported_claim_rate: float = 0.05
    max_conflict_rate: float = 0.10
    max_judge_score_drop: float = 0.25
    max_token_increase_rate: float = 0.25
    require_same_dataset: bool = True
    require_same_source_snapshots: bool = False


@dataclass(frozen=True)
class RegressionFailure:
    scope: str
    metric: str
    actual: float | str
    expected: float | str
    message: str


@dataclass
class RegressionReport:
    failures: list[RegressionFailure] = field(default_factory=list)
    checks: int = 0

    @property
    def passed(self) -> bool:
        return not self.failures


def load_benchmark(path: Path | str) -> dict[str, Any]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schema_version") != 1:
        raise ValueError("unsupported benchmark schema")
    if not isinstance(data.get("rows"), list):
        raise ValueError("benchmark rows must be a list")
    dataset_hash = data.get("dataset_sha256")
    if not isinstance(dataset_hash, str) or len(dataset_hash) != 64:
        raise ValueError("benchmark dataset_sha256 is missing or invalid")
    expected_hash = data.get("rows_sha256")
    if not isinstance(expected_hash, str) or len(expected_hash) != 64:
        raise ValueError("benchmark rows_sha256 is missing or invalid")
    encoded_rows = json.dumps(data["rows"], ensure_ascii=False, sort_keys=True)
    actual_hash = hashlib.sha256(encoded_rows.encode("utf-8")).hexdigest()
    if actual_hash != expected_hash:
        raise ValueError("benchmark rows_sha256 mismatch")
    seen: set[tuple[str, str, int]] = set()
    for index, row in enumerate(data["rows"]):
        if not isinstance(row, dict):
            raise ValueError(f"benchmark row {index} must be an object")
        key = _row_key(row)
        if key is None:
            raise ValueError(f"benchmark row {index} has an invalid identity")
        if key in seen:
            raise ValueError(f"benchmark contains duplicate row identity: {key}")
        seen.add(key)
    return data


def _as_float(value: object, *, field_name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ValueError(f"benchmark field {field_name} must be numeric")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"benchmark field {field_name} must be finite")
    return result


def _read_float(
    report: RegressionReport, scope: str, metrics: dict[str, Any], field_name: str
) -> float | None:
    """Read a required numeric metric without turning malformed input into a crash."""

    if field_name not in metrics:
        report.failures.append(
            RegressionFailure(
                scope=scope,
                metric=f"missing_{field_name}",
                actual="missing",
                expected="finite numeric",
                message=f"required benchmark field {field_name} is missing",
            )
        )
        return None
    try:
        return _as_float(metrics[field_name], field_name=field_name)
    except ValueError as exc:
        report.failures.append(
            RegressionFailure(
                scope=scope,
                metric=field_name,
                actual=repr(metrics[field_name]),
                expected="finite numeric",
                message=str(exc),
            )
        )
        return None


def _read_row_float(
    report: RegressionReport, scope: str, row: dict[str, Any], field_name: str
) -> float | None:
    return _read_float(report, scope, row, field_name)


def _row_key(row: dict[str, Any]) -> tuple[str, str, int] | None:
    case_id = row.get("case_id")
    workflow = row.get("workflow")
    repeat_index = row.get("repeat_index", 0)
    if (
        not isinstance(case_id, str)
        or not case_id.strip()
        or not isinstance(workflow, str)
        or not workflow.strip()
        or type(repeat_index) is not int
        or repeat_index < 0
    ):
        return None
    return case_id, workflow, repeat_index


def _index_rows(
    rows: list[Any], report: RegressionReport, *, source: str
) -> dict[tuple[str, str, int], dict[str, Any]]:
    indexed: dict[tuple[str, str, int], dict[str, Any]] = {}
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            report.failures.append(
                RegressionFailure(
                    scope=f"{source}/row-{index}",
                    metric="invalid_row",
                    actual=type(row).__name__,
                    expected="object with case_id, workflow and non-negative repeat_index",
                    message="benchmark row has an invalid shape or identity",
                )
            )
            continue
        key = _row_key(row)
        if key is None:
            report.failures.append(
                RegressionFailure(
                    scope=f"{source}/row-{index}",
                    metric="invalid_row_identity",
                    actual=repr((row.get("case_id"), row.get("workflow"), row.get("repeat_index"))),
                    expected="non-empty case_id/workflow and non-negative integer repeat_index",
                    message="benchmark row identity is invalid",
                )
            )
            continue
        if key in indexed:
            report.failures.append(
                RegressionFailure(
                    scope=f"{source}/{key[1]}/{key[0]}/repeat-{key[2]}",
                    metric="duplicate_rows",
                    actual="duplicate identity",
                    expected="one row per case/workflow/repetition",
                    message="duplicate benchmark rows must not silently overwrite one another",
                )
            )
            continue
        indexed[key] = row
    return indexed


def _unsupported_rate(metrics: dict[str, Any]) -> float:
    total = _as_float(metrics.get("total_findings", 0), field_name="total_findings")
    supported = _as_float(
        metrics.get("semantically_supported", 0), field_name="semantically_supported"
    )
    return max(0.0, (total - supported) / total) if total else 1.0


def _conflict_rate(metrics: dict[str, Any]) -> float:
    total = _as_float(metrics.get("total_findings", 0), field_name="total_findings")
    conflicted = _as_float(metrics.get("conflicted", 0), field_name="conflicted")
    return conflicted / total if total else 0.0


def evaluate_regression(
    candidate: dict[str, Any],
    baseline: dict[str, Any] | None = None,
    *,
    policy: RegressionPolicy | None = None,
) -> RegressionReport:
    policy = policy or RegressionPolicy()
    report = RegressionReport()
    if baseline is not None and candidate.get("judge_protocol") != baseline.get("judge_protocol"):
        report.failures.append(
            RegressionFailure(
                scope="benchmark",
                metric="judge_protocol",
                actual=str(candidate.get("judge_protocol")),
                expected=str(baseline.get("judge_protocol")),
                message="judge protocol differs; regenerate the baseline before comparing scores",
            )
        )
    raw_candidate_rows = candidate.get("rows")
    if not isinstance(raw_candidate_rows, list) or not raw_candidate_rows:
        report.failures.append(
            RegressionFailure(
                scope="benchmark",
                metric="empty_rows",
                actual="empty" if isinstance(raw_candidate_rows, list) else "missing",
                expected="at least one row",
                message="candidate benchmark must contain at least one result row",
            )
        )
    candidate_rows = _index_rows(
        raw_candidate_rows if isinstance(raw_candidate_rows, list) else [],
        report,
        source="candidate",
    )

    matrix_fields_present = any(
        field_name in candidate for field_name in ("dataset", "workflows", "repetitions")
    )
    if matrix_fields_present:
        dataset = candidate.get("dataset")
        workflows = candidate.get("workflows")
        repetitions = candidate.get("repetitions", 1)
        if (
            not isinstance(dataset, list)
            or not dataset
            or any(not isinstance(case_id, str) or not case_id.strip() for case_id in dataset)
            or len(set(dataset)) != len(dataset)
            or not isinstance(workflows, list)
            or not workflows
            or any(not isinstance(workflow, str) or not workflow.strip() for workflow in workflows)
            or len(set(workflows)) != len(workflows)
            or type(repetitions) is not int
            or repetitions < 1
        ):
            report.failures.append(
                RegressionFailure(
                    scope="benchmark",
                    metric="invalid_evaluation_matrix",
                    actual="invalid dataset/workflows/repetitions metadata",
                    expected="unique non-empty IDs and a positive repetition count",
                    message="evaluation matrix metadata must define unique expected cells",
                )
            )
        else:
            expected_rows = {
                (case_id, workflow, repeat_index)
                for case_id in dataset
                for workflow in workflows
                for repeat_index in range(repetitions)
            }
            actual_rows = set(candidate_rows)
            if actual_rows != expected_rows:
                report.failures.append(
                    RegressionFailure(
                        scope="benchmark",
                        metric="incomplete_evaluation_matrix",
                        actual=str(sorted(actual_rows)),
                        expected=str(sorted(expected_rows)),
                        message="candidate must contain exactly one row for every declared cell",
                    )
                )

    if baseline is not None and policy.require_same_dataset:
        report.checks += 1
        if candidate.get("dataset") != baseline.get("dataset") or candidate.get(
            "dataset_sha256"
        ) != baseline.get("dataset_sha256"):
            report.failures.append(
                RegressionFailure(
                    scope="benchmark",
                    metric="dataset",
                    actual=str(candidate.get("dataset")),
                    expected=str(baseline.get("dataset")),
                    message="candidate dataset differs from baseline",
                )
            )

    for key, row in candidate_rows.items():
        scope = f"{key[1]}/{key[0]}/repeat-{key[2]}"
        run_status = row.get("run_status", "complete")
        judge_status = row.get("judge_status", "complete")
        if run_status != "complete":
            report.failures.append(
                RegressionFailure(
                    scope=scope,
                    metric="run_status",
                    actual=str(run_status),
                    expected="complete",
                    message="incomplete research attempts cannot pass benchmark gates",
                )
            )
            continue
        if judge_status != "complete":
            report.failures.append(
                RegressionFailure(
                    scope=scope,
                    metric="judge_status",
                    actual=str(judge_status),
                    expected="complete",
                    message="unscored research attempts cannot pass benchmark gates",
                )
            )
            continue
        if row.get("cleanup_error_type"):
            report.failures.append(
                RegressionFailure(
                    scope=scope,
                    metric="cleanup_status",
                    actual=str(row["cleanup_error_type"]),
                    expected="no cleanup error",
                    message="agent cleanup failed for this benchmark cell",
                )
            )
        if row.get("metrics_error_type"):
            report.failures.append(
                RegressionFailure(
                    scope=scope,
                    metric="metrics_status",
                    actual=str(row["metrics_error_type"]),
                    expected="metrics collected or explicitly absent by protocol",
                    message="deterministic metrics collection failed for this benchmark cell",
                )
            )
        metrics = row.get("metrics")
        if not isinstance(metrics, dict):
            report.failures.append(
                RegressionFailure(
                    scope=scope,
                    metric="metrics",
                    actual="missing",
                    expected="present",
                    message="deterministic metrics are required for regression gating",
                )
            )
            continue

        # Validate every required scalar before applying thresholds.  Missing
        # fields must not silently become zero, and non-finite values must not
        # evade a gate through Python's comparison semantics.
        _read_row_float(report, scope, row, "score_average")
        _read_row_float(report, scope, row, "tokens")
        coverage = _read_float(report, scope, metrics, "cited_source_snapshot_coverage")
        total = _read_float(report, scope, metrics, "total_findings")
        supported = _read_float(report, scope, metrics, "semantically_supported")
        conflicted = _read_float(report, scope, metrics, "conflicted")
        if total is None or supported is None or conflicted is None:
            unsupported = None
            conflict = None
        else:
            if total <= 0:
                report.failures.append(
                    RegressionFailure(
                        scope=scope,
                        metric="empty_findings",
                        actual=total,
                        expected="> 0",
                        message="candidate result contains no findings to evaluate",
                    )
                )
                unsupported = 1.0
                conflict = 0.0
            else:
                unsupported = max(0.0, (total - supported) / total)
                conflict = conflicted / total
            if supported < 0 or supported > total:
                report.failures.append(
                    RegressionFailure(
                        scope=scope,
                        metric="semantically_supported",
                        actual=supported,
                        expected=f"between 0 and {total}",
                        message="supported findings must be within total findings",
                    )
                )
            if conflicted < 0 or conflicted > total:
                report.failures.append(
                    RegressionFailure(
                        scope=scope,
                        metric="conflicted",
                        actual=conflicted,
                        expected=f"between 0 and {total}",
                        message="conflicted findings must be within total findings",
                    )
                )
        if coverage is not None and not 0 <= coverage <= 1:
            report.failures.append(
                RegressionFailure(
                    scope=scope,
                    metric="cited_source_snapshot_coverage",
                    actual=coverage,
                    expected="between 0 and 1",
                    message="coverage must be a probability",
                )
            )
        for metric, actual, expected, relation in (
            (
                "citation_snapshot_coverage",
                coverage,
                policy.min_citation_snapshot_coverage,
                "minimum",
            ),
            (
                "unsupported_claim_rate",
                unsupported,
                policy.max_unsupported_claim_rate,
                "maximum",
            ),
            ("conflict_rate", conflict, policy.max_conflict_rate, "maximum"),
        ):
            if actual is None:
                continue
            report.checks += 1
            failed = actual < expected if relation == "minimum" else actual > expected
            if failed:
                report.failures.append(
                    RegressionFailure(
                        scope=scope,
                        metric=metric,
                        actual=round(actual, 4),
                        expected=round(expected, 4),
                        message=f"{metric} violates configured {relation}",
                    )
                )

    if baseline is None:
        return report

    raw_baseline_rows = baseline.get("rows", [])
    baseline_rows = _index_rows(
        raw_baseline_rows if isinstance(raw_baseline_rows, list) else [],
        report,
        source="baseline",
    )
    report.checks += 1
    missing = sorted(set(baseline_rows) - set(candidate_rows))
    if missing:
        report.failures.append(
            RegressionFailure(
                scope="benchmark",
                metric="missing_rows",
                actual=str(missing),
                expected="all baseline rows",
                message="candidate is missing baseline workflow/case/repetition cells",
            )
        )
    extra = sorted(set(candidate_rows) - set(baseline_rows))
    if extra:
        report.failures.append(
            RegressionFailure(
                scope="benchmark",
                metric="extra_rows",
                actual=str(extra),
                expected="the same case/workflow/repetition cells as baseline",
                message="candidate and baseline repetition identities must match exactly",
            )
        )

    for key in sorted(set(candidate_rows) & set(baseline_rows)):
        scope = f"{key[1]}/{key[0]}/repeat-{key[2]}"
        candidate_row = candidate_rows[key]
        baseline_row = baseline_rows[key]
        if (
            candidate_row.get("run_status", "complete") != "complete"
            or candidate_row.get("judge_status", "complete") != "complete"
        ):
            continue
        if policy.require_same_source_snapshots:
            report.checks += 1
            candidate_snapshot = candidate_row.get("source_snapshot_sha256")
            baseline_snapshot = baseline_row.get("source_snapshot_sha256")
            if (
                not isinstance(candidate_snapshot, str)
                or not candidate_snapshot
                or not isinstance(baseline_snapshot, str)
                or not baseline_snapshot
            ):
                report.failures.append(
                    RegressionFailure(
                        scope=scope,
                        metric="source_snapshot_missing",
                        actual=str(candidate_snapshot),
                        expected="non-empty matching source snapshot hashes",
                        message="fixed-source comparison requires hashes for both rows",
                    )
                )
            elif candidate_snapshot != baseline_snapshot:
                report.failures.append(
                    RegressionFailure(
                        scope=scope,
                        metric="source_snapshot_drift",
                        actual=candidate_snapshot,
                        expected=baseline_snapshot,
                        message=(
                            "candidate and baseline were evaluated against different source "
                            "snapshots"
                        ),
                    )
                )
        candidate_score = _read_row_float(report, scope, candidate_row, "score_average")
        baseline_score = _read_row_float(report, scope, baseline_row, "score_average")
        if candidate_score is None or baseline_score is None:
            continue
        score_drop = baseline_score - candidate_score
        report.checks += 1
        if score_drop > policy.max_judge_score_drop:
            report.failures.append(
                RegressionFailure(
                    scope=scope,
                    metric="judge_score_drop",
                    actual=round(score_drop, 4),
                    expected=policy.max_judge_score_drop,
                    message="judge score dropped beyond tolerance",
                )
            )

        candidate_tokens = _read_row_float(report, scope, candidate_row, "tokens")
        baseline_tokens = _read_row_float(report, scope, baseline_row, "tokens")
        if candidate_tokens is None or baseline_tokens is None:
            continue
        if baseline_tokens == 0:
            token_increase = float("inf") if candidate_tokens > 0 else 0.0
        else:
            token_increase = (candidate_tokens - baseline_tokens) / baseline_tokens
        report.checks += 1
        if token_increase > policy.max_token_increase_rate:
            report.failures.append(
                RegressionFailure(
                    scope=scope,
                    metric="token_increase_rate",
                    actual=(
                        "infinite" if token_increase == float("inf") else round(token_increase, 4)
                    ),
                    expected=policy.max_token_increase_rate,
                    message="token use increased beyond tolerance",
                )
            )
    return report


def format_regression(report: RegressionReport) -> str:
    if report.passed:
        return f"PASS: {report.checks} regression checks passed"
    lines = [f"FAIL: {len(report.failures)} of {report.checks} regression checks failed"]
    lines.extend(
        f"- [{failure.scope}] {failure.metric}: actual={failure.actual}, "
        f"expected={failure.expected} ({failure.message})"
        for failure in report.failures
    )
    return "\n".join(lines)
