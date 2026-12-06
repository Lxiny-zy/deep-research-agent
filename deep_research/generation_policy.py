"""Per-request reasoning choices; shared model/profile objects remain unchanged."""

from __future__ import annotations

from typing import Any, Literal, TypedDict

GenerationTask = Literal[
    "intent",
    "context_resolution",
    "search_query",
    "evidence_selection",
    "extraction",
    "verification",
    "summary",
    "formatting",
    "revision",
    "research_planning",
    "scientific_synthesis",
    "complex_derivation",
    "formula_verification",
]


class GenerationOptions(TypedDict, total=False):
    reasoning_effort: str


_LOW_REASONING_TASKS: frozenset[GenerationTask] = frozenset(
    {
        "intent",
        "context_resolution",
        "search_query",
        "evidence_selection",
        "extraction",
        "verification",
        "summary",
        "formatting",
    }
)

_SCHEMA_TASKS: dict[str, GenerationTask] = {
    "QueryIntentJudgment": "intent",
    "SourceIntentJudgment": "intent",
    "SlotExtraction": "intent",
    "ClarifyOptions": "intent",
    "ResolvedQuery": "context_resolution",
    "SummaryDraft": "summary",
    "ResearchPlan": "research_planning",
    "Reflection": "research_planning",
    "SearchQueryPlan": "search_query",
    "PaperEvidenceSelection": "evidence_selection",
    "SourceRelevanceDecisions": "verification",
    "PeerReviewClassifications": "formatting",
    "PeerReviewComparisons": "verification",
    "ExtractedFindingList": "extraction",
    "SemanticEvidenceDecisionList": "verification",
    "ClaimConsistencyReport": "verification",
    "SupportDecisions": "verification",
    "CoverageDecisions": "verification",
    "FullTextTarget": "verification",
    "FullTextTargets": "verification",
    "FullTextChecks": "verification",
    "FullTextMultiChecks": "verification",
    "PeerReviewRetentions": "verification",
    "ReplanDecision": "research_planning",
    # 修订类输出虽是编辑清单，但需要对照证据重写论断，沿用档案思考强度；不要为省 token 降为 low
    "ProseEdits": "revision",
    "SlideTextEdits": "revision",
    "NodeEdits": "revision",
    "FormulaDecisions": "formula_verification",
    # 可选概念图：未通过核验时只是不纳入交付，不值得高思考强度（第十一轮一次修订 5.7 万思考）
    "ConceptFigure": "formatting",
    "FigureEdits": "formatting",
}


def schema_task(schema_name: str) -> GenerationTask | None:
    """Known output contracts select effort; unknown contracts keep profile defaults."""
    return _SCHEMA_TASKS.get(schema_name)


def generation_options(llm: Any, task: GenerationTask) -> GenerationOptions:
    """Bounded transformations use low effort only for declared reasoning models.

    Scientific synthesis, research planning, derivations and formula validation
    keep the configured effort. Callers choose a task from its output contract,
    not from the role's name or model name. Each call receives a fresh mapping.
    """
    if getattr(llm, "parameter_mode", None) == "reasoning" and task in _LOW_REASONING_TASKS:
        return {"reasoning_effort": "low"}
    return {}
