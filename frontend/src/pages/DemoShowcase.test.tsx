import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DemoOutletContext } from '../components/DemoMasthead'
import type { PdfPageLocation } from '../components/PdfViewer'
import {
  downloadMarkdownBlob,
  resetDemoShowcaseCache,
  toStandaloneDemoMarkdown,
  type DemoBilingualManifest,
  type DemoCatalog,
  type DemoCatalogItem,
  type DemoRunPayload,
} from '../lib/demoShowcase'
import { clearAll as clearTranslationCache, hasTranslation, translationKey } from '../lib/readerTranslationCache'
import DemoDetailPage from './DemoDetailPage'
import DemoGalleryPage from './DemoGalleryPage'
import DemoReaderPage from './DemoReaderPage'

vi.mock('../components/PdfViewer', () => ({
  default: function MockPdfViewer({
    staticPdfUrl,
    staticSourceSha256,
    goToPage,
    onPageLocation,
  }: {
    staticPdfUrl?: string
    staticSourceSha256?: string
    goToPage?: { page: number; token: number } | null
    onPageLocation?: (loc: PdfPageLocation | null) => void
  }) {
    const sha =
      staticSourceSha256 ?? '83d3ae4bc5e6ae4a6a875491beb2d698636bc7564cdb0b205a27783e3f1b600e'
    useEffect(() => {
      onPageLocation?.({ page: 1, total: 4, sourceSha256: sha })
    }, [onPageLocation, sha])
    useEffect(() => {
      if (goToPage) {
        onPageLocation?.({ page: goToPage.page, total: 4, sourceSha256: sha })
      }
    }, [goToPage, onPageLocation, sha])
    return (
      <div data-testid="mock-static-pdf-viewer" data-pdf-url={staticPdfUrl ?? ''}>
        共 4 页
      </div>
    )
  },
}))

function makeCatalogItem(
  overrides: Partial<DemoCatalogItem> &
    Pick<DemoCatalogItem, 'slug' | 'title' | 'shortTitle' | 'category' | 'categoryLabel'>,
): DemoCatalogItem {
  return {
    tagline: `${overrides.shortTitle} 实证摘要`,
    tags: [overrides.categoryLabel],
    paperUrl: null,
    status: 'done',
    statusNote: '已通过原文逐字核验与交付门禁。',
    query: overrides.title,
    createdDate: '2026-11-22',
    elapsedSec: 1200,
    totalTokens: 1500000,
    citationCount: 24,
    markdownChars: 12000,
    stats: {
      total: 100,
      verified: 100,
      semanticSupported: 88,
      corroborated: 2,
      conflicted: 0,
      singleSource: 86,
      uniqueSources: 32,
    },
    hasBibliography: true,
    hasStructuredDocument: true,
    hasReviewItems: false,
    mindmapCount: 0,
    deliverables: [
      {
        format: 'PDF',
        label: '正式排版 PDF',
        url: `/assets/demo/v1/${overrides.slug}-v1.pdf`,
        bytes: 524288,
        filename: `${overrides.shortTitle}.pdf`,
      },
    ],
    stepLabels: ['attachment_reader', 'planner', 'researcher', 'survey_writer'],
    ...overrides,
  }
}

const MOCK_CATALOG: DemoCatalog = {
  version: '2026-12-16-v1',
  notice:
    '以下全部为 Science Research 真实运行产出的公开学术课题脱敏只读快照，不消耗模型额度。',
  items: [
    makeCatalogItem({
      slug: 'cassi-review',
      title: '面向编码孔径快照光谱成像的深度学习重建方法综述',
      shortTitle: 'CASSI 深度学习重建综述',
      category: 'lit_review',
      categoryLabel: '文献综述',
      stats: {
        total: 252,
        verified: 252,
        semanticSupported: 205,
        corroborated: 2,
        conflicted: 0,
        singleSource: 203,
        uniqueSources: 101,
      },
    }),
    makeCatalogItem({
      slug: 'cassi-slides',
      title: '快照光谱成像深度展开重建：10 分钟组会汇报与分歧核验',
      shortTitle: '深度展开组会汇报 PPT',
      category: 'slides',
      categoryLabel: '组会汇报 · 待复核',
      status: 'needs_review',
      statusNote:
        '真实系统诚实标为「待复核」：检出 8 处跨源分歧/争议并全部并置保留，附带可下载 PPTX 原稿与 Markdown 讲稿。',
      query: '快照光谱成像中的深度展开重建方法，课题组组会汇报，约 10 分钟',
      citationCount: 158,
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
      stats: {
        total: 389,
        verified: 389,
        semanticSupported: 341,
        corroborated: 6,
        conflicted: 8,
        singleSource: 327,
        uniqueSources: 165,
      },
    }),
    makeCatalogItem({
      slug: 'csi-mindmap',
      title: '计算光谱成像中的编码设计与重建算法全景导图',
      shortTitle: '计算光谱成像知识导图',
      category: 'mindmap',
      categoryLabel: '知识导图',
      mindmapCount: 4,
      deliverables: [],
      stepLabels: ['attachment_reader', 'planner', 'researcher', 'mindmap_writer'],
      stats: {
        total: 310,
        verified: 310,
        semanticSupported: 282,
        corroborated: 0,
        conflicted: 0,
        singleSource: 282,
        uniqueSources: 141,
      },
    }),
    makeCatalogItem({
      slug: 'dauhst-review',
      title: 'DAUHST（arXiv:2205.10102）退化建模与实验设计充分性评审',
      shortTitle: 'DAUHST 退化建模同行评审',
      category: 'peer_review',
      categoryLabel: '同行评审',
      paperUrl: 'https://arxiv.org/abs/2205.10102',
      stepLabels: ['attachment_reader', 'paper_intake', 'review_evidence_coverage', 'peer_reviewer'],
      stats: {
        total: 103,
        verified: 103,
        semanticSupported: 86,
        corroborated: 0,
        conflicted: 0,
        singleSource: 86,
        uniqueSources: 10,
      },
    }),
    makeCatalogItem({
      slug: 'dauhst-reading',
      title: 'DAUHST（arXiv:2205.10102）误差建模与半洗牌架构精读',
      shortTitle: 'DAUHST 论文深度精读',
      category: 'paper_read',
      categoryLabel: '论文精读',
      paperUrl: 'https://arxiv.org/abs/2205.10102',
      stepLabels: ['paper_reader'],
      stats: {
        total: 58,
        verified: 58,
        semanticSupported: 48,
        corroborated: 0,
        conflicted: 0,
        singleSource: 48,
        uniqueSources: 10,
      },
    }),
  ],
  highlights: [],
}

