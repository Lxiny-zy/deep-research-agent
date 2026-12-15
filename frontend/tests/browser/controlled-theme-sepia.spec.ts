import { test, expect } from './fixtures'

test.describe('Dual-theme Light/Dark continuity & legacy sepia fallback (FE-VIS-02)', () => {
  test('applies stored light theme on first frame without flashing even when OS prefers dark', async ({
    page,
    api,
  }) => {
    void api
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
      localStorage.setItem('sr_intro_seen', '1')
      localStorage.setItem('dr_welcome_tour_seen', '1')
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const initialTheme = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      metaColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
    }))
    expect(initialTheme.theme).toBe('light')
    expect(initialTheme.metaColor).toBe('#F2F2F5')

    await expect(page.locator('#query')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    expect(bodyBg).toBe('rgb(242, 242, 245)')
  })

  test('applies stored dark theme on first frame without flashing even when OS prefers light', async ({
    page,
    api,
  }) => {
    void api
    await page.emulateMedia({ colorScheme: 'light' })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'dark')
      localStorage.setItem('sr_intro_seen', '1')
      localStorage.setItem('dr_welcome_tour_seen', '1')
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const initialTheme = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      metaColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
    }))
    expect(initialTheme.theme).toBe('dark')
    expect(initialTheme.metaColor).toBe('#131210')

    await expect(page.locator('#query')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

    const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    expect(bodyBg).toBe('rgb(19, 18, 16)')
  })

  test('gracefully normalizes legacy sepia localStorage value to light even when OS prefers dark', async ({
    page,
    api,
  }) => {
    void api
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'sepia')
      localStorage.setItem('sr_intro_seen', '1')
      localStorage.setItem('dr_welcome_tour_seen', '1')
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    const initialTheme = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      metaColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
    }))
    expect(initialTheme.theme).toBe('light')
    expect(initialTheme.metaColor).toBe('#F2F2F5')

    await expect(page.locator('#query')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  })

  test('synchronizes dual-theme Light/Dark on /welcome without sepia option', async ({
    page,
    api,
  }) => {
    void api
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
      localStorage.setItem('sr_intro_seen', '1')
      localStorage.setItem('dr_welcome_tour_seen', '1')
    })

    await page.goto('/welcome')
    const welcome = page.getByTestId('welcome')
    await expect(welcome).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')

    const lightBtn = welcome.getByRole('button', { name: '切换到亮色白瓷主题' })
    const darkBtn = welcome.getByRole('button', { name: '切换到暗色暖炭主题' })
    await expect(welcome.getByRole('button', { name: /暖色|羊皮/ })).toHaveCount(0)

    await expect(lightBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(darkBtn).toHaveAttribute('aria-pressed', 'false')

    // Switch light -> dark
    await darkBtn.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(darkBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(lightBtn).toHaveAttribute('aria-pressed', 'false')
    expect(
      await page.evaluate(() => ({
        stored: localStorage.getItem('sr_theme'),
        metaColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
      })),
    ).toEqual({ stored: 'dark', metaColor: '#131210' })

    // Switch dark -> light
    await lightBtn.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(lightBtn).toHaveAttribute('aria-pressed', 'true')
    await expect(darkBtn).toHaveAttribute('aria-pressed', 'false')
    expect(
      await page.evaluate(() => ({
        stored: localStorage.getItem('sr_theme'),
        metaColor: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
      })),
    ).toEqual({ stored: 'light', metaColor: '#F2F2F5' })

    // No fabricated demo citation counts on welcome page (FE-VIS-09)
    await expect(page.locator('.intro')).not.toContainText('17 / 34')
    await expect(page.locator('.intro')).toContainText('示意：引文逐条核对')
  })

  test('lifts /welcome curtain into live workbench monotonically without snap-back flash', async ({
    page,
    api,
  }) => {
    void api
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'light')
      localStorage.setItem('sr_intro_seen', '1')
      localStorage.setItem('dr_welcome_tour_seen', '1')
    })

    await page.goto('/welcome')
    const welcome = page.getByTestId('welcome')
    await expect(welcome).toBeVisible()
    // 底层工作台应已在 /welcome 背后预挂载，掀幕期间即可逐步显露
    await expect(page.locator('#query')).toBeAttached()

    await page.evaluate(() => {
      const samples: Array<{
        path: string
        stage: string | null
        mounted: boolean
        leaving: boolean
        bottom: number | null
      }> = []
      let stopAt: number | null = null
      ;(window as unknown as Record<string, unknown>).__welcomeLiftSamples = samples
      const tick = (now: number) => {
        const intro = document.querySelector<HTMLElement>('[data-testid="welcome"]')
        const shell = document.querySelector<HTMLElement>('.app-shell')
        const path = window.location.pathname
        samples.push({
          path,
          stage: shell?.getAttribute('data-intro-stage') ?? null,
          mounted: Boolean(intro),
          leaving: intro?.classList.contains('is-leaving') ?? false,
          bottom: intro ? intro.getBoundingClientRect().bottom : null,
        })
        if (path === '/' && !intro) {
          if (stopAt === null) stopAt = now + 260
          if (now >= stopAt) return
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })

    await page.mouse.wheel(0, 80)
    await page.mouse.wheel(0, 80)

    await page.waitForURL('**/')
    await expect(page.locator('#query')).toBeVisible()
    await page.waitForTimeout(320)

    const samples = await page.evaluate(
      () =>
        (window as unknown as Record<string, unknown>).__welcomeLiftSamples as Array<{
          path: string
          stage: string | null
          mounted: boolean
          leaving: boolean
          bottom: number | null
        }>,
    )

    expect(samples.length).toBeGreaterThan(5)
    const leavingStart = samples.findIndex((s) => s.leaving)
    expect(leavingStart).toBeGreaterThanOrEqual(0)

    let sawLeavingClearedOrUnmounted = false
    let prevBottom = Number.POSITIVE_INFINITY
    for (let i = leavingStart; i < samples.length; i += 1) {
      const sample = samples[i]
      if (!sample.mounted) {
        sawLeavingClearedOrUnmounted = true
        expect(sample.stage).toBeNull()
        continue
      }
      // 一旦进入 is-leaving 且仍挂载在 DOM 中，绝不允许在卸载前去掉 is-leaving 或回弹向下遮屏
      expect(sawLeavingClearedOrUnmounted).toBe(false)
      expect(sample.leaving).toBe(true)
      expect(sample.stage).not.toBe('covered')
      if (sample.bottom !== null) {
        expect(sample.bottom).toBeLessThanOrEqual(prevBottom + 1)
        prevBottom = sample.bottom
      }
    }
  })
})
