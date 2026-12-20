/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useState } from 'react'
import { APIError, type API } from './api'
import { allows, useGate } from './access'
import {
  isAndroidApp,
  startAndroidApkUpdate,
  triggerAndroidHaptic,
  useAndroidApkUpdate,
  useAndroidHostInfo,
} from './android'
import { copyText } from './export'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { inLauncher } from './launcher'
import { useApp } from './state'
import type { SystemUpdateState } from './types'

const WEB_AUTO_CHECK_MS = 20 * 60 * 1000
const WEB_FOCUS_RECHECK_MS = 10 * 60 * 1000
const MAX_POLL_FAILURES = 10

type SharedUpdate = {
  update: SystemUpdateState | null
  actionError: string
  handoff: 'idle' | 'pending' | 'sent'
  lastCheck: number
  seq: number
  pollFailures: number
  listeners: Map<() => void, boolean>
  autoTimer?: ReturnType<typeof setInterval>
  pollTimer?: ReturnType<typeof setInterval>
  onVisible?: () => void
  inFlight?: Promise<SystemUpdateState | null>
}

const sharedUpdates = new WeakMap<API, SharedUpdate>()

function getSharedUpdate(api: API): SharedUpdate {
  let entry = sharedUpdates.get(api)
  if (!entry) {
    entry = {
      update: null,
      actionError: '',
      handoff: 'idle',
      lastCheck: 0,
      seq: 0,
      pollFailures: 0,
      listeners: new Map(),
    }
    sharedUpdates.set(api, entry)
  }
  return entry
}

function canSharedAutoCheck(entry: SharedUpdate): boolean {
  for (const allowed of entry.listeners.values()) {
    if (allowed) return true
  }
  return false
}

function emitUpdate(entry: SharedUpdate) {
  for (const listener of entry.listeners.keys()) listener()
}

function stopUpdatePoll(entry: SharedUpdate) {
  if (entry.pollTimer !== undefined) {
    clearInterval(entry.pollTimer)
    entry.pollTimer = undefined
  }
}

function syncUpdatePoll(api: API, entry: SharedUpdate) {
  if (entry.listeners.size > 0 && entry.update?.state === 'checking') {
    if (entry.pollTimer === undefined) {
      entry.pollTimer = setInterval(() => {
        if (!document.hidden) void refreshSharedUpdate(api, entry)
      }, 450)
    }
  } else {
    stopUpdatePoll(entry)
  }
}

async function refreshSharedUpdate(api: API, entry: SharedUpdate): Promise<SystemUpdateState | null> {
  if (entry.handoff === 'pending') return null
  if (entry.inFlight) return entry.inFlight
  const seq = ++entry.seq
  let task: Promise<SystemUpdateState | null> | undefined
  task = (async () => {
    try {
      const next = await api.request<SystemUpdateState>('/system/update')
      // Drop stale GET responses overtaken by a newer POST or GET request.
      if (entry.seq !== seq) return null
      entry.pollFailures = 0
      if (next.state !== 'idle' && entry.lastCheck === 0) {
        entry.lastCheck = Date.now()
      }
      if (next.state !== 'available' || next.version !== entry.update?.version) {
        entry.handoff = 'idle'
      }
      entry.update = next
      syncUpdatePoll(api, entry)
      emitUpdate(entry)
      return next
    } catch (err: unknown) {
      if (entry.seq !== seq) return null
      entry.pollFailures += 1
      const isForbidden = err instanceof APIError && err.status === 403
      if (isForbidden || entry.pollFailures >= MAX_POLL_FAILURES) {
        stopUpdatePoll(entry)
        if (entry.update?.state === 'checking') {
          entry.update = {
            ...entry.update,
            state: 'error',
            during: 'check',
            message: err instanceof Error ? err.message : String(err),
          }
          emitUpdate(entry)
        }
      }
      return null
    } finally {
      if (entry.inFlight === task) {
        entry.inFlight = undefined
      }
    }
  })()
  entry.inFlight = task
  return task
}

