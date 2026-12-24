/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import type { ReactNode } from 'react'
import { getHTMLSampleDemand, subscribeHTMLSampleDemand } from './html-dashboard'
import type { LiveUpdate } from './html-dashboard'
import { API, APIError, stream, summarySQL } from './api'
import { notifyServerAppearance, useAppearanceSync } from './appearance'
import { notifyServerLang, readActiveClientLocale, translateCached, useLangSync } from './i18n'
import type {
  Alert,
  BoardInfo,
  BoardSummary,
  CloudDeviceSummary,
  CloudStatus,
  LANOutgoing,
  LANState,
  Collector,
  Guide,
  Monitor,
  Notifiers,
  NotificationPause,
  Profile,
  RuleError,
  Scope,
  Snapshot,
  StreamStatus,
  Summary,
  Target,
  TargetState,
  Theme,
} from './types'

function subscribeRoute(change: () => void) {
  window.addEventListener('hashchange', change)
  return () => window.removeEventListener('hashchange', change)
}

export function useBoardPage() {
  return useSyncExternalStore(
    subscribeRoute,
    () =>
      !(window as Window & { lgmonLauncher?: boolean }).lgmonLauncher &&
      !/^#\/start(?:\/|\?|$)/.test(location.hash),
  )
}

function routeNeedsSummaries(): boolean {
  const hash = typeof window !== 'undefined' ? window.location.hash || '' : ''
  return /^#\/(?:settings\/computers|hosts|overview)(?:\/|\?|$)/.test(hash)
}

export type AppEnvState = {
  api: API
  scope: Scope
  guest: boolean
  theme: Theme
  now: () => number
  refresh: () => void
  /* Puts a just-saved nickname and avatar on screen at once, everywhere this computer's account shows. */
  showProfile: (profile: Pick<Profile, 'nickname' | 'avatar'>) => void
  subscribeLive: (callback: (event: LiveUpdate) => void) => () => void
}

export type AppNavState = {
  /* Boards are groups of services; `boards` below are the older chart pages (custom views). */
  boardList: BoardInfo[]
  boardsLoaded: boolean
  monitors: Monitor[]
  // monitorsLoaded is false until the service list has been read once, so an early failure never reads as "none".
  monitorsLoaded: boolean
  lan?: LANState
  remoteBoards: LANOutgoing[]
  cloudStatus?: CloudStatus
  cloudDevices: CloudDeviceSummary[]
  guide?: Guide
  boards: BoardSummary[]
}

export type AppLiveState = {
  data?: Snapshot
  status: StreamStatus
  error: string
  updated: number
  version: number
  /* Counts board and monitor refreshes; pages that show them reload on it. */
  pulse: number
  /* Increments only on explicit manual refresh() calls, never on background local SSE ticks. */
  manualRefresh: number
  dashboardChanges: Record<string, number>
  /* When the data on screen was saved, while it is the copy from the last visit and not yet read again. */
  staleSince: number
}

export type AppState = AppEnvState & AppNavState & AppLiveState

export const AppEnvContext = createContext<AppEnvState | undefined>(undefined)
export const AppNavContext = createContext<AppNavState | undefined>(undefined)
export const AppLiveContext = createContext<AppLiveState | undefined>(undefined)

type Extra = {
  guide?: Guide
  monitors: Monitor[]
  boards: BoardSummary[]
  boardList: BoardInfo[]
  boardsLoaded: boolean
  monitorsLoaded: boolean
  pulse: number
  lan?: LANState
  remoteBoards: LANOutgoing[]
  cloudStatus?: CloudStatus
  cloudDevices: CloudDeviceSummary[]
}

/*
 * The last data this computer showed, kept for the next time a window opens: people look in now and then, so the
 * page starts from it at once and refreshes behind it. Only on the computer lgmon runs on, never in a browser
 * elsewhere, and never in tests unless asked.
 */
const snapshotKey = 'lgmon-snapshot-v1'
const snapshotAge = 7 * 24 * 3600 * 1000
type Saved = { at: number; data: Snapshot; extra: Omit<Extra, 'pulse'> }

export function keepsSnapshot() {
  if (import.meta.env.MODE === 'test') return false
  return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(window.location.hostname)
}

function readSnapshot(keep: boolean, now: number): Saved | undefined {
  if (!keep) return undefined
  try {
    const saved = JSON.parse(localStorage.getItem(snapshotKey) || 'null') as Saved | null
    if (saved?.data && saved.extra && now - saved.at < snapshotAge) return saved
  } catch {
    // A broken or blocked store only means starting from nothing, as before.
  }
  return undefined
}

function writeSnapshot(saved: Saved) {
  try {
    localStorage.setItem(snapshotKey, JSON.stringify(saved))
  } catch {
    // Full or blocked storage: the next visit simply starts empty.
  }
}

