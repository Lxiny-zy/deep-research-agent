"""Durable, run-scoped subquestion results independent of the enclosing step."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from .artifacts import ArtifactStore
from .config import Settings
from .models import Finding, ResearchResult, Source, SourceSelection
from .observability import Tracer
from .persistence.repository import LeaseLostError
from .tools.base import SearchTool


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

    def retrieval_key(
        self, parent: str, request: str, backend: str, settings: Settings, *, legacy: bool = False
    ) -> str:
        """Include the resolved role's index and the frozen, non-secret catalog identity."""
        from .reproducibility import RUN_MANIFEST_CHECKPOINT_KEY

        scratch = self.scratch or {}
        manifest = scratch.get(RUN_MANIFEST_CHECKPOINT_KEY) or {}
        return _digest(
            {
                "version": 1 if legacy else 2,
                **({} if legacy else {"reading_tier": settings.research_tier}),
                "parent": parent,
                "backend": backend,
                "providers": settings.search_backends,
                "profiles": settings.search_profile_ids,
                "catalog": manifest.get("catalog_snapshot_hash"),
                "request": request,
                "project": scratch.get("project_id"),
                "owner": scratch.get("project_owner_id"),
                "model": settings.llm_model,
                "screening": settings.intent_source_screening,
                "max_results": settings.results_per_search,
                "fulltext": settings.fulltext_enabled,
                "fulltext_chars": settings.fulltext_max_chars,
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


class QueryProgress:
    """Private snapshots for an unfinished multi-query question, before source policy."""

    def __init__(
        self,
        progress: ResearchProgress,
        key: str,
        recorder: SearchTool,
        tracer: Tracer,
        *,
        legacy_key: str | None = None,
    ) -> None:
        self.progress = progress
        self.key = key
        self.legacy_key = legacy_key
        self.recorder = recorder
        self.tracer = tracer
        self.complete = True

    def _load(
        self, key: str, question: str, query: str
    ) -> tuple[list[Source], list[SourceSelection]] | None:
        try:
            text = self.progress.store.read_control_text(f"research-queries/{key}.json")
        except FileNotFoundError:
            return None
        except LeaseLostError:
            raise
        except Exception as exc:
            raise ResearchProgressError("检索进度读取失败，未重新调用检索服务") from exc
        try:
            saved = json.loads(text)
            data = saved["result"]
            if saved["key"] != key or saved["digest"] != _digest(data):
                raise ValueError("query progress binding mismatch")
            sources = [Source.model_validate(item) for item in data["sources"]]
            records = [SourceSelection.model_validate(item) for item in data["selections"]]
            if not sources or any(
                r.question != question or r.search_query != query for r in records
            ):
                raise ValueError("incomplete or unrelated query progress")
            return sources, records
        except Exception as exc:
            raise ResearchProgressError("检索进度校验失败，不能复用或静默覆盖") from exc

    def _save(self, key: str, sources: list[Source], records: list[SourceSelection]) -> None:
        try:
            data = {
                "sources": [s.model_dump(mode="json", exclude_defaults=True) for s in sources],
                "selections": [r.model_dump(mode="json", exclude_defaults=True) for r in records],
            }
            self.progress.store.write_control_json(
                f"research-queries/{key}.json",
                {"key": key, "digest": _digest(data), "result": data},
                indent=0,
            )
        except LeaseLostError:
            raise
        except Exception as exc:
            raise ResearchProgressError("检索进度保存失败，已停止继续检索") from exc

    async def search(
        self,
        tool: SearchTool,
        question: str,
        query: str,
        limit: int,
        records: list[SourceSelection],
    ) -> list[Source]:
        from .blocking import run_blocking
        from .execution_policy import automatic_retry_blocked
        from .reproducibility import RecordingSearchTool
        from .tools.composite import partial_search_scope

        key = _digest({"retrieval": self.key, "query": query})
        saved = await run_blocking(self._load, key, question, query)
        if saved is None and self.legacy_key is not None:
            # Earlier snapshots predate tier-specific reading. They already contain
            # frozen materials and must not trigger a replay of paid searches.
            old_key = _digest({"retrieval": self.legacy_key, "query": query})
            saved = await run_blocking(self._load, old_key, question, query)
        if saved is not None:
            sources, selections = saved
            if isinstance(self.recorder, RecordingSearchTool):
                await self.recorder.record(sources)
            records.extend(selections)
            self.tracer.emit(
                "RESEARCHER",
                "info",
                f"复用同一子问题已完成的检索，恢复 {len(sources)} 条来源",
                data={"category": "query_progress", "reused": True, "source_count": len(sources)},
            )
            return sources
        start = len(records)
        with partial_search_scope() as partial:
            try:
                sources = await tool.search(query, max_results=limit)
            except Exception as exc:
                # Preserve the existing terminal handling of interrupted model output.
                if not automatic_retry_blocked(exc):
                    self.complete = False
                raise
        # A provider can turn an outage into an empty list. Never freeze that
        # or a partial multi-backend response as a completed question.
        if sources and not partial.is_set():
            await run_blocking(self._save, key, sources, records[start:])
        else:
            self.complete = False
        return sources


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
