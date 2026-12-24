/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useRef, useState } from 'react'
import { APIError } from './api'
import type { API } from './api'
import { readActiveClientLocale, translateCached } from './i18n'
import { keepsSnapshot, useAppEnv, useAppLive, useVisibleInterval } from './state'
import type { LANOutgoing, LANRemoteBoard } from './types'

export type RemoteCopy = { board?: LANRemoteBoard; gone: string; error: string }
export type RemoteSummaryEntry = { board?: LANRemoteBoard; offline: boolean; error?: string }

const remoteKey = (id: string) => 'lgmon-remote-' + id
const DISK_MISS = Symbol('disk-miss')

const listeners = new Set<() => void>()
const offlineByAPI = new WeakMap<API, Map<string, string>>()
const memoryByAPI = new WeakMap<API, Map<string, LANRemoteBoard | typeof DISK_MISS>>()

function notify() {
  for (const listener of listeners) listener()
}

function getMemoryMap(api: API) {
  let map = memoryByAPI.get(api)
  if (!map) {
    map = new Map()
    memoryByAPI.set(api, map)
  }
  return map
}

function getMemoryBoard(api: API, id: string): LANRemoteBoard | undefined {
  const entry = memoryByAPI.get(api)?.get(id)
  return entry === DISK_MISS ? undefined : entry
}

function setMemory(api: API, board: LANRemoteBoard, emit = true): boolean {
  const map = getMemoryMap(api)
  const previous = map.get(board.id)
  if (previous === board) return false
  map.set(board.id, board)
  if (emit) notify()
  return true
}

function deleteMemory(api: API, id: string, emit = true): boolean {
  const map = getMemoryMap(api)
  const had = map.has(id) && map.get(id) !== DISK_MISS
  map.set(id, DISK_MISS)
  if (had && emit) notify()
  return had
}

function readMemoryOrDisk(api: API, id: string): LANRemoteBoard | undefined {
  const map = getMemoryMap(api)
  if (map.has(id)) {
    const entry = map.get(id)
    return entry === DISK_MISS ? undefined : entry
  }
  const disk = readRemote(id)
  map.set(id, disk ?? DISK_MISS)
  return disk
}

function setOffline(api: API, id: string, offline: boolean, emit = true, error = ''): boolean {
  let map = offlineByAPI.get(api)
  if (offline) {
    if (!map) {
      map = new Map()
      offlineByAPI.set(api, map)
    }
    const had = map.has(id)
    const prevError = map.get(id) || ''
    if (!had || prevError !== error) {
      map.set(id, error)
      if (emit) notify()
      return true
    }
    return false
  }
  if (map?.delete(id)) {
    if (emit) notify()
    return true
  }
  return false
}

function isOffline(api: API, id: string): boolean {
  return offlineByAPI.get(api)?.has(id) || false
}

function offlineError(api: API, id: string): string | undefined {
  const msg = offlineByAPI.get(api)?.get(id)
  return msg || undefined
}

export function readRemote(id: string): LANRemoteBoard | undefined {
  if (!keepsSnapshot()) return undefined
  try {
    const value = JSON.parse(localStorage.getItem(remoteKey(id)) || 'null') as LANRemoteBoard | null
    return value?.board ? value : undefined
  } catch {
    return undefined
  }
}

export function writeRemote(board: LANRemoteBoard, emit = true) {
  if (!keepsSnapshot()) return
  try {
    localStorage.setItem(remoteKey(board.id), JSON.stringify(board))
  } catch {
    // Without storage the page still reads the owner each time.
  }
  if (emit) notify()
}

export function forgetRemote(id: string, emit = true) {
  try {
    localStorage.removeItem(remoteKey(id))
  } catch {
    // Nothing kept, nothing to forget.
  }
  if (emit) notify()
}

/* Ticks every few seconds while a shared board is open, pausing while the tab is hidden. */
export function useTick(ms: number, enabled = true) {
  const [tick, setTick] = useState(0)
  useVisibleInterval(() => setTick((value) => value + 1), ms, enabled)
  return tick
}

type BoardSubscriber = {
  onUpdate: (copy: RemoteCopy) => void
  pollIntervalMs: number
}

type BoardPoller = {
  id: string
  copy: RemoteCopy
  subscribers: Set<BoardSubscriber>
  timer?: ReturnType<typeof setInterval>
  timerMs: number
  controller?: AbortController
  staleWhileHidden: boolean
  onVisibility?: () => void
  lastManualRefresh: number
  fetchedOnce: boolean
}

const pollersByAPI = new WeakMap<API, Map<string, BoardPoller>>()

function getPollerMap(api: API) {
  let map = pollersByAPI.get(api)
  if (!map) {
    map = new Map()
    pollersByAPI.set(api, map)
  }
  return map
}