async function sendSharedAction(
  api: API,
  entry: SharedUpdate,
  action: 'check' | 'refresh' | 'download' | 'apply',
  force = false,
): Promise<SystemUpdateState | null> {
  const isHandoff = action === 'refresh' || action === 'download' || action === 'apply'
  // Never let a background auto-check preempt an in-flight handoff action.
  if (!isHandoff && !force && entry.handoff === 'pending') return null
  const seq = ++entry.seq
  if (isHandoff || force) entry.actionError = ''
  if (force) entry.handoff = 'idle'
  if (isHandoff) entry.handoff = 'pending'
  if (isHandoff || force) emitUpdate(entry)
  try {
    const body = force ? { action, force: true } : { action }
    const next = await api.request<SystemUpdateState>('/system/update', {
      method: 'POST',
      body: JSON.stringify(body),
    })
    if (entry.seq !== seq) return null
    entry.pollFailures = 0
    entry.actionError = ''
    if (next.state === 'window') {
      entry.handoff = 'sent'
    } else {
      const keepHandoff =
        !isHandoff && !force && next.state === 'available' && next.version === entry.update?.version
      entry.update = next
      if (!keepHandoff) entry.handoff = 'idle'
    }
    syncUpdatePoll(api, entry)
    emitUpdate(entry)
    return next
  } catch (err: unknown) {
    if (entry.seq !== seq) return null
    if (isHandoff || force || entry.handoff === 'pending') {
      entry.handoff = 'idle'
      if (isHandoff || force) {
        entry.actionError = err instanceof Error ? err.message : String(err)
      }
      emitUpdate(entry)
    }
    return null
  }
}

function parseSemver(raw?: string): [number, number, number] | null {
  if (!raw) return null
  const clean = raw.trim().replace(/^v/i, '').split(/[-+]/)[0]
  if (!clean || clean === 'dev') return null
  const parts = clean.split('.').map((n) => Number.parseInt(n, 10))
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0]
}

export function isNewerVersion(remote?: string, current?: string): boolean {
  const r = parseSemver(remote)
  const c = parseSemver(current)
  if (!r || !c) return false
  for (let i = 0; i < 3; i++) {
    if (r[i] !== c[i]) return r[i] > c[i]
  }
  return false
}

function fmtVer(raw?: string): string {
  const v = (raw || '').trim()
  if (!v) return ''
  return v.startsWith('v') ? v : 'v' + v
}

export function useSystemUpdate(enabled = true, canAutoCheck = true) {
  const { api } = useApp()
  const entry = getSharedUpdate(api)
  const [, setTick] = useState(0)

  useEffect(() => {
    if (!enabled) return
    const notify = () => setTick((v) => v + 1)
    const wasAllowed = canSharedAutoCheck(entry)
    const isFirst = entry.listeners.size === 0
    entry.listeners.set(notify, canAutoCheck)
    const runCheck = (force: boolean) => {
      if (!canSharedAutoCheck(entry)) return
      if (entry.handoff === 'pending' || entry.update?.state === 'checking') return
      const now = Date.now()
      if (!force && now - entry.lastCheck < WEB_FOCUS_RECHECK_MS) return
      entry.lastCheck = now
      void sendSharedAction(api, entry, 'check')
    }
    if (isFirst) {
      if (entry.handoff !== 'pending') {
        const refreshTask = refreshSharedUpdate(api, entry)
        const startSeq = entry.seq
        void refreshTask.then((cur) => {
          if (entry.seq !== startSeq) return
          if (
            canSharedAutoCheck(entry) &&
            entry.listeners.size > 0 &&
            (!cur || cur.state === 'idle' || cur.state === 'none' || cur.state === 'error')
          ) {
            runCheck(true)
          }
        })
      } else if (entry.update) {
        notify()
      }
      entry.autoTimer = setInterval(() => {
        if (!document.hidden) runCheck(true)
      }, WEB_AUTO_CHECK_MS)
      entry.onVisible = () => {
        if (document.visibilityState === 'visible') runCheck(false)
      }
      document.addEventListener('visibilitychange', entry.onVisible)
      syncUpdatePoll(api, entry)
    } else {
      if (entry.update) notify()
      // If bootstrap scope upgraded from read -> config, kick off an automatic check unless an initial GET is already in flight.
      if (!wasAllowed && canAutoCheck && !entry.inFlight) {
        const cur = entry.update
        if (!cur || cur.state === 'idle' || cur.state === 'none' || cur.state === 'error') {
          runCheck(true)
        }
      }
    }
    return () => {
      entry.listeners.delete(notify)
      if (entry.listeners.size === 0) {
        if (entry.autoTimer !== undefined) {
          clearInterval(entry.autoTimer)
          entry.autoTimer = undefined
        }
        stopUpdatePoll(entry)
        if (entry.onVisible) {
          document.removeEventListener('visibilitychange', entry.onVisible)
          entry.onVisible = undefined
        }
      }
    }
  }, [api, entry, enabled, canAutoCheck])

  const checkNow = useCallback(() => {
    if (enabled) void sendSharedAction(api, entry, 'check', true)
  }, [api, entry, enabled])

  const applyUpdate = useCallback(() => {
    if (enabled) void sendSharedAction(api, entry, 'apply')
  }, [api, entry, enabled])

  return {
    update: enabled ? entry.update : null,
    actionError: enabled ? entry.actionError : '',
    checkNow,
    downloadUpdate: applyUpdate,
    applyUpdate,
    handoff: enabled ? entry.handoff : 'idle',
  }
}

