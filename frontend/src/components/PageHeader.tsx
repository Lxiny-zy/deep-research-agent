import type { ReactNode } from 'react'
import { PAGE_VOICE } from '../lib/pageVoice'
import { PAGE_META, issueLabel, type PageKey } from '../lib/pageMeta'

export interface PageHeaderProps {
  page: PageKey
  title: string
  children: ReactNode
  actions?: ReactNode
  eyebrow?: string
}

/**
 * 页面刊头（Apple HIG × Ink & Terracotta）：
 * 朱砂圆点眉题（§ 节号 · 栏目）与卷期坐标 → 紧凑主标题 → 当代科学哲学题句 → 场景导语。
 */
export default function PageHeader({
  page,
  title,
  children,
  actions,
  eyebrow,
}: PageHeaderProps) {
  const voice = PAGE_VOICE[page]
  const meta = PAGE_META[page]

  return (
    <header className="page-header">
      <div className="page-header-main">
        <div className="page-header-meta" aria-hidden="true">
          <span className="page-header-kicker page-section">
            <i className="page-header-pin" />§ {meta.section} · {meta.stage}
            {eyebrow ? ` · ${eyebrow}` : ''}
          </span>
          <span className="page-header-stamp">{issueLabel()}</span>
        </div>
        <h1>{title}</h1>
        <p className="page-verse">
          {voice.verse}
          {voice.source && <cite className="page-verse-source">{voice.source}</cite>}
        </p>
        <p className="page-header-lede">{children}</p>
      </div>
      {actions && <div className="page-header-actions">{actions}</div>}
    </header>
  )
}
