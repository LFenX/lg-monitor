/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useMemo } from 'react'
import { type MessageKey, useI18n } from './i18n'
import { localizeReason } from './monitor-text'
import { useApp } from './state'
import { bytes, clockWarning, hostLink, percent, targetLink, timestamp } from './model'
import { Badge, Empty, Icon, Panel } from './ui'
import type { Alert, Collector, Summary, TargetState } from './types'
import { ServiceSwitchImport } from './ServiceSwitchImport'

const configLabelKeys: Record<string, MessageKey> = {
  applied: 'vw_compConfigApplied',
  pending: 'vw_compConfigPending',
  rejected: 'vw_compConfigRejected',
  outdated: 'vw_compConfigOutdated',
}

export function AlertRows({ alerts, limit }: { alerts: Alert[]; limit?: number }) {
  const { data } = useApp()
  const { lang, t } = useI18n()
  const collectorById = useMemo(() => {
    const map = new Map<string, string>()
    for (const host of data?.collectors || []) {
      if (host.hostname) map.set(host.id, host.hostname)
    }
    return map
  }, [data?.collectors])
  const definitionById = useMemo(() => {
    const map = new Map<string, string>()
    for (const def of data?.definitions || []) {
      if (def.name) map.set(def.id, def.name)
    }
    return map
  }, [data?.definitions])
  const visible = useMemo(() => (limit != null ? alerts.slice(0, limit) : alerts), [alerts, limit])
  const targetTitle = (targetId: string) => {
    if (targetId === '@eventlog') return t('detailEventLog')
    return targetId ? definitionById.get(targetId) || targetId : t('detailHostAlert')
  }
  return (
    <div className="alert-rows">
      {visible.map((alert) => (
        <article className="alert-row" key={alert.id}>
          <span className={'alert-symbol ' + alert.severity}>
            <Icon name="alert" />
          </span>
          <div className="alert-copy">
            <div className="inline">
              <Badge state={alert.severity} />
              <strong>{alert.summary ? localizeReason(alert.summary, lang, t) : t('alertsDefaultSummary')}</strong>
              {alert.acknowledgedAt ? <span className="muted small">{t('alertsAcked')}</span> : null}
            </div>
            <p>
              <a href={hostLink(alert.collectorId)}>
                {collectorById.get(alert.collectorId) || alert.collectorId}
              </a>
              <span className="separator">/</span>
              <a href={targetLink(alert.collectorId, alert.targetId)}>
                {targetTitle(alert.targetId)}
              </a>
              <span className="separator">·</span>
              {timestamp(alert.startedAt, lang, t)}
            </p>
          </div>
          <Badge state={alert.state} />
        </article>
      ))}
    </div>
  )
}

function Meter({ label, value }: { label: string; value?: number }) {
  return (
    <div className="meter">
      <div>
        <span>{label}</span>
        <strong>{percent(value)}</strong>
      </div>
      <div className="meter-track" aria-hidden="true">
        <span
          className={value != null && value >= 85 ? 'high' : ''}
          style={{ width: Math.max(0, Math.min(100, value || 0)) + '%' }}
        />
      </div>
    </div>
  )
}

const EMPTY_TARGET_STATES: TargetState[] = []

