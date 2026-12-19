/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { copyTextFallback } from './export'
import { useI18n } from './i18n'
import type { Lang, Translate } from './i18n'
import type { IconName } from './ui'
import type { Scope } from './types'

export function canConfigure(scope: Scope) {
  return scope === 'config' || scope === 'admin'
}

export function useCopy() {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = (text: string) => {
    const done = () => {
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1600)
    }
    const fallback = () => {
      if (copyTextFallback(text)) done()
    }
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fallback)
    else fallback()
  }
  return { copied, copy }
}

export function CopyBox({ text, prose = false, label }: { text: string; prose?: boolean; label?: string }) {
  const { copied, copy } = useCopy()
  const { t } = useI18n()
  return (
    <div className={'copy-box' + (prose ? ' prose' : '')} aria-label={label}>
      {text}
      <button type="button" onClick={() => copy(text)}>
        {copied ? t('copied') : t('copy')}
      </button>
    </div>
  )
}

const boardIcons: Record<string, IconName> = {
  pulse: 'pulse',
  server: 'server',
  globe: 'globe',
  cpu: 'cpu',
  database: 'database',
  shield: 'shield',
  bell: 'bell',
  layers: 'layers',
  rocket: 'rocket',
  terminal: 'terminal',
}
export function boardIcon(name?: string): IconName {
  return (name && boardIcons[name]) || 'pulse'
}

export const themeNames: Record<string, string> = {
  aurora: '极光',
  midnight: '午夜',
  terminal: '终端',
  sunset: '落日',
  ocean: '深海',
  forest: '森林',
  paper: '纸张',
}

export const panelTypeNames: Record<string, string> = {
  stat: '数字',
  gauge: '仪表',
  trend: '趋势',
  line: '折线',
  area: '面积',
  bar: '柱状',
  toplist: '排行',
  pie: '环图',
  status_grid: '状态格',
  timeline: '时间线',
  table: '表格',
  alerts: '告警',
  log: '日志',
  heatmap: '热力图',
  uptime_bar: '可用率条',
  sla: 'SLA 预算',
  markdown: '说明文档',
}

/* A thumbnail of a board drawn from its real cards, so a page is recognisable before it is opened. */
export function LayoutPreview({ layout }: { layout?: { type: string; width: number }[] }) {
  const cells = (layout || []).slice(0, 18)
  const tall = (type: string) =>
    ['line', 'area', 'bar', 'timeline', 'table', 'log', 'alerts', 'status_grid', 'heatmap', 'uptime_bar', 'markdown'].includes(type) ? 2 : 1
  return (
    <div className="layout-preview" aria-hidden="true">
      {cells.length ? (
        cells.map((cell, index) => (
          <i
            key={index}
            className={'lp-' + cell.type}
            style={{
              gridColumn: 'span ' + Math.max(1, Math.min(12, cell.width)),
              gridRow: 'span ' + tall(cell.type),
            }}
          >
            <b />
          </i>
        ))
      ) : (
        <i className="lp-html" style={{ gridColumn: 'span 12', gridRow: 'span 3' }}>
          <b />
        </i>
      )}
    </div>
  )
}

/* 48 half-hour slots over the last day, newest on the right. */
export function Heartbeat({ beats, size = 'md' }: { beats: string[]; size?: 'sm' | 'md' }) {
  const { t, lang } = useI18n()
  const shown = size === 'sm' ? beats.slice(-24) : beats
  const labels: Record<string, string> = {
    up: t('up'),
    down: t('down'),
    unknown: t('unknown'),
    '': t('noData'),
  }
  return (
    <div
      className={'heartbeat ' + size}
      role="img"
      aria-label={
        lang === 'en'
          ? `Last ${size === 'sm' ? 12 : 24} hours status`
          : '最近 ' + (size === 'sm' ? 12 : 24) + ' 小时状态'
      }
    >
      {shown.map((beat, index) => (
        <i key={index} className={'hb-' + (beat || 'none')} title={labels[beat] || beat} />
      ))}
    </div>
  )
}

export function nowMs(): number {
  return Date.now()
}

export function stateName(state: string, lang: Lang = 'zh', t?: Translate) {
  if (t) return state === 'up' ? t('up') : state === 'down' ? t('down') : state === 'paused' ? t('healthPaused') : t('unknown')
  if (lang === 'en') return state === 'up' ? 'Up' : state === 'down' ? 'Down' : state === 'paused' ? 'Paused' : 'Unknown'
  return state === 'up' ? '正常' : state === 'down' ? '异常' : state === 'paused' ? '已暂停' : '未知'
}
export function ago(ts: number, now: number, lang: Lang = 'zh', t?: Translate) {
  if (!ts) return t ? t('agoNever') : lang === 'en' ? 'Never' : '暂无'
  const seconds = Math.max(0, Math.round((now - ts) / 1000))
  if (t) {
    if (seconds < 5) return t('agoJustNow')
    if (seconds < 60) return t('agoSeconds', { n: seconds })
    if (seconds < 3600) return t('agoMinutes', { n: Math.floor(seconds / 60) })
    if (seconds < 86400) return t('agoHours', { n: Math.floor(seconds / 3600) })
    return t('agoDays', { n: Math.floor(seconds / 86400) })
  }
  if (lang === 'en') {
    if (seconds < 5) return 'just now'
    if (seconds < 60) return seconds + 's ago'
    if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago'
    if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago'
    return Math.floor(seconds / 86400) + 'd ago'
  }
  if (seconds < 5) return '刚刚'
  if (seconds < 60) return seconds + ' 秒前'
  if (seconds < 3600) return Math.floor(seconds / 60) + ' 分钟前'
  if (seconds < 86400) return Math.floor(seconds / 3600) + ' 小时前'
  return Math.floor(seconds / 86400) + ' 天前'
}

export function SectionTitle({
  title,
  count,
  children,
}: {
  title: string
  count?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="section-title">
      <h2>{title}</h2>
      {count != null && <span className="count">{count}</span>}
      {children}
    </div>
  )
}

/* What to say to an agent; shown wherever the page itself lacks the permission to act. */
export function AskAgent({ prompt, note }: { prompt: string; note?: string }) {
  return (
    <div>
      <p className="muted small">{note || '把这句话交给已接入的 Agent，它会替你完成：'}</p>
      <CopyBox text={prompt} prose />
      <p className="muted small" style={{ marginTop: 10 }}>
        还没接入 Agent？<a href="#/connect">一分钟接好</a>
      </p>
    </div>
  )
}