const REVIEW_SOURCE_BODY = [
  '## 1. 引言与光学构型',
  '',
  '快照光谱成像概述引文（无句级 occurrence 绑定）[1]。',
  '',
  'CASSI 利用编码孔径与一个或多个色散元件对场景入射光场进行调制 [2]。',
  '',
  '## 2. 定量基准对比表',
  '',
  '| 方法 | PSNR (dB) |',
  '| --- | --- |',
  '| DAUHST-9stg | 38.36 |',
].join('\n')

const REVIEW_BOUND_BODY = [
  '## 1. 引言与光学构型',
  '',
  '快照光谱成像概述引文（无句级 occurrence 绑定）[1]。',
  '',
  'CASSI 利用编码孔径与一个或多个色散元件对场景入射光场进行调制 [[2]](#cite-o-000000000000000000000002)。',
  '',
  '## 2. 定量基准对比表',
  '',
  '| 方法 | PSNR (dB) |',
  '| --- | --- |',
  '| DAUHST-9stg | 38.36 |',
].join('\n')

const MOCK_CASSI_REVIEW_RUN: DemoRunPayload = {
  meta: MOCK_CATALOG.items[0],
  interpretation: '系统梳理编码孔径快照光谱成像的三代深度学习重建范式。',
  subQuestions: ['单色散与双色散 CASSI 光学构型有何边界？'],
  markdown: `${REVIEW_SOURCE_BODY}\n\n## 参考来源\n[1] https://example.org/intro\n[2] https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44`,
  citations: [
    'https://example.org/intro',
    'https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
  ],
  findings: [
    {
      support_id: 'sup-cassi-2',
      statement: 'CASSI 利用编码孔径与一个或多个色散元件对场景入射光场进行调制。',
      source_url: 'https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
      evidence_quote:
        'The CASSI utilizes a coded aperture and one or more dispersive elements to modulate the optical field from a scene.',
      confidence: 0.96,
      verification: {
        status: 'verified',
        method: 'normalized_quote',
        source_content_hash:
          'bf35ebbd1be38e130ca8ab99c0ac011f855a2eec16d5322a96df3ef1608cc2e7',
        source_title: 'Single disperser design for coded aperture snapshot spectral imaging',
        source_reference:
          'A. Wagadarikar et al. Single disperser design for coded aperture snapshot spectral imaging. Applied Optics, 2008.',
        reason: 'quote_found_in_source',
        semantic_status: 'supported',
        semantic_confidence: 0.98,
        semantic_reason: '原文明确描述 CASSI 通过编码孔径与色散元件调制场景光场。',
        claim_id: 'c111111111111111',
        consistency_status: 'clear',
        contradicts_claim_ids: [],
        contradiction_reason: '',
        corroboration_status: 'corroborated',
        independent_source_count: 2,
        corroborates_claim_ids: ['c222222222222222'],
        corroboration_reason: '两篇独立高引文献交叉印证同一光学调制机理。',
      },
    },
  ],
  bibliography: {
    source_body: REVIEW_SOURCE_BODY,
    body: REVIEW_BOUND_BODY,
    binding_status: 'bound',
    cited_documents: [1, 2],
    documents: [
      {
        index: 1,
        identity: 'url:https://example.org/intro',
        title: 'Overview of Snapshot Spectral Imaging',
        reference: 'Overview of Snapshot Spectral Imaging, 2020.',
        url: 'https://example.org/intro',
        locations: [1],
      },
      {
        index: 2,
        identity: 'url:https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
        title: 'Single disperser design for coded aperture snapshot spectral imaging',
        reference:
          'A. Wagadarikar et al. Single disperser design for coded aperture snapshot spectral imaging. Applied Optics, 2008.',
        url: 'https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
        locations: [2],
      },
    ],
    locations: [
      {
        index: 1,
        document: 1,
        url: 'https://example.org/intro',
        label: 'Section 1',
        content_hashes: [],
      },
      {
        index: 2,
        document: 2,
        url: 'https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
        label: 'Section 2',
        content_hashes: [
          'bf35ebbd1be38e130ca8ab99c0ac011f855a2eec16d5322a96df3ef1608cc2e7',
        ],
      },
    ],
    occurrences: [
      {
        id: '000000000000000000000002',
        run: 1,
        document: 2,
        locations: [2],
        unit_id: 'unit-cassi-2',
        scope: 'reviewed_unit',
        evidence_ids: ['sup-cassi-2'],
      },
    ],
  },
  document: null,
  execution: {
    id: 'demo-wf-cassi-review',
    workflow_name: 'lit_review',
    status: 'succeeded',
    input: {},
    output: {},
    steps: [
      {
        id: 'step-1',
        node_id: 'n1',
        label: 'attachment_reader',
        kind: 'agent',
        agent: 'attachment_reader',
        status: 'succeeded',
        attempt: 1,
        error: null,
        started_at: null,
        finished_at: null,
      },
      {
        id: 'step-2',
        node_id: 'n2',
        label: 'survey_writer',
        kind: 'agent',
        agent: 'survey_writer',
        status: 'succeeded',
        attempt: 1,
        error: null,
        started_at: null,
        finished_at: null,
      },
    ],
    started_at: null,
    finished_at: null,
  },
  events: [
    {
      stage: 'ORCHESTRATOR',
      type: 'start',
      message: '开始综述研究',
      elapsed: 0,
      tokens: 0,
    },
  ],
  mindmapImages: [],
  reviewItems: [],
}

