import { createHash } from 'node:crypto'
import { assertNoPageOverflow, expect, test } from './fixtures'
import {
  DOCUMENT_ID,
  READER_API,
  expectExplicitBilingualReady,
  notebookPdf,
  openFocusedReader,
  sampleTranslationReply,
  viewPage,
} from './readerFixtures'

test('1. uploaded reader translates a page via /api/reader/uploads/{id}/translation and renders blocks', async ({
  page,
  api,
}) => {
  api.role = 'researcher'
  await page.setViewportSize({ width: 1440, height: 900 })
  const raw = notebookPdf()
  const digest = createHash('sha256').update(raw).digest('hex')
  const id = digest.slice(0, 24)
  const translateRequests: Array<{ page: number; source_sha256: string; force?: boolean }> = []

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
  await page.route(`**/api/reader/uploads/${id}/translation`, async (route) => {
    const body = route.request().postDataJSON() as {
      page: number
      source_sha256: string
      force?: boolean
    }
    translateRequests.push(body)
    await route.fulfill({ json: sampleTranslationReply(body.page, body.source_sha256) })
  })

  await page.goto('/?template=paperRead')
  await page
    .getByLabel('上传附件')
    .setInputFiles({ name: 'field-study.pdf', mimeType: 'application/pdf', buffer: raw })
  await page.getByRole('button', { name: '双栏精读（免建任务）', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'PDF 阅读器', exact: true })).toBeVisible()
  await expectExplicitBilingualReady(page)

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  await expect(page.getByText('撰写田野观察记录')).toBeVisible()
  await expect(page.getByText('首先写明日期与地点，并将观察记录保留在同一页内。')).toBeVisible()
  await expect
    .poll(() =>
      page
        .locator('.pdf-crop-canvas')
        .first()
        .evaluate((c: HTMLCanvasElement) => c.width),
    )
    .toBeGreaterThan(100)
  expect(translateRequests).toEqual([{ page: 1, source_sha256: digest, force: false }])
  await assertNoPageOverflow(page)
})

test('2. switching between uploaded PDFs never shows the previous document translation; reload reopens the selected PDF', async ({
  page,
  api,
}) => {
  api.role = 'researcher'
  await page.setViewportSize({ width: 1440, height: 900 })
  const rawA = notebookPdf('default')
  const rawB = notebookPdf('alt')
  const shaA = createHash('sha256').update(rawA).digest('hex')
  const shaB = createHash('sha256').update(rawB).digest('hex')
  const idA = shaA.slice(0, 24)
  const idB = shaB.slice(0, 24)

  await page.route('**/api/attachments/file?*', (route) => {
    const url = new URL(route.request().url())
    const filename = url.searchParams.get('filename') || 'first.pdf'
    const isSecond = filename.includes('second')
    const id = isSecond ? idB : idA
    return route.fulfill({
      status: 201,
      json: {
        attachment: { id, filename, kind: 'pdf', stored: true },
        summary: {
          id,
          filename,
          kind: 'pdf',
          direct_read: true,
          chunk_count: 2,
          sections: [],
        },
      },
    })
  })
  await page.route(`**/api/reader/uploads/${idA}/pdf`, (route) =>
    route.fulfill({ contentType: 'application/pdf', body: rawA }),
  )
  await page.route(`**/api/reader/uploads/${idB}/pdf`, (route) =>
    route.fulfill({ contentType: 'application/pdf', body: rawB }),
  )
  await page.route(`**/api/reader/uploads/${idA}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string }
    await route.fulfill({
      json: sampleTranslationReply(body.page, body.source_sha256, { titlePrefix: '文档甲：' }),
    })
  })
  await page.route(`**/api/reader/uploads/${idB}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string }
    await route.fulfill({
      json: sampleTranslationReply(body.page, body.source_sha256, { titlePrefix: '文档乙：' }),
    })
  })

  await page.goto('/?template=paperRead')
  await page
    .getByLabel('上传附件')
    .setInputFiles([
      { name: 'first.pdf', mimeType: 'application/pdf', buffer: rawA },
      { name: 'second.pdf', mimeType: 'application/pdf', buffer: rawB },
    ])
  await expect(page.locator('.attach-item.is-ready')).toHaveCount(2)
  await page.getByRole('button', { name: '双栏精读（免建任务）', exact: true }).click()

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  await expect(page.getByText('文档甲：撰写田野观察记录')).toBeVisible()

  // Switch to second uploaded PDF
  await page.locator('.upload-reader-doc-select .ui-select-trigger').click()
  await page.getByRole('option', { name: 'second.pdf', exact: true }).click()
  await expect(page.getByText('文档甲：撰写田野观察记录')).not.toBeVisible()
  await expectExplicitBilingualReady(page)

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  await expect(page.getByText('文档乙：撰写田野观察记录')).toBeVisible()

  // Reloading keeps the selected second PDF open (URL query ?read=idB)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'PDF 阅读器', exact: true })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('read')).toBe(idB)
  await expect(page.locator('.pdf-toolbar-count')).toHaveText('共 2 页')
})

