/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { translateCached } from './i18n'
import type { Lang, Translate } from './i18n'
import { getLocaleOption } from './locales/meta'
import type { Metric, Period, Target } from './types'

export function title(targets: Target[], id: string, lang: Lang = 'zh', t?: Translate) {
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  if (id === '@eventlog') return tr('detailEventLog')
  return id ? targets.find((item) => item.id === id)?.name || id : tr('detailHostAlert')
}
export function timestamp(value?: number, lang: Lang = 'zh', t?: Translate) {
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  return value && value > 0
    ? new Date(value).toLocaleString(getLocaleOption(lang).intlLocale, { hour12: false })
    : tr('noRecords')
}
export function percent(value?: number | null, lang: Lang = 'zh', t?: Translate) {
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(1) + '%' : tr('noDataShort')
}
export function bytes(value?: number | null, lang: Lang = 'zh', t?: Translate) {
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  if (typeof value !== 'number' || !Number.isFinite(value)) return tr('noDataShort')
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let index = 0
  while (Math.abs(value) >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return value.toFixed(index ? 1 : 0) + ' ' + units[index]
}
export function period(hours: number, now: number): Period {
  return { from: now - hours * 3600000, to: now, step: hours > 24 ? '1h' : hours > 6 ? '1m' : 'raw' }
}
export function queryPeriod(value: Period) {
  return new URLSearchParams({ from: String(value.from), to: String(value.to), step: value.step }).toString()
}
export function hostLink(id: string) {
  return '#/hosts/' + encodeURIComponent(id)
}
export function targetLink(collector: string, target: string) {
  if (target === '@eventlog') return hostLink(collector)
  return hostLink(collector) + (target ? '/targets/' + encodeURIComponent(target) : '')
}
export function targetState(value: string, lang: Lang = 'zh', t?: Translate) {
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  const map: Record<string, Parameters<Translate>[0]> = {
    up: 'up',
    down: 'down',
    unknown: 'unknown',
    paused: 'healthPaused',
    firing: 'alertsStateFiring',
    resolved: 'alertsStateResolved',
    pending: 'alertsStatePending',
    critical: 'alertsSeverityCritical',
    warning: 'alertsSeverityWarning',
    info: 'alertsSeverityInfo',
  }
  return value in map ? tr(map[value]) : value
}
export function gapFor(step?: string) {
  return step === '1h' ? 3 * 3600000 : step === '1m' ? 180000 : 30000
}
export function series(points: Metric[], gap = 30000) {
  const result = new Map<string, { name: string; data: [number, number | null][] }>()
  for (const point of points) {
    const name = point.resource || point.name
    if (!result.has(name)) result.set(name, { name, data: [] })
    result.get(name)!.data.push([point.ts, point.average])
  }
  return [...result.values()].map((item) => ({
    ...item,
    data: insertGaps(
      item.data.sort((a, b) => a[0] - b[0]),
      gap,
    ),
  }))
}
export function insertGaps(points: [number, number | null][], gap: number) {
  return points.flatMap((point, i): [number, number | null][] =>
    i && point[0] - points[i - 1][0] > gap ? [[points[i - 1][0] + 1, null], point] : [point],
  )
}

export function clockWarning(offset?: number, lang: Lang = 'zh', t?: Translate) {
  if (offset == null || !Number.isFinite(offset) || Math.abs(offset) <= 10000) return ''
  const sec = Math.ceil(Math.abs(offset) / 1000)
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  return tr(offset > 0 ? 'warnClockSlow' : 'warnClockFast', { sec })
}
