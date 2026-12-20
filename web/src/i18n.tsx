/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { APIError, type API } from './api'
import {
  LOCALE_STORAGE_KEY,
  clearClientLocaleStorageFallback,
  defaultLang,
  formatLocaleDate,
  formatLocaleDateTime,
  formatLocaleDateTimeWithSeconds,
  formatLocaleMonthDay,
  formatLocaleTime,
  formatMessage,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  getLocaleOption,
  isLang,
  normalizeLocale,
  readClientLocaleChoice,
  resolveLocale,
  writeClientLocaleChoice,
} from './locales/meta'
import type { Lang, LocaleOption, MessageParams } from './locales/meta'
import { zh } from './locales/zh'
import type { MessageKey } from './locales/zh'

export type { Lang, LocaleOption, MessageKey, MessageParams }
export { LOCALE_OPTIONS, getLocaleOption, langOptions, normalizeLocale, resolveLocale } from './locales/meta'

const langEvent = 'lgmon:lang'
const langReconcileEvent = 'lgmon:lang-reconcile'

export type LocaleSwitchResult = 'applied' | 'superseded' | 'failed'

let cachedEn: Record<MessageKey, string> | null = null
let enPromise: Promise<Record<MessageKey, string>> | null = null
let testLoaderOverride: ((next: Lang) => Promise<Record<MessageKey, string>>) | null = null

export function resetLocaleLoaderForTest(
  override: ((next: Lang) => Promise<Record<MessageKey, string>>) | null = null,
) {
  testLoaderOverride = override
  cachedEn = null
  enPromise = null
}

function loadLocaleMessages(next: Lang): Promise<Record<MessageKey, string>> {
  if (next === 'zh') return Promise.resolve(zh)
  if (cachedEn) return Promise.resolve(cachedEn)
  if (!enPromise) {
    const loader = testLoaderOverride
      ? () => testLoaderOverride!('en')
      : () => import('./locales/en').then((mod) => mod.en)
    enPromise = Promise.resolve()
      .then(() => loader())
      .then((dict) => {
        cachedEn = dict
        return dict
      })
      .finally(() => {
        enPromise = null
      })
  }
  return enPromise
}

function initialLang(): Lang {
  const manual = readClientLocaleChoice()
  if (manual) return manual
  // Auto-detect browser language in real browsers while keeping tests deterministic on defaultLang.
  if (import.meta.env.MODE !== 'test' && typeof navigator !== 'undefined') {
    const navLangs =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : undefined
    return resolveLocale({ browserLanguages: navLangs })
  }
  return defaultLang
}

/* Broadcast a language update received from SSE so every mounted provider adopts it without circular imports. */
export function notifyServerLang(next: unknown, version?: unknown) {
  const normalized = typeof next === 'string' ? normalizeLocale(next) : null
  if (!normalized) return
  // Ignore stale SSE echoes while a local locale switch, persist, or retry backoff is active (here or in a sibling tab).
  if (
    localSwitchPending > 0 ||
    persistInFlight ||
    pendingLocale !== null ||
    persistRetryPending > 0 ||
    hasActiveLangSyncLease()
  ) {
    return
  }
  // Protect any remaining dirty switch against an older SSE echo.
  const dirtyAt = readLangDirtyAt()
  if (dirtyAt > 0 && (typeof version !== 'number' || version <= 0 || version <= dirtyAt)) return
  if (typeof version === 'number' && version > 0) {
    if (version <= lastRemoteLangVersion) return
    lastRemoteLangVersion = version
  }
  setLangDirty(false)
  writeClientLocaleChoice(normalized)
  window.dispatchEvent(new CustomEvent<Lang>(langEvent, { detail: normalized }))
}

export function readActiveClientLocale(): Lang {
  if (typeof document !== 'undefined') {
    const fromHtml = normalizeLocale(document.documentElement.lang)
    if (fromHtml) return fromHtml
  }
  return readClientLocaleChoice() ?? defaultLang
}

export type Translate = (key: MessageKey, params?: MessageParams) => string

