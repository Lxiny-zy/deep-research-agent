import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { listProjects, listRuns } from '../api/client'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { recentEntry } from '../lib/recentEntry'
import { prefetchPath } from '../lib/routeModules'
import type { ResearchProject, RunSummary } from '../types'
import { AppIcon, type AppIconName } from './AppIcon'

type Role = 'admin' | 'researcher' | 'reader'

export interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  role: Role
  theme: 'light' | 'dark'
  onSelectTheme: (next: 'light' | 'dark') => void
  onOpenTour: () => void
}

interface NavCommandSpec {
  id: string
  to: string
  title: string
  subtitle: string
  icon: AppIconName
  roles: Role[]
  keywords: string[]
}

interface PaletteItem {
  id: string
  title: string
  subtitle?: string
  icon: AppIconName
  status?: string
  statusLabel?: string
  hint?: string
  searchText: string
  prefetchTo?: string
  onSelect: () => void
}

interface PaletteGroup {
  id: string
  label: string
  items: PaletteItem[]
}

const NAV_COMMANDS: readonly NavCommandSpec[] = [
  {
    id: 'nav-new',
    to: '/',
    title: '新建研究',
    subtitle: '发起新的实证研究任务与工作台立题',
    icon: 'flask',
    roles: ['admin', 'researcher'],
    keywords: ['新建研究', '工作台', 'home', 'new', 'research', '立题'],
  },
  {
    id: 'nav-qa',
    to: '/qa',
    title: '学术问答',
    subtitle: '围绕概念、文献与方法细节开展多轮循证对话',
    icon: 'chat',
    roles: ['admin', 'researcher'],
    keywords: ['学术问答', 'qa', '研讨', '对话', '提问'],
  },
  {
    id: 'nav-history',
    to: '/history',
    title: '任务记录',
    subtitle: '检索与回溯历史研究记录与交付产物',
    icon: 'history',
    roles: ['admin', 'researcher', 'reader'],
    keywords: ['任务记录', '历史', 'history', '归档', 'runs'],
  },
  {
    id: 'nav-library',
    to: '/library',
    title: '资料库',
    subtitle: '按研究项目归集与管理文献资料',
    icon: 'library',
    roles: ['admin', 'researcher', 'reader'],
    keywords: ['资料库', '文献', 'library', '项目', 'pdf'],
  },
  {
    id: 'nav-agents',
    to: '/agents',
    title: '角色与模型',
    subtitle: '管理研究角色、模型档案与检索渠道',
    icon: 'users',
    roles: ['admin'],
    keywords: ['角色与模型', 'agents', '模型', '角色', '协同', 'api'],
  },
  {
    id: 'nav-settings',
    to: '/settings',
    title: '设置',
    subtitle: '配置默认模型、并发限额与交付验收准则',
    icon: 'settings',
    roles: ['admin'],
    keywords: ['设置', 'settings', '准则', '配置', '质量'],
  },
  {
    id: 'nav-welcome',
    to: '/welcome',
    title: '欢迎扉页',
    subtitle: '返回研究工作台欢迎扉页',
    icon: 'orbit',
    roles: ['admin', 'researcher', 'reader'],
    keywords: ['欢迎扉页', 'welcome', '扉页', '介绍'],
  },
]

const RUN_STATUS_LABEL: Record<string, string> = {
  pending: '排队中',
  running: '进行中',
  cancelling: '取消中',
  done: '已完成',
  needs_review: '待复核',
  error: '出错',
  cancelled: '已取消',
}

