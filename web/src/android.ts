/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import { formatOS } from './os'

export type AndroidSavedHost = {
  url: string
  name: string
  lastUsedAt?: number
}

export type AndroidHostInfo = {
  version: string
  versionCode: number
  sdkInt: number
  deviceModel: string
  mode: 'local' | 'remote'
  serverUrl: string
  serverName: string
  backgroundService: boolean
  localMonitorEnabled: boolean
  notificationsGranted: boolean
  savedHosts: AndroidSavedHost[]
}

export type AndroidUpdateEvent = {
  state: 'idle' | 'downloading' | 'verifying' | 'permission_required' | 'ready' | 'installing' | 'error'
  version?: string
  done?: number
  total?: number
  message?: string
}

export interface LgmonAndroidBridge {
  getHostInfo?: () => string
  setTheme?: (theme: string, bgHex: string) => void
  setAppearance?: (theme: string, bgHex: string, accentHex: string, onAccentHex: string) => void
  setHealthSummary?: (down: number, total: number, summary: string) => void
  haptic?: (kind: string) => void
  openExternal?: (url: string) => void
  saveTextFile?: (filename: string, content: string, mime: string) => boolean
  copyText?: (text: string) => boolean
  readClipboard?: () => string
  setBackgroundService?: (enabled: boolean) => boolean
  setLocalMonitorEnabled?: (enabled: boolean) => boolean
  openNotificationSettings?: () => void
  requestNotificationPermission?: () => void
  switchToLocalMode?: () => void
  switchToRemoteHost?: (url: string, name: string) => boolean
  removeSavedHost?: (url: string) => boolean
  startApkUpdate?: (downloadUrl: string, sha256: string, version: string) => boolean
  getUpdateState?: () => string
  restartLocalEngine?: () => boolean
  clearWebCache?: () => void
}

type AndroidWindow = Window & {
  lgmonAndroid?: boolean
  LgmonAndroid?: LgmonAndroidBridge
  __lgmonAndroidBack?: () => boolean
}

function getBridge(): LgmonAndroidBridge | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as AndroidWindow
  return w.lgmonAndroid && w.LgmonAndroid ? w.LgmonAndroid : null
}

export function isAndroidApp(): boolean {
  if (typeof window === 'undefined') return false
  const w = window as unknown as AndroidWindow
  return !!w.lgmonAndroid || document.documentElement.dataset.android === '1'
}

export function getAndroidHostInfo(): AndroidHostInfo | null {
  const bridge = getBridge()
  if (!bridge?.getHostInfo) return null
  try {
    const parsed = JSON.parse(bridge.getHostInfo()) as Partial<AndroidHostInfo>
    if (!parsed || typeof parsed !== 'object') return null
    return {
      version: typeof parsed.version === 'string' ? parsed.version : '',
      versionCode: typeof parsed.versionCode === 'number' ? parsed.versionCode : 0,
      sdkInt: typeof parsed.sdkInt === 'number' ? parsed.sdkInt : 0,
      deviceModel: typeof parsed.deviceModel === 'string' ? parsed.deviceModel : 'Android',
      mode: parsed.mode === 'remote' ? 'remote' : 'local',
      serverUrl: typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '',
      serverName: typeof parsed.serverName === 'string' ? parsed.serverName : '',
      backgroundService: parsed.backgroundService === true,
      localMonitorEnabled: parsed.localMonitorEnabled === true,
      notificationsGranted: parsed.notificationsGranted === true,
      savedHosts: Array.isArray(parsed.savedHosts)
        ? parsed.savedHosts.filter(
            (h): h is AndroidSavedHost => !!h && typeof h.url === 'string' && typeof h.name === 'string',
          )
        : [],
    }
  } catch {
    return null
  }
}

