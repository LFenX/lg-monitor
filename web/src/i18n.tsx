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
import { zhCore } from './locales/zh-core'
import type { MessageKey } from './locales/zh'

export type { Lang, LocaleOption, MessageKey, MessageParams }
export { LOCALE_OPTIONS, getLocaleOption, langOptions, normalizeLocale, resolveLocale } from './locales/meta'

const langEvent = 'lgmon:lang'
const langReconcileEvent = 'lgmon:lang-reconcile'

export type LocaleSwitchResult = 'applied' | 'superseded' | 'failed'
export type LocaleNamespace = 'assistant' | 'settings' | 'views' | 'uidiy'

const ALL_NAMESPACES: readonly LocaleNamespace[] = ['assistant', 'settings', 'views', 'uidiy']

const NAMESPACE_LOADERS: Record<Lang, Record<LocaleNamespace, () => Promise<Record<string, string>>>> = {
  zh: {
    assistant: () => import('./locales/zh-assistant').then((mod) => mod.zhAssistant),
    settings: () => import('./locales/zh-settings').then((mod) => mod.zhSettings),
    views: () => import('./locales/zh-views').then((mod) => mod.zhViews),
    uidiy: () => import('./locales/zh-uidiy').then((mod) => mod.zhUidiy),
  },
  en: {
    assistant: () => import('./locales/en-assistant').then((mod) => mod.enAssistant),
    settings: () => import('./locales/en-settings').then((mod) => mod.enSettings),
    views: () => import('./locales/en-views').then((mod) => mod.enViews),
    uidiy: () => import('./locales/en-uidiy').then((mod) => mod.enUidiy),
  },
}

let zhDict: Record<string, string> = { ...zhCore }
let enDict: Record<string, string> = {}
let enCoreLoaded = false
let enCorePromise: Promise<void> | null = null
let activeTargetLang: Lang = defaultLang
let namespaceVersion = 0
const loadedNamespaces: Record<Lang, Set<LocaleNamespace>> = {
  zh: new Set<LocaleNamespace>(),
  en: new Set<LocaleNamespace>(),
}
const requestedNamespaces = new Set<LocaleNamespace>()
const inFlightNamespaces = new Map<string, Promise<void>>()
const namespaceListeners = new Set<() => void>()

let testLoaderOverride: ((next: Lang) => Promise<Record<MessageKey, string>>) | null = null
let testNamespaceLoaderOverride: ((target: Lang, ns: LocaleNamespace) => Promise<Record<string, string>>) | null = null

function bumpNamespaceVersion() {
  namespaceVersion += 1
  for (const listener of namespaceListeners) {
    listener()
  }
}

export function preloadTestLocales(zhFull: Record<MessageKey, string>, enFull: Record<MessageKey, string>) {
  zhDict = { ...zhFull }
  enDict = { ...enFull }
  enCoreLoaded = true
  for (const ns of ALL_NAMESPACES) {
    loadedNamespaces.zh.add(ns)
    loadedNamespaces.en.add(ns)
  }
  bumpNamespaceVersion()
}

export function resetLocaleLoaderForTest(
  override: ((next: Lang) => Promise<Record<MessageKey, string>>) | null = null,
) {
  testLoaderOverride = override
  enCoreLoaded = false
  enDict = {}
  enCorePromise = null
  loadedNamespaces.en.clear()
  for (const key of Array.from(inFlightNamespaces.keys())) {
    if (key.startsWith('en:')) inFlightNamespaces.delete(key)
  }
  bumpNamespaceVersion()
}

export function resetLocaleNamespacesForTest(
  override: ((target: Lang, ns: LocaleNamespace) => Promise<Record<string, string>>) | null = null,
  coreOverride: ((next: Lang) => Promise<Record<string, string>>) | null = null,
) {
  testLoaderOverride = coreOverride as ((next: Lang) => Promise<Record<MessageKey, string>>) | null
  testNamespaceLoaderOverride = override
  zhDict = { ...zhCore }
  enDict = {}
  enCoreLoaded = false
  enCorePromise = null
  activeTargetLang = defaultLang
  loadedNamespaces.zh.clear()
  loadedNamespaces.en.clear()
  requestedNamespaces.clear()
  inFlightNamespaces.clear()
  bumpNamespaceVersion()
}

export function isLocaleNamespaceLoaded(ns: LocaleNamespace, target?: Lang): boolean {
  const resolved = target ?? activeTargetLang
  return loadedNamespaces[resolved].has(ns)
}

