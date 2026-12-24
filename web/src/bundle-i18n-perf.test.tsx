/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import fs from 'node:fs'
import path from 'node:path'
import { Suspense, lazy, useState } from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API } from './api'
import { App } from './App'
import { Avatar, byOwner } from './AvatarBadge'
import { State } from './state'
import {
  I18nProvider,
  ensureLocaleNamespace,
  isLocaleNamespaceLoaded,
  preloadTestLocales,
  resetLocaleNamespacesForTest,
  translate,
  useI18n,
} from './i18n'
import { en } from './locales/en'
import { zh } from './locales/zh'
import { zhCore } from './locales/zh-core'
import { StyleStudioTrigger, OPEN_STUDIO_EVENT, openStyleStudio } from './StyleStudioTrigger'
import { TopMenuBar } from './TopMenuBar'

const SRC_DIR = path.resolve(__dirname)
const WEB_DIR = path.resolve(__dirname, '..')

afterEach(() => {
  preloadTestLocales(zh, en)
  localStorage.clear()
})

describe('U68-06 bundle slimming & static leak guards', () => {
  it('removes dead echarts dependency from package.json and has zero imports in web/src', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(pkg.dependencies?.echarts).toBeUndefined()
    expect(pkg.devDependencies?.echarts).toBeUndefined()

    const files = fs.readdirSync(SRC_DIR).filter((f) => /\.(ts|tsx)$/.test(f) && !f.includes('.test.'))
    for (const file of files) {
      const content = fs.readFileSync(path.join(SRC_DIR, file), 'utf8')
      expect(content, `${file} must not import echarts`).not.toMatch(/from\s+['"]echarts(?:\/[^'"]*)?['"]/)
    }
  })

  it('eliminates static locale leaks in i18n.tsx, prompts.ts, and assistant-ansi.ts', () => {
    const promptsSrc = fs.readFileSync(path.join(SRC_DIR, 'prompts.ts'), 'utf8')
    expect(promptsSrc).not.toMatch(/from\s+['"]\.\/locales\/en-settings['"]/)
    expect(promptsSrc).not.toMatch(/^\s*import\s+\{[^}]*\bzhSettings\b/m)

    const ansiSrc = fs.readFileSync(path.join(SRC_DIR, 'assistant-ansi.ts'), 'utf8')
    expect(ansiSrc).not.toMatch(/from\s+['"]\.\/locales\/en-assistant['"]/)
    expect(ansiSrc).not.toMatch(/^\s*import\s+\{[^}]*\bzhAssistant\b/m)

    const i18nSrc = fs.readFileSync(path.join(SRC_DIR, 'i18n.tsx'), 'utf8')
    expect(i18nSrc).not.toMatch(/^\s*import\s+\{[^}]*\bzh\b[^}]*\}\s+from\s+['"]\.\/locales\/zh['"]/m)
    expect(i18nSrc).not.toMatch(/^\s*import\s+\{[^}]*\ben\b[^}]*\}\s+from\s+['"]\.\/locales\/en['"]/m)
  })

  it('keeps StyleStudio, AndroidSettings, and android.css lazy in App.tsx and splits studio CSS cleanly', () => {
    const appSrc = fs.readFileSync(path.join(SRC_DIR, 'App.tsx'), 'utf8')
    expect(appSrc).not.toMatch(/^\s*import\s+\{[^}]*\bStyleStudio\b/m)
    expect(appSrc).not.toMatch(/^\s*import\s+\{[^}]*\bAndroidHostSwitcherDialog\b/m)
    expect(appSrc).not.toMatch(/^\s*import\s+['"]\.\/android\.css['"]/m)

    const uidiyCss = fs.readFileSync(path.join(SRC_DIR, 'uidiy.css'), 'utf8')
    const studioCss = fs.readFileSync(path.join(SRC_DIR, 'uidiy-studio.css'), 'utf8')
    expect(uidiyCss).toContain('.lm-uidiy-trigger')
    expect(uidiyCss).toContain('.lm-rollback-dialog-actions')
    expect(uidiyCss).not.toMatch(/^\.el-studio\b/m)
    expect(uidiyCss).not.toMatch(/^\.el-cp\b/m)
    expect(studioCss).toMatch(/^\.el-studio\b/m)
    expect(studioCss).toMatch(/^\.el-cp\b/m)

    const styleStudioSrc = fs.readFileSync(path.join(SRC_DIR, 'StyleStudio.tsx'), 'utf8')
    expect(styleStudioSrc).toMatch(/import\s+['"]\.\/uidiy-studio\.css['"]/)
  })

  it('ensures build-redirected core locale keys and AvatarBadge consumers remain strictly within subsets', () => {
    // Every key accessed via zh.* in glyphs.tsx and status.tsx must exist identically in zhCore.
    const requiredCoreKeys = [
      'kindPort',
      'kindUrl',
      'kindService',
      'kindProcess',
      'kindTask',
      'kindJob',
      'kindOther',
      'healthUp',
      'healthDown',
      'healthUnknown',
      'healthPaused',
      'healthEmpty',
    ] as const
    for (const key of requiredCoreKeys) {
      expect(zhCore[key]).toBe(zh[key])
    }

    // Eager AvatarBadge-redirected files must only import Avatar and/or byOwner from './avatar'.
    const allowedBadgeExports = new Set(['Avatar', 'byOwner'])
    for (const file of ['Board.tsx', 'External.tsx', 'VisitorBar.tsx', 'rail.tsx', 'relations.tsx', 'side.tsx']) {
      const src = fs.readFileSync(path.join(SRC_DIR, file), 'utf8')
      const match = src.match(/import\s+\{([^}]+)\}\s+from\s+['"]\.\/avatar['"]/)
      expect(match, `${file} should import from ./avatar`).toBeTruthy()
      const imported = match![1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      for (const name of imported) {
        expect(allowedBadgeExports.has(name), `${file} imported unexpected ${name} from ./avatar`).toBe(true)
      }
    }

    const badgeSrc = fs.readFileSync(path.join(SRC_DIR, 'AvatarBadge.tsx'), 'utf8')
    expect(badgeSrc).not.toMatch(/^\s*import\s+.*from\s+['"]\.\/critters['"]/m)
  })
})

describe('U68-06 dynamic i18n namespace loading, dedup, and locale switching', () => {
  it('loads only core keys initially, deduplicates concurrent namespace loads, and switches locales with active namespaces', async () => {
    const loads: string[] = []
    resetLocaleNamespacesForTest(async (target, ns): Promise<Record<string, string>> => {
      loads.push(`${target}:${ns}`)
      if (target === 'zh') {
        if (ns === 'settings') return { st_prSetupTitle: zh.st_prSetupTitle }
        if (ns === 'assistant') return { as_toolCall: zh.as_toolCall }
        if (ns === 'uidiy') return { uidiyUndoTitle: zh.uidiyUndoTitle }
        return { vw_avatarPickerTitle: zh.vw_avatarPickerTitle }
      }
      if (ns === 'settings') return { st_prSetupTitle: en.st_prSetupTitle }
      if (ns === 'assistant') return { as_toolCall: en.as_toolCall }
      if (ns === 'uidiy') return { uidiyUndoTitle: en.uidiyUndoTitle }
      return { vw_avatarPickerTitle: en.vw_avatarPickerTitle }
    })

    expect(isLocaleNamespaceLoaded('assistant', 'zh')).toBe(false)
    expect(isLocaleNamespaceLoaded('settings', 'zh')).toBe(false)
    expect(isLocaleNamespaceLoaded('views', 'zh')).toBe(false)
    expect(isLocaleNamespaceLoaded('uidiy', 'zh')).toBe(false)

    // Concurrent requests for the same namespace must deduplicate to exactly one loader call.
    await Promise.all([
      ensureLocaleNamespace('settings'),
      ensureLocaleNamespace('settings'),
      ensureLocaleNamespace('settings'),
    ])
    expect(loads).toEqual(['zh:settings'])
    expect(isLocaleNamespaceLoaded('settings', 'zh')).toBe(true)

    function Probe() {
      const { lang, setLang, t } = useI18n()
      return (
        <div>
          <span data-testid="lang">{lang}</span>
          <span data-testid="core">{t('boards')}</span>
          <span data-testid="settings">{t('st_prSetupTitle')}</span>
          <span data-testid="assistant">{t('as_toolCall')}</span>
          <button type="button" onClick={() => void setLang('en')}>
            to-en
          </button>
        </div>
      )
    }

    const user = userEvent.setup()
    render(
      <I18nProvider initialLocale="zh">
        <Probe />
      </I18nProvider>,
    )

    // Core and preloaded settings resolve synchronously; unloaded assistant self-heals automatically.
    expect(screen.getByTestId('core')).toHaveTextContent(zh.boards)
    expect(screen.getByTestId('settings')).toHaveTextContent(zh.st_prSetupTitle)
    await waitFor(() => expect(screen.getByTestId('assistant')).toHaveTextContent(zh.as_toolCall))
    expect(loads).toContain('zh:assistant')

    // Switching to English must load active namespaces (settings + assistant) for en before committing.
    await user.click(screen.getByRole('button', { name: 'to-en' }))
    await waitFor(() => expect(screen.getByTestId('lang')).toHaveTextContent('en'))
    expect(screen.getByTestId('core')).toHaveTextContent(en.boards)
    expect(screen.getByTestId('settings')).toHaveTextContent(en.st_prSetupTitle)
    expect(screen.getByTestId('assistant')).toHaveTextContent(en.as_toolCall)
    expect(loads).toContain('en:settings')
    expect(loads).toContain('en:assistant')
  })

  it('awaits en-core alongside feature namespaces during cold English boot without triggering zh downloads', async () => {
    const nsLoads: string[] = []
    const observedRenders: string[] = []
    let enCoreCalls = 0
    let resolveEnCore!: (dict: Record<string, string>) => void
    const enCorePromise = new Promise<Record<string, string>>((resolve) => {
      resolveEnCore = resolve
    })

    resetLocaleNamespacesForTest(
      async (target, ns): Promise<Record<string, string>> => {
        nsLoads.push(`${target}:${ns}`)
        return { st_prSetupTitle: target === 'en' ? en.st_prSetupTitle : zh.st_prSetupTitle }
      },
      async () => {
        enCoreCalls += 1
        return enCorePromise
      },
    )

    function LazySettingsInner() {
      const { lang, t } = useI18n()
      const rendered = `${lang}:${t('boards')}:${t('st_prSetupTitle')}`
      observedRenders.push(rendered)
      return <span data-testid="lazy-settings">{rendered}</span>
    }

    const LazySettings = lazy(() =>
      ensureLocaleNamespace('settings').then(() => ({ default: LazySettingsInner })),
    )

    function BootProbe() {
      const { lang, t } = useI18n()
      return (
        <>
          <span data-testid="boot-lang">{`${lang}:${t('boards')}`}</span>
          <Suspense fallback={<span data-testid="lazy-loading">loading</span>}>
            <LazySettings />
          </Suspense>
        </>
      )
    }

    render(
      <I18nProvider initialLocale="en">
        <BootProbe />
      </I18nProvider>,
    )

    // While en-core is still pending, fast en-settings resolves but LazySettings stays suspended.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(nsLoads).toEqual(['en:settings'])
    expect(enCoreCalls).toBe(1)
    expect(screen.getByTestId('lazy-loading')).toBeInTheDocument()
    expect(observedRenders).toEqual([])

    // Once en-core resolves, LazySettings mounts directly under English with zero empty/zh renders.
    await act(async () => {
      resolveEnCore({ boards: en.boards })
      await Promise.resolve()
    })

    await waitFor(() =>
      expect(screen.getByTestId('lazy-settings')).toHaveTextContent(
        `en:${en.boards}:${en.st_prSetupTitle}`,
      ),
    )
    expect(nsLoads).toEqual(['en:settings'])
    expect(observedRenders.length).toBeGreaterThan(0)
    expect(observedRenders.every((entry) => entry === `en:${en.boards}:${en.st_prSetupTitle}`)).toBe(true)
    expect(translate('en', 'boards')).toBe(en.boards)
    expect(translate('en', 'st_prSetupTitle')).toBe(en.st_prSetupTitle)
    expect(screen.getByTestId('boot-lang')).toHaveTextContent(`en:${en.boards}`)
  })
})

describe('U68-06 lightweight AvatarBadge & StyleStudioTrigger behavior', () => {
  it('renders preset avatars synchronously and lazily resolves critter SVG avatars on demand', async () => {
    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <Avatar value="fiora-3" size={28} label="Alice" />
      </I18nProvider>,
    )
    const presetImg = screen.getByRole('img', { name: /Alice/ })
    expect(presetImg.getAttribute('src')).toBeTruthy()

    rerender(
      <I18nProvider initialLocale="zh">
        <Avatar value="lg-cat-3" size={28} label="Cat" />
      </I18nProvider>,
    )
    const critterImg = await screen.findByRole('img', { name: /Cat/ })
    expect(critterImg.getAttribute('src')).toMatch(/^data:image\/svg\+xml/)

    const grouped = byOwner([
      { fingerprint: 'fp-a', id: 'b1' },
      { fingerprint: 'fp-b', id: 'b2' },
      { fingerprint: 'fp-a', id: 'b3' },
    ] as Parameters<typeof byOwner>[0])
    expect(grouped.map(([k, v]) => [k, v.map((x) => x.id)])).toEqual([
      ['fp-a', ['b1', 'b3']],
      ['fp-b', ['b2']],
    ])
  })

  it('dispatches OPEN_STUDIO_EVENT from StyleStudioTrigger and programmatic openStyleStudio helper', async () => {
    const user = userEvent.setup()
    const received: Array<string | undefined> = []
    const onOpen = (e: Event) => {
      received.push((e as CustomEvent<{ tab?: string }>).detail?.tab)
    }
    window.addEventListener(OPEN_STUDIO_EVENT, onOpen)
    try {
      render(
        <I18nProvider initialLocale="zh">
          <StyleStudioTrigger />
        </I18nProvider>,
      )
      await user.click(screen.getByRole('button', { name: /UIDIY/ }))
      act(() => {
        openStyleStudio('colors')
      })
      expect(received).toEqual([undefined, 'colors'])
    } finally {
      window.removeEventListener(OPEN_STUDIO_EVENT, onOpen)
    }
  })

  it('supports isolated liveNode slot in TopMenuBar so memo(TopMenuBar) skips re-renders on live status ticks', () => {
    const pages = [{ href: '#/alerts', glyph: 'bell' as const, label: '告警', count: 0, match: false }]
    const noop = vi.fn()
    const brand = <span>brand</span>
    let liveButtonRenders = 0
    let setTick!: (n: number) => void

    function MockLiveStatus() {
      const [tick, setTickState] = useState(0)
      setTick = setTickState
      liveButtonRenders += 1
      return (
        <button type="button" className="lm-mb-live" title={`updated ${tick}s ago`}>
          实时
        </button>
      )
    }
    const liveNode = <MockLiveStatus />
    const stubFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/stream')) {
        return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    const api = new API('tok', stubFetch)

    const { rerender } = render(
      <I18nProvider initialLocale="zh">
        <State api={api} scope="admin" theme="light" keep={false}>
          <TopMenuBar
            isMobile={false}
            title="主面板"
            hash="#/"
            brand={brand}
            rail={false}
            toggleRail={noop}
            onOpenDrawer={noop}
            boardsActive
            pages={pages}
            guest={false}
            launcher={false}
            theme="light"
            onToggleTheme={noop}
            assistant={false}
            onToggleAssistant={noop}
            onOpenSearch={noop}
            onOpenShortcuts={noop}
            liveNode={liveNode}
          />
        </State>
      </I18nProvider>,
    )

    expect(screen.getByTitle('updated 0s ago')).toBeInTheDocument()
    const beforeRenders = liveButtonRenders

    // Re-rendering TopMenuBar with stable memoized props must not re-render its subtree.
    rerender(
      <I18nProvider initialLocale="zh">
        <State api={api} scope="admin" theme="light" keep={false}>
          <TopMenuBar
            isMobile={false}
            title="主面板"
            hash="#/"
            brand={brand}
            rail={false}
            toggleRail={noop}
            onOpenDrawer={noop}
            boardsActive
            pages={pages}
            guest={false}
            launcher={false}
            theme="light"
            onToggleTheme={noop}
            assistant={false}
            onToggleAssistant={noop}
            onOpenSearch={noop}
            onOpenShortcuts={noop}
            liveNode={liveNode}
          />
        </State>
      </I18nProvider>,
    )
    expect(liveButtonRenders).toBe(beforeRenders)

    // Updating state inside liveNode updates the tooltip independently.
    act(() => {
      setTick(15)
    })
    expect(screen.getByTitle('updated 15s ago')).toBeInTheDocument()
    expect(liveButtonRenders).toBe(beforeRenders + 1)
  })

  it('mounts StyleStudio lazily inside App only after openStyleStudio is triggered and opens directly on requested tab', async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/stream')) {
        return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (url.endsWith('/api/v1/boards')) {
        return json([
          {
            id: 'main',
            name: '主面板',
            monitors: [],
            summary: { services: 0, children: 0, up: 0, down: 0, unknown: 0, uptime: null, state: 'up' },
          },
        ])
      }
      if (url.endsWith('/api/v1/boards/main')) {
        return json({
          id: 'main',
          name: '主面板',
          monitors: [],
          items: [],
          unassigned: [],
          summary: { services: 0, children: 0, up: 0, down: 0, unknown: 0, uptime: null, state: 'up' },
        })
      }
      if (url.endsWith('/api/v1/ui/lang')) return json({ lang: 'zh', version: 1 })
      if (url.endsWith('/api/v1/ui/appearance')) return json({ updatedAt: 0 })
      if (url.endsWith('/api/v1/license/status')) return json({ required: false, state: 'not_required' })
      if (url.endsWith('/api/v1/notifications/pause')) return json({ active: false })
      return json({})
    }
    vi.stubGlobal('fetch', mockFetch)

    const boot = document.createElement('script')
    boot.id = 'lgmon-session'
    boot.type = 'application/json'
    boot.textContent = JSON.stringify({ token: 'fake-tok', scope: 'admin' })
    document.head.appendChild(boot)
    try {
      render(<App />)
      await screen.findByRole('button', { name: /打开 UIDIY 界面工坊/ })
      // StyleStudio must NOT be mounted in DOM until explicitly opened.
      expect(screen.queryByTestId('uidiy-studio')).toBeNull()

      act(() => {
        openStyleStudio('colors')
      })
      const studio = await screen.findByTestId('uidiy-studio')
      expect(studio).toBeInTheDocument()
      expect(await within(studio).findByRole('tab', { name: /配色/, selected: true })).toBeInTheDocument()
    } finally {
      boot.remove()
      vi.unstubAllGlobals()
    }
  })
})
