import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ApiError } from '../api/client'
import type { PdfPageLocation } from '../components/PdfViewer'
import {
  getCacheSnapshotVersion,
  hasTranslation,
  putTranslation,
  subscribe,
  translationKey,
} from '../lib/readerTranslationCache'
import type { ReaderPageTranslation } from '../types'

export type WholePaperPhase = 'running' | 'waiting' | 'paused' | 'failed' | 'done'

export interface BatchView {
  identity: string
  total: number
  phase: WholePaperPhase
  skipped: number[]
  page?: number
  wait?: number
  message?: string
}

interface BatchSource {
  runId: string | null
  documentId: string
  sourceSha256: string
  total: number
}

interface BatchJob {
  identity: string
  source: BatchSource
  start: number
  skipped: Set<number>
  run: object | null
  busy: number
  controller: AbortController | null
  wake?: () => void
}

const SKIPPABLE_CODES = new Set([
  'translation_no_text',
  'translation_broken_text',
  'translation_page_limit',
  'reader_translation_capacity',
])

const BUSY_WAITS = [15, 30, 60, 60]

function sourceIdentity(runId: string | null, documentId: string, sourceSha256: string): string {
  return JSON.stringify([runId ?? null, documentId, sourceSha256])
}

function haltJob(job: BatchJob): boolean {
  const live = job.run !== null
  job.run = null
  job.wake?.()
  if (job.controller) {
    job.controller.abort()
    job.controller = null
  }
  return live
}

export function formatWholePaperProgress(view: BatchView, translated: number): string {
  const count = `已完成 ${translated}/${view.total} 页`
  const skipped = view.skipped.length
    ? `已跳过第 ${view.skipped.join('、')} 页（没有可用文字层等，翻到该页可看原因）。`
    : ''
  switch (view.phase) {
    case 'running':
      return `${count}，正在翻译第 ${view.page} 页…${skipped}`
    case 'waiting':
      return `${count}。模型限流，${view.wait} 秒后继续第 ${view.page} 页。${skipped}`
    case 'paused':
      return `已暂停，${count}。${skipped}`
    case 'failed':
      return `第 ${view.page} 页没有译完：${view.message} ${count}，可点「继续」接着翻。${skipped}`
    case 'done':
      return `全文翻译完成，${count}。${skipped}`
  }
}

export interface UseWholePaperTranslationOptions {
  runId: string | null
  documentId: string
  location: PdfPageLocation | null
  locationError?: string | null
  enabled: boolean
  active?: boolean
  isExternalBusy?: () => boolean
  request: (page: number, signal: AbortSignal) => Promise<ReaderPageTranslation>
  onPageError?: (page: number, error: unknown, message: string) => void
}

export interface UseWholePaperTranslationResult {
  view: BatchView | null
  translatedCount: number
  running: boolean
  progressText: string
  start: () => void
  pause: () => void
  resume: () => void
  stop: () => void
}

