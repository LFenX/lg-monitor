/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { readActiveClientLocale, translateCached } from './i18n'
import type { NotificationPause, Query, RuleError, Scope, StreamStatus } from './types'
import type { ValidationIssue } from './templates'

const ETAG_CACHE_MAX = 128
const PREFETCH_TTL_MS = 5000

const MUTATION_INVALIDATION_PREFIXES: Record<string, readonly string[]> = {
  '/boards': ['/boards', '/monitors', '/guide', '/lan'],
  '/monitors': ['/monitors', '/boards', '/targets', '/config', '/alerts', '/rule-errors', '/guide', '/jobs', '/explore'],
  '/targets': ['/targets', '/monitors', '/boards', '/config', '/alerts', '/rule-errors', '/guide', '/explore'],
  '/config': [
    '/config',
    '/targets',
    '/monitors',
    '/boards',
    '/alerts',
    '/rule-errors',
    '/templates',
    '/notifications',
    '/notifiers',
    '/guide',
    '/explore',
  ],
  '/alerts': ['/alerts', '/notifications', '/silences', '/rule-errors'],
  '/silences': ['/silences', '/alerts', '/notifications'],
  '/notifications': ['/notifications', '/alerts', '/silences', '/notifiers'],
  '/notifiers': ['/notifiers', '/config/notifiers', '/notifications'],
  '/templates': ['/templates', '/config/rules'],
  '/dashboards': ['/dashboards', '/dashboard-templates', '/shares'],
  '/lan': ['/lan', '/departments'],
  '/departments': ['/departments', '/lan'],
  '/teams': ['/teams', '/team-joins', '/shares'],
  '/team-joins': ['/team-joins', '/teams', '/shares'],
  '/shares': ['/shares', '/teams', '/team-joins'],
  '/devices': ['/devices', '/collectors', '/alerts', '/config/rules'],
  '/cloud': ['/cloud', '/lan'],
  '/storage': ['/storage'],
  '/ui': ['/ui'],
  '/assistant': ['/assistant'],
  '/collectors': ['/collectors', '/targets', '/monitors', '/boards', '/devices', '/config'],
  '/jobs': ['/jobs', '/monitors', '/boards'],
  '/profile': ['/profile', '/lan', '/cloud', '/departments'],
}

function isReadOnlyPost(path: string, body?: BodyInit | null): boolean {
  const clean = path.split('?')[0]
  if (
    clean === '/query' ||
    clean === '/lan/discover' ||
    clean.endsWith('/preview') ||
    clean.endsWith('/previews') ||
    /^\/departments\/[^/]+\/[^/]+\/requests$/.test(clean) ||
    /^\/dashboards\/[^/]+\/panels\/data$/.test(clean)
  ) {
    return true
  }
  if (clean === '/system/update' && typeof body === 'string') {
    try {
      const parsed = JSON.parse(body) as { action?: unknown } | null
      return parsed?.action === 'check'
    } catch {
      return false
    }
  }
  return false
}

function matchesPrefix(key: string, prefix: string): boolean {
  return key === prefix || key.startsWith(prefix + '/') || key.startsWith(prefix + '?')
}

function isCacheableGet(path: string): boolean {
  if (path.includes('/history') || path.includes('/metrics')) return false
  const queryIndex = path.indexOf('?')
  if (queryIndex < 0) return true
  const params = new URLSearchParams(path.slice(queryIndex + 1))
  for (const name of ['from', 'to', 'since']) {
    const raw = params.get(name)
    if (raw === null) continue
    const value = Number(raw)
    // Exclude unquantized dynamic timestamps so shifting ms queries never churn the LRU.
    if (!Number.isFinite(value) || value % 60_000 !== 0) return false
  }
  return true
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
}

type InFlightEntry = {
  controller: AbortController
  subscribers: number
  shared: boolean
  invalidated: boolean
  promise: Promise<unknown>
}

function msg(key: Parameters<typeof translateCached>[1], vars?: Record<string, string | number>) {
  return translateCached(readActiveClientLocale(), key, vars)
}

export class APIError extends Error {
  constructor(
    message: string,
    public readonly status = 0,
    public readonly issues: ValidationIssue[] = [],
    /* The server's error code, for the few places that react to one case. */
    public readonly code = '',
  ) {
    super(message)
  }
}

function isSessionUnauthorized(response: Response, code: string): boolean {
  if (response.status !== 401) return false
  const wwwAuth = response.headers?.get?.('WWW-Authenticate') || ''
  if (wwwAuth && /realm="lgmon"/i.test(wwwAuth)) return true
  // Only lgmon's own bearer auth (code "unauthorized" or no code in unit mocks) means the panel
  // session expired; endpoint-specific 401s (such as license admin login) must not log out the client.
  return !code || code === 'unauthorized'
}

