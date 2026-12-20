/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API } from './api'
import {
  I18nProvider,
  notifyServerLang,
  resetLangPersistQueueForTest,
  resetLocaleLoaderForTest,
  useI18n,
  useLangSync,
} from './i18n'
import { LanguageSwitcher } from './LanguageSwitcher'
import {
  extractTemplatePlaceholders,
  formatMessage,
  formatNumber,
  formatPercent,
  matchBrowserLocale,
  normalizeLocale,
  parseAcceptLanguage,
  resolveLocale,
} from './locales/meta'

beforeEach(() => {
  localStorage.clear()
  resetLocaleLoaderForTest()
  resetLangPersistQueueForTest()
})

afterEach(() => {
  resetLocaleLoaderForTest()
  resetLangPersistQueueForTest()
})

describe('i18n locale resolution and ICU formatting', () => {
  it('normalizes BCP-47 tags and parses Accept-Language headers with quality weights', () => {
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh')
    expect(normalizeLocale('zh_TW')).toBe('zh')
    expect(normalizeLocale('en-GB')).toBe('en')
    expect(normalizeLocale('EN-us')).toBe('en')
    expect(normalizeLocale('fr-FR')).toBeNull()
    expect(normalizeLocale('')).toBeNull()

    expect(parseAcceptLanguage('fr-FR,en-US;q=0.9,zh-CN;q=0.7')).toEqual(['fr-FR', 'en-US', 'zh-CN'])
    expect(matchBrowserLocale('ja-JP;q=0.9,en-GB;q=0.8')).toBe('en')
    expect(matchBrowserLocale(['zh-Hant-TW', 'en-US'])).toBe('zh')
    expect(matchBrowserLocale(['de-DE'])).toBe('zh')

    expect(resolveLocale({ accountLocale: 'en', manualLocale: 'zh', browserLanguages: ['zh-CN'] })).toBe('en')
    expect(resolveLocale({ manualLocale: 'en', browserLanguages: ['zh-CN'] })).toBe('en')
    expect(resolveLocale({ browserLanguages: ['en-US'] })).toBe('en')
    expect(resolveLocale({})).toBe('zh')
  })

  it('formats simple placeholders, ICU plurals, # token, and extracts variables accurately', () => {
    const tpl = '{count, plural, =0 {No alerts} one {# alert} other {# alerts}} on {host}'
    expect(formatMessage(tpl, { count: 0, host: 'web-1' }, 'en')).toBe('No alerts on web-1')
    expect(formatMessage(tpl, { count: 1, host: 'web-1' }, 'en')).toBe('1 alert on web-1')
    expect(formatMessage(tpl, { count: 5, host: 'web-1' }, 'en')).toBe('5 alerts on web-1')
    expect(extractTemplatePlaceholders(tpl)).toEqual(new Set(['count', 'host']))
  })

  it('formats numbers and percentages using locale-appropriate Intl rules', () => {
    expect(formatNumber('en', 12345)).toBe('12,345')
    expect(formatPercent('en', 0.995, 1)).toBe('99.5%')
  })
})

