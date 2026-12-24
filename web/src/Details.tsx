/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useDeferredValue, useMemo, useState } from 'react'
import { quoteSQL } from './api'
import { Chart } from './Chart'
import { type MessageKey, useI18n } from './i18n'
import { Inventory } from './Inventory'
import { localizeReason } from './monitor-text'
import { ServiceOperations } from './ServiceOperations'
import {
  bytes,
  gapFor,
  hostLink,
  insertGaps,
  period,
  percent,
  queryPeriod,
  series,
  targetLink,
  timestamp,
  title,
} from './model'
import { AlertRows } from './Overview'
import { useApp, useResource } from './state'
import { Badge, Empty, ErrorNotice, Icon, Panel, Range } from './ui'
import type { Alert, Gap, History, Metric, Service } from './types'

export function HostDetail({ collector }: { collector: string }) {
  const { api, data, version, now } = useApp(),
    { lang, t } = useI18n(),
    [hours, setHours] = useState(1),
    [metric, setMetric] = useState('system.cpu_percent')
  const host = data?.collectors.find((item) => item.id === collector),
    summary = data?.summaries.find((row) => row.collector_id === collector)
  const targets = useMemo(
    () => data?.targets.filter((item) => item.collectorId === collector) || [],
    [data?.targets, collector],
  )
  const definitionById = useMemo(() => {
    const map = new Map<string, string>()
    for (const def of data?.definitions || []) {
      if (def.name) map.set(def.id, def.name)
    }
    return map
  }, [data?.definitions])
  const healthyTargetCount = useMemo(() => {
    let count = 0
    for (const item of targets) if (item.state === 'up') count++
    return count
  }, [targets])
  const resource = useResource(
    async (signal) => {
      const range = period(hours, now())
      const [points, services, gaps] = await Promise.all([
        api.request<{ metrics: Metric[] }>(
          '/metrics?collector=' +
            encodeURIComponent(collector) +
            '&name=' +
            encodeURIComponent(metric) +
            '&' +
            queryPeriod(range),
          { signal },
        ),
        api.query<Service>(
          'SELECT s.name,s.ts,s.state,s.start_type,s.pid,s.detail FROM service_status s WHERE s.collector_id=' +
            quoteSQL(collector) +
            ' AND NOT EXISTS (SELECT 1 FROM service_status n WHERE n.collector_id=s.collector_id AND n.name=s.name AND n.ts>s.ts) ORDER BY s.name',
          signal,
        ),
        api.query<Gap>(
          'SELECT ts,kind,message,dropped FROM collector_events WHERE collector_id=' +
            quoteSQL(collector) +
            ' AND ts>=' +
            range.from +
            ' ORDER BY ts DESC LIMIT 100',
          signal,
        ),
      ])
      return { points: points.metrics, services, gaps, step: range.step }
    },
    [api, collector, hours, metric, version],
    collector + ':' + hours + ':' + metric,
  )
  const chart = useMemo(
    () => series(resource.value?.points || [], gapFor(resource.value?.step)),
    [resource.value?.points, resource.value?.step],
  )
  if (!host)
    return (
      <Empty title={t('detailHostMissing')}>
        <a href="#/">{t('detailBackOverview')}</a>
      </Empty>
    )
  const metricLabels: Record<string, string> = {
    'system.cpu_percent': t('detailCpuUsage'),
    'system.memory_percent': t('detailMemUsage'),
    'disk.used_percent': t('detailDiskUsage'),
    'network.send_bytes_per_sec': t('detailNetSend'),
    'network.receive_bytes_per_sec': t('detailNetRecv'),
  }
  return (
    <>
      <div className="breadcrumbs">
        <a href="#/">{t('detailOverview')}</a>
        <span>/</span>
        <span>{host.hostname || collector}</span>
      </div>
      <div className="page-heading">
        <div>
          <h1>
            {host.hostname || collector}{' '}
            <Badge state={host.online ? 'online' : 'offline'}>{host.online ? t('online') : t('offline')}</Badge>
          </h1>
          <p className="muted">
            {collector} · {host.version || t('detailNoVersion')} ·{' '}
            {t('detailLastConnected', { time: timestamp(host.lastSeen, lang, t) })}
          </p>
        </div>
        <Range hours={hours} change={setHours} />
      </div>
      {!host.online && (
        <div className="notice notice-warning">
          <Icon name="alert" />
          <span>{t('detailCollectorOffline')}</span>
        </div>
      )}
      <div className="stat-grid compact-stats">
        <DetailStat label={t('detailCpuUsage')} value={percent(summary?.cpu, lang, t)} />
        <DetailStat label={t('detailMemUsage')} value={percent(summary?.memory_percent, lang, t)} />
        <DetailStat label={t('detailMemUsed')} value={bytes(summary?.memory_used, lang, t)} />
        <DetailStat
          label={t('detailHealthyTargets')}
          value={healthyTargetCount + ' / ' + targets.length}
        />
      </div>
      <ErrorNotice message={resource.error} />
      <Panel
        title={t('detailSystemMetrics')}
        extra={
          <label>
            <span className="sr-only">{t('detailSystemMetrics')}</span>
            <select value={metric} onChange={(event) => setMetric(event.target.value)}>
              {Object.entries(metricLabels).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        }
      >
        <Chart
          title={metricLabels[metric]}
          series={chart}
          unit={metric.startsWith('network.') ? 'bytes/s' : '%'}
        />
      </Panel>
      <Panel title={t('detailTargets')} extra={<span className="count">{targets.length}</span>}>
        {targets.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('detailColTarget')}</th>
                  <th>{t('tableColState')}</th>
                  <th>{t('detailColDesc')}</th>
                  <th>{t('detailColLastSample')}</th>
                </tr>
              </thead>
              <tbody>
                {targets.map((target) => (
                  <tr key={target.targetId}>
                    <td>
                      <a className="strong" href={targetLink(collector, target.targetId)}>
                        {target.targetId === '@eventlog'
                          ? t('detailEventLog')
                          : target.targetId
                            ? definitionById.get(target.targetId) || target.targetId
                            : t('detailHostAlert')}
                      </a>
                      <p className="muted small mono">{target.targetId}</p>
                    </td>
                    <td>
                      <Badge state={target.state} />
                    </td>
                    <td>{target.detail?.reason ? localizeReason(target.detail.reason, lang, t) : '—'}</td>
                    <td className="muted small">{timestamp(target.ts, lang, t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={t('detailNoTargets')} />
        )}
      </Panel>
      <ServiceList services={resource.value?.services} loading={resource.loading} />
      <Inventory collector={collector} />
      <ServiceOperations collector={collector} hostname={host.hostname || host.id} />
      {!!resource.value?.gaps.length && (
        <Panel title={t('detailDataGaps')}>
          <div className="gap-list">
            {resource.value.gaps.map((gap, index) => (
              <article key={index}>
                <Badge state="warning">
                  {gap.kind === 'late_dropped' ? t('detailLateDropped') : t('detailDataGaps')}
                </Badge>
                <span>{gap.message}</span>
                <time>{timestamp(gap.ts, lang, t)}</time>
              </article>
            ))}
          </div>
        </Panel>
      )}
    </>
  )
}

const serviceStateKeys: Record<string, MessageKey> = {
  running: 'svcStateRunning',
  stopped: 'svcStateStopped',
  start_pending: 'svcStateStartPending',
  stop_pending: 'svcStateStopPending',
  pause_pending: 'svcStatePausePending',
  continue_pending: 'svcStateContinuePending',
  missing: 'svcStateMissing',
  deleted: 'svcStateDeleted',
  paused: 'svcStatePaused',
}
const startTypeKeys: Record<string, MessageKey> = {
  auto: 'startTypeAuto',
  automatic: 'startTypeAuto',
  automatic_delayed: 'startTypeAutoDelayed',
  manual: 'startTypeManual',
  disabled: 'startTypeDisabled',
  boot: 'startTypeBoot',
  system: 'startTypeSystem',
}
const servicePage = 12

function attention(service: Service) {
  return service.state === 'stopped' && (service.start_type === 'automatic' || service.start_type === 'auto')
}

/* A host can have hundreds of services, so the list starts short, searchable and filtered. */
function ServiceList({ services, loading }: { services?: Service[]; loading: boolean }) {
  const { t } = useI18n()
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState<'attention' | 'running' | 'stopped' | ''>(''),
    [shown, setShown] = useState(servicePage)
  const deferredQuery = useDeferredValue(query)

  // Pre-parse service.detail JSON once per fetch instead of re-parsing inside filter, sort (O(N log N)), and render.
  const all = useMemo(
    () =>
      (services || [])
        .filter((service) => service.state !== 'deleted' && service.state !== 'missing')
        .map((service) => {
          const displayName = serviceName(service)
          const needsAttention = attention(service)
          return {
            service,
            displayName,
            searchKey: (service.name + ' ' + displayName).toLowerCase(),
            needsAttention,
            rank: needsAttention ? 0 : service.state === 'running' ? 1 : 2,
          }
        }),
    [services],
  )
  const counts = useMemo(() => {
    let attentionCount = 0
    let runningCount = 0
    let stoppedCount = 0
    for (const entry of all) {
      if (entry.needsAttention) attentionCount++
      if (entry.service.state === 'running') runningCount++
      else if (entry.service.state === 'stopped') stoppedCount++
    }
    return { attention: attentionCount, running: runningCount, stopped: stoppedCount }
  }, [all])
  const rows = useMemo(() => {
    const keyword = deferredQuery.trim().toLowerCase()
    return all
      .filter(
        (entry) =>
          (!keyword || entry.searchKey.includes(keyword)) &&
          (!filter || (filter === 'attention' ? entry.needsAttention : entry.service.state === filter)),
      )
      .sort((a, b) => a.rank - b.rank || a.displayName.localeCompare(b.displayName))
  }, [all, deferredQuery, filter])
  return (
    <Panel
      title={t('kindService')}
      extra={
        <a className="text-link" href="#/explore?kind=services">
          {t('detailExploreAll')} <Icon name="arrow" size={16} />
        </a>
      }
    >
      {all.length ? (
        <>
          <div className="explore-toolbar" style={{ margin: '0 0 12px' }}>
            <label className="search-field">
              <Icon name="search" size={16} />
              <span className="sr-only">{t('detailSearchServices')}</span>
              <input
                type="search"
                value={query}
                placeholder={t('detailSearchServicePlaceholder')}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setShown(servicePage)
                }}
              />
            </label>
            <div className="chips">
              {(
                [
                  ['', t('all'), all.length],
                  ['attention', t('detailFilterAttention'), counts.attention],
                  ['running', t('detailFilterRunning'), counts.running],
                  ['stopped', t('detailFilterStopped'), counts.stopped],
                ] as const
              ).map(([id, label, count]) => (
                <button
                  className="chip"
                  key={id || 'all'}
                  aria-pressed={filter === id}
                  onClick={() => {
                    setFilter(id)
                    setShown(servicePage)
                  }}
                >
                  {label} <span className="n">{count}</span>
                </button>
              ))}
            </div>
          </div>
          {rows.length ? (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{t('detailColService')}</th>
                    <th>{t('tableColState')}</th>
                    <th>{t('detailColStartType')}</th>
                    <th>PID</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, shown).map(({ service, displayName, needsAttention }) => (
                    <tr key={service.name}>
                      <td>
                        <strong>{displayName}</strong>
                        <p className="muted small mono">{service.name}</p>
                      </td>
                      <td>
                        <Badge
                          state={
                            service.state === 'running'
                              ? 'up'
                              : needsAttention
                                ? 'warning'
                                : service.state === 'stopped'
                                  ? 'down'
                                  : 'unknown'
                          }
                        >
                          {serviceStateKeys[service.state] ? t(serviceStateKeys[service.state]) : t('unknown')}
                        </Badge>
                      </td>
                      <td>
                        {startTypeKeys[service.start_type]
                          ? t(startTypeKeys[service.start_type])
                          : service.start_type}
                      </td>
                      <td className="mono">{service.pid || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={t('detailNoMatchingServices')} />
          )}
          {rows.length > shown && (
            <div className="explore-foot" style={{ borderTop: 0, padding: '12px 0 0' }}>
              <span>{t('detailShowingCount', { shown, total: rows.length })}</span>
              <button className="button small-button" onClick={() => setShown(shown + 30)}>
                {t('detailShowMore30')}
              </button>
            </div>
          )}
        </>
      ) : (
        <Empty title={loading ? t('detailLoadingServices') : t('detailNoWindowsServices')} />
      )}
    </Panel>
  )
}

function serviceName(service: Service) {
  try {
    const value = JSON.parse(service.detail)
    return typeof value.displayName === 'string' ? value.displayName : service.name
  } catch {
    return service.name
  }
}
function DetailStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat-card">
      <div>
        <p>{label}</p>
        <strong>{value}</strong>
      </div>
    </div>
  )
}

export function TargetDetail({ collector, target }: { collector: string; target: string }) {
  const { api, data, version, now } = useApp(),
    { lang, t } = useI18n(),
    [hours, setHours] = useState(1)
  const resource = useResource(
    async (signal) => {
      const range = period(hours, now())
      const [history, alerts] = await Promise.all([
        api.request<History>(
          '/targets/' +
            encodeURIComponent(collector) +
            '/' +
            encodeURIComponent(target) +
            '/history?' +
            queryPeriod(range),
          { signal },
        ),
        api.request<Alert[]>('/alerts?state=all&since=' + range.from, { signal }),
      ])
      return {
        history,
        alerts: alerts.filter((item) => item.collectorId === collector && item.targetId === target),
      }
    },
    [api, collector, target, hours, version],
    collector + ':' + target + ':' + hours,
  )
  const graphs = useMemo(() => {
    const history = resource.value?.history
    const states: [number, number | null][] = (history?.states || []).map((item) => [
      item.ts,
      item.state === 'up' ? 2 : item.state === 'down' ? 0 : 1,
    ])
    const probes = new Map<number, { name: string; data: [number, number | null][] }>()
    for (const point of history?.probes || []) {
      if (!probes.has(point.probe))
        probes.set(point.probe, { name: t('detailProbeNum', { num: point.probe + 1 }), data: [] })
      probes.get(point.probe)!.data.push([point.ts, point.averageLatencyMs])
    }
    return {
      state: [{ name: t('detailTargetState'), data: insertGaps(states, 30000) }],
      probes: [...probes.values()].map((item) => ({
        ...item,
        data: insertGaps(item.data, gapFor(history?.step)),
      })),
      cpu: series(
        (history?.processes || []).filter((item) => item.name === 'process.cpu_percent'),
        gapFor(history?.step),
      ),
      memory: series(
        (history?.processes || []).filter((item) => item.name === 'process.rss_bytes'),
        gapFor(history?.step),
      ),
    }
  }, [resource.value?.history, t])
  const current = data?.targets.find((item) => item.collectorId === collector && item.targetId === target)
  return (
    <>
      <div className="breadcrumbs">
        <a href="#/">{t('detailOverview')}</a>
        <span>/</span>
        <a href={hostLink(collector)}>
          {data?.collectors.find((host) => host.id === collector)?.hostname || collector}
        </a>
        <span>/</span>
        <span>{title(data?.definitions || [], target, lang, t)}</span>
      </div>
      <div className="page-heading">
        <div>
          <h1>
            {title(data?.definitions || [], target, lang, t)} <Badge state={current?.state || 'unknown'} />
          </h1>
          <p className="muted">
            {current?.detail?.reason ? localizeReason(current.detail.reason, lang, t) : t('detailTargetLead')}
          </p>
        </div>
        <Range hours={hours} change={setHours} />
      </div>
      <ErrorNotice message={resource.error} />
      {resource.value?.history.notes.map((note) => (
        <div className="notice notice-warning" key={note}>
          <Icon name="clock" />
          <span>{note}</span>
        </div>
      ))}
      {!!resource.value?.history.certificates?.length && (
        <Panel title={t('detailHttpsCert')}>
          <div className="gap-list">
            {resource.value.history.certificates.map((certificate) => (
              <article key={certificate.probe}>
                <Badge state={certificate.tlsNotAfter <= now() ? 'down' : 'up'}>
                  {t('detailProbeNum', { num: certificate.probe + 1 })}
                </Badge>
                <span>
                  {t('detailCertExpireAt', {
                    time: timestamp(certificate.tlsNotAfter, lang, t),
                    status:
                      certificate.tlsNotAfter <= now()
                        ? t('detailCertExpired')
                        : t('detailCertLeftDays', {
                            days: Math.ceil((certificate.tlsNotAfter - now()) / 86400000),
                          }),
                  })}
                  {certificate.tlsSubject && <small className="muted"> · {certificate.tlsSubject}</small>}
                </span>
                <time>{t('detailObservedAt', { time: timestamp(certificate.ts, lang, t) })}</time>
              </article>
            ))}
          </div>
        </Panel>
      )}
      <Panel title={t('detailStateTimeline')} extra={<span className="muted small">{t('detailNoGapInfer')}</span>}>
        <Chart title={t('detailTargetStateTimeline')} series={graphs.state} state />
      </Panel>
      <div className="chart-grid">
        <Panel title={t('detailProbeLatency')}>
          <Chart title={t('detailProbeLatency')} series={graphs.probes} unit="ms" />
        </Panel>
        <Panel title={t('detailProcCpu')}>
          <Chart title={t('detailProcCpuTitle')} series={graphs.cpu} unit="%" />
        </Panel>
      </div>
      <Panel title={t('detailProcMem')}>
        <Chart title={t('detailProcMemTitle')} series={graphs.memory} unit="bytes" />
      </Panel>
      <Panel
        title={t('detailRecentAlerts')}
        extra={
          <a className="text-link" href="#/alerts">
            {t('detailAllAlerts')} <Icon name="arrow" size={16} />
          </a>
        }
      >
        {resource.value?.alerts.length ? (
          <AlertRows alerts={resource.value.alerts} />
        ) : (
          <Empty title={resource.loading ? t('alertsEmptyLoading') : t('detailNoRecentAlerts')} />
        )}
      </Panel>
    </>
  )
}
