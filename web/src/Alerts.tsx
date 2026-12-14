/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildCSV, downloadText, safeFilename } from './export'
import { useI18n } from './i18n'
import { hostLink, targetLink, timestamp, title } from './model'
import { useApp, useResource } from './state'
import { useToast } from './toast'
import { Badge, Empty, ErrorNotice, Modal, Panel, Range } from './ui'
import type { Alert, AlertEvents } from './types'
import { ReadOnlyNote } from './access'
import { durationText } from './Incidents'
import { ActiveSilencesPanel } from './NotificationControls'

export function Alerts() {
  const { api, data, scope, version, now, refresh } = useApp()
  const { t } = useI18n()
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
              (state === 'firing' || state === 'pending' ? '' : '&since=' + (now() - hours * 3600000)),
            { signal },
          ),
    [api, state, hours, liveTick, firingKey, reuseFiring],
    state + ':' + hours,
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
              [alert.summary, alert.targetId, defTitleById.get(alert.targetId) || alert.targetId]
                .join(' ')
                .toLowerCase()
                .includes(qLower)),
        ),
    [sourceAlerts, optimisticAcked, now, severity, collector, qLower, defTitleById],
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
      toast.success(t('alertsAckSuccess'), alert.summary || alert.ruleId)
      refresh()
    } catch (err) {
      setOptimisticAcked((prev) => {
        const next = new Set(prev)
        next.delete(alert.id)
        return next
      })
      setError(err instanceof Error ? err.message : '确认失败，请重试')
    } finally {
      setBusy('')
    }
  }
  const bulkAck = async (list: Alert[]) => {
    const targets = list.filter((a) => a.state === 'firing' && !a.acknowledgedAt)
    if (!targets.length) {
      toast.info('所选告警中没有待确认的触发项')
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
    if (okCount > 0) toast.success(`已批量确认 ${okCount} 条告警`, failCount ? `另有 ${failCount} 条失败` : undefined)
    else setError('批量确认失败，请重试')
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
          body: JSON.stringify({ rule, for: '1h', reason: '批量静音 1 小时' }),
        }),
      ),
    )
    const okCount = settled.filter((r) => r.status === 'fulfilled').length
    setSelectedIds([])
    setBulkBusy(false)
    if (okCount > 0) toast.success(`已静音 ${okCount} 条规则（1 小时）`)
    else setError('批量静音失败，请重试')
    refresh()
  }
  const exportCSV = () => {
    const csv = buildCSV(
      ['ID', '规则', '严重程度', '状态', '主机', '目标', '摘要', '开始时间', '恢复时间', '已确认'],
      alerts.map((a) => [
        a.id,
        a.ruleId,
        a.severity,
        a.state,
        a.collectorId,
        a.targetId,
        a.summary,
        new Date(a.startedAt).toISOString(),
        a.resolvedAt > 0 ? new Date(a.resolvedAt).toISOString() : '',
        a.acknowledgedAt ? '是' : '否',
      ]),
    )
    downloadText(safeFilename('alerts-' + state, 'csv'), csv, 'text/csv;charset=utf-8')
    toast.success('已导出告警 CSV')
  }
  const exportJSON = () => {
    downloadText(
      safeFilename('alerts-' + state, 'json'),
      JSON.stringify(alerts, null, 2),
      'application/json;charset=utf-8',
    )
    toast.success('已导出告警 JSON')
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
              一键确认全部 ({unackedFiring.length})
            </button>
          )}
          {alerts.length > 0 && (
            <>
              <button type="button" className="button small-button" onClick={exportCSV}>
                导出 CSV
              </button>
              <button type="button" className="button small-button" onClick={exportJSON}>
                JSON
              </button>
            </>
          )}
        </div>
      </div>
      <ReadOnlyNote what="确认告警和静音" />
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
                <span className="small muted">已选 {visibleSelected.length} 条</span>
                <button
                  type="button"
                  className="button small-button"
                  disabled={bulkBusy}
                  onClick={() => void bulkAck(visibleSelected)}
                >
                  批量确认
                </button>
                <button
                  type="button"
                  className="button small-button"
                  disabled={bulkBusy}
                  onClick={() => void bulkSilence(visibleSelected)}
                >
                  批量静音 1h
                </button>
                <button
                  type="button"
                  className="button small-button"
                  disabled={bulkBusy}
                  onClick={() => setSelectedIds([])}
                >
                  取消选择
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
                        aria-label="全选当前告警"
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
                {alerts.map((alert) => (
                  <tr key={alert.id}>
                    {editable && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'选择告警 ' + (alert.summary || alert.id)}
                          checked={selectedSet.has(alert.id)}
                          onChange={() => toggleSelect(alert.id)}
                        />
                      </td>
                    )}
                    <td>
                      <Badge state={alert.severity} />
                      <p className="strong alert-summary">{alert.summary || '监控条件触发'}</p>
                      <span className="muted small">
                        {alert.ruleId}
                        {alert.flapping ? ' · 抖动已合并' : ''}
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
                      {!!alert.acknowledgedAt && <p className="positive small">已确认</p>}
                    </td>
                    <td className="muted small">
                      {timestamp(alert.startedAt)}
                      {alert.resolvedAt > 0 ? (
                        <p>
                          恢复 {timestamp(alert.resolvedAt)}（持续 {durationText(alert.resolvedAt - alert.startedAt)}）
                        </p>
                      ) : currentNow > alert.startedAt ? (
                        <p>已持续 {durationText(currentNow - alert.startedAt)}</p>
                      ) : null}
                    </td>
                    <td>
                      <div className="row-actions">
                        <a
                          className="button small-button"
                          href={'#/alerts/' + encodeURIComponent(alert.id) + '/diagnostics'}
                        >
                          诊断包
                        </a>
                        <button className="button small-button" onClick={() => setDetail(alert)}>
                          事件详情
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
                          {busy === alert.id ? '处理中' : alert.acknowledgedAt ? '已确认' : '确认'}
                        </button>
                        <button
                          className="button small-button"
                          disabled={!editable}
                          onClick={() => {
                            setError('')
                            setSilence(alert)
                          }}
                        >
                          静音
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={resource.loading ? '正在读取告警' : quiet ? '现在没有触发中的告警' : '没有符合条件的告警'}
          >
            {quiet ? '服务异常持续满 1 分钟会出现在这里，同时通知你。' : '可调整状态、严重程度或主机筛选。'}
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
            toast.success('已设置静音。监控仍会记录状态，静音期间不发送匹配的通知。')
            refresh()
          }}
        />
      )}
    </>
  )
}

