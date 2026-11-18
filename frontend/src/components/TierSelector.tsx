import type { TierKey, TierSpec, UsageQuota } from '../types'

interface Props {
  tiers: TierSpec[]
  value: TierKey
  onChange: (tier: TierKey) => void
  usage?: UsageQuota
  disabled?: boolean
  showTiers?: boolean
}

function quotaText(usage: UsageQuota): string | null {
  const parts: string[] = []
  if (usage.runs.limit != null) parts.push(`今日研究 ${usage.runs.used}/${usage.runs.limit} 次`)
  return parts.length ? parts.join(' · ') : null
}

/**
 * 创作舱底栏内联研究规模微胶囊（Inline Tier Micro-Pills）：
 * 轻量 / 标准 / 深度三档紧凑切换，附内联今日额度微徽章。
 */
export default function TierSelector({
  tiers,
  value,
  onChange,
  usage,
  disabled,
  showTiers = true,
}: Props) {
  const quota = usage ? quotaText(usage) : null
  if (!showTiers) {
    if (!quota) return null
    return (
      <span className={'home-quota' + (usage?.exhausted ? ' is-exhausted' : '')} role="status">
        {usage?.exhausted ? '今日额度已用完 · ' : ''}
        {quota}
      </span>
    )
  }
  return (
    <fieldset className="monolith-pill-group" disabled={disabled}>
      <legend className="visually-hidden">研究规模</legend>
      <div
        className="segmented monolith-segmented monolith-tier-segmented"
        role="radiogroup"
        aria-label="研究规模"
      >
        {tiers.map((tier) => (
          <label
            key={tier.key}
            className={tier.key === value ? 'is-selected' : ''}
            title={`${tier.description} · 最多拆解 ${tier.max_sub_questions} 个子问题，补充检索 ${tier.max_rounds} 轮`}
          >
            <input
              type="radio"
              name="research-tier"
              value={tier.key}
              checked={tier.key === value}
              onChange={() => onChange(tier.key)}
              className="visually-hidden"
            />
            <span>{tier.title}</span>
          </label>
        ))}
      </div>
      {quota && (
        <span className={'home-quota' + (usage?.exhausted ? ' is-exhausted' : '')} role="status">
          {usage?.exhausted ? '今日额度已用完 · ' : ''}
          {quota}
        </span>
      )}
    </fieldset>
  )
}
