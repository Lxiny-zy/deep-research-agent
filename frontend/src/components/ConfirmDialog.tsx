import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useFocusTrap } from '../hooks/useFocusTrap'

export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  tone?: 'default' | 'danger'
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>

// 若页面在无 ConfirmProvider 的隔离单元测试中挂载，优雅回退至 window.confirm，
// 确保隔离测试零回归，同时在线上真实应用中统一走非阻塞模态确认框。
const fallbackConfirm: ConfirmFn = async (options) =>
  typeof window !== 'undefined' && typeof window.confirm === 'function'
    ? window.confirm(`${options.title}\n\n${options.message}`)
    : true

const ConfirmContext = createContext<ConfirmFn>(fallbackConfirm)

interface PendingConfirm {
  id: number
  options: ConfirmOptions
  resolve: (accepted: boolean) => void
}

function ConfirmModal({
  options,
  onResolve,
}: {
  options: ConfirmOptions
  onResolve: (accepted: boolean) => void
}) {
  const titleId = useId()
  const descId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const pointerDownOnBackdrop = useRef(false)
  const cancel = useCallback(() => onResolve(false), [onResolve])
  useFocusTrap(dialogRef, cancel)

  const isDanger = Boolean(options.danger || options.tone === 'danger')

  return createPortal(
    <div
      className="modal-backdrop auth-backdrop"
      onPointerDown={(event) => {
        pointerDownOnBackdrop.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (pointerDownOnBackdrop.current && event.target === event.currentTarget) cancel()
        pointerDownOnBackdrop.current = false
      }}
    >
      <div
        ref={dialogRef}
        className={`modal confirm-dialog${isDanger ? ' is-danger' : ''}`}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <h3 id={titleId} className="confirm-dialog-title">
          {options.title}
        </h3>
        <p id={descId} className="confirm-dialog-message">
          {options.message}
        </p>
        <div className="modal-footer">
          <button type="button" className="btn btn-secondary btn-sm" onClick={cancel}>
            {options.cancelLabel ?? '取消'}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${isDanger ? 'btn-danger-solid' : 'btn-primary'}`}
            onClick={() => onResolve(true)}
          >
            {options.confirmLabel ?? '确认'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null)
  const pendingRef = useRef<PendingConfirm | null>(null)
  const nextId = useRef(1)

  const confirm = useCallback<ConfirmFn>((options) => {
    // 若前一次确认尚未结束，先安全取消避免悬空 Promise
    if (pendingRef.current) {
      pendingRef.current.resolve(false)
      pendingRef.current = null
    }
    return new Promise<boolean>((resolve) => {
      const next: PendingConfirm = { id: nextId.current++, options, resolve }
      pendingRef.current = next
      setPending(next)
    })
  }, [])

  const handleResolve = useCallback((accepted: boolean) => {
    const current = pendingRef.current
    if (!current) return
    pendingRef.current = null
    setPending(null)
    current.resolve(accepted)
  }, [])

  useEffect(
    () => () => {
      pendingRef.current?.resolve(false)
      pendingRef.current = null
    },
    [],
  )

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <ConfirmModal key={pending.id} options={pending.options} onResolve={handleResolve} />
      )}
    </ConfirmContext.Provider>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export function useConfirm(): ConfirmFn {
  return useContext(ConfirmContext)
}
