/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { API } from './api'
import { Assistant, AssistantPage } from './Assistant'
import { deriveLiveThinkingState, extractLiveThought } from './AssistantTimeline'
import { resolveActivePageContext } from './assistant-page-context'
import { resetAssistantStoreForTest, useAssistantIndicator, useAssistantPageActivity } from './assistant-store'
import { AssistantSettings } from './AssistantSettings'
import { PageAura } from './PageAura'
import { DashboardPanel } from './DashboardPanel'
import type { DashboardPanelDefinition } from './dashboard'
import { display } from './format'
import { AddMonitorDialog } from './Monitors'

let api: API,
  scope = 'config'
const refresh = vi.fn()
vi.mock('./state', async (original) => ({
  ...(await original<typeof import('./state')>()),
  useApp: () => ({ api, scope, refresh, version: 1, now: () => 1000, theme: 'dark' }),
  useAppEnv: () => ({ api, scope, refresh, now: () => 1000, theme: 'dark' }),
}))
vi.mock('./Chart', () => ({ Chart: ({ title }: { title: string }) => <div role="img" aria-label={title} /> }))

beforeEach(() => {
  sessionStorage.clear()
  refresh.mockClear()
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open')
  }
  Element.prototype.scrollTo = () => {}
})

const card = (type: DashboardPanelDefinition['type'], extra: Partial<DashboardPanelDefinition> = {}) =>
  ({
    id: type,
    type,
    title: '卡片 ' + type,
    query: 'SELECT 1',
    width: 6,
    ...extra,
  }) as DashboardPanelDefinition

it('formats units the way people read them', () => {
  expect(display(52.345, 'percent')).toBe('52.3%')
  expect(display(1536, 'bytes')).toBe('1.5 KB')
  expect(display(2048, 'bytes_per_sec')).toBe('2.0 KB/s')
  expect(display(1500, 'ms')).toBe('1.5 秒')
  expect(display(7200, 'seconds')).toBe('2 小时')
  expect(display(null, 'percent')).toBe('—')
  expect(display('12 / 13', undefined)).toBe('12 / 13')
})

it('renders gauges, rankings, rings and timelines with warning levels', () => {
  const { container } = render(
    <>
      <DashboardPanel
        panel={card('gauge', { unit: 'percent', warn: 75, critical: 90 })}
        result={{ columns: ['value'], rows: [[93.21]], truncated: false }}
      />
      <DashboardPanel
        panel={card('toplist', { unit: 'percent', warn: 80 })}
        result={{
          columns: ['label', 'value'],
          rows: [
            ['C:', 85],
            ['D:', 40],
          ],
          truncated: false,
        }}
      />
      <DashboardPanel
        panel={card('pie')}
        result={{
          columns: ['label', 'value'],
          rows: [
            ['运行中', 3],
            ['已停止', 1],
          ],
          truncated: false,
        }}
      />
      <DashboardPanel
        panel={card('timeline')}
        params={{ from: 0, to: 100, collector: null }}
        result={{
          columns: ['ts', 'label', 'state'],
          rows: [
            [0, '主机甲', 'up'],
            [50, '主机甲', 'down'],
          ],
          truncated: false,
        }}
      />
      <DashboardPanel
        panel={card('trend', { unit: 'ms' })}
        result={{
          columns: ['ts', 'value'],
          rows: [
            [2, 30],
            [1, 10],
          ],
          truncated: false,
        }}
      />
      <DashboardPanel
        panel={card('alerts')}
        result={{ columns: ['summary', 'severity', 'state'], rows: [], truncated: false }}
      />
    </>,
  )
  expect(screen.getByRole('img', { name: '卡片 gauge 93.2%' }).closest('[data-level]')).toHaveAttribute(
    'data-level',
    'critical',
  )
  const ranking = container.querySelector('[data-type="toplist"]')!
  expect(
    within(ranking as HTMLElement)
      .getByText('85%')
      .closest('li'),
  ).toHaveAttribute('data-level', 'warn')
  expect(screen.getByText('合计')).toBeInTheDocument()
  expect(screen.getByText(/· 75%/)).toBeInTheDocument()
  const strip = screen.getByRole('img', { name: '主机甲 状态时间线' })
  expect(strip.querySelectorAll('.seg-up')).toHaveLength(1)
  expect(strip.querySelectorAll('.seg-down')).toHaveLength(1)
  // The trend shows the latest reading after sorting by time, not the last row returned.
  expect(container.querySelector('[data-type="trend"] .viz-stat')).toHaveTextContent('30ms')
  expect(screen.getByText('没有告警')).toBeVisible()
})

it('adds a monitor in one request and points read-only viewers at their agent', async () => {
  let body: unknown
  api = new API(
    'fake',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      body = JSON.parse(String(init?.body))
      return Response.json({
        monitor: {
          id: 'port-3000',
          name: '博客',
          watching: ['端口 3000'],
          state: 'unknown',
          hosts: [],
          rules: [],
          firing: 0,
        },
        created: true,
        board: 'main',
        next: [],
      })
    }) as unknown as typeof fetch,
  )
  const close = vi.fn()
  const { unmount } = render(<AddMonitorDialog close={close} />)
  fireEvent.change(screen.getByLabelText('端口号'), { target: { value: '3000' } })
  fireEvent.change(screen.getByLabelText('名字'), { target: { value: '博客' } })
  fireEvent.click(screen.getByRole('button', { name: '添加监控' }))
  expect(await screen.findByRole('link', { name: /打开面板/ })).toHaveAttribute('href', '#/boards/main')
  expect(body).toEqual({ name: '博客', port: 3000 })
  expect(refresh).toHaveBeenCalled()
  unmount()
  scope = 'read'
  render(<AddMonitorDialog close={close} preset={{ name: 'Tailscale', service: 'Tailscale' }} />)
  expect(screen.queryByRole('button', { name: '添加监控' })).not.toBeInTheDocument()
  expect(screen.getByText(/add_monitor 监控Windows 服务 Tailscale/)).toBeVisible()
  scope = 'config'
})

