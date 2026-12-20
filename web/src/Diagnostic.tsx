/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { copyText } from './export'
import { type MessageKey, useI18n } from './i18n'
import { timestamp } from './model'
import { localizeDiagnosticAgentPrompt, localizeDiagnosticText } from './monitor-text'
import { useApp, useResource } from './state'
import { Badge, Empty, ErrorNotice, Icon, Panel } from './ui'
import './diagnostic.css'

type Process = { pid: number; name: string; exe: string; cpuPercent: number; rss: number }
type Snapshot = {
  role: string
  ts: number
  state: string
  process: string
  port: string
  service: string
  processes: Process[]
  processesTruncated: boolean
}
type Coverage = {
  section: string
  rows: number
  limit: number
  truncated: boolean
  available: boolean
  rawCompleteFrom: number
  reason: string
}
type DiagnosticData = {
  schemaVersion: number
  generatedAt: number
  alert: {
    id: string
    ruleId: string
    collectorId: string
    targetId: string
    state: string
    severity: string
  }
  host: { name: string; lastSeen: number; clockOffsetMs: number } | null
  window: { anchor: number; from: number; to: number; source: string; pending: boolean }
  summary: string
  snapshots: Snapshot[]
  probes: { ts: number; probe: string; type: string; ok: boolean; latencyMs: number }[]
  metrics: { ts: number; cpuPercent: number; memoryPercent: number; uptimeSeconds: number }[]
  events: {
    ts: number
    channel: string
    provider: string
    eventId: number
    recordId: string
    subject: string
    summary: string
  }[]
  changes: { ts: number; scope: string; name: string; change: string }[]
  collectorEvents: { ts: number; kind: string; dropped: number; sourceTable: string }[]
  coverage: Coverage[]
  notes: string[]
  nextSteps: string[]
  agentPrompt: string
}
const sectionKeys: Record<string, MessageKey> = {
  targetSnapshots: 'vw_diagSecSnapshots',
  probeResults: 'vw_diagSecProbes',
  systemMetrics: 'vw_diagSecMetrics',
  eventLogs: 'vw_diagSecEvents',
  startupChanges: 'vw_diagSecChanges',
  collectorEvents: 'vw_diagSecCollectorEvents',
}
const snapshotRoleKeys: Record<string, MessageKey> = {
  incident: 'vw_diagRoleIncident',
  previousMatch: 'vw_diagRolePrevMatch',
  latest: 'vw_diagRoleLatest',
}
const processStatusKeys: Record<string, MessageKey> = {
  found: 'vw_diagSnapProcFound',
  missing: 'vw_diagSnapProcMissing',
  unknown: 'vw_diagSnapUnknown',
}
const portStatusKeys: Record<string, MessageKey> = {
  listening: 'vw_diagSnapPortListening',
  closed: 'vw_diagSnapPortClosed',
  unknown: 'vw_diagSnapUnknown',
}
const serviceStatusKeys: Record<string, MessageKey> = {
  running: 'vw_diagSnapServiceRunning',
  stopped: 'vw_diagSnapServiceStopped',
  unknown: 'vw_diagSnapUnknown',
}
const changeKeys: Record<string, MessageKey> = {
  added: 'vw_invChangeAdded',
  changed: 'vw_invChangeChanged',
  removed: 'vw_invChangeRemoved',
}

export function diagnosticFilename(id: string) {
  return 'lgmon-diagnostic-' + (id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'alert') + '.json'
}

