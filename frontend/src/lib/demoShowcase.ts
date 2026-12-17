import { saveResearchDraft } from './researchDraft'
import type {
  Finding,
  ReaderPageTranslation,
  ReportBibliography,
  ReportDocument,
  ResearchEvent,
  RunStatus,
  WorkflowRun,
} from '../types'

export type DemoCategory = 'lit_review' | 'peer_review' | 'paper_read' | 'mindmap' | 'slides'

export interface DemoDeliverable {
  format: 'PDF' | 'DOCX' | 'PPTX' | 'MD' | 'PNG'
  label: string
  url: string
  bytes: number
  filename: string
}

export interface DemoMindmapImage {
  label: string
  url: string
  bytes: number
}

export interface DemoStats {
  total: number
  verified: number
  semanticSupported: number
  corroborated: number
  conflicted: number
  singleSource: number
  uniqueSources: number
}

export interface DemoCatalogItem {
  slug: string
  title: string
  shortTitle: string
  category: DemoCategory
  categoryLabel: string
  tagline: string
  tags: string[]
  paperUrl?: string | null
  status: RunStatus
  statusNote: string
  query: string
  createdDate: string
  elapsedSec: number
  totalTokens: number
  citationCount: number
  markdownChars: number
  stats: DemoStats
  hasBibliography: boolean
  hasStructuredDocument: boolean
  hasReviewItems: boolean
  mindmapCount: number
  blockKinds?: string[]
  deliverables: DemoDeliverable[]
  stepLabels: string[]
}

export interface DemoHighlight {
  tier: 'corroborated' | 'single' | 'conflict'
  tierLabel: string
  demoSlug: string
  finding: Finding
}

export interface DemoCatalog {
  version: string
  notice: string
  items: DemoCatalogItem[]
  highlights: DemoHighlight[]
}

export interface DemoReviewItem {
  severity: string
  category: string
  summary: string
  detail: string
  suggestion: string
}

export interface DemoRunPayload {
  meta: DemoCatalogItem
  interpretation: string
  subQuestions: string[]
  markdown: string
  citations: string[]
  findings: Finding[]
  bibliography: ReportBibliography | null
  document?: ReportDocument | null
  execution: WorkflowRun
  events: ResearchEvent[]
  mindmapImages: DemoMindmapImage[]
  reviewItems: DemoReviewItem[]
}

export interface DemoBilingualHotspot {
  id: string
  label: string
  page: number
  originalPage: number
  blockIndex: number
}

export interface DemoBilingualManifest {
  version: string
  slug: string
  documentId: string
  title: string
  paperUrl: string
  pdfUrl: string
  pdfBytes: number
  sourceSha256: string
  totalPages: number
  originalPages: number[]
  hotspots: DemoBilingualHotspot[]
  pages: ReaderPageTranslation[]
}

export const DEMO_BILINGUAL_URL_BY_SLUG: Readonly<Record<string, string>> = {
  'dauhst-reading': '/demo/dauhst-bilingual.json',
}

export function hasDemoBilingualSandbox(slug: string): boolean {
  return Boolean(DEMO_BILINGUAL_URL_BY_SLUG[slug])
}

const STEP_LABEL_CN: Record<string, string> = {
  attachment_reader: '文献解析',
  paper_intake: '全文装载',
  planner: '子题规划',
  researcher: '双源并发取证',
  evidence_audit: '原文逐字核验',
  review_evidence_coverage: '证据覆盖率核查',
  conflict_gate: '分歧审计门',
  survey_writer: '综述结构化成稿',
  peer_reviewer: '同行评审成稿',
  paper_reader: '公式与误差精读',
  mindmap_writer: '同源图谱编排',
  slide_writer: '组会讲稿编排',
  writer: '循证成稿',
  publisher: '多格式同源交付',
}

/** 将内部编排节点名转换为自然可读的中文工序标签（避免界面直出 snake_case） */
export function formatStepLabelCn(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return '求证节点'
  if (STEP_LABEL_CN[trimmed]) return STEP_LABEL_CN[trimmed]
  if (/[\u4e00-\u9fa5]/.test(trimmed)) return trimmed
  return trimmed
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

/** 将公开示范分类映射至工作台首页可直接新建的主模板标识 */
export function demoPrimaryTemplateKey(category: DemoCategory): string {
  switch (category) {
    case 'lit_review':
      return 'litReview'
    case 'peer_review':
      return 'peerReview'
    case 'paper_read':
      return 'paperRead'
    case 'mindmap':
    case 'slides':
    default:
      return 'autoResearch'
  }
}

/**
 * 已登录用户点击「以此课题为模板立题」时，将课题 Prompt 预填至首页草稿并返回目标路由（不自动发起请求、零额度消耗）。
 * 只读访客角色（reader）无新建权限，安全回退至 /history。
 */
export function seedDemoToWorkbench(
  item: Pick<DemoCatalogItem, 'category' | 'query'>,
  role?: string,
): string {
  if (role === 'reader') return '/history'
  saveResearchDraft({ query: item.query, params: {}, project_id: '' }, '')
  const tpl = demoPrimaryTemplateKey(item.category)
  return `/?template=${encodeURIComponent(tpl)}`
}

/**
 * 与 public/demo/catalog.json 严格同源的公开脱敏快照首帧常量：
 * 保证 /demo 首帧零闪烁同步渲染，绝不包含虚构统计指标。
 */
export const FALLBACK_DEMO_CATALOG: DemoCatalog = {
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
      elapsedSec: 4512.4,
      totalTokens: 2218900,
      citationCount: 158,
      markdownChars: 28410,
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
  ],
  highlights: [],
}

