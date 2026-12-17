import { act, fireEvent, render, screen } from '@testing-library/react'
import { drawIntro, introFocus, introGraph } from '../lib/introRender'
import WelcomePage from './WelcomePage'

// jsdom 没有 matchMedia：按需挂一个只回答「减少动态效果」的桩
function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: reduce && query.includes('reduce'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  )
}

describe('WelcomePage', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('plays the GPU curtain transition and notifies shell reveal before entering', () => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    const onEnter = vi.fn()
    const onLeavingChange = vi.fn()
    render(<WelcomePage onEnter={onEnter} onLeavingChange={onLeavingChange} />)

    fireEvent.click(screen.getByRole('button', { name: /进入/ }))
    expect(screen.getByTestId('welcome')).toHaveClass('is-leaving')
    expect(onLeavingChange).toHaveBeenCalledWith(true)
    // 过渡期间再次点击不会重复进入
    fireEvent.click(screen.getByRole('button', { name: /进入/ }))
    expect(onEnter).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(onEnter).toHaveBeenCalledTimes(1)
    expect(onLeavingChange).toHaveBeenLastCalledWith(false)
    // 正式掀幕结束后保持 .is-leaving 停留在屏外，避免异步切页期间闪回覆盖工作台
    expect(screen.getByTestId('welcome')).toHaveClass('is-leaving')
  })

  it('supports interactive pillar selection and Enter key entry gesture', () => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    const onEnter = vi.fn()
    render(<WelcomePage onEnter={onEnter} />)

    const pillar = screen.getByRole('button', { name: /全域寻源/ })
    expect(pillar).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(pillar)
    expect(pillar).toHaveAttribute('aria-pressed', 'true')

    fireEvent.keyDown(window, { key: 'Enter' })
    expect(screen.getByTestId('welcome')).toHaveClass('is-leaving')
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(onEnter).toHaveBeenCalledTimes(1)
  })

  it('supports natural downward wheel scroll peek and entry without snapping back', () => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    const onEnter = vi.fn()
    render(<WelcomePage onEnter={onEnter} />)
    const root = screen.getByTestId('welcome')

    // 第一格向下滚动：微掀预览，尚未触发进入
    fireEvent.wheel(window, { deltaY: 100 })
    expect(root).not.toHaveClass('is-leaving')
    expect(root.style.getPropertyValue('--pull-y')).not.toBe('0px')

    // 300ms 内第二格滚动：保持 --pull-y 不回弹并平滑进入掀幕
    act(() => {
      vi.advanceTimersByTime(300)
    })
    fireEvent.wheel(window, { deltaY: 100 })
    expect(root).toHaveClass('is-leaving')
    expect(root.style.getPropertyValue('--pull-y')).toBe('-38.0px')

    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(onEnter).toHaveBeenCalledTimes(1)
  })

  it('enters immediately when reduced motion is requested', () => {
    mockReducedMotion(true)
    const onEnter = vi.fn()
    render(<WelcomePage onEnter={onEnter} />)
    fireEvent.click(screen.getByRole('button', { name: /进入/ }))
    expect(onEnter).toHaveBeenCalledTimes(1)
  })

  it('switches between light and dark themes via shared ThemeSwitch', () => {
    mockReducedMotion(false)
    const onSelectTheme = vi.fn()
    const { rerender } = render(
      <WelcomePage onEnter={() => {}} theme="dark" onSelectTheme={onSelectTheme} />,
    )
    expect(screen.getByRole('button', { name: '切换到暗色暖炭主题' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: '切换到亮色白瓷主题' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    fireEvent.click(screen.getByRole('button', { name: '切换到亮色白瓷主题' }))
    expect(onSelectTheme).toHaveBeenCalledWith('light', {
      x: expect.any(Number),
      y: expect.any(Number),
    })

    rerender(<WelcomePage onEnter={() => {}} theme="light" onSelectTheme={onSelectTheme} />)
    expect(screen.getByRole('button', { name: '切换到亮色白瓷主题' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    fireEvent.click(screen.getByRole('button', { name: '切换到暗色暖炭主题' }))
    expect(onSelectTheme).toHaveBeenLastCalledWith('dark', {
      x: expect.any(Number),
      y: expect.any(Number),
    })

    // FE-VIS-09: does not render fabricated demo citation counts
    expect(screen.queryByText(/17\s*\/\s*34/)).not.toBeInTheDocument()
    expect(screen.getByText('示意：引文逐条核对')).toBeInTheDocument()
  })

  it('only gathers the lines for guests, without opening onto an empty page', () => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    const onEnter = vi.fn()
    render(<WelcomePage onEnter={onEnter} reveal={false} />)

    fireEvent.click(screen.getByRole('button', { name: /进入/ }))
    expect(screen.getByTestId('welcome')).toHaveClass('is-gathering')
    expect(screen.getByTestId('welcome')).not.toHaveClass('is-leaving')
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(onEnter).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('welcome')).not.toHaveClass('is-gathering')
  })

  it('stays gathered while a dialog is held open over it', () => {
    mockReducedMotion(false)
    const { rerender } = render(<WelcomePage onEnter={() => {}} reveal={false} held />)
    expect(screen.getByTestId('welcome')).toHaveClass('is-gathering')
    rerender(<WelcomePage onEnter={() => {}} reveal={false} held={false} />)
    expect(screen.getByTestId('welcome')).not.toHaveClass('is-gathering')
  })

  it('renders the three architectural method pillars and exhibition frame', () => {
    mockReducedMotion(false)
    const { container } = render(<WelcomePage onEnter={() => {}} />)
    expect(screen.getByText('全域寻源')).toBeInTheDocument()
    expect(screen.getByText('逐字对勘')).toBeInTheDocument()
    expect(screen.getByText('同源成稿')).toBeInTheDocument()
    expect(container.querySelector('.intro-frame')).toBeInTheDocument()
  })

  it('draws the 3D armillary sphere, prismatic cone, and diffraction spikes across viewports', () => {
    const gradientStub = { addColorStop: vi.fn() }
    const ctx = {
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      createRadialGradient: vi.fn(() => gradientStub),
      createLinearGradient: vi.fn(() => gradientStub),
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      lineCap: 'butt',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D

    const graph = introGraph()
    const promoted = new Map<number, number>([[0, 1200]])

    for (const [width, height, dark] of [
      [1504, 993, false],
      [1280, 720, true],
      [390, 844, false],
    ] as const) {
      drawIntro(ctx, {
        width,
        height,
        elapsed: 1650,
        energy: 0.85,
        gather: 0,
        dark,
        graph,
        pointer: { x: width * 0.7, y: height * 0.45 },
        promoted,
        pulses: [{ from: 0, to: 1, start: 1300 }],
      })
    }

    expect(ctx.ellipse).toHaveBeenCalled()
    expect(ctx.createLinearGradient).toHaveBeenCalled()
    expect(introFocus(1504, 993)).toEqual({ x: Math.max(1504 * 0.06, 56) + 102, y: 993 * 0.62 })
    expect(introFocus(390, 844)).toEqual({ x: 195, y: 844 * 0.68 })
  })

  it('ignores wheel gestures originating inside modal dialogs', () => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    const onEnter = vi.fn()
    render(
      <div>
        <WelcomePage onEnter={onEnter} />
        <div role="dialog" aria-modal="true">
          <div data-testid="dialog-body">modal content</div>
        </div>
      </div>,
    )

    const root = screen.getByTestId('welcome')
    const dialogBody = screen.getByTestId('dialog-body')
    fireEvent.wheel(dialogBody, { deltaY: 200 })
    fireEvent.wheel(dialogBody, { deltaY: 200 })

    expect(root).not.toHaveClass('is-leaving')
    expect(root.style.getPropertyValue('--pull-y')).toBe('')
    act(() => {
      vi.advanceTimersByTime(700)
    })
    expect(onEnter).not.toHaveBeenCalled()
  })

  it('redraws IntroPlate immediately when dark theme changes under prefers-reduced-motion', () => {
    mockReducedMotion(true)
    const clearRect = vi.fn()
    const gradientStub = { addColorStop: vi.fn() }
    const ctxStub = {
      clearRect,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      ellipse: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      setLineDash: vi.fn(),
      fillText: vi.fn(),
      createRadialGradient: vi.fn(() => gradientStub),
      createLinearGradient: vi.fn(() => gradientStub),
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      lineCap: 'butt',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D

    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(ctxStub)
    try {
      const { rerender } = render(<WelcomePage onEnter={() => {}} dark={false} />)
      const initialCalls = clearRect.mock.calls.length
      expect(initialCalls).toBeGreaterThan(0)

      rerender(<WelcomePage onEnter={() => {}} dark />)
      expect(clearRect.mock.calls.length).toBeGreaterThan(initialCalls)
    } finally {
      getContextSpy.mockRestore()
    }
  })

  it('renders the 探索实证展厅 CTA on both guest and authenticated pure single-screen frontispieces', () => {
    mockReducedMotion(false)
    const onExploreDemo = vi.fn()
    const { rerender } = render(
      <WelcomePage onEnter={() => {}} reveal={false} onExploreDemo={onExploreDemo} />,
    )

    const root = screen.getByTestId('welcome')
    expect(root).not.toHaveClass('is-scrollable')
    expect(screen.queryByText('向下滚动或按 Enter 进入')).not.toBeInTheDocument()
    expect(screen.queryByText('向下滚动探索实证展厅')).not.toBeInTheDocument()

    const guestDemoBtn = screen.getByRole('button', { name: '探索实证展厅' })
    fireEvent.click(guestDemoBtn)
    expect(onExploreDemo).toHaveBeenCalledTimes(1)

    rerender(<WelcomePage onEnter={() => {}} reveal onExploreDemo={onExploreDemo} />)
    expect(screen.getByText('向下滚动或按 Enter 进入')).toBeInTheDocument()
    const authDemoBtn = screen.getByRole('button', { name: '探索实证展厅' })
    fireEvent.click(authDemoBtn)
    expect(onExploreDemo).toHaveBeenCalledTimes(2)
  })
})
