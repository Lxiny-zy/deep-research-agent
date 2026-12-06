import { createHash } from 'node:crypto'
import { assertNoPageOverflow, expect, test } from './fixtures'
import {
  DOCUMENT_ID as documentId,
  READER_API as readerApi,
  expectExplicitBilingualReady,
  notebookPdf,
  openFocusedReader,
  viewPage,
} from './readerFixtures'

for (const width of [1440, 390]) {
  test(`uploaded PDF opens as a bilingual reader without auto-calling translation at ${width}px`, async ({ page, api }) => {
    api.role = 'researcher'
    await page.setViewportSize({ width, height: width < 800 ? 844 : 900 })
    const raw = notebookPdf()
    const digest = createHash('sha256').update(raw).digest('hex')
    const id = digest.slice(0, 24)
    const pdfPath = `/api/reader/uploads/${id}/pdf`
    const posts: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST') posts.push(new URL(request.url()).pathname)
    })
    await page.route('**/api/attachments/file?*', (route) =>
      route.fulfill({
        status: 201,
        json: {
          attachment: { id, filename: 'field-study.pdf', kind: 'pdf', stored: true },
          summary: { id, filename: 'field-study.pdf', kind: 'pdf', direct_read: true, chunk_count: 2, sections: [] },
        },
      }),
    )
    await page.route(`**${pdfPath}`, (route) =>
      route.fulfill({ contentType: 'application/pdf', body: raw }),
    )
    await page.goto('/?template=paperRead')
    const start = page.getByRole('button', { name: '开始论文精读' })
    const direct = page.getByRole('button', { name: '双栏精读（免建任务）', exact: true })
    await expect(start).toBeDisabled()
    await expect(direct).toBeDisabled()
    await page.getByLabel('上传附件').setInputFiles({ name: 'field-study.pdf', mimeType: 'application/pdf', buffer: raw })
    await expect(start).toBeEnabled()
    await expect(page.locator('#query')).toHaveValue('')
    await direct.click()
    await expect(page.getByRole('heading', { name: 'PDF 阅读器', exact: true })).toBeVisible()
    await expect(page.locator('.pdf-toolbar-count')).toHaveText('共 2 页')
    if (width > 960) await expectExplicitBilingualReady(page)
    await assertNoPageOverflow(page)
    if (width > 960) {
      const entry = page.locator('.pdf-page').first().locator('.pdf-selectable-text span').filter({ hasText: /^Entry$/ })
      await expect(entry).toHaveCount(1)
      await entry.dblclick()
      await expect(page.getByRole('status', { name: '本地查词' })).toContainText('条目')
      expect(posts).not.toContain('/api/reader/lookup')
    }
    await page.getByRole('button', { name: '返回论文精读' }).click()
    await expect(page.locator('.attach-item.is-ready')).toContainText('field-study.pdf')
    expect(posts.filter((path) => path === '/api/runs' || path.endsWith('/translation'))).toEqual([])
    if (width < 800) await page.locator('#query').fill('重点看实验设计')
    await start.click()
    await expect.poll(() => api.posts.filter((post) => post.path === '/api/runs').length).toBe(1)
    expect(api.posts.find((post) => post.path === '/api/runs')?.body).toMatchObject({
      template: 'paperRead',
      attachments: [{ id }],
    })
    if (width < 800) expect(api.posts.find((post) => post.path === '/api/runs')?.body.query).toBe('重点看实验设计')
    expect(posts.filter((path) => path === `/api/reader/uploads/${id}/translation`)).toEqual([])
  })
}

