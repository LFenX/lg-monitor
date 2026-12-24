/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { API } from './api'
import { State, useAppEnv, useAppLive, useAppNav, useResource } from './state'

afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
  window.location.hash = ''
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
})

it('lets a slow request finish while coalescing refreshes, and aborts on identity changes', async () => {
  const calls: { signal: AbortSignal; resolve: (value: string) => void }[] = []
  const load = (signal: AbortSignal) => new Promise<string>((resolve) => calls.push({ signal, resolve }))
  const view = renderHook(({ revision, id }) => useResource(load, [revision, id], id), {
    initialProps: { revision: 0, id: 'first' },
  })
  await waitFor(() => expect(calls).toHaveLength(1))
  view.rerender({ revision: 1, id: 'first' })
  view.rerender({ revision: 2, id: 'first' })
  expect(calls[0].signal.aborted).toBe(false)
  expect(calls).toHaveLength(1)
  await act(async () => calls[0].resolve('first data'))
  await waitFor(() => expect(view.result.current.value).toBe('first data'))
  expect(calls).toHaveLength(2)
  view.rerender({ revision: 3, id: 'second' })
  expect(calls[1].signal.aborted).toBe(true)
  await waitFor(() => expect(calls).toHaveLength(3))
  expect(view.result.current.value).toBeUndefined()
  await act(async () => calls[1].resolve('stale first'))
  expect(view.result.current.value).toBeUndefined()
  await act(async () => calls[2].resolve('second data'))
  await waitFor(() => expect(view.result.current.value).toBe('second data'))
  view.unmount()
  expect(calls[2].signal.aborted).toBe(true)
})

it('starts from the copy of the last visit and replaces it once lgmon answers', async () => {
  const { render, screen } = await import('@testing-library/react')
  const { State, useApp } = await import('./state')
  const { API } = await import('./api')
  const saved = {
    at: 1_000,
    data: {
      collectors: [],
      targets: [],
      definitions: [],
      alerts: [],
      notifiers: {},
      summaries: [],
      pause: {},
      ruleErrors: [],
    },
    extra: {
      monitors: [{ id: 'kept', name: '上次的服务' }],
      boards: [],
      boardList: [],
      boardsLoaded: true,
      monitorsLoaded: true,
      remoteBoards: [],
    },
  }
  localStorage.setItem('lgmon-snapshot-v1', JSON.stringify(saved))
  let answer: (() => void) | undefined
  const gate = new Promise<void>((resolve) => (answer = resolve))
  const api = new API('fake-token')
  api.request = (async (path: string) => {
    await gate
    if (path === '/monitors') return [{ id: 'live', name: '现在的服务' }]
    if (path === '/query') return { columns: [], rows: [], truncated: false }
    return path.startsWith('/config/') ? {} : []
  }) as typeof api.request
  api.query = (async () => []) as typeof api.query
  function Probe() {
    const { monitors, staleSince } = useApp()
    return <p>{monitors.map((item) => item.name).join(',') + (staleSince ? ' 旧' : ' 新')}</p>
  }
  render(
    <State api={api} scope="read" theme="light" keep now={() => 2_000}>
      <Probe />
    </State>,
  )
  expect(screen.getByText('上次的服务 旧')).toBeTruthy()
  answer?.()
  expect(await screen.findByText('现在的服务 新')).toBeTruthy()
  localStorage.clear()
})

