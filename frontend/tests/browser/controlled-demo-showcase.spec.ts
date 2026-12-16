import path from 'node:path'
import { test, expect } from './fixtures'

const shotDir = process.env.DR_CAPTURE_SHOWCASE_SHOTS

async function maybeShot(page: import('@playwright/test').Page, name: string) {
  if (!shotDir) return
  await page.screenshot({ path: path.join(shotDir, name), fullPage: false })
}

test.describe('Public guest showcase gallery & /demo read-only workbench sandbox', () => {
  test('unauthenticated guest scrolls 5-act showcase on /welcome and opens /demo without key', async ({
    page,
    api,
  }) => {
    api.role = null
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
    })

    await page.goto('/welcome')
    const welcome = page.getByTestId('welcome')
    await expect(welcome).toBeVisible()
    await expect(welcome).toHaveClass(/is-scrollable/)
    await expect(welcome.getByRole('button', { name: '免登录体验示范' })).toBeVisible()
    await expect(welcome.getByRole('button', { name: /向下滚动探索实证展厅/ })).toBeVisible()
    await maybeShot(page, '01-guest-hero-light.png')

    // Scroll into Act 1 citation micro-theater
    await page.locator('#act-citation').scrollIntoViewIfNeeded()
    await expect(page.locator('#act-citation')).toBeVisible()
    await expect(page.locator('#act-citation')).toContainText('Single disperser design')
    await maybeShot(page, '02-guest-act1-theater-light.png')

    // Switch to conflict citation [4] inside micro-theater
    await page.locator('#act-citation').getByRole('button', { name: /\[4\]/ }).first().click()
    await expect(page.locator('#act-citation')).toContainText('bird')

    // Scroll into Act 2 pipeline & Act 3 scenarios
    await page.locator('#act-pipeline').scrollIntoViewIfNeeded()
    await expect(page.locator('#act-pipeline')).toBeVisible()
    await maybeShot(page, '03-guest-act2-pipeline-light.png')

    await page.locator('#act-scenarios').scrollIntoViewIfNeeded()
    await expect(page.locator('#act-scenarios')).toBeVisible()
    await maybeShot(page, '04-guest-act3-scenarios-light.png')

    // LoginGate escape link redirects to /demo cleanly
    await welcome.getByRole('button', { name: /进入工作台/ }).click()
    const escapeBtn = page.getByRole('button', { name: /免登录浏览公开示范展厅/ })
    await expect(escapeBtn).toBeVisible()
    await escapeBtn.click()

    await page.waitForURL('**/demo')
    await expect(page.getByRole('heading', { name: /真凭实据经得起开卷细读/ })).toBeVisible()
    await maybeShot(page, '05-demo-gallery-light.png')
  })

  test('renders /demo/:slug B+1 workbench, interactive citations, conflict jump, and mindmap without auth', async ({
    page,
    api,
  }) => {
    api.role = null
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
    })

    // Direct anonymous entry to /demo/cassi-review
    await page.goto('/demo/cassi-review')
    await expect(
      page.getByRole('heading', { name: /面向编码孔径快照光谱成像的深度学习重建方法综述/ }),
    ).toBeVisible()
    await expect(page.locator('.demo-manuscript')).toBeVisible()

    // Click first interactive citation badge to pin verbatim quote into right rail
    const firstCite = page.locator('.demo-manuscript button.cite-ref').first()
    await expect(firstCite).toBeVisible()
    await firstCite.click()
    await expect(page.locator('.demo-rail #evidence-panel')).toBeVisible()
    await maybeShot(page, '06-demo-detail-cassi-light.png')

    // Toggle dark theme in guest DemoMasthead and capture
    await page.getByRole('button', { name: '切换到暗色暖炭主题' }).first().click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await maybeShot(page, '07-demo-detail-cassi-dark.png')

    // Navigate to honest needs_review slides run (/demo/cassi-slides)
    await page.goto('/demo/cassi-slides')
    await expect(page.locator('.demo-detail-head')).toContainText('待复核')
    await expect(page.locator('a[download*="PPTX"], a[href$=".pptx"]').first()).toBeVisible()

    // Navigate to mindmap run (/demo/csi-mindmap) and switch to mindmap tab
    await page.goto('/demo/csi-mindmap')
    await page.getByRole('tab', { name: /全景思维导图/ }).or(page.getByRole('button', { name: /全景思维导图/ })).first().click()
    await expect(page.locator('.demo-mindmap-grid img').first()).toBeVisible()
    await maybeShot(page, '08-demo-mindmap-dark.png')
  })

  test('has zero horizontal overflow on 390x844 mobile across guest showcase, /demo, and /demo/:slug', async ({
    page,
    api,
  }) => {
    api.role = null
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
    })

    for (const route of ['/welcome', '/demo', '/demo/cassi-review']) {
      await page.goto(route)
      if (route === '/welcome') {
        await expect(page.locator('#act-citation')).toBeAttached()
      } else if (route === '/demo') {
        await expect(page.locator('.demo-gallery-grid')).toBeVisible()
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
