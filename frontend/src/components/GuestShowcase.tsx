import '../styles/views/run-stage.css'
import '../styles/views/showcase.css'
import { useEffect, useMemo, useState } from 'react'
import {
  fetchDemoCatalog,
  formatBytes,
  type DemoCatalog,
  type DemoCatalogItem,
  type DemoCategory,
  type DemoDeliverable,
  type DemoHighlight,
} from '../lib/demoShowcase'
import { deriveResearchProgress } from '../lib/runProgress'
import type { Theme } from '../lib/theme'
import type { Finding, ResearchEvent, RunStatus, StepRun, StepRunStatus, WorkflowRun } from '../types'
import { AppIcon, type AppIconName } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import OrchestrationPipeline from './OrchestrationPipeline'
import StatsBar, { type QualityVerdict } from './StatsBar'
import ThemeSwitch from './ThemeSwitch'
import { useSpecularRim } from '../hooks/useSpecularRim'

export interface GuestShowcaseProps {
  theme?: Theme
  dark?: boolean
  onSelectTheme?: (next: Theme, origin?: { x: number; y: number }) => void
  onOpenLogin: () => void
  onOpenDemo: (slug?: string) => void
}

/**
 * 与 public/demo/catalog.json 同源对齐的脱敏真实运行快照回退常量：
 * 确保首帧渲染与未桩化 fetch 的单元测试均呈现真实课题统计与原文引句，零布局跳变、零虚构指标。
 */
