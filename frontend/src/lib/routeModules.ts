import type { ComponentType } from 'react'

/**
 * 页面分包的唯一入口：路由懒加载与预取共用同一组 import()，
 * 悬停 / 聚焦导航时提前下载目标页面，点击后无需再等分包。
 */
type PageModule = { default: ComponentType }

export const pageModules = {
  home: () => import('../pages/NewResearchPage'),
  demo: () => import('../pages/DemoGalleryPage'),
  demoReader: () => import('../pages/DemoReaderPage'),
  demoDetail: () => import('../pages/DemoDetailPage'),
  run: () => import('../pages/RunPage'),
  reader: () => import('../pages/ReaderPage'),
  history: () => import('../pages/HistoryPage'),
  qa: () => import('../pages/QaPage'),
  library: () => import('../pages/LibraryPage'),
  agents: () => import('../pages/AgentSquarePage'),
  settings: () => import('../pages/SettingsPage'),
} satisfies Record<string, () => Promise<PageModule>>

export type PageModuleKey = keyof typeof pageModules

/** 供 createBrowserRouter 的 lazy 字段使用。 */
export function lazyPage(key: PageModuleKey) {
  return async () => ({ Component: (await pageModules[key]()).default })
}

export function pageModuleForPath(pathname: string): PageModuleKey | null {
  const path = pathname.split(/[?#]/, 1)[0]
  if (path === '/' || path === '') return 'home'
  if (/^\/demo\/?$/.test(path)) return 'demo'
  if (/^\/demo\/[^/]+\/read\/?$/.test(path)) return 'demoReader'
  if (/^\/demo\/[^/]+\/?$/.test(path)) return 'demoDetail'
  if (/^\/runs\/[^/]+\/read\/?$/.test(path)) return 'reader'
  if (/^\/runs\/[^/]+\/?$/.test(path)) return 'run'
  if (/^\/history(?:\/|$)/.test(path)) return 'history'
  if (/^\/qa(?:\/|$)/.test(path)) return 'qa'
  if (/^\/library(?:\/|$)/.test(path)) return 'library'
  if (/^\/agents(?:\/|$)/.test(path)) return 'agents'
  if (/^\/settings(?:\/|$)/.test(path)) return 'settings'
  return null
}

const requested = new Set<PageModuleKey>()

/** 预取页面分包；重复调用无副作用，失败后允许下次重试。 */
export function prefetchPage(key: PageModuleKey | null) {
  // 单元测试里不顺带加载整页模块（会绕过各测试自己的 mock）
  if (!key || requested.has(key) || import.meta.env.MODE === 'test') return
  requested.add(key)
  pageModules[key]().catch(() => requested.delete(key))
}

export function prefetchPath(pathname: string) {
  prefetchPage(pageModuleForPath(pathname))
}

type NetworkInformationLike = { saveData?: boolean; effectiveType?: string }

function constrainedNetwork() {
  if (typeof navigator === 'undefined') return true
  const connection = (navigator as Navigator & { connection?: NetworkInformationLike }).connection
  return Boolean(connection?.saveData || /(?:^|-)2g$/.test(connection?.effectiveType ?? ''))
}

/**
 * 空闲时依次预取常用页面：每个空闲时段只取一个，不与首屏争带宽；
 * 省流量模式或 2G 网络下不预取。返回取消函数。
 */
export function prefetchPagesWhenIdle(keys: PageModuleKey[]): () => void {
  if (typeof window === 'undefined' || keys.length === 0 || constrainedNetwork()) return () => {}
  const queue = keys.filter((key) => !requested.has(key))
  let cancelled = false
  let handle: number | undefined
  // Safari 没有 requestIdleCallback，退回定时器
  const host = window as unknown as {
    requestIdleCallback?: Window['requestIdleCallback']
    cancelIdleCallback?: Window['cancelIdleCallback']
  }
  const idle = host.requestIdleCallback?.bind(window)
  const cancelIdle = host.cancelIdleCallback?.bind(window)

  const schedule = () => {
    if (cancelled || queue.length === 0) return
    handle = idle ? idle(run, { timeout: 4000 }) : window.setTimeout(run, 1500)
  }
  const run = () => {
    if (cancelled) return
    const key = queue.shift()
    if (key) prefetchPage(key)
    schedule()
  }
  // 首屏渲染与数据请求先行，稍后再进入空闲预取
  const start = window.setTimeout(schedule, 1200)
  return () => {
    cancelled = true
    window.clearTimeout(start)
    if (handle === undefined) return
    if (idle && cancelIdle) cancelIdle(handle)
    else window.clearTimeout(handle)
  }
}
