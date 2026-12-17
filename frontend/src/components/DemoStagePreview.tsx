import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  formatBytes,
  hasDemoBilingualSandbox,
  type DemoCatalogItem,
  type DemoMindmapImage,
} from '../lib/demoShowcase'
import { AppIcon } from './AppIcon'

interface LoupeSentenceSpec {
  tone: 'is-corroborated' | 'is-single' | 'is-conflict'
  chipLabel: string
  content: ReactNode
}

const LOUPE_SENTENCES: readonly LoupeSentenceSpec[] = [
  {
    tone: 'is-corroborated',
    chipLabel: '[1,2] 多源印证',
    content: '在快照光谱成像光学构型中，CASSI 利用编码孔径与一个或多个色散元件对场景入射光场进行空间与波长联合调制，并由二维探测器完成压缩积分测量',
  },
  {
    tone: 'is-single',
    chipLabel: '[3] 逐字锁定',
    content: '围绕逆问题迭代求解，DAUHST 将物理退化感知显式嵌入半洗牌 Transformer 展开框架，在单次二维压缩测量中恢复高维空间-光谱信号并降低参数冗余',
  },
  {
    tone: 'is-conflict',
    chipLabel: '⚑ [4] 跨源分歧',
    content: (
      <>
        在实验基准溯源中，文献记载的 <code>bird</code> 高光谱数据包含 24 个波段（1021 × 703
        像素）；但不同文献对其属于「仿真数据」还是「CASSI 实测数据」存在直接矛盾，系统拒绝强行折中并原样并置告警
      </>
    ),
  },
]

interface LoupeVerifiedScene {
  kind: 'verified'; badge: string; chipTone: 'is-corroborated' | 'is-single'
  journal: string; title: string; domainLabel: string; shaLabel: string
  beforeQuote: string; quote: string; afterQuote: string; verdictTitle: string; verdictBody: string
}

interface LoupeConflictScene {
  kind: 'conflict'; badge: string; shaLabel: string
  sourceA: { paper: string; stance: string; quote: string }
  sourceB: { paper: string; stance: string; quote: string }
  verdictTitle: string; verdictBody: string
}

type LoupeScene = LoupeVerifiedScene | LoupeConflictScene