test('uploaded PDF transfer button submits a paperRead run directly and navigates to /runs/{id}', async ({
  page,
  api,
}) => {
  api.role = 'researcher'
  await page.setViewportSize({ width: 1440, height: 900 })
  const raw = notebookPdf()
  const digest = createHash('sha256').update(raw).digest('hex')
  const id = digest.slice(0, 24)
  const runPosts: Array<Record<string, unknown>> = []

  await page.route('**/api/attachments/file?*', (route) =>
    route.fulfill({
      status: 201,
      json: {
        attachment: { id, filename: 'field-study.pdf', kind: 'pdf', stored: true },
        summary: {
          id,
          filename: 'field-study.pdf',
          kind: 'pdf',
          direct_read: true,
          chunk_count: 2,
          sections: [],
        },
      },
    }),
  )
  await page.route(`**/api/reader/uploads/${id}/pdf`, (route) =>
    route.fulfill({ contentType: 'application/pdf', body: raw }),
  )
  await page.route('**/api/runs', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    runPosts.push(route.request().postDataJSON() as Record<string, unknown>)
    await route.fulfill({ status: 200, json: { run_id: 'deep-read-run-1' } })
  })
  await page.route('**/api/runs/deep-read-run-1', (route) =>
    route.fulfill({
      json: {
        id: 'deep-read-run-1',
        query: '精读 field-study.pdf',
        status: 'pending',
        results: [],
        report: null,
      },
    }),
  )
  await page.route('**/api/runs/deep-read-run-1/template', (route) =>
    route.fulfill({
      json: {
        template: { key: 'paperRead', title: '论文精读' },
        contract: null,
        extras: {},
        analysis: null,
        intake: null,
        domain_profile: null,
      },
    }),
  )
  await page.route('**/api/runs/deep-read-run-1/events', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: 'event: status\ndata: {"status":"pending"}\n\n',
    }),
  )

  await page.goto('/?template=paperRead')
  await page
    .getByLabel('上传附件')
    .setInputFiles({ name: 'field-study.pdf', mimeType: 'application/pdf', buffer: raw })
  await page.getByRole('button', { name: '双栏精读（免建任务）', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'PDF 阅读器', exact: true })).toBeVisible()

  await page.getByRole('button', { name: '转入深度精读与问答' }).click()
  await page.waitForURL('**/runs/deep-read-run-1')
  expect(runPosts).toHaveLength(1)
  expect(runPosts[0]).toMatchObject({
    template: 'paperRead',
    attachments: [{ id }],
  })
})

