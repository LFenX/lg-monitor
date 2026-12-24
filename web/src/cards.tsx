/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useMonitorHref } from './shared'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Glyph, kindLabel } from './glyphs'
import { getLocaleOption, readActiveClientLocale, translate, useI18n } from './i18n'
import type { Lang, MessageKey, Translate } from './i18n'
import { JobBriefText, JobStatusBadge } from './Job'
import { localizeReason, localizeWatchingList } from './monitor-text'
import { isMonitorPaused } from './MonitorPause'
import { placeActionMenu, type ActionMenuPos } from './parts'
import { RoleIcon, roleLabel, roleOf } from './roles'
import { useApp } from './state'
import { ago } from './kit'
import { isIMEEvent } from './viewport'
import {
  Beats,
  Dot,
  EntryLink,
  UptimePill,
  dayText,
  downsampleSeries,
  findNearestIndex,
  healthLabel,
  ownIssue,
  latencyText,
  percentText,
  rowSlots,
} from './status'
import type { BeatSlot } from './status'
import type { BoardView, CardStyle, Health, Monitor } from './types'

/*
 * A service in the card view takes one of six looks. Each says what it is for, so people pick by need rather
 * than by taste alone; the board has a default and any service can have its own.
 */

const cardStyleOrder: CardStyle[] = [
  'pulse',
  'minimal',
  'ring',
  'latency',
  'days',
  'number',
  'gauge',
  'sla',
  'percentiles',
  'compact',
  'ssl',
]

const cardStyleKeys: Record<CardStyle, { name: MessageKey; use: MessageKey }> = {
  pulse: { name: 'cardStylePulseName', use: 'cardStylePulseUse' },
  minimal: { name: 'cardStyleMinimalName', use: 'cardStyleMinimalUse' },
  ring: { name: 'cardStyleRingName', use: 'cardStyleRingUse' },
  latency: { name: 'cardStyleLatencyName', use: 'cardStyleLatencyUse' },
  days: { name: 'cardStyleDaysName', use: 'cardStyleDaysUse' },
  number: { name: 'cardStyleNumberName', use: 'cardStyleNumberUse' },
  gauge: { name: 'cardStyleGaugeName', use: 'cardStyleGaugeUse' },
  sla: { name: 'cardStyleSlaName', use: 'cardStyleSlaUse' },
  percentiles: { name: 'cardStylePercentilesName', use: 'cardStylePercentilesUse' },
  compact: { name: 'cardStyleCompactName', use: 'cardStyleCompactUse' },
  ssl: { name: 'cardStyleSslName', use: 'cardStyleSslUse' },
}

export const cardStyles: { id: CardStyle; name: string; use: string }[] = cardStyleOrder.map((id) => ({
  id,
  name: translate('zh', cardStyleKeys[id].name),
  use: translate('zh', cardStyleKeys[id].use),
}))

export const styleName = (style: CardStyle, t?: Translate) =>
  style in cardStyleKeys
    ? t
      ? t(cardStyleKeys[style].name)
      : translate(readActiveClientLocale(), cardStyleKeys[style].name)
    : style

export const styleUse = (style: CardStyle, t?: Translate) =>
  style in cardStyleKeys
    ? t
      ? t(cardStyleKeys[style].use)
      : translate(readActiveClientLocale(), cardStyleKeys[style].use)
    : ''

export function styleOf(board: Pick<BoardView, 'cardStyle' | 'cards'> | undefined, id: string): CardStyle {
  return board?.cards?.[id] || board?.cardStyle || 'pulse'
}

function lineText(item: Monitor, lang: Lang, t: Translate) {
  const host = item.hosts[0]
  if (isMonitorPaused(item)) return t('reasonMonitorPaused')
  const issue = ownIssue(item)
  if (issue) return localizeReason(issue, lang, t)
  if (item.state === 'down') return localizeReason(host?.reason, lang, t) || t('boardCheckFailed')
  if (item.state === 'unknown') return localizeReason(host?.reason, lang, t) || t('boardWaitingFirstCheck')
  return localizeWatchingList(item.watching, lang, t).join(' · ')
}

