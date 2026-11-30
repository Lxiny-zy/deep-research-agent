from __future__ import annotations

import re

import pymupdf
import pytest

from deep_research.workbench.delivery.pdf import PdfRenderError, render_pdf


@pytest.mark.parametrize("paragraphs", [16, 17, 18, 19, 20, 21, 22])
def test_prose_heading_has_following_text_on_the_same_page(paragraphs):
    intro = "\n\n".join(["前置内容用于让后续章节接近页末，检查分页衔接。"] * paragraphs)
    body = intro + "\n\n## 主要结果\n\n### 比较分析\n\nFOLLOWING-TEXT 后文第一段。\n\n末段正文。"
    data = render_pdf(body, title="章节分页")
    with pymupdf.open(stream=data, filetype="pdf") as document:
        pages = [page.get_text() for page in document]
    matched = [text for text in pages if "主要结果" in text]
    assert len(matched) == 1 and "FOLLOWING-TEXT" in matched[0] and "比较分析" in matched[0]


def test_consecutive_headings_stay_with_table():
    intro = "\n\n".join(["前置内容用于检查表格前多级标题的分页。"] * 20)
    body = (
        intro + "\n\n## 实验结果\n\n### 比较结果\n\n| Method | Value |\n|---|---|\n| ALPHA | 3.5 |"
    )
    data = render_pdf(body, title="多级表格标题")
    with pymupdf.open(stream=data, filetype="pdf") as document:
        pages = [page.get_text() for page in document]
    assert all("ALPHA" in text and "比较结果" in text for text in pages if "实验结果" in text)


def test_short_table_and_caption_move_together_instead_of_leaving_a_single_row():
    intro = "\n\n".join(["这是用于占位的前置段落，以便表格接近页面底部。"] * 18)
    table = "\n\n## 配对结果\n\n表 1 配对比较\n\n| Identifier | Value |\n|---|---|\n"
    table += "\n".join(f"| ROW{i:03} | {i}.25 |" for i in range(10))
    pdf = render_pdf(intro + table, title="表格分页验收")
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        pages = [page.get_text() for page in document]
    table_pages = [text for text in pages if "ROW000" in text or "ROW009" in text]
    assert len(table_pages) == 1
    assert "表 1 配对比较" in table_pages[0] and "配对结果" in table_pages[0]
    assert all(f"ROW{i:03}" in table_pages[0] for i in range(10))


def test_long_table_repeats_headers_preserves_every_row_and_keeps_column_positions():
    body = "表 2 Long measurements\n\n| Identifier | Mean | Description |\n|---|---|---|\n"
    body += "\n".join(
        f"| ROW{i:03} | {i}.25 | several words describing this measurement and its conditions |"
        for i in range(110)
    )
    pdf = render_pdf(body, title="Long table")
    with pymupdf.open(stream=pdf, filetype="pdf") as document:
        texts = [page.get_text() for page in document]
        assert len(texts) >= 3
        assert all(
            "Identifier" in text and "Mean" in text and "Description" in text for text in texts
        )
        assert all("续" in text for text in texts[1:])
        assert re.findall(r"ROW\d{3}", "\n".join(texts)) == [f"ROW{i:03}" for i in range(110)]
        x_positions = [
            next(w[0] for w in page.get_text("words") if w[4] == "Mean") for page in document
        ]
        assert max(x_positions) - min(x_positions) < 1
        for page in document:
            assert all(w[0] >= 52 and w[2] <= page.rect.width - 52 for w in page.get_text("words"))


def test_unrenderable_row_is_listed_row_by_row_instead_of_clipped_or_looped():
    from deep_research.workbench.delivery.markdown import STACKED_TABLE_NOTE
    from deep_research.workbench.delivery.pdf import PdfTableLayoutError, _render_pdf

    body = "| Identifier | Description |\n|---|---|\n| BIG | " + "很长的单元格内容。" * 1000 + " |"
    # 表格版式仍然排不下这一行，也仍然不裁剪
    with pytest.raises(PdfTableLayoutError, match="单行"):
        _render_pdf(body, title="长单元格")
    # 交付时改为逐行列出：内容一字不少，不再让一张表拦下整份 PDF
    data = render_pdf(body, title="长单元格")
    with pymupdf.open(stream=data, filetype="pdf") as document:
        text = re.sub(r"\s+", "", "".join(page.get_text() for page in document))
    # 按单字计数：整句会被分页处的页码隔开
    assert text.count("很") == 1000 and text.count("容") == 1000
    assert "BIG" in text and "Description：" in text
    assert re.sub(r"\s+", "", STACKED_TABLE_NOTE) in text