export function translate(lang: Lang, key: MessageKey, params?: MessageParams): string {
  // i18n-exempt: core locale catalog selector
  const dict = lang === 'en' && cachedEn ? cachedEn : zh
  return formatMessage(dict[key] ?? zh[key], params, lang)
}

export function translateCached(lang: Lang, key: MessageKey, params?: MessageParams): string {
  return translate(lang, key, params)
}

/* Serialized last-write-wins persistence queue so rapid locale clicks never race on the backend. */
type LangSaver = (next: Lang) => Promise<void> | void
let persistInFlight = false
let pendingLocale: Lang | null = null
let pendingSaver: LangSaver | null = null
let pendingOnError: ((failed: Lang) => void) | null = null
let localLangChoiceEpoch = 0
let langStorageEpoch = 0
let localSwitchPending = 0
let persistRetryPending = 0
let lastRemoteLangVersion = 0
let memoryLangDirtyAt = 0
let langDirtyStorageFailed = false
let deferredLangStorageLocale: Lang | null = null

const LANG_DIRTY_KEY = 'lgmon.lang.dirty.v1'
const LANG_SYNC_LEASE_KEY = 'lgmon.lang.sync.v1'
const LANG_SYNC_LEASE_TTL_MS = 15_000
const LANG_SYNC_TAB_ID = Math.random().toString(36).slice(2) + '-' + Date.now().toString(36)

function isLocalLangSyncBusy(): boolean {
  return localSwitchPending > 0 || persistInFlight || pendingLocale !== null || persistRetryPending > 0
}

function acquireLangSyncLease() {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      LANG_SYNC_LEASE_KEY,
      JSON.stringify({ t: LANG_SYNC_TAB_ID, u: Date.now() + LANG_SYNC_LEASE_TTL_MS }),
    )
  } catch {
    // Ignore storage restrictions.
  }
}

function releaseLangSyncLease() {
  if (typeof window === 'undefined') return
  try {
    const raw = window.localStorage.getItem(LANG_SYNC_LEASE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as { t?: unknown }
    if (parsed?.t === LANG_SYNC_TAB_ID) {
      window.localStorage.removeItem(LANG_SYNC_LEASE_KEY)
    }
  } catch {
    // Ignore storage restrictions.
  }
}

function hasActiveLangSyncLease(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = window.localStorage.getItem(LANG_SYNC_LEASE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as { u?: unknown }
    return typeof parsed?.u === 'number' && parsed.u > Date.now()
  } catch {
    return false
  }
}

function hasSiblingLangSyncLease(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const raw = window.localStorage.getItem(LANG_SYNC_LEASE_KEY)
    if (!raw) return false
    const parsed = JSON.parse(raw) as { t?: unknown; u?: unknown }
    return parsed?.t !== LANG_SYNC_TAB_ID && typeof parsed?.u === 'number' && parsed.u > Date.now()
  } catch {
    return false
  }
}

function dispatchLangReconcile(next: Lang) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<Lang>(langReconcileEvent, { detail: next }))
}

function syncLangLease() {
  if (isLocalLangSyncBusy()) {
    acquireLangSyncLease()
  } else {
    releaseLangSyncLease()
    if (deferredLangStorageLocale) {
      const next = deferredLangStorageLocale
      deferredLangStorageLocale = null
      clearClientLocaleStorageFallback()
      langDirtyStorageFailed = false
      dispatchLangReconcile(next)
    }
  }
}

