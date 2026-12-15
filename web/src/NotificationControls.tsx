/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { allows, useGate } from './access'
import { isAndroidApp } from './android'
import { BrandMark } from './brand'
import { Glyph } from './glyphs'
import { type Translate, useI18n } from './i18n'
import { ago } from './kit'
import { minutesUntilTomorrowNine } from './NotificationBell'
import { useApp, useResource } from './state'
import { useToast } from './toast'
import type { NotificationLogEntry, Notifier, Notifiers, QuietHours, Silence } from './types'
import './notifications-ui.css'

const BATCH_OPTIONS = [
  { value: '0s', label: '不合并（立即逐条弹出）' },
  { value: '4s', label: '4 秒（推荐 · 自动合并突发）' },
  { value: '10s', label: '10 秒（合并短时波动）' },
  { value: '30s', label: '30 秒（大幅减少弹窗）' },
  { value: '1m', label: '1 分钟（安静摘要模式）' },
]

const COOLDOWN_OPTIONS = [
  { value: '0s', label: '无冷却（每条都响）' },
  { value: '30s', label: '30 秒内最多响一次' },
  { value: '1m', label: '1 分钟内最多响一次（推荐）' },
  { value: '3m', label: '3 分钟内最多响一次' },
  { value: '5m', label: '5 分钟内最多响一次' },
  { value: '10m', label: '10 分钟内最多响一次' },
]

const SOUND_OPTIONS: { value: 'auto' | 'silent' | 'always'; label: string }[] = [
  { value: 'auto', label: '智能（仅严重/警告响铃，恢复静音）' },
  { value: 'silent', label: '始终静音（只显示卡片，不响铃）' },
  { value: 'always', label: '每次响铃（仍受声音冷却保护）' },
]

function remainingText(until: number | null, nowMs: number, t?: Translate): string {
  if (!until) return ''
  const diff = Math.max(0, until - nowMs)
  const mins = Math.ceil(diff / 60_000)
  if (mins < 60) return t ? t('silencesRemainMins', { mins }) : `还剩 ${mins} 分钟`
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  if (t) return rem ? t('silencesRemainHoursMins', { hours, mins: rem }) : t('silencesRemainHours', { hours })
  return rem ? `还剩 ${hours} 小时 ${rem} 分钟` : `还剩 ${hours} 小时`
}

