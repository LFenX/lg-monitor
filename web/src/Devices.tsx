/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { APIError } from './api'
import type { API } from './api'
import { useGate } from './access'
import {
  androidDeviceCopy,
  isAndroidCompanionMode,
  isEmptyAndroidCompanionDevice,
  useAndroidHostInfo,
} from './android'
import { Avatar } from './avatar'
import { Glyph } from './glyphs'
import { type MessageKey, type Translate, useI18n } from './i18n'
import { ago } from './kit'
import { localizeNotifierName, localizeReason } from './monitor-text'
import { PageLoading } from './loading'
import { bytes } from './model'
import { OSBadge } from './os'
import { Dialog } from './parts'
import { useAppEnv, useAppLive, useAppNav, useResource, useVisibleInterval } from './state'
import { Dot } from './status'
import type {
  Alert,
  CloudDeviceSystem,
  Device,
  DeviceAlert,
  DeviceAlerts,
  DeviceHistory,
  DeviceSystem,
  ProcessUsage,
} from './types'
import './devices.css'

const Chart = lazy(() => import('./Chart').then((value) => ({ default: value.Chart })))

/*
 * Device monitoring: the computers themselves rather than the services on them. Numbers over time (CPU, memory,
 * swap, disks, what each program and container uses), and warnings when one is about to run out, such as memory
 * before the system starts killing processes.
 */

type Level = 'ok' | 'warn' | 'bad'
const level = (value: number, warn: number, bad: number): Level =>
  value >= bad ? 'bad' : value >= warn ? 'warn' : 'ok'
const pct = (value?: number | null) =>
  typeof value === 'number' && Number.isFinite(value)
    ? (value >= 10 ? value.toFixed(1) : value.toFixed(2)) + '%'
    : '—'
const rate = (value: number) => bytes(value) + '/s'

/* How close the machine is to running out of memory: memory itself, and swap that is filling up as it compensates. */
export function memoryRisk(system: DeviceSystem): Level {
  const memory = level(system.memoryPercent, 85, 92)
  const swapping = system.swapTotal ? level(system.swapPercent || 0, 60, 85) : 'ok'
  if (memory === 'bad' || (memory === 'warn' && swapping === 'bad')) return 'bad'
  if (memory === 'warn' || swapping === 'bad') return 'warn'
  return 'ok'
}

function Bar({ value, tone }: { value: number; tone?: Level }) {
  return (
    <span className="dv-bar" data-tone={tone}>
      <i style={{ width: Math.max(0, Math.min(100, value)) + '%' }} />
    </span>
  )
}

function Ring({ value, tone }: { value: number; tone: Level }) {
  const r = 34
  const c = 2 * Math.PI * r
  return (
    <svg className="dv-ring" data-tone={tone} viewBox="0 0 84 84" aria-hidden="true">
      <circle cx="42" cy="42" r={r} className="track" />
      <circle
        cx="42"
        cy="42"
        r={r}
        className="value"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - Math.max(0, Math.min(100, value)) / 100)}
      />
    </svg>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="dv-row">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

function CPUCard({ system, processCount }: { system: DeviceSystem; processCount?: number }) {
  const { t } = useI18n()
  const [cores, setCores] = useState(false)
  const tone = level(system.cpuPercent, 75, 90)
  return (
    <article className="dv-card" data-kind="cpu">
      <h3>
        <i className="dv-key" data-kind="cpu" />
        {t('vw_overviewCpuUsage')}
      </h3>
      <div className="dv-cpu">
        <span className="dv-ring-box">
          <Ring value={system.cpuPercent} tone={tone} />
          <b>{pct(system.cpuPercent)}</b>
        </span>
        <dl>
          {system.cpuCores ? <Row label={t('vw_devCores')} value={String(system.cpuCores)} /> : null}
          {system.load1 ? (
            <Row
              label={t('vw_devLoad1515')}
              value={[system.load1, system.load5 || 0, system.load15 || 0]
                .map((v) => v.toFixed(2))
                .join(' / ')}
            />
          ) : null}
          {system.load1 && system.cpuCores ? (
            <Row
              label={t('vw_devLoadPerCore')}
              value={((system.load1 / system.cpuCores) * 100).toFixed(0) + '%'}
            />
          ) : null}
          {processCount ? <Row label={t('vw_devProcessCount')} value={String(processCount)} /> : null}
        </dl>
      </div>
      {system.corePercent && system.corePercent.length > 1 && (
        <>
          <button type="button" className="dv-more" aria-expanded={cores} onClick={() => setCores((v) => !v)}>
            {cores
              ? t('vw_devHideCores')
              : t('vw_devPerCoreCount', { count: system.corePercent.length })}
          </button>
          {cores ? (
            <ul className="dv-cores" aria-label={t('vw_devCpuCoresAria')}>
              {system.corePercent.map((value, index) => (
                <li key={index}>
                  <span>#{index}</span>
                  <Bar value={value} tone={level(value, 75, 90)} />
                  <em>{value.toFixed(0)}%</em>
                </li>
              ))}
            </ul>
          ) : (
            <div className="dv-spark" aria-hidden="true">
              {system.corePercent.map((value, index) => (
                <i
                  key={index}
                  style={{ height: Math.max(6, value) + '%' }}
                  data-tone={level(value, 75, 90)}
                />
              ))}
            </div>
          )}
        </>
      )}
    </article>
  )
}