function inferNamespaceFromKey(key: string): LocaleNamespace | null {
  if (key.startsWith('as_')) return 'assistant'
  if (key.startsWith('st_')) return 'settings'
  if (key.startsWith('vw_')) return 'views'
  if (
    key.startsWith('uidiy') ||
    key.startsWith('uc') ||
    key.startsWith('rollback') ||
    key === 'updateCardAria' ||
    key === 'updateApproxSize'
  ) {
    return 'uidiy'
  }
  return null
}

function loadSingleNamespace(target: Lang, ns: LocaleNamespace): Promise<void> {
  if (loadedNamespaces[target].has(ns)) return Promise.resolve()
  const flightKey = `${target}:${ns}`
  const existing = inFlightNamespaces.get(flightKey)
  if (existing) return existing
  const loader = testNamespaceLoaderOverride
    ? () => testNamespaceLoaderOverride!(target, ns)
    : NAMESPACE_LOADERS[target][ns]
  const promise = Promise.resolve()
    .then(() => loader())
    .then((dict) => {
      // i18n-exempt: core locale catalog selector
      if (target === 'zh') {
        Object.assign(zhDict, dict)
      } else {
        Object.assign(enDict, dict)
      }
      loadedNamespaces[target].add(ns)
      bumpNamespaceVersion()
    })
    .finally(() => {
      if (inFlightNamespaces.get(flightKey) === promise) {
        inFlightNamespaces.delete(flightKey)
      }
    })
  inFlightNamespaces.set(flightKey, promise)
  return promise
}

export function loadLocaleNamespace(ns: LocaleNamespace, target?: Lang): Promise<void> {
  requestedNamespaces.add(ns)
  return loadSingleNamespace(target ?? activeTargetLang, ns)
}

export function ensureLocaleNamespace(...namespaces: LocaleNamespace[]): Promise<void> {
  const target = activeTargetLang
  const tasks: Promise<void>[] = []
  // Wait for en-core alongside feature namespaces during cold English boot so lazy routes
  // never mount under temporary zh fallback and trigger wasted zh namespace downloads.
  // i18n-exempt: core locale catalog selector
  if (target === 'en' && !enCoreLoaded) {
    tasks.push(loadEnCore())
  }
  for (const ns of namespaces) {
    requestedNamespaces.add(ns)
    if (!loadedNamespaces[target].has(ns)) {
      tasks.push(loadSingleNamespace(target, ns))
    }
  }
  if (tasks.length === 0) return Promise.resolve()
  return Promise.all(tasks).then(() => undefined)
}

function loadEnCore(): Promise<void> {
  if (enCoreLoaded) return Promise.resolve()
  if (!enCorePromise) {
    const useOverride = !!testLoaderOverride
    const markAllNamespaces = useOverride && !testNamespaceLoaderOverride
    const loader = testLoaderOverride
      ? () => testLoaderOverride!('en')
      : () => import('./locales/en-core').then((mod) => mod.enCore)
    enCorePromise = Promise.resolve()
      .then(() => loader())
      .then((dict) => {
        Object.assign(enDict, dict)
        enCoreLoaded = true
        if (markAllNamespaces) {
          for (const ns of ALL_NAMESPACES) loadedNamespaces.en.add(ns)
        }
        bumpNamespaceVersion()
      })
      .finally(() => {
        enCorePromise = null
      })
  }
  return enCorePromise
}

