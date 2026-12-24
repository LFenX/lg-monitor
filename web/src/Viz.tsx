/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { display, level, parts } from './format'
import type { Unit } from './format'
import { getLocaleOption, useI18n } from './i18n'
import { downsampleSeries, findNearestIndex } from './status'

const palette = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--muted)']

type Limits = { unit?: Unit; warn?: number | null; critical?: number | null }

export function Stat({ value, unit, warn, critical }: { value: unknown } & Limits) {
  const { lang, t } = useI18n()
  const [figure, suffix] = parts(value, unit, lang, t)
  return (
    <div className="viz-stat dashboard-stat" data-level={level(value, warn, critical)}>
      {figure}
      {suffix && <small>{suffix}</small>}
    </div>
  )
}

export function Gauge({
  value,
  unit,
  warn,
  critical,
  max,
  label,
}: { value: unknown; max?: number | null; label: string } & Limits) {
  const { lang, t } = useI18n()
  const id = 'viz-' + useId().replace(/[^a-zA-Z0-9_-]/g, '_')
  const number = typeof value === 'number' && Number.isFinite(value) ? value : null
  const full = max ?? (unit === 'percent' ? 100 : Math.max(1, (number ?? 0) * 1.25))
  const ratio = number == null ? 0 : Math.max(0, Math.min(1, number / full))
  const [figure, suffix] = parts(value, unit, lang, t)
  // A 180° arc of radius 80 around (100, 100).
  const length = Math.PI * 80
  const mark = (limit?: number | null) => {
    if (limit == null || limit <= 0 || limit >= full) return null
    const angle = Math.PI * (1 - limit / full)
    const x = 100 + Math.cos(angle) * 80,
      y = 100 - Math.sin(angle) * 80
    const outerX = 100 + Math.cos(angle) * 93,
      outerY = 100 - Math.sin(angle) * 93
    return (
      <line
        x1={x}
        y1={y}
        x2={outerX}
        y2={outerY}
        stroke="var(--muted)"
        strokeWidth="2"
        strokeLinecap="round"
      />
    )
  }
  return (
    <div
      className="viz-gauge"
      data-level={level(value, warn, critical)}
      role="img"
      aria-label={label + ' ' + display(value, unit, lang, t)}
    >
      <svg viewBox="0 0 200 112">
        <defs>
          <linearGradient id={id} x1="0" x2="1">
            <stop offset="0" stopColor="var(--tone, var(--c1))" />
            <stop offset="1" stopColor="var(--tone, var(--c2))" />
          </linearGradient>
        </defs>
        <path
          d="M20 100 A80 80 0 0 1 180 100"
          fill="none"
          stroke="var(--track)"
          strokeWidth="14"
          strokeLinecap="round"
        />
        <path
          d="M20 100 A80 80 0 0 1 180 100"
          fill="none"
          stroke={'url(#' + id + ')'}
          strokeWidth="14"
          strokeLinecap="round"
          strokeDasharray={length}
          strokeDashoffset={length * (1 - ratio)}
          style={{ transition: 'stroke-dashoffset .6s' }}
        />
        {mark(warn)}
        {mark(critical)}
      </svg>
      <div className="value">
        {figure}
        {suffix && <small>{suffix}</small>}
      </div>
    </div>
  )
}

const TrendStaticPaths = memo(function TrendStaticPaths({
  id,
  line,
  area,
}: {
  id: string
  line: string
  area: string
}) {
  return (
    <>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--tone, var(--c1))" stopOpacity="0.38" />
          <stop offset="1" stopColor="var(--tone, var(--c1))" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={'url(#' + id + ')'} />
      <path
        d={line}
        fill="none"
        stroke="var(--tone, var(--c1))"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </>
  )
})