const historyRanges = [
  { days: 1, label: '24 小时' },
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
]

function dayLabel(ts: number, now: number) {
  const day = new Date(ts),
    today = new Date(now)
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diff = Math.round((start(today) - start(day)) / 86400000)
  if (diff === 0) return '今天'
  if (diff === 1) return '昨天'
  return day.getMonth() + 1 + ' 月 ' + day.getDate() + ' 日'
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
  const { api, data, version, now } = useApp()
  const [days, setDays] = useState(7)
  const firingKey = (data?.alerts || []).map((item) => item.id).join(',')
  const historyTick = Math.floor(version / 12)
  const resource = useResource(
    (signal) => api.request<Alert[]>('/alerts?state=resolved&since=' + (now() - days * 86400000), { signal }),
    [api, days, historyTick, firingKey],
    String(days),
  )
  const q = search.trim().toLowerCase()
  const items = [...(resource.value || [])]
    .filter(
      (alert) =>
        (!severity || alert.severity === severity) &&
        (!collector || alert.collectorId === collector) &&
        (!q ||
          [alert.summary, alert.targetId, alert.ruleId, title(data?.definitions || [], alert.targetId)]
            .join(' ')
            .toLowerCase()
            .includes(q)),
    )
    .sort((a, b) => b.startedAt - a.startedAt)
  const groups: { label: string; items: Alert[] }[] = []
  for (const alert of items) {
    const label = dayLabel(alert.startedAt, now())
    const group = groups[groups.length - 1]
    if (group?.label === label) group.items.push(alert)
    else groups.push({ label, items: [alert] })
  }
  return (
    <section className="lm-history" aria-label="历史告警">
      <header>
        <div>
          <h2>历史告警</h2>
          <p className="muted small">已经恢复的告警，按发生时间从新到旧；点一条看当时的事件。</p>
        </div>
        <div className="lm-seg" role="group" aria-label="历史范围">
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
              <small>{group.items.length} 条</small>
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
                      <b>{alert.summary || '监控条件触发'}</b>
                      <small>
                        {title(data?.definitions || [], alert.targetId)}
                        {alert.resolvedAt > 0 &&
                          ' · 持续 ' + durationText(alert.resolvedAt - alert.startedAt)}
                        {alert.acknowledgedAt ? ' · 已确认' : ''}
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
            ? '正在读取历史告警…'
            : resource.error ||
              '最近 ' + historyRanges.find((range) => range.days === days)?.label + '没有告警。'}
        </p>
      )}
    </section>
  )
}

