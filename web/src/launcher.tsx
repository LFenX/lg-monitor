/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import { useGate } from './access'
import { isAndroidApp, startAndroidApkUpdate, syncAndroidTheme, useAndroidApkUpdate } from './android'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { Row } from './settings-rows'
import { useSystemUpdate } from './WebUpdate'

/*
 * Whether this page runs inside lgmon's own window. Kept apart from the update code so a browser, and the
 * settings page, never load it.
 */
export type Host = {
  chrome?: { webview?: { postMessage: (message: string) => void } }
  lgmonLauncher?: boolean
  lgmonDesktop?: boolean
  lgmonCustomChrome?: boolean
}

export type TopResizeEdge = 'top' | 'top-left' | 'top-right'

export const inLauncher = () => {
  const host = window as unknown as Host
  return !!host.lgmonLauncher && !!host.chrome?.webview
}

export const hasCustomChrome = () => {
  const host = window as unknown as Host
  return !!host.lgmonLauncher && !!host.lgmonCustomChrome && !!host.chrome?.webview
}

function postHost(payload: Record<string, unknown>) {
  const host = window as unknown as Host
  if (!host.lgmonLauncher || !host.chrome?.webview) return
  try {
    host.chrome.webview.postMessage(JSON.stringify(payload))
  } catch {
    /* Ignore transient host detach during window close. */
  }
}

export function syncHostTheme(theme: 'light' | 'dark') {
  postHost({ type: 'theme', theme })
  syncAndroidTheme(theme)
}

export function syncHostTitle(pageTitle: string) {
  const clean = pageTitle.trim()
  postHost({ type: 'title', title: clean && clean !== 'lgmon' ? `${clean} — lgmon` : 'lgmon' })
}

export function setHostWindowMode(mode: 'desktop' | 'compact') {
  postHost({ type: 'window-mode', mode })
}

export function openCurrentInBrowser(hash?: string) {
  const targetHash = hash ?? (window.location.hash || '#/')
  const url = new URL(targetHash, window.location.origin + window.location.pathname).href
  postHost({ type: 'open-browser', url })
}

export function startHostDrag() {
  postHost({ type: 'window-drag' })
}

export function startHostResizeTop(edge: TopResizeEdge = 'top') {
  postHost({ type: 'window-resize-top', edge })
}

export function minimizeHostWindow() {
  postHost({ type: 'window-minimize' })
}

export function toggleHostMaximize() {
  postHost({ type: 'window-toggle-max' })
}

export function closeHostWindow() {
  postHost({ type: 'window-close' })
}

export function requestHostWindowState() {
  postHost({ type: 'window-state-query' })
}

export function useHostMaximized(enabled: boolean): boolean {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (!enabled) {
      setMaximized(false)
      return
    }
    const onHost = (event: Event) => {
      const detail = (event as CustomEvent<{ type?: string; maximized?: unknown }>).detail
      if (detail?.type === 'window-state' && typeof detail.maximized === 'boolean') {
        setMaximized(detail.maximized)
      }
    }
    window.addEventListener('lgmon-host', onHost)
    requestHostWindowState()
    return () => window.removeEventListener('lgmon-host', onHost)
  }, [enabled])
  return maximized
}

export function UpdateRow({ version }: { version: string }) {
  const { lang, t } = useI18n()
  const gate = useGate()
  const android = isAndroidApp()
  const apkState = useAndroidApkUpdate()
  const dev = !version || version === 'dev'
  const { update, actionError, handoff, checkNow, applyUpdate } = useSystemUpdate(!dev)
  const display = version.startsWith('v') ? version : 'v' + version
  const latest = update?.version ? (update.version.startsWith('v') ? update.version : 'v' + update.version) : ''
  const available = update?.state === 'available' && !!latest
  const checking = update?.state === 'checking'
  const apkBusy = android && (apkState.state === 'downloading' || apkState.state === 'verifying')
  const action = available ? t('updateDownloadNow') : t('updateCheckNow')
  let hint = dev ? t('updateDevHint') : 'lgmon ' + display
  if (checking) hint += ' · ' + t('updateChecking')
  else if (available) hint += ' → ' + latest
  else if (update?.state === 'none') hint += ' · ' + t('updateUpToDate')
  if (android && apkState.state === 'error' && apkState.message) hint = apkState.message
  else if (handoff === 'sent') hint = t('updateWindowSent')
  const handleAction = () => {
    if (available && android && update?.downloadUrl) {
      startAndroidApkUpdate(update.downloadUrl, update.sha256 || '', update.version || '')
      return
    }
    if (available) {
      void applyUpdate()
    } else {
      void checkNow()
    }
  }
  return (
    <Row title={lang === 'en' ? 'Version' : '版本'} hint={actionError || hint}>
      {!dev && (
        <button
          type="button"
          className="set-btn"
          disabled={handoff === 'pending' || checking || apkBusy}
          onClick={() => gate('config', action, handleAction)}
        >
          <Glyph name={available ? 'download' : 'refresh'} size={14} />
          {action}
        </button>
      )}
    </Row>
  )
}
