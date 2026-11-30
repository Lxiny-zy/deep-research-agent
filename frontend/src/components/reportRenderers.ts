import type { ComponentProps } from 'react'
import { lazyWithPreload } from '../lib/lazyWithPreload'
import type PrintableReportComponent from './PrintableReport'
import type ReportViewComponent from './ReportView'

/**
 * 任务页的报告渲染器（Markdown + KaTeX，约 130 KB gzip）不进任务页首屏分包：
 * 页面外壳、进展与流式正文先出现，渲染器在后台预取，到达后接管排版。
 */
export type ReportViewProps = ComponentProps<typeof ReportViewComponent>
export type PrintableReportProps = ComponentProps<typeof PrintableReportComponent>

export const PreloadableReportView = lazyWithPreload<ReportViewProps>(() => import('./ReportView'))
export const PreloadablePrintableReport = lazyWithPreload<PrintableReportProps>(
  () => import('./PrintableReport'),
)

export function preloadReportRenderers() {
  return Promise.all([PreloadableReportView.preload(), PreloadablePrintableReport.preload()])
}
