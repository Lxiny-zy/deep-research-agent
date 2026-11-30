import type { TaskTemplate } from '../types'

/**
 * 模板能否在首页直接新建。入口层级由服务端给出（见 TemplateEntry），前端不按模板名写死；
 * 旧后端没有 entry 字段，一律按 primary 处理。
 */
export function isPrimaryTemplate(
  template: Pick<TaskTemplate, 'entry'> | null | undefined,
): boolean {
  return (template?.entry ?? 'primary') === 'primary'
}
