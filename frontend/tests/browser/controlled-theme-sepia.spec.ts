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
})
