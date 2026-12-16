import { fireEvent, render, screen } from '@testing-library/react'
import OnboardingTour from './OnboardingTour'
import primitivesCss from '../styles/primitives.css?raw'

const css = primitivesCss

describe('OnboardingTour', () => {
  it('steps through the tour and completes on the last step', () => {
    const onClose = vi.fn()
    const onComplete = vi.fn()
    render(<OnboardingTour onClose={onClose} onComplete={onComplete} />)

    expect(screen.getByRole('dialog', { name: '选定科研任务与命题' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /下一步/ }))
    fireEvent.click(screen.getByRole('button', { name: /下一步/ }))
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3')
    fireEvent.click(screen.getByRole('button', { name: /开始使用/ }))
    expect(onComplete).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('has a styled dialog surface (regression: the card rendered fully transparent)', () => {
    // 引导卡片曾因样式随旧 CSS 一起归档而没有任何背景，整片透明
    for (const selector of ['.welcome-tour {', '.welcome-tour-actions', '.welcome-tour-progress']) {
      expect(css).toContain(selector)
    }
    expect(css).toMatch(/\.welcome-tour \{[^}]*background:/)
  })

  it('renders inline step previews and optional public demo CTA on the final step', () => {
    const onClose = vi.fn()
    const onComplete = vi.fn()
    const onExploreDemo = vi.fn()
    render(
      <OnboardingTour
        onClose={onClose}
        onComplete={onComplete}
        onExploreDemo={onExploreDemo}
      />,
    )

    expect(screen.getByText('公开库 + 私域资料库')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /浏览公开示范/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /下一步/ }))
    expect(screen.getByText('[1,2] 已交叉印证')).toBeInTheDocument()
    expect(screen.getByText('[4] 跨源分歧保留')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /下一步/ }))
    expect(screen.getByText('PPTX')).toBeInTheDocument()
    expect(screen.getByText('知识导图')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /浏览公开示范/ }))
    expect(onExploreDemo).toHaveBeenCalledTimes(1)
    expect(onComplete).not.toHaveBeenCalled()
  })
})