export class API {
  scope: Scope = ''
  guest = false
  private guestKnown = false
  onScope?: (value: Scope) => void
  onGuest?: (value: boolean) => void
  onUnauthorized?: () => void
  /* A beta build without a key answers license_required to everything but the gate. */
  onLicense?: () => void
  private readonly etagCache = new Map<string, { etag: string; value: unknown }>()
  private readonly inFlight = new Map<string, InFlightEntry>()
  private readonly prefetched = new Map<string, { value: unknown; expiresAt: number }>()
  constructor(
    readonly token: string,
    readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  private invalidateForMutation(path: string) {
    const clean = path.split('?')[0]
    const firstSeg = '/' + (clean.split('/')[1] || '')
    const prefixes = MUTATION_INVALIDATION_PREFIXES[firstSeg]
    if (!prefixes) {
      this.etagCache.clear()
      for (const entry of this.inFlight.values()) entry.invalidated = true
      this.inFlight.clear()
      this.prefetched.clear()
      return
    }
    const prune = <V,>(map: Map<string, V>, onDelete?: (value: V) => void) => {
      if (map.size === 0) return
      for (const [key, value] of [...map.entries()]) {
        if (prefixes.some((prefix) => matchesPrefix(key, prefix))) {
          onDelete?.(value)
          map.delete(key)
        }
      }
    }
    prune(this.etagCache)
    prune(this.inFlight, (entry) => {
      entry.invalidated = true
    })
    prune(this.prefetched)
  }

  private async executeRequest<T>(
    path: string,
    init: RequestInit,
    isGet: boolean,
    cacheable: boolean,
    canStoreEtag = () => true,
  ): Promise<T> {
    const cached = cacheable ? this.etagCache.get(path) : undefined
    let response: Response
    try {
      response = await this.fetcher('/api/v1' + path, {
        ...init,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + this.token,
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...(cached ? { 'If-None-Match': cached.etag } : {}),
          ...init.headers,
        },
      })
    } catch (err) {
      if (init.signal?.aborted) throw err
      throw new APIError(msg('sh_apiCannotConnect'))
    }
    this.receiveScope(response)
    if (isGet && response.status === 304 && cached) {
      // Refresh LRU position so active core endpoints stay cached while one-off detail views age out.
      this.etagCache.delete(path)
      this.etagCache.set(path, cached)
      return cached.value as T
    }
    if (!response.ok) {
      let message = msg('sh_apiHttpFailed', { status: response.status })
      let issues: ValidationIssue[] = []
      let code = ''
      try {
        const value = await response.json()
        if (typeof value?.error?.message === 'string') message = value.error.message
        if (typeof value?.error?.code === 'string') code = value.error.code
        if (value?.error?.code === 'license_required') this.onLicense?.()
        if (Array.isArray(value?.error?.issues))
          issues = value.error.issues.filter(
            (issue: ValidationIssue) =>
              issue &&
              typeof issue.file === 'string' &&
              Number.isInteger(issue.line) &&
              typeof issue.message === 'string',
          )
      } catch {
        /* Upstream bodies are never rendered as HTML. */
      }
      if (isSessionUnauthorized(response, code)) this.onUnauthorized?.()
      throw new APIError(message, response.status, issues, code)
    }
    try {
      const value = (await response.json()) as T
      if (cacheable && canStoreEtag()) {
        const etag = response.headers?.get?.('ETag')
        if (etag) {
          if (this.etagCache.has(path)) {
            this.etagCache.delete(path)
          } else if (this.etagCache.size >= ETAG_CACHE_MAX) {
            const oldest = this.etagCache.keys().next().value
            if (oldest !== undefined) this.etagCache.delete(oldest)
          }
          this.etagCache.set(path, { etag, value })
        }
      }
      return value
    } catch {
      throw new APIError(msg('sh_apiInvalidFormat'))
    }
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const method = (init.method || 'GET').toUpperCase()
    const isGet = method === 'GET'
    if (init.signal?.aborted) {
      throw abortError(init.signal)
    }
    // Read-only POSTs mutate nothing; mutating requests invalidate matching resource prefixes.
    if (!isGet && !(method === 'POST' && isReadOnlyPost(path, init.body))) {
      this.invalidateForMutation(path)
    }
    const cacheable = isGet && isCacheableGet(path)
    if (isGet && !init.headers) {
      const pre = this.prefetched.get(path)
      if (pre) {
        this.prefetched.delete(path)
        if (Date.now() < pre.expiresAt) return pre.value as T
      }
      let entry = this.inFlight.get(path)
      if (!entry) {
        const controller = new AbortController()
        const created: InFlightEntry = {
          controller,
          subscribers: 0,
          shared: false,
          invalidated: false,
          promise: Promise.resolve(undefined),
        }
        created.promise = this.executeRequest<T>(
          path,
          { ...init, signal: controller.signal },
          true,
          cacheable,
          () => !created.invalidated,
        ).finally(
          () => {
            if (this.inFlight.get(path) === created) {
              this.inFlight.delete(path)
            }
          },
        )
        // Prevent unhandled rejections if every subscriber aborts before the underlying fetch rejects.
        void created.promise.catch(() => {})
        this.inFlight.set(path, created)
        entry = created
      }
      const activeEntry = entry
      activeEntry.subscribers++
      if (activeEntry.subscribers > 1) activeEntry.shared = true
      const callerSignal = init.signal
      return new Promise<T>((resolve, reject) => {
        let settled = false
        const cleanup = () => {
          callerSignal?.removeEventListener('abort', onAbort)
        }
        const onAbort = () => {
          if (settled) return
          settled = true
          cleanup()
          activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1)
          if (activeEntry.subscribers === 0) {
            if (this.inFlight.get(path) === activeEntry) {
              this.inFlight.delete(path)
            }
            activeEntry.controller.abort()
          }
          reject(abortError(callerSignal!))
        }
        if (callerSignal) {
          if (callerSignal.aborted) {
            onAbort()
            return
          }
          callerSignal.addEventListener('abort', onAbort, { once: true })
        }
        activeEntry.promise.then(
          (value) => {
            if (settled) return
            settled = true
            cleanup()
            resolve(value as T)
          },
          (err) => {
            if (settled) return
            settled = true
            cleanup()
            reject(err)
          },
        )
      })
    }
    return this.executeRequest<T>(path, init, isGet, cacheable)
  }

  /* Starts a background GET ahead of a child component mount; consumed once by the matching request. */
  prefetch(path: string, signal?: AbortSignal) {
    if (signal?.aborted) return
    const existing = this.prefetched.get(path)
    if (existing && Date.now() < existing.expiresAt) return
    if (this.inFlight.has(path)) return
    const pending = this.request<unknown>(path, { signal })
    const entry = this.inFlight.get(path)
    void pending
      .then((value) => {
        if (signal?.aborted || entry?.shared || entry?.invalidated) return
        if (this.prefetched.size >= 32) {
          const oldest = this.prefetched.keys().next().value
          if (oldest !== undefined) this.prefetched.delete(oldest)
        }
        this.prefetched.set(path, { value, expiresAt: Date.now() + PREFETCH_TTL_MS })
      })
      .catch(() => {})
  }

  receiveScope(response: Response) {
    const value = response.headers.get('X-Lgmon-Scope')
    if (value === 'read' || value === 'config' || value === 'admin') {
      this.scope = value
      this.onScope?.(value)
    }
    if (value !== 'read' && value !== 'config' && value !== 'admin') return
    const guestHeader = response.headers.get('X-Lgmon-Guest')
    if (guestHeader === '1') {
      if (!this.guestKnown || !this.guest) {
        this.guestKnown = true
        this.guest = true
        this.onGuest?.(true)
      }
    } else if (guestHeader === '0') {
      if (!this.guestKnown || this.guest) {
        this.guestKnown = true
        this.guest = false
        this.onGuest?.(false)
      }
    }
  }

  async query<T>(sql: string, signal?: AbortSignal): Promise<T[]> {
    const result = await this.request<Query>('/query', {
      method: 'POST',
      body: JSON.stringify({ sql }),
      signal,
    })
    if (result.truncated) throw new APIError(msg('sh_apiQueryTruncated'))
    return result.rows.map((row) => Object.fromEntries(result.columns.map((name, i) => [name, row[i]])) as T)
  }
}

