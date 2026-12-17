import { useEffect, useRef } from 'react'

/** Evidence is a reading companion: no scroll lock or focus trap. */
export function useEvidenceFocus(onClose: () => void, returnFocus?: () => HTMLElement | null) {
  const ref = useRef<HTMLElement>(null)
  const close = useRef(onClose)
  const target = useRef(returnFocus)
  close.current = onClose
  target.current = returnFocus
  useEffect(() => {
    const getPanel = () => ref.current
    const previous = document.activeElement as HTMLElement | null
    let restore = true
    const otherPanel = (event: Event) => {
      if ((event as CustomEvent).detail !== getPanel()) {
        restore = false
        close.current()
      }
    }
    document.dispatchEvent(new CustomEvent('evidence-panel-open', { detail: getPanel() }))
    document.addEventListener('evidence-panel-open', otherPanel)
    getPanel()?.focus({ preventScroll: true })
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      close.current()
    }
    const outside = (event: MouseEvent) => {
      const panel = getPanel()
      if (!(event.target instanceof Element)) return
      const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target]
      if (
        path.some(
          (node) =>
            node instanceof Element &&
            (panel?.contains(node) ||
              Boolean(
                node.closest(
                  '.cite-ref, .qa-inline-cite, .reference-evidence-button, .evidence-toolbar, .run-right-tabs, .run-floating-dock, .run-conflict-jump, .demo-hotspot-bar, .demo-tabs-bar, .demo-floating-dock, .demo-rail-empty, .demo-masthead, .masthead-theme-icon, .ui-select-popover',
                ),
              )),
        )
      )
        return
      if (window.getSelection()?.isCollapsed === false) return
      restore = false
      close.current()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('click', outside)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('click', outside)
      document.removeEventListener('evidence-panel-open', otherPanel)
      const active = document.activeElement
      const panel = getPanel()
      const trigger = target.current?.() ?? previous
      if (restore && (panel?.contains(active) || active === document.body) && trigger?.isConnected)
        trigger.focus({ preventScroll: true })
    }
  }, [])
  return ref
}
