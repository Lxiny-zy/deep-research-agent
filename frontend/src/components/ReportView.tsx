import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
} from 'react'
import { createPortal } from 'react-dom'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { mathRemarkPlugins, mathRehypePlugins, normalizeMathMarkdown } from '../lib/scientificMath'
import { safeHref } from '../lib/safeHref'
import {
  CITE_HREF_PREFIX,
  citedSources,
  findingsForUrl,
  referenceTextFor,
  remarkCitations,
  resolveCitationTargets,
  stripTrailingReferences,
} from '../lib/evidence'
import type { Finding, ReportBibliography, ReportDocument } from '../types'
import StructuredDocumentPreview, { type CitationRenderer } from './StructuredDocumentPreview'
import {
  catalogForReport,
  citedDocuments,
  citationLocations,
  citationOccurrence,
  documentNumber,
  reviewedFindings,
} from '../lib/bibliography'
import { AppIcon } from './AppIcon'
import EvidencePanel from './EvidencePanel'
import EvidenceOverview from './EvidenceOverview'
import ReportStreamingText from './ReportStreamingText'
import { verificationText } from '../lib/verificationText'

const REMARK_PLUGINS = [remarkGfm, ...mathRemarkPlugins, remarkCitations]

type EpistemicTier = 'is-conflict' | 'is-corroborated' | 'is-single'

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

function deriveEpistemicTier(matched: Finding[]): EpistemicTier | undefined {
  if (matched.length === 0) return undefined
  if (
    matched.some(
      (f) =>
        f.verification.consistency_status === 'conflicted' ||
        f.verification.corroboration_status === 'disputed' ||
        f.verification.semantic_status === 'unsupported' ||
        f.verification.quantity_status === 'unsupported',
    )
  ) {
    return 'is-conflict'
  }
  if (
    matched.some(
      (f) =>
        f.verification.status === 'verified' &&
        f.verification.corroboration_status === 'corroborated' &&
        f.verification.semantic_status !== 'unsupported' &&
        f.verification.quantity_status !== 'unsupported',
    )
  ) {
    return 'is-corroborated'
  }
  if (
    matched.some(
      (f) =>
        f.verification.status === 'verified' &&
        f.verification.semantic_status !== 'unsupported' &&
        f.verification.quantity_status !== 'unsupported',
    )
  ) {
    return 'is-single'
  }
  return undefined
}

function pickLoupeFinding(matched: Finding[], tier: EpistemicTier | undefined): Finding | undefined {
  if (matched.length === 0) return undefined
  if (tier === 'is-conflict') {
    return (
      matched.find(
        (f) =>
          f.verification.consistency_status === 'conflicted' ||
          f.verification.corroboration_status === 'disputed' ||
          f.verification.semantic_status === 'unsupported' ||
          f.verification.quantity_status === 'unsupported',
      ) ?? matched[0]
    )
  }
  if (tier === 'is-corroborated') {
    return (
      matched.find(
        (f) =>
          f.verification.status === 'verified' &&
          f.verification.corroboration_status === 'corroborated' &&
          f.verification.semantic_status !== 'unsupported' &&
          f.verification.quantity_status !== 'unsupported',
      ) ?? matched[0]
    )
  }
  if (tier === 'is-single') {
    return (
      matched.find(
        (f) =>
          f.verification.status === 'verified' &&
          f.verification.semantic_status !== 'unsupported' &&
          f.verification.quantity_status !== 'unsupported',
      ) ?? matched[0]
    )
  }
  return matched[0]
}

function epistemicStatusMeta(
  tier: EpistemicTier | undefined,
  isUnboundScope?: boolean,
): { label: string; badgeCls: string } {
  if (tier === 'is-conflict') return { label: '来源存在分歧', badgeCls: 'stamp-errata' }
  if (isUnboundScope) return { label: '来源记录预览', badgeCls: 'stamp-muted' }
  if (tier === 'is-corroborated') return { label: '双源交叉印证', badgeCls: 'stamp-active' }
  if (tier === 'is-single') return { label: '原文已匹配 · 单一来源', badgeCls: 'stamp-muted' }
  return { label: '原文引用', badgeCls: 'stamp-muted' }
}

interface HoverCitationOptions {
  occurrenceNote?: string
  isUnboundScope?: boolean
}

interface CitationLoupeState {
  link: string
  display: number
  url: string
  tier: EpistemicTier | undefined
  isUnboundScope?: boolean
  sourceTitle: string
  host: string
  quote: string
  occurrenceNote?: string
  left: number
  top: number
  placement: 'above' | 'below'
}

