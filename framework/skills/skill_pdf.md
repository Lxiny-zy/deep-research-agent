---
name: pdf
description: Structured PDF content interpretation, layout-aware evidence reading, and print-ready Markdown structuring methodology.
---

# PDF Evidence & Print-Ready Structuring Methodology

## Purpose & Runtime Boundary
This card governs how text steps interpret extracted PDF passages (multi-column text, equations, captions, and tables) from upstream handoffs and how Markdown deliverables are structured so the runtime's deterministic PDF renderer produces clean pagination and typography.

## Reading & Authoring Guidelines
1. **Layout-Aware Evidence Interpretation**:
   - Account for two-column line wraps, floating figures/tables separated from their first prose mention, and multi-line mathematical expressions; verify table values against both column headers and footnotes/captions.
2. **Print-Safe Markdown Authoring**:
   - Maintain a clean heading hierarchy (`#` title -> `##` major sections -> `###` subsections) without skipping levels.
   - Keep Markdown tables compact in column count with explicit units in headers so wide tables do not overflow page margins during deterministic PDF rendering.
   - Delimit inline math (`$...$`) and display equations (`$$...$$`) cleanly without nesting raw HTML inside math blocks.
