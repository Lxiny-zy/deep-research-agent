import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

const THEME_KEY = 'sr_theme'
export type Theme = 'light' | 'sepia' | 'dark'

export const THEME_OPTIONS: readonly { value: Theme; label: string; hint: string }[] = [
  { value: 'light', label: '亮色', hint: '切换到亮色主题（宣石纸面）' },
  { value: 'sepia', label: '暖色', hint: '切换到暖色纸面主题（暖羊皮）' },
  { value: 'dark', label: '暗色', hint: '切换到暗色主题（黑曜）' },
]

export function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'sepia' || value === 'dark'
}

function initialTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY)
    if (isTheme(stored)) return stored
  } catch {
    // 存储不可用：跟随系统
  }
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.theme
    if (isTheme(attr)) return attr
  }
  return typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

const THEME_COLOR: Record<Theme, string> = {
  light: '#F5F4EF',
  sepia: '#EFE9DA',
  dark: '#0B0E14',
}

const themeListeners = new Set<(next: Theme) => void>()

function notifyThemeListeners(next: Theme) {
  for (const listener of themeListeners) {
    listener(next)
  }
}

export function applyTheme(theme: Theme) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme
    const color = THEME_COLOR[theme]
    if (color) {
      document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => {
        meta.setAttribute('content', color)
      })
    }
  }
}

function persist(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    // 只影响「记住选择」
  }
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void> }
}

/**
 * 切换主题的过渡画面：
 * - 支持 View Transitions 的浏览器：新主题从切换按钮处以圆形向外揭开；
 * - 不支持时：整页颜色交叉淡入（html.theme-fading 打开颜色过渡）；
 * - 「减少动态效果」时直接切换。
 */
export function transitionTheme(
  next: Theme,
  commit: () => void,
  origin?: { x: number; y: number },
) {
  const root = document.documentElement
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  const doc = document as ViewTransitionDocument
  if (reduced) {
    commit()
    return
  }
  if (!doc.startViewTransition) {
    root.classList.add('theme-fading')
    commit()
    window.setTimeout(() => root.classList.remove('theme-fading'), 600)
    return
  }
  const x = origin?.x ?? window.innerWidth - 80
  const y = origin?.y ?? 26
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
  root.dataset.themeTo = next
  const transition = doc.startViewTransition(commit)
  transition.ready
    .then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        {
          duration: 520,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
          pseudoElement: '::view-transition-new(root)',
        },
      )
    })
    .catch(() => undefined)
    .finally(() => window.setTimeout(() => delete root.dataset.themeTo, 600))
}

/** 三色温主题（亮色 / 暖色 / 暗色）：默认跟随系统，用户手动切换后跨会话记住选择。 */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const current = useRef(theme)
  current.current = theme

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  // 同进程多处 ThemeSwitch 共享状态同步（无需 MutationObserver）
  useEffect(() => {
    const listener = (next: Theme) => {
      if (next !== current.current) {
        current.current = next
        setTheme(next)
      }
    }
    themeListeners.add(listener)
    return () => {
      themeListeners.delete(listener)
    }
  }, [])

  const select = useCallback((next: Theme, origin?: { x: number; y: number }) => {
    persist(next)
    if (next === current.current) {
      applyTheme(next)
      notifyThemeListeners(next)
      return
    }
    transitionTheme(
      next,
      () => {
        current.current = next
        applyTheme(next)
        flushSync(() => {
          setTheme(next)
          notifyThemeListeners(next)
        })
      },
      origin,
    )
  }, [])

  /** 兼容双态切换入口（如欢迎扉页）：在黑曜与宣石之间切换。 */
  const toggle = useCallback(
    (origin?: { x: number; y: number }) => {
      const next: Theme = current.current === 'dark' ? 'light' : 'dark'
      select(next, origin)
    },
    [select],
  )

  /** 窄屏单按钮循环切换：宣石 → 暖羊皮 → 黑曜 → 宣石。 */
  const cycle = useCallback(
    (origin?: { x: number; y: number }) => {
      const order: readonly Theme[] = ['light', 'sepia', 'dark']
      const idx = order.indexOf(current.current)
      const next = order[(idx + 1) % order.length]
      select(next, origin)
    },
    [select],
  )

  return { theme, dark: theme === 'dark', select, toggle, cycle }
}
