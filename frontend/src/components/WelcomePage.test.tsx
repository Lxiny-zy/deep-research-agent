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

  it('plays the ring transition before entering', () => {
    vi.useFakeTimers()
    mockReducedMotion(false)
    const onEnter = vi.fn()
    render(<WelcomePage onEnter={onEnter} />)

    fireEvent.click(screen.getByRole('button', { name: /进入/ }))
    expect(screen.getByTestId('welcome')).toHaveClass('is-leaving')
    // 过渡期间再次点击不会重复进入
    fireEvent.click(screen.getByRole('button', { name: /进入/ }))
    expect(onEnter).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(1200)
    })
    expect(onEnter).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('welcome')).not.toHaveClass('is-leaving')
  })

  it('enters immediately when reduced motion is requested', () => {
    mockReducedMotion(true)
    const onEnter = vi.fn()
    render(<WelcomePage onEnter={onEnter} />)
    fireEvent.click(screen.getByRole('button', { name: /进入/ }))
    expect(onEnter).toHaveBeenCalledTimes(1)
  })

  it('toggles the theme from the button centre', () => {
    mockReducedMotion(false)
    const onToggleTheme = vi.fn()
    render(<WelcomePage onEnter={() => {}} onToggleTheme={onToggleTheme} dark />)
    fireEvent.click(screen.getByRole('button', { name: '切换到浅色主题' }))
    expect(onToggleTheme).toHaveBeenCalledWith({ x: expect.any(Number), y: expect.any(Number) })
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
    expect(introFocus(1504, 993)).toEqual({ x: Math.max(1504 * 0.055, 52) + 119, y: 993 * 0.78 })
    expect(introFocus(390, 844)).toEqual({ x: 195, y: 844 * 0.8 })
  })
})
