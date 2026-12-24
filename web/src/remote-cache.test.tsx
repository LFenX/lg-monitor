/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API } from './api'

vi.mock('./state', async (original) => ({
  ...(await original<typeof import('./state')>()),
  keepsSnapshot: () => true,
}))

import { usePrefetchRemote, useRemoteBoard, useRemoteSummaries } from './remote-cache'
import { AppEnvContext, AppLiveContext } from './state'
import type { AppEnvState, AppLiveState } from './state'
import type { LANOutgoing, LANRemoteBoard } from './types'

function makeRemoteBoard(id: string, name: string, down = 0): LANRemoteBoard {
  return {
    id,
    address: 'https://192.0.2.10:7445',
    ownerName: 'Alice',
    ownerAvatar: '',
    fetchedAt: 1_000_000,
    board: {
      id: 'main',
      name,
      description: '',
      monitors: [],
      url: '/#/boards/main',
      items: [],
      unassigned: [],
      summary: {
        services: 2,
        children: 0,
        up: 2 - down,
        down,
        unknown: 0,
        uptime: 100,
        state: down > 0 ? 'down' : 'up',
      },
    },
  }
}

function Providers({ api, manualRefresh = 0, children }: { api: API; manualRefresh?: number; children: React.ReactNode }) {
  const env: AppEnvState = {
    api,
    scope: 'config',
    guest: false,
    theme: 'light',
    now: () => 1_000_000,
    refresh: () => {},
    showProfile: () => {},
    subscribeLive: () => () => {},
  }
  const live: AppLiveState = {
    status: 'connected',
    error: '',
    updated: 0,
    version: 0,
    pulse: 0,
    manualRefresh,
    dashboardChanges: {},
    staleSince: 0,
  }
  return (
    <AppEnvContext.Provider value={env}>
      <AppLiveContext.Provider value={live}>{children}</AppLiveContext.Provider>
    </AppEnvContext.Provider>
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('remote-cache performance optimizations', () => {
  it('skips localStorage.setItem and subscriber notifications on 304 identity match', async () => {
    vi.useFakeTimers()
    const payload = makeRemoteBoard('r-304', 'Ops')
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match']
      if (inm === 'W/"r-304"') return new Response(null, { status: 304 })
      return new Response(JSON.stringify(payload), { headers: { ETag: 'W/"r-304"' } })
    })
    const api = new API('fake-token', fetcher)
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')

    let summaryRenders = 0
    let boardRenders = 0
    function SummaryReader() {
      summaryRenders++
      const map = useRemoteSummaries(['r-304'])
      return <span data-testid="sum">{map.get('r-304')?.board?.board.summary.services ?? -1}</span>
    }
    function BoardReader() {
      boardRenders++
      const copy = useRemoteBoard('r-304')
      return <span data-testid="board">{copy.board?.board.name || ''}</span>
    }

    render(
      <Providers api={api}>
        <SummaryReader />
        <BoardReader />
      </Providers>,
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    const setItemAfterFirst = setItemSpy.mock.calls.filter(([k]) => k === 'lgmon-remote-r-304').length
    expect(setItemAfterFirst).toBe(1)
    const summaryRendersAfterFirst = summaryRenders
    const boardRendersAfterFirst = boardRenders

    // Next 5s poll hits 304 -> API returns the EXACT same object reference -> NO localStorage.setItem and NO re-renders!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(setItemSpy.mock.calls.filter(([k]) => k === 'lgmon-remote-r-304').length).toBe(1)
    expect(summaryRenders).toBe(summaryRendersAfterFirst)
    expect(boardRenders).toBe(boardRendersAfterFirst)
  })

  it('caches localStorage disk misses in memory and memoizes useRemoteSummaries Map reference', async () => {
    const api = new API('fake-token', vi.fn(async () => Response.json(makeRemoteBoard('x', 'X'))))
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem')
    const maps: Map<string, unknown>[] = []

    function Reader({ extra }: { extra: number }) {
      const map = useRemoteSummaries(['missing-1', 'missing-2'])
      maps.push(map)
      return <span>{extra}</span>
    }

    const view = render(
      <Providers api={api}>
        <Reader extra={0} />
      </Providers>,
    )
    const readsOnMount = getItemSpy.mock.calls.filter(([k]) => String(k).startsWith('lgmon-remote-missing-')).length
    expect(readsOnMount).toBe(2)

    // Re-rendering with unchanged cache version neither hits localStorage again nor allocates a new Map.
    view.rerender(
      <Providers api={api}>
        <Reader extra={1} />
      </Providers>,
    )
    const readsAfterRerender = getItemSpy.mock.calls.filter(([k]) => String(k).startsWith('lgmon-remote-missing-')).length
    expect(readsAfterRerender).toBe(2)
    expect(maps[1]).toBe(maps[0])
  })

  it('batches notify() once per usePrefetchRemote wave across multiple boards', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const id = String(input).split('/').pop()!
      return Response.json(makeRemoteBoard(id, 'Board ' + id))
    })
    const api = new API('fake-token', fetcher)
    const ids = ['b1', 'b2', 'b3', 'b4']
    const items: LANOutgoing[] = ids.map((id) => ({
      id,
      address: 'https://192.0.2.10:7445',
      ownerName: 'Alice',
      fingerprint: 'F'.repeat(64),
      boardId: 'main',
      boardName: 'Board ' + id,
      code: '000 000',
      status: 'approved',
      createdAt: 1_000,
    }))
    let summaryRenders = 0
    let populated = 0

    function Host() {
      usePrefetchRemote(items)
      const map = useRemoteSummaries(ids)
      summaryRenders++
      populated = [...map.values()].filter((entry) => !!entry.board).length
      return null
    }

    render(
      <Providers api={api}>
        <Host />
      </Providers>,
    )
    const rendersAtMount = summaryRenders
    // usePrefetchRemote defers its wave by 250ms before starting workers.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(fetcher).toHaveBeenCalledTimes(4)
    expect(populated).toBe(4)
    // All 4 fetched boards produced ONE batched notification instead of 4 separate re-renders!
    expect(summaryRenders).toBe(rendersAtMount + 1)
  })

  it('shares one ref-counted poller across concurrent useRemoteBoard callers and skips polling when pollIntervalMs is 0', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn(async () => Response.json(makeRemoteBoard('shared-1', 'Shared')))
    const api = new API('fake-token', fetcher)

    function ServiceOnly() {
      useRemoteBoard('shared-1', { pollIntervalMs: 0 })
      return null
    }
    function BoardAndService() {
      useRemoteBoard('shared-1')
      useRemoteBoard('shared-1', { pollIntervalMs: 0 })
      return null
    }

    // Service-only mount with pollIntervalMs: 0 fetches once and NEVER polls every 5s.
    const view1 = render(
      <Providers api={api}>
        <ServiceOnly />
      </Providers>,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    view1.unmount()

    // Two concurrent mounts for the same board ID share ONE initial fetch and ONE 5s timer.
    fetcher.mockClear()
    const api2 = new API('fake-token-2', fetcher)
    const view2 = render(
      <Providers api={api2}>
        <BoardAndService />
      </Providers>,
    )
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(fetcher).toHaveBeenCalledTimes(2)
    view2.unmount()
  })
})
