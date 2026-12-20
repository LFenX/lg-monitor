/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { API } from './api'
import { I18nProvider } from './i18n'
import { UpdateRow } from './launcher'
import { State } from './state'
import { HostUpdateRow, UpdateCard, UpdateLink } from './update'
import { useSystemUpdate } from './WebUpdate'

type Host = { chrome?: unknown; lgmonLauncher?: boolean }

afterEach(() => {
  delete (window as unknown as Host).chrome
  delete (window as unknown as Host).lgmonLauncher
})

function fromWindow(detail: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new CustomEvent('lgmon-host', { detail: { type: 'update', ...detail } }))
  })
}

function inWindow() {
  const posted: unknown[] = []
  ;(window as unknown as Host).lgmonLauncher = true
  ;(window as unknown as Host).chrome = {
    webview: { postMessage: (message: string) => posted.push(JSON.parse(message)) },
  }
  return posted
}

it('keeps checking in the footer and shows the card only when there is an update to act on', () => {
  const posted = inWindow()
  render(
    <>
      <div data-testid="top">
        <UpdateCard />
      </div>
      <div data-testid="foot">
        <UpdateLink />
      </div>
    </>,
  )
  // Both parts share one question to the window.
  expect(posted).toEqual([{ type: 'update-check' }])
  const top = screen.getByTestId('top')
  fromWindow({ state: 'dev' })
  expect(top).toBeEmptyDOMElement()
  expect(screen.getByTestId('foot')).toBeEmptyDOMElement()
  fromWindow({ state: 'checking' })
  expect(screen.getByRole('button', { name: '正在检查更新…' })).toBeDisabled()
  expect(top).toBeEmptyDOMElement()
  fromWindow({ state: 'error', during: 'check', message: '连不上发布页' })
  expect(top).toBeEmptyDOMElement()
  fireEvent.click(screen.getByRole('button', { name: '检查更新失败，点击重试' }))
  fromWindow({ state: 'none', current: '0.8.0' })
  expect(top).toBeEmptyDOMElement()
  fireEvent.click(screen.getByRole('button', { name: 'v0.8.0 · 自动检查更新' }))

  fromWindow({ state: 'available', version: '0.9.0', hasPage: true, size: 28_400_000 })
  expect(screen.getByText('发现新版本 0.9.0')).toBeVisible()
  expect(screen.getByText(/约 28.4 MB/)).toBeVisible()
  expect(screen.getByTestId('foot')).toBeEmptyDOMElement()
  fireEvent.click(screen.getByRole('button', { name: '更新内容' }))
  fireEvent.click(screen.getByRole('button', { name: '立即更新' }))
  fromWindow({ state: 'downloading', version: '0.9.0', done: 7_100_000, total: 28_400_000 })
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25')
  expect(screen.getByText('7.1 / 28.4 MB')).toBeVisible()
  fromWindow({ state: 'error', during: 'download', message: '下载中断了，请重试' })
  expect(screen.getByText('下载中断了，请重试')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  fromWindow({ state: 'ready', version: '0.9.0' })
  expect(screen.getByText('0.9.0 已下载完成')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '重启并更新' }))
  expect(posted).toEqual([
    { type: 'update-check' },
    { type: 'update-refresh' },
    { type: 'update-refresh' },
    { type: 'update-notes' },
    { type: 'update-download' },
    { type: 'update-download' },
    { type: 'update-apply' },
  ])
})

it('stays out of the way in an ordinary browser', () => {
  const post = vi.fn()
  ;(window as unknown as Host).chrome = { webview: { postMessage: post } }
  const { container } = render(
    <>
      <UpdateCard />
      <UpdateLink />
    </>,
  )
  fromWindow({ state: 'available', version: '0.9.0' })
  expect(container).toBeEmptyDOMElement()
  expect(post).not.toHaveBeenCalled()
})