// Category pages read in the order people check a machine: itself, its services, its sites, then what went wrong.
const categoryOrder = ['system', 'services', 'websites', 'alerts', 'windows']
function orderBoards(items: BoardSummary[]) {
  const rank = (id: string) => {
    const index = categoryOrder.indexOf(id)
    return index < 0 ? categoryOrder.length : index
  }
  return [...items].sort((a, b) => rank(a.id) - rank(b.id))
}

/* Lightweight structural comparison for JSON values so non-ETag unchanged payloads preserve object references. */
export function sameJSONValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!sameJSONValue(a[i], b[i])) return false
    }
    return true
  }
  if (Array.isArray(b)) return false
  const aObj = a as Record<string, unknown>
  const bObj = b as Record<string, unknown>
  const aKeys = Object.keys(aObj)
  const bKeys = Object.keys(bObj)
  if (aKeys.length !== bKeys.length) return false
  for (let i = 0; i < aKeys.length; i++) {
    const key = aKeys[i]
    if (!Object.prototype.hasOwnProperty.call(bObj, key)) return false
    if (!sameJSONValue(aObj[key], bObj[key])) return false
  }
  return true
}

function preserveRef<T>(previous: T, next: T): T {
  return sameJSONValue(previous, next) ? previous : next
}

function sameSummaries(a: Summary[], b: Summary[]) {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i],
      y = b[i]
    if (
      x.collector_id !== y.collector_id ||
      x.ts !== y.ts ||
      x.cpu !== y.cpu ||
      x.memory_percent !== y.memory_percent ||
      x.memory_used !== y.memory_used ||
      x.memory_total !== y.memory_total ||
      x.uptime !== y.uptime
    )
      return false
  }
  return true
}

function missingContext(): never {
  throw new Error(translateCached(readActiveClientLocale(), 'sh_stateMissingContext'))
}

export function useAppEnv(): AppEnvState {
  const value = useContext(AppEnvContext)
  if (!value) missingContext()
  return value
}

export function useAppNav(): AppNavState {
  const value = useContext(AppNavContext)
  if (!value) missingContext()
  return value
}

export function useAppLive(): AppLiveState {
  const value = useContext(AppLiveContext)
  if (!value) missingContext()
  return value
}

export function useApp(): AppState {
  const env = useContext(AppEnvContext)
  const nav = useContext(AppNavContext)
  const live = useContext(AppLiveContext)
  if (!env || !nav || !live) missingContext()
  return useMemo(() => ({ ...env, ...nav, ...live }), [env, nav, live])
}

