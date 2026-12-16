import '../styles/views/showcase.css'
import '../styles/views/run-stage.css'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Link,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router-dom'
import { AppIcon } from '../components/AppIcon'
import DemoMasthead, { type DemoOutletContext } from '../components/DemoMasthead'
import OrchestrationPipeline from '../components/OrchestrationPipeline'
import ReportView, { type ActiveCitationInfo } from '../components/ReportView'
import StatsBar from '../components/StatsBar'
import { useSpecularRim } from '../hooks/useSpecularRim'
import {
  downloadMarkdownBlob,
  fetchDemoCatalog,
  fetchDemoRun,
  formatBytes,
  type DemoCatalog,
  type DemoMindmapImage,
  type DemoRunPayload,
} from '../lib/demoShowcase'
import { deriveResearchProgress } from '../lib/runProgress'
import type { ResearchEvent, StepRunStatus, WorkflowRun } from '../types'

type DemoTab = 'report' | 'pipeline' | 'mindmap' | 'deliverables'

interface DemoTocItem {
  id: string
  level: 2 | 3
  text: string
  sectionNum: string
  citationCount: number
  conflictCount: number
}

const numFmt = new Intl.NumberFormat('zh-CN')

function parseInitialTab(raw: string | null): DemoTab {
  if (raw === 'pipeline' || raw === 'mindmap' || raw === 'deliverables') {
    return raw
  }
  return 'report'
}