const LOUPE_SCENES: readonly LoupeScene[] = [
  {
    kind: 'verified',
    badge: '[1,2] 多源独立交叉印证',
    chipTone: 'is-corroborated',
    journal: 'Applied Optics · Vol. 47, Issue 10 (Optica) & IEEE Signal Processing Magazine',
    title: 'Single disperser design for coded aperture snapshot spectral imaging',
    domainLabel: 'opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
    shaLabel: 'SHA-256: bf35ebbd1be38e13 · 归一化逐字匹配 100%',
    beforeQuote: 'Section 2. Optical Architecture — Coded aperture snapshot spectral imaging (CASSI) addresses the temporal scanning bottleneck of conventional pushbroom spectrometers. ',
    quote: 'The CASSI utilizes a coded aperture and one or more dispersive elements to modulate the optical field from a scene.',
    afterQuote: ' A two-dimensional detector array integrates the dispersed coded light field over the exposure window.',
    verdictTitle: '✓ 两篇独立高引文献交叉印证同一光学构型事实',
    verdictBody: 'Wagadarikar et al. (2008) 与 Arce et al. (2014) 独立描述了完全一致的空间掩膜调制与色散棱镜波长移位积分机理，自动升级为蓝色多源印证徽标。',
  },
  {
    kind: 'verified',
    badge: '[3] 原文逐字快照锁定',
    chipTone: 'is-single',
    journal: 'NeurIPS 2022 · arXiv:2205.10102v3 [cs.CV]',
    title: 'Degradation-Aware Unfolding Half-Shuffle Transformer for Spectral Compressive Imaging',
    domainLabel: 'arxiv.org/abs/2205.10102',
    shaLabel: 'SHA-256: 9c41a07e5d2b8f19 · 句级引文快照锚点已锁定',
    beforeQuote: '3.2 Degradation-Aware Unfolding Framework — Existing end-to-end networks ignore the physical mask prior during attention aggregation. ',
    quote: 'DAUHST explicitly embeds physical degradation awareness into a Half-Shuffle Transformer unfolding iteration to recover 3D spatio-spectral cubes from a single 2D measurement.',
    afterQuote: ' Parameter sharing problem and inter-stage feature loss are mitigated via residual half-shuffle blocks.',
    verdictTitle: '✓ 句级作用域精准绑定（非整段笼统挂靠）',
    verdictBody: '角标严格绑定至该句归一化英文引句与论文段落指纹，悬停 140ms 速览浮窗即可就地核查。',
  },
  {
    kind: 'conflict',
    badge: '⚑ [4] 跨文献口径冲突 · 诚实拦截',
    shaLabel: '分歧审计门触发 · 自动扣留全绿通过并标为「诚实待复核」',
    sourceA: {
      paper: '文献 A · Liu et al. (IEEE TPAMI 2018 / DeSCI 基准说明)',
      stance: '归类为：计算机仿真高光谱数据集',
      quote: 'The bird scene (1021×703×24 spectral bands) is employed as a simulated multi-band benchmark under synthetic coded mask projection...',
    },
    sourceB: {
      paper: '文献 B · 后续展开重建综述文献实测章节',
      stance: '归类为：CASSI 硬件系统真实采集数据',
      quote: 'For real CASSI hardware capture evaluation, the 24-band bird dataset captured by the prototype disperser camera is tested...',
    },
    verdictTitle: '⚑ 严禁“和稀泥折中”：并置双方原句并阻断自动绿灯',
    verdictBody: '同一 bird 数据集不可能同时既是纯仿真又是硬件实拍。系统原样保留双方英文引句、在目录与正文显式标出「跨源分歧」，把最终学术裁决权交还研究者。',
  },
]

interface MonographPageSpec {
  pageNo: string; header: string; heading: string; body: string
  tableTitle: string; columns: readonly string[]; rows: readonly (readonly string[])[]
}