test('3. a late translation reply after scrolling does not replace the visible page', async ({
  page,
  api,
}) => {
  await openFocusedReader(page, api, 1440)
  await expectExplicitBilingualReady(page)

  let releasePageOne!: () => void
  const pageOneGate = new Promise<void>((resolve) => {
    releasePageOne = resolve
  })
  let requestCount = 0

  await page.route(`**${READER_API}/${DOCUMENT_ID}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string }
    requestCount += 1
    if (body.page === 1) {
      await pageOneGate
    }
    await route.fulfill({
      json: sampleTranslationReply(body.page, body.source_sha256, {
        titlePrefix: `P${body.page}-`,
      }),
    })
  })

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  await expect(page.getByText(/正在提取第 1 页版面结构/)).toBeVisible()

  // Scroll to page 2 while page 1 is still in flight
  await viewPage(page, 2)
  await expect(page.getByText('第 1 页翻译中…')).toBeVisible()
  await expect(page.getByRole('button', { name: /翻译第 2 页/ }).first()).toBeDisabled()

  // Release page 1 late response -> page 2 must NOT be replaced by page 1 translation
  releasePageOne()
  await expect(page.getByText('第 1 页翻译中…')).not.toBeVisible()
  await expect(page.getByText('P1-撰写田野观察记录')).not.toBeVisible()
  await expect(page.getByText('第 2 页尚未翻译')).toBeVisible()

  // Scrolling back to page 1 renders the cached translation with zero extra requests
  await viewPage(page, 1)
  await expect(page.getByText('P1-撰写田野观察记录')).toBeVisible()
  expect(requestCount).toBe(1)
})

test('4. report tab round trip keeps translated pages without another request', async ({
  page,
  api,
}) => {
  await openFocusedReader(page, api, 1440, {
    reportMarkdown: '## 精读报告总览\n\n本论文记录了两次田野观察方法。',
  })
  let requestCount = 0
  await page.route(`**${READER_API}/${DOCUMENT_ID}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string }
    requestCount += 1
    await route.fulfill({ json: sampleTranslationReply(body.page, body.source_sha256) })
  })

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  await expect(page.getByText('撰写田野观察记录')).toBeVisible()
  expect(requestCount).toBe(1)

  await page.getByRole('tab', { name: '精读报告' }).click()
  await expect(page.getByRole('heading', { name: '精读报告总览' })).toBeVisible()

  await page.getByRole('tab', { name: '原文' }).click()
  await expect(page.getByText('撰写田野观察记录')).toBeVisible()
  expect(requestCount).toBe(1)
})

test('5. dock keyboard resize and enlarge keep the PDF bitmap unchanged', async ({ page, api }) => {
  await openFocusedReader(page, api, 1440)
  const canvas = page.locator('.pdf-page canvas').first()
  const paperBox = await page.locator('.reader-pane').boundingBox()
  const beforeBitmap = createHash('sha256')
    .update(await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL()))
    .digest('hex')

  await page.getByRole('button', { name: '展开对话', exact: true }).click()
  const grip = page.getByRole('separator', { name: '调整对话高度' })
  await expect(grip).toHaveAttribute('aria-valuenow', '36')
  await grip.focus()
  await page.keyboard.press('ArrowUp')
  await expect(grip).toHaveAttribute('aria-valuenow', '41')

  await page.getByRole('button', { name: '放大对话', exact: true }).click()
  await expect(page.getByRole('button', { name: '还原高度', exact: true })).toBeVisible()

  expect(await page.locator('.reader-pane').boundingBox()).toEqual(paperBox)
  const afterBitmap = createHash('sha256')
    .update(await canvas.evaluate((c: HTMLCanvasElement) => c.toDataURL()))
    .digest('hex')
  expect(afterBitmap).toBe(beforeBitmap)
})

