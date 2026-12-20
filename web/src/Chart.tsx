/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useI18n } from './i18n'
import { useApp } from './state'
import { APPEARANCE_EVENT, APPEARANCE_PREVIEW_EVENT } from './uidiy-theme'
import { Empty } from './ui'
import { bytes } from './model'

export type Tokens = { series: string[]; text: string; muted: string; border: string; surface: string }

/* Reads the surrounding page CSS theme tokens once per theme change for crisp SVG styling. */
export function tokens(element: Element | null): Tokens {
  const style = element ? getComputedStyle(element) : null
  const read = (name: string, fallback: string) => style?.getPropertyValue(name).trim() || fallback
  return {
    series: [
      read('--c1', read('--primary', '#8c9bff')),
      read('--c2', read('--accent', '#4fe0c8')),
      read('--c3', '#ffb86b'),
      read('--c4', '#ff7eb6'),
      read('--c5', '#7fd4ff'),
    ],
    text: read('--text', '#e9edf7'),
    muted: read('--muted', '#8a96b2'),
    border: read('--border', '#1f2740'),
    surface: read('--surface', '#111625'),
  }
}

export type ChartSeries = { name: string; data: [number, number | null][] }

function pad2(n: number): string {
  return n < 10 ? '0' + n : String(n)
}

function formatTimeTick(ts: number, spanMs: number): string {
  const d = new Date(ts)
  if (spanMs >= 36 * 3600_000) {
    return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }
  if (spanMs <= 10 * 60_000) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  }
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function formatTooltipTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

function niceStep(range: number, targetTicks: number): number {
  if (range <= 0 || !Number.isFinite(range)) return 1
  const rough = range / Math.max(1, targetTicks)
  const pow = Math.pow(10, Math.floor(Math.log10(rough)))
  const norm = rough / pow
  const nice = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10
  return nice * pow
}

function computeYAxis(minVal: number, maxVal: number, state: boolean, unit: string) {
  if (state) return { yMin: 0, yMax: 2, ticks: [0, 1, 2] }
  if (unit === '%') return { yMin: 0, yMax: 100, ticks: [0, 25, 50, 75, 100] }
  let lo = Math.min(0, minVal)
  let hi = maxVal
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { yMin: 0, yMax: 1, ticks: [0, 1] }
  if (lo === hi) {
    hi = lo === 0 ? 1 : lo * 1.2
    if (lo > 0) lo = 0
  }
  const step = niceStep(hi - lo, 4)
  const yMin = Math.floor(lo / step) * step
  const yMax = Math.ceil(hi / step) * step
  const ticks: number[] = []
  for (let v = yMin; v <= yMax + step * 0.001 && ticks.length < 8; v += step) {
    ticks.push(Math.abs(v) < 1e-9 ? 0 : v)
  }
  return { yMin, yMax: Math.max(yMax, yMin + step), ticks }
}

type Pt = { x: number; y: number }

