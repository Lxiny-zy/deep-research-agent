import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { smoothScrollBehavior } from '../lib/motion'

/** Follow growth only while the reader is at the bottom; never scroll the page. */
export function useThreadScroll(scope: string, revision: string | number) {
  const [threadNode, setThreadNode] = useState<HTMLDivElement | null>(null)
  const [contentNode, setContentNode] = useState<HTMLDivElement | null>(null)
  const following = useRef(true)
  const autoScrolling = useRef(false)
  const autoScrollTimer = useRef<number | null>(null)
  const [showLatest, setShowLatest] = useState(false)
  const clearAutoScroll = useCallback(() => {
    autoScrolling.current = false
    if (autoScrollTimer.current !== null) {
      window.clearTimeout(autoScrollTimer.current)
      autoScrollTimer.current = null
    }
  }, [])
  const snapToLatest = useCallback(() => {
    const thread = threadNode
    if (!thread) return
    clearAutoScroll()
    following.current = true
    thread.scrollTop = thread.scrollHeight
    setShowLatest(false)
  }, [clearAutoScroll, threadNode])
  const jumpToLatest = useCallback(() => {
    const thread = threadNode
    if (!thread) return
    following.current = true
    setShowLatest(false)
    const behavior = smoothScrollBehavior()
    if (typeof thread.scrollTo === 'function' && behavior === 'smooth') {
      clearAutoScroll()
      autoScrolling.current = true
      autoScrollTimer.current = window.setTimeout(() => {
        autoScrolling.current = false
        autoScrollTimer.current = null
      }, 650)
      thread.scrollTo({ top: thread.scrollHeight, behavior })
    } else {
      thread.scrollTop = thread.scrollHeight
    }
  }, [clearAutoScroll, threadNode])
  const onScroll = useCallback(() => {
    const thread = threadNode
    if (!thread) return
    const atBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80
    if (autoScrolling.current) {
      if (atBottom) clearAutoScroll()
      return
    }
    following.current = atBottom
    setShowLatest(!following.current)
  }, [clearAutoScroll, threadNode])
  useEffect(() => {
    const thread = threadNode
    if (!thread) return
    const cancelOnUserIntent = () => clearAutoScroll()
    thread.addEventListener('wheel', cancelOnUserIntent, { passive: true })
    thread.addEventListener('touchstart', cancelOnUserIntent, { passive: true })
    thread.addEventListener('pointerdown', cancelOnUserIntent, { passive: true })
    return () => {
      clearAutoScroll()
      thread.removeEventListener('wheel', cancelOnUserIntent)
      thread.removeEventListener('touchstart', cancelOnUserIntent)
      thread.removeEventListener('pointerdown', cancelOnUserIntent)
    }
  }, [clearAutoScroll, threadNode])
  useLayoutEffect(() => { snapToLatest() }, [scope, snapToLatest])
  useLayoutEffect(() => {
    if (following.current) snapToLatest()
  }, [revision, snapToLatest])
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const thread = threadNode
    const content = contentNode
    if (!thread || !content) return
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (following.current) snapToLatest()
      })
    })
    observer.observe(content)
    observer.observe(thread)
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [threadNode, contentNode, snapToLatest])
  return { threadRef: setThreadNode, contentRef: setContentNode, onScroll, showLatest, jumpToLatest }
}
