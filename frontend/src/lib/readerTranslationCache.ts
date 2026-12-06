import type { ReaderPageTranslation } from '../types'

export const MAX_TRANSLATION_CACHE_ENTRIES = 80

const store = new Map<string, ReaderPageTranslation>()
const autoFollowStore = new Map<string, boolean>()
const listeners = new Set<() => void>()
let version = 0

function notify(): void {
  version += 1
  for (const fn of Array.from(listeners)) {
    fn()
  }
}

export function translationKey(
  runId: string | null,
  documentId: string,
  sha: string,
  page: number,
): string {
  return JSON.stringify([runId ?? null, documentId, sha, page])
}

export function documentIdentityKey(runId: string | null, documentId: string): string {
  return JSON.stringify([runId ?? null, documentId])
}

export function hasTranslation(key: string): boolean {
  return store.has(key)
}

export function peekTranslation(key: string): ReaderPageTranslation | null {
  return store.get(key) ?? null
}

export function getTranslation(key: string): ReaderPageTranslation | null {
  const value = store.get(key)
  if (value !== undefined) {
    store.delete(key)
    store.set(key, value)
    return value
  }
  return null
}

export function putTranslation(key: string, value: ReaderPageTranslation): void {
  store.delete(key)
  store.set(key, value)
  while (store.size > MAX_TRANSLATION_CACHE_ENTRIES) {
    const oldest = store.keys().next().value
    if (oldest !== undefined) store.delete(oldest)
    else break
  }
  notify()
}

export function countFor(predicate: (key: string) => boolean): number {
  let count = 0
  for (const key of store.keys()) {
    if (predicate(key)) count += 1
  }
  return count
}

export function countDocumentTranslations(
  runId: string | null,
  documentId: string,
  sha?: string | null,
): number {
  const prefix =
    sha != null
      ? `${JSON.stringify([runId ?? null, documentId, sha]).slice(0, -1)},`
      : `${JSON.stringify([runId ?? null, documentId]).slice(0, -1)},`
  return countFor((key) => key.startsWith(prefix))
}

export function getAutoFollow(runId: string | null, documentId: string): boolean {
  return autoFollowStore.get(documentIdentityKey(runId, documentId)) ?? false
}

export function setAutoFollowForDocument(
  runId: string | null,
  documentId: string,
  enabled: boolean,
): void {
  const docKey = documentIdentityKey(runId, documentId)
  const prev = autoFollowStore.get(docKey) ?? false
  if (prev === enabled) return
  if (enabled) {
    autoFollowStore.set(docKey, true)
  } else {
    autoFollowStore.delete(docKey)
  }
  notify()
}

export function getCacheSnapshotVersion(): number {
  return version
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function clearAll(): void {
  const hadData = store.size > 0 || autoFollowStore.size > 0
  store.clear()
  autoFollowStore.clear()
  if (hadData || listeners.size > 0) {
    notify()
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('dr:credentials-cleared', clearAll)
}
