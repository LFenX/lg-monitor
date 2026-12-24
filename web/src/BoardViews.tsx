/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Glyph, kindLabel } from './glyphs'
import type { GlyphName } from './glyphs'
import { useI18n } from './i18n'
import { ago } from './kit'
import { isMonitorPaused } from './MonitorPause'
import { localizeReason, localizeWatchingList } from './monitor-text'
import { RoleIcon, roleLabel, roleOf } from './roles'
import { useMonitorHref } from './shared'
import { useAppEnv, useAppNav } from './state'
import {
  Beats,
  Dot,
  EntryLink,
  UptimePill,
  downsampleSeries,
  healthLabel,
  latencyText,
  ownIssue,
  percentText,
  rowSlots,
  severity,
} from './status'
import { isIMEEvent, lockBodyScroll, useModalFocusTrap } from './viewport'
import type { BoardView, Monitor } from './types'

const WALLBOARD_ROTATE_KEY = 'lgmon-wallboard-rotate'

export function readWallboardRotate(): number {
  try {
    const raw = sessionStorage.getItem(WALLBOARD_ROTATE_KEY)
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return 0
  }
}

export function clearWallboardRotate() {
  try {
    sessionStorage.removeItem(WALLBOARD_ROTATE_KEY)
  } catch {
    /* Ignore storage failures. */
  }
}
import './board-views.css'

export type BoardLayout = 'list' | 'cards' | 'table' | 'matrix' | 'metrics' | 'map'

export function parseBoardLayout(saved: string): BoardLayout {
  return saved === 'cards' ||
    saved === 'table' ||
    saved === 'matrix' ||
    saved === 'metrics' ||
    saved === 'map'
    ? saved
    : 'list'
}

export function BoardViewSwitcher({
  layout,
  onChange,
  includeMap = true,
}: {
  layout: BoardLayout
  onChange: (next: BoardLayout) => void
  includeMap?: boolean
}) {
  const { t } = useI18n()
  const items: { id: BoardLayout; glyph: GlyphName; label: string }[] = [
    { id: 'list', glyph: 'list', label: t('viewList') },
    { id: 'cards', glyph: 'cards', label: t('viewCards') },
    { id: 'table', glyph: 'table', label: t('viewTable') },
    { id: 'matrix', glyph: 'grid', label: t('viewMatrix') },
    { id: 'metrics', glyph: 'activity', label: t('viewMetrics') },
    ...(includeMap ? [{ id: 'map' as const, glyph: 'graph' as const, label: t('viewMap') }] : []),
  ]
  return (
    <div className="lm-seg lm-view-seg" role="group" aria-label={t('boardDisplayMode')}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={layout === item.id}
          aria-label={item.label}
          title={item.label}
          onClick={() => onChange(item.id)}
        >
          <Glyph name={item.glyph} size={15} />
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  )
}

type GroupItem = { item: Monitor; below: Monitor[] }

type FlatRow = { item: Monitor; depth: number }

function flattenGroups(groups: GroupItem[]): FlatRow[] {
  const out: FlatRow[] = []
  for (const group of groups) {
    out.push({ item: group.item, depth: 0 })
    for (const child of group.below) {
      out.push({ item: child, depth: child.depth || 1 })
    }
  }
  return out
}

type TableSortKey = 'severity' | 'name' | 'uptime' | 'uptime7d' | 'latency' | 'checked'

