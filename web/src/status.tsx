/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Glyph } from './glyphs'
import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { Beat, Health, Monitor, StatusSegment, StatusSlot } from './types'
import { getVisualViewportRect } from './viewport'

export const healthText: Record<string, string> = { up: '正常', down: '异常', unknown: '等待', '': '无数据' }

// Older shared boards and browser snapshots can carry a child's issue on its parent.
export function ownIssue(item: Monitor) {
  return !item.overall || item.overall === item.state ? item.issue : undefined
}

export function percentText(value: number | null | undefined) {
  if (value == null) return '—'
  if (value >= 99.995) return '100%'
  return value.toFixed(value >= 99 ? 2 : 1) + '%'
}

export function latencyText(value: number | null | undefined) {
  if (value == null) return '—'
  if (value < 1) return '<1 ms'
  return value >= 1000 ? (value / 1000).toFixed(2) + ' s' : Math.round(value) + ' ms'
}

function pad2(n: number) {
  return n < 10 ? '0' + n : String(n)
}

export function clock(ts: number) {
  const d = new Date(ts)
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes())
}

function clockSeconds(ts: number) {
  const d = new Date(ts)
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
}

export function dayText(ts: number) {
  const date = new Date(ts)
  return date.getMonth() + 1 + '月' + date.getDate() + '日'
}

export function moment(ts: number, now: number) {
  const date = new Date(ts)
  const today = new Date(now)
  const sameDay = date.toDateString() === today.toDateString()
  return sameDay ? clock(ts) : dayText(ts) + ' ' + clock(ts)
}

/* Abnormal first, then waiting, then healthy; ties keep the order the board was arranged in. */
export function severity(state?: string) {
  return state === 'down' ? 0 : state === 'unknown' ? 1 : 2
}

export function Dot({ state, label }: { state: Health | Beat | 'empty' | undefined; label?: string }) {
  return (
    <span
      className="lm-dot"
      data-state={state || 'none'}
      role={label ? 'img' : undefined}
      aria-label={label}
    />
  )
}

export function StateBadge({ state, children }: { state: Health | undefined; children?: string }) {
  return (
    <span className="lm-badge" data-state={state || 'unknown'}>
      {children || healthText[state || 'unknown']}
    </span>
  )
}

/* Like the classic uptime list: the pill's colour is the service's state now, its text the last 24 hours. */
export function UptimePill({ value, state }: { value: number | null | undefined; state?: Health }) {
  const tone = state || (value == null ? 'none' : value >= 99.9 ? 'up' : value >= 95 ? 'unknown' : 'down')
  return (
    <span
      className="lm-pill"
      data-state={tone}
      title={'现在' + healthText[state || ''] + '，最近 24 小时可用率 ' + percentText(value)}
    >
      {value == null ? healthText[state || ''] : percentText(value)}
    </span>
  )
}

export type BeatSlot = {
  state: Beat
  from: number
  span: number
  uptime?: number | null
  segments?: StatusSegment[]
}

function segmentUptime(segment: StatusSegment) {
  if (!segment.summary || (segment.state !== 'up' && segment.state !== 'down')) return null
  if (segment.uptime == null || !Number.isFinite(segment.uptime)) return null
  return Math.max(0, Math.min(100, segment.uptime))
}

function segmentTitle(segment: StatusSegment, uptime: number | null) {
  if (segment.summary) {
    if (uptime == null && segment.state === 'down') {
      return `${dayText(segment.from)} ${clock(segment.from)}–${clock(segment.to)} 该时段曾有异常（旧设备仅上传半小时摘要，未保留精确时点）`
    }
    const share = uptime == null ? healthText[segment.state] : '正常 ' + percentText(uptime)
    return `${dayText(segment.from)} ${clock(segment.from)}–${clock(segment.to)} 汇总 ${share} · 未保留精确时点`
  }
  const duration = segment.to - segment.from
  return (
    dayText(segment.from) +
    ' ' +
    clockSeconds(segment.from) +
    '–' +
    clockSeconds(segment.to) +
    ' ' +
    healthText[segment.state] +
    (duration ? ' · ' + (duration / 1000).toFixed(3).replace(/\.?0+$/, '') + ' 秒' : ' · 观测时点')
  )
}

