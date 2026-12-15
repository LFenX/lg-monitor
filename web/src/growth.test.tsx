/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API } from './api'
import { GrowthPage } from './Growth'
import { I18nProvider } from './i18n'
import { State } from './state'

describe('GrowthPage admin conversion funnel', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    sessionStorage.setItem('lgmon-license-admin', 'fake-admin-session')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders downloads, activations, conversion funnel, and filters by activation key', async () => {
    const now = 2_000_000_000_000
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/v1/download/stats') {
        return json({
          downloads: 200,
          assets: { installer: 64, legacyInstaller: 7, checksums: 100, metadata: 28, other: 1 },
          stars: 55,
          forks: 9,
          version: 'v0.14.4',
          repoUrl: 'https://github.com/LFenX/lg-monitor',
          updatedAt: now,
          releases: [
            { tag: 'v0.14.4', downloads: 120 },
            { tag: 'v0.14.3', downloads: 80 },
          ],
        })
      }
      if (url.endsWith('/api/v1/stream')) {
        return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (url.endsWith('/api/v1/license/admin')) {
        const body = JSON.parse(String(init?.body || '{}')) as { action?: string }
        if (body.action === 'keys') {
          return json({
            keys: [
              {
                id: 'k-team-a',
                label: '内测群A',
                createdAt: now - 86_400_000 * 5,
                expiresAt: 0,
                maxDevices: 10,
                revokedAt: 0,
                state: 'active',
                devices: [
                  {
                    id: 'd1',
                    name: 'PC-1',
                    version: '0.14.4',
                    firstSeen: now - 50_000,
                    lastSeen: now - 10_000,
                  },
                  {
                    id: 'd2',
                    name: 'PC-2',
                    version: '0.14.4',
                    firstSeen: now - 50_000,
                    lastSeen: now - 10_000,
                  },
                ],
              },
              {
                id: 'k-team-b',
                label: '同事B',
                createdAt: now - 86_400_000 * 3,
                expiresAt: 0,
                maxDevices: 5,
                revokedAt: 0,
                state: 'active',
                devices: [
                  {
                    id: 'd3',
                    name: 'PC-3',
                    version: '0.14.3',
                    firstSeen: now - 50_000,
                    lastSeen: now - 10_000,
                  },
                ],
              },
            ],
          })
        }
        if (body.action === 'growth') return json({days:30, downloads:[{channel:'guest',country:'JP',region:'Tokyo',sent:5,linked:2}],gates:[{channel:'unknown',country:'',region:'',seen:4,pending:3,waitingDay:2}]})
        if (body.action === 'admin_devices') return json({ devices: [] })
        if (body.action === 'analytics') {
          return json({
            telemetryReady: true,
            devices: [
              {
                deviceId: 'd1',
                keyId: 'k-team-a',
                usage: {
                  boardsCount: 2,
                  monitorsCount: 5,
                  hasFirstBoard: true,
                  hasFirstMonitor: true,
                  features: ['agent_mcp', 'docs', 'feishu'],
                },
              },
              {
                deviceId: 'd2',
                keyId: 'k-team-a',
                usage: {
                  boardsCount: 1,
                  monitorsCount: 2,
                  hasFirstBoard: true,
                  hasFirstMonitor: true,
                  features: ['lan_web'],
                },
              },
              {
                deviceId: 'd3',
                keyId: 'k-team-b',
                usage: {
                  boardsCount: 0,
                  monitorsCount: 0,
                  hasFirstBoard: false,
                  hasFirstMonitor: false,
                  features: [],
                },
              },
            ],
          })
        }
      }
      if (url.endsWith('/api/v1/config/targets')) return json({ targets: [] })
      if (url.endsWith('/api/v1/config/notifiers')) return json({ feishuApps: [], notifiers: [] })
      if (url.endsWith('/api/v1/query')) return json({ columns: [], rows: [] })
      if (url.endsWith('/api/v1/ui/lang')) return json({ lang: 'zh' })
      if (url.endsWith('/api/v1/guide')) return json({ install: {}, state: {} })
      if (url.endsWith('/api/v1/lan'))
        return json({ visible: false, web: false, name: 'LFen', hostname: 'PC' })
      if (url.endsWith('/api/v1/notifications/pause')) return json({ active: false })
      return json([])
    }
    vi.stubGlobal('fetch', mockFetch)
    const api = new API('token', mockFetch)

    render(
      <I18nProvider>
        <State api={api} scope="config" theme="light" now={() => now} keep={false}>
          <GrowthPage />
        </State>
      </I18nProvider>,
    )

    await waitFor(() => expect(screen.getByText('71')).toBeInTheDocument())
    await userEvent.click(screen.getByText('下载 · 展开文件、渠道与地区'))
    expect(screen.getByText('日本 · Tokyo')).toBeVisible()
    await userEvent.click(screen.getByText('已安装 · 展开内测密钥页记录'))
    expect(screen.getByText('地区未知')).toBeVisible()
    expect(screen.getByText('用户转化漏斗')).toBeInTheDocument()
    expect(screen.getByText('内测群A', { selector: 'button span' })).toBeInTheDocument()
    expect(screen.getByText('v0.14.4')).toBeInTheDocument()

    // Filter down to key "同事B" (1 activated device, 0 first boards).
    await userEvent.click(screen.getByRole('button', { name: /同事B/ }))
    expect(screen.getByText(/当前按单个密钥筛选/)).toBeInTheDocument()
  })

  it('auto-logs in whitelisted fli.gda@foxmail.com without password and filters Windows vs Linux channels', async () => {
    sessionStorage.clear()
    const now = 2_000_000_000_000
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const adminActions: string[] = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/v1/download/stats') {
        return json({
          downloads: 120,
          assets: { installer: 50, linux: 15, linuxScript: 10, legacyInstaller: 5, checksums: 40, metadata: 0, other: 0 },
          stars: 55,
          forks: 9,
          version: 'v0.18.0',
          repoUrl: 'https://github.com/LFenX/lg-monitor',
          updatedAt: now,
          releases: [
            { tag: 'v0.18.0', downloads: 120, assets: { installer: 50, linux: 15, linuxScript: 10 } },
          ],
        })
      }
      if (url.endsWith('/api/v1/stream')) {
        return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (url.endsWith('/api/v1/cloud/status')) {
        return json({ loggedIn: true, email: 'fli.gda@foxmail.com', deviceId: 'dev-1', deviceName: 'PC' })
      }
      if (url.endsWith('/api/v1/license/admin')) {
        const body = JSON.parse(String(init?.body || '{}')) as { action?: string }
        if (body.action) adminActions.push(body.action)
        if (body.action === 'auto_login') {
          return json({ session: 'whitelisted-session', expiresAt: now + 3_600_000 })
        }
        if (body.action === 'keys') {
          return json({
            keys: [
              {
                id: 'k-cross',
                label: '跨平台用户',
                createdAt: now - 86_400_000,
                expiresAt: 0,
                maxDevices: 5,
                revokedAt: 0,
                state: 'active',
                devices: [
                  { id: 'd-win', name: 'WIN-PC', version: '0.18.0', os: 'windows', firstSeen: now - 50_000, lastSeen: now - 10_000 },
                  { id: 'd-lin', name: 'UBUNTU-SRV', version: '0.18.0', os: 'linux', firstSeen: now - 50_000, lastSeen: now - 10_000 },
                ],
              },
            ],
          })
        }
        if (body.action === 'growth') return json({ days: 30, downloads: [], gates: [] })
        if (body.action === 'admin_devices') return json({ devices: [] })
        if (body.action === 'analytics') return json({ telemetryReady: true, devices: [] })
      }
      if (url.endsWith('/api/v1/config/targets')) return json({ targets: [] })
      if (url.endsWith('/api/v1/config/notifiers')) return json({ feishuApps: [], notifiers: [] })
      if (url.endsWith('/api/v1/query')) return json({ columns: [], rows: [] })
      if (url.endsWith('/api/v1/ui/lang')) return json({ lang: 'zh' })
      if (url.endsWith('/api/v1/guide')) return json({ install: {}, state: {} })
      if (url.endsWith('/api/v1/lan')) return json({ visible: false, web: false, name: 'LFen', hostname: 'PC' })
      if (url.endsWith('/api/v1/notifications/pause')) return json({ active: false })
      return json([])
    }
    vi.stubGlobal('fetch', mockFetch)
    const api = new API('token', mockFetch)

    render(
      <I18nProvider>
        <State api={api} scope="config" theme="light" now={() => now} keep={false}>
          <GrowthPage />
        </State>
      </I18nProvider>,
    )

    await waitFor(() => expect(adminActions).toContain('auto_login'))
    await waitFor(() => expect(screen.getByText('用户转化漏斗')).toBeInTheDocument())
    expect(screen.queryByPlaceholderText('管理员密码')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Windows/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Linux/ })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Linux/ }))
    expect(screen.getByText('15', { selector: '.lm-growth-kpi-val' })).toBeInTheDocument()
  })

  it('tracks Android channel, parses stringified/snake_case analytics usage, and displays telemetry coverage', async () => {
    const now = 2_000_000_000_000
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === '/api/v1/download/stats') {
        return json({
          downloads: 90,
          assets: { installer: 30, linux: 10, linuxScript: 5, android: 12, legacyInstaller: 3, checksums: 30, metadata: 0, other: 0 },
          stars: 60,
          forks: 10,
          version: 'v0.42.4',
          repoUrl: 'https://github.com/LFenX/lg-monitor',
          updatedAt: now,
          releases: [
            { tag: 'v0.42.4', downloads: 90, assets: { installer: 30, linux: 10, linuxScript: 5, android: 12 } },
          ],
        })
      }
      if (url.endsWith('/api/v1/stream')) {
        return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (url.endsWith('/api/v1/license/admin')) {
        const body = JSON.parse(String(init?.body || '{}')) as { action?: string }
        if (body.action === 'keys') {
          return json({
            keys: [
              {
                id: 'k-mobile',
                label: '全端测试',
                createdAt: now - 86_400_000,
                expiresAt: 0,
                maxDevices: 5,
                revokedAt: 0,
                state: 'active',
                devices: [
                  { id: 'd-and', name: 'Pixel', version: '0.42.4', os: 'android', firstSeen: now - 50_000, lastSeen: now - 10_000 },
                  { id: 'd-win', name: 'WinPC', version: '0.42.4', os: 'windows', firstSeen: now - 50_000, lastSeen: now - 10_000 },
                ],
              },
            ],
          })
        }
        if (body.action === 'growth') return json({ days: 14, downloads: [], gates: [{ channel: 'android', country: 'CN', region: '', seen: 2, pending: 1, waitingDay: 0 }] })
        if (body.action === 'admin_devices') return json({ devices: [] })
        if (body.action === 'analytics') {
          return json({
            telemetryReady: true,
            devices: [
              {
                id: 'd-and',
                os: 'Android 16',
                usage_json: JSON.stringify({
                  boards_count: 0,
                  monitors_count: 2,
                  features: ['cloud_sync', 'bohemia'],
                }),
              },
            ],
          })
        }
      }
      if (url.endsWith('/api/v1/config/targets')) return json({ targets: [] })
      if (url.endsWith('/api/v1/config/notifiers')) return json({ feishuApps: [], notifiers: [] })
      if (url.endsWith('/api/v1/query')) return json({ columns: [], rows: [] })
      if (url.endsWith('/api/v1/ui/lang')) return json({ lang: 'zh' })
      if (url.endsWith('/api/v1/guide')) return json({ install: {}, state: {} })
      if (url.endsWith('/api/v1/lan')) return json({ visible: false, web: false, name: 'LFen', hostname: 'PC' })
      if (url.endsWith('/api/v1/notifications/pause')) return json({ active: false })
      return json([])
    }
    vi.stubGlobal('fetch', mockFetch)
    const api = new API('token', mockFetch)

    render(
      <I18nProvider>
        <State api={api} scope="config" theme="light" now={() => now} keep={false}>
          <GrowthPage />
        </State>
      </I18nProvider>,
    )

    // Total installer downloads includes Windows (30+3) + Linux (10) + Android (12) = 55.
    await waitFor(() => expect(screen.getByText('55', { selector: '.lm-growth-kpi-val' })).toBeInTheDocument())
    // Partial telemetry coverage (1/2) is surfaced clearly, and days=14 acquisition payload is preserved (pending=1).
    expect(screen.getByText('已上报遥测 1/2 台')).toBeInTheDocument()
    expect(screen.getByText('云同步 / 多端联动')).toBeInTheDocument()
    // Filter to Android channel: shows Android APK downloads (12) and Android device count.
    await userEvent.click(screen.getByRole('button', { name: /Android/ }))
    expect(screen.getByText('12', { selector: '.lm-growth-kpi-val' })).toBeInTheDocument()
    expect(screen.getByText('已上报遥测 1/1 台')).toBeInTheDocument()
  })
})