function checked(item: Monitor, now: number, lang: Lang, t: Translate) {
  if (isMonitorPaused(item)) return t('healthPaused')
  return item.hosts[0]?.ts
    ? t('cardCheckedAgo', { ago: ago(item.hosts[0].ts, now, lang, t) })
    : t('cardWaitingCheck')
}

function Ring({ value, state }: { value: number | null | undefined; state: Health }) {
  const { t } = useI18n()
  const radius = 34,
    length = 2 * Math.PI * radius
  const shown = value == null ? 0 : Math.max(0, Math.min(100, value))
  return (
    <svg
      className="lm-ring"
      viewBox="0 0 84 84"
      role="img"
      aria-label={t('cardUptime24hAria', { value: percentText(value) })}
    >
      <circle cx="42" cy="42" r={radius} className="track" />
      <circle
        cx="42"
        cy="42"
        r={radius}
        className="value"
        data-state={value == null ? 'none' : state}
        strokeDasharray={length}
        strokeDashoffset={length * (1 - shown / 100)}
      />
      <text x="42" y="46" textAnchor="middle">
        {value == null ? '—' : percentText(value)}
      </text>
    </svg>
  )
}

function formatClockShort(ts: number) {
  const d = new Date(ts)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

function calcPercentile(sorted: number[], p: number) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

const SparkStaticPaths = memo(function SparkStaticPaths({
  width,
  avgY,
  showAverage,
  area,
  line,
}: {
  width: number
  avgY: number
  showAverage: boolean
  area: string
  line: string
}) {
  return (
    <>
      {showAverage && (
        <line
          x1={0}
          x2={width}
          y1={avgY}
          y2={avgY}
          stroke="var(--muted)"
          strokeOpacity="0.4"
          strokeDasharray="3 3"
          vectorEffect="non-scaling-stroke"
        />
      )}
      <path d={area} className="area" />
      <path d={line} className="line" vectorEffect="non-scaling-stroke" />
    </>
  )
})

const Spark = memo(function Spark({
  points,
  now,
  showAverage = false,
}: {
  points: { ts: number; ms: number }[]
  now: number
  showAverage?: boolean
}) {
  const { t } = useI18n()
  const clipId = 'spark-' + useId().replace(/[^a-zA-Z0-9_-]/g, '_')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const rectRef = useRef<DOMRect | null>(null)
  const rafRef = useRef(0)
  const pendingXRef = useRef<number | null>(null)
  const width = 260
  const height = 56
  const from = now - 24 * 3600 * 1000

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    },
    [],
  )

  const geometry = useMemo(() => {
    let maxMs = 1
    let sumMs = 0
    for (let i = 0; i < points.length; i++) {
      const ms = points[i].ms
      if (ms > maxMs) maxMs = ms
      sumMs += ms
    }
    const top = maxMs * 1.2
    const spanT = Math.max(1, now - from)
    const toX = (ts: number) => Math.max(0, Math.min(width, ((ts - from) / spanT) * width))
    const toY = (ms: number) => Math.max(3, Math.min(height - 3, height - (ms / top) * (height - 6)))
    const avg = sumMs / Math.max(1, points.length)
    const avgY = toY(avg)
    if (points.length <= 1) {
      return {
        top,
        avgY,
        single: points.length === 1 ? { px: toX(points[0].ts), py: toY(points[0].ms) } : null,
        line: '',
        area: '',
      }
    }
    const maxPlotPts = Math.max(200, Math.floor(width * 1.5))
    const sampled =
      points.length > maxPlotPts ? downsampleSeries(points, maxPlotPts, (point) => point.ms) : points
    const line = sampled
      .map((point, index) => (index ? 'L' : 'M') + toX(point.ts).toFixed(1) + ' ' + toY(point.ms).toFixed(1))
      .join(' ')
    const area =
      line +
      ' L' +
      toX(sampled[sampled.length - 1].ts).toFixed(1) +
      ' ' +
      height +
      ' L' +
      toX(sampled[0].ts).toFixed(1) +
      ' ' +
      height +
      ' Z'
    return { top, avgY, single: null, line, area }
  }, [points, now, from])

  const onMouseEnter = useCallback((event: ReactMouseEvent<SVGSVGElement>) => {
    rectRef.current = event.currentTarget.getBoundingClientRect()
  }, [])

  const onMouseMove = useCallback(
    (event: ReactMouseEvent<SVGSVGElement>) => {
      const target = event.currentTarget
      if (!rectRef.current) rectRef.current = target.getBoundingClientRect()
      pendingXRef.current = event.clientX
      if (rafRef.current) return
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0
        const cx = pendingXRef.current
        pendingXRef.current = null
        if (cx == null || !points.length) return
        const rect = rectRef.current ?? target.getBoundingClientRect()
        rectRef.current = rect
        if (!rect.width) return
        const ts = from + ((cx - rect.left) / rect.width) * (now - from)
        const best = findNearestIndex(points, ts, (p) => p.ts)
        if (best >= 0) setHoverIdx((prev) => (prev === best ? prev : best))
      })
    },
    [points, from, now],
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

  const x = (ts: number) => Math.max(0, Math.min(width, ((ts - from) / Math.max(1, now - from)) * width))
  const active = hoverIdx != null && points[hoverIdx] ? points[hoverIdx] : null

  if (geometry.single) {
    return (
      <div className="lm-spark-wrap">
        <svg className="lm-spark" viewBox={'0 0 ' + width + ' ' + height} role="img" aria-label={t('cardLatency24hAria')}>
          <line
            x1={0}
            x2={width}
            y1={geometry.single.py}
            y2={geometry.single.py}
            className="line"
            strokeDasharray="4 4"
            opacity="0.45"
          />
          <circle cx={geometry.single.px} cy={geometry.single.py} r={3.5} fill="var(--up-ink)" />
        </svg>
      </div>
    )
  }

  return (
    <div className="lm-spark-wrap">
      {active && (
        <span className="lm-spark-readout" aria-hidden="true">
          {formatClockShort(active.ts)} · <b>{latencyText(active.ms)}</b>
        </span>
      )}
      <svg
        className="lm-spark"
        viewBox={'0 0 ' + width + ' ' + height}
        preserveAspectRatio="none"
        role="img"
        aria-label={t('cardLatency24hAria')}
        onMouseEnter={onMouseEnter}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x="0" y="0" width={width} height={height} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          <SparkStaticPaths
            width={width}
            avgY={geometry.avgY}
            showAverage={showAverage}
            area={geometry.area}
            line={geometry.line}
          />
          {active && (
            <line
              x1={x(active.ts)}
              x2={x(active.ts)}
              y1={0}
              y2={height}
              stroke="var(--accent)"
              strokeOpacity="0.55"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )}
        </g>
      </svg>
    </div>
  )
})