export function HostCard({
  host,
  summary: summaryProp,
  targets: targetsProp,
}: {
  host: Collector
  summary?: Summary
  targets?: TargetState[]
}) {
  const { data } = useApp()
  const summary =
    summaryProp !== undefined ? summaryProp : data?.summaries.find((row) => row.collector_id === host.id)
  const { lang, t } = useI18n()
  const targets = useMemo(
    () =>
      targetsProp !== undefined
        ? targetsProp
        : data?.targets.filter((row) => row.collectorId === host.id) || EMPTY_TARGET_STATES,
    [targetsProp, data?.targets, host.id],
  )
  const healthy = useMemo(() => {
    let count = 0
    for (const row of targets) if (row.state === 'up') count++
    return count
  }, [targets])
  const warning = clockWarning(host.clockOffsetMs, lang, t)
  const configuration = host.config
  const cache = host.cache
  const configStateText = configuration
    ? configLabelKeys[configuration.state]
      ? t(configLabelKeys[configuration.state])
      : configuration.state
    : ''
  return (
    <article className="host-card">
      <div className="host-heading">
        <span className="host-icon">
          <Icon name="server" size={23} />
        </span>
        <div>
          <h3>
            <a href={hostLink(host.id)}>{host.hostname || host.id}</a>
          </h3>
          <span className="muted small mono">{host.id}</span>
        </div>
        <Badge state={host.online ? 'online' : 'offline'}>
          {host.online ? t('vw_online') : t('vw_offline')}
        </Badge>
      </div>
      {warning && (
        <div className="notice notice-warning" role="note">
          {warning}
        </div>
      )}
      {configuration && (
        <p className="muted small">
          {t('vw_compConfigStatus', { state: configStateText })}
          {configuration.state !== 'applied' && (
            <span>{t('vw_compConfigMsg', { message: configuration.message })}</span>
          )}
        </p>
      )}
      {cache && (
        <div className="cache-summary">
          <span>
            {t('vw_compCacheUsage', {
              used: (cache.bytes / 1000000).toFixed(1),
              max: (cache.maxBytes / 1000000).toFixed(1),
            })}
          </span>
          <span>
            {t('vw_compCacheWriteRate', {
              rate:
                cache.bytesPerHour === null
                  ? t('vw_compEstimating')
                  : t('vw_compMbPerHour', { value: (cache.bytesPerHour / 1000000).toFixed(1) }),
            })}
          </span>
          <span>
            {t('vw_compCacheProjected', {
              value:
                cache.projectedHours === null
                  ? t('vw_compEstimatingNeed5m')
                  : t('vw_compHoursValue', { value: cache.projectedHours.toFixed(1) }),
            })}
          </span>
        </div>
      )}
      {cache?.projectedHours !== null && cache?.projectedHours !== undefined && cache.projectedHours < 24 && (
        <div className="notice notice-warning" role="note">
          {t('vw_compCacheShortNote', { hours: cache.projectedHours.toFixed(1) })}
        </div>
      )}
      <Meter label={t('vw_overviewCpuUsage')} value={summary?.cpu} />
      <Meter label={t('vw_overviewMemUsage')} value={summary?.memory_percent} />
      <div className="host-facts">
        <span>
          {t('vw_compMemory')}{' '}
          <strong>
            {summary
              ? bytes(summary.memory_used) + ' / ' + bytes(summary.memory_total)
              : t('vw_overviewNoData')}
          </strong>
        </span>
        <span>
          {t('vw_overviewHealthyTargets')}{' '}
          <strong>
            <span className={healthy === targets.length && targets.length ? 'positive' : ''}>{healthy}</span>{' '}
            / {targets.length}
          </strong>
        </span>
      </div>
      <div className="host-footer">
        <ServiceSwitchImport host={host} />
        <span className="muted small">
          {summary
            ? t(host.online ? 'vw_overviewSampledAt' : 'vw_overviewLastSampledAt', {
                time: timestamp(summary.ts, lang, t),
              })
            : t('vw_overviewNoSysMetrics')}
        </span>
        <a className="text-link" href={hostLink(host.id)}>
          {t('vw_overviewViewHost')} <Icon name="arrow" size={16} />
        </a>
      </div>
    </article>
  )
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 }

