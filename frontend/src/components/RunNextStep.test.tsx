import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeAll, expect, it, vi } from 'vitest'
import type { DeliverableRegistry, WorkflowState } from '../types'
import RunNextStep from './RunNextStep'
import { preloadKatex } from '../lib/katexLoader'

// 公式渲染器按需加载；先就绪，断言与线上预取后的同步渲染一致
beforeAll(async () => {
  await preloadKatex()
})

const version = 'a'.repeat(64)

function registry(overrides: Partial<DeliverableRegistry> = {}): DeliverableRegistry {
  return {
    version: 1,
    run_id: 'run-1',
    template: 'litReview',
    title: '综述',
    status: 'fail',
    generated_at: '',
    primary: null,
    items: [],
    gates: [],
    content_version: version,
    can_retry: true,
    ...overrides,
  } as DeliverableRegistry
}

function workflow(
  groups: WorkflowState['issue_groups'],
  next: WorkflowState['next_action'] = 'rewrite',
): WorkflowState {
  return {
    version: 1,
    current_phase: 'acceptance',
    current_label: '交付验收',
    next_action: next,
    phases: [],
    issue_counts: {},
    issue_total: 0,
    issue_groups: groups,
  }
}

const offer = { available: true, reason: '', source_version: version }

it('keeps environment problems concise with details available and no prose rewrite action', () => {
  const diagnostic = "生成失败：ModuleNotFoundError: No module named 'docx'"
  const title = '快照式成像比较（Word）'
  const full = `${title}：${diagnostic}`
  const show = vi.fn()
  const read = vi.fn()
  render(<RunNextStep status="needs_review" issues={[full, diagnostic, '缺少承诺的 DOCX 交付文件']}
    flagged={[]} workflow={workflow({ security: [full], rewrite: [diagnostic], render: ['缺少承诺的 DOCX 交付文件'] })}
    registry={registry({ content_revision: offer, failures: [{ title, format: 'docx', issues: [diagnostic], retryable: true }] })}
    onRevise={vi.fn()} onShowDeliverables={show} onReadReport={read} />)
  expect(screen.getByRole('heading', { name: '报告已保留，文件生成受阻' })).toBeInTheDocument()
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /修订正文/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查看交付文件' }))
  expect(show).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: '阅读报告' }))
  expect(read).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: /^生成环境/ }))
  expect(screen.getByRole('list', { name: '生成环境：1 项' })).toHaveTextContent('DOCX 文件生成未完成')
  expect(screen.getByText('技术详情 · 3 条原始记录')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '收起详情' }))
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
})

it('counts displayed issues once and preserves bracket math in original quotations', () => {
  const issue = String.raw`公式未对齐；所引原文写作 \[\mathbf{X}_0\in\mathbb{R}^{H\times W}\]`
  const { container } = render(<RunNextStep status="done" issues={[]} flagged={[issue, issue]} />)
  expect(screen.getByRole('heading', { name: '完成（附 1 项待核）' })).toBeInTheDocument()
  expect(container.querySelectorAll('.run-next-original')).toHaveLength(1)
  expect(container.querySelectorAll('.run-next-original .katex')).toHaveLength(1)
  expect(container.querySelector('.katex-error')).toBeNull()
})

it('merges the same line with a revision locator but keeps identical reasons on other lines', () => {
  const reason = String.raw`公式未能与所引原文对上；所引原文写作「\mathbf{X}_0」；所引原文写作「\textbf{Firstly}, map $\mathbf{x}_k$ into $\mathbf{X}_0$。」`
  const quote = 'HST 的 non-local branch 受 ShuffleNet 启发并包含两类注意力模块'
  const { container } = render(<RunNextStep status="done" issues={[]} flagged={[
    `第 41 行：${reason}`, `第 41 行：${reason}（${quote}）`, `第 49 行：${reason}`,
  ]} onLocate={() => true} />)
  expect(screen.getByRole('heading', { name: '完成（附 2 项待核）' })).toBeInTheDocument()
  expect(container.querySelectorAll('.run-next-original')).toHaveLength(2)
  expect(container.querySelectorAll('.run-next-original .katex')).toHaveLength(4)
  fireEvent.click(screen.getByRole('button', { name: /^待处理/ }))
  expect(screen.getByRole('button', { name: /在正文中定位：HST/ })).toBeInTheDocument()
})

it('preserves a hard issue classification when its duplicate adds a paragraph locator', () => {
  const issue = '第 7 行：引用编号越界'
  const located = `${issue}（这一段的引用编号不属于本次研究的来源范围）`
  render(<RunNextStep status="needs_review" issues={[issue, located]} flagged={[]}
    workflow={workflow({ security: [issue], rewrite: [located] })} />)
  fireEvent.click(screen.getByRole('button', { name: /^先要解决/ }))
  expect(screen.getByRole('list', { name: '先要解决：1 项' })).toHaveTextContent('引用编号越界')
  expect(screen.queryByRole('list', { name: '改正文：1 项' })).not.toBeInTheDocument()
})

