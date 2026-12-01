import { createHash } from 'node:crypto'
import type { Page, TestInfo } from '@playwright/test'
import { ControlledApi, assertNoPageOverflow, expect, test } from './fixtures'

const readerPath = '/runs/controlled-run/read'
const readerApi = '/api/runs/controlled-run/reader'
const documentId = 'paper-0'
const translationPath = `${readerApi}/${documentId}/translation`
const draft = '保留这条未发送的精读问题。'
const translated = '第二次记录同时保留了观察时间和地点。'

// Generate two text-layer PDF pages in memory. No paper files, fonts, model or network service.
function notebookPdf(): Buffer {
  const text = (x: number, y: number, size: number, words: string, font = 'F1') =>
    `BT /${font} ${size} Tf ${x} ${y} Td (${words}) Tj ET\n`
  const content = (second: boolean) =>
    `0.12 0.16 0.21 rg\n` +
    text(40, 734, 10, 'FIELD METHODS    /    READING SAMPLE', 'F2') +
    `0.40 0.50 0.56 RG 0.8 w 40 721 m 528 721 l S\n` +
    text(40, 665, 28, second ? 'Revisiting a field site' : 'Writing a field record', 'F2') +
    text(40, 635, 12, 'A notebook study  |  Synthetic two-page paper') +
    text(40, 570, 15, second ? '2.1   A second visit' : '1.1   First visit', 'F2') +
    text(302, 570, 15, second ? '2.2   Reading the table' : '1.2   A fixed format', 'F2') +
    text(
      40,
      542,
      12,
      second ? 'The second entry preserves both' : 'Write the date and place first.',
    ) +
    text(40, 522, 12, second ? 'the time and the location.' : 'Keep the notes on the same page.') +
    text(
      302,
      542,
      12,
      second ? 'The table lists the two entries' : 'Use the same order throughout',
    ) +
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
    stream(content(false)),
    stream(content(true)),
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

for (const width of [1440, 390]) {
  test(`upload first, then choose bilingual reading or a paper run at ${width}px`, async ({ page, api }) => {
    api.role = 'researcher'
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
    const raw = notebookPdf()
    const digest = createHash('sha256').update(raw).digest('hex')
    const id = digest.slice(0, 24)
    const path = `/api/reader/uploads/${id}`
    const posts: string[] = []
    page.on('request', req => { if (req.method() === 'POST') posts.push(new URL(req.url()).pathname) })
    await page.route('**/api/attachments/file?*', route => route.fulfill({ status: 201, json: {
      attachment: { id, filename: 'field-study.pdf', kind: 'pdf', stored: true },
      summary: { id, filename: 'field-study.pdf', kind: 'pdf', direct_read: true, chunk_count: 2, sections: [] },
    } }))
    await page.route(`**${path}/pdf`, r => r.fulfill({ contentType: 'application/pdf', body: raw }))
    await page.route(`**${path}/translation`, r => {
      expect(r.request().postDataJSON()).toEqual({ page: 1, source_sha256: digest })
      return r.fulfill({ json: { page: 1, source_sha256: digest, paragraphs: ['先记录日期和地点。'] } })
    })
    await page.goto('/?template=paperRead')
    const start = page.getByRole('button', { name: '开始论文精读' })
    const direct = page.getByRole('button', { name: '原文对照翻译', exact: true })
    await expect(start).toBeDisabled()
    await expect(direct).toBeDisabled()
    await page.getByLabel('上传附件').setInputFiles({ name: 'field-study.pdf', mimeType: 'application/pdf', buffer: raw })
    await expect(start).toBeEnabled()
    await expect(page.locator('#query')).toHaveValue('')
    await direct.click()
    await expect(page.getByRole('heading', { name: '原文对照翻译' })).toBeVisible()
    await expect(page.locator('.pdf-toolbar-count')).toHaveText('共 2 页')
    await assertNoPageOverflow(page)
    if (width === 1440) {
      const pageOne = page.locator('.pdf-page').first()
      // Fixed ink coordinates from notebookPdf's unrotated first page: not just selecting arbitrary HTML text.
      for (const zoom of [false, true]) {
        if (zoom) await page.getByRole('button', { name: '放大', exact: true }).click()
        const word = pageOne.locator('.pdf-selectable-text span').filter({ hasText: /^Entry$/ })
        await expect(word).toHaveCount(1)
        await expect.poll(async () => word.evaluate(el => {
          const pageBox = el.closest('.pdf-page')!.getBoundingClientRect()
          const ink = { x: pageBox.x + 60 * pageBox.width / 568, y: pageBox.y + (770 - 409) * pageBox.height / 770 }
          const box = el.getBoundingClientRect()
          return box.left <= ink.x && box.right >= ink.x && box.top <= ink.y && box.bottom >= ink.y
        })).toBe(true)
        await word.dblclick()
        await expect(page.getByRole('status', { name: '本地查词' })).toContainText('进入')
      }
    } else {
      await page.getByRole('button', { name: '查看译文' }).click()
    }
    expect(posts.filter(p => p === '/api/runs' || p.endsWith('/translation') || p.includes('/qa/'))).toEqual([])
    await page.getByRole('button', { name: '翻译本页', exact: true }).click()
    await expect(page.getByText('先记录日期和地点。', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '返回论文精读' }).click()
    await expect(page.locator('.attach-item.is-ready')).toContainText('field-study.pdf')
    if (width === 390) await page.locator('#query').fill('重点看实验设计')
    await start.click()
    await expect.poll(() => api.posts.filter(p => p.path === '/api/runs').length).toBe(1)
    const submission = api.posts.find(p => p.path === '/api/runs')!
    expect(submission.body).toMatchObject({ template: 'paperRead', attachments: [{ id }] })
    if (width === 390) expect(submission.body.query).toBe('重点看实验设计')
    else expect(submission.body).not.toHaveProperty('query')
    expect(posts.filter(p => p === path + '/translation')).toHaveLength(1)
    expect(posts.filter(p => p === '/api/attachments/file')).toHaveLength(1)
  })
}

test('multiple uploads switch the actual source and refresh reopens only the selected PDF', async ({ page, api }) => {
  api.role = 'researcher'
  const raw = notebookPdf()
  const files = [raw, Buffer.concat([raw, Buffer.from('\n% second edition\n')])].map((bytes, i) => {
    const sha = createHash('sha256').update(bytes).digest('hex')
    return { id: sha.slice(0, 24), sha, bytes, filename: `edition-${i + 1}.pdf` }
  })
  const fetched: string[] = [], translatedIds: string[] = []
  const runPosts: string[] = []
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/api/runs')) runPosts.push(r.url()) })
  await page.route('**/api/attachments/file?*', route => {
    const name = new URL(route.request().url()).searchParams.get('filename')
    const { id, filename } = files.find(f => f.filename === name)!
    return route.fulfill({ json: { attachment: { id, filename }, summary: {
      id, filename, kind: 'pdf', direct_read: true, sections: [], chunk_count: 1,
    } } })
  })
  for (const file of files) {
    const path = `/api/reader/uploads/${file.id}`
    await page.route(`**${path}/pdf`, r => { fetched.push(file.id); return r.fulfill({ contentType: 'application/pdf', body: file.bytes }) })
    await page.route(`**${path}/translation`, r => {
      expect(r.request().postDataJSON()).toEqual({ page: 1, source_sha256: file.sha })
      translatedIds.push(file.id)
      return r.fulfill({ json: { page: 1, source_sha256: file.sha, paragraphs: [`译文：${file.filename}`] } })
    })
  }
  await page.goto('/?template=paperRead')
  await page.getByLabel('上传附件').setInputFiles(files.map(f => ({ name: f.filename, mimeType: 'application/pdf', buffer: f.bytes })))
  await page.getByRole('button', { name: '原文对照翻译', exact: true }).click()
  await page.getByRole('button', { name: '翻译本页' }).click()
  await expect(page.getByText('译文：edition-1.pdf')).toBeVisible()
  await page.getByLabel('选择对照阅读的 PDF').selectOption(files[1].id)
  await expect(page.getByRole('button', { name: '翻译本页' })).toBeEnabled()
  await expect(page.getByText('译文：edition-1.pdf')).toHaveCount(0)
  await page.reload()
  await page.getByRole('button', { name: '翻译本页' }).click()
  await expect(page.getByText('译文：edition-2.pdf')).toBeVisible()
  expect(fetched.filter(id => id === files[1].id).length).toBeGreaterThanOrEqual(2)
  expect(translatedIds).toEqual(files.map(f => f.id))
  expect(runPosts).toEqual([])
})

async function openReader(
  page: Page,
  api: ControlledApi,
  width: number,
  theme: string,
  delayPageTwo?: Promise<void>,
) {
  api.role = 'researcher'
  api.messages = []
  api.conversationTitle = '田野笔记精读'
  const raw = notebookPdf()
  const digest = createHash('sha256').update(raw).digest('hex')
  const calls: { page: number; source_sha256: string }[] = []
  await page.setViewportSize({ width, height: width < 800 ? 844 : 900 })
  await page.addInitScript((v) => localStorage.setItem('sr_theme', v), theme)
  await page.route(`**${readerApi}`, (r) =>
    r.fulfill({
      json: {
        run_id: 'controlled-run',
        status: 'done',
        has_report: false,
        can_ask: true,
        documents: [
          { id: documentId, kind: 'paper', title: '田野笔记：两次观察的记录', pdf: true },
        ],
      },
    }),
  )
  await page.route(`**${readerApi}/${documentId}/pdf`, (r) =>
    r.fulfill({ contentType: 'application/pdf', body: raw }),
  )
  await page.route(`**${translationPath}`, async (r) => {
    expect(r.request().method()).toBe('POST')
    const body = r.request().postDataJSON()
    calls.push(body)
    if (body.page === 2) await delayPageTwo
    return r.fulfill({
      json: {
        page: body.page,
        source_sha256: digest,
        layout_sha256: createHash('sha256').update(`controlled-layout:${body.page}`).digest('hex'),
        paragraphs:
          body.page === 2
            ? [
                '田野方法 / 阅读示例',
                '重访田野观察点',
                '观察笔记研究｜两页示例论文',
                '2.1　再次到访',
                translated,
                '2.2　查阅记录表',
                '表中按日期先后列出两次记录。',
                '记录　　到访次序　　样点\nA　　　 首次　　　　北部\nB　　　 第二次　　　北部',
                '表 1　观察笔记索引示例。',
                '田野笔记　　2',
              ]
            : ['先记录日期和地点。'],
      },
    })
  })
  await page.goto(readerPath)
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
  await expect(page.getByPlaceholder('问这篇论文…')).toBeEnabled()
  await expect(page.locator('.pdf-toolbar-count')).toHaveText('共 2 页')
  await expect
    .poll(() =>
      page
        .locator('.pdf-page canvas')
        .first()
        .evaluate((c: HTMLCanvasElement) => c.width),
    )
    .toBeGreaterThan(300)
  await page.evaluate(() => document.fonts.ready)
  return { calls, digest }
}

test('finishing a translation after scrolling must not replace the current page', async ({
  page,
  api,
}) => {
  let resolvePageTwo!: () => void
  const blocker = new Promise<void>((resolve) => {
    resolvePageTwo = resolve
  })
  const { calls } = await openReader(page, api, 1440, 'dark', blocker)
  try {
    await viewPage(page, 2)
    const submit = page.getByRole('button', { name: '翻译本页', exact: true })
    await expect(page.getByRole('heading', { name: /第 2 页.*中文译文/ })).toBeVisible()
    await submit.click()
    await expect.poll(() => calls.map((c) => c.page)).toEqual([2])
    await viewPage(page, 1)
    await expect(page.getByRole('heading', { name: /第 1 页.*中文译文/ })).toBeVisible()
    const response = page.waitForResponse((r) => r.url().endsWith(translationPath))
    resolvePageTwo()
    await response
    await expect(submit).toBeEnabled()
    await submit.click()
    await expect(page.getByText('先记录日期和地点。', { exact: true })).toBeVisible()
    await expect(page.getByText(translated, { exact: true })).not.toBeVisible()
    expect(calls.map((c) => c.page)).toEqual([2, 1])
  } finally {
    resolvePageTwo()
  }
})

function geometry(page: Page) {
  return page.evaluate(() => {
    const pane = document.querySelector('.reader-pane')!
    const chat = document.querySelector('.reader-chat')!
    const grid = getComputedStyle(document.querySelector('.reader-layout')!)
    const measure = (el: Element) => {
      const { x, y, width, height } = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      return { x, y, width, height, background: style.backgroundColor, border: style.borderRadius }
    }
    return {
      paper: measure(pane),
      right: measure(chat),
      translation: measure(document.querySelector('.reader-translation-surface')!),
      dock: measure(document.querySelector('.reader-ai-dock')!),
      gap: grid.columnGap,
      columns: grid.gridTemplateColumns,
    }
  })
}

async function capture(page: Page, info: TestInfo, stem: string) {
  await assertNoPageOverflow(page)
  await page.screenshot({ path: info.outputPath(`${stem}.png`), animations: 'disabled' })
  await info.attach(`${stem}-geometry`, {
    contentType: 'application/json',
    body: JSON.stringify(await geometry(page)),
  })
}

for (const [width, theme] of [
  [1440, 'light'],
  [390, 'dark'],
] as const) {
  test(`default bilingual reader has a collapsed composer without model calls ${width} ${theme}`, async ({
    page,
    api,
  }, info) => {
    const { calls } = await openReader(page, api, width, theme)
    const input = page.getByPlaceholder('问这篇论文…')
    await expect(input).toBeInViewport()
    await expect(page.getByRole('button', { name: '展开对话', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '对照翻译', exact: true })).toHaveCount(0)
    if (width > 960) {
      await expect(page.locator('.pdf-scroller')).toBeVisible()
      await expect(page.getByRole('button', { name: '翻译本页', exact: true })).toBeEnabled()
    }
    await capture(page, info, 'default')
    expect(calls).toEqual([])
    expect(api.posts).toEqual([])
  })
}

async function viewPage(page: Page, n: number) {
  const scroller = page.locator('.pdf-scroller')
  await scroller.evaluate((el, number) => {
    const target = el.querySelectorAll('.pdf-page')[number - 1]
    el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top
  }, n)
  // The visible paper (not a page number set through React internals) is the test's oracle.
  await expect
    .poll(() =>
      scroller.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const target = Array.from(el.querySelectorAll('.pdf-page')).find((paper) => {
          const bounds = paper.getBoundingClientRect()
          return (
            bounds.top <= rect.top + rect.height / 2 && bounds.bottom >= rect.top + rect.height / 2
          )
        })
        return target?.getAttribute('aria-label')
      }),
    )
    .toBe(`第 ${n} 页`)
  await expect
    .poll(() =>
      page
        .locator('.pdf-page canvas')
        .nth(n - 1)
        .evaluate((c: HTMLCanvasElement) => c.height),
    )
    .toBeGreaterThan(300)
}

