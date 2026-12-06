import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import DeliverablesPanel from './DeliverablesPanel'
import { webcrypto } from 'node:crypto'

const getDeliverables = vi.hoisted(() => vi.fn())
const createRenderOperation = vi.hoisted(() => vi.fn())
vi.mock('../api/client', async () => ({
  ...(await vi.importActual('../api/client')),
  getDeliverables,
  createRenderOperation,
}))

it('creates an unpublished bundle only after an explicit action', async () => {
  vi.stubGlobal('crypto', webcrypto)
  localStorage.clear()
  createRenderOperation.mockImplementation(async (_run, request) => ({
    id: 'operation',
    operation_id: 'operation',
    kind: 'bundle',
    run_id: 'run-1',
    request_id: request.request_id,
    status: 'done',
    content_version: 'new',
  }))
  const registry = { content_version: 'new' }
  getDeliverables.mockResolvedValue(registry)
  const onUpdated = vi.fn()
  render(
    <DeliverablesPanel
      runId="run-1"
      registry={undefined}
      loading={false}
      error={Object.assign(new Error('此任务尚无已发布的交付版本。'), { code: 'delivery_unpublished' })}
      onUpdated={onUpdated}
    />,
  )
  expect(getDeliverables).not.toHaveBeenCalled()
  expect(createRenderOperation).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '生成交付物' }))
  await waitFor(() =>
    expect(getDeliverables).toHaveBeenCalledWith('run-1', expect.any(AbortSignal), undefined, 'new'),
  )
  expect(onUpdated).toHaveBeenCalledWith(registry)
})

it('retries a failed manifest read without creating a render job', () => {
  createRenderOperation.mockClear()
  const onReload = vi.fn()
  render(<DeliverablesPanel runId="run-2" registry={undefined} loading={false}
    error={new Error('读取清单失败')} onReload={onReload} onUpdated={vi.fn()} />)
  expect(screen.queryByRole('button', { name: '生成交付物' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重新读取交付清单' }))
  expect(onReload).toHaveBeenCalledOnce()
  expect(createRenderOperation).not.toHaveBeenCalled()
})
