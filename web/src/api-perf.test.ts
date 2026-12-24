/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { describe, expect, it, vi } from 'vitest'
import { API, stream } from './api'
import { quantizeAlertSince } from './Alerts'
import type { NotificationPause } from './types'

describe('API performance optimizations', () => {
  it('deduplicates concurrent identical GET requests into one underlying fetch', async () => {
    let release!: (res: Response) => void
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve
        }),
    )
    const api = new API('fake-token', fetcher)
    const p1 = api.request<{ ok: number }>('/boards')
    const p2 = api.request<{ ok: number }>('/boards')
    expect(fetcher).toHaveBeenCalledTimes(1)
    release(Response.json({ ok: 42 }))
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual({ ok: 42 })
    expect(r2).toBe(r1)
  })

  it('supports per-caller AbortSignal and only aborts the underlying fetch when all callers abort', async () => {
    let underlyingSignal: AbortSignal | undefined
    let release!: (res: Response) => void
    const fetcher = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      underlyingSignal = init?.signal ?? undefined
      return new Promise<Response>((resolve, reject) => {
        release = resolve
        underlyingSignal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
          once: true,
        })
      })
    })
    const api = new API('fake-token', fetcher)

    // Case 1: 1 of 2 callers aborts -> underlying fetch stays alive and 2nd caller resolves.
    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = api.request<{ v: number }>('/monitors', { signal: c1.signal })
    const p2 = api.request<{ v: number }>('/monitors', { signal: c2.signal })
    expect(fetcher).toHaveBeenCalledTimes(1)
    c1.abort()
    await expect(p1).rejects.toThrow()
    expect(underlyingSignal?.aborted).toBe(false)
    release(Response.json({ v: 1 }))
    await expect(p2).resolves.toEqual({ v: 1 })

    // Case 2: ALL callers abort -> underlying fetch IS aborted.
    const c3 = new AbortController()
    const c4 = new AbortController()
    const p3 = api.request<{ v: number }>('/targets', { signal: c3.signal })
    const p4 = api.request<{ v: number }>('/targets', { signal: c4.signal })
    expect(fetcher).toHaveBeenCalledTimes(2)
    c3.abort()
    await expect(p3).rejects.toThrow()
    expect(underlyingSignal?.aborted).toBe(false)
    c4.abort()
    await expect(p4).rejects.toThrow()
    expect(underlyingSignal?.aborted).toBe(true)

    // Case 3: pre-aborted caller rejects immediately without issuing a fetch.
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(api.request('/alerts', { signal: preAborted.signal })).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('retains up to 128 ETag entries in LRU order without evicting at 32', async () => {
    const etagSeen = new Map<string, string | undefined>()
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match']
      etagSeen.set(path, inm)
      const tag = 'W/"' + path + '"'
      if (inm === tag) return new Response(null, { status: 304 })
      return new Response(JSON.stringify({ path }), { headers: { ETag: tag } })
    })
    const api = new API('fake-token', fetcher)

    // Fill 128 distinct cacheable endpoints (well beyond the old cap of 32).
    const first = await api.request<{ path: string }>('/boards/b-0')
    for (let i = 1; i < 128; i++) {
      await api.request(`/boards/b-${i}`)
    }
    // Entry #0 must still be in cache and return 304 with identical object reference.
    const repeat = await api.request<{ path: string }>('/boards/b-0')
    expect(repeat).toBe(first)
    expect(etagSeen.get('/api/v1/boards/b-0')).toBe('W/"/api/v1/boards/b-0"')

    // Adding a 129th entry evicts the least-recently-used entry (b-1, since b-0 was just touched).
    await api.request('/boards/b-128')
    await api.request('/boards/b-1')
    expect(etagSeen.get('/api/v1/boards/b-1')).toBeUndefined()
  })

  it('preserves ETag cache across read-only POST endpoints and invalidates only matching prefixes on mutations', async () => {
    const sentIfNoneMatch: Record<string, string | undefined> = {}
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace('/api/v1', '')
      const headers = (init?.headers || {}) as Record<string, string>
      if ((init?.method || 'GET').toUpperCase() !== 'GET') {
        return Response.json({ ok: true })
      }
      sentIfNoneMatch[path] = headers['If-None-Match']
      const tag = 'W/"' + path + '"'
      if (headers['If-None-Match'] === tag) return new Response(null, { status: 304 })
      return new Response(JSON.stringify({ path }), { headers: { ETag: tag } })
    })
    const api = new API('fake-token', fetcher)

    const boards1 = await api.request('/boards')
    const storage1 = await api.request('/storage')

    // All read-only POST endpoints must keep cached ETags intact.
    await api.request('/query', { method: 'POST', body: JSON.stringify({ sql: 'SELECT 1' }) })
    await api.request('/templates/std/preview', { method: 'POST', body: '{}' })
    await api.request('/templates/previews', { method: 'POST', body: '{}' })
    await api.request('/lan/discover', { method: 'POST' })
    await api.request('/departments/local/dept-1/requests', { method: 'POST', body: '{}' })
    await api.request('/dashboards/dash-1/panels/data', { method: 'POST', body: '{}' })
    await api.request('/system/update', { method: 'POST', body: JSON.stringify({ action: 'check' }) })

    expect(await api.request('/boards')).toBe(boards1)
    expect(await api.request('/storage')).toBe(storage1)
    expect(sentIfNoneMatch['/boards']).toBe('W/"/boards"')
    expect(sentIfNoneMatch['/storage']).toBe('W/"/storage"')

    // Mutating /storage invalidates /storage only, leaving /boards cached!
    await api.request('/storage/migrate', { method: 'POST', body: '{}' })
    expect(await api.request('/boards')).toBe(boards1)
    expect(sentIfNoneMatch['/boards']).toBe('W/"/boards"')
    await api.request('/storage')
    expect(sentIfNoneMatch['/storage']).toBeUndefined()

    // Mutating /profile invalidates /profile itself (and /lan); mutating /monitors invalidates /explore and /rule-errors.
    await api.request('/profile')
    await api.request('/explore?kind=ports')
    await api.request('/rule-errors')
    await api.request('/profile', { method: 'PUT', body: '{}' })
    await api.request('/profile')
    expect(sentIfNoneMatch['/profile']).toBeUndefined()
    await api.request('/monitors', { method: 'POST', body: '{}' })
    await api.request('/explore?kind=ports')
    await api.request('/rule-errors')
    expect(sentIfNoneMatch['/explore?kind=ports']).toBeUndefined()
    expect(sentIfNoneMatch['/rule-errors']).toBeUndefined()

    // Non-check /system/update is mutating (unlisted prefix) -> clears remaining caches safely.
    await api.request('/system/update', { method: 'POST', body: JSON.stringify({ action: 'install' }) })
    await api.request('/boards')
    expect(sentIfNoneMatch['/boards']).toBeUndefined()
  })

  it('quantizes alert since timestamps and excludes unquantized dynamic time ranges from ETag cache', async () => {
    const hour = 3600_000
    const day = 24 * hour
    const nowMs = 1_700_000_123_456
    const since24h = quantizeAlertSince(nowMs, day)
    const since7d = quantizeAlertSince(nowMs, 7 * day)
    expect(since24h % 60_000).toBe(0)
    expect(since7d % 300_000).toBe(0)
    expect(since24h).toBeLessThanOrEqual(nowMs - day)
    expect(since7d).toBeLessThanOrEqual(nowMs - 7 * day)

    const headersSeen: Record<string, string | undefined> = {}
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace('/api/v1', '')
      const inm = (init?.headers as Record<string, string> | undefined)?.['If-None-Match']
      headersSeen[path] = inm
      if (inm === 'W/"q"') return new Response(null, { status: 304 })
      return new Response(JSON.stringify({ ok: true }), { headers: { ETag: 'W/"q"' } })
    })
    const api = new API('fake-token', fetcher)

    // Unquantized ms timestamp must NOT be cached in ETag LRU.
    const unquantized = '/alerts?state=resolved&since=1700000012345'
    await api.request(unquantized)
    await api.request(unquantized)
    expect(headersSeen[unquantized]).toBeUndefined()

    // Quantized 60s-aligned timestamp IS eligible for ETag 304 caching.
    const quantized = `/alerts?state=resolved&since=${since24h}`
    const first = await api.request(quantized)
    const second = await api.request(quantized)
    expect(second).toBe(first)
    expect(headersSeen[quantized]).toBe('W/"q"')
  })

  it('prefetch feeds one subsequent request and does not cache stale value if already joined in-flight', async () => {
    let calls = 0
    const fetcher = vi.fn(async () => {
      calls++
      return Response.json({ n: calls })
    })
    const api = new API('fake-token', fetcher)

    // Case 1: prefetch finishes before consumer mounts -> consumer receives prefetched value with 1 total fetch.
    api.prefetch('/monitors/m1/doc')
    await new Promise((r) => setTimeout(r, 10))
    expect(calls).toBe(1)
    expect(await api.request('/monitors/m1/doc')).toEqual({ n: 1 })
    expect(calls).toBe(1)
    // Prefetch is one-shot: next request fetches fresh data.
    expect(await api.request('/monitors/m1/doc')).toEqual({ n: 2 })
    expect(calls).toBe(2)

    // Case 2: consumer joins prefetch while in-flight -> shared fetch serves consumer AND does NOT leave stale prefetch behind.
    api.prefetch('/monitors/m2/doc')
    const joined = await api.request('/monitors/m2/doc')
    expect(joined).toEqual({ n: 3 })
    expect(calls).toBe(3)
    const next = await api.request('/monitors/m2/doc')
    expect(next).toEqual({ n: 4 })
    expect(calls).toBe(4)
  })

  it('discards in-flight prefetch result if invalidated by a concurrent mutation', async () => {
    let releasePrefetch!: (res: Response) => void
    let docCalls = 0
    const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace('/api/v1', '')
      if ((init?.method || 'GET').toUpperCase() !== 'GET') {
        return Promise.resolve(Response.json({ ok: true }))
      }
      if (path === '/monitors/m-stale/doc') {
        docCalls++
        if (docCalls === 1) {
          return new Promise<Response>((resolve) => {
            releasePrefetch = resolve
          })
        }
        return Promise.resolve(Response.json({ markdown: 'fresh-after-put' }))
      }
      return Promise.resolve(Response.json({}))
    })
    const api = new API('fake-token', fetcher)

    // Start prefetch for /monitors/m-stale/doc, then mutate /monitors/m-stale/doc before prefetch finishes.
    api.prefetch('/monitors/m-stale/doc')
    expect(docCalls).toBe(1)
    await api.request('/monitors/m-stale/doc', { method: 'PUT', body: JSON.stringify({ markdown: 'fresh-after-put' }) })

    // Old prefetch resolves AFTER mutation -> must NOT poison api.prefetched!
    releasePrefetch(Response.json({ markdown: 'stale-before-put' }))
    await new Promise((r) => setTimeout(r, 10))

    // Next GET must hit the network and receive post-mutation data rather than the stale prefetch copy.
    const result = await api.request<{ markdown: string }>('/monitors/m-stale/doc')
    expect(result).toEqual({ markdown: 'fresh-after-put' })
    expect(docCalls).toBe(2)
  })
})

