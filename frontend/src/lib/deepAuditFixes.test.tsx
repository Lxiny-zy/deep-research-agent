import { useRef, useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ConfirmProvider, useConfirm } from '../components/ConfirmDialog'
import PdfWordLookup from '../components/PdfWordLookup'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { randomId, sha256Hex } from './crypto'
import { extractRenderError } from './renderOperation'
import { safeHref } from './safeHref'
import { normalizeMathMarkdown } from './scientificMath'

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return {
    ...actual,
    explainReaderTerm: vi.fn(),
  }
})

describe('deep audit frontend fixes', () => {
  it('safeHref allows clean http(s) URLs and rejects unsafe schemes, .invalid, and credentials', () => {
    expect(safeHref('https://arxiv.org/abs/2401.00001')).toBe('https://arxiv.org/abs/2401.00001')
    expect(safeHref('http://example.org/paper?p=1')).toBe('http://example.org/paper?p=1')
    expect(safeHref('javascript:alert(1)')).toBeNull()
    expect(safeHref('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(safeHref('file:///etc/passwd')).toBeNull()
    expect(safeHref('https://workspace.invalid/sources/1')).toBeNull()
    expect(safeHref('https://sub.invalid/doc')).toBeNull()
    expect(safeHref('https://user:pass@example.org/secret')).toBeNull()
  })

  it('crypto fallback generates UUIDs and matches SHA-256 vectors without crypto.subtle', async () => {
    const originalCrypto = globalThis.crypto
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: {
        getRandomValues: (arr: Uint8Array) => originalCrypto.getRandomValues(arr),
      },
    })
    try {
      const id = randomId()
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(await sha256Hex('abc')).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      )
      expect(await sha256Hex('')).toBe(
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      )
    } finally {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: originalCrypto,
      })
    }
  })

  it('extractRenderError extracts structured error messages instead of [object Object]', () => {
    expect(extractRenderError({ kind: 'render_failed', message: 'LaTeX 编译超时' })).toBe(
      'LaTeX 编译超时',
    )
    expect(extractRenderError('plain error')).toBe('plain error')
    expect(extractRenderError(null)).toBe('渲染未完成，可重新提交操作。')
  })

  it('scientificMath keeps currency $ separate from later formulas and respects double-backslash escapes', () => {
    const input = 'Costs $50 per GPU.\n\nEnergy is $E = mc^2$ and escaped \\\\$x = 1$.'
    const normalized = normalizeMathMarkdown(input)
    expect(normalized).toContain('Costs \\$50 per GPU.')
    expect(normalized).toContain('$E = mc^2$')
    expect(normalized).toContain('\\\\$x = 1$')
  })

  it('useFocusTrap routes Escape only to the topmost stacked dialog', () => {
    const outerClose = vi.fn()
    const innerClose = vi.fn()
    function Inner({ onClose }: { onClose: () => void }) {
      const ref = useRef<HTMLDivElement>(null)
      useFocusTrap(ref, onClose)
      return (
        <div ref={ref} tabIndex={-1}>
          <button type="button">Inner</button>
        </div>
      )
    }
    function Stacked() {
      const [showInner, setShowInner] = useState(false)
      const outerRef = useRef<HTMLDivElement>(null)
      useFocusTrap(outerRef, outerClose)
      return (
        <div>
          <div ref={outerRef} tabIndex={-1}>
            <button type="button" onClick={() => setShowInner(true)}>
              Open Inner
            </button>
          </div>
          {showInner && (
            <Inner
              onClose={() => {
                innerClose()
                setShowInner(false)
              }}
            />
          )}
        </div>
      )
    }
    render(<Stacked />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Inner' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(innerClose).toHaveBeenCalledTimes(1)
    expect(outerClose).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(outerClose).toHaveBeenCalledTimes(1)
  })

  it('PdfWordLookup preserves selection on mousedown and hides model explain when disabled', async () => {
    function Harness() {
      const ref = useRef<HTMLDivElement>(null)
      return (
        <div ref={ref}>
          <div className="pdf-selectable-text">
            <span>The coded aperture modulates light.</span>
          </div>
          <PdfWordLookup scroller={ref} allowModelExplain={false} />
        </div>
      )
    }
    render(<Harness />)
    const text = screen.getByText('The coded aperture modulates light.').firstChild as Text
    const range = document.createRange()
    range.setStart(text, 4)
    range.setEnd(text, 9)
    range.getBoundingClientRect = () => new DOMRect(120, 120, 48, 16)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    act(() => document.dispatchEvent(new Event('selectionchange')))

    const closeBtn = await screen.findByRole('button', { name: '关闭查词提示' })
    expect(screen.queryByRole('button', { name: '用翻译模型解释本句' })).not.toBeInTheDocument()
    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    closeBtn.dispatchEvent(mouseDownEvent)
    expect(mouseDownEvent.defaultPrevented).toBe(true)
  })

  it('ConfirmDialog does not dismiss when drag starts inside modal and releases on backdrop', () => {
    const resolved = vi.fn()
    function Trigger() {
      const confirm = useConfirm()
      return (
        <button
          type="button"
          onClick={() => void confirm({ title: '确认操作', message: '请确认' }).then(resolved)}
        >
          Open
        </button>
      )
    }
    render(
      <ConfirmProvider>
        <Trigger />
      </ConfirmProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    const dialog = screen.getByRole('alertdialog')
    const backdrop = dialog.parentElement as HTMLElement
    // Drag started inside dialog, released on backdrop -> must remain open.
    fireEvent.pointerDown(dialog)
    fireEvent.click(backdrop)
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(resolved).not.toHaveBeenCalled()

    // Direct click on backdrop -> dismisses cleanly.
    fireEvent.pointerDown(backdrop)
    fireEvent.click(backdrop)
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})
