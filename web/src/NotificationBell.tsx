/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { allows } from './access'
import { isAndroidApp } from './android'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { ago } from './kit'
import { localizeNotificationError, localizeReason } from './monitor-text'
import { useApp } from './state'
import { useToast } from './toast'
import type { Alert, NotificationLogEntry } from './types'
import { getVisualViewportRect, isIMEEvent, lockBodyScroll } from './viewport'
import './notifications-ui.css'

const PREF_KEY = 'lgmon-browser-alert-prefs'
const ALERT_TOAST_COOLDOWN_MS = 30_000
const CHIME_COOLDOWN_MS = 60_000

type BrowserAlertPrefs = {
  inAppBanner: boolean
  sound: boolean
  desktop: boolean
}

const defaultPrefs: BrowserAlertPrefs = {
  inAppBanner: false,
  sound: false,
  desktop: false,
}

function readPrefs(): BrowserAlertPrefs {
  try {
    const raw = localStorage.getItem(PREF_KEY)
    if (!raw) return defaultPrefs
    const parsed = JSON.parse(raw) as Partial<BrowserAlertPrefs>
    return {
      inAppBanner: parsed.inAppBanner === true,
      sound: parsed.sound === true,
      desktop: parsed.desktop === true,
    }
  } catch {
    return defaultPrefs
  }
}

function writePrefs(next: BrowserAlertPrefs) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(next))
  } catch {
    /* Private windows may block localStorage. */
  }
  window.dispatchEvent(new CustomEvent('lgmon-alert-prefs'))
}

function playGentleChime() {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime
    const notes = [523.25, 659.25] // C5 -> E5 soft major third
    notes.forEach((freq, index) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + index * 0.14)
      gain.gain.setValueAtTime(0.0001, now + index * 0.14)
      gain.gain.exponentialRampToValueAtTime(0.06, now + index * 0.14 + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.14 + 0.35)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + index * 0.14)
      osc.stop(now + index * 0.14 + 0.38)
    })
    setTimeout(() => void ctx.close().catch(() => undefined), 900)
  } catch {
    /* Ignore autoplay restrictions or missing Web Audio. */
  }
}

export function minutesUntilTomorrowNine(nowMs: number): string {
  const target = new Date(nowMs)
  target.setHours(9, 0, 0, 0)
  if (target.getTime() <= nowMs + 15 * 60_000) {
    target.setDate(target.getDate() + 1)
  }
  const mins = Math.max(15, Math.ceil((target.getTime() - nowMs) / 60_000))
  return mins + 'm'
}

