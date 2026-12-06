/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SelectEnhancer } from './SelectEnhancer'
import { Dialog } from './parts'

function Harness({ initial = 'none', onPicked }: { initial?: string; onPicked?: (v: string) => void }) {
  const [val, setVal] = useState(initial)
  return (
    <>
      <SelectEnhancer />
      <label>
        分组方式
        <select
          value={val}
          onChange={(e) => {
            setVal(e.target.value)
            onPicked?.(e.target.value)
          }}
        >
          <option value="none">分组：无</option>
          <option value="role">分组：角色</option>
          <option value="disabled" disabled>
            禁用项
          </option>
          <optgroup label="更多">
            <option value="kind">分组：类型</option>
            <option value="host">分组：主机</option>
          </optgroup>
        </select>
      </label>
      <output data-testid="value">{val}</output>
    </>
  )
}

describe('SelectEnhancer custom dropdown popover', () => {
  it('opens on mousedown, prevents native popup, picks option, and toggles closed', () => {
    const onPicked = vi.fn()
    render(<Harness onPicked={onPicked} />)
    const select = screen.getByLabelText('分组方式') as HTMLSelectElement

    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
    act(() => {
      select.dispatchEvent(down)
    })
    expect(down.defaultPrevented).toBe(true)
    expect(select.dataset.selectOpen).toBe('true')
    const listbox = screen.getByRole('listbox')
    expect(listbox).toBeInTheDocument()
    expect(within(listbox).getByText('更多')).toBeInTheDocument()

    const opt = within(listbox).getByRole('option', { name: '分组：类型' })
    fireEvent.click(opt)

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(select.dataset.selectOpen).toBeUndefined()
    expect(screen.getByTestId('value')).toHaveTextContent('kind')
    expect(select.value).toBe('kind')
    expect(onPicked).toHaveBeenCalledWith('kind')

    // Reopen then click trigger again toggles closed.
    fireEvent.mouseDown(select, { button: 0 })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    fireEvent.mouseDown(select, { button: 0 })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('supports keyboard navigation skipping disabled options and typeahead', () => {
    render(<Harness initial="role" />)
    const select = screen.getByLabelText('分组方式') as HTMLSelectElement
    select.focus()

    // ArrowDown opens and advances past disabled option straight to "kind".
    fireEvent.keyDown(select, { key: 'ArrowDown' })
    const listbox = screen.getByRole('listbox')
    expect(listbox).toBeInTheDocument()
    expect(within(listbox).getByRole('option', { name: '分组：类型' })).toHaveAttribute('data-active', 'true')

    // End jumps to last enabled option ("host"), Enter commits.
    fireEvent.keyDown(window, { key: 'End' })
    expect(within(listbox).getByRole('option', { name: '分组：主机' })).toHaveAttribute('data-active', 'true')
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(screen.getByTestId('value')).toHaveTextContent('host')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('consumes Escape without closing a surrounding Dialog', () => {
    const closeDialog = vi.fn()
    render(
      <>
        <SelectEnhancer />
        <Dialog title="测试弹窗" close={closeDialog}>
          <select aria-label="排序">
            <option value="a">选项 A</option>
            <option value="b">选项 B</option>
          </select>
        </Dialog>
      </>,
    )
    const select = screen.getByLabelText('排序')
    fireEvent.mouseDown(select, { button: 0 })
    expect(screen.getByRole('listbox')).toBeInTheDocument()

    // First Escape closes only the dropdown, NOT the dialog.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(closeDialog).not.toHaveBeenCalled()

    // Second Escape closes the dialog.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(closeDialog).toHaveBeenCalledTimes(1)
  })

  it('stays compatible with userEvent.selectOptions', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const select = screen.getByLabelText('分组方式')
    await user.selectOptions(select, 'host')
    expect(screen.getByTestId('value')).toHaveTextContent('host')
  })
})