it('groups blocking issues by how they get fixed and offers one primary action', () => {
  const onRevise = vi.fn()
  const issues = ['引用编号越界：[9]', '缺少章节：结论', '第 4 行：数值没有对上摘录', 'PDF 生成失败']
  render(
    <RunNextStep
      status="needs_review"
      issues={issues}
      flagged={[]}
      workflow={workflow({
        security: ['引用编号越界：[9]'],
        rewrite: ['缺少章节：结论', '第 4 行：数值没有对上摘录'],
        render: ['PDF 生成失败'],
      })}
      registry={registry({ content_revision: offer })}
      onRevise={onRevise}
    />,
  )

  expect(screen.getByRole('heading', { name: '还有 4 项需要处理' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /^先要解决/ }))
  expect(screen.getByRole('list', { name: '先要解决：1 项' })).toHaveTextContent('引用编号越界')
  fireEvent.click(screen.getByRole('button', { name: /^改正文/ }))
  expect(screen.getByRole('list', { name: '改正文：2 项' })).toHaveTextContent('数值没有对上摘录')
  fireEvent.click(screen.getByRole('button', { name: /^重新生成文件/ }))
  expect(screen.getByRole('list', { name: '重新生成文件：1 项' })).toHaveTextContent('PDF 生成失败')
  // 行号是 Markdown 源文件里的，读者看不到，不显示。
  expect(screen.queryByText(/第 4 行/)).not.toBeInTheDocument()

  // 修订覆盖硬性问题与正文问题，不含只需重新生成的文件。
  const action = screen.getByRole('button', { name: '修订正文（3 项）' })
  expect(action).toHaveClass('btn-primary')
  expect(screen.queryByRole('button', { name: /补充研究/ })).not.toBeInTheDocument()
  fireEvent.click(action)
  expect(onRevise).toHaveBeenCalledWith('rewrite')
})

it('leads with research when the evidence itself is short', () => {
  const onRevise = vi.fn()
  render(
    <RunNextStep
      status="needs_review"
      issues={['证据覆盖不足：缺少方法正文', '缺少章节：结论']}
      flagged={[]}
      workflow={workflow(
        { retrieve: ['证据覆盖不足：缺少方法正文'], rewrite: ['缺少章节：结论'] },
        'retrieve',
      )}
      registry={registry({ content_revision: offer, research_continuation: offer })}
      onRevise={onRevise}
    />,
  )

  expect(screen.getByRole('button', { name: '补充研究（1 项缺口）' })).toHaveClass('btn-primary')
  expect(screen.getByRole('button', { name: '修订正文（1 项）' })).toHaveClass('btn-secondary')
  fireEvent.click(screen.getByRole('button', { name: '补充研究（1 项缺口）' }))
  expect(onRevise).toHaveBeenCalledWith('research')
})

it('points to the deliverables when only a file failed to render', () => {
  const show = vi.fn()
  render(
    <RunNextStep
      status="needs_review"
      issues={['PDF 生成失败']}
      flagged={[]}
      workflow={workflow({ render: ['PDF 生成失败'] }, 'render')}
      registry={registry({
        content_revision: { available: false, reason: '正文检查已通过', source_version: version },
      })}
      onRevise={vi.fn()}
      onShowDeliverables={show}
    />,
  )

  fireEvent.click(screen.getByRole('button', { name: '去重新生成文件' }))
  expect(show).toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: /修订正文/ })).not.toBeInTheDocument()
})

it('offers no action to a read-only user and says why revision is unavailable', () => {
  const { rerender } = render(
    <RunNextStep
      status="needs_review"
      issues={['缺少章节：结论']}
      flagged={[]}
      registry={registry({ can_retry: false, content_revision: offer })}
      onRevise={vi.fn()}
    />,
  )
  expect(screen.queryByRole('button', { name: /修订正文/ })).not.toBeInTheDocument()
  // 历史任务没有分类记录：整体列出，不在前端猜类别。
  fireEvent.click(screen.getByRole('button', { name: /^待处理/ }))
  expect(screen.getByRole('list', { name: '待处理：1 项' })).toHaveTextContent('缺少章节：结论')

  rerender(
    <RunNextStep
      status="needs_review"
      issues={['缺少章节：结论']}
      flagged={[]}
      registry={registry({
        content_revision: {
          available: false,
          reason: '没有已通过材料核验的研究证据，请先补充材料。',
          source_version: version,
        },
      })}
      onRevise={vi.fn()}
    />,
  )
  expect(screen.getByText('没有已通过材料核验的研究证据，请先补充材料。')).toBeInTheDocument()
})