test('6. block ask via keyboard sends paragraph_index + layout_sha256, and selected_translation only when <= 1000 code points', async ({
  page,
  api,
}) => {
  const { digest } = await openFocusedReader(page, api, 1440)
  const layoutDigest = 'e'.repeat(64)
  await page.route(`**${READER_API}/${DOCUMENT_ID}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string }
    await route.fulfill({
      json: sampleTranslationReply(body.page, body.source_sha256, {
        includeLongBlock: true,
        layoutDigest,
      }),
    })
  })

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  const normalBlock = page.getByRole('article', { name: /首先写明/ })
  await expect(normalBlock).toBeVisible()

  // Trigger block ask with keyboard Enter
  const normalAskBtn = normalBlock.getByRole('button', { name: '提问' })
  await normalAskBtn.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.reader-selection-chip')).toContainText('引用：第 1 页 · 正文第 1 段')

  const input = page.getByPlaceholder('问这篇论文…')
  await input.fill('第一段要求如何记录？')
  await page.locator('form.reader-composer').getByRole('button', { name: '提问' }).click()
  await expect(page.getByText('受控流式片段，尚未完成。', { exact: true })).toBeVisible()

  const firstPost = api.posts.find((p) => p.path.endsWith('/messages/stream'))
  expect(firstPost?.body.reader_context).toEqual({
    document_id: DOCUMENT_ID,
    source_sha256: digest,
    page: 1,
    paragraph_index: 1,
    layout_sha256: layoutDigest,
    selected_translation: '首先写明日期与地点，并将观察记录保留在同一页内。',
  })
  api.finishStream(String(firstPost?.body.request_id), '第一段要求先记录日期与地点。')
  await expect(page.getByText('第一段要求先记录日期与地点。')).toBeVisible()

  // Now ask the >1000 code point block via keyboard Enter
  const longBlock = page.getByRole('article', { name: /长{10}/ })
  const longAskBtn = longBlock.getByRole('button', { name: '提问' })
  await longAskBtn.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.reader-selection-chip')).toContainText('引用：第 1 页 · 正文第 2 段')

  await input.fill('这段长文讲了什么？')
  await page.locator('form.reader-composer').getByRole('button', { name: '提问' }).click()
  await expect
    .poll(() => api.posts.filter((p) => p.path.endsWith('/messages/stream')).length)
    .toBe(2)

  const secondPost = api.posts.filter((p) => p.path.endsWith('/messages/stream'))[1]
  expect(secondPost?.body.reader_context).toEqual({
    document_id: DOCUMENT_ID,
    source_sha256: digest,
    page: 1,
    paragraph_index: 3,
    layout_sha256: layoutDigest,
  })
  expect(secondPost?.body.reader_context).not.toHaveProperty('selected_translation')
  api.finishStream(String(secondPost?.body.request_id), '已按原文定位回答。')
})

test('7. exact sentence selection asks with selected_translation and rejects cross-block selection', async ({
  page,
  api,
}) => {
  const { digest } = await openFocusedReader(page, api, 1440)
  await page.route(`**${READER_API}/${DOCUMENT_ID}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string }
    await route.fulfill({ json: sampleTranslationReply(body.page, body.source_sha256) })
  })

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  const proseBlock = page.getByRole('article', { name: /首先写明/ })
  await expect(proseBlock).toBeVisible()

  // Select exact phrase '观察记录' inside the prose block
  await proseBlock.locator('.bilingual-zh').evaluate((el) => {
    const textNode = el.firstChild
    if (!textNode || !textNode.textContent) throw new Error('missing text node')
    const start = textNode.textContent.indexOf('观察记录')
    const range = document.createRange()
    range.setStart(textNode, start)
    range.setEnd(textNode, start + '观察记录'.length)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })

  const askPhraseBtn = proseBlock.getByRole('button', { name: '问选句' })
  await expect(askPhraseBtn).toBeVisible()
  await askPhraseBtn.click()

  await expect(page.locator('.reader-selection-chip')).toContainText('引用：第 1 页 · 正文第 1 段')
  await expect(page.locator('.reader-pinned-text')).toHaveText('「观察记录」')

  await page.getByPlaceholder('问这篇论文…').fill('这里说的观察记录指什么？')
  await page.locator('form.reader-composer').getByRole('button', { name: '提问' }).click()
  await expect
    .poll(() => api.posts.filter((p) => p.path.endsWith('/messages/stream')).length)
    .toBe(1)

  const post = api.posts.find((p) => p.path.endsWith('/messages/stream'))
  expect(post?.body.reader_context).toEqual({
    document_id: DOCUMENT_ID,
    source_sha256: digest,
    page: 1,
    paragraph_index: 1,
    layout_sha256: 'c'.repeat(64),
    selected_translation: '观察记录',
  })
  api.finishStream(String(post?.body.request_id), '指每次采样时的现场记录。')

  // Cross-block selection surfaces guidance
  await page.locator('.bilingual-sheet').evaluate((sheet) => {
    const heading = sheet.querySelector('.bilingual-heading')?.firstChild
    const prose = sheet.querySelector('.bilingual-zh')?.firstChild
    if (!heading || !prose) throw new Error('missing nodes')
    const range = document.createRange()
    range.setStart(heading, 0)
    range.setEnd(prose, 4)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
  await expect(page.getByText('请在同一段译文内选择要提问的句子。')).toBeVisible()
})

