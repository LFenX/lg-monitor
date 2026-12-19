/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useRef, useState } from 'react'
import { highlightCode } from './assistant-syntax'
import { getToolMeta } from './assistant-tools-ui'
import { copyText } from './export'
import { Glyph } from './glyphs'
import type { GlyphName } from './glyphs'
import { useI18n } from './i18n'
import { useApp } from './state'
import type { WidgetPayload } from './assistant-types'

/*
 * Bespoke interactive lgmon UI tools rendered inside 波西米亚's Codex stream:
 *   - Background lookup widgets (source: 'auto') default to a sleek 1-line lgmon telemetry strip
 *     (status dots, summary counts, abnormal highlights & micro heartbeat preview) and expand on demand.
 *   - Explicit render_ui_widget cards, mutation receipts, and firing alert cards render cleanly inline
 *     with search, sorting, interactive sparklines, diagnostic panels, and export actions.
 *   - Remote-device widgets automatically rewrite #/monitors/*, #/boards/*, and #/devices links
 *     to #/cloud/<deviceId>/... so every click lands on the right computer.
 */

const INITIAL_ROW_CAP = 6
const QUERY_ROW_CAP = 15

type WidgetProps = {
  widget: WidgetPayload
  defaultCollapsed?: boolean
  onActionPrompt?: (prompt: string) => void
  onNavigate?: () => void
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function useWidgetExpanded(initialExpanded: boolean, defaultCollapsed: boolean) {
  const [expanded, setExpandedState] = useState(initialExpanded)
  const userToggledRef = useRef(false)
  useEffect(() => {
    if (!userToggledRef.current && defaultCollapsed) {
      setExpandedState(false)
    }
  }, [defaultCollapsed])
  const setExpanded = (next: boolean) => {
    userToggledRef.current = true
    setExpandedState(next)
  }
  return [expanded, setExpanded] as const
}

function str(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const v = obj[key]
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
  }
  return ''
}

function num(obj: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const v = obj[key]
    if (typeof v === 'number' && Number.isFinite(v)) return v
  }
  return undefined
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`
}

function formatDurationMs(startedAt?: number, nowMs = Date.now()): string {
  if (!startedAt || startedAt <= 0) return ''
  const sec = Math.max(0, Math.floor((nowMs - startedAt) / 1000))
  if (sec < 60) return `${sec}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m`
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`
  return `${Math.floor(sec / 86400)}d`
}

function formatUptimeSec(sec?: number, en = false): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return ''
  const days = Math.floor(sec / 86400)
  const hours = Math.floor((sec % 86400) / 3600)
  const mins = Math.floor((sec % 3600) / 60)
  if (days > 0) return en ? `${days}d ${hours}h` : `${days}天${hours}时`
  if (hours > 0) return en ? `${hours}h ${mins}m` : `${hours}时${mins}分`
  return en ? `${Math.max(1, mins)}m` : `${Math.max(1, mins)}分`
}

function roleGlyph(item: Record<string, unknown>): GlyphName {
  const role = str(item, 'role', 'kind', 'type').toLowerCase()
  switch (role) {
    case 'database':
    case 'db':
    case 'postgres':
    case 'mysql':
    case 'redis':
      return 'database'
    case 'api':
    case 'http':
    case 'https':
      return 'api'
    case 'app':
    case 'web':
    case 'frontend':
      return 'app'
    case 'queue':
    case 'mq':
    case 'broker':
      return 'queue'
    case 'storage':
    case 's3':
    case 'disk':
      return 'storage'
    case 'tunnel':
    case 'vpn':
      return 'tunnel'
    case 'gateway':
    case 'proxy':
    case 'nginx':
      return 'gateway'
    case 'worker':
    case 'cron':
    case 'job':
      return 'worker'
    case 'tcp':
    case 'port':
      return 'plug'
    case 'process':
      return 'process'
    case 'task':
      return 'task'
    default:
      return 'service'
  }
}