export function Trend({
  points,
  unit,
  warn,
  critical,
  label,
}: { points: [number, number | null][]; label: string } & Limits) {
  const { lang, t } = useI18n()
  const id = 'viz-' + useId().replace(/[^a-zA-Z0-9_-]/g, '_')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const rectRef = useRef<DOMRect | null>(null)
  const rafRef = useRef(0)
  const pendingXRef = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    },
    [],
  )

  const geometry = useMemo(() => {
    const known = points.filter((point): point is [number, number] => typeof point[1] === 'number')
    const last = known.length ? known[known.length - 1][1] : null
    let low = Infinity
    let high = -Infinity
    for (let i = 0; i < known.length; i++) {
      const v = known[i][1]
      if (v < low) low = v
      if (v > high) high = v
    }
    if (!known.length) low = high = 0
    if (high === low) {
      high += 1
      low -= 1
    }
    const from = known[0]?.[0] ?? 0
    const to = known[known.length - 1]?.[0] ?? 1
    const maxPlotPts = Math.max(200, Math.floor(300 * 1.5))
    const sampled = known.length > maxPlotPts ? downsampleSeries(known, maxPlotPts, (p) => p[1]) : known
    const toX = (ts: number) => (to === from ? 150 : ((ts - from) / (to - from)) * 300)
    const toY = (value: number) => 52 - ((value - low) / (high - low)) * 46
    const line = sampled
      .map((point, index) => (index ? 'L' : 'M') + toX(point[0]).toFixed(1) + ' ' + toY(point[1]).toFixed(1))
      .join(' ')
    const area = line + ' L300 58 L0 58 Z'
    return { known, last, from, to, line, area }
  }, [points])

  const { known, last, from, to, line, area } = geometry
  const x = (ts: number) => (to === from ? 150 : ((ts - from) / (to - from)) * 300)
  const active = hoverIdx != null && known[hoverIdx] ? known[hoverIdx] : null
  const [figure, suffix] = parts(active ? active[1] : last, unit, lang, t)

  const onMouseEnter = useCallback((e: ReactMouseEvent<SVGSVGElement>) => {
    rectRef.current = e.currentTarget.getBoundingClientRect()
  }, [])

  const onMouseMove = useCallback(
    (e: ReactMouseEvent<SVGSVGElement>) => {
      const target = e.currentTarget
      if (!rectRef.current) rectRef.current = target.getBoundingClientRect()
      pendingXRef.current = e.clientX
      if (rafRef.current) return
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0
        const cx = pendingXRef.current
        pendingXRef.current = null
        if (cx == null || !known.length) return
        const rect = rectRef.current ?? target.getBoundingClientRect()
        rectRef.current = rect
        if (!rect.width) return
        const ts = from + ((cx - rect.left) / rect.width) * (to - from)
        const best = findNearestIndex(known, ts, (p) => p[0])
        if (best >= 0) setHoverIdx((prev) => (prev === best ? prev : best))
      })
    },
    [known, from, to],
  )

  const onMouseLeave = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
    pendingXRef.current = null
    rectRef.current = null
    setHoverIdx(null)
  }, [])

  return (
    <div className="viz-trend" data-level={level(last, warn, critical)}>
      <div className="viz-stat">
        {figure}
        {suffix && <small>{suffix}</small>}
      </div>
      {known.length > 1 && (
        <svg
          viewBox="0 0 300 58"
          preserveAspectRatio="none"
          role="img"
          aria-label={t('vizTrendAria', { label })}
          onMouseEnter={onMouseEnter}
          onMouseMove={onMouseMove}
          onMouseLeave={onMouseLeave}
        >
          <TrendStaticPaths id={id} line={line} area={area} />
          {active && (
            <line
              x1={x(active[0])}
              x2={x(active[0])}
              y1="0"
              y2="58"
              stroke="var(--accent)"
              strokeOpacity="0.55"
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )}
        </svg>
      )}
    </div>
  )
}

