---
name: deep-read
aliases: academic-search-v2-deep-read
description: Close-reading methodology for dissecting full-text scholarly papers across problem formulation, method mechanics, mathematical assumptions, and experimental validity.
---

# Deep Paper Reading Methodology

## Purpose & Runtime Boundary
This card provides a structured close-reading protocol for analyzing supplied full-text paper sections and dependency artifacts. Do not claim to have read sections, appendices, or supplementary files that are absent from the supplied context; explicitly scope absence statements to the provided text.

## Four-Pass Analytical Protocol
1. **Problem & Contribution Audit**:
   - Identify the exact input-output formulation, bottleneck addressed, and what the authors explicitly claim as original vs. inherited from prior baselines.
2. **Method & Mathematical Mechanics**:
   - Trace each module's role, notation definitions, objective terms, and architectural hyperparameters (stage count, hidden dimensions, window sizes, complexity order) strictly as written in the source.
   - Verify whether theoretical guarantees rely on restrictive assumptions (e.g., i.i.d./exchangeability, linear degradation, noise-free calibration).
3. **Experimental & Ablation Scrutiny**:
   - Bind every reported metric to its exact dataset, evaluation split, metric unit, and comparison baseline.
   - Distinguish single-scene or subset highlights from full-benchmark averages; verify whether ablations isolate each claimed module under identical training budgets.
4. **Limitations & Open Verification Questions**:
   - Distinguish **author-stated limitations** (cited directly to the paper) from **unverified boundary questions** (phrased as neutral verification items rather than unsubstantiated accusations).

## Deliverable Structure
```markdown
## 核心问题与贡献边界
## 方法机制与关键假设
## 实验证据与可比性核查
## 适用边界与待核实问题
```