const FALLBACK_DEMO_CATALOG: DemoCatalog = {
  version: '2026-12-16-v1',
  notice:
    '以下全部为 Science Research 真实运行产出的公开学术课题脱敏只读快照，不消耗模型额度，不代表实时在线统计。',
  items: [
    {
      slug: 'cassi-review',
      title: '面向编码孔径快照光谱成像的深度学习重建方法综述',
      shortTitle: 'CASSI 深度学习重建综述',
      category: 'lit_review',
      categoryLabel: '文献综述',
      tagline:
        '系统梳理编码孔径快照光谱成像（CASSI）从 CNN、Transformer 到深度展开网络的技术演进与性能边界。',
      tags: ['计算光学', '高光谱成像', '深度展开', '文献综述'],
      paperUrl: null,
      status: 'done',
      statusNote: '已通过原文逐字核验与交付门禁，完整导出 Markdown / Word / PDF 三格式。',
      query: '面向编码孔径快照光谱成像的深度学习重建方法综述',
      createdDate: '2026-11-22',
      elapsedSec: 5960.6,
      totalTokens: 2835520,
      citationCount: 98,
      markdownChars: 45451,
      stats: {
        total: 252,
        verified: 252,
        semanticSupported: 205,
        corroborated: 2,
        conflicted: 0,
        singleSource: 203,
        uniqueSources: 101,
      },
      hasBibliography: true,
      hasStructuredDocument: true,
      hasReviewItems: false,
      mindmapCount: 0,
      deliverables: [
        {
          format: 'PDF',
          label: '正式排版 PDF',
          url: '/assets/demo/v1/cassi-review-v1.pdf',
          bytes: 713031,
          filename: 'CASSI-深度学习重建方法综述.pdf',
        },
        {
          format: 'DOCX',
          label: '可编辑 Word',
          url: '/assets/demo/v1/cassi-review-v1.docx',
          bytes: 69210,
          filename: 'CASSI-深度学习重建方法综述.docx',
        },
      ],
      stepLabels: [
        'attachment_reader',
        'planner',
        'researcher',
        'survey_writer',
        '交付前自动修订',
      ],
      blockKinds: ['prose', 'table'],
    },
    {
      slug: 'dauhst-review',
      title: 'DAUHST（arXiv:2205.10102）退化建模与实验设计充分性评审',
      shortTitle: 'DAUHST 退化建模同行评审',
      category: 'peer_review',
      categoryLabel: '同行评审',
      tagline:
        '针对 NeurIPS 经典论文 DAUHST，逐条审视其退化感知展开建模假设、消融实验设计与可复现边界。',
      tags: ['同行评审', 'Transformer', '退化建模', 'arXiv:2205.10102'],
      paperUrl: 'https://arxiv.org/abs/2205.10102',
      status: 'done',
      statusNote: '已通过原文逐字核验与交付门禁，附带结构化评审意见清单与 PDF / Word 样张。',
      query: 'https://arxiv.org/abs/2205.10102 请重点评价退化建模与实验设计是否充分',
      createdDate: '2026-11-16',
      elapsedSec: 2291.6,
      totalTokens: 2128291,
      citationCount: 10,
      markdownChars: 8123,
      stats: {
        total: 103,
        verified: 103,
        semanticSupported: 86,
        corroborated: 0,
        conflicted: 0,
        singleSource: 86,
        uniqueSources: 10,
      },
      hasBibliography: true,
      hasStructuredDocument: true,
      hasReviewItems: false,
      mindmapCount: 0,
      deliverables: [
        {
          format: 'PDF',
          label: '正式排版 PDF',
          url: '/assets/demo/v1/dauhst-review-v1.pdf',
          bytes: 727428,
          filename: 'DAUHST-同行评审报告.pdf',
        },
        {
          format: 'DOCX',
          label: '可编辑 Word',
          url: '/assets/demo/v1/dauhst-review-v1.docx',
          bytes: 53532,
          filename: 'DAUHST-同行评审报告.docx',
        },
      ],
      stepLabels: [
        'attachment_reader',
        'paper_intake',
        'review_evidence_coverage',
        'peer_reviewer',
      ],
      blockKinds: ['prose', 'table'],
    },
    {
      slug: 'dauhst-reading',
      title: 'DAUHST（arXiv:2205.10102）误差建模与半洗牌架构精读',
      shortTitle: 'DAUHST 论文深度精读',
      category: 'paper_read',
      categoryLabel: '论文精读',
      tagline:
        '聚焦 DAUHST 如何将物理退化误差显式嵌入 MAP 迭代求解，结合原文段落逐条核对公式与实现细节。',
      tags: ['论文精读', 'MAP 展开', '误差建模', 'arXiv:2205.10102'],
      paperUrl: 'https://arxiv.org/abs/2205.10102',
      status: 'done',
      statusNote: '已通过原文逐字核验与交付门禁，完整导出 Markdown / Word / PDF 三格式。',
      query: 'https://arxiv.org/abs/2205.10102 重点看误差是如何建模的',
      createdDate: '2026-11-16',
      elapsedSec: 1024.5,
      totalTokens: 797719,
      citationCount: 9,
      markdownChars: 9049,
      stats: {
        total: 58,
        verified: 58,
        semanticSupported: 48,
        corroborated: 0,
        conflicted: 0,
        singleSource: 48,
        uniqueSources: 10,
      },
      hasBibliography: true,
      hasStructuredDocument: true,
      hasReviewItems: false,
      mindmapCount: 0,
      deliverables: [
        {
          format: 'PDF',
          label: '正式排版 PDF',
          url: '/assets/demo/v1/dauhst-reading-v1.pdf',
          bytes: 590385,
          filename: 'DAUHST-误差建模论文精读.pdf',
        },
        {
          format: 'DOCX',
          label: '可编辑 Word',
          url: '/assets/demo/v1/dauhst-reading-v1.docx',
          bytes: 47931,
          filename: 'DAUHST-误差建模论文精读.docx',
        },
      ],
      stepLabels: ['paper_reader'],
      blockKinds: ['prose', 'table'],
    },
    {
      slug: 'csi-mindmap',
      title: '计算光谱成像中的编码设计与重建算法全景导图',
      shortTitle: '计算光谱成像知识导图',
      category: 'mindmap',
      categoryLabel: '知识导图',
      tagline:
        '基于 310 条原文核验证据自动归纳编码机制、重建范式与硬件约束，同源生成分页思维导图与索引。',
      tags: ['知识导图', '编码孔径', '重建算法', '课题调研'],
      paperUrl: null,
      status: 'done',
      statusNote: '已通过原文逐字核验与交付门禁，附带全景导图与核心分支高清图示。',
      query: '计算光谱成像中的编码设计与重建算法',
      createdDate: '2026-11-07',
      elapsedSec: 2856.6,
      totalTokens: 2258944,
      citationCount: 132,
      markdownChars: 16444,
      stats: {
        total: 310,
        verified: 310,
        semanticSupported: 282,
        corroborated: 0,
        conflicted: 0,
        singleSource: 282,
        uniqueSources: 141,
      },
      hasBibliography: true,
      hasStructuredDocument: true,
      hasReviewItems: false,
      mindmapCount: 4,
      deliverables: [],
      stepLabels: ['attachment_reader', 'planner', 'researcher', 'mindmap_writer'],
      blockKinds: ['prose', 'table'],
    },
    {
      slug: 'cassi-slides',
      title: '快照光谱成像深度展开重建：10 分钟组会汇报与分歧核验',
      shortTitle: '深度展开组会汇报 PPT',
      category: 'slides',
      categoryLabel: '组会汇报 · 待复核',
      tagline:
        '面向研究生的 10 分钟组会演示稿；如实保留 8 处跨文献分歧与 6 处交叉印证，并标注待复核门禁状态。',
      tags: ['组会 PPT', '分歧保留', '深度展开', '质量门禁'],
      paperUrl: null,
      status: 'needs_review',
      statusNote:
        '真实系统诚实标为「待复核」：检出 8 处跨源分歧/争议并全部并置保留，附带可下载 PPTX 原稿与 Markdown 讲稿。',
      query: '快照光谱成像中的深度展开重建方法，课题组组会汇报，约 10 分钟，听众为研究生',
      createdDate: '2026-11-08',
      elapsedSec: 2209.9,
      totalTokens: 2182587,
      citationCount: 158,
      markdownChars: 36879,
      stats: {
        total: 389,
        verified: 389,
        semanticSupported: 341,
        corroborated: 6,
        conflicted: 8,
        singleSource: 327,
        uniqueSources: 165,
      },
      hasBibliography: true,
      hasStructuredDocument: true,
      hasReviewItems: false,
      mindmapCount: 0,
      deliverables: [
        {
          format: 'PPTX',
          label: '组会汇报 PPTX',
          url: '/assets/demo/v1/cassi-slides-v1.pptx',
          bytes: 88617,
          filename: 'CASSI-深度展开重建-组会汇报.pptx',
        },
      ],
      stepLabels: ['attachment_reader', 'planner', 'researcher', 'slide_writer'],
      blockKinds: ['prose', 'table'],
    },
  ],
  highlights: [
    {
      tier: 'corroborated',
      tierLabel: '已交叉印证',
      demoSlug: 'cassi-review',
      finding: {
        statement: 'CASSI 利用编码孔径和一个或多个色散元件对场景光场进行调制。',
        source_url: 'https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
        confidence: 0.9,
        evidence_quote:
          'The CASSI utilizes a coded aperture and one or more dispersive elements to modulate the optical field from a scene.',
        verification: {
          claim_id: 'b14350f7b674fefc',
          status: 'verified',
          method: 'normalized_quote',
          source_content_hash:
            'bf35ebbd1be38e13a54a62ec891c0dfbecc460ce5cc4b5c77432debc9c905c5b',
          reason: 'quote_found_in_source',
          semantic_status: 'supported',
          semantic_confidence: 0.98,
          semantic_reason:
            '证据原文直接说明 CASSI 使用编码孔径和一个或多个色散元件调制场景光场，与陈述完全一致。',
          consistency_status: 'clear',
          contradicts_claim_ids: [],
          contradiction_reason: '',
          corroboration_status: 'corroborated',
          independent_source_count: 2,
          corroborates_claim_ids: ['13016a7d87f7dc80'],
          corroboration_reason:
            '两篇独立工作都把 CASSI 描述为编码孔径对入射光做空间调制、加色散元件引入波长相关位移（并由探测器积分），属同一光学构型事实。',
          quantity_status: 'not_applicable',
          quantity_reason: '',
          source_title: 'Single disperser design for coded aperture snapshot spectral imaging',
          source_reference: 'A. Wagadarikar et al. Applied Optics, 47(10): B44–B51, 2008.',
          evidence_context:
            'by A Wagadarikar · 2008 · Cited by 1375 — The CASSI utilizes a coded aperture and one or more dispersive elements to modulate the optical field from a scene.',
        },
      },
    },
    {
      tier: 'single',
      tierLabel: '单源原文核验',
      demoSlug: 'dauhst-review',
      finding: {
        statement:
          '该论文研究的任务是：在编码孔径快照光谱压缩成像（CASSI）系统中，用高光谱图像（HSI）重建方法从压缩测量中恢复空间-光谱信号。',
        source_url: 'https://arxiv.org/abs/2205.10102v3?dr_section=0',
        confidence: 0.9,
        evidence_quote:
          'In coded aperture snapshot spectral compressive imaging (CASSI) systems, hyperspectral image (HSI) reconstruction methods are employed to recover the spatial-spectral signal from a compressed measurement.',
        verification: {
          claim_id: 'e5ca57e168ba9ecb',
          status: 'verified',
          method: 'normalized_quote',
          source_content_hash:
            '9e7f5921102ca59413ec4b2e7bd4f50781f7516bb7e3a157ec48fb66c8672ad1',
          reason: 'quote_found_in_source',
          semantic_status: 'supported',
          semantic_confidence: 0.97,
          semantic_reason: 'e1 明确说明 CASSI 系统中用 HSI 重建方法从压缩测量恢复空间-光谱信号。',
          consistency_status: 'clear',
          contradicts_claim_ids: [],
          contradiction_reason: '',
          corroboration_status: 'single_source',
          independent_source_count: 1,
          corroborates_claim_ids: [],
          corroboration_reason: 'no_independent_corroboration',
          quantity_status: 'not_applicable',
          quantity_reason: '',
          source_title:
            'Degradation-Aware Unfolding Half-Shuffle Transformer for Spectral Compressive Imaging',
          source_reference:
            'Yuanhao Cai, Jing Lin, Haoqian Wang 等. Degradation-Aware Unfolding Half-Shuffle Transformer for Spectral Compressive Imaging. arXiv, 2022. 【预印本 v3】.',
        },
      },
    },
    {
      tier: 'conflict',
      tierLabel: '存在跨源分歧',
      demoSlug: 'cassi-slides',
      finding: {
        statement:
          '用于仿真的 bird 高光谱数据包含 24 个光谱波段，每幅尺寸为 1021 × 703 像素。',
        source_url: 'https://doi.org/10.1109/tpami.2018.2873587?dr_section=pdf-15',
        confidence: 0.85,
        evidence_quote:
          'Bird simulated hyperspectral data. The bird hyper-\nspectral images consists of 24 spectral bands with each of\nsize 1021 × 703 pixels.',
        verification: {
          claim_id: 'f3ab8d39a59fb62b',
          status: 'verified',
          method: 'normalized_quote',
          source_content_hash:
            'b6ebf5600ca8ab99c0ac011f855a2eec16d5322a96df3ef1608cc2e741216b9b',
          reason: 'quote_found_in_source',
          semantic_status: 'supported',
          semantic_confidence: 0.97,
          semantic_reason: 'e4 明确 bird 仿真数据 24 个光谱波段、尺寸 1021×703。',
          consistency_status: 'conflicted',
          contradicts_claim_ids: ['75c3df7e933e4400'],
          contradiction_reason:
            'f3ab8d39a59fb62b 将 bird 数据归为仿真数据，75c3df7e933e4400 将其归为来自 CASSI 系统的真实高光谱数据；同一 bird 数据不能同时是仿真与真实。',
          corroboration_status: 'disputed',
          independent_source_count: 1,
          corroborates_claim_ids: [],
          corroboration_reason:
            'f3ab8d39a59fb62b 将 bird 数据归为仿真数据，75c3df7e933e4400 将其归为来自 CASSI 系统的真实高光谱数据；同一 bird 数据不能同时是仿真与真实。',
          quantity_status: 'not_applicable',
          quantity_reason: '',
          source_title: 'Rank Minimization for Snapshot Compressive Imaging',
          source_reference:
            'Yang Liu, Xin Yuan, Jinli Suo 等. Rank Minimization for Snapshot Compressive Imaging. IEEE TPAMI, 2018. doi:10.1109/tpami.2018.2873587.',
        },
      },
    },
  ],
}

