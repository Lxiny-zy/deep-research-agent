import { useCallback, useEffect, useRef, useState } from 'react'
import type { RenderOperationReceipt, RenderOperationRequest } from '../api/client'
import { clearRender, executeRender, readRender, renderStorageKey } from '../lib/renderOperation'

export function useRenderOperation(
  runId: string | undefined,
  channel: string,
  onComplete: (
    receipt: RenderOperationReceipt,
    request: RenderOperationRequest,
    signal: AbortSignal,
  ) => Promise<void>,
) {
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<RenderOperationReceipt>()
  const [error, setError] = useState<string | null>(null)
  const [canReconnect, setCanReconnect] = useState(false)
  const callback = useRef(onComplete)
  callback.current = onComplete
  const active = useRef<AbortController>()
  const perform = useCallback(
    async (request?: Omit<RenderOperationRequest, 'request_id'>) => {
      if (!runId || active.current) return
      const controller = new AbortController()
      active.current = controller
      const complete = callback.current
      let resolvedKey: string | undefined
      try {
        const key = await renderStorageKey(runId, channel)
        resolvedKey = key
        controller.signal.throwIfAborted()
        const saved = readRender(key)
        if (
          request &&
          saved?.receipt &&
          ['failed', 'cancelled', 'error'].includes(saved.receipt.status)
        ) {
          clearRender(key)
        }
        const body = request ?? saved?.request
        if (!body) {
          setCanReconnect(false)
          return
        }
        setBusy(true)
        setError(null)
        setCanReconnect(true)
        const result = await executeRender(runId, key, body, controller.signal, setReceipt)
        if (controller.signal.aborted) return
        await complete(
          result,
          readRender(key)?.request ?? { ...body, request_id: result.request_id },
          controller.signal,
        )
        if (controller.signal.aborted) return
        clearRender(key)
        setCanReconnect(false)
      } catch (cause) {
        if (!controller.signal.aborted) {
          setCanReconnect(Boolean(resolvedKey && readRender(resolvedKey)))
          setError(
            cause instanceof Error ? cause.message : '渲染连接中断；操作回执已保留，可重新连接。',
          )
        }
      } finally {
        if (active.current === controller) {
          active.current = undefined
          setBusy(false)
        }
      }
    },
    [runId, channel],
  )
  useEffect(() => {
    let disposed = false
    setBusy(false)
    setReceipt(undefined)
    setError(null)
    setCanReconnect(false)
    const restore = () => {
      if (!runId) return
      void renderStorageKey(runId, channel)
        .then((key) => {
          if (disposed) return
          const saved = readRender(key)
          if (!saved) {
            setCanReconnect(false)
            return
          }
          setCanReconnect(true)
          if (channel === 'delivery' && !saved.receipt) {
            setError('上次生成尚未取得回执，请手动重新连接以核对原操作。')
          } else void perform()
        })
        .catch((cause: unknown) => {
          if (!disposed) setError(cause instanceof Error ? cause.message : '无法恢复渲染操作。')
        })
    }
    restore()
    const reconnect = restore
    const credentialsCleared = () => {
      active.current?.abort()
      active.current = undefined
      setBusy(false)
      setReceipt(undefined)
      setCanReconnect(false)
    }
    window.addEventListener('online', reconnect)
    window.addEventListener('dr:credentials-cleared', credentialsCleared)
    return () => {
      disposed = true
      active.current?.abort()
      active.current = undefined
      window.removeEventListener('online', reconnect)
      window.removeEventListener('dr:credentials-cleared', credentialsCleared)
    }
  }, [perform, runId, channel])
  return { busy, receipt, error, canReconnect, start: perform, reconnect: () => perform() }
}