def test_long_identifiers_do_not_overlap_adjacent_numeric_cells(monkeypatch):
    from deep_research.workbench.delivery import pdf as module

    body = (
        "| Variable | n | Mean | Std | Median | Min | Max |\n|---|---|---|---|---|---|---|\n"
        "| method_a_psnr_db | 12 | 31.3 | 0.7211 | 31.3 | 30.2 | 32.4 |\n"
        "| method_b_psnr_db | 12 | 32.4 | 0.716 | 32.35 | 31.3 | 33.4 |"
    )
    data = render_pdf(body, title="Column widths")
    with pymupdf.open(stream=data, filetype="pdf") as document:
        words = document[0].get_text("words")
        for label in ("method_a_psnr_db", "method_b_psnr_db"):
            identifier = next(word for word in words if word[4] == label)
            value = next(
                word for word in words if word[4] == "12" and abs(word[1] - identifier[1]) < 2
            )
            assert identifier[2] + 2 < value[0]

    original = module.table_from_html

    def broken_widths(html, width):
        table = original(html, width)
        table.header = re.sub(r'width:[^";]+', "width:1%", table.header)
        table.rows = [re.sub(r'width:[^";]+', "width:1%", row) for row in table.rows]
        return table

    monkeypatch.setattr(module, "table_from_html", broken_widths)
    with pytest.raises(PdfRenderError, match="单元格"):
        module._render_pdf(body, title="Injected overlapping columns")
    # 列宽排不开时不交付压字的表格，改为逐行列出，数值仍然齐全
    listed = render_pdf(body, title="Injected overlapping columns")
    with pymupdf.open(stream=listed, filetype="pdf") as document:
        text = "".join(page.get_text() for page in document)
    assert "method_a_psnr_db" in text and "0.7211" in text and "32.35" in text


def test_short_paper_names_remain_intact_beside_long_narrative_columns():
    body = (
        "| 文献 | 任务 | 输入测量 | 输出 | 核心机制 | 建模假设 | 引用 |\n"
        "|---|---|---|---|---|---|---|\n"
    )
    for name in ("DGSMP", "MST++"):
        body += (
            f"| {name} | CASSI 压缩测量恢复 | 含掩膜调制、色散与求和的二维压缩测量 | "
            "多个光谱通道的三维高光谱图像 | 学习空间与光谱相似度权重并联合优化 | "
            "局部均值可由空间光谱邻域加权平均刻画，权重可学习 | [1][2][3][4] |\n"
        )
    data = render_pdf(body, title="多文献对比表")
    with pymupdf.open(stream=data, filetype="pdf") as document:
        words = document[0].get_text("words")
        for name in ("DGSMP", "MST++"):
            label = next(word for word in words if word[4] == name)
            adjacent = next(
                word for word in words if word[4] == "CASSI" and abs(word[1] - label[1]) < 2
            )
            assert label[2] + 2 < adjacent[0]


def test_figure_heading_moves_with_its_image():
    import io

    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGB", (600, 500), "#4477aa").save(buffer, format="PNG")
    intro = "\n\n".join(["前置内容用于验证插图标题不能孤立在页末。"] * 18)
    body = intro + "\n\n## 实验图表\n\n![实验图示](plot.png)"
    data = render_pdf(body, title="图标题与插图", images={"plot.png": buffer.getvalue()})
    with pymupdf.open(stream=data, filetype="pdf") as document:
        image_page = next(page for page in document if page.get_images())
        assert "实验图表" in image_page.get_text()
        assert all("实验图表" not in page.get_text() for page in document if not page.get_images())


@pytest.mark.parametrize("value", ["5.478e-31", "5.478E+31", "-5.478e-31"])
def test_scientific_notation_fits_inside_dense_statistical_table(value):
    body = (
        "| 变量 | 组间自由度 | 组内自由度 | 方差分析统计量 | p 值 | 复核 p 值 | 效应量 | 样本量 |\n"
        "|---|---|---|---|---|---|---|---|\n"
        f"| sepal_length_cm | 2 | 146 | 116.6104 | {value} | 1.668e-21 | 0.615 | 149 |\n"
    )
    data = render_pdf(body, title="科学计数法列宽")
    with pymupdf.open(stream=data, filetype="pdf") as document:
        words = document[0].get_text("words")
        p = next(word for word in words if word[4] == value)
        adjacent = next(word for word in words if word[4] == "1.668e-21")
        assert p[2] + 2 < adjacent[0]