async function bitmapHash(page: Page, index: number) {
  const pixels = await page
    .locator('.pdf-page canvas')
    .nth(index)
    .evaluate((c: HTMLCanvasElement) => c.toDataURL())
  return createHash('sha256').update(pixels).digest('hex')
}

async function translateSecondPage(page: Page, mobile = false) {
  await viewPage(page, 2)
  if (mobile) await page.getByRole('button', { name: '查看译文', exact: true }).click()
  await expect(page.getByRole('heading', { name: /第 2 页.*中文译文/ })).toBeVisible()
  await page.getByRole('button', { name: '翻译本页', exact: true }).click()
  await expect(page.getByText(translated, { exact: true })).toBeVisible()
}

async function dockHeight(page: Page) {
  return page
    .getByRole('region', { name: '论文问答', exact: true })
    .evaluate((el) => el.getBoundingClientRect().height)
}

// Drag over actual glyphs. Neither the translation nor its paragraph index is supplied by the test to the app.
async function selectPhrase(page: Page, phrase: string) {
  const p = page.getByText(translated, { exact: true })
  await p.scrollIntoViewIfNeeded()
  const rect = await p.evaluate((el, needle) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const at = node.textContent!.indexOf(needle)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + needle.length)
      const r = range.getBoundingClientRect()
      return { left: r.left + 1, right: r.right - 1, y: r.y + r.height / 2 }
    }
    throw new Error('Translation fixture text not found')
  }, phrase)
  await page.mouse.move(rect.left, rect.y)
  await page.mouse.down()
  await page.mouse.move(rect.right, rect.y, { steps: 12 })
  await page.mouse.up()
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe(phrase)
  await page.getByRole('button', { name: '问 AI：选中译文', exact: true }).click()
}

