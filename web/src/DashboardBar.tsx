/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { tokens } from './Chart'
import { display } from './format'
import type { Unit } from './format'
import { useAppEnv } from './state'
import { useInViewport } from './status'
import { APPEARANCE_EVENT, APPEARANCE_PREVIEW_EVENT } from './uidiy-theme'

function niceBarAxis(maxVal: number) {
  const hi = Number.isFinite(maxVal) && maxVal > 0 ? maxVal : 1
  const rough = hi / 4
  const pow = Math.pow(10, Math.floor(Math.log10(rough)))
  const norm = rough / pow
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * pow
  const yMax = Math.ceil(hi / step) * step
  const ticks: number[] = []
  for (let v = 0; v <= yMax + step * 0.001 && ticks.length < 7; v += step) {
    ticks.push(Math.abs(v) < 1e-9 ? 0 : v)
  }
  return { yMax: Math.max(yMax, step), ticks }
}

export function DashboardBar({
  title,
  labels,
  values,
  unit,
}: {
  title: string
  labels: string[]
  values: (number | null)[]
  unit?: Unit
}) {
  const { theme } = useAppEnv()
  const root = useRef<HTMLDivElement>(null)
  const inViewport = useInViewport(root)
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const [size, setSize] = useState({ width: 560, height: 220 })
  const [styleTick, setStyleTick] = useState(0)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  useEffect(() => {
    const bump = () => setStyleTick((v) => v + 1)
    window.addEventListener(APPEARANCE_EVENT, bump)
    window.addEventListener(APPEARANCE_PREVIEW_EVENT, bump)
    return () => {
      window.removeEventListener(APPEARANCE_EVENT, bump)
      window.removeEventListener(APPEARANCE_PREVIEW_EVENT, bump)
    }
  }, [])

  useEffect(() => {
    const el = root.current
    if (!el) return
    const sync = () => {
      const w = Math.max(240, Math.round(el.clientWidth || 560))
      const h = Math.max(150, Math.round(el.clientHeight || 220))
      setSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        sync()
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(el)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [])

  const colors = useMemo(() => {
    void theme
    void styleTick
    return tokens(root.current ?? (typeof document !== 'undefined' ? document.documentElement : null))
  }, [theme, styleTick])

  const format = useMemo(() => (value: unknown) => display(value, unit), [unit])

  const { yMax, ticks } = useMemo(() => {
    let maxVal = 0
    for (const v of values) {
      if (typeof v === 'number' && Number.isFinite(v) && v > maxVal) maxVal = v
    }
    return niceBarAxis(maxVal)
  }, [values])

  const maxTickChars = Math.max(3, ...ticks.map((v) => format(v).length))
  const pad = {
    top: 16,
    right: 14,
    bottom: 26,
    left: Math.min(80, Math.max(38, maxTickChars * 7 + 12)),
  }
  const plotW = Math.max(40, size.width - pad.left - pad.right)
  const plotH = Math.max(40, size.height - pad.top - pad.bottom)
  const baseLineY = pad.top + plotH
  const count = Math.max(1, labels.length)
  const slotW = plotW / count
  const barW = Math.min(44, Math.max(6, slotW * 0.58))
  const labelStride = Math.max(1, Math.ceil((count * 64) / plotW))
  const maxChars = Math.max(4, Math.floor((slotW * labelStride) / 7))

  const bars = useMemo(() => {
    if (!inViewport) return []
    const toYVal = (v: number) => pad.top + (1 - Math.max(0, v) / yMax) * plotH
    return labels.map((label, idx) => {
      const raw = values[idx]
      const val = typeof raw === 'number' && Number.isFinite(raw) ? raw : null
      const cx = pad.left + (idx + 0.5) * slotW
      const bx = cx - barW / 2
      const by = val != null ? toYVal(val) : baseLineY
      const bh = val != null ? Math.max(0, baseLineY - by) : 0
      const r = Math.min(6, barW / 2, bh)
      const shortLabel = label.length > maxChars ? label.slice(0, maxChars - 1) + '…' : label
      const barPath =
        bh > 0
          ? `M${bx.toFixed(1)} ${baseLineY.toFixed(1)} V${(by + r).toFixed(1)} Q${bx.toFixed(1)} ${by.toFixed(1)} ${(bx + r).toFixed(1)} ${by.toFixed(1)} H${(bx + barW - r).toFixed(1)} Q${(bx + barW).toFixed(1)} ${by.toFixed(1)} ${(bx + barW).toFixed(1)} ${(by + r).toFixed(1)} V${baseLineY.toFixed(1)} Z`
          : ''
      return { idx, cx, shortLabel, barPath, showLabel: idx % labelStride === 0 }
    })
  }, [inViewport, labels, values, pad.left, pad.top, plotH, yMax, baseLineY, slotW, barW, maxChars, labelStride])

  const toY = (v: number) => pad.top + (1 - Math.max(0, v) / yMax) * plotH
  const hovered = hoverIdx != null && hoverIdx >= 0 && hoverIdx < labels.length ? hoverIdx : null
  const hoveredCenter = hovered != null ? pad.left + (hovered + 0.5) * slotW : 0
  const tipOnLeft = hovered != null && hoveredCenter > pad.left + plotW * 0.58

  return (
    <div
      ref={root}
      className="chart"
      role="img"
      aria-label={title}
      style={{ position: 'relative', userSelect: 'none' }}
    >
      <svg
        width={size.width}
        height={size.height}
        viewBox={`0 0 ${size.width} ${size.height}`}
        style={{ display: 'block', width: '100%', height: '100%' }}
        onPointerLeave={() => setHoverIdx(null)}
      >
        {inViewport && (
          <>
            <defs>
              <linearGradient id={`bar-${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colors.series[0]} />
                <stop offset="100%" stopColor={colors.series[1]} />
              </linearGradient>
            </defs>

            {ticks.map((v) => {
              const y = toY(v)
              return (
                <g key={v}>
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
                    {format(v)}
                  </text>
                </g>
              )
            })}

            <line x1={pad.left} x2={pad.left + plotW} y1={baseLineY} y2={baseLineY} stroke={colors.border} />

            {bars.map(({ idx, cx, shortLabel, barPath, showLabel }) => {
              const active = hovered === idx
              return (
                <g
                  key={idx}
                  onPointerEnter={() => setHoverIdx(idx)}
                  style={{ cursor: 'default' }}
                >
                  <rect
                    x={pad.left + idx * slotW}
                    y={pad.top}
                    width={slotW}
                    height={plotH}
                    fill={active ? colors.border : 'transparent'}
                    fillOpacity={active ? 0.22 : 0}
                  />
                  {barPath && (
                    <path
                      d={barPath}
                      fill={`url(#bar-${uid})`}
                      opacity={hovered == null || active ? 1 : 0.62}
                    />
                  )}
                  {showLabel && (
                    <text
                      x={cx}
                      y={baseLineY + 16}
                      textAnchor="middle"
                      fill={colors.muted}
                      fontSize={11}
                      fontFamily="inherit"
                    >
                      {shortLabel}
                    </text>
                  )}
                </g>
              )
            })}
          </>
        )}
      </svg>

      {hovered != null && (
        <div
          style={{
            position: 'absolute',
            top: pad.top + 4,
            left: tipOnLeft ? undefined : Math.min(size.width - 150, hoveredCenter + 12),
            right: tipOnLeft ? Math.max(8, size.width - hoveredCenter + 12) : undefined,
            pointerEvents: 'none',
            background: colors.surface,
            border: `1px solid ${colors.border}`,
            borderRadius: 8,
            padding: '6px 10px',
            fontSize: 12,
            lineHeight: 1.45,
            color: colors.text,
            boxShadow: '0 6px 20px rgba(0,0,0,0.16)',
            zIndex: 5,
          }}
        >
          <div style={{ color: colors.muted, fontSize: 11 }}>{labels[hovered]}</div>
          <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{format(values[hovered])}</strong>
        </div>
      )}
    </div>
  )
}
