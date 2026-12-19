"""证据核验误拒/误放的回归测试。

覆盖四类已复现的缺陷：逐字匹配不看词边界、归一化不折叠弯引号与横线、
聚合站域名让不相关论文被判为同一发布方、数值解析与容差口径错误。
修复方向是减少误拒，同时不让不实内容进入报告。
"""

from __future__ import annotations

import json

import pytest

from deep_research.guardrails import (
    EvidenceVerifier,
    SemanticEvidenceVerifier,
    _normalize_with_offsets,
    _normalized_span,
    publisher_identity,
)
from deep_research.independence import cluster_sources, is_aggregator_domain, normalize_title
from deep_research.models import Finding, Quantity, Source, SourceIdentity
from deep_research.quantities import measurement_supported, parse_measurements

# ── 1. 逐字核验的词边界 ──────────────────────────────────────────────────────


def _verify(content: str, quote: str, statement: str = "PSNR improves.") -> Finding:
    source = Source(title="Paper", url="https://example.com/paper", content=content)
    check = EvidenceVerifier().verify(
        Finding(statement=statement, source_url=source.url, evidence_quote=quote), source
    )
    assert check.accepted and check.finding is not None
    return check.finding


def test_quote_matching_inside_a_word_stores_the_whole_source_word() -> None:
    content = "The ablation shows an insignificant improvement in PSNR over the baseline."
    finding = _verify(content, "significant improvement in PSNR")

    # 不拒绝，但入库的是原文完整单词，语义核验看到的是 insignificant。
    assert finding.evidence_quote == "insignificant improvement in PSNR"
    start, end = finding.verification.quote_start, finding.verification.quote_end
    assert content[start:end] == finding.evidence_quote


def test_word_aligned_occurrence_is_preferred_over_a_mid_word_one() -> None:
    content = (
        "An insignificant improvement in PSNR was seen on KAIST. "
        "On CAVE we observe a significant improvement in PSNR."
    )
    finding = _verify(content, "significant improvement in PSNR")

    assert finding.evidence_quote == "significant improvement in PSNR"
    assert content[finding.verification.quote_start - 2 : finding.verification.quote_start] == (
        "a "
    )


def test_hyphenated_negation_and_truncated_decimals_expand_to_the_full_token() -> None:
    assert (
        _verify("This yields a non-significant gain.", "significant gain").evidence_quote
        == "non-significant gain"
    )
    # "36 dB" 落在 "38.36 dB" 的小数部分里，不能当成 36 dB 入库。
    assert _verify("MST reaches 38.36 dB on KAIST.", "36 dB on KAIST").evidence_quote == (
        "38.36 dB on KAIST"
    )


def test_word_boundary_expansion_is_opt_in_for_other_callers() -> None:
    content = "an insignificant improvement"
    # 默认（公式、表头定位等调用方）：位置查找行为不变。
    assert _normalized_span(content, "significant") == (5, 16)
    # 证据入库：扩到完整单词 "insignificant"。
    assert _normalized_span(content, "significant", whole_words=True) == (3, 16)
    # 中文无词间空格，不做扩展。
    assert _normalized_span("显著提升了重建质量", "提升了", whole_words=True) == (2, 5)


def test_semantic_prompt_includes_the_verified_evidence_context() -> None:
    content = (
        "Baseline methods saturate early. "
        "Compared with TSA-Net, the gain is not significant at 2 dB. "
        "Results on real data follow."
    )
    finding = _verify(content, "the gain is not significant at 2 dB")
    prompt = SemanticEvidenceVerifier._prompt([(0, finding)])
    inventory = json.loads(prompt.split("\n", 1)[1].split("\n\nRecords", 1)[0])

    assert inventory[0]["evidence_quote"] == "the gain is not significant at 2 dB"
    assert "Compared with TSA-Net" in inventory[0]["evidence_context"]
    assert "evidence_context" in SemanticEvidenceVerifier._SYSTEM


# ── 2. 弯引号与横线归一化 ───────────────────────────────────────────────────


@pytest.mark.parametrize(
    "content,quote",
    [
        ("the so\u2011called \u201cmask\u2010guided\u201d attention", 'so-called "mask-guided"'),
        ("it\u2019s a \u2018dual\u2019 branch", "it's a 'dual' branch"),
        ("range 450\u2013650 nm and \u22120.3 dB", "450-650 nm and -0.3 dB"),
        ("\u201e\u201fx\u201a\u201b \u2012\u2014\u2015", "\"\"x'' ---"),
    ],
)
def test_curly_quotes_and_dashes_fold_with_correct_offsets(content: str, quote: str) -> None:
    span = _normalized_span(content, quote)
    assert span is not None
    # 偏移表仍逐字符对齐：截回的原文与引句归一化后相同。
    folded, offsets = _normalize_with_offsets(content)
    assert len(folded) == len(offsets)
    assert _normalize_with_offsets(content[span[0] : span[1]])[0] == (
        _normalize_with_offsets(quote)[0]
    )