/* Kuma-style heartbeat bar: rounded pills, newest on the right. Only as many as fit are drawn,
   so a narrow column shows the most recent hours instead of squeezing every pill. */
export const Beats = memo(function Beats({
  slots,
  size = 'row',
  label,
  liveState,
}: {
  slots: BeatSlot[]
  size?: 'row' | 'large' | 'day'
  label?: string
  liveState?: Health
}) {
  const [hover, setHover] = useState<{ idx: number; left: number; top: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const hasHover = hover !== null
  useEffect(() => {
    if (!hasHover) return
    const dismiss = () => setHover(null)
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setHover(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('scroll', dismiss, { passive: true, capture: true })
    window.addEventListener('resize', dismiss, { passive: true })
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [hasHover])
  const entries = useMemo(
    () =>
      slots.map((slot, slotIndex) => {
        const end = slot.from + slot.span
        const range = size === 'day' ? dayText(slot.from) : clock(slot.from) + '–' + clock(end)
        // Worst state records an incident; known availability says how much of the bucket was healthy.
        const uptime =
          (slot.state === 'up' || slot.state === 'down') &&
          slot.uptime != null &&
          Number.isFinite(slot.uptime)
            ? Math.max(0, Math.min(100, slot.uptime))
            : null
        const timed = !!slot.segments?.length
        const summarized = slot.segments?.some((segment) => segment.summary)
        const summaryOnly =
          timed && slot.segments!.every((segment) => segment.summary && segmentUptime(segment) == null)
        const text =
          uptime == null
            ? summaryOnly && slot.state === 'down'
              ? '该时段曾有异常'
              : healthText[slot.state]
            : '正常 ' + percentText(uptime) + ' · 异常 ' + percentText(100 - uptime)
        const live = liveState === 'down' && slotIndex === slots.length - 1
        const note =
          uptime != null && !timed
            ? '汇总占比'
            : summaryOnly
              ? '仅时段摘要'
              : summarized
                ? '部分为汇总占比'
                : ''
        const titleText =
          (live ? '当前异常；' : '') +
          range +
          ' ' +
          text +
          (uptime != null && !timed ? ' · 汇总占比，未保留精确时点' : '') +
          (summaryOnly
            ? ' · 仅时段摘要，未保留精确时点'
            : summarized
              ? ' · 部分时段只有汇总占比，未保留精确时点'
              : '')
        return { slot, slotIndex, range, uptime, timed, text, live, note, titleText }
      }),
    [slots, size, liveState],
  )
  const active = hover != null && hover.idx >= 0 && hover.idx < entries.length ? entries[hover.idx] : null
  const showTip = (slotIndex: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    const vp = getVisualViewportRect()
    const halfGuard = Math.min(120, Math.max(72, vp.width * 0.32))
    const clampedLeft = Math.max(vp.left + halfGuard, Math.min(vp.right - halfGuard, rect.left + rect.width / 2))
    setHover({ idx: slotIndex, left: clampedLeft, top: Math.max(vp.top + 12, rect.top - 8) })
  }
  return (
    <div
      ref={rootRef}
      className="lm-beats"
      data-size={size}
      role="img"
      aria-label={label || '状态历史'}
      onMouseLeave={() => setHover(null)}
    >
      {active &&
        hover &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            className="lm-beat-tip"
            style={{ left: hover.left + 'px', top: hover.top + 'px' }}
            aria-hidden="true"
          >
            <b className="lm-beat-tip-dot" data-state={active.live ? 'down' : active.slot.state || 'none'} />
            <span className="lm-beat-tip-body">
              <strong>
                {active.range}
                {active.live ? ' · 当前异常' : ''}
              </strong>
              <span>
                {active.text}
                {active.note ? ' · ' + active.note : ''}
              </span>
            </span>
          </span>,
          document.body,
        )}
      {entries.map(({ slot, slotIndex, uptime, timed, live, titleText }) => (
        <i
          key={slot.from}
          data-state={live ? 'down' : slot.state || 'none'}
          data-live={live || undefined}
          data-history-state={slot.state || 'none'}
          data-uptime={uptime ?? undefined}
          data-timed={timed || undefined}
          data-hovered={hover?.idx === slotIndex || undefined}
          style={uptime == null ? undefined : ({ '--beat-up': uptime + '%' } as CSSProperties)}
          title={titleText}
          onMouseEnter={(e) => showTip(slotIndex, e.currentTarget)}
          onPointerDown={(e) => showTip(slotIndex, e.currentTarget)}
        >
          {slot.segments?.map((segment, index) => {
            const share = segmentUptime(segment)
            return (
              <b
                key={index}
                className="lm-beat-segment"
                data-state={segment.state}
                data-from={segment.from}
                data-to={segment.to}
                data-summary={segment.summary || undefined}
                data-uptime={share ?? undefined}
                title={segmentTitle(segment, share)}
                style={
                  {
                    '--segment-left':
                      Math.max(0, Math.min(100, ((segment.from - slot.from) * 100) / slot.span)) + '%',
                    '--segment-width':
                      Math.max(0, Math.min(100, ((segment.to - segment.from) * 100) / slot.span)) + '%',
                    '--segment-up': share == null ? undefined : share + '%',
                  } as CSSProperties
                }
              />
            )
          })}
        </i>
      ))}
    </div>
  )
})

/* The board rows carry 48 half-hour beats ending now; this places them on the clock. */
export function rowSlots(beats: Beat[], now: number, slots?: StatusSlot[]): BeatSlot[] {
  const span = 30 * 60 * 1000
  if (slots?.length) return slots.map((slot) => ({ ...slot, span }))
  return beats.map((state, index) => ({ state, from: now - (beats.length - index) * span, span }))
}

export function LatencyChart({
  points,
  from,
  to,
}: {
  points: { ts: number; ms: number }[]
  from: number
  to: number
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    const element = box.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(Math.max(240, element.clientWidth)))
    observer.observe(element)
    setWidth(Math.max(240, element.clientWidth))
    return () => observer.disconnect()
  }, [])
  const height = 168
  const pad = { top: 12, bottom: 22, left: 4, right: 4 }
  if (!points.length)
    return (
      <div className="lm-chart-empty" ref={box}>
        这个服务没有网络探测，所以没有响应时间。
      </div>
    )
  let maxMs = 1
  for (let i = 0; i < points.length; i++) {
    if (points[i].ms > maxMs) maxMs = points[i].ms
  }
  const top = maxMs * 1.15
  const x = (ts: number) => pad.left + ((ts - from) / Math.max(1, to - from)) * (width - pad.left - pad.right)
  const y = (ms: number) => pad.top + (1 - ms / top) * (height - pad.top - pad.bottom)
  const line = points
    .map((point, index) => (index ? 'L' : 'M') + x(point.ts).toFixed(1) + ' ' + y(point.ms).toFixed(1))
    .join(' ')
  const area =
    line +
    ' L' +
    x(points[points.length - 1].ts).toFixed(1) +
    ' ' +
    (height - pad.bottom) +
    ' L' +
    x(points[0].ts).toFixed(1) +
    ' ' +
    (height - pad.bottom) +
    ' Z'
  const active = hover == null ? null : points[hover]
  const average = points.reduce((sum, point) => sum + point.ms, 0) / points.length
  const spanMs = Math.max(0, to - from)
  const startLabel =
    spanMs >= 48 * 3600_000
      ? Math.round(spanMs / 86400_000) + ' 天前'
      : spanMs >= 2 * 3600_000
        ? Math.round(spanMs / 3600_000) + ' 小时前'
        : spanMs >= 60_000
          ? Math.round(spanMs / 60_000) + ' 分钟前'
          : clock(from)
  const scrubAt = (clientX: number, rect: DOMRect) => {
    const inner = Math.max(1, width - pad.left - pad.right)
    const ts = from + ((clientX - rect.left - pad.left) / inner) * (to - from)
    let best = 0
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(points[i].ts - ts) < Math.abs(points[best].ts - ts)) best = i
    }
    setHover(best)
  }
  return (
    <div className="lm-chart" ref={box}>
      <svg
        width={width}
        height={height}
        tabIndex={0}
        role="img"
        aria-label="响应时间曲线（支持悬停、触摸或左右方向键查看采样点）"
        style={{ touchAction: 'pan-y', outline: 'none' }}
        onPointerMove={(event) => scrubAt(event.clientX, event.currentTarget.getBoundingClientRect())}
        onPointerDown={(event) => scrubAt(event.clientX, event.currentTarget.getBoundingClientRect())}
        onMouseLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            setHover((prev) => (prev == null ? points.length - 1 : Math.max(0, prev - 1)))
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            setHover((prev) => (prev == null ? 0 : Math.min(points.length - 1, prev + 1)))
          } else if (event.key === 'Home') {
            event.preventDefault()
            setHover(0)
          } else if (event.key === 'End') {
            event.preventDefault()
            setHover(points.length - 1)
          } else if (event.key === 'Escape') {
            setHover(null)
          }
        }}
      >
        <defs>
          <linearGradient id={'fill' + id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--up)" stopOpacity="0.28" />
            <stop offset="1" stopColor="var(--up)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((ratio) => (
          <line
            key={ratio}
            x1={pad.left}
            x2={width - pad.right}
            y1={pad.top + ratio * (height - pad.top - pad.bottom)}
            y2={pad.top + ratio * (height - pad.top - pad.bottom)}
            className="grid"
          />
        ))}
        <path d={area} fill={'url(#fill' + id + ')'} />
        {points.length > 1 && (
          <g>
            <line
              x1={pad.left}
              x2={width - pad.right}
              y1={y(average)}
              y2={y(average)}
              stroke="var(--accent)"
              strokeOpacity="0.45"
              strokeDasharray="4 4"
            />
            <text
              x={pad.left + 2}
              y={Math.max(pad.top + 10, y(average) - 4)}
              className="axis"
              fill="var(--accent)"
            >
              均值 {latencyText(average)}
            </text>
          </g>
        )}
        <path d={line} className="line" fill="none" />
        {/* Sparse datasets (1-3 samples) have near-zero path length; draw visible markers so the chart never reads blank. */}
        {points.length === 1 && (
          <line
            x1={pad.left}
            x2={x(points[0].ts)}
            y1={y(points[0].ms)}
            y2={y(points[0].ms)}
            className="line"
            strokeDasharray="4 4"
            opacity={0.45}
          />
        )}
        {points.length <= 3 &&
          points.map((point) => (
            <circle key={point.ts} cx={x(point.ts)} cy={y(point.ms)} r={3.5} className="point" />
          ))}
        {active && (
          <g>
            <line
              x1={x(active.ts)}
              x2={x(active.ts)}
              y1={pad.top}
              y2={height - pad.bottom}
              className="cursor"
            />
            <circle cx={x(active.ts)} cy={y(active.ms)} r={3.5} className="point" />
          </g>
        )}
        <text x={pad.left} y={height - 6} className="axis">
          {startLabel}
        </text>
        <text x={width - pad.right} y={height - 6} className="axis" textAnchor="end">
          现在
        </text>
        <text x={width - pad.right} y={pad.top + 10} className="axis" textAnchor="end">
          {latencyText(top / 1.15)}
        </text>
      </svg>
      {active && (
        <div className="lm-chart-tip" style={{ left: Math.min(width - 120, Math.max(0, x(active.ts) - 60)) }}>
          {clock(active.ts)} · {latencyText(active.ms)}
        </div>
      )}
    </div>
  )
}

/* A service's own page or app, opened in a new tab; only http and https addresses ever become links. */
/* The way into the service itself: a small "访问" pill beside its name, or a labelled button on its page. */
export function EntryLink({ href, name, label }: { href?: string; name: string; label?: string }) {
  if (!href || !/^https?:\/\//i.test(href)) return null
  return (
    <a
      className={label ? 'lm-btn lm-open labelled' : 'lm-open'}
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      title={'打开 ' + href}
      aria-label={'打开 ' + name}
      onClick={(event) => event.stopPropagation()}
    >
      {label ? (
        <>
          <Glyph name="globe" size={15} />
          {label}
          <Glyph name="external" size={13} />
        </>
      ) : (
        <>
          访问
          <Glyph name="external" size={11} />
        </>
      )}
    </a>
  )
}
