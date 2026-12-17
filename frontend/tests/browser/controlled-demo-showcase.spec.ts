import path from 'node:path'
import { test, expect } from './fixtures'

const shotDir = process.env.DR_CAPTURE_SHOWCASE_SHOTS

async function maybeShot(page: import('@playwright/test').Page, name: string) {
  if (!shotDir) return
  await page.screenshot({ path: path.join(shotDir, name), fullPage: false })
}

test.describe('Pure 100dvh /welcome frontispiece, 3-Stage Flagship /demo & Guided /demo/:slug workbench', () => {
  test('renders pure single-screen /welcome, opens 3-stage /demo showcase, and unifies single masthead for authenticated visitors', async ({
    page,
    api,
  }) => {
    api.role = null
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
    })

    // 1. /welcome is a pure single-screen 100dvh frontispiece (no scrollable 5-act tail)
    await page.goto('/welcome')
    const welcome = page.getByTestId('welcome')
    await expect(welcome).toBeVisible()
    await expect(welcome).not.toHaveClass(/is-scrollable/)
    await expect(page.locator('#act-citation')).toHaveCount(0)
    await maybeShot(page, '01-welcome-frontispiece-light.png')

    // LoginGate escape button routes cleanly to /demo
    await welcome.getByRole('button', { name: /进入工作台/ }).click()
    const escapeBtn = page.getByRole('button', { name: /免登录浏览公开示范展厅/ })
    await expect(escapeBtn).toBeVisible()
    await escapeBtn.click()
    await page.waitForURL('**/demo')

    // Direct showcase CTA from /welcome ("探索实证展厅") also enters /demo
    await page.goto('/welcome')
    const exploreCta = welcome
      .getByRole('link', { name: /探索实证展厅/ })
      .or(welcome.getByRole('button', { name: /探索实证展厅/ }))
      .first()
    await expect(exploreCta).toBeVisible()
    await exploreCta.click()
    await page.waitForURL('**/demo')

    // 2. Stage 1: Verbatim & Conflict Loupe (#demo-stage-loupe)
    const stage1 = page.locator('#demo-stage-loupe')
    await expect(stage1).toBeVisible()
    await expect(stage1).toContainText('Single disperser design')
    await stage1.getByRole('button', { name: /\[4\]/ }).first().click()
    await expect(stage1.locator('.demo-conflict-split')).toBeVisible()
    await expect(stage1).toContainText('bird')
    await maybeShot(page, '02-demo-stage1-loupe-light.png')

    // 3. Stage 2: Interactive Multi-Agent DAG Sandbox + Proof-Chain Ledger (#demo-stage-dag)
    const stage2 = page.locator('#demo-stage-dag')
    await stage2.scrollIntoViewIfNeeded()
    await expect(stage2).toBeVisible()
    await stage2.locator('.demo-dag-node').first().click()
    await expect(stage2.locator('.demo-dag-inspector')).toBeVisible()
    await expect(stage2.locator('.demo-dag-inspector')).toContainText('90/110 (81.8%)')
    await expect(
      stage2.getByRole('region', { name: '工程防线与离线红队实证账本' }),
    ).toContainText('20/20 · 13/13')
    await maybeShot(page, '03-demo-stage2-dag-light.png')

    // 4. Stage 3: 5-Modality Artifacts Studio (#demo-stage-studio)
    const stage3 = page.locator('#demo-stage-studio')
    await stage3.scrollIntoViewIfNeeded()
    await expect(stage3).toBeVisible()
    await stage3.getByRole('button', { name: /第\s*2\s*页/ }).first().click()
    await expect(stage3).toContainText('DAUHST')

    await stage3
      .getByRole('button', { name: /组会|分歧|深度展开组会汇报/ })
      .first()
      .click()
    await expect(stage3.locator('.demo-slide-canvas')).toBeVisible()
    await expect(stage3.locator('.demo-slide-thumbs')).toBeVisible()
    await maybeShot(page, '04-demo-stage3-studio-light.png')

    // 5. Authenticated visitor (admin) sees ONLY ONE masthead and template handoff CTA
    api.role = 'admin'
    await page.goto('/demo')
    await expect(page.locator('.demo-masthead')).toHaveCount(1)
    await expect(page.locator('.editorial-masthead')).toHaveCount(0)
    await expect(page.locator('.demo-masthead')).toContainText('以此立题进工作台')
    await maybeShot(page, '05-demo-authed-single-masthead.png')
  })

  test('auto-focuses bound citation on /demo/:slug initial load, drives guided hotspot bar, toggles dark theme, and views conflicts & mindmap', async ({
    page,
    api,
  }) => {
    api.role = null
    await page.setViewportSize({ width: 1440, height: 900 })

    // Direct anonymous entry to /demo/cassi-review -> auto-focuses bound verified citation without manual click
    await page.goto('/demo/cassi-review')
    await page.evaluate(() => localStorage.setItem('sr_theme', 'light'))
    await page.reload()
    await expect(
      page.getByRole('heading', { name: /面向编码孔径快照光谱成像的深度学习重建方法综述/ }),
    ).toBeVisible()
    await expect(page.locator('.demo-manuscript')).toBeVisible()

    const evidencePanel = page.locator('.demo-rail #evidence-panel')
    await expect(evidencePanel).toBeVisible()
    await expect(evidencePanel).not.toContainText('未绑定依据')

    // Guided hotspot bar ("开卷体验热区") keeps #evidence-panel open after jumping
    const hotspotBar = page.locator('.demo-hotspot-bar')
    await expect(hotspotBar).toContainText('开卷体验热区')
    await hotspotBar
      .getByRole('button', { name: /跳至跨文献分歧告警|查看结构化对比章节/ })
      .click()
    await expect(evidencePanel).toBeVisible()
    await expect(evidencePanel).not.toContainText('未绑定依据')
    await maybeShot(page, '06-demo-detail-cassi-light.png')

    // Toggle dark theme in DemoMasthead without closing #evidence-panel
    await page.getByRole('button', { name: '切换到暗色暖炭主题' }).first().click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(evidencePanel).toBeVisible()
    await maybeShot(page, '07-demo-detail-cassi-dark.png')

    // Honest needs_review slides run (/demo/cassi-slides) + conflict hotspot
    await page.goto('/demo/cassi-slides')
    await expect(page.locator('.demo-detail-head')).toContainText('待复核')
    await expect(page.locator('.demo-rail #evidence-panel')).toBeVisible()
    await expect(page.locator('.demo-rail #evidence-panel')).not.toContainText('未绑定依据')
    await page
      .locator('.demo-hotspot-bar')
      .getByRole('button', { name: /跳至跨文献分歧告警/ })
      .click()
    await expect(page.locator('a[download*="PPTX"], a[href$=".pptx"]').first()).toBeVisible()

    // Mindmap run (/demo/csi-mindmap) -> switch to mindmap gallery via hotspot bar
    await page.goto('/demo/csi-mindmap')
    await page
      .locator('.demo-hotspot-bar')
      .getByRole('button', { name: /展开全景思维导图/ })
      .click()
    await expect(page.locator('.demo-mindmap-grid img').first()).toBeVisible()
    await maybeShot(page, '08-demo-mindmap-dark.png')
  })

  test('renders read-only /demo/dauhst-reading/read bilingual PDF vector crop sandbox with hotspot jumps and zero horizontal overflow', async ({
    page,
    api,
  }) => {
    api.role = null
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
    })

    await page.goto('/demo/dauhst-reading')
    const openSandboxLink = page
      .locator('.demo-detail-actions')
      .getByRole('link', { name: /开启双语 PDF 原页对勘台/ })
    await expect(openSandboxLink).toBeVisible()
    await openSandboxLink.click()
    await page.waitForURL('**/demo/dauhst-reading/read')

    // Left static vector PDF canvas & right seeded Chinese translation + 2x HiDPI vector crop render cleanly
    await expect(page.getByText('共 4 页')).toBeVisible()
    await expect
      .poll(() =>
        page
          .locator('.pdf-page-shell canvas')
          .first()
          .evaluate((c: HTMLCanvasElement) => c.width),
      )
      .toBeGreaterThan(200)

    await expect(
      page.getByText('面向光谱压缩成像的退化感知展开半洗牌 Transformer（DAUHST）'),
    ).toBeVisible()

    const hotspotBar = page.getByRole('region', { name: '开卷双语对勘热区' })
    await hotspotBar
      .getByRole('button', { name: /① p\.1 性能-参数总览图/ })
      .click()
    await expect(page.locator('.bilingual-block.is-figure.is-pinned')).toBeVisible()
    await expect
      .poll(() =>
        page
          .locator('.pdf-crop-canvas')
          .first()
          .evaluate((c: HTMLCanvasElement) => c.width),
      )
      .toBeGreaterThan(100)

    // Hotspot ③ jumps to page 4 and pins Table 1 KAIST 10-scene quantitative benchmark vector crop
    await hotspotBar
      .getByRole('button', { name: /③ p\.4 KAIST 10 场景定量三线表/ })
      .click()
    await expect(page.locator('.bilingual-page-pill')).toContainText('第 4 / 4 页')
    await expect(
      page.getByText(/表 1：DAUHST 与现有最优（SOTA）方法在 10 个仿真场景/),
    ).toBeVisible()
    await expect(page.locator('.bilingual-block.is-table.is-pinned')).toBeVisible()
    await expect
      .poll(() =>
        page
          .locator('.bilingual-block.is-table .pdf-crop-canvas')
          .first()
          .evaluate((c: HTMLCanvasElement) => c.width),
      )
      .toBeGreaterThan(100)

    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    expect(desktopOverflow).toBeLessThanOrEqual(1)
    await maybeShot(page, '10-demo-dauhst-bilingual-reader.png')
  })

  test('has zero horizontal overflow on 390x844 mobile across /welcome, /demo, /demo/cassi-review, and /demo/dauhst-reading/read', async ({
    page,
    api,
  }) => {
    api.role = null
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
    })

    for (const route of ['/welcome', '/demo', '/demo/cassi-review', '/demo/dauhst-reading/read']) {
      await page.goto(route)
      if (route === '/welcome') {
        await expect(page.getByTestId('welcome')).toBeVisible()
        await expect(page.locator('#act-citation')).toHaveCount(0)
      } else if (route === '/demo') {
        await expect(page.locator('#demo-stage-loupe')).toBeVisible()
        await expect(page.locator('#demo-stage-studio')).toBeVisible()
      } else if (route === '/demo/dauhst-reading/read') {
        await expect(page.getByText('共 4 页')).toBeVisible()
        await page.getByRole('button', { name: '对照译文', exact: true }).first().click()
        await expect(
          page.getByText('面向光谱压缩成像的退化感知展开半洗牌 Transformer（DAUHST）'),
        ).toBeVisible()
      } else {
        await expect(page.locator('.demo-manuscript')).toBeVisible()
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      )
      expect(overflow, `Horizontal overflow on ${route}`).toBeLessThanOrEqual(1)
    }
    await maybeShot(page, '09-demo-detail-mobile-390.png')
  })
})