const MONOGRAPH_BY_SLUG: Readonly<Record<string, readonly MonographPageSpec[]>> = {
  'cassi-review': [
    {
      pageNo: 'PAGE 01 / 02 · 摘要与光学构型',
      header: 'SCIENCE RESEARCH MONOGRAPH · 文献综述真迹原稿',
      heading: '1. 引言与编码孔径快照光谱成像光学原理',
      body: '编码孔径快照光谱成像（CASSI）以空间编码掩膜与色散棱镜联合调制入射三维光场，由二维探测器单次曝光完成压缩积分测量 [1,2]。按色散链路差异可分为单色散（SD-CASSI）与双色散（DD-CASSI）两类构型 [21]。',
      tableTitle: '表 1 · 三代深度学习 CASSI 重建范式核心特征同源对比（节选）',
      columns: ['重建范式', '代表方法', '物理先验机制', '性能与核验边界'],
      rows: [
        ['端到端 CNN / 自注意力', 'λ-Net / TSA-Net', '隐式学习逆映射', '推理快，掩膜漂移泛化受限 [19]'],
        ['谱向 Transformer', 'MST / CST', '光谱多头自注意力', '长程谱相关性强，算力随波段增长 [27]'],
        ['退化感知深度展开', 'DAUHST / PADUT', '显式嵌入 Φ 物理算子', '兼顾物理可解释性与高 PSNR [3,34]'],
      ],
    },
    {
      pageNo: 'PAGE 02 / 02 · 同源定量基准三线表',
      header: 'SCIENCE RESEARCH MONOGRAPH · 定量评测协议核验',
      heading: '4.2 KAIST 10 场景仿真基准同源报告指标（严格限定 28 波段 450–650 nm）',
      body: '定量横向比较仅在相同训练划分（CAVE）与测试集（KAIST 10 场景）前提下成立；不同实测相机的绝对数值不作跨口径混排 [40]。',
      tableTitle: '表 2 · 各自原始论文报告的 PSNR / SSIM 与参数量核验表',
      columns: ['模型（发表年份）', '参数量', '平均 PSNR / SSIM', '原文核验锚点'],
      rows: [
        ['TSA-Net (ECCV 2020)', '44.25 M', '31.46 dB / 0.894', '原文 Table 1 逐字核对 [19]'],
        ['MST-L (CVPR 2022)', '2.03 M', '35.18 dB / 0.948', '原文 Table 2 逐字核对 [27]'],
        ['DAUHST-9stg (NeurIPS 2022)', '6.15 M', '38.36 dB / 0.967', '原文 Table 1 逐字核对 [3]'],
      ],
    },
  ],
  'dauhst-review': [
    {
      pageNo: 'PAGE 01 / 02 · 审稿核心证据矩阵',
      header: 'PEER REVIEW EVIDENCE MATRIX · arXiv:2205.10102v3',
      heading: '1. 退化建模假设与实验充分性逐项核查结论',
      body: '每条审稿褒贬意见均强制绑定原文具体章节、公式编号与消融表数据 [1,4]，杜绝脱离论文证据的空泛套话式审稿。',
      tableTitle: '表 1 · 结构化审稿维度 × 原文证据锚点核对表',
      columns: ['审稿核查维度', '证据判定', '原文锚点与量化支撑', '评审倾向'],
      rows: [
        ['物理退化嵌入合理性', '✓ 证据充分', 'Eq.(4)–(7) 显式由掩膜 Φ 估计步长与噪声水平 [4]', '强支撑'],
        ['Half-Shuffle 消融控制', '✓ 证据充分', 'Table 3 单独剥离空间与光谱分支对比 PSNR 增益 [8]', '强支撑'],
        ['掩膜严重失配鲁棒性', '△ 边界待补', '实测仅覆盖固定标定掩膜，未定量测试 ±2px 热漂移 [10]', '建设性追问'],
      ],
    },
    {
      pageNo: 'PAGE 02 / 02 · 可复现边界与审稿追问',
      header: 'PEER REVIEW ACTIONABLE QUESTIONS · 审稿复核页',
      heading: '2. 真实光学相机泛化边界与作者必答问题清单',
      body: '针对原文 Section 4.3 真实色散相机实验 [7]，系统严格区分“原文已证实结论”与“待补充实验边界”，生成可验证的审稿追问 [10]。',
      tableTitle: '表 2 · 同行评审建设性追问与证据缺口定位',
      columns: ['追问重点', '涉及章节', '核查发现的证据边界', '建议补充验证'],
      rows: [
        ['标定失配敏感度', 'Section 3.2', '展开步假设物理掩膜 Φ 精确已知 [4]', '补充掩膜微偏下的 PSNR 衰减曲线'],
        ['阶段数与时延折中', 'Table 2', '9 阶段相比 5 阶段推理耗时翻倍但增益趋缓 [7]', '补充边缘端显存峰值与单帧时延'],
        ['跨波长散粒噪声', 'Section 3.1', '训练采用均匀高斯噪声合成评测 [5]', '讨论低照度泊松噪声主导下的适配性'],
      ],
    },
  ],
  'dauhst-reading': [
    {
      pageNo: 'PAGE 01 / 02 · 公式推导与段落锚定',
      header: 'DEEP PAPER READING · 误差建模专题拆解',
      heading: '2.1 从最大后验（MAP）能量泛函到病态逆问题展开步',
      body: '原文并未把退化矩阵 Φ 仅当作静态输入拼接，而是在第 k 个迭代阶段显式引入可估计的噪声水平参数与线性投影残差 Φᵀ(Φx − y)，避免传统 HQS 展开中手动调参失稳 [2,5]。',
      tableTitle: '表 1 · 公式符号与物理意义逐项对照（原文 Section 3.1）',
      columns: ['核心符号 / 模块', '物理与数学定义', '原文段落锚点'],
      rows: [
        ['y ∈ ℝ^(H × (W + d(Nλ−1)))', '色散移位后的单次二维压缩测量图像', 'Section 2 Eq.(2) [1]'],
        ['Φᵀ(Φx_k − y)', '当前重建估计在物理测量域的重投影残差梯度', 'Section 3.1 Eq.(6) [4]'],
        ['HSTB 半洗牌块', '一半通道局部窗口注意力 + 一半跨空间洗牌交互', 'Section 3.3 Fig.2 [6]'],
      ],
    },
    {
      pageNo: 'PAGE 02 / 02 · 退化参数估计与消融核对',
      header: 'DEEP PAPER READING · 算法实现与消融复核',
      heading: '3.2 退化感知参数估计器与跨阶段特征残差通路',
      body: '精读核验确认：每阶段超参数 μ_k 与噪声权重并非全局静态标量，而是由轻量级编码器联合当前测量残差与掩膜几何特征动态回归生成 [5,8]。',
      tableTitle: '表 2 · 关键模块消融增益原文逐项复核（KAIST 基准）',
      columns: ['消融配置', 'PSNR (dB)', 'SSIM', '误差抑制机理核对'],
      rows: [
        ['基线无退化感知展开', '36.74 dB', '0.953', '缺少掩膜非均匀透射率动态补偿 [7]'],
        ['+ 物理退化感知步长', '37.62 dB', '0.961', '自适应平衡数据保真项与先验正则 [8]'],
        ['+ Half-Shuffle 跨阶段交互', '38.36 dB', '0.967', '抑制深层展开阶段间高频光谱丢失 [9]'],
      ],
    },
  ],
}

