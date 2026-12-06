import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createConversation } from '../api/client'
import { appendQaActivity } from '../lib/qaActivity'
import {
  pendingQaId,
  reconcileQaRequests,
  runQaRequest,
  savedQaScope,
  type QaScope,
} from '../lib/qaRequest'
import { useCancelQaRequest } from './useCancelQaRequest'
import { useQaDraft } from './useQaDraft'
import type { QaActivity, QaMessage, ReaderQuestionContext } from '../types'

export const DELTA_FLUSH_MS = 50

type Question = string | { text: string; readerContext: ReaderQuestionContext }
const questionText = (question: Question) => typeof question === 'string' ? question : question.text

export interface UseQaStreamSessionOptions {
  conversationId?: string
  draftKey: string
  runId?: string
  messages?: QaMessage[]
  resolveScope: (text: string) => QaScope
  onConversationCreated?: (target: string, helpers: { moveTo: (key: string) => void }) => void
  onSettledTarget?: (target: string, helpers: { moveTo: (key: string) => void }) => void
}

export function useQaStreamSession({
  conversationId,
  draftKey,
  runId,
  messages,
  resolveScope,
  onConversationCreated,
  onSettledTarget,
}: UseQaStreamSessionOptions) {
  const queryClient = useQueryClient()
  const { draft, setDraft, capture, restore, moveTo } = useQaDraft(draftKey)
  const [pending, setPending] = useState<string | null>(null)
  const [streamingAnswer, setStreamingAnswer] = useState('')
  const [activity, setActivity] = useState<QaActivity[]>([])
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const [activeVerification, setActiveVerification] = useState(false)
  const [activeReaderContext, setActiveReaderContext] = useState<ReaderQuestionContext | null>(null)

  const activeRequestRef = useRef<string | null>(null)
  const resumeRef = useRef<QaMessage | null>(null)
  const revisionRef = useRef<QaMessage | null>(null)
  const recoveryRef = useRef<QaMessage | null>(null)
  const cancelledByUser = useRef(false)
  const targetRef = useRef<string | undefined>(undefined)
  const createdIdRef = useRef<string | undefined>(undefined)
  const attemptedResume = useRef(new Set<string>())
  const connection = useRef<AbortController | null>(null)
  const mounted = useRef(true)

  const deltaBufferRef = useRef('')
  const activityBufferRef = useRef<QaActivity[]>([])
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const conversationIdRef = useRef(conversationId)
  conversationIdRef.current = conversationId
  const runIdRef = useRef(runId)
  runIdRef.current = runId
  const resolveScopeRef = useRef(resolveScope)
  resolveScopeRef.current = resolveScope
  const onConversationCreatedRef = useRef(onConversationCreated)
  onConversationCreatedRef.current = onConversationCreated
  const onSettledTargetRef = useRef(onSettledTarget)
  onSettledTargetRef.current = onSettledTarget

  const clearDeltaFlush = useCallback((flushTail: boolean) => {
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    const tail = deltaBufferRef.current
    deltaBufferRef.current = ''
    const pendingActivities = activityBufferRef.current
    activityBufferRef.current = []
    if (flushTail && mounted.current) {
      if (tail) setStreamingAnswer((current) => current + tail)
      if (pendingActivities.length) {
        setActivity((current) => pendingActivities.reduce(appendQaActivity, current))
      }
    }
  }, [])

  const scheduleCooldown = useCallback(() => {
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null
      if (!mounted.current) {
        deltaBufferRef.current = ''
        activityBufferRef.current = []
        return
      }
      const bufferedDelta = deltaBufferRef.current
      const bufferedActivities = activityBufferRef.current
      if (bufferedDelta || bufferedActivities.length) {
        deltaBufferRef.current = ''
        activityBufferRef.current = []
        if (bufferedDelta) setStreamingAnswer((current) => current + bufferedDelta)
        if (bufferedActivities.length) {
          setActivity((current) => bufferedActivities.reduce(appendQaActivity, current))
        }
        scheduleCooldown()
      }
    }, DELTA_FLUSH_MS)
  }, [])

  const pushDelta = useCallback(
    (delta: string) => {
      if (!delta || !mounted.current) return
      if (flushTimerRef.current === null) {
        const chunk = deltaBufferRef.current + delta
        deltaBufferRef.current = ''
        setStreamingAnswer((current) => current + chunk)
        scheduleCooldown()
      } else {
        deltaBufferRef.current += delta
      }
    },
    [scheduleCooldown],
  )

  const pushActivity = useCallback(
    (event: QaActivity) => {
      if (!mounted.current) return
      if (event.type === 'reasoning') {
        if (flushTimerRef.current === null) {
          const queued = activityBufferRef.current
          activityBufferRef.current = []
          setActivity((current) => [...queued, event].reduce(appendQaActivity, current))
          scheduleCooldown()
        } else {
          activityBufferRef.current.push(event)
        }
        return
      }
      if (event.type === 'reset') {
        clearDeltaFlush(false)
        setStreamingAnswer('')
      }
      const queued = activityBufferRef.current
      activityBufferRef.current = []
      if (event.type === 'reset' && event.replay) {
        setActivity(appendQaActivity([], event))
        return
      }
      setActivity((current) => [...queued, event].reduce(appendQaActivity, current))
    },
    [clearDeltaFlush, scheduleCooldown],
  )

  const stop = useCancelQaRequest((message, requestId) => {
    if (message.status === 'cancelled' && requestId === activeRequestRef.current) {
      cancelledByUser.current = true
      clearDeltaFlush(false)
      connection.current?.abort()
    }
  })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearDeltaFlush(false)
      connection.current?.abort()
    }
  }, [clearDeltaFlush])

  const ask = useMutation({
    mutationFn: async (question: Question) => {
      const text = questionText(question)
      const controller = new AbortController()
      connection.current = controller
      let target = conversationIdRef.current || createdIdRef.current
      const resume = resumeRef.current
      resumeRef.current = null
      const revision = revisionRef.current
      revisionRef.current = null
      const recovery = recoveryRef.current
      recoveryRef.current = null
      // Freeze the submitted scope before any await (creating a conversation
      // may take long enough for the reader to move to another page/document).
      const revisionMessageId = revision?.id ?? resume?.request_payload?.revision_message_id
      const scope: QaScope = recovery
        ? { ...savedQaScope(recovery), resumeMessageId: recovery.id }
        : resume
          ? savedQaScope(resume)
          : revisionMessageId
            ? {
                sources: [], projectId: undefined, revisionMessageId, answerMode: 'verified',
                ...(revision?.request_payload?.reader_context ? { readerContext: { ...revision.request_payload.reader_context } } : {}),
              }
            : {
                ...resolveScopeRef.current(text),
                ...(runIdRef.current && typeof question !== 'string' ? { readerContext: { ...question.readerContext } } : {}),
              }
      setActiveReaderContext(scope.readerContext ?? null)
      if (!target) {
        const currentRunId = runIdRef.current
        const created = currentRunId
          ? await createConversation(text.slice(0, 60), currentRunId)
          : await createConversation(text.slice(0, 60))
        controller.signal.throwIfAborted()
        target = created.id
        createdIdRef.current = created.id
        onConversationCreatedRef.current?.(target, { moveTo })
      }
      targetRef.current = target
      setActiveVerification(scope.answerMode === 'verified')
      const requestId = await pendingQaId(target, text, scope, resume?.request_id ?? undefined, controller.signal)
      controller.signal.throwIfAborted()
      attemptedResume.current.add(requestId)
      activeRequestRef.current = requestId
      setActiveRequestId(requestId)
      try {
        await runQaRequest(
          target,
          text,
          scope,
          requestId,
          pushDelta,
          pushActivity,
          controller.signal,
        )
        clearDeltaFlush(true)
      } catch (error) {
        clearDeltaFlush(false)
        throw error
      }
      return target
    },
    onMutate: (question) => {
      cancelledByUser.current = false
      setActiveReaderContext(null)
      clearDeltaFlush(false)
      setPending(questionText(question))
      setStreamingAnswer('')
      setActivity([])
      return capture()
    },
    onError: (_error, question, snapshot) => {
      // A late failure belongs to the submitted request. Never overwrite a
      // newer question the user started typing while that request was live.
      if (mounted.current && !cancelledByUser.current) restore(questionText(question), snapshot)
    },
    onSettled: async (target) => {
      clearDeltaFlush(false)
      await queryClient.invalidateQueries({ queryKey: ['qa-conversations'] })
      const settledTarget = target ?? targetRef.current
      if (settledTarget) {
        await queryClient.invalidateQueries({
          queryKey: ['qa-conversation', settledTarget],
        })
      }
      if (!mounted.current) return
      setPending(null)
      setActiveRequestId(null)
      setActiveReaderContext(null)
      activeRequestRef.current = null
      setStreamingAnswer('')
      if (target) {
        onSettledTargetRef.current?.(target, { moveTo })
      }
    },
  })

  const asking = ask.isPending
  const mutateQuestion = ask.mutate
  useEffect(() => {
    if (conversationId && messages) reconcileQaRequests(conversationId, messages)
    if (asking) return
    const unfinished = messages?.find(
      (m) =>
        m.request_id &&
        ['pending', 'running'].includes(m.status) &&
        !attemptedResume.current.has(m.request_id),
    )
    if (unfinished?.request_id) {
      attemptedResume.current.add(unfinished.request_id)
      resumeRef.current = unfinished
      mutateQuestion(unfinished.query)
    }
  }, [conversationId, messages, asking, mutateQuestion])

  const resetAsk = ask.reset
  const resetStop = stop.reset
  const resetSession = useCallback(() => {
    connection.current?.abort()
    connection.current = null
    clearDeltaFlush(false)
    activeRequestRef.current = null
    setPending(null)
    setStreamingAnswer('')
    setActivity([])
    setActiveRequestId(null)
    setActiveVerification(false)
    setActiveReaderContext(null)
    resetAsk()
    resetStop()
    targetRef.current = undefined
    createdIdRef.current = undefined
  }, [clearDeltaFlush, resetAsk, resetStop])

  return {
    draft,
    setDraft,
    capture,
    restore,
    moveTo,
    pending,
    streamingAnswer,
    activity,
    activeRequestId,
    activeVerification,
    activeReaderContext,
    ask,
    stop,
    resumeRef,
    revisionRef,
    recoveryRef,
    targetRef,
    createdIdRef,
    cancelledByUser,
    attemptedResume,
    resetSession,
  }
}
