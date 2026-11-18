import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { ResearchEvent } from '../types'
import ObservationDeck from './ObservationDeck'

const events: ResearchEvent[] = [
  { stage: 'ORCHESTRATOR', type: 'start', elapsed: 0, message: '开始研究' },
  { stage: 'RESEARCHER', type: 'start', elapsed: 10, tokens: 100, message: '阅读材料' },
  { stage: 'SYNTHESIZER', type: 'start', elapsed: 40, tokens: 900, message: '撰写报告' },
  { stage: 'DELIVERY', type: 'info', elapsed: 80, tokens: 1500, message: '生成交付文件' },
  { stage: 'ORCHESTRATOR', type: 'done', elapsed: 90, tokens: 1500, message: '研究完成' },
]

it('shows a compact summary and lets the reader inspect a phase without starting a run', () => {
  render(<ObservationDeck events={events} live={false} statusText="已完成" />)
  expect(screen.queryByRole('slider')).not.toBeInTheDocument()
  expect(screen.queryByText('活动')).not.toBeInTheDocument()
  expect(screen.queryByText('已核验')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^材料与取证/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '展开过程' }))
  fireEvent.click(screen.getByRole('button', { name: /^材料与取证/ }))
  expect(screen.getByRole('slider', { name: '研究过程时间轴' })).toHaveValue('10')
  expect(screen.getByText('100 token · 当时累计')).toBeInTheDocument()
  const log = screen.getByRole('list', { name: '所选时刻之前的最近记录' })
  expect(within(log).getByText('阅读材料')).toBeInTheDocument()
  expect(within(log).queryByText('撰写报告')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '回到末尾' }))
  expect(screen.getByRole('slider')).toHaveValue('90')
  fireEvent.click(screen.getByRole('button', { name: '收起过程' }))
  expect(screen.queryByRole('slider')).not.toBeInTheDocument()
})

it('does not expose unstable readings while loading or after an incomplete history fetch', () => {
  const { rerender } = render(
    <ObservationDeck events={events} live={false} statusText="已完成" loading />,
  )
  expect(screen.getByText('正在载入研究过程…')).toBeInTheDocument()
  expect(screen.queryByText('01:30')).not.toBeInTheDocument()
  rerender(<ObservationDeck events={events} live={false} statusText="已完成" incomplete />)
  expect(screen.getByText('过程记录未完整载入，请刷新后查看。')).toBeInTheDocument()
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})

it('warns when only later records remain, and labels missing usage honestly', () => {
  render(
    <ObservationDeck
      events={[
        { stage: 'LLM', type: 'info', elapsed: 50, message: '' },
        { stage: 'DELIVERY', type: 'info', elapsed: 70, message: '生成文件' },
      ]}
      live={false}
      statusText="已完成"
    />,
  )
  expect(screen.getByText(/当前保留的记录从 00:50 开始/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '展开过程' }))
  expect(screen.getByText('该时刻暂无用量记录')).toBeInTheDocument()
})