function SemiGauge({ value, state }: { value: number | null | undefined; state: Health }) {
  const { t } = useI18n()
  const shown = value == null ? 0 : Math.max(0, Math.min(100, value))
  const r = 64
  const arcLen = Math.PI * r
  const angle99 = Math.PI * (1 - 0.99)
  const tx = 80 + Math.cos(angle99) * r
  const ty = 78 - Math.sin(angle99) * r
  return (
    <svg
      className="lm-semi-gauge"
      viewBox="0 0 160 92"
      role="img"
      aria-label={t('cardUptimeAria', { value: percentText(value) })}
    >
      <path d="M16 78 A64 64 0 0 1 144 78" fill="none" className="track" strokeWidth="11" strokeLinecap="round" />
      <path
        d="M16 78 A64 64 0 0 1 144 78"
        fill="none"
        className="value"
        data-state={value == null ? 'none' : state}
        strokeWidth="11"
        strokeLinecap="round"
        strokeDasharray={arcLen}
        strokeDashoffset={arcLen * (1 - shown / 100)}
      />
      <circle cx={tx} cy={ty} r="2.2" fill="var(--muted)" opacity="0.7" />
      <text x="80" y="68" textAnchor="middle" className="figure">
        {value == null ? '—' : percentText(value)}
      </text>
      <text x="80" y="84" textAnchor="middle" className="sub">
        {t('statUptime24h')}
      </text>
    </svg>
  )
}

const EMPTY_BEAT_SLOTS: BeatSlot[] = []