function readLangDirtyAt(): number {
  if (typeof window === 'undefined') return 0
  if (langDirtyStorageFailed) return memoryLangDirtyAt
  try {
    const raw = window.localStorage.getItem(LANG_DIRTY_KEY)
    if (!raw) return 0
    if (raw === '1') return 1
    const parsed = Number.parseInt(raw, 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return memoryLangDirtyAt
  }
}

function isLangDirty(): boolean {
  return readLangDirtyAt() > 0
}

function setLangDirty(dirty: boolean) {
  if (typeof window === 'undefined') return
  const now = dirty ? Date.now() : 0
  memoryLangDirtyAt = now
  try {
    if (dirty) window.localStorage.setItem(LANG_DIRTY_KEY, String(now))
    else window.localStorage.removeItem(LANG_DIRTY_KEY)
    langDirtyStorageFailed = false
  } catch {
    langDirtyStorageFailed = true
  }
}

async function drainLangPersistQueue() {
  if (persistInFlight) return
  persistInFlight = true
  syncLangLease()
  try {
    while (pendingLocale !== null) {
      if (hasSiblingLangSyncLease() || deferredLangStorageLocale !== null) {
        pendingLocale = null
        if (!deferredLangStorageLocale) {
          clearClientLocaleStorageFallback()
          const siblingLocale = readClientLocaleChoice()
          if (siblingLocale) deferredLangStorageLocale = siblingLocale
        }
        break
      }
      const target = pendingLocale
      const saver = pendingSaver
      const onError = pendingOnError
      pendingLocale = null
      if (!saver) continue
      setLangDirty(true)
      acquireLangSyncLease()
      try {
        await saver(target)
      } catch {
        if (pendingLocale === null) {
          onError?.(target)
        }
      }
    }
  } finally {
    persistInFlight = false
    syncLangLease()
  }
}

function enqueueLangPersist(next: Lang, saver: LangSaver | null, onError?: (failed: Lang) => void) {
  if (!saver) return
  deferredLangStorageLocale = null
  pendingLocale = next
  pendingSaver = saver
  pendingOnError = onError ?? null
  syncLangLease()
  acquireLangSyncLease()
  void drainLangPersistQueue()
}

export function resetLangPersistQueueForTest() {
  persistInFlight = false
  pendingLocale = null
  pendingSaver = null
  pendingOnError = null
  localSwitchPending = 0
  persistRetryPending = 0
  lastRemoteLangVersion = 0
  langStorageEpoch = 0
  memoryLangDirtyAt = 0
  langDirtyStorageFailed = false
  deferredLangStorageLocale = null
  clearClientLocaleStorageFallback()
  setLangDirty(false)
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(LANG_SYNC_LEASE_KEY)
    } catch {
      // Ignore storage restrictions.
    }
  }
}

function clearPendingLangPersist() {
  pendingLocale = null
  pendingSaver = null
  pendingOnError = null
}

type I18nValue = {
  lang: Lang
  setLang: (next: Lang) => Promise<LocaleSwitchResult>
  t: Translate
  registerSaver: (saver: LangSaver | null, onError?: (failed: Lang) => void, expected?: LangSaver) => void
  applyRemoteLang: (next: Lang) => void
  formatDateTime: (input: Date | string | number | null | undefined) => string
  formatDateTimeWithSeconds: (input: Date | string | number | null | undefined) => string
  formatDate: (input: Date | string | number | null | undefined) => string
  formatMonthDay: (input: Date | string | number | null | undefined) => string
  formatTime: (input: Date | string | number | null | undefined, withSeconds?: boolean) => string
  formatRelative: (input: Date | string | number | null | undefined, now?: Date | number) => string
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string
  formatPercent: (ratio: number, digits?: number) => string
}

function buildFallbackContext(): I18nValue {
  return {
    lang: defaultLang,
    setLang: async () => 'applied',
    t: (key, params) => formatMessage(zh[key], params, defaultLang),
    registerSaver: () => {},
    applyRemoteLang: () => {},
    formatDateTime: (input) => formatLocaleDateTime(defaultLang, input),
    formatDateTimeWithSeconds: (input) => formatLocaleDateTimeWithSeconds(defaultLang, input),
    formatDate: (input) => formatLocaleDate(defaultLang, input),
    formatMonthDay: (input) => formatLocaleMonthDay(defaultLang, input),
    formatTime: (input, withSeconds) => formatLocaleTime(defaultLang, input, withSeconds),
    formatRelative: (input, now) => formatRelativeTime(defaultLang, input, now),
    formatNumber: (value, options) => formatNumber(defaultLang, value, options),
    formatPercent: (ratio, digits) => formatPercent(defaultLang, ratio, digits),
  }
}

const I18nContext = createContext<I18nValue>(buildFallbackContext())

