/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { copyTextFallback } from './export'
import { translateCached, useI18n } from './i18n'
import type { Lang, MessageKey, Translate } from './i18n'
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

export const themeNameKeys: Record<string, MessageKey> = {
  aurora: 'sh_themeAurora',
  midnight: 'sh_themeMidnight',
  terminal: 'sh_themeTerminal',
  sunset: 'sh_themeSunset',
  ocean: 'sh_themeOcean',
  forest: 'sh_themeForest',
  paper: 'sh_themePaper',
}

export function themeName(id: string, t: Translate) {
  const key = themeNameKeys[id]
  return key ? t(key) : id
}

export const panelTypeNameKeys: Record<string, MessageKey> = {
  stat: 'sh_panelStat',
  gauge: 'sh_panelGauge',
  trend: 'sh_panelTrend',
  line: 'sh_panelLine',
  area: 'sh_panelArea',
  bar: 'sh_panelBar',
  toplist: 'sh_panelToplist',
  pie: 'sh_panelPie',
  status_grid: 'sh_panelStatusGrid',
  timeline: 'sh_panelTimeline',
  table: 'sh_panelTable',
  alerts: 'sh_panelAlerts',
  log: 'sh_panelLog',
  heatmap: 'sh_panelHeatmap',
  uptime_bar: 'sh_panelUptimeBar',
  sla: 'sh_panelSla',
  markdown: 'sh_panelMarkdown',
}

export function panelTypeName(type: string, t: Translate) {
  const key = panelTypeNameKeys[type]
  return key ? t(key) : type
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
  const { t } = useI18n()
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
      aria-label={t('sh_heartbeatAria', { hours: size === 'sm' ? 12 : 24 })}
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
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  return state === 'up' ? tr('up') : state === 'down' ? tr('down') : state === 'paused' ? tr('healthPaused') : tr('unknown')
}
export function ago(ts: number, now: number, lang: Lang = 'zh', t?: Translate) {
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  if (!ts) return tr('agoNever')
  const seconds = Math.max(0, Math.round((now - ts) / 1000))
  if (seconds < 5) return tr('agoJustNow')
  if (seconds < 60) return tr('agoSeconds', { n: seconds })
  if (seconds < 3600) return tr('agoMinutes', { n: Math.floor(seconds / 60) })
  if (seconds < 86400) return tr('agoHours', { n: Math.floor(seconds / 3600) })
  return tr('agoDays', { n: Math.floor(seconds / 86400) })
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
  const { t } = useI18n()
  return (
    <div>
      <p className="muted small">{note || t('sh_askAgentNote')}</p>
      <CopyBox text={prompt} prose />
      <p className="muted small" style={{ marginTop: 10 }}>
        {t('sh_askAgentNotConnected')}<a href="#/connect">{t('sh_askAgentSetupLink')}</a>
      </p>
    </div>
  )
}
