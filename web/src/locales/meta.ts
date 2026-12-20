/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/**
 * UI locale definitions, BCP-47 normalization, browser matching, ICU message formatting,
 * and Intl date/number/relative-time formatters.
 *
 * Supported languages are always displayed by their native endonym so users can always switch
 * back even if they accidentally select an unfamiliar language.
 */

export const SUPPORTED_LOCALES = ['zh', 'en'] as const

export type Lang = (typeof SUPPORTED_LOCALES)[number]

export const defaultLang: Lang = 'zh'

export const LOCALE_STORAGE_KEY = 'lgmon-lang'
export const LOCALE_COOKIE_NAME = 'lgmon_locale'
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

export interface LocaleOption {
  readonly code: Lang
  /** Native endonym label — invariant across active UI languages. */
  readonly nativeLabel: string
  /** Compact pill label for tight toolbars. */
  readonly shortLabel: string
  /** BCP-47 tag written to <html lang>. */
  readonly htmlLang: string
  /** Canonical Intl locale identifier. */
  readonly intlLocale: string
}

export const LOCALE_OPTIONS: readonly LocaleOption[] = [
  { code: 'zh', nativeLabel: '简体中文', shortLabel: '简中', htmlLang: 'zh-CN', intlLocale: 'zh-CN' },
  { code: 'en', nativeLabel: 'English', shortLabel: 'EN', htmlLang: 'en', intlLocale: 'en-US' },
] as const

export const langOptions: ReadonlyArray<{ id: Lang; label: string }> = LOCALE_OPTIONS.map((opt) => ({
  id: opt.code,
  label: opt.nativeLabel,
}))

const LOCALE_OPTION_MAP: Record<Lang, LocaleOption> = {
  zh: LOCALE_OPTIONS[0],
  en: LOCALE_OPTIONS[1],
}

export function isLang(value: unknown): value is Lang {
  return value === 'zh' || value === 'en'
}

export function getLocaleOption(locale: Lang): LocaleOption {
  return LOCALE_OPTION_MAP[locale] ?? LOCALE_OPTION_MAP[defaultLang]
}

/**
 * Normalizes arbitrary BCP-47 tags (e.g. zh-CN, zh-Hans, zh-TW, en-US, en-GB)
 * into a supported Lang, returning null if unrecognized.
 */
export function normalizeLocale(raw: string | null | undefined): Lang | null {
  if (!raw) return null
  const cleaned = raw.trim().replace(/_/g, '-')
  if (!cleaned || cleaned === '*') return null
  const lower = cleaned.toLowerCase()
  if (lower === 'zh' || lower === 'zh-cn' || lower === 'zh-hans' || lower === 'zh-sg') return 'zh'
  if (lower === 'en' || lower === 'en-us' || lower === 'en-gb') return 'en'
  const primary = lower.split('-').filter(Boolean)[0]
  if (primary === 'zh') return 'zh'
  if (primary === 'en') return 'en'
  return null
}

/**
 * Parses an HTTP Accept-Language header ordered by descending q-weight.
 */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return []
  const entries = header
    .split(',')
    .map((part, index) => {
      const segments = part.split(';').map((s) => s.trim())
      const tag = segments[0] ?? ''
      let q = 1
      for (let i = 1; i < segments.length; i += 1) {
        const seg = segments[i]!
        if (seg.toLowerCase().startsWith('q=')) {
          const parsed = Number.parseFloat(seg.slice(2))
          if (Number.isFinite(parsed)) q = parsed
        }
      }
      return { tag, q, index }
    })
    .filter((item) => item.tag.length > 0 && item.q > 0)

  entries.sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index))
  return entries.map((item) => item.tag)
}

/**
 * Picks the best supported locale from browser languages or Accept-Language; falls back to defaultLang.
 */
export function matchBrowserLocale(languages: readonly string[] | string | null | undefined): Lang {
  const candidates =
    typeof languages === 'string'
      ? parseAcceptLanguage(languages)
      : Array.isArray(languages)
        ? languages
        : []
  for (const tag of candidates) {
    const matched = normalizeLocale(tag)
    if (matched) return matched
  }
  return defaultLang
}

/**
 * Resolves effective UI locale by priority:
 * 1. Explicit server/account preference;
 * 2. Manual local choice (localStorage / cookie);
 * 3. Browser languages (optional);
 * 4. Default locale ('zh').
 */
export function resolveLocale(input: {
  accountLocale?: string | null
  manualLocale?: string | null
  browserLanguages?: readonly string[] | string | null
}): Lang {
  const fromAccount = normalizeLocale(input.accountLocale)
  if (fromAccount) return fromAccount

  const fromManual = normalizeLocale(input.manualLocale)
  if (fromManual) return fromManual

  if (input.browserLanguages !== undefined) {
    return matchBrowserLocale(input.browserLanguages)
  }
  return defaultLang
}

let memoryLocaleChoice: Lang | null = null
let localeStorageFailed = false