test('PDF reading pairs visual-fidelity bilingual translation with a compact page-scoped QA dock', async ({ page, api }, info) => {
  const { digest } = await openFocusedReader(page, api, 1440)
  await expectExplicitBilingualReady(page)
  const translateRequests: Array<{ page: number; source_sha256: string; force?: boolean }> = []
  await page.route(`**${readerApi}/${documentId}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string; force?: boolean }
    translateRequests.push(body)
    await route.fulfill({
      json: {
        page: body.page,
        total_pages: 2,
        source_sha256: body.source_sha256,
        layout_digest: 'c'.repeat(64),
        cached: false,
        blocks: [
          {
            index: 0,
            kind: 'heading',
            column: 'full',
            box: [0.07, 0.1, 0.72, 0.16],
            text: 'Writing a field record',
            translated: '撰写田野观察记录',
            verbatim: false,
          },
          {
            index: 1,
            kind: 'prose',
            column: 'left',
            box: [0.07, 0.25, 0.48, 0.34],
            text: 'Write the date and place first. Keep the notes on the same page.',
            translated: '首先写明日期与地点，并将观察记录保留在同一页内。',
            verbatim: false,
          },
          {
            index: 2,
            kind: 'table',
            column: 'full',
            box: [0.07, 0.44, 0.93, 0.58],
            text: 'Entry Visit Site',
            translated: '',
            verbatim: true,
          },
        ],
      },
    })
  })

  const input = page.getByPlaceholder('问这篇论文…')
  await expect(input).toBeInViewport()
  await expect(page.getByRole('button', { name: '展开对话', exact: true })).toBeVisible()
  const paper = await page.locator('.reader-pane').boundingBox()
  const canvas = page.locator('.pdf-page canvas').first()
  const beforeBitmap = createHash('sha256').update(await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL())).digest('hex')
  await input.fill('保留的精读问题')
  await page.getByRole('button', { name: '展开对话', exact: true }).click()
  await expect(input).toHaveValue('保留的精读问题')
  await expect(input).toBeInViewport()
  await page.getByRole('button', { name: '收起对话', exact: true }).click()
  expect(await page.locator('.reader-pane').boundingBox()).toEqual(paper)
  const afterBitmap = createHash('sha256').update(await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL())).digest('hex')
  expect(afterBitmap).toBe(beforeBitmap)

  // Explicitly trigger visual-fidelity page translation and verify crop + left PDF sync box.
  expect(translateRequests).toEqual([])
  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  await expect(page.getByText('撰写田野观察记录')).toBeVisible()
  await expect(page.getByText('首先写明日期与地点，并将观察记录保留在同一页内。')).toBeVisible()
  await expect
    .poll(() => page.locator('.pdf-crop-canvas').first().evaluate((c: HTMLCanvasElement) => c.width))
    .toBeGreaterThan(100)
  expect(translateRequests).toEqual([{ page: 1, source_sha256: digest, force: false }])
  const proseBlock = page.getByRole('article', { name: /首先写明/ })
  await proseBlock.hover()
  await proseBlock.getByRole('button', { name: '定位' }).click()
  await expect(page.locator('.pdf-sync-box.is-pin')).toBeVisible()
  await assertNoPageOverflow(page)
  await page.screenshot({ path: info.outputPath('pdf-focus-dock.png'), animations: 'disabled' })
  expect(api.posts).toEqual([])
})

test('a question stays bound to the visible original PDF page after scrolling', async ({ page, api }) => {
  const { digest } = await openFocusedReader(page, api, 1440)
  await expectExplicitBilingualReady(page)
  const postsBefore = api.posts.length
  await viewPage(page, 2)
  await page.getByPlaceholder('问这篇论文…').fill('这页如何记录观察时间？')
  await page.getByRole('button', { name: '提问', exact: true }).click()
  await expect(page.getByText('受控流式片段，尚未完成。', { exact: true })).toBeVisible()
  const post = api.posts.slice(postsBefore).find((item) => item.path.endsWith('/messages/stream'))
  expect(post?.body.reader_context).toEqual({
    document_id: documentId,
    source_sha256: digest,
    page: 2,
  })
  await viewPage(page, 1)
  const requestId = String(post?.body.request_id)
  const record = api.messages.find((message) => message.request_id === requestId)
  expect(record).toBeTruthy()
  Object.assign(record!, { citations: [], evidence: [] })
  api.finishStream(requestId, '在第二页中，观察记录包含时间和地点。')
  const turn = page.getByRole('article', { name: '第 1 轮问答' })
  await expect(turn).toContainText('包含时间和地点')
  await expect(turn).toContainText(/本轮参考[：:]\s*第\s*2\s*页/)
  expect(api.posts.filter((item) => item.path.endsWith('/translation'))).toEqual([])
})

test('mobile PDF focus keeps the original visible while the question drawer opens', async ({ page, api }) => {
  await openFocusedReader(page, api, 390)
  const input = page.getByPlaceholder('问这篇论文…')
  await expect(page.locator('.pdf-scroller')).toBeInViewport()
  await input.fill('暂存的页范围问题')
  await page.getByRole('button', { name: '展开对话', exact: true }).click()
  await expect(input).toBeInViewport()
  await expect(input).toHaveValue('暂存的页范围问题')
  await page.getByRole('button', { name: '收起对话', exact: true }).click()
  await viewPage(page, 2)
  await input.fill('第二页的问题')
  await page.getByRole('button', { name: '提问', exact: true }).click()
  await expect(page.getByText('受控流式片段，尚未完成。', { exact: true })).toBeVisible()
  const post = api.posts.find((item) => item.path.endsWith('/messages/stream'))
  expect(post?.body.reader_context).toMatchObject({ document_id: documentId, page: 2 })
  await assertNoPageOverflow(page)
})