test('8. touchscreen: translation view keeps reading after tapping a block; locate reveals the PDF; next page works', async ({
  page,
  api,
}) => {
  await openFocusedReader(page, api, 390)
  await page.route(`**${READER_API}/${DOCUMENT_ID}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string }
    await route.fulfill({ json: sampleTranslationReply(body.page, body.source_sha256) })
  })

  // Switch to translation view on 390px
  await page.getByRole('button', { name: '对照译文', exact: true }).click()
  await expect(page.locator('.bilingual-pane')).toBeVisible()

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  const proseBlock = page.getByRole('article', { name: /首先写明/ })
  await expect(proseBlock).toBeVisible()

  // Tapping the block body must keep reading in translation view (not jump back to PDF)
  await proseBlock.locator('.bilingual-zh').click()
  await expect(page.locator('.bilingual-pane')).toBeVisible()
  await expect(page.locator('.reader-layout')).toHaveAttribute('data-mobile-view', 'translation')

  // Explicit '定位' switches to PDF view and highlights the sync box
  await proseBlock.getByRole('button', { name: '定位' }).click()
  await expect(page.locator('.pdf-scroller')).toBeVisible()
  await expect(page.locator('.pdf-sync-box.is-pin')).toBeVisible()

  // Switch back to translation view and paginate to page 2
  await page.getByRole('button', { name: '对照译文', exact: true }).click()
  await expect(page.locator('.bilingual-page-pill')).toHaveText('第 1 / 2 页')
  await page.getByRole('button', { name: '下一页' }).click()
  await expect(page.locator('.bilingual-page-pill')).toHaveText('第 2 / 2 页')
  await expect(page.getByRole('button', { name: '下一页' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '上一页' })).toBeEnabled()

  // Switching back to original PDF scrolls page 2 into the viewport center
  await page.getByRole('button', { name: '原版 PDF', exact: true }).click()
  await expect(page.locator('.pdf-scroller')).toBeVisible()
  await expect
    .poll(() =>
      page.locator('.pdf-scroller').evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const target = Array.from(element.querySelectorAll('.pdf-page')).find((paper) => {
          const box = paper.getBoundingClientRect()
          return box.top <= rect.top + rect.height / 2 && box.bottom >= rect.top + rect.height / 2
        })
        return target?.getAttribute('aria-label')
      }),
    )
    .toBe('第 2 页')
  await assertNoPageOverflow(page)
})

test('9. dark theme: PDF page is soft-glared by default', async ({ page, api }) => {
  await page.addInitScript(() => {
    localStorage.setItem('sr_theme', 'dark')
    localStorage.removeItem('sr_reader_soft_glare')
  })
  await openFocusedReader(page, api, 1440)
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
    .toBe('dark')
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.pdfSoftGlare))
    .toBe('true')
  const computedFilter = await page
    .locator('.pdf-page canvas')
    .first()
    .evaluate((canvas) => getComputedStyle(canvas).filter)
  expect(computedFilter).not.toBe('none')
})

test('10. wide PDF mode still allows asking on desktop and is hidden on narrow screens', async ({
  page,
  api,
}) => {
  await openFocusedReader(page, api, 1440)
  await page.getByRole('button', { name: '宽幅原文', exact: true }).click()
  await expect(page.locator('.bilingual-pane')).toBeHidden()

  const input = page.getByPlaceholder('问这篇论文…')
  await expect(input).toBeVisible()
  await expect(input).toBeInViewport()
  await input.fill('宽幅模式下也能提问吗？')
  await page.locator('form.reader-composer').getByRole('button', { name: '提问' }).click()
  await expect(page.getByText('受控流式片段，尚未完成。', { exact: true })).toBeVisible()
  const post = api.posts.find((p) => p.path.endsWith('/messages/stream'))
  expect(post?.body.query).toBe('宽幅模式下也能提问吗？')
  api.finishStream(String(post?.body.request_id), '可以正常提问。')
  await expect(page.getByText('可以正常提问。')).toBeVisible()
  await assertNoPageOverflow(page)

  // Narrow viewport hides the wide-PDF button
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.reader-wide-toggle')).toBeHidden()
})