function effectiveIntervalMs(poller: BoardPoller): number {
  let min = 0
  for (const sub of poller.subscribers) {
    if (sub.pollIntervalMs > 0 && (min === 0 || sub.pollIntervalMs < min)) {
      min = sub.pollIntervalMs
    }
  }
  return min
}

function runPollerFetch(api: API, poller: BoardPoller) {
  poller.controller?.abort()
  const controller = new AbortController()
  poller.controller = controller
  poller.fetchedOnce = true
  const id = poller.id
  api
    .request<LANRemoteBoard>('/lan/remote/' + encodeURIComponent(id), { signal: controller.signal })
    .then((board) => {
      if (controller.signal.aborted) return
      const previousBoard = getMemoryBoard(api, id)
      const wasOffline = isOffline(api, id)
      const sameBoard = previousBoard === board
      setOffline(api, id, false, false)
      if (!sameBoard) {
        setMemory(api, board, false)
        writeRemote(board, false)
      }
      if (!sameBoard || wasOffline) {
        notify()
      }
      if (sameBoard && !wasOffline && poller.copy.board === board && !poller.copy.gone && !poller.copy.error) {
        return
      }
      poller.copy = { board, gone: '', error: '' }
      for (const sub of poller.subscribers) sub.onUpdate(poller.copy)
    })
    .catch((err: unknown) => {
      if (controller.signal.aborted) return
      if (err instanceof APIError && (err.status === 403 || err.status === 404)) {
        const offlineChanged = setOffline(api, id, false, false)
        const memChanged = deleteMemory(api, id, false)
        forgetRemote(id, false)
        if (offlineChanged || memChanged) notify()
        poller.copy = { gone: err.message, error: '' }
        for (const sub of poller.subscribers) sub.onUpdate(poller.copy)
      } else {
        const message =
          err instanceof Error ? err.message : translateCached(readActiveClientLocale(), 'sh_remoteReadFailed')
        setOffline(api, id, true, true, message)
        if (poller.copy.error !== message) {
          poller.copy = { ...poller.copy, error: message }
          for (const sub of poller.subscribers) sub.onUpdate(poller.copy)
        }
      }
    })
    .finally(() => {
      if (poller.controller === controller) poller.controller = undefined
    })
}

function syncPollerTimer(api: API, poller: BoardPoller) {
  const nextMs = effectiveIntervalMs(poller)
  if (nextMs === poller.timerMs) return
  if (poller.timer !== undefined) {
    clearInterval(poller.timer)
    poller.timer = undefined
  }
  if (poller.onVisibility) {
    document.removeEventListener('visibilitychange', poller.onVisibility)
    poller.onVisibility = undefined
  }
  poller.timerMs = nextMs
  if (nextMs <= 0) return
  const onVisibility = () => {
    if (!document.hidden && poller.staleWhileHidden) {
      poller.staleWhileHidden = false
      runPollerFetch(api, poller)
    }
  }
  poller.onVisibility = onVisibility
  document.addEventListener('visibilitychange', onVisibility)
  poller.timer = setInterval(() => {
    if (document.hidden) {
      poller.staleWhileHidden = true
      return
    }
    runPollerFetch(api, poller)
  }, nextMs)
}

function subscribeRemoteBoard(
  api: API,
  id: string,
  pollIntervalMs: number,
  manualRefresh: number,
  onUpdate: (copy: RemoteCopy) => void,
) {
  const map = getPollerMap(api)
  let poller = map.get(id)
  const isNew = !poller
  if (!poller) {
    poller = {
      id,
      copy: { board: readMemoryOrDisk(api, id), gone: '', error: '' },
      subscribers: new Set(),
      timerMs: 0,
      staleWhileHidden: false,
      lastManualRefresh: manualRefresh,
      fetchedOnce: false,
    }
    map.set(id, poller)
  }
  const sub: BoardSubscriber = { onUpdate, pollIntervalMs }
  poller.subscribers.add(sub)
  onUpdate(poller.copy)
  syncPollerTimer(api, poller)
  if (isNew || !poller.fetchedOnce) {
    runPollerFetch(api, poller)
  } else if (manualRefresh !== poller.lastManualRefresh) {
    poller.lastManualRefresh = manualRefresh
    runPollerFetch(api, poller)
  }
  const activePoller = poller
  return {
    triggerManualRefresh(nextManualRefresh: number) {
      if (nextManualRefresh !== activePoller.lastManualRefresh) {
        activePoller.lastManualRefresh = nextManualRefresh
        runPollerFetch(api, activePoller)
      }
    },
    unsubscribe() {
      activePoller.subscribers.delete(sub)
      if (activePoller.subscribers.size === 0) {
        activePoller.controller?.abort()
        activePoller.controller = undefined
        if (activePoller.timer !== undefined) {
          clearInterval(activePoller.timer)
          activePoller.timer = undefined
        }
        if (activePoller.onVisibility) {
          document.removeEventListener('visibilitychange', activePoller.onVisibility)
          activePoller.onVisibility = undefined
        }
        activePoller.timerMs = 0
        if (map.get(id) === activePoller) map.delete(id)
      } else {
        syncPollerTimer(api, activePoller)
      }
    },
  }
}

