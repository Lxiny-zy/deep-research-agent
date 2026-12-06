---
name: xlsx
description: Tabular schema normalization, unit-explicit column design, and deterministic ledger interpretation methodology for spreadsheet deliverables.
---

# Tabular Ledger & Spreadsheet Methodology (XLSX)

## Purpose & Runtime Boundary
This card governs tabular data structuring, schema hygiene, and deterministic statistical ledger interpretation for `.xlsx`/`.csv` research deliverables. Never hand-calculate or fabricate summary statistics in prose when deterministic statistics ledgers are provided; report verified ledger figures verbatim.

## Tabular Design Standards
1. **Atomic, Unit-Explicit Columns**:
   - Place one variable or attribute per column with explicit measurement units in the column header (e.g., `Latency (ms)`, `PSNR (dB)`, `Sample Size (N)`), avoiding mixed units within a single column.
2. **Row Identity & Condition Completeness**:
   - Anchor each row to an unambiguous entity (method variant, dataset split, cohort, or experimental run) alongside the experimental conditions required to interpret its values.
3. **Missing-Value Honesty**:
   - Represent unreported values explicitly as unreported/blank rather than substituting `0`, averages, or interpolated guesses; distinguish zero measurements from missing observations.