function stream(events: [string, unknown][]) {
  const text = events
    .map(([name, data]) => 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n')
    .join('')
  return new Response(new TextEncoder().encode(text), { headers: { 'Content-Type': 'text/event-stream' } })
}

const status = {
  name: '波西米亚',
  engine: 'codex',
  configured: false,
  codex: {
    connected: false,
    installed: true,
    loggedIn: true,
    authMode: 'chatgpt',
    account: 'ChatGPT (prolite)',
    version: '0.177.1',
    path: 'C:\\codex\\codex.exe',
    codexHome: 'C:\\Users\\fake\\.codex',
    workDir: 'C:\\Users\\fake',
    sandbox: 'workspace-write' as const,
    approvalPolicy: 'on-request' as const,
    reasoningEffort: 'medium',
    connectPrompt: '请帮我把本机 Codex CLI 接入 lgmon 波西米亚：运行 lgmon assistant connect --json',
    connectCommand: "& 'lgmon.exe' assistant connect --home 'D:\\fake' --json",
  },
  model: 'gpt-6.3-astra',
  models: ['gpt-6.3-astra', 'gpt-5.3-codex'],
  modelCatalog: [
    {
      id: 'gpt-6.3-astra',
      displayName: 'GPT-6.3 Astra',
      defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      isDefault: true,
    },
    {
      id: 'gpt-5.3-codex',
      displayName: 'GPT-5.3 Codex',
      defaultEffort: 'medium',
      efforts: ['low', 'medium', 'high'],
    },
  ],
  dashscopeKey: false,
  region: 'beijing' as 'beijing' | 'singapore',
  embeddingModel: 'qwen3.7-text-embedding',
  rerankModel: 'qwen3.7-text-rerank',
  docs: 0,
  setup: "& 'lgmon.exe' assistant connect --home 'D:\\fake' --json",
}

const readyStatus = {
  ...status,
  configured: true,
  codex: { ...status.codex, connected: true },
}

it('streams Coding Agent trace, shell output, widgets, and safe markdown tables', async () => {
  let sent: Record<string, unknown> | undefined
  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      sent = JSON.parse(String(init?.body))
      return stream([
        ['meta', { threadId: 'thr-42', version: '0.177.1', model: 'gpt-6.3-astra', effort: 'high' }],
        [
          'plan',
          {
            explanation: 'Inspect services and local processes',
            steps: [
              { step: 'Check local processes', status: 'completed' },
              { step: 'Summarize health', status: 'completed' },
            ],
          },
        ],
        ['reasoning', { id: 'rs-1', delta: 'Inspecting local host processes first.', state: 'done' }],
        ['commentary', { id: 'cm-1', delta: '先查一下本机实时进程和端口。', state: 'done' }],
        [
          'command',
          {
            id: 'cmd-1',
            command: 'powershell.exe -NoProfile -Command "Get-Process"',
            displayCommand: 'Get-Process',
            actionKind: 'shell',
            output: 'PID 4321 node.exe 120MB\n',
            exitCode: 0,
            durationMs: 140,
            state: 'done',
          },
        ],
        [
          'file_change',
          {
            id: 'fc-1',
            state: 'done',
            changes: [{ path: 'config/targets.yaml', kind: 'update', diff: '+  port: 8080\n-  port: 8081' }],
          },
        ],
        [
          'tool',
          {
            id: 't1',
            name: 'explore',
            label: '搜索这台电脑',
            detail: 'services',
            args: '{"kind":"services"}',
            output: '{"total":1}',
            state: 'done',
          },
        ],
        [
          'widget',
          {
            id: 'w-proc-1',
            kind: 'processes',
            title: '本机实时进程',
            subtitle: '共 1 项',
            data: {
              items: [{ name: 'node.exe', pid: 4321, port: 8080, cpuPercent: 12.4, rss: 125829120 }],
            },
          },
        ],
        [
          'widget',
          {
            id: 'w-query-1',
            kind: 'query',
            title: '延迟趋势',
            data: {
              columns: ['ts', 'latency_ms'],
              rows: [
                ['10:00', 12],
                ['10:01', 18],
                ['10:02', 15],
              ],
            },
          },
        ],
        [
          'usage',
          {
            inputTokens: 1200,
            cachedInputTokens: 400,
            outputTokens: 250,
            reasoningTokens: 80,
            totalTokens: 1450,
            contextWindow: 200000,
          },
        ],
        [
          'text',
          {
            delta:
              '有 1 个服务需要留意：\n\n| 服务 | 状态 |\n|---|---|\n| <b>虚构</b> | 已停止 |\n\n[打开探索](#/explore) [坏链接](javascript:alert(1))',
          },
        ],
        ['done', { ok: true }],
      ])
    }) as unknown as typeof fetch,
  )
  const { container } = render(<Assistant close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '哪些服务停着？' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  // Widgets remain visible outside the folded trace!
  expect(await screen.findByRole('region', { name: '本机实时进程' })).toBeVisible()
  expect(screen.getByText('node.exe')).toBeVisible()
  expect(screen.getByText(':8080')).toBeVisible()
  expect(screen.getByRole('button', { name: '+ 加入监控' })).toBeVisible()
  expect(screen.getByRole('region', { name: '延迟趋势' })).toBeVisible()

  // Markdown table rendered safely without raw HTML.
  const mdTable = container.querySelector('.ai-text table') as HTMLTableElement
  expect(mdTable).toBeTruthy()
  expect(within(mdTable).getByText('已停止')).toBeVisible()
  expect(mdTable.querySelector('b')).toBeNull()

  // Expand the folded Codex-style hairline divider trace.
  const foldBtn = await screen.findByRole('button', { name: /用时|查看执行过程/ })
  fireEvent.click(foldBtn)
  expect(screen.getByText(/Get-Process/)).toBeVisible()
  expect(screen.getByTitle('config/targets.yaml')).toBeVisible()
  expect(screen.getByText(/targets\.yaml/)).toBeVisible()
  expect(screen.getByText(/搜索这台电脑/).closest('[data-state]')).toHaveAttribute('data-state', 'done')

  // Token telemetry & safe links
  expect(screen.getByText(/1\.4k tok|1\.5k tok/)).toBeVisible()
  expect(screen.getByRole('link', { name: '打开探索' })).toHaveAttribute('href', '#/explore')
  expect(screen.queryByRole('link', { name: '坏链接' })).not.toBeInTheDocument()
  expect(sent?.messages).toEqual([{ role: 'user', text: '哪些服务停着？' }])
  expect((sent as unknown as { page: { path: string } }).page.path).toMatch(/^#/)
  expect(screen.getByRole('button', { name: '复制回答' })).toBeVisible()
})

it('keeps the last five conversations with Codex thread continuity and handles slash commands', async () => {
  localStorage.clear()
  window.location.hash = '#/'
  let asked = 0
  const bodies: Record<string, unknown>[] = []
  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      bodies.push(body)
      const question = (body.messages as { text: string }[]).at(-1)!.text
      asked++
      return stream([
        ['meta', { threadId: 'thr-' + asked }],
        ...(question.includes('权限')
          ? ([['navigate', { hash: '#/settings/access' }]] as [string, unknown][])
          : []),
        ['text', { delta: '回答' + asked }],
        ['done', { ok: true }],
      ])
    }) as unknown as typeof fetch,
  )
  render(<Assistant close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  const ask = async (text: string) => {
    fireEvent.change(field, { target: { value: text } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(await screen.findByText('回答' + asked)).toBeVisible()
  }
  await ask('带我去权限页面')
  expect(window.location.hash).toBe('#/settings/access')
  for (let index = 2; index <= 7; index++) {
    fireEvent.click(screen.getByRole('button', { name: '新对话' }))
    await ask('第 ' + index + ' 个问题')
  }
  fireEvent.click(screen.getByRole('button', { name: '最近的对话' }))
  const list = screen.getByRole('dialog', { name: '最近的对话' })
  const titles = [...list.querySelectorAll('.ai-history-t')].map((item) => item.textContent)
  expect(titles).toEqual(['第 7 个问题', '第 6 个问题', '第 5 个问题', '第 4 个问题', '第 3 个问题'])
  fireEvent.click(within(list).getByText('第 4 个问题', { selector: '.ai-history-t' }))
  expect(screen.queryByRole('dialog', { name: '最近的对话' })).not.toBeInTheDocument()
  expect(screen.getByText('回答4')).toBeVisible()
  expect(screen.queryByText('回答7')).not.toBeInTheDocument()

  // Follow-up in restored chat resumes its Codex threadId!
  await ask('接着问')
  const followBody = bodies.at(-1)!
  expect(followBody.threadId).toBe('thr-4')
  expect((followBody.messages as { text: string }[]).map((m) => m.text)).toEqual([
    '第 4 个问题',
    '回答4',
    '接着问',
  ])

  // Slash command menu appears when typing `/` and expands on click
  fireEvent.change(field, { target: { value: '/ps' } })
  const slashOption = await screen.findByRole('button', { name: /\/ps/ })
  fireEvent.click(slashOption)
  expect(await screen.findByText('回答' + asked)).toBeVisible()
})

it('handles both Codex session-scoped command approvals and live inline alert actions', async () => {
  const decisions: unknown[] = []
  let acked = false
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const encoder = new TextEncoder()
  const chunk = (name: string, data: unknown) =>
    encoder.encode('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n')
  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const path = String(url)
      if (path.endsWith('/assistant')) return Response.json(readyStatus)
      if (path.endsWith('/assistant/confirm')) {
        decisions.push(JSON.parse(String(init?.body)))
        release()
        return Response.json({ ok: true, message: '已收到' })
      }
      if (path.endsWith('/alerts/al-9/ack')) {
        acked = true
        return Response.json({ ok: true })
      }
      return new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(
              chunk('confirm', {
                id: 'cmd-app-1',
                kind: 'command',
                label: '执行本机命令',
                command: 'Get-NetTCPConnection -State Listen',
                cwd: 'D:\\work',
                consequence: '查询本机监听端口',
                allowSession: true,
              }),
            )
            await gate
            controller.enqueue(chunk('confirmed', { id: 'cmd-app-1', approved: true, scope: 'session' }))
            controller.enqueue(
              chunk('widget', {
                id: 'w-alerts-1',
                kind: 'alerts',
                title: '告警状态与快捷处置',
                data: {
                  items: [
                    {
                      id: 'al-9',
                      targetId: 'web',
                      state: 'firing',
                      severity: 'critical',
                      summary: 'web 进程已离线',
                    },
                  ],
                },
              }),
            )
            controller.enqueue(
              chunk('tool', { id: 'c0', label: '改服务', detail: '官网', state: 'done', change: true }),
            )
            controller.enqueue(
              chunk('change', { id: 'c0', label: '改服务', subject: '官网', href: '#/monitors/web' }),
            )
            controller.enqueue(chunk('text', { delta: '已查清端口并更新服务。' }))
            controller.enqueue(chunk('done', { ok: true }))
            controller.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch,
  )
  render(<Assistant close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '查一下端口和告警' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  const card = await screen.findByRole('group', { name: '需要你确认：执行本机命令' })
  expect(within(card).getByText(/Get-NetTCPConnection/)).toBeVisible()
  fireEvent.click(within(card).getByRole('button', { name: '本次对话允许' }))
  expect(await screen.findByText('已查清端口并更新服务。')).toBeVisible()
  expect(decisions[0]).toEqual({ id: 'cmd-app-1', approve: true, scope: 'session' })
  // Once answered and finished, the approval card auto-collapses into the Codex execution trace instead of bloating the chat.
  expect(screen.queryByRole('group', { name: '需要你确认：执行本机命令' })).not.toBeInTheDocument()
  const foldBtn = screen.getByRole('button', { name: /用时|查看执行过程/ })
  fireEvent.click(foldBtn)
  expect(screen.getByText('已允许（本次对话）')).toBeVisible()

  // Live inline Ack button inside the AlertDiagnosticWidget works directly!
  const alertCard = await screen.findByRole('region', { name: '告警状态与快捷处置' })
  fireEvent.click(within(alertCard).getByRole('button', { name: '确认告警' }))
  await waitFor(() => expect(acked).toBe(true))
  expect(within(alertCard).getByRole('button', { name: '已确认' })).toBeDisabled()
})

it('shows Codex prompt-paste onboarding and supports 1-click auto-detect without any DeepSeek fields', async () => {
  scope = 'config'
  let saved = { ...status, configured: false, codex: { ...status.codex, connected: false } }
  const puts: unknown[] = []
  api = new API(
    'fake',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        puts.push(body)
        if (body.action === 'auto_detect') {
          saved = { ...saved, configured: true, codex: { ...saved.codex, connected: true } }
        }
        return Response.json(saved)
      }
      return Response.json(saved)
    }) as unknown as typeof fetch,
  )
  const close = vi.fn()
  render(<Assistant close={close} />)
  expect(await screen.findByText('接入本机 Codex CLI，解锁完整编码助手')).toBeVisible()
  expect(screen.queryByLabelText(/DeepSeek/i)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /复制接入提示词，粘贴给本机 Codex/ })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '查看提示词' }))
  expect(screen.getByText(/lgmon assistant connect/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /或直接一键自动检测并接入/ }))
  await waitFor(() => expect(screen.getByLabelText('问波西米亚')).toBeEnabled())
  expect(puts[0]).toEqual({ action: 'auto_detect' })
})

