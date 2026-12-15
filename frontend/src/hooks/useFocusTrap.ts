import { useEffect, useRef, type RefObject } from 'react'

const FOCUSABLE_SELECTOR =
  'a[href]:not([tabindex="-1"]), button:not(:disabled):not([tabindex="-1"]), input:not(:disabled):not([tabindex="-1"]), textarea:not(:disabled):not([tabindex="-1"]), select:not(:disabled):not([tabindex="-1"]), summary:not([tabindex="-1"]), [tabindex="0"]'

let lockCount = 0
let savedBodyOverflow = ''
let savedRootOverflow = ''
const trapStack: symbol[] = []

function lockScroll() {
  if (lockCount === 0) {
    savedBodyOverflow = document.body.style.overflow
    savedRootOverflow = document.documentElement.style.overflow
    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
  }
  lockCount += 1
}

function unlockScroll() {
  if (lockCount === 0) return
  lockCount -= 1
  if (lockCount === 0) {
    document.body.style.overflow = savedBodyOverflow
    document.documentElement.style.overflow = savedRootOverflow
  }
}

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return []
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => {
      for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent)
        if (
          parent.hidden ||
          parent.inert ||
          style.display === 'none' ||
          style.visibility === 'hidden'
        ) {
          return false
        }
        if (parent instanceof HTMLDetailsElement && !parent.open) {
          const summary = parent.querySelector('summary')
          if (!summary?.contains(element)) return false
        }
        if (parent === container) break
      }
      return true
    },
  )
}

export function useFocusTrap(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const token = Symbol('focus-trap')
    trapStack.push(token)
    const isTop = () => trapStack[trapStack.length - 1] === token
    const previous = document.activeElement as HTMLElement | null
    lockScroll()

    const focusable = () => getFocusableElements(ref.current)
    ;(focusable()[0] ?? ref.current)?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTop()) return
      if (event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault()
        close.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusable()
      const first = items[0]
      const last = items[items.length - 1]
      if (!first) {
        event.preventDefault()
        ref.current?.focus()
        return
      }
      if (
        event.shiftKey &&
        (document.activeElement === first || !ref.current?.contains(document.activeElement))
      ) {
        event.preventDefault()
        last.focus()
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !ref.current?.contains(document.activeElement))
      ) {
        event.preventDefault()
        first.focus()
      }
    }

    const onFocusIn = (event: FocusEvent) => {
      if (!isTop()) return
      if (ref.current && event.target instanceof Node && !ref.current.contains(event.target)) {
        ;(focusable()[0] ?? ref.current)?.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('focusin', onFocusIn)
      const index = trapStack.lastIndexOf(token)
      if (index >= 0) trapStack.splice(index, 1)
      unlockScroll()
      if (previous?.isConnected) previous.focus()
    }
  }, [ref])
}