it('prevents stale GET /system/update from clobbering POST checking state and clears handoff on recheck', async () => {
  let resolveInitialGet: ((res: Response) => void) | null = null
  let postCount = 0
  const api = new API('tok', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '')
    if (path === '/stream')
      return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
    if (path === '/system/update' && (!init?.method || init.method === 'GET')) {
      if (!resolveInitialGet) {
        return await new Promise<Response>((resolve) => {
          resolveInitialGet = resolve
        })
      }
      return Response.json({ state: 'available', current: '0.45.0', version: '0.46.0', platform: 'windows' })
    }
    if (path === '/system/update' && init?.method === 'POST') {
      postCount += 1
      const body = JSON.parse(String(init.body || '{}')) as { action?: string }
      if (body.action === 'apply') {
        return Response.json({ state: 'window', current: '0.45.0', version: '0.46.0', platform: 'windows' })
      }
      if (postCount === 1) {
        return Response.json({ state: 'checking', current: '0.45.0', platform: 'windows' })
      }
      return Response.json({ state: 'none', current: '0.45.0', version: '0.45.0', platform: 'windows' })
    }
    if (path === '/guide') {
      return Response.json({
        product: 'lgmon',
        version: '0.45.0',
        scope: 'admin',
        canConfigure: true,
        install: { executable: 'lgmon', home: 'home', personal: true, url: 'http://127.0.0.1:7444' },
        state: {},
        collectors: [],
        steps: [],
        modules: [],
        workflow: [],
      })
    }
    if (path === '/notifiers') return Response.json({ notifiers: [] })
    if (path === '/notifications/pause') return Response.json({ paused: false, until: null })
    return Response.json([])
  }) as typeof fetch)

  function Probe() {
    const { update, handoff, checkNow, applyUpdate } = useSystemUpdate(true, false)
    return (
      <div>
        <span data-testid="state">{update?.state || 'null'}</span>
        <span data-testid="handoff">{handoff}</span>
        <button type="button" onClick={checkNow}>
          check
        </button>
        <button type="button" onClick={applyUpdate}>
          apply
        </button>
      </div>
    )
  }

  render(
    <I18nProvider initialLocale="zh">
      <State api={api} scope="admin" guest={false} theme="light">
        <Probe />
      </State>
    </I18nProvider>,
  )

  await waitFor(() => expect(resolveInitialGet).not.toBeNull())
  // Trigger manual check while initial GET is still in flight.
  fireEvent.click(screen.getByRole('button', { name: 'check' }))
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('checking'))

  // Now resolve the stale initial GET with 'idle' — it must NOT overwrite 'checking'.
  act(() => {
    resolveInitialGet?.(Response.json({ state: 'idle', current: '0.45.0', platform: 'windows' }))
  })
  await act(async () => {
    await Promise.resolve()
  })
  expect(screen.getByTestId('state')).toHaveTextContent('checking')

  // Apply sets handoff='sent', then a later manual check returning 'none' must clear handoff back to 'idle'.
  fireEvent.click(screen.getByRole('button', { name: 'apply' }))
  await waitFor(() => expect(screen.getByTestId('handoff')).toHaveTextContent('sent'))
  fireEvent.click(screen.getByRole('button', { name: 'check' }))
  await waitFor(() => expect(screen.getByTestId('handoff')).toHaveTextContent('idle'))
  expect(screen.getByTestId('state')).toHaveTextContent('none')
})

it('UpdateRow does not install remote Android APK onto local phone or POST apply on remote Android host', async () => {
  const startApkUpdate = vi.fn()
  const postedActions: string[] = []
  ;(window as unknown as { LgmonAndroid?: Record<string, unknown> }).LgmonAndroid = {
    getHostInfo: () => JSON.stringify({ mode: 'remote', baseUrl: 'https://peer.ts.net:7444', hasToken: true }),
    startApkUpdate,
  }
  try {
    const api = new API('tok', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace('/api/v1', '')
      if (path === '/stream')
        return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
      if (path === '/system/update' && (!init?.method || init.method === 'GET')) {
        return Response.json({
          state: 'available',
          current: '0.45.0',
          version: '0.46.0',
          platform: 'android',
          downloadUrl: 'https://github.com/LFenX/lg-monitor/releases/download/v0.46.0/lgmon-android-0.46.0.apk',
          sha256: 'a'.repeat(64),
        })
      }
      if (path === '/system/update' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}')) as { action?: string }
        postedActions.push(String(body.action || ''))
        return Response.json({ state: 'available', current: '0.45.0', version: '0.46.0', platform: 'android' })
      }
      if (path === '/notifiers') return Response.json({ notifiers: [] })
      if (path === '/notifications/pause') return Response.json({ paused: false, until: null })
      return Response.json([])
    }) as typeof fetch)

    render(
      <I18nProvider initialLocale="zh">
        <State api={api} scope="admin" guest={false} theme="light">
          <UpdateRow version="0.45.0" />
        </State>
      </I18nProvider>,
    )

    const btn = await screen.findByRole('button', { name: '立即更新' })
    fireEvent.click(btn)
    await waitFor(() =>
      expect(screen.getByText('请在目标 Android 设备本地打开 lgmon 应用执行更新')).toBeVisible(),
    )
    expect(startApkUpdate).not.toHaveBeenCalled()
    expect(postedActions).not.toContain('apply')
  } finally {
    delete (window as unknown as { LgmonAndroid?: Record<string, unknown> }).LgmonAndroid
  }
})

