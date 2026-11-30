/**
 * KaTeX（约 77 KB gzip）的按需加载器。
 * 行内公式在 KaTeX 到达前先显示源码，到达后所有订阅者一起重排，不阻塞页面首屏。
 */
type Katex = typeof import('katex').default

let runtime: Katex | null = null
let pending: Promise<Katex> | null = null
const listeners = new Set<() => void>()

export function loadedKatex(): Katex | null {
  return runtime
}

export function preloadKatex(): Promise<Katex> {
  pending ??= import('./katexRuntime').then(
    (module) => {
      runtime = module.default
      for (const listener of listeners) listener()
      return runtime
    },
    (error: unknown) => {
      pending = null
      throw error
    },
  )
  return pending
}

export function subscribeKatex(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
