import type { ReactNode } from 'react'
import { AppIcon, type AppIconName } from './AppIcon'

const DEFAULT_EMPTY_VERSE = '这里还是一片空白，等待你的第一个研究命题。'

export default function EmptyState({
  icon,
  title,
  description,
  verse,
  children,
}: {
  icon: AppIconName
  title: string
  description: string
  /** 空状态题句；未传时默认显示「这里还是一片空白，等待你的第一个研究命题。」，传 null 可隐藏 */
  verse?: string | null
  children?: ReactNode
}) {
  const displayVerse = verse === undefined ? DEFAULT_EMPTY_VERSE : verse
  return (
    <div className="empty-state">
      <div className="empty-state-icon" aria-hidden="true">
        <AppIcon name={icon} size={22} strokeWidth={1.7} />
      </div>
      <h3 className="empty-state-title">{title}</h3>
      {displayVerse && <p className="empty-state-verse">{displayVerse}</p>}
      <p>{description}</p>
      {children && <div className="empty-state-actions">{children}</div>}
    </div>
  )
}
