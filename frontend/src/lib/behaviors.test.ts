import { describe, expect, it } from 'vitest'
import {
  BEHAVIOR_HINTS,
  BEHAVIOR_LABELS,
  behaviorHint,
  behaviorLabel,
  BUILTIN_BEHAVIORS,
} from '../lib/behaviors'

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

  it('distinguishes reader_translation label and hint from paper_reader', () => {
    expect(behaviorLabel('reader_translation')).toBe('文献对勘翻译')
    expect(behaviorLabel('paper_reader', 'reader_translation')).toBe('文献对勘翻译')
    expect(behaviorLabel('paper_reader', 'paper_reader')).toBe('论文精读')
    expect(behaviorHint('reader_translation')).toContain('双语精读翻译')
    expect(behaviorHint('paper_reader', 'reader_translation')).toContain('双语精读翻译')
  })
})