function parseMarkdownHeadingsFallback(markdown: string): DemoTocItem[] {
  const lines = markdown.split(/\r?\n/)
  const out: DemoTocItem[] = []
  let inFence = false
  let h2Count = 0
  let h3Count = 0

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = /^(#{2,3})\s+(.+)$/.exec(trimmed)
    if (!match) continue
    const text = match[2]
      .replace(/\[(\d+(?:,\s*\d+)*)\]/g, '')
      .replace(/[*_`]/g, '')
      .trim()
    if (!text || /^参考(文献|来源)$/.test(text)) continue
    const level: 2 | 3 = match[1].length === 3 ? 3 : 2
    if (level === 2) {
      h2Count += 1
      h3Count = 0
    } else {
      h3Count += 1
    }
    const sectionNum =
      level === 2
        ? String(h2Count).padStart(2, '0')
        : `${Math.max(1, h2Count)}.${h3Count}`
    out.push({
      id: `demo-sec-${out.length}`,
      level,
      text,
      sectionNum,
      citationCount: 0,
      conflictCount: 0,
    })
  }
  return out
}

function filterMilestoneEvents(events: readonly ResearchEvent[]): ResearchEvent[] {
  const out: ResearchEvent[] = []
  let prevMsg = ''
  for (const ev of events) {
    const msg = (ev.message || '').trim()
    if (!msg) continue
    if (msg === '模型返回的思考内容') {
      if (prevMsg === '模型返回的思考内容') continue
    }
    prevMsg = msg
    out.push(ev)
  }
  return out
}

function formatPaperLabel(url: string): string {
  const arxivMatch = /arxiv\.org\/abs\/([0-9.]+(?:v\d+)?)/i.exec(url)
  if (arxivMatch) return `arXiv:${arxivMatch[1]}`
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname}`
  } catch {
    return url
  }
}

export default function DemoDetailPage() {
  const { slug = 'cassi-review' } = useParams()
  const [searchParams] = useSearchParams()
  const ctx = useOutletContext<DemoOutletContext | undefined>()
  const navigate = useNavigate()
  const isGuest = ctx?.isGuest ?? true
  useSpecularRim({ enabled: isGuest })

  const [catalog, setCatalog] = useState<DemoCatalog | null>(null)
  const [data, setData] = useState<DemoRunPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [activeTab, setActiveTab] = useState<DemoTab>(() =>
    parseInitialTab(searchParams.get('tab')),
  )
  const [tocCollapsed, setTocCollapsed] = useState(false)
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [immersive, setImmersive] = useState(false)
  const [activeCite, setActiveCite] = useState<ActiveCitationInfo | null>(null)
  const [selectedAskExcerpt, setSelectedAskExcerpt] = useState<string | null>(null)
  const [railPortalEl, setRailPortalEl] = useState<HTMLDivElement | null>(null)

  const [tocItems, setTocItems] = useState<DemoTocItem[]>([])
  const [activeTocId, setActiveTocId] = useState('')
  const [conflictNodeCount, setConflictNodeCount] = useState(0)

  const [replayStepIdx, setReplayStepIdx] = useState<number | null>(null)
  const [showAllEvents, setShowAllEvents] = useState(false)
  const [mindmapWide, setMindmapWide] = useState(false)
  const [expandedImage, setExpandedImage] = useState<DemoMindmapImage | null>(null)

  const manuscriptRef = useRef<HTMLDivElement | null>(null)
  const citeCursorRef = useRef<number>(-1)

  const handleOpenLogin = useCallback(() => {
    if (ctx?.openLogin) {
      ctx.openLogin()
    } else {
      navigate('/welcome')
    }
  }, [ctx, navigate])

  const handleActiveCitationChange = useCallback(
    (info: ActiveCitationInfo | null) => {
      setActiveCite((prev) => {
        if (prev === null && info === null) return prev
        if (
          prev !== null &&
          info !== null &&
          prev.location === info.location &&
          prev.display === info.display
        ) {
          return prev
        }
        return info
      })
      if (info) {
        setRailCollapsed(false)
        setImmersive(false)
      }
    },
    [],
  )

  const handleAskSelection = useCallback((excerpt: string) => {
    setSelectedAskExcerpt(excerpt)
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchDemoCatalog()
      .then((cat) => {
        if (!cancelled) setCatalog(cat)
      })
      .catch(() => {
        // Catalog switcher is optional if single run still loads
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setData(null)
    setActiveCite(null)
    setSelectedAskExcerpt(null)
    setReplayStepIdx(null)
    setExpandedImage(null)
    setConflictNodeCount(0)
    citeCursorRef.current = -1

    const requestedTab = parseInitialTab(searchParams.get('tab'))
    setActiveTab(requestedTab)

    fetchDemoRun(slug)
      .then((payload) => {
        if (cancelled) return
        setData(payload)
        if (requestedTab === 'mindmap' && payload.mindmapImages.length === 0) {
          setActiveTab('report')
        }
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '未找到该公开示范课题')
        setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [slug, searchParams])

  // Interactive step-by-step replay timer on pipeline tab
  useEffect(() => {
    if (replayStepIdx === null || !data) return
    const total = Math.max(1, data.execution.steps.length)
    const timer = window.setTimeout(() => {
      if (replayStepIdx + 1 >= total) {
        setReplayStepIdx(null)
      } else {
        setReplayStepIdx(replayStepIdx + 1)
      }
    }, 680)
    return () => window.clearTimeout(timer)
  }, [replayStepIdx, data])

  // Close zoom lightbox on Escape
  useEffect(() => {
    if (!expandedImage) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setExpandedImage(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expandedImage])

  // Scan rendered headings & conflict badges inside .demo-manuscript
  useLayoutEffect(() => {
    if (!data || activeTab !== 'report') {
      return
    }
    const container = manuscriptRef.current
    if (!container) {
      setTocItems(parseMarkdownHeadingsFallback(data.markdown))
      return
    }

    const scanManuscript = () => {
      const nodes = container.querySelectorAll<HTMLElement>(
        '.markdown-content h2, .markdown-content h3, .structured-document-preview h2, .structured-document-preview h3, .cite-ref:not(.inert)',
      )
      const next: DemoTocItem[] = []
      let h2Count = 0
      let h3Count = 0
      let conflicts = 0

      for (const node of nodes) {
        if (node.closest('.report-references')) continue
        if (node.closest('.structured-chart-data')) continue
        if (node.classList.contains('cite-ref')) {
          const isConflict = node.classList.contains('is-conflict')
          if (isConflict) conflicts += 1
          if (!node.closest('.structured-document-preview')) {
            const current = next[next.length - 1]
            if (current) {
              current.citationCount += 1
              if (isConflict) current.conflictCount += 1
            }
          }
          continue
        }
        const text = (node.textContent ?? '')
          .replace(/\[(\d+(?:,\s*\d+)*)\]/g, '')
          .trim()
        if (!text || /^参考(文献|来源)$/.test(text) || text === '结构化报告') {
          continue
        }
        const level: 2 | 3 = node.tagName === 'H3' ? 3 : 2
        if (level === 2) {
          h2Count += 1
          h3Count = 0
        } else {
          h3Count += 1
        }
        const sectionNum =
          level === 2
            ? String(h2Count).padStart(2, '0')
            : `${Math.max(1, h2Count)}.${h3Count}`
        const headingId = `demo-sec-${next.length}`
        if (node.id !== headingId) node.id = headingId
        next.push({
          id: headingId,
          level,
          text,
          sectionNum,
          citationCount: 0,
          conflictCount: 0,
        })
      }

      // Mindmap reports organize primary branches as top-level `- [N0] ...` list items
      if (next.length <= 1) {
        const branchNodes = container.querySelectorAll<HTMLElement>(
          '.markdown-content > ul > li',
        )
        if (branchNodes.length > 0) {
          const branchItems: DemoTocItem[] = []
          branchNodes.forEach((li, idx) => {
            const firstLine = (li.textContent ?? '').split('\n', 1)[0]?.trim() ?? ''
            const clean = firstLine
              .replace(/\[(\d+(?:,\s*\d+)*)\]/g, '')
              .slice(0, 36)
              .trim()
            if (!clean) return
            const branchId = `demo-branch-${idx}`
            if (li.id !== branchId) li.id = branchId
            const branchCites = li.querySelectorAll('.cite-ref:not(.inert)').length
            const branchConflicts = li.querySelectorAll('.cite-ref.is-conflict').length
            branchItems.push({
              id: branchId,
              level: 2,
              text: clean,
              sectionNum: String(idx + 1).padStart(2, '0'),
              citationCount: branchCites,
              conflictCount: branchConflicts,
            })
          })
          if (branchItems.length > 0) {
            next.unshift(...branchItems)
          }
        }
      }

      const resolved =
        next.length > 0 ? next : parseMarkdownHeadingsFallback(data.markdown)

      setConflictNodeCount((prev) => (prev === conflicts ? prev : conflicts))
      setTocItems((prev) => {
        if (
          prev.length === resolved.length &&
          prev.every(
            (item, i) =>
              item.id === resolved[i].id &&
              item.level === resolved[i].level &&
              item.text === resolved[i].text &&
              item.citationCount === resolved[i].citationCount &&
              item.conflictCount === resolved[i].conflictCount,
          )
        ) {
          return prev
        }
        return resolved
      })
      setActiveTocId((prev) =>
        resolved.some((item) => item.id === prev) ? prev : (resolved[0]?.id ?? ''),
      )
    }

    scanManuscript()
    if (typeof MutationObserver !== 'function') return
    const observer = new MutationObserver(scanManuscript)
    observer.observe(container, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [data, activeTab])

  const scrollToHeading = useCallback((headingId: string) => {
    const target = document.getElementById(headingId)
    setActiveTocId(headingId)
    if (!target) return
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        block: 'start',
      })
    }
  }, [])

  const jumpCitation = useCallback((direction: 1 | -1, preferConflicts = true) => {
    const container = manuscriptRef.current
    if (!container) return
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches

    const conflictButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cite-ref.is-conflict:not(.inert)'),
    ).filter(
      (btn) =>
        !btn.closest('.report-references') && !btn.closest('.structured-chart-data'),
    )

    const allButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cite-ref:not(.inert)'),
    ).filter(
      (btn) =>
        !btn.closest('.report-references') && !btn.closest('.structured-chart-data'),
    )

    const pool =
      preferConflicts && conflictButtons.length > 0 ? conflictButtons : allButtons
    if (pool.length === 0) return

    const nextIdx =
      citeCursorRef.current < 0
        ? direction > 0
          ? 0
          : pool.length - 1
        : (citeCursorRef.current + direction + pool.length) % pool.length
    citeCursorRef.current = nextIdx
    const target = pool[nextIdx]
    target.scrollIntoView?.({
      block: 'center',
      behavior: reduced ? 'auto' : 'smooth',
    })
    target.classList.add('is-located-flash')
    window.setTimeout(() => target.classList.remove('is-located-flash'), 1200)
    target.focus?.({ preventScroll: true })
    target.click()
  }, [])

  const clickFirstCitation = useCallback(() => {
    const container = manuscriptRef.current
    if (!container) return
    const first = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.cite-ref:not(.inert)'),
    ).find(
      (btn) =>
        !btn.closest('.report-references') && !btn.closest('.structured-chart-data'),
    )
    if (!first) return
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    first.scrollIntoView?.({
      block: 'center',
      behavior: reduced ? 'auto' : 'smooth',
    })
    first.focus?.({ preventScroll: true })
    first.click()
  }, [])

  // Keyboard shortcuts on report tab: f toggles immersive, [ and ] cycle conflicts / citations
  useEffect(() => {
    if (!data || activeTab !== 'report' || expandedImage) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (
        document.querySelector(
          '[aria-modal="true"], .ui-select-popover, .cite-loupe, .selection-bubble',
        )
      ) {
        return
      }
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault()
        setImmersive((v) => !v)
      } else if (event.key === ']') {
        event.preventDefault()
        jumpCitation(1, true)
      } else if (event.key === '[') {
        event.preventDefault()
        jumpCitation(-1, true)
      } else if (event.key === 'Escape' && immersive && activeCite == null) {
        event.preventDefault()
        setImmersive(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [data, activeTab, expandedImage, immersive, activeCite, jumpCitation])

  const replaying = replayStepIdx !== null

  const displayedExecution = useMemo<WorkflowRun | null>(() => {
    if (!data) return null
    if (replayStepIdx === null) return data.execution
    return {
      ...data.execution,
      status: 'running',
      steps: data.execution.steps.map((step, idx) => {
        const status: StepRunStatus =
          idx < replayStepIdx
            ? 'succeeded'
            : idx === replayStepIdx
              ? 'running'
              : 'pending'
        return { ...step, status }
      }),
    }
  }, [data, replayStepIdx])

  const displayedEvents = useMemo<ResearchEvent[]>(() => {
    if (!data) return []
    if (replayStepIdx === null) return data.events
    const totalSteps = Math.max(1, data.execution.steps.length)
    const sliceLen = Math.max(
      1,
      Math.round(((replayStepIdx + 1) / totalSteps) * data.events.length),
    )
    return data.events.slice(0, sliceLen)
  }, [data, replayStepIdx])

  const pipelineProgress = useMemo(() => {
    if (!data || !displayedExecution) {
      return {
        percent: 0,
        completed: 0,
        total: 0,
        activeStep: null,
        currentLabel: '正在载入工作流',
        terminal: false,
        estimated: false,
      }
    }
    return deriveResearchProgress({
      execution: displayedExecution,
      events: displayedEvents,
      runStatus: replaying ? 'running' : data.meta.status,
    })
  }, [data, displayedExecution, displayedEvents, replaying])

  const milestoneEvents = useMemo(
    () => filterMilestoneEvents(displayedEvents),
    [displayedEvents],
  )

  if (loading) {
    return (
      <div className="demo-page">
        <DemoMasthead
          items={catalog?.items}
          currentSlug={slug}
          backTo="/demo"
          backLabel="全部示范课题"
        />
        <section className="empty-state specular-card" role="status" aria-live="polite">
          <div className="empty-state-icon">
            <AppIcon name="loader" size={20} className="spin" aria-hidden="true" />
          </div>
          <strong className="empty-state-title">正在开启公开循证精读工作台…</strong>
          <p>正在装载报告正文、原文核验摘录与多智能体执行轨迹。</p>
        </section>
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="demo-page">
        <DemoMasthead
          items={catalog?.items}
          backTo="/demo"
          backLabel="全部示范课题"
        />
        <section className="empty-state specular-card" role="alert">
          <div className="empty-state-icon">
            <AppIcon name="alert" size={20} aria-hidden="true" />
          </div>
          <strong className="empty-state-title">未找到该公开示范课题</strong>
          <p>
            未能找到标识为 <code>{slug}</code> 的公开示范快照（{error ?? 'HTTP 404'}）。
          </p>
          <div className="empty-state-actions">
            <Link to="/demo" className="btn btn-primary">
              <AppIcon name="arrow-left" size={14} aria-hidden="true" />
              <span>返回全部示范课题</span>
            </Link>
          </div>
        </section>
      </div>
    )
  }

  const { meta } = data
  const isNeedsReview = meta.status === 'needs_review'
  const hasConflicts = meta.stats.conflicted > 0 || conflictNodeCount > 0
  const replayFraction =
    replaying && replayStepIdx !== null
      ? (replayStepIdx + 1) / Math.max(1, data.execution.steps.length)
      : 1
  const markdownByteCount = new TextEncoder().encode(data.markdown).length
  const visibleEvents = showAllEvents ? displayedEvents : milestoneEvents

  const workbenchClasses = [
    'demo-workbench',
    tocCollapsed || immersive ? 'is-toc-collapsed' : '',
    railCollapsed || immersive ? 'is-rail-collapsed' : '',
    immersive ? 'is-immersive' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="demo-page">
      <DemoMasthead
        items={catalog?.items}
        currentSlug={slug}
        backTo="/demo"
        backLabel="全部示范课题"
      />

      <section className="demo-detail-head specular-card" aria-labelledby="demo-run-title">
        <div className="row between">
          <span className="eyebrow">
            {meta.categoryLabel} · {meta.createdDate}
          </span>
          {isNeedsReview ? (
            <span className="badge warning">
              待复核 · 检出 {meta.stats.conflicted} 处跨文献分歧并如实保留
            </span>
          ) : (
            <span className="badge success">已通过核验门禁</span>
          )}
        </div>

        <h1 id="demo-run-title" className="demo-detail-title">
          {meta.title}
        </h1>

        <div className="demo-detail-meta">
          <span>命题：{meta.query}</span>
          {meta.paperUrl && (
            <a
              href={meta.paperUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-link"
            >
              <AppIcon name="external" size={13} aria-hidden="true" />
              <span>{formatPaperLabel(meta.paperUrl)}</span>
            </a>
          )}
        </div>

        <div className="demo-detail-actions">
          {meta.deliverables.map((d) => (
            <a
              key={d.url}
              className="btn btn-secondary btn-sm"
              href={d.url}
              download={d.filename}
            >
              <AppIcon name="download" size={14} aria-hidden="true" />
              <span>
                下载 {d.format} ({formatBytes(d.bytes)})
              </span>
            </a>
          ))}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => downloadMarkdownBlob(meta.shortTitle, data.markdown)}
          >
            <AppIcon name="file" size={14} aria-hidden="true" />
            <span>下载 Markdown ({formatBytes(markdownByteCount)})</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => window.print()}
          >
            <AppIcon name="printer" size={14} aria-hidden="true" />
            <span>打印 / 导出 PDF</span>
          </button>
        </div>

        <div
          className={`alert demo-status-note${isNeedsReview ? ' warning' : ''}`}
          role="status"
        >
          <AppIcon
            name={isNeedsReview ? 'shield-alert' : 'shield'}
            size={15}
            aria-hidden="true"
          />
          <span>{meta.statusNote}</span>
        </div>
      </section>

      <div className="demo-tabs-bar">
        <div className="segmented" role="tablist" aria-label="示范工作台模式">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'report'}
            className={activeTab === 'report' ? 'is-active' : undefined}
            onClick={() => setActiveTab('report')}
          >
            研究报告 · 循证精读台
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'pipeline'}
            className={activeTab === 'pipeline' ? 'is-active' : undefined}
            onClick={() => setActiveTab('pipeline')}
          >
            多智能体编排与事件流 ({data.execution.steps.length} 步)
          </button>
          {data.mindmapImages.length > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'mindmap'}
              className={activeTab === 'mindmap' ? 'is-active' : undefined}
              onClick={() => setActiveTab('mindmap')}
            >
              全景思维导图 ({data.mindmapImages.length} 幅)
            </button>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'deliverables'}
            className={activeTab === 'deliverables' ? 'is-active' : undefined}
            onClick={() => setActiveTab('deliverables')}
          >
            同源交付物与子问题 ({meta.deliverables.length + 1} 项)
          </button>
        </div>

        {activeTab === 'report' && (
          <div className="row demo-reading-controls" aria-label="阅读面板控制">
            <button
              type="button"
              className={`btn btn-ghost btn-sm${!tocCollapsed && !immersive ? ' is-active' : ''}`}
              aria-pressed={!tocCollapsed && !immersive}
              onClick={() => {
                if (immersive) {
                  setImmersive(false)
                  setTocCollapsed(false)
                } else {
                  setTocCollapsed((v) => !v)
                }
              }}
            >
              <AppIcon name="panel-open" size={14} aria-hidden="true" />
              <span>目录</span>
            </button>
            <button
              type="button"
              className={`btn btn-ghost btn-sm${!railCollapsed && !immersive ? ' is-active' : ''}`}
              aria-pressed={!railCollapsed && !immersive}
              onClick={() => {
                if (immersive) {
                  setImmersive(false)
                  setRailCollapsed(false)
                } else {
                  setRailCollapsed((v) => !v)
                }
              }}
            >
              <AppIcon name="file-search" size={14} aria-hidden="true" />
              <span>引文对勘栏</span>
            </button>
            <button
              type="button"
              className={`btn btn-ghost btn-sm${immersive ? ' is-active' : ''}`}
              aria-pressed={immersive}
              onClick={() => setImmersive((v) => !v)}
            >
              <AppIcon name={immersive ? 'eye-off' : 'eye'} size={14} aria-hidden="true" />
              <span>沉浸精读 (f)</span>
            </button>
            {hasConflicts && (
              <button
                type="button"
                className="btn btn-secondary btn-sm demo-conflict-jump"
                onClick={() => jumpCitation(1, true)}
              >
                <AppIcon name="alert" size={14} aria-hidden="true" />
                <span>跳至分歧 ([ / ])</span>
              </button>
            )}
          </div>
        )}
      </div>

      {activeTab === 'report' && (
        <>
          {data.mindmapImages.length > 0 && (
            <div className="panel row between demo-mindmap-banner specular-card">
              <div className="row">
                <AppIcon name="mindmap" size={18} aria-hidden="true" />
                <div>
                  <strong>本课题同源生成了 {data.mindmapImages.length} 幅高清结构化思维导图</strong>
                  <p className="muted small">
                    所有导图节点均由下方已核验大纲同源编译，支持全景与分支大图缩放审阅及原图下载。
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setActiveTab('mindmap')}
              >
                <AppIcon name="mindmap" size={14} aria-hidden="true" />
                <span>查看全景思维导图 ({data.mindmapImages.length} 幅) →</span>
              </button>
            </div>
          )}

          {selectedAskExcerpt && (
            <div className="alert row between demo-ask-toast specular-card" role="status">
              <div className="row">
                <AppIcon name="chat" size={16} aria-hidden="true" />
                <span>
                  「划词追问」已捕获选段（{selectedAskExcerpt.slice(0, 36)}
                  {selectedAskExcerpt.length > 36 ? '…' : ''}）—
                  输入访问密钥后即可基于此报告与原文发起多轮追问
                </span>
              </div>
              <div className="row gap-sm">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleOpenLogin}
                >
                  <AppIcon name="key" size={13} aria-hidden="true" />
                  <span>输入访问密钥开启你的课题</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm icon-button"
                  aria-label="关闭追问提示"
                  onClick={() => setSelectedAskExcerpt(null)}
                >
                  <AppIcon name="x" size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          <div className={workbenchClasses}>
            <aside
              className="demo-toc specular-card"
              aria-label="报告章节目录"
              hidden={tocCollapsed || immersive}
            >
              <div className="row between" style={{ marginBottom: 8 }}>
                <span className="panel-kicker">§ 目录导览</span>
                <small className="muted tabular">{tocItems.length} 节</small>
              </div>
              {tocItems.length === 0 ? (
                <p className="muted small">当前文档无二级章节标题。</p>
              ) : (
                <ol className="demo-toc-list">
                  {tocItems.map((item) => {
                    const active = item.id === activeTocId
                    const linkCls = [
                      'demo-toc-link',
                      item.level === 3 ? 'is-h3' : '',
                      active ? 'is-active' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          className={linkCls}
                          aria-current={active ? 'location' : undefined}
                          onClick={() => scrollToHeading(item.id)}
                        >
                          <span className="mono muted">{item.sectionNum} </span>
                          <span>{item.text}</span>
                          {item.conflictCount > 0 ? (
                            <span className="badge warning" style={{ marginLeft: 6 }}>
                              {item.conflictCount} 分歧
                            </span>
                          ) : (
                            item.citationCount > 0 && (
                              <small className="muted tabular"> [{item.citationCount}]</small>
                            )
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ol>
              )}
            </aside>

            <article
              ref={manuscriptRef}
              className="demo-manuscript run-report-card specular-card"
              aria-label="研究报告正文"
            >
              <ReportView
                key={slug}
                markdown={data.markdown}
                streaming={false}
                findings={data.findings}
                citations={data.citations}
                bibliography={data.bibliography}
                document={data.document ?? undefined}
                evidencePortalTarget={railPortalEl}
                onActiveCitationChange={handleActiveCitationChange}
                onAskSelection={handleAskSelection}
              />
            </article>

            <aside
              className="demo-rail specular-card"
              aria-label="原文引文对勘栏"
              hidden={railCollapsed || immersive}
            >
              <div ref={setRailPortalEl} className="demo-rail-portal" />

              {activeCite == null && (
                <div className="demo-rail-empty">
                  <span className="panel-kicker">§ 原文证据对勘栏</span>
                  <h2>逐字溯源，拒绝幻觉。</h2>
                  <p className="muted small">
                    将指针<strong>悬停</strong>于正文任意 <code>[n]</code> 角标{' '}
                    <strong>140ms</strong> 即可弹出 Quick Look 速览；<strong>单击</strong>{' '}
                    <code>[n]</code> 可在此栏固定完整英文原文引述、上下文切片与{' '}
                    <strong>SHA-256</strong> 快照哈希核验记录。
                  </p>

                  <ul
                    className="stack"
                    style={{ listStyle: 'none', margin: '8px 0', padding: 0, textAlign: 'left', width: '100%' }}
                    aria-label="三阶循证角标图例"
                  >
                    <li className="row">
                      <span className="cite-ref is-corroborated" aria-hidden="true">
                        [n]
                      </span>
                      <div>
                        <strong>已交叉印证</strong>
                        <div className="muted">两篇及以上独立文献印证同一科学结论</div>
                      </div>
                    </li>
                    <li className="row">
                      <span className="cite-ref is-single" aria-hidden="true">
                        [n]
                      </span>
                      <div>
                        <strong>单一来源</strong>
                        <div className="muted">已通过原文逐字匹配与模型语义支持校验</div>
                      </div>
                    </li>
                    <li className="row">
                      <span className="cite-ref is-conflict" aria-hidden="true">
                        [n]
                      </span>
                      <div>
                        <strong>跨源分歧</strong>
                        <div className="muted">不同来源结论存在矛盾，系统如实并置保留</div>
                      </div>
                    </li>
                  </ul>

                  <div className="row gap-sm">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={clickFirstCitation}
                    >
                      <AppIcon name="file-search" size={14} aria-hidden="true" />
                      <span>试点首处引用</span>
                    </button>
                    {hasConflicts && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => jumpCitation(1, true)}
                      >
                        <AppIcon name="alert" size={14} aria-hidden="true" />
                        <span>直达首处分歧</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </aside>
          </div>
        </>
      )}

      {activeTab === 'pipeline' && (
        <div className="demo-pipeline-pane stack">
          <div className="panel row between demo-pipeline-toolbar specular-card">
            <div>
              <span className="panel-kicker">§ 多智能体运行时快照</span>
              <h2>真实 DAG 工作流与遥测回放</h2>
              <p className="muted small">
                以下为该课题实际执行时的工作流阶段、累计耗时、Token 消耗与底层事件轨迹。
              </p>
            </div>
            <button
              type="button"
              className={`btn ${replaying ? 'btn-secondary' : 'btn-primary'} btn-sm`}
              onClick={() => setReplayStepIdx(replaying ? null : 0)}
            >
              <AppIcon name={replaying ? 'stop' : 'play'} size={14} aria-hidden="true" />
              <span>{replaying ? '停止回放 · 显示终态' : '模拟回放执行过程'}</span>
            </button>
          </div>

          <StatsBar
            stats={
              replaying
                ? {
                    elapsed: meta.elapsedSec * replayFraction,
                    total_tokens: Math.round(meta.totalTokens * replayFraction),
                    sources: Math.max(1, Math.round(meta.stats.uniqueSources * replayFraction)),
                    tokens_estimated: true,
                  }
                : {
                    elapsed: meta.elapsedSec,
                    total_tokens: meta.totalTokens,
                    sources: meta.stats.uniqueSources,
                    tokens_estimated: false,
                  }
            }
            detail={null}
            progress={pipelineProgress}
            live={
              replaying
                ? {
                    elapsed: meta.elapsedSec * replayFraction,
                    tokens: Math.round(meta.totalTokens * replayFraction),
                    findings: Math.max(1, Math.round(meta.stats.uniqueSources * replayFraction)),
                  }
                : null
            }
            liveActive={replaying}
            connectionStatus={
              replaying
                ? 'streaming'
                : isNeedsReview
                  ? 'needs_review'
                  : 'done'
            }
          />

          <OrchestrationPipeline
            execution={displayedExecution}
            events={displayedEvents}
            runStatus={replaying ? 'running' : meta.status}
          />

          <section className="panel stack demo-subquestions-card specular-card" aria-label="研究规划与子问题拆解">
            <span className="panel-kicker">§ 规划智能体拆解</span>
            <h3>研究边界界定与证据子问题 ({data.subQuestions.length} 项)</h3>
            {data.interpretation && (
              <p className="muted small">{data.interpretation}</p>
            )}
            <ol className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {data.subQuestions.map((sq, idx) => (
                <li key={idx} className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                  <span className="badge tabular">Q{idx + 1}</span>
                  <span>{sq}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="panel stack demo-events-card specular-card" aria-label="里程碑事件流日志">
            <div className="row between">
              <div>
                <span className="panel-kicker">§ 运行时审计轨迹</span>
                <h3>
                  事件流记录（显示 {visibleEvents.length} / 共 {displayedEvents.length} 条）
                </h3>
              </div>
              {displayedEvents.length > milestoneEvents.length && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setShowAllEvents((v) => !v)}
                >
                  <span>
                    {showAllEvents
                      ? '仅看关键里程碑'
                      : `展开全部 ${displayedEvents.length} 条事件`}
                  </span>
                </button>
              )}
            </div>
            <ol className="stack tabular" style={{ gap: 8, listStyle: 'none', margin: 0, padding: 0 }}>
              {visibleEvents.map((ev, idx) => (
                <li key={`${ev.elapsed}-${idx}`} className="row demo-event-row">
                  <span className="mono muted">+{ev.elapsed.toFixed(1)}s</span>
                  <span className="badge">{ev.stage}</span>
                  <span>{ev.message}</span>
                  {typeof ev.tokens === 'number' && ev.tokens > 0 && (
                    <small className="muted">{numFmt.format(ev.tokens)} tok</small>
                  )}
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}

      {activeTab === 'mindmap' && data.mindmapImages.length > 0 && (
        <section className="demo-mindmap-pane stack" aria-label="全景思维导图画廊">
          <div className="row between">
            <div>
              <span className="panel-kicker">§ 同源结构化导图</span>
              <h2>全景总览与核心分支图示 ({data.mindmapImages.length} 幅)</h2>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              aria-pressed={mindmapWide}
              onClick={() => setMindmapWide((v) => !v)}
            >
              <AppIcon name="zoom-in" size={14} aria-hidden="true" />
              <span>{mindmapWide ? '切换双列网格' : '切换单列宽幅'}</span>
            </button>
          </div>

          <div
            className="demo-mindmap-grid"
            style={mindmapWide ? { gridTemplateColumns: 'minmax(0, 1fr)' } : undefined}
          >
            {data.mindmapImages.map((img) => (
              <figure key={img.url} className="demo-mindmap-card specular-card">
                <button
                  type="button"
                  style={{ background: 'transparent', border: 0, cursor: 'zoom-in', padding: 0 }}
                  aria-label={`放大查看 ${img.label}`}
                  onClick={() => setExpandedImage(img)}
                >
                  <img src={img.url} alt={img.label} loading="lazy" />
                </button>
                <figcaption className="row between">
                  <div>
                    <strong>{img.label}</strong>
                    <small className="muted tabular"> · PNG · {formatBytes(img.bytes)}</small>
                  </div>
                  <div className="row gap-sm">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setExpandedImage(img)}
                    >
                      <AppIcon name="zoom-in" size={13} aria-hidden="true" />
                      <span>放大检视</span>
                    </button>
                    <a
                      className="btn btn-secondary btn-sm"
                      href={img.url}
                      download
                    >
                      <AppIcon name="download" size={13} aria-hidden="true" />
                      <span>下载 PNG</span>
                    </a>
                  </div>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      {activeTab === 'deliverables' && (
        <div className="demo-deliverables-pane stack">
          <section className="panel stack specular-card demo-deliverables-section" aria-label="同源多格式交付物">
            <div>
              <span className="panel-kicker">§ 同源编译产物</span>
              <h2>真实可下载交付样张</h2>
              <p className="muted small">
                所有排版成品均由同一份已核验结构化文档编译生成，不含任何手工二次润色。
              </p>
            </div>

            <div className="demo-deliverable-grid">
              {meta.deliverables.map((d) => (
                <div key={d.url} className="demo-deliverable-card specular-card">
                  <div className="demo-deliverable-meta">
                    <strong>{d.label}</strong>
                    <small>
                      {d.format} · {formatBytes(d.bytes)} · {d.filename}
                    </small>
                  </div>
                  <a
                    className="btn btn-primary btn-sm"
                    href={d.url}
                    download={d.filename}
                  >
                    <AppIcon name="download" size={14} aria-hidden="true" />
                    <span>下载 {d.format}</span>
                  </a>
                </div>
              ))}

              {data.mindmapImages.map((img) => (
                <div key={img.url} className="demo-deliverable-card specular-card">
                  <div className="demo-deliverable-meta">
                    <strong>{img.label}</strong>
                    <small>
                      导图 PNG · {formatBytes(img.bytes)}
                    </small>
                  </div>
                  <a className="btn btn-secondary btn-sm" href={img.url} download>
                    <AppIcon name="download" size={14} aria-hidden="true" />
                    <span>下载 PNG</span>
                  </a>
                </div>
              ))}

              <div className="demo-deliverable-card specular-card">
                <div className="demo-deliverable-meta">
                  <strong>Markdown 学术原稿（含参考来源）</strong>
                  <small>
                    MD · {formatBytes(markdownByteCount)} · {meta.shortTitle}.md
                  </small>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => downloadMarkdownBlob(meta.shortTitle, data.markdown)}
                >
                  <AppIcon name="download" size={14} aria-hidden="true" />
                  <span>下载 MD</span>
                </button>
              </div>
            </div>
          </section>

          <section
            className="panel stack demo-quality-breakdown specular-card"
            aria-label="质量门禁核验明细"
          >
            <div>
              <span className="panel-kicker">§ 诚实质量门禁账本</span>
              <h2>四维证据核验分解</h2>
            </div>
            <div className="demo-stats-strip">
              <div>
                <strong>
                  {meta.stats.verified} / {meta.stats.total}
                </strong>
                <small>原文逐字匹配（SHA-256 哈希存证）</small>
              </div>
              <div>
                <strong>{meta.stats.semanticSupported}</strong>
                <small>模型语义支持（定量与定性陈述一致性）</small>
              </div>
              <div>
                <strong>{meta.stats.corroborated}</strong>
                <small>多源交叉印证（另有 {meta.stats.singleSource} 条单源标注）</small>
              </div>
              <div>
                <strong>{meta.stats.conflicted}</strong>
                <small>跨源分歧保留（不抹平矛盾，诚实提示复核）</small>
              </div>
            </div>
          </section>

          <section className="panel stack demo-subquestions-card specular-card" aria-label="分解子问题清单">
            <div>
              <span className="panel-kicker">§ 问题分解结构</span>
              <h2>同源证据子问题 ({data.subQuestions.length} 项)</h2>
            </div>
            <ol className="stack" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {data.subQuestions.map((sq, idx) => (
                <li key={idx} className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
                  <span className="badge tabular">Q{idx + 1}</span>
                  <span>{sq}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}

      {expandedImage && (
        <div
          className="demo-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={expandedImage.label}
          style={{
            alignItems: 'center',
            background: 'rgba(0, 0, 0, 0.65)',
            display: 'flex',
            inset: 0,
            justifyContent: 'center',
            padding: 24,
            position: 'fixed',
            zIndex: 90,
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) setExpandedImage(null)
          }}
        >
          <div
            className="panel stack demo-lightbox-dialog specular-card"
            style={{ maxHeight: '90vh', maxWidth: 'min(1180px, 95vw)', overflow: 'auto', width: '100%' }}
          >
            <div className="row between">
              <strong>
                {expandedImage.label} ({formatBytes(expandedImage.bytes)})
              </strong>
              <div className="row gap-sm">
                <a
                  className="btn btn-secondary btn-sm"
                  href={expandedImage.url}
                  download
                >
                  <AppIcon name="download" size={14} aria-hidden="true" />
                  <span>下载原图</span>
                </a>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setExpandedImage(null)}
                >
                  <AppIcon name="x" size={14} aria-hidden="true" />
                  <span>关闭</span>
                </button>
              </div>
            </div>
            <div style={{ background: '#fff', borderRadius: 10, overflow: 'auto', padding: 12 }}>
              <img
                src={expandedImage.url}
                alt={expandedImage.label}
                style={{ display: 'block', height: 'auto', width: '100%' }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
