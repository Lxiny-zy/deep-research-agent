"""Save successful extraction batches before an enclosing subquestion can fail."""

from __future__ import annotations

import hashlib
import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, model_validator

from ..blocking import run_blocking
from ..models import ExtractedFindingList, ResearchResult, Source
from ..persistence.repository import LeaseLostError
from ..research_progress import ResearchProgress, ResearchProgressError, current_extraction_progress
from .quality import policy_from


def _digest(value: Any) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True).encode()
    return hashlib.sha256(encoded).hexdigest()


@lru_cache(maxsize=1)
def _checked_policy() -> str:
    """After a code deployment, retain raw extraction but reapply current checks."""
    root = Path(__file__).resolve().parents[1]
    digest = hashlib.sha256()
    for path in sorted(root.rglob("*.py")):
        if not path.is_symlink():
            digest.update(path.relative_to(root).as_posix().encode())
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def _model_binding(llm: Any) -> dict[str, Any]:
    settings = getattr(llm, "settings", None)
    return {
        "type": f"{type(llm).__module__}.{type(llm).__qualname__}",
        "model": getattr(llm, "model", None),
        "endpoint": str(
            getattr(getattr(llm, "client", None), "base_url", None)
            or getattr(settings, "llm_base_url", None)
        ),
        "credential": _digest(getattr(settings, "llm_api_key", "")),
        **{
            key: getattr(llm, key, None)
            for key in (
                "parameter_mode",
                "reasoning_effort",
                "default_temperature",
                "context_window_tokens",
            )
        },
        "output_limit": getattr(settings, "llm_max_output_tokens", None),
        "input_limit": getattr(settings, "llm_max_input_chars", None),
    }


class BatchState(BaseModel):
    model_config = ConfigDict(extra="forbid")
    raw: ExtractedFindingList | None = None
    checked: ResearchResult | None = None
    checked_policy: str = ""
    truncated: bool = False

    @model_validator(mode="after")
    def consistent(self) -> BatchState:
        if self.truncated and (self.raw is not None or self.checked is not None):
            raise ValueError("truncated extraction cannot contain a completed result")
        if self.checked is not None and (self.raw is None or self.checked.extraction_audit is None):
            raise ValueError("checked extraction requires its raw response and audit")
        return self


class ExtractionBatchProgress:
    def __init__(self, binding: dict[str, Any]) -> None:
        scope = current_extraction_progress.get()
        self.progress: ResearchProgress | None = scope[0] if scope is not None else None
        parent = scope[1] if scope is not None else ""
        self.key = _digest(
            {
                "version": 1,
                "scope": self.progress.scope if self.progress else None,
                "parent": parent,
                "binding": binding,
            }
        )
        self.path = f"extraction-batches/{self.key}.json"

    async def load(self) -> BatchState:
        if self.progress is None:
            return BatchState()
        try:
            text = await run_blocking(self.progress.store.read_control_text, self.path)
        except FileNotFoundError:
            return BatchState()
        except LeaseLostError:
            raise
        except Exception as exc:
            raise ResearchProgressError("抽取批次进度读取失败，未重新调用模型") from exc
        try:
            saved = json.loads(text)
            if saved["key"] != self.key or saved["digest"] != _digest(saved["state"]):
                raise ValueError("extraction batch binding mismatch")
            state = BatchState.model_validate(saved["state"])
            self.progress.mark_batch(self.key, saved["digest"])
            if state.checked is not None and state.checked_policy != _checked_policy():
                return BatchState(raw=state.raw)
            return state
        except Exception as exc:
            raise ResearchProgressError("抽取批次进度校验失败，未重新调用模型") from exc

    async def save(self, state: BatchState) -> None:
        if self.progress is None:
            return
        # Sources already belong to the frozen batch binding and final subquestion audit.
        # Do not duplicate long paper text in every intermediate control record.
        data = state.model_dump(mode="json")
        if data["checked"] is not None:
            data["checked"]["extraction_audit"]["sources"] = []
            data["checked_policy"] = _checked_policy()
        try:
            await run_blocking(
                self.progress.store.write_control_json,
                self.path,
                {
                    "key": self.key,
                    "digest": _digest(data),
                    "state": data,
                },
            )
            self.progress.mark_batch(self.key, _digest(data))
        except LeaseLostError:
            raise
        except Exception as exc:
            raise ResearchProgressError("抽取批次进度保存失败，已停止新增模型调用") from exc


def for_batch(
    researcher: Any, system: str, prompt: str, sources: list[Source]
) -> ExtractionBatchProgress:
    if current_extraction_progress.get() is None:
        return ExtractionBatchProgress({})
    signature = getattr(researcher.semantic_verifier, "policy_signature", None)
    verifier = researcher.evidence_verifier
    return ExtractionBatchProgress(
        {
            "system": system,
            "schema": ExtractedFindingList.model_json_schema(),
            "prompt": str(prompt),
            "prefix": getattr(prompt, "prefix", None),
            "sources": [source.model_dump(mode="json") for source in sources],
            "extractor": _model_binding(researcher.llm),
            "verifier": _model_binding(researcher.verification_llm),
            "semantic_policy": (
                signature() if callable(signature) else str(type(researcher.semantic_verifier))
            ),
            "evidence_policy": {
                "type": str(type(verifier)),
                "min_quote_chars": getattr(verifier, "min_quote_chars", None),
                "max_quote_chars": getattr(verifier, "max_quote_chars", None),
            },
            "quality": policy_from(researcher.settings).model_dump(mode="json"),
        }
    )


_DETERMINISTIC_KINDS = frozenset(
    {
        "InputCapacityError",
        "AuthenticationError",
        "PermissionDeniedError",
        "BadRequestError",
        "NotFoundError",
        "UnprocessableEntityError",
        "ValueError",
        "ModelStreamInterrupted",
    }
)


def _call_failure_kinds(issue: str) -> list[str]:
    head, sep, kinds = issue.partition(":")
    if not sep:
        return []
    if head.endswith("call_failed") or head == "semantic_verifier_failed":
        return [k.strip() for k in kinds.split(",") if k.strip()]
    return []


def transient_call_failure(issue: str) -> bool:
    """Return True when a recorded call/verifier failure marker represents a transient error."""
    kinds = _call_failure_kinds(issue)
    return bool(kinds) and not all(k in _DETERMINISTIC_KINDS for k in kinds)


def has_transient_failure(result: ResearchResult) -> bool:
    """Return True when a result's extraction audit recorded any transient call/verifier failure."""
    audit = result.extraction_audit
    if audit is None:
        return False
    if any(transient_call_failure(issue) for issue in audit.issues):
        return True
    return any(
        transient_call_failure(attempt.reason)
        or any(
            transient_call_failure(problem)
            for check in attempt.checks
            for problem in check.problems
        )
        for candidate in audit.candidates
        for attempt in candidate.attempts
    )


def checkpointable(result: ResearchResult) -> bool:
    """Content verdicts and deterministic failures are reusable; transient failures retry."""
    if result.extraction_audit is None:
        return False
    audit = result.extraction_audit
    if "retrieval_partial" in audit.issues or any(
        batch.get("status") == "not_attempted" for batch in audit.context_batches
    ):
        return False
    return not has_transient_failure(result)
