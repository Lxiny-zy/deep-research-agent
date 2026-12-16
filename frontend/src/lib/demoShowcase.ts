import type {
  Finding,
  ReportBibliography,
  ReportDocument,
  ResearchEvent,
  RunStatus,
  WorkflowRun,
} from '../types'

export type DemoCategory = 'lit_review' | 'peer_review' | 'paper_read' | 'mindmap' | 'slides'

export interface DemoDeliverable {
  format: 'PDF' | 'DOCX' | 'PPTX' | 'MD' | 'PNG'
  label: string
  url: string
  bytes: number
  filename: string
}

export interface DemoMindmapImage {
  label: string
  url: string
  bytes: number
}

export interface DemoStats {
  total: number
  verified: number
  semanticSupported: number
  corroborated: number
  conflicted: number
  singleSource: number
  uniqueSources: number
}

export interface DemoCatalogItem {
  slug: string
  title: string
  shortTitle: string
  category: DemoCategory
  categoryLabel: string
  tagline: string
  tags: string[]
  paperUrl?: string | null
  status: RunStatus
  statusNote: string
  query: string
  createdDate: string
  elapsedSec: number
  totalTokens: number
  citationCount: number
  markdownChars: number
  stats: DemoStats
  hasBibliography: boolean
  hasStructuredDocument: boolean
  hasReviewItems: boolean
  mindmapCount: number
  blockKinds?: string[]
  deliverables: DemoDeliverable[]
  stepLabels: string[]
}

export interface DemoHighlight {
  tier: 'corroborated' | 'single' | 'conflict'
  tierLabel: string
  demoSlug: string
  finding: Finding
}

export interface DemoCatalog {
  version: string
  notice: string
  items: DemoCatalogItem[]
  highlights: DemoHighlight[]
}

export interface DemoReviewItem {
  severity: string
  category: string
  summary: string
  detail: string
  suggestion: string
}

export interface DemoRunPayload {
  meta: DemoCatalogItem
  interpretation: string
  subQuestions: string[]
  markdown: string
  citations: string[]
  findings: Finding[]
  bibliography: ReportBibliography | null
  document?: ReportDocument | null
  execution: WorkflowRun
  events: ResearchEvent[]
  mindmapImages: DemoMindmapImage[]
  reviewItems: DemoReviewItem[]
}

let catalogPromise: Promise<DemoCatalog> | null = null
const runCache = new Map<string, Promise<DemoRunPayload>>()

export function fetchDemoCatalog(signal?: AbortSignal): Promise<DemoCatalog> {
  if (!catalogPromise) {
    catalogPromise = fetch('/demo/catalog.json', { signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json() as Promise<DemoCatalog>
      })
      .catch((err) => {
        catalogPromise = null
        throw err
      })
  }
  return catalogPromise
}

export function fetchDemoRun(slug: string, signal?: AbortSignal): Promise<DemoRunPayload> {
  const safe = slug.replace(/[^a-z0-9-]/gi, '')
  const existing = runCache.get(safe)
  if (existing) return existing
  const promise = fetch(`/demo/${safe}.json`, { signal })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const payload = (await res.json()) as DemoRunPayload
      return {
        ...payload,
        bibliography: payload.document?.bibliography ?? payload.bibliography ?? null,
      }
    })
    .catch((err) => {
      runCache.delete(safe)
      throw err
    })
  runCache.set(safe, promise)
  return promise
}

export function resetDemoShowcaseCache() {
  catalogPromise = null
  runCache.clear()
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function downloadMarkdownBlob(filename: string, markdown: string) {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename.endsWith('.md') ? filename : `${filename}.md`
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