export function resolveWidgetHref(raw?: string, deviceId?: string): string | undefined {
  if (!raw || !/^#\/[\w./:%-]*$/.test(raw)) return undefined
  if (!deviceId) return raw
  const dev = encodeURIComponent(deviceId)
  if (raw.startsWith('#/monitors/')) {
    return `#/cloud/${dev}/monitors/${raw.slice('#/monitors/'.length)}`
  }
  if (raw.startsWith('#/boards/')) {
    return `#/cloud/${dev}/boards/${raw.slice('#/boards/'.length)}`
  }
  if (raw === '#/devices') {
    return `#/cloud/${dev}/devices`
  }
  if (raw === '#/') {
    return `#/cloud/${dev}`
  }
  return raw
}

function toneForPercent(pct: number): 'up' | 'warn' | 'down' {
  if (pct >= 88) return 'down'
  if (pct >= 72) return 'warn'
  return 'up'
}

function cpuTierClass(cpu: number): string {
  if (cpu >= 80) return ' is-down'
  if (cpu >= 50) return ' is-warn'
  return ''
}

function beatLabel(state: string, en: boolean): string {
  if (state === 'up') return en ? 'Up' : '正常'
  if (state === 'down') return en ? 'Down' : '异常'
  if (state === 'paused') return en ? 'Paused' : '已暂停'
  if (state === 'warn' || state === 'degraded') return en ? 'Degraded' : '降级'
  if (state === 'unknown') return en ? 'Pending' : '等待'
  return en ? 'No sample' : '无采样'
}

/* ---------- 1. Service Health Widget ---------- */

type ServiceSort = 'status' | 'latency' | 'uptime' | 'name'

function ServiceHealthWidget({ widget, defaultCollapsed = false, onActionPrompt, onNavigate }: WidgetProps) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const items = useMemo(() => asArray(widget.data.items ?? widget.data.services), [widget.data.items, widget.data.services])
  const [expanded, setExpanded] = useWidgetExpanded(!defaultCollapsed, defaultCollapsed)
  const [showAll, setShowAll] = useState(false)
  const [filter, setFilter] = useState<'all' | 'down' | 'up'>('all')
  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState<ServiceSort>('status')

  const downItems = useMemo(() => items.filter((item) => str(item, 'state', 'status') === 'down'), [items])
  const downCount = downItems.length
  const upCount = useMemo(() => items.filter((item) => str(item, 'state', 'status') === 'up').length, [items])
  const pausedCount = useMemo(() => items.filter((item) => str(item, 'state', 'status') === 'paused').length, [items])
  const unknownCount = Math.max(0, items.length - downCount - upCount - pausedCount)

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = items.filter((item) => {
      const st = str(item, 'state', 'status')
      if (filter !== 'all' && st !== filter) return false
      if (!q) return true
      const hay = [str(item, 'name', 'id'), str(item, 'issue', 'reason'), str(item, 'role', 'kind')]
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
    const stateRank = (s: string) => (s === 'down' ? 0 : s === 'unknown' ? 1 : s === 'paused' ? 3 : 2)
    return [...filtered].sort((a, b) => {
      if (sortBy === 'status') {
        const d = stateRank(str(a, 'state', 'status')) - stateRank(str(b, 'state', 'status'))
        if (d !== 0) return d
      } else if (sortBy === 'latency') {
        const la = num(a, 'latencyMs', 'latency') ?? -1
        const lb = num(b, 'latencyMs', 'latency') ?? -1
        if (lb !== la) return lb - la
      } else if (sortBy === 'uptime') {
        const ua = num(a, 'uptime') ?? 101
        const ub = num(b, 'uptime') ?? 101
        if (ua !== ub) return ua - ub
      }
      return str(a, 'name', 'id').localeCompare(str(b, 'name', 'id'))
    })
  }, [items, filter, query, sortBy])

  const boardId = str(widget.data, 'boardId')
  const more = num(widget.data, 'more') || 0
  const displayed = showAll || query.trim() ? visible : visible.slice(0, INITIAL_ROW_CAP)
  const hiddenCount = Math.max(0, visible.length - displayed.length)

  const stripSummary = (() => {
    const summaryObj = asRecord(widget.data.summary)
    if (summaryObj) {
      const tot = num(summaryObj, 'total') ?? items.length
      const up = num(summaryObj, 'up') ?? upCount
      const down = num(summaryObj, 'down') ?? downCount
      const unk = num(summaryObj, 'unknown') ?? unknownCount
      if (down === 0 && unk === 0) {
        return en ? `${tot} services · all up` : `共 ${tot} 项 · 全部正常`
      }
      return en
        ? `${tot} services · ${up} up${down ? ` · ${down} down` : ''}${unk ? ` · ${unk} pending` : ''}`
        : `共 ${tot} 项 · 正常 ${up}${down ? ` · 异常 ${down}` : ''}${unk ? ` · 等待 ${unk}` : ''}`
    }
    if (widget.subtitle) {
      return widget.subtitle.replace(/\s*·\s*(?:等待|异常|pending|down)\s*0(?=\s*·|$)/gi, '')
    }
    if (downCount === 0 && unknownCount === 0 && pausedCount === 0) {
      return en ? `${items.length} services · all up` : `共 ${items.length} 项 · 全部正常`
    }
    if (downCount === 0 && unknownCount === 0 && upCount === 0 && pausedCount > 0) {
      return en ? `${items.length} services · all paused` : `共 ${items.length} 项 · 全部已暂停`
    }
    return en
      ? `${items.length} services · ${upCount} up${downCount ? ` · ${downCount} down` : ''}${pausedCount ? ` · ${pausedCount} paused` : ''}${unknownCount ? ` · ${unknownCount} pending` : ''}`
      : `共 ${items.length} 项 · 正常 ${upCount}${downCount ? ` · 异常 ${downCount}` : ''}${pausedCount ? ` · 已暂停 ${pausedCount}` : ''}${unknownCount ? ` · 等待 ${unknownCount}` : ''}`
  })()

  const previewStates = items.slice(0, 12).map((item) => str(item, 'state', 'status') || 'unknown')

  const diagnoseDown = () => {
    if (!onActionPrompt || downItems.length === 0) return
    const names = downItems
      .slice(0, 4)
      .map((d) => str(d, 'name', 'id'))
      .join(en ? ', ' : '、')
    onActionPrompt(
      en
        ? `Diagnose why these services are down (${names}): check recent probe history, local processes/ports, and logs, then propose a concrete fix.`
        : `请深度排查当前异常的服务（${names}）：检查最近探测历史、进程/端口与日志，定位根因并给出具体修复方案。`,
    )
  }

  if (!expanded) {
    return (
      <button
        type="button"
        className={`ai-w-strip${downCount > 0 ? ' is-warn' : ''}`}
        aria-expanded={false}
        onClick={() => setExpanded(true)}
      >
        <i
          className={`ai-w-dot is-${downCount > 0 ? 'down' : upCount > 0 ? 'up' : pausedCount > 0 && unknownCount === 0 ? 'paused' : 'unknown'}`}
          aria-hidden="true"
        />
        <b className="ai-w-strip-title">{widget.title}</b>
        <span className="ai-w-strip-sub">{stripSummary}</span>
        {downCount > 0 && (
          <span className="ai-w-strip-alert">
            {downItems
              .slice(0, 2)
              .map((d) => str(d, 'name', 'id'))
              .join('、')}
            {downCount > 2 ? ` +${downCount - 2}` : ''}
          </span>
        )}
        {previewStates.length > 0 && (
          <span className="ai-w-beats ai-w-strip-beats" aria-hidden="true">
            {previewStates.map((st, idx) => (
              <i key={idx} className={`is-${st}`} />
            ))}
          </span>
        )}
        <span className="ai-w-strip-act">
          {en ? 'Expand' : '展开'}
          <Glyph name="chevron" size={11} />
        </span>
      </button>
    )
  }

  return (
    <div className="ai-w ai-w-services" role="region" aria-label={widget.title}>
      <header className="ai-w-head">
        <span className="ai-w-ic is-sky">
          <Glyph name="service" size={14} />
        </span>
        <div className="ai-w-title">
          <b>{widget.title}</b>
          <small>{stripSummary}</small>
        </div>
        {items.length > 3 && (
          <div className="ai-w-chips" role="group" aria-label={en ? 'Filter services' : '筛选服务状态'}>
            <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
              {en ? 'All' : '全部'} {items.length}
            </button>
            {downCount > 0 && (
              <button
                type="button"
                className="is-down"
                aria-pressed={filter === 'down'}
                onClick={() => setFilter('down')}
              >
                {en ? 'Down' : '异常'} {downCount}
              </button>
            )}
            {upCount > 0 && (
              <button type="button" aria-pressed={filter === 'up'} onClick={() => setFilter('up')}>
                {en ? 'Up' : '正常'} {upCount}
              </button>
            )}
          </div>
        )}
        {downCount > 0 && onActionPrompt && (
          <button type="button" className="ai-w-act-btn is-warn" onClick={diagnoseDown}>
            {en ? 'Diagnose down' : '排查异常'}
          </button>
        )}
        <button
          type="button"
          className="ai-w-collapse-btn"
          aria-expanded={true}
          title={en ? 'Collapse card' : '收起'}
          onClick={() => setExpanded(false)}
        >
          <span>{en ? 'Hide' : '收起'}</span>
        </button>
      </header>
      {items.length > 6 && (
        <div className="ai-w-toolbar">
          <div className="ai-w-search">
            <Glyph name="search" size={12} />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={en ? 'Filter services by name or issue…' : '搜索服务名称或异常原因…'}
              aria-label={en ? 'Filter services' : '搜索服务'}
            />
          </div>
          <select
            className="ai-w-sort"
            value={sortBy}
            aria-label={en ? 'Sort services' : '排序方式'}
            onChange={(e) => setSortBy(e.target.value as ServiceSort)}
          >
            <option value="status">{en ? 'Status' : '按状态'}</option>
            <option value="latency">{en ? 'Latency' : '按延迟'}</option>
            <option value="uptime">{en ? 'Uptime' : '按可用率'}</option>
            <option value="name">{en ? 'Name' : '按名称'}</option>
          </select>
        </div>
      )}
      <ul className="ai-w-list">
        {displayed.map((item, idx) => {
          const id = str(item, 'id') || String(idx)
          const name = str(item, 'name', 'id')
          const state = str(item, 'state', 'status') || 'unknown'
          const uptime = num(item, 'uptime')
          const latency = num(item, 'latencyMs', 'latency')
          const issue = str(item, 'issue', 'reason')
          const href = resolveWidgetHref(
            str(item, 'href') || (str(item, 'id') ? `#/monitors/${str(item, 'id')}` : ''),
            widget.deviceId,
          )
          const beats = Array.isArray(item.beats) ? (item.beats as string[]) : []
          const gName = roleGlyph(item)
          const content = (
            <>
              <i className={`ai-w-dot is-${state}`} aria-hidden="true" />
              <span className="ai-w-role-ic" aria-hidden="true">
                <Glyph name={gName} size={12} />
              </span>
              <div className="ai-w-main">
                <span className="ai-w-name">{name}</span>
                {issue && <span className="ai-w-sub is-warn">{issue}</span>}
              </div>
              {beats.length > 0 && (
                <span className="ai-w-beats" aria-label={en ? 'Recent probe heartbeats' : '最近探测心跳'}>
                  {beats.slice(-14).map((b, i) => (
                    <i key={i} className={`is-${b || 'empty'}`} title={`#${i + 1}: ${beatLabel(b, en)}`} />
                  ))}
                </span>
              )}
              <div className="ai-w-metrics">
                {state === 'down' ? (
                  <span className="ai-w-pill is-down">
                    {uptime !== undefined && uptime < 99.9 ? `${uptime.toFixed(1)}%` : en ? 'Offline' : '离线'}
                  </span>
                ) : state === 'paused' ? (
                  <span className="ai-w-pill is-paused">{en ? 'Paused' : '已暂停'}</span>
                ) : state === 'unknown' ? (
                  <span className="ai-w-pill is-unknown">{en ? 'Pending' : '等待'}</span>
                ) : (
                  uptime !== undefined && (
                    <span className={`ai-w-pill is-${uptime < 95 ? 'down' : uptime < 99.5 ? 'warn' : 'up'}`}>
                      {uptime.toFixed(1)}%
                    </span>
                  )
                )}
                {latency !== undefined && state !== 'down' && state !== 'paused' && (
                  <span className="ai-w-mono">{Math.round(latency)}ms</span>
                )}
              </div>
              {href && <Glyph name="chevron" size={12} className="ai-w-chev" />}
            </>
          )
          return (
            <li key={`${id}-${idx}`}>
              {href ? (
                <a className="ai-w-row" href={href} onClick={onNavigate}>
                  {content}
                </a>
              ) : (
                <div className="ai-w-row">{content}</div>
              )}
            </li>
          )
        })}
        {visible.length === 0 && (
          <li className="ai-w-empty">{en ? 'No matching services' : '没有匹配的服务项'}</li>
        )}
      </ul>
      {(hiddenCount > 0 || showAll || more > 0 || boardId) && (
        <footer className="ai-w-foot">
          {hiddenCount > 0 ? (
            <button type="button" className="ai-w-more-btn" onClick={() => setShowAll(true)}>
              {en ? `Show all ${visible.length} items` : `展开全部 ${visible.length} 项`}
            </button>
          ) : showAll && visible.length > INITIAL_ROW_CAP ? (
            <button type="button" className="ai-w-more-btn" onClick={() => setShowAll(false)}>
              {en ? 'Show fewer' : '只看前 6 项'}
            </button>
          ) : more > 0 ? (
            <span>{en ? `+${more} more services` : `其余 ${more} 个服务`}</span>
          ) : null}
          <a
            href={
              resolveWidgetHref(boardId ? `#/boards/${encodeURIComponent(boardId)}` : '#/', widget.deviceId) || '#/'
            }
            onClick={onNavigate}
          >
            {en ? 'Open board ↗' : '前往面板查看 ↗'}
          </a>
        </footer>
      )}
    </div>
  )
}

