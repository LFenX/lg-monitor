/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { buildBoardMarkdown, defaultBoardFilter, filterAndSortGroups } from './BoardToolbar'
import { I18nProvider, type Translate } from './i18n'
import { en } from './locales/en'
import { formatMessage } from './locales/meta'
import { localizeReason } from './monitor-text'
import { UptimePill, healthLabel, severity } from './status'
import type { BoardView, Monitor, MonitorDetail } from './types'

let bootstrap: HTMLScriptElement
let scope = 'config'
let guest = false
let board: BoardView
let putCalls: { path: string; body: Record<string, unknown> }[]

function makeMonitor(id: string, name: string, extra: Partial<Monitor> = {}): Monitor {
  return {
    id,
    name,
    watching: ['端口 3000'],
    state: 'up',
    overall: 'up',
    paused: false,
    hosts: [{ collectorId: 'fake-host', hostname: '测试主机', state: 'up', reason: '正常', ts: Date.now() }],
    rules: [{ id: id + '-down', type: 'port_closed', severity: 'critical' }],
    firing: 0,
    beats: Array(48).fill('up'),
    uptime: 100,
    latencyMs: 12,
    kind: 'port',
    children: [],
    depth: 0,
    boards: ['main'],
    ...extra,
  }
}

function rebuildSummary(items: Monitor[]): BoardView['summary'] {
  let services = 0
  let children = 0
  let up = 0
  let down = 0
  let unknown = 0
  let paused = 0
  for (const item of items) {
    if (item.depth) children++
    else services++
    if (item.state === 'up') up++
    else if (item.state === 'down') down++
    else if (item.state === 'paused') paused++
    else unknown++
  }
  const state = down > 0 ? 'down' : unknown > 0 ? 'unknown' : up > 0 ? 'up' : paused > 0 ? 'paused' : 'empty'
  return { services, children, up, down, unknown, paused, uptime: up ? 100 : null, state }
}

function makeBoard(items: Monitor[]): BoardView {
  return {
    id: 'main',
    name: '我的服务',
    description: '',
    monitors: items.filter((item) => !item.depth).map((item) => item.id),
    summary: rebuildSummary(items),
    url: 'http://fake/#/boards/main',
    items,
    unassigned: [],
  }
}

function detailFor(id: string): MonitorDetail {
  const target = board.items.find((m) => m.id === id) || board.items[0]
  const children = board.items.filter((m) => m.parent === target.id)
  return {
    monitor: target,
    lineage: target.parent
      ? [
          {
            id: target.parent,
            name: board.items.find((m) => m.id === target.parent)?.name || target.parent,
            overall: 'up',
          },
        ]
      : [],
    children,
    boards: [{ id: 'main', name: '我的服务' }],
    slots: [],
    days: [],
    uptime24h: target.uptime,
    uptime7d: target.uptime,
    uptime30d: target.uptime,
    latency: [],
    latencyNow: target.latencyMs,
    latencyAvg: target.latencyMs,
    events: [],
    incidents: [],
    rules: [{ id: target.id + '-down', type: 'port_closed', severity: 'critical', text: '端口不再监听持续 1m 后告警', notify: ['desktop'] }],
  }
}

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  window.location.hash = '#/boards/main'
  scope = 'config'
  guest = false
  putCalls = []
  bootstrap = document.createElement('script')
  bootstrap.id = 'lgmon-session'
  bootstrap.type = 'application/json'
  bootstrap.textContent = JSON.stringify({ token: 'fake-local', scope: 'config' })
  document.head.append(bootstrap)
  board = makeBoard([
    makeMonitor('blog', '博客网站', { children: ['tunnel'] }),
    makeMonitor('tunnel', '隧道', { parent: 'blog', depth: 1, kind: 'service', watching: ['服务 cloudflared'] }),
    makeMonitor('api', '接口'),
  ])
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      const headers: Record<string, string> = { 'X-Lgmon-Scope': scope }
      if (guest) headers['X-Lgmon-Guest'] = '1'
      if (init?.method === 'PUT' && path.includes('/api/v1/monitors/')) {
        const id = decodeURIComponent(path.split('/api/v1/monitors/')[1])
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        putCalls.push({ path, body })
        if (typeof body.paused === 'boolean') {
          const nextPaused = body.paused
          const affected = new Set([id])
          if (body.children) {
            for (const item of board.items) {
              if (item.parent === id) affected.add(item.id)
            }
          }
          board = makeBoard(
            board.items.map((item) =>
              affected.has(item.id)
                ? {
                    ...item,
                    paused: nextPaused,
                    state: nextPaused ? 'paused' : 'up',
                    overall: nextPaused ? 'paused' : 'up',
                    hosts: item.hosts.map((h) => ({
                      ...h,
                      state: nextPaused ? 'paused' : 'up',
                      reason: nextPaused ? '监控已暂停' : '正常',
                      ts: nextPaused ? 0 : Date.now(),
                    })),
                  }
                : item,
            ),
          )
        }
        return Response.json(board.items.find((m) => m.id === id) || board.items[0], { headers })
      }
      if (path.endsWith('/stream'))
        return new Response(new ReadableStream(), { headers: { ...headers, 'Content-Type': 'text/event-stream' } })
      if (path.endsWith('/boards')) return Response.json([board], { headers })
      if (path.endsWith('/boards/main')) return Response.json(board, { headers })
      if (path.endsWith('/monitors')) return Response.json(board.items, { headers })
      if (path.includes('/api/v1/monitors/')) {
        const id = decodeURIComponent(path.split('/api/v1/monitors/')[1])
        return Response.json(detailFor(id), { headers })
      }
      if (path.endsWith('/guide'))
        return Response.json(
          {
            product: 'lgmon',
            version: 'test',
            scope,
            canConfigure: scope !== 'read',
            install: { executable: 'lgmon', home: '', personal: true, url: 'http://fake' },
            state: { collectors: 1, online: 1, monitors: 3, healthy: 3, firingAlerts: 0, dashboards: 0, boards: 1, notifiers: 1, agentSeenAt: 0 },
            collectors: [{ id: 'fake-host', hostname: '测试主机', online: true }],
            steps: [],
            workflow: [],
            rules: [],
          },
          { headers },
        )
      if (path.endsWith('/alerts?state=firing')) return Response.json([], { headers })
      if (path.endsWith('/notifications/pause')) return Response.json({ paused: false, startedAt: null, until: null, reason: null, by: null, suppressed: null }, { headers })
      if (path.endsWith('/rule-errors')) return Response.json([], { headers })
      if (path.endsWith('/dashboards')) return Response.json([], { headers })
      if (path.endsWith('/agents')) return Response.json([], { headers })
      if (path.endsWith('/lan')) return Response.json({ visible: false, name: '我', hostname: 'h', fingerprint: 'f', addresses: [], listening: false, pending: 0, viewers: 0 }, { headers })
      if (path.endsWith('/lan/remote')) return Response.json([], { headers })
      if (path.endsWith('/cloud/status')) return Response.json({ loggedIn: false }, { headers })
      if (path.endsWith('/cloud/devices')) return Response.json([], { headers })
      if (path.endsWith('/departments')) return Response.json({ me: '', departments: [], hosts: [] }, { headers })
      return Response.json({}, { headers })
    }),
  )
})

