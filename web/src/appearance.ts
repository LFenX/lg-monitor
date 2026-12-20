/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect } from 'react'
import { APIError, type API } from './api'
import {
  ACCENTS,
  APPEARANCE_KEY,
  SAVED_SCHEMES_KEY,
  applyRemoteAppearancePayload,
  clearAppearanceStorageFallback,
  isAppearanceDirty,
  readAppearance,
  readAppearanceDirtyAt,
  readSavedSchemes,
  reapplyStoredAppearance,
  registerAppearanceSyncHook,
  saveAppearance,
  setAppearanceDirty,
  unregisterAppearanceSyncHook,
} from './uidiy-theme'
import type { AccentPresetId, Appearance, DensityId, SavedUiScheme } from './uidiy-theme'

export type Density = DensityId
export type Accent = AccentPresetId

export const DENSITY_OPTIONS: { id: Density }[] = [
  { id: 'compact' },
  { id: 'comfortable' },
  { id: 'spacious' },
]

export const ACCENT_PRESETS: { id: Accent; swatch: string }[] = ACCENTS.map((item) => ({
  id: item.id,
  swatch: item.from,
}))

export function readDensity(): Density {
  return readAppearance().density
}

export function applyDensity(next: Density) {
  saveAppearance({ ...readAppearance(), density: next })
}

export function readAccent(): Accent {
  const cur = readAppearance().accent
  return cur === 'custom' ? 'terracotta' : cur
}

export function applyAccent(next: Accent) {
  saveAppearance({ ...readAppearance(), accent: next })
}

export function initAppearance(darkOverride?: boolean) {
  reapplyStoredAppearance(darkOverride)
}

let lastRemoteUpdatedAt = 0
let activeAppearanceSyncCount = 0
let deferredAppearanceStorageSync = false
let appearanceStorageEpoch = 0
let appearanceEditEpoch = 0

const APPEARANCE_SYNC_LEASE_KEY = 'lgmon.appearance.sync.v1'
const APPEARANCE_SYNC_LEASE_TTL_MS = 15_000
const APPEARANCE_SYNC_TAB_ID = Math.random().toString(36).slice(2) + '-' + Date.now().toString(36)

function acquireAppearanceSyncLease() {
  if (typeof window === 'undefined') return
  try {
    localStorage.setItem(
      APPEARANCE_SYNC_LEASE_KEY,
      JSON.stringify({ t: APPEARANCE_SYNC_TAB_ID, u: Date.now() + APPEARANCE_SYNC_LEASE_TTL_MS }),
    )
  } catch {
    // Ignore storage restrictions.
  }
}

