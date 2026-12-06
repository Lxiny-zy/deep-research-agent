import { memo } from 'react'
import type { WorkflowAction, WorkflowPhaseStatus, WorkflowState } from '../types'
import { AppIcon } from './AppIcon'

const STATUS: Record<WorkflowPhaseStatus, string> = {
  pending: '待开始', active: '进行中', done: '已完成', needs_review: '待处理',
  blocked: '已阻断', skipped: '跳过',
}
const ACTION: Record<WorkflowAction, string> = {
  retrieve: '补充检索', read: '补读原文', rewrite: '修订正文', render: '重试格式',
  security: '处理安全问题', review: '继续核验', none: '无需操作',
}

/** 只呈现阶段进度；要做什么操作统一在任务页顶部的「下一步」里。 */
function WorkflowStatePanel({ state }: { state?: WorkflowState | null }) {
  if (!state) return null
  return (
    <section className="panel workflow-state-panel" aria-labelledby="workflow-state-title">
      <div className="workflow-state-head">
        <div>
          <span className="panel-kicker">研究流程</span>
          <h2 id="workflow-state-title">{state.current_label}</h2>
        </div>
        {state.next_action !== 'none' && (
          <span className="workflow-next-action">{ACTION[state.next_action]}</span>
        )}
      </div>
      <div className="workflow-phase-track" role="list" aria-label="研究阶段">
        {state.phases.map((phase) => (
          <div
            key={phase.id}
            className={`workflow-phase ${phase.status}`}
            role="listitem"
            title={phase.detail || undefined}
          >
            <span className="workflow-phase-dot" aria-hidden="true">
              {phase.status === 'done' ? <AppIcon name="check" size={12} /> : phase.status === 'blocked' ? <AppIcon name="shield" size={12} /> : null}
            </span>
            <div>
              <strong>{phase.label}</strong>
              <small>{STATUS[phase.status]}</small>
            </div>
            {phase.issues.length > 0 && <em>{phase.issues.length}</em>}
          </div>
        ))}
      </div>
    </section>
  )
}

export default memo(WorkflowStatePanel)
