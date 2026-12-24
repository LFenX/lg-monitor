/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import type { Lang, Translate } from './i18n'
import { getLocaleOption } from './locales/meta'
import { zh } from './locales/zh'
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { Beat, Health, Monitor, StatusSegment, StatusSlot } from './types'
import { getVisualViewportRect } from './viewport'

export const healthText: Record<string, string> = {
  up: zh.healthUp,
  down: zh.healthDown,
  unknown: zh.healthUnknown,
  paused: zh.healthPaused,
  '': zh.healthEmpty,
}

export function healthLabel(state: string | undefined, t?: Translate): string {
  const key = state || ''
  if (t) {
    if (key === 'up') return t('healthUp')
    if (key === 'down') return t('healthDown')
    if (key === 'unknown') return t('healthUnknown')
    if (key === 'paused') return t('healthPaused')
    if (key === '') return t('healthEmpty')
  }
  return healthText[key] ?? key
}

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

export function dayText(ts: number, lang: Lang = 'zh') {
  const date = new Date(ts)
  return date.toLocaleDateString(getLocaleOption(lang).intlLocale, { month: 'short', day: 'numeric' })
}

export function moment(ts: number, now: number, lang: Lang = 'zh') {
  const date = new Date(ts)
  const today = new Date(now)
  const sameDay = date.toDateString() === today.toDateString()
  return sameDay ? clock(ts) : dayText(ts, lang) + ' ' + clock(ts)
}

/* Abnormal first, then waiting, then healthy, then paused; ties keep the order the board was arranged in. */
export function severity(state?: string) {
  return state === 'down' ? 0 : state === 'unknown' ? 1 : state === 'paused' ? 3 : 2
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
  const { t } = useI18n()
  return (
    <span className="lm-badge" data-state={state || 'unknown'}>
      {children || healthLabel(state || 'unknown', t)}
    </span>
  )
}