export function Diagnostic({ id }: { id: string }) {
  const { api } = useApp()
  const { lang, t } = useI18n()
  const [revision, setRevision] = useState(0)
  const [message, setMessage] = useState('')
  const resource = useResource(
    (signal) => api.request<DiagnosticData>('/alerts/' + encodeURIComponent(id) + '/diagnostics', { signal }),
    [api, id, revision],
    id,
  )
  const value = resource.value
  const supported = value?.schemaVersion === 1
  const text = supported
    ? localizeDiagnosticAgentPrompt(value.agentPrompt, value.alert.id, lang, t) + '\n\n' + JSON.stringify(value, null, 2)
    : ''
  const copy = async () => {
    const ok = await copyText(text)
    setMessage(ok ? t('vw_diagCopiedMsg') : t('vw_diagCopyUnavailable'))
  }
  const download = () => {
    if (!supported) return
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(value, null, 2)], { type: 'application/json;charset=utf-8' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = diagnosticFilename(value.alert.id)
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const ts = (ms: number) => timestamp(ms, lang, t)
  return (
    <div className="diagnostic-page">
      <div className="breadcrumbs">
        <a href="#/alerts">{t('alerts')}</a>
        <span>/</span>
        <span>{t('vw_diagBreadcrumb')}</span>
      </div>
      <div className="page-heading">
        <div>
          <p className="eyebrow">DIAGNOSTIC</p>
          <h1>{t('vw_diagTitle')}</h1>
          <p className="muted">{t('vw_diagLead')}</p>
        </div>
        <button
          className="button"
          disabled={resource.loading}
          onClick={() => {
            setMessage('')
            setRevision((n) => n + 1)
          }}
        >
          <Icon name="refresh" size={16} />
          {t('vw_diagRefreshBtn')}
        </button>
      </div>
      <ErrorNotice
        message={resource.error || (value && !supported ? t('vw_diagUnsupportedVersion') : '')}
      />
      {!value && !resource.error && <Empty title={t('vw_diagGenerating')} />}
      {supported && (
        <>
          <Panel title={t('vw_diagPanelOverview')} className="diagnostic-panel">
            <div className="diagnostic-content">
              <p>
                <Badge state={value.alert.state} /> {localizeDiagnosticText(value.summary, lang, t)}
              </p>
              <dl className="diagnostic-facts">
                <dt>{t('vw_diagFactAlert')}</dt>
                <dd className="mono">{value.alert.id}</dd>
                <dt>{t('vw_diagFactHostTarget')}</dt>
                <dd>
                  {value.host?.name || value.alert.collectorId || t('vw_diagNoSingleHost')} /{' '}
                  {value.alert.targetId || t('vw_diagUnspecified')}
                </dd>
                <dt>{t('vw_diagFactGeneratedAt')}</dt>
                <dd>{ts(value.generatedAt)}</dd>
                <dt>{t('vw_diagFactLastSeen')}</dt>
                <dd>{value.host ? ts(value.host.lastSeen) : t('vw_diagNoHostInfo')}</dd>
                <dt>{t('vw_diagFactWindow')}</dt>
                <dd>
                  {ts(value.window.from)} ～ {ts(value.window.to)}
                </dd>
                <dt>{t('vw_diagFactClockOffset')}</dt>
                <dd>
                  {value.host
                    ? t('vw_diagClockOffsetVal', { ms: value.host.clockOffsetMs })
                    : t('vw_diagNoClockInfo')}
                </dd>
              </dl>
              <div className="row-actions">
                <button className="button primary" onClick={() => void copy()}>
                  {t('vw_diagCopyForAgent')}
                </button>
                <button className="button" onClick={download}>
                  {t('vw_diagDownloadJson')}
                </button>
              </div>
              {message && <p role="status">{message}</p>}
              <details>
                <summary>{t('vw_diagHandoffSummary')}</summary>
                <textarea aria-label={t('vw_diagHandoffAria')} readOnly value={text} rows={12} />
              </details>
            </div>
          </Panel>
          <Panel title={t('vw_diagPanelIntegrity')} className="diagnostic-panel">
            <div className="diagnostic-content">
              <ul>
                {value.notes.map((note, i) => (
                  <li key={i}>{localizeDiagnosticText(note, lang, t)}</li>
                ))}
              </ul>
              <div className="diagnostic-coverage">
                {value.coverage.map((entry) => (
                  <article key={entry.section}>
                    <strong>{sectionKeys[entry.section] ? t(sectionKeys[entry.section]) : entry.section}</strong>
                    <span>
                      {entry.available
                        ? t('vw_diagCoverageAvailable', { rows: entry.rows })
                        : t('vw_diagCoverageUnavailable')}
                      {t('vw_diagCoverageLimit', { limit: entry.limit })}
                      {entry.truncated ? t('vw_diagCoverageTruncated') : ''}
                    </span>
                    {entry.rawCompleteFrom > 0 && (
                      <small>{t('vw_diagRawCompleteFrom', { time: ts(entry.rawCompleteFrom) })}</small>
                    )}
                    {entry.reason && <p>{localizeDiagnosticText(entry.reason, lang, t)}</p>}
                  </article>
                ))}
              </div>
            </div>
          </Panel>
          <Panel title={t('vw_diagPanelProcesses')} className="diagnostic-panel">
            <div className="diagnostic-content">
              {value.snapshots.length ? (
                value.snapshots.map((snapshot) => (
                  <article className="diagnostic-snapshot" key={snapshot.role}>
                    <h3>
                      {snapshotRoleKeys[snapshot.role] ? t(snapshotRoleKeys[snapshot.role]) : snapshot.role}{' '}
                      · {ts(snapshot.ts)}
                    </h3>
                    <p>
                      <Badge state={snapshot.state} /> {t('vw_diagSnapProcessPrefix')}
                      {processStatusKeys[snapshot.process]
                        ? t(processStatusKeys[snapshot.process])
                        : t('vw_diagSnapUnrecorded')}
                      {snapshot.port &&
                        t('vw_diagSnapPortPrefix') +
                          (portStatusKeys[snapshot.port]
                            ? t(portStatusKeys[snapshot.port])
                            : t('vw_diagSnapUnrecorded'))}
                      {snapshot.service &&
                        t('vw_diagSnapServicePrefix') +
                          (serviceStatusKeys[snapshot.service]
                            ? t(serviceStatusKeys[snapshot.service])
                            : t('vw_diagSnapUnrecorded'))}
                    </p>
                    {snapshot.processesTruncated && (
                      <p className="notice notice-warning">{t('vw_diagProcessesTruncated')}</p>
                    )}
                    {snapshot.processes.length ? (
                      <div className="diagnostic-processes">
                        {snapshot.processes.map((process, i) => (
                          <article key={i}>
                            <strong>
                              {process.name} · PID {process.pid}
                            </strong>
                            <p className="mono small muted">{process.exe}</p>
                            <span>
                              {t('vw_diagProcUsage', {
                                cpu: process.cpuPercent.toFixed(1),
                                mem: (process.rss / 1048576).toFixed(1),
                              })}
                            </span>
                          </article>
                        ))}
                      </div>
                    ) : (
                      <p className="muted">{t('vw_diagNoMatchedProcs')}</p>
                    )}
                  </article>
                ))
              ) : (
                <p className="muted">{t('vw_diagNoProcEvidence')}</p>
              )}
            </div>
          </Panel>
          <Panel title={t('vw_diagSecEvents')} className="diagnostic-panel">
            <div className="diagnostic-content">
              {value.events.length ? (
                <div className="diagnostic-events">
                  {value.events.map((event) => (
                    <article key={event.channel + event.recordId + event.ts}>
                      <time>{ts(event.ts)}</time>
                      <strong>{localizeDiagnosticText(event.summary, lang, t)}</strong>
                      <span>
                        {t('vw_diagEventMeta', {
                          provider: event.provider,
                          eventId: event.eventId,
                          subject: event.subject,
                        })}
                      </span>
                      <small className="mono">{t('vw_diagEventRecord', { recordId: event.recordId })}</small>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="muted">{t('vw_diagNoEvents')}</p>
              )}
            </div>
          </Panel>
          <Panel title={t('vw_diagPanelChangesGaps')} className="diagnostic-panel">
            <div className="diagnostic-content">
              {value.changes.map((change, i) => (
                <p key={'change' + i}>
                  {ts(change.ts)} ·{' '}
                  {changeKeys[change.change] ? t(changeKeys[change.change]) : change.change} ·{' '}
                  {change.name} <span className="muted small">{change.scope}</span>
                </p>
              ))}
              {value.collectorEvents.map((event, i) => (
                <p key={'gap' + i}>
                  {ts(event.ts)} · {event.kind} · {t('vw_diagGapDropped', { count: event.dropped })}{' '}
                  <span className="muted small">{event.sourceTable}</span>
                </p>
              ))}
              {!value.changes.length && !value.collectorEvents.length && (
                <p className="muted">{t('vw_diagNoChangesGaps')}</p>
              )}
            </div>
          </Panel>
          <Panel title={t('vw_diagPanelProbesMetrics')} className="diagnostic-panel">
            <div className="diagnostic-content">
              {value.probes.map((probe, i) => (
                <p key={'probe' + i}>
                  {ts(probe.ts)} · {probe.type || t('vw_diagUnrecordedType')} #{probe.probe} ·{' '}
                  {probe.ok ? t('vw_diagProbeOk') : t('vw_diagProbeFail')} · {probe.latencyMs} ms
                </p>
              ))}
              {value.metrics.map((metric, i) => (
                <p key={'metric' + i}>
                  {t('vw_diagMetricLine', {
                    time: ts(metric.ts),
                    cpu: metric.cpuPercent.toFixed(1),
                    mem: metric.memoryPercent.toFixed(1),
                  })}
                </p>
              ))}
              {!value.probes.length && !value.metrics.length && (
                <p className="muted">{t('vw_diagNoProbesMetrics')}</p>
              )}
            </div>
          </Panel>
          <Panel title={t('vw_diagPanelNextSteps')} className="diagnostic-panel">
            <div className="diagnostic-content">
              <ol>
                {value.nextSteps.map((step, i) => (
                  <li key={i}>{localizeDiagnosticText(step, lang, t)}</li>
                ))}
              </ol>
            </div>
          </Panel>
        </>
      )}
    </div>
  )
}
