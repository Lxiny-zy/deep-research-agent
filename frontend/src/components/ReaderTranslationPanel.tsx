import { useEffect, useRef, useState } from 'react'
import { translateReaderPage } from '../api/client'
import type { PdfTranslationLocation } from './PdfViewer'
import type { ReaderQuestionContext } from '../types'
import ReaderTranslationPassages from './ReaderTranslationPassages'

type PageResult = { paragraphs: string[]; layoutSha256?: string } | { error: string }
type Pending = { key: string; page: number; controller: AbortController }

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
  const readingPane = useRef<HTMLElement>(null)
  const flight = useRef<Pending | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  useEffect(() => {
    function discardRequest() {
      flight.current?.controller.abort()
      flight.current = null
    }
    function clearPrivateResults() {
      discardRequest()
      setResults(new Map())
      setPending(null)
    }
    window.addEventListener('dr:credentials-cleared', clearPrivateResults)
    return () => {
      window.removeEventListener('dr:credentials-cleared', clearPrivateResults)
      discardRequest()
    }
  }, [])

  const key = location && documentId
    ? JSON.stringify([runId, documentId, location.sourceSha256, location.page]) : null
  const result = key ? results.get(key) : undefined
  useEffect(() => {
    if (active && readingPane.current) readingPane.current.scrollTop = 0
  }, [active, key])

  async function translate() {
    if (!active || !documentId || !location || locationError || !key || flight.current || (result && 'paragraphs' in result)) return
    const request = { key, page: location.page, controller: new AbortController() }
    flight.current = request
    setPending(request)
    try {
      const reply = await translateReaderPage(runId, documentId, {
        page: location.page, source_sha256: location.sourceSha256,
      }, request.controller.signal)
      if (flight.current !== request) return
      if (reply.page !== location.page || reply.source_sha256 !== location.sourceSha256 ||
          (reply.layout_sha256 !== undefined && (typeof reply.layout_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(reply.layout_sha256))) ||
          !Array.isArray(reply.paragraphs) || !reply.paragraphs.length ||
          !reply.paragraphs.every(p => typeof p === 'string' && p.trim())) {
        throw new Error('返回的译文不完整，或与这份原文的页码、版本不符，未显示。')
      }
      setResults(previous => new Map(previous).set(key, { paragraphs: reply.paragraphs, layoutSha256: reply.layout_sha256 }))
    } catch (error) {
      if (flight.current !== request) return
      setResults(previous => new Map(previous).set(key, {
        error: error instanceof Error ? error.message : '本页翻译未完成。',
      }))
    } finally {
      if (flight.current === request) {
        flight.current = null
        setPending(null)
      }
    }
  }

  if (!active) return null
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
              <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(pending)}
                onClick={() => void translate()}>{result ? '重新翻译本页' : '翻译本页'}</button>
              <p className="hint">只发送当前页的文字给已配置的模型。翻页不会自动翻译。</p>
            </div>
          )}
          {pending && <p role="status" className="hint">{pending.key === key
            ? `正在翻译第 ${pending.page} 页…` : '上一项翻译仍在进行；完成后即可翻译本页。'}</p>}
        </>
      )}
    </section>
  )
}
