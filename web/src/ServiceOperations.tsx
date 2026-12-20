/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import { APIError } from './api'
import { type MessageKey, useI18n } from './i18n'
import { timestamp } from './model'
import { localizeServiceOpsText } from './monitor-text'
import { useApp, useResource } from './state'
import { Empty, ErrorNotice, Modal, Panel } from './ui'
import './operations.css'

type Grant = { id: string; service: string }
type Policy = { enabled: boolean; version: string; services: Grant[]; reason: string }
type Record = {
  requestId: string
  collectorId: string
  service: string
  state: string
  message: string
  startedAt: number
  finishedAt: number
}
type Review = { grant: Grant; version: string; requestId: string }
const stateKeys: { [key: string]: MessageKey } = {
  running: 'vw_svcOpsStateRunning',
  succeeded: 'vw_svcOpsStateSucceeded',
  failed: 'vw_svcOpsStateFailed',
  denied: 'vw_svcOpsStateDenied',
  unknown: 'vw_svcOpsStateUnknown',
}
function storageKey(collector: string) {
  return 'lgmon-operation:' + collector
}
function lastRequest(collector: string) {
  try {
    return sessionStorage.getItem(storageKey(collector)) || ''
  } catch {
    return ''
  }
}
function newRequestId() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
}

export function ServiceOperations({ collector, hostname }: { collector: string; hostname: string }) {
  const { api, scope } = useApp()
  const { lang, t } = useI18n()
  const [revision, setRevision] = useState(0)
  const policy = useResource(
    (signal) =>
      api.request<Policy>('/collectors/' + encodeURIComponent(collector) + '/operations', { signal }),
    [api, collector, revision],
    collector,
  )
  const [review, setReview] = useState<Review>(),
    [reason, setReason] = useState(''),
    [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [record, setRecord] = useState<Record>()
  const [requestId, setRequestId] = useState(() => lastRequest(collector))
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    setReview(undefined)
    setRecord(undefined)
    setRequestId(lastRequest(collector))
    setError('')
    setBusy(false)
    return () => pending.current?.abort()
  }, [api, collector])
  const open = (grant: Grant) => {
    if (scope !== 'admin' || !policy.value?.enabled || busy) return
    try {
      setReview({ grant: { ...grant }, version: policy.value.version, requestId: newRequestId() })
      setConfirmed(false)
      setReason('')
      setError('')
    } catch {
      setError(t('vw_svcOpsGenIdFailed'))
    }
  }
  const query = async () => {
    if (!/^[a-f0-9]{32}$/.test(requestId)) {
      setError(t('vw_svcOpsInvalidId'))
      return
    }
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await api.request<Record>('/operations/' + encodeURIComponent(requestId), {
        signal: controller.signal,
      })
      if (!controller.signal.aborted) setRecord(result)
    } catch (err) {
      if (!controller.signal.aborted)
        setError(err instanceof Error ? err.message : t('vw_svcOpsLoadFailed'))
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const execute = async () => {
    if (
      !review ||
      !confirmed ||
      !reason.trim() ||
      Array.from(reason).length > 200 ||
      scope !== 'admin' ||
      busy
    )
      return
    const selected = review
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setRequestId(selected.requestId)
    setRecord(undefined)
    setBusy(true)
    setError('')
    try {
      sessionStorage.setItem(storageKey(collector), selected.requestId)
    } catch {
      /* The visible request ID remains available for manual copying. */
    }
    try {
      const result = await api.request<Record>(
        '/collectors/' + encodeURIComponent(collector) + '/operations',
        {
          method: 'POST',
          signal: controller.signal,
          body: JSON.stringify({
            requestId: selected.requestId,
            grantId: selected.grant.id,
            version: selected.version,
            reason,
            confirmed: true,
          }),
        },
      )
      if (!controller.signal.aborted) {
        setRecord(result)
        setReview(undefined)
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : t('vw_svcOpsUnconfirmed'))
        if (err instanceof APIError && err.status === 409) setRevision((value) => value + 1)
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return (
    <Panel
      title={t('vw_svcOpsTitle')}
      extra={
        <button className="button" disabled={busy} onClick={() => setRevision((value) => value + 1)}>
          {t('vw_svcOpsRefreshGrant')}
        </button>
      }
    >
      <div className="operation-body">
        <p className="small muted">{t('vw_svcOpsIntro')}</p>
        {policy.error ? (
          <p className="muted">{policy.error}</p>
        ) : policy.value?.enabled ? (
          <>
            <p>{localizeServiceOpsText(policy.value.reason, lang, t)}</p>
            <div className="app-list">
              {policy.value.services.map((grant) => (
                <article key={grant.id}>
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ overflowWrap: 'anywhere' }}>{grant.service}</strong>
                    <p className="small muted">{t('vw_svcOpsExactRestartHint')}</p>
                  </div>
                  <button className="button" disabled={scope !== 'admin' || busy} onClick={() => open(grant)}>
                    {t('vw_svcOpsPrepareRestart', { service: grant.service })}
                  </button>
                </article>
              ))}
            </div>
          </>
        ) : (
          <Empty
            title={
              policy.loading
                ? t('vw_svcOpsLoadingGrant')
                : localizeServiceOpsText(policy.value?.reason, lang, t) || t('vw_svcOpsDisabledDefault')
            }
          />
        )}
        <ErrorNotice message={review ? '' : error} />
        {record && (
          <div role="status">
            <strong>{stateKeys[record.state] ? t(stateKeys[record.state]) : t('vw_svcOpsStateInvalid')}</strong>
            <p>
              {record.service} · {localizeServiceOpsText(record.message, lang, t)}
            </p>
            <p className="small muted">
              {t('vw_svcOpsRegisteredAt', { time: timestamp(record.startedAt, lang, t) })}
              {record.finishedAt > 0 && t('vw_svcOpsFinishedAt', { time: timestamp(record.finishedAt, lang, t) })}
            </p>
          </div>
        )}
        <label className="operation-field">
          {t('vw_svcOpsOrigRequestId')}
          <input
            aria-label={t('vw_svcOpsRequestIdAria')}
            className="mono"
            value={requestId}
            disabled={busy}
            onChange={(event) => {
              setRequestId(event.target.value)
              setRecord(undefined)
            }}
          />
        </label>
        <button className="button" disabled={busy || !requestId} onClick={() => void query()}>
          {t('vw_svcOpsQueryResult')}
        </button>
        {busy && <p role="status">{t('vw_svcOpsWaitingNote')}</p>}
        {scope !== 'admin' && <p className="small muted">{t('vw_svcOpsReadOnlyNote')}</p>}
      </div>
      {review && (
        <Modal title={t('vw_svcOpsConfirmModalTitle')} close={() => setReview(undefined)}>
          <div className="operation-body operation-review">
            <p>
              {t('vw_svcOpsHostLabel')}
              <strong>{hostname}</strong>
            </p>
            <p>
              {t('vw_svcOpsExactServiceLabel')}
              <strong>{review.grant.service}</strong>
            </p>
            <p>{t('vw_svcOpsInterruptWarning')}</p>
            <p className="small mono" style={{ overflowWrap: 'anywhere' }}>
              {t('vw_svcOpsRequestIdLine', { id: review.requestId })}
            </p>
            <label className="operation-field">
              {t('vw_svcOpsReasonLabel')}
              <textarea
                aria-label={t('vw_svcOpsReasonAria')}
                value={reason}
                disabled={busy}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            <label className="operation-confirm">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={busy}
                onChange={(event) => setConfirmed(event.target.checked)}
              />
              {t('vw_svcOpsConfirmCheck')}
            </label>
            <ErrorNotice message={error} />
            <button
              className="button primary"
              disabled={
                busy || !confirmed || !reason.trim() || Array.from(reason).length > 200 || scope !== 'admin'
              }
              onClick={() => void execute()}
            >
              {busy ? t('vw_svcOpsWaitingBtn') : t('vw_svcOpsExecuteBtn')}
            </button>
          </div>
        </Modal>
      )}
    </Panel>
  )
}
