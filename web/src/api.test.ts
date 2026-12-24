/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { describe, expect, it, vi } from 'vitest'
import { API, APIError, quoteSQL, readEvents, stream } from './api'

describe('HTTP authentication and errors', () => {
  it('keeps credentials in the header and learns the actual scope', async () => {
    const fetcher = vi.fn(
        async (_input: RequestInfo | URL, _init?: RequestInit) =>
          new Response('[]', { headers: { 'X-Lgmon-Scope': 'config' } }),
      ),
      api = new API('fake-private', fetcher)
    await api.request('/collectors')
    expect(fetcher).toHaveBeenCalledWith(
      '/api/v1/collectors',
      expect.objectContaining({
        redirect: 'error',
        credentials: 'omit',
        headers: { Authorization: 'Bearer fake-private' },
      }),
    )
    expect(api.scope).toBe('config')
    expect(fetcher.mock.calls[0][0]).not.toContain('fake-private')
  })
  it('uses Chinese network and malformed-response errors without showing upstream bodies', async () => {
    const offline = new API(
      'fake',
      vi.fn(async () => {
        throw new Error('FAKE_PRIVATE_NETWORK')
      }),
    )
    await expect(offline.request('/collectors')).rejects.toThrow('无法连接监控器')
    const malformed = new API(
      'fake',
      vi.fn(async () => new Response('FAKE_PRIVATE_BODY')),
    )
    await expect(malformed.request('/collectors')).rejects.toThrow('数据格式无效')
    const unauthorized = new API(
        'fake',
        vi.fn(async () => new Response('{"error":{"message":"访问令牌无效"}}', { status: 401 })),
      ),
      callback = vi.fn()
    unauthorized.onUnauthorized = callback
    await expect(unauthorized.request('/collectors')).rejects.toEqual(new APIError('访问令牌无效', 401))
    expect(callback).toHaveBeenCalledOnce()
  })
  it('does not invoke onUnauthorized for non-session 401 error codes', async () => {
    const callback = vi.fn()
    const api = new API(
      'fake',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code: 'admin_whitelist_required', message: '请使用管理员密码登录' } }),
            { status: 401 },
          ),
      ),
    )
    api.onUnauthorized = callback
    await expect(api.request('/license/admin', { method: 'POST', body: '{}' })).rejects.toEqual(
      new APIError('请使用管理员密码登录', 401, [], 'admin_whitelist_required'),
    )
    expect(callback).not.toHaveBeenCalled()
  })
  it('invokes onUnauthorized for lgmon bearer 401 responses with unauthorized code', async () => {
    const callback = vi.fn()
    const api = new API(
      'fake',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code: 'unauthorized', message: '请提供有效的访问令牌' } }),
            { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="lgmon"' } },
          ),
      ),
    )
    api.onUnauthorized = callback
    await expect(api.request('/collectors')).rejects.toEqual(
      new APIError('请提供有效的访问令牌', 401, [], 'unauthorized'),
    )
    expect(callback).toHaveBeenCalledOnce()
  })
  it('quotes collector identities as a single SQL literal', () => {
    expect(quoteSQL("node' OR 1=1 --")).toBe("'node'' OR 1=1 --'")
  })
  it('caches GET ETag responses, returns cached object on 304, and invalidates on mutations', async () => {
    let call = 0
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      call++
      const headers = (init?.headers || {}) as Record<string, string>
      if (init?.method === 'POST') return new Response('{"ok":true}')
      if (headers['If-None-Match'] === 'W/"abc"') return new Response(null, { status: 304 })
      return new Response(JSON.stringify({ n: call }), { headers: { ETag: 'W/"abc"' } })
    })
    const api = new API('fake', fetcher)
    const first = await api.request<{ n: number }>('/boards')
    const second = await api.request<{ n: number }>('/boards')
    expect(second).toBe(first)
    expect(fetcher.mock.calls[1][1]?.headers).toMatchObject({ 'If-None-Match': 'W/"abc"' })
    await api.request('/boards', { method: 'POST', body: '{}' })
    const third = await api.request<{ n: number }>('/boards')
    expect(third).toEqual({ n: 4 })
    expect((fetcher.mock.calls[3][1]?.headers as Record<string, string>)['If-None-Match']).toBeUndefined()
  })
  it('keeps GET ETag cache across read-only POST /query calls', async () => {
    let calls = 0
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls++
      const headers = (init?.headers || {}) as Record<string, string>
      if (String(input).endsWith('/query')) {
        return new Response(JSON.stringify({ columns: ['n'], rows: [[1]], truncated: false }))
      }
      if (headers['If-None-Match'] === 'W/"keep"') return new Response(null, { status: 304 })
      return new Response(JSON.stringify({ ok: calls }), { headers: { ETag: 'W/"keep"' } })
    })
    const api = new API('fake', fetcher)
    const first = await api.request<{ ok: number }>('/monitors')
    await api.query('SELECT 1')
    const second = await api.request<{ ok: number }>('/monitors')
    expect(second).toBe(first)
    expect(fetcher.mock.calls[2][1]?.headers).toMatchObject({ 'If-None-Match': 'W/"keep"' })
  })
})

