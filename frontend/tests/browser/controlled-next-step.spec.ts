import { test as base, expect, type Page } from '@playwright/test'
import { assertNoPageOverflow } from './fixtures'

/**
 * 任务页「下一步」：待复核任务的问题分组、唯一的修订入口，以及从问题跳到正文段落。
 * 接口全部由本文件应答；未列出的接口返回 404，页面应照常呈现。
 */
const version = 'a'.repeat(64)
const paragraph =
  '深度展开网络在 CAVE 数据集上取得了更高的峰值信噪比，并且在 KAIST 数据集上保持了相近的重建质量。'
const issues = [
  '引用编号越界：正文引用了 [9]，本次材料只有 3 条来源',
  `第 12 行：所选摘录缺少对应句中的数值或专名（${paragraph.slice(0, 40)}）`,
  '缺少章节：局限与展望',
  '证据覆盖不足：缺少关于重建耗时的方法正文',
  `PDF 生成失败：${'long-render-diagnostic-'.repeat(8)}`,
]
const markdown = [
  '## 摘要',
  '快照式高光谱成像把三维数据立方体压缩到二维探测器上，再由算法重建。',
  '## 方法比较',
  ...Array.from({ length: 14 }, (_, i) => `第 ${i + 1} 段铺垫文字，用来把目标段落推到首屏之外。`),
  `${paragraph} [1]`,
  '## 结论',
  '现有证据支持深度展开方法在公开数据集上的优势。',
].join('\n\n')

const workflow = {
  version: 1,
  current_phase: 'evidence',
  current_label: '证据准备',
  next_action: 'retrieve',
  phases: [],
  issue_counts: { security: 1, rewrite: 2, retrieve: 1, render: 1 },
  issue_total: 5,
  issue_groups: {
    security: [issues[0]],
    rewrite: [issues[1], issues[2]],
    retrieve: [issues[3]],
    render: [issues[4]],
  },
}
const detail = {
  id: 'review-run',
  query: '快照式高光谱成像的深度展开方法有哪些适用条件？',
  status: 'needs_review',
  created_at: null,
  total_tokens: 0,
  elapsed: 0,
  tags: [],
  interpretation: '',
  sub_questions: [],
  results: [],
  report: { query: 'q', markdown, citations: ['https://example.invalid/a'] },
  orchestration: null,
  sources: [],
  events: [],
  manifest: null,
  metrics: null,
  intent: null,
  workflow,
  completion: { status: 'needs_review', issues, flagged: [{ gate: 'structure', issue: '摘要偏短' }], workflow },
}
const offer = { available: true, reason: '', source_version: version }
const registry = {
  version: 1,
  run_id: 'review-run',
  template: 'research',
  title: '课题调研',
  status: 'fail',
  generated_at: '',
  primary: null,
  items: [],
  gates: [],
  content_version: version,
  can_retry: true,
  content_revision: offer,
  research_continuation: { ...offer, gaps: [issues[3]], action: 'retrieve' },
  failures: [{ format: 'pdf', title: 'PDF', issues: ['渲染失败'], retryable: true }],
}

/** 个别用例替换默认应答；template 未给出时模板接口照旧返回 404。 */
const overrides: { detail?: unknown; registry?: unknown; template?: unknown } = {}