export function ServiceTable({
  groups,
  onTogglePause,
  pauseBusyId,
}: {
  groups: GroupItem[]
  onTogglePause?: (item: Monitor) => void
  pauseBusyId?: string
}) {
  const { now } = useAppEnv()
  const { lang, t } = useI18n()
  const href = useMonitorHref()
  const [sortKey, setSortKey] = useState<TableSortKey>('severity')
  const [asc, setAsc] = useState(true)

  const toggleSort = (key: TableSortKey) => {
    if (sortKey === key) setAsc((v) => !v)
    else {
      setSortKey(key)
      setAsc(key === 'name' || key === 'severity' || key === 'uptime' || key === 'uptime7d')
    }
  }

  const rows = useMemo(() => {
    const flat = flattenGroups(groups)
    if (sortKey === 'severity' && asc) return flat
    const dir = asc ? 1 : -1
    return [...flat].sort((a, b) => {
      switch (sortKey) {
        case 'severity':
          return (severity(a.item.state) - severity(b.item.state)) * dir
        case 'name':
          return a.item.name.localeCompare(b.item.name) * dir
        case 'uptime':
          return ((a.item.uptime ?? -1) - (b.item.uptime ?? -1)) * dir
        case 'uptime7d':
          return ((a.item.uptime7d ?? -1) - (b.item.uptime7d ?? -1)) * dir
        case 'latency':
          return ((a.item.latencyMs ?? -1) - (b.item.latencyMs ?? -1)) * dir
        case 'checked':
          return ((a.item.hosts[0]?.ts ?? 0) - (b.item.hosts[0]?.ts ?? 0)) * dir
      }
    })
  }, [groups, sortKey, asc])

  const indicator = (key: TableSortKey) => (sortKey === key ? (asc ? '↑' : '↓') : '')
  const tsNow = now()

  return (
    <div className="lm-btable-wrap">
      <table className="lm-btable" aria-label={t('tableAria')}>
        <thead>
          <tr>
            <th>
              <button type="button" data-active={sortKey === 'severity'} onClick={() => toggleSort('severity')}>
                {t('tableColState')} {indicator('severity')}
              </button>
            </th>
            <th>
              <button type="button" data-active={sortKey === 'name'} onClick={() => toggleSort('name')}>
                {t('tableColService')} {indicator('name')}
              </button>
            </th>
            <th>{t('tableColKindHost')}</th>
            <th className="num">
              <button type="button" data-active={sortKey === 'uptime'} onClick={() => toggleSort('uptime')}>
                {t('tableColUptime24h')} {indicator('uptime')}
              </button>
            </th>
            <th className="num">
              <button type="button" data-active={sortKey === 'uptime7d'} onClick={() => toggleSort('uptime7d')}>
                7d {indicator('uptime7d')}
              </button>
            </th>
            <th className="num">
              <button type="button" data-active={sortKey === 'latency'} onClick={() => toggleSort('latency')}>
                {t('tableColLatency')} {indicator('latency')}
              </button>
            </th>
            <th className="num">
              <button type="button" data-active={sortKey === 'checked'} onClick={() => toggleSort('checked')}>
                {t('tableColChecked')} {indicator('checked')}
              </button>
            </th>
            <th className="num">{t('tableColActions')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ item, depth }) => {
            const role = roleOf(item)
            const host = item.hosts[0]
            const paused = isMonitorPaused(item)
            const issue = paused
              ? ''
              : localizeReason(ownIssue(item) || (item.state === 'down' ? host?.reason : ''), lang, t)
            const pct = item.uptime == null ? null : Math.max(0, Math.min(100, item.uptime))
            const showIndent = sortKey === 'severity' && asc && depth > 0
            return (
              <tr
                key={item.id}
                data-state={item.state}
                onClick={() => {
                  window.location.hash = href(item.id)
                }}
              >
                <td style={{ whiteSpace: 'nowrap' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Dot state={item.state} />
                    <span className="small">{healthLabel(item.state, t)}</span>
                  </span>
                </td>
                <td>
                  <div
                    className="lm-btable-name"
                    style={showIndent ? { paddingLeft: Math.min(depth, 4) * 16 } : undefined}
                  >
                    {showIndent && <span className="lm-btable-branch" aria-hidden="true" />}
                    <RoleIcon role={role} size={22} title={roleLabel(role, t)} />
                    <div>
                      <a href={href(item.id)} onClick={(e) => e.stopPropagation()}>
                        {item.name}
                      </a>
                      <span className="lm-btable-sub" data-bad={!!issue || undefined}>
                        {paused
                          ? t('reasonMonitorPaused')
                          : issue || item.description || localizeWatchingList(item.watching, lang, t).join(' · ') || '—'}
                      </span>
                    </div>
                  </div>
                </td>
                <td className="small muted" style={{ whiteSpace: 'nowrap' }}>
                  {kindLabel(item.kind, t)}
                  {host?.hostname ? ` · ${host.hostname}` : ''}
                </td>
                <td className="num">
                  <span className="lm-btable-bar" data-state={item.state}>
                    <i>
                      <b style={{ width: (pct ?? 0) + '%' }} />
                    </i>
                    <UptimePill value={item.uptime} state={item.state} />
                  </span>
                </td>
                <td className="num small muted">{percentText(item.uptime7d)}</td>
                <td className="num small">{item.latencyMs != null ? latencyText(item.latencyMs) : '—'}</td>
                <td className="num small muted">{!paused && host?.ts ? ago(host.ts, tsNow, lang, t) : '—'}</td>
                <td className="num" onClick={(e) => e.stopPropagation()}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <EntryLink href={item.entry} name={item.name} />
                    {onTogglePause && (
                      <button
                        type="button"
                        className="lm-btn ghost small icon"
                        disabled={pauseBusyId === item.id}
                        aria-pressed={paused}
                        aria-label={t(paused ? 'monitorResumeAria' : 'monitorPauseAria', { name: item.name })}
                        title={t(paused ? 'monitorResumeBtn' : 'monitorPauseBtn')}
                        onClick={() => onTogglePause(item)}
                      >
                        <Glyph name={paused ? 'play' : 'pause'} size={13} />
                      </button>
                    )}
                    <a className="lm-btn ghost small" href={href(item.id)}>
                      {t('tableDetail')}
                    </a>
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function ServiceMatrix({ groups }: { groups: GroupItem[] }) {
  const { now } = useAppEnv()
  const { lang, t } = useI18n()
  const href = useMonitorHref()
  const rows = useMemo(() => flattenGroups(groups), [groups])
  const tsNow = now()

  return (
    <div className="lm-matrix" role="list" aria-label={t('matrixAria')}>
      {rows.map(({ item }) => {
        const host = item.hosts[0]
        const issue = localizeReason(ownIssue(item) || (item.state === 'down' ? host?.reason : ''), lang, t)
        return (
          <a key={item.id} href={href(item.id)} className="lm-mtile" data-state={item.state} role="listitem">
            <div className="lm-mtile-top">
              <Dot state={item.state} />
              <strong>{item.name}</strong>
            </div>
            <div className="lm-mtile-foot">
              <b>
                {item.state === 'paused' || item.uptime == null
                  ? healthLabel(item.state, t)
                  : percentText(item.uptime)}
              </b>
              <span>{item.latencyMs != null ? latencyText(item.latencyMs) : kindLabel(item.kind, t)}</span>
            </div>
            <span className="lm-mtile-tip" role="tooltip">
              <strong>{item.name}</strong>
              <span>
                {healthLabel(item.state, t)} · {kindLabel(item.kind, t)}
                {host?.hostname ? ` · ${host.hostname}` : ''}
              </span>
              {issue ? (
                <span style={{ color: 'var(--down-ink)' }}>{issue}</span>
              ) : (
                <span style={{ color: 'var(--muted)' }}>
                  {localizeWatchingList(item.watching, lang, t).join(' · ')}
                </span>
              )}
              <span style={{ color: 'var(--muted)' }}>
                {item.state === 'paused'
                  ? t('reasonMonitorPaused')
                  : host?.ts
                    ? t('cardCheckedAgo', { ago: ago(host.ts, tsNow, lang, t) })
                    : t('boardWaitingFirstCheck')}
              </span>
            </span>
          </a>
        )
      })}
    </div>
  )
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

const MetricSpark = memo(function MetricSpark({
  points,
  nowMs,
  state,
}: {
  points: { ts: number; ms: number }[]
  nowMs: number
  state: Monitor['state']
}) {
  const gradId = 'mwall-' + useId().replace(/[^a-zA-Z0-9_-]/g, '_')
  const width = 240
  const height = 54
  const from = nowMs - 24 * 3600 * 1000
  const stroke =
    state === 'down'
      ? 'var(--down)'
      : state === 'unknown'
        ? 'var(--pending)'
        : state === 'paused'
          ? 'var(--muted)'
          : 'var(--up-ink)'

  const geometry = useMemo(() => {
    let peak = 1
    let sum = 0
    for (let i = 0; i < points.length; i++) {
      const ms = points[i].ms
      if (ms > peak) peak = ms
      sum += ms
    }
    const maxMs = peak * 1.18
    const avg = sum / Math.max(1, points.length)
    const spanT = Math.max(1, nowMs - from)
    const toX = (ts: number) => Math.max(0, Math.min(width, ((ts - from) / spanT) * width))
    const toY = (ms: number) => Math.max(3, Math.min(height - 3, height - (ms / maxMs) * (height - 8) - 2))
    if (points.length === 1) {
      return { single: { px: toX(points[0].ts), py: toY(points[0].ms) }, line: '', area: '', avgY: toY(avg) }
    }
    const maxPlotPts = Math.max(200, Math.floor(width * 1.5))
    const sampled = points.length > maxPlotPts ? downsampleSeries(points, maxPlotPts, (p) => p.ms) : points
    const line = sampled.map((p, i) => `${i ? 'L' : 'M'}${toX(p.ts).toFixed(1)} ${toY(p.ms).toFixed(1)}`).join(' ')
    const area = `${line} L${toX(sampled[sampled.length - 1].ts).toFixed(1)} ${height} L${toX(sampled[0].ts).toFixed(1)} ${height} Z`
    return { single: null, line, area, avgY: toY(avg) }
  }, [points, nowMs, from])

  if (geometry.single) {
    return (
      <svg className="lm-mcard-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <line
          x1={0}
          x2={width}
          y1={geometry.single.py}
          y2={geometry.single.py}
          stroke={stroke}
          strokeDasharray="3 3"
          strokeOpacity="0.45"
        />
        <circle cx={geometry.single.px} cy={geometry.single.py} r={3.5} fill={stroke} />
      </svg>
    )
  }

  return (
    <svg className="lm-mcard-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.24" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <line x1={0} x2={width} y1={geometry.avgY} y2={geometry.avgY} stroke="var(--muted)" strokeOpacity="0.35" strokeDasharray="3 3" />
      <path d={geometry.area} fill={`url(#${gradId})`} />
      <path d={geometry.line} fill="none" stroke={stroke} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  )
})

export function ServiceMetricsWall({ groups }: { groups: GroupItem[] }) {
  const { now } = useAppEnv()
  const { lang, t } = useI18n()
  const href = useMonitorHref()
  const rows = useMemo(() => flattenGroups(groups), [groups])
  const metricsByRow = useMemo(
    () =>
      rows.map(({ item }) => {
        const pts = item.latency || []
        if (!pts.length) return { item, pts, avg: null as number | null, p95: null as number | null }
        const sorted = pts.map((p) => p.ms).sort((a, b) => a - b)
        let sum = 0
        for (let i = 0; i < sorted.length; i++) sum += sorted[i]
        return { item, pts, avg: sum / sorted.length, p95: percentile(sorted, 95) }
      }),
    [rows],
  )
  const tsNow = now()

  return (
    <div className="lm-mwall" role="list" aria-label={t('metricsWallAria')}>
      {metricsByRow.map(({ item, pts, avg, p95 }) => {
        const role = roleOf(item)
        return (
          <a key={item.id} href={href(item.id)} className="lm-mcard" data-state={item.state} role="listitem">
            <div className="lm-mcard-head">
              <Dot state={item.state} />
              <RoleIcon role={role} size={18} />
              <strong>{item.name}</strong>
              <UptimePill value={item.uptime} state={item.state} />
            </div>
            <div className="lm-mcard-kpi">
              <span>{item.latencyMs != null ? latencyText(item.latencyMs) : percentText(item.uptime)}</span>
              <small>
                {avg != null && p95 != null
                  ? t('metricsWallAvgP95', { avg: latencyText(avg), p95: latencyText(p95) })
                  : kindLabel(item.kind, t)}
              </small>
            </div>
            {pts.length > 0 ? (
              <MetricSpark points={pts} nowMs={tsNow} state={item.state} />
            ) : (
              <div style={{ padding: '14px 0 8px' }}>
                <Beats slots={rowSlots(item.beats, tsNow, item.beatSlots)} liveState={item.state} />
              </div>
            )}
            <div className="lm-mcard-meta">
              <span>{item.hosts[0]?.hostname || kindLabel(item.kind, t)}</span>
              <span>
                {item.state === 'paused'
                  ? t('reasonMonitorPaused')
                  : item.hosts[0]?.ts
                    ? t('cardCheckedAgo', { ago: ago(item.hosts[0].ts, tsNow, lang, t) })
                    : t('cardWaitingCheck')}
              </span>
            </div>
          </a>
        )
      })}
    </div>
  )
}

export function WallboardOverlay({
  board,
  layout,
  onLayout,
  onExit,
  children,
}: {
  board: BoardView
  layout: BoardLayout
  onLayout: (next: BoardLayout) => void
  onExit: () => void
  children: ReactNode
}) {
  const { boardList } = useAppNav()
  const { t } = useI18n()
  const [clock, setClock] = useState(() => new Date().toLocaleTimeString([], { hour12: false }))
  const [rotateSec, setRotateSec] = useState<number>(() => readWallboardRotate())
  const rotatingRef = useRef(false)
  const wallboardRef = useRef<HTMLDivElement>(null)
  useModalFocusTrap(
    wallboardRef,
    true,
    '.lm-select-pop, dialog[open], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim',
  )

  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) setClock(new Date().toLocaleTimeString([], { hour12: false }))
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  const exitRef = useRef(onExit)
  exitRef.current = onExit

  useEffect(() => {
    const releaseScroll = lockBodyScroll()
    const enter = document.documentElement.requestFullscreen
    let enteredNative = !!document.fullscreenElement
    if (enter && !document.fullscreenElement) {
      void Promise.resolve(enter.call(document.documentElement))
        .then(() => {
          enteredNative = true
        })
        .catch(() => undefined)
    }
    const onFsChange = () => {
      if (enteredNative && !document.fullscreenElement) {
        clearWallboardRotate()
        exitRef.current()
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented) return
      if (event.key === 'Escape') {
        if (
          document.querySelector(
            'dialog[open], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim',
          )
        ) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        clearWallboardRotate()
        exitRef.current()
      }
    }
    document.addEventListener('fullscreenchange', onFsChange)
    window.addEventListener('keydown', onKey)
    return () => {
      releaseScroll()
      document.removeEventListener('fullscreenchange', onFsChange)
      window.removeEventListener('keydown', onKey)
      if (!rotatingRef.current && document.fullscreenElement && document.exitFullscreen) {
        void document.exitFullscreen().catch(() => undefined)
      }
    }
  }, [])

  useEffect(() => {
    if (!rotateSec || boardList.length < 2) {
      clearWallboardRotate()
      return
    }
    const timer = setInterval(() => {
      if (document.hidden) return
      const idx = boardList.findIndex((b) => b.id === board.id)
      const next = boardList[(idx + 1) % boardList.length]
      if (next && next.id !== board.id) {
        rotatingRef.current = true
        try {
          sessionStorage.setItem(WALLBOARD_ROTATE_KEY, String(rotateSec))
        } catch {
          /* Ignore storage failures. */
        }
        window.location.hash = '#/boards/' + encodeURIComponent(next.id)
      }
    }, rotateSec * 1000)
    return () => clearInterval(timer)
  }, [rotateSec, boardList, board.id])

  const stats = board.summary
  const avgUptime = useMemo(() => {
    const vals = board.items
      .filter((i) => i.state !== 'paused')
      .map((i) => i.uptime)
      .filter((v): v is number => typeof v === 'number')
    if (!vals.length) return null
    return vals.reduce((s, v) => s + v, 0) / vals.length
  }, [board.items])

  return createPortal(
    <div
      ref={wallboardRef}
      tabIndex={-1}
      className="lm-wallboard"
      role="dialog"
      aria-modal="true"
      aria-label={t('boardWallboardDialogAria', { name: board.name })}
    >
      <header className="lm-wb-head">
        <div className="lm-wb-title">
          <Dot
            state={
              stats.down > 0
                ? 'down'
                : stats.up > 0
                  ? 'up'
                  : stats.unknown > 0
                    ? 'unknown'
                    : (stats.paused ?? 0) > 0
                      ? 'paused'
                      : 'unknown'
            }
          />
          <h1>{board.name}</h1>
          <span className="lm-wb-clock">{clock}</span>
        </div>

        <div className="lm-wb-kpis">
          <span className="lm-wb-kpi" data-tone="up">
            {t('statUp')} <b>{stats.up}</b>
          </span>
          <span className="lm-wb-kpi" data-tone={stats.down > 0 ? 'down' : undefined}>
            {t('statDown')} <b>{stats.down}</b>
          </span>
          {stats.unknown > 0 && (
            <span className="lm-wb-kpi" data-tone="warn">
              {t('waiting')} <b>{stats.unknown}</b>
            </span>
          )}
          {(stats.paused ?? 0) > 0 && (
            <span className="lm-wb-kpi" data-tone="paused">
              {t('healthPaused')} <b>{stats.paused}</b>
            </span>
          )}
          {avgUptime != null && (
            <span className="lm-wb-kpi">
              24h <b>{percentText(avgUptime)}</b>
            </span>
          )}
        </div>

        <div className="lm-wb-controls">
          <BoardViewSwitcher layout={layout} onChange={onLayout} />
          {boardList.length > 1 && (
            <select
              className="lm-input"
              style={{ width: 'auto', padding: '5px 28px 5px 10px', fontSize: 12.5 }}
              aria-label={t('boardWallboardRotateAria')}
              value={rotateSec}
              onChange={(e) => setRotateSec(Number(e.target.value))}
            >
              <option value={0}>{t('boardWallboardRotateOff')}</option>
              <option value={15}>{t('boardWallboardRotateSec', { sec: 15 })}</option>
              <option value={30}>{t('boardWallboardRotateSec', { sec: 30 })}</option>
              <option value={60}>{t('boardWallboardRotateSec', { sec: 60 })}</option>
            </select>
          )}
          <button type="button" className="lm-btn small" onClick={onExit}>
            <Glyph name="minimize" size={15} />
            {t('boardWallboardExit')}
          </button>
        </div>
      </header>
      <div className="lm-wb-body">{children}</div>
    </div>,
    document.body,
  )
}
