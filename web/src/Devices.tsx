/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useGate } from './access'
import {
  androidDeviceCopy,
  isAndroidCompanionMode,
  isEmptyAndroidCompanionDevice,
  useAndroidHostInfo,
} from './android'
import { Avatar } from './avatar'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { ago } from './kit'
import { localizeNotifierName, localizeReason } from './monitor-text'
import { PageLoading } from './loading'
import { bytes } from './model'
import { OSBadge } from './os'
import { Dialog } from './parts'
import { useApp, useResource, useVisibleInterval } from './state'
import { Dot } from './status'
import { isCoarsePointer } from './viewport'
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

function useL() {
  const { lang } = useI18n()
  return (zh: string, en: string) => (lang === 'en' ? en : zh)
}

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
  const L = useL()
  const [cores, setCores] = useState(false)
  const tone = level(system.cpuPercent, 75, 90)
  return (
    <article className="dv-card" data-kind="cpu">
      <h3>
        <i className="dv-key" data-kind="cpu" />
        {L('CPU 使用率', 'CPU')}
      </h3>
      <div className="dv-cpu">
        <span className="dv-ring-box">
          <Ring value={system.cpuPercent} tone={tone} />
          <b>{pct(system.cpuPercent)}</b>
        </span>
        <dl>
          {system.cpuCores ? <Row label={L('核心', 'Cores')} value={String(system.cpuCores)} /> : null}
          {system.load1 ? (
            <Row
              label={L('负载 1/5/15', 'Load 1/5/15')}
              value={[system.load1, system.load5 || 0, system.load15 || 0]
                .map((v) => v.toFixed(2))
                .join(' / ')}
            />
          ) : null}
          {system.load1 && system.cpuCores ? (
            <Row
              label={L('负载 / 核数', 'Load per core')}
              value={((system.load1 / system.cpuCores) * 100).toFixed(0) + '%'}
            />
          ) : null}
          {processCount ? <Row label={L('进程数', 'Processes')} value={String(processCount)} /> : null}
        </dl>
      </div>
      {system.corePercent && system.corePercent.length > 1 && (
        <>
          <button type="button" className="dv-more" aria-expanded={cores} onClick={() => setCores((v) => !v)}>
            {cores
              ? L('收起各核心', 'Hide cores')
              : L('各核心', 'Per core') + ' · ' + system.corePercent.length}
          </button>
          {cores ? (
            <ul className="dv-cores" aria-label={L('CPU 各核心', 'CPU cores')}>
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
  const L = useL()
  const risk = memoryRisk(system)
  return (
    <article className="dv-card" data-kind="memory" data-risk={risk === 'ok' ? undefined : risk}>
      <h3>
        <i className="dv-key" data-kind="memory" />
        {L('内存', 'Memory')}
        {risk !== 'ok' && (
          <span className="dv-risk" data-tone={risk}>
            {risk === 'bad' ? L('即将耗尽', 'Nearly out') : L('偏高', 'High')}
          </span>
        )}
      </h3>
      <p className="dv-big" data-tone={level(system.memoryPercent, 85, 92)}>
        {pct(system.memoryPercent)}
      </p>
      <Bar value={system.memoryPercent} tone={level(system.memoryPercent, 85, 92)} />
      {system.memoryTotal > 0 && system.memoryCached ? (
        <div
          className="dv-mem-stack"
          role="img"
          aria-label={L('内存分布：活跃、缓存与空闲', 'Memory breakdown: active, cached, free')}
        >
          <i
            className="is-used"
            style={{
              width:
                Math.max(0, Math.min(100, (Math.max(0, system.memoryUsed - system.memoryCached) / system.memoryTotal) * 100)) +
                '%',
            }}
            title={L('活跃已用 ', 'Active ') + bytes(Math.max(0, system.memoryUsed - system.memoryCached))}
          />
          <i
            className="is-cached"
            style={{ width: Math.max(0, Math.min(100, (system.memoryCached / system.memoryTotal) * 100)) + '%' }}
            title={L('缓存 ', 'Cached ') + bytes(system.memoryCached)}
          />
        </div>
      ) : null}
      <dl>
        <Row
          label={L('已用 / 总量', 'Used / total')}
          value={bytes(system.memoryUsed) + ' / ' + bytes(system.memoryTotal)}
        />
        <Row label={L('可用', 'Available')} value={bytes(system.memoryAvailable)} />
        {system.memoryCached ? <Row label={L('缓存', 'Cached')} value={bytes(system.memoryCached)} /> : null}
      </dl>
      {system.swapTotal ? (
        <>
          <h4>
            <i className="dv-key" data-kind="swap" />
            {L('交换区', 'Swap')}
            <span>{pct(system.swapPercent)}</span>
          </h4>
          <Bar value={system.swapPercent || 0} tone={level(system.swapPercent || 0, 60, 85)} />
          <dl>
            <Row
              label={L('已用 / 总量', 'Used / total')}
              value={bytes(system.swapUsed) + ' / ' + bytes(system.swapTotal)}
            />
          </dl>
        </>
      ) : null}
    </article>
  )
}

function DiskCard({ system }: { system: DeviceSystem }) {
  const L = useL()
  const [showAll, setShowAll] = useState(false)
  const allDisks = [...(system.disks || [])].filter((disk) => disk.total > 0)
  const disks = showAll ? allDisks : allDisks.slice(0, 6)
  return (
    <article className="dv-card" data-kind="disk">
      <h3>
        <i className="dv-key" data-kind="disk" />
        {L('磁盘', 'Disks')}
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
                  {L('剩余', 'Free')} {bytes(disk.free)} / {bytes(disk.total)}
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
              {showAll
                ? L('收起', 'Show less')
                : L(`展开全部 (${allDisks.length})`, `Show all (${allDisks.length})`)}
            </button>
          )}
        </>
      ) : (
        <p className="lm-muted">{L('没有读到磁盘', 'No disks reported')}</p>
      )}
    </article>
  )
}