/* Like the classic uptime list: the pill's colour is the service's state now, its text the last 24 hours. */
export function UptimePill({ value, state }: { value: number | null | undefined; state?: Health }) {
  const { t } = useI18n()
  const paused = state === 'paused'
  const tone = state || (value == null ? 'none' : value >= 99.9 ? 'up' : value >= 95 ? 'unknown' : 'down')
  return (
    <span
      className="lm-pill"
      data-state={tone}
      title={t('uptimePillTitle', { state: healthLabel(state || '', t), uptime: percentText(value) })}
    >
      {paused || value == null ? healthLabel(state || '', t) : percentText(value)}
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

function segmentTitle(segment: StatusSegment, uptime: number | null, lang: Lang, t: Translate) {
  if (segment.summary) {
    if (uptime == null && segment.state === 'down') {
      return t('beatsSegLegacyDown', {
        day: dayText(segment.from, lang),
        from: clock(segment.from),
        to: clock(segment.to),
      })
    }
    const share =
      uptime == null
        ? healthLabel(segment.state, t)
        : t('beatsSegSummaryUp', { uptime: percentText(uptime) })
    return t('beatsSegSummary', {
      day: dayText(segment.from, lang),
      from: clock(segment.from),
      to: clock(segment.to),
      share,
    })
  }
  const duration = segment.to - segment.from
  const extra = duration
    ? t('beatsSegDuration', { sec: (duration / 1000).toFixed(3).replace(/\.?0+$/, '') })
    : t('beatsSegObserved')
  return t('beatsSegExact', {
    day: dayText(segment.from, lang),
    from: clockSeconds(segment.from),
    to: clockSeconds(segment.to),
    state: healthLabel(segment.state, t),
    extra,
  })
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
  const { lang, t } = useI18n()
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
        const range = size === 'day' ? dayText(slot.from, lang) : clock(slot.from) + '–' + clock(end)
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
              ? t('beatsHadOutage')
              : healthLabel(slot.state, t)
            : t('beatsUpDownShare', { up: percentText(uptime), down: percentText(100 - uptime) })
        const live = liveState === 'down' && slotIndex === slots.length - 1
        const note =
          uptime != null && !timed
            ? t('beatsSummaryShare')
            : summaryOnly
              ? t('beatsSummaryOnly')
              : summarized
                ? t('beatsPartialSummary')
                : ''
        const titleText =
          (live ? t('beatsLiveDownPrefix') : '') +
          range +
          ' ' +
          text +
          (uptime != null && !timed ? t('beatsSummaryShareTitle') : '') +
          (summaryOnly
            ? t('beatsSummaryOnlyTitle')
            : summarized
              ? t('beatsPartialSummaryTitle')
              : '')
        return { slot, slotIndex, range, uptime, timed, text, live, note, titleText }
      }),
    [slots, size, liveState, lang, t],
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
      aria-label={label || t('beatsHistoryAria')}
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
                {active.live ? t('beatsLiveDownBadge') : ''}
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
                title={segmentTitle(segment, share, lang, t)}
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

/*
 * Spike-preserving min-max bucket downsampling: preserves first/last endpoints plus the exact
 * minimum and maximum value inside each pixel bucket so latency/error spikes are never smoothed out.
 */
export function downsampleSeries<T>(
  points: readonly T[],
  maxPoints: number,
  getY: (point: T) => number | null,
): T[] {
  const n = points.length
  if (n <= maxPoints || maxPoints < 4) return points as T[]
  const bucketCount = Math.max(1, Math.floor((maxPoints - 2) / 2))
  const out: T[] = [points[0]]
  const inner = n - 2
  for (let b = 0; b < bucketCount; b++) {
    const start = 1 + Math.floor((b * inner) / bucketCount)
    const end = 1 + Math.floor(((b + 1) * inner) / bucketCount)
    if (start >= end) continue
    let minIdx = start
    let maxIdx = start
    let minVal = Infinity
    let maxVal = -Infinity
    let hasFinite = false
    for (let i = start; i < end; i++) {
      const v = getY(points[i])
      if (v != null && Number.isFinite(v)) {
        if (!hasFinite || v < minVal) {
          minVal = v
          minIdx = i
        }
        if (!hasFinite || v > maxVal) {
          maxVal = v
          maxIdx = i
        }
        hasFinite = true
      }
    }
    if (!hasFinite) {
      out.push(points[start])
    } else if (minIdx === maxIdx) {
      out.push(points[minIdx])
    } else if (minIdx < maxIdx) {
      out.push(points[minIdx], points[maxIdx])
    } else {
      out.push(points[maxIdx], points[minIdx])
    }
  }
  out.push(points[n - 1])
  return out
}

/* Binary search for the nearest sorted timestamp in O(log N). */
export function findNearestIndex<T>(
  items: readonly T[],
  targetTs: number,
  getTs: (item: T) => number,
): number {
  const n = items.length
  if (n === 0) return -1
  let lo = 0
  let hi = n - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (getTs(items[mid]) < targetTs) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && Math.abs(getTs(items[lo - 1]) - targetTs) < Math.abs(getTs(items[lo]) - targetTs)) {
    return lo - 1
  }
  return lo
}

/* Defers heavy SVG rendering until the container enters near the viewport; falls back immediately in jsdom. */
export function useInViewport(ref: RefObject<Element | null>, rootMargin = '200px'): boolean {
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (visible || typeof IntersectionObserver === 'undefined') return
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, rootMargin, visible])
  return visible
}

const LATENCY_PAD = { top: 12, bottom: 22, left: 4, right: 4 }
const LATENCY_HEIGHT = 168