export function quoteSQL(value: string) {
  return "'" + value.replaceAll("'", "''") + "'"
}

export const summarySQL =
  'SELECT s.collector_id,s.ts,s.cpu,s.memory_percent,s.memory_used,s.memory_total,s.uptime FROM collectors c JOIN system_metrics s ON s.collector_id=c.id AND s.ts=(SELECT max(n.ts) FROM system_metrics n WHERE n.collector_id=c.id) ORDER BY c.id'

export async function readEvents(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  receive: (event: string, data: string, id?: string) => void,
) {
  const reader = body.getReader(),
    decoder = new TextDecoder()
  let buffer = '',
    name = 'message',
    eventId = '',
    data: string[] = [],
    size = 0
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (!signal.aborted) {
      const next = await reader.read()
      buffer += decoder.decode(next.value, { stream: !next.done })
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '')
        buffer = buffer.slice(end + 1)
        size += line.length
        if (size > 1024 * 1024) throw new APIError(msg('sh_apiEventTooLarge'))
        if (!line) {
          if (data.length || name === 'reset') receive(name, data.join('\n'), eventId || undefined)
          name = 'message'
          eventId = ''
          data = []
          size = 0
        } else if (line === ': heartbeat') receive('heartbeat', '')
        else if (line.startsWith('id:')) eventId = line.slice(3).trim()
        else if (line.startsWith('event:')) name = line.slice(6).trimStart()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
      if (buffer.length > 1024 * 1024) throw new APIError(msg('sh_apiEventTooLarge'))
      if (next.done) break
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    if (signal.aborted) done()
  })
}