export function clearClientLocaleStorageFallback() {
  localeStorageFailed = false
}

export function readClientLocaleChoice(): Lang | null {
  if (typeof window === 'undefined') return null
  if (localeStorageFailed && memoryLocaleChoice) return memoryLocaleChoice
  try {
    const fromStorage = normalizeLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY))
    if (fromStorage) return fromStorage
    // Storage is accessible and empty (fresh visit or explicitly cleared); do not let a stale cookie override it.
    return null
  } catch {
    if (memoryLocaleChoice) return memoryLocaleChoice
    // Fall back to cookie only when localStorage is blocked (e.g. restricted private browsing).
  }
  if (typeof document !== 'undefined') {
    try {
      const cookie = document.cookie
      if (cookie) {
        const pairs = cookie.split(';').map((part) => part.trim())
        for (const pair of pairs) {
          if (pair.startsWith(`${LOCALE_COOKIE_NAME}=`)) {
            try {
              const raw = decodeURIComponent(pair.slice(LOCALE_COOKIE_NAME.length + 1))
              const parsed = normalizeLocale(raw)
              if (parsed) return parsed
            } catch {
              // Malformed percent-encoding in cookie; ignore safely.
            }
          }
        }
      }
    } catch {
      // Ignore restricted cookie access in sandboxed browsing contexts.
    }
  }
  return null
}

export function writeClientLocaleChoice(locale: Lang) {
  memoryLocaleChoice = locale
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
      localeStorageFailed = false
    } catch {
      localeStorageFailed = true
    }
  }
  if (typeof document !== 'undefined') {
    try {
      document.cookie = `${LOCALE_COOKIE_NAME}=${encodeURIComponent(locale)}; Path=/; Max-Age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax`
    } catch {
      // Ignore restricted cookie writes in sandboxed browsing contexts.
    }
  }
}

/* ── ICU message templates & placeholder extraction ── */

export type MessageParams = Record<string, string | number | boolean | null | undefined>

const pluralRulesCache = new Map<string, Intl.PluralRules>()

function getPluralRules(locale: Lang): Intl.PluralRules {
  const intlLocale = getLocaleOption(locale).intlLocale
  let rules = pluralRulesCache.get(intlLocale)
  if (!rules) {
    rules = new Intl.PluralRules(intlLocale)
    pluralRulesCache.set(intlLocale, rules)
  }
  return rules
}

