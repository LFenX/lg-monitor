/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { App } from './App'
import type { Host } from './launcher'
import { keptKey } from './tokens'

let script: HTMLScriptElement
let authorizations: string[]

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  window.location.hash = '#/'
  script = document.createElement('script')
  script.id = 'lgmon-session'
  script.type = 'application/json'
  script.textContent = JSON.stringify({ token: 'fake-old-local', scope: 'read' })
  document.head.append(script)
  authorizations = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      // lgmon restarted: the page it serves now carries a new session.
      if (path === '/' || path === location.pathname)
        return new Response(
          '<!doctype html><script id="lgmon-session" type="application/json">{"token":"fake-new-local","scope":"read"}</script>',
          { headers: { 'Content-Type': 'text/html' } },
        )
      const authorization = String((init?.headers as Record<string, string>)?.Authorization)
      authorizations.push(authorization)
      if (authorization.includes('fake-old-local'))
        return Response.json(
          { error: { code: 'unauthorized', message: '请提供有效的访问令牌' } },
          { status: 401 },
        )
      const headers = { 'X-Lgmon-Scope': 'read' }
      if (path.endsWith('/stream'))
        return new Response(new ReadableStream(), {
          headers: { ...headers, 'Content-Type': 'text/event-stream' },
        })
      if (path.endsWith('/config/targets')) return Response.json({ targets: [] }, { headers })
      if (path.endsWith('/config/notifiers'))
        return Response.json({ feishuApps: [], notifiers: [] }, { headers })
      if (path.endsWith('/notifications/pause')) return Response.json({ paused: false }, { headers })
      if (path.endsWith('/query'))
        return Response.json({ columns: [], rows: [], truncated: false }, { headers })
      if (
        /\/(collectors|targets|alerts|rule-errors|monitors|boards|dashboards|agents|lan\/remote)$/.test(path)
      )
        return Response.json([], { headers })
      return Response.json({}, { headers })
    }),
  )
})
afterEach(() => {
  script.remove()
  const host = window as unknown as Host
  delete host.lgmonLauncher
  delete host.lgmonDesktop
  delete host.lgmonCustomChrome
  delete host.chrome
  vi.unstubAllGlobals()
})

it('picks up the new session lgmon put in its page instead of asking for a token after a restart', async () => {
  render(<App />)
  await waitFor(() => expect(authorizations.some((value) => value.includes('fake-new-local'))).toBe(true))
  await waitFor(() => expect(screen.queryByText('正在读取监控数据…')).not.toBeInTheDocument())
  expect(screen.queryByText('访问令牌已失效，请重新连接监控器。')).not.toBeInTheDocument()
  expect(screen.queryByPlaceholderText('粘贴令牌')).not.toBeInTheDocument()
})

it('still asks for a token when the page has no new session to offer', async () => {
  script.textContent = JSON.stringify({ token: 'fake-old-local', scope: 'read' })
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
    if (String(input) === '/' || String(input) === location.pathname)
      return new Response('<!doctype html><p>no session here</p>', {
        headers: { 'Content-Type': 'text/html' },
      })
    return Response.json(
      { error: { code: 'unauthorized', message: '请提供有效的访问令牌' } },
      { status: 401 },
    )
  })
  render(<App />)
  expect(await screen.findByText('访问令牌已失效，请重新连接监控器。')).toBeVisible()
})

it('falls back to the local session instead of showing login when a kept token expires', async () => {
  localStorage.setItem(keptKey, 'fake-revoked-kept')
  script.textContent = JSON.stringify({ token: 'fake-old-local', scope: 'read' })
  const baseFetch = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const authorization = String((init?.headers as Record<string, string>)?.Authorization || '')
    if (authorization.includes('fake-revoked-kept')) {
      return Response.json(
        { error: { code: 'unauthorized', message: '请提供有效的访问令牌' } },
        { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="lgmon"' } },
      )
    }
    return baseFetch(input, init)
  })
  render(<App />)
  await waitFor(() => expect(authorizations.some((value) => value.includes('fake-new-local'))).toBe(true))
  expect(localStorage.getItem(keptKey)).toBeNull()
  expect(screen.queryByText('访问令牌已失效，请重新连接监控器。')).not.toBeInTheDocument()
  expect(screen.queryByPlaceholderText('粘贴令牌')).not.toBeInTheDocument()
})