/* ---------- 2. Process & Port Explorer Widget ---------- */

type ProcSort = 'default' | 'rss' | 'cpu' | 'port' | 'name'

function ProcessPortWidget({ widget, defaultCollapsed = false, onActionPrompt, onNavigate }: WidgetProps) {
  const { lang } = useI18n()
  const { guest } = useApp()
  const en = lang === 'en'
  const items = useMemo(
    () => asArray(widget.data.items ?? widget.data.processes ?? widget.data.ports),
    [widget.data.items, widget.data.processes, widget.data.ports],
  )
  const [expanded, setExpanded] = useWidgetExpanded(!defaultCollapsed, defaultCollapsed)
  const [showAll, setShowAll] = useState(false)
  const [query, setQuery] = useState('')
  const [onlyUnmonitored, setOnlyUnmonitored] = useState(false)
  const [sortBy, setSortBy] = useState<ProcSort>('default')
  const [requested, setRequested] = useState<Record<string, boolean>>({})

  const hasMonitoredInfo = useMemo(() => items.some((item) => 'monitoredBy' in item), [items])
  const unmonitoredItems = useMemo(
    () => (hasMonitoredInfo ? items.filter((item) => !str(item, 'monitoredBy')) : []),
    [items, hasMonitoredInfo],
  )

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = items.filter((item) => {
      const monitored = !!str(item, 'monitoredBy')
      if (onlyUnmonitored && monitored) return false
      if (!q) return true
      const hay = [
        str(item, 'name', 'process', 'displayName'),
        str(item, 'executable', 'command', 'address'),
        str(item, 'state', 'status', 'startType'),
        String(num(item, 'pid') ?? ''),
        String(num(item, 'port') ?? ''),
        Array.isArray(item.ports) ? item.ports.join(' ') : '',
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
    if (sortBy === 'default') return filtered
    return [...filtered].sort((a, b) => {
      if (sortBy === 'rss') {
        return (num(b, 'rss', 'memoryBytes', 'memory') ?? -1) - (num(a, 'rss', 'memoryBytes', 'memory') ?? -1)
      }
      if (sortBy === 'cpu') {
        return (num(b, 'cpuPercent', 'cpu') ?? -1) - (num(a, 'cpuPercent', 'cpu') ?? -1)
      }
      if (sortBy === 'port') {
        const pa = num(a, 'port') ?? (Array.isArray(a.ports) ? Number(a.ports[0]) : 999999)
        const pb = num(b, 'port') ?? (Array.isArray(b.ports) ? Number(b.ports[0]) : 999999)
        return pa - pb
      }
      return str(a, 'name', 'process', 'displayName').localeCompare(str(b, 'name', 'process', 'displayName'))
    })
  }, [items, query, onlyUnmonitored, sortBy])

  const displayed = showAll || query.trim() ? visible.slice(0, 48) : visible.slice(0, INITIAL_ROW_CAP)
  const hiddenCount = Math.max(0, Math.min(visible.length, 48) - displayed.length)

  const handleAddMonitor = (item: Record<string, unknown>, rowKey: string) => {
    if (!onActionPrompt) return
    const name = str(item, 'name', 'process', 'displayName') || (en ? 'this process' : '该进程')
    const pid = num(item, 'pid')
    const port = num(item, 'port')
    const ports = Array.isArray(item.ports) ? (item.ports as number[]) : port ? [port] : []
    const details = [
      pid ? `PID ${pid}` : '',
      ports.length ? `${en ? 'ports' : '端口'} ${ports.join(', ')}` : '',
      str(item, 'executable') ? `${en ? 'path' : '路径'} ${str(item, 'executable')}` : '',
    ]
      .filter(Boolean)
      .join(en ? ', ' : '，')
    setRequested((prev) => ({ ...prev, [rowKey]: true }))
    onActionPrompt(
      en
        ? `Add process "${name}" (${details || 'detected'}) as an lgmon monitor using add_monitor after verifying its match condition.`
        : `请把进程「${name}」（${details || '已探测到'}）添加到 lgmon 监控：先确认它的匹配条件与用途，再直接调用 add_monitor 完成添加。`,
    )
  }

  if (!expanded) {
    const sub = widget.subtitle || (en ? `${items.length} items` : `共 ${items.length} 项`)
    const previewUnmon = unmonitoredItems.slice(0, 2).map((u) => str(u, 'name', 'process', 'displayName')).filter(Boolean)
    return (
      <button type="button" className="ai-w-strip" aria-expanded={false} onClick={() => setExpanded(true)}>
        <span className="ai-w-strip-ic is-mint">
          <Glyph name="process" size={12} />
        </span>
        <b className="ai-w-strip-title">{widget.title}</b>
        <span className="ai-w-strip-sub">{sub}</span>
        {previewUnmon.length > 0 && (
          <span className="ai-w-strip-note">
            {en ? 'Unmonitored: ' : '未监控：'}
            {previewUnmon.join('、')}
            {unmonitoredItems.length > 2 ? ` +${unmonitoredItems.length - 2}` : ''}
          </span>
        )}
        <span className="ai-w-strip-act">
          {en ? 'Expand' : '展开'}
          <Glyph name="chevron" size={11} />
        </span>
      </button>
    )
  }

  return (
    <div className="ai-w ai-w-procs" role="region" aria-label={widget.title}>
      <header className="ai-w-head">
        <span className="ai-w-ic is-mint">
          <Glyph name="process" size={14} />
        </span>
        <div className="ai-w-title">
          <b>{widget.title}</b>
          {widget.subtitle && <small>{widget.subtitle}</small>}
        </div>
        {!widget.deviceId && (
          <a className="ai-w-head-link" href="#/explore" onClick={onNavigate}>
            {en ? 'Explore ↗' : '探索本机 ↗'}
          </a>
        )}
        <button
          type="button"
          className="ai-w-collapse-btn"
          aria-expanded={true}
          onClick={() => setExpanded(false)}
        >
          <span>{en ? 'Hide' : '收起'}</span>
        </button>
      </header>
      {(items.length > 3 || hasMonitoredInfo) && (
        <div className="ai-w-toolbar">
          {items.length > 3 && (
            <div className="ai-w-search">
              <Glyph name="search" size={12} />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={en ? 'Filter by name, PID, port…' : '筛选进程名、PID 或端口…'}
                aria-label={en ? 'Filter processes' : '筛选进程或端口'}
              />
            </div>
          )}
          <select
            className="ai-w-sort"
            value={sortBy}
            aria-label={en ? 'Sort processes' : '排序方式'}
            onChange={(e) => setSortBy(e.target.value as ProcSort)}
          >
            <option value="default">{en ? 'Default' : '默认顺序'}</option>
            <option value="rss">{en ? 'Memory' : '按内存'}</option>
            <option value="cpu">{en ? 'CPU' : '按 CPU'}</option>
            <option value="port">{en ? 'Port' : '按端口'}</option>
            <option value="name">{en ? 'Name' : '按名称'}</option>
          </select>
          {hasMonitoredInfo && (
            <button
              type="button"
              className="ai-w-filter-btn"
              aria-pressed={onlyUnmonitored}
              onClick={() => setOnlyUnmonitored((v) => !v)}
            >
              {en
                ? `Unmonitored (${unmonitoredItems.length})`
                : `未监控 (${unmonitoredItems.length})`}
            </button>
          )}
        </div>
      )}
      <ul className="ai-w-list">
        {displayed.map((item, idx) => {
          const name = str(item, 'name', 'process', 'displayName') || `process-${idx}`
          const pid = num(item, 'pid')
          const singlePort = num(item, 'port')
          const ports = Array.isArray(item.ports)
            ? (item.ports as unknown[]).map((p) => Number(p)).filter((p) => p > 0)
            : singlePort && singlePort > 0
              ? [singlePort]
              : []
          const cpu = num(item, 'cpuPercent', 'cpu')
          const rss = num(item, 'rss', 'memoryBytes', 'memory')
          const svcState = str(item, 'state', 'status')
          const startType = str(item, 'startType')
          const lastResult = str(item, 'lastResult', 'result')
          const monitoredBy = str(item, 'monitoredBy')
          const monitoredHref = monitoredBy
            ? resolveWidgetHref(`#/monitors/${encodeURIComponent(monitoredBy)}`, widget.deviceId)
            : undefined
          const rowKey = `${name}-${pid ?? ''}-${ports[0] ?? ''}-${idx}`
          return (
            <li key={rowKey} className="ai-w-row ai-w-proc-row">
              <div className="ai-w-main">
                <div className="ai-w-proc-top">
                  <span className="ai-w-name">{name}</span>
                  {pid !== undefined && pid > 0 && <span className="ai-w-tag">PID {pid}</span>}
                  {ports.slice(0, 3).map((p) => (
                    <span key={p} className="ai-w-tag is-port">
                      :{p}
                    </span>
                  ))}
                  {svcState && (
                    <span
                      className={`ai-w-pill is-${/run|ready|ok|active/i.test(svcState) ? 'up' : /stop|fail|err|disabled/i.test(svcState) ? 'down' : 'unknown'}`}
                    >
                      {svcState}
                    </span>
                  )}
                  {startType && <span className="ai-w-tag">{startType}</span>}
                  {lastResult && <span className="ai-w-tag is-mono">{lastResult}</span>}
                  {monitoredBy && monitoredHref && (
                    <a className="ai-w-tag is-monitored" href={monitoredHref} onClick={onNavigate}>
                      {en ? 'Monitored' : '已监控'}
                    </a>
                  )}
                </div>
                {str(item, 'executable', 'address', 'command') && (
                  <span className="ai-w-sub ai-w-mono" title={str(item, 'executable', 'address', 'command')}>
                    {str(item, 'executable', 'address', 'command')}
                  </span>
                )}
              </div>
              <div className="ai-w-metrics">
                {cpu !== undefined && (
                  <span className={`ai-w-cpu${cpuTierClass(cpu)}`} title={`CPU ${cpu.toFixed(1)}%`}>
                    <span className="ai-w-cpu-bar">
                      <i style={{ width: `${Math.min(100, Math.max(2, cpu))}%` }} />
                    </span>
                    <span className="ai-w-mono">{cpu.toFixed(1)}%</span>
                  </span>
                )}
                {rss !== undefined && rss > 0 && <span className="ai-w-mono">{formatBytes(rss)}</span>}
                {!monitoredBy && !guest && onActionPrompt && (
                  <button
                    type="button"
                    className="ai-w-act-btn"
                    disabled={requested[rowKey]}
                    onClick={() => handleAddMonitor(item, rowKey)}
                  >
                    {requested[rowKey] ? (en ? 'Queued' : '已发起') : en ? '+ Monitor' : '+ 加入监控'}
                  </button>
                )}
              </div>
            </li>
          )
        })}
        {visible.length === 0 && (
          <li className="ai-w-empty">{en ? 'No matching processes or ports' : '没有匹配的进程或端口'}</li>
        )}
      </ul>
      {(hiddenCount > 0 || (showAll && visible.length > INITIAL_ROW_CAP)) && (
        <footer className="ai-w-foot">
          {hiddenCount > 0 ? (
            <button type="button" className="ai-w-more-btn" onClick={() => setShowAll(true)}>
              {en ? `Show all ${Math.min(visible.length, 48)} items` : `展开全部 ${Math.min(visible.length, 48)} 项`}
            </button>
          ) : (
            <button type="button" className="ai-w-more-btn" onClick={() => setShowAll(false)}>
              {en ? 'Show fewer' : '只看前 6 项'}
            </button>
          )}
        </footer>
      )}
    </div>
  )
}

/* ---------- 3. Alert Triage & Diagnostic Widget ---------- */

function AlertDiagnosticWidget({ widget, defaultCollapsed = false, onActionPrompt, onNavigate }: WidgetProps) {
  const { api, guest, now } = useApp()
  const { lang } = useI18n()
  const en = lang === 'en'
  const items = useMemo(() => asArray(widget.data.items ?? widget.data.alerts), [widget.data.items, widget.data.alerts])
  const diag = useMemo(() => asRecord(widget.data.diagnostics), [widget.data.diagnostics])
  const firingCount = items.filter((item) => str(item, 'state') !== 'resolved').length
  // Keep firing alerts or diagnostic payloads expanded by default; collapse resolved-only history cleanly.
  const [expanded, setExpanded] = useWidgetExpanded(
    firingCount > 0 || !!diag || !defaultCollapsed,
    firingCount === 0 && !diag && defaultCollapsed,
  )
  const [acked, setAcked] = useState<Record<string, boolean>>({})
  const [silenced, setSilenced] = useState<Record<string, string>>({})
  const [silenceFor, setSilenceFor] = useState<'15m' | '1h' | '4h' | '24h'>('1h')
  const [busyId, setBusyId] = useState('')
  const [errMsg, setErrMsg] = useState('')

  const isRemote = !!widget.deviceId

  const ackAlert = async (id: string) => {
    setBusyId('ack:' + id)
    setErrMsg('')
    try {
      await api.request(`/alerts/${encodeURIComponent(id)}/ack`, { method: 'POST' })
      setAcked((prev) => ({ ...prev, [id]: true }))
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : en ? 'Acknowledge failed' : '确认告警失败')
    } finally {
      setBusyId('')
    }
  }

  const silenceAlert = async (id: string, targetId: string, ruleId: string) => {
    setBusyId('sil:' + id)
    setErrMsg('')
    try {
      const payload: Record<string, string> = {
        for: silenceFor,
        reason: en
          ? `Silenced for ${silenceFor} from Bohemia alert widget`
          : `通过波西米亚告警卡片静音 ${silenceFor}`,
      }
      if (targetId) payload.target = targetId
      else if (ruleId) payload.rule = ruleId
      await api.request('/silences', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      setSilenced((prev) => ({ ...prev, [id]: silenceFor }))
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : en ? 'Silence failed' : '创建静音失败')
    } finally {
      setBusyId('')
    }
  }

  if (!expanded) {
    return (
      <button
        type="button"
        className={`ai-w-strip${firingCount > 0 ? ' is-warn' : ''}`}
        aria-expanded={false}
        onClick={() => setExpanded(true)}
      >
        <span className="ai-w-strip-ic is-rose">
          <Glyph name="bell" size={12} />
        </span>
        <b className="ai-w-strip-title">{widget.title}</b>
        <span className="ai-w-strip-sub">{widget.subtitle || `${items.length}`}</span>
        <span className="ai-w-strip-act">
          {en ? 'Expand' : '展开'}
          <Glyph name="chevron" size={11} />
        </span>
      </button>
    )
  }

  const diagProcs = diag ? asArray(diag.processes) : []
  const diagEvents = diag ? asArray(diag.events) : []
  const diagProbes = diag ? asArray(diag.probes) : []
  const diagLogs = diag ? asArray(diag.logs) : []

  return (
    <div className="ai-w ai-w-alerts" role="region" aria-label={widget.title}>
      <header className="ai-w-head">
        <span className="ai-w-ic is-rose">
          <Glyph name="bell" size={14} />
        </span>
        <div className="ai-w-title">
          <b>{widget.title}</b>
          {widget.subtitle && <small>{widget.subtitle}</small>}
        </div>
        {!guest && !isRemote && firingCount > 0 && (
          <select
            className="ai-w-sort"
            value={silenceFor}
            aria-label={en ? 'Silence duration' : '静音时长'}
            onChange={(e) => setSilenceFor(e.target.value as '15m' | '1h' | '4h' | '24h')}
          >
            <option value="15m">15m</option>
            <option value="1h">1h</option>
            <option value="4h">4h</option>
            <option value="24h">24h</option>
          </select>
        )}
        {!isRemote && (
          <a className="ai-w-head-link" href="#/alerts" onClick={onNavigate}>
            {en ? 'All alerts ↗' : '全部告警 ↗'}
          </a>
        )}
        <button type="button" className="ai-w-collapse-btn" aria-expanded={true} onClick={() => setExpanded(false)}>
          <span>{en ? 'Hide' : '收起'}</span>
        </button>
      </header>
      <ul className="ai-w-list">
        {items.map((item, idx) => {
          const id = str(item, 'id') || `alert-${idx}`
          const targetId = str(item, 'targetId', 'target')
          const ruleId = str(item, 'ruleId', 'rule')
          const state = str(item, 'state') || 'firing'
          const sev = str(item, 'severity') || 'warning'
          const summary = str(item, 'summary', 'message') || id
          const startedAt = num(item, 'startedAt')
          const flapping = item.flapping === true
          const isAcked = acked[id] || (num(item, 'acknowledgedAt') ?? 0) > 0
          const silencedDur = silenced[id]
          const hasRealID = !!str(item, 'id')
          return (
            <li key={`${id}-${idx}`} className={`ai-w-alert-row is-${sev}`}>
              <div className="ai-w-alert-top">
                <span className={`ai-w-pill is-${state === 'firing' ? (sev === 'critical' ? 'down' : 'warn') : 'up'}`}>
                  {state === 'firing' ? (en ? 'Firing' : '触发中') : en ? 'Resolved' : '已恢复'}
                </span>
                {flapping && <span className="ai-w-pill is-warn">{en ? 'Flapping' : '抖动'}</span>}
                {targetId && <span className="ai-w-tag">{targetId}</span>}
                {startedAt && state === 'firing' && (
                  <span className="ai-w-mono">{formatDurationMs(startedAt, now())}</span>
                )}
              </div>
              <p className="ai-w-alert-sum">{summary}</p>
              <div className="ai-w-alert-acts">
                {!guest && !isRemote && hasRealID && state === 'firing' && (
                  <>
                    <button
                      type="button"
                      className="ai-w-act-btn"
                      disabled={isAcked || busyId === 'ack:' + id}
                      onClick={() => void ackAlert(id)}
                    >
                      {isAcked ? (en ? 'Acknowledged' : '已确认') : en ? 'Acknowledge' : '确认告警'}
                    </button>
                    <button
                      type="button"
                      className="ai-w-act-btn is-subtle"
                      disabled={!!silencedDur || busyId === 'sil:' + id || (!targetId && !ruleId)}
                      onClick={() => void silenceAlert(id, targetId, ruleId)}
                    >
                      {silencedDur
                        ? en
                          ? `Silenced ${silencedDur}`
                          : `已静音 ${silencedDur}`
                        : en
                          ? `Silence ${silenceFor}`
                          : `静音 ${silenceFor}`}
                    </button>
                  </>
                )}
                {onActionPrompt && (
                  <button
                    type="button"
                    className="ai-w-act-btn is-subtle"
                    onClick={() =>
                      onActionPrompt(
                        en
                          ? `Deep-dive into alert "${summary}" (${targetId || id}): inspect diagnostics, recent logs, and propose remediation.`
                          : `请深度分析告警「${summary}」（${targetId || id}）：查看诊断证据、最近日志并给出修复方案。`,
                      )
                    }
                  >
                    {en ? 'Deep-dive' : '深度分析'}
                  </button>
                )}
                {!isRemote && hasRealID && (
                  <a
                    className="ai-w-head-link"
                    href={`#/alerts/${encodeURIComponent(id)}/diagnostics`}
                    onClick={onNavigate}
                  >
                    {en ? 'Diagnostics ↗' : '查看诊断 ↗'}
                  </a>
                )}
              </div>
            </li>
          )
        })}
        {items.length === 0 && !diag && (
          <li className="ai-w-empty">{en ? 'No alerts in this window' : '当前时间范围内无告警'}</li>
        )}
      </ul>
      {diag && (
        <div className="ai-w-diag-box">
          <div className="ai-w-diag-head">
            <b>{en ? 'Diagnostic Evidence' : '诊断证据快照'}</b>
            {str(diag, 'hostname') && <span className="ai-w-tag">{str(diag, 'hostname')}</span>}
          </div>
          {str(diag, 'reason') && <p className="ai-w-diag-reason">{str(diag, 'reason')}</p>}
          <div className="ai-w-diag-chips">
            {diagProcs.length > 0 && (
              <span className="ai-w-tag">
                {en ? `${diagProcs.length} processes` : `${diagProcs.length} 个相关进程`}
              </span>
            )}
            {diagEvents.length > 0 && (
              <span className="ai-w-tag">
                {en ? `${diagEvents.length} events` : `${diagEvents.length} 条系统事件`}
              </span>
            )}
            {diagProbes.length > 0 && (
              <span className="ai-w-tag">
                {en ? `${diagProbes.length} probes` : `${diagProbes.length} 条探测记录`}
              </span>
            )}
            {diagLogs.length > 0 && (
              <span className="ai-w-tag">
                {en ? `${diagLogs.length} log entries` : `${diagLogs.length} 条日志`}
              </span>
            )}
          </div>
        </div>
      )}
      {errMsg && (
        <p className="ai-w-err" role="alert">
          {errMsg}
        </p>
      )}
    </div>
  )
}

