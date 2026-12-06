import { assertNoPageOverflow, expect, test } from './fixtures'
import {
  DOCUMENT_ID,
  READER_API,
  openFocusedReader,
  rotatedTablePdf,
} from './readerFixtures'

// Exact normalized boxes extracted from `rotatedTablePdf()` by backend
// `deep_research.workbench.translation_page.page_layout_blocks(..., 1)`
// after BE-READ-04 rotation_matrix normalization (rotated page 770 x 568).
const ROTATED_PAGE_BLOCKS = [
  {
    index: 0,
    kind: 'heading',
    column: 'left',
    box: [0.8732, 0.1021, 0.9095, 0.4243] as [number, number, number, number],
    text: 'Rotated Table Heading',
    translated: '横排表格标题',
    verbatim: false,
  },
  {
    index: 1,
    kind: 'table',
    column: 'full',
    box: [0.5713, 0.1162, 0.6085, 0.7113] as [number, number, number, number],
    text: 'Metric\nBaseline\nProposed',
    translated: '',
    verbatim: true,
  },
  {
    index: 2,
    kind: 'caption',
    column: 'left',
    box: [0.4408, 0.1021, 0.4637, 0.4862] as [number, number, number, number],
    text: 'Table 1. Rotated landscape evaluation summary.',
    translated: '表 1. 横排实验汇总结果。',
    verbatim: false,
  },
]

function overlapRatio(
  syncBox: { x: number; y: number; width: number; height: number },
  targetBox: { x: number; y: number; width: number; height: number },
): number {
  const x0 = Math.max(syncBox.x, targetBox.x)
  const y0 = Math.max(syncBox.y, targetBox.y)
  const x1 = Math.min(syncBox.x + syncBox.width, targetBox.x + targetBox.width)
  const y1 = Math.min(syncBox.y + syncBox.height, targetBox.y + targetBox.height)
  const interW = Math.max(0, x1 - x0)
  const interH = Math.max(0, y1 - y0)
  const interArea = interW * interH
  const targetArea = Math.max(1e-6, targetBox.width * targetBox.height)
  return interArea / targetArea
}

test('rotated /Rotate 90 page aligns sync box (>50% text-layer overlap) and renders crop canvas', async ({
  page,
  api,
}) => {
  await openFocusedReader(page, api, 1440, {
    rawPdf: rotatedTablePdf(),
    expectedPages: 1,
  })

  // Confirm the rendered page is landscape (width > height) after pdf.js applies /Rotate 90
  const pageBox = await page.locator('.pdf-page').first().boundingBox()
  expect(pageBox).not.toBeNull()
  expect(pageBox!.width).toBeGreaterThan(pageBox!.height)

  await page.route(`**${READER_API}/${DOCUMENT_ID}/translation`, async (route) => {
    const body = route.request().postDataJSON() as { page: number; source_sha256: string }
    await route.fulfill({
      json: {
        page: body.page,
        total_pages: 1,
        source_sha256: body.source_sha256,
        layout_digest: 'r'.repeat(64),
        cached: false,
        blocks: ROTATED_PAGE_BLOCKS,
      },
    })
  })

  await page.getByRole('button', { name: '翻译第 1 页' }).first().click()
  await expect(page.getByText('横排表格标题')).toBeVisible()
  await expect(page.getByText('表 1. 横排实验汇总结果。')).toBeVisible()

  // Wait for rotated table region crop canvas to finish rendering
  await expect
    .poll(() =>
      page
        .locator('.pdf-crop-canvas')
        .first()
        .evaluate((c: HTMLCanvasElement) => Math.max(c.width, c.height)),
    )
    .toBeGreaterThan(80)

  // Pin the rotated table block and verify .pdf-sync-box overlaps the rotated table header text spans (>50%)
  const tableBlock = page.getByRole('article', { name: /表格\s+原页版式保真/ })
  await tableBlock.hover()
  await tableBlock.getByRole('button', { name: '定位' }).click()
  const syncBox = page.locator('.pdf-sync-box.is-pin')
  await expect(syncBox).toBeVisible()

  // Wait for selectable text spans on the rotated page
  const metricSpan = page
    .locator('.pdf-page')
    .first()
    .locator('.pdf-selectable-text span')
    .filter({ hasText: /Metric/ })
    .first()
  const proposedSpan = page
    .locator('.pdf-page')
    .first()
    .locator('.pdf-selectable-text span')
    .filter({ hasText: /Proposed/ })
    .first()
  await expect(metricSpan).toBeVisible()
  await expect(proposedSpan).toBeVisible()

  const syncRect = (await syncBox.boundingBox())!
  const metricRect = (await metricSpan.boundingBox())!
  const proposedRect = (await proposedSpan.boundingBox())!

  expect(overlapRatio(syncRect, metricRect)).toBeGreaterThan(0.5)
  expect(overlapRatio(syncRect, proposedRect)).toBeGreaterThan(0.5)

  // Also verify heading sync box overlaps the rotated heading span (>50%)
  const headingBlock = page.getByRole('article', { name: /横排表格标题/ })
  await headingBlock.hover()
  await headingBlock.getByRole('button', { name: '定位' }).click()
  const headingSyncRect = (await syncBox.boundingBox())!
  const headingSpan = page
    .locator('.pdf-page')
    .first()
    .locator('.pdf-selectable-text span')
    .filter({ hasText: /Rotated Table Heading/ })
    .first()
  const headingRect = (await headingSpan.boundingBox())!
  expect(overlapRatio(headingSyncRect, headingRect)).toBeGreaterThan(0.5)

  await assertNoPageOverflow(page)
})
