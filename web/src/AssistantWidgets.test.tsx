/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { API } from './api'
import { I18nProvider } from './i18n'
import { State } from './state'
import { AssistantWidget } from './AssistantWidgets'
import type { WidgetPayload } from './assistant-types'

function wrap(ui: React.ReactNode, fetcher?: typeof fetch) {
  const api = new API(
    'fake-token',
    fetcher ||
      (vi.fn(async () => Response.json({ ok: true })) as unknown as typeof fetch),
  )
  return render(
    <I18nProvider>
      <State api={api} scope="config" theme="light" keep={false}>
        {ui}
      </State>
    </I18nProvider>,
  )
}

it('renders ServiceHealthWidget with status filter chips and monitor links', () => {
  const widget: WidgetPayload = {
    id: 'w-svc',
    kind: 'services',
    title: '服务实时状态',
    subtitle: '共 4 项 · 正常 3 · 异常 1',
    data: {
      items: [
        { id: 'api', name: '核心 API', state: 'down', uptime: 91.2, issue: '连接被拒绝', beats: ['up', 'down'] },
        { id: 'web', name: '官网', state: 'up', uptime: 100, latencyMs: 14, beats: ['up', 'up'] },
        { id: 'db', name: 'PostgreSQL', state: 'up', uptime: 99.9, latencyMs: 3 },
        { id: 'redis', name: 'Redis', state: 'up', uptime: 100, latencyMs: 1 },
      ],
    },
  }
  wrap(<AssistantWidget widget={widget} />)
  expect(screen.getByText('核心 API')).toBeVisible()
  expect(screen.getByText('连接被拒绝')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /异常 1/ }))
  expect(screen.getByText('核心 API')).toBeVisible()
  expect(screen.queryByText('官网')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: /核心 API/ })).toHaveAttribute('href', '#/monitors/api')
})

it('renders ProcessPortWidget with live filter and 1-click + 加入监控 callback', () => {
  const onPrompt = vi.fn()
  const widget: WidgetPayload = {
    id: 'w-proc',
    kind: 'processes',
    title: '本机监听端口',
    data: {
      items: [
        { name: 'node.exe', pid: 1001, port: 3000, cpuPercent: 8.5, rss: 209715200 },
        { name: 'postgres.exe', pid: 2002, port: 5432, cpuPercent: 1.2, rss: 524288000, monitoredBy: 'pg' },
        { name: 'python.exe', pid: 3003, port: 8000, cpuPercent: 4.1, rss: 104857600 },
        { name: 'nginx.exe', pid: 4004, port: 80, cpuPercent: 0.4, rss: 20971520 },
        { name: 'caddy.exe', pid: 5005, port: 443, cpuPercent: 0.8, rss: 31457280 },
      ],
    },
  }
  wrap(<AssistantWidget widget={widget} onActionPrompt={onPrompt} />)
  fireEvent.click(screen.getByRole('button', { name: /未监控 \(4\)/ }))
  expect(screen.queryByText('postgres.exe')).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('筛选进程或端口'), { target: { value: '3000' } })
  expect(screen.getByText('node.exe')).toBeVisible()
  expect(screen.queryByText('python.exe')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '+ 加入监控' }))
  expect(onPrompt).toHaveBeenCalledTimes(1)
  expect(onPrompt.mock.calls[0][0]).toContain('node.exe')
  expect(onPrompt.mock.calls[0][0]).toContain('3000')
})

it('renders AlertDiagnosticWidget with live Ack and 1h Silence API actions', async () => {
  const calls: { url: string; method?: string; body?: string }[] = []
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body ? String(init.body) : undefined })
    return Response.json({ ok: true })
  }) as unknown as typeof fetch

  const widget: WidgetPayload = {
    id: 'w-alerts',
    kind: 'alerts',
    title: '告警状态',
    data: {
      items: [
        { id: 'al-1', targetId: 'web', state: 'firing', severity: 'critical', summary: 'web 响应超时' },
      ],
    },
  }
  wrap(<AssistantWidget widget={widget} />, fetcher)
  fireEvent.click(screen.getByRole('button', { name: '确认告警' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '已确认' })).toBeDisabled())
  fireEvent.click(screen.getByRole('button', { name: '静音 1h' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '已静音 1h' })).toBeDisabled())
  expect(calls.some((c) => c.url.includes('/alerts/al-1/ack'))).toBe(true)
  expect(
    calls.some(
      (c) =>
        c.url.includes('/silences') &&
        c.body?.includes('"for":"1h"') &&
        c.body?.includes('"target":"web"') &&
        !c.body?.includes('"targetId"'),
    ),
  ).toBe(true)
})

it('renders DeviceMetricsWidget, MetricQueryWidget sparkline, and ActionReceiptWidget', () => {
  const dev: WidgetPayload = {
    id: 'w-dev',
    kind: 'devices',
    title: '设备遥测',
    data: {
      devices: [
        {
          hostname: 'WORKSTATION',
          os: 'windows',
          online: true,
          cpu: 42.5,
          memory: { percent: 89.2 },
          disks: [{ percent: 65.0 }],
          processes: [{ name: 'codex.exe', rss: 314572800 }],
        },
      ],
    },
  }
  const query: WidgetPayload = {
    id: 'w-q',
    kind: 'query',
    title: 'SQL 查询',
    data: {
      sql: 'SELECT ts, latency FROM probes',
      columns: ['ts', 'latency'],
      rows: [
        ['10:00', 10],
        ['10:01', 25],
        ['10:02', 18],
      ],
    },
  }
  const receipt: WidgetPayload = {
    id: 'w-r',
    kind: 'receipt',
    title: '已添加监控 · 博客服务',
    data: {
      href: '#/monitors/blog',
      badges: [
        { label: 'ID', value: 'blog' },
        { label: '面板', value: 'main' },
      ],
    },
  }
  const { container } = wrap(
    <>
      <AssistantWidget widget={dev} />
      <AssistantWidget widget={query} />
      <AssistantWidget widget={receipt} />
    </>,
  )
  expect(screen.getByText('WORKSTATION')).toBeVisible()
  expect(screen.getByText('89.2%')).toBeVisible()
  expect(container.querySelector('.ai-w-spark polyline')).toBeTruthy()
  const rec = screen.getByRole('region', { name: '已添加监控 · 博客服务' })
  expect(within(rec).getByRole('link', { name: '前往查看 ↗' })).toHaveAttribute('href', '#/monitors/blog')
})