it('lets each issue jump to its paragraph and says so when the paragraph is gone', () => {
  const onLocate = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false)
  const issue = '第 12 行：所选摘录缺少对应句中的数值（深度展开网络在 CAVE 数据集上取得了更高的峰值信噪比）'
  render(
    <RunNextStep
      status="needs_review"
      issues={[issue]}
      flagged={[]}
      registry={registry()}
      onLocate={onLocate}
    />,
  )

  expect(screen.getByText('所选摘录缺少对应句中的数值')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /^待处理/ }))
  const jump = screen.getByRole('button', { name: /在正文中定位：深度展开网络/ })
  fireEvent.click(jump)
  expect(onLocate).toHaveBeenCalledWith('深度展开网络在 CAVE 数据集上取得了更高的峰值信噪比')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()

  fireEvent.click(jump)
  expect(screen.getByRole('status')).toHaveTextContent('当前正文里没有找到这一段')
})

it('collapses long groups and keeps non-blocking items apart from blocking ones', () => {
  const issues = ['问题一', '问题二', '问题三', '问题四', '问题五']
  render(
    <RunNextStep
      status="needs_review"
      issues={issues}
      flagged={['缺少章节：局限']}
      workflow={workflow({ rewrite: issues })}
      registry={registry()}
    />,
  )

  fireEvent.click(screen.getByRole('button', { name: /^改正文/ }))
  expect(screen.getByRole('list', { name: '改正文：5 项' }).children).toHaveLength(3)
  expect(screen.getByText('展开其余 2 项')).toBeInTheDocument()
  expect(screen.getByText('问题五').closest('details')).not.toHaveAttribute('open')
  const flagged = screen.getByText('另有 1 项待核，不影响交付').closest('details')!
  expect(within(flagged).getByRole('list', { name: '待核事项' })).toHaveTextContent('缺少章节：局限')
})

it('reports a finished run with flagged items as complete, with revision as an option', () => {
  const onRevise = vi.fn()
  render(
    <RunNextStep
      status="done"
      issues={[]}
      flagged={['第 3 行：所选摘录缺少对应句中的数值或专名', '缺少章节：局限']}
      registry={registry({
        status: 'warn',
        content_revision: offer,
        items: [{
          name: 'report.pdf', format: 'pdf', title: '报告 PDF', role: 'report', size: 100,
          sha256: 'd'.repeat(64), mime_type: 'application/pdf', status: 'pass', issues: [],
          available: true,
        }],
      })}
      onRevise={onRevise}
    />,
  )

  expect(screen.getByRole('heading', { name: '完成（附 2 项待核）' })).toBeInTheDocument()
  expect(screen.getByText(/正式文件已生成/)).toBeInTheDocument()
  expect(screen.getByText(/另建新任务进行/)).toBeInTheDocument()
  const revise = screen.getByRole('button', { name: '修订待核段落' })
  expect(revise).toHaveClass('btn-secondary')
  fireEvent.click(revise)
  expect(onRevise).toHaveBeenCalledWith('rewrite')
})

it('offers research continuation alongside rewrite on a finished run with flagged items', () => {
  const onRevise = vi.fn()
  render(
    <RunNextStep
      status="done"
      issues={[]}
      flagged={['缺少对比实验的独立来源证据']}
      registry={registry({
        status: 'warn',
        content_revision: offer,
        research_continuation: offer,
      })}
      onRevise={onRevise}
    />,
  )

  expect(screen.getByRole('button', { name: '修订待核段落' })).toBeInTheDocument()
  const cont = screen.getByRole('button', { name: /补充研究/ })
  expect(cont).toHaveClass('btn-secondary')
  fireEvent.click(cont)
  expect(onRevise).toHaveBeenCalledWith('research')
})

it('stays out of the way when there is nothing to act on', () => {
  const { container, rerender } = render(
    <RunNextStep status="done" issues={[]} flagged={[]} registry={registry({ status: 'pass' })} />,
  )
  expect(container).toBeEmptyDOMElement()
  rerender(<RunNextStep status="running" issues={['x']} flagged={['y']} />)
  expect(container).toBeEmptyDOMElement()
})

it('shows a failed revision request and disables both actions while one is running', () => {
  render(
    <RunNextStep
      status="needs_review"
      issues={['缺少章节：结论']}
      flagged={[]}
      workflow={workflow({ rewrite: ['缺少章节：结论'] })}
      registry={registry({ content_revision: offer, research_continuation: offer })}
      busy="rewrite"
      error="版本已更新"
      onRevise={vi.fn()}
    />,
  )

  expect(screen.getByRole('alert')).toHaveTextContent('版本已更新')
  expect(screen.getByRole('button', { name: '正在创建修订任务…' })).toBeDisabled()
  expect(screen.getByRole('button', { name: /补充研究/ })).toBeDisabled()
})