describe('SSE stream optimizations', () => {
  it('requests ?samples=0 by default, skips ruleErrors/reveal/cloudSync/valid pause invalidation, and patches pause in-place', async () => {
    const urls: string[] = []
    const controller = new AbortController()
    const payload = new TextEncoder().encode(
      'event: ruleErrors\ndata: []\n\n' +
        'event: reveal\ndata: {"target":"boards"}\n\n' +
        'event: cloudSync\ndata: {"ok":true}\n\n' +
        'event: pause\ndata: {"paused":true,"startedAt":100,"until":200,"reason":"维护","by":"web","suppressed":2}\n\n' +
        'event: target\ndata: {"id":"t1"}\n\n',
    )
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input))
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
    const pausedPayloads: NotificationPause[] = []
    const ruleErrorsPayloads: unknown[] = []
    const invalidate = vi.fn(() => {
      // Initial connect triggers invalidate #1; target event triggers invalidate #2.
      if (invalidate.mock.calls.length >= 2) controller.abort()
    })

    await stream(
      new API('fake', fetcher),
      controller.signal,
      () => {},
      invalidate,
      undefined,
      (rows) => ruleErrorsPayloads.push(rows),
      undefined,
      false,
      {
        onPause: (p) => pausedPayloads.push(p),
      },
    )

    expect(urls[0]).toBe('/api/v1/stream?samples=0')
    expect(ruleErrorsPayloads).toEqual([[]])
    expect(pausedPayloads).toEqual([
      { paused: true, startedAt: 100, until: 200, reason: '维护', by: 'web', suppressed: 2 },
    ])
    // Only connect + target caused invalidate; ruleErrors, reveal, cloudSync, and valid pause did NOT!
    expect(invalidate).toHaveBeenCalledTimes(2)
  })

  it('omits ?samples=0 when HTML dashboard sample demand is active', async () => {
    const urls: string[] = []
    const controller = new AbortController()
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input))
      return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
    })
    await stream(
      new API('fake', fetcher),
      controller.signal,
      (s) => {
        if (s === 'connected') queueMicrotask(() => controller.abort())
      },
      () => {},
      undefined,
      undefined,
      undefined,
      false,
      { samples: true },
    )
    expect(urls[0]).toBe('/api/v1/stream')
  })
})