export function State({
  api,
  scope,
  guest = false,
  theme,
  children,
  now = Date.now,
  keep = keepsSnapshot(),
}: {
  api: API
  scope: Scope
  guest?: boolean
  theme: Theme
  children: ReactNode
  now?: () => number
  keep?: boolean
}) {
  const [saved] = useState(() => readSnapshot(keep, now()))
  useLangSync(api, guest)
  useAppearanceSync(api, guest)
  const boardPage = useBoardPage()
  const wantsSummaries = useSyncExternalStore(subscribeRoute, routeNeedsSummaries)
  const wantsSummariesRef = useRef(wantsSummaries)
  wantsSummariesRef.current = wantsSummaries
  const wantSamples = useSyncExternalStore(subscribeHTMLSampleDemand, getHTMLSampleDemand)
  const [data, setData] = useState<Snapshot | undefined>(saved?.data),
    [error, setError] = useState(''),
    [updated, setUpdated] = useState(saved?.at || 0)
  const lastDataRef = useRef<Snapshot | undefined>(saved?.data)
  const [staleSince, setStaleSince] = useState(saved?.at || 0)
  const [version, setVersion] = useState(0)
  const [manualRefresh, setManualRefresh] = useState(0)
  const [extra, setExtra] = useState<Extra>(() =>
    saved
      ? { ...saved.extra, cloudDevices: saved.extra.cloudDevices || [], pulse: 0 }
      : {
          monitors: [],
          boards: [],
          boardList: [],
          boardsLoaded: false,
          monitorsLoaded: false,
          pulse: 0,
          remoteBoards: [],
          cloudDevices: [],
        },
  )
  const fresh = useRef({ data: false, extra: false }),
    savedAt = useRef(0),
    savedRefs = useRef<{ data?: Snapshot; extra?: Extra }>({}),
    latestSnapshot = useRef<{ data?: Snapshot; extra: Extra }>({ data, extra })
  latestSnapshot.current = { data, extra }
  useEffect(() => {
    // Save only what was read in this visit, when changed, and at most once per minute to limit LevelDB churn.
    if (!keep || !data || !fresh.current.data || !fresh.current.extra) return
    if (savedRefs.current.data === data && savedRefs.current.extra === extra) return
    if (savedAt.current > 0 && now() - savedAt.current < 60000) return
    savedAt.current = now()
    savedRefs.current = { data, extra }
    const { pulse: _pulse, ...rest } = extra
    void _pulse
    writeSnapshot({ at: now(), data, extra: rest })
  }, [keep, data, extra, now])

  const flushSnapshotRef = useRef<() => void>(() => {})
  flushSnapshotRef.current = () => {
    if (!keep) return
    const current = latestSnapshot.current
    if (!current.data || !fresh.current.data || !fresh.current.extra) return
    if (savedRefs.current.data === current.data && savedRefs.current.extra === current.extra) return
    savedAt.current = now()
    savedRefs.current = { data: current.data, extra: current.extra }
    const { pulse: _pulse, ...rest } = current.extra
    void _pulse
    writeSnapshot({ at: now(), data: current.data, extra: rest })
  }

  const [dashboardChanges, setDashboardChanges] = useState<Record<string, number>>({})
  const [status, setStatus] = useState<StreamStatus>('connecting')
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cloudPending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hiddenDirtyRef = useRef(false)
  const calmStaleRef = useRef(false)
  const cloudDirtyRef = useRef(false)
  const loaded = useRef(false),
    starting = useRef(0),
    lastLoadAt = useRef(0)
  const reload = useRef<(live?: boolean) => void>(() => {})
  const reloadCloud = useRef<() => void>(() => {})
  const refresh = useCallback(() => {
    setManualRefresh((v) => v + 1)
    reload.current(false)
  }, [])
  // A refresh that started before a save would bring the old avatar back for a round; the saved one wins.
  const profile = useRef<{ saved: number; value?: Pick<Profile, 'nickname' | 'avatar'> }>({ saved: 0 })
  const showProfile = useCallback((value: Pick<Profile, 'nickname' | 'avatar'>) => {
    profile.current = { saved: profile.current.saved + 1, value }
    setExtra((previous) =>
      previous.lan
        ? { ...previous, lan: { ...previous.lan, name: value.nickname, avatar: value.avatar } }
        : previous,
    )
  }, [])
  const liveListeners = useRef(new Set<(event: LiveUpdate) => void>())
  const subscribeLive = useCallback((callback: (event: LiveUpdate) => void) => {
    liveListeners.current.add(callback)
    return () => {
      liveListeners.current.delete(callback)
    }
  }, [])
  const publishLive = useCallback((event: LiveUpdate) => {
    for (const listener of liveListeners.current) {
      try {
        listener(event)
      } catch {
        /* A view must not interrupt the shared data stream. */
      }
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let active = true,
      busy = false,
      queued = false,
      queuedFull = false,
      retryTimer: ReturnType<typeof setTimeout> | undefined,
      // Live samples arrive every second or two; boards and monitors are heavier and change slower.
      wantExtras = true,
      extrasAt = 0
    const request = <T,>(path: string) => api.request<T>(path, { signal: controller.signal })
    const optionalForGuest = async <T,>(req: Promise<T>, fallback: T) => {
      try {
        return await req
      } catch (err) {
        if (guest && err instanceof APIError && err.status === 403) return fallback
        throw err
      }
    }
    const loadCloudOnly = () => {
      if (guest || !active) return
      void Promise.allSettled([
        request<CloudStatus>('/cloud/status'),
        optionalForGuest(request<CloudDeviceSummary[]>('/cloud/devices'), []),
      ]).then(([cloudStatus, cloudDevices]) => {
        if (!active) return
        setExtra((previous) => {
          const nextCloudStatus =
            cloudStatus.status === 'fulfilled' &&
            cloudStatus.value &&
            typeof cloudStatus.value.loggedIn === 'boolean'
              ? preserveRef(previous.cloudStatus, cloudStatus.value)
              : previous.cloudStatus
          const nextCloudDevices =
            cloudDevices.status === 'fulfilled' && Array.isArray(cloudDevices.value)
              ? preserveRef(previous.cloudDevices, cloudDevices.value)
              : previous.cloudDevices
          if (nextCloudStatus === previous.cloudStatus && nextCloudDevices === previous.cloudDevices) {
            return previous
          }
          return {
            ...previous,
            cloudStatus: nextCloudStatus,
            cloudDevices: nextCloudDevices,
            pulse: previous.pulse + 1,
          }
        })
      })
    }
    reloadCloud.current = loadCloudOnly

    const load = async (live = false) => {
      if (!live) {
        wantExtras = true
        queuedFull = true
      }
      if (busy) {
        queued = true
        return
      }
      busy = true
      lastLoadAt.current = now()
      do {
        queued = false
        const isLive = !queuedFull
        queuedFull = false
        const runExtras = wantExtras || now() - extrasAt >= 5000
        let extrasPromise: Promise<void> | undefined
        if (runExtras) {
          wantExtras = false
          extrasAt = now()
          const saves = profile.current.saved
          // Start board/monitor fetches alongside the core snapshot instead of waiting for all legacy queries first.
          extrasPromise = Promise.allSettled([
            request<BoardInfo[]>('/boards'),
            request<Monitor[]>('/monitors'),
            request<Guide>('/guide'),
            request<BoardSummary[]>('/dashboards'),
            request<LANState>('/lan'),
            request<LANOutgoing[]>('/lan/remote'),
            guest ? Promise.resolve(undefined) : request<CloudStatus>('/cloud/status'),
            // Guests get only the other devices' boards the owner shared with the LAN.
            optionalForGuest(request<CloudDeviceSummary[]>('/cloud/devices'), []),
          ]).then(([boardList, monitors, guide, boards, lan, remoteBoards, cloudStatus, cloudDevices]) => {
            if (active && monitors.status === 'fulfilled') fresh.current.extra = true
            if (active)
              setExtra((previous) => {
                const nextGuide =
                  guide.status === 'fulfilled' && guide.value?.steps
                    ? preserveRef(previous.guide, guide.value)
                    : previous.guide
                const nextMonitors =
                  monitors.status === 'fulfilled' && Array.isArray(monitors.value)
                    ? preserveRef(previous.monitors, monitors.value)
                    : previous.monitors
                const orderedBoards =
                  boards.status === 'fulfilled' && Array.isArray(boards.value)
                    ? orderBoards(boards.value)
                    : previous.boards
                const nextBoards = preserveRef(previous.boards, orderedBoards)
                const nextBoardList =
                  boardList.status === 'fulfilled' && Array.isArray(boardList.value)
                    ? preserveRef(previous.boardList, boardList.value)
                    : previous.boardList
                const nextBoardsLoaded = previous.boardsLoaded || boardList.status === 'fulfilled'
                const nextMonitorsLoaded =
                  previous.monitorsLoaded ||
                  (monitors.status === 'fulfilled' && Array.isArray(monitors.value))
                const resolvedLan =
                  lan.status === 'fulfilled' && typeof lan.value?.visible === 'boolean'
                    ? profile.current.saved !== saves && profile.current.value
                      ? {
                          ...lan.value,
                          name: profile.current.value.nickname,
                          avatar: profile.current.value.avatar,
                        }
                      : lan.value
                    : previous.lan
                const nextLan = preserveRef(previous.lan, resolvedLan)
                const nextRemoteBoards =
                  remoteBoards.status === 'fulfilled' && Array.isArray(remoteBoards.value)
                    ? preserveRef(previous.remoteBoards, remoteBoards.value)
                    : previous.remoteBoards
                const nextCloudStatus =
                  cloudStatus.status === 'fulfilled' &&
                  cloudStatus.value &&
                  typeof cloudStatus.value.loggedIn === 'boolean'
                    ? preserveRef(previous.cloudStatus, cloudStatus.value)
                    : previous.cloudStatus
                const nextCloudDevices =
                  cloudDevices.status === 'fulfilled' && Array.isArray(cloudDevices.value)
                    ? preserveRef(previous.cloudDevices, cloudDevices.value)
                    : previous.cloudDevices
                const unchanged =
                  nextGuide === previous.guide &&
                  nextMonitors === previous.monitors &&
                  nextBoards === previous.boards &&
                  nextBoardList === previous.boardList &&
                  nextBoardsLoaded === previous.boardsLoaded &&
                  nextMonitorsLoaded === previous.monitorsLoaded &&
                  nextLan === previous.lan &&
                  nextRemoteBoards === previous.remoteBoards &&
                  nextCloudStatus === previous.cloudStatus &&
                  nextCloudDevices === previous.cloudDevices
                if (unchanged && isLive) return previous
                return {
                  guide: nextGuide,
                  monitors: nextMonitors,
                  boards: nextBoards,
                  boardList: nextBoardList,
                  boardsLoaded: nextBoardsLoaded,
                  monitorsLoaded: nextMonitorsLoaded,
                  lan: nextLan,
                  remoteBoards: nextRemoteBoards,
                  cloudStatus: nextCloudStatus,
                  cloudDevices: nextCloudDevices,
                  pulse: previous.pulse + 1,
                }
              })
          })
        }
        const summariesPromise = wantsSummariesRef.current
          ? optionalForGuest(api.query<Summary>(summarySQL, controller.signal), [])
          : Promise.resolve(lastDataRef.current?.summaries ?? [])
        const corePromise = Promise.all([
          optionalForGuest(request<Collector[]>('/collectors'), []),
          request<TargetState[]>('/targets'),
          request<{ targets: Target[] }>('/config/targets'),
          request<Alert[]>('/alerts'),
          optionalForGuest(request<Notifiers>('/config/notifiers'), {}),
          summariesPromise,
          optionalForGuest(request<NotificationPause>('/notifications/pause'), {
            paused: false,
            startedAt: null,
            until: null,
            reason: null,
            by: null,
            suppressed: null,
          }),
          optionalForGuest(request<RuleError[]>('/rule-errors'), []),
        ])
          .then(([collectors, targets, definitions, alerts, notifiers, summaries, pause, ruleErrors]) => {
            if (active) {
              const previous = lastDataRef.current
              const rawCollectors = Array.isArray(collectors) ? collectors : []
              const rawTargets = Array.isArray(targets) ? targets : []
              const rawDefs = Array.isArray(definitions?.targets) ? definitions.targets : []
              const rawAlerts = Array.isArray(alerts) ? alerts : []
              const rawNotifiers = notifiers && typeof notifiers === 'object' ? notifiers : {}
              const rawSummaries = Array.isArray(summaries) ? summaries : []
              const rawPause: NotificationPause =
                pause && typeof pause === 'object' && typeof pause.paused === 'boolean'
                  ? pause
                  : {
                      paused: false,
                      startedAt: null,
                      until: null,
                      reason: null,
                      by: null,
                      suppressed: null,
                    }
              const rawRuleErrors = Array.isArray(ruleErrors) ? ruleErrors : []
              const nextCollectors = previous ? preserveRef(previous.collectors, rawCollectors) : rawCollectors
              const nextTargets = previous ? preserveRef(previous.targets, rawTargets) : rawTargets
              const nextDefs = previous ? preserveRef(previous.definitions, rawDefs) : rawDefs
              const nextAlerts = previous ? preserveRef(previous.alerts, rawAlerts) : rawAlerts
              const nextNotifiers = previous ? preserveRef(previous.notifiers, rawNotifiers) : rawNotifiers
              const nextSummaries =
                previous && sameSummaries(previous.summaries, rawSummaries) ? previous.summaries : rawSummaries
              const nextPause = previous ? preserveRef(previous.pause, rawPause) : rawPause
              const nextRuleErrors = previous ? preserveRef(previous.ruleErrors, rawRuleErrors) : rawRuleErrors
              const unchanged =
                !!previous &&
                previous.collectors === nextCollectors &&
                previous.targets === nextTargets &&
                previous.definitions === nextDefs &&
                previous.alerts === nextAlerts &&
                previous.notifiers === nextNotifiers &&
                previous.summaries === nextSummaries &&
                previous.pause === nextPause &&
                previous.ruleErrors === nextRuleErrors
              if (!unchanged) {
                const next: Snapshot = {
                  collectors: nextCollectors,
                  targets: nextTargets,
                  definitions: nextDefs,
                  alerts: nextAlerts,
                  notifiers: nextNotifiers,
                  summaries: nextSummaries,
                  pause: nextPause,
                  ruleErrors: nextRuleErrors,
                }
                lastDataRef.current = next
                setData(next)
              }
              if (!unchanged || !isLive) {
                setUpdated(now())
                setVersion((value) => value + 1)
              }
              setError((prev) => (prev === '' ? prev : ''))
              setStaleSince((prev) => (prev === 0 ? prev : 0))
              fresh.current.data = true
              loaded.current = true
              starting.current = 0
            }
          })
          .catch((err: unknown) => {
            if (!active) return
            // Right after the monitor starts, a request can time out once or twice; keep showing "loading" and retry
            // quietly for a while instead of greeting people with an error.
            const code = err instanceof APIError ? err.status : 0
            if (!loaded.current && (code === 0 || code === 408 || code >= 500)) {
              starting.current ||= now()
              if (now() - starting.current < 15000) {
                clearTimeout(retryTimer)
                retryTimer = setTimeout(() => active && void load(), 2000)
                return
              }
            }
            setError(
              err instanceof Error
                ? err.message
                : translateCached(readActiveClientLocale(), 'sh_stateLoadMonitorFailed'),
            )
          })
        await (extrasPromise ? Promise.all([corePromise, extrasPromise]) : corePromise)
      } while (queued && active)
      busy = false
    }
    reload.current = (live?: boolean) => {
      void load(live)
    }
    void load()
    return () => {
      active = false
      clearTimeout(retryTimer)
      reload.current = () => {}
      reloadCloud.current = () => {}
      controller.abort()
    }
  }, [api, now, guest])

  // Lazy-load summarySQL when navigating onto a legacy route that displays collector summaries.
  useEffect(() => {
    if (!wantsSummaries || !loaded.current) return
    const controller = new AbortController()
    const run = async () => {
      try {
        const summaries = await api.query<Summary>(summarySQL, controller.signal)
        if (controller.signal.aborted) return
        setData((previous) => {
          if (!previous || sameSummaries(previous.summaries, summaries)) return previous
          const next = { ...previous, summaries }
          lastDataRef.current = next
          return next
        })
      } catch (err) {
        if (controller.signal.aborted) return
        if (guest && err instanceof APIError && err.status === 403) return
      }
    }
    void run()
    return () => controller.abort()
  }, [api, guest, wantsSummaries])

  useEffect(() => {
    const controller = new AbortController()
    let skipInitialConnect = true
    const scheduleReload = () => {
      if (!pending.current)
        pending.current = setTimeout(() => {
          pending.current = undefined
          if (document.hidden) {
            hiddenDirtyRef.current = true
            return
          }
          // State-change events (target/alert/dashboard) refresh boards and monitors right away.
          reload.current(false)
        }, 400)
    }
    const scheduleCloudSync = () => {
      if (document.hidden) {
        cloudDirtyRef.current = true
        return
      }
      if (cloudPending.current) clearTimeout(cloudPending.current)
      cloudPending.current = setTimeout(() => {
        cloudPending.current = undefined
        if (document.hidden) {
          cloudDirtyRef.current = true
          return
        }
        reloadCloud.current()
      }, 400)
    }
    const invalidate = () => {
      // Initial SSE connect runs right alongside the mount load(); skip the duplicate reload 1s later.
      if (skipInitialConnect) {
        skipInitialConnect = false
        if (lastLoadAt.current > 0 && now() - lastLoadAt.current < 3000) return
      }
      if (document.hidden) {
        hiddenDirtyRef.current = true
        return
      }
      scheduleReload()
    }
    void stream(
      api,
      controller.signal,
      (next) => {
        if (next === 'reconnecting') skipInitialConnect = false
        setStatus(next)
        publishLive({ event: 'connection', data: next })
      },
      invalidate,
      (id) => setDashboardChanges((values) => ({ ...values, [id]: (values[id] || 0) + 1 })),
      (ruleErrors) =>
        setData((value) => {
          if (!value || sameJSONValue(value.ruleErrors, ruleErrors)) return value
          const next = { ...value, ruleErrors }
          lastDataRef.current = next
          return next
        }),
      (event, raw) => {
        skipInitialConnect = false
        if (event === 'cloudSync') {
          scheduleCloudSync()
          return
        }
        if (event === 'lang') {
          if (!guest) {
            try {
              const parsed = JSON.parse(raw) as { lang?: unknown; version?: unknown }
              notifyServerLang(parsed?.lang, parsed?.version)
            } catch {
              /* Ignore malformed language sync event. */
            }
          }
          return
        }
        if (event === 'appearance') {
          if (!guest) {
            try {
              notifyServerAppearance(JSON.parse(raw))
            } catch {
              /* Ignore malformed appearance sync event. */
            }
          }
          return
        }
        if (liveListeners.current.size === 0) return
        try {
          publishLive({ event, data: JSON.parse(raw) })
        } catch {
          /* Existing views still refresh if a custom event cannot be decoded. */
        }
      },
      boardPage,
      {
        samples: wantSamples,
        onPause: (nextPause) =>
          setData((value) => {
            if (!value || sameJSONValue(value.pause, nextPause)) return value
            const next = { ...value, pause: nextPause }
            lastDataRef.current = next
            return next
          }),
      },
    )
    return () => {
      controller.abort()
      clearTimeout(pending.current)
      pending.current = undefined
      clearTimeout(cloudPending.current)
      cloudPending.current = undefined
    }
  }, [api, guest, now, publishLive, boardPage, wantSamples])

  // Calm-sync timer: 60s when SSE is connected, 15s fallback when disconnected/reconnecting.
  const calmIntervalMs = status === 'connected' ? 60_000 : 15_000
  useEffect(() => {
    // An idle collector's configuration acknowledgement does not produce a sample SSE event.
    const timer = setInterval(() => {
      if (document.hidden) {
        calmStaleRef.current = true
        return
      }
      reload.current(true)
    }, calmIntervalMs)
    return () => clearInterval(timer)
  }, [calmIntervalMs])

  // Single unified visibilitychange + pagehide listener prevents duplicate reload waves on tab resume.
  useEffect(() => {
    const onVisibility = () => {
      document.documentElement.dataset.hidden = document.hidden ? '1' : ''
      if (document.hidden) {
        flushSnapshotRef.current()
        return
      }
      const needFull = hiddenDirtyRef.current
      const needCalm = calmStaleRef.current
      const needCloud = cloudDirtyRef.current
      hiddenDirtyRef.current = false
      calmStaleRef.current = false
      cloudDirtyRef.current = false
      if (needFull) {
        reload.current(false)
      } else if (needCalm) {
        reload.current(true)
      } else if (needCloud) {
        reloadCloud.current()
      }
    }
    const onPageHide = () => {
      flushSnapshotRef.current()
    }
    document.documentElement.dataset.hidden = document.hidden ? '1' : ''
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
    }
  }, [])

  const envValue = useMemo<AppEnvState>(
    () => ({
      api,
      scope,
      guest,
      theme,
      now,
      refresh,
      showProfile,
      subscribeLive,
    }),
    [api, scope, guest, theme, now, refresh, showProfile, subscribeLive],
  )

  const navValue = useMemo<AppNavState>(
    () => ({
      boardList: extra.boardList,
      boardsLoaded: extra.boardsLoaded,
      monitors: extra.monitors,
      monitorsLoaded: extra.monitorsLoaded,
      lan: extra.lan,
      remoteBoards: extra.remoteBoards,
      cloudStatus: extra.cloudStatus,
      cloudDevices: extra.cloudDevices,
      guide: extra.guide,
      boards: extra.boards,
    }),
    [
      extra.boardList,
      extra.boardsLoaded,
      extra.monitors,
      extra.monitorsLoaded,
      extra.lan,
      extra.remoteBoards,
      extra.cloudStatus,
      extra.cloudDevices,
      extra.guide,
      extra.boards,
    ],
  )

  const liveValue = useMemo<AppLiveState>(
    () => ({
      data,
      status,
      error,
      updated,
      version,
      pulse: extra.pulse,
      manualRefresh,
      dashboardChanges,
      staleSince,
    }),
    [data, status, error, updated, version, extra.pulse, manualRefresh, dashboardChanges, staleSince],
  )

  return (
    <AppEnvContext.Provider value={envValue}>
      <AppNavContext.Provider value={navValue}>
        <AppLiveContext.Provider value={liveValue}>{children}</AppLiveContext.Provider>
      </AppNavContext.Provider>
    </AppEnvContext.Provider>
  )
}