function Body({ item, style, now }: { item: Monitor; style: CardStyle; now: () => number }) {
  const { lang, t } = useI18n()
  const current = now()
  const { state: overall, uptime, beatSlots: slots } = item
  const pulseSlots = useMemo(
    () => (style === 'pulse' && item.kind !== 'job' ? rowSlots(item.beats, now(), slots) : EMPTY_BEAT_SLOTS),
    [style, item.kind, item.beats, slots, now],
  )
  const pctStats = useMemo(() => {
    if (style !== 'percentiles') return null
    const points = item.latency || []
    if (!points.length) return null
    const sorted = points.map((p) => p.ms).sort((a, b) => a - b)
    return {
      p50: calcPercentile(sorted, 50),
      p95: calcPercentile(sorted, 95),
      peak: sorted[sorted.length - 1],
    }
  }, [style, item.latency])
  switch (style) {
    case 'minimal':
      return (
        <div className="lm-card-minimal">
          <span className="lm-orb" data-state={overall} />
          <div>
            <b>{healthLabel(overall, t) || t('noData')}</b>
            <span>{lineText(item, lang, t)}</span>
          </div>
        </div>
      )
    case 'ring':
      return (
        <div className="lm-card-ring">
          <Ring value={uptime} state={overall} />
          <dl>
            <dt>{t('period7d')}</dt>
            <dd>{percentText(item.uptime7d)}</dd>
            <dt>{t('period30d')}</dt>
            <dd>{percentText(item.uptime30d)}</dd>
          </dl>
        </div>
      )
    case 'latency': {
      const points = item.latency || []
      if (!points.length) return <p className="lm-card-note">{t('cardNoProbeLatency')}</p>
      const average = points.reduce((sum, point) => sum + point.ms, 0) / points.length
      return (
        <div className="lm-card-latency">
          <div className="figures">
            <b>{latencyText(item.latencyMs)}</b>
            <span>{t('cardAvg24h', { value: latencyText(average) })}</span>
          </div>
          <Spark points={points} now={current} />
        </div>
      )
    }
    case 'days': {
      const days = item.days || []
      const up30 = item.uptime30d
      return (
        <div className="lm-card-days">
          <div className="grid" role="img" aria-label={t('serviceLast30dStatusAria')}>
            {days.map((day) => (
              <i
                key={day.from}
                data-state={day.state || 'none'}
                title={
                  dayText(day.from, lang) +
                  ' · ' +
                  (day.uptime == null ? t('noData') : t('cardUptimeLabel', { value: percentText(day.uptime) }))
                }
              />
            ))}
          </div>
          <span>{t('cardUptime30d', { value: percentText(up30) })}</span>
        </div>
      )
    }
    case 'number': {
      const probed = item.latencyMs != null
      return (
        <div className="lm-card-number" data-state={overall}>
          <b>{probed ? latencyText(item.latencyMs) : percentText(uptime)}</b>
          <span>
            {probed ? t('cardLatencyNow5m') : t('statUptime24h')} · {healthLabel(overall, t) || t('noData')}
          </span>
        </div>
      )
    }
    case 'gauge':
      return (
        <div className="lm-card-gauge">
          <SemiGauge value={uptime} state={overall} />
          <div className="lm-card-gauge-meta">
            <span>
              <small>{t('period7d')}</small>
              <b>{percentText(item.uptime7d)}</b>
            </span>
            <span>
              <small>{t('period30d')}</small>
              <b>{percentText(item.uptime30d)}</b>
            </span>
            <span>
              <small>{t('cardLatencyShort')}</small>
              <b>{item.latencyMs != null ? latencyText(item.latencyMs) : '—'}</b>
            </span>
          </div>
        </div>
      )
    case 'sla': {
      const target = 99.9
      const use30 = item.uptime30d != null
      const actual = use30 ? item.uptime30d! : uptime
      const periodMins = use30 ? 30 * 24 * 60 : 24 * 60
      const budgetMins = periodMins * ((100 - target) / 100)
      const usedMins = actual == null ? 0 : Math.max(0, periodMins * ((100 - actual) / 100))
      const remainPct = actual == null ? 100 : Math.max(0, Math.min(100, ((budgetMins - usedMins) / budgetMins) * 100))
      const tone =
        actual == null ? 'none' : actual >= target ? (remainPct < 30 ? 'warn' : 'up') : 'down'
      const formatMins = (m: number) =>
        m < 1
          ? t('vw_serviceSlaUnitValue', { value: Math.round(m * 60), unit: t('unitSec') })
          : m < 60
            ? t('vw_serviceSlaUnitValue', { value: m.toFixed(1), unit: t('unitMin') })
            : t('vw_serviceSlaUnitValue', { value: (m / 60).toFixed(1), unit: t('unitHour') })
      return (
        <div className="lm-card-sla" data-tone={tone}>
          <div className="lm-card-sla-top">
            <div>
              <b>{percentText(actual)}</b>
              <small>
                {use30 ? t('period30d') : t('period24h')} · {t('slaTarget', { target })}
              </small>
            </div>
            <span className="lm-sla-pill" data-tone={tone}>
              {actual == null
                ? t('slaPending')
                : tone === 'down'
                  ? t('slaOverBudget')
                  : tone === 'warn'
                    ? t('slaLowBudget')
                    : t('slaMet')}
            </span>
          </div>
          <div className="lm-sla-bar" aria-label={t('slaRemainAria', { pct: remainPct.toFixed(0) })}>
            <i style={{ width: remainPct + '%' }} />
          </div>
          <div className="lm-card-sla-foot">
            <span>
              {t('slaRemainLine', {
                pct: actual == null ? '—' : `${remainPct.toFixed(0)}%`,
                total: formatMins(budgetMins),
              })}
            </span>
            <span>{t('slaDowntimeEst', { time: actual == null ? '—' : formatMins(usedMins) })}</span>
          </div>
        </div>
      )
    }
    case 'percentiles': {
      const points = item.latency || []
      if (!points.length || !pctStats) return <p className="lm-card-note">{t('cardNoProbePercentiles')}</p>
      const { p50, p95, peak } = pctStats
      return (
        <div className="lm-card-pct">
          <div className="lm-pct-grid">
            <span>
              <small>{t('cardLatencyCurrent')}</small>
              <b>{latencyText(item.latencyMs)}</b>
            </span>
            <span>
              <small>P50</small>
              <b>{latencyText(p50)}</b>
            </span>
            <span>
              <small>P95</small>
              <b>{latencyText(p95)}</b>
            </span>
            <span>
              <small>{t('cardLatencyPeak')}</small>
              <b>{latencyText(peak)}</b>
            </span>
          </div>
          <Spark points={points} now={current} showAverage />
        </div>
      )
    }
    case 'compact':
      return (
        <div className="lm-card-compact">
          <Dot state={overall} />
          <UptimePill value={uptime} state={overall} />
          <span className="lm-card-compact-lat">
            {item.latencyMs != null ? latencyText(item.latencyMs) : healthLabel(overall, t)}
          </span>
          <span className="lm-card-compact-sub">{lineText(item, lang, t)}</span>
        </div>
      )
    case 'ssl': {
      const endpoint = item.entry || item.url || item.watching[0] || ''
      const isHttps = /https:\/\//i.test(endpoint) || item.certExpiresAt != null
      const daysLeft =
        item.certExpiresAt != null ? Math.ceil((item.certExpiresAt - current) / (24 * 3600 * 1000)) : null
      const ratio = daysLeft == null ? 0 : Math.max(0, Math.min(100, (daysLeft / 90) * 100))
      const certTone =
        daysLeft == null ? 'none' : daysLeft <= 7 ? 'down' : daysLeft <= 21 ? 'warn' : 'up'
      const certDate =
        item.certExpiresAt != null
          ? new Date(item.certExpiresAt).toLocaleDateString(getLocaleOption(lang).intlLocale)
          : ''
      return (
        <div className="lm-card-ssl">
          <div className="lm-card-ssl-top">
            <span className="lm-ssl-badge" data-https={isHttps || undefined}>
              <Glyph name={isHttps ? 'lock' : 'globe'} size={13} />
              {isHttps ? 'HTTPS / TLS' : kindLabel(item.kind, t)}
            </span>
            <UptimePill value={uptime} state={overall} />
            {item.latencyMs != null && <span className="small muted">{latencyText(item.latencyMs)}</span>}
          </div>
          {daysLeft != null ? (
            <>
              <div className="lm-ssl-days" data-tone={certTone}>
                <b>{daysLeft <= 0 ? t('certExpired') : t('certDaysLeft', { days: daysLeft })}</b>
                <small>{t('certExpiresOn', { date: certDate })}</small>
              </div>
              <div className="lm-sla-bar" data-tone={certTone}>
                <i style={{ width: ratio + '%' }} />
              </div>
            </>
          ) : (
            <div className="lm-ssl-note">
              <span>{endpoint ? localizeWatchingList([endpoint], lang, t)[0] : lineText(item, lang, t)}</span>
              <small>{isHttps ? t('certClickHint') : checked(item, current, lang, t)}</small>
            </div>
          )}
        </div>
      )
    }
  }
  if (item.kind === 'job') {
    return (
      <div className="lm-card-job">
        <div className="line">
          {item.job ? (
            <JobStatusBadge status={item.job.status} />
          ) : (
            <UptimePill value={uptime} state={overall} />
          )}
          {item.job?.date && <span className="lm-muted lm-small">{item.job.date}</span>}
        </div>
        <p className="sub" data-state={overall}>
          {localizeReason(ownIssue(item), lang, t) || <JobBriefText brief={item.job} />}
        </p>
        <div className="meta">
          <span>{localizeWatchingList(item.watching, lang, t).join(' · ')}</span>
        </div>
      </div>
    )
  }
  return (
    <div className="lm-card-pulse">
      <div className="line">
        <UptimePill value={uptime} state={overall} />
        <span className="sub" data-state={overall}>
          {lineText(item, lang, t)}
        </span>
      </div>
      <Beats
        slots={pulseSlots}
        liveState={overall}
        label={t('serviceLast24hLabel', { name: item.name })}
      />
      <div className="meta">
        <span>{latencyText(item.latencyMs)}</span>
        <span>{checked(item, current, lang, t)}</span>
      </div>
    </div>
  )
}