const SLIDES_SOURCE_BODY = [
  '## 1. 背景与数据分歧',
  '',
  '用于仿真的 bird 高光谱数据包含 24 个光谱波段，每幅尺寸为 1021 × 703 像素 [1]。',
  '',
  '## 2. 深度展开网络结论',
  '',
  '深度展开网络兼具物理模型可解释性与学习先验重建性能。',
].join('\n')

const SLIDES_BOUND_BODY = [
  '## 1. 背景与数据分歧',
  '',
  '用于仿真的 bird 高光谱数据包含 24 个光谱波段，每幅尺寸为 1021 × 703 像素 [[1]](#cite-o-000000000000000000000001)。',
  '',
  '## 2. 深度展开网络结论',
  '',
  '深度展开网络兼具物理模型可解释性与学习先验重建性能。',
].join('\n')

const MOCK_CASSI_SLIDES_RUN: DemoRunPayload = {
  meta: MOCK_CATALOG.items[1],
  interpretation: '围绕快照光谱成像中的深度展开重建方法拆解为三个互补证据子问题。',
  subQuestions: [
    '快照光谱成像的前向观测过程与病态逆问题设定是什么？',
    '深度展开重建方法如何将优化迭代步展开为多阶段网络？',
  ],
  markdown: `${SLIDES_SOURCE_BODY}\n\n## 参考来源\n[1] https://doi.org/10.1109/tpami.2018.2873587`,
  citations: ['https://doi.org/10.1109/tpami.2018.2873587'],
  findings: [
    {
      support_id: 'sup-bird-1',
      statement: '用于仿真的 bird 高光谱数据包含 24 个光谱波段，每幅尺寸为 1021 × 703 像素。',
      source_url: 'https://doi.org/10.1109/tpami.2018.2873587',
      evidence_quote:
        'Bird simulated hyperspectral data. The bird hyperspectral images consists of 24 spectral bands with each of size 1021 x 703 pixels.',
      confidence: 0.9,
      verification: {
        status: 'verified',
        method: 'normalized_quote',
        source_content_hash:
          'b6ebf5600ca8ab99c0ac011f855a2eec16d5322a96df3ef1608cc2e741216b9b',
        source_title: 'Rank Minimization for Snapshot Compressive Imaging',
        source_reference:
          'Yang Liu, Xin Yuan, Jinli Suo. Rank Minimization for Snapshot Compressive Imaging. IEEE TPAMI, 2018.',
        reason: 'quote_found_in_source',
        semantic_status: 'supported',
        semantic_confidence: 0.97,
        semantic_reason: '原文明确说明 bird 仿真数据为 24 个波段、尺寸 1021×703。',
        claim_id: 'f3ab8d39a59fb62b',
        consistency_status: 'conflicted',
        contradicts_claim_ids: ['75c3df7e933e4400'],
        contradiction_reason: '不同文献对 bird 数据属于仿真数据还是真实采集数据存在分歧。',
        corroboration_status: 'disputed',
        independent_source_count: 1,
        corroborates_claim_ids: [],
        corroboration_reason: '不同文献对 bird 数据属于仿真数据还是真实采集数据存在分歧。',
      },
    },
  ],
  bibliography: {
    source_body: SLIDES_SOURCE_BODY,
    body: SLIDES_BOUND_BODY,
    binding_status: 'bound',
    cited_documents: [1],
    documents: [
      {
        index: 1,
        identity: 'doi:10.1109/tpami.2018.2873587',
        title: 'Rank Minimization for Snapshot Compressive Imaging',
        reference:
          'Yang Liu, Xin Yuan, Jinli Suo. Rank Minimization for Snapshot Compressive Imaging. IEEE TPAMI, 2018.',
        url: 'https://doi.org/10.1109/tpami.2018.2873587',
        locations: [1],
      },
    ],
    locations: [
      {
        index: 1,
        document: 1,
        url: 'https://doi.org/10.1109/tpami.2018.2873587',
        label: 'Section IV',
        content_hashes: [
          'b6ebf5600ca8ab99c0ac011f855a2eec16d5322a96df3ef1608cc2e741216b9b',
        ],
      },
    ],
    occurrences: [
      {
        id: '000000000000000000000001',
        run: 1,
        document: 1,
        locations: [1],
        unit_id: 'unit-1',
        scope: 'reviewed_unit',
        evidence_ids: ['sup-bird-1'],
      },
    ],
  },
  document: null,
  execution: {
    id: 'demo-wf-cassi-slides',
    workflow_name: 'slides',
    status: 'succeeded',
    input: {},
    output: {},
    steps: [
      {
        id: 'step-1',
        node_id: 'n1',
        label: 'attachment_reader',
        kind: 'agent',
        agent: 'attachment_reader',
        status: 'succeeded',
        attempt: 1,
        error: null,
        started_at: null,
        finished_at: null,
      },
      {
        id: 'step-2',
        node_id: 'n2',
        label: 'planner',
        kind: 'agent',
        agent: 'planner',
        status: 'succeeded',
        attempt: 1,
        error: null,
        started_at: null,
        finished_at: null,
      },
      {
        id: 'step-3',
        node_id: 'n3',
        label: 'researcher',
        kind: 'agent',
        agent: 'researcher',
        status: 'succeeded',
        attempt: 1,
        error: null,
        started_at: null,
        finished_at: null,
      },
      {
        id: 'step-4',
        node_id: 'n4',
        label: 'slide_writer',
        kind: 'agent',
        agent: 'slide_writer',
        status: 'succeeded',
        attempt: 1,
        error: null,
        started_at: null,
        finished_at: null,
      },
    ],
    started_at: null,
    finished_at: null,
  },
  events: [
    {
      stage: 'ORCHESTRATOR',
      type: 'start',
      message: '开始深度研究：快照光谱成像中的深度展开重建方法',
      elapsed: 0,
      tokens: 0,
    },
    {
      stage: 'PLANNER',
      type: 'info',
      message: '已拆解 2 个互补子问题',
      elapsed: 12.4,
      tokens: 3420,
    },
  ],
  mindmapImages: [],
  reviewItems: [],
}