export type StreamOptions = {
  samples?: boolean
  onPause?: (value: NotificationPause) => void
}

export async function stream(
  api: API,
  signal: AbortSignal,
  status: (value: StreamStatus) => void,
  invalidate: () => void,
  dashboard?: (id: string) => void,
  ruleErrors?: (rows: RuleError[]) => void,
  receive?: (event: string, raw: string) => void,
  board = false,
  options?: StreamOptions,
) {
  let delay = 1000
  let useSamplesZero = !options?.samples
  while (!signal.aborted) {
    status(delay === 1000 ? 'connecting' : 'reconnecting')
    try {
      const url = useSamplesZero ? '/api/v1/stream?samples=0' : '/api/v1/stream'
      const response = await api.fetcher(url, {
        signal,
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        headers: { Authorization: 'Bearer ' + api.token, ...(board ? { 'X-Lgmon-Page': 'board' } : {}) },
      })
      api.receiveScope(response)
      if (response.status === 401) {
        let code = ''
        try {
          const value = await response.json()
          if (typeof value?.error?.code === 'string') code = value.error.code
        } catch {
          /* Non-JSON 401 falls back to unauthorized handling below. */
        }
        if (isSessionUnauthorized(response, code)) {
          api.onUnauthorized?.()
          return
        }
        throw new APIError(msg('sh_apiStreamUnavailable'), 401, [], code)
      }
      if (
        !response.ok ||
        !response.body ||
        !response.headers.get('Content-Type')?.startsWith('text/event-stream')
      ) {
        // Strict path matchers (older proxies or unit test stubs) may reject query params on /stream.
        if (useSamplesZero) {
          useSamplesZero = false
          continue
        }
        throw new APIError(msg('sh_apiStreamUnavailable'))
      }
      delay = 1000
      status('connected')
      invalidate()
      await readEvents(response.body, signal, (event, data) => {
        if (event === 'ruleErrors') {
          const rows: unknown = JSON.parse(data)
          if (
            !Array.isArray(rows) ||
            rows.some(
              (row) =>
                !row ||
                typeof row.ruleId !== 'string' ||
                typeof row.error !== 'string' ||
                typeof row.active !== 'boolean' ||
                typeof row.ruleName !== 'string' ||
                typeof row.ruleType !== 'string' ||
                !Number.isFinite(row.at) ||
                !Number.isInteger(row.consecutive),
            )
          )
            throw new APIError(msg('sh_apiRuleErrorsInvalid'))
          ruleErrors?.(rows)
        }
        if (event === 'dashboard') {
          try {
            const change = JSON.parse(data)
            if (typeof change.id === 'string') dashboard?.(change.id)
          } catch {
            throw new APIError(msg('sh_apiDashboardEventInvalid'))
          }
        }
        if (event === 'pause' && options?.onPause) {
          try {
            const parsed = JSON.parse(data) as Partial<NotificationPause> | null
            if (parsed && typeof parsed === 'object' && typeof parsed.paused === 'boolean') {
              options.onPause({
                paused: parsed.paused,
                startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : null,
                until: typeof parsed.until === 'number' ? parsed.until : null,
                reason: typeof parsed.reason === 'string' ? parsed.reason : null,
                by: typeof parsed.by === 'string' ? parsed.by : null,
                suppressed: typeof parsed.suppressed === 'number' ? parsed.suppressed : null,
              })
              receive?.(event, data)
              return
            }
          } catch {
            /* Invalid pause JSON falls back to snapshot invalidation. */
          }
        }
        receive?.(event, data)
        // Skip full snapshot invalidation for events handled in-place (ruleErrors, reveal, lang, appearance,
        // cloudSync, heartbeat, sample) to avoid unnecessary 16-request refetch cascades.
        if (
          event === 'lang' ||
          event === 'appearance' ||
          event === 'cloudSync' ||
          event === 'heartbeat' ||
          event === 'sample' ||
          event === 'ruleErrors' ||
          event === 'reveal'
        )
          return
        invalidate()
      })
    } catch {
      if (signal.aborted) break
    }
    if (signal.aborted) break
    status('reconnecting')
    invalidate()
    await wait(delay, signal)
    delay = Math.min(delay * 2, 15000)
  }
}
