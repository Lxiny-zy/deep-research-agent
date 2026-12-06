import { act, renderHook } from '@testing-library/react'
import { ApiError, streamRun } from '../api/client'
import type { ResearchEvent } from '../types'
import {
  isTerminal,
  reduceStream,
  useResearchStream,
  type ResearchStreamState,
} from './useResearchStream'

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, streamRun: vi.fn() }
})

const streamRunMock = vi.mocked(streamRun)

const base: ResearchStreamState = {
  events: [],
  reportMarkdown: '',
  status: 'streaming',
  stats: null,
  dag: null,
  elapsed: 0,
  tokens: 0,
  tokensEstimated: false,
  findings: 0,
}

function ev(partial: Partial<ResearchEvent>): ResearchEvent {
  return { stage: 'ORCHESTRATOR', type: 'info', message: '', elapsed: 0, data: null, ...partial }
}

describe('reduceStream', () => {
  it('replaces a provisional draft without marking the run complete or appending the old draft', () => {
    let state = reduceStream(base, ev({ type: 'token', data: { delta: 'old draft' } }))
    state = reduceStream(state, ev({ type: 'token', data: { delta: 'revised', replace: true } }))
    state = reduceStream(state, ev({ type: 'token', data: { delta: ' tail' } }))
    expect(state.reportMarkdown).toBe('revised tail')
    expect(state.status).toBe('streaming')
  })
  it('merges reasoning by call across interleaved activity without changing totals or earlier state', () => {
    const first = ev({
      stage: 'LLM',
      type: 'info',
      elapsed: 1,
      tokens: 10,
      data: { call_id: 'one', model: 'test', reasoning_delta: '先分析' },
    })
    let s = reduceStream(base, first)
    s = reduceStream(s, ev({ stage: 'RESEARCHER', type: 'finding', data: { count: 2 } }))
    s = reduceStream(
      s,
      ev({ ...first, data: { ...first.data, call_id: 'two', reasoning_delta: '并行调用' } }),
    )
    s = reduceStream(
      s,
      ev({ ...first, elapsed: 3, tokens: 30, data: { ...first.data, reasoning_delta: '再验证' } }),
    )
    expect(s.events).toHaveLength(3)
    expect(s.events[0].data?.reasoning_delta).toBe('先分析再验证')
    expect(s.events[2].data?.reasoning_delta).toBe('并行调用')
    expect(first.data?.reasoning_delta).toBe('先分析')
    expect(s.elapsed).toBe(3)
    expect(s.tokens).toBe(30)
    expect(s.findings).toBe(2)
  })

  it('does not let long reasoning streams evict stage events from the retained history', () => {
    const start = ev({ stage: 'RESEARCHER', type: 'start', message: '开始检索' })
    let s = reduceStream(base, start)
    for (let i = 0; i < 5100; i += 1) {
      s = reduceStream(
        s,
        ev({
          stage: 'LLM',
          data: { call_id: 'one', model: 'test', reasoning_delta: '字' },
        }),
      )
    }
    expect(s.events).toHaveLength(2)
    expect(s.events[0]).toBe(start)
    expect(s.events[1].data?.reasoning_delta).toBe('字'.repeat(5100))
  })

  it('累加 token.delta 到报告，且 token 不进时间线', () => {
    let s = base
    s = reduceStream(s, ev({ stage: 'SYNTHESIZER', type: 'token', data: { delta: 'Hello ' } }))
    s = reduceStream(s, ev({ stage: 'SYNTHESIZER', type: 'token', data: { delta: 'world' } }))
    expect(s.reportMarkdown).toBe('Hello world')
    expect(s.events).toHaveLength(0)
  })

  it('report 事件用完整 markdown 覆盖流式残留', () => {
    const s = reduceStream(
      { ...base, reportMarkdown: '流式残留' },
      ev({ type: 'report', data: { query: 'q', markdown: '# 最终报告', citations: [] } }),
    )
    expect(s.reportMarkdown).toBe('# 最终报告')
  })

  it('done 事件收尾并记录统计', () => {
    const s = reduceStream(
      base,
      ev({ type: 'done', data: { elapsed: 1.2, total_tokens: 99, sources: 3 } }),
    )
    expect(s.status).toBe('done')
    expect(s.stats).toEqual({ elapsed: 1.2, total_tokens: 99, sources: 3 })
  })

  it('retains review diagnostics and stops at needs_review without reporting done', () => {
    const review = ev({
      type: 'needs_review',
      message: '必需交付尚未通过验收',
      data: {
        status: 'needs_review',
        elapsed: 12,
        total_tokens: 90,
        sources: 2,
        completion: { status: 'needs_review', issues: ['PDF 生成失败'] },
      },
    })
    expect(isTerminal(review)).toBe(true)
    expect(isTerminal({ ...review, stage: 'DELIVERY' })).toBe(false)
    const state = reduceStream({ ...base, reportMarkdown: '保留待复核正文' }, review)
    expect(state.status).toBe('needs_review')
    expect(state.stats?.total_tokens).toBe(90)
    expect(state.events).toEqual([review])
    expect(state.reportMarkdown).toBe('保留待复核正文')
    expect(reduceStream(state, ev({ type: 'done' }))).toBe(state)
  })

  it('keeps delivery progress live until an orchestrator terminal event arrives', () => {
    const state = reduceStream(base, ev({ stage: 'DELIVERY', message: '正在生成 PDF' }))
    expect(state.status).toBe('streaming')
    expect(state.events[0].message).toBe('正在生成 PDF')
  })

  it('ignores trailing events after a terminal event', () => {
    const done = reduceStream(
      base,
      ev({ type: 'done', data: { elapsed: 1.2, total_tokens: 99, sources: 3 } }),
    )
    const stale = reduceStream(
      done,
      ev({ stage: 'SYNTHESIZER', type: 'token', data: { delta: 'stale' } }),
    )
    expect(stale).toBe(done)
    expect(stale.reportMarkdown).toBe('')
  })

  it('ORCHESTRATOR error 事件标记终态错误', () => {
    const s = reduceStream(base, ev({ stage: 'ORCHESTRATOR', type: 'error', message: '失败' }))
    expect(s.status).toBe('error')
    expect(s.events).toHaveLength(1)
  })

  it('RESEARCHER error 是非致命单点失败：进时间线但不终止流', () => {
    const s = reduceStream(base, ev({ stage: 'RESEARCHER', type: 'error', message: '检索失败' }))
    expect(s.status).toBe('streaming')
    expect(s.events).toHaveLength(1)
  })

  it('非 ORCHESTRATOR 的 done 不置终态', () => {
    const s = reduceStream(base, ev({ stage: 'SYNTHESIZER', type: 'done' }))
    expect(s.status).toBe('streaming')
  })

  it('从 ORCHESTRATOR info 提取 dag', () => {
    const s = reduceStream(
      base,
      ev({ type: 'info', data: { dag: { layers: [[0], [1]], deps: { '1': [0] } } } }),
    )
    expect(s.dag).toEqual({ layers: [[0], [1]], deps: { '1': [0] } })
  })

  it('start / finding 等普通事件进入时间线', () => {
    let s = reduceStream(base, ev({ stage: 'PLANNER', type: 'start', message: '开始拆解' }))
    s = reduceStream(s, ev({ stage: 'RESEARCHER', type: 'finding', data: { count: 3 } }))
    expect(s.events).toHaveLength(2)
  })

  it('直播统计：耗时取最大值、token 取携带值、发现数累加', () => {
    let s = reduceStream(
      base,
      ev({ stage: 'PLANNER', type: 'start', elapsed: 0.5, tokens: 10, tokens_estimated: true }),
    )
    expect(s.elapsed).toBe(0.5)
    expect(s.tokens).toBe(10)
    expect(s.tokensEstimated).toBe(true)
    s = reduceStream(
      s,
      ev({ stage: 'RESEARCHER', type: 'finding', elapsed: 1.2, tokens: 30, data: { count: 4 } }),
    )
    expect(s.elapsed).toBe(1.2)
    expect(s.tokens).toBe(30)
    expect(s.findings).toBe(4)
    // 乱序到达的旧 elapsed 不应回退；缺省 tokens 沿用旧值；优先读取 verified_count 避免虚高
    s = reduceStream(
      s,
      ev({
        stage: 'RESEARCHER',
        type: 'finding',
        elapsed: 0.8,
        data: { count: 9, verified_count: 1 },
      }),
    )
    expect(s.elapsed).toBe(1.2)
    expect(s.tokens).toBe(30)
    expect(s.findings).toBe(5)
  })
})