export function Overview() {
  const { data } = useApp()
  const { t } = useI18n()
  const alerts = useMemo(() => {
    if (!data?.alerts?.length) return []
    return [...data.alerts].sort(
      (a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3) || b.startedAt - a.startedAt,
    )
  }, [data?.alerts])
  const { online, healthy, summaryByCollector, targetsByCollector } = useMemo(() => {
    let onlineCount = 0
    for (const host of data?.collectors || []) {
      if (host.online) onlineCount++
    }
    let healthyCount = 0
    const byCollector = new Map<string, TargetState[]>()
    for (const target of data?.targets || []) {
      if (target.state === 'up') healthyCount++
      let list = byCollector.get(target.collectorId)
      if (!list) {
        list = []
        byCollector.set(target.collectorId, list)
      }
      list.push(target)
    }
    const summaries = new Map<string, Summary>()
    for (const row of data?.summaries || []) {
      summaries.set(row.collector_id, row)
    }
    return {
      online: onlineCount,
      healthy: healthyCount,
      summaryByCollector: summaries,
      targetsByCollector: byCollector,
    }
  }, [data?.collectors, data?.targets, data?.summaries])
  if (!data) return null
  const channels = data.notifiers.notifiers || []
  return (
    <>
      {!channels.length && (
        <a className="notice setup-banner" href="#/notifications/setup">
          <Icon name="bell" />
          <span>
            <strong>{t('vw_overviewNoNotifiersTitle')}</strong>
            <span>{t('vw_overviewNoNotifiersDesc')}</span>
          </span>
          <span className="setup-action">
            {t('vw_overviewConnectFeishu')} <Icon name="arrow" size={16} />
          </span>
        </a>
      )}
      <div className="page-heading">
        <div>
          <p className="eyebrow">OVERVIEW</p>
          <h1>{t('vw_overviewTitle')}</h1>
          <p className="muted">{t('vw_overviewLead')}</p>
        </div>
        <span className="soft-label">
          <Icon name="server" size={16} />
          {t('vw_overviewHostCount', { count: data.collectors.length })}
        </span>
      </div>
      <Panel
        title={t('vw_overviewActiveAlertsTitle')}
        extra={
          <a className="text-link" href="#/alerts">
            {t('vw_overviewViewAll')} <Icon name="arrow" size={16} />
          </a>
        }
        className={alerts.length ? 'active-alerts' : ''}
      >
        {alerts.length ? (
          <AlertRows alerts={alerts} limit={4} />
        ) : (
          <div className="all-clear">
            <span className="success-icon">
              <Icon name="check" />
            </span>
            <div>
              <strong>{t('vw_overviewAllClearTitle')}</strong>
              <p className="muted small">
                {data.collectors.length ? t('vw_overviewAllClearWithHosts') : t('vw_overviewAllClearNoHosts')}
              </p>
            </div>
          </div>
        )}
      </Panel>
      <div className="stat-grid">
        <Stat
          label={t('vw_overviewStatOnlineHosts')}
          value={online}
          total={data.collectors.length}
          icon="server"
          color="blue"
        />
        <Stat
          label={t('vw_overviewHealthyTargets')}
          value={healthy}
          total={data.targets.length}
          icon="check"
          color="green"
        />
        <Stat
          label={t('vw_overviewStatFiringAlerts')}
          value={alerts.length}
          icon="alert"
          color={alerts.length ? 'red' : 'blue'}
        />
        <Stat label={t('vw_overviewStatChannels')} value={channels.length} icon="bell" color="violet" />
      </div>
      <div className="section-heading">
        <h2>
          {t('vw_overviewHostsHeading')} <span className="count">{data.collectors.length}</span>
        </h2>
        <span className="muted small">
          {t('vw_overviewOnlineOfflineCount', { online, offline: data.collectors.length - online })}
        </span>
      </div>
      {data.collectors.length ? (
        <div className="host-grid">
          {data.collectors.map((host) => (
            <HostCard
              key={host.id}
              host={host}
              summary={summaryByCollector.get(host.id)}
              targets={targetsByCollector.get(host.id) || EMPTY_TARGET_STATES}
            />
          ))}
        </div>
      ) : (
        <Panel title={t('vw_overviewWaitCollectorTitle')}>
          <Empty title={t('vw_overviewNoConnectedHosts')}>{t('vw_overviewPairJoinHint')}</Empty>
        </Panel>
      )}
    </>
  )
}

function Stat({
  label,
  value,
  total,
  icon,
  color,
}: {
  label: string
  value: number
  total?: number
  icon: 'server' | 'check' | 'alert' | 'bell'
  color: string
}) {
  return (
    <div className="stat-card">
      <div>
        <p>{label}</p>
        <strong>
          {value}
          {total != null && <span> / {total}</span>}
        </strong>
      </div>
      <span className={'stat-icon ' + color}>
        <Icon name={icon} size={23} />
      </span>
    </div>
  )
}
