import { THEME_OPTIONS, useTheme, type Theme } from '../lib/theme'

function buttonOrigin(target: HTMLElement) {
  const rect = target.getBoundingClientRect()
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

export interface ThemeSwitchProps {
  /** 可选受控当前主题；未传时读取全局 useTheme 状态。 */
  theme?: Theme
  /** 可选主题切换回调；传入时完全接管切换动作。 */
  onSelect?: (next: Theme, origin?: { x: number; y: number }) => void
  /** 可选联动回调；使用内置 useTheme().select 切换后额外通知调用方（如 useReaderOptics）。 */
  onChange?: (next: Theme) => void
  /** 视觉形态：'segmented' 为双态 Apple 分段切换，'icon' 为 36px 液态玻璃圆钮单键切换。 */
  variant?: 'segmented' | 'icon'
  /** 容器或按钮附加类名。 */
  className?: string
  /** 分组或按钮无障碍标签。 */
  ariaLabel?: string
  /** 是否禁用切换（例如扉页掀幕过渡期间）。 */
  disabled?: boolean
}

type ThemeSwitchViewProps = ThemeSwitchProps & {
  activeTheme: Theme
  commitTheme: (next: Theme, origin: { x: number; y: number }) => void
  managedByShared: boolean
}

function ThemeSwitchView({
  onChange,
  variant = 'segmented',
  className,
  ariaLabel,
  disabled = false,
  activeTheme,
  commitTheme,
  managedByShared,
}: ThemeSwitchViewProps) {
  const commit = (next: Theme, target: HTMLElement) => {
    const origin = buttonOrigin(target)
    commitTheme(next, origin)
    if (!onChange) return

    const doc =
      typeof document !== 'undefined'
        ? (document as Document & { startViewTransition?: unknown })
        : null
    const reduced =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
    const shouldDeferDomWrite =
      managedByShared && typeof doc?.startViewTransition === 'function' && !reduced

    if (shouldDeferDomWrite && typeof document !== 'undefined') {
      document.documentElement.dataset.vtPending = '1'
      try {
        onChange(next)
      } finally {
        delete document.documentElement.dataset.vtPending
      }
      return
    }
    onChange(next)
  }

  if (variant === 'icon') {
    const isDark = activeTheme === 'dark'
    const nextTheme: Theme = isDark ? 'light' : 'dark'
    const nextOption = THEME_OPTIONS.find((opt) => opt.value === nextTheme) ?? THEME_OPTIONS[0]
    const label = ariaLabel ?? nextOption.hint

    return (
      <button
        type="button"
        className={`glass-icon-btn theme-toggle masthead-theme-icon${className ? ` ${className}` : ''}`}
        disabled={disabled}
        aria-pressed={isDark}
        aria-label={label}
        title={label}
        data-theme-current={activeTheme}
        onClick={(event) => commit(nextTheme, event.currentTarget)}
      >
        {isDark ? (
          <svg
            className="app-icon"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
          </svg>
        ) : (
          <svg
            className="app-icon"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
          </svg>
        )}
      </button>
    )
  }

  return (
    <div
      className={`segmented segmented-sm masthead-theme-switch${className ? ` ${className}` : ''}`}
      role="group"
      aria-label={ariaLabel ?? '界面主题'}
      data-active-theme={activeTheme}
    >
      {THEME_OPTIONS.map((option) => {
        const active = activeTheme === option.value
        return (
          <button
            key={option.value}
            type="button"
            className={`btn btn-ghost btn-sm masthead-theme-btn${active ? ' is-active' : ''}`}
            disabled={disabled}
            aria-pressed={active}
            aria-label={option.hint}
            title={option.hint}
            onClick={(event) => commit(option.value, event.currentTarget)}
          >
            <i
              className="masthead-theme-swatch"
              data-swatch={option.value}
              aria-hidden="true"
            />
            <span>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}

function SharedThemeSwitch(props: ThemeSwitchProps) {
  const shared = useTheme()
  return (
    <ThemeSwitchView
      {...props}
      activeTheme={props.theme ?? shared.theme}
      commitTheme={props.onSelect ?? shared.select}
      managedByShared={!props.onSelect}
    />
  )
}

/** 全站双色主题切换器（亮色白瓷 / 暗色暖炭），支持分段开关与 36px 液态玻璃图标圆钮两种形态。 */
export default function ThemeSwitch(props: ThemeSwitchProps) {
  if (props.theme !== undefined && props.onSelect) {
    return (
      <ThemeSwitchView
        {...props}
        activeTheme={props.theme}
        commitTheme={props.onSelect}
        managedByShared={false}
      />
    )
  }
  return <SharedThemeSwitch {...props} />
}
