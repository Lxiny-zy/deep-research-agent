import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

const THEME_KEY = 'sr_theme'
export type Theme = 'light' | 'sepia' | 'dark'

export const THEME_OPTIONS: readonly { value: Theme; label: string; hint: string }[] = [
  { value: 'light', label: '宣石', hint: '切换到宣石亮色主题' },
  { value: 'sepia', label: '暖羊皮', hint: '切换到暖羊皮护眼主题' },
  { value: 'dark', label: '黑曜', hint: '切换到黑曜暗室主题' },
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

export function applyTheme(theme: Theme) {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme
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

/** 三色温主题（宣石 / 暖羊皮 / 黑曜）：默认跟随系统，用户手动切换后跨会话记住选择。 */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(initialTheme)
  const current = useRef(theme)
  current.current = theme

  useEffect(() => {
    applyTheme(theme)
  }, [theme])

  // 同步外部面板（如文献精读页光学设置浮层）直接修改 html[data-theme] 的场景
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const root = document.documentElement
    const observer = new MutationObserver(() => {
      const attr = root.dataset.theme
      if (isTheme(attr) && attr !== current.current) {
        current.current = attr
        persist(attr)
        setTheme(attr)
      }
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  const select = useCallback((next: Theme, origin?: { x: number; y: number }) => {
    persist(next)
    if (next === current.current) {
      applyTheme(next)
      return
    }
    transitionTheme(
      next,
      () => {
        current.current = next
        applyTheme(next)
        flushSync(() => setTheme(next))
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
