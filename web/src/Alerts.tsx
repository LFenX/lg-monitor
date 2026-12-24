/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildCSV, downloadText, safeFilename } from './export'
import { type Lang, type Translate, useI18n } from './i18n'
import { getLocaleOption } from './locales/meta'
import { hostLink, targetLink, timestamp, title } from './model'
import { localizeReason } from './monitor-text'
import { useAppEnv, useAppLive, useResource } from './state'
import { useToast } from './toast'
import { Badge, Empty, ErrorNotice, Modal, Panel, Range } from './ui'
import type { Alert, AlertEvents } from './types'
import { ReadOnlyNote } from './access'
import { durationText } from './Incidents'
import { ActiveSilencesPanel } from './NotificationControls'

const HOUR_MS = 3600_000
const DAY_MS = 24 * HOUR_MS
const MINUTE_MS = 60_000
const FIVE_MINUTES_MS = 5 * MINUTE_MS

/* Floors relative `since` timestamps to stable buckets (60s for <=24h, 5m for >24h) so ETag caches hit. */
export function quantizeAlertSince(nowMs: number, spanMs: number): number {
  const bucket = spanMs <= DAY_MS ? MINUTE_MS : FIVE_MINUTES_MS
  return Math.floor((nowMs - spanMs) / bucket) * bucket
}