const LatencyStaticLayer = memo(function LatencyStaticLayer({
  id,
  width,
  height,
  from,
  to,
  top,
  average,
  line,
  area,
  sparsePoints,
  pointCount,
  startLabel,
  nowLabel,
  avgLabel,
  maxLabel,
}: {
  id: string
  width: number
  height: number
  from: number
  to: number
  top: number
  average: number
  line: string
  area: string
  sparsePoints: { ts: number; ms: number }[]
  pointCount: number
  startLabel: string
  nowLabel: string
  avgLabel: string
  maxLabel: string
}) {
  const pad = LATENCY_PAD
  const x = (ts: number) => pad.left + ((ts - from) / Math.max(1, to - from)) * (width - pad.left - pad.right)
  const y = (ms: number) => pad.top + (1 - ms / top) * (height - pad.top - pad.bottom)
  const avgY = y(average)
  return (
    <>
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
      {pointCount > 1 && (
        <g>
          <line
            x1={pad.left}
            x2={width - pad.right}
            y1={avgY}
            y2={avgY}
            stroke="var(--accent)"
            strokeOpacity="0.45"
            strokeDasharray="4 4"
          />
          <text x={pad.left + 2} y={Math.max(pad.top + 10, avgY - 4)} className="axis" fill="var(--accent)">
            {avgLabel}
          </text>
        </g>
      )}
      <path d={line} className="line" fill="none" />
      {/* Sparse datasets (1-3 samples) have near-zero path length; draw visible markers so the chart never reads blank. */}
      {pointCount === 1 && sparsePoints[0] && (
        <line
          x1={pad.left}
          x2={x(sparsePoints[0].ts)}
          y1={y(sparsePoints[0].ms)}
          y2={y(sparsePoints[0].ms)}
          className="line"
          strokeDasharray="4 4"
          opacity={0.45}
        />
      )}
      {sparsePoints.map((point) => (
        <circle key={point.ts} cx={x(point.ts)} cy={y(point.ms)} r={3.5} className="point" />
      ))}
      <text x={pad.left} y={height - 6} className="axis">
        {startLabel}
      </text>
      <text x={width - pad.right} y={height - 6} className="axis" textAnchor="end">
        {nowLabel}
      </text>
      <text x={width - pad.right} y={pad.top + 10} className="axis" textAnchor="end">
        {maxLabel}
      </text>
    </>
  )
})

const EMPTY_SPARSE: { ts: number; ms: number }[] = []

