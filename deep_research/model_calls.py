"""Actual model transport attempts, without prompts, secrets or inferred billing."""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from .metrics import metrics

if TYPE_CHECKING:
    from .observability import Tracer


@dataclass
class ModelOperation:
    kind: str
    role: str | None = None
    schema: str | None = None
    id: str = field(default_factory=lambda: uuid4().hex)
    attempts: int = 0
    retry_reason: str | None = None
    generation_task: str | None = None
    reasoning_effort: str | None = None
    reasoning_source: str | None = None
    provider_wait_ms: int = 0


_operation: ContextVar[ModelOperation | None] = ContextVar("model_operation", default=None)
_call_captures: ContextVar[tuple[list[dict[str, Any]], ...]] = ContextVar(
    "model_call_captures", default=(),
)


@contextmanager
def capture_model_calls() -> Iterator[list[dict[str, Any]]]:
    """Capture safe terminal attempt records for the current computation.

    Task-local capture binds provenance even when retries change the prompt.
    It does not scan the tracer's shared event history or retain prompt text.
    """
    calls: list[dict[str, Any]] = []
    token = _call_captures.set((*_call_captures.get(), calls))
    try:
        yield calls
    finally:
        _call_captures.reset(token)


@contextmanager
def model_operation(
    kind: str, *, role: str | None = None, schema: str | None = None,
    generation_task: str | None = None, reasoning_effort: str | None = None,
    reasoning_source: str | None = None,
) -> Iterator[ModelOperation]:
    operation = ModelOperation(
        kind=kind, role=role, schema=schema, generation_task=generation_task,
        reasoning_effort=reasoning_effort, reasoning_source=reasoning_source,
    )
    token = _operation.set(operation)
    try:
        yield operation
    finally:
        _operation.reset(token)


def current_operation() -> ModelOperation:
    return _operation.get() or ModelOperation(kind="generation")


def input_metrics(messages: list[dict[str, str]]) -> dict[str, Any]:
    """Describe exact message content and boundaries without retaining that text."""
    encoded = json.dumps(messages, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return {
        "input_fingerprint": hashlib.sha256(encoded).hexdigest(),
        "input_chars": sum(len(message.get("content", "")) for message in messages),
        "input_message_count": len(messages),
        "input_metric_scope": "message_content_v1_not_provider_tokens",
    }


def request_metrics(request: dict[str, Any]) -> dict[str, Any]:
    """Whitelist generation fields; exclude headers, affinities and credentials.

    Fingerprints identify comparison candidates within a run. They neither
    establish redundant work nor imply that different endpoints behave alike.
    """
    safe = {key: request[key] for key in (
        "model", "messages", "temperature", "reasoning_effort", "max_tokens",
        "max_completion_tokens", "stream", "stream_options",
    ) if key in request}
    return {
        **input_metrics(safe.get("messages", [])),
        "request_fingerprint": hashlib.sha256(
            json.dumps(safe, ensure_ascii=False, sort_keys=True).encode("utf-8"),
        ).hexdigest(),
        "request_metric_scope": "messages_and_generation_v1_no_endpoint_or_credentials",
    }


class ModelCall:
    """One actual SDK/HTTP invocation. Terminal recording is idempotent."""

    def __init__(
        self, tracer: Tracer | None, model: str, *, operation: ModelOperation | None = None,
        retry_reason: str | None = None, request: dict[str, Any] | None = None,
    ) -> None:
        self.tracer = tracer
        self.operation = operation or current_operation()
        self.operation.attempts += 1
        self.id = uuid4().hex
        self.started = time.monotonic()
        self.finished = False
        self.data: dict[str, Any] = {
            "call_id": self.id,
            "operation_id": self.operation.id,
            "attempt": self.operation.attempts,
            "operation": self.operation.kind,
            "role": self.operation.role,
            "schema": self.operation.schema,
            "generation_task": self.operation.generation_task,
            "reasoning_effort": self.operation.reasoning_effort,
            "reasoning_source": self.operation.reasoning_source,
            "provider_wait_ms": self.operation.provider_wait_ms,
            "model": model,
            "retry_reason": retry_reason or self.operation.retry_reason,
            "trace_id": getattr(tracer, "trace_id", None),
            "run_id": getattr(tracer, "run_id", None),
            "request_id": getattr(tracer, "request_id", None),
            "conversation_id": getattr(tracer, "conversation_id", None),
            "call_budget_limit": getattr(getattr(tracer, "call_budget", None), "limit", None),
            "call_budget_used": getattr(getattr(tracer, "call_budget", None), "used", None),
            **(request_metrics(request) if request is not None else {}),
        }
        self.operation.provider_wait_ms = 0
        self._emit("started", "模型请求开始", usage_state="pending")
        metrics.inc("dr_model_http_attempts_total", {"operation": self.operation.kind})

    def _emit(self, status: str, message: str, **details: Any) -> None:
        record = {**self.data, "status": status, **details}
        if status != "started":
            for capture in _call_captures.get():
                capture.append(record)
        if self.tracer is not None:
            self.tracer.emit(
                "LLM", "info", message,
                data={"model_call": record},
            )

    def finish(
        self, status: str = "succeeded", *, error: BaseException | None = None,
        usage: dict[str, int | None] | None = None, finish_reason: str | None = None,
    ) -> None:
        if self.finished:
            return
        self.finished = True
        if error is not None:
            status = (
                "cancelled" if isinstance(error, (asyncio.CancelledError, GeneratorExit))
                else "failed"
            )
        duration_ms = max(0, round((time.monotonic() - self.started) * 1000))
        safe_usage = {
            key: value if type(value) is int and value >= 0 else None
            for key, value in (usage or {}).items()
            if key in {
                "input_tokens", "output_tokens", "reasoning_tokens", "total_tokens",
                "cached_input_tokens", "cache_write_input_tokens",
            }
        }
        usage_state = "reported" if safe_usage.get("total_tokens") is not None else (
            "partial" if any(value is not None for value in safe_usage.values()) else "unavailable"
        )
        # Exception text and provider payloads can contain prompts or credentials.
        self._emit(
            status, "模型请求已结束" if status == "succeeded" else "模型请求未完成",
            duration_ms=duration_ms, finish_reason=finish_reason, usage_state=usage_state,
            usage=safe_usage or None,
            error_type=type(error).__name__ if error is not None else None,
        )
        labels = {"operation": self.operation.kind, "status": status}
        metrics.inc("dr_model_http_results_total", labels)
        metrics.observe("dr_model_http_duration_seconds", duration_ms / 1000, labels)
