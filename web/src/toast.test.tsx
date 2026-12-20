/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider, useToast } from './toast'
import { minutesUntilTomorrowNine } from './NotificationBell'

function Trigger() {
  const toast = useToast()
  return (
    <div>
      <button onClick={() => toast.success('one')}>add-1</button>
      <button onClick={() => toast.info('two')}>add-2</button>
      <button onClick={() => toast.warn('three')}>add-3</button>
      <button onClick={() => toast.error('four', 'detail-4')}>add-4</button>
    </div>
  )
}

describe('ToastProvider & NotificationBell helpers', () => {
  it('caps visible toasts at 3 and supports dismissing', () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByText('add-1'))
    fireEvent.click(screen.getByText('add-2'))
    fireEvent.click(screen.getByText('add-3'))
    fireEvent.click(screen.getByText('add-4'))

    expect(screen.queryByText('one')).not.toBeInTheDocument()
    expect(screen.getByText('two')).toBeInTheDocument()
    expect(screen.getByText('three')).toBeInTheDocument()
    expect(screen.getByText('four')).toBeInTheDocument()
    expect(screen.getByText('detail-4')).toBeInTheDocument()

    const closes = screen.getAllByRole('button', { name: '关闭提示' })
    fireEvent.click(closes[0])
    expect(screen.queryByText('two')).not.toBeInTheDocument()
  })

  it('invokes toast action button and dismisses the toast', () => {
    const spy = vi.fn()
    function ActionDemo() {
      const toast = useToast()
      return (
        <button onClick={() => toast.info('with-action', undefined, { label: '撤销', onClick: spy })}>
          go
        </button>
      )
    }
    render(
      <ToastProvider>
        <ActionDemo />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByText('go'))
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    expect(spy).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('with-action')).not.toBeInTheDocument()
  })

  it('computes minutes until next 09:00 cleanly', () => {
    const evening = new Date(2026, 5, 1, 22, 0, 0, 0).getTime()
    expect(minutesUntilTomorrowNine(evening)).toBe('660m')
    const morning = new Date(2026, 5, 1, 8, 0, 0, 0).getTime()
    expect(minutesUntilTomorrowNine(morning)).toBe('60m')
  })

  it('re-parents a toast to document.body when triggered in the same batch that unmounts a <dialog open>', () => {
    function DialogBatchDemo() {
      const [open, setOpen] = useState(true)
      const toast = useToast()
      return (
        <div>
          {open && (
            <dialog open>
              <button
                onClick={() => {
                  setOpen(false)
                  toast.success('saved-after-close')
                }}
              >
                submit-and-close
              </button>
            </dialog>
          )}
        </div>
      )
    }

    render(
      <ToastProvider>
        <DialogBatchDemo />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByText('submit-and-close'))
    const toastNode = screen.getByText('saved-after-close')
    expect(toastNode).toBeInTheDocument()
    expect(document.body.contains(toastNode)).toBe(true)
    expect(toastNode.closest('dialog')).toBeNull()
  })
})
