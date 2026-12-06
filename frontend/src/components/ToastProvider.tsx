import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon, type AppIconName } from './AppIcon'

export type ToastTone = 'info' | 'success' | 'warning' | 'error'

export interface ToastInput {
  message?: string
  title?: string
  detail?: string
  tone?: ToastTone
  durationMs?: number
  duration?: number
}

interface ToastEntry {
  id: number
  title: string
  detail?: string
  tone: ToastTone
  durationMs: number
}

interface TimerState {
  timer?: number
  startedAt: number
  remaining: number
}

interface ToastContextValue {
  push: (input: ToastInput | string) => void
  show: (input: ToastInput | string) => void
  success: (message: string) => void
  error: (message: string) => void
  info: (message: string) => void
  warning: (message: string) => void
}

const NOOP_TOAST: ToastContextValue = {
  push: () => {},
  show: () => {},
  success: () => {},
  error: () => {},
  info: () => {},
  warning: () => {},
}

const ToastContext = createContext<ToastContextValue>(NOOP_TOAST)

const TONE_ICON: Record<ToastTone, AppIconName> = {
  info: 'help',
  success: 'check-circle',
  warning: 'alert',
  error: 'circle-x',
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastEntry[]>([])
  const nextId = useRef(1)
  const timers = useRef<Map<number, TimerState>>(new Map())

  const dismiss = useCallback((id: number) => {
    const state = timers.current.get(id)
    if (state?.timer !== undefined) window.clearTimeout(state.timer)
    timers.current.delete(id)
    setItems((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const scheduleTimer = useCallback(
    (id: number, delay: number) => {
      if (delay <= 0) return
      const existing = timers.current.get(id)
      if (existing?.timer !== undefined) window.clearTimeout(existing.timer)
      const timer = window.setTimeout(() => dismiss(id), delay)
      timers.current.set(id, { timer, startedAt: Date.now(), remaining: delay })
    },
    [dismiss],
  )

  const pauseTimer = useCallback((id: number) => {
    const state = timers.current.get(id)
    if (!state || state.timer === undefined) return
    window.clearTimeout(state.timer)
    const elapsed = Date.now() - state.startedAt
    timers.current.set(id, {
      timer: undefined,
      startedAt: state.startedAt,
      remaining: Math.max(400, state.remaining - elapsed),
    })
  }, [])

  const resumeTimer = useCallback(
    (id: number) => {
      const state = timers.current.get(id)
      if (!state || state.timer !== undefined) return
      scheduleTimer(id, state.remaining)
    },
    [scheduleTimer],
  )

  useEffect(() => {
    const map = timers.current
    return () => {
      for (const state of map.values()) {
        if (state.timer !== undefined) window.clearTimeout(state.timer)
      }
      map.clear()
    }
  }, [])

  const push = useCallback(
    (input: ToastInput | string) => {
      const normalized: ToastInput = typeof input === 'string' ? { title: input } : input
      const title = (normalized.title ?? normalized.message ?? '').trim()
      if (!title) return
      const detail = normalized.detail?.trim() || undefined
      const tone: ToastTone = normalized.tone ?? 'info'
      const durationMs =
        normalized.durationMs ?? normalized.duration ?? (tone === 'error' ? 4800 : 3200)
      const id = nextId.current++
      setItems((prev) => {
        const evicted = prev.slice(0, Math.max(0, prev.length - 3))
        for (const old of evicted) {
          const state = timers.current.get(old.id)
          if (state?.timer !== undefined) window.clearTimeout(state.timer)
          timers.current.delete(old.id)
        }
        return [...prev.slice(-3), { id, title, detail, tone, durationMs }]
      })
      if (durationMs > 0) scheduleTimer(id, durationMs)
    },
    [scheduleTimer],
  )

  const value = useMemo<ToastContextValue>(
    () => ({
      push,
      show: push,
      success: (message) => push({ title: message, tone: 'success' }),
      error: (message) => push({ title: message, tone: 'error' }),
      info: (message) => push({ title: message, tone: 'info' }),
      warning: (message) => push({ title: message, tone: 'warning' }),
    }),
    [push],
  )

  return (
    <ToastContext.Provider value={value}>
      {children}
      {typeof document !== 'undefined' &&
        createPortal(
          <div className="toast-viewport" role="region" aria-label="操作提示">
            {items.map((item) => (
              <div
                key={item.id}
                className={`toast-item is-${item.tone}`}
                role={item.tone === 'error' ? 'alert' : 'status'}
                onMouseEnter={() => pauseTimer(item.id)}
                onMouseLeave={() => resumeTimer(item.id)}
                onFocus={() => pauseTimer(item.id)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    resumeTimer(item.id)
                  }
                }}
              >
                <AppIcon
                  name={TONE_ICON[item.tone]}
                  size={15}
                  className="toast-icon"
                  aria-hidden="true"
                />
                <span className="toast-message">
                  <strong>{item.title}</strong>
                  {item.detail && <small className="toast-detail">{item.detail}</small>}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm icon-button"
                  onClick={() => dismiss(item.id)}
                  aria-label="关闭提示"
                >
                  <AppIcon name="x" size={13} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </ToastContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useToast(): ToastContextValue {
  return useContext(ToastContext)
}