function formatUptime(seconds: number, L: ReturnType<typeof useL>): string {
  const safe = Math.max(0, Math.floor(seconds || 0))
  const days = Math.floor(safe / 86400)
  const hours = Math.floor((safe % 86400) / 3600)
  const mins = Math.floor((safe % 3600) / 60)
  if (days > 0) return L(`${days} 天 ${hours} 小时`, `${days}d ${hours}h`)
  if (hours > 0) return mins > 0 ? L(`${hours} 小时 ${mins} 分钟`, `${hours}h ${mins}m`) : L(`${hours} 小时`, `${hours}h`)
  if (mins > 0) return L(`${mins} 分钟`, `${mins}m`)
  return L('刚刚开机', '< 1m')
}

function SystemCard({ system }: { system: DeviceSystem }) {
  const L = useL()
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
        {L('网络与运行', 'Network & uptime')}
      </h3>
      <dl>
        <Row label={L('已开机', 'Uptime')} value={formatUptime(system.uptimeSeconds, L)} />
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
          {showAll
            ? L('收起', 'Show less')
            : L(`展开全部网卡 (${allNets.length})`, `Show all (${allNets.length})`)}
        </button>
      )}
    </article>
  )
}

/* Where the memory goes: each program (its processes added up) and each container, largest first. */
/* Names a program row for the device page only: matching and alerts keep using the process itself. */
function RenameProgram({ item, close, saved }: { item: ProcessUsage; close: () => void; saved: () => void }) {
  const L = useL()
  const { api } = useApp()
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
      .catch((err: unknown) => setError(err instanceof Error ? err.message : L('没有保存', 'Not saved')))
      .finally(() => setBusy(false))
  }
  return (
    <Dialog title={L('程序显示名', 'Program name')} close={close}>
      <form
        className="dv-rename-form"
        onSubmit={(event) => {
          event.preventDefault()
          save(name)
        }}
      >
        <p className="lm-muted lm-small">
          {L(
            '只改设备页上的显示，不影响进程匹配和告警。同账号的其他设备也会看到这个名字。',
            'Only changes how the device page shows it; matching and alerts are unchanged. Your other devices see it too.',
          )}
        </p>
        <p className="dv-rename-source">
          <code>{item.name}</code>
          {item.detail && <code>{item.detail}</code>}
        </p>
        <input
          className="lm-input"
          value={name}
          maxLength={40}
          autoFocus={!isCoarsePointer()}
          onChange={(event) => setName(event.target.value)}
          placeholder={L('例如：读取模型', 'For example: read model')}
          aria-label={L('显示名', 'Display name')}
        />
        {item.detail && (
          <label className="dv-rename-scope">
            <input
              type="checkbox"
              checked={wholeName}
              onChange={(event) => setWholeName(event.target.checked)}
            />
            {L(
              `所有 ${item.name} 程序都用这个名字，不只是 ${item.detail}`,
              `Use it for every ${item.name} program, not only ${item.detail}`,
            )}
          </label>
        )}
        {error && <p className="lm-error">{error}</p>}
        <div className="dv-rename-actions">
          {item.displayName && (
            <button type="button" className="lm-btn ghost" disabled={busy} onClick={() => save('')}>
              {L('恢复原名', 'Use the process name')}
            </button>
          )}
          <button type="submit" className="lm-btn primary" disabled={busy || !name.trim()}>
            {L('保存', 'Save')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function Usage({ device, renamed }: { device: Device; renamed?: () => void }) {
  const { now } = useApp()
  const { lang, t } = useI18n()
  const L = useL()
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
    <section className="dv-usage" aria-label={L('内存去向', 'Where the memory goes')}>
      <header>
        <h3>{L('内存去向', 'Where the memory goes')}</h3>
        <small>
          {L('约 30 秒采样 · ', 'Sampled about every 30 s · ')}
          {ago(usage.ts, now(), lang, t)}
        </small>
        <input
          type="search"
          className="lm-input dv-usage-search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={L('过滤程序或容器…', 'Filter…')}
          aria-label={L('过滤程序或容器', 'Filter programs or containers')}
        />
        {containers.length > 0 && (
          <div className="lm-seg" role="group" aria-label={L('看程序或容器', 'Programs or containers')}>
            <button aria-pressed={tab === 'programs'} onClick={() => setTab('programs')}>
              {L('程序', 'Programs')}
            </button>
            <button aria-pressed={tab === 'containers'} onClick={() => setTab('containers')}>
              {L('容器', 'Containers')} · {containers.length}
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
                {tab === 'containers' ? L('容器', 'Container') : L('程序', 'Program')}
                {arrow('name')}
              </button>
            </th>
            <th>
              <button type="button" className="dv-sort" onClick={() => toggleSort('memory')}>
                {L('内存', 'Memory')}
                {arrow('memory')}
              </button>
            </th>
            <th>{L('占整机', 'Of total')}</th>
            <th>
              <button type="button" className="dv-sort" onClick={() => toggleSort('cpu')}>
                CPU{arrow('cpu')}
              </button>
            </th>
            <th>{L('说明', 'Notes')}</th>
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
                    {item.memoryLimit
                      ? L(`占上限 ${pct(item.memoryPercent)} · `, `${pct(item.memoryPercent)} of limit · `)
                      : ''}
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
                          aria-label={L('改显示名：', 'Rename: ') + (item.displayName || item.name)}
                          title={L('改显示名', 'Rename')}
                          onClick={() =>
                            gate('config', L('程序显示名', 'Program name'), () => setRenaming(item))
                          }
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
                      ? L(`${item.count} 个进程`, `${item.count} processes`)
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

function History({ device, synced }: { device: Device; synced?: DeviceHistory }) {
  const L = useL()
  const { lang } = useI18n()
  const { api, now } = useApp()
  const [span, setSpan] = useState<Window>('6h')
  const [metricTab, setMetricTab] = useState<'core' | 'network' | 'disk' | 'load'>('core')
  const [tick, setTick] = useState(0)
  useVisibleInterval(() => setTick((value) => value + 1), 60_000)
  const effectiveTab = synced ? 'core' : metricTab
  const history = useResource(
    async (signal) => {
      type RawPt = { ts: number; average: number; max: number; resource?: string }
      if (synced) {
        const value = syncedSeries(synced, span)
        return {
          from: value.from,
          to: value.to,
          series: [L('CPU', 'CPU'), L('内存', 'Memory'), L('交换区', 'Swap')]
            .map((name, i) => ({
              name,
              data: (value.lists[i] || []).map(([ts, average]) => [ts, Math.round(average * 10) / 10] as [number, number]),
            }))
            .filter((s) => s.data.length > 0),
          unit: '%',
          title: L('CPU、内存和交换区', 'CPU, memory and swap'),
        }
      }
      const to = now()
      const from = to - windows[span].ms
      const fetchMetric = (name: string) =>
        api
          .request<{ metrics: RawPt[] }>(
            `/metrics?collector=${encodeURIComponent(device.id)}&name=${encodeURIComponent(name)}&from=${from}&to=${to}&step=${windows[span].step}`,
            { signal },
          )
          .then((v) => v.metrics || [])
          .catch(() => [] as RawPt[])
      if (effectiveTab === 'network') {
        const [tx, rx] = await Promise.all([
          fetchMetric('network.send_bytes_per_sec'),
          fetchMetric('network.receive_bytes_per_sec'),
        ])
        const sumByTs = (pts: RawPt[]) => {
          const map = new Map<number, number>()
          for (const p of pts) map.set(p.ts, (map.get(p.ts) || 0) + p.average)
          return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([ts, v]) => [ts, Math.round(v)] as [number, number])
        }
        return {
          from,
          to,
          series: [
            { name: L('发送 ↑', 'Send ↑'), data: sumByTs(tx) },
            { name: L('接收 ↓', 'Receive ↓'), data: sumByTs(rx) },
          ].filter((s) => s.data.length > 0),
          unit: 'bytes/s',
          title: L('网络吞吐趋势', 'Network throughput'),
        }
      }
      if (effectiveTab === 'disk') {
        const pts = await fetchMetric('disk.used_percent')
        const byPath = new Map<string, [number, number][]>()
        for (const p of pts) {
          const key = p.resource || L('磁盘', 'Disk')
          const arr = byPath.get(key) || []
          arr.push([p.ts, Math.round(p.average * 10) / 10])
          byPath.set(key, arr)
        }
        return {
          from,
          to,
          series: [...byPath.entries()].slice(0, 6).map(([name, data]) => ({
            name,
            data: data.sort((a, b) => a[0] - b[0]),
          })),
          unit: '%',
          title: L('磁盘占用趋势', 'Disk usage'),
        }
      }
      if (effectiveTab === 'load') {
        const pts = await fetchMetric('system.load1')
        return {
          from,
          to,
          series: pts.length
            ? [{ name: L('1 分钟负载', 'Load 1m'), data: pts.map((p) => [p.ts, Math.round(p.average * 100) / 100] as [number, number]) }]
            : [],
          unit: '',
          title: L('系统负载（1 分钟）', 'System load (1m)'),
        }
      }
      const names = ['system.cpu_percent', 'system.memory_percent', 'system.swap_percent']
      const labels = [L('CPU', 'CPU'), L('内存', 'Memory'), L('交换区', 'Swap')]
      const lists = await Promise.all(names.map(fetchMetric))
      return {
        from,
        to,
        series: lists
          .map((pts, i) => ({
            name: labels[i],
            data: pts.map((p) => [p.ts, Math.round(p.average * 10) / 10] as [number, number]),
          }))
          .filter((s) => s.data.length > 0),
        unit: '%',
        title: L('CPU、内存和交换区', 'CPU, memory and swap'),
      }
    },
    [span, effectiveTab, tick, synced, lang],
    device.id + ':' + effectiveTab + ':' + span + (synced ? ':synced' : ''),
  )
  const series = history.value?.series || []
  return (
    <section className="dv-history" aria-label={L('历史趋势', 'History')}>
      <header>
        <h3>{L('历史趋势', 'History')}</h3>
        {!synced && (
          <div className="lm-seg" role="group" aria-label={L('指标分类', 'Metric group')}>
            {(
              [
                ['core', L('CPU 与内存', 'CPU & Mem')],
                ['network', L('网络', 'Network')],
                ['disk', L('磁盘', 'Disk')],
                ['load', L('负载', 'Load')],
              ] as const
            ).map(([id, label]) => (
              <button key={id} aria-pressed={metricTab === id} onClick={() => setMetricTab(id)}>
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="lm-seg" role="group" aria-label={L('时间范围', 'Range')}>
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
            title={history.value?.title || L('历史趋势', 'History')}
            series={series}
            unit={history.value?.unit ?? '%'}
            period={history.value ? { from: history.value.from, to: history.value.to } : undefined}
          />
        </Suspense>
      ) : (
        <p className="lm-muted">
          {history.loading ? L('正在读取…', 'Loading…') : L('这段时间还没有数据', 'No data in this range')}
        </p>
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
  const { now } = useApp()
  const { lang, t } = useI18n()
  const L = useL()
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
            ? L('在线', 'Online')
            : L('离线 · ', 'Offline · ') + (device.lastSeen ? ago(device.lastSeen, now(), lang, t) : '')}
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
        <p className="lm-muted">
          {L('这台电脑还没有上报设备数据，升级采集器后会出现。', 'No device data from this computer yet.')}
        </p>
      )}
    </section>
  )
}

const presetOrder: {
  key: keyof Omit<DeviceAlerts, 'notify'>
  zh: string
  en: string
  hint: string
  hintEn: string
}[] = [
  {
    key: 'memory',
    zh: '内存即将耗尽（OOM 预警）',
    en: 'Memory nearly out (OOM warning)',
    hint: '内存使用率达到',
    hintEn: 'Memory at or above',
  },
  {
    key: 'containerMemory',
    zh: '容器内存接近上限',
    en: 'Container near its memory limit',
    hint: '任意容器占上限达到',
    hintEn: 'Any container at or above',
  },
  {
    key: 'swap',
    zh: '交换区快用完了',
    en: 'Swap filling up',
    hint: '交换区使用率达到',
    hintEn: 'Swap at or above',
  },
  {
    key: 'cpu',
    zh: 'CPU 持续繁忙',
    en: 'CPU busy for long',
    hint: 'CPU 使用率达到',
    hintEn: 'CPU at or above',
  },
  {
    key: 'disk',
    zh: '磁盘快满了',
    en: 'Disk filling up',
    hint: '任意磁盘使用率达到',
    hintEn: 'Any disk at or above',
  },
]
const holds = ['30s', '1m', '2m', '5m', '10m', '30m']

function AlertsDialog({ close }: { close: () => void }) {
  const { lang, t } = useI18n()
  const L = useL()
  const { api, refresh } = useApp()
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
        setError(
          L(
            `「${preset.zh}」的阈值需要在 1 到 100 之间`,
            `Threshold for "${preset.en}" must be between 1 and 100`,
          ),
        )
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
      .catch((err: unknown) => setError(err instanceof Error ? err.message : L('没有保存', 'Not saved')))
      .finally(() => setSaving(false))
  }
  return (
    <Dialog title={L('设备预警', 'Device warnings')} close={close}>
      {!draft ? (
        current.error ? (
          <div className="dv-alerts">
            <p className="lm-note" data-tone="down">
              {current.error}
            </p>
            <div className="dv-alert-actions">
              <button type="button" className="lm-btn" onClick={close}>
                {L('关闭', 'Close')}
              </button>
              <button type="button" className="lm-btn primary" onClick={current.reload}>
                {L('重试', 'Retry')}
              </button>
            </div>
          </div>
        ) : (
          <PageLoading rows={3} />
        )
      ) : (
        <div className="dv-alerts">
          <p className="lm-muted">
            {L(
              '每台电脑分别判断，达到阈值并持续一段时间才告警，和服务告警一样发到通知渠道。',
              'Each computer is checked on its own; a warning goes out once the threshold has held for a while.',
            )}
            {draft.notify?.length
              ? L(' 发到：', ' Sent to: ') +
                draft.notify.map((n) => localizeNotifierName(n, lang, t)).join(lang === 'en' ? ', ' : '、')
              : L(
                  ' 还没有通知渠道，保存时会启用本机 Windows 通知。',
                  ' No channel yet; a local notification is enabled on save.',
                )}
          </p>
          {presetOrder.map((preset) => {
            const item = draft[preset.key] || { threshold: 90, for: '2m' }
            return (
              <div key={preset.key} className="dv-alert-row" data-on={item.enabled || undefined}>
                <label className="dv-switch">
                  <input
                    type="checkbox"
                    checked={!!item.enabled}
                    onChange={(event) => change(preset.key, { enabled: event.target.checked })}
                  />
                  <b>{L(preset.zh, preset.en)}</b>
                </label>
                <span className="dv-alert-rule">
                  {L(preset.hint, preset.hintEn)}
                  <input
                    className="lm-input"
                    type="number"
                    min={1}
                    max={100}
                    value={typeof item.threshold === 'number' && Number.isFinite(item.threshold) ? item.threshold : ''}
                    aria-label={L(preset.zh, preset.en) + L(' 阈值', ' threshold')}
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
                  %{L('，持续', ' for')}
                  <select
                    className="lm-input"
                    value={item.for || '2m'}
                    aria-label={L(preset.zh, preset.en) + L(' 持续时间', ' duration')}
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
              {L('取消', 'Cancel')}
            </button>
            <button type="button" className="lm-btn primary" disabled={saving} onClick={save}>
              {saving ? L('正在保存…', 'Saving…') : L('保存', 'Save')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

export function DevicesPage({ focus, cloudDevice }: { focus?: string; cloudDevice?: string }) {
  const L = useL()
  const { api, data, boardList, cloudDevices = [] } = useApp()
  const [androidHost] = useAndroidHostInfo()
  if (cloudDevice) return <SyncedDevicesPage key={cloudDevice} deviceId={cloudDevice} />
  if (!focus && isAndroidCompanionMode(androidHost, boardList.length)) {
    const synced = cloudDevices.filter((dev) => !dev.isCurrent && !isEmptyAndroidCompanionDevice(dev))
    const target = synced.find((dev) => dev.online) || synced[0]
    if (target) return <SyncedDevicesPage key={target.id} deviceId={target.id} />
  }
  return <LocalDevicesPage focus={focus} L={L} api={api} data={data} />
}

/* Another device of the account: its last synced sample, refreshed about every five minutes. History and
   warnings stay on that computer, so this page shows neither. */
function SyncedDevicesPage({ deviceId }: { deviceId: string }) {
  const L = useL()
  const { api, cloudDevices = [], now } = useApp()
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
        <nav className="dv-jump" aria-label={L('切换同步设备', 'Switch synced device')}>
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
            {L('设备', 'Devices')}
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
          <p className="lm-lead lm-remote-desc">
            {L(
              '同一账号的这台设备同步过来的采样和历史曲线（1 小时到 7 天），大约每 5 分钟更新。预警设置保留在原设备上。',
              "This device's synced sample and curves (1 hour to 7 days), refreshed about every five minutes. Warning rules remain on that device.",
            )}
          </p>
        </div>
        {(sampled > 0 || firstBoard) && (
          <div className="lm-actions lm-remote-actions">
            {sampled > 0 && (
              <span className="lm-fresh is-pill" data-stale={value && !value.online ? true : undefined}>
                <i aria-hidden="true" />
                {value && !value.online
                  ? `${t('cloudDeviceOffline')} · ${ago(sampled, now(), lang, t)}`
                  : L('采样于 ', 'Sampled ') + ago(sampled, now(), lang, t)}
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
              {L('重试', 'Retry')}
            </button>
          </div>
        ) : (
          <PageLoading label={L('正在读取设备…', 'Loading devices…')} />
        )
      ) : value.devices.length === 0 ? (
        <p className="lm-muted">
          {L(
            '这台设备还没有同步资源数据。它升级到新版本、并完成下一次同步后就会出现。',
            'This device has not synced its resources yet. They appear after it updates to the new version and syncs.',
          )}
        </p>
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
  L,
  api,
  data,
}: {
  focus?: string
  L: ReturnType<typeof useL>
  api: ReturnType<typeof useApp>['api']
  data: ReturnType<typeof useApp>['data']
}) {
  const gate = useGate()
  const [tick, setTick] = useState(0)
  const [editing, setEditing] = useState(false)
  useVisibleInterval(() => setTick((value) => value + 1), 5000)
  const resource = useResource((signal) => api.request<Device[]>('/devices', { signal }), [tick])
  const devices = useMemo(() => {
    const list = resource.value || []
    return focus ? list.filter((device) => device.id === focus) : list
  }, [resource.value, focus])
  const alerts = (data?.alerts || []).filter((alert) => alert.ruleId.startsWith('device-'))
  return (
    <div className="lm-page wide dv-page">
      <header className="lm-head">
        <div>
          <h1 className="lm-title">{L('设备', 'Devices')}</h1>
          <p className="lm-lead">
            {androidDeviceCopy(
              L(
                '电脑本身的数值：CPU、内存、交换区、磁盘、网络，以及每个程序和容器占了多少。和服务面板分开，不影响服务的正常或异常。',
                'The computers themselves: CPU, memory, swap, disks, network, and what each program and container uses. Kept apart from the service boards.',
              ),
            )}
          </p>
        </div>
        <div className="lm-actions">
          {focus && (
            <a className="lm-btn ghost" href="#/devices">
              <Glyph name="back" size={15} />
              {L('全部设备', 'All devices')}
            </a>
          )}
          <button
            className="lm-btn"
            onClick={() => gate('config', L('设备预警', 'Device warnings'), () => setEditing(true))}
          >
            <Glyph name="bell" size={15} />
            {L('预警设置', 'Warnings')}
          </button>
        </div>
      </header>
      {devices.length > 1 && (
        <nav className="dv-jump" aria-label={L('电脑', 'Computers')}>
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
              {L('重试', 'Retry')}
            </button>
          </div>
        ) : (
          <PageLoading label={L('正在读取设备…', 'Loading devices…')} />
        )
      ) : devices.length === 0 ? (
        <p className="lm-muted">{L('还没有采集器上报数据。', 'No collector has reported yet.')}</p>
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
