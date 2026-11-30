import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

// 模拟渲染器迟迟未到：验证占位版面与到达后的接管
let release: (() => void) | undefined
vi.mock('./ReportView', async () => {
  const gate = new Promise<void>((resolve) => (release = resolve))
  const actual = await vi.importActual<typeof import('./ReportView')>('./ReportView')
  await gate
  return actual
})

describe('DeferredReportView', () => {
  it('streams plain text with the same layout until the renderer arrives', async () => {
    const { default: DeferredReportView } = await import('./DeferredReportView')
    const { container, rerender } = render(
      <DeferredReportView markdown={'第一段\n\n第二段'} streaming isLive />,
    )
    expect(container.querySelector('.report-view.is-streaming')).not.toBeNull()
    expect(container.querySelector('.report-caret')).not.toBeNull()
    expect(
      screen.getByText('正文正在生成，完成前内容可能调整。结论请结合引用来源核对。'),
    ).toBeVisible()

    rerender(<DeferredReportView markdown={'第一段\n\n第二段\n\n第三段'} streaming isLive />)
    expect(container.textContent).toContain('第三段')
  })

  it('shows finished prose as readable paragraphs, then hands over to the renderer', async () => {
    const { default: DeferredReportView } = await import('./DeferredReportView')
    render(<DeferredReportView markdown={'## 结论\n\n重建误差下降 12%。'} streaming={false} />)
    expect(screen.getByRole('status')).toHaveTextContent('正在排版公式与引用…')
    expect(screen.getByText('重建误差下降 12%。')).toBeInTheDocument()

    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await act(async () => release?.())
    expect(await screen.findByRole('heading', { name: '结论' })).toBeInTheDocument()
    expect(screen.queryByText('正在排版公式与引用…')).not.toBeInTheDocument()
  })
})
