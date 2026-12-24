/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from './i18n'
import { Inventory, TASK_WINDOW_THRESHOLD } from './Inventory'

function makeEntries(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    kind: 'tasks',
    scope: 'task_scheduler',
    id: `\\Task\\Job-${i}`,
    name: `Job-${i}`,
    ts: 1_700_000_000_000,
    detail: JSON.stringify({
      enabled: true,
      state: 'ready',
      lastRun: 1_700_000_000_000,
      nextRun: 1_700_003_600_000,
      lastResult: 0,
      missedRuns: 0,
    }),
  }))
}

const mockQuery = vi.fn()
const mockApi = { query: mockQuery }

vi.mock('./state', async (original) => {
  const actual = await original<typeof import('./state')>()
  return {
    ...actual,
    useApp: () => ({ api: mockApi, version: 1 }),
  }
})

function mockMatchMedia(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

describe('Inventory single-layout mount, pre-parsed details, and task windowing', () => {
  const origMatchMedia = window.matchMedia

  afterEach(() => {
    mockQuery.mockReset()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: origMatchMedia,
    })
  })

  it('mounts only desktop table on wide screens and parses each task detail JSON once', async () => {
    mockMatchMedia(false)
    const entries = makeEntries(10)
    mockQuery
      .mockResolvedValueOnce(entries)
      .mockResolvedValueOnce([{ kind: 'tasks', scope: 'task_scheduler', ts: 1, last_success: 1, error_code: '' }])
      .mockResolvedValueOnce([])

    const parseSpy = vi.spyOn(JSON, 'parse')
    try {
      const { container, rerender } = render(
        <I18nProvider>
          <Inventory collector="host-1" />
        </I18nProvider>,
      )

      await waitFor(() => expect(screen.getByText('Job-0')).toBeVisible())
      expect(container.querySelector('.inventory-task-table')).not.toBeNull()
      expect(container.querySelector('.inventory-task-cards')).toBeNull()
      expect(parseSpy).toHaveBeenCalledTimes(10)

      // Re-rendering with the same fetched entries does NOT re-run JSON.parse.
      rerender(
        <I18nProvider>
          <Inventory collector="host-1" />
        </I18nProvider>,
      )
      expect(parseSpy).toHaveBeenCalledTimes(10)
    } finally {
      parseSpy.mockRestore()
    }
  })

  it('mounts only mobile cards on narrow screens without duplicate desktop table nodes', async () => {
    mockMatchMedia(true)
    const entries = makeEntries(4)
    mockQuery
      .mockResolvedValueOnce(entries)
      .mockResolvedValueOnce([{ kind: 'tasks', scope: 'task_scheduler', ts: 1, last_success: 1, error_code: '' }])
      .mockResolvedValueOnce([])

    const { container } = render(
      <I18nProvider>
        <Inventory collector="host-2" />
      </I18nProvider>,
    )

    await waitFor(() => expect(screen.getByText('Job-0')).toBeVisible())
    expect(container.querySelector('.inventory-task-cards')).not.toBeNull()
    expect(container.querySelector('.inventory-task-table')).toBeNull()
  })

  it('window-virtualizes task lists exceeding TASK_WINDOW_THRESHOLD rows', async () => {
    mockMatchMedia(false)
    const entries = makeEntries(TASK_WINDOW_THRESHOLD + 120)
    mockQuery
      .mockResolvedValueOnce(entries)
      .mockResolvedValueOnce([{ kind: 'tasks', scope: 'task_scheduler', ts: 1, last_success: 1, error_code: '' }])
      .mockResolvedValueOnce([])

    const { container } = render(
      <I18nProvider>
        <Inventory collector="host-3" />
      </I18nProvider>,
    )

    await waitFor(() => expect(screen.getByText('Job-0')).toBeVisible())
    const wrap = container.querySelector('.inventory-task-table')!
    expect(wrap).toHaveAttribute('data-virtualized', '1')
    const renderedRows = wrap.querySelectorAll('tbody tr:not([aria-hidden="true"])')
    expect(renderedRows.length).toBeGreaterThan(0)
    expect(renderedRows.length).toBeLessThan(entries.length)
  })

  it('commits the latest scrollTop across rapid scroll events and resets scroll when collector changes', async () => {
    mockMatchMedia(false)
    const entriesA = makeEntries(TASK_WINDOW_THRESHOLD + 120)
    const entriesB = makeEntries(TASK_WINDOW_THRESHOLD + 120)
    mockQuery
      .mockResolvedValueOnce(entriesA)
      .mockResolvedValueOnce([{ kind: 'tasks', scope: 'task_scheduler', ts: 1, last_success: 1, error_code: '' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(entriesB)
      .mockResolvedValueOnce([{ kind: 'tasks', scope: 'task_scheduler', ts: 2, last_success: 2, error_code: '' }])
      .mockResolvedValueOnce([])

    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    try {
      const { container, rerender } = render(
        <I18nProvider>
          <Inventory collector="host-a" />
        </I18nProvider>,
      )

      await waitFor(() => expect(screen.getByText('Job-0')).toBeVisible())
      const wrap = container.querySelector('.inventory-task-table') as HTMLDivElement
      expect(wrap).toBeTruthy()

      // Simulate rapid fling scroll events inside the same frame: final scrollTop must win.
      act(() => {
        wrap.scrollTop = 200
        fireEvent.scroll(wrap)
        wrap.scrollTop = 1800
        fireEvent.scroll(wrap)
        wrap.scrollTop = 12000
        fireEvent.scroll(wrap)
      })
      expect(rafQueue).toHaveLength(1)

      act(() => {
        rafQueue.shift()?.(performance.now())
      })
      expect(screen.getByText(`Job-${entriesA.length - 1}`)).toBeVisible()
      expect(screen.queryByText('Job-0')).not.toBeInTheDocument()

      // Switching collector resets both DOM scrollTop and virtual window back to top.
      rerender(
        <I18nProvider>
          <Inventory collector="host-b" />
        </I18nProvider>,
      )
      await waitFor(() => expect(screen.getByText('Job-0')).toBeVisible())
      expect((container.querySelector('.inventory-task-table') as HTMLDivElement).scrollTop).toBe(0)
    } finally {
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
    }
  })
})
