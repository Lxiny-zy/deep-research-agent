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
}

const ReportCitationContext = createContext<ReportCitationContextValue | null>(null)
const ActiveCitationContext = createContext<string | null>(null)

function ReportCitationLink({
  href,
  children,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const ctx = useContext(ReportCitationContext)
  const activeTarget = useContext(ActiveCitationContext)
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
  const { targets, findings, streaming, catalog, onSelectCitation } = ctx
  const occurrence = citationOccurrence(link, catalog)
  const indices = occurrence?.locations ?? citationLocations(link)
  const n = indices[0]
  const display = documentNumber(catalog, n)
  const url = targets[n - 1]
  const clickable = Boolean(url) && (!streaming || findingsForUrl(findings, url).length > 0)
  if (!clickable) {
    // 无证据数据（流式阶段/来源无结构化 findings）：降级为不可点击角标
    return <span className="cite-ref inert">{children}</span>
  }
  const isActive = activeTarget === link
  return (
    <button
      type="button"
      className={`cite-ref${isActive ? ' active' : ''}`}
      title={url}
      aria-label={`查看引用 ${display} 的证据`}
      aria-controls="evidence-panel"
      aria-expanded={isActive}
      aria-pressed={isActive}
      onClick={(event) => {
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
  onSelect,
  children,
}: {
  indices: number[]
  label: string
  link: string
  onSelect: (trigger: HTMLButtonElement, indices: number[], link: string) => void
  children: React.ReactNode
}) {
  const activeTarget = useContext(ActiveCitationContext)
  const isActive = activeTarget === link
  return (
    <button
      type="button"
      className={`cite-ref${isActive ? ' active' : ''}`}
      aria-label={label}
      aria-controls="evidence-panel"
      aria-expanded={isActive}
      aria-pressed={isActive}
      onClick={(event) => onSelect(event.currentTarget, indices, link)}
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
}) {
  const [activeLocations, setActiveLocations] = useState<number[]>([])
  const [activeTarget, setActiveTarget] = useState<string | null>(null)
  const [selectedOccurrenceId, setSelectedOccurrenceId] = useState<string | null>(null)
  const [browsingSource, setBrowsingSource] = useState(false)
  const activeCitation = activeLocations[0] ?? null
  const citationTriggerRef = useRef<HTMLButtonElement | null>(null)
  const citationViewportAnchorRef = useRef<{ element: HTMLElement; top: number } | null>(null)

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

  const onSelectCitation = useCallback(
    (
      trigger: HTMLButtonElement,
      indices: number[],
      link: string,
      occurrenceId: string | null,
    ) => {
      recordAnchor(trigger)
      citationTriggerRef.current = trigger
      setActiveLocations(indices)
      setActiveTarget(link)
      setSelectedOccurrenceId(occurrenceId)
      setBrowsingSource(false)
    },
    [recordAnchor],
  )

  const citationContextValue = useMemo<ReportCitationContextValue>(
    () => ({
      targets,
      findings,
      streaming,
      catalog,
      onSelectCitation,
    }),
    [targets, findings, streaming, catalog, onSelectCitation],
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
      const label = `查看引用 ${indices.map((n) => documentNumber(catalog, n)).join(', ')} 的证据`
      return (
        <StructuredCitationButton
          indices={indices}
          label={label}
          link={link}
          onSelect={onSelectStructuredCitation}
        >
          {children}
        </StructuredCitationButton>
      )
    },
    [targets, referenceUrlByIndex, catalog, onSelectStructuredCitation],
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

  return (
    <div
      className={`report-view${activeCitation != null ? ' has-evidence' : ''}${reportIsLive ? ' is-streaming' : ''}`}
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
        <div className="report markdown-content">
          <ActiveCitationContext.Provider value={activeTarget}>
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
    </div>
  )
}
