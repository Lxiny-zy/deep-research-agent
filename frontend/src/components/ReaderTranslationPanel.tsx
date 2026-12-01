import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import { translateReaderPage } from '../api/client'
import type { PdfTranslationLocation } from './PdfViewer'
import type { ReaderQuestionContext } from '../types'
import ReaderTranslationPassages from './ReaderTranslationPassages'

type PageResult = { paragraphs: string[]; layoutSha256?: string } | { error: string }
type Pending = { key: string; page: number; controller: AbortController }
type Source = { runId: string | null; documentId: string; sourceSha256: string; total: number }
type Outcome = 'ok' | 'superseded' | { error: unknown; message: string }
type Phase = 'running' | 'waiting' | 'paused' | 'failed' | 'done'
type BatchView = { identity: string; total: number; phase: Phase; skipped: number[]; page?: number; wait?: number; message?: string }
/** A whole-paper run. `run` is the token of the one live loop; null while paused, failed or done. */
type Job = { identity: string; source: Source; start: number; skipped: Set<number>; run: object | null; busy: number; wake?: () => void }

const pageKey = (runId: string | null, documentId: string, sourceSha256: string, page: number) =>
  JSON.stringify([runId, documentId, sourceSha256, page])
const sourceIdentity = (runId: string | null, documentId: string, sourceSha256: string) =>
  JSON.stringify([runId, documentId, sourceSha256])
// Page-specific refusals: a scan, an undecodable text layer, or too much text for one call.
const SKIPPABLE = new Set(['translation_no_text', 'translation_broken_text', 'translation_page_limit', 'translation_model_capacity'])
// The translation 429 carries no Retry-After, so back off on a fixed schedule, then stop.
const BUSY_WAITS = [15, 30, 60, 60]

/** Stop a job's loop and, if that loop owned the request in flight, cancel it. Returns whether it was live. */
function halt(job: Job, flight: MutableRefObject<Pending | null>, setPending: (value: Pending | null) => void) {
  const live = job.run !== null
  job.run = null
  job.wake?.()
  if (live && flight.current) {
    flight.current.controller.abort()
    flight.current = null
    setPending(null)
  }
  return live
}

function progress(view: BatchView, translated: number) {
  const count = `已完成 ${translated}/${view.total} 页`
  const skipped = view.skipped.length ? `已跳过第 ${view.skipped.join('、')} 页（没有可用文字层等，翻到该页可看原因）。` : ''
  switch (view.phase) {
    case 'running': return `${count}，正在翻译第 ${view.page} 页…${skipped}`
    case 'waiting': return `${count}。模型限流，${view.wait} 秒后继续第 ${view.page} 页。${skipped}`
    case 'paused': return `已暂停，${count}。${skipped}`
    case 'failed': return `第 ${view.page} 页没有译完：${view.message} ${count}，可点「继续」接着翻。${skipped}`
    case 'done': return `全文翻译完成，${count}。${skipped}`
  }
}