/*
 * Someone else's board, read through this computer and kept between reads. A refusal is final and drops the copy;
 * anything else (the owner busy, a hiccup on the network) keeps the last copy and only shows how old it is.
 * Multiple components viewing the same board ID share one ref-counted poller.
 */
export function useRemoteBoard(id: string, options?: { pollIntervalMs?: number }) {
  const { api } = useAppEnv()
  const { manualRefresh } = useAppLive()
  const pollIntervalMs = options?.pollIntervalMs ?? 5000
  // The copy from the last visit shows at once, with its age, while the owner is asked again.
  const [copy, setCopy] = useState<RemoteCopy>(() => ({
    board: readMemoryOrDisk(api, id),
    gone: '',
    error: '',
  }))
  const handleRef = useRef<ReturnType<typeof subscribeRemoteBoard> | null>(null)
  const manualRefreshRef = useRef(manualRefresh)
  manualRefreshRef.current = manualRefresh

  useEffect(() => {
    const handle = subscribeRemoteBoard(api, id, pollIntervalMs, manualRefreshRef.current, setCopy)
    handleRef.current = handle
    return () => {
      handle.unsubscribe()
      if (handleRef.current === handle) handleRef.current = null
    }
  }, [api, id, pollIntervalMs])

  useEffect(() => {
    handleRef.current?.triggerManualRefresh(manualRefresh)
  }, [manualRefresh])

  return copy
}

/* Live cached summaries for a list of shared boards, updated whenever prefetch or an open view hears from a peer. */
export function useRemoteSummaries(ids: string[]): Map<string, RemoteSummaryEntry> {
  const { api } = useAppEnv()
  const key = ids.join(',')
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1)
    listeners.add(bump)
    return () => {
      listeners.delete(bump)
    }
  }, [])
  return useMemo(() => {
    const map = new Map<string, RemoteSummaryEntry>()
    if (!key) return map
    for (const id of key.split(',')) {
      map.set(id, {
        board: readMemoryOrDisk(api, id),
        offline: isOffline(api, id),
        error: offlineError(api, id),
      })
    }
    return map
  }, [api, key, version])
}

/*
 * Keeps every shared board's summary warm in the background so the sidebar shows real health dots and counts
 * without making the user click each colleague first.
 */
export function usePrefetchRemote(items: LANOutgoing[]) {
  const { api, now } = useAppEnv()
  const ids = items.map((item) => item.id).join(',')
  const tick = useTick(30_000, !!ids)
  useEffect(() => {
    if (!ids) return
    const controller = new AbortController()
    const list = ids.split(',').slice(0, 16)
    const minAge = 25_000
    const timer = setTimeout(() => {
      let cursor = 0
      let changed = false
      const worker = async () => {
        while (!controller.signal.aborted) {
          const index = cursor++
          if (index >= list.length) return
          const id = list[index]
          const kept = readMemoryOrDisk(api, id)
          if (kept?.fetchedAt && now() - kept.fetchedAt < minAge && !isOffline(api, id)) continue
          try {
            const board = await api.request<LANRemoteBoard>('/lan/remote/' + encodeURIComponent(id), {
              signal: controller.signal,
            })
            if (controller.signal.aborted) return
            const previousBoard = getMemoryBoard(api, id)
            const sameBoard = previousBoard === board
            const offlineChanged = setOffline(api, id, false, false)
            if (!sameBoard) {
              setMemory(api, board, false)
              writeRemote(board, false)
              changed = true
            } else if (offlineChanged) {
              changed = true
            }
          } catch (err: unknown) {
            if (controller.signal.aborted) return
            if (err instanceof APIError && (err.status === 403 || err.status === 404)) {
              const offlineChanged = setOffline(api, id, false, false)
              const memChanged = deleteMemory(api, id, false)
              forgetRemote(id, false)
              if (offlineChanged || memChanged) changed = true
            } else {
              const message =
                err instanceof Error
                  ? err.message
                  : translateCached(readActiveClientLocale(), 'sh_remoteReadFailed')
              if (setOffline(api, id, true, false, message)) changed = true
            }
          }
        }
      }
      const workers = Math.min(4, list.length)
      const runs: Promise<void>[] = []
      for (let i = 0; i < workers; i++) runs.push(worker())
      void Promise.all(runs).then(() => {
        if (!controller.signal.aborted && changed) notify()
      })
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, ids, now, tick])
}
