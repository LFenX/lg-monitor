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

type AppState = {
  api: API
  scope: Scope
  guest: boolean
  theme: Theme
  data?: Snapshot
  error: string
  updated: number
  version: number
  dashboardChanges: Record<string, number>
  subscribeLive: (callback: (event: LiveUpdate) => void) => () => void
  refresh: () => void
  /* Puts a just-saved nickname and avatar on screen at once, everywhere this computer's account shows. */
  showProfile: (profile: Pick<Profile, 'nickname' | 'avatar'>) => void
  status: StreamStatus
  now: () => number
  guide?: Guide
  monitors: Monitor[]
  boards: BoardSummary[]
  /* Boards are groups of services; `boards` above are the older chart pages (custom views). */
  boardList: BoardInfo[]
  boardsLoaded: boolean
  // monitorsLoaded is false until the service list has been read once, so an early failure never reads as "none".
  monitorsLoaded: boolean
  /* Counts board and monitor refreshes; pages that show them reload on it. */
  pulse: number
  /* Increments only on explicit manual refresh() calls, never on background local SSE ticks. */
  manualRefresh: number
  lan?: LANState
  remoteBoards: LANOutgoing[]
  cloudStatus?: CloudStatus
  cloudDevices: CloudDeviceSummary[]
  /* When the data on screen was saved, while it is the copy from the last visit and not yet read again. */
  staleSince: number
}
const Context = createContext<AppState | undefined>(undefined)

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