function findMatchingBrace(text: string, openIndex: number): number {
  let depth = 0
  for (let i = openIndex; i < text.length; i += 1) {
    const c = text[i]
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function parsePluralBranches(source: string): Map<string, string> {
  const branches = new Map<string, string>()
  let i = 0
  const len = source.length
  while (i < len) {
    while (i < len && /\s/.test(source[i]!)) i += 1
    if (i >= len) break
    const keyStart = i
    while (i < len && !/\s|\{/.test(source[i]!)) i += 1
    const key = source.slice(keyStart, i).trim()
    while (i < len && /\s/.test(source[i]!)) i += 1
    if (source[i] !== '{') break
    const closeIdx = findMatchingBrace(source, i)
    if (closeIdx === -1) break
    branches.set(key, source.slice(i + 1, closeIdx))
    i = closeIdx + 1
  }
  return branches
}

function renderTemplate(
  template: string,
  params: MessageParams,
  locale: Lang,
  poundValue: string | null,
): string {
  let out = ''
  let i = 0
  const len = template.length

  while (i < len) {
    const ch = template[i]!
    if (ch === '#' && poundValue !== null) {
      out += poundValue
      i += 1
      continue
    }
    if (ch !== '{') {
      out += ch
      i += 1
      continue
    }
    const closeIdx = findMatchingBrace(template, i)
    if (closeIdx === -1) {
      out += ch
      i += 1
      continue
    }
    const inner = template.slice(i + 1, closeIdx)
    const firstComma = inner.indexOf(',')
    if (firstComma === -1) {
      const key = inner.trim()
      const raw = params[key]
      out += raw === undefined || raw === null ? `{${key}}` : String(raw)
      i = closeIdx + 1
      continue
    }

    const varName = inner.slice(0, firstComma).trim()
    const rest = inner.slice(firstComma + 1)
    const secondComma = rest.indexOf(',')
    const formatType = (secondComma === -1 ? rest : rest.slice(0, secondComma)).trim()
    if (formatType === 'plural' && secondComma !== -1) {
      const branches = parsePluralBranches(rest.slice(secondComma + 1))
      const rawVal = params[varName]
      const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal ?? 0)
      const exactKey = `=${numVal}`
      const category = Number.isFinite(numVal) ? getPluralRules(locale).select(numVal) : 'other'
      const chosen = branches.get(exactKey) ?? branches.get(category) ?? branches.get('other') ?? ''
      const formattedNum = Number.isFinite(numVal) ? formatNumber(locale, numVal) : String(rawVal ?? '')
      out += renderTemplate(chosen, params, locale, formattedNum)
      i = closeIdx + 1
      continue
    }

    out += template.slice(i, closeIdx + 1)
    i = closeIdx + 1
  }
  return out
}

/**
 * Formats `{var}` and ICU `{count, plural, =0 {...} one {# ...} other {# ...}}` templates.
 */
export function formatMessage(template: string, params?: MessageParams, locale: Lang = defaultLang): string {
  if (!params || !template.includes('{')) return template
  return renderTemplate(template, params, locale, null)
}

function collectPlaceholders(template: string, out: Set<string>) {
  let i = 0
  while (i < template.length) {
    if (template[i] !== '{') {
      i += 1
      continue
    }
    const closeIdx = findMatchingBrace(template, i)
    if (closeIdx === -1) break
    const inner = template.slice(i + 1, closeIdx)
    const firstComma = inner.indexOf(',')
    if (firstComma === -1) {
      const name = inner.trim()
      if (name) out.add(name)
    } else {
      const name = inner.slice(0, firstComma).trim()
      if (name) out.add(name)
      const rest = inner.slice(firstComma + 1)
      const secondComma = rest.indexOf(',')
      if (secondComma !== -1) {
        const formatType = rest.slice(0, secondComma).trim()
        if (formatType === 'plural') {
          const branches = parsePluralBranches(rest.slice(secondComma + 1))
          for (const branchText of branches.values()) {
            collectPlaceholders(branchText, out)
          }
        }
      }
    }
    i = closeIdx + 1
  }
}

export function extractTemplatePlaceholders(template: string): Set<string> {
  const vars = new Set<string>()
  collectPlaceholders(template, vars)
  return vars
}

/* ── Locale-aware Intl date, number, percent & relative-time formatters ── */

function toDate(input: Date | string | number | null | undefined): Date | null {
  if (input === null || input === undefined || input === '') return null
  const date = input instanceof Date ? input : new Date(input)
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatLocaleDateTime(
  locale: Lang,
  input: Date | string | number | null | undefined,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = toDate(input)
  if (!date) return '—'
  return new Intl.DateTimeFormat(getLocaleOption(locale).intlLocale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...options,
  }).format(date)
}

export function formatLocaleDateTimeWithSeconds(
  locale: Lang,
  input: Date | string | number | null | undefined,
): string {
  return formatLocaleDateTime(locale, input, { second: '2-digit' })
}

export function formatLocaleDate(locale: Lang, input: Date | string | number | null | undefined): string {
  const date = toDate(input)
  if (!date) return '—'
  return new Intl.DateTimeFormat(getLocaleOption(locale).intlLocale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

export function formatLocaleMonthDay(
  locale: Lang,
  input: Date | string | number | null | undefined,
): string {
  const date = toDate(input)
  if (!date) return '—'
  return new Intl.DateTimeFormat(getLocaleOption(locale).intlLocale, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function formatLocaleTime(
  locale: Lang,
  input: Date | string | number | null | undefined,
  withSeconds = false,
): string {
  const date = toDate(input)
  if (!date) return '—'
  return new Intl.DateTimeFormat(getLocaleOption(locale).intlLocale, {
    hour: '2-digit',
    minute: '2-digit',
    ...(withSeconds ? { second: '2-digit' } : {}),
    hour12: false,
  }).format(date)
}

export function formatNumber(
  locale: Lang,
  value: number,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(getLocaleOption(locale).intlLocale, options).format(value)
}

export function formatPercent(locale: Lang, ratio: number, maximumFractionDigits = 0): string {
  return new Intl.NumberFormat(getLocaleOption(locale).intlLocale, {
    style: 'percent',
    maximumFractionDigits,
  }).format(ratio)
}

export function formatRelativeTime(
  locale: Lang,
  input: Date | string | number | null | undefined,
  now: Date | number = Date.now(),
): string {
  const date = toDate(input)
  if (!date) return '—'
  const nowMs = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(nowMs)) return '—'
  const diffSec = Math.round((date.getTime() - nowMs) / 1000)
  const absSec = Math.abs(diffSec)
  const rtf = new Intl.RelativeTimeFormat(getLocaleOption(locale).intlLocale, { numeric: 'auto' })
  if (absSec < 45) return rtf.format(0, 'second')
  const diffMin = Math.round(diffSec / 60)
  if (Math.abs(diffMin) < 60) return rtf.format(diffMin, 'minute')
  const diffHour = Math.round(diffSec / 3600)
  if (Math.abs(diffHour) < 24) return rtf.format(diffHour, 'hour')
  const diffDay = Math.round(diffSec / 86400)
  if (Math.abs(diffDay) < 7) return rtf.format(diffDay, 'day')
  if (Math.abs(diffDay) < 30) return rtf.format(Math.round(diffDay / 7), 'week')
  if (Math.abs(diffDay) < 365) return rtf.format(Math.round(diffDay / 30), 'month')
  return rtf.format(Math.round(diffDay / 365), 'year')
}