test('desktop bilingual reader keeps both panes while expanding the dock and translating', async ({
  page,
  api,
}, info) => {
  const { calls, digest } = await openReader(page, api, 1440, 'light')
  const before = await geometry(page)
  await translateSecondPage(page)
  expect(calls).toEqual([{ page: 2, source_sha256: digest }])
  const pdf = await bitmapHash(page, 1)
  const input = page.getByPlaceholder('问这篇论文…')
  await capture(page, info, 'translation-collapsed')
  await input.fill(draft)
  const compact = await dockHeight(page)
  await page.getByRole('button', { name: '展开对话', exact: true }).click()
  const expanded = await dockHeight(page)
  expect(expanded).toBeGreaterThan(compact)
  expect(expanded / before.right.height).toBeGreaterThan(0.24)
  expect(expanded / before.right.height).toBeLessThan(0.47)
  const divider = page.getByRole('separator', { name: '调整对话高度', exact: true })
  await divider.focus()
  await divider.press('ArrowUp')
  await expect(divider).toHaveAttribute('aria-valuenow', '41')
  await expect.poll(() => dockHeight(page)).toBeGreaterThan(expanded)
  await page.getByRole('button', { name: '放大对话', exact: true }).click()
  await expect.poll(() => dockHeight(page)).toBeGreaterThan(expanded + 48)
  await expect(input).toHaveValue(draft)
  await page.getByRole('button', { name: '收起对话', exact: true }).click()
  await expect.poll(() => dockHeight(page)).toBeCloseTo(compact, 0)
  const after = await geometry(page)
  expect(after.paper).toEqual(before.paper)
  expect(after.columns).toBe(before.columns)
  expect(after.gap).toBe(before.gap)
  expect(await bitmapHash(page, 1)).toBe(pdf)
  await viewPage(page, 1)
  await viewPage(page, 2)
  await expect(page.getByText(translated, { exact: true })).toBeVisible()
  expect(calls).toHaveLength(1)
  expect(api.posts).toEqual([])
})