function StylePicker({
  value,
  pick,
  more,
}: {
  value: CardStyle
  pick: (style: CardStyle) => void
  more: () => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<ActionMenuPos | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const next = placeActionMenu(triggerRef.current)
    setPos((prev) =>
      prev && prev.left === next.left && prev.top === next.top && prev.bottom === next.bottom ? prev : next,
    )
  }, [open])

  const hasPos = pos !== null
  useEffect(() => {
    if (!open || !hasPos) return
    const checked = popRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')
    const first = checked ?? popRef.current?.querySelector<HTMLElement>('button:not([disabled])')
    first?.focus({ preventScroll: true })
  }, [open, hasPos])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (box.current?.contains(target) || popRef.current?.contains(target)) return
      setOpen(false)
    }
    const closeMenu = () => setOpen(false)
    const key = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented) return
      if (document.querySelector('.palette-backdrop, .lm-admin, .lm-select-pop')) {
        return
      }
      const openDialogs = document.querySelectorAll('dialog[open]')
      if (openDialogs.length > 0) {
        const ownDialog = box.current?.closest('dialog[open]') ?? null
        if (!ownDialog || openDialogs[openDialogs.length - 1] !== ownDialog) return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
        return
      }
      if (event.key === 'Tab') {
        triggerRef.current?.focus({ preventScroll: true })
        setOpen(false)
      }
    }
    const sync = (event?: Event) => {
      if (event?.target instanceof Node && popRef.current?.contains(event.target)) return
      if (!triggerRef.current) return
      const next = placeActionMenu(triggerRef.current)
      setPos((prev) =>
        prev && prev.left === next.left && prev.top === next.top && prev.bottom === next.bottom ? prev : next,
      )
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('mousedown', outside)
    document.addEventListener('focusin', outside)
    window.addEventListener('hashchange', closeMenu)
    window.addEventListener('keydown', key)
    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('lgmon-vv', sync)
    window.addEventListener('scroll', sync, { passive: true, capture: true })
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('hashchange', closeMenu)
      window.removeEventListener('keydown', key)
      window.removeEventListener('resize', sync)
      window.removeEventListener('lgmon-vv', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [open])

  const portalRoot =
    typeof document !== 'undefined'
      ? (box.current?.closest('dialog[open]') as HTMLElement | null) ??
        (document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body)
      : null

  return (
    <div className="lm-menu lm-card-style" ref={box}>
      <button
        ref={triggerRef}
        type="button"
        className="lm-btn ghost small icon"
        aria-label={t('cardStyleChange')}
        title={t('cardStyleTitle', { style: styleName(value, t) })}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
      >
        <Glyph name="cards" size={15} />
      </button>
      {open &&
        pos &&
        portalRoot &&
        createPortal(
          <div
            ref={popRef}
            className="lm-menu-list"
            role="menu"
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
            onClick={(event) => {
              event.stopPropagation()
              setOpen(false)
            }}
            onKeyDown={(event) => {
              const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])')]
              if (!items.length) return
              const idx = items.indexOf(document.activeElement as HTMLElement)
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                items[(idx + 1) % items.length]?.focus({ preventScroll: true })
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                items[(idx - 1 + items.length) % items.length]?.focus({ preventScroll: true })
              } else if (event.key === 'Home') {
                event.preventDefault()
                items[0]?.focus({ preventScroll: true })
              } else if (event.key === 'End') {
                event.preventDefault()
                items[items.length - 1]?.focus({ preventScroll: true })
              }
            }}
          >
            {cardStyles.map((style) => (
              <button
                key={style.id}
                type="button"
                role="menuitemradio"
                aria-checked={style.id === value}
                onClick={() => pick(style.id)}
              >
                <Glyph name={style.id === value ? 'check' : 'cards'} size={15} />
                {styleName(style.id, t)}
              </button>
            ))}
            <button type="button" role="menuitem" onClick={more}>
              <Glyph name="eye" size={15} />
              {t('cardStyleSeeAll')}
            </button>
          </div>,
          portalRoot,
        )}
    </div>
  )
}