afterEach(() => {
  bootstrap.remove()
  localStorage.removeItem('lgmon-lang')
  localStorage.removeItem('lgmon-layout-main')
  vi.unstubAllGlobals()
})

describe('Monitor pause & resume', () => {
  it('pauses and resumes a leaf service in one click without a confirmation dialog', async () => {
    render(<App />)
    const pauseApiBtn = await screen.findByRole('button', { name: '停止监控「接口」' })
    fireEvent.click(pauseApiBtn)

    await waitFor(() => {
      expect(putCalls).toContainEqual({ path: '/api/v1/monitors/api', body: { paused: true } })
    })
    expect(screen.queryByRole('dialog')).toBeNull()

    const resumeApiBtn = await screen.findByRole('button', { name: '恢复监控「接口」' })
    fireEvent.click(resumeApiBtn)

    await waitFor(() => {
      expect(putCalls).toContainEqual({ path: '/api/v1/monitors/api', body: { paused: false } })
    })
  })

  it('asks whether to cascade when pausing a parent with active sub-services, and allows pausing parent+children or parent only', async () => {
    render(<App />)
    const pauseBlogBtn = await screen.findByRole('button', { name: '停止监控「博客网站」' })
    fireEvent.click(pauseBlogBtn)

    const dialog = await screen.findByRole('dialog', { name: '停止监控「博客网站」' })
    const checkbox = within(dialog).getByRole('checkbox') as HTMLInputElement
    expect(checkbox.checked).toBe(true)

    // Confirm with cascade checked -> pauses parent and sub-services together.
    fireEvent.click(within(dialog).getByRole('button', { name: '停止监控' }))
    await waitFor(() => {
      expect(putCalls).toContainEqual({
        path: '/api/v1/monitors/blog',
        body: { paused: true, children: true },
      })
    })

    // Resume parent: cascade dialog offers to resume paused sub-services too; unchecking resumes only parent.
    const resumeBlogBtn = await screen.findByRole('button', { name: '恢复监控「博客网站」' })
    fireEvent.click(resumeBlogBtn)

    const resumeDialog = await screen.findByRole('dialog', { name: '恢复监控「博客网站」' })
    const resumeCheck = within(resumeDialog).getByRole('checkbox') as HTMLInputElement
    expect(resumeCheck.checked).toBe(true)
    fireEvent.click(resumeCheck)
    expect(resumeCheck.checked).toBe(false)
    fireEvent.click(within(resumeDialog).getByRole('button', { name: '恢复监控' }))

    await waitFor(() => {
      expect(putCalls).toContainEqual({
        path: '/api/v1/monitors/blog',
        body: { paused: false },
      })
    })
  })

  it('renders paused banner, rules paused hint, and child pause toggle on ServicePage', async () => {
    board = makeBoard([
      makeMonitor('blog', '博客网站', {
        state: 'paused',
        overall: 'paused',
        paused: true,
        children: ['tunnel'],
        hosts: [{ collectorId: 'fake-host', hostname: '测试主机', state: 'paused', reason: '监控已暂停', ts: 0 }],
      }),
      makeMonitor('tunnel', '隧道', { parent: 'blog', depth: 1, kind: 'service', watching: ['服务 cloudflared'] }),
    ])
    window.location.hash = '#/monitors/blog'

    render(<App />)
    expect(await screen.findByText(/该服务已停止监控/)).toBeInTheDocument()
    expect(screen.getByText(/监控已暂停，以下规则暂不生效/)).toBeInTheDocument()

    // Leaf sub-service row on parent's ServicePage can be paused in one click.
    const pauseChildBtn = screen.getByRole('button', { name: '停止监控「隧道」' })
    fireEvent.click(pauseChildBtn)
    await waitFor(() => {
      expect(putCalls).toContainEqual({ path: '/api/v1/monitors/tunnel', body: { paused: true } })
    })
  })

  it('hides pause/resume buttons for read-only LAN guests', async () => {
    guest = true
    scope = 'read'
    bootstrap.textContent = JSON.stringify({ token: 'fake-guest', scope: 'read', guest: true })
    render(<App />)
    await screen.findByText('接口')
    expect(screen.queryByRole('button', { name: /停止监控|恢复监控/ })).toBeNull()
  })

  it('handles paused severity, pill text, card sub-services summary, toolbar filtering, and English i18n without CJK leaks', async () => {
    expect(severity('down')).toBeLessThan(severity('unknown'))
    expect(severity('unknown')).toBeLessThan(severity('up'))
    expect(severity('up')).toBeLessThan(severity('paused'))
    expect(healthLabel('paused')).toBe('已暂停')

    const tEn: Translate = (key, params) => formatMessage(en[key], params)
    expect(localizeReason('监控已暂停', 'en', tEn)).toBe('Monitoring paused')
    expect(localizeReason('监控已暂停，告警已关闭', 'en', tEn)).toBe('Monitoring paused; alert closed')

    const pausedItem = makeMonitor('p', 'Paused Worker', {
      parent: 'a',
      depth: 1,
      state: 'paused',
      overall: 'paused',
      paused: true,
      uptime: 99.9,
      watching: ['port 8080'],
      hosts: [{ collectorId: 'fake-host', hostname: 'DESKTOP-DEMO', state: 'paused', reason: '监控已暂停', ts: 0 }],
    })
    const activeItem = makeMonitor('a', 'Active API', {
      state: 'up',
      overall: 'up',
      uptime: 100,
      children: ['p'],
      watching: ['port 3000'],
      hosts: [{ collectorId: 'fake-host', hostname: 'DESKTOP-DEMO', state: 'up', reason: '正常', ts: Date.now() }],
    })
    const groups = [
      { item: activeItem, below: [pausedItem] },
    ]
    const onlyPaused = filterAndSortGroups(groups, { ...defaultBoardFilter, status: 'paused' }, new Set())
    expect(onlyPaused.map((g) => g.item.id)).toEqual(['a'])
    expect(onlyPaused[0].below.map((c) => c.id)).toEqual(['p'])

    const enBoard = { ...makeBoard([activeItem, pausedItem]), name: 'My Services', view: 'cards' as const }
    const md = buildBoardMarkdown(enBoard, 'en', tEn)
    expect(md).toContain('Paused 1')
    expect(md).not.toMatch(/[\u4e00-\u9fff]/)

    localStorage.setItem('lgmon-lang', 'en')
    const { container: pillBox, unmount: unmountPill } = render(
      <I18nProvider>
        <UptimePill value={99.9} state="paused" />
      </I18nProvider>,
    )
    await waitFor(() => {
      expect(screen.getByText('Paused')).toBeInTheDocument()
    })
    expect(pillBox.textContent || '').not.toMatch(/[\u4e00-\u9fff]/)
    unmountPill()

    // Full cards board view in English: verify ServiceCard sub-service paused summary and zero CJK leaks.
    localStorage.setItem('lgmon-layout-main', 'cards')
    board = enBoard
    const { container } = render(<App />)
    await waitFor(() => {
      expect(screen.getByText('All paused')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Pause monitoring for "Active API"' })).toBeInTheDocument()
    })
    expect(container.querySelector('#main-content')?.textContent || '').not.toMatch(/[\u4e00-\u9fff]/)
  })
})
