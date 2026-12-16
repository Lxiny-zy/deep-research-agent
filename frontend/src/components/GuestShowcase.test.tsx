import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import GuestShowcase from './GuestShowcase'

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('reduce'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  )
})

describe('GuestShowcase', () => {
  it('renders all 5 showcase acts, switches interactive citations [1,2] / [3] / [4], and toggles AI contrast mode', () => {
    const onOpenLogin = vi.fn()
    const onOpenDemo = vi.fn()

    const { container } = render(
      <GuestShowcase theme="light" onOpenLogin={onOpenLogin} onOpenDemo={onOpenDemo} />,
    )

    // Verify all 5 Acts exist
    expect(container.querySelector('#act-citation')).toBeTruthy()
    expect(container.querySelector('#act-pipeline')).toBeTruthy()
    expect(container.querySelector('#act-scenarios')).toBeTruthy()
    expect(container.querySelector('#act-gallery')).toBeTruthy()
    expect(container.querySelector('#act-trust')).toBeTruthy()

    const rail = screen.getByTestId('showcase-theater-rail')

    // Default active citation is [1,2] corroborated (Wagadarikar 2008)
    expect(
      within(rail).getByText(
        /Single disperser design for coded aperture snapshot spectral imaging/i,
      ),
    ).toBeInTheDocument()
    expect(within(rail).getByText(/已交叉印证 \(2 源\)/)).toBeInTheDocument()

    // Switch to [3] single-source verified (DAUHST arXiv:2205.10102)
    fireEvent.click(screen.getByRole('button', { name: /\[3\] 单源核验/ }))
    expect(
      within(rail).getByText(
        /Degradation-Aware Unfolding Half-Shuffle Transformer for Spectral Compressive Imaging/i,
      ),
    ).toBeInTheDocument()
    expect(within(rail).getByText('单一来源')).toBeInTheDocument()

    // Switch to [4] cross-source conflict (Liu et al. 2018 TPAMI bird dataset contradiction)
    fireEvent.click(screen.getByRole('button', { name: /\[4\] 跨源分歧/ }))
    expect(
      within(rail).getByText(/Rank Minimization for Snapshot Compressive Imaging/i),
    ).toBeInTheDocument()
    expect(within(rail).getByText('跨源冲突拦截')).toBeInTheDocument()
    expect(
      within(rail).getByText(/同一 bird 数据不能同时是仿真与真实/),
    ).toBeInTheDocument()

    // Opening the report from the [4] inspection rail passes 'cassi-slides'
    fireEvent.click(within(rail).getByRole('button', { name: /在完整精读台中打开此报告/ }))
    expect(onOpenDemo).toHaveBeenCalledWith('cassi-slides')

    // Toggle to Generic LLM contrast mode and verify 3 classic failure modes
    fireEvent.click(screen.getByRole('button', { name: /普通大模型生成（常见风险对照）/ }))
    const contrastPanel = screen.getByTestId('showcase-contrast-panel')
    expect(within(contrastPanel).getByText(/① 角标沦为装饰/)).toBeInTheDocument()
    expect(
      within(contrastPanel).getByText(/② 遇到 bird 数据集「仿真 vs 实测」跨文献矛盾/),
    ).toBeInTheDocument()
    expect(within(contrastPanel).getByText(/③ 无依据数值混入正文无人拦截/)).toBeInTheDocument()

    // Switch back to verified theater
    fireEvent.click(within(contrastPanel).getByRole('button', { name: /切回循证逐字核验视图/ }))
    expect(screen.getByTestId('showcase-theater')).toBeInTheDocument()
  })

  it('updates OrchestrationPipeline and stage telemetry explanation when switching pipeline stages', () => {
    const { container } = render(
      <GuestShowcase onOpenLogin={vi.fn()} onOpenDemo={vi.fn()} />,
    )

    // Default stage 04 (conflict_gate) is active and running
    const stageExplanation = screen.getByTestId('showcase-stage-explanation')
    expect(
      within(stageExplanation).getByText(/04 · 未核数值局部补证与跨文献分歧诚实并置/),
    ).toBeInTheDocument()
    expect(
      within(stageExplanation).getByText(/如实保留 cassi-slides 中 8 处跨源分歧/),
    ).toBeInTheDocument()
    expect(container.querySelector('.orchestration-runtime .runtime-status.running')).toBeTruthy()

    // Switch to stage 01 (planner)
    fireEvent.click(screen.getByRole('tab', { name: /01\s*问题拆解/ }))
    expect(
      within(stageExplanation).getByText(/01 · 课题意图锁定与可证伪子问题拆解/),
    ).toBeInTheDocument()
    const pipelineStepsAt01 = container.querySelectorAll('.orchestration-runtime .runtime-step')
    expect(pipelineStepsAt01).toHaveLength(5)
    expect(pipelineStepsAt01[0].classList.contains('running')).toBe(true)
    expect(pipelineStepsAt01[1].classList.contains('pending')).toBe(true)

    // Switch to stage 05 (terminal completed state)
    fireEvent.click(screen.getByRole('tab', { name: /05\s*门禁复核与同源成稿/ }))
    expect(
      within(stageExplanation).getByText(/05 · 交付前引用\/文体门禁复核与同源多格式导出/),
    ).toBeInTheDocument()
    expect(container.querySelector('.orchestration-runtime .runtime-status.succeeded')).toBeTruthy()
    const pipelineStepsAt05 = container.querySelectorAll('.orchestration-runtime .runtime-step')
    expect(Array.from(pipelineStepsAt05).every((el) => el.classList.contains('succeeded'))).toBe(
      true,
    )
  })

  it('switches research scenarios and invokes onOpenDemo(slug) and onOpenLogin()', () => {
    const onOpenLogin = vi.fn()
    const onOpenDemo = vi.fn()

    render(<GuestShowcase onOpenLogin={onOpenLogin} onOpenDemo={onOpenDemo} />)

    // Switch to 知识导图 scenario and verify mindmap PNG preview
    fireEvent.click(screen.getByRole('tab', { name: /知识导图/ }))
    expect(
      screen.getByAltText('计算光谱成像编码设计与重建算法全景总览导图'),
    ).toBeInTheDocument()

    // Switch to 组会 PPT scenario and click 进入完整只读工作台体验
    fireEvent.click(screen.getByRole('tab', { name: /组会 PPT/ }))
    expect(screen.getAllByText(/待复核（8 处跨源分歧如实保留）/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /进入完整只读工作台体验/ }))
    expect(onOpenDemo).toHaveBeenCalledWith('cassi-slides')

    // Click a Bento showcase card in Act 4
    fireEvent.click(
      screen.getByRole('button', {
        name: /打开示范课题：面向编码孔径快照光谱成像的深度学习重建方法综述/,
      }),
    )
    expect(onOpenDemo).toHaveBeenCalledWith('cassi-review')

    // Click 输入密钥 in sticky bar
    fireEvent.click(screen.getByRole('button', { name: /^输入密钥$/ }))
    expect(onOpenLogin).toHaveBeenCalledTimes(1)

    // Click bottom CTA 输入访问密钥进入工作台
    fireEvent.click(screen.getByRole('button', { name: /输入访问密钥进入工作台/ }))
    expect(onOpenLogin).toHaveBeenCalledTimes(2)
  })
})
