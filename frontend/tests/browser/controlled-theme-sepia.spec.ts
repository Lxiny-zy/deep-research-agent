import { test, expect } from './fixtures'

test.describe('Warm Sepia theme full-stack continuity (FE-VIS-02)', () => {
  test('applies sepia on first frame without flashing even when OS prefers dark', async ({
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
    expect(initialTheme.theme).toBe('sepia')
    expect(initialTheme.metaColor).toBe('#EFE9DA')

    await expect(page.locator('#query')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia')

    // All three masthead theme swatches must have solid non-transparent background colors
    const swatches = await page.evaluate(() => {
      const read = (key: string) => {
        const el = document.querySelector(
          `.dock-utilities .masthead-theme-swatch[data-swatch="${key}"]`,
        )
        return el ? getComputedStyle(el).backgroundColor : ''
      }
      return {
        light: read('light'),
        sepia: read('sepia'),
        dark: read('dark'),
      }
    })
    for (const [key, color] of Object.entries(swatches)) {
      expect(color, `swatch ${key} should be opaque`).not.toBe('')
      expect(color, `swatch ${key} should not be transparent`).not.toBe('rgba(0, 0, 0, 0)')
    }
    expect(swatches.light).not.toBe(swatches.dark)
    expect(swatches.sepia).not.toBe(swatches.light)
  })

  test('renders warm token background on /welcome and preserves sepia across full theme cycle', async ({
    page,
    api,
  }) => {
    void api
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.addInitScript(() => {
      localStorage.setItem('sr_theme', 'sepia')
      localStorage.setItem('sr_intro_seen', '1')
      localStorage.setItem('dr_welcome_tour_seen', '1')
    })

    await page.goto('/welcome')
    await expect(page.getByTestId('welcome')).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia')

    const introStyle = await page.evaluate(() => {
      const intro = document.querySelector('.intro')!
      const style = getComputedStyle(intro)
      return {
        backgroundImage: style.backgroundImage,
        backgroundColor: style.backgroundColor,
      }
    })
    // Must not contain the hardcoded cold-white #faf9f5 (rgb(250, 249, 245))
    expect(introStyle.backgroundImage).not.toContain('rgb(250, 249, 245)')
    expect(introStyle.backgroundColor).not.toBe('rgb(250, 249, 245)')

    // Welcome page shares the same 3-mode ThemeSwitch and can switch sepia -> dark -> light -> sepia
    const welcome = page.getByTestId('welcome')
    const lightBtn = welcome.getByRole('button', { name: '切换到亮色主题（宣石纸面）' })
    const sepiaBtn = welcome.getByRole('button', { name: '切换到暖色纸面主题（暖羊皮）' })
    const darkBtn = welcome.getByRole('button', { name: '切换到暗色主题（黑曜）' })

    await expect(sepiaBtn).toHaveAttribute('aria-pressed', 'true')
    await darkBtn.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(darkBtn).toHaveAttribute('aria-pressed', 'true')

    await lightBtn.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(lightBtn).toHaveAttribute('aria-pressed', 'true')

    await sepiaBtn.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia')
    await expect(sepiaBtn).toHaveAttribute('aria-pressed', 'true')

    // No fabricated demo citation counts on welcome page (FE-VIS-09)
    await expect(page.locator('.intro')).not.toContainText('17 / 34')
    await expect(page.locator('.intro')).toContainText('示意：引文逐条核对')
  })
})