interface PipelineStageSpec {
  code: string
  shortLabel: string
  title: string
  agent: string
  nodeLabel: string
  summary: string
  artifactFact: string
  gateFact: string
  elapsed: number
  tokens: number
  findings: number
  runStatus: RunStatus
  quality?: QualityVerdict | null
}

const PIPELINE_STAGES: readonly PipelineStageSpec[] = [
  {
    code: '01',
    shortLabel: '问题拆解',
    title: '01 · 课题意图锁定与可证伪子问题拆解',
    agent: 'planner',
    nodeLabel: '问题拆解',
    summary:
      'planner 解析研究边界、时间跨度与目标交付物，将宏观综述或论文评审拆解为带检索约束的并行子问题，杜绝无锚点漫游检索。',
    artifactFact: '输入契约冻结 → 生成结构化子问题树与检索策略档位',
    gateFact: '前置边界校验：明确公开学术源与私域 PDF 资料库检索范围',
    elapsed: 148.4,
    tokens: 96400,
    findings: 0,
    runStatus: 'running',
    quality: undefined,
  },
  {
    code: '02',
    shortLabel: '双源并发取证',
    title: '02 · 公开学术库与私域文献快照并发取证',
    agent: 'researcher',
    nodeLabel: '双源取证',
    summary:
      'researcher 并发检索 arXiv / DOI 学术源与项目私域 PDF 切片，抓取原文段落并计算内容 SHA-256 指纹，为后续逐字核验冻结不可篡改的原文快照。',
    artifactFact: '冻结 101–165 篇独立来源快照（含章节定位符与 SHA-256）',
    gateFact: '快照完整性约束：无原文快照支撑的二手摘要不进入正式证据池',
    elapsed: 1640.2,
    tokens: 892300,
    findings: 126,
    runStatus: 'running',
    quality: undefined,
  },
  {
    code: '03',
    shortLabel: '原文逐字与语义核验',
    title: '03 · normalized_quote 原文逐字匹配与语义蕴含审计',
    agent: 'evidence_audit',
    nodeLabel: '逐字核验',
    summary:
      '每条候选论断必须通过两道独立校验：① 原文引句在冻结快照中逐字命中（quote_found_in_source）；② 语义审计确认原文确实支持中文论断且数值量纲未被篡改。',
    artifactFact: '如 CASSI 综述 252/252 条逐字命中、205 条高置信语义支持',
    gateFact: '双重门禁：逐字匹配 + 语义支持 + 实验条件与单位量纲绑定',
    elapsed: 3180.5,
    tokens: 1584000,
    findings: 252,
    runStatus: 'running',
    quality: undefined,
  },
  {
    code: '04',
    shortLabel: '分歧并置与缺口补证',
    title: '04 · 未核数值局部补证与跨文献分歧诚实并置',
    agent: 'conflict_gate',
    nodeLabel: '分歧与补证',
    summary:
      '发现无依据数值或证据缺口时，仅按节点触发局部补证而非整轮重放；检出跨文献矛盾（如组会 PPT 中 8 处跨论文分歧、含 bird 数据集「仿真 vs 实测」冲突）时，严禁和稀泥抹平，全部并置保留并标记 needs_review。',
    artifactFact: '局部重检未核数值 · 如实保留 cassi-slides 中 8 处跨源分歧与 6 处交叉印证',
    gateFact: '诚实分歧门禁：同一 bird 数据不可兼为仿真与实测，拒绝强行折中',
    elapsed: 4512.8,
    tokens: 2218900,
    findings: 389,
    runStatus: 'running',
    quality: { status: 'warn', passed: 3, total: 4 },
  },
  {
    code: '05',
    shortLabel: '门禁复核与同源成稿',
    title: '05 · 交付前引用/文体门禁复核与同源多格式导出',
    agent: 'survey_writer',
    nodeLabel: '门禁成稿',
    summary:
      '写作与自动修订节点仅消费已绑定 claim_id 的核验证据，定稿前逐条复核角标绑定率与结构完整性：门禁全过标为「已完成」，仍存学界争议则诚实标为「待复核」，同源生成 Markdown、Word、PDF、PPTX 或知识导图。',
    artifactFact: '同源产出正式排版 PDF（713 KB）、可编辑 Word、组会 PPTX 与高清导图',
    gateFact: '终审结论：cassi-review 验收通过（已完成）/ cassi-slides 诚实标为待复核',
    elapsed: 5960.6,
    tokens: 2835520,
    findings: 252,
    runStatus: 'done',
    quality: { status: 'pass', passed: 4, total: 4 },
  },
]

