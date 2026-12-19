/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { OtpCodeInput, normalizeOtpDigits } from './OtpCodeInput'

function Harness({
  initial = '',
  disabled = false,
  invalid = false,
  errorText = '',
  onSubmit,
}: {
  initial?: string
  disabled?: boolean
  invalid?: boolean
  errorText?: string
  onSubmit?: (code: string) => void
}) {
  const [code, setCode] = useState(initial)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit?.(code)
      }}
    >
      <label htmlFor="otp-test">6 位验证码</label>
      <OtpCodeInput
        id="otp-test"
        value={code}
        onChange={setCode}
        disabled={disabled}
        invalid={invalid}
        describedBy={errorText ? 'otp-test-err' : undefined}
      />
      {errorText && (
        <p id="otp-test-err" role="alert">
          {errorText}
        </p>
      )}
    </form>
  )
}

function mockSlotRects(container: HTMLElement) {
  const cells = Array.from(container.querySelectorAll<HTMLElement>('.lm-otp-cell'))
  cells.forEach((cell, idx) => {
    const gap = idx >= 3 ? 12 : 0
    const left = idx * 48 + gap
    cell.getBoundingClientRect = () =>
      ({
        left,
        right: left + 40,
        top: 0,
        bottom: 44,
        width: 40,
        height: 44,
        x: left,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect
  })
  return cells
}

describe('normalizeOtpDigits', () => {
  it('strips separators and converts full-width digits to ASCII', () => {
    expect(normalizeOtpDigits('123 456')).toBe('123456')
    expect(normalizeOtpDigits('123-456')).toBe('123456')
    expect(normalizeOtpDigits('１２３－４５６')).toBe('123456')
    expect(normalizeOtpDigits('验证码：１２　３４56！')).toBe('123456')
  })
})

describe('OtpCodeInput', () => {
  it('exposes a single accessible textbox with label, aria-invalid, and aria-describedby', () => {
    const { container } = render(<Harness invalid errorText="请输入 6 位数字验证码" />)
    const boxes = screen.getAllByRole('textbox')
    expect(boxes).toHaveLength(1)
    const input = screen.getByLabelText('6 位验证码')
    expect(input).toBeVisible()
    expect(input).toHaveAttribute('autocomplete', 'one-time-code')
    expect(input).toHaveAttribute('inputmode', 'numeric')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('请输入 6 位数字验证码')
    const cells = container.querySelectorAll('.lm-otp-cell')
    expect(cells).toHaveLength(6)
    expect(cells[3]).toHaveAttribute('data-split', 'true')
    expect(cells[0]).toHaveAttribute('data-invalid', 'true')
    expect(container.querySelector('.lm-otp-cells')).toHaveAttribute('aria-hidden', 'true')
  })

  it('advances slot by slot on typing, does not auto-submit, and steps back on Backspace', async () => {
    const onSubmit = vi.fn()
    const { container } = render(<Harness onSubmit={onSubmit} />)
    const input = screen.getByLabelText('6 位验证码') as HTMLInputElement

    await userEvent.click(input)
    await userEvent.type(input, '123456')
    expect(input).toHaveValue('123456')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(
      Array.from(container.querySelectorAll('.lm-otp-cell')).map((el) => el.textContent),
    ).toEqual(['1', '2', '3', '4', '5', '6'])

    await userEvent.keyboard('{Backspace}')
    expect(input).toHaveValue('12345')
    expect(container.querySelector('.lm-otp-cell[data-active]')).toHaveAttribute('data-slot', '5')

    await userEvent.keyboard('{Backspace}')
    expect(input).toHaveValue('1234')
    expect(container.querySelector('.lm-otp-cell[data-active]')).toHaveAttribute('data-slot', '4')

    await userEvent.keyboard('{Enter}')
    expect(onSubmit).toHaveBeenCalledWith('1234')
  })

  it('supports ArrowLeft, ArrowRight, Home, End, and clicking a middle cell to replace that digit', async () => {
    const { container } = render(<Harness initial="123456" />)
    const cells = mockSlotRects(container)
    const input = screen.getByLabelText('6 位验证码') as HTMLInputElement

    // Click slot 2 ('3') directly and replace it with '9'.
    fireEvent.mouseDown(input, { button: 0, clientX: cells[2].getBoundingClientRect().left + 10 })
    expect(container.querySelector('.lm-otp-cell[data-active]')).toHaveAttribute('data-slot', '2')
    await userEvent.keyboard('9')
    expect(input).toHaveValue('129456')
    expect(container.querySelector('.lm-otp-cell[data-active]')).toHaveAttribute('data-slot', '3')

    // Non-digit keys must not erase the selected digit.
    await userEvent.keyboard('a')
    expect(input).toHaveValue('129456')

    // ArrowLeft, Home, End, ArrowRight navigate across slots.
    await userEvent.keyboard('{ArrowLeft}')
    expect(container.querySelector('.lm-otp-cell[data-active]')).toHaveAttribute('data-slot', '2')
    await userEvent.keyboard('{Home}')
    expect(container.querySelector('.lm-otp-cell[data-active]')).toHaveAttribute('data-slot', '0')
    await userEvent.keyboard('7')
    expect(input).toHaveValue('729456')
    await userEvent.keyboard('{End}')
    expect(container.querySelector('.lm-otp-cell[data-active]')).toHaveAttribute('data-slot', '5')
    await userEvent.keyboard('8')
    expect(input).toHaveValue('729458')
  })

  it('pastes spaced, hyphenated, and full-width codes from any slot', () => {
    const { container } = render(<Harness initial="999999" />)
    const cells = mockSlotRects(container)
    const input = screen.getByLabelText('6 位验证码') as HTMLInputElement

    // Focus middle slot 3 and paste "123 456"
    fireEvent.mouseDown(input, { button: 0, clientX: cells[3].getBoundingClientRect().left + 10 })
    fireEvent.paste(input, { clipboardData: { getData: () => '123 456' } })
    expect(input).toHaveValue('123456')

    // Focus slot 4 and paste "654-321"
    fireEvent.mouseDown(input, { button: 0, clientX: cells[4].getBoundingClientRect().left + 10 })
    fireEvent.paste(input, { clipboardData: { getData: () => '654-321' } })
    expect(input).toHaveValue('654321')

    // Focus slot 1 and paste full-width "１２３－４５６"
    fireEvent.mouseDown(input, { button: 0, clientX: cells[1].getBoundingClientRect().left + 10 })
    fireEvent.paste(input, { clipboardData: { getData: () => '１２３－４５６' } })
    expect(input).toHaveValue('123456')
  })

  it('handles Chinese IME composition without duplicating or dropping digits', () => {
    render(<Harness initial="12" />)
    const input = screen.getByLabelText('6 位验证码') as HTMLInputElement

    fireEvent.focus(input)
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: '12３' } })
    fireEvent.compositionEnd(input, { target: { value: '12３' } })
    expect(input).toHaveValue('123')

    // A trailing duplicate change event after compositionend (Firefox/Safari order) is idempotent.
    fireEvent.change(input, { target: { value: '123' } })
    expect(input).toHaveValue('123')
  })

  it('reflects disabled state on both input and visual cells', () => {
    const { container } = render(<Harness initial="12" disabled />)
    expect(screen.getByLabelText('6 位验证码')).toBeDisabled()
    container.querySelectorAll('.lm-otp-cell').forEach((cell) => {
      expect(cell).toHaveAttribute('data-disabled', 'true')
    })
  })
})