test('a pinned excerpt and a pending answer retain the original page on the real QA stream', async ({
  page,
  api,
}, info) => {
  const { digest } = await openReader(page, api, 1440, 'light')
  await translateSecondPage(page)
  const input = page.getByPlaceholder('问这篇论文…')
  const selection = '观察时间'
  await selectPhrase(page, selection)
  await expect(page.getByRole('button', { name: '清除选段' })).toBeVisible()
  await input.fill('为什么要一并记下时间和地点？')
  // An explicitly pinned excerpt is not silently rebound to the page reached while editing.
  await viewPage(page, 1)
  await expect(page.getByRole('heading', { name: /第 1 页.*中文译文/ })).toBeVisible()
  await viewPage(page, 2)
  await capture(page, info, 'selected-draft')
  await viewPage(page, 1)
  await page.getByRole('button', { name: '提问', exact: true }).click()
  await expect(page.getByRole('button', { name: '收起对话', exact: true })).toBeVisible()
  await expect(page.getByText('受控流式片段，尚未完成。', { exact: true })).toBeVisible()
  const post = api.posts.filter((p) => p.path.endsWith('/messages/stream'))
  expect(post).toHaveLength(1)
  expect(post[0].body.reader_context).toEqual({
    document_id: documentId,
    source_sha256: digest,
    page: 2,
    paragraph_index: 4,
    layout_sha256: createHash('sha256').update('controlled-layout:2').digest('hex'),
    selected_translation: selection,
  })
  await viewPage(page, 2)
  await viewPage(page, 1)
  // Complete only after the visible paper changed *after* dispatch; do not use a synchronous synthetic answer.
  finishNotebookAnswer(
    api,
    String(post[0].body.request_id),
    '两者共同标记这次观察，方便复访时找到对应记录。',
  )
  const turn = page.getByRole('article', { name: '第 1 轮问答' })
  await expect(turn).toContainText('方便复访')
  await expect(turn).toContainText(/本轮参考[：:]\s*第\s*2\s*页/)
  await expect(page.getByRole('heading', { name: /第 1 页.*中文译文/ })).toBeVisible()
  await viewPage(page, 2)
  await capture(page, info, 'qa-expanded')
  await page.getByRole('button', { name: '放大对话', exact: true }).click()
  await capture(page, info, 'qa-large')
  await info.attach('submitted-context', {
    contentType: 'application/json',
    body: JSON.stringify(post[0].body.reader_context),
  })
})

