import { useEffect, useRef, useState, type RefObject } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

const OPEN_MODAL = '[aria-modal="true"], dialog[open]'

/**
 * 切页后把焦点移到新页面的主标题（没有主标题时移到主区域），
 * 键盘用户不必从侧栏重新 Tab 进来，读屏软件随之读出新页面。
 *
 * 不接管焦点的情形：
 * - 首次打开页面（浏览器自己会从页首开始）；
 * - 同一页面内的替换导航（如新建会话后补上会话号），不抢输入框；
 * - 带 #锚点 的跳转，交给锚点定位；
 * - 有模态框打开时，不打断它的焦点陷阱；
 * - 新页面自己已经把焦点放进了主区域（如自动聚焦的搜索框）。
 * 后退 / 前进与点击导航走同一套规则。
 */
export function useRouteFocus(
  mainRef: RefObject<HTMLElement | null>,
  { paused = false }: { paused?: boolean } = {},
) {
  const location = useLocation()
  const navigationType = useNavigationType()
  const previousPath = useRef(location.pathname)
  const pending = useRef(false)
  const [announcement, setAnnouncement] = useState('')

  useEffect(() => {
    if (previousPath.current === location.pathname) return
    previousPath.current = location.pathname
    pending.current = navigationType !== 'REPLACE'
  }, [location.pathname, navigationType])

  useEffect(() => {
    if (!pending.current || paused) return
    // 等新页面这一帧的内容与抽屉收起（解除 inert）都落定后再移焦点
    const frame = window.requestAnimationFrame(() => {
      const main = mainRef.current
      if (!pending.current || !main) return
      pending.current = false
      if (location.hash || document.querySelector(OPEN_MODAL)) return
      const active = document.activeElement
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== main &&
        main.contains(active)
      ) {
        return
      }
      const heading = Array.from(main.querySelectorAll<HTMLElement>('h1')).find(
        (node) => node.getClientRects().length > 0,
      )
      const target = heading ?? main
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
      target.setAttribute('data-route-focus', '')
      target.focus({ preventScroll: true })
      // 主标题会被读出；没有主标题时用页面名补一句
      setAnnouncement(heading ? '' : `已打开${document.title.split(' · ')[0] || '新页面'}`)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [location.pathname, location.hash, paused, mainRef])

  return announcement
}
