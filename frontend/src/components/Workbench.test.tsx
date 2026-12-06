import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import ContractPreview from './ContractPreview'
import DeliverablesPanel from './DeliverablesPanel'
import RunTaskSummary from './RunTaskSummary'
import TaskTemplatePicker from './TaskTemplatePicker'
import type { DeliverableRegistry, TaskContract, TaskTemplate } from '../types'
import { webcrypto } from 'node:crypto'

const mocks = vi.hoisted(() => ({
  fetchDeliverable: vi.fn(),
  createRenderOperation: vi.fn(),
  reviseRunContent: vi.fn(),
  getDeliverables: vi.fn(),
  downloadBlob: vi.fn(),
}))
vi.mock('../api/client', async () => ({
  ...(await vi.importActual('../api/client')),
  fetchDeliverable: mocks.fetchDeliverable,
  createRenderOperation: mocks.createRenderOperation,
  reviseRunContent: mocks.reviseRunContent,
  getDeliverables: mocks.getDeliverables,
}))
vi.mock('../lib/download', () => ({ downloadBlob: mocks.downloadBlob }))
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
})

function template(overrides: Partial<TaskTemplate> = {}): TaskTemplate {
  return {
    key: 'peerReview',
    entry: 'primary',
    title: '同行评审',
    tagline: '五段式评审',
    description: '',
    icon: 'shield',
    workflow: 'peer_review',
    input_kind: 'paper',
    input_label: '待评审论文',
    input_placeholder: '粘贴 arXiv 链接',
    sections: [],
    deliverables: ['md', 'pdf'],
    examples: [],
    accepts_attachments: true,
    tier_default: 'standard',
    min_citations: 1,
    tags: [],
    ...overrides,
  }
}

const contract: TaskContract = {
  template: 'peerReview',
  title: '同行评审：x',
  original_request: 'x',
  focus: '重点看实验',
  papers: [],
  dataset_csv: '',
  required_sections: ['论文摘要', '优点'],
  deliverables: ['md', 'pdf'],
  constraints: [],
  evidence_rules: [],
  tier: 'standard',
}

