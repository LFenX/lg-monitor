/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { allows, useGate } from './access'
import { isAndroidApp } from './android'
import { BrandMark } from './brand'
import { Glyph } from './glyphs'
import { type Translate, useI18n } from './i18n'
import { ago } from './kit'
import type { SettingsMessageKey } from './locales/zh-settings'
import { localizeNotificationError, localizeReason } from './monitor-text'
import { minutesUntilTomorrowNine } from './NotificationBell'
import { useApp, useResource } from './state'
import { useToast } from './toast'
import type { NotificationLogEntry, Notifier, Notifiers, QuietHours, Silence } from './types'
import './notifications-ui.css'

const BATCH_OPTIONS: { value: string; labelKey: SettingsMessageKey }[] = [
  { value: '0s', labelKey: 'st_ncBatch0s' },
  { value: '4s', labelKey: 'st_ncBatch4s' },
  { value: '10s', labelKey: 'st_ncBatch10s' },
  { value: '30s', labelKey: 'st_ncBatch30s' },
  { value: '1m', labelKey: 'st_ncBatch1m' },
]

const COOLDOWN_OPTIONS: { value: string; labelKey: SettingsMessageKey }[] = [
  { value: '0s', labelKey: 'st_ncCooldown0s' },
  { value: '30s', labelKey: 'st_ncCooldown30s' },
  { value: '1m', labelKey: 'st_ncCooldown1m' },
  { value: '3m', labelKey: 'st_ncCooldown3m' },
  { value: '5m', labelKey: 'st_ncCooldown5m' },
  { value: '10m', labelKey: 'st_ncCooldown10m' },
]

const SOUND_OPTIONS: { value: 'auto' | 'silent' | 'always'; labelKey: SettingsMessageKey }[] = [
  { value: 'auto', labelKey: 'st_ncSoundAuto' },
  { value: 'silent', labelKey: 'st_ncSoundSilent' },
  { value: 'always', labelKey: 'st_ncSoundAlways' },
]

function remainingText(until: number | null, nowMs: number, t: Translate): string {
  if (!until) return ''
  const diff = Math.max(0, until - nowMs)
  const mins = Math.ceil(diff / 60_000)
  if (mins < 60) return t('silencesRemainMins', { mins })
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  return rem ? t('silencesRemainHoursMins', { hours, mins: rem }) : t('silencesRemainHours', { hours })
}