const SCENARIO_TABS: readonly {
  category: DemoCategory
  tabLabel: string
  slug: string
  icon: AppIconName
}[] = [
  { category: 'lit_review', tabLabel: '文献综述', slug: 'cassi-review', icon: 'library' },
  { category: 'peer_review', tabLabel: '同行评审', slug: 'dauhst-review', icon: 'shield' },
  { category: 'paper_read', tabLabel: '论文精读', slug: 'dauhst-reading', icon: 'book' },
  { category: 'mindmap', tabLabel: '知识导图', slug: 'csi-mindmap', icon: 'mindmap' },
  { category: 'slides', tabLabel: '组会 PPT', slug: 'cassi-slides', icon: 'presentation' },
]

const MINDMAP_SAMPLE_DOWNLOADS: readonly DemoDeliverable[] = [
  {
    format: 'PNG',
    label: '全景总览导图 PNG',
    url: '/demo/images/csi-mindmap-overview.png',
    bytes: 45942,
    filename: '计算光谱成像-全景总览导图.png',
  },
  {
    format: 'PNG',
    label: '核心分支导图 PNG',
    url: '/demo/images/csi-mindmap-b1.png',
    bytes: 60061,
    filename: '计算光谱成像-编码与重建分支导图.png',
  },
]

const TRUST_MOATS: readonly {
  icon: AppIconName
  title: string
  detail: string
}[] = [
  {
    icon: 'scan-search',
    title: '原文逐字与数值单位门禁',
    detail:
      '拒绝编造文献与同值异单位张冠李戴；每条结论同时核对冻结快照中的逐字引句、语义蕴含度与实验条件量纲。',
  },
  {
    icon: 'history',
    title: '断点续跑按节点复用进度',
    detail:
      '遇到网络波动或上游限流中断时，严格按工作流节点 checkpoint 复用已落盘成果，不整批重放已计费调用。',
  },
  {
    icon: 'lock',
    title: '私域 PDF 资料库隔离同权核验',
    detail:
      '本地上传文献与公开学术检索在同一证据标尺下分块哈希、逐字对勘，项目语料与访问归属严格隔离。',
  },
  {
    icon: 'shield-alert',
    title: '诚实分歧保留机制',
    detail:
      '跨论文实验设定或结论冲突绝不强行抹平；质量门禁检出未决争议时明确标注「待复核」，把学术判断权交还研究者。',
  },
]

function buildStageExecution(stageIndex: number): {
  execution: WorkflowRun
  events: ResearchEvent[]
  runStatus: RunStatus
} {
  const stage = PIPELINE_STAGES[stageIndex] ?? PIPELINE_STAGES[0]
  const steps: StepRun[] = PIPELINE_STAGES.map((item, idx) => {
    let status: StepRunStatus = 'pending'
    if (stageIndex === PIPELINE_STAGES.length - 1) {
      status = 'succeeded'
    } else if (idx < stageIndex) {
      status = 'succeeded'
    } else if (idx === stageIndex) {
      status = 'running'
    }
    return {
      id: `showcase-step-${item.code}`,
      node_id: `node-${item.code}`,
      label: item.nodeLabel,
      kind: 'agent',
      agent: item.agent,
      status,
      attempt: 1,
      error: null,
      started_at: null,
      finished_at: null,
    }
  })

  const execution: WorkflowRun = {
    id: 'showcase-offline-replay',
    workflow_name: '循证研究五阶标准流水线',
    status: stage.runStatus === 'done' ? 'succeeded' : 'running',
    attempt: 1,
    input: {},
    output: {},
    definition: { nodes: PIPELINE_STAGES.map((s) => ({ id: `node-${s.code}` })) },
    steps,
    started_at: null,
    finished_at: null,
  }

  const events: ResearchEvent[] = [
    {
      seq: stageIndex + 1,
      stage: stage.agent,
      type: stage.runStatus === 'done' ? 'done' : 'info',
      message: stage.title,
      elapsed: stage.elapsed,
      tokens: stage.tokens,
    },
  ]

  return { execution, events, runStatus: stage.runStatus }
}

function extractClaimId(finding: Finding): string {
  const raw = finding as Finding & { claim_id?: string }
  return finding.verification.claim_id || raw.claim_id || ''
}