it('does not let overtaken initial GET or visibilitychange preempt in-flight apply handoff', async () => {
  let resolveInitialGet: ((res: Response) => void) | null = null
  let resolveApply: ((res: Response) => void) | null = null
  const posted: Array<{ action?: string; force?: boolean }> = []
  const api = new API('tok', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '')
    if (path === '/stream')
      return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
    if (path === '/system/update' && (!init?.method || init.method === 'GET')) {
      return await new Promise<Response>((resolve) => {
        resolveInitialGet = resolve
      })
    }
    if (path === '/system/update' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}')) as { action?: string; force?: boolean }
      posted.push(body)
      if (body.action === 'apply') {
        return await new Promise<Response>((resolve) => {
          resolveApply = resolve
        })
      }
      return Response.json({ state: 'available', current: '0.45.0', version: '0.46.0', platform: 'windows' })
    }
    if (path === '/notifiers') return Response.json({ notifiers: [] })
    if (path === '/notifications/pause') return Response.json({ paused: false, until: null })
    return Response.json([])
  }) as typeof fetch)

  function Probe() {
    const { handoff, applyUpdate } = useSystemUpdate(true, true)
    return (
      <div>
        <span data-testid="handoff">{handoff}</span>
        <button type="button" onClick={applyUpdate}>
          apply
        </button>
      </div>
    )
  }

  render(
    <I18nProvider initialLocale="zh">
      <State api={api} scope="admin" guest={false} theme="light">
        <Probe />
      </State>
    </I18nProvider>,
  )

  await waitFor(() => expect(resolveInitialGet).not.toBeNull())
  // User triggers apply while initial GET is still in flight.
  fireEvent.click(screen.getByRole('button', { name: 'apply' }))
  await waitFor(() => expect(screen.getByTestId('handoff')).toHaveTextContent('pending'))

  // Overtaken initial GET settles + visibilitychange fires while apply is pending: neither may fire a background check.
  act(() => {
    resolveInitialGet?.(Response.json({ state: 'available', current: '0.45.0', version: '0.46.0', platform: 'windows' }))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await act(async () => {
    await Promise.resolve()
  })
  expect(posted).toEqual([{ action: 'apply' }])

  // Apply finishes and transitions cleanly to sent.
  act(() => {
    resolveApply?.(Response.json({ state: 'window', current: '0.45.0', version: '0.46.0', platform: 'windows' }))
  })
  await waitFor(() => expect(screen.getByTestId('handoff')).toHaveTextContent('sent'))
})

it('HostUpdateRow formats rollback version cleanly without double v and retries apply errors via update-download', () => {
  const posted = inWindow()
  render(
    <I18nProvider initialLocale="zh">
      <HostUpdateRow version="0.45.0" />
    </I18nProvider>,
  )
  fromWindow({ state: 'downloading', mode: 'rollback', current: '0.45.0', version: '0.44.1', done: 1_000_000, total: 2_000_000 })
  expect(screen.getByText(/正在下载 v0\.44\.1…/)).toBeVisible()
  expect(screen.queryByText(/vv0\.44\.1/)).toBeNull()

  fromWindow({ state: 'ready', mode: 'rollback', current: '0.45.0', version: '0.44.1' })
  expect(screen.getByText('v0.44.1 已下载并校验完成')).toBeVisible()

  fromWindow({ state: 'error', mode: 'rollback', during: 'apply', current: '0.45.0', version: '0.44.1', message: '启动失败' })
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(posted).toContainEqual({ type: 'update-download' })
})