function clockHHMM(ts: number | null): string {
  if (!ts) return ''
  const d = new Date(ts)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

export function GlobalPauseBar({ frameless = false }: { frameless?: boolean } = {}) {
  const { api, data, scope, guest, now, refresh } = useApp()
  const { t } = useI18n()
  const gate = useGate()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [custom, setCustom] = useState('2h')
  const [reason, setReason] = useState('')
  const [tick, setTick] = useState(0)

  const pause = data?.pause
  const paused = !!pause?.paused
  const canEdit = !guest && allows(scope, 'config')

  useEffect(() => {
    if (!paused) return
    const timer = setInterval(() => setTick((v) => v + 1), 30_000)
    return () => clearInterval(timer)
  }, [paused])

  const currentNow = useMemo(() => now() + tick * 0, [now, tick])

  const startPause = (duration: string, label: string) => {
    const cleaned = duration.trim()
    if (!cleaned) return
    gate('config', t('st_ncGatePause'), () => {
      setBusy(true)
      void api
        .request('/notifications/pause', {
          method: 'PUT',
          body: JSON.stringify({ for: cleaned, reason: reason.trim() || undefined }),
        })
        .then(() => {
          toast.success(t('st_ncGlobalPausedToast', { label }), t('st_ncGlobalPausedSub'))
          setReason('')
          refresh()
        })
        .catch((err: unknown) =>
          toast.error(t('st_nbPauseFailed'), err instanceof Error ? err.message : undefined),
        )
        .finally(() => setBusy(false))
    })
  }

  const resume = () => {
    gate('config', t('st_ncGateResume'), () => {
      setBusy(true)
      void api
        .request('/notifications/pause', { method: 'DELETE' })
        .then(() => {
          toast.success(t('st_ncGlobalResumedToast'))
          refresh()
        })
        .catch((err: unknown) =>
          toast.error(t('st_nbResumeFailed'), err instanceof Error ? err.message : undefined),
        )
        .finally(() => setBusy(false))
    })
  }

  return (
    <div
      className={'lm-nt-pause-box' + (frameless ? ' is-frameless' : '')}
      data-paused={paused ? 'true' : undefined}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
          <Glyph name={paused ? 'bellOff' : 'bell'} size={17} />
          <div>
            <strong style={{ display: 'block', fontSize: 13.5, color: 'var(--text)' }}>
              {paused ? t('st_ncPausedTitle') : t('st_ncUnpausedTitle')}
            </strong>
            <span style={{ fontSize: 12, color: paused ? 'var(--pending-ink)' : 'var(--muted)' }}>
              {paused
                ? t('st_ncPausedSummary', {
                    time: clockHHMM(pause?.until ?? null),
                    remaining: remainingText(pause?.until ?? null, currentNow, t),
                  }) +
                  (pause?.suppressed ? t('st_ncPausedSuppressed', { count: pause.suppressed }) : '') +
                  (pause?.reason ? t('st_ncPausedReason', { reason: pause.reason }) : '')
                : t('st_ncUnpausedHint')}
            </span>
          </div>
        </div>
        {paused && canEdit && (
          <button type="button" className="lm-btn primary small" disabled={busy} onClick={resume}>
            {busy ? t('st_ncResumingBtn') : t('st_ncResumeNowBtn')}
          </button>
        )}
      </div>

      {!paused && !guest && (
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
            {[
              ['15m', t('st_nbDur15m')],
              ['1h', t('st_nbDur1h')],
              ['4h', t('st_nbDur4h')],
              [minutesUntilTomorrowNine(currentNow), t('st_ncDurUntil9am')],
            ].map(([dur, label]) => (
              <button
                key={label}
                type="button"
                className="lm-btn small"
                disabled={busy}
                onClick={() => startPause(dur, label)}
              >
                {t('st_ncPauseDurBtn', { label })}
              </button>
            ))}
          </div>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 7,
              paddingTop: 10,
              borderTop: '1px solid var(--line)',
            }}
          >
            <span style={{ fontSize: 12, color: 'var(--muted)', marginRight: 2 }}>{t('st_ncCustomLabel')}</span>
            <input
              className="lm-input"
              style={{ width: 82, minHeight: 34, padding: '4px 9px' }}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder={t('st_ncCustomDurPlaceholder')}
              aria-label={t('st_ncCustomDurAria')}
            />
            <input
              className="lm-input"
              style={{
                flex: '1 1 160px',
                maxWidth: 280,
                minHeight: 34,
                padding: '4px 9px',
              }}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('st_ncPauseReasonPlaceholder')}
              aria-label={t('st_ncPauseReasonAria')}
            />
            <button
              type="button"
              className="lm-btn small"
              disabled={busy || !custom.trim()}
              onClick={() => startPause(custom, custom)}
            >
              {t('st_ncPauseBtn')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

const TIME_SLOTS: string[] = Array.from({ length: 48 }, (_, i) => {
  const hh = String(Math.floor(i / 2)).padStart(2, '0')
  const mm = i % 2 === 0 ? '00' : '30'
  return `${hh}:${mm}`
})

function timeOptionsWith(current: string): string[] {
  const val = current.trim()
  if (!val || TIME_SLOTS.includes(val)) return TIME_SLOTS
  return [...TIME_SLOTS, val].sort()
}

type PreviewSample = 'critical' | 'batch' | 'resolved'

type ToastDraft = {
  id: string
  exists: boolean
  enabled: boolean
  sound: 'auto' | 'silent' | 'always'
  notifyResolved: boolean
  batchWindow: string
  soundCooldown: string
  quietEnabled: boolean
  quietStart: string
  quietEnd: string
  quietMode: 'silent' | 'suppress'
  quietAllowCritical: boolean
}

function notifierToDraft(channel?: Notifier): ToastDraft {
  return {
    id: channel?.id || 'desktop',
    exists: !!channel,
    enabled: channel ? channel.enabled !== false : true,
    sound: channel?.sound === 'silent' || channel?.sound === 'always' ? channel.sound : 'auto',
    notifyResolved: channel ? channel.notifyResolved !== false : true,
    batchWindow: channel?.batchWindow || '4s',
    soundCooldown: channel?.soundCooldown || '1m',
    quietEnabled: !!channel?.quietHours?.start && !!channel?.quietHours?.end,
    quietStart: channel?.quietHours?.start || '23:00',
    quietEnd: channel?.quietHours?.end || '08:00',
    quietMode: channel?.quietHours?.mode === 'suppress' ? 'suppress' : 'silent',
    quietAllowCritical: !!channel?.quietHours?.allowCritical,
  }
}

export function DesktopToastSettings({ compact = false }: { compact?: boolean }) {
  const { api, data, guest, refresh } = useApp()
  const gate = useGate()
  const toast = useToast()
  const { t } = useI18n()
  const android = isAndroidApp()

  const existing = useMemo(
    () => (data?.notifiers.notifiers || []).find((n) => n.type === 'toast'),
    [data?.notifiers.notifiers],
  )
  const [draft, setDraft] = useState<ToastDraft>(() => notifierToDraft(existing))
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [sample, setSample] = useState<PreviewSample>('critical')

  useEffect(() => {
    if (!dirty) setDraft(notifierToDraft(existing))
  }, [existing, dirty])

  const patch = (next: Partial<ToastDraft>) => {
    setDirty(true)
    setDraft((prev) => ({ ...prev, ...next }))
  }

  const hostLabel = data?.collectors?.[0]?.hostname || 'DESKTOP-PC'

  const save = () => {
    if (draft.quietEnabled && draft.quietStart === draft.quietEnd) {
      toast.warn(t('st_ncQuietSameTimeWarn'))
      return
    }
    gate('config', android ? t('st_ncGateSaveAndroid') : t('st_ncGateSaveDesktop'), () => {
      setSaving(true)
      void api
        .request<Notifiers>('/config/notifiers')
        .then((current) => {
          const list = [...(current.notifiers || [])]
          const quietHours: QuietHours | undefined = draft.quietEnabled
            ? {
                start: draft.quietStart,
                end: draft.quietEnd,
                mode: draft.quietMode,
                allowCritical: draft.quietAllowCritical || undefined,
              }
            : undefined
          const index = list.findIndex((item) => item.type === 'toast')
          const base: Notifier = index >= 0 ? { ...list[index] } : { id: draft.id || 'desktop', type: 'toast' }
          const updated: Notifier = {
            ...base,
            enabled: draft.enabled,
            sound: draft.sound,
            notifyResolved: draft.notifyResolved,
            batchWindow: draft.batchWindow,
            soundCooldown: draft.soundCooldown,
          }
          if (quietHours) updated.quietHours = quietHours
          else delete updated.quietHours

          if (index >= 0) list[index] = updated
          else list.push(updated)

          return api.request<Notifiers>('/config/notifiers', {
            method: 'PUT',
            body: JSON.stringify({ ...current, notifiers: list }),
          })
        })
        .then(() => {
          setDirty(false)
          toast.success(
            android ? t('st_ncSavedAndroid') : t('st_ncSavedDesktop'),
            draft.enabled
              ? t('st_ncSavedSummary', { batch: draft.batchWindow, cooldown: draft.soundCooldown })
              : android
                ? t('st_ncDisabledAndroid')
                : t('st_ncDisabledDesktop'),
          )
          refresh()
        })
        .catch((err: unknown) =>
          toast.error(t('st_ncSaveFailed'), err instanceof Error ? err.message : undefined),
        )
        .finally(() => setSaving(false))
    })
  }

  const sendTest = () => {
    if (!existing) {
      toast.info(android ? t('st_ncSaveFirstAndroid') : t('st_ncSaveFirstDesktop'))
      return
    }
    gate('config', android ? t('st_notifTestAction') : t('st_ncGateTestDesktop'), () => {
      setTesting(true)
      void api
        .request('/notifiers/' + encodeURIComponent(existing.id) + '/test', {
          method: 'POST',
          body: JSON.stringify({}),
        })
        .then(() =>
          toast.success(
            android ? t('st_ncTestSentAndroid') : t('st_ncTestSentDesktop'),
            android ? t('st_ncTestSentHintAndroid') : t('st_ncTestSentHintDesktop'),
          ),
        )
        .catch((err: unknown) =>
          toast.error(
            android ? t('st_ncTestFailedAndroid') : t('st_ncTestFailedDesktop'),
            err instanceof Error ? err.message : undefined,
          ),
        )
        .finally(() => setTesting(false))
    })
  }

  const previewMeta = useMemo(() => {
    if (sample === 'batch') {
      return {
        tone: 'warn' as const,
        title: t('st_ncPrevBatchTitle'),
        line1: t('st_ncPrevBatchLine1'),
        line2: t('st_ncPrevBatchLine2'),
        attr: t('st_ncPrevBatchAttr', { host: hostLabel, batch: draft.batchWindow }),
        action: t('st_nbFootAllAlerts'),
        audible: draft.enabled && draft.sound !== 'silent',
      }
    }
    if (sample === 'resolved') {
      return {
        tone: 'up' as const,
        title: t('st_ncPrevResolvedTitle'),
        line1: t('st_ncPrevResolvedLine1'),
        line2: t('st_ncPrevResolvedLine2'),
        attr: t('st_ncPrevResolvedAttr', { host: hostLabel }),
        action: t('st_ncPrevViewDetails'),
        audible: draft.enabled && draft.sound === 'always',
      }
    }
    return {
      tone: 'down' as const,
      title: t('st_ncPrevCritTitle'),
      line1: t('st_ncPrevCritLine1'),
      line2: t('st_ncPrevCritLine2'),
      attr: `${hostLabel} · 14:32`,
      action: t('st_ncPrevViewDiag'),
      audible: draft.enabled && draft.sound !== 'silent',
    }
  }, [sample, hostLabel, draft.batchWindow, draft.enabled, draft.sound, t])

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="lm-nt-switch-row">
        <div>
          <strong>{android ? t('st_ncEnableAndroid') : t('st_ncEnableDesktop')}</strong>
          <small>
            {android ? t('st_ncEnableHintAndroid') : t('st_ncEnableHintDesktop')}
            {!existing && (android ? t('st_ncNotConfiguredAndroid') : t('st_ncNotConfiguredDesktop'))}
          </small>
        </div>
        <input
          type="checkbox"
          aria-label={android ? t('st_ncEnableAndroid') : t('st_ncEnableDesktop')}
          checked={draft.enabled}
          disabled={guest}
          onChange={(e) => patch({ enabled: e.target.checked })}
        />
      </div>

      <div className="lm-nt-grid" style={{ opacity: draft.enabled ? 1 : 0.58 }}>
        <label className="lm-nt-field">
          <span>{t('st_ncSoundPolicyLabel')}</span>
          <select
            className="lm-input"
            value={draft.sound}
            disabled={guest || !draft.enabled}
            onChange={(e) => patch({ sound: e.target.value as 'auto' | 'silent' | 'always' })}
          >
            {SOUND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.labelKey)}
              </option>
            ))}
          </select>
          <small>{t('st_ncSoundPolicyHint')}</small>
        </label>

        <label className="lm-nt-field">
          <span>{t('st_ncBatchLabel')}</span>
          <select
            className="lm-input"
            value={draft.batchWindow}
            disabled={guest || !draft.enabled}
            onChange={(e) => patch({ batchWindow: e.target.value })}
          >
            {BATCH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.labelKey)}
              </option>
            ))}
          </select>
          <small>{t('st_ncBatchHint')}</small>
        </label>

        <label className="lm-nt-field">
          <span>{t('st_ncCooldownLabel')}</span>
          <select
            className="lm-input"
            value={draft.soundCooldown}
            disabled={guest || !draft.enabled || draft.sound === 'silent'}
            onChange={(e) => patch({ soundCooldown: e.target.value })}
          >
            {COOLDOWN_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.labelKey)}
              </option>
            ))}
          </select>
          <small>{android ? t('st_ncCooldownHintAndroid') : t('st_ncCooldownHintDesktop')}</small>
        </label>
      </div>

      <div className="lm-nt-switch-row" style={{ opacity: draft.enabled ? 1 : 0.58 }}>
        <div>
          <strong>{android ? t('st_ncResolvedAndroid') : t('st_ncResolvedDesktop')}</strong>
          <small>{android ? t('st_ncResolvedHintAndroid') : t('st_ncResolvedHintDesktop')}</small>
        </div>
        <input
          type="checkbox"
          aria-label={android ? t('st_ncResolvedAndroid') : t('st_ncResolvedDesktop')}
          checked={draft.notifyResolved}
          disabled={guest || !draft.enabled}
          onChange={(e) => patch({ notifyResolved: e.target.checked })}
        />
      </div>

      <div className="lm-nt-quiet-card" style={{ opacity: draft.enabled ? 1 : 0.58 }}>
        <label
          className="lm-nt-quiet-head"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, cursor: 'pointer' }}
        >
          <span>
            <strong style={{ display: 'block', fontSize: 13 }}>{t('st_ncQuietTitle')}</strong>
            <small style={{ fontSize: 11.5, color: 'var(--muted)' }}>{t('st_ncQuietHint')}</small>
          </span>
          <input
            type="checkbox"
            aria-label={t('st_ncQuietToggleAria')}
            checked={draft.quietEnabled}
            disabled={guest || !draft.enabled}
            onChange={(e) => patch({ quietEnabled: e.target.checked })}
          />
        </label>
        {draft.quietEnabled && (
          <div className="lm-nt-grid">
            <label className="lm-nt-field">
              <span>{t('st_ncQuietStart')}</span>
              <select
                className="lm-input"
                value={draft.quietStart}
                disabled={guest || !draft.enabled}
                onChange={(e) => patch({ quietStart: e.target.value })}
              >
                {timeOptionsWith(draft.quietStart).map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
              </select>
            </label>
            <label className="lm-nt-field">
              <span>{t('st_ncQuietEnd')}</span>
              <select
                className="lm-input"
                value={draft.quietEnd}
                disabled={guest || !draft.enabled}
                onChange={(e) => patch({ quietEnd: e.target.value })}
              >
                {timeOptionsWith(draft.quietEnd).map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
              </select>
            </label>
            <label className="lm-nt-field">
              <span>{t('st_ncQuietBehavior')}</span>
              <select
                className="lm-input"
                value={draft.quietMode}
                disabled={guest || !draft.enabled}
                onChange={(e) => patch({ quietMode: e.target.value as 'silent' | 'suppress' })}
              >
                <option value="silent">{t('st_ncQuietModeSilent')}</option>
                <option value="suppress">{t('st_ncQuietModeSuppress')}</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, alignSelf: 'end', paddingBottom: 8, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={draft.quietAllowCritical}
                disabled={guest || !draft.enabled}
                onChange={(e) => patch({ quietAllowCritical: e.target.checked })}
              />
              <span>{t('st_ncQuietAllowCritical')}</span>
            </label>
          </div>
        )}
      </div>

      {!compact && (
        <div className="lm-nt-preview-wrap">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>
              {android ? t('st_ncPreviewTitleAndroid') : t('st_ncPreviewTitleDesktop')}
            </span>
            <div className="lm-seg" role="group" aria-label={t('st_ncPreviewSampleAria')}>
              <button type="button" aria-pressed={sample === 'critical'} onClick={() => setSample('critical')}>
                {t('st_ncSampleCritical')}
              </button>
              <button type="button" aria-pressed={sample === 'batch'} onClick={() => setSample('batch')}>
                {t('st_ncSampleBatch')}
              </button>
              <button type="button" aria-pressed={sample === 'resolved'} onClick={() => setSample('resolved')}>
                {t('st_ncSampleResolved')}
              </button>
            </div>
          </div>

          <div className="lm-nt-win-toast" style={{ opacity: draft.enabled ? 1 : 0.45 }}>
            <div className="lm-nt-win-top">
              <BrandMark size={14} />
              <strong style={{ color: 'var(--text)', fontWeight: 600 }}>lgmon</strong>
              <span>·</span>
              <span>
                {!draft.enabled
                  ? t('st_notifDisabled')
                  : previewMeta.audible
                    ? t('st_ncPreviewAudible', { cooldown: draft.soundCooldown })
                    : t('st_ncPreviewSilentCard')}
              </span>
              {draft.quietEnabled && (
                <span style={{ marginLeft: 'auto' }}>
                  {t('st_ncPreviewQuietBadge', { start: draft.quietStart, end: draft.quietEnd })}
                </span>
              )}
            </div>
            <div className="lm-nt-win-body">
              <div className="lm-nt-win-icon" data-tone={previewMeta.tone}>
                <BrandMark size={24} />
              </div>
              <div className="lm-nt-win-lines">
                <strong>{previewMeta.title}</strong>
                <span>{previewMeta.line1}</span>
                <span>{previewMeta.line2}</span>
                <small>{previewMeta.attr}</small>
              </div>
            </div>
            <div className="lm-nt-win-btn">{previewMeta.action}</div>
          </div>
        </div>
      )}

      {!guest && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <button
            type="button"
            className="lm-btn primary"
            disabled={saving || (!dirty && !!existing)}
            onClick={save}
          >
            {saving
              ? t('st_caSaving')
              : existing
                ? dirty
                  ? android
                    ? t('st_ncSaveBtnAndroid')
                    : t('st_ncSaveBtnDesktop')
                  : t('st_ncSavedBtn')
                : android
                  ? t('st_ncEnableSaveAndroid')
                  : t('st_ncEnableSaveDesktop')}
          </button>
          <button
            type="button"
            className="lm-btn"
            disabled={testing || !existing || !draft.enabled}
            onClick={sendTest}
          >
            <Glyph name="bell" size={15} />
            {testing
              ? t('st_notifSendingShort')
              : android
                ? t('st_ncTestBtnAndroid')
                : t('st_ncTestBtnDesktop')}
          </button>
          {dirty && (
            <button
              type="button"
              className="lm-btn ghost small"
              disabled={saving}
              onClick={() => {
                setDraft(notifierToDraft(existing))
                setDirty(false)
              }}
            >
              {t('st_ncRevertBtn')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

export function ActiveSilencesPanel({ hideWhenEmpty = false }: { hideWhenEmpty?: boolean }) {
  const { api, scope, guest, now, version, refresh } = useApp()
  const { lang, t } = useI18n()
  const toast = useToast()
  const [removing, setRemoving] = useState('')
  const canEdit = !guest && allows(scope, 'config')
  const tick = Math.floor(version / 4)

  const resource = useResource(
    (signal) => (guest ? Promise.resolve([] as Silence[]) : api.request<Silence[]>('/silences', { signal })),
    [api, guest, tick],
    'silences',
  )
  const items = Array.isArray(resource.value) ? resource.value : []

  if (guest) return null
  if (hideWhenEmpty && !resource.loading && items.length === 0 && !resource.error) return null

  const remove = (silence: Silence) => {
    setRemoving(silence.id)
    void api
      .request('/silences/' + encodeURIComponent(silence.id), { method: 'DELETE' })
      .then(() => {
        toast.success(t('silencesCanceledToast'), silence.ruleId || silence.targetId || silence.id)
        resource.reload()
        refresh()
      })
      .catch((err: unknown) =>
        toast.error(t('silencesCancelFailed'), err instanceof Error ? err.message : undefined),
      )
      .finally(() => setRemoving(''))
  }

  return (
    <section
      style={{
        border: '1px solid var(--line)',
        borderRadius: 12,
        background: 'var(--card)',
        padding: '14px 16px',
        display: 'grid',
        gap: 10,
      }}
      aria-label={t('silencesActiveTitle')}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Glyph name="bellOff" size={16} />
          <h3 style={{ margin: 0, fontSize: 14.5 }}>{t('silencesActiveTitle')}</h3>
          <span className="count">{items.length}</span>
        </div>
        <button type="button" className="lm-btn ghost small" onClick={resource.reload}>
          {t('refresh')}
        </button>
      </div>

      {resource.error ? (
        <p className="lm-note" data-tone="down" style={{ margin: 0 }}>
          {resource.error}
        </p>
      ) : items.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          {t('silencesActiveEmpty')}
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{t('silencesColTarget')}</th>
                <th>{t('silencesColReason')}</th>
                <th>{t('silencesColEnds')}</th>
                {canEdit && <th>{t('tableColActions')}</th>}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td className="mono small">
                    {[
                      item.ruleId && t('silencesRulePrefix', { id: item.ruleId }),
                      item.targetId && t('silencesTargetPrefix', { id: item.targetId }),
                    ]
                      .filter(Boolean)
                      .join(' · ') || t('all')}
                  </td>
                  <td className="small">{localizeReason(item.reason, lang, t) || t('silencesManualReason')}</td>
                  <td className="small muted">
                    {clockHHMM(item.endsAt)}
                    {t('st_ncParen', { text: remainingText(item.endsAt, now(), t) })}
                  </td>
                  {canEdit && (
                    <td>
                      <button
                        type="button"
                        className="lm-btn small"
                        disabled={removing === item.id}
                        onClick={() => remove(item)}
                      >
                        {removing === item.id ? t('silencesCancelingBtn') : t('silencesCancelBtn')}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function NotificationHistoryPanel() {
  const { api, guest, now, version } = useApp()
  const { lang, t } = useI18n()
  const [filter, setFilter] = useState<'all' | 'ok' | 'skip' | 'fail'>('all')
  const tick = Math.floor(version / 6)

  const load = useCallback(
    (signal: AbortSignal) =>
      guest
        ? Promise.resolve([] as NotificationLogEntry[])
        : api.request<NotificationLogEntry[]>('/notifications/history?limit=50', { signal }),
    [api, guest],
  )
  const resource = useResource(load, [load, tick], 'notif-history')
  const rows = Array.isArray(resource.value) ? resource.value : []
  const visible = useMemo(() => {
    if (filter === 'all') return rows
    if (filter === 'skip') return rows.filter((r) => r.skipped)
    if (filter === 'fail') return rows.filter((r) => !r.ok && !r.skipped)
    return rows.filter((r) => r.ok && !r.skipped)
  }, [rows, filter])

  if (guest) return null

  return (
    <section
      style={{
        border: '1px solid var(--line)',
        borderRadius: 12,
        background: 'var(--card)',
        padding: '14px 16px',
        display: 'grid',
        gap: 10,
      }}
      aria-label={t('st_ncHistAria')}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 14.5 }}>{t('st_ncHistTitle')}</h3>
          <span className="count">{visible.length}</span>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="lm-seg" role="group" aria-label={t('st_ncHistFilterAria')}>
            {(
              [
                ['all', 'st_ncHistFilterAll'],
                ['ok', 'st_nbStatusSent'],
                ['skip', 'st_nbStatusSkipped'],
                ['fail', 'st_nbStatusFailed'],
              ] as const
            ).map(([value, labelKey]) => (
              <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {t(labelKey)}
              </button>
            ))}
          </div>
          <button type="button" className="lm-btn ghost small" onClick={resource.reload}>
            {t('refresh')}
          </button>
        </div>
      </div>

      {resource.error ? (
        <p className="lm-note" data-tone="down" style={{ margin: 0 }}>
          {resource.error}
        </p>
      ) : visible.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          {resource.loading ? t('st_nbHistoryLoading') : t('st_ncHistEmpty')}
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>{t('st_storageArchiveColTime')}</th>
                <th>{t('st_ncHistColAlert')}</th>
                <th>{t('st_notifColChannel')}</th>
                <th>{t('st_notifColType')}</th>
                <th>{t('st_ncHistColResult')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((entry) => (
                <tr key={entry.id}>
                  <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                    {ago(entry.ts, now(), lang, t)}
                  </td>
                  <td className="small">
                    <a href={'#/alerts/' + encodeURIComponent(entry.alertId) + '/diagnostics'}>
                      {localizeReason(entry.summary, lang, t) || entry.ruleId || entry.alertId}
                    </a>
                  </td>
                  <td className="small mono">{entry.notifierId}</td>
                  <td className="small muted">
                    {entry.state === 'resolved' ? t('st_stateResolved') : t('st_stateFiring')}
                  </td>
                  <td className="small">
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
                    {entry.statusCode ? <span className="muted"> HTTP {entry.statusCode}</span> : null}
                    {entry.error ? (
                      <span style={{ color: 'var(--down-ink)', marginLeft: 6 }}>
                        {localizeNotificationError(entry.error, lang, t)}
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
