import { useRef, type ReactNode } from 'react'
import { PAGE_VOICE } from '../lib/pageVoice'
import { PAGE_META, issueLabel, type PageKey } from '../lib/pageMeta'
import { useRunningHead } from '../lib/runningHead'

export interface PageHeaderProps {
  page: PageKey
  title: string
  children: ReactNode
  actions?: ReactNode
  eyebrow?: string
}

/**
 * 典藏科学手稿非对称刊头（Atelier Optique Editorial Masthead）：
 * 「§ 节号 · 栏目」温润人文衬线眉题 + 卷期坐标章 → 衬线主标题 → 题句（正体衬线左饰朱砂立线）→ 场景导语。
 * 底边细刻线配左侧徕卡朱砂定位横销，并接入 useRunningHead 驱动悬浮顶栏书眉状态。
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
  const ref = useRef<HTMLElement>(null)
  useRunningHead(ref)

  return (
    <header className="page-header" ref={ref}>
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
