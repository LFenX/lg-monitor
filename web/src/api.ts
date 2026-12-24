/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { readActiveClientLocale, translateCached } from './i18n'
import type { Query, RuleError, Scope, StreamStatus } from './types'
import type { ValidationIssue } from './templates'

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
  constructor(
    readonly token: string,
    readonly fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const method = (init.method || 'GET').toUpperCase()
    const isGet = method === 'GET'
    // Read-only SQL queries (POST /query) mutate nothing; keep GET ETag cache intact so 304 reuse actually works.
    if (!isGet && path !== '/query' && this.etagCache.size > 0) {
      this.etagCache.clear()
    }
    const cacheable = isGet && !path.includes('/history') && !path.includes('/metrics')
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
      if (cacheable) {
        const etag = response.headers?.get?.('ETag')
        if (etag) {
          if (this.etagCache.has(path)) {
            this.etagCache.delete(path)
          } else if (this.etagCache.size >= 32) {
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

export async function stream(
  api: API,
  signal: AbortSignal,
  status: (value: StreamStatus) => void,
  invalidate: () => void,
  dashboard?: (id: string) => void,
  ruleErrors?: (rows: RuleError[]) => void,
  receive?: (event: string, raw: string) => void,
  board = false,
) {
  let delay = 1000
  while (!signal.aborted) {
    status(delay === 1000 ? 'connecting' : 'reconnecting')
    try {
      const response = await api.fetcher('/api/v1/stream', {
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
      )
        throw new APIError(msg('sh_apiStreamUnavailable'))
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
        receive?.(event, data)
        // Routine telemetry samples arrive every 2s without changing service states; actual state
        // transitions publish target/alert/pause/dashboard events, while State runs a 15s calm sync.
        if (event === 'lang' || event === 'appearance' || event === 'cloudSync' || event === 'heartbeat' || event === 'sample') return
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