it('configures local Codex CLI and optional Bailian vector model cleanly from Settings', async () => {
  scope = 'config'
  let saved = { ...status, configured: false, codex: { ...status.codex, connected: false }, dashscopeKey: false }
  const puts: unknown[] = []
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      puts.push(body)
      if (body.action === 'auto_detect') {
        saved = { ...saved, configured: true, codex: { ...saved.codex, connected: true } }
        return Response.json(saved)
      }
      if (body.dashscopeKey === 'bl-wrong') {
        return Response.json({ error: { message: '百炼验证失败：API Key 无效' } }, { status: 400 })
      }
      if (body.dashscopeKey) {
        saved = { ...saved, dashscopeKey: true, region: (body.region as 'beijing' | 'singapore') || 'beijing' }
        return Response.json(saved)
      }
      if (body.action === 'clear_dashscope') {
        saved = { ...saved, dashscopeKey: false }
        return Response.json(saved)
      }
      return Response.json(saved)
    }
    return Response.json(saved)
  })
  api = new API('fake', fetcher as unknown as typeof fetch)
  render(<AssistantSettings open={() => {}} />)

  const codexCard = await screen.findByLabelText('本机 Codex CLI')
  expect(screen.queryByLabelText('DeepSeek')).not.toBeInTheDocument()
  expect(within(codexCard).getByRole('button', { name: /复制接入提示词/ })).toBeVisible()
  fireEvent.click(within(codexCard).getByRole('button', { name: /一键自动检测并接入/ }))
  expect(await within(codexCard).findByRole('status')).toHaveTextContent('已自动探测并连通本机 Codex CLI')

  const bailian = screen.getByLabelText('阿里云百炼向量模型')
  expect(within(bailian).getByText('选配')).toBeVisible()
  fireEvent.click(within(bailian).getByRole('button', { name: '新加坡' }))
  fireEvent.change(within(bailian).getByLabelText(/百炼 API Key/), { target: { value: 'bl-wrong' } })
  fireEvent.click(within(bailian).getByRole('button', { name: '保存并测试' }))
  expect(await within(bailian).findByRole('alert')).toHaveTextContent('百炼验证失败')

  fireEvent.change(within(bailian).getByLabelText(/百炼 API Key/), { target: { value: 'fake-dashscope' } })
  fireEvent.click(within(bailian).getByRole('button', { name: '保存并测试' }))
  expect(await within(bailian).findByRole('status')).toHaveTextContent('已连通阿里云百炼')
  expect(puts[2]).toEqual({
    region: 'singapore',
    embeddingModel: 'qwen3.7-text-embedding',
    rerankModel: 'qwen3.7-text-rerank',
    dashscopeKey: 'fake-dashscope',
  })

  const clearBtn = await within(bailian).findByRole('button', { name: '清除百炼密钥' })
  fireEvent.click(clearBtn)
  expect(await within(bailian).findByRole('status')).toHaveTextContent('已清除百炼密钥')
  expect(puts[3]).toEqual({ action: 'clear_dashscope' })
})