export function AlertEventDetails({ alert, close }: { alert: Alert; close: () => void }) {
  const { api } = useApp()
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
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '读取事件失败，请重试')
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
    <Modal title="告警事件详情" close={close}>
      <p className="strong">{alert.summary}</p>
      <p className="muted small">
        {alert.collectorId} / {alert.targetId}
      </p>
      <div className="row-actions">
        <button className="button small-button" disabled={busy} onClick={() => void load()}>
          刷新事件
        </button>
        <span className="muted small">{page?.events.length || 0} 条已加载</span>
      </div>
      <ErrorNotice message={error} />
      {page?.from !== null && page?.from !== undefined && (
        <p className="muted small">
          故障采样前后各 60 秒：{timestamp(page.from)} 至 {timestamp(page.to!)}
        </p>
      )}
      {!page && busy && <p role="status">正在读取事件</p>}
      {page && page.from === null && (
        <p className="muted">此告警没有进程或服务故障的原始采样时间，无法确定事件窗口。</p>
      )}
      {page && page.from !== null && !page.events.length && (
        <p className="muted">窗口内尚未收到归属此目标的事件。迟到事件到达后可刷新查看。</p>
      )}
      <div className="eventlog-list">
        {page?.events.map((event) => (
          <article className="eventlog-entry" key={event.ts + ':' + event.channel + ':' + event.recordId}>
            <p className="strong">
              {event.provider} · {event.eventId}
            </p>
            <p className="muted small">
              {timestamp(event.ts)} · {event.channel} · 记录 {event.recordId} · 级别 {event.level}
            </p>
            {event.subject && <p className="small">{event.subject}</p>}
            <p className="eventlog-message">{event.message || '事件没有可用消息文本'}</p>
          </article>
        ))}
      </div>
      {page?.nextCursor && (
        <button className="button" disabled={busy} onClick={() => void load(page.nextCursor!)}>
          {busy ? '读取中' : '加载更多事件'}
        </button>
      )}
    </Modal>
  )
}

function Silence({ alert, close, complete }: { alert: Alert; close: () => void; complete: () => void }) {
  const { api } = useApp(),
    [duration, setDuration] = useState('1h'),
    [custom, setCustom] = useState('2h'),
    [reason, setReason] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const effectiveDuration = duration === 'custom' ? custom.trim() : duration
  return (
    <Modal title="静音告警规则" close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!effectiveDuration) {
            setError('请输入有效的静音时长，例如 2h 或 45m')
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
            .catch((err: unknown) => setError(err instanceof Error ? err.message : '设置静音失败'))
            .finally(() => setBusy(false))
        }}
      >
        <p className="muted">
          规则 <strong>{alert.ruleId}</strong> 的所有匹配告警将在选定时间内停止通知，状态继续记录。
        </p>
        <ErrorNotice message={error} />
        <label className="field">
          静音时长
          <select value={duration} onChange={(event) => setDuration(event.target.value)}>
            <option value="15m">15 分钟</option>
            <option value="30m">30 分钟</option>
            <option value="1h">1 小时</option>
            <option value="4h">4 小时</option>
            <option value="12h">12 小时</option>
            <option value="24h">24 小时</option>
            <option value="custom">自定义时长…</option>
          </select>
        </label>
        {duration === 'custom' && (
          <label className="field">
            自定义时长（如 45m、2h、3d）
            <input
              value={custom}
              maxLength={32}
              onChange={(event) => setCustom(event.target.value)}
              placeholder="例如：2h"
            />
          </label>
        )}
        <label className="field">
          原因（选填）
          <input
            value={reason}
            maxLength={500}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：计划内维护（留空默认「手动静音」）"
          />
        </label>
        <div className="modal-actions">
          <button className="button" type="button" onClick={close} disabled={busy}>
            取消
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? '正在设置' : '设置静音'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