export function useAndroidHostInfo(): [AndroidHostInfo | null, () => void] {
  const [info, setInfo] = useState<AndroidHostInfo | null>(() => getAndroidHostInfo())
  const refresh = () => setInfo(getAndroidHostInfo())
  useEffect(() => {
    if (!isAndroidApp()) return
    const sync = () => setInfo(getAndroidHostInfo())
    window.addEventListener('lgmon-android-host', sync)
    window.addEventListener('focus', sync)
    return () => {
      window.removeEventListener('lgmon-android-host', sync)
      window.removeEventListener('focus', sync)
    }
  }, [])
  return [info, refresh]
}

export function useAndroidApkUpdate(): AndroidUpdateEvent {
  const [state, setState] = useState<AndroidUpdateEvent>(() => {
    const bridge = getBridge()
    if (!bridge?.getUpdateState) return { state: 'idle' }
    try {
      const parsed = JSON.parse(bridge.getUpdateState()) as AndroidUpdateEvent
      return parsed?.state ? parsed : { state: 'idle' }
    } catch {
      return { state: 'idle' }
    }
  })

  useEffect(() => {
    if (!isAndroidApp()) return
    const sync = () => {
      const bridge = getBridge()
      if (!bridge?.getUpdateState) return
      try {
        const parsed = JSON.parse(bridge.getUpdateState()) as AndroidUpdateEvent
        if (parsed?.state) setState(parsed)
      } catch {
        /* Ignore. */
      }
    }
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<AndroidUpdateEvent>).detail
      if (detail?.state) setState(detail)
    }
    window.addEventListener('lgmon-android-update', onEvent)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('lgmon-android-update', onEvent)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  return state
}

export function syncAndroidTheme(
  theme: 'light' | 'dark',
  bgColor?: string,
  accentColor?: string,
  onAccentColor?: string,
) {
  const bridge = getBridge()
  if (!bridge?.setTheme && !bridge?.setAppearance) return
  try {
    const style = typeof document !== 'undefined' ? document.documentElement.style : null
    const liveBg = bgColor || (style ? style.getPropertyValue('--bg').trim() : '')
    const fallbackBg = theme === 'dark' ? '#262624' : '#faf9f5'
    const resolvedBg = /^#[0-9a-f]{6}$/i.test(liveBg) ? liveBg : fallbackBg
    if (bridge.setAppearance) {
      const liveAccent = accentColor || (style ? style.getPropertyValue('--accent').trim() : '')
      const fallbackAccent = theme === 'dark' ? '#d97757' : '#b85332'
      const resolvedAccent = /^#[0-9a-f]{6}$/i.test(liveAccent) ? liveAccent : fallbackAccent
      const liveOnAccent = onAccentColor || (style ? style.getPropertyValue('--on-accent').trim() : '')
      const fallbackOnAccent = theme === 'dark' ? '#14161f' : '#ffffff'
      const resolvedOnAccent = /^#[0-9a-f]{6}$/i.test(liveOnAccent) ? liveOnAccent : fallbackOnAccent
      bridge.setAppearance(theme, resolvedBg, resolvedAccent, resolvedOnAccent)
    } else if (bridge.setTheme) {
      bridge.setTheme(theme, resolvedBg)
    }
  } catch {
    /* Ignore transient bridge detach. */
  }
}

export function syncAndroidHealth(down: number, total: number, summary: string) {
  const bridge = getBridge()
  if (!bridge?.setHealthSummary) return
  try {
    bridge.setHealthSummary(down, total, summary)
  } catch {
    /* Ignore transient bridge detach. */
  }
}

export function triggerAndroidHaptic(kind: 'tap' | 'confirm' | 'warn' = 'tap') {
  const bridge = getBridge()
  if (!bridge?.haptic) return
  try {
    bridge.haptic(kind)
  } catch {
    /* Ignore. */
  }
}

export function openAndroidExternal(url: string): boolean {
  const bridge = getBridge()
  if (!bridge?.openExternal) return false
  try {
    bridge.openExternal(url)
    return true
  } catch {
    return false
  }
}