function MemoryCard({ system }: { system: DeviceSystem }) {
  const { t } = useI18n()
  const risk = memoryRisk(system)
  return (
    <article className="dv-card" data-kind="memory" data-risk={risk === 'ok' ? undefined : risk}>
      <h3>
        <i className="dv-key" data-kind="memory" />
        {t('vw_compMemory')}
        {risk !== 'ok' && (
          <span className="dv-risk" data-tone={risk}>
            {risk === 'bad' ? t('vw_devMemRiskBad') : t('vw_devMemRiskWarn')}
          </span>
        )}
      </h3>
      <p className="dv-big" data-tone={level(system.memoryPercent, 85, 92)}>
        {pct(system.memoryPercent)}
      </p>
      <Bar value={system.memoryPercent} tone={level(system.memoryPercent, 85, 92)} />
      {system.memoryTotal > 0 && system.memoryCached ? (
        <div className="dv-mem-stack" role="img" aria-label={t('vw_devMemStackAria')}>
          <i
            className="is-used"
            style={{
              width:
                Math.max(
                  0,
                  Math.min(100, (Math.max(0, system.memoryUsed - system.memoryCached) / system.memoryTotal) * 100),
                ) + '%',
            }}
            title={t('vw_devMemActiveTitle', {
              value: bytes(Math.max(0, system.memoryUsed - system.memoryCached)),
            })}
          />
          <i
            className="is-cached"
            style={{ width: Math.max(0, Math.min(100, (system.memoryCached / system.memoryTotal) * 100)) + '%' }}
            title={t('vw_devMemCachedTitle', { value: bytes(system.memoryCached) })}
          />
        </div>
      ) : null}
      <dl>
        <Row
          label={t('vw_devUsedTotal')}
          value={bytes(system.memoryUsed) + ' / ' + bytes(system.memoryTotal)}
        />
        <Row label={t('vw_devAvailable')} value={bytes(system.memoryAvailable)} />
        {system.memoryCached ? <Row label={t('vw_devCached')} value={bytes(system.memoryCached)} /> : null}
      </dl>
      {system.swapTotal ? (
        <>
          <h4>
            <i className="dv-key" data-kind="swap" />
            {t('vw_devSwap')}
            <span>{pct(system.swapPercent)}</span>
          </h4>
          <Bar value={system.swapPercent || 0} tone={level(system.swapPercent || 0, 60, 85)} />
          <dl>
            <Row
              label={t('vw_devUsedTotal')}
              value={bytes(system.swapUsed) + ' / ' + bytes(system.swapTotal)}
            />
          </dl>
        </>
      ) : null}
    </article>
  )
}

function DiskCard({ system }: { system: DeviceSystem }) {
  const { t } = useI18n()
  const [showAll, setShowAll] = useState(false)
  const allDisks = [...(system.disks || [])].filter((disk) => disk.total > 0)
  const disks = showAll ? allDisks : allDisks.slice(0, 6)
  return (
    <article className="dv-card" data-kind="disk">
      <h3>
        <i className="dv-key" data-kind="disk" />
        {t('vw_devDisks')}
        {allDisks.length > 0 && <span className="dv-count-tag">{allDisks.length}</span>}
      </h3>
      {disks.length ? (
        <>
          <ul className="dv-disks">
            {disks.map((disk) => (
              <li key={disk.path}>
                <div>
                  <b title={disk.path}>{disk.path}</b>
                  <span>{pct(disk.usedPercent)}</span>
                </div>
                <Bar value={disk.usedPercent} tone={level(disk.usedPercent, 80, 90)} />
                <small>
                  {t('vw_devDiskFree')} {bytes(disk.free)} / {bytes(disk.total)}
                </small>
              </li>
            ))}
          </ul>
          {allDisks.length > 6 && (
            <button
              type="button"
              className="lm-btn ghost small dv-more-btn"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? t('vw_devShowLess') : t('vw_devShowAllDisks', { count: allDisks.length })}
            </button>
          )}
        </>
      ) : (
        <p className="lm-muted">{t('vw_devNoDisks')}</p>
      )}
    </article>
  )
}

function formatUptime(seconds: number, t: Translate): string {
  const safe = Math.max(0, Math.floor(seconds || 0))
  const days = Math.floor(safe / 86400)
  const hours = Math.floor((safe % 86400) / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  if (days > 0) return t('vw_devUptimeDaysHours', { days, hours })
  if (hours > 0)
    return mins > 0 ? t('vw_devUptimeHoursMins', { hours, mins }) : t('vw_devUptimeHours', { hours })
  if (mins > 0) return t('vw_devUptimeMins', { mins })
  return t('vw_devUptimeJustBooted')
}

function SystemCard({ system }: { system: DeviceSystem }) {
  const { t } = useI18n()
  const [showAll, setShowAll] = useState(false)
  const allNets = [...(system.networks || [])].sort(
    (a, b) => b.sendBytesPerSec + b.receiveBytesPerSec - (a.sendBytesPerSec + a.receiveBytesPerSec),
  )
  const networks = showAll ? allNets : allNets.slice(0, 4)
  const peakRate = Math.max(1, ...allNets.map((n) => n.sendBytesPerSec + n.receiveBytesPerSec))
  return (
    <article className="dv-card" data-kind="system">
      <h3>
        <i className="dv-key" data-kind="system" />
        {t('vw_devNetAndUptime')}
      </h3>
      <dl>
        <Row label={t('vw_devUptimeLabel')} value={formatUptime(system.uptimeSeconds, t)} />
      </dl>
      <ul className="dv-nets">
        {networks.map((network) => {
          const totalNet = network.sendBytesPerSec + network.receiveBytesPerSec
          const width = totalNet > 0 ? Math.max(4, Math.min(100, (totalNet / peakRate) * 100)) : 0
          return (
            <li key={network.name} className="dv-net-row">
              <div className="dv-net-line">
                <b title={network.name}>{network.name}</b>
                <span>↑ {rate(network.sendBytesPerSec)}</span>
                <span>↓ {rate(network.receiveBytesPerSec)}</span>
              </div>
              {width > 0 && (
                <span className="dv-mini-bar" aria-hidden="true">
                  <i style={{ width: width + '%' }} />
                </span>
              )}
            </li>
          )
        })}
      </ul>
      {allNets.length > 4 && (
        <button
          type="button"
          className="lm-btn ghost small dv-more-btn"
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? t('vw_devShowLess') : t('vw_devShowAllNets', { count: allNets.length })}
        </button>
      )}
    </article>
  )
}