export function useWholePaperTranslation({
  runId,
  documentId,
  location,
  locationError = null,
  enabled,
  active = true,
  isExternalBusy,
  request,
  onPageError,
}: UseWholePaperTranslationOptions): UseWholePaperTranslationResult {
  useSyncExternalStore(subscribe, getCacheSnapshotVersion, getCacheSnapshotVersion)

  const [batch, setBatch] = useState<BatchView | null>(null)
  const batchRef = useRef<BatchJob | null>(null)
  const viewingRef = useRef<{ identity: string; page: number } | null>(null)
  const requestRef = useRef(request)
  requestRef.current = request
  const onPageErrorRef = useRef(onPageError)
  onPageErrorRef.current = onPageError
  const isExternalBusyRef = useRef(isExternalBusy)
  isExternalBusyRef.current = isExternalBusy

  const identity =
    location && documentId ? sourceIdentity(runId, documentId, location.sourceSha256) : null

  useLayoutEffect(() => {
    viewingRef.current = identity && location ? { identity, page: location.page } : null
  }, [identity, location])

  // Clear batch on credentials change and unmount.
  useEffect(() => {
    const clearAll = () => {
      if (batchRef.current) {
        haltJob(batchRef.current)
        batchRef.current = null
      }
      setBatch(null)
    }
    window.addEventListener('dr:credentials-cleared', clearAll)
    return () => {
      window.removeEventListener('dr:credentials-cleared', clearAll)
      if (batchRef.current) {
        haltJob(batchRef.current)
        batchRef.current = null
      }
    }
  }, [])

  // Leaving the PDF pauses a whole-paper run; switching document, version, permissions, or load error ends it.
  const sourceSha = location?.sourceSha256
  useEffect(() => {
    const job = batchRef.current
    if (!job) return
    const { source } = job
    const moved =
      !enabled ||
      source.runId !== runId ||
      source.documentId !== documentId ||
      Boolean(locationError) ||
      (sourceSha !== undefined && sourceSha !== source.sourceSha256)
    if (!moved && active) return
    const wasLive = haltJob(job)
    if (moved) {
      batchRef.current = null
      setBatch(null)
    } else if (wasLive) {
      setBatch((prev) => (prev ? { ...prev, phase: 'paused' } : null))
    }
  }, [active, enabled, runId, documentId, locationError, sourceSha])

  const show = useCallback((job: BatchJob, phase: WholePaperPhase, extra: Partial<BatchView> = {}) => {
    setBatch({
      identity: job.identity,
      total: job.source.total,
      phase,
      skipped: [...job.skipped].sort((a, b) => a - b),
      ...extra,
    })
  }, [])

  const sleep = useCallback((job: BatchJob, ms: number) => {
    return new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => {
        job.wake = undefined
        resolve(true)
      }, ms)
      job.wake = () => {
        window.clearTimeout(timer)
        job.wake = undefined
        resolve(false)
      }
    })
  }, [])

  const runBatch = useCallback(
    async (job: BatchJob) => {
      const token = {}
      job.run = token
      job.busy = 0
      const isLive = () => job.run === token && batchRef.current === job
      const { runId: jobRun, documentId: jobDoc, sourceSha256, total } = job.source
      const keyOf = (page: number) => translationKey(jobRun, jobDoc, sourceSha256, page)
      const order = Array.from({ length: total }, (_, index) => ((job.start - 1 + index) % total) + 1)

      while (isLive()) {
        const remaining = order.filter(
          (page) => !job.skipped.has(page) && !hasTranslation(keyOf(page)),
        )
        if (!remaining.length) {
          job.run = null
          show(job, 'done')
          return
        }

        const seen = viewingRef.current
        const page =
          seen && seen.identity === job.identity && remaining.includes(seen.page)
            ? seen.page
            : remaining[0]

        show(job, 'running', { page })

        const controller = new AbortController()
        job.controller = controller
        let outcome: 'ok' | 'superseded' | { error: unknown; message: string }

        try {
          const result = await requestRef.current(page, controller.signal)
          if (!isLive() || controller.signal.aborted) {
            outcome = 'superseded'
          } else if (
            !result ||
            result.page !== page ||
            result.source_sha256 !== sourceSha256 ||
            !Array.isArray(result.blocks)
          ) {
            throw new Error('返回的译文与这份原文的页码或版本不符，未显示。')
          } else {
            putTranslation(keyOf(page), result)
            outcome = 'ok'
          }
        } catch (error) {
          if (!isLive() || controller.signal.aborted) {
            outcome = 'superseded'
          } else {
            const message =
              error instanceof Error && error.message ? error.message : '本页翻译未完成。'
            outcome = { error, message }
          }
        } finally {
          if (job.controller === controller) {
            job.controller = null
          }
        }

        if (!isLive() || outcome === 'superseded') return
        if (outcome === 'ok') {
          job.busy = 0
          continue
        }

        const errObj = outcome.error as {
          status?: unknown
          code?: unknown
          retryAfterSeconds?: unknown
        }
        const status = outcome.error instanceof ApiError ? outcome.error.status : errObj?.status
        const code = outcome.error instanceof ApiError ? outcome.error.code : errObj?.code
        const retryAfter =
          outcome.error instanceof ApiError
            ? outcome.error.retryAfterSeconds
            : typeof errObj?.retryAfterSeconds === 'number'
              ? errObj.retryAfterSeconds
              : undefined

        if (status === 429 && job.busy < BUSY_WAITS.length) {
          const fallbackSeconds = BUSY_WAITS[job.busy]
          job.busy += 1
          const seconds =
            typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.ceil(retryAfter)
              : fallbackSeconds
          show(job, 'waiting', { page, wait: seconds })
          if (!(await sleep(job, seconds * 1000))) return
          continue
        }

        onPageErrorRef.current?.(page, outcome.error, outcome.message)
        if (typeof code === 'string' && SKIPPABLE_CODES.has(code)) {
          job.skipped.add(page)
          continue
        }

        job.run = null
        show(job, 'failed', { page, message: outcome.message })
        return
      }
    },
    [show, sleep],
  )

  const start = useCallback(() => {
    if (!enabled || !active || !documentId || !location || locationError || !identity) return
    if (isExternalBusyRef.current?.()) return
    const previous = batchRef.current
    if (previous) haltJob(previous)
    const job: BatchJob = {
      identity,
      start: location.page,
      skipped: new Set(),
      run: null,
      busy: 0,
      controller: null,
      source: {
        runId,
        documentId,
        sourceSha256: location.sourceSha256,
        total: location.total,
      },
    }
    batchRef.current = job
    void runBatch(job)
  }, [enabled, active, documentId, location, locationError, identity, runId, runBatch])

  const resume = useCallback(() => {
    const job = batchRef.current
    if (!enabled || !active || !job || job.run !== null) return
    if (isExternalBusyRef.current?.()) return
    void runBatch(job)
  }, [enabled, active, runBatch])

  const pause = useCallback(() => {
    const job = batchRef.current
    if (job && haltJob(job)) {
      setBatch((prev) => (prev ? { ...prev, phase: 'paused' } : null))
    }
  }, [])

  const stop = useCallback(() => {
    const job = batchRef.current
    if (job) haltJob(job)
    batchRef.current = null
    setBatch(null)
  }, [])

  const view = batch && batch.identity === identity ? batch : null
  const running = view?.phase === 'running' || view?.phase === 'waiting'
  let translatedCount = 0
  if (view && documentId && location) {
    for (let page = 1; page <= view.total; page += 1) {
      if (hasTranslation(translationKey(runId, documentId, location.sourceSha256, page))) {
        translatedCount += 1
      }
    }
  }
  const progressText = view ? formatWholePaperProgress(view, translatedCount) : ''

  return {
    view,
    translatedCount,
    running,
    progressText,
    start,
    pause,
    resume,
    stop,
  }
}
