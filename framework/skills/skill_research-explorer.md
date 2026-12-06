---
name: research-explorer
description: Structured topic exploration, bottleneck decomposition, and falsifiable research direction assessment methodology.
---

# Research Topic Exploration Methodology

## Purpose & Runtime Boundary
Use this methodology when narrowing a broad scientific or engineering area into concrete, evaluable research directions based strictly on supplied literature findings and domain constraints. Do not invent citations, unverified SOTA numbers, or unexecuted pilot results.

## Exploration Dimensions
1. **Problem Landscape & Structural Bottlenecks**:
   - Decompose the area by underlying technical trade-offs (e.g., accuracy vs. latency, physical fidelity vs. ill-posedness, generalization vs. annotation cost) rather than listing papers chronologically.
2. **Candidate Direction Formulation**:
   - For each candidate direction, specify:
     - **Core Mechanism / Hypothesis**: What specific assumption or bottleneck is targeted;
     - **Required Evidence & Baselines**: Public datasets, evaluation metrics, and strongest existing baselines needed for a fair test;
     - **Failure Modes & Risks**: Conditions under which the approach is expected to degrade or fail.
3. **Feasibility & Verifiability Triage**:
   - Rank candidate directions by falsifiability, data availability in supplied sources, and clarity of evaluation criteria.

## Output Checklist
- Every factual claim about prior work carries its `[n]` citation from the verified index.
- Open hypotheses and proposed directions are explicitly separated from established literature facts.