def test_evidence_verifier_accepts_straight_quote_against_curly_source() -> None:
    content = "The authors call it a \u201cspectral\u2013spatial\u201d prior."
    finding = _verify(content, 'a "spectral-spatial" prior')
    assert finding.evidence_quote == "a \u201cspectral\u2013spatial\u201d prior"


# ── 3. 发布方独立性 ─────────────────────────────────────────────────────────


def test_resolver_and_aggregator_domains_are_recognised() -> None:
    for url in (
        "https://doi.org/10.1364/OE.1",
        "https://dx.doi.org/10.1109/CVPR.2",
        "https://arxiv.org/abs/2205.10102",
        "https://export.arxiv.org/abs/2111.07910",
        "https://www.semanticscholar.org/paper/abc",
        "https://www.researchgate.net/publication/1",
        "https://openalex.org/W1",
        "https://scholar.google.com/scholar?q=x",
        "https://scholar.google.com.hk/scholar?q=x",
    ):
        assert is_aggregator_domain(publisher_identity(url)), url
    for url in ("https://opg.optica.org/oe/x", "https://ieeexplore.ieee.org/document/1"):
        assert not is_aggregator_domain(publisher_identity(url)), url


def test_unrelated_papers_behind_doi_org_are_not_one_publisher() -> None:
    graph = cluster_sources(
        {
            "duke": SourceIdentity(
                doi="10.1364/oe.15.014013",
                title="Single disperser design for coded aperture snapshot spectral imaging",
                domain=publisher_identity("https://doi.org/10.1364/oe.15.014013"),
            ),
            "tsinghua": SourceIdentity(
                doi="10.1109/cvpr52688.2022.01698",
                title="Mask-guided Spectral-wise Transformer for Efficient Reconstruction",
                domain=publisher_identity("https://doi.org/10.1109/cvpr52688.2022.01698"),
            ),
            "arxiv-a": SourceIdentity(
                work_id="arxiv:2111.07910",
                title="Coarse-to-Fine Sparse Transformer for Hyperspectral Image Reconstruction",
                domain=publisher_identity("https://arxiv.org/abs/2111.07910"),
            ),
            "arxiv-b": SourceIdentity(
                work_id="arxiv:2203.04845",
                title="Degradation-Aware Unfolding Half-Shuffle Transformer",
                domain=publisher_identity("https://arxiv.org/abs/2203.04845"),
            ),
        }
    )
    assert graph.count(["duke", "tsinghua", "arxiv-a", "arxiv-b"]) == 4


def test_same_work_on_aggregators_still_merges_by_work_signals() -> None:
    graph = cluster_sources(
        {
            "arxiv": SourceIdentity(
                work_id="arxiv:2205.10102v2",
                title="[2205.10102] Mask-guided Spectral-wise Transformer for Efficient "
                "Reconstruction",
                domain="arxiv.org",
            ),
            "researchgate": SourceIdentity(
                title="(PDF) Mask-guided Spectral-wise Transformer for Efficient "
                "Reconstruction - ResearchGate",
                domain="researchgate.net",
            ),
            "ieee": SourceIdentity(
                title="Mask-guided Spectral-wise Transformer for Efficient Reconstruction "
                "| IEEE Conference Publication | IEEE Xplore",
                domain="ieee.org",
            ),
        }
    )
    assert graph.count(["arxiv", "researchgate", "ieee"]) == 1


def test_aggregator_domain_without_other_signals_stays_fail_closed() -> None:
    """历史记录只有域名：缺少区分工作的信息时仍按同域名合并。"""
    graph = cluster_sources(
        {
            "a": SourceIdentity(domain="doi.org"),
            "b": SourceIdentity(domain="doi.org"),
        }
    )
    assert graph.count(["a", "b"]) == 1
    assert graph.explain("a", "b") == "same_publisher_domain"


@pytest.mark.parametrize(
    "mirror",
    [
        "(PDF) Mask-guided Spectral-wise Transformer for Efficient Reconstruction",
        "[PDF] Mask-guided Spectral-wise Transformer for Efficient Reconstruction",
        "Mask-guided Spectral-wise Transformer for Efficient Reconstruction - ResearchGate",
        "Mask-guided Spectral-wise Transformer for Efficient Reconstruction "
        "| IEEE Journals & Magazine | IEEE Xplore",
        "Mask-guided Spectral-wise Transformer for Efficient Reconstruction | Semantic Scholar",
        "Mask-guided Spectral-wise Transformer for Efficient Reconstruction - arXiv",
        "arXiv:2205.10102v1 Mask-guided Spectral-wise Transformer for Efficient Reconstruction",
    ],
)
def test_normalize_title_strips_mirror_site_decorations(mirror: str) -> None:
    assert normalize_title(mirror) == normalize_title(
        "Mask-guided Spectral-wise Transformer for Efficient Reconstruction"
    )