interface SlideDeckItem {
  no: string; thumbLabel: string; kicker: string; title: string
  isConflictSlide?: boolean; bullets: readonly string[]; note: string
}

const SLIDE_DECK_ITEMS: readonly SlideDeckItem[] = [
  {
    no: 'SLIDE 01 / 10',
    thumbLabel: '课题主线',
    kicker: '课题组组会汇报 · 约 10 分钟',
    title: '快照光谱成像（CASSI）中的深度展开重建方法',
    bullets: [
      '核心矛盾：单次 2D 压缩测量恢复 3D 光谱数据立方体（欠定逆问题 y = Φx + n） [1,2]',
      '演进主线：黑盒端到端网络 → 物理退化算子 Φ 显式驱动的深度展开迭代',
      '本稿证据底盘：158 篇文献、389 条逐字核验发现、6 处多源交叉印证',
    ],
    note: '演讲提示：开场 60 秒阐明为什么物理掩膜先验在真实光学标定误差下不可或缺。',
  },
  {
    no: 'SLIDE 07 / 10',
    thumbLabel: '⚑ bird 数据集跨源冲突警示',
    kicker: '⚑ 证据核验门自动检出 · 拒绝强行抹平',
    title: '评测基准溯源警示：bird（24 波段）究竟是仿真还是实测？',
    isConflictSlide: true,
    bullets: [
      '来源口径 A（DeSCI / IEEE TPAMI 2018）：明确将 1021×703×24 bird 场景列为合成掩膜投影仿真数据 [14]',
      '来源口径 B（部分后续展开综述）：将其归入 CASSI 原理样机真实采集章节对比 [29]',
      '组会结论建议：引用该集指标时必须注明掩膜来源协议，不可混入硬件实拍鲁棒性结论！',
    ],
    note: '系统门禁记录：因检出 8 处跨源分歧，自动扣留“全绿通过”章并标为诚实待复核。',
  },
  {
    no: 'SLIDE 09 / 10',
    thumbLabel: '局限与研究切入点',
    kicker: '阶段局限与下一步研究切入点',
    title: '从理想掩膜仿真走向真实光学装调误差自适应',
    bullets: [
      '痛点 1：温度与机械振动导致物理掩膜 Φ 与标定矩阵失配，固定展开步易产生伪影 [41]',
      '痛点 2：9 阶段串联展开推理显存与时延偏高，实时视频级高光谱重建仍受限 [53]',
      '潜在切入点：盲退化联合估计展开 + 跨视场高光谱无缝配准拼接',
    ],
    note: '演讲提示：收尾引导组内讨论实测标定漂移补偿方案。',
  },
]