const RESOURCE_CACHE_MAX = 128
type ResourceCacheEntry = { value: unknown; ts: number }
const resourceCache = new WeakMap<API, Map<string, ResourceCacheEntry>>()

function readResourceCache<T>(api: API | undefined, key: string): { value: T; ts: number } | undefined {
  if (!api || !key) return undefined
  const map = resourceCache.get(api)
  const hit = map?.get(key)
  if (!hit) return undefined
  // Refresh LRU recency.
  map!.delete(key)
  map!.set(key, hit)
  return hit as { value: T; ts: number }
}

function writeResourceCache<T>(api: API | undefined, key: string, value: T) {
  if (!api || !key) return
  let map = resourceCache.get(api)
  if (!map) {
    map = new Map()
    resourceCache.set(api, map)
  }
  if (map.has(key)) {
    map.delete(key)
  } else if (map.size >= RESOURCE_CACHE_MAX) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, { value, ts: Date.now() })
}

function deleteResourceCache(api: API | undefined, key: string) {
  if (!api || !key) return
  resourceCache.get(api)?.delete(key)
}

export type ResourceOptions = {
  /** Explicit cache key for per-API SWR cache (set '' to disable caching). */
  cacheKey?: string
  /** Optional API instance when called outside <State>. */
  api?: API
  /** Freshness window in ms; skips immediate background fetch on mount/switch when cache is fresher. */
  staleTime?: number
  /** Abort previous in-flight run on dependency changes while keeping displayed value. */
  abortOnChange?: boolean
  /** Secondary key: changes abort previous in-flight run while keeping displayed value. */
  abortKey?: string
}