describe('SSE transport', () => {
  it('ignores routine sample events for full invalidation while reloading on target/alert changes', async () => {
    const controller = new AbortController()
    const payload = new TextEncoder().encode(
      'event: sample\ndata: {"kind":"process_sample"}\n\n' +
        'event: target\ndata: {"kind":"target_status"}\n\n' +
        'event: alert\ndata: {"alert":{}}\n\n',
    )
    const received: string[] = []
    const fetcher = vi.fn(async () => {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(payload)
            ctrl.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    })
    const invalidate = vi.fn(() => {
      if (received.includes('alert')) controller.abort()
    })
    await stream(
      new API('fake', fetcher),
      controller.signal,
      () => {},
      invalidate,
      undefined,
      undefined,
      (event) => received.push(event),
    )
    expect(received).toEqual(['sample', 'target', 'alert'])
    // 1 on initial connect + 1 for target + 1 for alert (sample must not trigger invalidate).
    expect(invalidate).toHaveBeenCalledTimes(3)
  })
  it('decodes fragmented UTF-8, CRLF, multiline data, heartbeat and reset', async () => {
    const content = new TextEncoder().encode(
      'event: alert\r\ndata: 中文\r\ndata: second\r\n\r\n: heartbeat\r\n\r\nevent: reset\r\ndata: {}\r\n\r\n',
    )
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < content.length; i++) controller.enqueue(content.slice(i, i + 1))
        controller.close()
      },
    })
    const events: [string, string][] = []
    await readEvents(body, new AbortController().signal, (name, data) => events.push([name, data]))
    expect(events).toEqual([
      ['alert', '中文\nsecond'],
      ['heartbeat', ''],
      ['reset', '{}'],
    ])
  })
  it('cancels a pending reader and does not reconnect after abort', async () => {
    const controller = new AbortController(),
      cancel = vi.fn(),
      fetcher = vi.fn(
        async () =>
          new Response(new ReadableStream({ cancel }), { headers: { 'Content-Type': 'text/event-stream' } }),
      ),
      invalidate = vi.fn()
    const running = stream(
      new API('fake', fetcher),
      controller.signal,
      (value) => {
        if (value === 'connected') queueMicrotask(() => controller.abort())
      },
      invalidate,
    )
    await running
    expect(fetcher).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalled()
    expect(invalidate).toHaveBeenCalledOnce()
  })
  it('rejects oversized unterminated events', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024 * 1024 + 1))
        controller.close()
      },
    })
    await expect(readEvents(body, new AbortController().signal, () => {})).rejects.toThrow('实时事件过大')
  })
})