def test_normalize_title_keeps_hyphenated_words_and_rejects_bare_site_names() -> None:
    assert normalize_title("Self-supervised learning - a survey") == normalize_title(
        "Self-supervised learning a survey"
    )
    assert normalize_title("ResearchGate") == ""
    assert normalize_title("Semantic Scholar") == ""


# ── 4. 数值解析与容差 ───────────────────────────────────────────────────────


def _values(text: str) -> list[tuple[float, str]]:
    return [(item.value, item.unit) for item in parse_measurements(text)]


def test_unicode_minus_sign_is_negative() -> None:
    assert _values("PSNR drops by \u22120.3 dB") == [(-0.3, "db")]
    ok, _ = measurement_supported(value=-0.3, unit="dB", rendered="-0.3", evidence="\u22120.3 dB")
    assert ok
    ok, _ = measurement_supported(value=0.3, unit="dB", rendered="0.3", evidence="\u22120.3 dB")
    assert not ok


def test_digit_hyphen_digit_is_a_range_not_a_negative_number() -> None:
    assert _values("bands span 450-650 nm") == [(450.0, "nm"), (650.0, "nm")]
    assert _values("from 30 to 32 dB") == [(30.0, "db"), (32.0, "db")]
    assert _values("450\u2013650 nm") == [(450.0, "nm"), (650.0, "nm")]
    # 前面不是数字时，横线仍是负号。
    assert _values("gain of -0.3 dB") == [(-0.3, "db")]


def test_comma_separated_list_is_not_read_as_thousands() -> None:
    assert [v for v, _ in _values("patch sizes 256,512 and 1024")] == [256.0, 512.0, 1024.0]
    assert [v for v, _ in _values("sizes 256,512,1024 px")] == [256.0, 512.0, 1024.0]
    ok, _ = measurement_supported(
        value=256512, unit="", rendered="256512", evidence="patch sizes 256,512 and 1024"
    )
    assert not ok


def test_genuine_thousands_separators_still_merge() -> None:
    assert [v for v, _ in _values("44,250 images")] == [44250.0]
    assert [v for v, _ in _values("1,024 bands and 3 scenes")] == [1024.0, 3.0]
    assert [v for v, _ in _values("1,024 and 512 bands")] == [1024.0, 512.0]
    assert [v for v, _ in _values("10,000 and 20,000 iterations")] == [10000.0, 20000.0]
    assert [v for v, _ in _values("1,500 and 2,500 epochs")] == [1500.0, 2500.0]
    assert [v for v, _ in _values("1,234.5 ms")] == [1.2345]


def test_rendered_display_value_is_what_gets_checked() -> None:
    # 报告显示 38；证据是 38.7（应显示 39），不能被判为支持。
    ok, _ = measurement_supported(value=38.36, unit="dB", rendered="38", evidence="38.7 dB")
    assert not ok
    # 证据 38.36 时，显示 38 与 38.4 都是正确的四舍五入。
    assert measurement_supported(value=38.36, unit="dB", rendered="38", evidence="38.36 dB")[0]
    assert measurement_supported(value=38.36, unit="dB", rendered="38.4", evidence="38.36 dB")[0]
    # 恰好落在半个末位上的四舍五入不因浮点误差被拒。
    assert measurement_supported(value=38.35, unit="dB", rendered="38.4", evidence="38.35 dB")[0]


def test_rendered_value_that_contradicts_value_is_rejected() -> None:
    ok, reason = measurement_supported(
        value=38.36, unit="dB", rendered="38.3", evidence="38.36 dB"
    )
    assert not ok
    assert reason == "quantity_rendered_value_mismatch"


def test_rendered_with_converted_unit_uses_display_precision() -> None:
    assert measurement_supported(value=1500, unit="nm", rendered="1.5 μm", evidence="1.5 μm")[0]
    assert not measurement_supported(
        value=1500, unit="nm", rendered="1.5 μm", evidence="1.62 μm"
    )[0]


def test_evidence_verifier_quantity_gate_uses_rendered_value() -> None:
    source = Source(
        title="Paper", url="https://example.com/q", content="MST achieves 38.7 dB PSNR on KAIST."
    )
    finding = Finding(
        statement="MST achieves 38 dB PSNR on KAIST.",
        source_url=source.url,
        evidence_quote="MST achieves 38.7 dB PSNR on KAIST.",
        quantity=Quantity(metric="PSNR", value=38.36, unit="dB", rendered="38"),
    )
    check = EvidenceVerifier().verify(finding, source)
    assert check.finding is not None
    assert check.finding.verification.quantity_status == "unsupported"