export function Alerts() {
  const { api, scope, now, refresh } = useAppEnv()
  const { data, version } = useAppLive()
  const { lang, t } = useI18n()
  const toast = useToast()
  const [state, setState] = useState('firing'),
    [severity, setSeverity] = useState(''),
    [collector, setCollector] = useState(''),
    [search, setSearch] = useState(''),
    [hours, setHours] = useState(24)
  const [busy, setBusy] = useState(''),
    [bulkBusy, setBulkBusy] = useState(false),
    [selectedIds, setSelectedIds] = useState<string[]>([]),
    [error, setError] = useState(''),
    [silence, setSilence] = useState<Alert>()
  const [detail, setDetail] = useState<Alert>()
  const [optimisticAcked, setOptimisticAcked] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    setOptimisticAcked((prev) => (prev.size > 0 ? new Set() : prev))
  }, [data?.alerts])
  const firingKey = (data?.alerts || []).map((item) => item.id).join(',')
  const liveTick = state === 'firing' || state === 'pending' ? version : Math.floor(version / 12)
  const reuseFiring = state === 'firing' && data !== undefined
  const resource = useResource(
    (signal) =>
      reuseFiring
        ? Promise.resolve(data.alerts)
        : api.request<Alert[]>(
            '/alerts?state=' +
              state +
              (state === 'firing' || state === 'pending'
                ? ''
                : '&since=' + quantizeAlertSince(now(), hours * HOUR_MS)),
            { signal },
          ),
    [api, state, hours, liveTick, firingKey, reuseFiring],
    state + ':' + hours,
    { cacheKey: state === 'firing' ? '' : 'alerts:' + state + ':' + hours },
  )
  const collectorNameById = useMemo(
    () => new Map((data?.collectors || []).map((host) => [host.id, host.hostname || host.id])),
    [data?.collectors],
  )
  const defTitleById = useMemo(() => {
    const map = new Map<string, string>()
    for (const def of data?.definitions || []) {
      map.set(def.id, def.name || def.id)
    }
    return map
  }, [data?.definitions])
  const editable = scope === 'config' || scope === 'admin'
  // Nothing firing with no filter narrowing it: that's good news, not a filter to adjust.
  const quiet = state === 'firing' && !severity && !collector && !search
  const sourceAlerts = reuseFiring ? data.alerts : resource.value || []
  const qLower = search.toLowerCase()
  const alerts = useMemo(
    () =>
      sourceAlerts
        .map((alert) =>
          optimisticAcked.has(alert.id) && !alert.acknowledgedAt ? { ...alert, acknowledgedAt: now() } : alert,
        )
        .filter(
          (alert) =>
            (!severity || alert.severity === severity) &&
            (!collector || alert.collectorId === collector) &&
            (!qLower ||
              [
                alert.summary,
                localizeReason(alert.summary, lang, t),
                alert.targetId,
                defTitleById.get(alert.targetId) || alert.targetId,
              ]
                .join(' ')
                .toLowerCase()
                .includes(qLower)),
        ),
    [sourceAlerts, optimisticAcked, now, severity, collector, qLower, defTitleById, lang, t],
  )
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const visibleSelected = useMemo(
    () => alerts.filter((a) => selectedSet.has(a.id)),
    [alerts, selectedSet],
  )
  const unackedFiring = useMemo(
    () => alerts.filter((a) => a.state === 'firing' && !a.acknowledgedAt),
    [alerts],
  )
  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  const allChecked = alerts.length > 0 && visibleSelected.length === alerts.length
  const toggleAll = () => setSelectedIds(allChecked ? [] : alerts.map((a) => a.id))

  const ack = async (alert: Alert) => {
    setBusy(alert.id)
    setError('')
    setOptimisticAcked((prev) => new Set(prev).add(alert.id))
    try {
      await api.request('/alerts/' + encodeURIComponent(alert.id) + '/ack', { method: 'POST' })
      toast.success(t('alertsAckSuccess'), localizeReason(alert.summary, lang, t) || alert.ruleId)
      refresh()
    } catch (err) {
      setOptimisticAcked((prev) => {
        const next = new Set(prev)
        next.delete(alert.id)
        return next
      })
      setError(err instanceof Error ? err.message : t('alertsAckFailed'))
    } finally {
      setBusy('')
    }
  }
  const bulkAck = async (list: Alert[]) => {
    const targets = list.filter((a) => a.state === 'firing' && !a.acknowledgedAt)
    if (!targets.length) {
      toast.info(t('alertsBulkAckNone'))
      return
    }
    setBulkBusy(true)
    setError('')
    setOptimisticAcked((prev) => {
      const next = new Set(prev)
      for (const a of targets) next.add(a.id)
      return next
    })
    const settled = await Promise.allSettled(
      targets.map((a) => api.request('/alerts/' + encodeURIComponent(a.id) + '/ack', { method: 'POST' })),
    )
    const failedIds = new Set<string>()
    settled.forEach((r, idx) => {
      if (r.status === 'rejected') failedIds.add(targets[idx].id)
    })
    if (failedIds.size > 0) {
      setOptimisticAcked((prev) => {
        const next = new Set(prev)
        for (const id of failedIds) next.delete(id)
        return next
      })
    }
    const okCount = targets.length - failedIds.size
    const failCount = failedIds.size
    setSelectedIds([])
    setBulkBusy(false)
    if (okCount > 0)
      toast.success(
        t('alertsBulkAckDone', { count: okCount }),
        failCount ? t('alertsBulkAckPartialFail', { count: failCount }) : undefined,
      )
    else setError(t('alertsBulkAckFailed'))
    refresh()
  }
  const bulkSilence = async (list: Alert[]) => {
    const uniqueRules = [...new Set(list.map((a) => a.ruleId).filter(Boolean))]
    if (!uniqueRules.length) return
    setBulkBusy(true)
    setError('')
    const settled = await Promise.allSettled(
      uniqueRules.map((rule) =>
        api.request('/silences', {
          method: 'POST',
          body: JSON.stringify({ rule, for: '1h', reason: t('alertsBulkSilenceReason') }),
        }),
      ),
    )
    const okCount = settled.filter((r) => r.status === 'fulfilled').length
    setSelectedIds([])
    setBulkBusy(false)
    if (okCount > 0) toast.success(t('alertsBulkSilenceDone', { count: okCount }))
    else setError(t('alertsBulkSilenceFailed'))
    refresh()
  }
  const exportCSV = () => {
    const csv = buildCSV(
      [
        'ID',
        t('sh_csvRule'),
        t('sh_csvSeverity'),
        t('sh_csvState'),
        t('sh_csvHost'),
        t('sh_csvTarget'),
        t('sh_csvSummary'),
        t('sh_csvStartedAt'),
        t('sh_csvResolvedAt'),
        t('sh_csvAcknowledged'),
      ],
      alerts.map((a) => [
        a.id,
        a.ruleId,
        a.severity,
        a.state,
        a.collectorId,
        a.targetId,
        localizeReason(a.summary, lang, t),
        new Date(a.startedAt).toISOString(),
        a.resolvedAt > 0 ? new Date(a.resolvedAt).toISOString() : '',
        a.acknowledgedAt ? t('yes') : t('no'),
      ]),
    )
    downloadText(safeFilename('alerts-' + state, 'csv'), csv, 'text/csv;charset=utf-8')
    toast.success(t('alertsExportCsvDone'))
  }
  const exportJSON = () => {
    downloadText(
      safeFilename('alerts-' + state, 'json'),
      JSON.stringify(alerts, null, 2),
      'application/json;charset=utf-8',
    )
    toast.success(t('alertsExportJsonDone'))
  }
  const currentNow = now()
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">ALERTS</p>
          <h1>{t('alertsTitle')}</h1>
          <p className="muted">{t('alertsLead')}</p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {(state === 'resolved' || state === 'all') && <Range hours={hours} change={setHours} />}
          {editable && unackedFiring.length >= 2 && (
            <button
              type="button"
              className="button small-button"
              disabled={bulkBusy}
              onClick={() => void bulkAck(unackedFiring)}
            >
              {t('alertsAckAllBtn', { count: unackedFiring.length })}
            </button>
          )}
          {alerts.length > 0 && (
            <>
              <button type="button" className="button small-button" onClick={exportCSV}>
                {t('serviceExportCsv')}
              </button>
              <button type="button" className="button small-button" onClick={exportJSON}>
                JSON
              </button>
            </>
          )}
        </div>
      </div>
      <ReadOnlyNote what={t('alertsReadOnlyWhat')} />
      <ErrorNotice message={resource.error || error} />
      <div className="filters">
        <label>
          <span>{t('alertsState')}</span>
          <select value={state} onChange={(event) => setState(event.target.value)}>
            <option value="firing">{t('alertsStateFiring')}</option>
            <option value="pending">{t('alertsStatePending')}</option>
            <option value="resolved">{t('alertsStateResolved')}</option>
            <option value="all">{t('alertsStateAll')}</option>
          </select>
        </label>
        <label>
          <span>{t('alertsSeverity')}</span>
          <select value={severity} onChange={(event) => setSeverity(event.target.value)}>
            <option value="">{t('alertsSeverityAll')}</option>
            <option value="critical">{t('alertsSeverityCritical')}</option>
            <option value="warning">{t('alertsSeverityWarning')}</option>
            <option value="info">{t('alertsSeverityInfo')}</option>
          </select>
        </label>
        <label>
          <span>{t('alertsHost')}</span>
          <select value={collector} onChange={(event) => setCollector(event.target.value)}>
            <option value="">{t('alertsHostAll')}</option>
            {data?.collectors.map((host) => (
              <option key={host.id} value={host.id}>
                {host.hostname || host.id}
              </option>
            ))}
          </select>
        </label>
        <label className="search">
          <span className="sr-only">{t('alertsSearchPlaceholder')}</span>
          <input
            type="search"
            value={search}
            placeholder={t('alertsSearchPlaceholder')}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
      </div>
      <Panel
        title={t('alertsTableTitle')}
        extra={
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {editable && visibleSelected.length > 0 && (
              <>
                <span className="small muted">{t('alertsSelectedCount', { count: visibleSelected.length })}</span>
                <button
                  type="button"
                  className="button small-button"
                  disabled={bulkBusy}
                  onClick={() => void bulkAck(visibleSelected)}
                >
                  {t('alertsBulkAckBtn')}
                </button>
                <button
                  type="button"
                  className="button small-button"
                  disabled={bulkBusy}
                  onClick={() => void bulkSilence(visibleSelected)}
                >
                  {t('alertsBulkSilenceBtn')}
                </button>
                <button
                  type="button"
                  className="button small-button"
                  disabled={bulkBusy}
                  onClick={() => setSelectedIds([])}
                >
                  {t('alertsClearSelect')}
                </button>
              </>
            )}
            <span className="count">{alerts.length}</span>
          </div>
        }
      >
        {alerts.length ? (
          <div className="table-scroll">
            <table className="alerts-table">
              <thead>
                <tr>
                  {editable && (
                    <th style={{ width: 32 }}>
                      <input
                        type="checkbox"
                        aria-label={t('alertsSelectAllAria')}
                        checked={allChecked}
                        onChange={toggleAll}
                      />
                    </th>
                  )}
                  <th>{t('alertsColAlert')}</th>
                  <th>{t('alertsColHostTarget')}</th>
                  <th>{t('alertsColState')}</th>
                  <th>{t('alertsColTime')}</th>
                  <th>{t('alertsColActions')}</th>
                </tr>
              </thead>
              <tbody>
                {alerts.map((alert) => {
                  const summaryText = alert.summary
                    ? localizeReason(alert.summary, lang, t)
                    : t('alertsDefaultSummary')
                  return (
                    <tr key={alert.id}>
                      {editable && (
                        <td>
                          <input
                            type="checkbox"
                            aria-label={t('alertsSelectOneAria', { name: alert.summary ? summaryText : alert.id })}
                            checked={selectedSet.has(alert.id)}
                            onChange={() => toggleSelect(alert.id)}
                          />
                        </td>
                      )}
                      <td>
                        <Badge state={alert.severity} />
                        <p className="strong alert-summary">{summaryText}</p>
                        <span className="muted small">
                          {alert.ruleId}
                          {alert.flapping ? t('alertsFlappingMerged') : ''}
                        </span>
                      </td>
                      <td>
                        <a href={hostLink(alert.collectorId)}>
                          {collectorNameById.get(alert.collectorId) || alert.collectorId}
                        </a>
                        <p className="small">
                          <a className="muted" href={targetLink(alert.collectorId, alert.targetId)}>
                            {defTitleById.get(alert.targetId) || alert.targetId}
                          </a>
                        </p>
                      </td>
                      <td>
                        <Badge state={alert.state} />
                        {!!alert.acknowledgedAt && <p className="positive small">{t('alertsAcked')}</p>}
                      </td>
                      <td className="muted small">
                        {timestamp(alert.startedAt, lang, t)}
                        {alert.resolvedAt > 0 ? (
                          <p>
                            {t('alertsResolvedLine', {
                              time: timestamp(alert.resolvedAt, lang, t),
                              duration: durationText(alert.resolvedAt - alert.startedAt, lang, t),
                            })}
                          </p>
                        ) : currentNow > alert.startedAt ? (
                          <p>
                            {t('alertsDurationOngoing', {
                              duration: durationText(currentNow - alert.startedAt, lang, t),
                            })}
                          </p>
                        ) : null}
                      </td>
                      <td>
                        <div className="row-actions">
                          <a
                            className="button small-button"
                            href={'#/alerts/' + encodeURIComponent(alert.id) + '/diagnostics'}
                          >
                            {t('alertsBtnDiag')}
                          </a>
                          <button className="button small-button" onClick={() => setDetail(alert)}>
                            {t('alertsBtnEvents')}
                          </button>
                          <button
                            className="button small-button"
                            disabled={
                              !editable ||
                              busy === alert.id ||
                              alert.state !== 'firing' ||
                              !!alert.acknowledgedAt
                            }
                            onClick={() => void ack(alert)}
                          >
                            {busy === alert.id
                              ? t('alertsBtnBusy')
                              : alert.acknowledgedAt
                                ? t('alertsAcked')
                                : t('alertsBtnAck')}
                          </button>
                          <button
                            className="button small-button"
                            disabled={!editable}
                            onClick={() => {
                              setError('')
                              setSilence(alert)
                            }}
                          >
                            {t('alertsBtnSilence')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={
              resource.loading
                ? t('alertsEmptyLoading')
                : quiet
                  ? t('alertsEmptyQuietTitle')
                  : t('alertsEmptyFilteredTitle')
            }
          >
            {quiet ? t('alertsEmptyQuietHint') : t('alertsEmptyFilteredHint')}
          </Empty>
        )}
      </Panel>
      <div style={{ margin: '14px 0' }}>
        <ActiveSilencesPanel hideWhenEmpty />
      </div>
      {state === 'firing' && (
        <AlertHistory
          open={setDetail}
          severity={severity}
          collector={collector}
          search={search}
        />
      )}
      {detail && <AlertEventDetails key={detail.id} alert={detail} close={() => setDetail(undefined)} />}
      {silence && (
        <Silence
          alert={silence}
          close={() => setSilence(undefined)}
          complete={() => {
            setSilence(undefined)
            toast.success(t('alertsSilenceToast'))
            refresh()
          }}
        />
      )}
    </>
  )
}

function dayLabel(ts: number, now: number, lang: Lang, t: Translate) {
  const day = new Date(ts),
    today = new Date(now)
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diff = Math.round((start(today) - start(day)) / 86400000)
  if (diff === 0) return t('aiToday')
  if (diff === 1) return t('aiYesterday')
  return day.toLocaleDateString(getLocaleOption(lang).intlLocale, { month: 'short', day: 'numeric' })
}

function clock(ts: number) {
  const date = new Date(ts)
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}

/*
 * Alerts that already ended stay readable: by day, newest first, how long each lasted. The page opens on what is
 * firing now, and this history sits right under it instead of behind a filter.
 */
export function AlertHistory({
  open,
  severity = '',
  collector = '',
  search = '',
}: {
  open: (alert: Alert) => void
  severity?: string
  collector?: string
  search?: string
}) {
  const { api, now } = useAppEnv()
  const { data, version } = useAppLive()
  const { lang, t } = useI18n()
  const historyRanges = [
    { days: 1, label: t('period24h') },
    { days: 7, label: t('period7d') },
    { days: 30, label: t('period30d') },
  ]
  const [days, setDays] = useState(7)
  const firingKey = (data?.alerts || []).map((item) => item.id).join(',')
  const historyTick = Math.floor(version / 12)
  const resource = useResource(
    (signal) =>
      api.request<Alert[]>('/alerts?state=resolved&since=' + quantizeAlertSince(now(), days * DAY_MS), {
        signal,
      }),
    [api, days, historyTick, firingKey],
    String(days),
    { cacheKey: 'alert-history:' + days },
  )
  const q = search.trim().toLowerCase()
  const items = [...(resource.value || [])]
    .filter(
      (alert) =>
        (!severity || alert.severity === severity) &&
        (!collector || alert.collectorId === collector) &&
        (!q ||
          [
            alert.summary,
            localizeReason(alert.summary, lang, t),
            alert.targetId,
            alert.ruleId,
            title(data?.definitions || [], alert.targetId, lang, t),
          ]
            .join(' ')
            .toLowerCase()
            .includes(q)),
    )
    .sort((a, b) => b.startedAt - a.startedAt)
  const groups: { label: string; items: Alert[] }[] = []
  for (const alert of items) {
    const label = dayLabel(alert.startedAt, now(), lang, t)
    const group = groups[groups.length - 1]
    if (group?.label === label) group.items.push(alert)
    else groups.push({ label, items: [alert] })
  }
  return (
    <section className="lm-history" aria-label={t('alertsHistoryTitle')}>
      <header>
        <div>
          <h2>{t('alertsHistoryTitle')}</h2>
          <p className="muted small">{t('alertsHistoryLead')}</p>
        </div>
        <div className="lm-seg" role="group" aria-label={t('alertsHistoryRangeAria')}>
          {historyRanges.map((range) => (
            <button key={range.days} aria-pressed={days === range.days} onClick={() => setDays(range.days)}>
              {range.label}
            </button>
          ))}
        </div>
      </header>
      {groups.length ? (
        groups.map((group) => (
          <div className="lm-history-day" key={group.label}>
            <h3>
              {group.label}
              <small>{t('alertsHistoryCount', { count: group.items.length })}</small>
            </h3>
            <ol>
              {group.items.map((alert) => (
                <li key={alert.id} data-severity={alert.severity}>
                  <button onClick={() => open(alert)}>
                    <span className="lm-history-time">
                      {clock(alert.startedAt)}
                      {alert.resolvedAt > 0 && <small>→ {clock(alert.resolvedAt)}</small>}
                    </span>
                    <i aria-hidden="true" />
                    <span className="lm-history-text">
                      <b>
                        {alert.summary ? localizeReason(alert.summary, lang, t) : t('alertsDefaultSummary')}
                      </b>
                      <small>
                        {title(data?.definitions || [], alert.targetId, lang, t)}
                        {alert.resolvedAt > 0 &&
                          t('alertsHistoryDuration', {
                            duration: durationText(alert.resolvedAt - alert.startedAt, lang, t),
                          })}
                        {alert.acknowledgedAt ? t('alertsHistoryAcked') : ''}
                      </small>
                    </span>
                    <Badge state={alert.severity} />
                  </button>
                </li>
              ))}
            </ol>
          </div>
        ))
      ) : (
        <p className="muted small lm-history-empty">
          {resource.loading
            ? t('alertsHistoryLoading')
            : resource.error ||
              t('alertsHistoryEmpty', {
                range: historyRanges.find((range) => range.days === days)?.label || '',
              })}
        </p>
      )}
    </section>
  )
}

export function AlertEventDetails({ alert, close }: { alert: Alert; close: () => void }) {
  const { api } = useAppEnv()
  const { lang, t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t
  const [page, setPage] = useState<AlertEvents>(),
    [busy, setBusy] = useState(true),
    [error, setError] = useState('')
  const pending = useRef<AbortController | undefined>(undefined)
  const load = useCallback(
    async (cursor?: string) => {
      pending.current?.abort()
      const controller = new AbortController()
      pending.current = controller
      setBusy(true)
      setError('')
      try {
        const result = await api.request<AlertEvents>(
          '/alerts/' +
            encodeURIComponent(alert.id) +
            '/events' +
            (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
          { signal: controller.signal },
        )
        if (!controller.signal.aborted)
          setPage((previous) => ({
            ...result,
            events: cursor ? [...(previous?.events || []), ...result.events] : result.events,
          }))
      } catch (err) {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : tRef.current('alertsEventsLoadFailed'))
      } finally {
        if (!controller.signal.aborted) setBusy(false)
      }
    },
    [api, alert.id],
  )
  useEffect(() => {
    void load()
    return () => pending.current?.abort()
  }, [load])
  return (
    <Modal title={t('alertsEventsTitle')} close={close}>
      <p className="strong">{alert.summary ? localizeReason(alert.summary, lang, t) : ''}</p>
      <p className="muted small">
        {alert.collectorId} / {alert.targetId}
      </p>
      <div className="row-actions">
        <button className="button small-button" disabled={busy} onClick={() => void load()}>
          {t('alertsEventsRefresh')}
        </button>
        <span className="muted small">{t('alertsEventsLoaded', { count: page?.events.length || 0 })}</span>
      </div>
      <ErrorNotice message={error} />
      {page?.from !== null && page?.from !== undefined && (
        <p className="muted small">
          {t('alertsEventsWindow', {
            from: timestamp(page.from, lang, t),
            to: timestamp(page.to!, lang, t),
          })}
        </p>
      )}
      {!page && busy && <p role="status">{t('alertsEventsLoading')}</p>}
      {page && page.from === null && <p className="muted">{t('alertsEventsNoWindow')}</p>}
      {page && page.from !== null && !page.events.length && <p className="muted">{t('alertsEventsNone')}</p>}
      <div className="eventlog-list">
        {page?.events.map((event) => (
          <article className="eventlog-entry" key={event.ts + ':' + event.channel + ':' + event.recordId}>
            <p className="strong">
              {event.provider} · {event.eventId}
            </p>
            <p className="muted small">
              {t('alertsEventsMeta', {
                time: timestamp(event.ts, lang, t),
                channel: event.channel,
                recordId: event.recordId,
                level: event.level,
              })}
            </p>
            {event.subject && <p className="small">{event.subject}</p>}
            <p className="eventlog-message">{event.message || t('alertsEventsNoMessage')}</p>
          </article>
        ))}
      </div>
      {page?.nextCursor && (
        <button className="button" disabled={busy} onClick={() => void load(page.nextCursor!)}>
          {busy ? t('alertsEventsLoadingMore') : t('alertsEventsLoadMore')}
        </button>
      )}
    </Modal>
  )
}

function Silence({ alert, close, complete }: { alert: Alert; close: () => void; complete: () => void }) {
  const { api } = useAppEnv(),
    { t } = useI18n(),
    [duration, setDuration] = useState('1h'),
    [custom, setCustom] = useState('2h'),
    [reason, setReason] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const effectiveDuration = duration === 'custom' ? custom.trim() : duration
  return (
    <Modal title={t('silenceModalTitle')} close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!effectiveDuration) {
            setError(t('silenceDurationInvalid'))
            return
          }
          setBusy(true)
          setError('')
          void api
            .request('/silences', {
              method: 'POST',
              body: JSON.stringify({
                rule: alert.ruleId,
                for: effectiveDuration,
                reason: reason.trim() || undefined,
              }),
            })
            .then(complete)
            .catch((err: unknown) => setError(err instanceof Error ? err.message : t('serviceSilenceFailed')))
            .finally(() => setBusy(false))
        }}
      >
        <p className="muted">
          {t('silenceRulePrefix')}
          <strong>{alert.ruleId}</strong>
          {t('silenceRuleSuffix')}
        </p>
        <ErrorNotice message={error} />
        <label className="field">
          {t('silenceDurationLabel')}
          <select value={duration} onChange={(event) => setDuration(event.target.value)}>
            <option value="15m">{t('silenceOpt15m')}</option>
            <option value="30m">{t('silenceOpt30m')}</option>
            <option value="1h">{t('silenceOpt1h')}</option>
            <option value="4h">{t('silenceOpt4h')}</option>
            <option value="12h">{t('silenceOpt12h')}</option>
            <option value="24h">{t('silenceOpt24h')}</option>
            <option value="custom">{t('silenceOptCustom')}</option>
          </select>
        </label>
        {duration === 'custom' && (
          <label className="field">
            {t('silenceCustomLabel')}
            <input
              value={custom}
              maxLength={32}
              onChange={(event) => setCustom(event.target.value)}
              placeholder={t('silenceCustomPlaceholder')}
            />
          </label>
        )}
        <label className="field">
          {t('silenceReasonLabel')}
          <input
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
            placeholder={t('silenceReasonPlaceholder')}
          />
        </label>
        <div className="modal-actions">
          <button className="button" type="button" onClick={close} disabled={busy}>
            {t('cancel')}
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? t('silenceSubmitting') : t('silenceSubmit')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
