---
name: ai4s-agent
description: End-to-end scientific research workflow coordination methodology linking topic scoping, literature synthesis, experimental design, and manuscript structuring.
---

# Scientific Research Pipeline Methodology

## Purpose & Runtime Boundary
This card defines stage-to-stage handoff discipline across multi-step scientific research plans (`work/<slug>/<stage>/` -> `output/<slug>/final/`). Each step consumes only validated upstream handoffs and declared evidence, without invoking implicit external tools or fabricating unrun experiments.

## Stage Handoff Architecture
```text
[1. Explore]  Problem scoping, bottleneck taxonomy, falsifiable hypotheses
      │
      ▼
[2. Survey]   Theme-organized literature matrix, comparable baselines, evidence gaps
      │
      ▼
[3. Protocol] Deterministic evaluation design or verified empirical analysis ledger
      │
      ▼
[4. Deliver]  Traceable report/manuscript with [n] citations and explicit scope limits
```

## Cross-Stage Quality Invariants
1. **No Provenance Laundering**: Hypotheses proposed during exploration must remain labeled as hypotheses until backed by verified source quotes or deterministic computation artifacts.
2. **Comparable Baseline Discipline**: Never merge metrics across incompatible datasets, splits, or units; carry experiment conditions forward intact across handoffs.
3. **Honest Partial Handoffs**: When upstream evidence is incomplete, record `partial` status with concrete, actionable `gaps` rather than filling holes with unverified speculation.
