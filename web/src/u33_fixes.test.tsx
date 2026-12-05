/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { durationMillis } from './Dashboards'
import { ErrorBoundary } from './ErrorBoundary'
import { I18nProvider } from './i18n'
import { Dialog } from './parts'
import { Donut } from './Viz'

function Boom({ explode }: { explode: boolean }) {
  if (explode) throw new Error('boom-test')
  return <div>recovered</div>
}

describe('U33-11 regression fixes', () => {
  it('clamps durationMillis to at least 1000ms and defaults empty strings to 30s', () => {
    expect(durationMillis('')).toBe(30000)
    expect(durationMillis('invalid')).toBe(30000)
    expect(durationMillis('0s')).toBe(30000)
    expect(durationMillis('50ms')).toBe(1000)
    expect(durationMillis('15s')).toBe(15000)
    expect(durationMillis('2m')).toBe(120000)
  })

  it('catches render errors in ErrorBoundary and resets on key change', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const { rerender } = render(
        <ErrorBoundary resetKey="a">
          <Boom explode />
        </ErrorBoundary>,
      )
      expect(screen.getByRole('alert')).toHaveTextContent('boom-test')
      rerender(
        <ErrorBoundary resetKey="b">
          <Boom explode={false} />
        </ErrorBoundary>,
      )
      expect(screen.getByText('recovered')).toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('closes only the topmost nested Dialog on Escape', () => {
    const outer = vi.fn()
    const inner = vi.fn()
    const { rerender } = render(
      <I18nProvider>
        <Dialog title="Outer" close={outer}>
          <Dialog title="Inner" close={inner}>
            body
          </Dialog>
        </Dialog>
      </I18nProvider>,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).toHaveBeenCalledTimes(0)

    rerender(
      <I18nProvider>
        <Dialog title="Outer" close={outer}>
          body
        </Dialog>
      </I18nProvider>,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(outer).toHaveBeenCalledTimes(1)
  })

  it('aligns Donut legend colors with positive slices when zero rows appear first', () => {
    const { container } = render(
      <Donut
        label="test"
        rows={[
          ['zero', 0],
          ['alpha', 30],
          ['beta', 70],
        ]}
      />,
    )
    const dots = [...container.querySelectorAll<HTMLElement>('.viz-legend li i')].map(
      (el) => el.style.background,
    )
    const circles = [...container.querySelectorAll('svg circle')].slice(1).map((el) => el.getAttribute('stroke'))
    expect(dots[0]).toBe('var(--track)')
    expect(dots[1]).toBe(circles[0])
    expect(dots[2]).toBe(circles[1])
  })
})