const foldKey = 'lgmon-card-kids'
let foldCache: Record<string, boolean> | null = null
let foldStorageBound = false

function bindFoldStorageListener() {
  if (foldStorageBound || typeof window === 'undefined') return
  foldStorageBound = true
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === foldKey) {
      foldCache = null
    }
  })
}

export function resetCardFoldCacheForTest() {
  foldCache = null
}

function readFolds(): Record<string, boolean> {
  bindFoldStorageListener()
  if (foldCache !== null) return foldCache
  try {
    const parsed = JSON.parse(localStorage.getItem(foldKey) || '{}')
    foldCache = parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {}
  } catch {
    foldCache = {}
  }
  return foldCache
}

function writeFold(id: string, nextOpen: boolean) {
  const next = { ...readFolds(), [id]: nextOpen }
  foldCache = next
  try {
    localStorage.setItem(foldKey, JSON.stringify(next))
  } catch {
    // A window without storage still folds until it closes.
  }
}

/*
 * A card's sub-services fold into one low strip: a segment per part coloured by its state and a one-line summary,
 * so cards with and without parts sit level. Open, they are the chips; failing parts show even when folded.
 */
function SubServices({ id, below, href }: { id: string; below: Monitor[]; href?: (id: string) => string }) {
  const { lang, t } = useI18n()
  const [open, setOpen] = useState(() => !!readFolds()[id])
  const failing = below.filter((child) => child.state === 'down')
  const paused = below.filter((child) => child.state === 'paused')
  const waiting = below.filter((child) => !['up', 'down', 'paused'].includes(child.state))
  const toggle = () => {
    const next = !open
    setOpen(next)
    writeFold(id, next)
  }
  const chips = (items: Monitor[]) => (
    <div className="lm-chips" aria-label={t('statChildren')}>
      {items.map((child) => (
        <a
          className="lm-chip"
          key={child.id}
          href={href?.(child.id)}
          title={localizeWatchingList(child.watching, lang, t).join(' · ')}
        >
          <Dot state={child.state} />
          <span>{child.name}</span>
        </a>
      ))}
    </div>
  )
  return (
    <div className="lm-kids" data-open={open || undefined}>
      <button
        className="lm-kids-bar"
        aria-expanded={open}
        aria-label={t(open ? 'cardCollapseChildren' : 'cardExpandChildren')}
        onClick={toggle}
      >
        <span className="lm-kids-strip" aria-hidden="true">
          {below.slice(0, 24).map((child) => (
            <i key={child.id} data-state={child.state} />
          ))}
          {below.length > 24 && <em className="lm-kids-more">+{below.length - 24}</em>}
        </span>
        <span className="lm-kids-text">
          {t('boardSubServicesCount', { count: below.length })}
          {failing.length ? (
            <b>{t('cardChildrenDown', { count: failing.length })}</b>
          ) : waiting.length ? (
            <em>{t('cardChildrenNoData', { count: waiting.length })}</em>
          ) : paused.length === below.length ? (
            <em>{t('cardChildrenAllPaused')}</em>
          ) : paused.length ? (
            <em>{t('cardChildrenPaused', { count: paused.length })}</em>
          ) : (
            <em>{t('cardChildrenAllUp')}</em>
          )}
        </span>
        <Glyph name="chevron" size={13} />
      </button>
      {open ? chips(below) : failing.length > 0 && chips(failing)}
    </div>
  )
}