describe('useResearchStream batching & historical CoT pruning', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    streamRunMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('batches rapid non-terminal SSE events every 60ms and flushes immediately on terminal event', () => {
    let push!: (data: string, id?: string) => void
    streamRunMock.mockImplementationOnce((_runId, onMessage, signal) => {
      push = onMessage
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        })
      })
    })

    const { result } = renderHook(() => useResearchStream('run-live'))
    expect(result.current.status).toBe('streaming')

    act(() => {
      push(JSON.stringify(ev({ stage: 'PLANNER', type: 'start', message: '开始拆解' })))
      push(JSON.stringify(ev({ stage: 'RESEARCHER', type: 'finding', data: { count: 2 } })))
      push(JSON.stringify(ev({ stage: 'SYNTHESIZER', type: 'token', data: { delta: '草稿' } })))
    })
    // 尚未到达 60ms 窗口，批量缓冲未触发同步 setState 风暴
    expect(result.current.events).toHaveLength(0)
    expect(result.current.reportMarkdown).toBe('')

    act(() => {
      vi.advanceTimersByTime(60)
    })
    expect(result.current.events).toHaveLength(2)
    expect(result.current.findings).toBe(2)
    expect(result.current.reportMarkdown).toBe('草稿')

    // 终态事件到达时立刻刷新，无需再等 60ms
    act(() => {
      push(JSON.stringify(ev({ stage: 'SYNTHESIZER', type: 'token', data: { delta: '完整' } })))
      push(
        JSON.stringify(
          ev({
            stage: 'ORCHESTRATOR',
            type: 'done',
            data: { elapsed: 5, total_tokens: 120, sources: 2 },
          }),
        ),
      )
    })
    expect(result.current.status).toBe('done')
    expect(result.current.reportMarkdown).toBe('草稿完整')
  })

  it('drops reasoning_delta chunks when skipReasoning is true and frees buffered reasoning when toggled', () => {
    let push!: (data: string) => void
    streamRunMock.mockImplementationOnce((_runId, onMessage, signal) => {
      push = onMessage
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        })
      })
    })

    const { result, rerender } = renderHook(
      ({ skip }) => useResearchStream('run-history', 0, { skipReasoning: skip }),
      { initialProps: { skip: false } },
    )

    act(() => {
      push(JSON.stringify(ev({ stage: 'PLANNER', type: 'start', message: '规划' })))
      push(
        JSON.stringify(
          ev({
            stage: 'LLM',
            type: 'info',
            data: { call_id: 'c1', model: 'm1', reasoning_delta: '早期长思考内容' },
          }),
        ),
      )
      vi.advanceTimersByTime(60)
    })
    expect(result.current.events).toHaveLength(2)

    // 详情查询落地后切换 skipReasoning=true：已有思考事件被立即剥离，且不重连 SSE
    rerender({ skip: true })
    expect(streamRunMock).toHaveBeenCalledTimes(1)
    expect(result.current.events).toHaveLength(1)
    expect(result.current.events[0].message).toBe('规划')

    // 后续回放中的海量 reasoning_delta 直接跳过，但保留 DAG 与终态事件
    act(() => {
      for (let i = 0; i < 100; i += 1) {
        push(
          JSON.stringify(
            ev({
              stage: 'LLM',
              type: 'info',
              data: { call_id: 'c2', model: 'm1', reasoning_delta: '历史回放思考块' },
            }),
          ),
        )
      }
      push(
        JSON.stringify(
          ev({ type: 'info', data: { dag: { layers: [[0]], deps: {} } } }),
        ),
      )
      push(
        JSON.stringify(
          ev({
            stage: 'ORCHESTRATOR',
            type: 'done',
            data: { elapsed: 8, total_tokens: 500, sources: 4 },
          }),
        ),
      )
    })
    expect(result.current.status).toBe('done')
    expect(result.current.dag).toEqual({ layers: [[0]], deps: {} })
    expect(
      result.current.events.some((item) => typeof item.data?.reasoning_delta === 'string'),
    ).toBe(false)
  })

  it('sustains capped 15s exponential backoff past 5 transient disconnects and self-heals to streaming', async () => {
    let attempts = 0
    streamRunMock.mockImplementation(async (_runId, onMessage) => {
      attempts += 1
      if (attempts <= 7) {
        throw new Error('network transient')
      }
      onMessage(
        JSON.stringify(ev({ stage: 'RESEARCHER', type: 'finding', data: { verified_count: 2 } })),
        '12',
      )
      onMessage(
        JSON.stringify(
          ev({
            stage: 'ORCHESTRATOR',
            type: 'done',
            data: { elapsed: 10, total_tokens: 80, sources: 2 },
          }),
        ),
        '13',
      )
    })

    const { result } = renderHook(() => useResearchStream('run-recover'))
    // Advance past 7 retries (250 + 500 + 1000 + 2000 + 4000 + 8000 + 15000 ms = 30.75s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(35_000)
    })
    expect(attempts).toBe(8)
    expect(result.current.status).toBe('done')
    expect(result.current.findings).toBe(2)
  })

  it('resumes the live stream after re-login following a 401', async () => {
    streamRunMock
      .mockRejectedValueOnce(new ApiError(401, 'unauthorized'))
      .mockImplementationOnce((_runId, _onMessage, signal) => {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
            once: true,
          })
        })
      })

    const { result, unmount } = renderHook(() => useResearchStream('run-401'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(streamRunMock).toHaveBeenCalledTimes(1)
    expect(result.current.status).toBe('disconnected')

    await act(async () => {
      window.dispatchEvent(new Event('dr:credentials-changed'))
      await Promise.resolve()
    })
    expect(streamRunMock).toHaveBeenCalledTimes(2)
    expect(result.current.status).toBe('streaming')
    unmount()
  })

  it('stops reconnecting on 404 without hammering the server', async () => {
    streamRunMock.mockRejectedValue(new ApiError(404, 'not found'))

    const { result } = renderHook(() => useResearchStream('run-404'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(streamRunMock).toHaveBeenCalledTimes(1)
    expect(result.current.status).toBe('disconnected')
  })
})
