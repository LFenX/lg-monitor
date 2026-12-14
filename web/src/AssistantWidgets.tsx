/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useRef, useState } from 'react'
import { copyText } from './export'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { useApp } from './state'
import type { WidgetPayload } from './assistant-types'

/*
 * Bespoke interactive lgmon UI tools rendered inside 波西米亚's Codex stream:
 *   - Background lookup widgets (source: 'auto') default to a sleek 1-line lgmon telemetry strip
 *     (status dots, summary counts, abnormal highlights & micro heartbeat preview) and expand on demand.
 *   - Explicit render_ui_widget cards, mutation receipts, and firing alert cards render cleanly inline
 *     with row caps (6 rows initially + "show all") and collapse toggles so chats stay uncluttered.
 *   - Remote-device widgets automatically rewrite #/monitors/*, #/boards/*, and #/devices links
 *     to #/cloud/<deviceId>/... so every click lands on the right computer.
 */

const INITIAL_ROW_CAP = 6

type WidgetProps = {
  widget: WidgetPayload
  defaultCollapsed?: boolean
  onActionPrompt?: (prompt: string) => void
  onNavigate?: () => void
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []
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

/* ---------- 1. Service Health Widget ---------- */

function ServiceHealthWidget({ widget, defaultCollapsed = false, onNavigate }: WidgetProps) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const items = useMemo(() => asArray(widget.data.items ?? widget.data.services), [widget.data.items, widget.data.services])
  const [expanded, setExpanded] = useWidgetExpanded(!defaultCollapsed, defaultCollapsed)
  const [showAll, setShowAll] = useState(false)
  const [filter, setFilter] = useState<'all' | 'down' | 'up'>('all')

  const downItems = items.filter((item) => str(item, 'state', 'status') === 'down')
  const downCount = downItems.length
  const upCount = items.filter((item) => str(item, 'state', 'status') === 'up').length
  const unknownCount = Math.max(0, items.length - downCount - upCount)

  const visible = useMemo(() => {
    if (filter === 'all') return items
    return items.filter((item) => str(item, 'state', 'status') === filter)
  }, [items, filter])

  const boardId = str(widget.data, 'boardId')
  const more = num(widget.data, 'more') || 0
  const displayed = showAll ? visible : visible.slice(0, INITIAL_ROW_CAP)
  const hiddenCount = Math.max(0, visible.length - displayed.length)

  const stripSummary = (() => {
    if (widget.subtitle) {
      return widget.subtitle.replace(/\s*·\s*(?:等待|异常|pending|down)\s*0(?=\s*·|$)/gi, '')
    }
    if (downCount === 0 && unknownCount === 0) {
      return en ? `${items.length} services · all up` : `共 ${items.length} 项 · 全部正常`
    }
    return en
      ? `${items.length} services · ${upCount} up${downCount ? ` · ${downCount} down` : ''}${unknownCount ? ` · ${unknownCount} pending` : ''}`
      : `共 ${items.length} 项 · 正常 ${upCount}${downCount ? ` · 异常 ${downCount}` : ''}${unknownCount ? ` · 等待 ${unknownCount}` : ''}`
  })()

  // Micro status strip preview (first 12 services' states as tiny lgmon pulse bars)
  const previewStates = items.slice(0, 12).map((item) => str(item, 'state', 'status') || 'unknown')

  if (!expanded) {
    return (
      <button
        type="button"
        className={`ai-w-strip${downCount > 0 ? ' is-warn' : ''}`}
        aria-expanded={false}
        onClick={() => setExpanded(true)}
      >
        <i className={`ai-w-dot is-${downCount > 0 ? 'down' : upCount > 0 ? 'up' : 'unknown'}`} aria-hidden="true" />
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
          {widget.subtitle && <small>{widget.subtitle}</small>}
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
          const content = (
            <>
              <i className={`ai-w-dot is-${state}`} aria-hidden="true" />
              <div className="ai-w-main">
                <span className="ai-w-name">{name}</span>
                {issue && <span className="ai-w-sub is-warn">{issue}</span>}
              </div>
              {beats.length > 0 && (
                <span className="ai-w-beats" aria-hidden="true">
                  {beats.slice(-14).map((b, i) => (
                    <i key={i} className={`is-${b || 'empty'}`} />
                  ))}
                </span>
              )}
              <div className="ai-w-metrics">
                {state === 'down' ? (
                  <span className="ai-w-pill is-down">
                    {uptime !== undefined && uptime < 99.9 ? `${uptime.toFixed(1)}%` : en ? 'Offline' : '离线'}
                  </span>
                ) : state === 'unknown' ? (
                  <span className="ai-w-pill is-unknown">{en ? 'Pending' : '等待'}</span>
                ) : (
                  uptime !== undefined && (
                    <span className={`ai-w-pill is-${uptime < 95 ? 'down' : uptime < 99.5 ? 'warn' : 'up'}`}>
                      {uptime.toFixed(1)}%
                    </span>
                  )
                )}
                {latency !== undefined && state !== 'down' && <span className="ai-w-mono">{Math.round(latency)}ms</span>}
              </div>
              {href && <Glyph name="chevron" size={12} className="ai-w-chev" />}
            </>
          )
          return (
            <li key={id}>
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
  const [requested, setRequested] = useState<Record<string, boolean>>({})

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((item) => {
      const monitored = !!str(item, 'monitoredBy')
      if (onlyUnmonitored && monitored) return false
      if (!q) return true
      const hay = [
        str(item, 'name', 'process', 'displayName'),
        str(item, 'executable', 'command'),
        String(num(item, 'pid') ?? ''),
        String(num(item, 'port') ?? ''),
        Array.isArray(item.ports) ? item.ports.join(' ') : '',
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [items, query, onlyUnmonitored])

  const hasMonitoredInfo = items.some((item) => 'monitoredBy' in item)
  const displayed = showAll || query.trim() ? visible.slice(0, 24) : visible.slice(0, INITIAL_ROW_CAP)
  const hiddenCount = Math.max(0, Math.min(visible.length, 24) - displayed.length)

  const handleAddMonitor = (item: Record<string, unknown>, rowKey: string) => {
    if (!onActionPrompt) return
    const name = str(item, 'name', 'process') || '该进程'
    const pid = num(item, 'pid')
    const port = num(item, 'port')
    const ports = Array.isArray(item.ports) ? (item.ports as number[]) : port ? [port] : []
    const details = [
      pid ? `PID ${pid}` : '',
      ports.length ? `端口 ${ports.join(', ')}` : '',
      str(item, 'executable') ? `路径 ${str(item, 'executable')}` : '',
    ]
      .filter(Boolean)
      .join('，')
    setRequested((prev) => ({ ...prev, [rowKey]: true }))
    onActionPrompt(
      en
        ? `Add process "${name}" (${details || 'detected'}) as an lgmon monitor using add_monitor after verifying its match condition.`
        : `请把进程「${name}」（${details || '已探测到'}）添加到 lgmon 监控：先确认它的匹配条件与用途，再直接调用 add_monitor 完成添加。`,
    )
  }

  if (!expanded) {
    const sub = widget.subtitle || (en ? `${items.length} items` : `共 ${items.length} 项`)
    return (
      <button type="button" className="ai-w-strip" aria-expanded={false} onClick={() => setExpanded(true)}>
        <span className="ai-w-strip-ic is-mint">
          <Glyph name="process" size={12} />
        </span>
        <b className="ai-w-strip-title">{widget.title}</b>
        <span className="ai-w-strip-sub">{sub}</span>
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
      {(items.length > 4 || hasMonitoredInfo) && (
        <div className="ai-w-toolbar">
          {items.length > 4 && (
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
          {hasMonitoredInfo && (
            <button
              type="button"
              className="ai-w-filter-btn"
              aria-pressed={onlyUnmonitored}
              onClick={() => setOnlyUnmonitored((v) => !v)}
            >
              {en ? 'Unmonitored only' : '只看未监控'}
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
          const monitoredBy = str(item, 'monitoredBy')
          const monitoredHref = monitoredBy
            ? resolveWidgetHref(`#/monitors/${encodeURIComponent(monitoredBy)}`, widget.deviceId)
            : undefined
          const rowKey = `${name}-${pid ?? ''}-${ports[0] ?? idx}`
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
                  {monitoredBy && monitoredHref && (
                    <a className="ai-w-tag is-monitored" href={monitoredHref} onClick={onNavigate}>
                      {en ? 'Monitored' : '已监控'}
                    </a>
                  )}
                </div>
                {str(item, 'executable', 'address') && (
                  <span className="ai-w-sub ai-w-mono" title={str(item, 'executable', 'address')}>
                    {str(item, 'executable', 'address')}
                  </span>
                )}
              </div>
              <div className="ai-w-metrics">
                {cpu !== undefined && (
                  <span className="ai-w-cpu" title={`CPU ${cpu.toFixed(1)}%`}>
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
              {en ? `Show all ${Math.min(visible.length, 24)} items` : `展开全部 ${Math.min(visible.length, 24)} 项`}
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

function AlertDiagnosticWidget({ widget, defaultCollapsed = false, onNavigate }: WidgetProps) {
  const { api, guest, now } = useApp()
  const { lang } = useI18n()
  const en = lang === 'en'
  const items = useMemo(() => asArray(widget.data.items ?? widget.data.alerts), [widget.data.items, widget.data.alerts])
  const firingCount = items.filter((item) => str(item, 'state') !== 'resolved').length
  // Keep firing alerts expanded by default; collapse resolved-only history lookups cleanly.
  const [expanded, setExpanded] = useWidgetExpanded(firingCount > 0 || !defaultCollapsed, firingCount === 0 && defaultCollapsed)
  const [acked, setAcked] = useState<Record<string, boolean>>({})
  const [silenced, setSilenced] = useState<Record<string, boolean>>({})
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
        for: '1h',
        reason: en ? 'Silenced from Bohemia alert widget' : '通过波西米亚告警卡片静音 1 小时',
      }
      if (targetId) payload.target = targetId
      else if (ruleId) payload.rule = ruleId
      await api.request('/silences', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      setSilenced((prev) => ({ ...prev, [id]: true }))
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
          const isAcked = acked[id] || (num(item, 'acknowledgedAt') ?? 0) > 0
          const isSilenced = silenced[id]
          const hasRealID = !!str(item, 'id')
          return (
            <li key={id} className={`ai-w-alert-row is-${sev}`}>
              <div className="ai-w-alert-top">
                <span className={`ai-w-pill is-${state === 'firing' ? (sev === 'critical' ? 'down' : 'warn') : 'up'}`}>
                  {state === 'firing' ? (en ? 'Firing' : '触发中') : en ? 'Resolved' : '已恢复'}
                </span>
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
                      disabled={isSilenced || busyId === 'sil:' + id || (!targetId && !ruleId)}
                      onClick={() => void silenceAlert(id, targetId, ruleId)}
                    >
                      {isSilenced ? (en ? 'Silenced 1h' : '已静音 1h') : en ? 'Silence 1h' : '静音 1h'}
                    </button>
                  </>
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
      </ul>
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
          const os = str(dev, 'os')
          const online = dev.online !== false
          const cpu = readPct(dev.cpu)
          const mem = readPct(dev.memory)
          const swap = readPct(dev.swap)
          const disks = asArray(dev.disks)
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

          return (
            <div key={host + idx} className="ai-w-dev-card">
              <div className="ai-w-dev-head">
                <i className={`ai-w-dot is-${online ? 'up' : 'down'}`} aria-hidden="true" />
                <b>{host}</b>
                {os && <span className="ai-w-tag">{os}</span>}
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
      </div>
    </div>
  )
}

/* ---------- 5. Metric & SQL Query Widget (with SVG Sparkline + CSV/MD Export) ---------- */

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
  const [expanded, setExpanded] = useWidgetExpanded(!defaultCollapsed, defaultCollapsed)
  const [copied, setCopied] = useState<'' | 'csv' | 'md'>('')

  const series = useMemo(() => {
    if (columns.length === 0 || rows.length < 3) return null
    for (let col = columns.length - 1; col >= 0; col--) {
      const name = columns[col].toLowerCase()
      if (name === 'ts' || name === 'id' || name.endsWith('_at') || name.endsWith('pid')) continue
      let min = Infinity
      let max = -Infinity
      const vals: number[] = []
      let allFinite = true
      for (const r of rows) {
        const v = typeof r[col] === 'number' ? (r[col] as number) : Number.NaN
        if (!Number.isFinite(v)) {
          allFinite = false
          break
        }
        vals.push(v)
        if (v < min) min = v
        if (v > max) max = v
      }
      if (allFinite && vals.length > 0) {
        return { label: columns[col], vals, min, max, latest: vals[vals.length - 1] }
      }
    }
    return null
  }, [columns, rows])

  const copyAs = (kind: 'csv' | 'md') => {
    let text = ''
    if (kind === 'csv') {
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(v)
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
      }
      text = [columns.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n')
    } else {
      const cell = (v: unknown) => (v === null || v === undefined ? '' : String(v).replace(/\|/g, '\\|'))
      text = [
        `| ${columns.map(cell).join(' | ')} |`,
        `| ${columns.map(() => '---').join(' | ')} |`,
        ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`),
      ].join('\n')
    }
    void copyText(text).then((ok) => {
      if (!ok) return
      setCopied(kind)
      setTimeout(() => setCopied(''), 1500)
    })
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
              {copied === 'md' ? (en ? 'Copied' : '已复制') : 'Markdown'}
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
              min {series.min.toFixed(1)} · max {series.max.toFixed(1)} · now {series.latest.toFixed(1)}
            </span>
          </div>
          <svg className="ai-w-spark" viewBox="0 0 280 54" preserveAspectRatio="none" aria-hidden="true">
            {(() => {
              const span = series.max - series.min || 1
              const pts = series.vals.map((v, i) => {
                const x = (i / Math.max(1, series.vals.length - 1)) * 276 + 2
                const y = 48 - ((v - series.min) / span) * 40
                return `${x.toFixed(1)},${y.toFixed(1)}`
              })
              const line = pts.join(' ')
              const area = `2,52 ${line} 278,52`
              return (
                <>
                  <polygon className="ai-w-spark-area" points={area} />
                  <polyline className="ai-w-spark-line" points={line} />
                </>
              )
            })()}
          </svg>
        </div>
      )}
      {columns.length > 0 && (
        <div className="ai-w-table-wrap">
          <table className="ai-w-table">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 15).map((r, ri) => (
                <tr key={ri}>
                  {columns.map((_, ci) => (
                    <td key={ci}>{r[ci] === null || r[ci] === undefined ? '—' : String(r[ci])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sql && (
        <details className="ai-w-sql">
          <summary>SQL</summary>
          <pre>{sql}</pre>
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

  return (
    <div className="ai-w ai-w-receipt" role="region" aria-label={widget.title}>
      <span className="ai-w-ic is-mint">
        <Glyph name="check" size={14} />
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