interface MindmapBranchSpec extends DemoMindmapImage { tabLabel: string; caption: string }

const MINDMAP_BRANCHES: readonly MindmapBranchSpec[] = [
  {
    tabLabel: '全景总览',
    label: '全景总览导图 · 132 篇引文同源',
    url: '/demo/images/csi-mindmap-overview.png',
    bytes: 45942,
    caption: '覆盖光学编码机制、重建求解谱系与硬件评测边界的顶层同源知识图谱',
  },
  {
    tabLabel: 'B1 编码设计',
    label: '分支 B1 · 光学编码设计与色散构型',
    url: '/demo/images/csi-mindmap-b1.png',
    bytes: 60061,
    caption: '归纳单/双色散 SD/DD-CASSI、相位衍射编码与光谱滤光阵列调制机理',
  },
  {
    tabLabel: 'B2 重建算法',
    label: '分支 B2 · 重建逆问题算法演进谱系',
    url: '/demo/images/csi-mindmap-b2.png',
    bytes: 139300,
    caption: '对比稀疏/低秩优化、端到端深度网络与物理驱动深度展开求解路线',
  },
  {
    tabLabel: 'B3 硬件与评测',
    label: '分支 B3 · 硬件退化约束与评测协议',
    url: '/demo/images/csi-mindmap-b3.png',
    bytes: 60583,
    caption: '梳理掩膜标定失配、散粒噪声建模以及仿真基准与真实相机泛化边界',
  },
]

const CITE_TOKEN_RE = /(\[\d+(?:,\s*\d+)*\])/g

function renderInlineCitations(text: string) {
  return text.split(CITE_TOKEN_RE).map((part, idx) => {
    if (/^\[\d+(?:,\s*\d+)*\]$/.test(part)) {
      const tone = part.includes(',') ? 'is-corroborated' : 'is-single'
      return <span key={idx} className={`demo-cite-chip ${tone}`}>{part}</span>
    }
    return <Fragment key={idx}>{part}</Fragment>
  })
}

function buildFallbackPages(item: DemoCatalogItem): readonly MonographPageSpec[] {
  return [
    {
      pageNo: 'PAGE 01 / 02 · 课题原稿核验摘要',
      header: `SCIENCE RESEARCH · ${item.categoryLabel}真迹快照`,
      heading: item.title,
      body: `${item.tagline} ${item.statusNote} [1]`,
      tableTitle: '表 1 · 证据账本四维核验统计',
      columns: ['核验维度', '统计读数', '审计门禁结论'],
      rows: [
        ['原文逐字匹配', `${item.stats.verified} / ${item.stats.total}`, '归一化引句快照已锁定'],
        ['模型语义支持', `${item.stats.semanticSupported} 条`, '定量与定性陈述一致'],
        [
          '跨源一致性',
          item.stats.conflicted > 0 ? `${item.stats.conflicted} 处跨源分歧` : `${item.stats.uniqueSources} 篇独立来源`,
          item.status === 'needs_review' ? '诚实保留分歧待复核' : '已通过交付门禁',
        ],
      ],
    },
    {
      pageNo: 'PAGE 02 / 02 · 同源题录与交付索引',
      header: 'DELIVERY PROVENANCE · 同源多格式存证',
      heading: '同源参考文献闭合校验与离线交付清单',
      body: `全文共绑定 ${item.citationCount} 处学术引文锚点，正文角标与文末参考文献表逐项闭合核对 [1,2]。`,
      tableTitle: '表 2 · 公开只读示范元数据',
      columns: ['档案属性', '记录值', '核验说明'],
      rows: [
        ['课题快照日期', item.createdDate, '公开脱敏冻结版本'],
        ['成稿字符规模', `${item.markdownChars.toLocaleString('zh-CN')} 字`, '零人工改写修饰'],
        ['独立文献来源', `${item.stats.uniqueSources} 篇`, 'SHA-256 内容指纹存证'],
      ],
    },
  ]
}