function makeStateFetch(overrides?: {
  onStream?: (ctrl: ReadableStreamDefaultController<Uint8Array>) => void
  onRequest?: (path: string, init?: RequestInit) => Response | undefined
}) {
  const counts = new Map<string, number>()
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = String(input)
    const path = raw.replace('/api/v1', '')
    const clean = path.split('?')[0]
    counts.set(clean, (counts.get(clean) || 0) + 1)
    if (clean === '/stream') {
      const body = new ReadableStream<Uint8Array>({
        start(ctrl) {
          overrides?.onStream?.(ctrl)
        },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    const custom = overrides?.onRequest?.(path, init)
    if (custom) return custom
    if (clean === '/boards') return Response.json([{ id: 'main', name: 'Main', monitors: [], items: [] }])
    if (clean === '/monitors') return Response.json([{ id: 'm1', name: 'API', kind: 'url', state: 'up', hosts: [], rules: [], watching: [], firing: 0, beats: [], uptime: 100, latencyMs: null }])
    if (clean === '/guide') return Response.json({ steps: [] })
    if (clean === '/dashboards') return Response.json([])
    if (clean === '/lan') return Response.json({ visible: false, name: 'Me', hostname: 'h', fingerprint: 'f', addresses: [], listening: false, pending: 0, viewers: 0 })
    if (clean === '/lan/remote') return Response.json([])
    if (clean === '/cloud/status') return Response.json({ loggedIn: true })
    if (clean === '/cloud/devices') return Response.json([{ id: 'd1', name: 'Dev1', online: true, lastSeen: 1000, totalCount: 1, downCount: 0, boards: [] }])
    if (clean === '/config/targets') return Response.json({ targets: [] })
    if (clean === '/config/notifiers') return Response.json({})
    if (clean === '/notifications/pause') return Response.json({ paused: false, startedAt: null, until: null, reason: null, by: null, suppressed: null })
    if (clean === '/query') return Response.json({ columns: ['collector_id', 'cpu', 'mem'], rows: [['c1', 10, 20]], truncated: false })
    return Response.json([])
  })
  return { fetcher, counts }
}

it('keeps AppEnvContext consumers completely stable during live SSE updates and refreshes', async () => {
  let sseCtrl: ReadableStreamDefaultController<Uint8Array> | undefined
  const { fetcher } = makeStateFetch({
    onStream(ctrl) {
      sseCtrl = ctrl
    },
  })
  const api = new API('fake-token', fetcher)
  let envRenders = 0
  let navRenders = 0
  let liveRenders = 0
  let triggerRefresh: (() => void) | undefined

  function EnvConsumer() {
    const env = useAppEnv()
    envRenders++
    triggerRefresh = env.refresh
    return <span data-testid="env">{env.scope}</span>
  }
  function NavConsumer() {
    const nav = useAppNav()
    navRenders++
    return <span data-testid="nav">{nav.monitors.length}</span>
  }
  function LiveConsumer() {
    const live = useAppLive()
    liveRenders++
    return <span data-testid="live">{`${live.status}:${live.data?.pause?.paused ? 'paused' : 'active'}:${live.manualRefresh}`}</span>
  }

  render(
    <State api={api} scope="config" theme="light" now={() => 10_000}>
      <EnvConsumer />
      <NavConsumer />
      <LiveConsumer />
    </State>,
  )

  await waitFor(() => expect(screen.getByTestId('live').textContent).toBe('connected:active:0'))
  await waitFor(() => expect(screen.getByTestId('nav').textContent).toBe('1'))
  const envAfterMount = envRenders
  const navAfterMount = navRenders
  const liveAfterMount = liveRenders

  // Push an in-place SSE pause update: LiveConsumer MUST update, EnvConsumer & NavConsumer MUST NOT re-render!
  await act(async () => {
    sseCtrl?.enqueue(
      new TextEncoder().encode(
        'event: pause\ndata: {"paused":true,"startedAt":100,"until":200,"reason":"维护","by":"web","suppressed":0}\n\n',
      ),
    )
  })
  await waitFor(() => expect(screen.getByTestId('live').textContent).toBe('connected:paused:0'))
  expect(liveRenders).toBeGreaterThan(liveAfterMount)
  expect(envRenders).toBe(envAfterMount)
  expect(navRenders).toBe(navAfterMount)

  // Explicit manual refresh: LiveConsumer updates manualRefresh, EnvConsumer STILL does not re-render!
  await act(async () => {
    triggerRefresh?.()
  })
  await waitFor(() => expect(screen.getByTestId('live').textContent).toBe('connected:active:1'))
  expect(envRenders).toBe(envAfterMount)
})

it('reuses SWR cache per API instance without loading flash, isolates distinct APIs, and supports per-run abort', async () => {
  const apiA = new API('token-a')
  const apiB = new API('token-b')
  let callsA = 0
  let resolveSecond!: (v: { name: string }) => void
  const loadA = (signal: AbortSignal) => {
    callsA++
    if (callsA === 1) return Promise.resolve({ name: 'cached-board' })
    return new Promise<{ name: string }>((resolve, reject) => {
      resolveSecond = resolve
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    })
  }

  // First mount populates SWR cache for (apiA, 'board:main').
  const first = renderHook(
    () => useResource(loadA, [0], 'main', { api: apiA, cacheKey: 'board:main' }),
  )
  await waitFor(() => expect(first.result.current.value).toEqual({ name: 'cached-board' }))
  expect(first.result.current.loading).toBe(false)
  first.unmount()

  // Remounting with same apiA renders cached value IMMEDIATELY with loading === false (zero <PageLoading /> flash).
  const loadingHistory: boolean[] = []
  const second = renderHook(() => {
    const res = useResource(loadA, [1], 'main', { api: apiA, cacheKey: 'board:main' })
    loadingHistory.push(res.loading)
    return res
  })
  expect(second.result.current.value).toEqual({ name: 'cached-board' })
  expect(second.result.current.loading).toBe(false)
  await waitFor(() => expect(callsA).toBe(2))
  // Background refresh never flips loading back to true.
  expect(loadingHistory.every((flag) => flag === false)).toBe(true)

  // Resolving with the exact same reference bails out of setValue; distinct reference updates cleanly.
  const updated = { name: 'fresh-board' }
  await act(async () => resolveSecond(updated))
  await waitFor(() => expect(second.result.current.value).toBe(updated))
  second.unmount()

  // Distinct API instance has isolated SWR cache (starts undefined + loading: true).
  const isolated = renderHook(() =>
    useResource(() => new Promise(() => {}), [0], 'main', { api: apiB, cacheKey: 'board:main' }),
  )
  expect(isolated.result.current.value).toBeUndefined()
  expect(isolated.result.current.loading).toBe(true)
  isolated.unmount()

  // Per-run abort via abortKey aborts prior in-flight request while preserving displayed value.
  const runs: { q: string; signal: AbortSignal; resolve: (v: string) => void }[] = []
  const explorer = renderHook(
    ({ q }) =>
      useResource(
        (signal) => new Promise<string>((resolve) => runs.push({ q, signal, resolve })),
        [q],
        'ports:local',
        { api: apiA, cacheKey: 'explore:ports', abortKey: q },
      ),
    { initialProps: { q: 'initial' } },
  )
  await waitFor(() => expect(runs).toHaveLength(1))
  await act(async () => runs[0].resolve('result-initial'))
  await waitFor(() => expect(explorer.result.current.value).toBe('result-initial'))

  // Fast filter change -> starts run #1, then second change aborts run #1 while keeping 'result-initial' displayed!
  explorer.rerender({ q: 'a' })
  await waitFor(() => expect(runs).toHaveLength(2))
  expect(explorer.result.current.value).toBe('result-initial')
  explorer.rerender({ q: 'ab' })
  await waitFor(() => expect(runs).toHaveLength(3))
  expect(runs[1].signal.aborted).toBe(true)
  expect(explorer.result.current.value).toBe('result-initial')
  await act(async () => runs[2].resolve('result-ab'))
  await waitFor(() => expect(explorer.result.current.value).toBe('result-ab'))
  explorer.unmount()
})

it('unifies visibilitychange into one reload wave, backs off calm-sync to 60s when connected, and skips unchanged bumps', async () => {
  vi.useFakeTimers()
  let sseCtrl: ReadableStreamDefaultController<Uint8Array> | undefined
  let clock = 100_000
  const { fetcher, counts } = makeStateFetch({
    onStream(ctrl) {
      sseCtrl = ctrl
    },
  })
  const api = new API('fake-token', fetcher)
  let latestLive: ReturnType<typeof useAppLive> | undefined
  function Probe() {
    latestLive = useAppLive()
    return null
  }
  window.location.hash = '#/boards/main'
  render(
    <State api={api} scope="config" theme="light" now={() => clock}>
      <Probe />
    </State>,
  )

  // Flush mount load + SSE connect.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(latestLive?.status).toBe('connected')
  expect(counts.get('/monitors')).toBe(1)
  // Lazy summarySQL: NOT executed on #/boards/main!
  expect(counts.get('/query') || 0).toBe(0)

  const initialPulse = latestLive!.pulse
  const initialVersion = latestLive!.version
  const initialUpdated = latestLive!.updated

  // At 15s while SSE is connected, calm-sync MUST NOT fire (backed off to 60s).
  clock += 20_000
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000)
  })
  expect(counts.get('/monitors')).toBe(1)

  // At 60s while connected, calm-sync DOES fire (with isLive = true), and because non-ETag responses
  // are structurally identical, pulse/version/updated MUST NOT bump!
  clock += 45_000
  await act(async () => {
    await vi.advanceTimersByTimeAsync(45_000)
  })
  expect(counts.get('/monitors')).toBe(2)
  expect(latestLive!.pulse).toBe(initialPulse)
  expect(latestLive!.version).toBe(initialVersion)
  expect(latestLive!.updated).toBe(initialUpdated)

  // Hide tab, trigger BOTH an SSE target invalidation AND a 60s calm-sync tick while hidden.
  let hidden = true
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    sseCtrl?.enqueue(new TextEncoder().encode('event: target\ndata: {"id":"t1"}\n\n'))
    clock += 65_000
    await vi.advanceTimersByTimeAsync(65_000)
  })
  // Nothing reloaded while hidden!
  expect(counts.get('/monitors')).toBe(2)

  // Become visible: unified visibilitychange listener fires ONLY ONE reload wave (not two)!
  hidden = false
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(counts.get('/monitors')).toBe(3)
})