function formatHostLabel(url: string): string {
  try {
    const parsed = new URL(url)
    const cleanPath = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.hostname}${cleanPath.length > 28 ? `${cleanPath.slice(0, 28)}…` : cleanPath}`
  } catch {
    return url
  }
}

export default function GuestShowcase({
  theme,
  dark = false,
  onSelectTheme,
  onOpenLogin,
  onOpenDemo,
}: GuestShowcaseProps) {
  useSpecularRim()

  const [catalog, setCatalog] = useState<DemoCatalog>(FALLBACK_DEMO_CATALOG)
  const [compareMode, setCompareMode] = useState<'verified' | 'contrast'>('verified')
  const [activeTier, setActiveTier] = useState<DemoHighlight['tier']>('corroborated')
  const [stageIndex, setStageIndex] = useState(3)
  const [isPlaying, setIsPlaying] = useState(false)
  const [activeCategory, setActiveCategory] = useState<DemoCategory>('lit_review')

  useEffect(() => {
    const controller = new AbortController()
    let mounted = true
    fetchDemoCatalog(controller.signal)
      .then((data) => {
        if (!mounted || controller.signal.aborted) return
        if (data?.items?.length && data?.highlights?.length) {
          setCatalog((prev) =>
            prev.version === data.version &&
            prev.notice === data.notice &&
            prev.items.length === data.items.length
              ? prev
              : data,
          )
        }
      })
      .catch(() => {
        // 离线或单测未配置 fetch 时平滑保留内置真实脱敏快照
      })
    return () => {
      mounted = false
      controller.abort()
    }
  }, [])

  useEffect(() => {
    if (!isPlaying) return
    const timer = window.setInterval(() => {
      setStageIndex((prev) => (prev + 1) % PIPELINE_STAGES.length)
    }, 3200)
    return () => window.clearInterval(timer)
  }, [isPlaying])

  const activeHighlight = useMemo<DemoHighlight>(() => {
    return (
      catalog.highlights.find((h) => h.tier === activeTier) ??
      catalog.highlights[0] ??
      FALLBACK_DEMO_CATALOG.highlights[0]
    )
  }, [catalog.highlights, activeTier])

  const stageSpec = PIPELINE_STAGES[stageIndex] ?? PIPELINE_STAGES[0]
  const stageRuntime = useMemo(() => buildStageExecution(stageIndex), [stageIndex])
  const stageProgress = useMemo(
    () =>
      deriveResearchProgress({
        execution: stageRuntime.execution,
        events: stageRuntime.events,
        runStatus: stageRuntime.runStatus,
      }),
    [stageRuntime],
  )

  const selectedScenarioItem = useMemo<DemoCatalogItem>(() => {
    const tab = SCENARIO_TABS.find((t) => t.category === activeCategory) ?? SCENARIO_TABS[0]
    return (
      catalog.items.find((it) => it.slug === tab.slug || it.category === activeCategory) ??
      catalog.items[0] ??
      FALLBACK_DEMO_CATALOG.items[0]
    )
  }, [catalog.items, activeCategory])

  const scenarioDownloads = useMemo< readonly DemoDeliverable[]>(() => {
    if (selectedScenarioItem.deliverables.length > 0) {
      return selectedScenarioItem.deliverables
    }
    if (selectedScenarioItem.category === 'mindmap') {
      return MINDMAP_SAMPLE_DOWNLOADS
    }
    return []
  }, [selectedScenarioItem])

  const resolvedTheme: Theme = theme ?? (dark ? 'dark' : 'light')
  const canRenderStatsBar =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'

  const activeFinding = activeHighlight.finding
  const activeVerification = activeFinding.verification
  const activeClaimId = extractClaimId(activeFinding)
  const hashPrefix = (activeVerification.source_content_hash || '').slice(0, 16)

  const scrollToAct = (event: React.MouseEvent<HTMLAnchorElement>, id: string) => {
    const target = document.getElementById(id)
    if (target) {
      event.preventDefault()
      target.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  return (
    <section
      id="guest-showcase"
      className="guest-showcase"
      aria-label="公开实证科研展厅"
      data-testid="guest-showcase"
    >
      {/* ---- 悬浮访客快跳胶囊栏 ---- */}
      <nav className="guest-sticky-bar liquid-pill" aria-label="展厅章节导航">
        <div className="guest-sticky-brand">
          <OpticalMark size={20} variant="emblem" />
          <span className="guest-sticky-brand-name">Science Research</span>
          <span className="demo-readonly-pill">公开实证展厅</span>
        </div>

        <div className="guest-sticky-jumps">
          <a
            href="#act-citation"
            className="guest-jump-link"
            onClick={(e) => scrollToAct(e, 'act-citation')}
          >
            引文对勘
          </a>
          <a
            href="#act-pipeline"
            className="guest-jump-link"
            onClick={(e) => scrollToAct(e, 'act-pipeline')}
          >
            编排回放
          </a>
          <a
            href="#act-scenarios"
            className="guest-jump-link"
            onClick={(e) => scrollToAct(e, 'act-scenarios')}
          >
            科研场景
          </a>
          <a
            href="#act-gallery"
            className="guest-jump-link"
            onClick={(e) => scrollToAct(e, 'act-gallery')}
          >
            示范课题
          </a>
        </div>

        <div className="guest-sticky-actions">
          <ThemeSwitch
            variant="icon"
            className="liquid-pill"
            theme={theme ?? (dark ? 'dark' : undefined)}
            onSelect={onSelectTheme}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onOpenDemo()}
          >
            浏览全部示范
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenLogin}>
            <AppIcon name="key" size={13} aria-hidden="true" />
            输入密钥
          </button>
        </div>
      </nav>

      {/* ====================================================================
          ACT 1 · 交互式引文对勘微剧场
          ==================================================================== */}
      <section id="act-citation" className="showcase-act" aria-labelledby="act-citation-title">
        <div className="showcase-act-head">
          <div className="showcase-act-copy">
            <span className="atelier-kicker">§ ACT 01 · 引文逐字对勘</span>
            <h2 id="act-citation-title">每一句推论，皆可回到原文现场</h2>
            <p>
              角标不是生成后的装饰符号，而是绑定原文快照哈希、逐字引句与跨文献一致性判定的证据锚点。点击或悬停下方角标即可实时核对英文原句。
            </p>
          </div>

          <div className="showcase-compare-bar">
            <div className="segmented" role="group" aria-label="生成范式对照切换">
              <button
                type="button"
                className={compareMode === 'verified' ? 'is-active' : ''}
                aria-pressed={compareMode === 'verified'}
                onClick={() => setCompareMode('verified')}
              >
                循证逐字核验（Science Research）
              </button>
              <button
                type="button"
                className={compareMode === 'contrast' ? 'is-active' : ''}
                aria-pressed={compareMode === 'contrast'}
                onClick={() => setCompareMode('contrast')}
              >
                普通大模型生成（常见风险对照）
              </button>
            </div>
          </div>
        </div>

        {compareMode === 'contrast' ? (
          <div
            className="showcase-contrast-panel specular-card"
            data-testid="showcase-contrast-panel"
          >
            <div className="row between">
              <span className="stamp stamp-errata">常见无核验生成风险对照 · 同一 CASSI 课题</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setCompareMode('verified')}
              >
                切回循证逐字核验视图
                <AppIcon name="arrow-right" size={14} aria-hidden="true" />
              </button>
            </div>

            <div className="showcase-contrast-sample">
              “CASSI 系统通过编码孔径与色散棱镜调制光谱信号 [1,2]，近年来基于 Transformer 的方法在该领域的
              bird 等 24 波段标准实测/仿真基准上普遍取得超过 38.5 dB 的重建精度 [3,4]……”
            </div>

            <div className="showcase-risk-grid">
              <div className="showcase-risk-card">
                <strong>① 角标沦为装饰，原文根本没这句</strong>
                <p>
                  先凭记忆生成流畅综述再事后拼凑参考文献，点开文献发现并无对应段落，甚至出现作者、年份与期刊张冠李戴。
                </p>
              </div>
              <div className="showcase-risk-card">
                <strong>② 遇到 bird 数据集「仿真 vs 实测」跨文献矛盾时强行折中和稀泥</strong>
                <p>
                  面对一篇文献将 bird（24 波段，1021 × 703）列为仿真数据、另一篇列为 CASSI
                  真实采集数据的硬冲突，普通生成往往含糊写成“实测/仿真数据”，掩盖真实学界分歧。
                </p>
              </div>
              <div className="showcase-risk-card">
                <strong>③ 无依据数值混入正文无人拦截</strong>
                <p>
                  缺少结构化数值与实验条件门禁，将不同波段数、不同噪声设定下的 PSNR
                  指标跨表拼贴，没有任何节点触发重检或拦截。
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="showcase-theater" data-testid="showcase-theater">
            {/* 左侧学术手稿微剧场 */}
            <article className="showcase-theater-main specular-card">
              <div>
                <div className="showcase-manuscript-head">
                  <span>摘自公开脱敏实证运行 · 计算光谱成像专题</span>
                  <span>悬停或点按角标切换右侧证据原文</span>
                </div>

                <div className="showcase-excerpt">
                  <p
                    className={`showcase-sentence${activeTier === 'corroborated' ? ' is-active' : ''}`}
                  >
                    在快照光谱成像光学构型中，CASSI
                    利用编码孔径与一个或多个色散元件对场景入射光场进行空间与波长联合调制，并由二维探测器完成压缩积分测量
                    <button
                      type="button"
                      className={`cite-ref is-corroborated${activeTier === 'corroborated' ? ' is-active' : ''}`}
                      aria-pressed={activeTier === 'corroborated'}
                      onMouseEnter={() => setActiveTier('corroborated')}
                      onFocus={() => setActiveTier('corroborated')}
                      onClick={() => setActiveTier('corroborated')}
                    >
                      [1,2] 已交叉印证
                    </button>
                    。
                  </p>

                  <p
                    className={`showcase-sentence${activeTier === 'single' ? ' is-active' : ''}`}
                  >
                    围绕编码孔径快照光谱压缩成像（CASSI）系统的逆问题求解，高光谱图像（HSI）重建算法致力于从单次二维压缩测量中恢复完整空间-光谱三维信号，其中
                    DAUHST 将物理退化感知显式嵌入半洗牌 Transformer 展开迭代
                    <button
                      type="button"
                      className={`cite-ref is-single${activeTier === 'single' ? ' is-active' : ''}`}
                      aria-pressed={activeTier === 'single'}
                      onMouseEnter={() => setActiveTier('single')}
                      onFocus={() => setActiveTier('single')}
                      onClick={() => setActiveTier('single')}
                    >
                      [3] 单源核验
                    </button>
                    。
                  </p>

                  <p
                    className={`showcase-sentence${activeTier === 'conflict' ? ' is-active is-conflict' : ''}`}
                  >
                    在实验数据集溯源核对中，文献记载的 <code>bird</code> 高光谱数据包含 24
                    个光谱波段、每幅空间尺寸为 1021 × 703
                    像素；但跨源一致性审计检出不同文献对其属于「仿真数据」还是「CASSI
                    真实采集数据」存在直接矛盾，系统拒绝强行抹平并原样并置告警
                    <button
                      type="button"
                      className={`cite-ref is-conflict${activeTier === 'conflict' ? ' is-active' : ''}`}
                      aria-pressed={activeTier === 'conflict'}
                      onMouseEnter={() => setActiveTier('conflict')}
                      onFocus={() => setActiveTier('conflict')}
                      onClick={() => setActiveTier('conflict')}
                    >
                      [4] 跨源分歧
                    </button>
                    。
                  </p>
                </div>
              </div>

              <div className="showcase-tier-pills" aria-label="三档循证证据分级">
                <span className="stamp stamp-active">[1,2] 多源交叉印证</span>
                <span className="stamp stamp-muted">[3] 单一来源逐字核验</span>
                <span className="stamp stamp-errata">[4] 跨源冲突诚实拦截</span>
              </div>
            </article>

            {/* 右侧内联证据对勘台 */}
            <aside
              className="showcase-theater-rail specular-card"
              aria-live="polite"
              data-testid="showcase-theater-rail"
            >
              <div className="showcase-rail-top">
                <div className="showcase-rail-badges">
                  <span className="stamp stamp-verified">原文匹配</span>
                  <span className="stamp stamp-verified">
                    语义支持 {Math.round(activeVerification.semantic_confidence * 100)}%
                  </span>
                  {activeHighlight.tier === 'corroborated' && (
                    <span className="stamp stamp-active">
                      已交叉印证 ({activeVerification.independent_source_count} 源)
                    </span>
                  )}
                  {activeHighlight.tier === 'single' && (
                    <span className="stamp stamp-muted">单一来源</span>
                  )}
                  {activeHighlight.tier === 'conflict' && (
                    <span className="stamp stamp-errata">跨源冲突拦截</span>
                  )}
                </div>

                <h3 className="showcase-source-title">
                  {activeVerification.source_title || '已冻结原文来源快照'}
                </h3>

                <a
                  href={activeFinding.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="showcase-source-link"
                >
                  <AppIcon name="external" size={12} aria-hidden="true" />
                  <span>{formatHostLabel(activeFinding.source_url)}</span>
                </a>

                <p className="small">{activeFinding.statement}</p>

                <figure className="showcase-quote-well">
                  <figcaption>
                    <span>冻结原文逐字引句（Verbatim Quote）</span>
                    <span className="mono">{activeVerification.method}</span>
                  </figcaption>
                  <blockquote>“{activeFinding.evidence_quote}”</blockquote>
                </figure>

                {activeHighlight.tier === 'conflict' ? (
                  <div className="showcase-reason-box is-conflict">
                    <strong>
                      <AppIcon name="shield-alert" size={14} aria-hidden="true" />
                      跨源一致性冲突记录（拒绝抹平分歧）
                    </strong>
                    <span>{activeVerification.contradiction_reason}</span>
                  </div>
                ) : activeHighlight.tier === 'corroborated' ? (
                  <div className="showcase-reason-box">
                    <strong>
                      <AppIcon name="shield" size={14} aria-hidden="true" />
                      多源独立交叉印证结论
                    </strong>
                    <span>{activeVerification.corroboration_reason}</span>
                  </div>
                ) : (
                  <div className="showcase-reason-box">
                    <strong>
                      <AppIcon name="check-circle" size={14} aria-hidden="true" />
                      单源原文与语义审计说明
                    </strong>
                    <span>
                      {activeVerification.semantic_reason}（系统如实标记为单一独立来源，不虚报多源共识）
                    </span>
                  </div>
                )}
              </div>

              <div className="showcase-rail-foot">
                <span className="showcase-hash" title="原文快照 SHA-256 指纹前缀与论断编号">
                  SHA-256 {hashPrefix}…{activeClaimId ? ` · #${activeClaimId.slice(0, 8)}` : ''}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onOpenDemo(activeHighlight.demoSlug)}
                >
                  在完整精读台中打开此报告 →
                </button>
              </div>
            </aside>
          </div>
        )}
      </section>

      {/* ====================================================================
          ACT 2 · 多智能体可观测编排与质量门禁回放
          ==================================================================== */}
      <section id="act-pipeline" className="showcase-act" aria-labelledby="act-pipeline-title">
        <div className="showcase-act-head">
          <div className="showcase-act-copy">
            <span className="atelier-kicker">§ ACT 02 · 多智能体可观测编排</span>
            <h2 id="act-pipeline-title">不是黑盒吐字，而是步步留痕的求证流水线</h2>
            <p>
              从课题拆解、并发取证、逐字核验到分歧门禁，每一个智能体节点的输入输出与状态跃迁均完整留痕，可随时定点审视。
            </p>
          </div>
          <span className="demo-readonly-pill">离线交互示意回放 · 不消耗在线模型额度</span>
        </div>

        <div className="showcase-stage-shell specular-card">
          <div className="showcase-stage-controls">
            <div className="showcase-stage-pills" role="tablist" aria-label="五阶编排阶段选择">
              {PIPELINE_STAGES.map((item, idx) => {
                const active = idx === stageIndex
                return (
                  <button
                    key={item.code}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`showcase-stage-pill${active ? ' is-active' : ''}`}
                    onClick={() => {
                      setIsPlaying(false)
                      setStageIndex(idx)
                    }}
                  >
                    <small>{item.code}</small>
                    <span>{item.shortLabel}</span>
                  </button>
                )
              })}
            </div>

            <div className="row gap-sm">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                aria-pressed={isPlaying}
                onClick={() => setIsPlaying((prev) => !prev)}
              >
                <AppIcon name={isPlaying ? 'pause' : 'play'} size={13} aria-hidden="true" />
                {isPlaying ? '暂停' : '播放'}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setStageIndex(0)
                  setIsPlaying(false)
                }}
              >
                <AppIcon name="refresh" size={13} aria-hidden="true" />
                重放
              </button>
            </div>
          </div>

          <OrchestrationPipeline
            execution={stageRuntime.execution}
            events={stageRuntime.events}
            runStatus={stageRuntime.runStatus}
          />

          {canRenderStatsBar && (
            <StatsBar
              stats={{
                elapsed: stageSpec.elapsed,
                total_tokens: stageSpec.tokens,
                sources: stageIndex >= 4 ? 98 : (stageIndex + 1) * 24,
              }}
              detail={null}
              progress={stageProgress}
              live={{
                elapsed: stageSpec.elapsed,
                tokens: stageSpec.tokens,
                findings: stageSpec.findings,
              }}
              liveActive={isPlaying}
              connectionStatus={stageRuntime.runStatus === 'done' ? 'done' : 'idle'}
              paused={!isPlaying && stageRuntime.runStatus !== 'done'}
              quality={stageSpec.quality}
            />
          )}

          <div className="showcase-stage-card" data-testid="showcase-stage-explanation">
            <div className="showcase-stage-detail">
              <span className="panel-kicker">当前节点机理 · {stageSpec.agent}</span>
              <h3>{stageSpec.title}</h3>
              <p>{stageSpec.summary}</p>
            </div>
            <div className="showcase-stage-facts">
              <div>
                <strong>产物契约：</strong>
                <span>{stageSpec.artifactFact}</span>
              </div>
              <div>
                <strong>质量门禁：</strong>
                <span>{stageSpec.gateFact}</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ====================================================================
          ACT 3 · 五大科研形态 × 同源多格式交付
          ==================================================================== */}
      <section id="act-scenarios" className="showcase-act" aria-labelledby="act-scenarios-title">
        <div className="showcase-act-head">
          <div className="showcase-act-copy">
            <span className="atelier-kicker">§ ACT 03 · 五大科研形态与同源交付</span>
            <h2 id="act-scenarios-title">一次严谨核验，同源生长出整套科研交付物</h2>
            <p>
              文献综述、同行评审、论文精读、知识导图与组会汇报共用同一套底层证据账本，导出的每一份文档都与核验结论严格同源。
            </p>
          </div>

          <div
            className="segmented showcase-scenario-tabs"
            role="tablist"
            aria-label="五大科研场景切换"
          >
            {SCENARIO_TABS.map((tab) => {
              const active = activeCategory === tab.category
              return (
                <button
                  key={tab.category}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={active ? 'is-active' : ''}
                  onClick={() => setActiveCategory(tab.category)}
                >
                  <AppIcon name={tab.icon} size={13} aria-hidden="true" />
                  <span>{tab.tabLabel}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="showcase-scenario-grid">
          {/* 左侧真实运行预览卡 */}
          <article className="showcase-scenario-main specular-card">
            <div className="demo-card-head">
              <span className="atelier-kicker">{selectedScenarioItem.categoryLabel}</span>
              {selectedScenarioItem.status === 'needs_review' ? (
                <span className="stamp stamp-caution">
                  待复核（{selectedScenarioItem.stats.conflicted} 处跨源分歧如实保留）
                </span>
              ) : (
                <span className="stamp stamp-verified">已完成 · 通过交付门禁</span>
              )}
            </div>

            <div>
              <h3 className="demo-card-title">{selectedScenarioItem.title}</h3>
              <p className="demo-card-tagline">{selectedScenarioItem.tagline}</p>
            </div>

            <div className="showcase-query-box">
              <span>原始课题输入（Query）</span>
              <code>{selectedScenarioItem.query}</code>
            </div>

            <div className="showcase-step-chain" aria-label="实际执行节点链">
              {selectedScenarioItem.stepLabels.map((step, idx) => (
                <span key={`${selectedScenarioItem.slug}-${step}`} className="showcase-step-node">
                  {idx > 0 && <span aria-hidden="true">→</span>}
                  <span>{step}</span>
                </span>
              ))}
            </div>

            <div className="demo-card-stats">
              <div>
                <strong>
                  {selectedScenarioItem.stats.verified}/{selectedScenarioItem.stats.total}
                </strong>
                <small>原文逐字核验</small>
              </div>
              <div>
                <strong>{selectedScenarioItem.stats.semanticSupported}</strong>
                <small>语义支持论断</small>
              </div>
              <div>
                <strong>{selectedScenarioItem.citationCount} 篇</strong>
                <small>绑定引用文献</small>
              </div>
              <div>
                <strong>{selectedScenarioItem.markdownChars.toLocaleString('zh-CN')} 字</strong>
                <small>定稿正文篇幅</small>
              </div>
            </div>

            {/* 按形态展示真实快照内容特征 */}
            <div className="showcase-scenario-preview">
              {selectedScenarioItem.category === 'mindmap' && (
                <>
                  <span className="panel-kicker">
                    同源高清思维导图快照（共 {selectedScenarioItem.mindmapCount} 幅分页图谱）
                  </span>
                  <div className="showcase-mindmap-thumbs">
                    <figure className="showcase-mindmap-thumb">
                      <img
                        src="/demo/images/csi-mindmap-overview.png"
                        alt="计算光谱成像编码设计与重建算法全景总览导图"
                        loading="lazy"
                      />
                      <figcaption>全景总览导图 · 310 条核验证据同源归纳</figcaption>
                    </figure>
                    <figure className="showcase-mindmap-thumb">
                      <img
                        src="/demo/images/csi-mindmap-b1.png"
                        alt="计算光谱成像核心分支导图"
                        loading="lazy"
                      />
                      <figcaption>核心分支导图 · 编码机制与重建范式</figcaption>
                    </figure>
                  </div>
                </>
              )}

              {(selectedScenarioItem.category === 'paper_read' ||
                selectedScenarioItem.category === 'peer_review') && (
                <>
                  <span className="panel-kicker">
                    arXiv:2205.10102 英文原句锚定 × 中文结构化深度解析
                  </span>
                  <div className="showcase-bilingual-pair">
                    <div className="showcase-bilingual-col">
                      <small>arXiv:2205.10102 原文逐字锚点</small>
                      <p className="mono">
                        {selectedScenarioItem.category === 'paper_read'
                          ? '“By plugging HST into DAUF, we establish the first Transformer-based deep unfolding method, Degradation-Aware Unfolding Half-Shuffle Transformer (DAUHST), for HSI reconstruction.”'
                          : '“In coded aperture snapshot spectral compressive imaging (CASSI) systems, hyperspectral image (HSI) reconstruction methods are employed to recover the spatial-spectral signal from a compressed measurement.”'}
                      </p>
                    </div>
                    <div className="showcase-bilingual-col">
                      <small>
                        {selectedScenarioItem.category === 'paper_read'
                          ? 'MAP 退化误差建模精读要点'
                          : '退化建模假设与消融充分性审稿意见'}
                      </small>
                      <p>
                        {selectedScenarioItem.category === 'paper_read'
                          ? '逐段拆解物理掩模退化矩阵与观测噪声参数如何在每一阶 MAP 半二次分裂迭代中被显式估计，并与半洗牌自注意力窗口建立一一对应。'
                          : '基于 103 条逐字核验记录，系统审视退化估计模块的先验边界、跨阶段参数共享消融设计及真实光学相机标定误差下的泛化条件。'}
                      </p>
                    </div>
                  </div>
                </>
              )}

              {selectedScenarioItem.category === 'slides' && (
                <>
                  <span className="panel-kicker">
                    诚实门禁示范 · 待复核（8 处跨源分歧如实保留）
                  </span>
                  <p className="small">
                    {selectedScenarioItem.statusNote} 讲稿与 PPTX
                    演示页同步标注每一处分歧出处（如 <code>bird</code>{' '}
                    高光谱数据集仿真与实测归属争议），方便组会现场直接展开学术讨论。
                  </p>
                </>
              )}

              {selectedScenarioItem.category === 'lit_review' && (
                <>
                  <span className="panel-kicker">
                    长篇综述结构化成稿 · 101 篇独立文献 × 对照表同源渲染
                  </span>
                  <p className="small">
                    覆盖单色散与双色散光学构型、端到端 CNN / Transformer 与物理驱动深度展开三大技术路线，252
                    条研究发现全部通过原文逐字核验，附带结构化方法对比表与双格式排版交付物。
                  </p>
                </>
              )}
            </div>
          </article>

          {/* 右侧真实样张下载与只读工作台直达栏 */}
          <aside className="showcase-deliverables specular-card">
            <div className="stack">
              <div>
                <span className="panel-kicker">同源交付物样张</span>
                <h3 className="demo-card-title">下载真实离线产物或进入工作台</h3>
                <p className="hint">
                  以下文件均由对应公开示范运行直接导出，零人工改写，可下载至本地用阅读器或 Office
                  核查排版细节。
                </p>
              </div>

              <div className="showcase-deliverables-list">
                {scenarioDownloads.map((d) => (
                  <a
                    key={d.url}
                    href={d.url}
                    download={d.filename}
                    className="demo-deliverable-card"
                  >
                    <div className="demo-deliverable-meta">
                      <strong>{d.label}</strong>
                      <small>
                        {d.format} · {formatBytes(d.bytes)} · {d.filename}
                      </small>
                    </div>
                    <span className="tag">
                      <AppIcon name="download" size={12} aria-hidden="true" />
                      下载
                    </span>
                  </a>
                ))}
              </div>
            </div>

            <div className="stack">
              <button
                type="button"
                className="btn btn-primary btn-lg btn-block"
                onClick={() => onOpenDemo(selectedScenarioItem.slug)}
              >
                进入完整只读工作台体验 →
              </button>
              <span className="hint">
                支持三栏目录跳转、全文角标对勘、参考文献绑定核查与运行事件流回看。
              </span>
            </div>
          </aside>
        </div>
      </section>

      {/* ====================================================================
          ACT 4 · 精选公开示范课题橱窗（5 张 Bento 实证卡片）
          ==================================================================== */}
      <section id="act-gallery" className="showcase-act" aria-labelledby="act-gallery-title">
        <div className="showcase-act-head">
          <div className="showcase-act-copy">
            <span className="atelier-kicker">§ ACT 04 · 公开示范课题橱窗</span>
            <h2 id="act-gallery-title">五组完整实证档案，随时开卷查验</h2>
            <p>
              点击任意课题卡片即可进入 <code>/demo</code> 只读精读工作台，完整查阅结构化正文、逐条证据哈希与原始交付文件。
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => onOpenDemo()}>
            打开 /demo 独立目录页
            <AppIcon name="arrow-right" size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="showcase-bento-grid">
          {catalog.items.map((item) => {
            const isReviewNeeded = item.status === 'needs_review'
            return (
              <article
                key={item.slug}
                className="showcase-bento-card specular-card"
                role="button"
                tabIndex={0}
                aria-label={`打开示范课题：${item.title}`}
                onClick={() => onOpenDemo(item.slug)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onOpenDemo(item.slug)
                  }
                }}
              >
                <div className="stack">
                  <div className="demo-card-head">
                    <span className="atelier-kicker">{item.categoryLabel}</span>
                    {isReviewNeeded ? (
                      <span className="stamp stamp-caution">
                        待复核 · 含 {item.stats.conflicted} 处分歧
                      </span>
                    ) : (
                      <span className="stamp stamp-verified">已完成</span>
                    )}
                  </div>

                  <h3 className="demo-card-title">{item.title}</h3>
                  <p className="demo-card-tagline">{item.tagline}</p>
                </div>

                <div className="stack">
                  <div className="demo-card-stats">
                    <div>
                      <strong>
                        {item.stats.verified}/{item.stats.total}
                      </strong>
                      <small>原文核验</small>
                    </div>
                    <div>
                      <strong>{item.citationCount}</strong>
                      <small>引用来源</small>
                    </div>
                    <div>
                      <strong>{item.markdownChars.toLocaleString('zh-CN')}</strong>
                      <small>正文字数</small>
                    </div>
                  </div>

                  <div className="demo-card-foot">
                    <div className="demo-card-tags">
                      <span className="format-chip">MD</span>
                      {item.deliverables.map((d) => (
                        <span key={d.url} className="format-chip">
                          {d.format}
                        </span>
                      ))}
                      {item.mindmapCount > 0 && (
                        <span className="format-chip">PNG ×{item.mindmapCount}</span>
                      )}
                    </div>
                    <span className="inline-link">
                      审阅全文
                      <AppIcon name="arrow-right" size={13} aria-hidden="true" />
                    </span>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      {/* ====================================================================
          ACT 5 · 工程可靠性护城河与转化收口
          ==================================================================== */}
      <section id="act-trust" className="showcase-act" aria-labelledby="act-trust-title">
        <div className="showcase-act-head">
          <div className="showcase-act-copy">
            <span className="atelier-kicker">§ ACT 05 · 工程可靠性护城河</span>
            <h2 id="act-trust-title">为严肃学术写作构筑的四道工程底线</h2>
            <p>
              不靠提示词祈祷准确，而是用确定性的快照校验、节点级持久化与诚实门禁守护每一次科研产出。
            </p>
          </div>
        </div>

        <div className="showcase-trust-grid">
          {TRUST_MOATS.map((moat) => (
            <article key={moat.title} className="showcase-trust-card specular-card">
              <span className="showcase-trust-icon" aria-hidden="true">
                <AppIcon name={moat.icon} size={18} />
              </span>
              <h3>{moat.title}</h3>
              <p>{moat.detail}</p>
            </article>
          ))}
        </div>

        <div
          className="showcase-cta-banner specular-card"
          data-theme-context={resolvedTheme}
        >
          <span className="atelier-kicker">§ 开启实证研究</span>
          <h2>准备好用真凭实据推进你的下一个课题了吗？</h2>
          <p>
            持有访问密钥即可直接进入工作台发起文献综述、论文精读与私域资料库研究；也可先在公开只读示范沙盒中自由审阅全部原始档案。
          </p>
          <div className="showcase-cta-actions">
            <button type="button" className="btn btn-primary btn-lg" onClick={onOpenLogin}>
              <AppIcon name="key" size={16} aria-hidden="true" />
              输入访问密钥进入工作台
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-lg"
              onClick={() => onOpenDemo()}
            >
              <AppIcon name="book" size={16} aria-hidden="true" />
              进入 /demo 完整示范沙盒
            </button>
          </div>
          <p className="showcase-notice">{catalog.notice}</p>
        </div>
      </section>
    </section>
  )
}
