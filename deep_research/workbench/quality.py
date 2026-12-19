"""交付质量策略：所有可在前端「设置 → 交付质量」里调整的质量阈值。

策略是**唯一真源**：
* ``Settings.quality`` 持有当前值，随 ``/api/config`` 读写与持久化；
* 创建运行时随运行设置一起冻结进 checkpoint，运行中途改设置不影响已开始的运行；
* 写作者按它决定返工次数，验收门按它判定 pass / warn / fail；
* ``QUALITY_FIELDS`` 同时是前端表单与悬浮说明的数据来源（``/api/config/quality-schema``），
  文档与界面不会各写一份说明而漂移。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

FieldKind = Literal["int", "bool"]


def input_corroboration(
    scratch: dict[str, Any], *, single_paper: bool, enabled: bool = False
) -> bool:
    """写作、终稿复核与交付统一读取冻结设置；意图策略可加严，单篇任务豁免。"""
    from ..checkpoints import RUN_SETTINGS_KEY
    from ..reproducibility import RUN_MANIFEST_CHECKPOINT_KEY

    if single_paper:
        return False
    if enabled or scratch.get("require_corroboration") is True:
        return True
    policy = scratch.get("intent_execution_policy")
    if isinstance(policy, dict) and policy.get("requires_corroboration") is True:
        return True
    manifest = scratch.get(RUN_MANIFEST_CHECKPOINT_KEY)
    frozen = manifest.get("settings") if isinstance(manifest, dict) else None
    return any(
        isinstance(values, dict) and values.get("require_corroboration") is True
        for values in (frozen, scratch.get(RUN_SETTINGS_KEY))
    )


def effective_citation_minimum(requested: int, available: int) -> int:
    """Writing and delivery require the same attainable number of sources."""
    return min(max(0, requested), max(0, available))


@dataclass(frozen=True)
class QualityField:
    key: str
    label: str
    group: str
    kind: FieldKind
    help: str
    minimum: int = 0
    maximum: int = 0
    unit: str = ""


class QualityPolicy(BaseModel):
    """交付质量阈值。默认值面向严肃科研交付，偏严格。"""

    model_config = ConfigDict(extra="ignore", frozen=True)

    # ---- 引用与来源 ----
    survey_min_citations: int = Field(8, ge=1, le=200)
    research_min_citations: int = Field(2, ge=0, le=100)
    max_citation_cluster: int = Field(7, ge=2, le=20)
    max_evidence_quote_chars: int = Field(800, ge=60, le=2000)
    forbid_abstract_citations: bool = True
    recency_check: bool = True
    # ---- 文体与结构 ----
    register_check: bool = True
    max_sentence_chars: int = Field(220, ge=60, le=600)
    require_limitations: bool = True
    # ---- 返工与收敛 ----
    max_revisions: int = Field(4, ge=0, le=6)
    adaptive_review: bool = True
    progressive_revisions: bool = True
    withdraw_unresolved: bool = True
    accept_analysis: bool = True
    qa_claim_max_revisions: int = Field(3, ge=0, le=6)
    qa_max_revisions: int = Field(2, ge=0, le=6)
    extraction_max_revisions: int = Field(2, ge=0, le=6)
    review_evidence_rounds: int = Field(2, ge=0, le=6)
    fail_on_quality: bool = False
    min_evidence_findings: int = Field(3, ge=0, le=50)

    def min_citations_for(self, template_key: str, template_default: int) -> int:
        """模板的引用下限：综述与课题调研由策略覆盖，其它任务沿用模板。"""
        if template_key == "litReview":
            return self.survey_min_citations
        if template_key == "autoResearch":
            return self.research_min_citations
        return template_default


QUALITY_FIELDS: tuple[QualityField, ...] = (
    QualityField(
        "adaptive_review",
        "按任务调整修订强度",
        "返工与收敛",
        "bool",
        "轻量或快速交付保底自动修订一次，仍执行必要的事实、数值与引用检查；"
        "开启「按进展继续修订」时，修订有明显进展才继续，否则最多一次。"
        "精读和审稿沿用完整修订额度；关闭后所有任务使用设定的总额度。",
    ),
    QualityField(
        "progressive_revisions",
        "按进展继续修订",
        "返工与收敛",
        "bool",
        "保底轮数（轻量任务 1 轮，其余 2 轮）之后，上一轮修订让问题数下降三分之一以上才继续，"
        "直到「最多返工次数」；进展不明显就停下，保留问题最少的一版，剩余问题交给交付前修复。"
        "关闭后轻量任务固定修订一次，其余任务用满设定次数。只对开启之后新建的任务生效。",
    ),
    QualityField(
        "max_evidence_quote_chars",
        "证据引文长度上限",
        "引用与来源",
        "int",
        "每条事实只保留足以支持它的最短连续原文，默认最多 800 字。超长引文须从原文重新选择，"
        "保留必要的归属、条件和表头；不能通过截掉限定条件或拼接片段来缩短。",
        60,
        2000,
        "字",
    ),
    QualityField(
        "survey_min_citations",
        "综述引用下限",
        "引用与来源",
        "int",
        "文献综述至少要引用多少个不同的已核验来源。达不到时系统先扩大检索、"
        "再让写作者返工；仍不足则交付物标为「部分完成」并写明缺口，"
        "绝不用无关文献凑数。默认 8。",
        1,
        200,
        "篇",
    ),
    QualityField(
        "research_min_citations",
        "课题调研引用下限",
        "引用与来源",
        "int",
        "课题调研报告至少引用多少个不同的已核验来源。低于下限会触发返工，"
        "仍不足时在交付登记里标注。设为 0 表示不设下限。",
        0,
        100,
        "篇",
    ),
    QualityField(
        "max_citation_cluster",
        "单处引用上限",
        "引用与来源",
        "int",
        "同一处最多并列多少个引用角标，例如 [1, 2, 3]。超过即视为「引用堆砌」："
        "一句话同时挂很多来源，读者无法判断每个来源支撑了什么。"
        "超限作为建议列入质量概览，因其他问题返工时一并提示写作者拆分论断。",
        2,
        20,
        "个",
    ),
    QualityField(
        "forbid_abstract_citations",
        "摘要禁止引用",
        "引用与来源",
        "bool",
        "摘要 / 一句话总结部分不得出现 [n] 引用角标。摘要常被单独检索和转载，"
        "脱离正文后角标无从解析；来源归属应放在正文。",
    ),
    QualityField(
        "recency_check",
        "时效覆盖检查",
        "引用与来源",
        "bool",
        "任务里点名了年份（如「2025 年以来」）时，检查已核验来源中是否真有该年份及之后的文献。"
        "没有则判为不合格并触发补充检索，避免「问 2025 年、答的全是旧文献」。",
    ),
    QualityField(
        "register_check",
        "学术文体检查",
        "文体与结构",
        "bool",
        "检查口语化措辞、修辞腔过重的成对句式（如「不在于……而在于……」「看似……实则……」）、"
        "中文正文夹半角标点、「作为 AI」「用户上传」等生产过程描述，以及空壳句式、空洞评价、"
        "段首连接词堆叠、无数值的优劣比较、无检验依据的「显著」、无来源的「首次」等无依据断言。"
        "命中只作建议：列入质量概览，因其他问题返工时一并提示写作者修改，不单独触发返工，也不阻断交付。",
    ),
    QualityField(
        "max_sentence_chars",
        "单句最大长度",
        "文体与结构",
        "int",
        "单个句子超过这个字数视为超长句，会提示拆分。超长句通常同时承载多个论断，"
        "读者难以分辨每个论断的证据。仅作为提醒，不单独判为不合格。",
        60,
        600,
        "字",
    ),
    QualityField(
        "require_limitations",
        "必须说明局限",
        "文体与结构",
        "bool",
        "综述、调研、精读与审稿必须明确写出局限、不确定性或未解决问题。"
        "只报成绩不报边界的科研交付物会误导读者。",
    ),
    QualityField(
        "max_revisions",
        "最多返工次数",
        "返工与收敛",
        "int",
        "写作阶段自动修订的次数上限。仅剩待核事项时直接交付；内容仍阻断交付时可再做一轮定向修复，"
        "不占这里的次数；设为 0 则两者都不做，只按下一项处理剩余问题。"
        "问答中仅计引用和数值等机械问题，断言问题另计轮数，两者还受问答自动修订总次数约束。"
        "每次返工都会消耗额外 token；相同问题没有改善时提前停止，保留问题最少的一版。",
        0,
        6,
        "次",
    ),
    QualityField(
        "withdraw_unresolved",
        "撤回修不好的段落",
        "返工与收敛",
        "bool",
        "修订用尽后仍未获证据支持的段落整段撤回，交付物只保留核验通过的内容，"
        "撤回的段落与原因列在任务页的质量说明里。不清空章节，不动表格、公式和摘要译文；"
        "核验服务自身失败造成的未核验段落不撤回。"
        "关闭后这些段落原文保留，在交付物里标「待核」。",
    ),
    QualityField(
        "accept_analysis",
        "接受报告自己的分析",
        "返工与收敛",
        "bool",
        "正文里对已引用事实所作的归纳、衔接、比较边界提醒和解释性推论，只要能由同段引用的证据"
        "合理推出、不带来新的数值、方法名、实验结果或作者归属，就不要求来源里有同样的原话。"
        "写成来源结论的句子、全称与数量判断（「多数」「最优」）以及数值和专名照常逐项核对。"
        "关闭后回到逐句都须有摘录直接支持的口径，综述类报告的待核与撤回会明显增多。"
        "只对开启之后新建的任务生效。",
    ),
    QualityField(
        "qa_max_revisions",
        "问答自动修订总次数",
        "返工与收敛",
        "int",
        "严格核验模式的局部修订总上限，默认 2 次；直接回答不自动修订。"
        "同时受机械和断言的分项上限约束。"
        "局部修订失败不会再启动整篇重写，保留可核验内容与待确认点。",
        0,
        6,
        "次",
    ),
    QualityField(
        "qa_claim_max_revisions",
        "问答断言修订轮数",
        "返工与收敛",
        "int",
        "严格核验模式中结论未得到引用支持时的修订次数，与引用和数值的机械修订分别计数。"
        "0 表示仅核验不修订断言；用尽后保留可核验内容。仍受问答修订总次数约束。",
        0,
        6,
        "次",
    ),
    QualityField(
        "fail_on_quality",
        "质量不合格即判失败",
        "返工与收敛",
        "bool",
        "默认允许有合格证据的部分成果带待核说明交付。开启后，可修订问题也会阻断验收，"
        "过半子问题处理失败时停止写作。关闭本项不会放行无依据数值、无效引用或损坏文件。",
    ),
    QualityField(
        "extraction_max_revisions",
        "抽取候选修复轮数",
        "返工与收敛",
        "int",
        "仅针对未通过原文、数值或语义检查的候选进行定向修复，保留已通过的发现。"
        "0 表示只保存失败记录。修复仍须重新核验；遇到服务错误或没有实质修改时停止，"
        "不重新抽取全文。",
        0,
        6,
        "次",
    ),
    QualityField(
        "review_evidence_rounds",
        "综述关键证据补读轮数",
        "返工与收敛",
        "int",
        "仅指定文献综述在写作前逐篇核对任务所需证据；有缺口时优先补读相关章节，"
        "保留已有发现。0 表示只检查不补读。补读仍须核验，未覆盖关键内容时不交付正式综述。",
        0,
        6,
        "次",
    ),
    QualityField(
        "min_evidence_findings",
        "进入写作的最少证据数",
        "返工与收敛",
        "int",
        "检索类任务至少积累多少条通过逐字核验的发现才开始写作。"
        "不足时反思环节会继续补洞（受补洞轮数限制），而不是用极少的证据硬写一篇报告。",
        0,
        50,
        "条",
    ),
)


def quality_schema() -> list[dict[str, Any]]:
    """前端表单与悬浮说明的数据来源。"""
    defaults = QualityPolicy()
    return [
        {
            "key": field.key,
            "label": field.label,
            "group": field.group,
            "kind": field.kind,
            "help": field.help,
            "min": field.minimum if field.kind == "int" else None,
            "max": field.maximum if field.kind == "int" else None,
            "unit": field.unit,
            "default": getattr(defaults, field.key),
        }
        for field in QUALITY_FIELDS
    ]


def coerce_policy(value: Any) -> QualityPolicy:
    """从 Settings / 持久化值 / checkpoint 还原策略；非法值回退默认，不让坏配置炸穿运行。"""
    if isinstance(value, QualityPolicy):
        return value
    if isinstance(value, dict):
        try:
            return QualityPolicy.model_validate(value)
        except ValueError:
            return QualityPolicy()
    return QualityPolicy()


def policy_from(settings: Any) -> QualityPolicy:
    return coerce_policy(getattr(settings, "quality", None))


def _declared(value: Any, key: str) -> bool:
    """任务创建时冻结的策略是否声明并开启了这一项；旧记录没有的项一律视为关闭。"""
    if isinstance(value, dict):
        return bool(value.get(key, False))
    return isinstance(value, QualityPolicy) and bool(getattr(value, key))


def _light_task(scratch: dict[str, Any]) -> bool:
    from .contract import contract_from_scratch

    contract = contract_from_scratch(scratch)
    return (
        contract is not None
        and contract.template not in {"paperRead", "peerReview"}
        and contract.tier == "light"
    )


# 按进展继续修订的保底轮数：轻量任务 1 轮，其余任务 2 轮。
LIGHT_REVISION_FLOOR = 1
FULL_REVISION_FLOOR = 2
# 保底轮数之后，上一轮修订让问题数至少下降这个比例才继续下一轮。
REVISION_PROGRESS_RATIO = 1 / 3


def revision_floor(value: Any, scratch: dict[str, Any]) -> int | None:
    """写作返工的保底轮数；None 表示固定轮数（用满 ``max_revisions``，旧行为）。

    线上轻量档一轮修订后的问题数是 29→16、34→18、20→17、28→28：前两份还有明显进展，
    固定只修一轮把它们截断在半路；后两份再修也收效甚微。保底轮数之后按上一轮的进展
    决定是否继续（``revision.write_with_revisions``），上限仍是 ``max_revisions``。
    只对创建时声明了 ``progressive_revisions`` 的任务生效：旧任务恢复时轮数口径不变。
    """
    if not _declared(value, "progressive_revisions"):
        return None
    if _declared(value, "adaptive_review") and _light_task(scratch):
        return LIGHT_REVISION_FLOOR
    return FULL_REVISION_FLOOR


def writer_policy(value: Any, scratch: dict[str, Any]) -> QualityPolicy:
    policy = coerce_policy(value)
    # Old checkpoints did not declare adaptive behavior. Keep their frozen
    # revision limit and writing-progress identity when resuming paid work.
    if (
        _declared(value, "adaptive_review")
        and not _declared(value, "progressive_revisions")
        and _light_task(scratch)
    ):
        # 未声明按进展继续修订的任务沿用旧口径：轻量任务固定修订一次。声明了的任务
        # 保留设定的上限，由 ``revision_floor`` 给出保底轮数、按进展决定是否继续。
        policy = policy.model_copy(update={"max_revisions": min(1, policy.max_revisions)})
    if isinstance(value, dict) and "withdraw_unresolved" not in value:
        # 任务创建时冻结的策略里没有这一项：按当时的口径保留并标注，不中途改变交付方式。
        policy = policy.model_copy(update={"withdraw_unresolved": False})
    if isinstance(value, dict) and "accept_analysis" not in value:
        policy = policy.model_copy(update={"accept_analysis": False})
    metadata = scratch.get("_active_step_metadata")
    if isinstance(metadata, dict) and metadata.get("completion_repair") is True:
        # The original draft is the seed; its first correction is the one
        # additional completion-repair round, with no further writer loop.
        return policy.model_copy(update={"max_revisions": 0})
    return policy


def staged_withdrawal(value: Any) -> bool:
    """局部修订里，模型只能撤回上一轮已经修订过、仍判不支持的段落；第一次修订只能改写。

    撤回是最后手段：段落第一次被退回时先改写，改过一次仍拿不到证据支持才向模型开放撤回
    （修订循环结束后的确定性撤回不受影响）。冻结策略里没有 ``progressive_revisions`` 的任务
    由更早的版本创建，当时每一轮都向模型开放撤回，恢复后沿用旧口径。这里按已有策略项的
    有无判断，不新增设置项，写作进度的身份标识因此不变。
    """
    if isinstance(value, QualityPolicy):
        return True
    return isinstance(value, dict) and "progressive_revisions" in value


def completion_feedback(scratch: dict[str, Any]) -> list[str]:
    metadata = scratch.get("_active_step_metadata")
    if not isinstance(metadata, dict) or metadata.get("completion_repair") is not True:
        return []
    return [item for item in metadata.get("completion_repair_issues", []) if isinstance(item, str)]


def completion_blocking(scratch: dict[str, Any]) -> list[str]:
    """交付前修复要解决的问题里，阻断正式交付的那一部分。"""
    metadata = scratch.get("_active_step_metadata")
    if not isinstance(metadata, dict) or metadata.get("completion_repair") is not True:
        return []
    return [
        item for item in metadata.get("completion_repair_blocking", []) if isinstance(item, str)
    ]


__all__ = [
    "QUALITY_FIELDS",
    "QualityField",
    "QualityPolicy",
    "coerce_policy",
    "policy_from",
    "quality_schema",
    "revision_floor",
    "staged_withdrawal",
    "writer_policy",
]
