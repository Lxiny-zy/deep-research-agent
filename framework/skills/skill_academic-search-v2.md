---
name: academic-search-v2
description: Scholarly evidence scoping, query formulation, and source-quality triage methodology for research steps.
---

# Academic Search Methodology

## Purpose & Runtime Boundary
This card defines the **cognitive methodology** for planning scholarly retrieval queries, screening candidate literature, and organizing verifiable findings from supplied sources or upstream research handoffs. It grants no implicit shell, browser, or network tools; retrieval runs only through configured runtime search roles, while text steps operate strictly on supplied evidence and handoff artifacts.

## Query Formulation Principles
1. **Orthogonal Query Decomposition**: Split complex research questions into 1–3 concise, complementary keyword groups rather than pasting full conversational sentences.
2. **Terminology Precision**: Use canonical English technical terms for international scientific domains; retain exact domain identifiers, years, benchmarks, and named methods without inventing paper titles, DOIs, or author names.
3. **Balanced Evidence Coverage**: Pair method/performance queries with boundary and counter-evidence queries (`limitations`, `ablation`, `failure cases`, `out-of-distribution`, `computational overhead`) so synthesis is not skewed toward positive headline claims.

## Source Screening & Triage
- **Primary over Secondary**: Prefer peer-reviewed venues, archival preprints with full experimental protocols, and official benchmark releases over unattributed summaries.
- **Metadata Screening**: Never reject a paper solely for missing a surface keyword in its title; mark ambiguous abstracts for deeper inspection rather than fabricating negative conclusions.
- **Deduplication & Provenance**: Treat preprints and journal versions of the same work by the same authors as a single logical study when assessing independent corroboration.

## Evidence Recording Contract
- Record each finding as a minimal, self-contained claim anchored to a verbatim source span, preserving dataset, split, metric unit, and applicability conditions.
- Explicitly separate **verified source statements**, **bounded synthesis across cited works**, and **unresolved evidence gaps**.
