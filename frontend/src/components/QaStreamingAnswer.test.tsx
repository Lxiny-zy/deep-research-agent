import { render, screen } from '@testing-library/react'
import { splitStreamingMarkdownBlocks } from '../lib/streamingBlocks'
import QaStreamingAnswer from './QaStreamingAnswer'

it('shows citation verification progress after the answer draft has arrived', () => {
  const { rerender } = render(<QaStreamingAnswer text="回答原稿" waiting="正在等待…" />)
  expect(screen.getByRole('status')).toHaveTextContent('正在生成回答…')
  rerender(
    <QaStreamingAnswer
      text="回答原稿"
      waiting="正在等待…"
      activity={[
        { type: 'status', message: '正在组织回答…' },
        { type: 'status', message: '正在核对结论是否得到引用支持…' },
        { type: 'reasoning', call_id: 'check', reasoning_delta: '核验片段' },
      ]}
    />,
  )
  expect(screen.getByRole('status')).toHaveTextContent('正在核对结论是否得到引用支持…')
  expect(screen.getByRole('status')).not.toHaveTextContent('正在生成回答')
  expect(screen.getByTestId('qa-streaming-answer')).toHaveTextContent('回答原稿')
})

it('keeps reset and reconnect statuses visible over an existing draft', () => {
  render(
    <QaStreamingAnswer
      text="回答原稿"
      waiting="正在等待…"
      activity={[
        { type: 'status', message: '正在核验…' },
        { type: 'reset', message: '正在修订回答…' },
        { type: 'status', message: '连接中断，正在查询原任务并恢复连接…' },
      ]}
    />,
  )
  expect(screen.getByRole('status')).toHaveTextContent('连接中断，正在查询原任务并恢复连接…')
})

it('splits completed paragraphs while preserving blank lines inside fenced code and display math blocks', () => {
  const markdown = [
    '第一段引论说明。',
    '',
    '```python',
    'def reconstruct(x):',
    '',
    '    return x * 2',
    '```',
    '',
    '$$',
    '\\min_x \\|Ax - y\\|_2^2',
    '',
    '+ \\lambda \\|x\\|_1',
    '$$',
    '',
    '最后一段结论正在流式追加',
  ].join('\n')

  const blocks = splitStreamingMarkdownBlocks(markdown)
  expect(blocks).toEqual([
    '第一段引论说明。',
    '```python\ndef reconstruct(x):\n\n    return x * 2\n```',
    '$$\n\\min_x \\|Ax - y\\|_2^2\n\n+ \\lambda \\|x\\|_1\n$$',
    '最后一段结论正在流式追加',
  ])

  render(<QaStreamingAnswer text={markdown} waiting="正在等待…" />)
  const answer = screen.getByTestId('qa-streaming-answer')
  expect(answer).toHaveTextContent('第一段引论说明。')
  expect(answer).toHaveTextContent('def reconstruct(x):')
  expect(answer).toHaveTextContent('最后一段结论正在流式追加')
})
