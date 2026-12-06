import { useEffect, useRef } from 'react'
import { useBlocker } from 'react-router-dom'
import { useConfirm } from '../components/ConfirmDialog'

export interface UnsavedChangesGuardOptions {
  title?: string
  /** 为 true 时仅在 pathname 变化时拦截，同一路由内的 query 切换（如页签切换）不拦截 */
  ignoreSearch?: boolean
}

/**
 * 统一的未保存更改离开守卫：
 * - 站内导航（链接、按钮式 navigate、浏览器前进/后退）通过 react-router useBlocker 拦截并弹出确认框
 * - 页面刷新或关闭标签页通过 window beforeunload 拦截
 */
export function useUnsavedChangesGuard(
  when: boolean,
  message: string,
  options?: UnsavedChangesGuardOptions,
) {
  const confirm = useConfirm()
  const title = options?.title ?? '有未保存的更改'
  const ignoreSearch = options?.ignoreSearch ?? false

  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!when) return false
    if (ignoreSearch) {
      return currentLocation.pathname !== nextLocation.pathname
    }
    return (
      currentLocation.pathname + currentLocation.search !==
      nextLocation.pathname + nextLocation.search
    )
  })

  const promptedRef = useRef(false)

  useEffect(() => {
    if (blocker.state !== 'blocked') {
      promptedRef.current = false
      return
    }
    if (promptedRef.current) return
    promptedRef.current = true

    let active = true
    void confirm({
      title,
      message,
      confirmLabel: '放弃更改并离开',
      tone: 'danger',
    }).then((ok) => {
      if (!active) return
      if (ok) blocker.proceed()
      else blocker.reset()
    })

    return () => {
      active = false
    }
  }, [blocker, confirm, message, title])

  useEffect(() => {
    if (!when) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [when])
}