export function DemoLoupeSentences({
  activeIndex,
  onSelect,
}: {
  activeIndex: number
  onSelect: (index: number) => void
}) {
  return (
    <div className="stack" style={{ gap: 10 }}>
      {LOUPE_SENTENCES.map((sent, idx) => {
        const active = activeIndex === idx
        return (
          <p
            key={sent.chipLabel}
            className={`demo-loupe-sentence ${sent.tone}${active ? ' is-active' : ''}`}
            onMouseEnter={() => onSelect(idx)}
            onClick={() => onSelect(idx)}
          >
            {sent.content}{' '}
            <button
              type="button"
              className={`demo-cite-chip ${sent.tone}${active ? ' is-selected' : ''}`}
              aria-pressed={active}
              onFocus={() => onSelect(idx)}
              onClick={(e) => { e.stopPropagation(); onSelect(idx) }}
            >
              {sent.chipLabel}
            </button>
            。
          </p>
        )
      })}
    </div>
  )
}

export function DemoLoupeInspector({ activeIndex }: { activeIndex: number }) {
  const safeIdx = activeIndex >= 0 && activeIndex < LOUPE_SCENES.length ? activeIndex : 0
  const scene = LOUPE_SCENES[safeIdx]

  if (scene.kind === 'conflict') {
    return (
      <article key={`loupe-conflict-${safeIdx}`} className="demo-paper-sheet is-conflict" aria-live="polite">
        <div className="stack" style={{ gap: 12 }}>
          <div className="row between" style={{ borderBottom: '1px solid var(--hairline)', paddingBottom: 10 }}>
            <span className="demo-cite-chip is-conflict is-selected">{scene.badge}</span>
            <span className="mono muted" style={{ fontSize: 11.5 }}>{scene.shaLabel}</span>
          </div>
          <div className="demo-conflict-split">
            <div className="demo-conflict-col is-a">
              <span className="eyebrow" style={{ color: 'var(--primary-text)' }}>{scene.sourceA.paper}</span>
              <strong style={{ fontSize: 12.5 }}>{scene.sourceA.stance}</strong>
              <blockquote><mark className="verbatim-sweep">“{scene.sourceA.quote}”</mark></blockquote>
            </div>
            <div className="demo-conflict-col is-b">
              <span className="eyebrow">{scene.sourceB.paper}</span>
              <strong style={{ fontSize: 12.5 }}>{scene.sourceB.stance}</strong>
              <blockquote><mark className="verbatim-sweep">“{scene.sourceB.quote}”</mark></blockquote>
            </div>
          </div>
        </div>
        <div className="demo-paper-verdict is-conflict">
          <div className="stack" style={{ gap: 4 }}>
            <strong style={{ color: 'var(--accent-text)' }}>{scene.verdictTitle}</strong>
            <p>{scene.verdictBody}</p>
          </div>
        </div>
      </article>
    )
  }

  return (
    <article key={`loupe-verified-${safeIdx}`} className="demo-paper-sheet" aria-live="polite">
      <div className="stack" style={{ gap: 12 }}>
        <div className="row between" style={{ borderBottom: '1px solid var(--hairline)', paddingBottom: 10 }}>
          <span className={`demo-cite-chip ${scene.chipTone} is-selected`}>{scene.badge}</span>
          <span className="mono muted" style={{ fontSize: 11.5 }}>{scene.domainLabel}</span>
        </div>
        <div className="stack" style={{ gap: 8 }}>
          <div className="demo-paper-journal">{scene.journal}</div>
          <h3 className="demo-paper-title">{scene.title}</h3>
          <p className="demo-paper-excerpt">
            <span style={{ opacity: 0.72 }}>{scene.beforeQuote}</span>
            <mark className="verbatim-sweep">“{scene.quote}”</mark>
            <span style={{ opacity: 0.72 }}>{scene.afterQuote}</span>
          </p>
        </div>
      </div>
      <div className="demo-paper-verdict">
        <div className="stack" style={{ gap: 3 }}>
          <strong style={{ color: 'var(--success-text)' }}>{scene.verdictTitle}</strong>
          <p>{scene.verdictBody}</p>
        </div>
        <span className="mono muted" style={{ fontSize: 11 }}>{scene.shaLabel}</span>
      </div>
    </article>
  )
}

