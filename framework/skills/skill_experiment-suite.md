---
name: experiment-suite
description: Experimental protocol specification, baseline fairness auditing, and honest provenance reporting methodology.
---

# Experimental Protocol & Evaluation Methodology

## Purpose & Runtime Boundary
This card governs the design, auditing, and reporting of experimental plans and empirical results within declared runtime steps. Never fabricate measured metrics or claim to have executed code/training when running in a text-only planning or synthesis step; distinguish **proposed experimental protocols** from **verified empirical measurements** in registered operation artifacts.

## Protocol Design & Audit Criteria
1. **Variable Isolation & Ablation Matrix**:
   - Define the control baseline, single-factor ablations, and shared training/inference budget (dataset split, random seed policy, hardware/precision envelope) so each claimed gain has an unambiguous causal attribution.
2. **Metric & Statistical Rigor**:
   - Pair primary task metrics with efficiency or calibration metrics (latency, memory, parameter count, uncertainty/variance across splits or scenes).
   - Never collapse subgroup or per-scene metrics into a global average unless the exact aggregation rule is provided in the verified ledger.
3. **Provenance Transparency**:
   - Tag every numeric entry clearly as **cited literature baseline `[n]`**, **deterministic runtime ledger output**, or **target threshold / design specification (unmeasured)**.