/** An explicit click is the only path to the model. Keep results private to this open reader. */
export default function ReaderTranslationPanel({
  active, runId, documentId, location, locationError, onAskSelection,
}: {
  active: boolean
  runId: string | null
  documentId?: string
  location: PdfTranslationLocation | null
  locationError: string | null
  onAskSelection?: (context: ReaderQuestionContext) => void
}) {
  const [results, setResults] = useState<ReadonlyMap<string, PageResult>>(() => new Map())
  // The whole-paper loop reads finished pages between awaits, before React re-renders.
  const resultsRef = useRef(results)
  const readingPane = useRef<HTMLElement>(null)
  const flight = useRef<Pending | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const batchRef = useRef<Job | null>(null)
  const [batch, setBatch] = useState<BatchView | null>(null)
  const viewing = useRef<{ identity: string; page: number } | null>(null)
  useEffect(() => {
    function discardRequest() {
      if (batchRef.current) halt(batchRef.current, flight, setPending)
      batchRef.current = null
      flight.current?.controller.abort()
      flight.current = null
    }
    function clearPrivateResults() {
      discardRequest()
      resultsRef.current = new Map()
      setResults(resultsRef.current)
      setPending(null)
      setBatch(null)
    }
    window.addEventListener('dr:credentials-cleared', clearPrivateResults)
    return () => {
      window.removeEventListener('dr:credentials-cleared', clearPrivateResults)
      discardRequest()
    }
  }, [])

  const key = location && documentId ? pageKey(runId, documentId, location.sourceSha256, location.page) : null
  const identity = location && documentId ? sourceIdentity(runId, documentId, location.sourceSha256) : null
  const result = key ? results.get(key) : undefined
  useEffect(() => {
    if (active && readingPane.current) readingPane.current.scrollTop = 0
  }, [active, key])
  useLayoutEffect(() => {
    viewing.current = identity && location ? { identity, page: location.page } : null
  }, [identity, location])

  // Leaving the PDF pauses a whole-paper run; another document, version or a load error ends it.
  const sourceSha = location?.sourceSha256
  useEffect(() => {
    const job = batchRef.current
    if (!job) return
    const { source } = job
    const moved = source.runId !== runId || source.documentId !== documentId || Boolean(locationError) ||
      (sourceSha !== undefined && sourceSha !== source.sourceSha256)
    if (!moved && active) return
    const live = halt(job, flight, setPending)
    if (moved) {
      batchRef.current = null
      setBatch(null)
    } else if (live) setBatch(view => view && { ...view, phase: 'paused' })
  }, [active, runId, documentId, locationError, sourceSha])

  function store(pageKeyValue: string, value: PageResult) {
    resultsRef.current = new Map(resultsRef.current).set(pageKeyValue, value)
    setResults(resultsRef.current)
  }

  /** The single request path: at most one in flight; a cancelled or replaced request never writes. */
  async function requestPage(source: Source, page: number): Promise<Outcome> {
    const request = { key: pageKey(source.runId, source.documentId, source.sourceSha256, page), page, controller: new AbortController() }
    flight.current = request
    setPending(request)
    try {
      const reply = await translateReaderPage(source.runId, source.documentId, {
        page, source_sha256: source.sourceSha256,
      }, request.controller.signal)
      if (flight.current !== request) return 'superseded'
      if (reply.page !== page || reply.source_sha256 !== source.sourceSha256 ||
          (reply.layout_sha256 !== undefined && (typeof reply.layout_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(reply.layout_sha256))) ||
          !Array.isArray(reply.paragraphs) || !reply.paragraphs.length ||
          !reply.paragraphs.every(p => typeof p === 'string' && p.trim())) {
        throw new Error('返回的译文不完整，或与这份原文的页码、版本不符，未显示。')
      }
      store(request.key, { paragraphs: reply.paragraphs, layoutSha256: reply.layout_sha256 })
      return 'ok'
    } catch (error) {
      if (flight.current !== request) return 'superseded'
      return { error, message: error instanceof Error ? error.message : '本页翻译未完成。' }
    } finally {
      if (flight.current === request) {
        flight.current = null
        setPending(null)
      }
    }
  }

  async function translate() {
    if (!active || !documentId || !location || locationError || !key || flight.current || (result && 'paragraphs' in result)) return
    const outcome = await requestPage({ runId, documentId, sourceSha256: location.sourceSha256, total: location.total }, location.page)
    if (typeof outcome === 'object') store(key, { error: outcome.message })
  }

  function show(job: Job, phase: Phase, extra: Partial<BatchView> = {}) {
    setBatch({ identity: job.identity, total: job.source.total, phase, skipped: [...job.skipped].sort((a, b) => a - b), ...extra })
  }

  function sleep(job: Job, ms: number) {
    return new Promise<boolean>(resolve => {
      const timer = window.setTimeout(() => { job.wake = undefined; resolve(true) }, ms)
      job.wake = () => { window.clearTimeout(timer); job.wake = undefined; resolve(false) }
    })
  }

  /** Serial: one page per request, current page first, then whichever page the reader is looking at. */
  async function runBatch(job: Job) {
    const run = {}
    job.run = run
    job.busy = 0
    const live = () => job.run === run && batchRef.current === job
    const { runId: jobRun, documentId: jobDocument, sourceSha256, total } = job.source
    const keyOf = (page: number) => pageKey(jobRun, jobDocument, sourceSha256, page)
    const order = Array.from({ length: total }, (_, index) => ((job.start - 1 + index) % total) + 1)
    while (live()) {
      const remaining = order.filter(page => {
        const known = resultsRef.current.get(keyOf(page))
        return !job.skipped.has(page) && !(known && 'paragraphs' in known)
      })
      if (!remaining.length) {
        job.run = null
        show(job, 'done')
        return
      }
      const seen = viewing.current
      const page = seen && seen.identity === job.identity && remaining.includes(seen.page) ? seen.page : remaining[0]
      show(job, 'running', { page })
      const outcome = await requestPage(job.source, page)
      if (!live() || outcome === 'superseded') return
      if (outcome === 'ok') {
        job.busy = 0
        continue
      }
      const { status, code } = outcome.error as { status?: unknown; code?: unknown }
      if (status === 429 && job.busy < BUSY_WAITS.length) {
        const seconds = BUSY_WAITS[job.busy++]
        show(job, 'waiting', { page, wait: seconds })
        if (!await sleep(job, seconds * 1000)) return
        continue
      }
      store(keyOf(page), { error: outcome.message })
      if (typeof code === 'string' && SKIPPABLE.has(code)) {
        job.skipped.add(page)
        continue
      }
      job.run = null
      show(job, 'failed', { page, message: outcome.message })
      return
    }
  }

  function translateAll() {
    if (!active || !documentId || !location || locationError || !identity || flight.current) return
    const previous = batchRef.current
    if (previous) halt(previous, flight, setPending)
    const job: Job = {
      identity, start: location.page, skipped: new Set(), run: null, busy: 0,
      source: { runId, documentId, sourceSha256: location.sourceSha256, total: location.total },
    }
    batchRef.current = job
    void runBatch(job)
  }

  function resumeAll() {
    const job = batchRef.current
    if (active && job && !job.run && !flight.current) void runBatch(job)
  }

  function pauseAll() {
    const job = batchRef.current
    if (job && halt(job, flight, setPending)) setBatch(view => view && { ...view, phase: 'paused' })
  }

  function stopAll() {
    const job = batchRef.current
    if (job) halt(job, flight, setPending)
    batchRef.current = null
    setBatch(null)
  }

  if (!active) return null
  const view = batch && batch.identity === identity ? batch : null
  const running = view?.phase === 'running' || view?.phase === 'waiting'
  let translated = 0
  if (view && documentId && location) {
    for (let page = 1; page <= view.total; page++) {
      const known = results.get(pageKey(runId, documentId, location.sourceSha256, page))
      if (known && 'paragraphs' in known) translated++
    }
  }
  return (
    <section ref={readingPane} className="reader-thread reader-page-translation" aria-label="当前页中文译文">
      <div className="reader-head-bar">
        <h2 className="reader-title">{location ? `第 ${location.page} 页 · 中文译文` : '中文译文'}</h2>
        {location && <span className="hint">共 {location.total} 页</span>}
      </div>
      {locationError ? <p className="alert error" role="alert">{locationError}</p> : !location ? (
        <p className="hint" role="status">等原页加载并确认页码后，即可翻译。</p>
      ) : (
        <>
          <div className="reader-batch" role="group" aria-label="翻译全文">
            {running ? <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={pauseAll}>暂停</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={stopAll}>停止</button>
            </> : view && view.phase !== 'done' ? <>
              <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(pending)} onClick={resumeAll}>继续</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={stopAll}>停止</button>
            </> : (
              <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(pending)}
                title="从本页起逐页翻译整篇，已译的页不再请求" onClick={translateAll}>翻译全文</button>
            )}
            {view && <p className="hint reader-batch-status" role="status">{progress(view, translated)}</p>}
          </div>
          {result && 'paragraphs' in result ? (
            onAskSelection && documentId ? (
              <ReaderTranslationPassages key={key} paragraphs={result.paragraphs}
                context={{ document_id: documentId, source_sha256: location.sourceSha256, page: location.page,
                  ...(result.layoutSha256 ? { layout_sha256: result.layoutSha256 } : {}) }}
                onAsk={onAskSelection} />
            ) : <div key={key} lang="zh-CN" className="reader-translation-prose">
              {result.paragraphs.map((text, index) => <p key={index}>{text}</p>)}
            </div>
          ) : (
            <div>
              {result && 'error' in result && <p role="alert" className="alert error">{result.error}</p>}
              {running ? <p className="hint">正在按顺序翻译全文，本页译好后会显示在这里。</p> : <>
                <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(pending)}
                  onClick={() => void translate()}>{result ? '重新翻译本页' : '翻译本页'}</button>
                <p className="hint">只发送当前页的文字给已配置的模型。翻页不会自动翻译。</p>
              </>}
            </div>
          )}
          {pending && !running && <p role="status" className="hint">{pending.key === key
            ? `正在翻译第 ${pending.page} 页…` : '上一项翻译仍在进行；完成后即可翻译本页。'}</p>}
        </>
      )}
    </section>
  )
}