export function saveAndroidTextFile(filename: string, content: string, mime: string): boolean {
  const bridge = getBridge()
  if (!bridge?.saveTextFile) return false
  try {
    return bridge.saveTextFile(filename, content, mime) === true
  } catch {
    return false
  }
}

export function copyAndroidClipboard(text: string): boolean {
  const bridge = getBridge()
  if (!bridge?.copyText) return false
  try {
    return bridge.copyText(text) === true
  } catch {
    return false
  }
}

export function readAndroidClipboard(): string {
  const bridge = getBridge()
  if (!bridge?.readClipboard) return ''
  try {
    return (bridge.readClipboard() || '').trim()
  } catch {
    return ''
  }
}

export function setAndroidLocalMonitorEnabled(enabled: boolean): boolean {
  const bridge = getBridge()
  if (!bridge?.setLocalMonitorEnabled) return false
  try {
    return bridge.setLocalMonitorEnabled(enabled) === true
  } catch {
    return false
  }
}

/**
 * Phones rarely host monitored services locally: by default Android runs in Companion Mode
 * (viewing synced PCs/servers without showing an empty local phone board) unless the user
 * connects directly to a remote host, creates a local board, or enables local monitoring.
 */
export function isAndroidCompanionMode(hostInfo: AndroidHostInfo | null, ownBoardCount: number): boolean {
  if (!isAndroidApp()) return false
  if (hostInfo?.mode === 'remote') return false
  if (hostInfo?.localMonitorEnabled) return false
  return ownBoardCount === 0
}

/**
 * Filters out empty Android companion devices from board sidebars on BOTH phone and desktop
 * while keeping them visible in Settings -> Account & Sync for device management.
 */
export function isEmptyAndroidCompanionDevice(dev: {
  os?: string
  boards?: unknown[]
  totalCount?: number
}): boolean {
  return (
    formatOS(dev.os)?.family === 'android' &&
    (!dev.boards || dev.boards.length === 0) &&
    (dev.totalCount || 0) === 0
  )
}

/**
 * Adapts desktop "电脑" wording to neutral "设备" wording inside the Android app without
 * altering existing desktop strings or breaking desktop assertions.
 */
export function androidDeviceCopy(text: string): string {
  if (!isAndroidApp()) return text
  /* i18n-exempt-start: adapts Chinese desktop noun wording to neutral device wording on Android */
  return text
    .replace(/这台电脑/g, '这台设备')
    .replace(/每台电脑/g, '每台设备')
    .replace(/那台电脑/g, '那台设备')
    .replace(/电脑或 lgmon/g, '设备或 lgmon')
    .replace(/能用的电脑数/g, '能用的设备数')
    .replace(/电脑端/g, '电脑/服务器端')
  /* i18n-exempt-end */
}

export function setAndroidBackgroundService(enabled: boolean): boolean {
  const bridge = getBridge()
  if (!bridge?.setBackgroundService) return false
  try {
    return bridge.setBackgroundService(enabled) === true
  } catch {
    return false
  }
}

export function openAndroidNotificationSettings() {
  try {
    getBridge()?.openNotificationSettings?.()
  } catch {
    /* Ignore. */
  }
}

export function requestAndroidNotificationPermission() {
  try {
    getBridge()?.requestNotificationPermission?.()
  } catch {
    /* Ignore. */
  }
}

export function switchAndroidToLocalMode() {
  try {
    getBridge()?.switchToLocalMode?.()
  } catch {
    /* Ignore. */
  }
}

export function switchAndroidToRemoteHost(url: string, name: string): boolean {
  const bridge = getBridge()
  if (!bridge?.switchToRemoteHost) return false
  try {
    return bridge.switchToRemoteHost(url, name) === true
  } catch {
    return false
  }
}

export function removeAndroidSavedHost(url: string): boolean {
  const bridge = getBridge()
  if (!bridge?.removeSavedHost) return false
  try {
    return bridge.removeSavedHost(url) === true
  } catch {
    return false
  }
}

