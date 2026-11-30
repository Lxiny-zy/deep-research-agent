import type { ComponentProps } from 'react'
import { lazyWithPreload } from '../lib/lazyWithPreload'
import type QaAnswerBodyComponent from './QaAnswerBody'

/**
 * 问答正文的 Markdown / KaTeX 渲染器（约 130 KB gzip）按需加载：
 * 问答页外壳与输入框先出现，渲染器在后台到达后再接管排版。
 */
export type QaAnswerBodyProps = ComponentProps<typeof QaAnswerBodyComponent>

export const PreloadableQaAnswerBody = lazyWithPreload<QaAnswerBodyProps>(
  () => import('./QaAnswerBody'),
)

export function preloadQaAnswerBody() {
  return PreloadableQaAnswerBody.preload()
}