export function I18nProvider({
  initialLocale,
  children,
}: {
  initialLocale?: Lang
  children: ReactNode
}) {
  const bootLang = initialLocale ?? initialLang()
  const [lang, setLangState] = useState<Lang>(() => (bootLang === 'en' && !cachedEn ? defaultLang : bootLang))
  const [enMessages, setEnMessages] = useState<Record<MessageKey, string> | null>(() => cachedEn)
  const saverRef = useRef<LangSaver | null>(null)
  const saverErrorRef = useRef<((failed: Lang) => void) | undefined>(undefined)
  const switchSeqRef = useRef(0)
  const wantedLangRef = useRef<Lang>(bootLang)
  const langRef = useRef<Lang>(lang)
  langRef.current = lang
  const localSwitchSeqRef = useRef(0)

  const activateLang = useCallback(
    async (next: Lang, persistChoice: boolean): Promise<LocaleSwitchResult> => {
      const seq = ++switchSeqRef.current
      const startStorageEpoch = langStorageEpoch
      wantedLangRef.current = next
      if (next === 'en' && !cachedEn) {
        try {
          const dict = await loadLocaleMessages('en')
          if (switchSeqRef.current !== seq) return 'superseded'
          setEnMessages(dict)
        } catch {
          if (switchSeqRef.current !== seq) return 'superseded'
          // Restore wantedLangRef and <html lang> to match the still-committed UI locale.
          wantedLangRef.current = langRef.current
          if (typeof document !== 'undefined') {
            document.documentElement.lang = getLocaleOption(langRef.current).htmlLang
          }
          return 'failed'
        }
      } else if (next === 'en' && cachedEn) {
        setEnMessages(cachedEn)
      }
      if (switchSeqRef.current !== seq) return 'superseded'
      if (
        persistChoice &&
        (langStorageEpoch !== startStorageEpoch || deferredLangStorageLocale !== null || hasSiblingLangSyncLease())
      ) {
        if (!deferredLangStorageLocale) {
          clearClientLocaleStorageFallback()
          const siblingLocale = readClientLocaleChoice()
          if (siblingLocale) deferredLangStorageLocale = siblingLocale
        }
        wantedLangRef.current = langRef.current
        if (typeof document !== 'undefined') {
          document.documentElement.lang = getLocaleOption(langRef.current).htmlLang
        }
        return 'superseded'
      }
      if (persistChoice) {
        writeClientLocaleChoice(next)
      }
      if (typeof document !== 'undefined') {
        document.documentElement.lang = getLocaleOption(next).htmlLang
      }
      setLangState((current) => (current === next ? current : next))
      return 'applied'
    },
    [],
  )

  useEffect(() => {
    if (typeof document === 'undefined') return
    // Do not overwrite boot-v2.js's `<html lang="en">` back to zh-CN while the initial English chunk is loading.
    if (wantedLangRef.current === 'en' && !cachedEn && lang === defaultLang) return
    document.documentElement.lang = getLocaleOption(lang).htmlLang
  }, [lang])

  useEffect(() => {
    if (wantedLangRef.current === 'en' && !cachedEn) {
      void activateLang('en', false)
    }
  }, [activateLang])

  const registerSaver = useCallback(
    (saver: LangSaver | null, onError?: (failed: Lang) => void, expected?: LangSaver) => {
      if (saver === null && expected && saverRef.current !== expected) return
      saverRef.current = saver
      saverErrorRef.current = onError
      if (!saver) {
        clearPendingLangPersist()
      }
    },
    [],
  )

  const applyRemoteLang = useCallback(
    (next: Lang) => {
      if (
        localSwitchPending > 0 ||
        persistInFlight ||
        pendingLocale !== null ||
        persistRetryPending > 0 ||
        hasActiveLangSyncLease()
      ) {
        return
      }
      setLangDirty(false)
      writeClientLocaleChoice(next)
      void activateLang(next, false)
    },
    [activateLang],
  )

  const setLang = useCallback(
    async (next: Lang): Promise<LocaleSwitchResult> => {
      localLangChoiceEpoch += 1
      localSwitchSeqRef.current += 1
      deferredLangStorageLocale = null
      localSwitchPending += 1
      syncLangLease()
      acquireLangSyncLease()
      try {
        const result = await activateLang(next, true)
        if (result === 'applied' && saverRef.current) {
          setLangDirty(true)
          enqueueLangPersist(next, saverRef.current, saverErrorRef.current)
        }
        return result
      } finally {
        localSwitchPending = Math.max(0, localSwitchPending - 1)
        syncLangLease()
      }
    },
    [activateLang],
  )

  // Keep multiple browser tabs and the desktop window in sync via storage events and SSE notifications.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOCALE_STORAGE_KEY) return
      const parsed = normalizeLocale(event.newValue)
      if (!parsed || !isLang(parsed)) return
      localLangChoiceEpoch += 1
      langStorageEpoch += 1
      if (isLocalLangSyncBusy()) {
        deferredLangStorageLocale = parsed
        return
      }
      deferredLangStorageLocale = null
      clearClientLocaleStorageFallback()
      langDirtyStorageFailed = false
      void activateLang(parsed, false)
    }
    const onServerEvent = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail
      const parsed = typeof detail === 'string' ? normalizeLocale(detail) : null
      if (parsed) {
        void activateLang(parsed, false)
      }
    }
    const onReconcileEvent = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail
      const parsed = typeof detail === 'string' ? normalizeLocale(detail) : null
      if (parsed && isLang(parsed)) {
        void activateLang(parsed, false)
      }
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener(langEvent, onServerEvent)
    window.addEventListener(langReconcileEvent, onReconcileEvent)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(langEvent, onServerEvent)
      window.removeEventListener(langReconcileEvent, onReconcileEvent)
    }
  }, [activateLang])

  const value = useMemo<I18nValue>(() => {
    // i18n-exempt: core locale catalog selector
    const dict = lang === 'en' && enMessages ? enMessages : zh
    return {
      lang,
      setLang,
      t: (key, params) => formatMessage(dict[key] ?? zh[key], params, lang),
      registerSaver,
      applyRemoteLang,
      formatDateTime: (input) => formatLocaleDateTime(lang, input),
      formatDateTimeWithSeconds: (input) => formatLocaleDateTimeWithSeconds(lang, input),
      formatDate: (input) => formatLocaleDate(lang, input),
      formatMonthDay: (input) => formatLocaleMonthDay(lang, input),
      formatTime: (input, withSeconds) => formatLocaleTime(lang, input, withSeconds),
      formatRelative: (input, now) => formatRelativeTime(lang, input, now),
      formatNumber: (num, options) => formatNumber(lang, num, options),
      formatPercent: (ratio, digits) => formatPercent(lang, ratio, digits),
    }
  }, [lang, enMessages, setLang, registerSaver, applyRemoteLang])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n() {
  return useContext(I18nContext)
}

