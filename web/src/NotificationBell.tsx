/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { allows } from './access'
import { isAndroidApp } from './android'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { ago } from './kit'
import { localizeReason } from './monitor-text'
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
      toast.warn(
        fresh.length === 1 ? first.summary || '有新的告警触发' : `新增 ${fresh.length} 条告警触发`,
        fresh.length === 1 ? first.targetId || first.ruleId : first.summary || first.ruleId,
        {
          label: '查看',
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
      new Notification(
        fresh.length === 1 ? first.summary || 'lgmon 告警' : `lgmon · ${fresh.length} 条告警`,
        {
          body: first.targetId || first.ruleId,
          tag: 'lgmon-live-alert',
          silent: !prefs.sound,
        },
      )
    }
  }, [data?.alerts, data?.pause?.paused, now, prefs, toast])

  return null
}

type Tab = 'firing' | 'history' | 'prefs'

export function NotificationBell({ placement = 'side' }: { placement?: 'side' | 'top' }) {
  const { api, data, scope, guest, now, refresh } = useApp()
  const { lang, t } = useI18n()
  const toast = useToast()
  const en = lang === 'en'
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

  const loadHistory = useCallback(
    (signal?: AbortSignal) => {
      if (guest) {
        setHistory([])
        return
      }
      setHistoryError('')
      void api
        .request<NotificationLogEntry[]>('/notifications/history?limit=15', { signal })
        .then((rows) => {
          if (!signal?.aborted) setHistory(Array.isArray(rows) ? rows : [])
        })
        .catch((err: unknown) => {
          if (signal?.aborted) return
          setHistoryError(err instanceof Error ? err.message : en ? 'Failed to load history' : '读取发送记录失败')
        })
    },
    [api, guest, en],
  )

  useEffect(() => {
    if (!open || tab !== 'history') return
    const controller = new AbortController()
    loadHistory(controller.signal)
    return () => controller.abort()
  }, [open, tab, loadHistory])

  useEffect(() => {
    if (!open) return
    const updatePos = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const vp = getVisualViewportRect()
      const width = Math.min(400, vp.width - 24)
      if (placement === 'top') {
        const left = Math.max(vp.left + 12, Math.min(vp.right - width - 12, rect.right - width))
        const top = rect.bottom + 8
        const maxHeight = Math.max(180, Math.min(600, Math.round(vp.bottom - top - 12)))
        setPos({ top: Math.round(top), left: Math.round(left), maxHeight })
      } else {
        const openRight = rect.left + width + 16 < vp.right
        const left = openRight
          ? Math.max(vp.left + 12, rect.left)
          : Math.max(vp.left + 12, vp.right - width - 12)
        const layoutH = window.innerHeight || document.documentElement.clientHeight || vp.bottom
        const bottom = Math.max(12, layoutH - rect.top + 8)
        const maxHeight = Math.max(180, Math.min(600, Math.round(rect.top - vp.top - 16)))
        setPos({ left: Math.round(left), bottom: Math.round(bottom), maxHeight })
      }
    }
    updatePos()
    const releaseScroll = window.innerWidth <= 640 ? lockBodyScroll() : undefined
    const onOutside = (event: Event) => {
      const target = event.target as Node
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (isIMEEvent(event)) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    const onHash = () => setOpen(false)
    window.addEventListener('resize', updatePos, { passive: true })
    window.addEventListener('lgmon-vv', updatePos)
    window.addEventListener('hashchange', onHash)
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('mousedown', onOutside)
    window.addEventListener('keydown', onKey)
    return () => {
      releaseScroll?.()
      window.removeEventListener('resize', updatePos)
      window.removeEventListener('lgmon-vv', updatePos)
      window.removeEventListener('hashchange', onHash)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, placement])

  const pauseFor = (duration: string, label: string) => {
    setBusy('pause:' + duration)
    setOptimisticPause(true)
    void api
      .request('/notifications/pause', {
        method: 'PUT',
        body: JSON.stringify({ for: duration, reason: '通知中心快捷暂停' }),
      })
      .then(() => {
        toast.success(en ? `Notifications paused (${label})` : `已暂停告警通知（${label}）`)
        refresh()
      })
      .catch((err: unknown) => {
        setOptimisticPause(null)
        toast.error(en ? 'Pause failed' : '暂停通知失败', err instanceof Error ? err.message : undefined)
      })
      .finally(() => setBusy(''))
  }

  const resume = () => {
    setBusy('resume')
    setOptimisticPause(false)
    void api
      .request('/notifications/pause', { method: 'DELETE' })
      .then(() => {
        toast.success(en ? 'Notifications resumed' : '已恢复告警通知')
        refresh()
      })
      .catch((err: unknown) => {
        setOptimisticPause(null)
        toast.error(en ? 'Resume failed' : '恢复通知失败', err instanceof Error ? err.message : undefined)
      })
      .finally(() => setBusy(''))
  }

  const ackAlert = (alert: Alert) => {
    setBusy('ack:' + alert.id)
    setOptimisticAcked((prev) => new Set(prev).add(alert.id))
    void api
      .request('/alerts/' + encodeURIComponent(alert.id) + '/ack', { method: 'POST' })
      .then(() => {
        toast.success(en ? 'Alert acknowledged' : '已确认告警', alert.summary || alert.ruleId)
        refresh()
      })
      .catch((err: unknown) => {
        setOptimisticAcked((prev) => {
          const next = new Set(prev)
          next.delete(alert.id)
          return next
        })
        toast.error(en ? 'Ack failed' : '确认告警失败', err instanceof Error ? err.message : undefined)
      })
      .finally(() => setBusy(''))
  }

  const silenceAlert = (alert: Alert) => {
    setBusy('silence:' + alert.id)
    void api
      .request('/silences', {
        method: 'POST',
        body: JSON.stringify({ rule: alert.ruleId, for: '1h', reason: '通知中心静音 1 小时' }),
      })
      .then(() => {
        toast.success(en ? 'Silenced for 1 hour' : '已静音 1 小时', alert.ruleId)
        refresh()
      })
      .catch((err: unknown) =>
        toast.error(en ? 'Silence failed' : '设置静音失败', err instanceof Error ? err.message : undefined),
      )
      .finally(() => setBusy(''))
  }

  const togglePref = async (key: keyof BrowserAlertPrefs) => {
    if (key === 'desktop' && !prefs.desktop) {
      if (typeof Notification === 'undefined') {
        toast.warn(en ? 'Browser notifications unavailable' : '当前浏览器不支持系统通知')
        return
      }
      if (Notification.permission !== 'granted') {
        const perm = await Notification.requestPermission()
        if (perm !== 'granted') {
          toast.warn(en ? 'Notification permission denied' : '未获得浏览器通知权限')
          return
        }
      }
    }
    const next = { ...prefs, [key]: !prefs[key] }
    setPrefs(next)
    writePrefs(next)
    if (key === 'sound' && next.sound) playGentleChime()
  }

  const label = en ? 'Notification center' : '通知中心'
  const statusText = paused
    ? en
      ? `Paused until ${formatClock(data?.pause?.until ?? null)}`
      : `已暂停至 ${formatClock(data?.pause?.until ?? null)}`
    : firing.length > 0
      ? en
        ? `${firing.length} firing`
        : `${firing.length} 条触发中`
      : en
        ? 'All quiet'
        : '全部正常'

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
            {paused ? (en ? 'Z' : '静') : firing.length > 99 ? '99+' : firing.length}
          </span>
        )}
      </button>
      {open &&
        createPortal(
          <div
            ref={panelRef}
            className="lm-nc-panel"
            style={pos}
            role="dialog"
            aria-label={label}
          >
            <header className="lm-nc-head">
              <h2>{label}</h2>
              <span
                className="lm-nc-status"
                data-tone={paused ? 'warn' : firing.length > 0 ? 'down' : 'up'}
              >
                {statusText}
              </span>
              <div className="lm-nc-head-actions">
                {!guest && (
                  <a
                    className="lm-btn ghost small icon"
                    href="#/settings/notifications"
                    title={en ? 'Notification settings' : '通知与弹窗设置'}
                    aria-label={en ? 'Notification settings' : '通知与弹窗设置'}
                    onClick={() => setOpen(false)}
                  >
                    <Glyph name="settings" size={15} />
                  </a>
                )}
                <button
                  type="button"
                  className="lm-btn ghost small icon"
                  aria-label={en ? 'Close' : '关闭'}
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
                  <span>
                    {en
                      ? `Muted until ${formatClock(data?.pause?.until ?? null)}`
                      : `免打扰中，至 ${formatClock(data?.pause?.until ?? null)} 恢复`}
                    {data?.pause?.suppressed
                      ? en
                        ? ` · ${data.pause.suppressed} suppressed`
                        : ` · 已拦截 ${data.pause.suppressed} 条`
                      : ''}
                  </span>
                  <button
                    type="button"
                    className="lm-nc-chip"
                    disabled={busy === 'resume'}
                    onClick={resume}
                  >
                    {en ? 'Resume' : '立即恢复'}
                  </button>
                </div>
              ) : (
                <div className="lm-nc-pause">
                  <span>{en ? 'Snooze:' : '快捷暂停：'}</span>
                  <button
                    type="button"
                    className="lm-nc-chip"
                    disabled={!!busy}
                    onClick={() => pauseFor('15m', en ? '15m' : '15 分钟')}
                  >
                    {en ? '15m' : '15分'}
                  </button>
                  <button
                    type="button"
                    className="lm-nc-chip"
                    disabled={!!busy}
                    onClick={() => pauseFor('1h', en ? '1h' : '1 小时')}
                  >
                    {en ? '1h' : '1小时'}
                  </button>
                  <button
                    type="button"
                    className="lm-nc-chip"
                    disabled={!!busy}
                    onClick={() => pauseFor('4h', en ? '4h' : '4 小时')}
                  >
                    {en ? '4h' : '4小时'}
                  </button>
                  <button
                    type="button"
                    className="lm-nc-chip"
                    disabled={!!busy}
                    onClick={() => pauseFor(minutesUntilTomorrowNine(now()), en ? 'until 09:00' : '至明早 9 点')}
                  >
                    {en ? '9 AM' : '明早9点'}
                  </button>
                </div>
              ))}

            <div className="lm-nc-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'firing'}
                onClick={() => setTab('firing')}
              >
                {en ? `Active (${firing.length})` : `触发中 (${firing.length})`}
              </button>
              {!guest && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'history'}
                  onClick={() => setTab('history')}
                >
                  {en ? 'Recent sent' : '最近送达'}
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'prefs'}
                onClick={() => setTab('prefs')}
              >
                {en ? (android ? 'In-app' : 'Browser') : android ? '应用提醒' : '网页提醒'}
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
                        <span>
                          {alert.severity === 'critical'
                            ? en
                              ? 'Critical'
                              : '严重'
                            : alert.severity === 'warning'
                              ? en
                                ? 'Warning'
                                : '警告'
                              : en
                                ? 'Info'
                                : '提示'}
                        </span>
                        {alert.targetId && <span>· {alert.targetId}</span>}
                        {alert.acknowledgedAt ? <span>· {en ? 'Acknowledged' : '已确认'}</span> : null}
                      </div>
                      <div className="lm-nc-item-actions">
                        {canEdit && !alert.acknowledgedAt && (
                          <button
                            type="button"
                            className="lm-nc-chip"
                            disabled={busy === 'ack:' + alert.id}
                            onClick={() => ackAlert(alert)}
                          >
                            {en ? 'Ack' : '确认'}
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            className="lm-nc-chip"
                            disabled={busy === 'silence:' + alert.id}
                            onClick={() => silenceAlert(alert)}
                          >
                            {en ? 'Silence 1h' : '静音 1h'}
                          </button>
                        )}
                        <a
                          className="lm-nc-chip"
                          style={{ textDecoration: 'none' }}
                          href={'#/alerts/' + encodeURIComponent(alert.id) + '/diagnostics'}
                          onClick={() => setOpen(false)}
                        >
                          {en ? 'Diagnose' : '诊断'}
                        </a>
                      </div>
                    </article>
                  ))
                ) : (
                  <div className="lm-nc-empty">
                    <strong>{en ? 'Everything looks healthy' : '此刻风平浪静'}</strong>
                    {en
                      ? 'No alerts are firing right now.'
                      : android
                        ? '没有触发中的告警。系统通知已自动开启 4 秒合并与 60 秒声音冷却。'
                        : '没有触发中的告警。Windows 桌面弹窗已自动开启 4 秒合并与 60 秒声音冷却。'}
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
                      {en ? 'Retry' : '重试'}
                    </button>
                  </div>
                ) : history === null ? (
                  <div className="lm-nc-empty">{en ? 'Loading…' : '正在读取发送记录…'}</div>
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
                            ? en
                              ? 'Skipped'
                              : '已跳过'
                            : entry.ok
                              ? en
                                ? 'Sent'
                                : '已送达'
                              : en
                                ? 'Failed'
                                : '失败'}
                        </span>
                        <span>{entry.notifierId}</span>
                        <span>
                          · {entry.state === 'resolved' ? (en ? 'Resolved' : '恢复') : en ? 'Firing' : '触发'}
                        </span>
                        {entry.error && <span style={{ color: 'var(--down-ink)' }}>· {entry.error}</span>}
                      </div>
                    </article>
                  ))
                ) : (
                  <div className="lm-nc-empty">{en ? 'No notifications sent yet.' : '还没有通知发送记录。'}</div>
                ))}

              {tab === 'prefs' && (
                <div className="lm-nc-prefs">
                  <label className="lm-nc-pref">
                    <span>
                      <strong>{en ? 'In-page quiet banner' : '页内静默横幅'}</strong>
                      <small>
                        {en
                          ? 'At most 1 snackbar every 30s on new alerts'
                          : android
                            ? '新告警出现时在页面底部轻提示（30 秒内最多 1 条）'
                            : '新告警出现时在右下角轻提示（30 秒内最多 1 条）'}
                      </small>
                    </span>
                    <input
                      type="checkbox"
                      checked={prefs.inAppBanner}
                      onChange={() => void togglePref('inAppBanner')}
                    />
                  </label>
                  <label className="lm-nc-pref">
                    <span>
                      <strong>{en ? 'Gentle chime' : '轻柔提示音'}</strong>
                      <small>{en ? 'Soft two-note tone with 60s cooldown' : '双音柔和提示，60 秒冷却，默认关闭'}</small>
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
                        <strong>{en ? 'Browser notification' : '浏览器通知'}</strong>
                        <small>{en ? 'Useful when viewing from another computer' : '在远程电脑打开网页时使用，60 秒冷却'}</small>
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
              <a href="#/alerts" onClick={() => setOpen(false)}>
                {en ? 'All alerts' : '查看全部告警'}
              </a>
              {!guest && (
                <a href="#/notifications" onClick={() => setOpen(false)}>
                  {en ? (android ? 'Notification & quiet hours' : 'Popup & quiet hours') : android ? '通知与免打扰设置' : '弹窗与免打扰设置'}
                </a>
              )}
            </footer>
          </div>,
          document.body,
        )}
    </>
  )
}
