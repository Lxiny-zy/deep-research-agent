"""待核标注不能让已核验段落失去句级依据绑定，也不能在正文里伪造引用。"""

from deep_research.bibliography import CitationOccurrence, build_bibliography, project_citations
from deep_research.workbench.flag_markers import mark_paragraphs, marker, strip_markers

BODY = "Alpha improves PSNR [1].\n\nBeta is unverified [2].\n\n| A | B |\n|---|---|\n| x | y [1] |"
URLS = ["https://example.org/a", "https://example.org/b"]


def _catalog():
    catalog = build_bibliography(BODY, URLS, [])
    catalog.occurrences = [
        CitationOccurrence(id="a" * 24, run=0, document=1, locations=[1], scope="reviewed_unit"),
        CitationOccurrence(id="b" * 24, run=1, document=2, locations=[2]),
        CitationOccurrence(id="c" * 24, run=2, document=1, locations=[1], scope="reviewed_unit"),
    ]
    catalog.binding_status = "bound"
    return catalog


def test_marker_reason_never_carries_citation_markers():
    label = marker("所引 [3] 的摘录不支持该结论，见于 [5, 6] 的摘录")
    assert "[" not in label and label.startswith("〔待核：")


def test_flagged_paragraph_keeps_sentence_bindings_of_other_paragraphs():
    catalog = _catalog()
    shown = mark_paragraphs(
        BODY,
        [
            ("Beta is unverified [2].", "所引 [2] 的摘录不支持"),
            ("| x | y [1] |", "单元格待核"),
        ],
    )
    assert strip_markers(shown) == BODY
    projected = project_citations(shown, catalog)
    # 已核验段落与表格保留句级绑定；待核标注没有引入新的引用。
    assert "#cite-o-" + "a" * 24 in projected
    assert "#cite-o-" + "c" * 24 in projected
    assert projected.count("](#cite-") == 3
    assert "〔待核：所引的摘录不支持〕" in projected


def test_edited_body_still_falls_back_to_location_links():
    catalog = _catalog()
    projected = project_citations(BODY.replace("Alpha", "Gamma"), catalog)
    assert "#cite-o-" not in projected and "#cite-1" in projected


def test_untrusted_marker_with_a_new_citation_cannot_inherit_verified_bindings():
    shown = BODY.replace("Alpha", "〔待核：[1]〕Alpha")
    assert strip_markers(shown) == BODY
    assert "#cite-o-" not in project_citations(shown, _catalog())