export function useT() {
  return useI18n().t
}

export function useDocumentTitle(pageTitleKey: MessageKey | null, brandTitle = 'lgmon') {
  const { t, lang } = useI18n()
  useEffect(() => {
    if (typeof document === 'undefined') return
    document.title = pageTitleKey ? `${t(pageTitleKey)} · ${brandTitle}` : brandTitle
  }, [t, lang, pageTitleKey, brandTitle])
}

/*
 * Bridges I18nProvider with the local lgmon backend so switching language in either the desktop window
 * or any browser tab persists and immediately syncs to every other open window.
 */
export function useLangSync(api: API, guest: boolean) {
  const { registerSaver, applyRemoteLang } = useI18n()

  useEffect(() => {
    if (guest) {
      registerSaver(null)
      if (!hasSiblingLangSyncLease()) {
        setLangDirty(false)
      }
      return
    }
    let disposed = false
    let readOnlySession = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let retryCount = 0
    let retrying = false
    const MAX_LANG_RETRIES = 5
    const putController = new AbortController()
    const clearRetry = () => {
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer)
        retryTimer = undefined
        persistRetryPending = Math.max(0, persistRetryPending - 1)
        syncLangLease()
      }
    }
    const reconcileFromSibling = () => {
      clearClientLocaleStorageFallback()
      langDirtyStorageFailed = false
      const siblingLocale = readClientLocaleChoice()
      if (siblingLocale) {
        dispatchLangReconcile(siblingLocale)
      }
    }
    const scheduleRetry = (delayMs: number) => {
      persistRetryPending += 1
      syncLangLease()
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        persistRetryPending = Math.max(0, persistRetryPending - 1)
        if (disposed || readOnlySession || pendingLocale !== null) {
          syncLangLease()
          return
        }
        if (localSwitchPending > 0) {
          // Defer while this tab is still loading a locale chunk instead of mistaking its own lease for a sibling.
          scheduleRetry(250)
          return
        }
        const superseded = hasSiblingLangSyncLease() || deferredLangStorageLocale !== null
        syncLangLease()
        if (superseded || !isLangDirty()) {
          reconcileFromSibling()
          return
        }
        const latestLocal = readClientLocaleChoice()
        if (!latestLocal) return
        retrying = true
        enqueueLangPersist(latestLocal, save)
      }, delayMs)
    }
    const save: LangSaver = async (next) => {
      clearRetry()
      if (!retrying) retryCount = 0
      retrying = false
      const putStorageEpoch = langStorageEpoch
      const putChoiceEpoch = localLangChoiceEpoch
      try {
        const res = await api.request<{ lang?: string; version?: number }>('/ui/lang', {
          method: 'PUT',
          body: JSON.stringify({ lang: next }),
          signal: putController.signal,
        })
        if (disposed || putController.signal.aborted) return
        retryCount = 0
        if (typeof res?.version === 'number' && res.version > lastRemoteLangVersion) {
          lastRemoteLangVersion = res.version
        }
        if (
          pendingLocale === null &&
          !hasSiblingLangSyncLease() &&
          deferredLangStorageLocale === null &&
          langStorageEpoch === putStorageEpoch &&
          localLangChoiceEpoch === putChoiceEpoch
        ) {
          setLangDirty(false)
        }
      } catch (err) {
        if (disposed || putController.signal.aborted) return
        if (err instanceof APIError && err.status === 403) {
          // Read-only remote token: stop retrying PUT /ui/lang for this session only.
          readOnlySession = true
          if (
            !hasSiblingLangSyncLease() &&
            deferredLangStorageLocale === null &&
            langStorageEpoch === putStorageEpoch
          ) {
            setLangDirty(false)
          }
          registerSaver(null, undefined, save)
          return
        }
        if (err instanceof APIError && err.status === 401) {
          // Keep dirty flag so the refreshed session replays the interrupted switch.
          return
        }
        if (err instanceof APIError && err.status === 400) {
          if (
            pendingLocale === null &&
            !hasSiblingLangSyncLease() &&
            deferredLangStorageLocale === null &&
            langStorageEpoch === putStorageEpoch &&
            localLangChoiceEpoch === putChoiceEpoch
          ) {
            setLangDirty(false)
          }
          return
        }
        if (
          hasSiblingLangSyncLease() ||
          deferredLangStorageLocale !== null ||
          (pendingLocale === null && langStorageEpoch !== putStorageEpoch)
        ) {
          if (!deferredLangStorageLocale) {
            clearClientLocaleStorageFallback()
            const siblingLocale = readClientLocaleChoice()
            if (siblingLocale) deferredLangStorageLocale = siblingLocale
          }
          return
        }
        if (pendingLocale === null && retryCount < MAX_LANG_RETRIES) {
          retryCount += 1
          const delay = Math.min(8000, 500 * 2 ** (retryCount - 1))
          scheduleRetry(delay)
        }
        throw err
      }
    }
    registerSaver(save)
    // Replay an interrupted local locale switch (e.g. after a 401 host restart) unless a sibling tab actively holds the lease.
    if (isLangDirty() && !hasActiveLangSyncLease()) {
      const pendingLocal = readClientLocaleChoice()
      if (pendingLocal) {
        enqueueLangPersist(pendingLocal, save)
      } else {
        setLangDirty(false)
      }
    }
    const flushKeepalive = () => {
      const siblingOwnsLease = hasSiblingLangSyncLease()
      const supersededBySibling = siblingOwnsLease || deferredLangStorageLocale !== null
      const flushStorageEpoch = langStorageEpoch
      const flushChoiceEpoch = localLangChoiceEpoch
      const hadActivePersist = persistInFlight || pendingLocale !== null
      const queuedTarget = pendingLocale
      clearRetry()
      releaseLangSyncLease()
      if (siblingOwnsLease) {
        clearPendingLangPersist()
        return
      }
      if (readOnlySession || disposed) return
      if (supersededBySibling) {
        clearPendingLangPersist()
        clearClientLocaleStorageFallback()
        langDirtyStorageFailed = false
        if (!isLangDirty()) return
      } else if (!hadActivePersist && !isLangDirty()) {
        return
      }
      const next = supersededBySibling ? readClientLocaleChoice() : queuedTarget ?? readClientLocaleChoice()
      if (!next) return
      clearPendingLangPersist()
      try {
        void api
          .fetcher('/api/v1/ui/lang', {
            method: 'PUT',
            keepalive: true,
            credentials: 'omit',
            headers: {
              Authorization: 'Bearer ' + api.token,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ lang: next }),
          })
          .then((res) => {
            if (disposed) return
            if (res && res.status === 403) {
              readOnlySession = true
              if (
                !hasSiblingLangSyncLease() &&
                deferredLangStorageLocale === null &&
                langStorageEpoch === flushStorageEpoch
              ) {
                setLangDirty(false)
              }
              registerSaver(null, undefined, save)
              return
            }
            if (
              res &&
              res.ok &&
              !persistInFlight &&
              pendingLocale === null &&
              retryTimer === undefined &&
              !hasSiblingLangSyncLease() &&
              deferredLangStorageLocale === null &&
              langStorageEpoch === flushStorageEpoch &&
              localLangChoiceEpoch === flushChoiceEpoch
            ) {
              setLangDirty(false)
            }
          })
          .catch(() => {
            // Best-effort unload flush; dirty flag remains set for next boot reconciliation.
          })
      } catch {
        // Best-effort unload flush; dirty flag remains set for next boot reconciliation.
      }
    }
    const onVisibility = () => {
      if (readOnlySession || disposed) return
      if (document.visibilityState === 'hidden') {
        const hadRetry = retryTimer !== undefined
        const superseded = hasSiblingLangSyncLease() || deferredLangStorageLocale !== null
        clearRetry()
        if (superseded) {
          clearPendingLangPersist()
          if (!persistInFlight && localSwitchPending === 0) {
            deferredLangStorageLocale = null
            reconcileFromSibling()
          } else if (!deferredLangStorageLocale) {
            clearClientLocaleStorageFallback()
            const siblingLocale = readClientLocaleChoice()
            if (siblingLocale) deferredLangStorageLocale = siblingLocale
          }
          return
        }
        if (!persistInFlight && pendingLocale === null && localSwitchPending === 0 && isLangDirty()) {
          const latestLocal = readClientLocaleChoice()
          if (latestLocal) {
            retrying = true
            enqueueLangPersist(latestLocal, save)
          }
        } else if (hadRetry && !persistInFlight && localSwitchPending === 0) {
          reconcileFromSibling()
        }
      }
    }
    window.addEventListener('pagehide', flushKeepalive)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      disposed = true
      clearRetry()
      putController.abort()
      window.removeEventListener('pagehide', flushKeepalive)
      document.removeEventListener('visibilitychange', onVisibility)
      registerSaver(null, undefined, save)
      releaseLangSyncLease()
    }
  }, [api, guest, registerSaver])

  useEffect(() => {
    if (guest || isLangDirty() || hasActiveLangSyncLease()) return
    const startEpoch = localLangChoiceEpoch
    const controller = new AbortController()
    api
      .request<{ lang?: string; version?: number }>('/ui/lang', { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted || localLangChoiceEpoch !== startEpoch || isLangDirty() || hasActiveLangSyncLease()) {
          return
        }
        // Only override local / browser-detected locale when the host holds an explicit saved preference newer than last seen.
        if (typeof res?.version !== 'number' || res.version <= 0 || res.version <= lastRemoteLangVersion) return
        lastRemoteLangVersion = res.version
        const parsed = normalizeLocale(res?.lang)
        if (parsed) applyRemoteLang(parsed)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [api, guest, applyRemoteLang])
}
