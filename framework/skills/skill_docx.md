---
name: docx
description: Structured document hierarchy, formal table layout, and cross-format export readiness methodology for Word-compatible research deliverables.
---

# Formal Document Structuring Methodology (DOCX)

## Purpose & Runtime Boundary
This card defines structural authoring rules so Markdown and structured report artifacts convert cleanly into publication-grade `.docx` documents via the runtime's export service, without manual XML manipulation or implicit shell scripts.

## Authoring Rules for Clean DOCX Conversion
1. **Semantic Heading & Paragraph Discipline**:
   - Use standard Markdown headings (`#`, `##`, `###`) rather than bolded standalone lines so document outlines, navigation panes, and numbering styles map deterministically.
   - Keep each paragraph focused on one coherent analytical point with `[n]` citations attached before terminal punctuation.
2. **Self-Contained Tables & Callouts**:
   - Precede every comparison table with a concise descriptive title and ensure every cell is concise, single-line, and accompanied by explicit units and dataset scope.
   - Avoid deeply nested lists (> 2 levels) or ASCII art diagrams; use clean Markdown tables or structured lists instead.