const test = base.extend<{ posts: { path: string; body: unknown }[] }>({
  posts: async ({ page }, provide) => {
    overrides.detail = undefined
    overrides.registry = undefined
    overrides.template = undefined
    const posts: { path: string; body: unknown }[] = []
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript(() => {
      localStorage.setItem('dr_welcome_tour_seen', '1')
      sessionStorage.setItem('sr_intro_seen', '1')
      localStorage.setItem('sr_sidebar_collapsed', '1')
    })
    // 只应答后端接口：开发服务器上的前端源码路径里也有 /api/（src/api/client.ts）。
    await page.route('**/*', async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (!path.startsWith('/api/')) return route.continue()
      const reply = (json: unknown, status = 200) => route.fulfill({ status, json })
      if (request.method() !== 'GET') {
        const body = request.postDataJSON() as { kind?: string; request_id?: string }
        posts.push({ path, body })
        // Only an explicit generate/retry action may submit a render operation.
        if (path === '/api/runs/review-run/render-operations')
          return reply({
            id: 'operation',
            operation_id: 'operation',
            run_id: 'review-run',
            kind: body.kind,
            request_id: body.request_id,
            status: 'done',
            content_version: version,
          })
        if (path === '/api/runs/review-run/revise') return reply({ run_id: 'next-run' })
        return reply({ detail: 'not handled' }, 404)
      }
      if (path === '/api/config')
        return reply({ access: { role: 'researcher' }, require_corroboration: false })
      if (path === '/api/runs/review-run') return reply(overrides.detail ?? detail)
      if (path === '/api/runs/review-run/deliverables')
        return reply(overrides.registry ?? registry)
      if (path === '/api/runs/review-run/template' && overrides.template)
        return reply(overrides.template)
      if (path === '/api/runs' || path === '/api/tags') return reply([])
      return reply({ detail: 'not handled' }, 404)
    })
    await provide(posts)
    expect(errors, 'Uncaught browser JavaScript exceptions').toEqual([])
  },
})

