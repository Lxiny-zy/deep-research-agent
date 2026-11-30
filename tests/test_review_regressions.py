"""Regression locks for defects found in the 2026-11 code review."""

from __future__ import annotations

import asyncio
import io

import pytest

from deep_research.bibliography import source_body
from deep_research.guardrails import _normalized_span
from deep_research.quantities import comparison_supported, measurement_supported
from deep_research.workbench.delivery.markdown import parse_blocks
from deep_research.workbench.writers import extract_review_score


@pytest.mark.parametrize(
    ("evidence", "holds", "fails"),
    [
        ("PSNR is no more than 35 dB", "<=", ">"),
        ("PSNR is no less than 35 dB", ">=", "<"),
        ("PSNR 不低于 35 dB", ">=", "<"),
    ],
)
def test_negated_comparators_keep_their_direction(evidence, holds, fails) -> None:
    kwargs = {"value": 35, "unit": "dB", "rendered": "35 dB", "metric": "PSNR"}
    assert comparison_supported(holds, evidence, **kwargs)[0]
    assert not comparison_supported(fails, evidence, **kwargs)[0]


def test_units_outside_the_conversion_table_match_literally() -> None:
    assert measurement_supported(value=30, unit="fps", rendered="30 fps", evidence="at 30 fps")[0]
    assert measurement_supported(value=12, unit="GB", rendered="12 GB", evidence="12 GB RAM")[0]
    assert not measurement_supported(
        value=12, unit="GB", rendered="12 GB", evidence="12 MB RAM"
    )[0]


def test_quote_matching_is_stable_across_unicode_composition() -> None:
    composed, decomposed = "La méthode  atteint", "La méthode  atteint"
    for content in (composed, decomposed):
        for quote in ("La méthode atteint", "La méthode atteint"):
            assert _normalized_span(content, quote) is not None


def test_nested_reference_headings_do_not_eat_following_sections() -> None:
    markdown = (
        "# T\n\nBody [1].\n\n## 参考来源\n\n1. a\n\n### References\n\n2. b\n\n"
        "## Appendix\n\nIMPORTANT APPENDIX text."
    )
    assert source_body(markdown) == "# T\n\nBody [1].\n\n## Appendix\n\nIMPORTANT APPENDIX text."


def test_list_items_after_a_nested_block_are_kept() -> None:
    blocks = parse_blocks("- one\n\n  ```\n  code\n  ```\n- two\n- three")
    items = [
        "".join(part.text for part in item.inlines)
        for block in blocks
        if block.kind == "list"
        for item in block.items
    ]
    assert items == ["one", "two", "three"]
    assert [block.kind for block in blocks] == ["list", "code", "list"]


def test_review_score_ignores_metric_scores_in_prose() -> None:
    assert extract_review_score("The F1 score 0.91 improves.\n\n评分：7/10") == 7
    assert extract_review_score("BLEU score: 27 on WMT.\n**评分：6/10**") == 6
    assert extract_review_score("评分：7/10\n评分：8/10") is None


def test_xlsx_rows_with_trailing_blank_cells_keep_the_header_width() -> None:
    openpyxl = pytest.importorskip("openpyxl")
    from deep_research.workbench.datasets import parse_table_file

    workbook = openpyxl.Workbook()
    sheet = workbook.active
    sheet.title = "a"
    for row in [("id", "x", "note"), (1, 2.5, "ok"), (2, 3.5, None)]:
        sheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    csv = parse_table_file(buffer.getvalue(), "t.xlsx")["sheets"][0]["csv"]
    assert csv.splitlines() == ["id,x,note", "1,2.5,ok", "2,3.5,"]


def test_step_ids_collapse_repeated_separators() -> None:
    from deep_research.planner_runtime import _safe_step_id
    from deep_research.workflow import Step

    assert _safe_step_id(0, Step(agent="My__Writer  x")) == "step-1-my-writer-x"


@pytest.mark.asyncio
async def test_lost_provider_lease_does_not_leave_a_pending_cancellation() -> None:
    from deep_research.provider_limits import ProviderBusyError, ProviderCoordinator

    class _Coordinator(ProviderCoordinator):
        lease_seconds = 0.03

        def __init__(self) -> None:  # no database: only the slot protocol is exercised
            pass

        async def acquire(self, identity: str) -> object:
            return object()

        async def renew(self, lease: object) -> bool:
            return False

        async def release(self, lease: object) -> None:
            return None

        async def fail(self, identity: str, error: Exception) -> None:
            return None

    async def call() -> int:
        with pytest.raises(ProviderBusyError):
            async with _Coordinator().slot("provider"):
                await asyncio.sleep(1)
        current = asyncio.current_task()
        assert current is not None
        return current.cancelling()

    assert await asyncio.create_task(call()) == 0
