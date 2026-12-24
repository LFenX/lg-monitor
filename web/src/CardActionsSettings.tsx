/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import { useI18n } from './i18n'
import type { SettingsMessageKey } from './locales/zh-settings'
import { useAppEnv } from './state'
import type { Notifier } from './types'
import { Empty, ErrorNotice, Panel } from './ui'
import { ReadOnlyNote } from './access'

type Status = { notifier: string; app: string; enabled: boolean; state: string; updatedAt: number }
const stateKeys: Record<string, SettingsMessageKey> = {
  disabled: 'st_caStateDisabled',
  waiting: 'st_caStateWaiting',
  connecting: 'st_caStateConnecting',
  connected: 'st_caStateConnected',
  reconnecting: 'st_caStateReconnecting',
  error: 'st_caStateError',
  disconnected: 'st_caStateDisconnected',
  stopped: 'st_caStateStopped',
}

export function CardActionsSettings({ channels }: { channels: Notifier[] }) {
  const { api, scope, refresh } = useAppEnv()
  const { t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t
  const available = channels.filter((channel) => channel.type === 'feishu_app' && !channel.openId)
  const [selected, setSelected] = useState(''),
    [revision, setRevision] = useState(0)
  const id = available.some((channel) => channel.id === selected) ? selected : available[0]?.id || ''
  const [status, setStatus] = useState<Status>(),
    [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef<AbortController | undefined>(undefined)
  useEffect(
    () => () => {
      saving.current?.abort()
    },
    [api, id],
  )
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let staleWhileHidden = false
    if (busy) return () => controller.abort()
    setStatus(undefined)
    setError('')
    const schedule = () => {
      if (controller.signal.aborted) return
      timer = setTimeout(() => {
        if (document.hidden) {
          staleWhileHidden = true
          return
        }
        void load()
      }, 5000)
    }
    const load = async () => {
      try {
        const result = await api.request<Status>('/notifiers/' + encodeURIComponent(id) + '/card-actions', {
          signal: controller.signal,
        })
        if (!controller.signal.aborted) {
          setStatus(result)
          setError('')
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : tRef.current('st_caErrLoad'))
      } finally {
        if (!controller.signal.aborted) schedule()
      }
    }
    const onVisibility = () => {
      if (!document.hidden && staleWhileHidden) {
        staleWhileHidden = false
        clearTimeout(timer)
        void load()
      }
    }
    if (id) {
      document.addEventListener('visibilitychange', onVisibility)
      void load()
    }
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [api, id, revision, busy])
  const save = async () => {
    if (!status || scope !== 'admin' || busy) return
    const controller = new AbortController()
    saving.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await api.request<Status>('/notifiers/' + encodeURIComponent(id) + '/card-actions', {
        method: 'PUT',
        signal: controller.signal,
        body: JSON.stringify({ enabled: !status.enabled }),
      })
      if (!controller.signal.aborted) {
        setStatus(result)
        refresh()
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t('st_caErrSave'))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <Panel title={t('st_caTitle')}>
      <div className="form-body">
        <p>{t('st_caDesc')}</p>
        <p className="small muted">{t('st_caSetupHint')}</p>
        {available.length ? (
          <>
            <label>
              {t('st_caGroupLabel')}
              <select
                aria-label={t('st_caGroupAria')}
                value={id}
                disabled={busy}
                onChange={(event) => setSelected(event.target.value)}
              >
                {available.map((channel) => (
                  <option key={channel.id} value={channel.id}>
                    {channel.chatName || channel.id}
                  </option>
                ))}
              </select>
            </label>
            <p role="status">
              {status?.notifier === id
                ? (status.enabled ? t('st_caAuthorizedPrefix') : '') +
                  t(stateKeys[status.state] || 'st_caStateUnknown')
                : t('st_caLoadingStatus')}
            </p>
            <ErrorNotice message={error} />
            <div className="actions">
              <button
                className="button"
                disabled={scope !== 'admin' || busy || !status || !!error}
                onClick={() => void save()}
              >
                {busy ? t('st_caSaving') : status?.enabled ? t('st_caRevokeBtn') : t('st_caEnableBtn')}
              </button>
              <button className="button" disabled={busy} onClick={() => setRevision((value) => value + 1)}>
                {t('st_caRefreshBtn')}
              </button>
            </div>
            <ReadOnlyNote need="admin" what={t('st_caReadOnlyWhat')} />
          </>
        ) : (
          <Empty title={t('st_caEmptyTitle')} />
        )}
      </div>
    </Panel>
  )
}
