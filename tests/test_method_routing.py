"""Controlled user instructions, independent of documents and model outputs."""

import pytest

from deep_research.orchestration.method_routing import select_specialties


@pytest.mark.parametrize(
    ("request_text", "expected"),
    [
        ("", []),
        ("Explain the background", []),
        ("Avoid comparing A and B", []),
        ("Do not compare A and B", []),
        ("Don't do a comparison or an ablation study", []),
        ("Do not compare, derive, or run ablation studies", []),
        ("No comparisons, derivations, or ablation studies", []),
        ("Do not compare models, compare datasets instead", ["comparison"]),
        ("Skip the derivation, compare both systems", ["comparison"]),
        ("禁止对比", []),
        ("不能比较两个模型", []),
        ("不要比较，推导或消融", []),
        ("不要比较，推导公式即可", ["derivation"]),
        ("不能遗漏比较", ["comparison"]),
        ("Skip the derivation but compare both systems", ["comparison"]),
        ("Compare A and B without deriving equations", ["comparison"]),
        ("No comparisons, just explain the ablation study", ["ablation"]),
        ("Do not skip the derivation", ["derivation"]),
        ("不要进行对比或消融分析，只解释公式", ["derivation"]),
        ("不需要比较，但请推导损失函数", ["derivation"]),
        ("不要遗漏消融实验", ["ablation"]),
        ("无需推导和比较，分析消融", ["ablation"]),
        ("比较网络结构，不比较训练速度", ["comparison"]),
        ("针对不同方法进行比较", ["comparison"]),
        ("解释不同比例下的公式变化", ["derivation"]),
        ("不要消融，说明移除编码器的效果", []),
        ("A vs. B", ["comparison"]),
        ("Review the comparator circuit", []),
        ("这篇论文比较难，先总结摘要", []),
        ("Explain how performance changes when the decoder is removed", ["ablation"]),
        ("How does removing the attention block affect accuracy?", ["ablation"]),
        ("说明去掉注意力模块后精度有何变化", ["ablation"]),
        ("为何移除解码器后性能下降？", ["ablation"]),
        ("不要分析移除编码器后的准确率变化", []),
        ("移除参考文献里的重复条目，说明模型性能", []),
        ("How is the decoder removed?", []),
        ("Remove redundant paragraphs about model performance", []),
        ("消融、公式推导和比较，附消融表", ["comparison", "derivation", "ablation"]),
        ("概述历史。论文正文：公式推导，对比与消融实验", []),
        ("Summarize. Paper text: A comparative study of ablations", []),
    ],
)
def test_method_instruction_scope(request_text, expected):
    assert select_specialties(request_text) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("概述方法", ["comparison"]),
        ("不要比较这两组", []),
        ("禁止对比模型", []),
        ("No comparison, please derive the bound", ["derivation"]),
        ("无需消融", ["comparison"]),
        ("跳过成本对比，但请比较精度", ["comparison"]),
    ],
)
def test_confirmed_comparison_respects_explicit_exclusions(text, expected):
    assert select_specialties(text, confirmed_comparison=True) == expected