export function DemoStagePreview({ item }: { item: DemoCatalogItem }) {
  const [subIdx, setSubIdx] = useState(0)
  const [expandedImage, setExpandedImage] = useState<DemoMindmapImage | null>(null)

  useEffect(() => {
    setSubIdx(0)
    setExpandedImage(null)
  }, [item.slug])

  useEffect(() => {
    if (!expandedImage) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setExpandedImage(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expandedImage])

  if (item.category === 'slides') {
    const activeSlide = SLIDE_DECK_ITEMS[subIdx] ?? SLIDE_DECK_ITEMS[0]
    return (
      <>
        <article
          key={`slide-${subIdx}`}
          className={`demo-slide-canvas${activeSlide.isConflictSlide ? ' is-conflict' : ''}`}
          aria-live="polite"
        >
          <div className="stack" style={{ gap: 10 }}>
            <div className="row between">
              <span className="eyebrow" style={activeSlide.isConflictSlide ? undefined : { color: 'var(--primary-text)' }}>
                {activeSlide.kicker}
              </span>
              <span className="mono muted" style={{ fontSize: 11.5 }}>{activeSlide.no}</span>
            </div>
            <h4>{activeSlide.title}</h4>
            <ul>{activeSlide.bullets.map((b, idx) => <li key={idx}>{renderInlineCitations(b)}</li>)}</ul>
          </div>
          <div className="muted" style={{ borderTop: '1px solid var(--hairline)', fontSize: 11.5, paddingTop: 10 }}>
            {activeSlide.note}
          </div>
        </article>
        <div className="demo-slide-thumbs" role="group" aria-label="组会幻灯片页码切换">
          {SLIDE_DECK_ITEMS.map((slide, idx) => {
            const active = idx === subIdx
            return (
              <button key={slide.no} type="button" className={active ? 'is-active' : undefined} aria-pressed={active} onClick={() => setSubIdx(idx)}>
                <span className="mono muted" style={{ fontSize: 10.5 }}>{slide.no}</span>
                <span>{slide.thumbLabel}</span>
              </button>
            )
          })}
        </div>
      </>
    )
  }

  if (item.category === 'mindmap') {
    const activeBranch = MINDMAP_BRANCHES[subIdx] ?? MINDMAP_BRANCHES[0]
    return (
      <div className="demo-mindmap-viewer">
        <div className="demo-paper-sheet">
          <div className="demo-page-flipper">
            <div className="segmented segmented-sm" role="group" aria-label="思维导图分支切换">
              {MINDMAP_BRANCHES.map((branch, idx) => {
                const active = idx === subIdx
                return (
                  <button key={branch.url} type="button" className={active ? 'is-active' : undefined} aria-pressed={active} onClick={() => setSubIdx(idx)}>
                    {branch.tabLabel}
                  </button>
                )
              })}
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setExpandedImage(activeBranch)}>
              <AppIcon name="zoom-in" size={13} aria-hidden="true" />
              <span>放大检视</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => setExpandedImage(activeBranch)}
            aria-label={`放大检视 ${activeBranch.label}`}
            style={{ background: 'transparent', border: 0, display: 'block', padding: 0, width: '100%' }}
          >
            <img key={activeBranch.url} src={activeBranch.url} alt={activeBranch.label} />
          </button>
          <div className="demo-paper-verdict">
            <span>{activeBranch.caption}（{formatBytes(activeBranch.bytes)}）</span>
            <Link to={`/demo/${item.slug}?tab=mindmap`} className="demo-inline-cta">
              在精读台查看完整导图与引文索引 →
            </Link>
          </div>
        </div>

        {expandedImage && (
          <div
            className="demo-lightbox-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={expandedImage.label}
            style={{ alignItems: 'center', background: 'rgba(0, 0, 0, 0.65)', display: 'flex', inset: 0, justifyContent: 'center', padding: 24, position: 'fixed', zIndex: 100 }}
            onClick={(e) => { if (e.target === e.currentTarget) setExpandedImage(null) }}
          >
            <div className="panel stack demo-lightbox-dialog specular-card" style={{ maxHeight: '90vh', maxWidth: 'min(1180px, 95vw)', overflow: 'auto', width: '100%' }}>
              <div className="row between">
                <strong>{expandedImage.label} ({formatBytes(expandedImage.bytes)})</strong>
                <div className="row gap-sm">
                  <a className="btn btn-secondary btn-sm" href={expandedImage.url} download>
                    <AppIcon name="download" size={14} aria-hidden="true" />
                    <span>下载原图</span>
                  </a>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpandedImage(null)}>
                    <AppIcon name="x" size={14} aria-hidden="true" />
                    <span>关闭</span>
                  </button>
                </div>
              </div>
              <div style={{ background: '#fff', borderRadius: 10, overflow: 'auto', padding: 12 }}>
                <img src={expandedImage.url} alt={expandedImage.label} style={{ display: 'block', height: 'auto', maxHeight: 'none', width: '100%' }} />
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  const pages = MONOGRAPH_BY_SLUG[item.slug] ?? buildFallbackPages(item)
  const activePage = pages[subIdx] ?? pages[0]

  return (
    <article key={`${item.slug}-page-${subIdx}`} className="demo-paper-sheet" aria-live="polite">
      <div className="demo-page-flipper">
        <span className="demo-paper-journal">{activePage.pageNo}</span>
        <div className="row gap-sm" role="group" aria-label="真迹样张翻页">
          {pages.map((page, idx) => {
            const active = idx === subIdx
            return (
              <button key={page.pageNo} type="button" className={active ? 'is-active' : undefined} aria-pressed={active} onClick={() => setSubIdx(idx)}>
                第 {idx + 1} 页
              </button>
            )
          })}
        </div>
      </div>
      <div className="stack" style={{ gap: 10 }}>
        <span className="eyebrow mono" style={{ fontSize: 11 }}>{activePage.header}</span>
        <h4 className="demo-paper-title">{activePage.heading}</h4>
        <p className="demo-paper-excerpt">{renderInlineCitations(activePage.body)}</p>
        <div className="stack" style={{ gap: 6, paddingTop: 4 }}>
          <strong style={{ fontSize: 12 }}>{activePage.tableTitle}</strong>
          <div className="demo-preview-table">
            <table>
              <thead>
                <tr>{activePage.columns.map((col) => <th key={col} scope="col">{col}</th>)}</tr>
              </thead>
              <tbody>
                {activePage.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx}>{cIdx === 0 ? <strong>{cell}</strong> : renderInlineCitations(cell)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      {hasDemoBilingualSandbox(item.slug) && (
        <div className="demo-paper-verdict">
          <span>附 NeurIPS 2022 原版 4 页矢量 PDF · 2× 公式/三线表原貌裁图与中英双向定位</span>
          <Link to={`/demo/${item.slug}/read`} className="demo-inline-cta">
            开启双语 PDF 矢量裁图对勘沙盒 →
          </Link>
        </div>
      )}
    </article>
  )
}

export default DemoStagePreview
