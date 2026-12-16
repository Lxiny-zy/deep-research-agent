import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { clearApiKey, getApiKey, isApiKeyRemembered, setApiKey } from '../api/client'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { AppIcon } from './AppIcon'
import { OpticalMark } from './OpticalMark'
import { verifyAccessKey } from '../api/transport'

interface Props {
  onClose: () => void
  onAuthenticated: () => void
  onExploreDemo?: () => void
}

export default function LoginGate({ onClose, onAuthenticated, onExploreDemo }: Props) {
  const existing = getApiKey() ?? ''
  const [key, setKey] = useState(existing)
  const [remember, setRemember] = useState(existing ? isApiKeyRemembered() : false)
  const [visible, setVisible] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [storageNotice, setStorageNotice] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  const requestRef = useRef<AbortController | null>(null)

  useFocusTrap(dialogRef, onClose)

  useEffect(() => {
    dialogRef.current?.querySelector<HTMLInputElement>('#api-key-input')?.focus()
    return () => {
      requestRef.current?.abort()
    }
  }, [])

  async function save() {
    const value = key.trim()
    if (!value || pending) return
    setPending(true)
    setError('')
    const controller = new AbortController()
    requestRef.current = controller
    try {
      await verifyAccessKey(value, controller.signal)
      if (controller.signal.aborted) return
      const storage = setApiKey(value, remember)
      if ((remember && storage !== 'local') || storage === 'memory') {
        setStorageNotice(
          storage === 'memory'
            ? '浏览器阻止了存储，本次登录仅在当前页面有效。'
            : '浏览器阻止了长期存储，本次登录仅在当前标签页有效。',
        )
      } else {
        onAuthenticated()
      }
    } catch (cause) {
      if (controller.signal.aborted) return
      setError(cause instanceof Error ? cause.message : '无法连接服务端，请重试。')
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }

  return createPortal(
    <div className="modal-backdrop auth-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal auth-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="api-key-title"
        aria-describedby="api-key-description"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="auth-modal-inner">
          <div className="auth-topline">
            <div className="row gap-sm">
              <span className="auth-symbol" aria-hidden="true">
                <OpticalMark size={26} variant="glyph" />
              </span>
              <span className="atelier-kicker" aria-hidden="true">
                § 访问凭据
              </span>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm icon-button"
              onClick={onClose}
              aria-label="关闭"
              title="关闭"
            >
              <AppIcon name="x" size={18} aria-hidden="true" />
            </button>
          </div>
          <h2 id="api-key-title">连接你的研究工作台</h2>
          <p className="auth-copy" id="api-key-description">
            请输入工作台访问密钥以验证身份。此处无需填写大模型平台密钥。
          </p>
          <form
            className="auth-form"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <label className="field-label" htmlFor="api-key-input">
              访问密钥
            </label>
            <div className="auth-key-input">
              <input
                id="api-key-input"
                className="input"
                type={visible ? 'text' : 'password'}
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder="输入工作台访问密钥"
                autoComplete="current-password"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'api-key-error' : undefined}
                disabled={pending || Boolean(storageNotice)}
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm icon-button"
                onClick={() => setVisible(!visible)}
                title={visible ? '隐藏密钥' : '显示密钥'}
                aria-label={visible ? '隐藏密钥' : '显示密钥'}
                aria-pressed={visible}
              >
                <AppIcon name={visible ? 'eye-off' : 'eye'} size={17} aria-hidden="true" />
              </button>
            </div>
            <label className="auth-remember">
              <input
                type="checkbox"
                checked={remember}
                onChange={(event) => setRemember(event.target.checked)}
                disabled={pending || Boolean(storageNotice)}
              />
              <span>
                记住此设备<small>仅在私人设备上勾选；默认关闭页面后失效。</small>
              </span>
            </label>
            {error && (
              <p id="api-key-error" className="alert error auth-error" role="alert">
                <AppIcon name="circle-x" size={16} aria-hidden="true" />
                {error}
              </p>
            )}
            {storageNotice && (
              <p className="alert warning auth-storage-notice" role="status">
                {storageNotice}
              </p>
            )}
            {storageNotice ? (
              <button
                className="btn btn-primary auth-submit"
                type="button"
                onClick={onAuthenticated}
              >
                继续进入
                <AppIcon name="arrow-right" size={17} aria-hidden="true" />
              </button>
            ) : (
              <button
                className="btn btn-primary auth-submit"
                type="submit"
                disabled={!key.trim() || pending}
              >
                {pending ? '正在验证' : '验证并进入'}
                <AppIcon
                  name={pending ? 'loader' : 'arrow-right'}
                  size={17}
                  className={pending ? 'spin' : ''}
                  aria-hidden="true"
                />
              </button>
            )}
          </form>
          <div className="auth-footnote">
            <AppIcon name="shield" size={15} aria-hidden="true" />
            <p>密钥保存在此浏览器，并随请求发送至当前服务进行验证。</p>
          </div>
          {onExploreDemo && (
            <div className="auth-demo-escape">
              <span>还没有访问密钥？</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={onExploreDemo}
                disabled={pending}
              >
                免登录浏览公开示范展厅
                <AppIcon name="arrow-right" size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          {existing && (
            <button
              className="btn btn-ghost btn-danger auth-logout"
              type="button"
              disabled={pending}
              onClick={() => {
                clearApiKey()
                onAuthenticated()
              }}
            >
              <AppIcon name="logout" size={15} aria-hidden="true" />
              清除密钥并退出
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
