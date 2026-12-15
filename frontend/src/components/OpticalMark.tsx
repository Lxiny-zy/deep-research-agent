interface OpticalMarkProps {
  size?: number
  variant?: 'emblem' | 'reticle' | 'glyph'
  active?: boolean
  className?: string
}

/**
 * Apple Precision Prism Triangle + Terracotta Core 品牌光学标徽：
 * 极简等边棱镜几何 + 细微纵轴光路 + 内折射切面 + 朱砂陶土焦点核心（var(--mark)）。
 * 纯内联矢量几何，在 17px、22px、28px 与 36px 尺寸下均保持锐利清晰。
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
        {/* 右侧微弱内折射切面 */}
        <polygon points="12,3.4 20.8,18.9 12,13.9" fill="currentColor" fillOpacity="0.09" />
        {/* 精密垂直光轴线 */}
        <line
          x1="12"
          y1="3.8"
          x2="12"
          y2="18.8"
          stroke="currentColor"
          strokeWidth="1.05"
          strokeOpacity="0.32"
          strokeLinecap="round"
        />
        {/* 内棱镜折射折线 */}
        <path
          d="M12 13.9L20.4 18.7M12 13.9L3.6 18.7"
          stroke="currentColor"
          strokeWidth="0.95"
          strokeOpacity="0.2"
          strokeLinecap="round"
        />
        {/* 等边棱镜外轮廓 */}
        <polygon
          points="12,3.2 21.2,19.2 2.8,19.2"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinejoin="round"
        />
        {/* 朱砂陶土聚焦核心 */}
        <circle cx="12" cy="13.9" r="2.25" fill="var(--mark)" />
      </svg>
    )
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      className={cls}
      aria-hidden="true"
    >
      {/* 右侧微弱内折射切面 */}
      <polygon points="14,3.5 24.9,22.5 14,16.3" fill="currentColor" fillOpacity="0.08" />
      {/* 精密垂直光轴线 */}
      <line
        x1="14"
        y1="3.8"
        x2="14"
        y2="22.4"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeOpacity="0.32"
        strokeLinecap="round"
      />
      {/* 内棱镜折射折线 */}
      <path
        d="M14 16.3L24.5 22.3M14 16.3L3.5 22.3"
        stroke="currentColor"
        strokeWidth="1"
        strokeOpacity="0.2"
        strokeLinecap="round"
      />
      {/* 等边棱镜外轮廓 */}
      <polygon
        points="14,3.2 25.3,22.8 2.7,22.8"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinejoin="round"
      />
      {/* 焦点微光环与朱砂陶土核心 */}
      <circle
        cx="14"
        cy="16.3"
        r="4.6"
        stroke="var(--mark)"
        strokeWidth="0.9"
        strokeOpacity="0.24"
      />
      <circle cx="14" cy="16.3" r="2.55" fill="var(--mark)" />
    </svg>
  )
}

export default OpticalMark