/* ---------- 4. Device Telemetry Widget ---------- */

function DeviceMetricsWidget({ widget, defaultCollapsed = false, onNavigate }: WidgetProps) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const devices = useMemo(() => asArray(widget.data.devices ?? widget.data.items), [widget.data.devices, widget.data.items])
  const [expanded, setExpanded] = useWidgetExpanded(!defaultCollapsed, defaultCollapsed)
  const [openDisks, setOpenDisks] = useState<Record<string, boolean>>({})

  const readPct = (v: unknown): number | undefined => {
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      return num(o, 'percent', 'usage', 'usedPercent')
    }
    return undefined
  }

  if (!expanded) {
    const first = devices[0]
    const cpu = first ? readPct(first.cpu) : undefined
    const mem = first ? readPct(first.memory) : undefined
    const quick = [
      widget.subtitle,
      cpu !== undefined ? `CPU ${cpu.toFixed(0)}%` : '',
      mem !== undefined ? `${en ? 'Mem' : '内存'} ${mem.toFixed(0)}%` : '',
    ]
      .filter(Boolean)
      .join(' · ')
    return (
      <button type="button" className="ai-w-strip" aria-expanded={false} onClick={() => setExpanded(true)}>
        <span className="ai-w-strip-ic is-amber">
          <Glyph name="computer" size={12} />
        </span>
        <b className="ai-w-strip-title">{widget.title}</b>
        <span className="ai-w-strip-sub">{quick}</span>
        <span className="ai-w-strip-act">
          {en ? 'Expand' : '展开'}
          <Glyph name="chevron" size={11} />
        </span>
      </button>
    )
  }

  return (
    <div className="ai-w ai-w-devices" role="region" aria-label={widget.title}>
      <header className="ai-w-head">
        <span className="ai-w-ic is-amber">
          <Glyph name="computer" size={14} />
        </span>
        <div className="ai-w-title">
          <b>{widget.title}</b>
          {widget.subtitle && <small>{widget.subtitle}</small>}
        </div>
        <a
          className="ai-w-head-link"
          href={resolveWidgetHref('#/devices', widget.deviceId) || '#/devices'}
          onClick={onNavigate}
        >
          {en ? 'Devices ↗' : '设备监控 ↗'}
        </a>
        <button type="button" className="ai-w-collapse-btn" aria-expanded={true} onClick={() => setExpanded(false)}>
          <span>{en ? 'Hide' : '收起'}</span>
        </button>
      </header>
      <div className="ai-w-dev-grid">
        {devices.map((dev, idx) => {
          const host = str(dev, 'hostname', 'collectorId', 'name') || `Host ${idx + 1}`
          const cardKey = `${host}-${idx}`
          const os = str(dev, 'os')
          const online = dev.online !== false
          const uptimeStr =
            str(dev, 'uptime') || formatUptimeSec(num(dev, 'uptimeSeconds', 'uptimeSec'), en)
          const cpu = readPct(dev.cpu)
          const mem = readPct(dev.memory)
          const swap = readPct(dev.swap)
          const disks = asArray(dev.disks)
          const containers = asArray(dev.containers)
          const maxDisk = disks.reduce<number | undefined>((acc, d) => {
            const p = readPct(d)
            if (p === undefined) return acc
            return acc === undefined ? p : Math.max(acc, p)
          }, undefined)
          const gauges = [
            cpu !== undefined ? { label: 'CPU', pct: cpu } : null,
            mem !== undefined ? { label: en ? 'Memory' : '内存', pct: mem } : null,
            swap !== undefined && swap > 0 ? { label: 'Swap', pct: swap } : null,
            maxDisk !== undefined ? { label: en ? 'Disk' : '磁盘', pct: maxDisk } : null,
          ].filter((g): g is { label: string; pct: number } => !!g)
          const topProcs = asArray(dev.processes).slice(0, 4)
          const disksExpanded = !!openDisks[cardKey]

          return (
            <div key={cardKey} className="ai-w-dev-card">
              <div className="ai-w-dev-head">
                <i className={`ai-w-dot is-${online ? 'up' : 'down'}`} aria-hidden="true" />
                <b>{host}</b>
                {!online && <span className="ai-w-pill is-down">{en ? 'Offline' : '离线'}</span>}
                {os && <span className="ai-w-tag">{os}</span>}
                {uptimeStr && (
                  <span className="ai-w-tag is-mono">
                    {en ? 'Up ' : '运行 '}
                    {uptimeStr}
                  </span>
                )}
              </div>
              <div className="ai-w-gauges">
                {gauges.map((g) => (
                  <div key={g.label} className="ai-w-gauge">
                    <span className="ai-w-g-l">{g.label}</span>
                    <span className="ai-w-g-bar">
                      <i
                        className={`is-${toneForPercent(g.pct)}`}
                        style={{ width: `${Math.min(100, Math.max(2, g.pct))}%` }}
                      />
                    </span>
                    <span className="ai-w-mono">{g.pct.toFixed(1)}%</span>
                  </div>
                ))}
              </div>
              {disks.length > 1 && (
                <div className="ai-w-dev-disks">
                  <button
                    type="button"
                    className="ai-w-more-btn"
                    aria-expanded={disksExpanded}
                    onClick={() => setOpenDisks((prev) => ({ ...prev, [cardKey]: !prev[cardKey] }))}
                  >
                    {disksExpanded
                      ? en
                        ? 'Hide mounts'
                        : '收起磁盘分区'
                      : en
                        ? `Show ${disks.length} mounts`
                        : `展开 ${disks.length} 个磁盘分区`}
                  </button>
                  {disksExpanded && (
                    <div className="ai-w-disk-list">
                      {disks.map((d, di) => {
                        const mount = str(d, 'mount', 'path', 'device', 'name') || `Disk ${di + 1}`
                        const p = readPct(d)
                        return (
                          <div key={di} className="ai-w-disk-row">
                            <span className="ai-w-mono">{mount}</span>
                            {p !== undefined && (
                              <span className={`ai-w-pill is-${toneForPercent(p)}`}>{p.toFixed(1)}%</span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
              {containers.length > 0 && (
                <div className="ai-w-dev-procs">
                  {containers.slice(0, 4).map((c, ci) => (
                    <span key={ci} className="ai-w-tag is-port">
                      {str(c, 'name', 'id') || `ctr-${ci}`}
                      {str(c, 'state', 'status') ? ` · ${str(c, 'state', 'status')}` : ''}
                    </span>
                  ))}
                  {containers.length > 4 && (
                    <span className="ai-w-tag">+{containers.length - 4}</span>
                  )}
                </div>
              )}
              {topProcs.length > 0 && (
                <div className="ai-w-dev-procs">
                  {topProcs.map((p, i) => (
                    <span key={i} className="ai-w-tag">
                      {str(p, 'name', 'process')}
                      {num(p, 'rss', 'memoryBytes') ? ` · ${formatBytes(num(p, 'rss', 'memoryBytes'))}` : ''}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )
        })}
        {devices.length === 0 && (
          <div className="ai-w-empty">{en ? 'No device telemetry available' : '暂无设备遥测数据'}</div>
        )}
      </div>
    </div>
  )
}

/* ---------- 5. Metric & SQL Query Widget (Interactive SVG Sparkline + Sort + CSV/MD/JSON Export) ---------- */

function MetricQueryWidget({ widget, defaultCollapsed = false }: WidgetProps) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const columns = useMemo(
    () => (Array.isArray(widget.data.columns) ? widget.data.columns.map(String) : []),
    [widget.data.columns],
  )
  const rows = useMemo(
    () => (Array.isArray(widget.data.rows) ? (widget.data.rows as unknown[][]) : []),
    [widget.data.rows],
  )
  const sql = str(widget.data, 'sql')
  const truncated = widget.data.truncated === true
  const [expanded, setExpanded] = useWidgetExpanded(!defaultCollapsed, defaultCollapsed)
  const [copied, setCopied] = useState<'' | 'csv' | 'md' | 'json' | 'sql'>('')
  const [showAllRows, setShowAllRows] = useState(false)
  const [sortCol, setSortCol] = useState<number | null>(null)
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const sortedRows = useMemo(() => {
    if (sortCol === null) return rows
    const dir = sortDir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      const av = a[sortCol]
      const bv = b[sortCol]
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir
      return String(av ?? '').localeCompare(String(bv ?? '')) * dir
    })
  }, [rows, sortCol, sortDir])

  const displayedRows = showAllRows ? sortedRows : sortedRows.slice(0, QUERY_ROW_CAP)
  const hiddenRowCount = Math.max(0, sortedRows.length - displayedRows.length)

  const series = useMemo(() => {
    if (columns.length === 0 || rows.length < 3) return null
    for (let col = columns.length - 1; col >= 0; col--) {
      const name = columns[col].toLowerCase()
      if (name === 'ts' || name === 'id' || name.endsWith('_at') || name.endsWith('pid')) continue
      let min = Infinity
      let max = -Infinity
      const vals: number[] = []
      const labels: string[] = []
      let allFinite = true
      for (let ri = 0; ri < rows.length; ri++) {
        const r = rows[ri]
        const v = typeof r[col] === 'number' ? (r[col] as number) : Number.NaN
        if (!Number.isFinite(v)) {
          allFinite = false
          break
        }
        vals.push(v)
        labels.push(col > 0 && r[0] !== null && r[0] !== undefined ? String(r[0]) : `#${ri + 1}`)
        if (v < min) min = v
        if (v > max) max = v
      }
      if (allFinite && vals.length > 0) {
        return { label: columns[col], vals, labels, min, max, latest: vals[vals.length - 1] }
      }
    }
    return null
  }, [columns, rows])

  const sqlTokens = useMemo(() => (sql ? highlightCode(sql, 'sql') : []), [sql])

  const copyAs = (kind: 'csv' | 'md' | 'json' | 'sql') => {
    let text = ''
    if (kind === 'sql') {
      text = sql
    } else if (kind === 'json') {
      const objs = sortedRows.map((r) => {
        const o: Record<string, unknown> = {}
        columns.forEach((c, ci) => {
          o[c] = r[ci] ?? null
        })
        return o
      })
      text = JSON.stringify(objs, null, 2)
    } else if (kind === 'csv') {
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(v)
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
      }
      text = [columns.map(esc).join(','), ...sortedRows.map((r) => r.map(esc).join(','))].join('\n')
    } else {
      const cell = (v: unknown) => (v === null || v === undefined ? '' : String(v).replace(/\|/g, '\\|'))
      text = [
        `| ${columns.map(cell).join(' | ')} |`,
        `| ${columns.map(() => '---').join(' | ')} |`,
        ...sortedRows.map((r) => `| ${r.map(cell).join(' | ')} |`),
      ].join('\n')
    }
    if (!text) return
    void copyText(text).then((ok) => {
      if (!ok) return
      setCopied(kind)
      setTimeout(() => setCopied(''), 1500)
    })
  }

  const toggleSort = (colIdx: number) => {
    if (sortCol === colIdx) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortCol(colIdx)
      setSortDir('desc')
    }
  }

  if (!expanded) {
    return (
      <button type="button" className="ai-w-strip" aria-expanded={false} onClick={() => setExpanded(true)}>
        <span className="ai-w-strip-ic is-sky">
          <Glyph name="table" size={12} />
        </span>
        <b className="ai-w-strip-title">{widget.title}</b>
        <span className="ai-w-strip-sub">
          {widget.subtitle || (en ? `${columns.length} cols · ${rows.length} rows` : `${columns.length} 列 · ${rows.length} 行`)}
        </span>
        <span className="ai-w-strip-act">
          {en ? 'Expand' : '展开'}
          <Glyph name="chevron" size={11} />
        </span>
      </button>
    )
  }

  return (
    <div className="ai-w ai-w-query" role="region" aria-label={widget.title}>
      <header className="ai-w-head">
        <span className="ai-w-ic is-sky">
          <Glyph name="table" size={14} />
        </span>
        <div className="ai-w-title">
          <b>{widget.title}</b>
          {widget.subtitle && <small>{widget.subtitle}</small>}
        </div>
        {columns.length > 0 && (
          <div className="ai-w-chips">
            <button type="button" onClick={() => copyAs('csv')}>
              {copied === 'csv' ? (en ? 'Copied' : '已复制') : 'CSV'}
            </button>
            <button type="button" onClick={() => copyAs('md')}>
              {copied === 'md' ? (en ? 'Copied' : '已复制') : 'MD'}
            </button>
            <button type="button" onClick={() => copyAs('json')}>
              {copied === 'json' ? (en ? 'Copied' : '已复制') : 'JSON'}
            </button>
          </div>
        )}
        <button type="button" className="ai-w-collapse-btn" aria-expanded={true} onClick={() => setExpanded(false)}>
          <span>{en ? 'Hide' : '收起'}</span>
        </button>
      </header>
      {series && (
        <div className="ai-w-spark-wrap">
          <div className="ai-w-spark-meta">
            <span>{series.label}</span>
            <span className="ai-w-mono">
              {hoverIdx !== null && series.vals[hoverIdx] !== undefined
                ? `${series.labels[hoverIdx]} · ${series.vals[hoverIdx].toFixed(1)}`
                : `min ${series.min.toFixed(1)} · max ${series.max.toFixed(1)} · now ${series.latest.toFixed(1)}`}
            </span>
          </div>
          <svg
            className="ai-w-spark"
            viewBox="0 0 280 54"
            preserveAspectRatio="none"
            role="img"
            aria-label={series.label}
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              if (rect.width <= 0) return
              const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
              const idx = Math.round(ratio * (series.vals.length - 1))
              setHoverIdx(idx)
            }}
          >
            {(() => {
              const span = series.max - series.min || 1
              const coords = series.vals.map((v, i) => ({
                x: (i / Math.max(1, series.vals.length - 1)) * 276 + 2,
                y: 48 - ((v - series.min) / span) * 40,
              }))
              const line = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
              const area = `2,52 ${line} 278,52`
              const activePt = hoverIdx !== null ? coords[hoverIdx] : null
              return (
                <>
                  <polygon className="ai-w-spark-area" points={area} />
                  <polyline className="ai-w-spark-line" points={line} />
                  {activePt && (
                    <>
                      <line
                        className="ai-w-spark-guide"
                        x1={activePt.x}
                        y1={4}
                        x2={activePt.x}
                        y2={52}
                      />
                      <circle className="ai-w-spark-dot" cx={activePt.x} cy={activePt.y} r="3" />
                    </>
                  )}
                </>
              )
            })()}
          </svg>
        </div>
      )}
      {truncated && (
        <div className="ai-w-trunc-banner">
          {en ? 'Result set was capped by the server limit.' : '查询结果已达到上限，仅展示前段记录。'}
        </div>
      )}
      {columns.length > 0 && (
        <div className="ai-w-table-wrap">
          <table className="ai-w-table">
            <thead>
              <tr>
                {columns.map((c, ci) => (
                  <th key={`${c}-${ci}`}>
                    <button
                      type="button"
                      className={`ai-w-th-btn${sortCol === ci ? ' is-sorted' : ''}`}
                      onClick={() => toggleSort(ci)}
                    >
                      <span>{c}</span>
                      {sortCol === ci && <span aria-hidden="true">{sortDir === 'asc' ? '↑' : '↓'}</span>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayedRows.map((r, ri) => (
                <tr key={ri}>
                  {columns.map((_, ci) => (
                    <td key={ci}>{r[ci] === null || r[ci] === undefined ? '—' : String(r[ci])}</td>
                  ))}
                </tr>
              ))}
              {displayedRows.length === 0 && (
                <tr>
                  <td colSpan={columns.length} className="ai-w-empty">
                    {en ? 'Query returned 0 rows' : '查询返回 0 行结果'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {(hiddenRowCount > 0 || (showAllRows && sortedRows.length > QUERY_ROW_CAP)) && (
        <footer className="ai-w-foot">
          {hiddenRowCount > 0 ? (
            <button type="button" className="ai-w-more-btn" onClick={() => setShowAllRows(true)}>
              {en ? `Show all ${sortedRows.length} rows` : `展开全部 ${sortedRows.length} 行`}
            </button>
          ) : (
            <button type="button" className="ai-w-more-btn" onClick={() => setShowAllRows(false)}>
              {en ? `Show first ${QUERY_ROW_CAP} rows` : `只看前 ${QUERY_ROW_CAP} 行`}
            </button>
          )}
        </footer>
      )}
      {sql && (
        <details className="ai-w-sql">
          <summary>
            <span>SQL</span>
            <button
              type="button"
              className="ai-w-sql-copy"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                copyAs('sql')
              }}
            >
              {copied === 'sql' ? (en ? 'Copied' : '已复制') : en ? 'Copy SQL' : '复制 SQL'}
            </button>
          </summary>
          <pre>
            <code>
              {sqlTokens.map((lineTokens, li) => (
                <span key={li}>
                  {lineTokens.map((tok, idx) =>
                    !tok.type ? (
                      <span key={idx}>{tok.text}</span>
                    ) : (
                      <span key={idx} className={`ai-syn-${tok.type}`}>
                        {tok.text}
                      </span>
                    ),
                  )}
                  {li < sqlTokens.length - 1 ? '\n' : ''}
                </span>
              ))}
            </code>
          </pre>
        </details>
      )}
    </div>
  )
}

/* ---------- 6. Action Receipt Widget ---------- */

function ActionReceiptWidget({ widget, onNavigate }: WidgetProps) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const href = resolveWidgetHref(str(widget.data, 'href'), widget.deviceId)
  const badges = asArray(widget.data.badges)
  const toolName = str(widget.data, 'tool')
  const toolMeta = toolName ? getToolMeta(toolName) : null

  return (
    <div className="ai-w ai-w-receipt" role="region" aria-label={widget.title}>
      <span className={`ai-w-ic is-${toolMeta?.tone || 'mint'}`}>
        <Glyph name={toolMeta?.glyph || 'check'} size={14} />
      </span>
      <div className="ai-w-main">
        <b className="ai-w-name">{widget.title}</b>
        {badges.length > 0 && (
          <div className="ai-w-badges">
            {badges.map((b, i) => (
              <span key={i} className="ai-w-tag">
                {str(b, 'label')}: {str(b, 'value')}
              </span>
            ))}
          </div>
        )}
      </div>
      {href && (
        <a className="ai-w-act-btn" href={href} onClick={onNavigate}>
          {en ? 'Open ↗' : '前往查看 ↗'}
        </a>
      )}
    </div>
  )
}

export function AssistantWidget({ widget, defaultCollapsed = false, onActionPrompt, onNavigate }: WidgetProps) {
  if (!widget || !widget.data || typeof widget.data !== 'object') return null
  switch (widget.kind) {
    case 'services':
      return (
        <ServiceHealthWidget
          widget={widget}
          defaultCollapsed={defaultCollapsed}
          onActionPrompt={onActionPrompt}
          onNavigate={onNavigate}
        />
      )
    case 'processes':
      return (
        <ProcessPortWidget
          widget={widget}
          defaultCollapsed={defaultCollapsed}
          onActionPrompt={onActionPrompt}
          onNavigate={onNavigate}
        />
      )
    case 'alerts':
      return (
        <AlertDiagnosticWidget
          widget={widget}
          defaultCollapsed={defaultCollapsed}
          onActionPrompt={onActionPrompt}
          onNavigate={onNavigate}
        />
      )
    case 'devices':
      return (
        <DeviceMetricsWidget
          widget={widget}
          defaultCollapsed={defaultCollapsed}
          onActionPrompt={onActionPrompt}
          onNavigate={onNavigate}
        />
      )
    case 'query':
      return <MetricQueryWidget widget={widget} defaultCollapsed={defaultCollapsed} onNavigate={onNavigate} />
    case 'receipt':
      return <ActionReceiptWidget widget={widget} onNavigate={onNavigate} />
    default:
      return null
  }
}
