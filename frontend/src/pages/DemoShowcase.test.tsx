import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DemoOutletContext } from '../components/DemoMasthead'
import {
  resetDemoShowcaseCache,
  type DemoCatalog,
  type DemoCatalogItem,
  type DemoRunPayload,
} from '../lib/demoShowcase'
import DemoDetailPage from './DemoDetailPage'
import DemoGalleryPage from './DemoGalleryPage'

function makeCatalogItem(
  overrides: Partial<DemoCatalogItem> & Pick<DemoCatalogItem, 'slug' | 'title' | 'shortTitle' | 'category' | 'categoryLabel'>,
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
    stepLabels: ['planner', 'researcher', 'survey_writer'],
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
      slug: 'dauhst-review',
      title: 'DAUHST（arXiv:2205.10102）退化建模与实验设计充分性评审',
      shortTitle: 'DAUHST 退化建模同行评审',
      category: 'peer_review',
      categoryLabel: '同行评审',
      paperUrl: 'https://arxiv.org/abs/2205.10102',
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
    makeCatalogItem({
      slug: 'csi-mindmap',
      title: '计算光谱成像中的编码设计与重建算法全景导图',
      shortTitle: '计算光谱成像知识导图',
      category: 'mindmap',
      categoryLabel: '知识导图',
      mindmapCount: 4,
      deliverables: [],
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
  ],
  highlights: [],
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
  meta: MOCK_CATALOG.items[4],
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
          <Route path="/demo" element={<DemoGalleryPage />} />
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

describe('DemoShowcase (/demo & /demo/:slug)', () => {
  beforeEach(() => {
    resetDemoShowcaseCache()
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

  it('renders all 5 catalog items on DemoGalleryPage, filters by category, exposes downloads, and triggers openLogin CTA', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/demo/catalog.json')) {
        return jsonResponse(MOCK_CATALOG)
      }
      return jsonResponse({ detail: 'Not found' }, 404)
    })

    const openLogin = vi.fn()
    renderDemoRoutes('/demo', { isGuest: true, openLogin })

    await waitFor(() => {
      expect(
        screen.getByText('面向编码孔径快照光谱成像的深度学习重建方法综述'),
      ).toBeInTheDocument()
    })
    expect(fetchMock).toHaveBeenCalled()

    // Renders all 5 catalog items & aggregate summary
    for (const item of MOCK_CATALOG.items) {
      expect(screen.getByText(item.title)).toBeInTheDocument()
    }
    expect(screen.getByText('1,112 条原文匹配')).toBeInTheDocument()
    expect(screen.getByText('8 处跨文献分歧诚实保留')).toBeInTheDocument()

    // Exposes direct downloadable sample links
    const pptxDownload = document.querySelector(
      'a[href="/assets/demo/v1/cassi-slides-v1.pptx"][download]',
    )
    expect(pptxDownload).not.toBeNull()

    // Filters by 同行评审 -> shows DAUHST peer review, hides lit review
    const filterGroup = screen.getByRole('group', { name: '按科研交付形态筛选' })
    fireEvent.click(within(filterGroup).getByRole('button', { name: '同行评审' }))

    expect(
      screen.getByText('DAUHST（arXiv:2205.10102）退化建模与实验设计充分性评审'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('面向编码孔径快照光谱成像的深度学习重建方法综述'),
    ).not.toBeInTheDocument()

    // Triggers openLogin CTA
    fireEvent.click(
      screen.getByRole('button', { name: /输入访问密钥开启你的课题/ }),
    )
    expect(openLogin).toHaveBeenCalledTimes(1)
  })

  it('loads DemoDetailPage, opens EvidencePanel in .demo-rail on [n] click, and switches pipeline & deliverables tabs', async () => {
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

    renderDemoRoutes('/demo/cassi-slides', { isGuest: true })

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: '快照光谱成像深度展开重建：10 分钟组会汇报与分歧核验',
        }),
      ).toBeInTheDocument()
    })

    // Honest needs_review badge and statusNote are displayed
    expect(
      screen.getByText('待复核 · 检出 8 处跨文献分歧并如实保留'),
    ).toBeInTheDocument()

    // Before clicking a citation, .demo-rail shows the guide card
    const rail = screen.getByLabelText('原文引文对勘栏')
    expect(within(rail).getByText('逐字溯源，拒绝幻觉。')).toBeInTheDocument()

    // Click inline [1] citation inside .demo-manuscript -> portals EvidencePanel into .demo-rail
    const manuscript = screen.getByLabelText('研究报告正文')
    const citeBtn = within(manuscript).getByRole('button', {
      name: /查看引用 1 的证据/,
    })
    fireEvent.click(citeBtn)

    await waitFor(() => {
      expect(rail.querySelector('#evidence-panel')).not.toBeNull()
    })
    expect(
      within(rail).getByText(/Bird simulated hyperspectral data/i),
    ).toBeInTheDocument()

    // Switch to 多智能体编排与事件流 tab
    fireEvent.click(
      screen.getByRole('tab', { name: /多智能体编排与事件流/ }),
    )
    expect(screen.getByText('模拟回放执行过程')).toBeInTheDocument()
    expect(screen.getAllByText('slide_writer').length).toBeGreaterThan(0)
    expect(
      screen.getByText('快照光谱成像的前向观测过程与病态逆问题设定是什么？'),
    ).toBeInTheDocument()

    // Switch to 同源交付物与子问题 tab
    fireEvent.click(
      screen.getByRole('tab', { name: /同源交付物与子问题/ }),
    )
    expect(screen.getByText('四维证据核验分解')).toBeInTheDocument()
    expect(screen.getByText('389 / 389')).toBeInTheDocument()
    expect(screen.getByText('组会汇报 PPTX')).toBeInTheDocument()
  })

  it('renders mindmap tab & lightbox when mindmapImages exist and supports embedded masthead mode', async () => {
    const mindmapRun: DemoRunPayload = {
      ...MOCK_CASSI_SLIDES_RUN,
      meta: MOCK_CATALOG.items[3],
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

    renderDemoRoutes('/demo/csi-mindmap', { isGuest: false })

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: '计算光谱成像中的编码设计与重建算法全景导图',
        }),
      ).toBeInTheDocument()
    })

    // Embedded masthead badge for authenticated users
    expect(
      screen.getByText('公开只读示范 · 真实系统脱敏快照'),
    ).toBeInTheDocument()

    // Report tab shows mindmap banner button; clicking switches to mindmap gallery
    fireEvent.click(
      screen.getByRole('button', { name: /查看全景思维导图/ }),
    )
    expect(screen.getByText('全景总览导图')).toBeInTheDocument()

    // Clicking zoom opens modal dialog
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
    const backLink = screen.getByRole('link', { name: /返回全部示范课题/ })
    expect(backLink).toHaveAttribute('href', '/demo')
  })
})
