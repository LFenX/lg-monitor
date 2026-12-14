/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useMonitorHref } from './shared'
import { memo, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { Glyph, kindName } from './glyphs'
import { JobBriefText, JobStatusBadge } from './Job'
import { RoleIcon, roleOf, roles } from './roles'
import { ago } from './kit'
import { useApp } from './state'
import { isIMEEvent } from './viewport'
import {
  Beats,
  Dot,
  EntryLink,
  UptimePill,
  dayText,
  healthText,
  ownIssue,
  latencyText,
  percentText,
  rowSlots,
} from './status'
import type { BoardView, CardStyle, Health, Monitor } from './types'

/*
 * A service in the card view takes one of six looks. Each says what it is for, so people pick by need rather
 * than by taste alone; the board has a default and any service can have its own.
 */

export const cardStyles: { id: CardStyle; name: string; use: string }[] = [
  { id: 'pulse', name: '心跳', use: '可用率、24 小时心跳和响应时间都在。适合网站和接口，默认就是它。' },
  { id: 'minimal', name: '极简', use: '一个大状态点和一句话。适合只关心“在不在”的后台服务。' },
  { id: 'ring', name: '可用率环', use: '24 小时可用率的圆环，旁边是 7 天和 30 天。适合在意稳定性的服务。' },
  { id: 'latency', name: '响应曲线', use: '最近 24 小时的响应时间曲线和当前值，支持悬停读数。适合关心快慢的网站和接口。' },
  { id: 'days', name: '30 天', use: '30 个日格，一格一天。适合每天跑一次的计划任务。' },
  {
    id: 'number',
    name: '大数字',
    use: '只放一个大数：有响应时间时显示当前响应，否则显示可用率。适合挂在屏幕上远看。',
  },
  {
    id: 'gauge',
    name: '仪表盘',
    use: '半圆仪表弧线与 99% 参考刻度，配 7 天可用率与延迟。适合大屏总览核心服务。',
  },
  {
    id: 'sla',
    name: 'SLA 预算',
    use: '以 99.9% 为目标计算错误预算余额与折算停机时长。适合对稳定性有 SLA 承诺的服务。',
  },
  {
    id: 'percentiles',
    name: '延迟分位',
    use: '同时展示当前、P50、P95 与峰值响应，附带均值参考线曲线。适合 API 性能监控。',
  },
  {
    id: 'compact',
    name: '紧凑徽章',
    use: '极低高度单行摘要卡片，适合同屏摆放几十个微服务或端口。',
  },
  {
    id: 'ssl',
    name: '端点与证书',
    use: '突出 HTTPS 证书到期倒计时进度条与协议健康状态。适合公网网站与网关。',
  },
]
export const styleName = (style: CardStyle) => cardStyles.find((item) => item.id === style)?.name || style

export function styleOf(board: Pick<BoardView, 'cardStyle' | 'cards'> | undefined, id: string): CardStyle {
  return board?.cards?.[id] || board?.cardStyle || 'pulse'
}

function lineText(item: Monitor) {
  const host = item.hosts[0]
  const issue = ownIssue(item)
  if (issue) return issue
  if (item.state === 'down') return host?.reason || '检测失败'
  if (item.state === 'unknown') return host?.reason || '等待第一次检查'
  return item.watching.join(' · ')
}

function checked(item: Monitor, now: number) {
  return item.hosts[0]?.ts ? ago(item.hosts[0].ts, now) + '检查' : '等待检查'
}

function Ring({ value, state }: { value: number | null | undefined; state: Health }) {
  const radius = 34,
    length = 2 * Math.PI * radius
  const shown = value == null ? 0 : Math.max(0, Math.min(100, value))
  return (
    <svg
      className="lm-ring"
      viewBox="0 0 84 84"
      role="img"
      aria-label={'24 小时可用率 ' + percentText(value)}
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

function Spark({
  points,
  now,
  showAverage = false,
}: {
  points: { ts: number; ms: number }[]
  now: number
  showAverage?: boolean
}) {
  const clipId = 'spark-' + useId().replace(/[^a-zA-Z0-9_-]/g, '_')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const width = 260,
    height = 56,
    from = now - 24 * 3600 * 1000
  let maxMs = 1
  for (let i = 0; i < points.length; i++) {
    if (points[i].ms > maxMs) maxMs = points[i].ms
  }
  const top = maxMs * 1.2
  const x = (ts: number) => Math.max(0, Math.min(width, ((ts - from) / Math.max(1, now - from)) * width))
  const y = (ms: number) => Math.max(3, Math.min(height - 3, height - (ms / top) * (height - 6)))
  const avg = points.reduce((sum, p) => sum + p.ms, 0) / Math.max(1, points.length)
  const active = hoverIdx != null && points[hoverIdx] ? points[hoverIdx] : null

  if (points.length === 1) {
    const px = x(points[0].ts)
    const py = y(points[0].ms)
    return (
      <div className="lm-spark-wrap">
        <svg className="lm-spark" viewBox={'0 0 ' + width + ' ' + height} role="img" aria-label="最近 24 小时响应时间">
          <line x1={0} x2={width} y1={py} y2={py} className="line" strokeDasharray="4 4" opacity="0.45" />
          <circle cx={px} cy={py} r={3.5} fill="var(--up-ink)" />
        </svg>
      </div>
    )
  }

  const line = points
    .map((point, index) => (index ? 'L' : 'M') + x(point.ts).toFixed(1) + ' ' + y(point.ms).toFixed(1))
    .join(' ')
  const area =
    line +
    ' L' +
    x(points[points.length - 1].ts).toFixed(1) +
    ' ' +
    height +
    ' L' +
    x(points[0].ts).toFixed(1) +
    ' ' +
    height +
    ' Z'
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
        aria-label="最近 24 小时响应时间"
        onMouseMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          if (!rect.width) return
          const ts = from + ((event.clientX - rect.left) / rect.width) * (now - from)
          let best = 0
          for (let i = 1; i < points.length; i++) {
            if (Math.abs(points[i].ts - ts) < Math.abs(points[best].ts - ts)) best = i
          }
          setHoverIdx(best)
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x="0" y="0" width={width} height={height} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          {showAverage && (
            <line
              x1={0}
              x2={width}
              y1={y(avg)}
              y2={y(avg)}
              stroke="var(--muted)"
              strokeOpacity="0.4"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <path d={area} className="area" />
          <path d={line} className="line" vectorEffect="non-scaling-stroke" />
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
            />
          )}
        </g>
      </svg>
    </div>
  )
}

function SemiGauge({ value, state }: { value: number | null | undefined; state: Health }) {
  const shown = value == null ? 0 : Math.max(0, Math.min(100, value))
  const r = 64
  const arcLen = Math.PI * r
  const angle99 = Math.PI * (1 - 0.99)
  const tx = 80 + Math.cos(angle99) * r
  const ty = 78 - Math.sin(angle99) * r
  return (
    <svg className="lm-semi-gauge" viewBox="0 0 160 92" role="img" aria-label={'可用率 ' + percentText(value)}>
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
        24 小时可用率
      </text>
    </svg>
  )
}

function Body({ item, style }: { item: Monitor; style: CardStyle }) {
  const { now } = useApp()
  const current = now()
  const { state: overall, uptime, beatSlots: slots } = item
  switch (style) {
    case 'minimal':
      return (
        <div className="lm-card-minimal">
          <span className="lm-orb" data-state={overall} />
          <div>
            <b>{healthText[overall] || '无数据'}</b>
            <span>{lineText(item)}</span>
          </div>
        </div>
      )
    case 'ring':
      return (
        <div className="lm-card-ring">
          <Ring value={uptime} state={overall} />
          <dl>
            <dt>7 天</dt>
            <dd>{percentText(item.uptime7d)}</dd>
            <dt>30 天</dt>
            <dd>{percentText(item.uptime30d)}</dd>
          </dl>
        </div>
      )
    case 'latency': {
      const points = item.latency || []
      if (!points.length)
        return (
          <p className="lm-card-note">这个服务没有网络探测，所以没有响应时间。换成“心跳”或“极简”更合适。</p>
        )
      const average = points.reduce((sum, point) => sum + point.ms, 0) / points.length
      return (
        <div className="lm-card-latency">
          <div className="figures">
            <b>{latencyText(item.latencyMs)}</b>
            <span>24 小时平均 {latencyText(average)}</span>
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
          <div className="grid" role="img" aria-label="最近 30 天状态">
            {days.map((day) => (
              <i
                key={day.from}
                data-state={day.state || 'none'}
                title={
                  dayText(day.from) +
                  ' · ' +
                  (day.uptime == null ? '无数据' : '可用率 ' + percentText(day.uptime))
                }
              />
            ))}
          </div>
          <span>30 天可用率 {percentText(up30)}</span>
        </div>
      )
    }
    case 'number': {
      const probed = item.latencyMs != null
      return (
        <div className="lm-card-number" data-state={overall}>
          <b>{probed ? latencyText(item.latencyMs) : percentText(uptime)}</b>
          <span>
            {probed ? '当前响应（最近 5 分钟）' : '24 小时可用率'} · {healthText[overall] || '无数据'}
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
              <small>7 天</small>
              <b>{percentText(item.uptime7d)}</b>
            </span>
            <span>
              <small>30 天</small>
              <b>{percentText(item.uptime30d)}</b>
            </span>
            <span>
              <small>响应</small>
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
        m < 1 ? `${Math.round(m * 60)} 秒` : m < 60 ? `${m.toFixed(1)} 分钟` : `${(m / 60).toFixed(1)} 小时`
      return (
        <div className="lm-card-sla" data-tone={tone}>
          <div className="lm-card-sla-top">
            <div>
              <b>{percentText(actual)}</b>
              <small>
                {use30 ? '30 天' : '24 小时'} · 目标 {target}%
              </small>
            </div>
            <span className="lm-sla-pill" data-tone={tone}>
              {actual == null ? '待统计' : tone === 'down' ? '预算超支' : tone === 'warn' ? '余量紧张' : 'SLA 达标'}
            </span>
          </div>
          <div className="lm-sla-bar" aria-label={`剩余错误预算 ${remainPct.toFixed(0)}%`}>
            <i style={{ width: remainPct + '%' }} />
          </div>
          <div className="lm-card-sla-foot">
            <span>
              剩余预算 {actual == null ? '—' : `${remainPct.toFixed(0)}%`}（总额 {formatMins(budgetMins)}）
            </span>
            <span>估算停机 {actual == null ? '—' : formatMins(usedMins)}</span>
          </div>
        </div>
      )
    }
    case 'percentiles': {
      const points = item.latency || []
      if (!points.length)
        return (
          <p className="lm-card-note">这个服务没有网络探测，无法统计延迟分位。建议改用“心跳”或“SLA 预算”。</p>
        )
      const sorted = points.map((p) => p.ms).sort((a, b) => a - b)
      const p50 = calcPercentile(sorted, 50)
      const p95 = calcPercentile(sorted, 95)
      const peak = sorted[sorted.length - 1]
      return (
        <div className="lm-card-pct">
          <div className="lm-pct-grid">
            <span>
              <small>当前</small>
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
              <small>峰值</small>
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
            {item.latencyMs != null ? latencyText(item.latencyMs) : healthText[overall]}
          </span>
          <span className="lm-card-compact-sub">{lineText(item)}</span>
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
      return (
        <div className="lm-card-ssl">
          <div className="lm-card-ssl-top">
            <span className="lm-ssl-badge" data-https={isHttps || undefined}>
              <Glyph name={isHttps ? 'lock' : 'globe'} size={13} />
              {isHttps ? 'HTTPS / TLS' : kindName[item.kind]}
            </span>
            <UptimePill value={uptime} state={overall} />
            {item.latencyMs != null && <span className="small muted">{latencyText(item.latencyMs)}</span>}
          </div>
          {daysLeft != null ? (
            <>
              <div className="lm-ssl-days" data-tone={certTone}>
                <b>{daysLeft <= 0 ? '证书已过期' : `剩余 ${daysLeft} 天`}</b>
                <small>{new Date(item.certExpiresAt!).toLocaleDateString()} 到期</small>
              </div>
              <div className="lm-sla-bar" data-tone={certTone}>
                <i style={{ width: ratio + '%' }} />
              </div>
            </>
          ) : (
            <div className="lm-ssl-note">
              <span>{endpoint || lineText(item)}</span>
              <small>{isHttps ? '点击卡片查看证书到期详情' : checked(item, current)}</small>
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
          {ownIssue(item) || <JobBriefText brief={item.job} />}
        </p>
        <div className="meta">
          <span>{item.watching.join(' · ')}</span>
        </div>
      </div>
    )
  }
  return (
    <div className="lm-card-pulse">
      <div className="line">
        <UptimePill value={uptime} state={overall} />
        <span className="sub" data-state={overall}>
          {lineText(item)}
        </span>
      </div>
      <Beats
        slots={rowSlots(item.beats, current, slots)}
        liveState={overall}
        label={item.name + ' 最近 24 小时'}
      />
      <div className="meta">
        <span>{latencyText(item.latencyMs)}</span>
        <span>{checked(item, current)}</span>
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
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => !box.current?.contains(event.target as Node) && setOpen(false)
    const key = (event: KeyboardEvent) => !isIMEEvent(event) && event.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('mousedown', outside)
    window.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('mousedown', outside)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div className="lm-menu lm-card-style" ref={box}>
      <button
        className="lm-btn ghost small icon"
        aria-label="换卡片样式"
        title={'卡片样式：' + styleName(value)}
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
      >
        <Glyph name="cards" size={15} />
      </button>
      {open && (
        <div className="lm-menu-list" role="menu" onClick={() => setOpen(false)}>
          {cardStyles.map((style) => (
            <button
              key={style.id}
              role="menuitemradio"
              aria-checked={style.id === value}
              onClick={() => pick(style.id)}
            >
              <Glyph name={style.id === value ? 'check' : 'cards'} size={15} />
              {style.name}
            </button>
          ))}
          <button onClick={more}>
            <Glyph name="eye" size={15} />
            看全部样式…
          </button>
        </div>
      )}
    </div>
  )
}

const foldKey = 'lgmon-card-kids'

function readFolds(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(foldKey) || '{}') as Record<string, boolean>
  } catch {
    return {}
  }
}

/*
 * A card's sub-services fold into one low strip: a segment per part coloured by its state and a one-line summary,
 * so cards with and without parts sit level. Open, they are the chips; failing parts show even when folded.
 */
function SubServices({ id, below, href }: { id: string; below: Monitor[]; href?: (id: string) => string }) {
  const [open, setOpen] = useState(() => !!readFolds()[id])
  const failing = below.filter((child) => child.state === 'down')
  const waiting = below.filter((child) => !['up', 'down'].includes(child.state))
  const toggle = () => {
    const next = !open
    setOpen(next)
    try {
      localStorage.setItem(foldKey, JSON.stringify({ ...readFolds(), [id]: next }))
    } catch {
      // A window without storage still folds until it closes.
    }
  }
  const chips = (items: Monitor[]) => (
    <div className="lm-chips" aria-label="子服务">
      {items.map((child) => (
        <a className="lm-chip" key={child.id} href={href?.(child.id)} title={child.watching.join(' · ')}>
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
        aria-label={(open ? '收起' : '展开') + '子服务'}
        onClick={toggle}
      >
        <span className="lm-kids-strip" aria-hidden="true">
          {below.slice(0, 24).map((child) => (
            <i key={child.id} data-state={child.state} />
          ))}
          {below.length > 24 && <em className="lm-kids-more">+{below.length - 24}</em>}
        </span>
        <span className="lm-kids-text">
          {below.length} 个子服务
          {failing.length ? (
            <b>{failing.length} 个异常</b>
          ) : waiting.length ? (
            <em>{waiting.length} 个无数据</em>
          ) : (
            <em>全部正常</em>
          )}
        </span>
        <Glyph name="chevron" size={13} />
      </button>
      {open ? chips(below) : failing.length > 0 && chips(failing)}
    </div>
  )
}

export const ServiceCard = memo(function ServiceCard({
  item,
  below = [],
  style,
  pick,
  more,
  sample = false,
}: {
  item: Monitor
  below?: Monitor[]
  style: CardStyle
  pick?: (id: string, style: CardStyle) => void
  more?: () => void
  sample?: boolean
}) {
  const href = useMonitorHref()
  const overall = item.state
  const name: ReactNode = sample ? item.name : <a href={href(item.id)}>{item.name}</a>
  const onCardClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (sample) return
    const target = event.target as HTMLElement | null
    if (target?.closest('a, button, input, select, .lm-menu, .lm-kids')) return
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
          title={roles[roleOf(item)].name + ' · ' + kindName[item.kind]}
        />
        <strong>{name}</strong>
        {!sample && <EntryLink href={item.entry} name={item.name} />}
        {pick && more && <StylePicker value={style} pick={onPickStyle} more={more} />}
      </header>
      <Body item={item} style={style} />
      {below.length > 0 && <SubServices id={item.id} below={below} href={sample ? undefined : href} />}
    </article>
  )
})

/* An empty card style means the service follows the board's default again. */
export type StyleChoice = { cardStyle?: CardStyle; cards?: Record<string, CardStyle | ''> }