export function LatencyChart({
  points,
  from,
  to,
}: {
  points: { ts: number; ms: number }[]
  from: number
  to: number
}) {
  const { t } = useI18n()
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  const box = useRef<HTMLDivElement>(null)
  const rectRef = useRef<DOMRect | null>(null)
  const moveRafRef = useRef(0)
  const pendingXRef = useRef<number | null>(null)
  const [width, setWidth] = useState(640)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    const element = box.current
    if (!element) return
    const sync = () => {
      rectRef.current = null
      const next = Math.max(240, element.clientWidth || 640)
      setWidth((prev) => (prev === next ? prev : next))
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
    observer.observe(element)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [])
  useEffect(
    () => () => {
      if (moveRafRef.current) cancelAnimationFrame(moveRafRef.current)
    },
    [],
  )
  const height = LATENCY_HEIGHT
  const pad = LATENCY_PAD
  const geometry = useMemo(() => {
    if (!points.length) return null
    let maxMs = 1
    let sumMs = 0
    for (let i = 0; i < points.length; i++) {
      const ms = points[i].ms
      if (ms > maxMs) maxMs = ms
      sumMs += ms
    }
    const top = maxMs * 1.15
    const innerW = Math.max(1, width - pad.left - pad.right)
    const spanT = Math.max(1, to - from)
    const innerH = height - pad.top - pad.bottom
    const maxPlotPts = Math.max(200, Math.floor(innerW * 1.5))
    const sampled =
      points.length > maxPlotPts ? downsampleSeries(points, maxPlotPts, (point) => point.ms) : points
    const toX = (ts: number) => pad.left + ((ts - from) / spanT) * innerW
    const toY = (ms: number) => pad.top + (1 - ms / top) * innerH
    const line = sampled
      .map((point, index) => (index ? 'L' : 'M') + toX(point.ts).toFixed(1) + ' ' + toY(point.ms).toFixed(1))
      .join(' ')
    const area =
      line +
      ' L' +
      toX(sampled[sampled.length - 1].ts).toFixed(1) +
      ' ' +
      (height - pad.bottom) +
      ' L' +
      toX(sampled[0].ts).toFixed(1) +
      ' ' +
      (height - pad.bottom) +
      ' Z'
    const average = sumMs / points.length
    const sparsePoints = points.length <= 3 ? points : EMPTY_SPARSE
    return { top, average, line, area, sparsePoints }
  }, [points, from, to, width, height, pad])

  const spanMs = Math.max(0, to - from)
  const startLabel = useMemo(
    () =>
      spanMs >= 48 * 3600_000
        ? t('agoDays', { n: Math.round(spanMs / 86400_000) })
        : spanMs >= 2 * 3600_000
          ? t('agoHours', { n: Math.round(spanMs / 3600_000) })
          : spanMs >= 60_000
            ? t('agoMinutes', { n: Math.round(spanMs / 60_000) })
            : clock(from),
    [spanMs, from, t],
  )

  const scrubAtClientX = useCallback(
    (clientX: number, rect: DOMRect) => {
      if (!points.length) return
      const inner = Math.max(1, width - pad.left - pad.right)
      const ts = from + ((clientX - rect.left - pad.left) / inner) * (to - from)
      const best = findNearestIndex(points, ts, (p) => p.ts)
      if (best >= 0) setHover((prev) => (prev === best ? prev : best))
    },
    [points, width, pad.left, pad.right, from, to],
  )

  const onPointerEnter = useCallback((event: ReactPointerEvent<SVGSVGElement>) => {
    rectRef.current = event.currentTarget.getBoundingClientRect()
  }, [])

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const target = event.currentTarget
      if (!rectRef.current) rectRef.current = target.getBoundingClientRect()
      pendingXRef.current = event.clientX
      if (moveRafRef.current) return
      moveRafRef.current = requestAnimationFrame(() => {
        moveRafRef.current = 0
        const cx = pendingXRef.current
        pendingXRef.current = null
        if (cx == null) return
        const rect = rectRef.current ?? target.getBoundingClientRect()
        rectRef.current = rect
        scrubAtClientX(cx, rect)
      })
    },
    [scrubAtClientX],
  )

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const rect = event.currentTarget.getBoundingClientRect()
      rectRef.current = rect
      scrubAtClientX(event.clientX, rect)
    },
    [scrubAtClientX],
  )

  const clearHover = useCallback(() => {
    if (moveRafRef.current) {
      cancelAnimationFrame(moveRafRef.current)
      moveRafRef.current = 0
    }
    pendingXRef.current = null
    rectRef.current = null
    setHover(null)
  }, [])

  if (!geometry)
    return (
      <div className="lm-chart-empty" ref={box}>
        {t('latencyChartEmpty')}
      </div>
    )
  const x = (ts: number) => pad.left + ((ts - from) / Math.max(1, to - from)) * (width - pad.left - pad.right)
  const y = (ms: number) => pad.top + (1 - ms / geometry.top) * (height - pad.top - pad.bottom)
  const active = hover == null ? null : points[hover] ?? null
  return (
    <div className="lm-chart" ref={box}>
      <svg
        width={width}
        height={height}
        tabIndex={0}
        role="img"
        aria-label={t('latencyChartAria')}
        style={{ touchAction: 'pan-y', outline: 'none' }}
        onPointerEnter={onPointerEnter}
        onPointerMove={onPointerMove}
        onPointerDown={onPointerDown}
        onMouseLeave={clearHover}
        onBlur={clearHover}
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
        <LatencyStaticLayer
          id={id}
          width={width}
          height={height}
          from={from}
          to={to}
          top={geometry.top}
          average={geometry.average}
          line={geometry.line}
          area={geometry.area}
          sparsePoints={geometry.sparsePoints}
          pointCount={points.length}
          startLabel={startLabel}
          nowLabel={t('latencyChartNow')}
          avgLabel={t('latencyChartAvg', { value: latencyText(geometry.average) })}
          maxLabel={latencyText(geometry.top / 1.15)}
        />
        {active && (
          <g pointerEvents="none">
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
  const { t } = useI18n()
  if (!href || !/^https?:\/\//i.test(href)) return null
  return (
    <a
      className={label ? 'lm-btn lm-open labelled' : 'lm-open'}
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      title={t('entryOpenUrl', { url: href })}
      aria-label={t('entryOpenName', { name })}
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
          {t('entryVisit')}
          <Glyph name="external" size={11} />
        </>
      )}
    </a>
  )
}
