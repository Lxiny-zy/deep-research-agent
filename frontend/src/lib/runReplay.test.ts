import { describe, expect, it } from 'vitest'
import type { ResearchEvent } from '../types'
import { buildReplay, clock, linesBefore, readAt } from './runReplay'

const event = (
  stage: string,
  type: ResearchEvent['type'],
  elapsed: number,
  tokens: number,
  message = '',
  data: Record<string, unknown> | null = null,
): ResearchEvent => ({ stage, type, elapsed, tokens, message, data })

const events = [
  event('PLANNER', 'start', 0, 0, '拆解研究问题'),
  event('RESEARCHER', 'start', 10, 100, '检索：子问题一'),
  event('LLM', 'info', 20, 300, '模型调用'),
  event('RESEARCHER', 'finding', 40, 900, '子问题一核验完成', {
    verified_count: 4,
    candidate_count: 7,
  }),
  event('RESEARCHER', 'error', 50, 950, '来源快照持久化失败'),
  event('SYNTHESIZER', 'start', 60, 1200, '撰写报告'),
  event('ORCHESTRATOR', 'done', 100, 2000, '完成'),
]

describe('runReplay', () => {
  it('needs at least two timed events', () => {
    expect(buildReplay([])).toBeNull()
    expect(buildReplay(events.slice(0, 1))).toBeNull()
  })

  it('splits the run into observed phases and retains meaningful records', () => {
    const replay = buildReplay(events)!
    expect(replay.duration).toBe(100)
    expect(replay.phases).toEqual([
      { phase: 'plan', from: 0, to: 10 },
      { phase: 'evidence', from: 10, to: 60 },
      { phase: 'draft', from: 60, to: 100 },
    ])
    expect(
      replay.lines.filter((line) => line.kind !== 'step').map((line) => [line.at, line.kind]),
    ).toEqual([
      [40, 'finding'],
      [50, 'error'],
    ])
    expect(replay.lines.some((line) => line.message === '模型调用')).toBe(false)
  })

  it('reads only what had happened by the cursor time', () => {
    const replay = buildReplay(events)!
    expect(readAt(replay, 30)).toMatchObject({ tokens: 300, phase: 'evidence' })
    expect(readAt(replay, 45)).toMatchObject({ tokens: 900 })
    expect(readAt(replay, 100)).toMatchObject({ tokens: 2000, phase: 'draft' })
    expect(linesBefore(replay, 45, 2).map((line) => line.message)).toEqual([
      '检索：子问题一',
      '子问题一核验完成',
    ])
  })

  it('preserves returns to evidence instead of assuming a fixed forward-only phase order', () => {
    const replay = buildReplay([
      event('ORCHESTRATOR', 'start', 0, 0),
      event('SYNTHESIZER', 'start', 10, 100),
      event('RESEARCHER', 'start', 20, 200),
      event('SYNTHESIZER', 'start', 30, 300),
      event('DELIVERY', 'info', 40, 400),
    ])!
    expect(replay.partial).toBe(false)
    expect(replay.phases.map((phase) => phase.phase)).toEqual([
      'plan',
      'draft',
      'evidence',
      'draft',
      'deliver',
    ])
    expect(readAt(replay, 20).phase).toBe('evidence')
    expect(readAt(replay, 40).phase).toBe('deliver')
  })

  it('keeps missing usage unknown and accepts a final value below an earlier estimate', () => {
    const replay = buildReplay([
      { ...event('LLM', 'info', 50, 0), tokens: undefined },
      { ...event('LLM', 'info', 60, 1200), tokens_estimated: true },
      event('ORCHESTRATOR', 'done', 70, 1000),
    ])!
    expect(replay.from).toBe(50)
    expect(replay.partial).toBe(true)
    expect(readAt(replay, 50)).toMatchObject({ tokens: null, phase: 'unknown' })
    expect(readAt(replay, 60)).toMatchObject({ tokens: 1200, estimated: true })
    expect(readAt(replay, 70)).toMatchObject({ tokens: 1000, estimated: false })
  })

  it('deduplicates replayed sequence IDs and translates step records', () => {
    const first = {
      ...event('ORCHESTRATOR', 'info', 10, 10, 'step.started', {
        event_name: 'step.started',
        agent: 'peer_reviewer',
        label: 'peer_reviewer',
      }),
      seq: 1,
    }
    const replay = buildReplay([first, first, event('ORCHESTRATOR', 'done', 20, 20, '完成')])!
    expect(replay.series).toHaveLength(2)
    expect(replay.phases[0].phase).toBe('draft')
    expect(replay.lines[0].message).not.toContain('step.started')
    expect(replay.lines[0].message).not.toContain('peer_reviewer')
  })

  it('formats the clock', () => {
    expect(clock(725)).toBe('12:05')
    expect(clock(3725)).toBe('1:02:05')
  })

  it('does not turn recovery admission into an extra planning phase', () => {
    const replay = buildReplay([
      event('ORCHESTRATOR', 'start', 0, 0),
      event('RESEARCHER', 'start', 5, 10),
      event('INTENT', 'start', 50, 100),
      event('INTENT', 'info', 51, 110),
      event('SYNTHESIZER', 'start', 52, 120),
      event('ORCHESTRATOR', 'done', 90, 1000, '完成（附 5 项待核）'),
    ])!
    expect(replay.phases.map((p) => p.phase)).toEqual(['plan', 'evidence', 'draft'])
    expect(replay.lines.at(-1)?.message).not.toContain('5 项')
  })

  it('does not turn an empty attachment preparation step into a separate evidence phase', () => {
    const replay = buildReplay([
      event('ORCHESTRATOR', 'start', 0, 0),
      event('ORCHESTRATOR', 'info', 3.02, 0, 'step.started', { event_name: 'step.started', agent: 'attachment_reader' }),
      event('PLANNER', 'start', 3.09, 0, '拆解研究问题'),
      event('RESEARCHER', 'start', 15.7, 100, '检索'),
      event('ORCHESTRATOR', 'done', 90, 1000, '完成'),
    ])!
    expect(replay.phases).toEqual([
      { phase: 'plan', from: 0, to: 15.7 }, { phase: 'evidence', from: 15.7, to: 90 },
    ])
  })
})
