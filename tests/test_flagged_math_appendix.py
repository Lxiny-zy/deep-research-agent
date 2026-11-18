"""Reviewer quotations must not invalidate otherwise correctly rendered reports."""
import pytest

from deep_research.workbench.delivery.docx import render_docx
from deep_research.workbench.delivery.html import render_html
from deep_research.workbench.delivery.math_residual import residual_math_issues
from deep_research.workbench.flag_markers import flagged_appendix


@pytest.mark.parametrize("prefix", ["核对引用公式：", "请核对原文与公式写法及其适用条件；" * 4])
def test_quoted_formula_is_rendered_or_omitted_whole_at_excerpt_boundary(prefix):
    formula = r"\mathbf{x} \in \mathbb{R}^{nN_\lambda}"
    appendix = flagged_appendix([{
        "gate": "prose_evidence", "issue": prefix + f"「{formula}」；" + "原文说明" * 40,
    }])
    assert not appendix.count("$") % 2
    assert formula not in appendix or f"${formula}$" in appendix
    html = render_html(appendix, title="待核清单").encode()
    docx = render_docx(appendix, title="待核清单")
    assert residual_math_issues("html", html) == []
    assert residual_math_issues("docx", docx) == []


def test_unparseable_source_quote_is_preserved_as_literal_syntax():
    appendix = flagged_appendix([{"gate": "revision", "issue": r"原文片段「\mathbf{x」需核对"}])
    assert r"`\mathbf{x`" in appendix
    assert residual_math_issues("html", render_html(appendix, title="待核清单").encode()) == []