it('takes a question while answering: Enter cuts in at once, Ctrl+Enter waits its turn', async () => {
  const asked: string[] = []
  let hold: (() => void) | undefined
  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      const body = JSON.parse(String(init?.body)) as { messages: { text: string }[] }
      const question = body.messages[body.messages.length - 1].text
      asked.push(question)
      if (question === '第一个问题')
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('event: text\ndata: {"delta":"正在看…"}\n\n'))
              hold = () => controller.close()
              init?.signal?.addEventListener('abort', () =>
                controller.error(new DOMException('aborted', 'AbortError')),
              )
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      return stream([
        ['text', { delta: '回答：' + question }],
        ['done', { ok: true }],
      ])
    }) as unknown as typeof fetch,
  )
  render(<Assistant close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '第一个问题' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(await screen.findByText('正在看…')).toBeVisible()
  fireEvent.change(field, { target: { value: '排队的问题' } })
  fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
  expect(within(screen.getByRole('list', { name: '排队的问题' })).getByText('排队的问题')).toBeVisible()
  fireEvent.change(field, { target: { value: '插话的问题' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(await screen.findByText('回答：插话的问题')).toBeVisible()
  expect(await screen.findByText('回答：排队的问题')).toBeVisible()
  expect(asked).toEqual(['第一个问题', '插话的问题', '排队的问题'])
  expect(() => hold?.()).toThrow()
})

it('supports full-page AssistantPage workspace with sidebar history, model switcher, and popup toggle', async () => {
  localStorage.clear()
  const bodies: Record<string, unknown>[] = []
  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      bodies.push(JSON.parse(String(init?.body)))
      return stream([
        ['text', { delta: '全屏回复内容' }],
        ['done', { ok: true }],
      ])
    }) as unknown as typeof fetch,
  )
  const openPanel = vi.fn()
  render(<AssistantPage openPanel={openPanel} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(openPanel).not.toHaveBeenCalled()

  // Switch Codex model & sandbox right from the composer controls!
  fireEvent.click(screen.getByRole('button', { name: /gpt-6\.3-astra/i }))
  fireEvent.click(screen.getByRole('button', { name: /GPT-5\.3 Codex/i }))
  fireEvent.click(screen.getByRole('button', { name: /协作/ }))
  fireEvent.click(screen.getByRole('button', { name: /只读/ }))

  fireEvent.change(field, { target: { value: '页面模式测试问题' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(await screen.findByText('全屏回复内容')).toBeVisible()
  expect(bodies[0]).toMatchObject({ model: 'gpt-5.3-codex', sandbox: 'read-only' })

  const sidebar = screen.getByRole('complementary', { name: '最近的对话' })
  await waitFor(() => expect(within(sidebar).getByText('页面模式测试问题')).toBeVisible())
  fireEvent.click(screen.getByRole('button', { name: '收为浮窗' }))
  expect(openPanel).toHaveBeenCalledTimes(1)
  expect(sessionStorage.getItem('lgmon-assistant-turns')).toContain('全屏回复内容')
})

const sseEncoder = new TextEncoder()
const sseChunk = (name: string, data: unknown, id?: string) =>
  sseEncoder.encode((id ? 'id: ' + id + '\n' : '') + 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n')

it('keeps Bohemia running when Assistant unmounts mid-turn and resumes seamlessly on remount', async () => {
  localStorage.clear()
  sessionStorage.clear()
  let pushRest: (() => void) | undefined
  let aborted = false
  let chatCalls = 0
  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      chatCalls++
      init?.signal?.addEventListener('abort', () => {
        aborted = true
      })
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(sseChunk('run', { runId: 'run-persist-1', deviceId: '' }))
            controller.enqueue(
              sseChunk('reasoning', {
                id: 'r-1',
                delta: '**核对 EchoLoop 服务状态**\n检查所有监控项与端口。',
                state: 'running',
              }),
            )
            pushRest = () => {
              controller.enqueue(sseChunk('reasoning', { id: 'r-1', text: '**核对 EchoLoop 服务状态**\n检查所有监控项与端口。', state: 'done' }))
              controller.enqueue(sseChunk('text', { delta: '切走页面期间已在后台完整执行完毕。' }))
              controller.enqueue(sseChunk('done', { ok: true }))
              controller.close()
            }
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch,
  )

  const first = render(<AssistantPage openPanel={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '帮我检查 EchoLoop' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  // Codex-style reasoning summary headline appears live while thinking.
  expect(await screen.findByText(/核对 EchoLoop 服务状态/)).toBeVisible()

  // Simulate navigating away from #/assistant (component unmounts mid-stream!).
  first.unmount()
  expect(aborted).toBe(false)

  // Stream finishes while user is browsing another page.
  pushRest?.()

  // User returns to #/assistant: sees the completed answer with zero duplicate queries!
  render(<AssistantPage openPanel={() => {}} />)
  expect(await screen.findByText('切走页面期间已在后台完整执行完毕。')).toBeVisible()
  expect(chatCalls).toBe(1)
})

it('switches to a remote Codex-ready device even when local Codex is unconfigured and rewrites widget links', async () => {
  localStorage.clear()
  sessionStorage.clear()
  const bodies: Record<string, unknown>[] = []
  const remoteStatus = {
    ...status,
    configured: false,
    codex: { ...status.codex, connected: false },
    targets: [
      { id: '', name: '主力 Mac', local: true, os: 'darwin', online: true, codexReady: false, problem: '未接入本机 Codex' },
      {
        id: 'dev-win-office',
        name: '公司 Win',
        local: false,
        os: 'windows',
        online: true,
        codexReady: true,
        codexVersion: '0.177.1',
        model: 'gpt-5.3-codex',
        models: ['gpt-5.3-codex'],
      },
    ],
  }
  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/assistant')) return Response.json(remoteStatus)
      bodies.push(JSON.parse(String(init?.body)))
      return stream([
        ['run', { runId: 'run-remote-1', deviceId: 'dev-win-office' }],
        ['meta', { remoteDeviceId: 'dev-win-office', remoteDeviceName: '公司 Win', model: 'gpt-5.3-codex' }],
        [
          'widget',
          {
            id: 'w-auto-svc',
            kind: 'services',
            source: 'auto',
            deviceId: 'dev-win-office',
            title: '服务实时状态',
            subtitle: '共 2 项 · 正常 1 · 异常 1',
            data: {
              items: [
                { id: 'echoloop', name: 'EchoLoop API', state: 'down', issue: '连接被拒绝', href: '#/monitors/echoloop' },
                { id: 'pg', name: 'PostgreSQL', state: 'up', uptime: 100, href: '#/monitors/pg' },
              ],
            },
          },
        ],
        ['text', { delta: '已检查公司 Win 的服务状态。' }],
        ['done', { ok: true }],
      ])
    }) as unknown as typeof fetch,
  )

  render(<AssistantPage openPanel={() => {}} />)
  // Quick-switch banner inside onboarding lets user jump straight to ready remote device!
  const quickBtn = await screen.findByRole('button', { name: /公司 Win/ })
  fireEvent.click(quickBtn)

  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '检查远端 EchoLoop 服务' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  expect(await screen.findByText('已检查公司 Win 的服务状态。')).toBeVisible()
  expect(bodies[0]).toMatchObject({ deviceId: 'dev-win-office' })

  // Auto-lookup widget defaults to a compact 1-line summary strip, NOT an expanded table!
  const strip = screen.getByRole('button', { name: /服务实时状态/ })
  expect(strip).toHaveAttribute('aria-expanded', 'false')
  expect(within(strip).getByText(/EchoLoop API/)).toBeVisible()
  expect(screen.queryByRole('link', { name: /EchoLoop API/ })).not.toBeInTheDocument()

  // Clicking expands on demand, and links point to #/cloud/dev-win-office/monitors/...
  fireEvent.click(strip)
  const link = screen.getByRole('link', { name: /EchoLoop API/ })
  expect(link).toHaveAttribute('href', '#/cloud/dev-win-office/monitors/echoloop')
})

it('folds long multi-line approval scripts behind an inspect toggle without duplicating the command', async () => {
  localStorage.clear()
  sessionStorage.clear()
  const longScript = Array.from({ length: 12 }, (_, i) => `$line${i} = Get-Process | Select-Object -First ${i + 1}`).join('\n')
  api = new API(
    'fake',
    vi.fn(async (url: unknown) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              sseChunk('confirm', {
                id: 'long-cmd-1',
                kind: 'command',
                label: '执行本机命令',
                subject: longScript,
                command: longScript,
                cwd: 'C:\\Users\\Administrator',
                consequence: '允许只读核对本机进程与端口配置吗？',
                allowSession: true,
              }),
            )
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch,
  )

  render(<Assistant close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '核对进程' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  const card = await screen.findByRole('group', { name: '需要你确认：执行本机命令' })
  // Reason is shown prominently; full 12-line script is collapsed behind toggle and NOT duplicated in title.
  expect(within(card).getByText('允许只读核对本机进程与端口配置吗？')).toBeVisible()
  expect(within(card).queryByText(/\$line11/)).not.toBeInTheDocument()
  const inspectBtn = within(card).getByRole('button', { name: /查看完整命令（12 行）/ })
  fireEvent.click(inspectBtn)
  expect(within(card).getByText(/\$line11/)).toBeVisible()
})

it('renders inline code in rail commentary, Codex code blocks with copy, accurate offline badges, and deduplicates receipt changes', async () => {
  localStorage.clear()
  sessionStorage.clear()
  api = new API(
    'fake',
    vi.fn(async (url: unknown) => {
      const target = String(url)
      if (target.endsWith('/assistant')) return Response.json(readyStatus)
      if (target.endsWith('/assistant/runs/active/events')) return new Response('', { status: 404 })
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(sseChunk('commentary', { id: 'cm1', text: '我先调 `list_monitors` 核对状态。', state: 'done' }))
            controller.enqueue(
              sseChunk('tool', {
                id: 't1',
                name: 'list_monitors',
                label: '看服务列表',
                output: '[{"id":"down-svc"},{"id":"ok-svc"}]',
                durationMs: 4,
                state: 'done',
              }),
            )
            controller.enqueue(
              sseChunk('widget', {
                id: 'w-t1',
                kind: 'services',
                source: 'explicit',
                title: '服务实时状态',
                subtitle: '共 2 项 · 正常 1 · 异常 1',
                data: {
                  items: [
                    { id: 'down-svc', name: '离线服务', state: 'down', uptime: 100.0, latencyMs: 5 },
                    { id: 'ok-svc', name: '健康服务', state: 'up', uptime: 99.9, latencyMs: 12 },
                  ],
                },
              }),
            )
            controller.enqueue(
              sseChunk('widget', {
                id: 'r-chg1',
                kind: 'receipt',
                title: '已添加监控',
                data: {
                  action: 'add_monitor',
                  badges: [{ label: '服务', value: '新服务' }],
                  href: '#/monitors/new',
                },
              }),
            )
            controller.enqueue(sseChunk('change', { id: 'chg1', label: '已添加监控', subject: '新服务', href: '#/monitors/new' }))
            controller.enqueue(
              sseChunk('text', {
                delta: '可以用下面命令检查端口：\n\n```powershell\nGet-NetTCPConnection -LocalPort 3000\n```\n',
              }),
            )
            controller.enqueue(sseChunk('done', { ok: true }))
            controller.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch,
  )

  render(<Assistant close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '检查状态' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  // Code block renders language header + Copy button.
  expect(await screen.findByText(/powershell/i)).toBeVisible()
  expect(screen.getByRole('button', { name: '复制代码' })).toBeVisible()

  // Offline service row shows "离线", NOT green "100.0%".
  const downLink = screen.getByRole('link', { name: /离线服务/ })
  expect(within(downLink).getByText('离线')).toBeVisible()
  expect(within(downLink).queryByText('100.0%')).not.toBeInTheDocument()

  // Expanding collapsed duration-only trace shows styled inline code (no raw backticks) and tool stat "2 项".
  const summaryBtn = screen.getByRole('button', { name: /用时|查看执行过程/ })
  fireEvent.click(summaryBtn)
  expect(screen.getByText('list_monitors').tagName).toBe('CODE')
  expect(screen.getByText('2 项')).toBeVisible()

  // Duplicate Change card matching receipt r-chg1 is suppressed.
  expect(screen.getAllByText(/新服务/)).toHaveLength(1)
})

it('never replays a completed run onto an existing turn even when GET /assistant cached its activeRunId', async () => {
  localStorage.clear()
  sessionStorage.clear()
  let replayCalls = 0
  let started = false
  let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null
  api = new API(
    'fake',
    vi.fn(async (url: unknown) => {
      const target = String(url)
      if (target.endsWith('/assistant')) {
        // Return activeRunId once the turn has started (simulating returning to #/assistant mid-turn).
        return Response.json(started ? { ...readyStatus, activeRunId: 'run_dup1' } : readyStatus)
      }
      if (target.includes('/assistant/runs/run_dup1/events')) {
        replayCalls++
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(sseChunk('run', { runId: 'run_dup1' }, '1'))
              c.enqueue(sseChunk('text', { delta: '唯一回答内容。' }, '2'))
              c.enqueue(sseChunk('done', { ok: true }, '3'))
              c.close()
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      started = true
      return new Response(
        new ReadableStream({
          start(c) {
            streamCtrl = c
            c.enqueue(sseChunk('run', { runId: 'run_dup1' }, '1'))
            c.enqueue(sseChunk('text', { delta: '唯一回答内容。' }, '2'))
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch,
  )

  const first = render(<Assistant close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '检查一次' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  await screen.findByText('唯一回答内容。')

  // Unmount (simulate leaving to Settings) and remount (GET /assistant now returns activeRunId: run_dup1).
  first.unmount()
  render(<Assistant close={() => {}} />)
  await new Promise((r) => setTimeout(r, 30))

  // Complete the in-flight stream: the cached activeRunId must NOT trigger any replay loop!
  streamCtrl!.enqueue(sseChunk('done', { ok: true }, '3'))
  streamCtrl!.close()

  await new Promise((r) => setTimeout(r, 80))
  expect(replayCalls).toBe(0)
  expect(screen.getAllByText('唯一回答内容。')).toHaveLength(1)
})

it('renders syntax-colored terminal output, device-partitioned sidebar history, and styled settings disclosures', async () => {
  localStorage.clear()
  sessionStorage.clear()
  // Seed two conversations on different devices (local + remote LFen-FunPlus)
  localStorage.setItem(
    'lgmon-assistant-chats',
    JSON.stringify([
      {
        id: 'chat-remote-1',
        title: '能看看当前EchoLoop最新开发进度如何吗',
        at: Date.now() - 1000,
        deviceId: 'dev-remote',
        deviceName: 'LFen-FunPlus',
        turns: [{ question: '能看看当前EchoLoop最新开发进度如何吗', answer: '开发进度正常。', at: Date.now() - 1000, ms: 160_000, items: [], asks: [], changes: [] }],
      },
      {
        id: 'chat-local-1',
        title: '查看本机 8080 端口占用',
        at: Date.now() - 60_000,
        turns: [
          {
            question: '查看本机 8080 端口占用',
            answer: '已检查完毕。',
            at: Date.now() - 60_000,
            ms: 160_000,
            items: [
              {
                id: 'cmd-1',
                kind: 'command',
                command: 'git status --short --branch',
                cwd: 'D:\\LFEN_project\\dev_project\\EchoLoop',
                output: '## main...origin/main\n?? docs/plan.md\nName : node.exe\nStatus : running\nfatal: not found',
                exitCode: 1,
                durationMs: 588,
                state: 'failed',
              },
            ],
            asks: [],
            changes: [],
          },
        ],
      },
    ]),
  )
  resetAssistantStoreForTest(true)

  api = new API(
    'fake',
    vi.fn(async (url: unknown) => {
      if (String(url).endsWith('/assistant')) {
        return Response.json({
          ...readyStatus,
          targets: [
            { id: '', name: '本机', local: true, online: true, codexReady: true, model: 'gpt-6.3-astra' },
            { id: 'dev-remote', name: 'LFen-FunPlus', local: false, online: true, codexReady: true, model: 'gpt-6.3-astra' },
          ],
        })
      }
      return Response.json({ ok: true })
    }) as unknown as typeof fetch,
  )

  const ws = render(<AssistantPage openPanel={() => {}} />)
  await screen.findByText('本机', { selector: '.ai-ws-group-name' })
  expect(screen.getByText('LFen-FunPlus', { selector: '.ai-ws-group-name' })).toBeVisible()

  // Pick the local chat that contains a completed command turn (ms = 160_000 -> "用时 2 分 40 秒")
  fireEvent.click(screen.getByRole('button', { name: '查看本机 8080 端口占用' }))
  const foldBtn = await screen.findByRole('button', { name: /用时 2 分 40 秒/ })
  expect(foldBtn.closest('.ai-codex-fold')).not.toHaveAttribute('data-warn')
  fireEvent.click(foldBtn)

  // Failed command (exitCode: 1) auto-opens its syntax-colored terminal output immediately (Codex standard).
  const cmdRow = await screen.findByRole('button', { name: /git status --short --branch/ })
  expect(cmdRow).toHaveAttribute('aria-expanded', 'true')
  expect(ws.container.querySelector('.ai-term-bar')).toBeTruthy()
  expect(ws.container.querySelector('.ai-tl.is-branch')?.textContent).toContain('## main...origin/main')
  expect(ws.container.querySelector('.ai-tl.is-mod')?.textContent).toContain('?? docs/plan.md')
  expect(ws.container.querySelector('.ai-tl-key')?.textContent).toBe('Name')
  expect(ws.container.querySelector('.ai-tl-ok')?.textContent).toBe('running')
  expect(ws.container.querySelector('.ai-tl.is-err')?.textContent).toContain('fatal: not found')
  ws.unmount()

  // AssistantSettings fold disclosures have chevrons and expand .set-model-extra cleanly.
  const setView = render(<AssistantSettings open={() => {}} />)
  const advBtn = await screen.findByRole('button', { name: /高级路径与代理设置/ })
  expect(advBtn.className).toBe('set-fold-link')
  expect(advBtn.querySelector('.set-fold-chev')).toBeTruthy()
  fireEvent.click(advBtn)
  expect(setView.container.querySelector('.set-model-extra')).toBeTruthy()
})

it('groups multi-phase live tool traces by narrative steps, coalesces repeated tools, and exposes standalone effort selector', async () => {
  localStorage.clear()
  sessionStorage.clear()
  resetAssistantStoreForTest(false)

  const bodies: Record<string, unknown>[] = []
  let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null
  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return new Response(
        new ReadableStream({
          start(c) {
            streamCtrl = c
            // Phase 1: narrative + 4 completed tools (including legacy lgmon_call wrapper pair)
            c.enqueue(sseChunk('commentary', { id: 'c1', text: '我先核对异常起始时间。' }))
            c.enqueue(sseChunk('tool', { id: 't1', name: 'list_alerts', label: '看告警', state: 'done', durationMs: 12 }))
            c.enqueue(sseChunk('tool', { id: 't2', name: 'get_monitor', label: '看服务详情', detail: 'Worker 容器', state: 'done', durationMs: 50 }))
            c.enqueue(sseChunk('tool', { id: 't3', name: 'lgmon_call', label: '调用扩展工具', detail: 'list_archives', state: 'done', durationMs: 80 }))
            c.enqueue(sseChunk('tool', { id: 't4', name: 'list_archives', label: '看历史归档', state: 'done', durationMs: 60 }))
            // Phase 2: second narrative + 5 repeated identical get_target_history calls + 1 active running probe
            c.enqueue(sseChunk('commentary', { id: 'c2', text: '告警从 15:20 开始，继续排查历史探测与本机资源。' }))
            for (let i = 1; i <= 5; i++) {
              c.enqueue(
                sseChunk('tool', {
                  id: `h${i}`,
                  name: 'get_target_history',
                  label: '看历史数据',
                  detail: 'Worker 容器',
                  state: 'done',
                  durationMs: 40,
                  output: JSON.stringify({ probes: [1, 2, 3, 4, 5, 6] }),
                }),
              )
            }
            c.enqueue(
              sseChunk('tool', {
                id: 'live-1',
                name: 'explore',
                label: '探测本机资源',
                detail: '17445',
                state: 'running',
              }),
            )
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch,
  )

  const view = render(<AssistantPage openPanel={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())

  // Standalone Reasoning Effort selector opens anchored dialog and updates choice
  const effortTrigger = screen.getByTitle('思考强度（Reasoning Effort）')
  fireEvent.click(effortTrigger)
  const effortDlg = await screen.findByRole('dialog', { name: '选择思考强度' })
  fireEvent.click(within(effortDlg).getByRole('button', { name: /极高|xhigh/i }))
  expect(screen.queryByRole('dialog', { name: '选择思考强度' })).not.toBeInTheDocument()

  // Permission selector opens anchored dialog and closes cleanly on Escape
  fireEvent.click(screen.getByRole('button', { name: /协作/ }))
  expect(await screen.findByRole('dialog', { name: '权限与沙箱档位' })).toBeVisible()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: '权限与沙箱档位' })).not.toBeInTheDocument()

  // Submit question and inspect live phase-grouped UI
  fireEvent.change(field, { target: { value: 'Worker 容器为什么异常？' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  // Both narrative paragraphs appear cleanly at top-level (not buried in a flat list)
  expect(await screen.findByText('我先核对异常起始时间。')).toBeVisible()
  expect(screen.getByText('告警从 15:20 开始，继续排查历史探测与本机资源。')).toBeVisible()
  expect(bodies[0]).toMatchObject({ reasoningEffort: 'xhigh' })

  // Phase 1 auto-collapsed into 1-line summary (3 real tools after stripping redundant lgmon_call wrapper!)
  const clusterBtns = view.container.querySelectorAll('.ai-step-cluster-btn')
  expect(clusterBtns.length).toBeGreaterThanOrEqual(2)
  expect(clusterBtns[0].textContent).toContain('巡检 3 项数据')
  expect(clusterBtns[0]).toHaveAttribute('aria-expanded', 'false')

  // Phase 2 settled burst auto-collapsed ("巡检 5 项数据"); expanding coalesces the 5 identical calls into ×5!
  expect(clusterBtns[1].textContent).toContain('巡检 5 项数据')
  fireEvent.click(clusterBtns[1])
  expect(screen.getByText('×5')).toBeVisible()

  // Live status bar sits at the bottom showing the active tool headline
  const bottomLive = view.container.querySelector('.ai-ca-working.is-bottom')
  expect(bottomLive).toBeTruthy()
  expect(bottomLive?.textContent).toContain('正在探测本机资源「17445」')

  // Finish stream cleanly
  streamCtrl!.enqueue(sseChunk('text', { delta: '已定位到 503 根因。' }))
  streamCtrl!.enqueue(sseChunk('done', { ok: true }))
  streamCtrl!.close()
  expect(await screen.findByText('已定位到 503 根因。')).toBeVisible()
  view.unmount()
})

it('renders a 1-line live thinking bar that tracks real reasoning and grounded agent actions without random filler', () => {
  // Multi-paragraph reasoning tracks the latest section rather than staying frozen on the first heading.
  const multiThought =
    '**核对服务配置**\n读取现有依赖图。\n\n**排查 3036 查询 API**\n3037 正在监听，但本机 3036 查询 API 未启动。'
  const line = extractLiveThought(multiThought)
  expect(line).toContain('排查 3036 查询 API')
  expect(line).toContain('3037 正在监听')

  const baseTurn = {
    question: '梳理 AICS 客诉平台依赖图',
    answer: '',
    items: [],
    changes: [],
    asks: [],
    at: 1000,
  }

  // Initial state: grounded context reading (never random off-topic text)
  const startState = deriveLiveThinkingState(baseTurn, undefined, undefined, undefined, undefined, false, '等待确认')
  expect(startState.kind).toBe('status')
  expect(startState.text).toBe('正在连接本机 Codex 并加载实时上下文…')

  // Active reasoning item: 1-line live thinking mode with expandable full thought
  const activeReason = { kind: 'reasoning' as const, id: 'r1', text: multiThought, state: 'running' as const }
  const thinkState = deriveLiveThinkingState(
    { ...baseTurn, items: [activeReason] },
    undefined,
    undefined,
    undefined,
    activeReason,
    false,
    '等待确认',
  )
  expect(thinkState.kind).toBe('thinking')
  expect(thinkState.tag).toBe('思考')
  expect(thinkState.text).toContain('排查 3036 查询 API')
  expect(thinkState.thoughtText).toBe(multiThought)

  // After running commands with no active thought: grounded command progress
  const afterCmds = deriveLiveThinkingState(
    {
      ...baseTurn,
      items: [
        { kind: 'command', id: 'c1', command: 'git status', displayCommand: 'git status', output: '', state: 'done' },
        { kind: 'command', id: 'c2', command: 'Get-Process', displayCommand: 'Get-Process', output: '', state: 'done' },
      ],
    },
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    '等待确认',
  )
  expect(afterCmds.kind).toBe('status')
  expect(afterCmds.text).toContain('已完成 2 条命令')

  // While answer text streams: accurately reports writing response
  const writingState = deriveLiveThinkingState(
    { ...baseTurn, answer: '发现一处监控盲区。' },
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    '等待确认',
  )
  expect(writingState.kind).toBe('writing')
  expect(writingState.text).toBe('正在输出回复…')
})

it('supports right-dock mode, live page awareness updates, 1-line expandable live thinking, and PageAura edit lifecycle', async () => {
  resetAssistantStoreForTest()
  window.location.hash = '#/boards/home'

  // Verify resolveActivePageContext builds rich summaries for boards, services, cloud boards & alerts
  const boardCtx = resolveActivePageContext({
    hash: '#/boards/home',
    boardList: [
      {
        id: 'home',
        name: 'LFen-Home-Service',
        description: '主站与云端服务',
        url: '#/boards/home',
        monitors: ['m1', 'm2'],
        cardStyle: 'pulse',
        summary: { services: 2, children: 0, up: 1, down: 1, unknown: 0, state: 'down', uptime: 82.6 },
      },
    ],
    monitors: [
      { id: 'm1', name: 'lfen.ink 主站', kind: 'url', state: 'up', overall: 'up', boards: ['home'] } as never,
      {
        id: 'm2',
        name: 'Worker 容器',
        kind: 'url',
        state: 'down',
        overall: 'down',
        issue: 'HTTP 503',
        boards: ['home'],
      } as never,
    ],
    alerts: [],
    remoteBoards: [],
    cloudDevices: [],
    lang: 'zh',
  })
  expect(boardCtx.name).toBe('LFen-Home-Service')
  expect(boardCtx.issueCount).toBe(1)
  expect(boardCtx.summary).toContain('LFen-Home-Service')
  expect(boardCtx.summary).toContain('Worker 容器')
  expect(boardCtx.summary).toContain('HTTP 503')

  const bodies: Record<string, unknown>[] = []
  let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null
  const onSwitchPlacement = vi.fn()

  api = new API(
    'tok',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      if (String(url).endsWith('/assistant/chat')) {
        bodies.push(JSON.parse(String(init?.body || '{}')))
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamCtrl = controller
              controller.enqueue(sseChunk('run', { runId: 'run-u44', at: 1700000100000 }))
              controller.enqueue(sseChunk('meta', { threadId: 'thr-u44', model: 'gpt-6.3-astra' }))
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      return Response.json({})
    }) as unknown as typeof fetch,
  )

  // Harness pairing docked Bohemia with the live PageAura overlay
  function DockHarness() {
    const activity = useAssistantPageActivity()
    return (
      <div>
        <PageAura activity={activity} />
        <Assistant
          mode="dock"
          dockWidth={420}
          onResizeDock={() => {}}
          onSwitchPlacement={onSwitchPlacement}
          close={() => {}}
        />
      </div>
    )
  }

  const view = render(<DockHarness />)
  expect(view.container.querySelector('aside.ai-dock[data-mode="dock"]')).toBeTruthy()

  // Live Page Awareness bar renders current page and reacts immediately to hashchange
  const ctxBar = await screen.findByLabelText('当前页面感知')
  expect(ctxBar).toBeVisible()
  window.location.hash = '#/alerts'
  fireEvent(window, new HashChangeEvent('hashchange'))
  await waitFor(() => expect(ctxBar.textContent).toContain('告警列表'))
  window.location.hash = '#/boards/home'
  fireEvent(window, new HashChangeEvent('hashchange'))
  await waitFor(() => expect(ctxBar.textContent).toContain('home'))

  // Placement switcher toggles dock -> panel
  fireEvent.click(screen.getByLabelText('切换为浮窗'))
  expect(onSwitchPlacement).toHaveBeenCalledWith('panel')

  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())
  fireEvent.change(field, { target: { value: '帮我优化当前页面的服务说明' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  // Request includes rich page context; aura stays silent until a page-relevant tool actually executes.
  await waitFor(() => expect(bodies.length).toBe(1))
  expect((bodies[0].page as Record<string, string>)?.path).toBe('#/boards/home')
  expect(view.container.querySelector('.lm-ai-aura-host')).toBeNull()
  expect(await screen.findByText('正在连接本机 Codex 并加载实时上下文…')).toBeVisible()

  // Live reasoning streams into the single-line thinking strip and expands cleanly on click
  streamCtrl!.enqueue(
    sseChunk('reasoning', { id: 'r-live', text: '**核对服务角色**\n正在检查 Worker 容器说明是否缺失。', state: 'running' }),
  )
  const thinkBtn = await screen.findByRole('button', { name: /核对服务角色/ })
  expect(thinkBtn).toBeVisible()
  fireEvent.click(thinkBtn)
  expect(await screen.findByText('正在检查 Worker 容器说明是否缺失。')).toBeVisible()

  // Mutating tool + change SSE escalate aura to modifying phase
  streamCtrl!.enqueue(
    sseChunk('tool', { id: 't-edit', name: 'edit_monitor', label: '编辑服务', detail: 'Worker 容器', change: true, state: 'running' }),
  )
  await waitFor(() => expect(view.container.querySelector('.lm-ai-aura-host[data-phase="modifying"]')).toBeTruthy())
  streamCtrl!.enqueue(
    sseChunk('tool', { id: 't-edit', name: 'edit_monitor', label: '编辑服务', detail: 'Worker 容器', change: true, state: 'done' }),
  )
  streamCtrl!.enqueue(
    sseChunk('change', { id: 'c-1', label: '更新服务说明', subject: 'Worker 容器', href: '#/monitors/m2' }),
  )
  // Streaming response renders inline streaming caret without redundant top writing bar or orphan .ai-caret dot
  streamCtrl!.enqueue(sseChunk('text', { delta: '已帮你优化完成。' }))
  expect(await screen.findByText('已帮你优化完成。')).toBeVisible()
  expect(view.container.querySelector('.ai-stream-caret')).toBeTruthy()
  expect(view.container.querySelector('.ai-caret')).toBeNull()

  streamCtrl!.enqueue(sseChunk('done', { ok: true }))
  streamCtrl!.close()

  // Stream finishes cleanly with completed emerald aura state
  await waitFor(() => expect(view.container.querySelector('.lm-ai-aura-host[data-phase="completed"]')).toBeTruthy())
  view.unmount()
})

it('renders U46 studio UI: Raycast slash palette, localized effort trigger, context micro-meter, plan progress bar, and concise dock subtitle', async () => {
  localStorage.clear()
  sessionStorage.clear()
  resetAssistantStoreForTest(false)

  api = new API(
    'fake',
    vi.fn(async (url: unknown) => {
      if (String(url).endsWith('/assistant')) return Response.json(readyStatus)
      return stream([
        ['meta', { threadId: 'thr-u46', version: '0.177.1', model: 'gpt-6.3-astra', effort: 'xhigh' }],
        [
          'plan',
          {
            explanation: '检查并优化本机监控配置',
            steps: [
              { step: '盘点现有端口', status: 'completed' },
              { step: '验证进程归属', status: 'in_progress' },
              { step: '更新看板说明', status: 'pending' },
            ],
          },
        ],
        [
          'usage',
          {
            inputTokens: 165000,
            cachedInputTokens: 42000,
            outputTokens: 15000,
            totalTokens: 180000,
            contextWindow: 200000,
          },
        ],
        ['text', { delta: '已完成端口盘点与依赖核对。' }],
        ['done', { ok: true }],
      ])
    }) as unknown as typeof fetch,
  )

  const dock = render(<Assistant mode="dock" dockWidth={420} onResizeDock={() => {}} close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())

  // Dock subtitle stays concise ("Codex v0.177.1") without repeating truncated model name
  expect(dock.container.querySelector('.ai-head-sub')?.textContent).toBe('Codex v0.177.1')

  // Effort trigger displays localized Chinese short label ("中" for default medium -> "极高" for xhigh)
  // and upgrades visual tier metadata + depth intensity gauges inside the frosted popover (U49)
  const effortTrigger = screen.getByTitle('思考强度（Reasoning Effort）')
  expect(effortTrigger.textContent).toContain('中')
  expect(effortTrigger.getAttribute('data-tier')).toBe('mid')
  expect(dock.container.querySelector('.ai-dock-model .ai-model-spark')).toBeTruthy()
  fireEvent.click(effortTrigger)
  const effortDlg = await screen.findByRole('dialog', { name: '选择思考强度' })
  expect(effortDlg.querySelectorAll('.ai-pop-gauge').length).toBeGreaterThanOrEqual(4)
  expect(effortDlg.querySelector('.ai-pop-check-pill')).toBeTruthy()
  fireEvent.click(within(effortDlg).getByRole('button', { name: /极高|xhigh/i }))
  expect(effortTrigger.textContent).toContain('极高')
  expect(effortTrigger.getAttribute('data-tier')).toBe('max')

  // Typing "/" opens Raycast-style slash palette with header legend and all 9 commands including /add, /optimize, /diag, /sql
  fireEvent.change(field, { target: { value: '/' } })
  const slashPop = dock.container.querySelector('.ai-slash-pop')
  expect(slashPop).toBeTruthy()
  expect(slashPop?.querySelector('.ai-slash-head')?.textContent).toContain('快捷命令')
  expect(slashPop?.querySelectorAll('.ai-slash-menu button')).toHaveLength(9)
  expect(slashPop?.textContent).toContain('/add')
  expect(slashPop?.textContent).toContain('/optimize')
  expect(slashPop?.querySelectorAll('.ai-slash-ic')).toHaveLength(9)

  // Send a prompt to inspect Plan progress bar & high-utilization Context Window micro-meter
  fireEvent.change(field, { target: { value: '检查本机服务' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(await screen.findByText('已完成端口盘点与依赖核对。')).toBeVisible()

  // Context window fill micro-meter renders with non-shrinking stat group and high-utilization tone (180k/200k = 90%)
  const meter = dock.container.querySelector('.ai-ctx-meter.is-high')
  expect(meter).toBeTruthy()
  const stat = dock.container.querySelector('.ai-ca-tel-stat')
  expect(stat?.textContent).toContain('180.0k tok')
  expect(stat?.textContent).toContain('(90%)')

  // Expand trace to verify PlanRow progress bar & in_progress normalization
  const foldBtn = dock.container.querySelector('.ai-codex-fold-btn') as HTMLButtonElement
  expect(foldBtn).toBeTruthy()
  fireEvent.click(foldBtn)
  expect(dock.container.querySelector('.ai-plan-prog')).toBeTruthy()
  const planBtn = dock.container.querySelector('.ai-rail-plan .ai-rail-row') as HTMLButtonElement
  expect(planBtn.textContent).toContain('验证进程归属')
  fireEvent.click(planBtn)
  expect(dock.container.querySelector('.ai-rail-plan-steps li[data-status="inProgress"]')).toBeTruthy()
  dock.unmount()

  // Standalone #/assistant hides duplicate sidebar footer placement actions on desktop via .is-mob-only
  const ws = render(<AssistantPage openPanel={() => {}} />)
  await screen.findByLabelText('问波西米亚')
  expect(ws.container.querySelector('.ai-ws-place-row.is-mob-only')).toBeTruthy()
  ws.unmount()
})

it('steers an active turn live via /steer without error and falls back cleanly without false termination banners', async () => {
  localStorage.clear()
  sessionStorage.clear()
  resetAssistantStoreForTest(false)

  let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null
  const steeredTexts: string[] = []
  let cancelCount = 0
  let chatCount = 0

  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url)
      if (u.endsWith('/assistant')) return Response.json(readyStatus)
      if (u.includes('/steer')) {
        const payload = JSON.parse(String(init?.body || '{}')) as { text?: string }
        steeredTexts.push(payload.text || '')
        if (chatCount === 1) {
          streamCtrl?.enqueue(sseChunk('steered', { id: 'steer-1', text: payload.text, at: Date.now() }, '3'))
          streamCtrl?.enqueue(sseChunk('text', { delta: '已按你的实时引导调整并完成检查。' }, '4'))
          streamCtrl?.enqueue(sseChunk('done', { ok: true }, '5'))
          streamCtrl?.close()
          return Response.json({ ok: true, message: '已实时接续当前对话' })
        }
        // Second turn simulates 409 (not steerable yet) -> clean fallback to interrupt-and-continue.
        return Response.json({ error: { code: 'run_not_steerable', message: '暂不支持实时引导' } }, { status: 409 })
      }
      if (u.includes('/cancel')) {
        cancelCount++
        streamCtrl?.enqueue(sseChunk('done', { ok: false, cancelled: true }, '9'))
        streamCtrl?.close()
        return Response.json({ ok: true })
      }
      chatCount++
      if (chatCount <= 2) {
        return new Response(
          new ReadableStream({
            start(c) {
              streamCtrl = c
              c.enqueue(sseChunk('run', { runId: `run_steer_${chatCount}`, at: Date.now() }, '1'))
              c.enqueue(sseChunk('tool', { id: `t-${chatCount}`, name: 'list_monitors', label: '查看服务列表', state: 'running' }, '2'))
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        )
      }
      return stream([
        ['run', { runId: 'run_follow_3', at: Date.now() }],
        ['text', { delta: '已接续执行新指令。' }],
        ['done', { ok: true }],
      ])
    }) as unknown as typeof fetch,
  )

  const view = render(<Assistant mode="dock" dockWidth={420} close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())

  // 1. Start turn 1 -> while busy & typing, both Stop and Steer buttons appear -> Enter steers live with zero error.
  fireEvent.change(field, { target: { value: '先全面巡检一下' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  await screen.findAllByText(/查看服务列表/)

  fireEvent.change(field, { target: { value: '优先看 echoloop-web' } })
  expect(view.container.querySelector('.ai-send.stop.is-secondary')).toBeTruthy()
  expect(view.container.querySelector('.ai-send.is-steer')).toBeTruthy()
  fireEvent.keyDown(field, { key: 'Enter' })

  expect(await screen.findByText('已按你的实时引导调整并完成检查。')).toBeVisible()
  expect(steeredTexts).toEqual(['优先看 echoloop-web'])
  expect(cancelCount).toBe(0)
  expect(view.container.querySelector('.ai-steer-card')?.textContent).toContain('优先看 echoloop-web')
  expect(view.container.querySelector('.ai-error')).toBeNull()

  // 2. Start turn 2 -> /steer returns 409 -> clean interrupt-and-continue with NO scary ai-error banner!
  fireEvent.change(field, { target: { value: '查一下磁盘空间' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  await screen.findByText('查一下磁盘空间')

  fireEvent.change(field, { target: { value: '改查内存占用' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  expect(await screen.findByText('已接续执行新指令。')).toBeVisible()
  expect(cancelCount).toBe(1)
  expect(view.container.querySelector('.ai-error')).toBeNull()
  expect(view.container.querySelector('.ai-continued-note')?.textContent).toContain('已由下方新指令接续')
  view.unmount()
})

it('renders calm monochrome stopped state instead of an error alert when the user clicks Stop', async () => {
  localStorage.clear()
  sessionStorage.clear()
  resetAssistantStoreForTest(false)

  let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null
  api = new API(
    'fake',
    vi.fn(async (url: unknown) => {
      const u = String(url)
      if (u.endsWith('/assistant')) return Response.json(readyStatus)
      if (u.includes('/cancel')) {
        streamCtrl?.enqueue(sseChunk('done', { ok: false, cancelled: true }, '3'))
        streamCtrl?.close()
        return Response.json({ ok: true })
      }
      return new Response(
        new ReadableStream({
          start(c) {
            streamCtrl = c
            c.enqueue(sseChunk('run', { runId: 'run_stop_1', at: Date.now() }, '1'))
            c.enqueue(sseChunk('tool', { id: 'tool-stop-1', name: 'explore', label: '探测本机资源', state: 'running' }, '2'))
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch,
  )

  const view = render(<Assistant mode="dock" dockWidth={420} close={() => {}} />)
  const field = await screen.findByLabelText('问波西米亚')
  await waitFor(() => expect(field).toBeEnabled())

  fireEvent.change(field, { target: { value: '扫描全部端口' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  await screen.findAllByText(/探测本机资源/)

  fireEvent.click(screen.getByRole('button', { name: '停止' }))

  await waitFor(() => {
    expect(view.container.querySelector('.ai-stopped-bar')).toBeTruthy()
  })
  expect(view.container.querySelector('.ai-error')).toBeNull()
  expect(view.container.querySelector('[role="alert"]')).toBeNull()
  expect(screen.getByRole('button', { name: '继续' })).toBeVisible()
  expect(screen.getByRole('button', { name: '重试' })).toBeVisible()
  // Stopped tool must NOT turn the fold divider amber/warning.
  expect(view.container.querySelector('.ai-codex-fold.has-issue')).toBeNull()
  view.unmount()
})

it('streams interactive QuestionCard over SSE, emits notification event, submits answer, and resumes turn cleanly', async () => {
  localStorage.clear()
  sessionStorage.clear()
  resetAssistantStoreForTest(false)

  let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null
  const postedAnswers: Array<{ id?: string; answers?: Record<string, string[]>; cancel?: boolean }> = []
  const notified: CustomEvent[] = []
  const onQuestionEvent = (ev: Event) => {
    notified.push(ev as CustomEvent)
  }
  window.addEventListener('lgmon-bohemia-question', onQuestionEvent)

  api = new API(
    'fake',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url)
      if (u.endsWith('/assistant')) return Response.json(readyStatus)
      if (u.endsWith('/assistant/question')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          id?: string
          answers?: Record<string, string[]>
          cancel?: boolean
        }
        postedAnswers.push(body)
        streamCtrl?.enqueue(
          sseChunk(
            'question_answered',
            { id: body.id, answers: body.answers, cancelled: false, timedOut: false },
            '3',
          ),
        )
        streamCtrl?.enqueue(sseChunk('text', { delta: '好的，已仅重启异常服务并确认恢复。' }, '4'))
        streamCtrl?.enqueue(sseChunk('done', { ok: true }, '5'))
        streamCtrl?.close()
        return Response.json({ ok: true })
      }
      return new Response(
        new ReadableStream({
          start(c) {
            streamCtrl = c
            c.enqueue(sseChunk('run', { runId: 'run_q_1', at: Date.now() }, '1'))
            c.enqueue(
              sseChunk(
                'question',
                {
                  id: 'q_sse_1',
                  source: 'tool',
                  title: '确认处理方式',
                  createdAt: Date.now(),
                  expiresAt: Date.now() + 30 * 60_000,
                  questions: [
                    {
                      id: 'scope',
                      header: '恢复策略',
                      question: '检测到支付服务异常，你想怎么处理？',
                      options: [
                        { label: '仅重启异常服务', description: '影响最小' },
                        { label: '先导出诊断日志', description: '不改动运行中进程' },
                      ],
                    },
                  ],
                },
                '2',
              ),
            )
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }) as unknown as typeof fetch,
  )

  function IndicatorProbe() {
    const ind = useAssistantIndicator()
    return <output data-testid="q-indicator">{ind.pendingQuestionCount}</output>
  }

  try {
    const view = render(
      <>
        <IndicatorProbe />
        <Assistant mode="dock" dockWidth={420} close={() => {}} />
      </>,
    )
    const field = await screen.findByLabelText('问波西米亚')
    await waitFor(() => expect(field).toBeEnabled())

    fireEvent.change(field, { target: { value: '帮我处理支付服务异常' } })
    fireEvent.keyDown(field, { key: 'Enter' })

    expect(await screen.findByText('检测到支付服务异常，你想怎么处理？')).toBeVisible()
    expect(screen.getByTestId('q-indicator').textContent).toBe('1')
    expect(notified).toHaveLength(1)
    expect(notified[0]?.detail?.id).toBe('q_sse_1')

    fireEvent.click(screen.getByRole('radio', { name: /仅重启异常服务/ }))
    fireEvent.click(screen.getByRole('button', { name: '提交回答' }))

    expect(await screen.findByText('好的，已仅重启异常服务并确认恢复。')).toBeVisible()
    expect(postedAnswers).toEqual([{ id: 'q_sse_1', answers: { scope: ['仅重启异常服务'] } }])
    await waitFor(() => {
      expect(screen.getByTestId('q-indicator').textContent).toBe('0')
    })
    expect(view.container.querySelector('.ai-qcard-done')).toBeTruthy()
    expect(view.container.querySelector('.ai-error')).toBeNull()
    view.unmount()
  } finally {
    window.removeEventListener('lgmon-bohemia-question', onQuestionEvent)
  }
})