describe('LanguageSwitcher & atomic locale switching', () => {
  it('switches locales via endonym pill popover without reload and updates document lang', async () => {
    const user = userEvent.setup()
    function Probe() {
      const { lang, t } = useI18n()
      return (
        <div>
          <span data-testid="lang">{lang}</span>
          <span data-testid="title">{t('settingsTitle')}</span>
          <LanguageSwitcher variant="pill" />
        </div>
      )
    }

    render(
      <I18nProvider initialLocale="zh">
        <Probe />
      </I18nProvider>,
    )

    expect(screen.getByTestId('lang')).toHaveTextContent('zh')
    expect(screen.getByTestId('title')).toHaveTextContent('设置')
    expect(document.documentElement.lang).toBe('zh-CN')

    await user.click(screen.getByRole('button', { name: /界面语言/ }))
    const menu = screen.getByRole('menu', { name: '选择界面语言' })
    expect(within(menu).getByText('简体中文')).toBeInTheDocument()
    expect(within(menu).getByText('English')).toBeInTheDocument()

    await user.click(within(menu).getByRole('menuitemradio', { name: /English/ }))
    await waitFor(() => expect(screen.getByTestId('lang')).toHaveTextContent('en'))
    expect(screen.getByTestId('title')).toHaveTextContent('Settings')
    expect(document.documentElement.lang).toBe('en')
  })

  it('recovers cleanly when the English pack fails to load once, keeping zh intact until retry succeeds', async () => {
    const user = userEvent.setup()
    let failNext = true
    const realEn = (await import('./locales/en')).en
    resetLocaleLoaderForTest(async () => {
      if (failNext) {
        failNext = false
        throw new Error('simulated chunk network failure')
      }
      return realEn
    })

    function Harness() {
      const { lang, setLang } = useI18n()
      const [status, setStatus] = useState('')
      return (
        <div>
          <span data-testid="lang">{lang}</span>
          <span data-testid="status">{status}</span>
          <button type="button" onClick={() => void setLang('en').then(setStatus)}>
            to-en
          </button>
        </div>
      )
    }
    const { useState } = await import('react')

    render(
      <I18nProvider initialLocale="zh">
        <Harness />
      </I18nProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'to-en' }))
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('failed'))
    expect(screen.getByTestId('lang')).toHaveTextContent('zh')

    await user.click(screen.getByRole('button', { name: 'to-en' }))
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('applied'))
    expect(screen.getByTestId('lang')).toHaveTextContent('en')
  })

  it('serializes rapid persistence writes in last-write-wins order', async () => {
    const user = userEvent.setup()
    const saved: string[] = []
    const gate: { release: (() => void) | null } = { release: null }
    const saver = vi.fn(
      (next: string) =>
        new Promise<void>((resolve) => {
          saved.push(next)
          if (saved.length === 1) {
            gate.release = resolve
          } else {
            resolve()
          }
        }),
    )

    function QueueProbe() {
      const { setLang, registerSaver } = useI18n()
      useEffect(() => {
        registerSaver(saver)
        return () => registerSaver(null)
      }, [registerSaver])
      return (
        <>
          <button type="button" onClick={() => void setLang('en')}>
            en
          </button>
          <button type="button" onClick={() => void setLang('zh')}>
            zh
          </button>
        </>
      )
    }
    const { useEffect } = await import('react')

    render(
      <I18nProvider initialLocale="zh">
        <QueueProbe />
      </I18nProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'en' }))
    await waitFor(() => expect(saved).toEqual(['en']))
    // Queue rapid switches while first save is still in flight.
    await user.click(screen.getByRole('button', { name: 'zh' }))
    await user.click(screen.getByRole('button', { name: 'en' }))
    await user.click(screen.getByRole('button', { name: 'zh' }))
    expect(saved).toEqual(['en'])

    gate.release?.()
    await waitFor(() => expect(saved).toEqual(['en', 'zh']))
  })

  it('clears stale lgmon.lang.dirty.v1 when adopting a newer remote SSE language', () => {
    localStorage.setItem('lgmon.lang.dirty.v1', '1')
    localStorage.setItem('lgmon-lang', 'en')
    notifyServerLang('zh', 9999999999999)
    expect(localStorage.getItem('lgmon-lang')).toBe('zh')
    expect(localStorage.getItem('lgmon.lang.dirty.v1')).toBeNull()
  })

  it('flushes in-flight PUT /ui/lang with keepalive on pagehide and keeps retries working under QuotaExceededError', async () => {
    vi.useFakeTimers()
    try {
      let failFirst = true
      const calls: { method: string; keepalive?: boolean; lang?: string }[] = []
      const fetcher: typeof fetch = vi.fn((_input, init) => {
        const method = (init?.method || 'GET').toUpperCase()
        if (method === 'GET') {
          return Promise.resolve(new Response(JSON.stringify({ lang: 'zh', version: 1 }), { status: 200 }))
        }
        const body = JSON.parse(String(init?.body || '{}')) as { lang?: string }
        calls.push({ method, keepalive: init?.keepalive, lang: body.lang })
        if (failFirst && !init?.keepalive) {
          failFirst = false
          return Promise.resolve(new Response(JSON.stringify({ error: 'busy' }), { status: 503 }))
        }
        return Promise.resolve(new Response(JSON.stringify({ lang: body.lang, version: 2 }), { status: 200 }))
      })
      const api = new API('tok', fetcher)
      // Simulate full localStorage (setItem throws QuotaExceededError while getItem still returns stale 'zh').
      localStorage.setItem('lgmon-lang', 'zh')
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      })

      let triggerEn!: () => Promise<unknown>
      function SyncProbe() {
        useLangSync(api, false)
        const { lang, setLang } = useI18n()
        triggerEn = () => setLang('en')
        return <span data-testid="synced-lang">{lang}</span>
      }

      const { unmount } = render(
        <I18nProvider initialLocale="zh">
          <SyncProbe />
        </I18nProvider>,
      )

      await act(async () => {
        await triggerEn()
      })
      expect(screen.getByTestId('synced-lang')).toHaveTextContent('en')
      expect(calls).toEqual([{ method: 'PUT', keepalive: undefined, lang: 'en' }])

      // Advance retry timer: must retry 'en' via in-memory fallback instead of reverting to stale 'zh'.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600)
      })
      expect(calls).toEqual([
        { method: 'PUT', keepalive: undefined, lang: 'en' },
        { method: 'PUT', keepalive: undefined, lang: 'en' },
      ])
      expect(screen.getByTestId('synced-lang')).toHaveTextContent('en')

      setItemSpy.mockRestore()

      // Verify pagehide keepalive flush when a PUT fails and enters backoff.
      failFirst = true
      await act(async () => {
        await triggerEn()
      })
      await act(async () => {
        window.dispatchEvent(new Event('pagehide'))
      })
      expect(calls.some((c) => c.method === 'PUT' && c.keepalive === true && c.lang === 'en')).toBe(true)
      unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts async locale switch when superseded by sibling storage and ignores stale boot GET', async () => {
    let releaseChunk!: (dict: Record<string, string>) => void
    resetLocaleLoaderForTest(
      () =>
        new Promise((resolve) => {
          releaseChunk = resolve
        }),
    )
    let releaseBootGet!: () => void
    const puts: string[] = []
    const fetcher: typeof fetch = vi.fn((_input, init) => {
      const method = (init?.method || 'GET').toUpperCase()
      if (method === 'GET') {
        return new Promise<Response>((resolve) => {
          releaseBootGet = () => resolve(new Response(JSON.stringify({ lang: 'en', version: 100 }), { status: 200 }))
        })
      }
      const body = JSON.parse(String(init?.body || '{}')) as { lang?: string }
      puts.push(body.lang || '')
      return Promise.resolve(new Response(JSON.stringify({ lang: body.lang, version: 200 }), { status: 200 }))
    })
    const api = new API('tok', fetcher)
    let triggerEn!: () => Promise<string>
    function Probe() {
      useLangSync(api, false)
      const { lang, setLang } = useI18n()
      triggerEn = () => setLang('en')
      return <span data-testid="race-lang">{lang}</span>
    }

    const { unmount } = render(
      <I18nProvider initialLocale="zh">
        <Probe />
      </I18nProvider>,
    )

    // Sibling commits 'zh' via storage while boot GET ('en', v100) is in-flight.
    localStorage.setItem('lgmon-lang', 'zh')
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'lgmon-lang', newValue: 'zh' }))
    })
    await act(async () => {
      releaseBootGet()
      await Promise.resolve()
    })
    expect(screen.getByTestId('race-lang')).toHaveTextContent('zh')

    // Start async switch to 'en'; before chunk loads, sibling switches to 'zh' and acquires lease.
    let switchResult = ''
    let switchPromise!: Promise<string>
    await act(async () => {
      switchPromise = triggerEn()
      localStorage.setItem('lgmon-lang', 'zh')
      localStorage.setItem('lgmon.lang.sync.v1', JSON.stringify({ t: 'sibling-tab', u: Date.now() + 15000 }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'lgmon-lang', newValue: 'zh' }))
    })
    const { en } = await import('./locales/en')
    await act(async () => {
      releaseChunk(en as unknown as Record<string, string>)
      switchResult = await switchPromise
    })
    expect(switchResult).toBe('superseded')
    expect(screen.getByTestId('race-lang')).toHaveTextContent('zh')
    expect(localStorage.getItem('lgmon-lang')).toBe('zh')
    expect(puts).toEqual([])
    unmount()
  })
})
