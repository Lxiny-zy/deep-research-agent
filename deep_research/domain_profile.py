"""领域档案：任务在通用取证链之上启用的学科专属能力。

任务由三个正交的选择决定：**场景**（模板，交付什么）、**取证策略**（不检索 / 快速 / 深度，
怎么找证据）和**领域档案**（本模块，按哪个学科的口径取证与制表）。领域档案不是一条独立
工作流：它在创建任务时按用户原话判定一次并冻结进 checkpoint，之后规划器据此追加该学科
的取证约定，报告据此附上由代码按已核验证据渲染的固定表。恢复、修订和派生都读同一份
结论，不随分类器或规则更新而漂移。

目前只有一份档案 ``hsi``（高光谱 / 计算光学成像）。历史上这套能力只能通过选择
``hsi_review`` 工作流触发；那条工作流保留给旧 checkpoint 与直接调用，不再是产品入口。
"""

from __future__ import annotations

from .intent.rules import has_hsi_domain_qualifier

DOMAIN_PROFILE_KEY = "domain_profile"
HSI_PROFILE = "hsi"

# 领域档案只作用于跨文献取证的场景：固定表逐行对照多篇工作，对单篇论文的精读、评审，
# 以及只换交付形式的派生任务没有意义。
_PROFILE_TEMPLATES = frozenset({"autoResearch", "litReview"})


def resolve_domain_profile(template_key: str | None, *texts: str) -> str | None:
    """创建任务时判定领域档案；``texts`` 是用户原话及其消解后的完整问题。"""
    if template_key not in _PROFILE_TEMPLATES:
        return None
    if any(text and has_hsi_domain_qualifier(text) for text in texts):
        return HSI_PROFILE
    return None


def stored_domain_profile(scratch: object) -> str | None:
    """读取 checkpoint 中冻结的领域档案；没有记录的历史任务返回 ``None``。"""
    if not isinstance(scratch, dict):
        return None
    value = scratch.get(DOMAIN_PROFILE_KEY)
    return value if value == HSI_PROFILE else None


def hsi_tables_enabled(scratch: object, requested: bool | None = None) -> bool:
    """报告文档是否附高光谱固定表。

    调用方显式给出 true / false 时原样照办——旧的 ``hsi_review`` 任务、已登记的文档版本
    与验收记录都按显式值绑定，不能被档案改写。只有「未指定」（``None``）才读冻结在
    checkpoint 里的领域档案；没有档案记录的历史任务因此仍等同 false。
    """
    if requested is not None:
        return requested
    return stored_domain_profile(scratch) == HSI_PROFILE


__all__ = [
    "DOMAIN_PROFILE_KEY",
    "HSI_PROFILE",
    "hsi_tables_enabled",
    "resolve_domain_profile",
    "stored_domain_profile",
]
