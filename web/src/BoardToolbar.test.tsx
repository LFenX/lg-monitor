/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { BoardToolbar, defaultBoardFilter } from './BoardToolbar'
import type { BoardFilterState, ServiceGroup } from './BoardToolbar'
import { SelectEnhancer } from './SelectEnhancer'
import type { BoardView, Monitor } from './types'

function makeMonitor(id: string, name: string, extra: Partial<Monitor> = {}): Monitor {
  return {
    id,
    name,
    watching: ['端口 3000'],
    state: 'up',
    beatSlots: [],
    overall: 'up',
    hosts: [{ collectorId: 'fake-host', hostname: '测试主机', state: 'up', reason: '正常', ts: 1 }],
    rules: [],
    firing: 0,
    beats: [],
    uptime: 100,
    latencyMs: 10,
    kind: 'port',
    children: [],
    depth: 0,
    boards: [],
    ...extra,
  }
}

function makeBoard(items: Monitor[]): BoardView {
  return {
    id: 'main',
    name: '测试面板',
    description: '',
    monitors: items.filter((item) => !item.depth).map((item) => item.id),
    summary: { services: 2, children: 1, up: 2, down: 1, unknown: 0, uptime: 95, state: 'down' },
    url: 'http://fake/#/boards/main',
    items,
    unassigned: [],
  }
}

function Harness({ groups, showExpand = true }: { groups: ServiceGroup[]; showExpand?: boolean }) {
  const [state, setState] = useState<BoardFilterState>(defaultBoardFilter)
  const items = groups.flatMap((g) => [g.item, ...g.below])
  return (
    <>
      <SelectEnhancer />
      <BoardToolbar
        board={makeBoard(items)}
        groups={groups}
        state={state}
        onChange={(patch) => setState((prev) => ({ ...prev, ...patch }))}
        pins={new Set()}
        left={<div data-testid="view-slot">views</div>}
        showExpand={showExpand}
        onExpandAll={vi.fn()}
        onCollapseAll={vi.fn()}
      />
    </>
  )
}

describe('BoardToolbar unified Display popover', () => {
  const parentUp = makeMonitor('web', '主站', { kind: 'url', children: ['worker'] })
  const childDown = makeMonitor('worker', 'Worker', { kind: 'process', state: 'down', overall: 'down', depth: 1 })
  const healthy = makeMonitor('db', '数据库', { kind: 'port' })

  it('shows contextual down pill only when failing groups exist and hides active strip in default state', () => {
    const { rerender } = render(<Harness groups={[{ item: healthy, below: [] }]} />)
    expect(screen.getByTestId('view-slot')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /异常/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '当前已启用筛选' })).not.toBeInTheDocument()

    rerender(
      <Harness
        groups={[
          { item: parentUp, below: [childDown] },
          { item: healthy, below: [] },
        ]}
      />,
    )
    expect(screen.getByRole('button', { name: /异常/ })).toHaveTextContent('异常1')
  })

  it('keeps Display popover open while choosing a SelectEnhancer option, shows active chip, and dismisses sequentially on Escape', () => {
    render(
      <Harness
        groups={[
          { item: parentUp, below: [childDown] },
          { item: healthy, below: [] },
        ]}
      />,
    )

    const trigger = screen.getByRole('button', { name: '筛选与显示选项' })
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: '筛选与显示选项' })
    expect(dialog).toBeInTheDocument()

    const groupSelect = within(dialog).getByLabelText('分组方式') as HTMLSelectElement
    fireEvent.mouseDown(groupSelect, { button: 0 })
    const listbox = screen.getByRole('listbox')
    expect(listbox).toBeInTheDocument()

    // Picking an option inside portaled .lm-select-pop must not close .lm-bdisp-pop.
    fireEvent.mouseDown(within(listbox).getByRole('option', { name: '类型' }), { button: 0 })
    fireEvent.click(within(listbox).getByRole('option', { name: '类型' }))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '筛选与显示选项' })).toBeInTheDocument()
    expect(trigger).toHaveTextContent('1')

    const activeRegion = screen.getByRole('region', { name: '当前已启用筛选' })
    const chip = within(activeRegion).getByRole('button', { name: '分组：类型' })
    expect(chip).toBeInTheDocument()

    // Reopen select inside popover: 1st Escape closes only listbox, 2nd Escape closes popover.
    fireEvent.mouseDown(groupSelect, { button: 0 })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '筛选与显示选项' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '筛选与显示选项' })).not.toBeInTheDocument()

    // Dismissing the active chip restores default empty active strip.
    fireEvent.click(chip)
    expect(screen.queryByRole('region', { name: '当前已启用筛选' })).not.toBeInTheDocument()
  })
})
