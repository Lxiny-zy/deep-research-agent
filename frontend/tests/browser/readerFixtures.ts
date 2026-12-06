import { createHash } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import type { ControlledApi } from './fixtures'

export const READER_PATH = '/runs/controlled-run/read'
export const READER_API = '/api/runs/controlled-run/reader'
export const DOCUMENT_ID = 'paper-0'

function buildPdf(pages: string[], options?: { rotate?: number }): Buffer {
  const rotateEntry = options?.rotate ? ` /Rotate ${options.rotate}` : ''
  const stream = (body: string) =>
    `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}endstream`
  const pageCount = pages.length
  const fontBaseObj = 3 + pageCount
  const streamBaseObj = fontBaseObj + 2
  const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`,
    ...pages.map(
      (_, i) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 568 770]${rotateEntry} /Resources << /Font << /F1 ${fontBaseObj} 0 R /F2 ${fontBaseObj + 1} 0 R >> >> /Contents ${streamBaseObj + i} 0 R >>`,
    ),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold >>',
    ...pages.map((body) => stream(body)),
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

export function notebookPdf(variant: 'default' | 'alt' = 'default'): Buffer {
  const text = (x: number, y: number, size: number, words: string, font = 'F1') =>
    `BT /${font} ${size} Tf ${x} ${y} Td (${words}) Tj ET\n`
  const altTag = variant === 'alt' ? 'ALT ' : ''
  const page = (second: boolean) =>
    `0.12 0.16 0.21 rg\n` +
    text(40, 734, 10, `${altTag}FIELD METHODS    /    READING SAMPLE`, 'F2') +
    `0.40 0.50 0.56 RG 0.8 w 40 721 m 528 721 l S\n` +
    text(
      40,
      665,
      28,
      variant === 'alt'
        ? second
          ? 'Spectral calibration follow-up'
          : 'Spectral archive protocol'
        : second
          ? 'Revisiting a field site'
          : 'Writing a field record',
      'F2',
    ) +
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
  return buildPdf([page(false), page(true)])
}

export function rotatedTablePdf(): Buffer {
  const body =
    '0.12 0.16 0.21 rg\n' +
    'BT /F2 18 Tf 60 680 Td (Rotated Table Heading) Tj ET\n' +
    '0.92 0.94 0.95 rg 60 440 420 28 re f 0.12 0.16 0.21 rg\n' +
    'BT /F2 12 Tf 72 450 Td (Metric) Tj ET\n' +
    'BT /F2 12 Tf 220 450 Td (Baseline) Tj ET\n' +
    'BT /F2 12 Tf 350 450 Td (Proposed) Tj ET\n' +
    'BT /F1 12 Tf 72 418 Td (PSNR) Tj ET\n' +
    'BT /F1 12 Tf 220 418 Td (34.2 dB) Tj ET\n' +
    'BT /F1 12 Tf 350 418 Td (38.9 dB) Tj ET\n' +
    'BT /F1 12 Tf 72 390 Td (SSIM) Tj ET\n' +
    'BT /F1 12 Tf 220 390 Td (0.912) Tj ET\n' +
    'BT /F1 12 Tf 350 390 Td (0.964) Tj ET\n' +
    '0.40 0.50 0.56 RG 0.8 w 60 374 m 480 374 l S\n' +
    'BT /F1 11 Tf 60 344 Td (Table 1. Rotated landscape evaluation summary.) Tj ET\n'
  return buildPdf([body], { rotate: 90 })
}

export async function openFocusedReader(
  page: Page,
  api: ControlledApi,
  width: number,
  options?: {
    rawPdf?: Buffer
    expectedPages?: number
    reportMarkdown?: string
  },
) {
  api.role = 'researcher'
  api.messages = []
  api.conversationTitle = '田野笔记精读'
  const raw = options?.rawPdf ?? notebookPdf()
  const digest = createHash('sha256').update(raw).digest('hex')
  const expectedPages = options?.expectedPages ?? 2
  await page.setViewportSize({ width, height: width < 800 ? 844 : 900 })
  await page.route(`**${READER_API}`, (route) =>
    route.fulfill({
      json: {
        run_id: 'controlled-run',
        status: 'done',
        has_report: Boolean(options?.reportMarkdown),
        can_ask: true,
        documents: [{ id: DOCUMENT_ID, kind: 'paper', title: '田野笔记：两次观察的记录', pdf: true }],
      },
    }),
  )
  if (options?.reportMarkdown) {
    await page.route('**/api/runs/controlled-run', (route) =>
      route.fulfill({
        json: {
          id: 'controlled-run',
          query: '精读受控论文',
          status: 'done',
          results: [],
          report: { markdown: options.reportMarkdown, citations: [] },
        },
      }),
    )
    await page.route('**/api/runs/controlled-run/document*', (route) =>
      route.fulfill({ status: 404, json: { detail: 'No structured document' } }),
    )
  }
  await page.route(`**${READER_API}/${DOCUMENT_ID}/pdf`, (route) =>
    route.fulfill({ contentType: 'application/pdf', body: raw }),
  )
  await page.goto(READER_PATH)
  await expect(page.getByPlaceholder('问这篇论文…')).toBeEnabled()
  await expect(page.locator('.pdf-toolbar-count')).toHaveText(`共 ${expectedPages} 页`)
  await expect
    .poll(() =>
      page
        .locator('.pdf-page canvas')
        .first()
        .evaluate((canvas: HTMLCanvasElement) => canvas.width),
    )
    .toBeGreaterThan(300)
  return { digest, raw }
}

export async function viewPage(page: Page, number: number) {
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

export function expectExplicitBilingualReady(page: Page) {
  return expect(page.getByRole('button', { name: /翻译第 \d+ 页/ }).first()).toBeVisible()
}

export function sampleTranslationReply(
  pageNumber: number,
  sourceSha256: string,
  options?: {
    titlePrefix?: string
    includeLongBlock?: boolean
    layoutDigest?: string
  },
) {
  const prefix = options?.titlePrefix ?? ''
  const blocks = [
    {
      index: 0,
      kind: 'heading',
      column: 'full',
      box: [0.07, 0.1, 0.72, 0.16],
      text: pageNumber === 2 ? 'Revisiting a field site' : 'Writing a field record',
      translated:
        pageNumber === 2
          ? `${prefix}重访田野采样地点`
          : `${prefix}撰写田野观察记录`,
      verbatim: false,
    },
    {
      index: 1,
      kind: 'prose',
      column: 'left',
      box: [0.07, 0.25, 0.48, 0.34],
      text:
        pageNumber === 2
          ? 'The second entry preserves both the time and the location.'
          : 'Write the date and place first. Keep the notes on the same page.',
      translated:
        pageNumber === 2
          ? `${prefix}第二次记录同时保留了观察时间与采样地点。`
          : `${prefix}首先写明日期与地点，并将观察记录保留在同一页内。`,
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
  ]
  if (options?.includeLongBlock) {
    blocks.push({
      index: 3,
      kind: 'prose',
      column: 'right',
      box: [0.52, 0.25, 0.92, 0.36],
      text: 'Extended synthetic paragraph exceeding one thousand characters.',
      translated: '长'.repeat(1200),
      verbatim: false,
    })
  }
  return {
    page: pageNumber,
    total_pages: 2,
    source_sha256: sourceSha256,
    layout_digest: options?.layoutDigest ?? 'c'.repeat(64),
    cached: false,
    blocks,
  }
}