export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  dependencies: unknown[],
  identity = '',
  options?: ResourceOptions,
) {
  const env = useContext(AppEnvContext)
  const cacheApi = options?.api ?? env?.api
  const staleTime = options?.staleTime ?? 0
  const abortOnChange = options?.abortOnChange === true
  const abortKey = options?.abortKey
  let resolvedCacheKey = ''
  if (options?.cacheKey !== undefined) {
    resolvedCacheKey = options.cacheKey
  } else if (identity && cacheApi) {
    const fnSrc = load.toString()
    // Bound/native functions share identical "[native code]" toString output; require explicit cacheKey instead.
    if (!fnSrc.includes('[native code]')) {
      resolvedCacheKey = identity + '\0' + fnSrc
    }
  }

  const initialHit = readResourceCache<T>(cacheApi, resolvedCacheKey)
  const [value, setValue] = useState<T | undefined>(() => initialHit?.value)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(() => initialHit === undefined)

  const loader = useRef(load)
  loader.current = load
  const cacheApiRef = useRef(cacheApi)
  cacheApiRef.current = cacheApi
  const cacheKeyRef = useRef(resolvedCacheKey)
  cacheKeyRef.current = resolvedCacheKey
  const staleTimeRef = useRef(staleTime)
  staleTimeRef.current = staleTime
  const hasValueRef = useRef(initialHit !== undefined)
  const reload = useRef<(forceAbort?: boolean, ignoreStale?: boolean) => void>(() => {})
  const previousIdentity = useRef(identity)
  const previousCacheKey = useRef(resolvedCacheKey)
  const previousAbortKey = useRef(abortKey)
  const lastDepIdentity = useRef(identity + '\0' + resolvedCacheKey)
  const isFirstDepRun = useRef(true)

  useEffect(() => {
    let active = true,
      busy = false,
      queued = false,
      runSeq = 0
    let runController: AbortController | null = null

    const identityChanged =
      previousIdentity.current !== identity || previousCacheKey.current !== resolvedCacheKey
    if (identityChanged) {
      previousIdentity.current = identity
      previousCacheKey.current = resolvedCacheKey
      const hit = readResourceCache<T>(cacheApiRef.current, resolvedCacheKey)
      if (hit !== undefined) {
        hasValueRef.current = true
        setValue(hit.value)
        setError('')
        setLoading(false)
      } else {
        hasValueRef.current = false
        setValue(undefined)
        setError('')
        setLoading(true)
      }
    }

    const startRun = async (forceAbort = false, ignoreStale = false) => {
      if (!ignoreStale && staleTimeRef.current > 0) {
        const hit = readResourceCache<T>(cacheApiRef.current, cacheKeyRef.current)
        if (hit && Date.now() - hit.ts < staleTimeRef.current) {
          if (!hasValueRef.current) {
            hasValueRef.current = true
            setValue(hit.value)
            setLoading(false)
          }
          return
        }
      }
      if (busy) {
        if (forceAbort) {
          runController?.abort()
          runController = null
          queued = false
        } else {
          queued = true
          return
        }
      }
      const mySeq = ++runSeq
      busy = true
      if (!hasValueRef.current) {
        setLoading(true)
      }
      do {
        queued = false
        const controller = new AbortController()
        runController = controller
        try {
          const result = await loader.current(controller.signal)
          if (active && mySeq === runSeq && !controller.signal.aborted) {
            writeResourceCache(cacheApiRef.current, cacheKeyRef.current, result)
            hasValueRef.current = true
            setValue((prev) => (Object.is(prev, result) ? prev : result))
            setError((prev) => (prev === '' ? prev : ''))
          }
        } catch (err: unknown) {
          if (active && mySeq === runSeq && !controller.signal.aborted) {
            if (err instanceof APIError && [401, 403, 404].includes(err.status)) {
              deleteResourceCache(cacheApiRef.current, cacheKeyRef.current)
              hasValueRef.current = false
              setValue(undefined)
            }
            setError(
              err instanceof Error
                ? err.message
                : translateCached(readActiveClientLocale(), 'sh_stateLoadDataFailed'),
            )
          }
        }
      } while (queued && active && mySeq === runSeq)
      if (mySeq === runSeq) {
        busy = false
        if (active) setLoading((prev) => (prev ? false : prev))
      }
    }

    reload.current = (forceAbort = false, ignoreStale = false) => {
      void startRun(forceAbort, ignoreStale)
    }

    return () => {
      active = false
      reload.current = () => {}
      runController?.abort()
      runController = null
    }
  }, [identity, resolvedCacheKey])

  useEffect(() => {
    const currentIdKey = identity + '\0' + resolvedCacheKey
    const idSwitched = lastDepIdentity.current !== currentIdKey
    lastDepIdentity.current = currentIdKey
    const first = isFirstDepRun.current
    isFirstDepRun.current = false
    const abortKeyChanged = abortKey !== undefined && abortKey !== previousAbortKey.current
    previousAbortKey.current = abortKey
    const shouldAbortPrev = !first && !idSwitched && (abortOnChange || abortKeyChanged)
    const ignoreStale = !first && !idSwitched
    reload.current(shouldAbortPrev, ignoreStale)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...dependencies, identity, resolvedCacheKey])

  const trigger = useCallback(() => reload.current(false, true), [])
  return { value, error, loading, reload: trigger }
}

export function useVisibleInterval(callback: () => void, ms: number, enabled = true) {
  const latest = useRef(callback)
  latest.current = callback
  useEffect(() => {
    if (!enabled || ms <= 0) return
    let stale = false
    const timer = setInterval(() => {
      if (document.hidden) {
        stale = true
        return
      }
      latest.current()
    }, ms)
    const onVisibility = () => {
      if (!document.hidden && stale) {
        stale = false
        latest.current()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [ms, enabled])
}
