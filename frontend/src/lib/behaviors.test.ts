import { expect, describe, it } from 'vitest'
import { BEHAVIOR_LABELS, BEHAVIOR_HINTS, BUILTIN_BEHAVIORS } from '../lib/behaviors'

// Mock types if needed, or simply verify the object structures as they are now.

describe('Frontend Track 3: Behavior Upgrades', () => {
  it('adds data_analyst to BEHAVIOR_LABELS', () => {
    expect(BEHAVIOR_LABELS).toHaveProperty('data_analyst')
    expect(BEHAVIOR_LABELS.data_analyst).toBe('数据分析写作')
  })

  it('adds data_analyst to BEHAVIOR_HINTS', () => {
    expect(BEHAVIOR_HINTS).toHaveProperty('data_analyst')
    expect(BEHAVIOR_HINTS.data_analyst).toBe('保留确定性统计计算与图表生成，配置统计解读要求')
  })

  it('adds data_analyst to BUILTIN_BEHAVIORS', () => {
    expect(BUILTIN_BEHAVIORS).toHaveProperty('data_analyst')
    expect(BUILTIN_BEHAVIORS.data_analyst).toBe('data_analyst')
  })
})
