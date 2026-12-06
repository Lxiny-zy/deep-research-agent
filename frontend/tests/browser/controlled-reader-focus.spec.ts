import { createHash } from 'node:crypto'
import type { Page } from '@playwright/test'
import { assertNoPageOverflow, expect, test } from './fixtures'
import type { ControlledApi } from './fixtures'

const readerPath = '/runs/controlled-run/read'
const readerApi = '/api/runs/controlled-run/reader'
const documentId = 'paper-0'

function notebookPdf(): Buffer {
  const text = (x: number, y: number, size: number, words: string, font = 'F1') =>
    `BT /${font} ${size} Tf ${x} ${y} Td (${words}) Tj ET\n`
  const page = (second: boolean) =>
    `0.12 0.16 0.21 rg\n` +
    text(40, 734, 10, 'FIELD METHODS    /    READING SAMPLE', 'F2') +
    `0.40 0.50 0.56 RG 0.8 w 40 721 m 528 721 l S\n` +
    text(40, 665, 28, second ? 'Revisiting a field site' : 'Writing a field record', 'F2') +
    text(40, 635, 12, 'A notebook study  |  Synthetic two-page paper') +
    text(40, 570, 15, second ? '2.1   A second visit' : '1.1   First visit', 'F2') +
    text(302, 570, 15, second ? '2.2   Reading the table' : '1.2   A fixed format', 'F2') +
    text(40, 542, 12, second ? 'The second entry preserves both' : 'Write the date and place first.') +
    text(40, 522, 12, second ? 'the time and the location.' : 'Keep the notes on the same page.') +
    text(302, 542, 12, second ? 'The table lists the two entries' : 'Use the same order throughout') +
    text(302, 522, 12, second ? 'in order of date.' : 'the notebook.') +
    `0.92 0.94 0.95 rg 40 397 488 26 re f 0.12 0.16 0.21 rg\n` +
    text(51, 405, 12, 'Entry', 'F2') +
    text(209, 405, 12, 'Visit', 'F2') +
    text(378, 405, 12, 'Site', 'F2') +
    text(51, 371, 12, 'A') +
    text(209, 371, 12, 'First') +
    text(378, 371, 12, 'North') +
    text(51, 345, 12, 'B') +
    text(209, 345, 12, 'Second') +
    text(378, 345, 12, 'North') +
    `40 330 m 528 330 l S\n` +
    text(40, 300, 11, 'Table 1. A synthetic notebook index.') +
    text(40, 40, 10, 'Field Notebook') +
    text(518, 40, 11, second ? '2' : '1')
  const stream = (body: string) =>
    `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}endstream`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...[7, 8].map(
      (n) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 568 770] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents ${n} 0 R >>`,
    ),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>',
    stream(page(false)),
    stream(page(true)),
  ]
  let file = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(file))
    file += `${i + 1} 0 obj\n${obj}\nendobj\n`
  })
  const xref = Buffer.byteLength(file)
  file += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  for (const offset of offsets.slice(1)) file += `${String(offset).padStart(10, '0')} 00000 n \n`
  return Buffer.from(
    file + `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  )
}

async function openFocusedReader(page: Page, api: ControlledApi, width: number) {
  api.role = 'researcher'
  api.messages = []
  api.conversationTitle = '田野笔记精读'
  const raw = notebookPdf()
  const digest = createHash('sha256').update(raw).digest('hex')
  await page.setViewportSize({ width, height: width < 800 ? 844 : 900 })
  await page.route(`**${readerApi}`, (route) =>
    route.fulfill({
      json: {
        run_id: 'controlled-run',
        status: 'done',
        has_report: false,
        can_ask: true,
        documents: [{ id: documentId, kind: 'paper', title: '田野笔记：两次观察的记录', pdf: true }],
      },
    }),
  )
  await page.route(`**${readerApi}/${documentId}/pdf`, (route) =>
    route.fulfill({ contentType: 'application/pdf', body: raw }),
  )
  await page.goto(readerPath)
  await expect(page.getByPlaceholder('问这篇论文…')).toBeEnabled()
  await expect(page.locator('.pdf-toolbar-count')).toHaveText('共 2 页')
  await expect
    .poll(() => page.locator('.pdf-page canvas').first().evaluate((canvas: HTMLCanvasElement) => canvas.width))
    .toBeGreaterThan(300)
  return { digest, raw }
}

async function viewPage(page: Page, number: number) {
  const scroller = page.locator('.pdf-scroller')
  await scroller.evaluate((element, n) => {
    const target = element.querySelectorAll('.pdf-page')[n - 1]
    element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top
  }, number)
  await expect
    .poll(() =>
      scroller.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const target = Array.from(element.querySelectorAll('.pdf-page')).find((paper) => {
          const box = paper.getBoundingClientRect()
          return box.top <= rect.top + rect.height / 2 && box.bottom >= rect.top + rect.height / 2
        })
        return target?.getAttribute('aria-label')
      }),
    )
    .toBe(`第 ${number} 页`)
}

function expectExplicitBilingualReady(page: Page) {
  return expect(page.getByRole('button', { name: /翻译第 \d+ 页/ }).first()).toBeVisible()
}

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
  await page.getByRole('button', { name: /定位第 1 页正文块 2/ }).click()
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