function finishNotebookAnswer(api: ControlledApi, id: string, text: string) {
  // The notebook is unrelated to the generic CASSI answer in the base stream fixture.
  const record = api.messages.find((m) => m.request_id === id)
  if (!record) throw new Error('Missing dispatched notebook request')
  Object.assign(record, { citations: [], evidence: [] })
  api.finishStream(id, text)
}

test.describe('touchscreen', () => {
  test.use({ hasTouch: true, isMobile: true })
  test('mobile origin and translation share the question drawer, current page and draft', async ({
    page,
    api,
  }, info) => {
    const { digest, calls } = await openReader(page, api, 390, 'dark')
    const original = page.getByRole('button', { name: '查看原文', exact: true }),
      chinese = page.getByRole('button', { name: '查看译文', exact: true })
    const input = page.getByPlaceholder('问这篇论文…')
    await expect(page.locator('.pdf-scroller')).toBeInViewport()
    await translateSecondPage(page, true)
    await capture(page, info, 'translation-collapsed')
    await page.getByRole('button', { name: '问 AI：第 5 段', exact: true }).click()
    await expect(page.getByRole('button', { name: '清除选段' })).toBeVisible()
    await page.getByRole('button', { name: '清除选段' }).click()
    await input.fill(draft)
    for (const side of [original, chinese]) {
      await side.click()
      await expect(input).toBeInViewport()
      await expect(input).toHaveValue(draft)
      await page.getByRole('button', { name: '展开对话', exact: true }).click()
      const fraction = (await dockHeight(page)) / 844
      expect(fraction).toBeGreaterThan(0.3)
      expect(fraction).toBeLessThan(0.76)
      await page.getByRole('button', { name: '收起对话', exact: true }).click()
    }
    await expect(page.getByRole('heading', { name: /第 2 页.*中文译文/ })).toBeVisible()
    await original.click()
    // No selected text: a draft typed on page 2 uses the actual page at submission (now page 1).
    await viewPage(page, 1)
    await input.fill('这页建议如何记录地点？')
    await page.getByRole('button', { name: '提问', exact: true }).click()
    await expect(page.getByText('受控流式片段，尚未完成。', { exact: true })).toBeVisible()
    const post = api.posts.find((p) => p.path.endsWith('/messages/stream'))!
    expect(post.body.reader_context).toMatchObject({
      document_id: documentId,
      source_sha256: digest,
      page: 1,
    })
    const context = post.body.reader_context as {
      selected_translation?: string | null
      paragraph_index?: number | null
    }
    expect(context.selected_translation ?? null).toBeNull()
    expect(context.paragraph_index ?? null).toBeNull()
    await viewPage(page, 2)
    finishNotebookAnswer(
      api,
      String(post.body.request_id),
      '先记日期和地点，并给每次观察使用同一记录格式。',
    )
    const turn = page.getByRole('article', { name: '第 1 轮问答' })
    await expect(turn).toContainText(/本轮参考[：:]\s*第\s*1\s*页/)
    await capture(page, info, 'origin-with-drawer')
    await chinese.click()
    await expect(page.getByRole('heading', { name: /第 2 页.*中文译文/ })).toBeVisible()
    await capture(page, info, 'qa-expanded')
    expect(calls.map((c) => c.page)).toEqual([2])
  })
})