async function loadLocaleMessages(next: Lang): Promise<void> {
  if (next === 'en') {
    await loadEnCore()
  }
  // Ensure every feature namespace already active in this session is also loaded for the target locale.
  while (true) {
    const missing = Array.from(requestedNamespaces).filter((ns) => !loadedNamespaces[next].has(ns))
    if (missing.length === 0) break
    await Promise.all(missing.map((ns) => loadSingleNamespace(next, ns)))
  }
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

function lookupMessage(target: Lang, key: MessageKey): string {
  // i18n-exempt: core locale catalog selector
  if (target === 'en' && enCoreLoaded) {
    const enVal = enDict[key]
    if (enVal !== undefined) return enVal
    const inferred = inferNamespaceFromKey(key)
    if (inferred && !loadedNamespaces.en.has(inferred)) {
      queueMicrotask(() => {
        void loadLocaleNamespace(inferred, 'en').catch(() => undefined)
      })
    }
    return zhDict[key] ?? ''
  }
  const zhVal = zhDict[key]
  if (zhVal !== undefined) return zhVal
  const inferred = inferNamespaceFromKey(key)
  // Do not speculatively fetch zh namespaces when English is the active target locale
  // (e.g. during cold English boot before en-core finishes).
  // i18n-exempt: core locale catalog selector
  if (inferred && !loadedNamespaces.zh.has(inferred) && activeTargetLang === 'zh') {
    queueMicrotask(() => {
      void loadLocaleNamespace(inferred, 'zh').catch(() => undefined)
    })
  }
  return ''
}

export function translate(lang: Lang, key: MessageKey, params?: MessageParams): string {
  return formatMessage(lookupMessage(lang, key), params, lang)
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
    t: (key, params) => formatMessage(lookupMessage(defaultLang, key), params, defaultLang),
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
  const [lang, setLangState] = useState<Lang>(() => (bootLang === 'en' && !enCoreLoaded ? defaultLang : bootLang))
  const [nsVersion, setNsVersion] = useState<number>(() => namespaceVersion)
  const saverRef = useRef<LangSaver | null>(null)
  const saverErrorRef = useRef<((failed: Lang) => void) | undefined>(undefined)
  const switchSeqRef = useRef(0)
  const wantedLangRef = useRef<Lang>(bootLang)
  const bootEnPendingRef = useRef(bootLang === 'en' && !enCoreLoaded)
  const langRef = useRef<Lang>(lang)
  langRef.current = lang
  activeTargetLang = wantedLangRef.current
  const localSwitchSeqRef = useRef(0)

  useEffect(() => {
    const syncNamespaceAndBoot = () => {
      // Promote cold-boot English state synchronously when en-core finishes so a lazy route
      // unblocking on the same tick mounts directly under lang='en' with zero zh fallback frame.
      if (bootEnPendingRef.current && enCoreLoaded && wantedLangRef.current === 'en') {
        bootEnPendingRef.current = false
        if (typeof document !== 'undefined') {
          document.documentElement.lang = getLocaleOption('en').htmlLang
        }
        setLangState((current) => (current === 'en' ? current : 'en'))
      }
      setNsVersion((prev) => (prev === namespaceVersion ? prev : namespaceVersion))
    }
    namespaceListeners.add(syncNamespaceAndBoot)
    syncNamespaceAndBoot()
    return () => {
      namespaceListeners.delete(syncNamespaceAndBoot)
    }
  }, [])

  const activateLang = useCallback(
    async (next: Lang, persistChoice: boolean): Promise<LocaleSwitchResult> => {
      const seq = ++switchSeqRef.current
      const startStorageEpoch = langStorageEpoch
      if (persistChoice || next !== 'en') {
        bootEnPendingRef.current = false
      }
      wantedLangRef.current = next
      activeTargetLang = next
      const needsLoad =
        (next === 'en' && !enCoreLoaded) ||
        Array.from(requestedNamespaces).some((ns) => !loadedNamespaces[next].has(ns))
      if (needsLoad) {
        try {
          await loadLocaleMessages(next)
          if (switchSeqRef.current !== seq) return 'superseded'
        } catch {
          if (switchSeqRef.current !== seq) return 'superseded'
          bootEnPendingRef.current = false
          // Restore wantedLangRef and <html lang> to match the still-committed UI locale.
          wantedLangRef.current = langRef.current
          activeTargetLang = langRef.current
          if (typeof document !== 'undefined') {
            document.documentElement.lang = getLocaleOption(langRef.current).htmlLang
          }
          return 'failed'
        }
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
        activeTargetLang = langRef.current
        if (typeof document !== 'undefined') {
          document.documentElement.lang = getLocaleOption(langRef.current).htmlLang
        }
        return 'superseded'
      }
      bootEnPendingRef.current = false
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
    if (wantedLangRef.current === 'en' && !enCoreLoaded && lang === defaultLang) return
    document.documentElement.lang = getLocaleOption(lang).htmlLang
  }, [lang])

  useEffect(() => {
    if (wantedLangRef.current === 'en' && langRef.current !== 'en') {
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
    void nsVersion
    return {
      lang,
      setLang,
      t: (key, params) => formatMessage(lookupMessage(lang, key), params, lang),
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
  }, [lang, nsVersion, setLang, registerSaver, applyRemoteLang])

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useLocaleNamespace(...namespaces: LocaleNamespace[]) {
  const { lang } = useI18n()
  const key = namespaces.join(',')
  useEffect(() => {
    if (!key) return
    const list = key.split(',') as LocaleNamespace[]
    void Promise.all(list.map((ns) => loadLocaleNamespace(ns, lang))).catch(() => undefined)
  }, [key, lang])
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