async function open(page: Page, width: number, height: number, theme: string) {
  await page.setViewportSize({ width, height })
  await page.addInitScript((value) => localStorage.setItem('sr_theme', value), theme)
  await page.goto('/runs/review-run')
  await expect(page.locator('.run-next')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

test('read-only delivery view reads the published manifest without generating on entry or refocus', async ({page, posts}) => {
  await page.route('**/api/config', r => r.fulfill({json:{access:{role:'reader'}}}))
  const requests: string[]=[]
  await page.route('**/api/runs/review-run/deliverables*', r => {
    requests.push(r.request().url())
    return r.fulfill({json:{...registry,can_retry:false}})
  })
  await open(page,390,844,'dark')
  await expect(page.locator('.run-deliverables')).toBeVisible()
  await expect.poll(()=>requests.length).toBeGreaterThan(0)
  await page.reload()
  await expect.poll(()=>requests.length).toBeGreaterThan(1)
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')) })
  expect(requests.every(url=>new URL(url).searchParams.get('published_only')==='true')).toBe(true)
  await expect(page.getByRole('button',{name:/生成交付物|重新生成 PDF/})).toHaveCount(0)
  expect(posts.filter(p=>p.path.endsWith('render-operations'))).toEqual([])
})

test('a missing delivery is generated only after an explicit researcher click', async ({page,posts})=>{
  let published = false
  await page.route('**/api/runs/review-run/deliverables*', route => {
    if (new URL(route.request().url()).searchParams.get('version') === version) published = true
    return route.fulfill(published ? {json:registry} : {status:404,json:{detail:{code:'delivery_unpublished',message:'此任务尚无已发布的交付版本。'}}})
  })
  await open(page,1440,900,'light')
  const generate = page.getByRole('button',{name:'生成交付物',exact:true})
  await expect(generate).toBeEnabled()
  expect(posts).toHaveLength(0)
  await generate.click()
  await expect.poll(()=>published).toBe(true)
  await expect(generate).toHaveCount(0)
  expect(posts.filter(p=>p.path.endsWith('/render-operations'))).toHaveLength(1)
})

for (const theme of ['light', 'dark']) {
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [390, 844],
    [320, 640],
  ]) {
    test(`next step card ${width}x${height} ${theme}`, async ({ page, posts }) => {
      void posts
      await open(page, width, height, theme)
      const card = page.locator('.run-next')
      await expect(card.getByRole('heading', { name: '还有 5 项需要处理' })).toBeVisible()
      for (const name of ['先要解决：1 项', '补证据：1 项', '改正文：2 项', '重新生成文件：1 项']) {
        await expect(card.getByRole('list', { name })).toBeHidden()
        await card.getByRole('button', { name: new RegExp(`^${name.split('：')[0]}`) }).click()
        await expect(card.getByRole('list', { name })).toBeVisible()
      }
      await card.getByRole('button', { name: /^改正文/ }).click()
      await expect(card.getByText(/第 12 行/)).toHaveCount(0)

      // 后端判断先补证据：补充研究为主，修订正文为次；页面上各只有一个。
      await expect(page.getByRole('button', { name: '补充研究（1 项缺口）' })).toHaveCount(1)
      await expect(page.getByRole('button', { name: /^修订正文/ })).toHaveCount(1)
      await expect(page.getByRole('button', { name: /继续修订|继续补充研究/ })).toHaveCount(0)

      await assertNoPageOverflow(page)
      const box = await card.evaluate((node) => {
        const rect = node.getBoundingClientRect()
        const inside = [...node.querySelectorAll<HTMLElement>('button, li, h2, h3, p')].every(
          (child) => {
            const r = child.getBoundingClientRect()
            return r.width === 0 || (r.left >= rect.left - 1 && r.right <= rect.right + 1)
          },
        )
        return { inside, wider: node.scrollWidth > node.clientWidth + 1 }
      })
      expect(box).toEqual({ inside: true, wider: false })

      // 文字与底色的对比度：原因、摘录、分组说明都要达到 4.5。
      const contrast = await card.evaluate((node) => {
        const parse = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number)
        const lum = ([r, g, b]: number[]) => {
          const f = (c: number) => {
            const s = c / 255
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
          }
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
        }
        return ['.run-next-reason', '.run-next-locate', '.run-next-hint', '.run-next-lead', 'h3'].map(
          (selector) => {
            const el = [...node.querySelectorAll<HTMLElement>(selector)].find(el => el.getClientRects().length)!
            let bg: Element | null = el
            while (bg && (getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)' || getComputedStyle(bg).backgroundColor === 'transparent')) bg = bg.parentElement
            const background = parse(getComputedStyle(bg ?? node).backgroundColor)
            const a = lum(parse(getComputedStyle(el).color))
            const b = lum(background)
            return +((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2)
          },
        )
      })
      for (const ratio of contrast) expect(ratio).toBeGreaterThanOrEqual(4.5)
    })
  }
}

test('an issue jumps to its paragraph and the primary action starts a follow-up run', async ({
  page,
  posts,
}) => {
  await open(page, 1440, 900, 'light')
  const target = page.locator('.run-report-card p', { hasText: '深度展开网络在 CAVE 数据集上' })
  await expect(target).not.toBeInViewport()
  await page.getByRole('button', { name: /^改正文/ }).click()
  await page.getByRole('button', { name: /在正文中定位：深度展开网络/ }).click()
  await expect(target).toBeInViewport()
  await expect(target).toBeFocused()
  await expect(target).toHaveClass(/is-located/)
  // 段落不能停在吸附的页眉与目录底下。
  const clear = await target.evaluate((node) => {
    const rect = node.getBoundingClientRect()
    const top = document.elementFromPoint(rect.left + 20, rect.top + rect.height / 2)
    return Boolean(top && (node === top || node.contains(top)))
  })
  expect(clear).toBe(true)

  await page.getByRole('button', { name: '补充研究（1 项缺口）' }).click()
  await page.waitForURL('**/runs/next-run')
  const sent = posts.find((post) => post.path.endsWith('/revise'))
  expect(sent?.body).toMatchObject({ source_version: version, mode: 'research' })
})

test('a file-only failure sends the reader to the deliverables', async ({ page, posts }) => {
  void posts
  overrides.detail = {
    ...detail,
    workflow: { ...workflow, next_action: 'render', issue_groups: { render: [issues[4]] } },
    completion: { status: 'needs_review', issues: [issues[4]], flagged: [] },
  }
  overrides.registry = {
    ...registry,
    content_revision: { ...offer, available: false, reason: '正文检查已通过' },
  }
  await open(page, 390, 844, 'light')
  await page.getByRole('button', { name: '去重新生成文件' }).click()
  await expect(page.getByRole('button', { name: '重新生成 PDF' })).toBeInViewport()
})

// 幻灯片与思维导图没有首页入口：只能从已完成任务的结果继续生成，是否可用由服务端的 offer 决定。
const finished = { ...detail, status: 'done', completion: { status: 'done', issues: [], flagged: [] } }
const delivered = { ...registry, status: 'pass', failures: [] }

test('a finished paper reading leads from the header to the server-offered slides and mind map', async ({
  page,
  posts,
}) => {
  overrides.detail = finished
  overrides.template = {
    template: {
      key: 'paperRead',
      entry: 'primary',
      title: '论文精读',
      tagline: '',
      description: '',
      icon: 'book',
      workflow: 'paper_read',
      input_kind: 'paper',
      input_label: '待精读论文',
      input_placeholder: '',
      sections: [],
      deliverables: ['md'],
      examples: [],
      accepts_attachments: true,
      tier_default: 'standard',
      min_citations: 1,
      tags: [],
    },
    contract: null,
    extras: {},
    analysis: null,
    intake: null,
    domain_profile: null,
  }
  overrides.registry = {
    ...delivered,
    template: 'paperRead',
    derivation: { ...offer, targets: ['slides', 'mindmap'] },
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/runs/review-run')
  const entry = page.getByRole('group', { name: '用本结果继续' })
  await expect(entry).toBeAttached()
  await expect(entry).not.toBeInViewport()
  await page.getByRole('button', { name: '用本结果继续' }).click()
  await expect(entry.getByRole('button', { name: '生成幻灯片' })).toBeInViewport()
  await expect(entry.getByRole('button', { name: '生成幻灯片' })).toBeFocused()
  await assertNoPageOverflow(page)
  await entry.getByRole('button', { name: '生成思维导图' }).click()
  await page.waitForURL('**/runs/next-run')
  const sent = posts.find((post) => post.path.endsWith('/revise'))
  expect(sent?.body).toMatchObject({ source_version: version, mode: 'mindmap' })
})

test('a result that cannot be continued gives the server reason and no entry', async ({ page, posts }) => {
  const reason = '同行评审的结果不能直接生成幻灯片或思维导图。'
  overrides.detail = finished
  overrides.registry = {
    ...delivered,
    template: 'peerReview',
    derivation: { ...offer, available: false, reason, targets: [] },
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/runs/review-run')
  await expect(page.getByText(`用本结果继续暂不可用：${reason}`)).toBeAttached()
  await expect(page.getByRole('button', { name: '用本结果继续' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^生成(幻灯片|思维导图)$/ })).toHaveCount(0)
  await assertNoPageOverflow(page)
  expect(posts).toHaveLength(0)
})

test('formula issues retain math delimiters and collapse the same line with a locator', async ({ page, posts }) => {
  void posts
  const reason = String.raw`公式未能与所引原文对上；所引原文写作「\mathbf{X}_0」；所引原文写作「\textbf{Firstly}, map $\mathbf{x}_k$ into $\mathbf{X}_0$。」`
  overrides.detail = {
    ...detail,
    status: 'done',
    completion: { status: 'done', issues: [], flagged: [
      { gate: 'prose_evidence', issue: `第 41 行：${reason}` },
      { gate: 'revision', issue: `第 41 行：${reason}（${paragraph}）` },
      { gate: 'prose_evidence', issue: String.raw`第 49 行：公式未对齐；所引原文写作 \[a^2+b^2=c^2\]` },
    ] },
  }
  await open(page, 320, 760, 'dark')
  await expect(page.getByRole('heading', { name: '完成（附 2 项待核）' })).toBeVisible()
  await page.getByRole('button', { name: /^其他/ }).click()
  await expect(page.locator('.run-next-original')).toHaveCount(2)
  await expect(page.locator('.run-next-original .katex')).toHaveCount(3)
  await expect(page.locator('.run-next .katex-error')).toHaveCount(0)
  await assertNoPageOverflow(page)
})

test('process history stays compact, navigates phases, and follows the current theme', async ({ page, posts }) => {
  void posts
  overrides.detail = { ...detail, status: 'done', completion: { status: 'done', issues: [], flagged: [] } }
  const records = [
    { stage: 'ORCHESTRATOR', type: 'start', elapsed: 0, tokens: 0, message: '开始研究' },
    { stage: 'RESEARCHER', type: 'start', elapsed: 10, tokens: 100, message: '阅读材料' },
    { stage: 'SYNTHESIZER', type: 'start', elapsed: 40, tokens: 900, message: '撰写报告' },
    { stage: 'DELIVERY', type: 'info', elapsed: 80, tokens: 1500, message: '生成文件' },
    { stage: 'ORCHESTRATOR', type: 'done', elapsed: 90, tokens: 1500, message: '研究完成' },
  ]
  let release: () => void = () => undefined
  const ready = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/runs/review-run/stream', async (route) => {
    await ready
    await route.fulfill({ contentType: 'text/event-stream', body: records.map((event, i) =>
      `id: ${i + 1}\ndata: ${JSON.stringify({ ...event, seq: i + 1 })}\n\n`).join('') })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/runs/review-run')
  // Completed tasks keep telemetry collapsed by default; open it before
  // asserting the compact process-deck loading & replay contract inside that drawer.
  await page.getByRole('button', { name: '运行遥测', exact: true }).click()
  await expect(page.locator('.run-telemetry-drawer')).toBeVisible()
  await expect(page.getByText('正在载入研究过程…')).toBeVisible()
  await expect(page.getByText('01:30')).toHaveCount(0)
  release()
  await expect(page.getByRole('button', { name: '展开过程', exact: true })).toBeVisible()
  await expect(page.getByRole('slider')).toHaveCount(0)
  expect(await page.locator('.deck').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(90)
  await expect(page.getByRole('button', { name: /^材料与取证/ })).toHaveCount(0)
  await page.getByRole('button', { name: '展开过程', exact: true }).click()
  await page.getByRole('button', { name: /^材料与取证/ }).click()
  const slider = page.getByRole('slider', { name: '研究过程时间轴' })
  await expect(slider).toHaveValue('10')
  await slider.focus()
  await page.keyboard.press('End')
  await expect(slider).toHaveValue('90')
  await expect(page.getByText('1,500 token · 当时累计')).toBeVisible()
  const light = await page.locator('.deck-phase.is-current').evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await expect.poll(() => page.locator('.deck-phase.is-current').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(light)
  await page.setViewportSize({ width: 320, height: 760 })
  await assertNoPageOverflow(page)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.deck')).toBeHidden()
})

test('recorded environment failures get one summary with original diagnostics on demand', async ({ page, posts }) => {
  const diagnostic = "生成失败：ModuleNotFoundError: No module named 'docx'"
  const title = '快照式成像比较（Word）'
  const full = `${title}：${diagnostic}`
  const missing = '缺少承诺的 DOCX 交付文件'
  overrides.detail = {
    ...detail,
    workflow: { ...workflow, issue_groups: { security: [full], rewrite: [diagnostic], render: [missing] } },
    completion: { status: 'needs_review', issues: [full, diagnostic, missing], flagged: [] },
  }
  overrides.registry = { ...registry, failures: [{ title, format: 'docx', issues: [diagnostic], retryable: true }] }
  await open(page, 1440, 900, 'light')
  const card = page.locator('.run-next')
  await expect(card.getByRole('heading', { name: '报告已保留，文件生成受阻' })).toBeVisible()
  await expect(card.getByRole('button', { name: /修订正文/ })).toHaveCount(0)
  await expect(card.getByText(full, { exact: true })).toBeHidden()
  await card.getByRole('button', { name: /^生成环境/ }).click()
  await expect(card.getByRole('list', { name: '生成环境：1 项' })).toBeVisible()
  await expect(card.getByText(full, { exact: true })).toBeHidden()
  await card.getByText('技术详情 · 3 条原始记录').click()
  await expect(card.getByText(full, { exact: true })).toBeVisible()
  await card.getByRole('button', { name: '收起详情' }).click()
  await expect(card.getByText(full, { exact: true })).toBeHidden()
  await page.getByRole('button', { name: '阅读报告', exact: true }).click()
  await expect(page.locator('.run-report-card')).toBeFocused()
  expect(posts).toHaveLength(0)
})