let catalogPromise: Promise<DemoCatalog> | null = null
const runCache = new Map<string, Promise<DemoRunPayload>>()
const bilingualCache = new Map<string, Promise<DemoBilingualManifest>>()

export function fetchDemoCatalog(signal?: AbortSignal): Promise<DemoCatalog> {
  if (!catalogPromise) {
    catalogPromise = fetch('/demo/catalog.json', { signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json() as Promise<DemoCatalog>
      })
      .catch((err) => {
        catalogPromise = null
        throw err
      })
  }
  return catalogPromise
}

export function fetchDemoRun(slug: string, signal?: AbortSignal): Promise<DemoRunPayload> {
  const safe = slug.replace(/[^a-z0-9-]/gi, '')
  const existing = runCache.get(safe)
  if (existing) return existing
  const promise = fetch(`/demo/${safe}.json`, { signal })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const payload = (await res.json()) as DemoRunPayload
      return {
        ...payload,
        bibliography: payload.document?.bibliography ?? payload.bibliography ?? null,
      }
    })
    .catch((err) => {
      runCache.delete(safe)
      throw err
    })
  runCache.set(safe, promise)
  return promise
}

export function fetchDemoBilingual(
  slug: string,
  signal?: AbortSignal,
): Promise<DemoBilingualManifest> {
  const safe = slug.replace(/[^a-z0-9-]/gi, '')
  const url = DEMO_BILINGUAL_URL_BY_SLUG[safe]
  if (!url) {
    return Promise.reject(new Error('当前示范课题暂未附带原版 PDF 双语沙盒'))
  }
  const existing = bilingualCache.get(safe)
  if (existing) return existing
  const promise = fetch(url, { signal })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json() as Promise<DemoBilingualManifest>
    })
    .catch((err) => {
      bilingualCache.delete(safe)
      throw err
    })
  bilingualCache.set(safe, promise)
  return promise
}

export function resetDemoShowcaseCache() {
  catalogPromise = null
  runCache.clear()
  bilingualCache.clear()
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const REF_HEADING_RE = /^#{1,3}\s*(?:参考来源|参考文献|References)\s*$/i
const ANCHORED_REF_LINE_RE = /^<a\s+id=["']ref-(\d+)["']\s*><\/a>\s*\[(\d+)\]\s+/
const PLAIN_REF_LINE_RE = /^\[(\d+)\](\s+.*)$/

/**
 * 将含有 Web 界面内部锚点（`#cite-o-...` / `#cite-1-2`）的 Markdown 清洗为可独立离线阅读的标准 Markdown：
 * - 为末尾参考来源/参考文献区的 `[n] ...` 条目补齐 `<a id="ref-n"></a>` 锚点（幂等不重复插入）；
 * - 将正文中的 `[[label]](#cite-...)` 改写为指向已打印参考条目的 `[[label]](#ref-d)`，若未匹配则退化为纯文本 `[label]`。
 */
export function toStandaloneDemoMarkdown(markdown: string): string {
  if (!markdown) return ''
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n'
  const lines = markdown.split(/\r?\n/)

  let inFence = false
  let refHeadingIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim()
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (!inFence && REF_HEADING_RE.test(trimmed)) {
      refHeadingIdx = i
    }
  }

  const refNumbers = new Set<string>()
  const nextLines = [...lines]
  if (refHeadingIdx >= 0) {
    for (let i = refHeadingIdx + 1; i < nextLines.length; i += 1) {
      const line = nextLines[i]
      const anchored = ANCHORED_REF_LINE_RE.exec(line)
      if (anchored) {
        refNumbers.add(anchored[2])
        continue
      }
      const plain = PLAIN_REF_LINE_RE.exec(line)
      if (plain) {
        const num = plain[1]
        refNumbers.add(num)
        nextLines[i] = `<a id="ref-${num}"></a>[${num}]${plain[2]}`
      }
    }
  }

  const rewriteCiteLinks = (segment: string): string =>
    segment
      .replace(/\[\[([^[\]\r\n]+)\]\]\(#cite-[^)\s]+\)/g, (_full, rawLabel: string) => {
        const firstDoc = /(\d+)/.exec(rawLabel)?.[1]
        if (firstDoc && refNumbers.has(firstDoc)) {
          return `[[${rawLabel}]](#ref-${firstDoc})`
        }
        return `[${rawLabel}]`
      })
      .replace(/\[([^[\]\r\n]+)\]\(#cite-[^)\s]+\)/g, (_full, rawLabel: string) => {
        const firstDoc = /(\d+)/.exec(rawLabel)?.[1]
        if (firstDoc && refNumbers.has(firstDoc)) {
          return `[[${rawLabel}]](#ref-${firstDoc})`
        }
        return `[${rawLabel}]`
      })

  if (refHeadingIdx < 0) {
    return rewriteCiteLinks(nextLines.join(eol))
  }

  const bodyPart = rewriteCiteLinks(nextLines.slice(0, refHeadingIdx).join(eol))
  const refPart = rewriteCiteLinks(nextLines.slice(refHeadingIdx).join(eol))
  return `${bodyPart}${eol}${refPart}`
}

export function downloadMarkdownBlob(filename: string, markdown: string) {
  const standalone = toStandaloneDemoMarkdown(markdown)
  const blob = new Blob([standalone], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename.endsWith('.md') ? filename : `${filename}.md`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