/* compact is the folded sidebar's version: one icon, there only while a new version waits. */
export function WebUpdatePill({ compact }: { compact?: boolean }) {
  const { guide, guest, scope } = useApp()
  const { t } = useI18n()
  const gate = useGate()
  const android = isAndroidApp()
  const [androidHost] = useAndroidHostInfo()
  const apkUpdate = useAndroidApkUpdate()
  const androidRemote = android && androidHost?.mode === 'remote'
  const enabled = !guest && !inLauncher() && !androidRemote && !!guide?.version && guide.version !== 'dev'
  const { update, actionError, handoff, checkNow, applyUpdate } = useSystemUpdate(enabled, allows(scope, 'config'))
  const [linuxNotice, setLinuxNotice] = useState('')
  if (!enabled) return null

  const currentVer = fmtVer(update?.current || guide?.version)
  const latestVer = fmtVer(update?.version)
  const isAndroidApk =
    android &&
    update?.platform === 'android' &&
    !!update.downloadUrl &&
    update.downloadUrl.toLowerCase().endsWith('.apk')
  const available = update?.state === 'available' && !!latestVer && (!android || isAndroidApk)
  const checking = update?.state === 'checking'
  const upToDate = update?.state === 'none'
  const failed = update?.state === 'error'
  const isLinux = update?.platform === 'linux'
  const isRemoteAndroid = !android && update?.platform === 'android'
  const androidBusy =
    android && (apkUpdate.state === 'downloading' || apkUpdate.state === 'verifying')

  const action = available ? t('updateDownloadNow') : t('updateCheckNow')
  let label = currentVer ? `${currentVer} · ${t('updateCheckNow')}` : t('updateCheckNow')
  if (checking) {
    label = currentVer ? `${currentVer} · ${t('updateChecking')}` : t('updateChecking')
  } else if (available) {
    label = currentVer ? `${currentVer} → ${latestVer}` : t('updateAvailable', { version: latestVer })
  } else if (upToDate) {
    label = currentVer ? `${currentVer} · ${t('updateUpToDate')}` : t('updateUpToDate')
  } else if (failed) {
    label = currentVer ? `${currentVer} · ${t('updateRetry')}` : t('updateRetry')
  }
  if (handoff === 'sent') {
    label = t('updateWindowSent')
  }

  const title = available
    ? isLinux
      ? `${currentVer} → ${latestVer} · sudo lgmon update -y`
      : android
        ? t('sh_webUpdateAndroidTitle', { current: currentVer, latest: latestVer })
        : isRemoteAndroid
          ? t('sh_webUpdateRemoteAndroidNotice')
          : t('sh_webUpdateDesktopTitle', { current: currentVer, latest: latestVer })
    : upToDate && latestVer
      ? `${currentVer} (${t('updateUpToDate')}) · ${t('updateAutoHint')}`
      : t('updateAutoHint')

  const handleClick = () => {
    setLinuxNotice('')
    if (available && isLinux) {
      const cmd = 'sudo lgmon update -y'
      void copyText(cmd)
      setLinuxNotice(t('sh_webUpdateLinuxNotice', { cmd }))
      return
    }
    if (available && isRemoteAndroid) {
      setLinuxNotice(t('sh_webUpdateRemoteAndroidNotice'))
      return
    }
    if (available && android) {
      if (isAndroidApk && update?.downloadUrl) {
        triggerAndroidHaptic('confirm')
        startAndroidApkUpdate(update.downloadUrl, update.sha256 || '', update.version || '')
      }
      window.location.hash = '#/settings/general'
      return
    }
    gate('config', action, available ? applyUpdate : checkNow)
  }

  if (compact) {
    if (!available) return null
    const notice = actionError || linuxNotice
    return (
      <button
        type="button"
        className="lm-btn ghost small icon lm-rail-update"
        disabled={handoff === 'pending' || androidBusy}
        onClick={handleClick}
        title={notice || title}
        aria-label={`${action} ${label}`}
      >
        <Glyph name="download" size={16} />
      </button>
    )
  }

  return (
    <div>
      <button
        type="button"
        className={'lm-web-update' + (available ? ' is-available' : '')}
        disabled={handoff === 'pending' || checking || androidBusy}
        onClick={handleClick}
        title={title}
      >
        {available && <span className="lm-web-update-dot" aria-hidden="true" />}
        <span className="lm-web-update-text">{label}</span>
        {available && handoff !== 'sent' && <span className="lm-web-update-cta">{action}</span>}
        <Glyph name={available ? 'download' : 'refresh'} size={12} />
      </button>
      {(actionError || linuxNotice) && <small role="alert">{actionError || linuxNotice}</small>}
    </div>
  )
}