function sameOrderedBoards(a: BoardSummary[], b: BoardSummary[]) {
  return a.length === b.length && a.every((item, i) => item === b[i])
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

export function useApp() {
  const value = useContext(Context)
  if (!value) throw new Error(translateCached(readActiveClientLocale(), 'sh_stateMissingContext'))
  return value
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
  useEffect(() => {
    if (!keep) return
    const flush = () => {
      const current = latestSnapshot.current
      if (!current.data || !fresh.current.data || !fresh.current.extra) return
      if (savedRefs.current.data === current.data && savedRefs.current.extra === current.extra) return
      savedAt.current = now()
      savedRefs.current = { data: current.data, extra: current.extra }
      const { pulse: _pulse, ...rest } = current.extra
      void _pulse
      writeSnapshot({ at: now(), data: current.data, extra: rest })
    }
    const onVisibility = () => {
      if (document.hidden) flush()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', flush)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', flush)
    }
  }, [keep, now])
  const [dashboardChanges, setDashboardChanges] = useState<Record<string, number>>({})
  const [status, setStatus] = useState<StreamStatus>('connecting')
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const loaded = useRef(false),
    starting = useRef(0),
    lastLoadAt = useRef(0)
  const reload = useRef<(live?: boolean) => void>(() => {})
  const refresh = useCallback(() => {
    setManualRefresh((v) => v + 1)
    reload.current()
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
    const optionalForGuest = async <T,>(request: Promise<T>, fallback: T) => {
      try {
        return await request
      } catch (err) {
        if (guest && err instanceof APIError && err.status === 403) return fallback
        throw err
      }
    }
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
          // Start board/monitor fetches alongside the core snapshot instead of waiting for all 8 legacy queries first.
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
                  guide.status === 'fulfilled' && guide.value?.steps ? guide.value : previous.guide
                const nextMonitors =
                  monitors.status === 'fulfilled' && Array.isArray(monitors.value)
                    ? monitors.value
                    : previous.monitors
                const orderedBoards =
                  boards.status === 'fulfilled' && Array.isArray(boards.value)
                    ? orderBoards(boards.value)
                    : previous.boards
                const nextBoards = sameOrderedBoards(previous.boards, orderedBoards)
                  ? previous.boards
                  : orderedBoards
                const nextBoardList =
                  boardList.status === 'fulfilled' && Array.isArray(boardList.value)
                    ? boardList.value
                    : previous.boardList
                const nextBoardsLoaded = previous.boardsLoaded || boardList.status === 'fulfilled'
                const nextMonitorsLoaded =
                  previous.monitorsLoaded ||
                  (monitors.status === 'fulfilled' && Array.isArray(monitors.value))
                const nextLan =
                  lan.status === 'fulfilled' && typeof lan.value?.visible === 'boolean'
                    ? profile.current.saved !== saves && profile.current.value
                      ? {
                          ...lan.value,
                          name: profile.current.value.nickname,
                          avatar: profile.current.value.avatar,
                        }
                      : lan.value
                    : previous.lan
                const nextRemoteBoards =
                  remoteBoards.status === 'fulfilled' && Array.isArray(remoteBoards.value)
                    ? remoteBoards.value
                    : previous.remoteBoards
                const nextCloudStatus =
                  cloudStatus.status === 'fulfilled' &&
                  cloudStatus.value &&
                  typeof cloudStatus.value.loggedIn === 'boolean'
                    ? cloudStatus.value
                    : previous.cloudStatus
                const nextCloudDevices =
                  cloudDevices.status === 'fulfilled' && Array.isArray(cloudDevices.value)
                    ? cloudDevices.value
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
        const corePromise = Promise.all([
          optionalForGuest(request<Collector[]>('/collectors'), []),
          request<TargetState[]>('/targets'),
          request<{ targets: Target[] }>('/config/targets'),
          request<Alert[]>('/alerts'),
          optionalForGuest(request<Notifiers>('/config/notifiers'), {}),
          optionalForGuest(api.query<Summary>(summarySQL, controller.signal), []),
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
              const nextDefs = definitions.targets || []
              const previous = lastDataRef.current
              const unchanged =
                !!previous &&
                previous.collectors === collectors &&
                previous.targets === targets &&
                previous.definitions === nextDefs &&
                previous.alerts === alerts &&
                previous.notifiers === notifiers &&
                sameSummaries(previous.summaries, summaries) &&
                previous.pause === pause &&
                previous.ruleErrors === ruleErrors
              if (!unchanged) {
                const next: Snapshot = {
                  collectors,
                  targets,
                  definitions: nextDefs,
                  alerts,
                  notifiers,
                  summaries,
                  pause,
                  ruleErrors,
                }
                lastDataRef.current = next
                setData(next)
              }
              if (!unchanged || !isLive) {
                setUpdated(now())
                setVersion((value) => value + 1)
              }
              setError('')
              setStaleSince(0)
              fresh.current.data = true
              loaded.current = true
              starting.current = 0
            }
          })
          .catch((err: unknown) => {
            if (!active) return
            // Right after the monitor starts, a request can time out once or twice; keep showing "loading" and retry
            // quietly for a while instead of greeting people with an error.
            const status = err instanceof APIError ? err.status : 0
            if (!loaded.current && (status === 0 || status === 408 || status >= 500)) {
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
      controller.abort()
    }
  }, [api, now, guest])

  useEffect(() => {
    const controller = new AbortController()
    let hiddenDirty = false
    let skipInitialConnect = true
    const scheduleReload = () => {
      if (!pending.current)
        pending.current = setTimeout(() => {
          pending.current = undefined
          if (document.hidden) {
            hiddenDirty = true
            return
          }
          // State-change events (target/alert/pause/dashboard) refresh boards and monitors right away.
          reload.current(false)
        }, 400)
    }
    const invalidate = () => {
      // Initial SSE connect runs right alongside the mount load(); skip the duplicate reload 1s later.
      if (skipInitialConnect) {
        skipInitialConnect = false
        if (lastLoadAt.current > 0 && now() - lastLoadAt.current < 3000) return
      }
      if (document.hidden) {
        hiddenDirty = true
        return
      }
      scheduleReload()
    }
    const onVisible = () => {
      if (!document.hidden && hiddenDirty) {
        hiddenDirty = false
        reload.current(false)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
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
          if (!value) return value
          const next = { ...value, ruleErrors }
          lastDataRef.current = next
          return next
        }),
      (event, raw) => {
        skipInitialConnect = false
        if (event === 'cloudSync') {
          if (!guest) reload.current(false)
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
    )
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      controller.abort()
      clearTimeout(pending.current)
      pending.current = undefined
    }
  }, [api, guest, refresh, publishLive, boardPage])
  useEffect(() => {
    // An idle collector's configuration acknowledgement does not produce a sample SSE event.
    let stale = false
    const timer = setInterval(() => {
      if (document.hidden) {
        stale = true
        return
      }
      reload.current()
    }, 15000)
    const onVisibility = () => {
      document.documentElement.dataset.hidden = document.hidden ? '1' : ''
      if (!document.hidden && stale) {
        stale = false
        reload.current()
      }
    }
    document.documentElement.dataset.hidden = document.hidden ? '1' : ''
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])
  const value = useMemo<AppState>(
    () => ({
      api,
      scope,
      guest,
      theme,
      data,
      error,
      updated,
      version,
      status,
      refresh,
      showProfile,
      now,
      dashboardChanges,
      subscribeLive,
      guide: extra.guide,
      monitors: extra.monitors,
      boards: extra.boards,
      boardList: extra.boardList,
      boardsLoaded: extra.boardsLoaded,
      monitorsLoaded: extra.monitorsLoaded,
      pulse: extra.pulse,
      manualRefresh,
      lan: extra.lan,
      remoteBoards: extra.remoteBoards,
      cloudStatus: extra.cloudStatus,
      cloudDevices: extra.cloudDevices,
      staleSince,
    }),
    [
      api,
      scope,
      guest,
      theme,
      data,
      error,
      updated,
      version,
      status,
      refresh,
      showProfile,
      now,
      dashboardChanges,
      subscribeLive,
      extra,
      manualRefresh,
      staleSince,
    ],
  )
  return <Context.Provider value={value}>{children}</Context.Provider>
}

export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  dependencies: unknown[],
  identity = '',
) {
  const [value, setValue] = useState<T>(),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true)
  const loader = useRef(load),
    reload = useRef<() => void>(() => {})
  loader.current = load
  const previous = useRef(identity)
  useEffect(() => {
    const controller = new AbortController()
    let active = true,
      busy = false,
      queued = false
    if (previous.current !== identity) {
      previous.current = identity
      setValue(undefined)
      setError('')
    }
    const run = async () => {
      if (busy) {
        queued = true
        return
      }
      busy = true
      setLoading(true)
      do {
        queued = false
        await loader
          .current(controller.signal)
          .then((result) => {
            if (active) {
              setValue(result)
              setError('')
            }
          })
          .catch((err: unknown) => {
            if (active) {
              if (err instanceof APIError && [401, 403, 404].includes(err.status)) setValue(undefined)
              setError(
                err instanceof Error
                  ? err.message
                  : translateCached(readActiveClientLocale(), 'sh_stateLoadDataFailed'),
              )
            }
          })
      } while (queued && active)
      busy = false
      if (active) setLoading(false)
    }
    reload.current = () => {
      void run()
    }
    return () => {
      active = false
      reload.current = () => {}
      controller.abort()
    }
  }, [identity])
  useEffect(() => reload.current(), dependencies)
  const trigger = useCallback(() => reload.current(), [])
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
