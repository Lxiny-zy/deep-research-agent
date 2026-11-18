interface OpticalMarkProps {
  size?: number
  variant?: 'emblem' | 'reticle' | 'glyph'
  active?: boolean
  className?: string
}

/**
 * Atelier Optique 精密光学标徽：
 * 同轴准直环 + 六瓣消色差光阑折面 + 朱砂对位针（Leica Vermilion Pin）。
 * 纯内联矢量几何，随主题令牌自适应，不使用通用 SaaS 图标或装饰星芒。
 */
export function OpticalMark({
  size = 28,
  variant = 'emblem',
  active = false,
  className = '',
}: OpticalMarkProps) {
  const cls = ['optical-mark', `optical-mark-${variant}`, active ? 'is-active' : '', className]
    .filter(Boolean)
    .join(' ')

  if (variant === 'glyph') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        className={cls}
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9.25" stroke="currentColor" strokeWidth="1.35" opacity="0.88" />
        <circle
          cx="12"
          cy="12"
          r="5.25"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeDasharray="2.5 2"
          opacity="0.62"
        />
        <path
          d="M12 2.75V5.2M12 18.8V21.25M2.75 12H5.2M18.8 12H21.25"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
        <polygon
          points="12,7.4 16,12 12,16.6 8,12"
          stroke="currentColor"
          strokeWidth="1.25"
          fill="currentColor"
          fillOpacity="0.12"
        />
        <circle cx="17.8" cy="6.2" r="1.65" fill="var(--mark)" />
      </svg>
    )
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      className={cls}
      aria-hidden="true"
    >
      {/* 外准直刻度环 */}
      <circle
        cx="18"
        cy="18"
        r="15.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeOpacity="0.32"
      />
      <circle
        cx="18"
        cy="18"
        r="12.25"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeOpacity="0.86"
      />
      {/* 十字游标刻线 */}
      <path
        d="M18 1.5V4.8M18 31.2V34.5M1.5 18H4.8M31.2 18H34.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeOpacity="0.58"
      />
      {/* 消色差棱镜折面 */}
      <polygon
        points="18,8.4 26.3,18 18,27.6 9.7,18"
        stroke="currentColor"
        strokeWidth="1.3"
        fill="var(--primary)"
        fillOpacity="0.16"
      />
      <circle
        cx="18"
        cy="18"
        r="4.2"
        stroke="var(--brass)"
        strokeWidth="1.15"
        fill="var(--surface)"
      />
      <circle cx="18" cy="18" r="1.45" fill="currentColor" />
      {/* 徕卡朱砂定位销 */}
      <circle cx="27.2" cy="8.8" r="2.1" fill="var(--mark)" />
    </svg>
  )
}

export default OpticalMark