export function startAndroidApkUpdate(downloadUrl: string, sha256: string, version: string): boolean {
  const bridge = getBridge()
  if (!bridge?.startApkUpdate) return false
  try {
    return bridge.startApkUpdate(downloadUrl, sha256, version) === true
  } catch {
    return false
  }
}

export function restartAndroidEngine(): boolean {
  const bridge = getBridge()
  if (!bridge?.restartLocalEngine) return false
  try {
    return bridge.restartLocalEngine() === true
  } catch {
    return false
  }
}

export function clearAndroidWebCache() {
  try {
    getBridge()?.clearWebCache?.()
  } catch {
    /* Ignore. */
  }
}

export type AndroidBackContext = {
  drawerOpen: boolean
  closeDrawer: () => void
  paletteOpen: boolean
  closePalette: () => void
  shortcutsOpen: boolean
  closeShortcuts: () => void
  assistantOpen: boolean
  closeAssistant: () => void
  hash: string
  defaultBoardHash: string
}

/**
 * Registers `window.__lgmonAndroidBack` so Android's system back button / predictive back
 * gesture closes active popovers, dialogs, drawers, or Bohemia first, then navigates SPA history,
 * and returns `false` only on the top-level home screen so Android can show double-back-to-exit.
 */
export function registerAndroidBackHandler(getContext: () => AndroidBackContext): () => void {
  if (typeof window === 'undefined') return () => {}
  const w = window as unknown as AndroidWindow
  const handler = (): boolean => {
    const ctx = getContext()
    // 1. Close higher-layer popovers, menus, fullscreen overlays, or modal dialogs (z > 75) via Escape.
    const highTransient = document.querySelector(
      '.lm-select-pop, .lm-admin, .palette-backdrop, .lm-menu-list, .lm-lang-popover, .lm-me-menu, .lm-dialog, dialog[open], [role="dialog"][aria-modal="true"], .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim',
    )
    if (highTransient) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    }
    if (ctx.paletteOpen) {
      ctx.closePalette()
      return true
    }
    if (ctx.shortcutsOpen) {
      ctx.closeShortcuts()
      return true
    }
    const mobileBohemiaSheet =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 820px)').matches &&
      !!document.querySelector('.ai-dock, .ai-panel')
    // 2. On phones (<= 820px), full-screen Bohemia (z: 75) sits above popovers (72), drawer (70), and StyleStudio (65).
    if (mobileBohemiaSheet) {
      if (document.querySelector('.ai-pop-menu, .ai-history, .ai-slash-pop, .ai-tel-pop')) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        return true
      }
      if (ctx.assistantOpen) {
        ctx.closeAssistant()
        return true
      }
    }
    // 3. Popovers (72) -> drawer (70) -> StyleStudio (65) -> Bohemia dock/page popovers -> Bohemia dock.
    if (document.querySelector('.lm-bdisp-pop, .lm-mb-menu, .lm-nc-panel')) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    }
    if (ctx.drawerOpen) {
      ctx.closeDrawer()
      return true
    }
    if (document.querySelector('.el-studio')) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    }
    if (document.querySelector('.ai-pop-menu, .ai-history, .ai-slash-pop, .ai-tel-pop, .ai-workspace[data-side="open"]')) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    }
    if (document.querySelector('.lm-ai-aura-host[data-takeover="1"]')) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      return true
    }
    if (ctx.assistantOpen) {
      ctx.closeAssistant()
      return true
    }
    const clean = (ctx.hash || '#/').split('?')[0] || '#/'
    const isRoot =
      clean === '#' ||
      clean === '#/' ||
      (ctx.defaultBoardHash !== '' && clean === ctx.defaultBoardHash)
    if (!isRoot) {
      if (window.history.length > 1) {
        window.history.back()
      } else {
        window.location.hash = ctx.defaultBoardHash || '#/'
      }
      return true
    }
    return false
  }
  w.__lgmonAndroidBack = handler
  return () => {
    if (w.__lgmonAndroidBack === handler) {
      delete w.__lgmonAndroidBack
    }
  }
}
