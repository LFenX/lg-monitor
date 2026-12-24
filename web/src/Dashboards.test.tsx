/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { API } from './api'
import { Dashboards } from './Dashboards'
import { AppEnvContext, AppLiveContext, AppNavContext } from './state'
import type { AppEnvState, AppLiveState, AppNavState } from './state'

vi.mock('./Chart', () => ({ Chart: ({ title }: { title: string }) => <div role="img" aria-label={title} /> }))

function Providers({ api, children }: { api: API; children: React.ReactNode }) {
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
  const nav: AppNavState = {
    boardList: [],
    boardsLoaded: true,
    monitors: [],
    monitorsLoaded: true,
    remoteBoards: [],
    cloudDevices: [],
    boards: [{ id: 'ops', title: 'Ops Board', file: 'ops.yaml', version: 'v1', panelCount: 2, error: null, description: '' }],
  }
  const live: AppLiveState = {
    data: {
      collectors: [],
      targets: [],
      definitions: [],
      alerts: [],
      notifiers: {},
      summaries: [],
      pause: { paused: false, startedAt: null, until: null, reason: null, by: null, suppressed: null },
      ruleErrors: [],
    },
    status: 'connected',
    error: '',
    updated: 1,
    version: 1,
    pulse: 1,
    manualRefresh: 0,
    dashboardChanges: {},
    staleSince: 0,
  }
  return (
    <AppEnvContext.Provider value={env}>
      <AppNavContext.Provider value={nav}>
        <AppLiveContext.Provider value={live}>{children}</AppLiveContext.Provider>
      </AppNavContext.Provider>
    </AppEnvContext.Provider>
  )
}

describe('Dashboards batch panel fallback', () => {
  it('fetches omitted panels individually when POST /dashboards/:id/panels/data returns a partial batch', async () => {
    const requestedPaths: string[] = []
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace('/api/v1', '')
      requestedPaths.push((init?.method || 'GET').toUpperCase() + ' ' + path)
      if (path === '/dashboards/ops') {
        return Response.json({
          id: 'ops',
          title: 'Ops Board',
          description: '',
          defaultRange: '1h',
          refresh: '30s',
          version: 'v1',
          panels: [
            { id: 'p1', type: 'stat', title: 'Panel One', query: 'SELECT 1', width: 6, parameters: [] },
            { id: 'p2', type: 'stat', title: 'Panel Two', query: 'SELECT 2', width: 6, parameters: [] },
          ],
        })
      }
      if (path.startsWith('/dashboards/ops/panels/data') && init?.method === 'POST') {
        // Partial batch response: returns ONLY p1, omitting p2.
        return Response.json({
          version: 'v1',
          panels: {
            p1: {
              panelId: 'p1',
              version: 'v1',
              columns: ['value'],
              rows: [[111]],
              truncated: false,
            },
          },
        })
      }
      if (path.startsWith('/dashboards/ops/panels/p2/data')) {
        return Response.json({
          panelId: 'p2',
          version: 'v1',
          columns: ['value'],
          rows: [[222]],
          truncated: false,
        })
      }
      return Response.json({})
    })

    const api = new API('fake-token', fetcher)
    render(
      <Providers api={api}>
        <Dashboards id="ops" />
      </Providers>,
    )

    expect(await screen.findByText('111')).toBeVisible()
    // Missing p2 MUST be fetched individually and rendered instead of staying stuck in loading state!
    expect(await screen.findByText('222')).toBeVisible()
    await waitFor(() => {
      expect(requestedPaths.some((entry) => entry.startsWith('POST /dashboards/ops/panels/data'))).toBe(true)
      expect(requestedPaths.some((entry) => entry.startsWith('GET /dashboards/ops/panels/p2/data'))).toBe(true)
    })
    // p1 was already served by the batch response and must NOT be re-fetched individually.
    expect(requestedPaths.some((entry) => entry.startsWith('GET /dashboards/ops/panels/p1/data'))).toBe(false)
  })
})