export function Donut({
  rows,
  unit,
  label,
}: {
  rows: [string, number | null][]
  unit?: Unit
  label: string
}) {
  const { lang, t } = useI18n()
  const indexed = rows.map((row, index) => ({ row, index }))
  const items = indexed.filter(
    (entry): entry is { row: [string, number]; index: number } =>
      typeof entry.row[1] === 'number' && entry.row[1] > 0,
  )
  const colorByRow = new Map<number, string>()
  items.forEach((entry, sliceIndex) => {
    colorByRow.set(entry.index, palette[Math.min(sliceIndex, palette.length - 1)])
  })
  const total = items.reduce((sum, entry) => sum + entry.row[1], 0)
  const length = 2 * Math.PI * 42
  let offset = 0
  return (
    <div className="viz-donut">
      <svg viewBox="0 0 120 120" role="img" aria-label={label}>
        <circle cx="60" cy="60" r="42" fill="none" stroke="var(--track)" strokeWidth="15" />
        {items.map((entry, sliceIndex) => {
          const share = total ? entry.row[1] / total : 0
          const segment = (
            <circle
              key={entry.row[0] + '-' + entry.index}
              cx="60"
              cy="60"
              r="42"
              fill="none"
              stroke={palette[Math.min(sliceIndex, palette.length - 1)]}
              strokeWidth="15"
              strokeDasharray={Math.max(0, share * length - 1.5) + ' ' + length}
              strokeDashoffset={-offset * length}
              transform="rotate(-90 60 60)"
            />
          )
          offset += share
          return segment
        })}
        <text x="60" y="60" textAnchor="middle" className="center">
          {display(total, unit === 'percent' ? 'count' : unit || 'count', lang, t)}
        </text>
        <text x="60" y="76" textAnchor="middle" className="center-label">
          {t('vizTotal')}
        </text>
      </svg>
      <ul className="viz-legend">
        {rows.slice(0, 8).map((row, index) => (
          <li key={row[0] + '-' + index}>
            <i style={{ background: colorByRow.get(index) || 'var(--track)' }} />
            <span title={row[0]}>{row[0]}</span>
            <b>
              {display(row[1], unit || 'count', lang, t)}
              {total && typeof row[1] === 'number' ? (
                <span className="muted"> · {((row[1] / total) * 100).toFixed(0)}%</span>
              ) : null}
            </b>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function TopList({ rows, unit, warn, critical }: { rows: [string, number | null][] } & Limits) {
  const { lang, t } = useI18n()
  const numbers = rows.map((row) => (typeof row[1] === 'number' ? row[1] : 0))
  const full = unit === 'percent' ? 100 : Math.max(1, ...numbers)
  return (
    <ol className="viz-toplist">
      {rows.slice(0, 10).map((row, index) => (
        <li key={row[0] + index} data-level={level(row[1], warn, critical)}>
          <div>
            <span title={row[0]}>{row[0]}</span>
            <b>{display(row[1], unit, lang, t)}</b>
          </div>
          <div className="bar">
            <i style={{ width: Math.max(0, Math.min(100, (numbers[index] / full) * 100)) + '%' }} />
          </div>
        </li>
      ))}
    </ol>
  )
}

export function Timeline({
  rows,
  period,
}: {
  rows: [number, string, string][]
  period?: { from: number; to: number }
}) {
  const { lang, t } = useI18n()
  const stateNames: Record<string, string> = {
    up: t('healthUp'),
    down: t('healthDown'),
    unknown: t('unknown'),
  }
  const sorted = [...rows].sort((a, b) => a[0] - b[0])
  const from = period?.from ?? sorted[0]?.[0] ?? 0
  const to = Math.max(period?.to ?? 0, sorted[sorted.length - 1]?.[0] ?? 1, from + 1)
  const labels = [...new Set(sorted.map((row) => row[1]))].slice(0, 12)
  const clock = (ts: number) =>
    new Date(ts).toLocaleString(
      getLocaleOption(lang).intlLocale,
      to - from > 86400000
        ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
        : { hour: '2-digit', minute: '2-digit', hour12: false },
    )
  return (
    <div className="viz-timeline">
      {labels.map((name) => {
        const own = sorted.filter((row) => row[1] === name)
        // Consecutive samples in the same state collapse into one segment.
        const segments: { start: number; state: string }[] = [{ start: from, state: 'unknown' }]
        for (const row of own) {
          const state = row[2] in stateNames ? row[2] : 'unknown'
          if (segments[segments.length - 1].state !== state)
            segments.push({ start: Math.max(from, row[0]), state })
        }
        return (
          <div className="row" key={name}>
            <span title={name}>{name}</span>
            <div className="strip" role="img" aria-label={t('vizTimelineAria', { name })}>
              {segments.map((segment, index) => {
                const end = segments[index + 1]?.start ?? to
                const width = ((end - segment.start) / (to - from)) * 100
                return width > 0 ? (
                  <i
                    key={index}
                    className={'seg-' + segment.state}
                    style={{ width: width + '%' }}
                    title={stateNames[segment.state] + ' · ' + clock(segment.start) + ' — ' + clock(end)}
                  />
                ) : null
              })}
            </div>
          </div>
        )
      })}
      <div className="axis">
        <span>{clock(from)}</span>
        <span>{clock(to)}</span>
      </div>
    </div>
  )
}

export function Heatmap({
  points,
  unit,
  label,
}: {
  points: [number, number | null][]
  unit?: Unit
  label: string
}) {
  const { lang, t } = useI18n()
  const sorted = [...points].sort((a, b) => a[0] - b[0]).slice(-96)
  const vals = sorted.map((p) => p[1]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const min = vals.length ? Math.min(...vals) : 0
  const max = vals.length ? Math.max(...vals) : 1
  const span = Math.max(0.0001, max - min)
  return (
    <div className="viz-heatmap" role="img" aria-label={t('vizHeatmapAria', { label })}>
      <div className="viz-heatmap-grid">
        {sorted.map(([ts, val], idx) => {
          const valid = typeof val === 'number' && Number.isFinite(val)
          const ratio = valid ? Math.max(0.12, Math.min(1, (val - min) / span)) : 0
          const timeText = Number.isFinite(new Date(ts).getTime())
            ? new Date(ts).toLocaleString(getLocaleOption(lang).intlLocale, {
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })
            : String(ts)
          return (
            <i
              key={`${ts}-${idx}`}
              style={valid ? { background: 'var(--c1)', opacity: Number(ratio.toFixed(2)) } : undefined}
              title={`${timeText} · ${valid ? display(val, unit, lang, t) : t('noDataShort')}`}
            />
          )
        })}
      </div>
      <div className="viz-heatmap-legend">
        <span>{t('vizLow', { value: display(min, unit, lang, t) })}</span>
        <span>{t('vizHigh', { value: display(max, unit, lang, t) })}</span>
      </div>
    </div>
  )
}

export function SLAWidget({ value, target = 99.9 }: { value: unknown; target?: number }) {
  const { t } = useI18n()
  const num = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null
  const budget = 100 - target
  const used = num == null ? 0 : Math.max(0, 100 - num)
  const remainPct = num == null ? 100 : Math.max(0, Math.min(100, ((budget - used) / Math.max(0.0001, budget)) * 100))
  const tone = num == null ? 'none' : num >= target ? (remainPct < 30 ? 'warn' : 'up') : 'down'
  return (
    <div className="viz-sla" data-tone={tone}>
      <div className="viz-sla-top">
        <b>{num == null ? '—' : num.toFixed(2) + '%'}</b>
        <span className="lm-sla-pill" data-tone={tone}>
          {num == null ? t('slaPending') : tone === 'down' ? t('slaOverBudget') : t('vizSlaRemain', { pct: remainPct.toFixed(0) })}
        </span>
      </div>
      <div className="lm-sla-bar" data-tone={tone}>
        <i style={{ width: remainPct + '%' }} />
      </div>
      <small className="muted">
        {t('vizSlaMeta', { target, used: num == null ? '—' : used.toFixed(3) + '%' })}
      </small>
    </div>
  )
}

export function UptimeBar({ rows }: { rows: [number, string, string][] }) {
  const { lang, t } = useI18n()
  const stateNames: Record<string, string> = {
    up: t('healthUp'),
    down: t('healthDown'),
    unknown: t('unknown'),
  }
  const byLabel = new Map<string, [number, string][]>()
  for (const [ts, label, state] of [...rows].sort((a, b) => a[0] - b[0])) {
    const arr = byLabel.get(label) || []
    arr.push([ts, state])
    byLabel.set(label, arr)
  }
  return (
    <div className="viz-ubar">
      {[...byLabel.entries()].slice(0, 12).map(([name, pts]) => {
        const up = pts.filter((p) => p[1] === 'up').length
        const pct = pts.length ? ((up / pts.length) * 100).toFixed(1) + '%' : '—'
        return (
          <div key={name} className="viz-ubar-row">
            <div className="viz-ubar-head">
              <span title={name}>{name}</span>
              <b>{pct}</b>
            </div>
            <div className="viz-ubar-pills">
              {pts.slice(-48).map(([ts, st], idx) => (
                <i
                  key={`${ts}-${idx}`}
                  data-state={st}
                  title={`${new Date(ts).toLocaleString(getLocaleOption(lang).intlLocale)} · ${stateNames[st] || st}`}
                />
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