/* Builds a monotone-safe smooth path or step-end path without overshooting local extrema. */
function buildSegmentPath(pts: Pt[], step: boolean): string {
  if (!pts.length) return ''
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  if (step) {
    let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
    for (let i = 1; i < pts.length; i++) {
      d += ` H${pts[i].x.toFixed(1)} V${pts[i].y.toFixed(1)}`
    }
    return d
  }
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[Math.min(pts.length - 1, i + 2)]
    const lo = Math.min(p1.y, p2.y)
    const hi = Math.max(p1.y, p2.y)
    const clampY = (v: number) => Math.max(lo, Math.min(hi, v))
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6)
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6)
    d += ` C${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }
  return d
}

function findNearestPoint(data: [number, number | null][], targetTs: number): [number, number] | null {
  let lo = 0
  let hi = data.length - 1
  if (hi < 0) return null
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (data[mid][0] < targetTs) lo = mid + 1
    else hi = mid
  }
  let bestIdx = lo
  if (lo > 0 && Math.abs(data[lo - 1][0] - targetTs) < Math.abs(data[lo][0] - targetTs)) {
    bestIdx = lo - 1
  }
  const val = data[bestIdx][1]
  return typeof val === 'number' && Number.isFinite(val) ? [data[bestIdx][0], val] : null
}

export function Chart({
  title,
  series,
  unit = '',
  state = false,
  period,
  area = false,
}: {
  title: string
  series: ChartSeries[]
  unit?: string
  state?: boolean
  period?: { from: number; to: number }
  area?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const wheelHandlerRef = useRef<((event: WheelEvent) => void) | null>(null)
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const { theme } = useApp()
  const { lang, t } = useI18n()
  const [size, setSize] = useState({ width: 640, height: 240 })
  const [styleTick, setStyleTick] = useState(0)
  useEffect(() => {
    const bump = () => setStyleTick((v) => v + 1)
    window.addEventListener(APPEARANCE_EVENT, bump)
    window.addEventListener(APPEARANCE_PREVIEW_EVENT, bump)
    return () => {
      window.removeEventListener(APPEARANCE_EVENT, bump)
      window.removeEventListener(APPEARANCE_PREVIEW_EVENT, bump)
    }
  }, [])
  const [hidden, setHidden] = useState<Set<number>>(() => new Set())
  const [zoom, setZoom] = useState<[number, number] | null>(null)
  const [hoverTs, setHoverTs] = useState<number | null>(null)
  const [drag, setDrag] = useState<{ startX: number; curX: number } | null>(null)
  const hasData = series.some((item) => item.data.length > 0)
  const seriesKey = series.map((item) => item.name).join('\0')

  useEffect(() => {
    setZoom(null)
  }, [period?.from, period?.to, series.length])

  useEffect(() => {
    setHidden((prev) => (prev.size === 0 ? prev : new Set()))
  }, [seriesKey])

  useEffect(() => {
    const el = ref.current
    if (!el || !hasData) return
    const sync = () => {
      const w = Math.max(240, Math.round(el.clientWidth || 640))
      const h = Math.max(160, Math.round(el.clientHeight || 240))
      setSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasData])

  useEffect(() => {
    const svg = svgRef.current
    if (!svg || !hasData) return
    const listener = (event: WheelEvent) => wheelHandlerRef.current?.(event)
    svg.addEventListener('wheel', listener, { passive: false })
    return () => svg.removeEventListener('wheel', listener)
  }, [hasData])

  const colors = useMemo(() => {
    void theme
    void styleTick
    return tokens(ref.current ?? (typeof document !== 'undefined' ? document.documentElement : null))
  }, [theme, styleTick, size.width])

  const format = useMemo(() => {
    return (value: unknown) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (state) return [t('healthDown'), t('unknown'), t('healthUp')][Math.round(value)] ?? t('unknown')
      return unit.startsWith('bytes')
        ? bytes(value, lang, t) + (unit.endsWith('/s') ? '/s' : '')
        : (Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1)) + unit
    }
  }, [state, unit, lang, t])

  const domain = useMemo(() => {
    let minT = period?.from ?? Infinity
    let maxT = period?.to ?? -Infinity
    let minV = Infinity
    let maxV = -Infinity
    series.forEach((s, idx) => {
      if (series.length > 1 && hidden.has(idx)) return
      for (const [ts, val] of s.data) {
        if (period?.from == null && ts < minT) minT = ts
        if (period?.to == null && ts > maxT) maxT = ts
        if (val != null && Number.isFinite(val)) {
          if (val < minV) minV = val
          if (val > maxV) maxV = val
        }
      }
    })
    if (!Number.isFinite(minT) || !Number.isFinite(maxT)) {
      minT = 0
      maxT = 1
    }
    if (minT === maxT) maxT = minT + 1000
    const viewMinT = zoom ? Math.max(minT, zoom[0]) : minT
    const viewMaxT = zoom ? Math.min(maxT, zoom[1]) : maxT
    const yAxis = computeYAxis(minV === Infinity ? 0 : minV, maxV === -Infinity ? 1 : maxV, state, unit)
    return { fullMinT: minT, fullMaxT: maxT, minT: viewMinT, maxT: Math.max(viewMaxT, viewMinT + 1), ...yAxis }
  }, [series, hidden, period?.from, period?.to, zoom, state, unit])

  if (!hasData) {
    return <Empty title={t('chartEmptyTitle')}>{t('chartEmptyBody')}</Empty>
  }

  const showLegend = series.length > 1
  const legendH = showLegend ? 28 : 0
  const maxLabelChars = Math.max(3, ...domain.ticks.map((v) => format(v).length))
  const pad = {
    top: 14,
    right: 16,
    bottom: 24 + legendH,
    left: Math.min(82, Math.max(40, maxLabelChars * 7.2 + 12)),
  }
  const plotW = Math.max(40, size.width - pad.left - pad.right)
  const plotH = Math.max(40, size.height - pad.top - pad.bottom)
  const baseLineY = pad.top + plotH
  const spanT = Math.max(1, domain.maxT - domain.minT)
  const spanY = Math.max(1e-9, domain.yMax - domain.yMin)

  const toX = (ts: number) => pad.left + ((ts - domain.minT) / spanT) * plotW
  const toY = (val: number) => pad.top + (1 - (val - domain.yMin) / spanY) * plotH
  const fromX = (px: number) => domain.minT + ((px - pad.left) / plotW) * spanT

  const xTickCount = Math.max(2, Math.min(7, Math.floor(plotW / 92)))
  const xTicks = Array.from({ length: xTickCount }, (_, i) => domain.minT + (spanT * i) / (xTickCount - 1))

  const renderedSeries = series.map((item, sIdx) => {
    if (showLegend && hidden.has(sIdx)) return { item, sIdx, color: colors.series[sIdx % colors.series.length], segments: [] as { line: string; area: string; pts: Pt[] }[] }
    const color = colors.series[sIdx % colors.series.length]
    const segments: { line: string; area: string; pts: Pt[] }[] = []
    let current: Pt[] = []
    const flush = () => {
      if (!current.length) return
      const line = buildSegmentPath(current, state)
      const first = current[0]
      const last = current[current.length - 1]
      const areaPath =
        current.length >= 2
          ? `${line} L${last.x.toFixed(1)} ${baseLineY.toFixed(1)} L${first.x.toFixed(1)} ${baseLineY.toFixed(1)} Z`
          : ''
      segments.push({ line, area: areaPath, pts: current })
      current = []
    }
    for (const [ts, val] of item.data) {
      if (val == null || !Number.isFinite(val)) {
        flush()
        continue
      }
      if (ts < domain.minT - spanT * 0.1 || ts > domain.maxT + spanT * 0.1) continue
      current.push({ x: toX(ts), y: toY(val) })
    }
    flush()
    return { item, sIdx, color, segments }
  })

  const hoverRows =
    hoverTs == null
      ? []
      : series
          .map((item, sIdx) => {
            if (showLegend && hidden.has(sIdx)) return null
            const hit = findNearestPoint(item.data, hoverTs)
            if (!hit) return null
            return {
              name: item.name,
              color: colors.series[sIdx % colors.series.length],
              ts: hit[0],
              val: hit[1],
              x: toX(hit[0]),
              y: toY(hit[1]),
            }
          })
          .filter((r): r is NonNullable<typeof r> => r !== null)

  const cursorTs = hoverRows.length ? hoverRows[0].ts : hoverTs
  const cursorX = cursorTs != null ? Math.max(pad.left, Math.min(pad.left + plotW, toX(cursorTs))) : null
  const tipOnLeft = cursorX != null && cursorX > pad.left + plotW * 0.58

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const px = Math.max(pad.left, Math.min(pad.left + plotW, event.clientX - rect.left))
    setHoverTs(fromX(px))
    if (drag) setDrag({ startX: drag.startX, curX: px })
  }

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    const px = Math.max(pad.left, Math.min(pad.left + plotW, event.clientX - rect.left))
    setDrag({ startX: px, curX: px })
  }

  const finishDrag = () => {
    if (!drag) return
    const dx = Math.abs(drag.curX - drag.startX)
    if (dx >= 14) {
      const a = fromX(Math.min(drag.startX, drag.curX))
      const b = fromX(Math.max(drag.startX, drag.curX))
      if (b - a > 1000) setZoom([a, b])
    }
    setDrag(null)
  }

  wheelHandlerRef.current = (event: WheelEvent) => {
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    const svg = svgRef.current
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    const px = Math.max(pad.left, Math.min(pad.left + plotW, event.clientX - rect.left))
    const ratio = (px - pad.left) / plotW
    const factor = event.deltaY > 0 ? 1.25 : 0.8
    const nextSpan = Math.max(5000, Math.min(domain.fullMaxT - domain.fullMinT, spanT * factor))
    if (nextSpan >= domain.fullMaxT - domain.fullMinT - 1) {
      setZoom(null)
      return
    }
    const anchor = domain.minT + ratio * spanT
    let nextMin = anchor - ratio * nextSpan
    let nextMax = nextMin + nextSpan
    if (nextMin < domain.fullMinT) {
      nextMin = domain.fullMinT
      nextMax = nextMin + nextSpan
    }
    if (nextMax > domain.fullMaxT) {
      nextMax = domain.fullMaxT
      nextMin = nextMax - nextSpan
    }
    setZoom([nextMin, nextMax])
  }

  return (
    <div
      ref={ref}
      className="chart"
      style={{ position: 'relative', userSelect: 'none' }}
    >
      <svg
        ref={svgRef}
        role="img"
        aria-label={title}
        width={size.width}
        height={size.height}
        viewBox={`0 0 ${size.width} ${size.height}`}
        style={{ display: 'block', width: '100%', height: '100%', overflow: 'visible', touchAction: 'pan-y' }}
        onPointerMove={onPointerMove}
        onPointerDown={onPointerDown}
        onPointerUp={finishDrag}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => {
          setHoverTs(null)
          setDrag(null)
        }}
        onDoubleClick={() => setZoom(null)}
      >
        <defs>
          <clipPath id={`clip-${uid}`}>
            <rect x={pad.left} y={pad.top - 4} width={plotW} height={plotH + 8} />
          </clipPath>
          {series.map((_, idx) => {
            const color = colors.series[idx % colors.series.length]
            return (
              <linearGradient key={idx} id={`grad-${uid}-${idx}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={state ? 0.16 : area ? 0.34 : 0.08} />
                <stop offset="100%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            )
          })}
        </defs>

        {/* Horizontal gridlines & Y-axis labels */}
        {domain.ticks.map((val) => {
          const y = toY(val)
          return (
            <g key={val}>
              <line
                x1={pad.left}
                x2={pad.left + plotW}
                y1={y}
                y2={y}
                stroke={colors.border}
                strokeDasharray="3 3"
              />
              <text
                x={pad.left - 8}
                y={y + 4}
                textAnchor="end"
                fill={colors.muted}
                fontSize={11}
                fontFamily="inherit"
              >
                {format(val)}
              </text>
            </g>
          )
        })}

        {/* X-axis baseline & time ticks */}
        <line x1={pad.left} x2={pad.left + plotW} y1={baseLineY} y2={baseLineY} stroke={colors.border} />
        {xTicks.map((ts, i) => (
          <text
            key={i}
            x={toX(ts)}
            y={baseLineY + 16}
            textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
            fill={colors.muted}
            fontSize={11}
            fontFamily="inherit"
          >
            {formatTimeTick(ts, spanT)}
          </text>
        ))}

        {/* Clipped series curves & areas */}
        <g clipPath={`url(#clip-${uid})`}>
          {renderedSeries.map(({ item, sIdx, color, segments }) => (
            <g key={`${sIdx}:${item.name}`}>
              {segments.map((seg, i) => (
                <g key={i}>
                  {seg.area && <path d={seg.area} fill={`url(#grad-${uid}-${sIdx})`} />}
                  {seg.pts.length >= 2 && (
                    <path
                      d={seg.line}
                      fill="none"
                      stroke={color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  )}
                  {(seg.pts.length < 3 || item.data.length < 3) &&
                    seg.pts.map((pt, j) => <circle key={j} cx={pt.x} cy={pt.y} r={3.5} fill={color} />)}
                </g>
              ))}
            </g>
          ))}

          {/* Brush zoom selection */}
          {drag && Math.abs(drag.curX - drag.startX) > 3 && (
            <rect
              x={Math.min(drag.startX, drag.curX)}
              y={pad.top}
              width={Math.abs(drag.curX - drag.startX)}
              height={plotH}
              fill={colors.series[0]}
              fillOpacity={0.14}
              stroke={colors.series[0]}
              strokeOpacity={0.45}
            />
          )}

          {/* Hover crosshair & active dots */}
          {cursorX != null && hoverRows.length > 0 && (
            <g pointerEvents="none">
              <line
                x1={cursorX}
                x2={cursorX}
                y1={pad.top}
                y2={baseLineY}
                stroke={colors.muted}
                strokeOpacity={0.55}
                strokeDasharray="3 3"
              />
              {hoverRows.map((row, idx) => (
                <circle
                  key={idx}
                  cx={row.x}
                  cy={row.y}
                  r={4}
                  fill={row.color}
                  stroke={colors.surface}
                  strokeWidth={2}
                />
              ))}
            </g>
          )}
        </g>
      </svg>

      {/* Interactive multi-series legend */}
      {showLegend && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 2,
            display: 'flex',
            justifyContent: 'center',
            gap: 12,
            flexWrap: 'wrap',
            fontSize: 11.5,
            lineHeight: 1.2,
          }}
        >
          {series.map((item, idx) => {
            const off = hidden.has(idx)
            const color = colors.series[idx % colors.series.length]
            return (
              <button
                key={`${idx}:${item.name}`}
                type="button"
                aria-pressed={!off}
                onClick={() =>
                  setHidden((prev) => {
                    const next = new Set(prev)
                    if (next.has(idx)) next.delete(idx)
                    else next.add(idx)
                    return next
                  })
                }
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '2px 4px',
                  border: 0,
                  background: 'transparent',
                  color: colors.muted,
                  opacity: off ? 0.4 : 1,
                  cursor: 'pointer',
                  fontSize: 'inherit',
                }}
              >
                <span
                  style={{
                    width: 12,
                    height: 4,
                    borderRadius: 2,
                    background: color,
                    display: 'inline-block',
                  }}
                />
                <span>{item.name}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Confined floating hover tooltip */}
      {cursorX != null && cursorTs != null && hoverRows.length > 0 && (
        <div
          style={{
            position: 'absolute',
            top: pad.top + 4,
            left: tipOnLeft ? undefined : Math.min(size.width - 170, cursorX + 12),
            right: tipOnLeft ? Math.max(8, size.width - cursorX + 12) : undefined,
            pointerEvents: 'none',
            background: colors.surface,
            border: `1px solid ${colors.border}`,
            borderRadius: 8,
            padding: '6px 10px',
            fontSize: 12,
            lineHeight: 1.45,
            color: colors.text,
            boxShadow: '0 6px 20px rgba(0,0,0,0.16)',
            maxWidth: Math.min(260, size.width - 24),
            zIndex: 5,
          }}
        >
          <div style={{ color: colors.muted, fontSize: 11, marginBottom: 3 }}>
            {formatTooltipTime(cursorTs)}
          </div>
          {hoverRows.map((row, i) => (
            <div
              key={i}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: row.color,
                    flex: '0 0 auto',
                  }}
                />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {row.name}
                </span>
              </span>
              <strong style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {format(row.val)}
              </strong>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