describe('TaskTemplatePicker', () => {
  it('renders a radio group and reports the selected template', () => {
    const onChange = vi.fn()
    render(
      <TaskTemplatePicker
        templates={[template({ key: 'autoResearch', title: '深度研究' }), template()]}
        value="autoResearch"
        onChange={onChange}
      />,
    )
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(2)
    expect(radios[0]).toBeChecked()
    fireEvent.click(screen.getByLabelText(/同行评审/))
    expect(onChange).toHaveBeenCalledWith('peerReview')
    expect(screen.getAllByText('PDF').length).toBeGreaterThan(0)
  })

  const tiers: TaskTemplate[] = [
    template({ key: 'autoResearch', title: '课题调研' }),
    // 旧后端没有 entry 字段：按 primary 处理
    template({ key: 'litReview', title: '文献综述', entry: undefined }),
    template({ key: 'slides', title: '幻灯片', entry: 'derived' }),
    template({ key: 'mindmap', title: '思维导图', entry: 'derived' }),
    template({ key: 'dataAnalysis', title: '数据分析', entry: 'retired' }),
  ]

  it('lists only primary templates and treats a missing entry as primary', () => {
    render(<TaskTemplatePicker templates={tiers} value="autoResearch" onChange={vi.fn()} />)
    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toEqual([
      'autoResearch',
      'litReview',
    ])
    for (const title of ['幻灯片', '思维导图', '数据分析'])
      expect(screen.queryByText(title)).not.toBeInTheDocument()
  })

  it('never describes a template that is not offered, even when it is the value', () => {
    render(
      <TaskTemplatePicker
        templates={tiers.map((item) =>
          item.key === 'slides' ? { ...item, tagline: '幻灯片说明' } : item,
        )}
        value="slides"
        onChange={vi.fn()}
      />,
    )
    expect(screen.queryByText('幻灯片说明')).not.toBeInTheDocument()
    expect(screen.getAllByRole('radio').every((radio) => !(radio as HTMLInputElement).checked)).toBe(
      true,
    )
  })

  it('shows a template again once the server marks it primary', () => {
    render(
      <TaskTemplatePicker
        templates={tiers.map((item) =>
          item.key === 'slides' ? { ...item, entry: 'primary' as const } : item,
        )}
        value="autoResearch"
        onChange={vi.fn()}
      />,
    )
    expect(screen.getByLabelText(/幻灯片/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/思维导图/)).not.toBeInTheDocument()
  })

  it('renders nothing when no template can be started from the home page', () => {
    const { container } = render(
      <TaskTemplatePicker
        templates={tiers.filter((item) => item.entry === 'derived')}
        value="slides"
        onChange={vi.fn()}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})

describe('ContractPreview', () => {
  it('warns when a paper task has no recognisable paper link', () => {
    render(
      <ContractPreview template={template()} contract={contract} loading={false} error={null} />,
    )
    expect(screen.getByText(/还没有论文/)).toBeInTheDocument()
    expect(screen.getByText('重点看实验')).toBeInTheDocument()
    expect(screen.getByText('论文摘要')).toBeInTheDocument()
  })

  it('lists recognised papers', () => {
    render(
      <ContractPreview
        template={template()}
        contract={{
          ...contract,
          papers: [{ kind: 'arxiv', value: '2205.10102', url: 'https://arxiv.org/abs/2205.10102' }],
        }}
        loading={false}
        error={null}
      />,
    )
    expect(screen.getByText('2205.10102')).toBeInTheDocument()
    expect(screen.queryByText(/未识别到/)).not.toBeInTheDocument()
  })
})

const registry: DeliverableRegistry = {
  content_version: 'a'.repeat(64),
  version: 1,
  run_id: 'r1',
  template: 'peerReview',
  title: '评审',
  status: 'warn',
  generated_at: '2026-09-26T00:00:00Z',
  primary: 'r.pdf',
  items: [
    {
      name: 'r.pdf',
      format: 'pdf',
      title: '评审（PDF）',
      role: 'report',
      size: 2048,
      sha256: 'a',
      mime_type: 'application/pdf',
      status: 'pass',
      issues: [],
    },
    {
      name: 'r.docx',
      format: 'docx',
      title: '评审（Word）',
      role: 'report',
      size: 4096,
      sha256: 'b',
      mime_type: 'application/octet-stream',
      status: 'pass',
      issues: [],
    },
  ],
  gates: [
    { name: 'citation', status: 'pass', issues: [], metrics: { used: 14, required: 20 } },
    { name: 'structure', status: 'warn', issues: ['缺少章节：总体推荐'], metrics: {} },
    {
      name: 'scholarly',
      status: 'warn',
      issues: ['口语化或夸张措辞「说白了」', '（建议）超长句（超过 160 字），建议拆分'],
      metrics: {},
    },
    { name: 'revision', status: 'pass', issues: [], metrics: { revisions: 2 } },
  ],
}

describe('DeliverablesPanel', () => {
  it('disables only the corrupt file while preserving fixed-version downloads of intact files', () => {
    render(
      <DeliverablesPanel
        runId="r1"
        loading={false}
        error={null}
        registry={{
          ...registry,
          items: registry.items.map((item) =>
            item.name === 'r.docx'
              ? { ...item, available: false, integrity_error: 'hash mismatch' }
              : { ...item, available: true },
          ),
        }}
      />,
    )
    expect(screen.getByRole('button', { name: '下载 评审（Word）' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '下载' })).toBeEnabled()
    expect(screen.getByText(/文件不可用：hash mismatch/)).toBeInTheDocument()
  })
  it('shows classified style findings as advice on a completed delivery', () => {
    const message = '口语化或夸张措辞「说白了」'
    render(
      <DeliverablesPanel
        runId="r1"
        loading={false}
        error={null}
        registry={{
          ...registry,
          status: 'pass',
          gates: [
            {
              name: 'scholarly',
              status: 'warn',
              issues: [message],
              metrics: {},
              blocking_issues: [],
              advisories: [message],
            },
          ],
        }}
      />,
    )
    expect(screen.getByText('提示')).toBeInTheDocument()
    expect(screen.getByLabelText('学术质量改进建议')).toHaveTextContent(message)
    expect(screen.queryByText('部分完成 · 有待改进项')).not.toBeInTheDocument()
    expect(screen.queryByText(/项需处理/)).not.toBeInTheDocument()
    expect(screen.getByText('含排版/文体建议')).toBeInTheDocument()
    expect(screen.getByLabelText('质量概览')).toHaveTextContent('1/1 通过')
  })

  it('formats json deliverables as JSON 数据 and explains the 6-point peer-review cap', () => {
    render(
      <DeliverablesPanel
        runId="r1"
        loading={false}
        error={null}
        registry={{
          ...registry,
          status: 'pass',
          items: [
            ...registry.items,
            {
              name: 'stats.json',
              format: 'json',
              title: '统计摘要',
              role: 'data',
              size: 512,
              sha256: 'f'.repeat(64),
              mime_type: 'application/json',
              status: 'pass',
              issues: [],
            },
          ],
          gates: [{ name: 'review', status: 'pass', issues: [], metrics: {} }],
        }}
      />,
    )
    expect(screen.getByText(/JSON 数据/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '评审评分说明' }))
    expect(screen.getByText(/存在关键缺陷时不超过 6 分/)).toBeInTheDocument()
  })

  it('leaves content revision to the run page and keeps the file registry', () => {
    render(
      <DeliverablesPanel
        runId="original"
        registry={{
          ...registry,
          status: 'fail' as const,
          content_revision: { available: true, reason: '', source_version: 'a'.repeat(64) },
          research_continuation: { available: true, reason: '', source_version: 'a'.repeat(64) },
        }}
        loading={false}
        error={null}
        onRevisionCreated={vi.fn()}
      />,
    )
    // 修订与补充研究只在任务页顶部的「下一步」里出现一次。
    expect(screen.queryByRole('button', { name: /修订|补充研究/ })).not.toBeInTheDocument()
    expect(screen.getByText('评审（PDF）')).toBeInTheDocument()
  })

  it('creates slides or a mind map from the verified evidence of a finished research', async () => {
    const created = vi.fn()
    mocks.reviseRunContent.mockResolvedValue({ run_id: 'slides-child' })
    render(
      <DeliverablesPanel
        runId="survey"
        registry={{
          ...registry,
          derivation: {
            available: true,
            reason: '',
            source_version: 'c'.repeat(64),
            targets: ['slides', 'mindmap'],
          },
        }}
        loading={false}
        error={null}
        onRevisionCreated={created}
      />,
    )
    expect(screen.getByRole('group', { name: '用本结果继续' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '生成思维导图' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '生成幻灯片' }))
    await waitFor(() => expect(created).toHaveBeenCalledWith('slides-child'))
    expect(mocks.reviseRunContent).toHaveBeenCalledWith(
      'survey',
      'c'.repeat(64),
      'slides',
      expect.any(AbortSignal),
    )
  })

  it.each(['paperRead', 'litReview', 'peerReview'] as const)(
    'offers exactly the targets the server lists for a %s result',
    async (parent) => {
      // 面板不按任务类型判断能否继续生成：服务端给了哪些 target，就出现哪些动作。
      const created = vi.fn()
      mocks.reviseRunContent.mockResolvedValue({ run_id: 'mindmap-child' })
      render(
        <DeliverablesPanel
          runId="parent"
          registry={{
            ...registry,
            template: parent,
            derivation: {
              available: true,
              reason: '',
              source_version: 'd'.repeat(64),
              targets: ['mindmap'],
            },
          }}
          loading={false}
          error={null}
          onRevisionCreated={created}
        />,
      )
      expect(screen.queryByRole('button', { name: '生成幻灯片' })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '生成思维导图' }))
      await waitFor(() => expect(created).toHaveBeenCalledWith('mindmap-child'))
      expect(mocks.reviseRunContent).toHaveBeenCalledWith(
        'parent',
        'd'.repeat(64),
        'mindmap',
        expect.any(AbortSignal),
      )
    },
  )

  it('gives the server reason when the result cannot be continued', () => {
    const reason = '材料处理尚未完成，请先处理检索或抽取错误。'
    const unavailable = {
      ...registry,
      template: 'autoResearch' as const,
      derivation: { available: false, reason, source_version: 'c'.repeat(64), targets: [] },
    }
    const { rerender } = render(
      <DeliverablesPanel
        runId="survey"
        registry={unavailable}
        loading={false}
        error={null}
        onRevisionCreated={vi.fn()}
      />,
    )
    expect(screen.getByText(`用本结果继续暂不可用：${reason}`)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^生成/ })).not.toBeInTheDocument()

    // 本身就是派生产物的任务（幻灯片、导图）：任务页关掉这句说明。
    rerender(
      <DeliverablesPanel
        runId="survey"
        registry={unavailable}
        loading={false}
        error={null}
        onRevisionCreated={vi.fn()}
        explainDerivation={false}
      />,
    )
    expect(screen.queryByText(/用本结果继续/)).not.toBeInTheDocument()
  })

  it('ignores targets on an offer the server marks unavailable', () => {
    render(
      <DeliverablesPanel
        runId="survey"
        registry={{
          ...registry,
          derivation: {
            available: false,
            reason: '',
            source_version: 'c'.repeat(64),
            targets: ['slides', 'mindmap'],
          },
        }}
        loading={false}
        error={null}
        onRevisionCreated={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: /^生成/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/用本结果继续/)).not.toBeInTheDocument()
  })

  it('does not offer derived tasks to a read-only user', () => {
    render(
      <DeliverablesPanel
        runId="original"
        registry={{
          ...registry,
          can_retry: false,
          derivation: {
            available: true,
            reason: '',
            source_version: 'c'.repeat(64),
            targets: ['slides', 'mindmap'],
          },
        }}
        loading={false}
        error={null}
        onRevisionCreated={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: '生成幻灯片' })).not.toBeInTheDocument()
  })

  it('does not explain an unavailable derivation to a read-only user', () => {
    render(
      <DeliverablesPanel
        runId="original"
        registry={{
          ...registry,
          can_retry: false,
          derivation: {
            available: false,
            reason: '没有已通过核验的研究证据。',
            source_version: 'c'.repeat(64),
            targets: [],
          },
        }}
        loading={false}
        error={null}
        onRevisionCreated={vi.fn()}
      />,
    )
    expect(screen.queryByText(/用本结果继续/)).not.toBeInTheDocument()
  })

  it('refreshes the offered source version after a derivation conflict', async () => {
    const updated = vi.fn()
    const original = {
      ...registry,
      derivation: {
        available: true,
        reason: '',
        source_version: 'a'.repeat(64),
        targets: ['slides' as const],
      },
    }
    const next = {
      ...original,
      derivation: { ...original.derivation, source_version: 'b'.repeat(64) },
    }
    mocks.reviseRunContent.mockRejectedValue(
      Object.assign(new Error('版本已更新'), { status: 409 }),
    )
    mocks.getDeliverables.mockResolvedValue(next)
    render(
      <DeliverablesPanel
        runId="original"
        registry={original}
        loading={false}
        error={null}
        onUpdated={updated}
        onRevisionCreated={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '生成幻灯片' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('版本已更新')
    await waitFor(() => expect(updated).toHaveBeenCalledWith(next))
  })

  it('retries the failed format and reuses its request ID after a connection failure', async () => {
    const failed = {
      ...registry,
      content_version: 'a'.repeat(64),
      failures: [{ format: 'pdf', title: 'PDF', issues: ['temporary failure'], retryable: true }],
    }
    const updated = { ...failed, content_version: 'b'.repeat(64), failures: [] }
    const onUpdated = vi.fn()
    mocks.createRenderOperation
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockImplementationOnce(async (_run, request) => ({
        id: 'retry',
        operation_id: 'retry',
        run_id: 'r1',
        kind: 'retry',
        request_id: request.request_id,
        status: 'done',
        content_version: updated.content_version,
      }))
    mocks.getDeliverables.mockResolvedValue(updated)
    render(
      <DeliverablesPanel
        runId="r1"
        registry={failed}
        loading={false}
        error={null}
        onUpdated={onUpdated}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '重新生成 PDF' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('connection lost')
    fireEvent.click(screen.getByRole('button', { name: '重新生成 PDF' }))
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(updated))
    expect(mocks.createRenderOperation.mock.calls[0][1]).toEqual(
      mocks.createRenderOperation.mock.calls[1][1],
    )
    expect(mocks.createRenderOperation.mock.calls[0][1]).toMatchObject({
      kind: 'retry',
      version: failed.content_version,
      format: 'pdf',
    })
  })

  it('does not offer export retries for blocked content or read-only access', () => {
    render(
      <DeliverablesPanel
        runId="r1"
        registry={{
          ...registry,
          content_version: 'a'.repeat(64),
          can_retry: false,
          failures: [
            { format: 'pdf', title: 'PDF', issues: ['content review failed'], retryable: false },
          ],
        }}
        loading={false}
        error={null}
        onUpdated={vi.fn()}
      />,
    )
    expect(screen.getByText('content review failed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重新生成 PDF' })).not.toBeInTheDocument()
  })

  it('says what was withdrawn from the deliverable and why', () => {
    const note = '已撤回未获证据支持的段落「变量已经证明因果关系 [1]。」：引用只支持相关，没有因果证据'
    render(
      <DeliverablesPanel
        runId="r1"
        loading={false}
        error={null}
        registry={{
          ...registry,
          gates: [
            {
              name: 'revision',
              status: 'pass',
              issues: [note],
              blocking_issues: [],
              flagged: [],
              advisories: [note],
              metrics: { revisions: 1, withdrawn: 1 },
            },
          ],
        }}
      />,
    )
    // 撤回的段落不在交付稿里，也不算待处理问题：概览给出数量，明细作为说明列出。
    expect(screen.getByLabelText('质量概览')).toHaveTextContent('撤回段落')
    expect(screen.getByLabelText('质量概览')).toHaveTextContent('1 段')
    expect(screen.getByLabelText('写作返工改进建议')).toHaveTextContent('引用只支持相关')
  })

  it('omits the withdrawn count when nothing was withdrawn', () => {
    render(<DeliverablesPanel runId="r1" registry={registry} loading={false} error={null} />)
    expect(screen.getByLabelText('质量概览')).not.toHaveTextContent('撤回段落')
  })

  it('shows the primary deliverable, gate verdicts and downloads with auth', async () => {
    mocks.fetchDeliverable.mockResolvedValue({ blob: new Blob(['x']), filename: 'r.docx' })
    render(<DeliverablesPanel runId="r1" registry={registry} loading={false} error={null} />)
    expect(screen.getByText('评审（PDF）')).toBeInTheDocument()
    // 「需关注」的交付如实表述为部分完成
    expect(screen.getByText('部分完成 · 有待改进项')).toBeInTheDocument()
    expect(screen.getByText('缺少章节：总体推荐')).toBeInTheDocument()
    // 质量概览：引用数对照下限、返工次数
    const summary = screen.getByLabelText('质量概览')
    expect(summary).toHaveTextContent('14 / 要求 20')
    expect(summary).toHaveTextContent('2 次')
    // 硬性问题与改进建议分开列出
    expect(screen.getByText('口语化或夸张措辞「说白了」')).toBeInTheDocument()
    expect(screen.getByLabelText('学术质量改进建议')).toHaveTextContent('超长句')
    fireEvent.click(screen.getByRole('button', { name: '下载 评审（Word）' }))
    await waitFor(() => expect(mocks.downloadBlob).toHaveBeenCalledWith('r.docx', expect.any(Blob)))
    expect(mocks.fetchDeliverable).toHaveBeenCalledWith(
      'r1',
      'r.docx',
      undefined,
      registry.content_version,
    )
  })

  it('surfaces download failures', async () => {
    mocks.fetchDeliverable.mockRejectedValue(new Error('网络错误'))
    render(<DeliverablesPanel runId="r1" registry={registry} loading={false} error={null} />)
    fireEvent.click(screen.getByRole('button', { name: /^下载$/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('网络错误')
  })
})

describe('RunTaskSummary', () => {
  it('links a revision back to the preserved original task', () => {
    render(
      <RunTaskSummary
        info={{
          template: template(),
          contract,
          extras: {},
          analysis: null,
          intake: null,
          revision_source: { parent_run_id: 'original', source_version: 'v' },
        }}
      />,
    )
    expect(screen.getByRole('link', { name: '查看原任务' })).toHaveAttribute(
      'href',
      '/runs/original',
    )
  })

  it('names the research whose evidence a derived task reused', () => {
    render(
      <RunTaskSummary
        info={{
          template: template(),
          contract,
          extras: {},
          analysis: null,
          intake: null,
          derived_source: { parent_run_id: 'survey', from_template: 'litReview', template: 'slides' },
        }}
      />,
    )
    expect(screen.getByText(/未重新检索/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看原任务' })).toHaveAttribute('href', '/runs/survey')
  })

  it('links a research continuation back to its parent task', () => {
    render(
      <RunTaskSummary
        info={{
          template: template(),
          contract: { ...contract, papers: [], focus: '' },
          extras: {},
          analysis: null,
          intake: null,
          continuation_source: { parent_run_id: 'parent-run' },
        }}
      />,
    )
    expect(screen.getByText('补充研究')).toBeInTheDocument()
    expect(screen.getByText(/在原任务基础上补充检索与核验/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看原任务' })).toHaveAttribute(
      'href',
      '/runs/parent-run',
    )
  })
  it('shows the review score and intake failures', () => {
    render(
      <RunTaskSummary
        info={{
          template: template(),
          contract,
          extras: { score: 7 },
          analysis: null,
          intake: { papers: [], sections: [], failures: [{ url: 'u', error: '网络不可达' }] },
        }}
      />,
    )
    expect(screen.getByLabelText('评审评分 7 分（满分 10 分）')).toBeInTheDocument()
    expect(screen.getByText(/网络不可达/)).toBeInTheDocument()
  })

  it('states the hyperspectral domain profile and stays quiet without one', () => {
    const info = {
      template: template({ key: 'litReview', title: '文献综述' }),
      contract: { ...contract, template: 'litReview' as const, focus: '' },
      extras: {},
      analysis: null,
      intake: null,
    }
    const { container, rerender } = render(
      <RunTaskSummary info={{ ...info, domain_profile: 'hsi' }} />,
    )
    expect(screen.getByText('领域取证')).toBeInTheDocument()
    expect(
      screen.getByText('高光谱计算成像（规划按该学科口径取证，报告附代码渲染的对照表）'),
    ).toBeInTheDocument()

    // 没有档案的任务不出现这一行；也没有其他可补充的事实时整张卡不渲染。
    rerender(<RunTaskSummary info={{ ...info, domain_profile: null }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing for legacy deep-research runs without a contract', () => {
    const { container } = render(
      <RunTaskSummary
        info={{
          template: template({ key: 'autoResearch' }),
          contract: null,
          extras: {},
          analysis: null,
          intake: null,
        }}
      />,
    )
    expect(container).toBeEmptyDOMElement()
  })
})
