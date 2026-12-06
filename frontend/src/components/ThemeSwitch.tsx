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
  /** 容器附加类名。 */
  className?: string
  /** 分组无障碍标签。 */
  ariaLabel?: string
  /** 是否禁用切换（例如扉页掀幕过渡期间）。 */
  disabled?: boolean
}

/** 全站唯一的三档色温切换器（亮色 / 暖色 / 暗色），供顶栏、欢迎页与阅读设置复用。 */
export default function ThemeSwitch({
  theme: controlledTheme,
  onSelect,
  onChange,
  className,
  ariaLabel = '界面色温',
  disabled = false,
}: ThemeSwitchProps) {
  const shared = useTheme()
  const activeTheme = controlledTheme ?? shared.theme

  return (
    <div
      className={`segmented segmented-sm masthead-theme-switch${className ? ` ${className}` : ''}`}
      role="group"
      aria-label={ariaLabel}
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
            onClick={(event) => {
              const origin = buttonOrigin(event.currentTarget)
              if (onSelect) {
                onSelect(option.value, origin)
              } else {
                shared.select(option.value, origin)
              }
              onChange?.(option.value)
            }}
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