const EMPTY_MONITORS: Monitor[] = []

function useSafeAppNow(): () => number {
  try {
    return useApp().now
  } catch {
    return Date.now
  }
}

/* Fallback mounted only when a standalone caller omits the `now` prop (keeps `memo(ServiceCard)` off AppContext in boards). */
function BodyWithAppNow({ item, style }: { item: Monitor; style: CardStyle }) {
  const now = useSafeAppNow()
  return <Body item={item} style={style} now={now} />
}

export const ServiceCard = memo(function ServiceCard({
  item,
  below = EMPTY_MONITORS,
  style,
  pick,
  more,
  sample = false,
  onTogglePause,
  pauseBusyId,
  now,
}: {
  item: Monitor
  below?: Monitor[]
  style: CardStyle
  pick?: (id: string, style: CardStyle) => void
  more?: () => void
  sample?: boolean
  onTogglePause?: (item: Monitor) => void
  pauseBusyId?: string
  now?: () => number
}) {
  const { t } = useI18n()
  const href = useMonitorHref()
  const overall = item.state
  const name: ReactNode = sample ? item.name : <a href={href(item.id)}>{item.name}</a>
  const onCardClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (sample) return
    const target = event.target as HTMLElement | null
    if (!target || !event.currentTarget.contains(target)) return
    if (target.closest('a, button, input, select, .lm-menu, .lm-menu-list, .lm-kids')) return
    window.location.hash = href(item.id)
  }
  const onPickStyle = useCallback(
    (next: CardStyle) => {
      pick?.(item.id, next)
    },
    [pick, item.id],
  )
  return (
    <article
      className="lm-card"
      data-style={style}
      data-overall={overall}
      data-clickable={!sample || undefined}
      role={sample ? undefined : 'listitem'}
      aria-label={item.name}
      onClick={onCardClick}
    >
      <header className="lm-card-head">
        <RoleIcon
          role={roleOf(item)}
          size={24}
          title={roleLabel(roleOf(item), t) + ' · ' + kindLabel(item.kind, t)}
        />
        <strong>{name}</strong>
        {!sample && <EntryLink href={item.entry} name={item.name} />}
        {!sample && onTogglePause && (
          <button
            type="button"
            className="lm-btn ghost small icon lm-card-pause"
            data-paused={isMonitorPaused(item) || undefined}
            disabled={pauseBusyId === item.id}
            aria-pressed={isMonitorPaused(item)}
            aria-label={t(isMonitorPaused(item) ? 'monitorResumeAria' : 'monitorPauseAria', { name: item.name })}
            title={t(isMonitorPaused(item) ? 'monitorResumeBtn' : 'monitorPauseBtn')}
            onClick={(event) => {
              event.stopPropagation()
              onTogglePause(item)
            }}
          >
            <Glyph name={isMonitorPaused(item) ? 'play' : 'pause'} size={14} />
          </button>
        )}
        {pick && more && <StylePicker value={style} pick={onPickStyle} more={more} />}
      </header>
      {now ? <Body item={item} style={style} now={now} /> : <BodyWithAppNow item={item} style={style} />}
      {below.length > 0 && <SubServices id={item.id} below={below} href={sample ? undefined : href} />}
    </article>
  )
})

/* An empty card style means the service follows the board's default again. */
export type StyleChoice = { cardStyle?: CardStyle; cards?: Record<string, CardStyle | ''> }