it('retries transient network errors while recovering the local session during a restart or listener rebind', async () => {
  let rootAttempts = 0
  const baseFetch = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path === '/' || path === location.pathname || path === '/api/v1/session') {
      rootAttempts++
      if (rootAttempts <= 2) throw new TypeError('Failed to fetch')
    }
    return baseFetch(input, init)
  })
  render(<App />)
  await waitFor(() => expect(authorizations.some((value) => value.includes('fake-new-local'))).toBe(true), {
    timeout: 4000,
  })
  expect(screen.queryByText('访问令牌已失效，请重新连接监控器。')).not.toBeInTheDocument()
})

it('does not log out on a spurious 401 when the server confirms the same local session is still valid', async () => {
  let first401 = true
  const baseFetch = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path === '/' || path === location.pathname) {
      return new Response(
        '<!doctype html><script id="lgmon-session" type="application/json">{"token":"fake-old-local","scope":"read"}</script>',
        { headers: { 'Content-Type': 'text/html' } },
      )
    }
    if (first401 && path.endsWith('/monitors')) {
      first401 = false
      return Response.json(
        { error: { code: 'unauthorized', message: '请提供有效的访问令牌' } },
        { status: 401 },
      )
    }
    const headers = { 'X-Lgmon-Scope': 'read' }
    if (path.endsWith('/stream'))
      return new Response(new ReadableStream(), {
        headers: { ...headers, 'Content-Type': 'text/event-stream' },
      })
    if (path.endsWith('/collectors')) return Response.json([], { headers })
    return baseFetch(input, {
      ...init,
      headers: { ...(init?.headers as Record<string, string>), Authorization: 'Bearer fake-new-local' },
    })
  })
  render(<App />)
  await waitFor(() => expect(first401).toBe(false))
  await waitFor(() => expect(screen.queryByText('正在读取监控数据…')).not.toBeInTheDocument())
  expect(screen.queryByText('访问令牌已失效，请重新连接监控器。')).not.toBeInTheDocument()
  expect(screen.queryByPlaceholderText('粘贴令牌')).not.toBeInTheDocument()
})

it('shows desktop client reconnect and exit controls instead of remote-web copy when desktop client disconnects', async () => {
  const user = userEvent.setup()
  const postMessage = vi.fn()
  const host = window as unknown as Host
  host.lgmonLauncher = true
  host.lgmonDesktop = true
  host.lgmonCustomChrome = true
  host.chrome = { webview: { postMessage } }

  let offerSession = false
  const baseFetch = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path === '/' || path === location.pathname) {
      if (!offerSession) {
        return new Response('<!doctype html><p>no session yet</p>', {
          headers: { 'Content-Type': 'text/html' },
        })
      }
      return baseFetch(input, init)
    }
    if (path === '/api/v1/session') {
      return offerSession
        ? Response.json({ token: 'fake-new-local', scope: 'read' })
        : Response.json({ error: { code: 'local_only', message: 'nope' } }, { status: 403 })
    }
    return baseFetch(input, init)
  })

  render(<App />)
  expect(await screen.findByRole('heading', { name: '连接本机监控服务' })).toBeVisible()
  expect(screen.getByText('与本机监控服务的连接已断开，请重新连接监控器。')).toBeVisible()
  expect(screen.queryByText(/你是从别的设备打开的 lgmon 网页/)).not.toBeInTheDocument()

  // Desktop client always has an explicit exit option.
  await user.click(screen.getByRole('button', { name: '退出客户端' }))
  expect(postMessage).toHaveBeenCalledWith(JSON.stringify({ type: 'window-close' }))

  // Manual token fallback uses client wording, not browser wording.
  await user.click(screen.getByText('使用访问令牌手动连接（高级）'))
  await user.click(screen.getByRole('radio', { name: '这台电脑上一直用' }))
  expect(screen.getByText(/保存在本机客户端里/)).toBeVisible()
  expect(screen.queryByText(/这个浏览器/)).not.toBeInTheDocument()

  // Clicking reconnect recovers the local session in-place once the service is back.
  offerSession = true
  await user.click(screen.getByRole('button', { name: '重新连接本机监控器' }))
  await waitFor(() => expect(authorizations.some((value) => value.includes('fake-new-local'))).toBe(true))
  await waitFor(() => expect(screen.queryByRole('heading', { name: '连接本机监控服务' })).not.toBeInTheDocument())
})