function formatShortDate(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function matchesQuery(searchText: string, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true
  const terms = normalizedQuery.split(/\s+/).filter(Boolean)
  return terms.every((term) => searchText.includes(term))
}

interface CommandPaletteDialogProps {
  onClose: () => void
  role: Role
  theme: 'light' | 'dark'
  onSelectTheme: (next: 'light' | 'dark') => void
  onOpenTour: () => void
  runs: RunSummary[]
  projects: ResearchProject[]
  loading: boolean
}

function CommandPaletteDialog({
  onClose,
  role,
  theme,
  onSelectTheme,
  onOpenTour,
  runs,
  projects,
  loading,
}: CommandPaletteDialogProps) {
  const navigate = useNavigate()
  const listboxId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const pointerDownOnScrim = useRef(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  useFocusTrap(dialogRef, onClose)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const normalizedQuery = query.trim().toLowerCase()

  const groups = useMemo<PaletteGroup[]>(() => {
    const result: PaletteGroup[] = []

    const pageItems: PaletteItem[] = NAV_COMMANDS.filter((spec) => spec.roles.includes(role))
      .map<PaletteItem>((spec) => ({
        id: spec.id,
        title: spec.title,
        subtitle: spec.subtitle,
        icon: spec.icon,
        hint: spec.to,
        prefetchTo: spec.to,
        searchText: [spec.title, spec.subtitle, spec.to, ...spec.keywords].join(' ').toLowerCase(),
        onSelect: () => navigate(spec.to),
      }))
      .filter((item) => matchesQuery(item.searchText, normalizedQuery))

    if (pageItems.length > 0) {
      result.push({ id: 'pages', label: '页面与新建', items: pageItems })
    }

    const runLimit = normalizedQuery ? 8 : 6
    const runItems: PaletteItem[] = runs
      .map<PaletteItem>((run) => {
        const entry = recentEntry(run.query)
        const statusLabel = RUN_STATUS_LABEL[run.status] ?? run.status
        const dateLabel = formatShortDate(run.created_at)
        const subtitle = [entry.source, dateLabel].filter(Boolean).join(' · ')
        const tags = Array.isArray(run.tags) ? run.tags : []
        const target = `/runs/${run.id}`
        return {
          id: `run-${run.id}`,
          title: entry.title,
          subtitle: subtitle || undefined,
          icon: run.status === 'running' ? 'activity' : 'file',
          status: run.status,
          statusLabel,
          prefetchTo: target,
          searchText: [entry.title, run.query, entry.source, statusLabel, run.id, ...tags]
            .filter(Boolean)
            .join(' ')
            .toLowerCase(),
          onSelect: () => navigate(target),
        }
      })
      .filter((item) => matchesQuery(item.searchText, normalizedQuery))
      .slice(0, runLimit)

    if (runItems.length > 0) {
      result.push({ id: 'runs', label: '近期研究任务', items: runItems })
    }

    const projectLimit = normalizedQuery ? 8 : 6
    const projectItems: PaletteItem[] = projects
      .map<PaletteItem>((project) => {
        const target = `/library?project=${encodeURIComponent(project.id)}`
        const stats = `${project.source_count ?? 0} 篇资料 · ${project.corpus_count ?? 0} 个分组`
        return {
          id: `project-${project.id}`,
          title: project.name,
          subtitle: project.description?.trim() || stats,
          icon: 'library',
          hint: stats,
          prefetchTo: '/library',
          searchText: [project.name, project.description, project.id, '项目', '资料库', 'project']
            .filter(Boolean)
            .join(' ')
            .toLowerCase(),
          onSelect: () => navigate(target),
        }
      })
      .filter((item) => matchesQuery(item.searchText, normalizedQuery))
      .slice(0, projectLimit)

    if (projectItems.length > 0) {
      result.push({ id: 'projects', label: '资料库项目', items: projectItems })
    }

    const nextTheme: 'light' | 'dark' = theme === 'dark' ? 'light' : 'dark'
    const themeTitle = nextTheme === 'dark' ? '切换到暗色暖炭主题' : '切换到亮色白瓷主题'
    const rawActionItems: PaletteItem[] = [
      {
        id: 'action-theme',
        title: themeTitle,
        subtitle:
          nextTheme === 'dark'
            ? 'Warm Matte Charcoal · 暖炭哑光暗色'
            : 'Apple Porcelain · 亮色白瓷',
        icon: nextTheme === 'dark' ? 'moon' : 'sun',
        searchText: [
          themeTitle,
          '主题',
          '外观',
          'theme',
          'dark',
          'light',
          '暗色',
          '亮色',
          '暖炭',
          '白瓷',
        ]
          .join(' ')
          .toLowerCase(),
        onSelect: () => onSelectTheme(nextTheme),
      },
      {
        id: 'action-tour',
        title: '打开使用引导',
        subtitle: '快速浏览工作台核心流程与快捷操作',
        icon: 'help',
        searchText: ['打开使用引导', '使用引导', '引导', '帮助', 'tour', 'help', 'onboarding']
          .join(' ')
          .toLowerCase(),
        onSelect: onOpenTour,
      },
    ]
    const actionItems = rawActionItems.filter((item) =>
      matchesQuery(item.searchText, normalizedQuery),
    )

    if (actionItems.length > 0) {
      result.push({ id: 'actions', label: '外观与操作', items: actionItems })
    }

    return result
  }, [role, runs, projects, theme, normalizedQuery, navigate, onSelectTheme, onOpenTour])

  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups])
  const safeActiveIndex =
    flatItems.length > 0 ? Math.min(Math.max(activeIndex, 0), flatItems.length - 1) : -1
  const activeItem = safeActiveIndex >= 0 ? flatItems[safeActiveIndex] : null
  const activeOptionId = activeItem ? `${listboxId}-${activeItem.id}` : undefined

  useEffect(() => {
    if (!activeOptionId) return
    const activeEl = document.getElementById(activeOptionId)
    activeEl?.scrollIntoView?.({ block: 'nearest' })
  }, [activeOptionId])

  const executeItem = useCallback(
    (item: PaletteItem) => {
      onClose()
      item.onSelect()
    },
    [onClose],
  )

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (flatItems.length > 0) {
        setActiveIndex((prev) => {
          const current = Math.min(Math.max(prev, 0), flatItems.length - 1)
          return (current + 1) % flatItems.length
        })
      }
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (flatItems.length > 0) {
        setActiveIndex((prev) => {
          const current = Math.min(Math.max(prev, 0), flatItems.length - 1)
          return (current - 1 + flatItems.length) % flatItems.length
        })
      }
      return
    }
    if (event.key === 'Home') {
      if (flatItems.length > 0 && document.activeElement !== inputRef.current) {
        event.preventDefault()
        setActiveIndex(0)
      }
      return
    }
    if (event.key === 'End') {
      if (flatItems.length > 0 && document.activeElement !== inputRef.current) {
        event.preventDefault()
        setActiveIndex(flatItems.length - 1)
      }
      return
    }
    if (event.key === 'Enter' && activeItem) {
      event.preventDefault()
      executeItem(activeItem)
    }
  }

  let runningIndex = 0

  return createPortal(
    <div
      className="spotlight-scrim"
      onPointerDown={(event) => {
        pointerDownOnScrim.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (pointerDownOnScrim.current && event.target === event.currentTarget) {
          onClose()
        }
        pointerDownOnScrim.current = false
      }}
    >
      <div
        ref={dialogRef}
        className="spotlight-dialog liquid-pill bubble-pop"
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="spotlight-input-row">
          <AppIcon
            name="search"
            size={16}
            strokeWidth={1.8}
            className="spotlight-search-icon"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="search"
            className="spotlight-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            placeholder="搜索研究任务、资料库项目、页面或快捷命令…"
            role="combobox"
            aria-label="搜索研究任务、资料库项目、页面或快捷命令"
            aria-expanded={flatItems.length > 0}
            aria-autocomplete="list"
            aria-controls={flatItems.length > 0 ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            autoComplete="off"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="spotlight-clear"
              tabIndex={-1}
              aria-label="清空搜索"
              onClick={() => {
                setQuery('')
                setActiveIndex(0)
                inputRef.current?.focus()
              }}
            >
              <AppIcon name="x" size={14} strokeWidth={1.8} aria-hidden="true" />
            </button>
          )}
          <kbd className="spotlight-kbd">ESC</kbd>
        </div>

        {groups.length === 0 ? (
          <div className="spotlight-list">
            <div className="spotlight-empty" role="status">
              未找到与「{query.trim()}」匹配的任务、项目或命令
            </div>
          </div>
        ) : (
          <div
            id={listboxId}
            className="spotlight-list"
            role="listbox"
            aria-label="命令与搜索结果"
          >
            {groups.map((group) => (
              <div
                key={group.id}
                className="spotlight-group"
                role="group"
                aria-label={group.label}
              >
                <div className="spotlight-group-label" aria-hidden="true">
                  {group.label}
                </div>
                {group.items.map((item) => {
                  const index = runningIndex
                  runningIndex += 1
                  const isActive = index === safeActiveIndex
                  const optionId = `${listboxId}-${item.id}`
                  return (
                    <button
                      key={item.id}
                      id={optionId}
                      type="button"
                      tabIndex={-1}
                      role="option"
                      aria-selected={isActive}
                      className={`spotlight-item${isActive ? ' is-active' : ''}`}
                      onMouseEnter={() => {
                        setActiveIndex(index)
                        if (item.prefetchTo) prefetchPath(item.prefetchTo)
                      }}
                      onClick={() => executeItem(item)}
                    >
                      <span className="spotlight-item-icon" aria-hidden="true">
                        <AppIcon name={item.icon} size={15} strokeWidth={1.7} />
                      </span>
                      <span className="spotlight-item-body">
                        <span className="spotlight-item-title">{item.title}</span>
                        {item.subtitle && (
                          <span className="spotlight-item-sub">{item.subtitle}</span>
                        )}
                      </span>
                      <span className="spotlight-item-meta">
                        {item.status && item.statusLabel && (
                          <span className="spotlight-status">
                            <i
                              className={`sidebar-recent-dot is-${item.status}`}
                              aria-hidden="true"
                            />
                            <span>{item.statusLabel}</span>
                          </span>
                        )}
                        {!item.status && item.hint && (
                          <span className="spotlight-item-hint">{item.hint}</span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        )}

        <div className="spotlight-foot">
          <div className="spotlight-foot-hints">
            <span>
              <kbd>↑</kbd>
              <kbd>↓</kbd> 选择
            </span>
            <span>
              <kbd>↵</kbd> 执行
            </span>
            <span>
              <kbd>ESC</kbd> 关闭
            </span>
          </div>
          {loading && <span className="spotlight-foot-status">同步数据中…</span>}
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** Apple Spotlight 风格全局命令面板（⌘K / Ctrl+K）：关闭态零 DOM 与零请求开销，打开时按需拉取任务与资料库项目。 */
export function CommandPalette({
  open,
  onClose,
  role,
  theme,
  onSelectTheme,
  onOpenTour,
}: CommandPaletteProps) {
  const runsQuery = useQuery({
    queryKey: ['runs', { limit: 12, spotlight: true }],
    queryFn: ({ signal }) => listRuns({ limit: 12 }, signal),
    enabled: open,
    staleTime: 15_000,
  })

  const projectsQuery = useQuery({
    queryKey: ['projects', { spotlight: true }],
    queryFn: ({ signal }) => listProjects(signal),
    enabled: open,
    staleTime: 30_000,
  })

  if (!open) return null

  const runs = Array.isArray(runsQuery.data) ? runsQuery.data : []
  const projects = Array.isArray(projectsQuery.data) ? projectsQuery.data : []
  const loading = runsQuery.isFetching || projectsQuery.isFetching

  return (
    <CommandPaletteDialog
      onClose={onClose}
      role={role}
      theme={theme}
      onSelectTheme={onSelectTheme}
      onOpenTour={onOpenTour}
      runs={runs}
      projects={projects}
      loading={loading}
    />
  )
}

export default CommandPalette
