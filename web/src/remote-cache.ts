/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import { APIError } from './api'
import type { API } from './api'
import { readActiveClientLocale, translateCached } from './i18n'
import { keepsSnapshot, useApp, useVisibleInterval } from './state'
import type { LANOutgoing, LANRemoteBoard } from './types'

export type RemoteCopy = { board?: LANRemoteBoard; gone: string; error: string }
export type RemoteSummaryEntry = { board?: LANRemoteBoard; offline: boolean }

const remoteKey = (id: string) => 'lgmon-remote-' + id

const listeners = new Set<() => void>()
const offlineByAPI = new WeakMap<API, Set<string>>()
const memoryByAPI = new WeakMap<API, Map<string, LANRemoteBoard>>()

function notify() {
  for (const listener of listeners) listener()
}

function setMemory(api: API, board: LANRemoteBoard, emit = true) {
  let map = memoryByAPI.get(api)
  if (!map) {
    map = new Map()
    memoryByAPI.set(api, map)
  }
  map.set(board.id, board)
  if (emit) notify()
}

function deleteMemory(api: API, id: string, emit = true) {
  if (memoryByAPI.get(api)?.delete(id) && emit) notify()
}

function readMemoryOrDisk(api: API, id: string): LANRemoteBoard | undefined {
  return memoryByAPI.get(api)?.get(id) ?? readRemote(id)
}

function setOffline(api: API, id: string, offline: boolean, emit = true) {
  let set = offlineByAPI.get(api)
  if (offline) {
    if (!set) {
      set = new Set()
      offlineByAPI.set(api, set)
    }
    if (!set.has(id)) {
      set.add(id)
      if (emit) notify()
    }
  } else if (set?.delete(id) && emit) {
    notify()
  }
}

function isOffline(api: API, id: string): boolean {
  return offlineByAPI.get(api)?.has(id) || false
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

/*
 * Someone else's board, read through this computer and kept between reads. A refusal is final and drops the copy;
 * anything else (the owner busy, a hiccup on the network) keeps the last copy and only shows how old it is.
 */
export function useRemoteBoard(id: string) {
  const { api, manualRefresh } = useApp()
  const tick = useTick(5000)
  // The copy from the last visit shows at once, with its age, while the owner is asked again.
  const [copy, setCopy] = useState<RemoteCopy>(() => ({
    board: readMemoryOrDisk(api, id),
    gone: '',
    error: '',
  }))
  useEffect(() => {
    const controller = new AbortController()
    api
      .request<LANRemoteBoard>('/lan/remote/' + encodeURIComponent(id), { signal: controller.signal })
      .then((board) => {
        setOffline(api, id, false, false)
        setMemory(api, board, false)
        writeRemote(board, false)
        notify()
        setCopy({ board, gone: '', error: '' })
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof APIError && (err.status === 403 || err.status === 404)) {
          setOffline(api, id, false, false)
          deleteMemory(api, id, false)
          forgetRemote(id, false)
          notify()
          setCopy({ gone: err.message, error: '' })
        } else {
          setOffline(api, id, true)
          setCopy((previous) => ({
            ...previous,
            error: err instanceof Error ? err.message : translateCached(readActiveClientLocale(), 'sh_remoteReadFailed'),
          }))
        }
      })
    return () => controller.abort()
  }, [api, id, tick, manualRefresh])
  return copy
}

/* Live cached summaries for a list of shared boards, updated whenever prefetch or an open view hears from a peer. */
export function useRemoteSummaries(ids: string[]): Map<string, RemoteSummaryEntry> {
  const { api } = useApp()
  const key = ids.join(',')
  const [, setVersion] = useState(0)
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1)
    listeners.add(bump)
    return () => {
      listeners.delete(bump)
    }
  }, [])
  const map = new Map<string, RemoteSummaryEntry>()
  if (!key) return map
  for (const id of key.split(',')) {
    map.set(id, { board: readMemoryOrDisk(api, id), offline: isOffline(api, id) })
  }
  return map
}

/*
 * Keeps every shared board's summary warm in the background so the sidebar shows real health dots and counts
 * without making the user click each colleague first.
 */
export function usePrefetchRemote(items: LANOutgoing[]) {
  const { api, now } = useApp()
  const ids = items.map((item) => item.id).join(',')
  const tick = useTick(30_000, !!ids)
  useEffect(() => {
    if (!ids) return
    const controller = new AbortController()
    const list = ids.split(',').slice(0, 16)
    const minAge = 25_000
    const timer = setTimeout(() => {
      let cursor = 0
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
            setOffline(api, id, false, false)
            setMemory(api, board, false)
            writeRemote(board, false)
            notify()
          } catch (err: unknown) {
            if (controller.signal.aborted) return
            if (err instanceof APIError && (err.status === 403 || err.status === 404)) {
              setOffline(api, id, false, false)
              deleteMemory(api, id, false)
              forgetRemote(id, false)
              notify()
            } else {
              setOffline(api, id, true)
            }
          }
        }
      }
      const workers = Math.min(4, list.length)
      for (let i = 0; i < workers; i++) void worker()
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, ids, now, tick])
}
