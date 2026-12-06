import type { AppIconName } from '../components/AppIcon'
import type { GateStatus } from '../types'

export const DELIVERABLE_STATUS_META: Record<GateStatus, { label: string; icon: AppIconName }> = {
  pass: { label: '通过', icon: 'check-circle' },
  warn: { label: '需关注', icon: 'alert' },
  fail: { label: '未通过', icon: 'circle-x' },
}