interface SelectionBubbleState {
  text: string
  left: number
  top: number
  placement: 'above' | 'below'
}

interface ReportCitationContextValue {
  targets: string[]
  findings: Finding[]
  streaming: boolean
  catalog: ReturnType<typeof catalogForReport>
  onSelectCitation: (
    trigger: HTMLButtonElement,
    indices: number[],
    link: string,
    occurrenceId: string | null,
  ) => void
  onHoverCitationStart: (
    trigger: HTMLButtonElement,
    link: string,
    display: number,
    url: string,
    tier: EpistemicTier | undefined,
    matched: Finding[],
    options?: HoverCitationOptions,
  ) => void
  onHoverCitationEnd: () => void
}

const ReportCitationContext = createContext<ReportCitationContextValue | null>(null)
const ActiveCitationContext = createContext<string | null>(null)
const LoupedCitationContext = createContext<string | null>(null)

function ReportCitationLink({
  href,
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const ctx = useContext(ReportCitationContext)
  const activeTarget = useContext(ActiveCitationContext)
  const loupedLink = useContext(LoupedCitationContext)
  const link = href ?? ''
  if (!link.startsWith(CITE_HREF_PREFIX) || !ctx) {
    const safe = safeHref(link)
    if (!safe && !link.startsWith('#')) {
      return <span>{children}</span>
    }
    return (
      <a
        href={safe ?? link}
        target={safe ? '_blank' : undefined}
        rel={safe ? 'noreferrer' : undefined}
        {...rest}
      >
        {children}
      </a>
    )
  }
  const {
    targets,
    findings,
    streaming,
    catalog,
    onSelectCitation,
    onHoverCitationStart,
    onHoverCitationEnd,
  } = ctx
  const occurrence = citationOccurrence(link, catalog)
  const indices = occurrence?.locations ?? citationLocations(link)
  const n = indices[0]
  const display = documentNumber(catalog, n)
  const url = targets[n - 1]

  let matched: Finding[] = []
  let tier: EpistemicTier | undefined
  let occurrenceNote: string | undefined
  let isUnboundScope = false

  if (occurrence) {
    if (occurrence.scope === 'reviewed_unit') {
      matched = reviewedFindings(findings, occurrence, targets)
      tier = deriveEpistemicTier(matched)
    } else if (occurrence.scope === 'fulltext_review' || occurrence.scope === 'unused_location') {
      matched = []
      tier = undefined
      occurrenceNote =
        occurrence.review_note?.trim() ||
        (occurrence.scope === 'fulltext_review'
          ? '全文核查记录，不以单条摘录证明内容缺失'
          : '该引用位置未被本次核验选用')
    } else {
      const urlFindings =
        indices.length > 1
          ? indices.flatMap((idx) => findingsForUrl(findings, targets[idx - 1]))
          : findingsForUrl(findings, url)
      matched = urlFindings
      const urlTier = deriveEpistemicTier(urlFindings)
      tier = urlTier === 'is-conflict' ? 'is-conflict' : undefined
      isUnboundScope = true
    }
  } else {
    const urlFindings =
      indices.length > 1
        ? indices.flatMap((idx) => findingsForUrl(findings, targets[idx - 1]))
        : findingsForUrl(findings, url)
    matched = urlFindings
    const urlTier = deriveEpistemicTier(urlFindings)
    tier = urlTier === 'is-conflict' ? 'is-conflict' : undefined
    isUnboundScope = true
  }

  const clickable = Boolean(url) && (!streaming || matched.length > 0)
  if (!clickable) {
    // 无证据数据（流式阶段/来源无结构化 findings）：降级为不可点击角标
    return <span className="cite-ref inert">{children}</span>
  }
  const isActive = activeTarget === link
  const baseLabel = `查看引用 ${display} 的证据`
  const ariaLabel = tier ? `${baseLabel} · ${epistemicStatusMeta(tier).label}` : baseLabel
  const hoverOptions: HoverCitationOptions | undefined =
    occurrenceNote || isUnboundScope ? { occurrenceNote, isUnboundScope } : undefined
  return (
    <button
      type="button"
      className={`cite-ref${tier ? ` ${tier}` : ''}${isActive ? ' active' : ''}`}
      data-epistemic={tier}
      title={url}
      aria-label={ariaLabel}
      aria-describedby={loupedLink === link ? 'cite-quick-loupe' : undefined}
      aria-controls="evidence-panel"
      aria-expanded={isActive}
      aria-pressed={isActive}
      onMouseEnter={(event) => {
        onHoverCitationStart(event.currentTarget, link, display, url, tier, matched, hoverOptions)
      }}
      onMouseLeave={onHoverCitationEnd}
      onFocus={(event) => {
        onHoverCitationStart(event.currentTarget, link, display, url, tier, matched, hoverOptions)
      }}
      onBlur={onHoverCitationEnd}
      onClick={(event) => {
        onHoverCitationEnd()
        onSelectCitation(event.currentTarget, indices, link, occurrence?.id ?? null)
      }}
    >
      {children}
    </button>
  )
}

function StructuredCitationButton({
  indices,
  label,
  link,
  tier,
  onSelect,
  onHoverStart,
  onHoverEnd,
  children,
}: {
  indices: number[]
  label: string
  link: string
  tier?: EpistemicTier
  onSelect: (trigger: HTMLButtonElement, indices: number[], link: string) => void
  onHoverStart?: (trigger: HTMLButtonElement) => void
  onHoverEnd?: () => void
  children: React.ReactNode
}) {
  const activeTarget = useContext(ActiveCitationContext)
  const loupedLink = useContext(LoupedCitationContext)
  const isActive = activeTarget === link
  return (
    <button
      type="button"
      className={`cite-ref${tier ? ` ${tier}` : ''}${isActive ? ' active' : ''}`}
      data-epistemic={tier}
      aria-label={label}
      aria-describedby={loupedLink === link ? 'cite-quick-loupe' : undefined}
      aria-controls="evidence-panel"
      aria-expanded={isActive}
      aria-pressed={isActive}
      onMouseEnter={(event) => onHoverStart?.(event.currentTarget)}
      onMouseLeave={onHoverEnd}
      onFocus={(event) => onHoverStart?.(event.currentTarget)}
      onBlur={onHoverEnd}
      onClick={(event) => {
        onHoverEnd?.()
        onSelect(event.currentTarget, indices, link)
      }}
    >
      {children}
    </button>
  )
}

const MARKDOWN_COMPONENTS: Components = {
  pre: ({ children }) => (
    <pre tabIndex={0} aria-label="代码示例">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="markdown-table-scroll" tabIndex={0}>
      <table className="booktabs">{children}</table>
    </div>
  ),
  a: ReportCitationLink,
}

const ReportMarkdownBody = memo(function ReportMarkdownBody({ body }: { body: string }) {
  return (
    <Markdown
      remarkPlugins={REMARK_PLUGINS}
      rehypePlugins={mathRehypePlugins}
      components={MARKDOWN_COMPONENTS}
    >
      {body}
    </Markdown>
  )
})

export interface ActiveCitationInfo {
  location: number
  display: number
}

// 可审计报告视图：
// - [n] 引用渲染为可点击角标（有匹配 findings 时），点击打开证据侧栏；
// - 报告头部证据链概览条分开展示原文匹配、语义支持、交叉印证、冲突与来源拦截；
//   拦截数来自事件流 source_policy 审计事件，拿不到时保留其余统计并注明。
// 流式阶段 findings/citations 可能为空——引用降级为不可点击的普通角标，不显示概览条。
export default function ReportView({
  markdown,
  streaming,
  isLive,
  findings = [],
  citations = [],
  blockedSources = null,
  finalReview,
  bibliography,
  document,
  evidencePortalTarget,
  onActiveCitationChange,
  onAskSelection,
}: {
  markdown: string
  streaming: boolean
  isLive?: boolean
  findings?: Finding[]
  citations?: string[]
  blockedSources?: number | null
  finalReview?: { status: string; issues: string[]; fallback?: boolean }
  bibliography?: ReportBibliography | null
  document?: ReportDocument
  evidencePortalTarget?: HTMLElement | null
  onActiveCitationChange?: (citation: ActiveCitationInfo | null) => void
  onAskSelection?: (excerpt: string) => void
}) {
  const [activeLocations, setActiveLocations] = useState<number[]>([])
  const [activeTarget, setActiveTarget] = useState<string | null>(null)
  const [selectedOccurrenceId, setSelectedOccurrenceId] = useState<string | null>(null)
  const [browsingSource, setBrowsingSource] = useState(false)
  const [loupe, setLoupe] = useState<CitationLoupeState | null>(null)
  const [selectionBubble, setSelectionBubble] = useState<SelectionBubbleState | null>(null)
  const [selectionCopied, setSelectionCopied] = useState(false)
  const activeCitation = activeLocations[0] ?? null
  const citationTriggerRef = useRef<HTMLButtonElement | null>(null)
  const citationViewportAnchorRef = useRef<{ element: HTMLElement; top: number } | null>(null)
  const reportViewRef = useRef<HTMLDivElement | null>(null)
  const reportBodyRef = useRef<HTMLDivElement | null>(null)
  const selectionBubbleRef = useRef<HTMLDivElement | null>(null)
  const hoverTimerRef = useRef<number | null>(null)
  const selectionCopyTimerRef = useRef<number | null>(null)
  const lastPointerTypeRef = useRef<string>('mouse')

  const recordAnchor = useCallback((trigger: HTMLElement | null) => {
    if (!trigger || !trigger.isConnected) {
      citationViewportAnchorRef.current = null
      return
    }
    citationViewportAnchorRef.current = {
      element: trigger,
      top: trigger.getBoundingClientRect().top,
    }
  }, [])

  useLayoutEffect(() => {
    const anchor = citationViewportAnchorRef.current
    citationViewportAnchorRef.current = null
    if (!anchor || !anchor.element.isConnected) return
    const deltaY = anchor.element.getBoundingClientRect().top - anchor.top
    if (Math.abs(deltaY) >= 0.5 && typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      try {
        window.scrollTo({ top: window.scrollY + deltaY, left: window.scrollX, behavior: 'auto' })
      } catch {
        window.scrollTo(window.scrollX, window.scrollY + deltaY)
      }
    }
  }, [activeCitation, activeTarget, selectedOccurrenceId])

  const setActiveCitation = useCallback((value: number | null) => {
    setActiveLocations(value == null ? [] : [value])
    setActiveTarget(value == null ? null : `#cite-${value}`)
    setSelectedOccurrenceId(null)
    setBrowsingSource(value != null)
  }, [])
  const targets = useMemo(
    () => (streaming ? [] : resolveCitationTargets(markdown, citations)),
    [markdown, citations, streaming],
  )
  const catalog = useMemo(
    () => (streaming ? undefined : catalogForReport(markdown, targets, bibliography)),
    [markdown, targets, bibliography, streaming],
  )
  const activeUrl = activeCitation != null ? targets[activeCitation - 1] : undefined
  const activeDisplayCitation =
    activeCitation != null && activeUrl ? documentNumber(catalog, activeCitation) : null

  useEffect(() => {
    if (activeCitation != null && activeUrl && activeDisplayCitation != null) {
      onActiveCitationChange?.({ location: activeCitation, display: activeDisplayCitation })
    } else {
      onActiveCitationChange?.(null)
    }
  }, [activeCitation, activeUrl, activeDisplayCitation, onActiveCitationChange])
  // 参考来源列表。结构化文档把「## 参考来源」从正文里剥掉并放进独立的
  // references 字段（见 report/assemble.py 的 _body），所以正文本身不再带
  // 这一段——不在这里补渲染，读者就只剩下角标，没有可平铺核对的来源清单。
  const cited = useMemo(() => citedSources(targets), [targets])
  // 正文统一剥掉尾部的参考来源段：来源由下面独立成节渲染，两种数据源
  // （结构化文档已剥离 / 旧 report.markdown 未剥离）因此行为一致，不会有
  // 一种路径印两遍、另一种路径不印。
  const body = useMemo(
    () => (streaming ? markdown : (catalog?.body ?? stripTrailingReferences(markdown))),
    [markdown, streaming, catalog],
  )
  // 流式阶段正文按纯文本显示，不必每批增量都重做公式归一化
  const normalizedBody = useMemo(
    () => (streaming ? '' : normalizeMathMarkdown(body)),
    [body, streaming],
  )
  const closeEvidence = useCallback(() => {
    setActiveCitation(null)
  }, [setActiveCitation])
  const selectedOccurrence = selectedOccurrenceId
    ? citationOccurrence(`#cite-o-${selectedOccurrenceId}`, catalog)
    : undefined
  useEffect(() => {
    if (selectedOccurrenceId && !selectedOccurrence) closeEvidence()
  }, [selectedOccurrenceId, selectedOccurrence, closeEvidence])

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }, [])

  const onHoverCitationEnd = useCallback(() => {
    clearHoverTimer()
    setLoupe(null)
  }, [clearHoverTimer])

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current)
      if (selectionCopyTimerRef.current !== null) window.clearTimeout(selectionCopyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!loupe) return
    const dismiss = () => {
      clearHoverTimer()
      setLoupe(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        dismiss()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [loupe, clearHoverTimer])

  useEffect(() => {
    if (!selectionBubble) return
    const dismiss = () => {
      setSelectionBubble(null)
      setSelectionCopied(false)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && selectionBubbleRef.current?.contains(event.target)) {
        return
      }
      dismiss()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        dismiss()
      }
    }
    const onSelectionChange = () => {
      if (selectionCopyTimerRef.current !== null) return
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) dismiss()
    }
    window.document.addEventListener('pointerdown', onPointerDown, true)
    window.document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', dismiss, true)
    return () => {
      window.document.removeEventListener('pointerdown', onPointerDown, true)
      window.document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', dismiss, true)
    }
  }, [selectionBubble])

  const onHoverCitationStart = useCallback(
    (
      trigger: HTMLButtonElement,
      link: string,
      display: number,
      url: string,
      tier: EpistemicTier | undefined,
      matched: Finding[],
      options?: HoverCitationOptions,
    ) => {
      if (streaming || lastPointerTypeRef.current === 'touch') return
      clearHoverTimer()
      const primary = pickLoupeFinding(matched, tier)
      const effectiveUrl = primary?.source_url || url
      const resolvedIdx = targets.findIndex((t) => t === effectiveUrl)
      const effectiveDisplay = resolvedIdx >= 0 ? documentNumber(catalog, resolvedIdx + 1) : display
      const catalogTitle = catalog?.documents
        .find((doc) => doc.index === effectiveDisplay)
        ?.title?.trim()
      const sourceTitle = primary?.verification.source_title?.trim() || catalogTitle || ''
      const host = hostOf(effectiveUrl)
      const quote = (primary?.evidence_quote?.trim() || '').slice(0, 240)
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null
        if (!trigger.isConnected) return
        const rect = trigger.getBoundingClientRect()
        const containerRect = reportViewRef.current?.getBoundingClientRect()
        const vw = window.innerWidth || 1024
        const loupeWidth = Math.min(340, Math.max(240, vw - 24))
        const hasBounds = containerRect != null && containerRect.width > loupeWidth + 16
        const minLeft = hasBounds ? Math.max(12, containerRect.left + 8) : 12
        const maxLeft = hasBounds
          ? Math.max(minLeft, Math.min(vw - loupeWidth - 12, containerRect.right - loupeWidth - 8))
          : Math.max(12, vw - loupeWidth - 12)
        const centered = rect.left + rect.width / 2 - loupeWidth / 2
        const left = Math.max(minLeft, Math.min(maxLeft, centered))
        const placeBelow = rect.top < 176
        const top = placeBelow ? rect.bottom + 8 : rect.top - 8
        setLoupe({
          link,
          display: effectiveDisplay,
          url: effectiveUrl,
          tier,
          isUnboundScope: options?.isUnboundScope,
          sourceTitle,
          host,
          quote,
          occurrenceNote: options?.occurrenceNote,
          left,
          top,
          placement: placeBelow ? 'below' : 'above',
        })
      }, 140)
    },
    [streaming, clearHoverTimer, catalog, targets],
  )

  const onSelectCitation = useCallback(
    (
      trigger: HTMLButtonElement,
      indices: number[],
      link: string,
      occurrenceId: string | null,
    ) => {
      onHoverCitationEnd()
      recordAnchor(trigger)
      citationTriggerRef.current = trigger
      setActiveLocations(indices)
      setActiveTarget(link)
      setSelectedOccurrenceId(occurrenceId)
      setBrowsingSource(false)
    },
    [recordAnchor, onHoverCitationEnd],
  )

  const citationContextValue = useMemo<ReportCitationContextValue>(
    () => ({
      targets,
      findings,
      streaming,
      catalog,
      onSelectCitation,
      onHoverCitationStart,
      onHoverCitationEnd,
    }),
    [targets, findings, streaming, catalog, onSelectCitation, onHoverCitationStart, onHoverCitationEnd],
  )

  const referenceUrlByIndex = useMemo(() => {
    const map = new Map<number, string>()
    for (const ref of document?.references ?? []) {
      map.set(ref.index, ref.url)
    }
    return map
  }, [document?.references])

  const onSelectStructuredCitation = useCallback(
    (trigger: HTMLButtonElement, indices: number[], link: string) => {
      recordAnchor(trigger)
      citationTriggerRef.current = trigger
      setActiveLocations(indices)
      setActiveTarget(link)
      setSelectedOccurrenceId(null)
      setBrowsingSource(true)
    },
    [recordAnchor],
  )

  const handleTableRowPin = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest('a, button, input, select, summary')) return
    const row = target.closest('tbody tr')
    if (!row || !row.parentElement) return
    const alreadyPinned = row.classList.contains('is-pinned-row')
    for (const sibling of Array.from(row.parentElement.children)) {
      sibling.classList.remove('is-pinned-row')
    }
    if (!alreadyPinned) {
      row.classList.add('is-pinned-row')
    }
  }, [])

  const handleProseMouseUp = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (streaming) return
      if (event.target instanceof Element && event.target.closest('.selection-bubble, button')) {
        return
      }
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionBubble(null)
        return
      }
      const bodyEl = reportBodyRef.current
      if (
        !bodyEl ||
        !sel.anchorNode ||
        !sel.focusNode ||
        !bodyEl.contains(sel.anchorNode) ||
        !bodyEl.contains(sel.focusNode)
      ) {
        return
      }
      const text = sel.toString().replace(/\s+/g, ' ').trim()
      if (text.length < 6 || text.length > 300) {
        setSelectionBubble(null)
        return
      }
      const rect = sel.getRangeAt(0).getBoundingClientRect()
      const vw = window.innerWidth || 1024
      const vh = window.innerHeight || 768
      const halfWidth = onAskSelection ? 118 : 68
      const left = Math.max(halfWidth, Math.min(vw - halfWidth, rect.left + rect.width / 2))
      const placeBelow = rect.top < 116
      const rawTop = placeBelow ? rect.bottom + 8 : rect.top - 10
      const top = Math.max(72, Math.min(Math.max(72, vh - 52), rawTop))
      if (selectionCopyTimerRef.current !== null) {
        window.clearTimeout(selectionCopyTimerRef.current)
        selectionCopyTimerRef.current = null
      }
      setSelectionCopied(false)
      setSelectionBubble({ text, left, top, placement: placeBelow ? 'below' : 'above' })
    },
    [streaming, onAskSelection],
  )

  const handleCopySelection = useCallback(async () => {
    if (!selectionBubble) return
    if (selectionCopyTimerRef.current !== null) {
      window.clearTimeout(selectionCopyTimerRef.current)
      selectionCopyTimerRef.current = null
    }
    try {
      await navigator.clipboard?.writeText(selectionBubble.text)
      setSelectionCopied(true)
      selectionCopyTimerRef.current = window.setTimeout(() => {
        selectionCopyTimerRef.current = null
        setSelectionCopied(false)
        setSelectionBubble(null)
      }, 1400)
    } catch {
      setSelectionBubble(null)
    }
  }, [selectionBubble])

  const renderStructuredCitation = useCallback<CitationRenderer>(
    (indices, children) => {
      const mapped =
        indices.length > 0 &&
        indices.every(
          (n) => Boolean(targets[n - 1]) && referenceUrlByIndex.get(n) === targets[n - 1],
        )
      if (!mapped)
        return (
          <span className="cite-ref inert" title="引用映射不可用，无法定位证据">
            {children}
          </span>
        )
      const link = `#cite-${indices.join('-')}`
      const display = documentNumber(catalog, indices[0])
      const urlFindings = indices.flatMap((idx) => findingsForUrl(findings, targets[idx - 1]))
      const urlTier = deriveEpistemicTier(urlFindings)
      const tier = urlTier === 'is-conflict' ? 'is-conflict' : undefined
      const baseLabel = `查看引用 ${indices.map((n) => documentNumber(catalog, n)).join(', ')} 的证据`
      const label = tier ? `${baseLabel} · ${epistemicStatusMeta(tier).label}` : baseLabel
      const primaryUrl = targets[indices[0] - 1]
      return (
        <StructuredCitationButton
          indices={indices}
          label={label}
          link={link}
          tier={tier}
          onSelect={onSelectStructuredCitation}
          onHoverStart={
            primaryUrl
              ? (trigger) =>
                  onHoverCitationStart(trigger, link, display, primaryUrl, tier, urlFindings, {
                    isUnboundScope: true,
                  })
              : undefined
          }
          onHoverEnd={onHoverCitationEnd}
        >
          {children}
        </StructuredCitationButton>
      )
    },
    [
      targets,
      referenceUrlByIndex,
      catalog,
      findings,
      onSelectStructuredCitation,
      onHoverCitationStart,
      onHoverCitationEnd,
    ],
  )

  const evidenceSources = useMemo(
    () =>
      cited.map((source) => ({
        ...source,
        label: catalog
          ? `[${documentNumber(catalog, source.n)}] ${catalog.locations.find((item) => item.index === source.n)?.label || source.url}`
          : undefined,
      })),
    [cited, catalog],
  )

  if (!markdown) {
    return (
      <p className="muted small">
        {streaming ? '报告生成中…' : '报告将在这里显示（含 [n] 引用与参考来源）。'}
      </p>
    )
  }

  const scoped = selectedOccurrence && selectedOccurrence.scope !== 'source_location'
  const activeFindings =
    !browsingSource && scoped
      ? reviewedFindings(findings, selectedOccurrence, targets)
      : browsingSource
        ? [
            ...new Set(
              activeLocations.flatMap((index) => findingsForUrl(findings, targets[index - 1])),
            ),
          ]
        : []
  const reportIsLive = isLive ?? streaming
  const loupedLink = loupe && !streaming ? loupe.link : null
  const portalBody = typeof window !== 'undefined' ? window.document?.body : null

  return (
    <div
      ref={reportViewRef}
      className={`report-view${activeCitation != null ? ' has-evidence' : ''}${reportIsLive ? ' is-streaming' : ''}`}
      onPointerDown={(event) => {
        lastPointerTypeRef.current = event.pointerType || 'mouse'
      }}
      onKeyDownCapture={() => {
        lastPointerTypeRef.current = 'keyboard'
      }}
    >
      {!streaming && finalReview && (
        <div
          className="run-validation-note"
          role={finalReview.status === 'fail' ? 'alert' : 'status'}
        >
          <span>
            {finalReview.status === 'fail'
              ? '正文的结论依据尚未全部核验通过，正式交付暂不可用。'
              : finalReview.fallback
                ? '已回退为核验素材摘要，并完成结论依据核对（模型辅助）。'
                : '已完成终稿结论依据核对（模型辅助）。'}
          </span>
          {finalReview.status === 'fail' && finalReview.issues.length > 0 && (
            <details>
              <summary>查看未通过的内容</summary>
              <ul>
                {finalReview.issues.map((issue, index) => (
                  <li key={index}>{verificationText(issue, '本段核验尚未完成，请稍后重试。')}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      <EvidenceOverview findings={findings} blockedSources={blockedSources} />
      {!streaming && cited.length > 0 && (
        <div className="evidence-toolbar">
          <span>{catalog?.documents.length ?? cited.length} 个引用来源</span>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={(event) => {
              citationTriggerRef.current = event.currentTarget
              setActiveCitation(cited[0].n)
            }}
          >
            <AppIcon name="file-search" size={15} aria-hidden="true" />
            查看证据
          </button>
        </div>
      )}
      <div className="report-view-body" onClick={handleTableRowPin}>
        <div
          ref={reportBodyRef}
          className="report markdown-content"
          onMouseUp={handleProseMouseUp}
        >
          <ActiveCitationContext.Provider value={activeTarget}>
            <LoupedCitationContext.Provider value={loupedLink}>
              {streaming ? (
                <ReportStreamingText body={body} />
              ) : (
                <ReportCitationContext.Provider value={citationContextValue}>
                  <ReportMarkdownBody body={normalizedBody} />
                </ReportCitationContext.Provider>
              )}
              {streaming && <span className="report-caret" aria-hidden="true" />}
              {!streaming && document && (
                <StructuredDocumentPreview
                  document={document}
                  renderCitation={renderStructuredCitation}
                />
              )}
            </LoupedCitationContext.Provider>
          </ActiveCitationContext.Provider>
          {/* 流式阶段不渲染来源节：正文还在写，此时的 citations 是残缺快照，
              先给出一份会随后变化的清单，比暂时不给更容易误导。 */}
          {!streaming && (catalog ? citedDocuments(catalog).length : cited.length) > 0 && (
            <section className="report-references" aria-label="参考来源">
              <h2>{catalog ? '参考文献' : '参考来源'}</h2>
              <ol>
                {catalog
                  ? citedDocuments(catalog).map((document) => {
                      const docHref = safeHref(document.url)
                      return (
                        <li key={document.identity} value={document.index}>
                          {docHref ? (
                            <a href={docHref} target="_blank" rel="noreferrer">
                              {document.reference}
                            </a>
                          ) : (
                            <span>{document.reference}</span>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm icon-button reference-evidence-button"
                            aria-label={`查看文献 ${document.index} 的证据`}
                            onClick={(event) => {
                              recordAnchor(event.currentTarget)
                              citationTriggerRef.current = event.currentTarget
                              setActiveLocations(document.locations)
                              setSelectedOccurrenceId(null)
                              setBrowsingSource(true)
                              setActiveTarget(null)
                            }}
                          >
                            <AppIcon name="file-search" size={15} aria-hidden="true" />
                          </button>
                        </li>
                      )
                    })
                  : cited.map(({ n, url }) => {
                      const itemHref = safeHref(url)
                      return (
                        <li key={`${n}-${url}`} value={n}>
                          {itemHref ? (
                            <a href={itemHref} target="_blank" rel="noreferrer">
                              {referenceTextFor(findings, url)}
                            </a>
                          ) : (
                            <span>{referenceTextFor(findings, url)}</span>
                          )}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm icon-button reference-evidence-button"
                            title={`查看来源 ${n} 的证据`}
                            aria-label={`查看来源 ${n} 的证据`}
                            onClick={(event) => {
                              recordAnchor(event.currentTarget)
                              citationTriggerRef.current = event.currentTarget
                              setActiveCitation(n)
                            }}
                          >
                            <AppIcon name="file-search" size={15} aria-hidden="true" />
                          </button>
                        </li>
                      )
                    })}
              </ol>
            </section>
          )}
        </div>
        {activeCitation != null && activeUrl && (
          <EvidencePanel
            id="evidence-panel"
            citation={activeCitation}
            portalTarget={evidencePortalTarget}
            selectedLocationCount={catalog ? activeLocations.length : undefined}
            selectionScope={
              browsingSource ? 'source_location' : scoped ? selectedOccurrence.scope : 'unbound'
            }
            reviewNote={!browsingSource ? selectedOccurrence?.review_note : undefined}
            missingEvidence={
              !browsingSource && scoped
                ? new Set(selectedOccurrence.evidence_ids).size -
                  new Set(activeFindings.map((finding) => finding.support_id)).size
                : 0
            }
            onShowAll={!browsingSource ? () => setBrowsingSource(true) : undefined}
            displayCitation={catalog ? documentNumber(catalog, activeCitation) : undefined}
            referenceUrl={
              catalog?.documents.find(
                (document) => document.index === documentNumber(catalog, activeCitation),
              )?.url
            }
            url={activeUrl}
            findings={activeFindings}
            allFindings={findings}
            onClose={closeEvidence}
            returnFocus={() => citationTriggerRef.current}
            sources={evidenceSources}
            onSelect={setActiveCitation}
          />
        )}
      </div>
      {loupe &&
        !streaming &&
        (() => {
          const meta = epistemicStatusMeta(loupe.tier, loupe.isUnboundScope)
          const loupeEl = (
            <div
              id="cite-quick-loupe"
              className={`cite-loupe liquid-pill bubble-pop${loupe.tier ? ` ${loupe.tier}` : ''}`}
              role="tooltip"
              data-testid="cite-loupe"
              data-placement={loupe.placement}
              data-epistemic={loupe.tier}
              style={{ left: `${loupe.left}px`, top: `${loupe.top}px` }}
            >
              <div className="cite-loupe-head">
                <span className={`stamp ${meta.badgeCls}`}>{meta.label}</span>
                <span className="cite-loupe-num">[{loupe.display}]</span>
              </div>
              <div className="cite-loupe-source">
                <strong>{loupe.sourceTitle || loupe.host}</strong>
                {loupe.sourceTitle && loupe.host && loupe.sourceTitle !== loupe.host && (
                  <span>{loupe.host}</span>
                )}
              </div>
              {loupe.occurrenceNote ? (
                <p className="cite-loupe-note">{loupe.occurrenceNote}</p>
              ) : (
                loupe.quote && <p className="cite-loupe-quote">{loupe.quote}</p>
              )}
              <span className="cite-loupe-hint">单击打开原文依据对勘</span>
            </div>
          )
          return portalBody ? createPortal(loupeEl, portalBody) : loupeEl
        })()}
      {selectionBubble &&
        !streaming &&
        (() => {
          const bubbleEl = (
            <div
              ref={selectionBubbleRef}
              className="selection-bubble liquid-pill bubble-pop"
              role="toolbar"
              aria-label="划词操作"
              data-placement={selectionBubble.placement}
              style={{ left: `${selectionBubble.left}px`, top: `${selectionBubble.top}px` }}
            >
              <button
                type="button"
                className="selection-bubble-btn"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => void handleCopySelection()}
              >
                <AppIcon name={selectionCopied ? 'check' : 'copy'} size={13} aria-hidden="true" />
                {selectionCopied ? '已复制' : '复制引文'}
              </button>
              {onAskSelection && (
                <button
                  type="button"
                  className="selection-bubble-btn is-primary"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => {
                    const excerpt = selectionBubble.text
                    setSelectionBubble(null)
                    window.getSelection()?.removeAllRanges()
                    onAskSelection(excerpt)
                  }}
                >
                  <AppIcon name="chat" size={13} aria-hidden="true" />
                  追问这段依据
                </button>
              )}
            </div>
          )
          return portalBody ? createPortal(bubbleEl, portalBody) : bubbleEl
        })()}
    </div>
  )
}
