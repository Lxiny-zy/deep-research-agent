"""Wrapped prose retains clearance below inline formula fractions."""
import pymupdf

from deep_research.workbench.delivery.pdf import pdf_layout_advisories, render_pdf


def test_inline_fraction_descent_has_clearance_from_the_next_prose_line():
    text = "本段文字用于核对行内公式与相邻行之间的排版距离。"
    markdown = text * 3 + r" 其中 $\frac{1}{2}\|y-\Phi x\|^2$ 为数据保真项。" + text * 5
    data = render_pdf(markdown, title="公式行距")
    with pymupdf.open(stream=data, filetype="pdf") as doc:
        page = doc[0]
        # Real visible spans on different lines must leave enough vertical
        # clearance for the fraction denominator, not merely preserve text.
        traces = [span for span in page.get_texttrace() if span["type"] != 3]
        formulas = [word for word in page.get_text("words") if r"\frac" in word[4]]
        assert formulas
        baseline = formulas[0][3]
        following = [span for span in traces if span["bbox"][1] > baseline]
        assert following and min(span["bbox"][1] for span in following) - baseline > 2
    assert not any("互相重叠" in item for item in pdf_layout_advisories(data))


def test_vector_actualtext_anchor_does_not_count_as_painted_overlap():
    markdown = (
        r"将 $\mathbb{R}^{M^2\times M^2\times C/2}$ 转置为 "
        r"$\mathbb{R}^{M^2\times MC/2\times 2}$，以打乱窗口间依赖。"
    )
    data = render_pdf(markdown, title="张量公式")
    assert not any("互相重叠" in item for item in pdf_layout_advisories(data))
