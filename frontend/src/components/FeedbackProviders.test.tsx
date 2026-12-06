import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { ToastProvider, useToast } from './ToastProvider'
import { ConfirmProvider, useConfirm } from './ConfirmDialog'
import { useState } from 'react'

function ToastHarness() {
  const toast = useToast()
  const [count, setCount] = useState(0)
  return (
    <>
      <button
        type="button"
        onClick={() => toast.show({ tone: 'success', title: '保存成功', detail: '已写入配置', duration: 0 })}
      >
        触发提示
      </button>
      <button
        type="button"
        onClick={() => {
          const next = count + 1
          setCount(next)
          toast.show({
            tone: next === 5 ? 'error' : 'info',
            title: `提示-${next}`,
            duration: 1200,
          })
        }}
      >
        推入排队提示
      </button>
    </>
  )
}

function ConfirmHarness() {
  const confirm = useConfirm()
  const [result, setResult] = useState('idle')
  return (
    <>
      <button
        type="button"
        onClick={() => {
          void confirm({
            title: '确认删除？',
            message: '此操作不可撤销。',
            confirmLabel: '删除',
            tone: 'danger',
          }).then((ok) => setResult(ok ? 'confirmed' : 'cancelled'))
        }}
      >
        打开确认
      </button>
      <output data-testid="confirm-result">{result}</output>
    </>
  )
}

describe('ToastProvider & ConfirmProvider', () => {
  it('显示并可手动关闭 Toast 提示', async () => {
    const user = userEvent.setup()
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    )

    await user.click(screen.getByRole('button', { name: '触发提示' }))
    expect(screen.getByText('保存成功')).toBeInTheDocument()
    expect(screen.getByText('已写入配置')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭提示' }))
    await waitFor(() => expect(screen.queryByText('保存成功')).not.toBeInTheDocument())
  })

  it('ConfirmDialog 支持确认、取消与 Esc 键取消', async () => {
    const user = userEvent.setup()
    render(
      <ConfirmProvider>
        <ConfirmHarness />
      </ConfirmProvider>,
    )

    await user.click(screen.getByRole('button', { name: '打开确认' }))
    expect(screen.getByRole('alertdialog', { name: '确认删除？' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.getByTestId('confirm-result')).toHaveTextContent('confirmed'))

    await user.click(screen.getByRole('button', { name: '打开确认' }))
    expect(screen.getByRole('alertdialog', { name: '确认删除？' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByTestId('confirm-result')).toHaveTextContent('cancelled'))
  })

  it('不嵌套 aria-live，并保持最多 4 条队列上限且清理被挤出条目的计时器', async () => {
    const user = userEvent.setup()
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>,
    )

    const region = screen.getByRole('region', { name: '操作提示' })
    expect(region).not.toHaveAttribute('aria-live')

    const pushBtn = screen.getByRole('button', { name: '推入排队提示' })
    await user.click(pushBtn)
    const firstToast = screen.getByText('提示-1').closest('.toast-item') as HTMLElement
    expect(firstToast).toHaveAttribute('role', 'status')
    expect(firstToast).not.toHaveAttribute('aria-live')

    // 悬停暂停第 1 条后再推入 4 条，第 1 条被挤出且总计只保留 4 条
    fireEvent.mouseEnter(firstToast)
    await user.click(pushBtn)
    await user.click(pushBtn)
    await user.click(pushBtn)
    await user.click(pushBtn)

    expect(screen.queryByText('提示-1')).not.toBeInTheDocument()
    expect(screen.getByText('提示-2')).toBeInTheDocument()
    expect(screen.getByText('提示-5')).toBeInTheDocument()
    expect(document.querySelectorAll('.toast-item')).toHaveLength(4)
    const fifthToast = screen.getByText('提示-5').closest('.toast-item') as HTMLElement
    expect(fifthToast).toHaveAttribute('role', 'alert')
    expect(fifthToast).not.toHaveAttribute('aria-live')
  })
})
