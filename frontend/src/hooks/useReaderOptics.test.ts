import { createElement } from 'react'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UploadedPdfReader from '../components/UploadedPdfReader'
import {
  GLARE_STORAGE_KEY,
  SPOTLIGHT_STORAGE_KEY,
  THEME_STORAGE_KEY,
  useReaderOptics,
} from './useReaderOptics'

vi.mock('../components/PdfViewer', () => ({
  default: function MockPdfViewer() {
    return createElement('div', { 'data-testid': 'mock-pdf-viewer' })
  },
}))

beforeEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
  delete document.documentElement.dataset.readingDensity
  delete document.documentElement.dataset.pdfSoftGlare
})

describe('useReaderOptics', () => {
  it('enables pdfSoftGlare by default in dark theme when no preference is stored', () => {
    document.documentElement.dataset.theme = 'dark'
    const { result, unmount } = renderHook(() => useReaderOptics())

    expect(result.current.paperTheme).toBe('dark')
    expect(result.current.pdfSoftGlare).toBe(true)
    expect(document.documentElement.dataset.pdfSoftGlare).toBe('true')

    // Clearing root attribute only occurs when the owning shell unmounts
    unmount()
    expect(document.documentElement.dataset.pdfSoftGlare).toBeUndefined()
  })

  it('defaults pdfSoftGlare to false in light theme and auto-enables when switching to dark', () => {
    document.documentElement.dataset.theme = 'light'
    const { result } = renderHook(() => useReaderOptics())

    expect(result.current.pdfSoftGlare).toBe(false)
    expect(document.documentElement.dataset.pdfSoftGlare).toBeUndefined()

    act(() => {
      result.current.selectPaperTheme('dark')
    })
    expect(result.current.pdfSoftGlare).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.dataset.pdfSoftGlare).toBe('true')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')

    act(() => {
      result.current.selectPaperTheme('light')
    })
    expect(result.current.pdfSoftGlare).toBe(false)
    expect(document.documentElement.dataset.pdfSoftGlare).toBeUndefined()
  })

  it('gracefully normalizes legacy stored sepia theme to light', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'sepia')
    const { result } = renderHook(() => useReaderOptics())

    expect(result.current.paperTheme).toBe('light')
    expect(result.current.pdfSoftGlare).toBe(false)
    expect(document.documentElement.dataset.pdfSoftGlare).toBeUndefined()
  })

  it('respects an explicit stored soft-glare preference even in dark theme', () => {
    localStorage.setItem(GLARE_STORAGE_KEY, 'false')
    document.documentElement.dataset.theme = 'dark'
    const { result } = renderHook(() => useReaderOptics())

    expect(result.current.pdfSoftGlare).toBe(false)
    expect(document.documentElement.dataset.pdfSoftGlare).toBeUndefined()
  })

  it('synchronizes with external data-theme mutations via MutationObserver', async () => {
    document.documentElement.dataset.theme = 'light'
    const { result } = renderHook(() => useReaderOptics())
    expect(result.current.paperTheme).toBe('light')
    expect(result.current.pdfSoftGlare).toBe(false)

    await act(async () => {
      document.documentElement.dataset.theme = 'dark'
      await Promise.resolve()
    })

    expect(result.current.paperTheme).toBe('dark')
    expect(result.current.pdfSoftGlare).toBe(true)
    expect(document.documentElement.dataset.pdfSoftGlare).toBe('true')
  })

  it('does not touch documentElement when projectToRoot is false', () => {
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.dataset.pdfSoftGlare = 'true'
    const { unmount } = renderHook(() => useReaderOptics({ projectToRoot: false }))
    unmount()
    expect(document.documentElement.dataset.pdfSoftGlare).toBe('true')
  })

  it('toggles focusSpotlight without side effects in state updater and persists to localStorage', () => {
    const { result } = renderHook(() => useReaderOptics())
    expect(result.current.focusSpotlight).toBe(false)

    let nextValue = false
    act(() => {
      nextValue = result.current.toggleFocusSpotlight()
    })
    expect(nextValue).toBe(true)
    expect(result.current.focusSpotlight).toBe(true)
    expect(localStorage.getItem(SPOTLIGHT_STORAGE_KEY)).toBe('true')
  })

  it('keeps html[data-pdf-soft-glare] and the optics button available after collapsing translation in UploadedPdfReader', () => {
    document.documentElement.dataset.theme = 'dark'
    const { unmount } = render(
      createElement(UploadedPdfReader, {
        documentId: 'doc-1',
        documents: [{ id: 'doc-1', filename: 'paper.pdf' }],
        onBack: vi.fn(),
        onSelect: vi.fn(),
      }),
    )

    expect(document.documentElement.dataset.pdfSoftGlare).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '收起译文' }))

    expect(document.documentElement.dataset.pdfSoftGlare).toBe('true')
    const opticsBtn = screen.getByRole('button', { name: '阅读设置' })
    expect(opticsBtn).toBeVisible()
    fireEvent.click(opticsBtn)
    expect(screen.getByRole('dialog', { name: '阅读设置' })).toBeInTheDocument()

    unmount()
    expect(document.documentElement.dataset.pdfSoftGlare).toBeUndefined()
  })

  it('falls back to prefers-color-scheme when dataset.theme and localStorage are empty', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('dark'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    try {
      const { result } = renderHook(() => useReaderOptics())
      expect(result.current.paperTheme).toBe('dark')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('skips synchronous dataset.theme overwrite while data-vt-pending="1" is active', () => {
    document.documentElement.dataset.theme = 'light'
    document.documentElement.dataset.vtPending = '1'
    try {
      const { result } = renderHook(() => useReaderOptics())
      act(() => {
        result.current.selectPaperTheme('dark')
      })
      expect(result.current.paperTheme).toBe('dark')
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
      expect(document.documentElement.dataset.theme).toBe('light')
    } finally {
      delete document.documentElement.dataset.vtPending
    }
  })
})