/* Where the memory goes: each program (its processes added up) and each container, largest first. */
/* Names a program row for the device page only: matching and alerts keep using the process itself. */
function RenameProgram({ item, close, saved }: { item: ProcessUsage; close: () => void; saved: () => void }) {
  const { t } = useI18n()
  const { api } = useAppEnv()
  const [name, setName] = useState(item.displayName || '')
  const [wholeName, setWholeName] = useState(!item.detail)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = (value: string) => {
    setBusy(true)
    setError('')
    api
      .request('/devices/program-names', {
        method: 'PUT',
        body: JSON.stringify({
          process: item.name,
          detail: wholeName ? '' : item.detail || '',
          name: value.trim(),
        }),
      })
      .then(() => {
        saved()
        close()
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : t('vw_devNotSaved')))
      .finally(() => setBusy(false))
  }
  return (
    <Dialog title={t('vw_devRenameTitle')} close={close}>
      <form
        className="dv-rename-form"
        onSubmit={(event) => {
          event.preventDefault()
          save(name)
        }}
      >
        <p className="lm-muted lm-small">{t('vw_devRenameDesc')}</p>
        <p className="dv-rename-source">
          <code>{item.name}</code>
          {item.detail && <code>{item.detail}</code>}
        </p>
        <input
          className="lm-input"
          value={name}
          maxLength={40}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('vw_devRenamePlaceholder')}
          aria-label={t('vw_devRenameInputAria')}
        />
        {item.detail && (
          <label className="dv-rename-scope">
            <input
              type="checkbox"
              checked={wholeName}
              onChange={(event) => setWholeName(event.target.checked)}
            />
            {t('vw_devRenameWholeScope', { name: item.name, detail: item.detail })}
          </label>
        )}
        {error && <p className="lm-error">{error}</p>}
        <div className="dv-rename-actions">
          {item.displayName && (
            <button type="button" className="lm-btn ghost" disabled={busy} onClick={() => save('')}>
              {t('vw_devRenameResetBtn')}
            </button>
          )}
          <button type="submit" className="lm-btn primary" disabled={busy || !name.trim()}>
            {t('save')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Usage({ device, renamed }: { device: Device; renamed?: () => void }) {
  const { now } = useAppEnv()
  const { lang, t } = useI18n()
  const gate = useGate()
  const [renaming, setRenaming] = useState<ProcessUsage>()
  const usage = device.usage
  const total = device.system?.memoryTotal || 0
  const containers = useMemo(() => usage?.containers || [], [usage?.containers])
  const [tab, setTab] = useState<'programs' | 'containers'>('programs')
  useEffect(() => {
    if (!containers.length && tab === 'containers') setTab('programs')
  }, [containers.length, tab])
  const [search, setSearch] = useState('')
  const [sortBy, setSortBy] = useState<'memory' | 'cpu' | 'name'>('memory')
  const [sortAsc, setSortAsc] = useState(false)
  const toggleSort = (col: 'memory' | 'cpu' | 'name') => {
    if (sortBy === col) setSortAsc((v) => !v)
    else {
      setSortBy(col)
      setSortAsc(col === 'name')
    }
  }
  const q = search.trim().toLowerCase()
  const dir = sortAsc ? 1 : -1
  const numVal = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const sortedContainers = useMemo(() => {
    const list = q ? containers.filter((c) => c.name.toLowerCase().includes(q)) : containers
    return [...list].sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name) * dir
      if (sortBy === 'cpu') {
        const diff = (numVal(a.cpuPercent) - numVal(b.cpuPercent)) * dir
        return diff || numVal(b.memoryUsed) - numVal(a.memoryUsed)
      }
      return (numVal(a.memoryUsed) - numVal(b.memoryUsed)) * dir || a.name.localeCompare(b.name)
    })
  }, [containers, q, sortBy, dir])
  const sortedPrograms = useMemo(() => {
    const base = usage?.top || []
    const list = q
      ? base.filter((p) => (p.displayName || p.name + ' ' + (p.detail || '')).toLowerCase().includes(q))
      : base
    return [...list].sort((a, b) => {
      const na = a.displayName || a.name
      const nb = b.displayName || b.name
      if (sortBy === 'name') return na.localeCompare(nb) * dir
      if (sortBy === 'cpu') {
        const diff = (numVal(a.cpuPercent) - numVal(b.cpuPercent)) * dir
        return diff || numVal(b.rss) - numVal(a.rss)
      }
      return (numVal(a.rss) - numVal(b.rss)) * dir || na.localeCompare(nb)
    })
  }, [usage?.top, q, sortBy, dir])
  let maxMem = 1
  if (tab === 'containers') {
    for (const c of sortedContainers) {
      if (c.memoryUsed > maxMem) maxMem = c.memoryUsed
    }
  } else {
    for (const p of sortedPrograms) {
      if (p.rss > maxMem) maxMem = p.rss
    }
  }
  if (!usage) return null
  const share = (value: number) => (total ? ((value / total) * 100).toFixed(1) + '%' : '—')
  const arrow = (col: 'memory' | 'cpu' | 'name') => (sortBy === col ? (sortAsc ? ' ↑' : ' ↓') : '')
  return (
    <section className="dv-usage" aria-label={t('vw_devUsageTitle')}>
      <header>
        <h3>{t('vw_devUsageTitle')}</h3>
        <small>
          {t('vw_devUsageSampledPrefix')}
          {ago(usage.ts, now(), lang, t)}
        </small>
        <input
          type="search"
          className="lm-input dv-usage-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('vw_devUsageFilterPlaceholder')}
          aria-label={t('vw_devUsageFilterAria')}
        />
        {containers.length > 0 && (
          <div className="lm-seg" role="group" aria-label={t('vw_devUsageSwitchAria')}>
            <button aria-pressed={tab === 'programs'} onClick={() => setTab('programs')}>
              {t('vw_devTabPrograms')}
            </button>
            <button aria-pressed={tab === 'containers'} onClick={() => setTab('containers')}>
              {t('vw_devTabContainers')} · {containers.length}
            </button>
          </div>
        )}
      </header>
      {usage.containerError && <p className="lm-note">{localizeReason(usage.containerError, lang, t)}</p>}
      <div className="dv-table-wrap">
        <table className="dv-table">
          <thead>
            <tr>
              <th>
                <button type="button" className="dv-sort" onClick={() => toggleSort('name')}>
                  {tab === 'containers' ? t('vw_devTabContainers') : t('vw_devTabPrograms')}
                  {arrow('name')}
                </button>
              </th>
              <th>
                <button type="button" className="dv-sort" onClick={() => toggleSort('memory')}>
                  {t('vw_compMemory')}
                  {arrow('memory')}
                </button>
              </th>
              <th>{t('vw_devOfTotal')}</th>
              <th>
                <button type="button" className="dv-sort" onClick={() => toggleSort('cpu')}>
                  CPU{arrow('cpu')}
                </button>
              </th>
              <th>{t('vw_devNotesCol')}</th>
            </tr>
          </thead>
          <tbody>
            {tab === 'containers'
              ? sortedContainers.map((item) => (
                  <tr key={item.id || item.name} data-tone={item.memoryPercent >= 90 ? 'bad' : undefined}>
                    <td>{item.name}</td>
                    <td>
                      <span className="dv-cell-bar">
                        <i style={{ width: Math.max(2, (item.memoryUsed / maxMem) * 48) + 'px' }} />
                        {bytes(item.memoryUsed)}
                      </span>
                    </td>
                    <td>{share(item.memoryUsed)}</td>
                    <td>{pct(item.cpuPercent)}</td>
                    <td>
                      {item.memoryLimit ? t('vw_devContainerLimitShare', { pct: pct(item.memoryPercent) }) : ''}
                      {'PIDs ' + item.pids}
                    </td>
                  </tr>
                ))
              : sortedPrograms.map((item) => (
                  <tr key={item.name + '|' + (item.detail || '')}>
                    <td>
                      <span className="dv-program">
                        <span>
                          <b
                            title={
                              item.displayName
                                ? item.name + (item.detail ? ' · ' + item.detail : '')
                                : undefined
                            }
                          >
                            {item.displayName || item.name}
                          </b>
                          {(item.displayName || item.detail) && (
                            <small>
                              {[item.displayName ? item.name : '', item.detail].filter(Boolean).join(' · ')}
                            </small>
                          )}
                        </span>
                        {renamed && (
                          <button
                            type="button"
                            className="dv-rename"
                            aria-label={t('vw_devRenameBtnAria', { name: item.displayName || item.name })}
                            title={t('vw_devRenameBtnTitle')}
                            onClick={() => gate('config', t('vw_devRenameTitle'), () => setRenaming(item))}
                          >
                            <Glyph name="edit" size={12} />
                          </button>
                        )}
                      </span>
                    </td>
                    <td>
                      <span className="dv-cell-bar">
                        <i style={{ width: Math.max(2, (item.rss / maxMem) * 48) + 'px' }} />
                        {bytes(item.rss)}
                      </span>
                    </td>
                    <td>{share(item.rss)}</td>
                    <td>{pct(item.cpuPercent)}</td>
                    <td>
                      {item.count > 1
                        ? t('vw_devProcessesCount', { count: item.count })
                        : 'PID ' + (item.pid ?? '')}
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      {renaming && renamed && (
        <RenameProgram item={renaming} close={() => setRenaming(undefined)} saved={renamed} />
      )}
    </section>
  )
}

type Window = '1h' | '6h' | '24h' | '7d'
const windows: Record<Window, { ms: number; step: string }> = {
  '1h': { ms: 3600_000, step: 'raw' },
  '6h': { ms: 6 * 3600_000, step: '1m' },
  '24h': { ms: 24 * 3600_000, step: '1m' },
  '7d': { ms: 7 * 24 * 3600_000, step: '1h' },
}

/* A synced device's curves: the same ranges, read from what it sent rather than from this computer's store. */
function syncedSeries(history: DeviceHistory, span: Window) {
  const series = history.series.find((item) => item.span === span)
  if (!series) return { lists: [] as [number, number][][], from: 0, to: 0 }
  const lists = [series.cpu, series.mem, series.swap || []].map((values) =>
    values.flatMap((value, index) =>
      value >= 0 ? [[series.from + index * series.step, value] as [number, number]] : [],
    ),
  )
  return { lists, from: series.from, to: series.from + (series.cpu.length - 1) * series.step }
}

const batchMetricsUnsupported = new WeakSet<API>()

type RawMetricPt = { ts: number; average: number; max: number; resource?: string; name?: string }
type RawHistorySeries = { nameKey?: MessageKey; rawName?: string; data: [number, number][] }
type RawHistoryPayload = {
  from: number
  to: number
  series: RawHistorySeries[]
  unit: string
  titleKey: MessageKey
}

function parseBatchedMetrics(payload: unknown, names: string[]): RawMetricPt[][] | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  const mapSource =
    record.series && typeof record.series === 'object' && !Array.isArray(record.series)
      ? (record.series as Record<string, unknown>)
      : record.metrics && typeof record.metrics === 'object' && !Array.isArray(record.metrics)
        ? (record.metrics as Record<string, unknown>)
        : null
  if (mapSource) {
    return names.map((name) => (Array.isArray(mapSource[name]) ? (mapSource[name] as RawMetricPt[]) : []))
  }
  if (Array.isArray(record.metrics)) {
    const rows = record.metrics as RawMetricPt[]
    if (rows.length > 0 && rows.every((pt) => typeof pt?.name !== 'string')) return null
    const grouped = new Map<string, RawMetricPt[]>()
    for (const pt of rows) {
      if (!pt?.name) continue
      const list = grouped.get(pt.name)
      if (list) list.push(pt)
      else grouped.set(pt.name, [pt])
    }
    return names.map((name) => grouped.get(name) || [])
  }
  return null
}

function History({ device, synced }: { device: Device; synced?: DeviceHistory }) {
  const { t } = useI18n()
  const { api, now } = useAppEnv()
  const [span, setSpan] = useState<Window>('6h')
  const [metricTab, setMetricTab] = useState<'core' | 'network' | 'disk' | 'load'>('core')
  const [tick, setTick] = useState(0)
  useVisibleInterval(() => setTick((value) => value + 1), 60_000)
  const effectiveTab = synced ? 'core' : metricTab
  const historyKey = device.id + ':' + effectiveTab + ':' + span + (synced ? ':synced' : '')
  const history = useResource<RawHistoryPayload>(
    async (signal) => {
      if (synced) {
        const value = syncedSeries(synced, span)
        const defs: { nameKey?: MessageKey; rawName?: string }[] = [
          { rawName: 'CPU' },
          { nameKey: 'vw_compMemory' },
          { nameKey: 'vw_devSwap' },
        ]
        return {
          from: value.from,
          to: value.to,
          series: defs
            .map((def, i) => ({
              ...def,
              data: (value.lists[i] || []).map(
                ([ts, average]) => [ts, Math.round(average * 10) / 10] as [number, number],
              ),
            }))
            .filter((s) => s.data.length > 0),
          unit: '%',
          titleKey: 'vw_devChartCoreTitle',
        }
      }
      const to = now()
      const from = to - windows[span].ms
      const step = windows[span].step
      const fetchMetric = (name: string) =>
        api
          .request<{ metrics: RawMetricPt[] }>(
            `/metrics?collector=${encodeURIComponent(device.id)}&name=${encodeURIComponent(name)}&from=${from}&to=${to}&step=${step}`,
            { signal },
          )
          .then((v) => v.metrics || [])
          .catch(() => [] as RawMetricPt[])
      const fetchMetricsBatch = async (names: string[]): Promise<RawMetricPt[][]> => {
        if (!batchMetricsUnsupported.has(api) && names.length > 1) {
          try {
            const payload = await api.request<unknown>(
              `/metrics?collector=${encodeURIComponent(device.id)}&names=${names.map(encodeURIComponent).join(',')}&from=${from}&to=${to}&step=${step}`,
              { signal },
            )
            const parsed = parseBatchedMetrics(payload, names)
            if (parsed) return parsed
            batchMetricsUnsupported.add(api)
          } catch (err: unknown) {
            if (signal.aborted) throw err
            if (err instanceof APIError && [400, 404, 405, 501].includes(err.status)) {
              batchMetricsUnsupported.add(api)
            }
          }
        }
        return Promise.all(names.map(fetchMetric))
      }
      if (effectiveTab === 'network') {
        const [tx, rx] = await fetchMetricsBatch([
          'network.send_bytes_per_sec',
          'network.receive_bytes_per_sec',
        ])
        const sumByTs = (pts: RawMetricPt[]) => {
          const map = new Map<number, number>()
          for (const p of pts) map.set(p.ts, (map.get(p.ts) || 0) + p.average)
          return [...map.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([ts, v]) => [ts, Math.round(v)] as [number, number])
        }
        return {
          from,
          to,
          series: [
            { nameKey: 'vw_devChartNetSend' as MessageKey, data: sumByTs(tx) },
            { nameKey: 'vw_devChartNetRecv' as MessageKey, data: sumByTs(rx) },
          ].filter((s) => s.data.length > 0),
          unit: 'bytes/s',
          titleKey: 'vw_devChartNetTitle',
        }
      }
      if (effectiveTab === 'disk') {
        const pts = await fetchMetric('disk.used_percent')
        const byPath = new Map<string, [number, number][]>()
        for (const p of pts) {
          const key = p.resource || ''
          const arr = byPath.get(key) || []
          arr.push([p.ts, Math.round(p.average * 10) / 10])
          byPath.set(key, arr)
        }
        return {
          from,
          to,
          series: [...byPath.entries()].slice(0, 6).map(([name, data]) => ({
            rawName: name || undefined,
            nameKey: name ? undefined : ('vw_devDisks' as MessageKey),
            data: data.sort((a, b) => a[0] - b[0]),
          })),
          unit: '%',
          titleKey: 'vw_devChartDiskTitle',
        }
      }
      if (effectiveTab === 'load') {
        const pts = await fetchMetric('system.load1')
        return {
          from,
          to,
          series: pts.length
            ? [
                {
                  nameKey: 'vw_devChartLoad1m' as MessageKey,
                  data: pts.map((p) => [p.ts, Math.round(p.average * 100) / 100] as [number, number]),
                },
              ]
            : [],
          unit: '',
          titleKey: 'vw_devChartLoadTitle',
        }
      }
      const names = ['system.cpu_percent', 'system.memory_percent', 'system.swap_percent']
      const defs: { nameKey?: MessageKey; rawName?: string }[] = [
        { rawName: 'CPU' },
        { nameKey: 'vw_compMemory' },
        { nameKey: 'vw_devSwap' },
      ]
      const lists = await fetchMetricsBatch(names)
      return {
        from,
        to,
        series: lists
          .map((pts, i) => ({
            ...defs[i],
            data: pts.map((p) => [p.ts, Math.round(p.average * 10) / 10] as [number, number]),
          }))
          .filter((s) => s.data.length > 0),
        unit: '%',
        titleKey: 'vw_devChartCoreTitle',
      }
    },
    [api, device.id, span, effectiveTab, tick, synced],
    historyKey,
    { cacheKey: 'device-history:' + historyKey },
  )
  const series = useMemo(
    () =>
      (history.value?.series || []).map((item) => ({
        name: item.nameKey ? t(item.nameKey) : item.rawName || '',
        data: item.data,
      })),
    [history.value?.series, t],
  )
  const chartTitle = history.value?.titleKey ? t(history.value.titleKey) : t('vw_devHistoryTitle')
  return (
    <section className="dv-history" aria-label={t('vw_devHistoryTitle')}>
      <header>
        <h3>{t('vw_devHistoryTitle')}</h3>
        {!synced && (
          <div className="lm-seg" role="group" aria-label={t('vw_devHistoryMetricGroupAria')}>
            {(
              [
                ['core', t('vw_devHistoryTabCore')],
                ['network', t('vw_devHistoryTabNetwork')],
                ['disk', t('vw_devDisks')],
                ['load', t('vw_devHistoryTabLoad')],
              ] as const
            ).map(([id, label]) => (
              <button key={id} aria-pressed={metricTab === id} onClick={() => setMetricTab(id)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="lm-seg" role="group" aria-label={t('vw_sharedTeamsTimeRange')}>
          {(Object.keys(windows) as Window[]).map((key) => (
            <button key={key} aria-pressed={span === key} onClick={() => setSpan(key)}>
              {key}
            </button>
          ))}
        </div>
      </header>
      {series.length ? (
        <Suspense fallback={<PageLoading rows={2} />}>
          <Chart
            title={chartTitle}
            series={series}
            unit={history.value?.unit ?? '%'}
            period={history.value ? { from: history.value.from, to: history.value.to } : undefined}
          />
        </Suspense>
      ) : (
        <p className="lm-muted">{history.loading ? t('loading') : t('vw_devHistoryEmpty')}</p>
      )}
    </section>
  )
}

function DeviceSection({
  device,
  alerts,
  synced,
  renamed,
}: {
  device: Device
  alerts: Alert[]
  synced?: boolean
  renamed?: () => void
}) {
  const { now } = useAppEnv()
  const { lang, t } = useI18n()
  const system = device.system
  return (
    <section className="dv-device" id={'device-' + device.id} aria-label={device.hostname || device.id}>
      <header className="dv-device-head">
        <Glyph name="computer" size={18} />
        <h2>{device.hostname || device.id}</h2>
        <OSBadge os={device.os} />
        <span className="dv-live" data-online={device.online || undefined}>
          <Dot state={device.online ? 'up' : 'unknown'} />
          {device.online
            ? t('vw_online')
            : t('vw_devOfflineAgo', { ago: device.lastSeen ? ago(device.lastSeen, now(), lang, t) : '' })}
        </span>
        {alerts.map((alert) => (
          <a
            key={alert.id}
            className="dv-alert"
            data-severity={alert.severity}
            href={'#/alerts/' + encodeURIComponent(alert.id) + '/diagnostics'}
          >
            <Glyph name="bell" size={13} />
            {localizeReason(alert.summary, lang, t)}
          </a>
        ))}
      </header>
      {system ? (
        <>
          <div className="dv-grid">
            <CPUCard system={system} processCount={device.usage?.processCount} />
            <MemoryCard system={system} />
            <DiskCard system={system} />
            <SystemCard system={system} />
          </div>
          <Usage device={device} renamed={synced ? undefined : renamed} />
          {synced ? (
            device.history && <History device={device} synced={device.history} />
          ) : (
            <History device={device} />
          )}
        </>
      ) : (
        <p className="lm-muted">{t('vw_devNoDeviceData')}</p>
      )}
    </section>
  )
}

const presetOrder: {
  key: keyof Omit<DeviceAlerts, 'notify'>
  labelKey: MessageKey
  hintKey: MessageKey
}[] = [
  { key: 'memory', labelKey: 'vw_devPresetMemoryLabel', hintKey: 'vw_devPresetMemoryHint' },
  {
    key: 'containerMemory',
    labelKey: 'vw_devPresetContainerMemLabel',
    hintKey: 'vw_devPresetContainerMemHint',
  },
  { key: 'swap', labelKey: 'vw_devPresetSwapLabel', hintKey: 'vw_devPresetSwapHint' },
  { key: 'cpu', labelKey: 'vw_devPresetCpuLabel', hintKey: 'vw_devPresetCpuHint' },
  { key: 'disk', labelKey: 'vw_devPresetDiskLabel', hintKey: 'vw_devPresetDiskHint' },
]
const holds = ['30s', '1m', '2m', '5m', '10m', '30m']

function AlertsDialog({ close }: { close: () => void }) {
  const { lang, t } = useI18n()
  const { api, refresh } = useAppEnv()
  const current = useResource((signal) => api.request<DeviceAlerts>('/devices/alerts', { signal }), [])
  const [draft, setDraft] = useState<DeviceAlerts>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (current.value && !draft) setDraft(current.value)
  }, [current.value, draft])
  const change = (key: keyof Omit<DeviceAlerts, 'notify'>, patch: Partial<DeviceAlert>) =>
    setDraft((value) => (value ? { ...value, [key]: { ...value[key], ...patch } } : value))
  const save = () => {
    if (!draft) return
    for (const preset of presetOrder) {
      const item = draft[preset.key]
      if (!item?.enabled) continue
      const threshold = item.threshold
      if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 1 || threshold > 100) {
        setError(t('vw_devThresholdErr', { label: t(preset.labelKey) }))
        return
      }
    }
    setSaving(true)
    setError('')
    api
      .request<DeviceAlerts>('/devices/alerts', { method: 'PUT', body: JSON.stringify(draft) })
      .then(() => {
        refresh()
        close()
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : t('vw_devNotSaved')))
      .finally(() => setSaving(false))
  }
  return (
    <Dialog title={t('vw_devWarningsTitle')} close={close}>
      {!draft ? (
        current.error ? (
          <div className="dv-alerts">
            <p className="lm-note" data-tone="down">
              {current.error}
            </p>
            <div className="dv-alert-actions">
              <button type="button" className="lm-btn" onClick={close}>
                {t('close')}
              </button>
              <button type="button" className="lm-btn primary" onClick={current.reload}>
                {t('retry')}
              </button>
            </div>
          </div>
        ) : (
          <PageLoading rows={3} />
        )
      ) : (
        <div className="dv-alerts">
          <p className="lm-muted">
            {t('vw_devWarningsIntro')}
            {draft.notify?.length
              ? t('vw_devWarningsSentTo', {
                  channels: draft.notify.map((n) => localizeNotifierName(n, lang, t)).join(t('vw_listSep')),
                })
              : t('vw_devWarningsNoChannel')}
          </p>
          {presetOrder.map((preset) => {
            const item = draft[preset.key] || { threshold: 90, for: '2m' }
            const label = t(preset.labelKey)
            return (
              <div key={preset.key} className="dv-alert-row" data-on={item.enabled || undefined}>
                <label className="dv-switch">
                  <input
                    type="checkbox"
                    checked={!!item.enabled}
                    onChange={(event) => change(preset.key, { enabled: event.target.checked })}
                  />
                  <b>{label}</b>
                </label>
                <span className="dv-alert-rule">
                  {t(preset.hintKey)}
                  <input
                    className="lm-input"
                    type="number"
                    min={1}
                    max={100}
                    value={
                      typeof item.threshold === 'number' && Number.isFinite(item.threshold)
                        ? item.threshold
                        : ''
                    }
                    aria-label={t('vw_devThresholdAria', { label })}
                    onChange={(event) => {
                      const raw = event.target.value.trim()
                      if (raw === '') {
                        change(preset.key, { threshold: undefined })
                        return
                      }
                      const parsed = Number(raw)
                      change(preset.key, {
                        threshold: Number.isFinite(parsed) ? Math.max(1, Math.min(100, parsed)) : undefined,
                      })
                    }}
                  />
                  %{t('vw_devHoldJoin')}
                  <select
                    className="lm-input"
                    value={item.for || '2m'}
                    aria-label={t('vw_devHoldAria', { label })}
                    onChange={(event) => change(preset.key, { for: event.target.value })}
                  >
                    {holds.map((hold) => (
                      <option key={hold} value={hold}>
                        {hold}
                      </option>
                    ))}
                  </select>
                </span>
              </div>
            )
          })}
          {error && (
            <p className="lm-note" data-tone="down">
              {error}
            </p>
          )}
          <div className="dv-alert-actions">
            <button type="button" className="lm-btn" onClick={close}>
              {t('cancel')}
            </button>
            <button type="button" className="lm-btn primary" disabled={saving} onClick={save}>
              {saving ? t('vw_avatarSaving') : t('save')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

export function DevicesPage({ focus, cloudDevice }: { focus?: string; cloudDevice?: string }) {
  const { api } = useAppEnv()
  const { boardList, cloudDevices = [] } = useAppNav()
  const { data } = useAppLive()
  const [androidHost] = useAndroidHostInfo()
  if (cloudDevice) return <SyncedDevicesPage key={cloudDevice} deviceId={cloudDevice} />
  if (!focus && isAndroidCompanionMode(androidHost, boardList.length)) {
    const synced = cloudDevices.filter((dev) => !dev.isCurrent && !isEmptyAndroidCompanionDevice(dev))
    const target = synced.find((dev) => dev.online) || synced[0]
    if (target) return <SyncedDevicesPage key={target.id} deviceId={target.id} />
  }
  return <LocalDevicesPage focus={focus} api={api} data={data} />
}

/* Another device of the account: its last synced sample, refreshed about every five minutes. History and
   warnings stay on that computer, so this page shows neither. */
function SyncedDevicesPage({ deviceId }: { deviceId: string }) {
  const { api, now } = useAppEnv()
  const { cloudDevices = [] } = useAppNav()
  const { lang, t } = useI18n()
  const [tick, setTick] = useState(0)
  useVisibleInterval(() => setTick((value) => value + 1), 30_000)
  const resource = useResource(
    (signal) =>
      api.request<CloudDeviceSystem>('/cloud/devices/' + encodeURIComponent(deviceId) + '/system', {
        signal,
      }),
    [tick],
    deviceId,
    { cacheKey: 'cloud-device-system:' + deviceId },
  )
  const value = resource.value
  const summary = cloudDevices.find((item) => item.id === deviceId)
  const peerDevices = useMemo(
    () => cloudDevices.filter((item) => !item.isCurrent && !isEmptyAndroidCompanionDevice(item)),
    [cloudDevices],
  )
  const sampled = value?.devices.reduce((latest, device) => Math.max(latest, device.system?.ts || 0), 0) || 0
  const firstBoard = summary?.boards[0]
  const displayName = value?.deviceName || summary?.name
  return (
    <div className="lm-page wide dv-page">
      {peerDevices.length > 1 && (
        <nav className="dv-jump" aria-label={t('vw_devSwitchSyncedAria')}>
          {peerDevices.map((dev) => (
            <a
              key={dev.id}
              href={'#/cloud/' + encodeURIComponent(dev.id) + '/devices'}
              aria-current={dev.id === deviceId ? 'page' : undefined}
            >
              <Dot state={dev.downCount > 0 ? 'down' : dev.online ? 'up' : 'unknown'} />
              <span>{dev.name}</span>
            </a>
          ))}
        </nav>
      )}
      <header className="lm-head lm-head-remote">
        <div className="lm-head-main">
          <h1 className="lm-title">
            {t('vw_devPageTitle')}
            {value ? ' · ' + value.deviceName : ''}
          </h1>
          {displayName && (
            <div className="lm-remote-meta">
              <span className="lm-remote-source">
                <Avatar value={summary?.avatar} seed={deviceId} size={20} />
                <span>{t('cloudFromDevice', { name: displayName })}</span>
              </span>
              <OSBadge os={summary?.os} />
            </div>
          )}
          <p className="lm-lead lm-remote-desc">{t('vw_devSyncedLead')}</p>
        </div>
        {(sampled > 0 || firstBoard) && (
          <div className="lm-actions lm-remote-actions">
            {sampled > 0 && (
              <span className="lm-fresh is-pill" data-stale={value && !value.online ? true : undefined}>
                <i aria-hidden="true" />
                {value && !value.online
                  ? `${t('cloudDeviceOffline')} · ${ago(sampled, now(), lang, t)}`
                  : t('vw_devSampledAgo', { ago: ago(sampled, now(), lang, t) })}
              </span>
            )}
            {firstBoard && (
              <a
                className="lm-btn ghost small"
                href={
                  '#/cloud/' + encodeURIComponent(deviceId) + '/boards/' + encodeURIComponent(firstBoard.id)
                }
              >
                <Glyph name="board" size={14} />
                {firstBoard.name}
              </a>
            )}
          </div>
        )}
      </header>
      {!value ? (
        resource.error ? (
          <div className="lm-note" data-tone="down">
            <span>{resource.error}</span>
            <button type="button" className="lm-btn small" onClick={resource.reload}>
              {t('retry')}
            </button>
          </div>
        ) : (
          <PageLoading label={t('vw_devLoadingDevices')} />
        )
      ) : value.devices.length === 0 ? (
        <p className="lm-muted">{t('vw_devSyncedEmpty')}</p>
      ) : (
        value.devices.map((device) => (
          <DeviceSection
            key={device.id}
            device={{ ...device, online: value.online && device.online }}
            alerts={[]}
            synced
          />
        ))
      )}
    </div>
  )
}

function LocalDevicesPage({
  focus,
  api,
  data,
}: {
  focus?: string
  api: ReturnType<typeof useAppEnv>['api']
  data: ReturnType<typeof useAppLive>['data']
}) {
  const { t } = useI18n()
  const gate = useGate()
  const [tick, setTick] = useState(0)
  const [editing, setEditing] = useState(false)
  useVisibleInterval(() => setTick((value) => value + 1), 5000)
  const resource = useResource(
    (signal) => api.request<Device[]>('/devices', { signal }),
    [tick],
    'local-devices',
    { cacheKey: 'local-devices' },
  )
  const devices = useMemo(() => {
    const list = resource.value || []
    return focus ? list.filter((device) => device.id === focus) : list
  }, [resource.value, focus])
  const alerts = (data?.alerts || []).filter((alert) => alert.ruleId.startsWith('device-'))
  return (
    <div className="lm-page wide dv-page">
      <header className="lm-head">
        <div>
          <h1 className="lm-title">{t('vw_devPageTitle')}</h1>
          <p className="lm-lead">{androidDeviceCopy(t('vw_devLocalLead'))}</p>
        </div>
        <div className="lm-actions">
          {focus && (
            <a className="lm-btn ghost" href="#/devices">
              <Glyph name="back" size={15} />
              {t('vw_devAllDevicesBtn')}
            </a>
          )}
          <button
            className="lm-btn"
            onClick={() => gate('config', t('vw_devWarningsTitle'), () => setEditing(true))}
          >
            <Glyph name="bell" size={15} />
            {t('vw_devWarningsBtn')}
          </button>
        </div>
      </header>
      {devices.length > 1 && (
        <nav className="dv-jump" aria-label={t('vw_exploreHostSrLabel')}>
          {devices.map((device) => (
            <a key={device.id} href={'#/devices/' + encodeURIComponent(device.id)}>
              <Dot
                state={
                  device.system && memoryRisk(device.system) === 'bad'
                    ? 'down'
                    : device.online
                      ? 'up'
                      : 'unknown'
                }
              />
              {device.hostname || device.id}
            </a>
          ))}
        </nav>
      )}
      {!resource.value ? (
        resource.error ? (
          <div className="lm-note" data-tone="down">
            <span>{resource.error}</span>
            <button type="button" className="lm-btn small" onClick={resource.reload}>
              {t('retry')}
            </button>
          </div>
        ) : (
          <PageLoading label={t('vw_devLoadingDevices')} />
        )
      ) : devices.length === 0 ? (
        <p className="lm-muted">{t('vw_devNoCollectorYet')}</p>
      ) : (
        devices.map((device) => (
          <DeviceSection
            key={device.id}
            device={device}
            alerts={alerts.filter((alert) => alert.collectorId === device.id)}
            renamed={resource.reload}
          />
        ))
      )}
      {editing && <AlertsDialog close={() => setEditing(false)} />}
    </div>
  )
}