it('lazy-loads summarySQL only on legacy routes and debounces cloudSync to cloud endpoints only', async () => {
  vi.useFakeTimers()
  let sseCtrl: ReadableStreamDefaultController<Uint8Array> | undefined
  let deviceName = 'Dev1'
  const { fetcher, counts } = makeStateFetch({
    onStream(ctrl) {
      sseCtrl = ctrl
    },
    onRequest(path) {
      if (path === '/cloud/devices') {
        return Response.json([
          { id: 'd1', name: deviceName, online: true, lastSeen: 1000, totalCount: 1, downCount: 0, boards: [] },
        ])
      }
      return undefined
    },
  })
  const api = new API('fake-token', fetcher)
  function Probe() {
    const { cloudDevices } = useAppNav()
    const { data } = useAppLive()
    return (
      <div data-testid="probe">
        {cloudDevices[0]?.name}:{data?.summaries.length ?? -1}
      </div>
    )
  }
  window.location.hash = '#/devices'
  render(
    <State api={api} scope="config" theme="light" now={() => 50_000}>
      <Probe />
    </State>,
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(screen.getByTestId('probe').textContent).toBe('Dev1:0')
  expect(counts.get('/query') || 0).toBe(0)
  const monitorsBeforeCloud = counts.get('/monitors') || 0
  const targetsBeforeCloud = counts.get('/targets') || 0
  const cloudStatusBefore = counts.get('/cloud/status') || 0
  const cloudDevicesBefore = counts.get('/cloud/devices') || 0

  // Burst 3 cloudSync SSE events -> debounced into ONE cloud-only refresh (/cloud/status + /cloud/devices only).
  deviceName = 'Dev1-Synced'
  await act(async () => {
    sseCtrl?.enqueue(new TextEncoder().encode('event: cloudSync\ndata: {}\n\n'))
    await vi.advanceTimersByTimeAsync(100)
    sseCtrl?.enqueue(new TextEncoder().encode('event: cloudSync\ndata: {}\n\n'))
    await vi.advanceTimersByTimeAsync(100)
    sseCtrl?.enqueue(new TextEncoder().encode('event: cloudSync\ndata: {}\n\n'))
    await vi.advanceTimersByTimeAsync(500)
  })
  expect(screen.getByTestId('probe').textContent).toBe('Dev1-Synced:0')
  expect(counts.get('/cloud/status')).toBe(cloudStatusBefore + 1)
  expect(counts.get('/cloud/devices')).toBe(cloudDevicesBefore + 1)
  expect(counts.get('/monitors')).toBe(monitorsBeforeCloud)
  expect(counts.get('/targets')).toBe(targetsBeforeCloud)

  // Navigating to legacy #/settings/computers lazily executes summarySQL once.
  await act(async () => {
    window.location.hash = '#/settings/computers'
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await vi.advanceTimersByTimeAsync(100)
  })
  expect(counts.get('/query')).toBe(1)
  expect(screen.getByTestId('probe').textContent).toBe('Dev1-Synced:1')
})

it('does not collide SWR cache keys across bound or native loader functions unless explicit cacheKey is set', async () => {
  const api = new API('bound-token')
  function genericLoad(this: { value: string }, _signal: AbortSignal) {
    return Promise.resolve(this.value)
  }
  const boundA = genericLoad.bind({ value: 'value-from-A' })
  const boundB = genericLoad.bind({ value: 'value-from-B' })
  expect(boundA.toString()).toContain('[native code]')
  expect(boundB.toString()).toBe(boundA.toString())

  // First hook uses boundA without explicit cacheKey -> must NOT populate a colliding implicit key.
  const hookA = renderHook(() => useResource(boundA, [0], 'shared-id', { api }))
  await waitFor(() => expect(hookA.result.current.value).toBe('value-from-A'))
  hookA.unmount()

  // Second unrelated hook uses boundB with same identity -> must start undefined/loading, NOT see value-from-A!
  let resolveB!: (v: string) => void
  const deferredB = function (this: null, _signal: AbortSignal) {
    return new Promise<string>((resolve) => {
      resolveB = resolve
    })
  }.bind(null)
  const hookB = renderHook(() => useResource(deferredB, [0], 'shared-id', { api }))
  expect(hookB.result.current.value).toBeUndefined()
  expect(hookB.result.current.loading).toBe(true)
  await act(async () => resolveB('value-from-B'))
  await waitFor(() => expect(hookB.result.current.value).toBe('value-from-B'))
  hookB.unmount()

  // With explicit cacheKey, bound functions DO opt into SWR cache cleanly.
  const explicit1 = renderHook(() =>
    useResource(boundA, [0], 'shared-id', { api, cacheKey: 'explicit:boundA' }),
  )
  await waitFor(() => expect(explicit1.result.current.value).toBe('value-from-A'))
  explicit1.unmount()
  const explicit2 = renderHook(() =>
    useResource(deferredB, [0], 'shared-id', { api, cacheKey: 'explicit:boundA' }),
  )
  expect(explicit2.result.current.value).toBe('value-from-A')
  expect(explicit2.result.current.loading).toBe(false)
  explicit2.unmount()
})