function renderDemoRoutes(
  initialEntry: string,
  outletContext: DemoOutletContext = { isGuest: true },
) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route element={<Outlet context={outletContext} />}>
          <Route path="/" element={<div data-testid="workbench-home">研究工作台首页</div>} />
          <Route path="/history" element={<div data-testid="workbench-history">历史归档</div>} />
          <Route path="/demo" element={<DemoGalleryPage />} />
          <Route path="/demo/:slug/read" element={<DemoReaderPage />} />
          <Route path="/demo/:slug" element={<DemoDetailPage />} />
          <Route path="/welcome" element={<div>访客欢迎扉页</div>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

function readSavedResearchDraft(): string | null {
  const key = Object.keys(localStorage).find((k) => k.startsWith('dr_research_draft'))
  return key ? localStorage.getItem(key) : null
}

describe('DemoShowcase (/demo 3-Stage Flagship & /demo/:slug Guided Workbench)', () => {
  beforeEach(() => {
    resetDemoShowcaseCache()
    clearTranslationCache()
    localStorage.clear()
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
    Element.prototype.scrollIntoView = vi.fn()
    window.scrollTo = vi.fn()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('renders the 3-stage Flagship /demo Showcase with ScrollSpy, Stage 01 Loupe, Stage 02 DAG Inspector, Stage 03 5-Case Preview, and Guest Login CTA', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/demo/catalog.json')) {
        return jsonResponse(MOCK_CATALOG)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    const openLogin = vi.fn()
    const { container } = renderDemoRoutes('/demo', { isGuest: true, openLogin })

    // Unified single masthead + ScrollSpy sections
    expect(container.querySelectorAll('.demo-masthead')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /01 · 逐字与分歧对勘/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /02 · 编排沙盘/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /03 · 五态真迹画廊/ })).toBeInTheDocument()

    // Stage 01: Verbatim & Conflict Loupe + LLM Risk Contrast toggle
    const stage1 = container.querySelector<HTMLElement>('#demo-stage-loupe')
    expect(stage1).not.toBeNull()
    expect(within(stage1!).getByText(/Single disperser design/i)).toBeInTheDocument()

    const conflictChip = within(stage1!).getAllByRole('button', { name: /\[4\]/ })[0]
    fireEvent.click(conflictChip)
    expect(stage1!.querySelector('.demo-conflict-split')).not.toBeNull()
    expect(stage1!.textContent).toMatch(/bird/i)

    fireEvent.click(
      within(stage1!).getByRole('button', { name: /普通大模型无锚生成（风险对照）/ }),
    )
    expect(stage1!.querySelector('.demo-llm-risk-card')).not.toBeNull()

    // Stage 02: Clicking DAG nodes updates live node inspector drawer & shows 3-Tier Intent Cascade + Red-Team Proof Ledger
    const stage2 = container.querySelector<HTMLElement>('#demo-stage-dag')
    expect(stage2).not.toBeNull()
    const dagNodes = stage2!.querySelectorAll<HTMLButtonElement>('.demo-dag-node')
    expect(dagNodes.length).toBeGreaterThanOrEqual(5)

    fireEvent.click(dagNodes[0])
    const inspectorAfterFirst = stage2!.querySelector('.demo-dag-inspector')?.textContent ?? ''
    expect(inspectorAfterFirst).toContain('90/110 (81.8%)')
    expect(inspectorAfterFirst).toContain('376 维 IDF')
    expect(inspectorAfterFirst).toContain('44 例越狱攻防成对评测 0 漏放')
    expect(inspectorAfterFirst).toContain('TaskContract')

    const proofLedger = within(stage2!).getByRole('region', {
      name: '工程防线与离线红队实证账本',
    })
    expect(proofLedger.textContent).toContain('20/20 · 13/13')
    expect(proofLedger.textContent).toContain('10/10 · 6/6')
    expect(proofLedger.textContent).toContain('StepRun.id 绑定')

    fireEvent.click(dagNodes[2])
    const inspectorAfterThird = stage2!.querySelector('.demo-dag-inspector')?.textContent ?? ''
    expect(inspectorAfterFirst.length).toBeGreaterThan(10)
    expect(inspectorAfterThird).not.toBe(inspectorAfterFirst)

    // Stage 03: 5-Case Studio Preview (PDF multi-page flipper, PPTX 16:9 slides, Mindmap viewer) & Chinese step labels
    const stage3 = container.querySelector<HTMLElement>('#demo-stage-studio')
    expect(stage3).not.toBeNull()
    expect(within(stage3!).getAllByText('文献解析').length).toBeGreaterThan(0)
    expect(container.textContent).not.toContain('attachment_reader')
    expect(
      stage3!.querySelector('a[href="/demo/dauhst-reading/read"]'),
    ).not.toBeNull()

    // PDF multi-page flipper on cassi-review
    const page2Btn = within(stage3!).getByRole('button', { name: /第\s*2\s*页/ })
    fireEvent.click(page2Btn)
    expect(stage3!.textContent).toMatch(/KAIST|DAUHST/)

    // Switch to cassi-slides -> 16:9 PPTX slide canvas + thumbnails + real PPTX download
    const slidesCaseBtn = within(stage3!).getAllByRole('button', {
      name: /组会|分歧|深度展开组会汇报/,
    })[0]
    fireEvent.click(slidesCaseBtn)
    expect(stage3!.querySelector('.demo-slide-canvas')).not.toBeNull()
    const slideThumbs = stage3!.querySelectorAll<HTMLElement>('.demo-slide-thumbs > *')
    expect(slideThumbs.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(slideThumbs[1])
    expect(
      stage3!.querySelector('a[href="/assets/demo/v1/cassi-slides-v1.pptx"]'),
    ).not.toBeNull()

    // Switch to csi-mindmap -> branch image/tab switcher
    const mindmapCaseBtn = within(stage3!).getAllByRole('button', {
      name: /知识导图|计算光谱/,
    })[0]
    fireEvent.click(mindmapCaseBtn)
    expect(stage3!.querySelector('.demo-mindmap-viewer')).not.toBeNull()

    // Guest masthead CTA triggers openLogin
    const guestCta = screen.getAllByRole('button', { name: /输入密钥开启课题/ })[0]
    fireEvent.click(guestCta)
    expect(openLogin).toHaveBeenCalledTimes(1)
  })

  it('renders single unified masthead for authenticated users on /demo and seeds dr_research_draft on template handoff', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/demo/catalog.json')) {
        return jsonResponse(MOCK_CATALOG)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    const { container } = renderDemoRoutes('/demo', {
      isGuest: false,
      role: 'admin',
    })

    expect(container.querySelectorAll('.demo-masthead')).toHaveLength(1)
    expect(screen.queryByText(/输入密钥开启课题/)).not.toBeInTheDocument()

    const handoffBtn = screen.getAllByRole('button', {
      name: /以此立题进工作台|以此为模板去工作台立题/,
    })[0]
    fireEvent.click(handoffBtn)

    await waitFor(() => {
      expect(screen.getByTestId('workbench-home')).toBeInTheDocument()
    })
    const draftRaw = readSavedResearchDraft()
    expect(draftRaw).not.toBeNull()
    expect(draftRaw).toContain('面向编码孔径快照光谱成像的深度学习重建方法综述')
  })

  it('auto-focuses the best sentence-bound verified citation on /demo/cassi-review mount (skipping unbound [1] so rail never opens on "未绑定依据")', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/demo/catalog.json')) {
        return jsonResponse(MOCK_CATALOG)
      }
      if (url.endsWith('/demo/cassi-review.json')) {
        return jsonResponse(MOCK_CASSI_REVIEW_RUN)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    renderDemoRoutes('/demo/cassi-review', { isGuest: true })

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: '面向编码孔径快照光谱成像的深度学习重建方法综述',
        }),
      ).toBeInTheDocument()
    })

    const rail = screen.getByLabelText('原文引文对勘栏')
    await waitFor(() => {
      expect(rail.querySelector('#evidence-panel')).not.toBeNull()
    })

    // Must skip unbound [1] and immediately pin bound corroborated [2] verbatim quote!
    expect(rail.textContent).not.toContain('未绑定依据')
    expect(
      within(rail).getByText(/The CASSI utilizes a coded aperture/i),
    ).toBeInTheDocument()

    // Guided hotspot bar triggers table comparison jump and dismisses cleanly
    const hotspotBar = screen.getByRole('region', { name: '开卷体验热区' })
    fireEvent.click(
      within(hotspotBar).getByRole('button', { name: /查看结构化对比章节/ }),
    )
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()

    fireEvent.click(
      within(hotspotBar).getByRole('button', { name: '关闭开卷体验导览' }),
    )
    expect(screen.queryByRole('region', { name: '开卷体验热区' })).not.toBeInTheDocument()
  })

  it('auto-focuses conflict evidence on /demo/cassi-slides, drives guided hotspots, localizes step labels, and supports authenticated template handoff', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/demo/catalog.json')) {
        return jsonResponse(MOCK_CATALOG)
      }
      if (url.endsWith('/demo/cassi-slides.json')) {
        return jsonResponse(MOCK_CASSI_SLIDES_RUN)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    const { container } = renderDemoRoutes('/demo/cassi-slides', {
      isGuest: false,
      role: 'researcher',
    })

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: '快照光谱成像深度展开重建：10 分钟组会汇报与分歧核验',
        }),
      ).toBeInTheDocument()
    })

    expect(
      screen.getByText('待复核 · 检出 8 处跨文献分歧并如实保留'),
    ).toBeInTheDocument()

    // First-paint auto-focus selects bound conflict citation automatically
    const rail = screen.getByLabelText('原文引文对勘栏')
    await waitFor(() => {
      expect(rail.querySelector('#evidence-panel')).not.toBeNull()
    })
    expect(rail.textContent).not.toContain('未绑定依据')
    expect(
      within(rail).getByText(/Bird simulated hyperspectral data/i),
    ).toBeInTheDocument()

    // Hotspot ② jumps to conflict citation; Hotspot ③ switches to deliverables tab
    const hotspotBar = screen.getByRole('region', { name: '开卷体验热区' })
    fireEvent.click(
      within(hotspotBar).getByRole('button', { name: /跳至跨文献分歧告警/ }),
    )
    fireEvent.click(
      within(hotspotBar).getByRole('button', { name: /检视同源离线交付物/ }),
    )
    expect(screen.getByText('四维证据核验分解')).toBeInTheDocument()
    expect(screen.getByText('389 / 389')).toBeInTheDocument()
    expect(screen.getByText('组会汇报 PPTX')).toBeInTheDocument()

    // Switch to pipeline tab -> step labels are localized in Chinese (zero raw snake_case)
    fireEvent.click(
      screen.getByRole('tab', { name: /多智能体编排与事件流/ }),
    )
    expect(screen.getByText('模拟回放执行过程')).toBeInTheDocument()
    expect(screen.getAllByText('文献解析').length).toBeGreaterThan(0)
    expect(screen.getAllByText('组会讲稿编排').length).toBeGreaterThan(0)
    expect(container.textContent).not.toContain('attachment_reader')
    expect(container.textContent).not.toContain('slide_writer')

    // Authenticated conversion CTA seeds dr_research_draft and navigates to workbench
    const templateBtn = screen.getAllByRole('button', {
      name: '以此课题为模板立题',
    })[0]
    fireEvent.click(templateBtn)

    await waitFor(() => {
      expect(screen.getByTestId('workbench-home')).toBeInTheDocument()
    })
    expect(readSavedResearchDraft()).toContain('快照光谱成像中的深度展开重建方法')
  })

  it('switches to mindmap tab via guided hotspot bar and opens lightbox when mindmapImages exist', async () => {
    const mindmapRun: DemoRunPayload = {
      ...MOCK_CASSI_REVIEW_RUN,
      meta: MOCK_CATALOG.items[2],
      mindmapImages: [
        {
          label: '全景总览导图',
          url: '/demo/images/csi-mindmap-overview.png',
          bytes: 45942,
        },
      ],
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/demo/catalog.json')) {
        return jsonResponse(MOCK_CATALOG)
      }
      if (url.endsWith('/demo/csi-mindmap.json')) {
        return jsonResponse(mindmapRun)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    renderDemoRoutes('/demo/csi-mindmap', { isGuest: false, role: 'admin' })

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: '计算光谱成像中的编码设计与重建算法全景导图',
        }),
      ).toBeInTheDocument()
    })

    const hotspotBar = screen.getByRole('region', { name: '开卷体验热区' })
    fireEvent.click(
      within(hotspotBar).getByRole('button', { name: /展开全景思维导图/ }),
    )
    expect(screen.getByText('全景总览导图')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '放大检视' }))
    expect(
      screen.getByRole('dialog', { name: '全景总览导图' }),
    ).toBeInTheDocument()
  })

  it('handles unknown demo slug gracefully with fallback navigation back to /demo', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/demo/catalog.json')) {
        return jsonResponse(MOCK_CATALOG)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    renderDemoRoutes('/demo/non-existent-topic', { isGuest: true })

    await waitFor(() => {
      expect(screen.getByText('未找到该公开示范课题')).toBeInTheDocument()
    })
    const backLink = screen.getByRole('link', { name: /返回旗舰展厅/ })
    expect(backLink).toHaveAttribute('href', '/demo')
  })

  it('sanitizes web-only #cite- fragments into standalone #ref- anchors or plain [n] labels via toStandaloneDemoMarkdown', async () => {
    const rawMd = [
      '# DAUHST 精读摘要',
      '',
      'CASSI 调制三维光场 [[1]](#cite-o-0bdd467d2b617618cabab716)，并由双源文献交叉印证 [[1, 2]](#cite-1-2)。',
      '未列入参考表的孤立角标自动退化为纯文本 [[99]](#cite-99)。',
      '',
      '## 参考来源',
      '[1] https://arxiv.org/abs/2205.10102v3?dr_section=0',
      '[2] https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
    ].join('\n')

    const clean = toStandaloneDemoMarkdown(rawMd)
    expect(clean).not.toContain('#cite-')
    expect(clean).toContain('[[1]](#ref-1)')
    expect(clean).toContain('[[1, 2]](#ref-1)')
    expect(clean).toContain('纯文本 [99]。')
    expect(clean).toContain('<a id="ref-1"></a>[1] https://arxiv.org/abs/2205.10102v3?dr_section=0')
    expect(clean).toContain(
      '<a id="ref-2"></a>[2] https://opg.optica.org/ao/abstract.cfm?uri=ao-47-10-B44',
    )
    // Idempotent on second pass
    expect(toStandaloneDemoMarkdown(clean)).toBe(clean)

    // downloadMarkdownBlob writes sanitized standalone markdown into the Blob
    let capturedBlob: Blob | null = null
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = vi.fn((obj: Blob | MediaSource) => {
      capturedBlob = obj as Blob
      return 'blob:demo-standalone-md'
    })
    URL.revokeObjectURL = vi.fn()
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      downloadMarkdownBlob('DAUHST-精读', rawMd)
      expect(capturedBlob).not.toBeNull()
      const blobText = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ''))
        reader.onerror = () => reject(reader.error)
        reader.readAsText(capturedBlob!)
      })
      expect(blobText).toBe(clean)
      expect(blobText).not.toContain('#cite-')
    } finally {
      clickSpy.mockRestore()
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  })

  it('exposes /demo/dauhst-reading/read CTAs on /demo/dauhst-reading, renders DemoReaderPage, and re-seeds cache on dr:credentials-cleared', async () => {
    const sha = '83d3ae4bc5e6ae4a6a875491beb2d698636bc7564cdb0b205a27783e3f1b600e'
    const docId = 'demo-dauhst-2205-10102v3'
    const mockBilingual: DemoBilingualManifest = {
      version: '2026-12-17-v1',
      slug: 'dauhst-reading',
      documentId: docId,
      title: 'DAUHST (NeurIPS 2022 · arXiv:2205.10102v3) 精选 4 页原版矢量对勘节选',
      paperUrl: 'https://arxiv.org/abs/2205.10102',
      pdfUrl: '/demo/dauhst-excerpt.pdf',
      pdfBytes: 744675,
      sourceSha256: sha,
      totalPages: 4,
      originalPages: [1, 3, 4, 6],
      hotspots: [
        {
          id: 'fig1-psnr-flops',
          label: '① p.1 性能-参数总览图 (原 p.1 Fig.1)',
          page: 1,
          originalPage: 1,
          blockIndex: 1,
        },
        {
          id: 'fig2-dauf-hqs',
          label: '② p.2 退化感知展开管线与 HQS 公式 (原 p.3)',
          page: 2,
          originalPage: 3,
          blockIndex: 0,
        },
        {
          id: 'tab1-kaist-benchmark',
          label: '③ p.4 KAIST 10 场景定量三线表 (原 p.6 Tab.1)',
          page: 4,
          originalPage: 6,
          blockIndex: 0,
        },
      ],
      pages: [
        {
          page: 1,
          total_pages: 4,
          source_sha256: sha,
          layout_digest: 'digest-p1',
          cached: true,
          blocks: [
            {
              index: 0,
              kind: 'heading',
              column: 'full',
              box: [0.21, 0.12, 0.78, 0.17],
              text: 'Degradation-Aware Unfolding Half-Shuffle Transformer for Spectral Compressive Imaging',
              translated: '面向光谱压缩成像的退化感知展开半洗牌 Transformer（DAUHST）',
              verbatim: false,
              fidelity_note: null,
            },
            {
              index: 1,
              kind: 'figure',
              column: 'full',
              box: [0.44, 0.59, 0.94, 0.78],
              text: '25 50 100 200 400 700 FLOPS (G)',
              translated: '',
              verbatim: true,
              fidelity_note: null,
            },
          ],
        },
        {
          page: 2,
          total_pages: 4,
          source_sha256: sha,
          layout_digest: 'digest-p2',
          cached: true,
          blocks: [
            {
              index: 0,
              kind: 'figure',
              column: 'full',
              box: [0.17, 0.08, 0.82, 0.25],
              text: 'DAUF architecture',
              translated: '',
              verbatim: true,
              fidelity_note: null,
            },
            {
              index: 1,
              kind: 'heading',
              column: 'left',
              box: [0.17, 0.49, 0.51, 0.51],
              text: '2.2 Degradation-Aware Unfolding Framework',
              translated: '2.2 退化感知展开框架（DAUF）',
              verbatim: false,
              fidelity_note: null,
            },
          ],
        },
        {
          page: 3,
          total_pages: 4,
          source_sha256: sha,
          layout_digest: 'digest-p3',
          cached: true,
          blocks: [
            {
              index: 0,
              kind: 'heading',
              column: 'left',
              box: [0.17, 0.75, 0.39, 0.77],
              text: '2.3 Half-Shuffle Transformer',
              translated: '2.3 半洗牌 Transformer（HST）',
              verbatim: false,
              fidelity_note: null,
            },
          ],
        },
        {
          page: 4,
          total_pages: 4,
          source_sha256: sha,
          layout_digest: 'digest-p4',
          cached: true,
          blocks: [
            {
              index: 0,
              kind: 'table',
              column: 'full',
              box: [0.17, 0.08, 0.83, 0.48],
              text: 'Algorithms Params GFLOPS DAUHST-9stg 38.36 0.967',
              translated: '',
              verbatim: true,
              fidelity_note: null,
            },
            {
              index: 1,
              kind: 'caption',
              column: 'full',
              box: [0.17, 0.48, 0.83, 0.51],
              text: 'Table 1: Comparisons between DAUHST and SOTA methods on 10 simulation scenes (S1~S10).',
              translated: '表 1：DAUHST 与现有最优（SOTA）方法在 10 个仿真场景（S1∼S10）上的定量对比。',
              verbatim: false,
              fidelity_note: null,
            },
          ],
        },
      ],
    }

    const dauhstReadingRun: DemoRunPayload = {
      ...MOCK_CASSI_REVIEW_RUN,
      meta: MOCK_CATALOG.items[4],
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/demo/catalog.json')) return jsonResponse(MOCK_CATALOG)
      if (url.endsWith('/demo/dauhst-reading.json')) return jsonResponse(dauhstReadingRun)
      if (url.endsWith('/demo/dauhst-bilingual.json')) return jsonResponse(mockBilingual)
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    renderDemoRoutes('/demo/dauhst-reading', { isGuest: true })

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: 'DAUHST（arXiv:2205.10102）误差建模与半洗牌架构精读',
        }),
      ).toBeInTheDocument()
    })

    const readerLinks = screen.getAllByRole('link', { name: /开启双语 PDF 原页对勘台/ })
    expect(readerLinks.length).toBeGreaterThanOrEqual(2)
    fireEvent.click(readerLinks[0])

    await waitFor(() => {
      expect(
        screen.getByText('面向光谱压缩成像的退化感知展开半洗牌 Transformer（DAUHST）'),
      ).toBeInTheDocument()
    })
    expect(screen.queryByText(/当前为只读权限/)).not.toBeInTheDocument()
    expect(screen.getByTestId('mock-static-pdf-viewer')).toHaveAttribute(
      'data-pdf-url',
      '/demo/dauhst-excerpt.pdf',
    )

    // Simulate guest boot getConfig() 401 -> clearWorkspaceState() firing dr:credentials-cleared
    act(() => {
      window.dispatchEvent(new Event('dr:credentials-cleared'))
    })
    for (let p = 1; p <= 4; p += 1) {
      expect(hasTranslation(translationKey(null, docId, sha, p))).toBe(true)
    }
    expect(
      screen.getByText('面向光谱压缩成像的退化感知展开半洗牌 Transformer（DAUHST）'),
    ).toBeInTheDocument()

    // Guided hotspot ③ jumps to page 4 and renders Table 1 caption + visual plate
    const readerHotspotBar = screen.getByRole('region', { name: '开卷双语对勘热区' })
    fireEvent.click(
      within(readerHotspotBar).getByRole('button', { name: /③ p\.4 KAIST 10 场景定量三线表/ }),
    )
    await waitFor(() => {
      expect(
        screen.getByText(/表 1：DAUHST 与现有最优（SOTA）方法在 10 个仿真场景/),
      ).toBeInTheDocument()
    })

    cleanup()
    // Visiting an unsupported slug's /read shows a clean friendly handoff card
    renderDemoRoutes('/demo/cassi-review/read', { isGuest: true })
    expect(screen.getByText('该课题暂未附带原版 PDF 双语沙盒')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: /体验 DAUHST 双语 PDF 对勘沙盒/ }),
    ).toHaveAttribute('href', '/demo/dauhst-reading/read')
  })
})
