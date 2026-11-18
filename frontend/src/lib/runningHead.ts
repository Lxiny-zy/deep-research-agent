import { useEffect, type RefObject } from 'react'

/**
 * 顶栏书眉与页头同写「§ 节号 · 栏目 · 页名」。页头在视野内时把根节点标为 visible，
 * 书眉据此隐去；页头滚出后标为 passed，书眉浮现。没有页头的页面不设标记，书眉常显。
 */
export function useRunningHead(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = document.documentElement
    const node = ref.current
    if (!node || typeof IntersectionObserver === 'undefined') return
    root.dataset.pageHeader = 'visible'
    const observer = new IntersectionObserver(
      ([entry]) => {
        root.dataset.pageHeader = entry.isIntersecting ? 'visible' : 'passed'
      },
      { rootMargin: '-72px 0px 0px 0px' },
    )
    observer.observe(node)
    return () => {
      observer.disconnect()
      delete root.dataset.pageHeader
    }
  }, [ref])
}
