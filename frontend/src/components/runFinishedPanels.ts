import { lazyWithPreload } from '../lib/lazyWithPreload'

/**
 * 阅读导览、人工验收与交付物只在任务结束后出现：不随任务页首屏加载，
 * 进行中的任务先看到进展与报告；任务页挂载后在后台预取，结束时直接展开。
 */
export const ReadingMapPanel = lazyWithPreload(() => import('./ReadingMapPanel'))
export const AcceptancePanel = lazyWithPreload(() => import('./AcceptancePanel'))
export const DeliverablesPanel = lazyWithPreload(() => import('./DeliverablesPanel'))

export function preloadRunFinishedPanels() {
  return Promise.all([
    ReadingMapPanel.preload(),
    AcceptancePanel.preload(),
    DeliverablesPanel.preload(),
  ])
}
