/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { Lang, Translate } from './i18n'
import { translate } from './i18n'
import { getLocaleOption } from './locales/meta'
import { bytes } from './model'

export type Unit = 'percent' | 'bytes' | 'bytes_per_sec' | 'ms' | 'seconds' | 'count' | '' | undefined

function trim(value: number, digits: number, lang: Lang = 'zh') {
  return Number(value.toFixed(digits)).toLocaleString(getLocaleOption(lang).intlLocale, {
    maximumFractionDigits: digits,
  })
}

function span(seconds: number, lang: Lang = 'zh', t?: Translate): [string, string] {
  const tr = t ?? ((key: Parameters<Translate>[0]) => translate(lang, key))
  if (seconds < 60) return [trim(seconds, 0, lang), tr('unitSec')]
  if (seconds < 3600) return [trim(seconds / 60, 0, lang), tr('unitMin')]
  if (seconds < 86400) return [trim(seconds / 3600, 1, lang), tr('unitHour')]
  return [trim(seconds / 86400, 1, lang), tr('unitDay')]
}

/* Splits a reading into the figure and its unit, so the unit can be set smaller. */
export function parts(value: unknown, unit: Unit, lang: Lang = 'zh', t?: Translate): [string, string] {
  const tr = t ?? ((key: Parameters<Translate>[0]) => translate(lang, key))
  if (value == null) return ['—', '']
  if (typeof value !== 'number' || !Number.isFinite(value)) return [String(value), '']
  switch (unit) {
    case 'percent':
      return [trim(value, 1, lang), '%']
    case 'bytes':
    case 'bytes_per_sec': {
      const [figure, suffix] = bytes(value, lang).split(' ')
      return [figure, suffix + (unit === 'bytes_per_sec' ? '/s' : '')]
    }
    case 'ms':
      return value >= 1000
        ? [trim(value / 1000, 2, lang), tr('unitSec')]
        : [trim(value, value < 10 ? 1 : 0, lang), 'ms']
    case 'seconds': {
      const [figure, suffix] = span(value, lang, t)
      return [figure, suffix]
    }
    case 'count':
      return [trim(value, 0, lang), '']
    default:
      return [trim(value, 2, lang), '']
  }
}

export function display(value: unknown, unit: Unit, lang: Lang = 'zh', t?: Translate) {
  const [figure, suffix] = parts(value, unit, lang, t)
  return suffix ? (suffix === '%' || suffix === 'ms' ? figure + suffix : figure + ' ' + suffix) : figure
}

export function level(value: unknown, warn?: number | null, critical?: number | null) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  if (critical != null && value >= critical) return 'critical'
  if (warn != null && value >= warn) return 'warn'
  return undefined
}

export function chartUnit(unit: Unit) {
  return unit === 'percent'
    ? '%'
    : unit === 'bytes'
      ? 'bytes'
      : unit === 'bytes_per_sec'
        ? 'bytes/s'
        : unit === 'ms'
          ? 'ms'
          : ''
}
