import { useEffect, useRef, useState } from 'react'
import {
  clearResearchDraft,
  loadResearchDraft,
  saveResearchDraft,
  type DraftContent,
} from '../lib/researchDraft'

/** 论文正文上限与后端 PAPER_TEXT_LIMIT 一致；更长的正文本身就无法提交，也不进草稿。 */
export const PAPER_DRAFT_MAX_CHARS = 200_000

/**
 * 论文正文草稿的保存结果。
 * too_large：超过上限或浏览器存储空间不足，未存入草稿；unavailable：浏览器禁用了存储。
 */
export type PaperDraftStatus = 'idle' | 'saved' | 'too_large' | 'unavailable'

// 正文单独存一份：它可能长达 20 万字，问题草稿每次保存不必连带重写；
// 只粘贴了正文、问题留空的精读草稿也要能恢复。键名以 dr_ 开头、含 draft，退出登录时一并清除。
function paperStorage(context: string) {
  return context ? sessionStorage : localStorage
}

function paperKey(context: string) {
  return context ? 'dr_followup_paper_draft' : 'dr_research_paper_draft'
}

function loadPaperDraft(context: string): string {
  try {
    const raw = paperStorage(context).getItem(paperKey(context))
    if (!raw) return ''
    const value = JSON.parse(raw)
    return value && value.context === context && typeof value.text === 'string'
      ? value.text.slice(0, PAPER_DRAFT_MAX_CHARS)
      : ''
  } catch {
    return ''
  }
}

function clearPaperDraft(context: string) {
  try {
    paperStorage(context).removeItem(paperKey(context))
  } catch {
    /* 存储不可用时没有可清除的内容。 */
  }
}

function savePaperDraft(text: string, context: string): PaperDraftStatus {
  if (!text.trim()) {
    clearPaperDraft(context)
    return 'idle'
  }
  if (text.length > PAPER_DRAFT_MAX_CHARS) {
    // 不留下一份更早的旧正文，免得下次恢复出与页面不一致的内容。
    clearPaperDraft(context)
    return 'too_large'
  }
  try {
    paperStorage(context).setItem(
      paperKey(context),
      JSON.stringify({ text, savedAt: Date.now(), context }),
    )
    return 'saved'
  } catch (cause) {
    clearPaperDraft(context)
    return cause instanceof DOMException && cause.name === 'QuotaExceededError'
      ? 'too_large'
      : 'unavailable'
  }
}

type ComposerDraft = DraftContent & { paper_text: string }

function draftFields({ query, params, project_id }: ComposerDraft): DraftContent {
  return { query, params, project_id }
}

export function useResearchDraft(defaultQuery: string, context: string, initialProjectId = '') {
  const [initial] = useState(() => {
    const saved = loadResearchDraft(context)
    const paperText = loadPaperDraft(context)
    return saved || paperText
      ? {
          query: saved?.query ?? defaultQuery,
          params: saved?.params ?? {},
          project_id: saved?.project_id ?? initialProjectId,
          paper_text: paperText,
        }
      : null
  })
  const [draft, setDraft] = useState<ComposerDraft>(
    () =>
      initial ?? { query: defaultQuery, project_id: initialProjectId, params: {}, paper_text: '' },
  )
  const [status, setStatus] = useState<
    'idle' | 'restored' | 'saving' | 'saved' | 'unavailable' | 'cleared'
  >(initial ? 'restored' : 'idle')
  const [paperStatus, setPaperStatus] = useState<PaperDraftStatus>(
    initial?.paper_text ? 'saved' : 'idle',
  )
  const [undo, setUndo] = useState<ComposerDraft | null>(null)
  const current = useRef(draft)
  const dirty = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()

  useEffect(() => {
    const flush = () => {
      clearTimeout(timer.current)
      if (!dirty.current) return
      saveResearchDraft(draftFields(current.current), context)
      savePaperDraft(current.current.paper_text, context)
    }
    window.addEventListener('pagehide', flush)
    const clear = () => {
      clearTimeout(timer.current)
      dirty.current = false
    }
    window.addEventListener('dr:credentials-cleared', clear)
    return () => {
      flush()
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('dr:credentials-cleared', clear)
    }
  }, [context])

  function persist() {
    clearTimeout(timer.current)
    const value = current.current
    const saved = saveResearchDraft(draftFields(value), context)
    const paper = savePaperDraft(value.paper_text, context)
    setPaperStatus(paper)
    // 正文超长不算草稿整体失败：问题草稿照常保存，正文单独提示。
    const ok = saved && paper !== 'unavailable'
    if (ok) dirty.current = false
    setStatus(
      ok ? (value.query.trim() || value.paper_text.trim() ? 'saved' : 'cleared') : 'unavailable',
    )
  }

  function update(next: Partial<ComposerDraft>, edited = true) {
    const value = { ...current.current, ...next }
    current.current = value
    setDraft(value)
    if (!edited) return
    dirty.current = true
    setUndo(null)
    setStatus('saving')
    clearTimeout(timer.current)
    timer.current = setTimeout(persist, 350)
  }

  function discard() {
    clearTimeout(timer.current)
    dirty.current = false
    const cleared = clearResearchDraft(context)
    clearPaperDraft(context)
    setPaperStatus('idle')
    setStatus(cleared ? 'cleared' : 'unavailable')
    return cleared
  }

  function clear() {
    setUndo(current.current)
    discard()
    update({ query: '', params: {}, paper_text: '' }, false)
  }

  function restore() {
    if (!undo) return
    update(undo)
    persist()
  }

  return {
    ...draft,
    status,
    paperStatus,
    update,
    clear,
    discard,
    restore,
    canUndo: Boolean(undo),
    retry: persist,
  }
}
