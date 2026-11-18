import type { StrategyKey, TemplateStrategy } from '../types'

interface Props {
  strategies: TemplateStrategy[]
  value: StrategyKey
  onChange: (strategy: StrategyKey) => void
  disabled?: boolean
}

/**
 * 创作舱底栏内联检索策略微胶囊（Inline Strategy Micro-Pills）：
 * 单一策略显示为静默胶囊铭牌；多策略渲染为紧凑胶囊单选组，完整说明收入悬停提示。
 */
export default function StrategySelector({ strategies, value, onChange, disabled }: Props) {
  const active = strategies.find((item) => item.key === value) ?? strategies[0]
  if (!active) return null
  if (strategies.length === 1) {
    return (
      <div className="monolith-pill-static" title={active.description}>
        <span className="visually-hidden">检索策略：</span>
        <span>{active.label}</span>
      </div>
    )
  }
  return (
    <fieldset className="monolith-pill-group" disabled={disabled}>
      <legend className="visually-hidden">检索策略</legend>
      <div className="segmented monolith-segmented" role="radiogroup" aria-label="检索策略">
        {strategies.map((item) => (
          <label
            key={item.key}
            className={item.key === active.key ? 'is-selected' : ''}
            title={item.description}
          >
            <input
              type="radio"
              name="research-strategy"
              value={item.key}
              checked={item.key === active.key}
              onChange={() => onChange(item.key)}
              className="visually-hidden"
            />
            <span>{item.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
