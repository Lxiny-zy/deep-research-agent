import { useCallback, useEffect, useRef, useState } from 'react'

export type ReaderPaperTheme = 'light' | 'dark'
export type ReaderDensity = 'compact' | 'standard' | 'relaxed'

export const THEME_STORAGE_KEY = 'sr_theme'
export const DENSITY_STORAGE_KEY = 'sr_reading_density'
export const GLARE_STORAGE_KEY = 'sr_pdf_soft_glare'
export const SPOTLIGHT_STORAGE_KEY = 'sr_reader_spotlight'

function readStoredString(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStoredString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* Storage unavailable in restricted privacy modes */
  }
}

function normalizePaperTheme(value: string | null | undefined): ReaderPaperTheme | null {
  if (value === 'light' || value === 'dark') return value
  if (value === 'sepia') return 'light'
  return null
}

export function initialPaperTheme(): ReaderPaperTheme {
  if (typeof document !== 'undefined') {
    const normalizedAttr = normalizePaperTheme(document.documentElement.dataset.theme)
    if (normalizedAttr) return normalizedAttr
  }
  const normalizedStored = normalizePaperTheme(readStoredString(THEME_STORAGE_KEY))
  if (normalizedStored) return normalizedStored
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

export function initialReadingDensity(): ReaderDensity {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.readingDensity
    if (attr === 'compact' || attr === 'standard' || attr === 'relaxed') return attr
  }
  const stored = readStoredString(DENSITY_STORAGE_KEY)
  if (stored === 'compact' || stored === 'standard' || stored === 'relaxed') return stored
  return 'standard'
}

export function initialSoftGlare(theme: ReaderPaperTheme): boolean {
  const stored = readStoredString(GLARE_STORAGE_KEY)
  if (stored === 'true') return true
  if (stored === 'false') return false
  return theme !== 'light'
}

export function initialSpotlight(): boolean {
  return readStoredString(SPOTLIGHT_STORAGE_KEY) === 'true'
}

export interface ReaderOpticsState {
  paperTheme: ReaderPaperTheme
  readingDensity: ReaderDensity
  pdfSoftGlare: boolean
  focusSpotlight: boolean
  selectPaperTheme: (next: ReaderPaperTheme) => void
  selectReadingDensity: (next: ReaderDensity) => void
  toggleSoftGlare: () => boolean
  toggleFocusSpotlight: () => boolean
}

export interface UseReaderOpticsOptions {
  /** Whether this instance owns projecting data-pdf-soft-glare & data-reading-density to <html>. */
  projectToRoot?: boolean
}

/**
 * Reader optical comfort & anti-fatigue controls owned by the reader shell
 * (ReaderPage / UploadedPdfReader) so soft-glare survives collapsing or unmounting
 * the translation pane.
 */
export function useReaderOptics(options?: UseReaderOpticsOptions): ReaderOpticsState {
  const projectToRoot = options?.projectToRoot ?? true

  const [paperTheme, setPaperTheme] = useState<ReaderPaperTheme>(initialPaperTheme)
  const [readingDensity, setReadingDensity] = useState<ReaderDensity>(initialReadingDensity)
  const [pdfSoftGlare, setPdfSoftGlare] = useState<boolean>(() =>
    initialSoftGlare(initialPaperTheme()),
  )
  const [focusSpotlight, setFocusSpotlight] = useState<boolean>(initialSpotlight)

  const paperThemeRef = useRef(paperTheme)
  paperThemeRef.current = paperTheme
  const readingDensityRef = useRef(readingDensity)
  readingDensityRef.current = readingDensity
  const pdfSoftGlareRef = useRef(pdfSoftGlare)
  pdfSoftGlareRef.current = pdfSoftGlare
  const focusSpotlightRef = useRef(focusSpotlight)
  focusSpotlightRef.current = focusSpotlight

  // Keep local optical theme/density synchronized with global Masthead changes.
  useEffect(() => {
    if (!projectToRoot || typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return
    }
    const root = document.documentElement
    const observer = new MutationObserver(() => {
      const nextTheme = normalizePaperTheme(root.dataset.theme)
      if (nextTheme && nextTheme !== paperThemeRef.current) {
        paperThemeRef.current = nextTheme
        setPaperTheme(nextTheme)
        if (readStoredString(GLARE_STORAGE_KEY) === null) {
          const nextGlare = nextTheme !== 'light'
          pdfSoftGlareRef.current = nextGlare
          setPdfSoftGlare(nextGlare)
        }
      }
      const nextDensity = root.dataset.readingDensity
      if (
        (nextDensity === 'compact' || nextDensity === 'standard' || nextDensity === 'relaxed') &&
        nextDensity !== readingDensityRef.current
      ) {
        readingDensityRef.current = nextDensity
        setReadingDensity(nextDensity)
      }
    })
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-reading-density'],
    })
    return () => observer.disconnect()
  }, [projectToRoot])

  // Project PDF soft-glare & reading density onto root while Reader shell is mounted.
  useEffect(() => {
    if (!projectToRoot || typeof document === 'undefined') return
    const root = document.documentElement
    root.dataset.readingDensity = readingDensity
    if (pdfSoftGlare) {
      root.dataset.pdfSoftGlare = 'true'
    } else {
      delete root.dataset.pdfSoftGlare
    }
    return () => {
      delete root.dataset.pdfSoftGlare
    }
  }, [projectToRoot, pdfSoftGlare, readingDensity])

  const selectPaperTheme = useCallback((next: ReaderPaperTheme) => {
    paperThemeRef.current = next
    setPaperTheme(next)
    writeStoredString(THEME_STORAGE_KEY, next)
    if (typeof document !== 'undefined' && document.documentElement.dataset.vtPending !== '1') {
      document.documentElement.dataset.theme = next
    }
    if (readStoredString(GLARE_STORAGE_KEY) === null) {
      const nextGlare = next !== 'light'
      pdfSoftGlareRef.current = nextGlare
      setPdfSoftGlare(nextGlare)
    }
  }, [])

  const selectReadingDensity = useCallback((next: ReaderDensity) => {
    readingDensityRef.current = next
    setReadingDensity(next)
    writeStoredString(DENSITY_STORAGE_KEY, next)
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.readingDensity = next
    }
  }, [])

  const toggleSoftGlare = useCallback(() => {
    const next = !pdfSoftGlareRef.current
    pdfSoftGlareRef.current = next
    setPdfSoftGlare(next)
    writeStoredString(GLARE_STORAGE_KEY, String(next))
    return next
  }, [])

  const toggleFocusSpotlight = useCallback(() => {
    const next = !focusSpotlightRef.current
    focusSpotlightRef.current = next
    setFocusSpotlight(next)
    writeStoredString(SPOTLIGHT_STORAGE_KEY, String(next))
    return next
  }, [])

  return {
    paperTheme,
    readingDensity,
    pdfSoftGlare,
    focusSpotlight,
    selectPaperTheme,
    selectReadingDensity,
    toggleSoftGlare,
    toggleFocusSpotlight,
  }
}
