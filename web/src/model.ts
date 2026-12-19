/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { Lang, Translate } from './i18n'
import type { Metric, Period, Target } from './types'

export function title(targets: Target[], id: string, lang: Lang = 'zh', t?: Translate) {
  if (id === '@eventlog') return t ? t('detailEventLog') : lang === 'en' ? 'Event Log' : '事件日志'
  return id
    ? targets.find((item) => item.id === id)?.name || id
    : t
      ? t('detailHostAlert')
      : lang === 'en'
        ? 'Host Alert'
        : '主机级告警'
}
export function timestamp(value?: number, lang: Lang = 'zh', t?: Translate) {
  return value && value > 0
    ? new Date(value).toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN', { hour12: false })
    : t
      ? t('noRecords')
      : lang === 'en'
        ? 'No records'
        : '暂无记录'
}
export function percent(value?: number | null, lang: Lang = 'zh', t?: Translate) {
  return typeof value === 'number' && Number.isFinite(value)
    ? value.toFixed(1) + '%'
    : t
      ? t('noDataShort')
      : lang === 'en'
        ? 'No data'
        : '暂无数据'
}
export function bytes(value?: number | null, lang: Lang = 'zh', t?: Translate) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return t ? t('noDataShort') : lang === 'en' ? 'No data' : '暂无数据'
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
  if (t) {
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
    return value in map ? t(map[value]) : value
  }
  if (lang === 'en') {
    return (
      (
        {
          up: 'Up',
          down: 'Down',
          unknown: 'Unknown',
          paused: 'Paused',
          firing: 'Firing',
          resolved: 'Resolved',
          pending: 'Pending',
          critical: 'Critical',
          warning: 'Warning',
          info: 'Info',
        } as Record<string, string>
      )[value] || value
    )
  }
  return (
    (
      {
        up: '正常',
        down: '异常',
        unknown: '未知',
        paused: '已暂停',
        firing: '触发中',
        resolved: '已恢复',
        pending: '待定',
        critical: '严重',
        warning: '警告',
        info: '提示',
      } as Record<string, string>
    )[value] || value
  )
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
  if (t) return t(offset > 0 ? 'warnClockSlow' : 'warnClockFast', { sec })
  if (lang === 'en') {
    return (
      'This computer clock is ' +
      sec +
      's ' +
      (offset > 0 ? 'behind' : 'ahead of') +
      ' the monitor; please sync time'
    )
  }
  return '这台电脑的时钟比监控器' + (offset > 0 ? '慢' : '快') + ' ' + sec + ' 秒，请同步时间'
}