function releaseAppearanceSyncLease() {
  if (typeof window === 'undefined') return
  try {
    const raw = localStorage.getItem(APPEARANCE_SYNC_LEASE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as { t?: unknown }
    if (parsed?.t === APPEARANCE_SYNC_TAB_ID) {
      localStorage.removeItem(APPEARANCE_SYNC_LEASE_KEY)
    }
  } catch {
    // Ignore storage restrictions.
  }
}

function hasActiveAppearanceSyncLease(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = localStorage.getItem(APPEARANCE_SYNC_LEASE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as { u?: unknown }
    return typeof parsed?.u === 'number' && parsed.u > Date.now()
  } catch {
    return false
  }
}

function hasSiblingAppearanceSyncLease(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = localStorage.getItem(APPEARANCE_SYNC_LEASE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as { t?: unknown; u?: unknown }
    return parsed?.t !== APPEARANCE_SYNC_TAB_ID && typeof parsed?.u === 'number' && parsed.u > Date.now()
  } catch {
    return false
  }
}

/* Broadcast a remote appearance update received via SSE so all mounted windows adopt it cleanly. */
export function notifyServerAppearance(payload: unknown) {
  if (!payload || typeof payload !== 'object') return
  // Ignore stale server echoes while a local edit is debouncing, in-flight, or actively retrying (here or in a sibling tab).
  if (activeAppearanceSyncCount > 0 || hasActiveAppearanceSyncLease()) return
  const rec = payload as { appearance?: unknown; schemes?: unknown; updatedAt?: unknown }
  const dirtyAt = readAppearanceDirtyAt()
  if (dirtyAt > 0 && (typeof rec.updatedAt !== 'number' || rec.updatedAt <= 0 || rec.updatedAt <= dirtyAt)) return
  if (typeof rec.updatedAt === 'number' && rec.updatedAt > 0) {
    if (rec.updatedAt <= lastRemoteUpdatedAt) return
    lastRemoteUpdatedAt = rec.updatedAt
  }
  if (dirtyAt > 0) {
    setAppearanceDirty(false)
  }
  applyRemoteAppearancePayload(rec)
}

/* Synchronizes UIDIY appearance & local schemes with the local Go host and across tabs. */
export function useAppearanceSync(api: API, guest: boolean) {
  useEffect(() => {
    if (guest) {
      registerAppearanceSyncHook(null)
      if (!hasSiblingAppearanceSyncLease()) {
        setAppearanceDirty(false)
      }
      return
    }
    type Payload = { appearance: Appearance; schemes: SavedUiScheme[] }
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: Payload | null = null
    let inFlight = false
    let disposed = false
    let readOnlySession = false
    let retryCount = 0
    let localActive = false
    const MAX_RETRIES = 5
    const controller = new AbortController()
    const putController = new AbortController()

    const setLocalActive = (nextActive: boolean) => {
      if (localActive === nextActive) return
      localActive = nextActive
      activeAppearanceSyncCount = Math.max(0, activeAppearanceSyncCount + (nextActive ? 1 : -1))
      if (activeAppearanceSyncCount > 0) {
        acquireAppearanceSyncLease()
      } else {
        releaseAppearanceSyncLease()
        if (deferredAppearanceStorageSync) {
          deferredAppearanceStorageSync = false
          clearAppearanceStorageFallback()
          reapplyStoredAppearance()
        }
      }
    }
    const syncLocalActive = () => {
      setLocalActive(!disposed && !readOnlySession && (inFlight || timer !== undefined))
    }

    const drain = async () => {
      if (inFlight || disposed || readOnlySession) return
      inFlight = true
      syncLocalActive()
      try {
        while (pending && !disposed && !readOnlySession) {
          if (hasSiblingAppearanceSyncLease() || deferredAppearanceStorageSync) {
            pending = null
            deferredAppearanceStorageSync = true
            break
          }
          const next = pending
          pending = null
          if (timer) {
            clearTimeout(timer)
            timer = undefined
          }
          const putStorageEpoch = appearanceStorageEpoch
          const putEditEpoch = appearanceEditEpoch
          setAppearanceDirty(true)
          acquireAppearanceSyncLease()
          try {
            const res = await api.request<{ updatedAt?: number }>('/ui/appearance', {
              method: 'PUT',
              body: JSON.stringify(next),
              signal: putController.signal,
            })
            if (disposed || putController.signal.aborted) break
            retryCount = 0
            if (typeof res?.updatedAt === 'number' && res.updatedAt > lastRemoteUpdatedAt) {
              lastRemoteUpdatedAt = res.updatedAt
            }
            if (
              !pending &&
              !hasSiblingAppearanceSyncLease() &&
              !deferredAppearanceStorageSync &&
              appearanceStorageEpoch === putStorageEpoch &&
              appearanceEditEpoch === putEditEpoch
            ) {
              setAppearanceDirty(false)
            }
          } catch (err) {
            if (disposed || putController.signal.aborted) break
            if (err instanceof APIError && err.status === 403) {
              // Read-only remote token: disable remote sync cleanly so dirty flag never locks up.
              readOnlySession = true
              pending = null
              if (timer) {
                clearTimeout(timer)
                timer = undefined
              }
              if (
                !hasSiblingAppearanceSyncLease() &&
                !deferredAppearanceStorageSync &&
                appearanceStorageEpoch === putStorageEpoch
              ) {
                setAppearanceDirty(false)
              }
              unregisterAppearanceSyncHook(schedule)
              break
            }
            if (err instanceof APIError && err.status === 401) {
              // Expired session token (e.g. host restart): keep dirty flag so the remounted session pushes the edit.
              pending = null
              if (timer) {
                clearTimeout(timer)
                timer = undefined
              }
              break
            }
            if (err instanceof APIError && (err.status === 400 || err.status === 413)) {
              // Non-retryable client validation error: clear dirty if idle, or drain any newer queued edit.
              if (
                !pending &&
                !hasSiblingAppearanceSyncLease() &&
                !deferredAppearanceStorageSync &&
                appearanceStorageEpoch === putStorageEpoch &&
                appearanceEditEpoch === putEditEpoch
              ) {
                setAppearanceDirty(false)
              }
              continue
            }
            // Transient error: if a sibling tab wrote newer data or took over the lease, yield and reconcile cleanly.
            if (
              hasSiblingAppearanceSyncLease() ||
              deferredAppearanceStorageSync ||
              (!pending && appearanceStorageEpoch !== putStorageEpoch)
            ) {
              pending = null
              deferredAppearanceStorageSync = true
              break
            }
            // Otherwise wait in bounded backoff and re-read fresh storage inside the callback
            // so a newer sibling-tab commit is never clobbered by a stale snapshot.
            if (!disposed && retryCount < MAX_RETRIES) {
              pending = null
              const delay = Math.min(8000, 500 * 2 ** retryCount)
              retryCount += 1
              if (timer) clearTimeout(timer)
              timer = setTimeout(() => {
                timer = undefined
                const superseded = hasSiblingAppearanceSyncLease() || deferredAppearanceStorageSync
                syncLocalActive()
                if (disposed || readOnlySession || pending) return
                if (superseded || !isAppearanceDirty()) {
                  clearAppearanceStorageFallback()
                  reapplyStoredAppearance()
                  return
                }
                pending = { appearance: readAppearance(), schemes: readSavedSchemes() }
                void drain()
              }, delay)
              syncLocalActive()
            } else {
              // Retries exhausted: release active sync so strictly newer remote updates can reconcile cleanly.
              pending = null
            }
            break
          }
        }
      } finally {
        inFlight = false
        syncLocalActive()
      }
    }

    const schedule = (payload: Payload) => {
      if (readOnlySession || disposed) return
      // Abort any still-pending initial GET so a stale boot response cannot clobber this newer local edit.
      controller.abort()
      appearanceEditEpoch += 1
      deferredAppearanceStorageSync = false
      retryCount = 0
      pending = payload
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        if (hasSiblingAppearanceSyncLease() || deferredAppearanceStorageSync) {
          pending = null
          if (!inFlight) {
            deferredAppearanceStorageSync = false
            syncLocalActive()
            clearAppearanceStorageFallback()
            reapplyStoredAppearance()
          } else {
            deferredAppearanceStorageSync = true
            syncLocalActive()
          }
          return
        }
        syncLocalActive()
        void drain()
      }, 80)
      syncLocalActive()
      acquireAppearanceSyncLease()
    }

    const flushKeepalive = () => {
      const siblingOwnsLease = hasSiblingAppearanceSyncLease()
      const supersededBySibling = siblingOwnsLease || deferredAppearanceStorageSync
      const flushStorageEpoch = appearanceStorageEpoch
      const flushEditEpoch = appearanceEditEpoch
      releaseAppearanceSyncLease()
      if (readOnlySession || disposed) return
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      const hadInFlight = inFlight
      syncLocalActive()
      if (siblingOwnsLease) {
        pending = null
        return
      }
      if (supersededBySibling) {
        pending = null
        clearAppearanceStorageFallback()
        if (!isAppearanceDirty()) return
      }
      const next =
        pending ??
        (hadInFlight || isAppearanceDirty()
          ? { appearance: readAppearance(), schemes: readSavedSchemes() }
          : null)
      if (!next) return
      pending = null
      try {
        const body = JSON.stringify(next)
        // Chromium caps keepalive request bodies at 64 KiB; fall back to normal fetch if larger.
        const byteLen = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(body).length : body.length * 2
        void api
          .fetcher('/api/v1/ui/appearance', {
            method: 'PUT',
            keepalive: byteLen <= 60_000,
            credentials: 'omit',
            headers: {
              Authorization: 'Bearer ' + api.token,
              'Content-Type': 'application/json',
            },
            body,
          })
          .then((res) => {
            if (disposed) return
            if (res && res.status === 403) {
              readOnlySession = true
              if (
                !hasSiblingAppearanceSyncLease() &&
                !deferredAppearanceStorageSync &&
                appearanceStorageEpoch === flushStorageEpoch
              ) {
                setAppearanceDirty(false)
              }
              unregisterAppearanceSyncHook(schedule)
              syncLocalActive()
              return
            }
            if (
              res &&
              res.ok &&
              !pending &&
              !inFlight &&
              timer === undefined &&
              !hasSiblingAppearanceSyncLease() &&
              !deferredAppearanceStorageSync &&
              appearanceStorageEpoch === flushStorageEpoch &&
              appearanceEditEpoch === flushEditEpoch
            ) {
              setAppearanceDirty(false)
            }
          })
          .catch(() => {
            // Best-effort unload flush; dirty flag remains set for next boot reconciliation.
          })
      } catch {
        // Best-effort unload flush; dirty flag remains set for next boot reconciliation.
      }
    }

    const onVisibility = () => {
      if (readOnlySession || disposed) return
      if (document.visibilityState === 'hidden') {
        const hadTimer = timer !== undefined
        const superseded = hasSiblingAppearanceSyncLease() || deferredAppearanceStorageSync
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        if (superseded) {
          pending = null
          if (!inFlight) {
            deferredAppearanceStorageSync = false
            syncLocalActive()
            clearAppearanceStorageFallback()
            reapplyStoredAppearance()
          } else {
            deferredAppearanceStorageSync = true
            syncLocalActive()
          }
          return
        }
        syncLocalActive()
        if (pending || (!inFlight && isAppearanceDirty())) {
          if (!pending) pending = { appearance: readAppearance(), schemes: readSavedSchemes() }
          void drain()
        } else if (hadTimer && !inFlight) {
          clearAppearanceStorageFallback()
          reapplyStoredAppearance()
        }
      }
    }

    registerAppearanceSyncHook(schedule)
    window.addEventListener('pagehide', flushKeepalive)
    document.addEventListener('visibilitychange', onVisibility)

    // Boot reconciliation: defer to an active sibling tab lease; otherwise push unsynced local edits before pulling server state.
    if (hasActiveAppearanceSyncLease()) {
      // Another tab on this origin is actively syncing localStorage; stay synced via storage/SSE without stealing the lease.
    } else if (isAppearanceDirty()) {
      schedule({ appearance: readAppearance(), schemes: readSavedSchemes() })
    } else {
      const startStorageEpoch = appearanceStorageEpoch
      api
        .request<{ appearance?: unknown; schemes?: unknown; updatedAt?: number }>('/ui/appearance', {
          signal: controller.signal,
        })
        .then((res) => {
          if (
            disposed ||
            controller.signal.aborted ||
            !res ||
            appearanceStorageEpoch !== startStorageEpoch ||
            isAppearanceDirty() ||
            hasActiveAppearanceSyncLease()
          ) {
            return
          }
          if (typeof res.updatedAt === 'number' && res.updatedAt > 0) {
            if (res.updatedAt <= lastRemoteUpdatedAt) return
            lastRemoteUpdatedAt = res.updatedAt
          }
          if (res.appearance || Array.isArray(res.schemes)) {
            applyRemoteAppearancePayload(res)
          }
        })
        .catch(() => {})
    }

    return () => {
      disposed = true
      controller.abort()
      putController.abort()
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      setLocalActive(false)
      releaseAppearanceSyncLease()
      window.removeEventListener('pagehide', flushKeepalive)
      document.removeEventListener('visibilitychange', onVisibility)
      unregisterAppearanceSyncHook(schedule)
    }
  }, [api, guest])

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== APPEARANCE_KEY && event.key !== SAVED_SCHEMES_KEY) return
      appearanceStorageEpoch += 1
      appearanceEditEpoch += 1
      if (activeAppearanceSyncCount > 0) {
        deferredAppearanceStorageSync = true
        return
      }
      deferredAppearanceStorageSync = false
      clearAppearanceStorageFallback()
      reapplyStoredAppearance()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
}
