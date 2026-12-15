import { createElement } from 'react'
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSpecularRim } from './useSpecularRim'

function RimConsumer({ enabled = true, selector }: { enabled?: boolean; selector?: string }) {
  useSpecularRim({ enabled, selector })
  return null
}

function mockMediaQueries({
  reducedMotion = false,
  coarsePointer = false,
}: {
  reducedMotion?: boolean
  coarsePointer?: boolean
} = {}) {
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>()
  const states: Record<string, boolean> = {
    reduce: reducedMotion,
    coarse: coarsePointer,
  }

  vi.stubGlobal('matchMedia', (query: string) => {
    const key = query.includes('reduce') ? 'reduce' : query.includes('coarse') ? 'coarse' : 'other'
    return {
      get matches() {
        return Boolean(states[key])
      },
      media: query,
      addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        if (!listeners.has(key)) listeners.set(key, new Set())
        listeners.get(key)!.add(cb)
      },
      removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        listeners.get(key)?.delete(cb)
      },
    } as unknown as MediaQueryList
  })

  return {
    setReducedMotion(value: boolean) {
      states.reduce = value
      const event = { matches: value } as MediaQueryListEvent
      listeners.get('reduce')?.forEach((cb) => cb(event))
    },
  }
}

describe('useSpecularRim', () => {
  let rafQueue: FrameRequestCallback[] = []

  beforeEach(() => {
    rafQueue = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const flushRaf = () => {
    act(() => {
      const pending = [...rafQueue]
      rafQueue = []
      pending.forEach((cb) => cb(16))
    })
  }

  it('deduplicates document pointermove and window scroll listeners across concurrent consumers and cleans up on last unmount', () => {
    mockMediaQueries()
    const docAdd = vi.spyOn(document, 'addEventListener')
    const docRemove = vi.spyOn(document, 'removeEventListener')
    const winAdd = vi.spyOn(window, 'addEventListener')
    const winRemove = vi.spyOn(window, 'removeEventListener')

    const first = render(createElement(RimConsumer))
    const second = render(createElement(RimConsumer))

    const pointerAdds = docAdd.mock.calls.filter(([type]) => type === 'pointermove')
    const scrollAdds = winAdd.mock.calls.filter(([type]) => type === 'scroll')
    expect(pointerAdds).toHaveLength(1)
    expect(scrollAdds).toHaveLength(1)
    expect(scrollAdds[0][2]).toEqual({ passive: true, capture: true })

    first.unmount()
    expect(docRemove.mock.calls.filter(([type]) => type === 'pointermove')).toHaveLength(0)
    expect(winRemove.mock.calls.filter(([type]) => type === 'scroll')).toHaveLength(0)

    second.unmount()
    expect(docRemove.mock.calls.filter(([type]) => type === 'pointermove')).toHaveLength(1)
    const scrollRemoves = winRemove.mock.calls.filter(([type]) => type === 'scroll')
    expect(scrollRemoves).toHaveLength(1)
    expect(scrollRemoves[0][2]).toEqual({ capture: true })
  })

  it('computes --cx and --cy on nested ancestor specular cards and refreshes on scroll', () => {
    mockMediaQueries()

    let outerTop = 10
    let innerTop = 30

    const view = render(
      createElement(
        'div',
        null,
        createElement(RimConsumer),
        createElement(
          'div',
          { className: 'specular-card', 'data-testid': 'outer' },
          createElement(
            'div',
            { className: 'specular-card', 'data-testid': 'inner' },
            createElement('span', { 'data-testid': 'leaf' }, 'leaf'),
          ),
        ),
      ),
    )

    const outer = view.getByTestId('outer')
    const inner = view.getByTestId('inner')
    const leaf = view.getByTestId('leaf')

    vi.spyOn(outer, 'getBoundingClientRect').mockImplementation(
      () => ({ left: 20, top: outerTop, width: 300, height: 200 }) as DOMRect,
    )
    vi.spyOn(inner, 'getBoundingClientRect').mockImplementation(
      () => ({ left: 50, top: innerTop, width: 120, height: 80 }) as DOMRect,
    )

    const pointerEvent = new Event('pointermove', { bubbles: true })
    Object.assign(pointerEvent, { clientX: 110, clientY: 75, pointerType: 'mouse' })
    leaf.dispatchEvent(pointerEvent)

    flushRaf()

    expect(inner.style.getPropertyValue('--cx')).toBe('60.0px')
    expect(inner.style.getPropertyValue('--cy')).toBe('45.0px')
    expect(outer.style.getPropertyValue('--cx')).toBe('90.0px')
    expect(outer.style.getPropertyValue('--cy')).toBe('65.0px')

    // Simulate scrolling so elements shift upward beneath the stationary pointer
    outerTop = -20
    innerTop = 0
    const elementFromPointMock = vi.fn(() => leaf)
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: elementFromPointMock,
    })

    window.dispatchEvent(new Event('scroll'))
    flushRaf()

    expect(elementFromPointMock).toHaveBeenCalledWith(110, 75)
    expect(inner.style.getPropertyValue('--cy')).toBe('75.0px')
    expect(outer.style.getPropertyValue('--cy')).toBe('95.0px')

    view.unmount()
  })

  it('deactivates listeners and stops updating coordinates under prefers-reduced-motion', () => {
    const media = mockMediaQueries({ reducedMotion: true })
    const docAdd = vi.spyOn(document, 'addEventListener')
    const docRemove = vi.spyOn(document, 'removeEventListener')

    const view = render(
      createElement(
        'div',
        null,
        createElement(RimConsumer),
        createElement(
          'div',
          { className: 'specular-card', 'data-testid': 'card' },
          createElement('span', { 'data-testid': 'child' }, 'child'),
        ),
      ),
    )

    expect(docAdd.mock.calls.filter(([type]) => type === 'pointermove')).toHaveLength(0)

    const card = view.getByTestId('card')
    const child = view.getByTestId('child')
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
    } as DOMRect)

    const move = new Event('pointermove', { bubbles: true })
    Object.assign(move, { clientX: 40, clientY: 20, pointerType: 'mouse' })
    child.dispatchEvent(move)
    flushRaf()
    expect(card.style.getPropertyValue('--cx')).toBe('')

    // Enable motion, verify activation, then switch back to reduced motion and verify detachment
    act(() => {
      media.setReducedMotion(false)
    })
    expect(docAdd.mock.calls.filter(([type]) => type === 'pointermove')).toHaveLength(1)

    act(() => {
      media.setReducedMotion(true)
    })
    expect(docRemove.mock.calls.filter(([type]) => type === 'pointermove')).toHaveLength(1)

    view.unmount()
  })
})