function clockHHMM(ts: number | null): string {
  if (!ts) return ''
  const d = new Date(ts)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

export function GlobalPauseBar({ frameless = false }: { frameless?: boolean } = {}) {
  const { api, data, scope, guest, now, refresh } = useApp()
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
    gate('config', '暂停告警通知', () => {
      setBusy(true)
      void api
        .request('/notifications/pause', {
          method: 'PUT',
          body: JSON.stringify({ for: cleaned, reason: reason.trim() || undefined }),
        })
        .then(() => {
          toast.success(`已全局暂停通知（${label}）`, '监控状态仍会正常记录')
          setReason('')
          refresh()
        })
        .catch((err: unknown) =>
          toast.error('暂停通知失败', err instanceof Error ? err.message : undefined),
        )
        .finally(() => setBusy(false))
    })
  }

  const resume = () => {
    gate('config', '恢复告警通知', () => {
      setBusy(true)
      void api
        .request('/notifications/pause', { method: 'DELETE' })
        .then(() => {
          toast.success('已恢复全部告警通知')
          refresh()
        })
        .catch((err: unknown) =>
          toast.error('恢复通知失败', err instanceof Error ? err.message : undefined),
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
              {paused ? '全部告警通知已暂停（免打扰）' : '全局暂停 / 一键免打扰'}
            </strong>
            <span style={{ fontSize: 12, color: paused ? 'var(--pending-ink)' : 'var(--muted)' }}>
              {paused
                ? `至 ${clockHHMM(pause?.until ?? null)} 自动恢复 · ${remainingText(pause?.until ?? null, currentNow)}` +
                  (pause?.suppressed ? ` · 已暂缓 ${pause.suppressed} 条通知` : '') +
                  (pause?.reason ? ` · 原因：${pause.reason}` : '')
                : '临时维护、开会或专注工作时一键安静；监控检测和历史记录不受影响。'}
            </span>
          </div>
        </div>
        {paused && canEdit && (
          <button type="button" className="lm-btn primary small" disabled={busy} onClick={resume}>
            {busy ? '正在恢复…' : '立即恢复通知'}
          </button>
        )}
      </div>

      {!paused && !guest && (
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
            {[
              ['15m', '15 分钟'],
              ['1h', '1 小时'],
              ['4h', '4 小时'],
              [minutesUntilTomorrowNine(currentNow), '至今晚/明早 09:00'],
            ].map(([dur, label]) => (
              <button
                key={label}
                type="button"
                className="lm-btn small"
                disabled={busy}
                onClick={() => startPause(dur, label)}
              >
                暂停 {label}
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
            <span style={{ fontSize: 12, color: 'var(--muted)', marginRight: 2 }}>自定义</span>
            <input
              className="lm-input"
              style={{ width: 82, minHeight: 34, padding: '4px 9px' }}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="如 2h"
              aria-label="自定义暂停时长"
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
              placeholder="原因（选填）"
              aria-label="暂停原因"
            />
            <button
              type="button"
              className="lm-btn small"
              disabled={busy || !custom.trim()}
              onClick={() => startPause(custom, custom)}
            >
              暂停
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
  const { lang } = useI18n()
  const en = lang === 'en'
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
      toast.warn('免打扰开始与结束时间不能相同')
      return
    }
    gate('config', android ? '保存系统通知设置' : '保存桌面弹窗设置', () => {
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
            en
              ? android
                ? 'Notification settings saved'
                : 'Desktop popup settings saved'
              : android
                ? '系统通知设置已保存'
                : '桌面弹窗设置已保存',
            draft.enabled
              ? `合并窗口 ${draft.batchWindow} · 声音冷却 ${draft.soundCooldown}`
              : android
                ? '已停用本机系统通知'
                : '已停用本机桌面弹窗',
          )
          refresh()
        })
        .catch((err: unknown) =>
          toast.error('保存失败', err instanceof Error ? err.message : undefined),
        )
        .finally(() => setSaving(false))
    })
  }

  const sendTest = () => {
    if (!existing) {
      toast.info(android ? '请先点击“保存设置”启用本机系统通知渠道' : '请先点击“保存设置”启用本机桌面弹窗渠道')
      return
    }
    gate('config', android ? '发送测试通知' : '发送测试弹窗', () => {
      setTesting(true)
      void api
        .request('/notifiers/' + encodeURIComponent(existing.id) + '/test', {
          method: 'POST',
          body: JSON.stringify({}),
        })
        .then(() =>
          toast.success(
            android ? '测试通知已发出' : '测试弹窗已发出',
            android ? '请留意手机顶部系统通知栏' : '请留意电脑右下角 Windows 通知',
          ),
        )
        .catch((err: unknown) =>
          toast.error(android ? '发送测试通知失败' : '发送测试弹窗失败', err instanceof Error ? err.message : undefined),
        )
        .finally(() => setTesting(false))
    })
  }

  const previewMeta = useMemo(() => {
    if (sample === 'batch') {
      return {
        tone: 'warn' as const,
        title: '4 条告警变更（2 严重 · 1 警告 · 1 恢复）',
        line1: 'Web API · HTTP 探测超时 (5002ms)',
        line2: 'PostgreSQL · 端口 5432 无响应 · 另外 2 条…',
        attr: `${hostLabel} · 合并窗口 ${draft.batchWindow} · 14:32`,
        action: '查看全部告警',
        audible: draft.enabled && draft.sound !== 'silent',
      }
    }
    if (sample === 'resolved') {
      return {
        tone: 'up' as const,
        title: '已恢复 · Web API',
        line1: 'HTTP 200 OK · 响应 28ms',
        line2: '本次异常持续 3 分钟 · 5 分钟后自动收起',
        attr: `${hostLabel} · 静默通知 · 14:35`,
        action: '查看详情',
        audible: draft.enabled && draft.sound === 'always',
      }
    }
    return {
      tone: 'down' as const,
      title: '严重 · Web API 无响应',
      line1: 'HTTP 探测连续失败 3 次（当前超时 5002ms）',
      line2: '目标地址 http://127.0.0.1:8080/health',
      attr: `${hostLabel} · 14:32`,
      action: '查看诊断',
      audible: draft.enabled && draft.sound !== 'silent',
    }
  }, [sample, hostLabel, draft.batchWindow, draft.enabled, draft.sound])

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="lm-nt-switch-row">
        <div>
          <strong>{android ? '启用 Android 系统通知' : '启用本机 Windows 桌面弹窗'}</strong>
          <small>
            {android
              ? '关闭后不再推送本机系统通知栏提醒，告警仍可在应用内通知中心查看。'
              : '关闭后不再在本机右下角弹出，全屏游戏/演示模式下会自动静默收入通知中心。'}
            {!existing && (android ? '（当前未配置通知渠道，保存后自动创建）' : '（当前未配置弹窗渠道，保存后自动创建）')}
          </small>
        </div>
        <input
          type="checkbox"
          aria-label={android ? '启用 Android 系统通知' : '启用本机 Windows 桌面弹窗'}
          checked={draft.enabled}
          disabled={guest}
          onChange={(e) => patch({ enabled: e.target.checked })}
        />
      </div>

      <div className="lm-nt-grid" style={{ opacity: draft.enabled ? 1 : 0.58 }}>
        <label className="lm-nt-field">
          <span>提示音策略</span>
          <select
            className="lm-input"
            value={draft.sound}
            disabled={guest || !draft.enabled}
            onChange={(e) => patch({ sound: e.target.value as 'auto' | 'silent' | 'always' })}
          >
            {SOUND_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <small>避免每次恢复或小波动都响铃打扰</small>
        </label>

        <label className="lm-nt-field">
          <span>突发合并窗口</span>
          <select
            className="lm-input"
            value={draft.batchWindow}
            disabled={guest || !draft.enabled}
            onChange={(e) => patch({ batchWindow: e.target.value })}
          >
            {BATCH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <small>窗口内多条告警自动合为 1 张摘要卡片；瞬时抖动自动抵消</small>
        </label>

        <label className="lm-nt-field">
          <span>提示音冷却时间</span>
          <select
            className="lm-input"
            value={draft.soundCooldown}
            disabled={guest || !draft.enabled || draft.sound === 'silent'}
            onChange={(e) => patch({ soundCooldown: e.target.value })}
          >
            {COOLDOWN_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <small>
            {android ? '冷却期内后续通知自动静音，绝不连续叮咚轰炸' : '冷却期内后续弹窗自动静音，绝不连续叮咚轰炸'}
          </small>
        </label>
      </div>

      <div className="lm-nt-switch-row" style={{ opacity: draft.enabled ? 1 : 0.58 }}>
        <div>
          <strong>{android ? '服务恢复时发送提醒' : '服务恢复时发送弹窗'}</strong>
          <small>
            {android
              ? '默认静默推送并自动替换同告警的旧通知，避免恢复提醒频繁打扰。'
              : '默认静默推送并在 5 分钟后自动从通知中心收起，同时替换同告警的旧弹窗。'}
          </small>
        </div>
        <input
          type="checkbox"
          aria-label={android ? '服务恢复时发送提醒' : '服务恢复时发送弹窗'}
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
            <strong style={{ display: 'block', fontSize: 13 }}>夜间免打扰时段（Quiet Hours）</strong>
            <small style={{ fontSize: 11.5, color: 'var(--muted)' }}>
              按本机 24 小时制时间生效，支持跨午夜（如 23:00 至 08:00）
            </small>
          </span>
          <input
            type="checkbox"
            aria-label="启用夜间免打扰时段"
            checked={draft.quietEnabled}
            disabled={guest || !draft.enabled}
            onChange={(e) => patch({ quietEnabled: e.target.checked })}
          />
        </label>
        {draft.quietEnabled && (
          <div className="lm-nt-grid">
            <label className="lm-nt-field">
              <span>开始时间</span>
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
              <span>结束时间</span>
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
              <span>免打扰行为</span>
              <select
                className="lm-input"
                value={draft.quietMode}
                disabled={guest || !draft.enabled}
                onChange={(e) => patch({ quietMode: e.target.value as 'silent' | 'suppress' })}
              >
                <option value="silent">静默收入通知中心（不响铃）</option>
                <option value="suppress">直接跳过（仅记入日志）</option>
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, alignSelf: 'end', paddingBottom: 8, fontSize: 12.5 }}>
              <input
                type="checkbox"
                checked={draft.quietAllowCritical}
                disabled={guest || !draft.enabled}
                onChange={(e) => patch({ quietAllowCritical: e.target.checked })}
              />
              <span>严重（critical）告警例外提醒</span>
            </label>
          </div>
        )}
      </div>

      {!compact && (
        <div className="lm-nt-preview-wrap">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-2)' }}>
              {android ? 'Android 通知卡片实时预览' : 'Windows 桌面弹窗实时预览'}
            </span>
            <div className="lm-seg" role="group" aria-label="弹窗预览样例">
              <button type="button" aria-pressed={sample === 'critical'} onClick={() => setSample('critical')}>
                严重告警
              </button>
              <button type="button" aria-pressed={sample === 'batch'} onClick={() => setSample('batch')}>
                合并摘要
              </button>
              <button type="button" aria-pressed={sample === 'resolved'} onClick={() => setSample('resolved')}>
                恢复提醒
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
                  ? '已停用'
                  : previewMeta.audible
                    ? `轻响（冷却 ${draft.soundCooldown}）`
                    : '静音卡片'}
              </span>
              {draft.quietEnabled && (
                <span style={{ marginLeft: 'auto' }}>
                  免打扰 {draft.quietStart}–{draft.quietEnd}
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
              ? '正在保存…'
              : existing
                ? dirty
                  ? android
                    ? '保存通知设置'
                    : '保存弹窗设置'
                  : '已保存'
                : android
                  ? '启用并保存系统通知'
                  : '启用并保存桌面弹窗'}
          </button>
          <button
            type="button"
            className="lm-btn"
            disabled={testing || !existing || !draft.enabled}
            onClick={sendTest}
          >
            <Glyph name="bell" size={15} />
            {testing ? '发送中…' : android ? '发送测试通知' : '发送测试弹窗'}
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
              还原未保存修改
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
                  <td className="small">{item.reason || t('silencesManualReason')}</td>
                  <td className="small muted">
                    {clockHHMM(item.endsAt)}
                    {lang === 'en'
                      ? ` (${remainingText(item.endsAt, now(), t)})`
                      : `（${remainingText(item.endsAt, now(), t)}）`}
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
      aria-label="通知发送记录"
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 14.5 }}>最近发送记录</h3>
          <span className="count">{visible.length}</span>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="lm-seg" role="group" aria-label="记录状态筛选">
            {(
              [
                ['all', '全部'],
                ['ok', '已送达'],
                ['skip', '已跳过'],
                ['fail', '失败'],
              ] as const
            ).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {label}
              </button>
            ))}
          </div>
          <button type="button" className="lm-btn ghost small" onClick={resource.reload}>
            刷新
          </button>
        </div>
      </div>

      {resource.error ? (
        <p className="lm-note" data-tone="down" style={{ margin: 0 }}>
          {resource.error}
        </p>
      ) : visible.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          {resource.loading ? '正在读取发送记录…' : '暂无符合条件的通知发送记录。'}
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>告警</th>
                <th>渠道</th>
                <th>类型</th>
                <th>结果</th>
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
                      {entry.summary || entry.ruleId || entry.alertId}
                    </a>
                  </td>
                  <td className="small mono">{entry.notifierId}</td>
                  <td className="small muted">{entry.state === 'resolved' ? '恢复' : '触发'}</td>
                  <td className="small">
                    <span
                      className="lm-nc-pill"
                      data-tone={entry.skipped ? 'skip' : entry.ok ? 'ok' : 'fail'}
                    >
                      {entry.skipped ? '已跳过' : entry.ok ? '已送达' : '失败'}
                    </span>
                    {entry.statusCode ? <span className="muted"> HTTP {entry.statusCode}</span> : null}
                    {entry.error ? (
                      <span style={{ color: 'var(--down-ink)', marginLeft: 6 }}>{entry.error}</span>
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