function formatClock(ts: number | null) {
  if (!ts) return ''
  const d = new Date(ts)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

/* Single global watcher so opt-in browser banner/chime/Notification never double-fires across nav instances. */
export function AlertWatcher() {
  const { data, now } = useApp()
  const { lang, t } = useI18n()
  const toast = useToast()
  const [prefs, setPrefs] = useState<BrowserAlertPrefs>(readPrefs)
  const seen = useRef<Set<string> | null>(null)
  const lastBannerAt = useRef(0)
  const lastChimeAt = useRef(0)
  const lastDesktopAt = useRef(0)

  useEffect(() => {
    const sync = () => setPrefs(readPrefs())
    window.addEventListener('lgmon-alert-prefs', sync)
    return () => window.removeEventListener('lgmon-alert-prefs', sync)
  }, [])

  useEffect(() => {
    const alerts = data?.alerts
    if (!alerts) return
    const firing = alerts.filter((a) => a.state === 'firing')
    if (seen.current === null) {
      seen.current = new Set(firing.map((a) => a.id))
      return
    }
    const fresh = firing.filter((a) => !seen.current!.has(a.id))
    seen.current = new Set(firing.map((a) => a.id))
    if (!fresh.length || data.pause?.paused) return

    const ts = now()
    if (prefs.inAppBanner && ts - lastBannerAt.current >= ALERT_TOAST_COOLDOWN_MS) {
      lastBannerAt.current = ts
      const first = fresh[0]
      const firstSummary = localizeReason(first.summary, lang, t)
      toast.warn(
        fresh.length === 1
          ? firstSummary || t('st_nbNewAlertFallback')
          : t('st_nbNewAlertsMany', { count: fresh.length }),
        fresh.length === 1 ? first.targetId || first.ruleId : firstSummary || first.ruleId,
        {
          label: t('st_nbViewAction'),
          onClick: () => {
            window.location.hash =
              fresh.length === 1
                ? '#/alerts/' + encodeURIComponent(first.id) + '/diagnostics'
                : '#/alerts'
          },
        },
      )
    }
    if (prefs.sound && ts - lastChimeAt.current >= CHIME_COOLDOWN_MS) {
      lastChimeAt.current = ts
      playGentleChime()
    }
    if (
      prefs.desktop &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      ts - lastDesktopAt.current >= CHIME_COOLDOWN_MS
    ) {
      lastDesktopAt.current = ts
      const first = fresh[0]
      const firstSummary = localizeReason(first.summary, lang, t)
      new Notification(
        fresh.length === 1
          ? firstSummary || t('st_nbDesktopTitleFallback')
          : t('st_nbDesktopTitleMany', { count: fresh.length }),
        {
          body: first.targetId || first.ruleId,
          tag: 'lgmon-live-alert',
          silent: !prefs.sound,
        },
      )
    }
  }, [data?.alerts, data?.pause?.paused, now, prefs, toast, lang, t])

  return null
}

type Tab = 'firing' | 'history' | 'prefs'

export function NotificationBell({ placement = 'side' }: { placement?: 'side' | 'top' }) {
  const { api, data, scope, guest, now, refresh } = useApp()
  const { lang, t } = useI18n()
  const toast = useToast()
  const android = isAndroidApp()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('firing')
  const [busy, setBusy] = useState('')
  const [history, setHistory] = useState<NotificationLogEntry[] | null>(null)
  const [historyError, setHistoryError] = useState('')
  const [prefs, setPrefs] = useState<BrowserAlertPrefs>(readPrefs)
  const [pos, setPos] = useState<CSSProperties>({})
  const [optimisticAcked, setOptimisticAcked] = useState<Set<string>>(() => new Set())
  const [optimisticPause, setOptimisticPause] = useState<boolean | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const tRef = useRef(t)
  tRef.current = t
  const historyControllerRef = useRef<AbortController | null>(null)
  const actionControllerRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      historyControllerRef.current?.abort()
      historyControllerRef.current = null
      actionControllerRef.current?.abort()
      actionControllerRef.current = null
    }
  }, [])

  useEffect(() => {
    setOptimisticPause(null)
  }, [data?.pause?.paused, data?.pause?.until])

  useEffect(() => {
    setOptimisticAcked((prev) => (prev.size > 0 ? new Set() : prev))
  }, [data?.alerts])

  const firing = useMemo(
    () =>
      (data?.alerts || [])
        .filter((item) => item.state === 'firing')
        .map((item) =>
          optimisticAcked.has(item.id) && !item.acknowledgedAt ? { ...item, acknowledgedAt: now() } : item,
        ),
    [data?.alerts, optimisticAcked, now],
  )
  const paused = optimisticPause !== null ? optimisticPause : !!data?.pause?.paused
  const canEdit = !guest && allows(scope, 'config')

  const loadHistory = useCallback(() => {
    historyControllerRef.current?.abort()
    if (guest) {
      setHistory([])
      return
    }
    const controller = new AbortController()
    historyControllerRef.current = controller
    setHistoryError('')
    void api
      .request<NotificationLogEntry[]>('/notifications/history?limit=15', { signal: controller.signal })
      .then((rows) => {
        if (!controller.signal.aborted && mountedRef.current) setHistory(Array.isArray(rows) ? rows : [])
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return
        setHistoryError(err instanceof Error ? err.message : tRef.current('st_nbErrHistory'))
      })
      .finally(() => {
        if (historyControllerRef.current === controller) historyControllerRef.current = null
      })
  }, [api, guest])

  useEffect(() => {
    if (!open || tab !== 'history') {
      historyControllerRef.current?.abort()
      historyControllerRef.current = null
      return
    }
    loadHistory()
    return () => {
      historyControllerRef.current?.abort()
      historyControllerRef.current = null
    }
  }, [open, tab, loadHistory])

  useEffect(() => {
    if (!open) return
    const updatePos = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const vp = getVisualViewportRect()
      const width = Math.min(416, vp.width - 24)
      if (placement === 'top') {
        const left = Math.max(vp.left + 12, Math.min(vp.right - width - 12, rect.right - width))
        const top = rect.bottom + 8
        const maxHeight = Math.max(180, Math.min(620, Math.round(vp.bottom - top - 12)))
        setPos({ top: Math.round(top), left: Math.round(left), maxHeight })
      } else {
        const openRight = rect.left + width + 16 < vp.right
        const left = openRight
          ? Math.max(vp.left + 12, rect.left)
          : Math.max(vp.left + 12, vp.right - width - 12)
        const layoutH = window.innerHeight || document.documentElement.clientHeight || vp.bottom
        const bottom = Math.max(12, layoutH - rect.top + 8)
        const maxHeight = Math.max(180, Math.min(620, Math.round(rect.top - vp.top - 16)))
        setPos({ left: Math.round(left), bottom: Math.round(bottom), maxHeight })
      }
    }
    updatePos()
    const releaseScroll = window.innerWidth <= 640 ? lockBodyScroll() : undefined
    const onOutside = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      if (target instanceof Element && target.closest('.lm-select-pop')) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented) return
      const mobileBohemia =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 820px)').matches &&
        !!document.querySelector('.ai-dock, .ai-panel')
      if (
        mobileBohemia ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-select-pop, .lm-menu-list, .lm-lang-popover, .lm-me-menu, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim',
        )
      ) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
        return
      }
      if (event.key === 'Tab' && panelRef.current) {
        const nodes = [
          ...panelRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ].filter((el) => el.offsetParent !== null || el === document.activeElement)
        const active = document.activeElement as HTMLElement | null
        const atStart = !nodes.length || active === nodes[0] || active === panelRef.current
        const atEnd = !nodes.length || active === nodes[nodes.length - 1]
        if ((event.shiftKey && atStart) || (!event.shiftKey && atEnd)) {
          event.preventDefault()
          setOpen(false)
          triggerRef.current?.focus({ preventScroll: true })
        }
      }
    }
    const onHash = () => setOpen(false)
    window.addEventListener('resize', updatePos, { passive: true })
    window.addEventListener('lgmon-vv', updatePos)
    window.addEventListener('hashchange', onHash)
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('focusin', onOutside)
    window.addEventListener('keydown', onKey)
    return () => {
      releaseScroll?.()
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('lgmon-vv', updatePos)
      window.removeEventListener('hashchange', onHash)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('focusin', onOutside)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, placement])

  useEffect(() => {
    if (!open) return
    const first = panelRef.current?.querySelector<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    ;(first || panelRef.current)?.focus({ preventScroll: true })
  }, [open])

  const runAction = (request: (signal: AbortSignal) => Promise<unknown>) => {
    actionControllerRef.current?.abort()
    const controller = new AbortController()
    actionControllerRef.current = controller
    return { controller, promise: request(controller.signal) }
  }

  const pauseFor = (duration: string, label: string) => {
    setBusy('pause:' + duration)
    setOptimisticPause(true)
    const { controller, promise } = runAction((signal) =>
      api.request('/notifications/pause', {
        method: 'PUT',
        signal,
        body: JSON.stringify({ for: duration, reason: t('st_nbQuickPauseReason') }),
      }),
    )
    void promise
      .then(() => {
        if (controller.signal.aborted || !mountedRef.current) return
        toast.success(t('st_nbPausedToast', { label }))
        refresh()
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return
        setOptimisticPause(null)
        toast.error(t('st_nbPauseFailed'), err instanceof Error ? err.message : undefined)
      })
      .finally(() => {
        if (mountedRef.current) setBusy('')
      })
  }

  const resume = () => {
    setBusy('resume')
    setOptimisticPause(false)
    const { controller, promise } = runAction((signal) =>
      api.request('/notifications/pause', { method: 'DELETE', signal }),
    )
    void promise
      .then(() => {
        if (controller.signal.aborted || !mountedRef.current) return
        toast.success(t('st_nbResumedToast'))
        refresh()
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return
        setOptimisticPause(null)
        toast.error(t('st_nbResumeFailed'), err instanceof Error ? err.message : undefined)
      })
      .finally(() => {
        if (mountedRef.current) setBusy('')
      })
  }

  const ackAlert = (alert: Alert) => {
    setBusy('ack:' + alert.id)
    setOptimisticAcked((prev) => new Set(prev).add(alert.id))
    const { controller, promise } = runAction((signal) =>
      api.request('/alerts/' + encodeURIComponent(alert.id) + '/ack', { method: 'POST', signal }),
    )
    void promise
      .then(() => {
        if (controller.signal.aborted || !mountedRef.current) return
        toast.success(t('st_nbAckedToast'), localizeReason(alert.summary, lang, t) || alert.ruleId)
        refresh()
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return
        setOptimisticAcked((prev) => {
          const next = new Set(prev)
          next.delete(alert.id)
          return next
        })
        toast.error(t('st_nbAckFailed'), err instanceof Error ? err.message : undefined)
      })
      .finally(() => {
        if (mountedRef.current) setBusy('')
      })
  }

  const silenceAlert = (alert: Alert) => {
    setBusy('silence:' + alert.id)
    const { controller, promise } = runAction((signal) =>
      api.request('/silences', {
        method: 'POST',
        signal,
        body: JSON.stringify({ rule: alert.ruleId, for: '1h', reason: t('st_nbSilence1hReason') }),
      }),
    )
    void promise
      .then(() => {
        if (controller.signal.aborted || !mountedRef.current) return
        toast.success(t('st_nbSilenced1hToast'), alert.ruleId)
        refresh()
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || !mountedRef.current) return
        toast.error(t('st_nbSilenceFailed'), err instanceof Error ? err.message : undefined)
      })
      .finally(() => {
        if (mountedRef.current) setBusy('')
      })
  }

  const togglePref = async (key: keyof BrowserAlertPrefs) => {
    if (key === 'desktop' && !prefs.desktop) {
      if (typeof Notification === 'undefined') {
        toast.warn(t('st_nbBrowserNotifUnsupported'))
        return
      }
      if (Notification.permission !== 'granted') {
        const perm = await Notification.requestPermission()
        if (perm !== 'granted') {
          toast.warn(t('st_nbBrowserNotifDenied'))
          return
        }
      }
    }
    const next = { ...prefs, [key]: !prefs[key] }
    setPrefs(next)
    writePrefs(next)
    if (key === 'sound' && next.sound) playGentleChime()
  }

  const label = t('st_nbLabel')
  const statusText = paused
    ? t('st_nbStatusPaused', { time: formatClock(data?.pause?.until ?? null) })
    : firing.length > 0
      ? t('st_nbStatusFiring', { count: firing.length })
      : t('st_nbStatusQuiet')

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="lm-btn ghost small icon lm-bell-btn"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={label + ' · ' + statusText}
        onClick={() => setOpen((value) => !value)}
      >
        <Glyph name={paused ? 'bellOff' : 'bell'} size={16} />
        {(firing.length > 0 || paused) && (
          <span className="lm-bell-badge" data-paused={paused || undefined}>
            {paused ? t('st_nbBadgePaused') : firing.length > 99 ? '99+' : firing.length}
          </span>
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            tabIndex={-1}
            className="lm-nc-panel"
            style={pos}
            role="dialog"
            aria-label={label}
          >
            <header className="lm-nc-head">
              <span
                className="lm-nc-head-icon"
                data-tone={paused ? 'warn' : firing.length > 0 ? 'down' : 'up'}
                aria-hidden="true"
              >
                <Glyph name={paused ? 'bellOff' : 'bell'} size={15} />
              </span>
              <div className="lm-nc-head-copy">
                <h2>{label}</h2>
                <span
                  className="lm-nc-status"
                  data-tone={paused ? 'warn' : firing.length > 0 ? 'down' : 'up'}
                >
                  <i className="lm-nc-status-dot" aria-hidden="true" />
                  {statusText}
                </span>
              </div>
              <div className="lm-nc-head-actions">
                {!guest && (
                  <a
                    className="lm-btn ghost small icon"
                    href="#/settings/notifications"
                    title={t('st_nbSettingsTitle')}
                    aria-label={t('st_nbSettingsTitle')}
                    onClick={() => setOpen(false)}
                  >
                    <Glyph name="settings" size={15} />
                  </a>
                )}
                <button
                  type="button"
                  className="lm-btn ghost small icon"
                  aria-label={t('close')}
                  onClick={() => {
                    setOpen(false)
                    triggerRef.current?.focus({ preventScroll: true })
                  }}
                >
                  <Glyph name="close" size={15} />
                </button>
              </div>
            </header>

            {canEdit &&
              (paused ? (
                <div className="lm-nc-pause" data-paused="true">
                  <span className="lm-nc-pause-label">
                    <Glyph name="bellOff" size={14} />
                    <span>
                      {t('st_nbMutedUntil', { time: formatClock(data?.pause?.until ?? null) })}
                      {data?.pause?.suppressed
                        ? t('st_nbSuppressedSuffix', { count: data.pause.suppressed })
                        : ''}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="lm-nc-chip is-resume"
                    disabled={busy === 'resume'}
                    onClick={resume}
                  >
                    {t('st_nbResumeBtn')}
                  </button>
                </div>
              ) : (
                <div className="lm-nc-pause">
                  <span className="lm-nc-pause-label">
                    <Glyph name="bellOff" size={13} />
                    <span>{t('st_nbSnoozeLabel')}</span>
                  </span>
                  <div className="lm-nc-snooze-chips">
                    <button
                      type="button"
                      className="lm-nc-chip"
                      disabled={!!busy}
                      onClick={() => pauseFor('15m', t('st_nbDur15m'))}
                    >
                      {t('st_nbDur15mShort')}
                    </button>
                    <button
                      type="button"
                      className="lm-nc-chip"
                      disabled={!!busy}
                      onClick={() => pauseFor('1h', t('st_nbDur1h'))}
                    >
                      {t('st_nbDur1hShort')}
                    </button>
                    <button
                      type="button"
                      className="lm-nc-chip"
                      disabled={!!busy}
                      onClick={() => pauseFor('4h', t('st_nbDur4h'))}
                    >
                      {t('st_nbDur4hShort')}
                    </button>
                    <button
                      type="button"
                      className="lm-nc-chip"
                      disabled={!!busy}
                      onClick={() => pauseFor(minutesUntilTomorrowNine(now()), t('st_nbDur9am'))}
                    >
                      {t('st_nbDur9amShort')}
                    </button>
                  </div>
                </div>
              ))}

            <div className="lm-nc-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'firing'}
                onClick={() => setTab('firing')}
              >
                {t('st_nbTabFiring', { count: firing.length })}
              </button>
              {!guest && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'history'}
                  onClick={() => setTab('history')}
                >
                  {t('st_nbTabHistory')}
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'prefs'}
                onClick={() => setTab('prefs')}
              >
                {android ? t('st_nbTabPrefsAndroid') : t('st_nbTabPrefsWeb')}
              </button>
            </div>

            <div className="lm-nc-body">
              {tab === 'firing' &&
                (firing.length ? (
                  firing.map((alert) => (
                    <article key={alert.id} className="lm-nc-item" data-severity={alert.severity}>
                      <div className="lm-nc-item-top">
                        <p className="lm-nc-item-title">
                          {alert.summary ? localizeReason(alert.summary, lang, t) : alert.ruleId}
                        </p>
                        <span className="lm-nc-item-time">{ago(alert.startedAt, now(), lang, t)}</span>
                      </div>
                      <div className="lm-nc-item-meta">
                        <span
                          className="lm-nc-sev-pill"
                          data-severity={alert.severity}
                        >
                          {alert.severity === 'critical'
                            ? t('st_tplSevCritical')
                            : alert.severity === 'warning'
                              ? t('st_tplSevWarning')
                              : t('st_tplSevInfo')}
                        </span>
                        {alert.targetId && <span className="lm-nc-target">{alert.targetId}</span>}
                        {alert.acknowledgedAt ? <span className="lm-nc-acked-pill">{t('st_nbAckedTag')}</span> : null}
                      </div>
                      <div className="lm-nc-item-actions">
                        {canEdit && !alert.acknowledgedAt && (
                          <button
                            type="button"
                            className="lm-nc-chip"
                            disabled={busy === 'ack:' + alert.id}
                            onClick={() => ackAlert(alert)}
                          >
                            {t('st_nbAckBtn')}
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            className="lm-nc-chip"
                            disabled={busy === 'silence:' + alert.id}
                            onClick={() => silenceAlert(alert)}
                          >
                            {t('st_nbSilence1hBtn')}
                          </button>
                        )}
                        <a
                          className="lm-nc-chip is-primary"
                          href={'#/alerts/' + encodeURIComponent(alert.id) + '/diagnostics'}
                          onClick={() => setOpen(false)}
                        >
                          {t('st_nbDiagnoseBtn')}
                        </a>
                      </div>
                    </article>
                  ))
                ) : (
                  <div className="lm-nc-empty">
                    <span className="lm-nc-empty-icon is-ok" aria-hidden="true">
                      <Glyph name="check" size={18} />
                    </span>
                    <strong>{t('st_nbEmptyTitle')}</strong>
                    <p>{android ? t('st_nbEmptyAndroid') : t('st_nbEmptyDesktop')}</p>
                  </div>
                ))}

              {tab === 'history' &&
                (historyError ? (
                  <div className="lm-nc-empty">
                    <span>{historyError}</span>
                    <button
                      type="button"
                      className="lm-btn small"
                      style={{ marginTop: 8 }}
                      onClick={() => loadHistory()}
                    >
                      {t('st_nbRetryBtn')}
                    </button>
                  </div>
                ) : history === null ? (
                  <div className="lm-nc-empty">{t('st_nbHistoryLoading')}</div>
                ) : history.length ? (
                  history.map((entry) => (
                    <article key={entry.id} className="lm-nc-item">
                      <div className="lm-nc-item-top">
                        <p className="lm-nc-item-title">
                          {entry.summary ? localizeReason(entry.summary, lang, t) : entry.ruleId || entry.alertId}
                        </p>
                        <span className="lm-nc-item-time">{ago(entry.ts, now(), lang, t)}</span>
                      </div>
                      <div className="lm-nc-item-meta">
                        <span
                          className="lm-nc-pill"
                          data-tone={entry.skipped ? 'skip' : entry.ok ? 'ok' : 'fail'}
                        >
                          {entry.skipped
                            ? t('st_nbStatusSkipped')
                            : entry.ok
                              ? t('st_nbStatusSent')
                              : t('st_nbStatusFailed')}
                        </span>
                        <span>{entry.notifierId}</span>
                        <span>
                          · {entry.state === 'resolved' ? t('st_stateResolved') : t('st_stateFiring')}
                        </span>
                        {entry.error && (
                          <span style={{ color: 'var(--down-ink)' }}>
                            · {localizeNotificationError(entry.error, lang, t)}
                          </span>
                        )}
                      </div>
                    </article>
                  ))
                ) : (
                  <div className="lm-nc-empty">
                    <span className="lm-nc-empty-icon" aria-hidden="true">
                      <Glyph name="bell" size={17} />
                    </span>
                    <p>{t('st_nbHistoryEmpty')}</p>
                  </div>
                ))}

              {tab === 'prefs' && (
                <div className="lm-nc-prefs">
                  <label className="lm-nc-pref">
                    <span>
                      <strong>{t('st_nbPrefBannerTitle')}</strong>
                      <small>{android ? t('st_nbPrefBannerHintAndroid') : t('st_nbPrefBannerHintDesktop')}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={prefs.inAppBanner}
                      onChange={() => void togglePref('inAppBanner')}
                    />
                  </label>
                  <label className="lm-nc-pref">
                    <span>
                      <strong>{t('st_nbPrefSoundTitle')}</strong>
                      <small>{t('st_nbPrefSoundHint')}</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={prefs.sound}
                      onChange={() => void togglePref('sound')}
                    />
                  </label>
                  {!android && (
                    <label className="lm-nc-pref">
                      <span>
                        <strong>{t('st_nbPrefDesktopTitle')}</strong>
                        <small>{t('st_nbPrefDesktopHint')}</small>
                      </span>
                      <input
                        type="checkbox"
                        checked={prefs.desktop}
                        onChange={() => void togglePref('desktop')}
                      />
                    </label>
                  )}
                </div>
              )}
            </div>

            <footer className="lm-nc-foot">
              <a className="lm-nc-foot-link" href="#/alerts" onClick={() => setOpen(false)}>
                <span>{t('st_nbFootAllAlerts')}</span>
                <Glyph name="chevron" size={12} />
              </a>
              {!guest && (
                <a className="lm-nc-foot-link" href="#/notifications" onClick={() => setOpen(false)}>
                  <Glyph name="settings" size={13} />
                  <span>{android ? t('st_nbFootSettingsAndroid') : t('st_nbFootSettingsDesktop')}</span>
                </a>
              )}
            </footer>
          </div>,
          document.body,
        )}
    </>
  )
}
