import {
  test,
  expect,
  assertHitTarget,
  assertNoPageOverflow,
  assertFullyInViewport,
} from './fixtures'

const viewports = [
  [1504, 993],
  [1280, 720],
  [1241, 800],
  [1024, 768],
  [1000, 700],
  [901, 700],
  [900, 700],
  [760, 800],
  [390, 844],
  [320, 640],
  [1200, 580],
]

const SAMPLE_QUERY = '快照式高光谱成像的深度展开方法有哪些适用条件？'

for (const theme of ['light', 'dark']) {
  for (const [width, height] of viewports) {
    test(`controlled layout ${width}x${height} ${theme}`, async ({ page, api }, testInfo) => {
      await page.setViewportSize({ width, height })
      await page.addInitScript((value) => localStorage.setItem('sr_theme', value), theme)
      api.submissionError = `受控故障：${'long-endpoint-name-'.repeat(18)}；输入已保留。`
      await page.goto('/')
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      await expect(page.locator('#query')).toBeVisible()
      await expect(page.locator('#research-project')).toBeVisible()
      await expect(page.locator('.home-actionbar .btn-lg')).toBeVisible()
      await page.locator('#query').fill(SAMPLE_QUERY)
      await page.evaluate(() => document.fonts.ready)

      async function geometry() {
        await assertNoPageOverflow(page)
        const layout = await page.evaluate(() => {
          const footer = document.querySelector('.home-actionbar')!
          const button = (footer.querySelector('.btn-lg') ?? footer.querySelector('button'))!
          const queryEl = document.querySelector('#query')!
          const monolith = (document.querySelector('.composer-monolith') ??
            document.querySelector('.research-composer-body'))!
          const panel = document.querySelector<HTMLElement>('.home-config')
          const f = footer.getBoundingClientRect()
          const b = button.getBoundingClientRect()
          const q = queryEl.getBoundingClientRect()
          const m = monolith.getBoundingClientRect()
          const panelVisible = Boolean(panel && panel.getClientRects().length > 0)
          const p = panelVisible ? panel!.getBoundingClientRect() : null
          const nav = document.querySelector<HTMLElement>('.sidebar-nav')
          const utilities = document.querySelector<HTMLElement>('.dock-utilities')
          const navRect = nav?.getBoundingClientRect()
          const utilRect = utilities?.getBoundingClientRect()
          return {
            queryGap: f.top - q.bottom,
            buttonContained: b.left >= f.left - 1 && b.right <= f.right + 1,
            footerInMonolith: f.left >= m.left - 1 && f.right <= m.right + 1,
            panelInViewport: p ? p.left >= -1 && p.right <= innerWidth + 1 : true,
            navOverflow: nav ? nav.scrollWidth - nav.clientWidth : 0,
            navGapToUtilities: navRect && utilRect ? utilRect.left - navRect.right : 999,
          }
        })
        expect(layout.queryGap).toBeGreaterThanOrEqual(-1)
        expect(layout.buttonContained).toBe(true)
        expect(layout.footerInMonolith).toBe(true)
        expect(layout.panelInViewport).toBe(true)
        if (width >= 961) {
          expect(layout.navOverflow).toBeLessThanOrEqual(1)
          expect(layout.navGapToUtilities).toBeGreaterThanOrEqual(4)
        }
      }

      async function verifyHitTarget(selector: string) {
        await page.locator(selector).evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await assertHitTarget(page, selector)
      }

      await verifyHitTarget('#research-project')

      for (const expanded of [false, true]) {
        if (expanded) {
          const configPanel = page.locator('.home-config')
          if (!(await configPanel.isVisible())) {
            const trigger = page
              .locator('.home-config-trigger, .home-config-drawer > summary')
              .first()
            await trigger.evaluate((el) => el.scrollIntoView({ block: 'center' }))
            await trigger.click()
          }
          await expect(configPanel).toBeVisible()

          // 高级调校里平铺展示研究参数与运行前配置检查；编排流程不再由用户选择。
          await expect(page.locator('#workflow')).toHaveCount(0)
          await expect(page.locator('.run-params-body')).toBeVisible()
          await page.locator('.preflight-button').click()
          await expect(page.locator('.preflight-result')).toBeVisible()

          await verifyHitTarget('.preflight-button')
        }

        for (const ratio of [0, 0.5, 1]) {
          await page.evaluate(
            (value) =>
              window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * value),
            ratio,
          )
          await geometry()
        }
      }

      const openDrawer = page.locator('.home-config-drawer.is-open, .home-config-drawer[open]')
      if ((await openDrawer.count()) > 0) {
        await page.keyboard.press('Escape')
        await expect(page.locator('.home-config')).toBeHidden()
      }

      const submitBtn = page.locator('.home-actionbar .btn-lg')
      await submitBtn.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await submitBtn.click()
      const error = page.locator('.home-actionbar-error')
      await expect(error).toBeVisible()
      await assertFullyInViewport(page, '.home-actionbar-error')
      await geometry()
      await expect(page.locator('#query')).toHaveValue(SAMPLE_QUERY)

      if ([1504, 390, 320].includes(width)) {
        await page.screenshot({ path: testInfo.outputPath('viewport.png') })
        await page.screenshot({ path: testInfo.outputPath('layout.png'), fullPage: true })
      }
    })
  }
}

for (const [width, height] of [
  [961, 700],
  [1000, 700],
  [1241, 800],
  [1440, 900],
]) {
  test(`masthead nav no overflow or utility overlap at ${width}x${height}`, async ({
    page,
    api,
  }) => {
    void api
    await page.setViewportSize({ width, height })
    await page.goto('/')
    await expect(page.locator('.sidebar-nav')).toBeVisible()
    await expect(page.locator('.dock-utilities')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)

    const metrics = await page.evaluate(() => {
      const nav = document.querySelector<HTMLElement>('.sidebar-nav')!
      const utilities = document.querySelector<HTMLElement>('.dock-utilities')!
      const navRect = nav.getBoundingClientRect()
      const utilRect = utilities.getBoundingClientRect()
      return {
        scrollWidth: nav.scrollWidth,
        clientWidth: nav.clientWidth,
        navRight: navRect.right,
        utilLeft: utilRect.left,
      }
    })

    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1)
    expect(metrics.navRight).toBeLessThanOrEqual(metrics.utilLeft - 4)
  })
}
