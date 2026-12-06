"""Durable, run-scoped subquestion results independent of the enclosing step."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from .artifacts import ArtifactStore
from .models import Finding, ResearchResult


class ResearchProgressError(RuntimeError):
    """A required progress record cannot be saved or safely restored."""


def _digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


class ResearchProgress:
    def __init__(
        self, store: ArtifactStore, scope: dict[str, Any], *, scratch: dict[str, Any] | None = None
    ) -> None:
        self.store = store
        self.scope = _digest({"version": 1, **scope})
        self.scratch = scratch

    def mark_batch(self, key: str, digest: str) -> None:
        from .execution_policy import COMMITTED_EXTRACTION_PROGRESS_KEY

        if self.scratch is not None:
            self.scratch.setdefault(COMMITTED_EXTRACTION_PROGRESS_KEY, {})[key] = digest

    def key(self, question: str, context: list[Finding] | None) -> str:
        return _digest(
            {
                "scope": self.scope,
                "question": question,
                "context": [finding.model_dump(mode="json") for finding in context or []],
            }
        )

    def load(self, key: str, question: str) -> ResearchResult | None:
        try:
            text = self.store.read_control_text(f"research/{key}.json")
        except FileNotFoundError:
            return None
        except Exception as exc:
            raise ResearchProgressError("子问题进度读取失败，未重新执行付费检索") from exc
        try:
            saved = json.loads(text)
            if saved["key"] != key or saved["digest"] != _digest(saved["result"]):
                raise ValueError("progress binding mismatch")
            result = ResearchResult.model_validate(saved["result"])
            if result.sub_question != question or result.extraction_audit is None:
                raise ValueError("progress question or source audit mismatch")
        except Exception as exc:
            raise ResearchProgressError("子问题进度校验失败，不能复用或静默覆盖") from exc
        from .workbench.extraction_progress import checkpointable

        if not checkpointable(result):
            return None
        return result

    def save(self, key: str, result: ResearchResult) -> bool:
        from .workbench.extraction_progress import checkpointable

        # Legacy/direct callers may provide findings without raw source audits,
        # and transient transport/verifier failures must remain retryable.
        if result.extraction_audit is None or not checkpointable(result):
            return False
        data = result.model_dump(mode="json")
        try:
            self.store.write_control_json(
                f"research/{key}.json",
                {
                    "key": key,
                    "digest": _digest(data),
                    "result": data,
                },
            )
        except Exception as exc:
            raise ResearchProgressError("子问题进度保存失败，已停止继续消耗模型调用") from exc
        return True


current_extraction_progress: ContextVar[tuple[ResearchProgress, str] | None] = ContextVar(
    "extraction_progress", default=None
)


@contextmanager
def extraction_progress_scope(progress: ResearchProgress | None, key: str) -> Iterator[None]:
    token = current_extraction_progress.set((progress, key) if progress is not None else None)
    try:
        yield
    finally:
        current_extraction_progress.reset(token)


@contextmanager
def extraction_context_scope(
    ctx: Any, role: str, question: str, scratch: dict[str, Any] | None = None
) -> Iterator[None]:
    """Apply batch recovery to attachment and named-paper readers too."""
    progress = (
        ResearchProgress(ctx.artifact_store, {"run_id": ctx.run_id, "role": role}, scratch=scratch)
        if isinstance(ctx.artifact_store, ArtifactStore) and ctx.run_id else None
    )
    with extraction_progress_scope(progress, progress.key(question, None) if progress else ""):
        yield
