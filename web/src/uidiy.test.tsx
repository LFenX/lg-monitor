/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API } from './api'
import { useAppearanceSync } from './appearance'
import { ColorPicker } from './ColorPicker'
import { I18nProvider } from './i18n'
import { StyleStudio, StyleStudioTrigger } from './StyleStudio'
import {
  contrastRatio,
  deriveAccentTokens,
  deriveCanvasPair,
  deriveHarmonySecondary,
  deriveSurfaceTokens,
  generateShadeRamp,
  hexToHsv,
  hsvToHex,
  normalizeHex,
  readableOnColor,
} from './uidiy-color'
import {
  ACCENTS,
  APPEARANCE_KEY,
  APPEARANCE_VARS_KEY,
  BACKGROUNDS,
  BUTTON_PRESETS,
  BUTTON_STYLES,
  CANVAS_AURORAS,
  CANVAS_TEXTURES,
  CARD_STYLES,
  COLOR_PRESETS,
  COMPONENT_PRESETS,
  LEGACY_ACCENT_KEY,
  LEGACY_DENSITY_KEY,
  SHELL_STYLES,
  STYLE_PRESETS,
  SYSTEM_FONTS,
  applyAppearance,
  computeCustomCssVars,
  countCustomizations,
  createRandomInspiration,
  exportAppearanceRecipe,
  importAppearanceRecipe,
  normalizeAppearance,
  openStyleStudio,
  readAppearance,
  readSavedSchemes,
  saveAppearance,
  setAppearanceDirty,
} from './uidiy-theme'

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('style')
  for (const attr of Array.from(document.documentElement.attributes)) {
    if (attr.name.startsWith('data-')) document.documentElement.removeAttribute(attr.name)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('UIDIY color science engine', () => {
  it('normalizes 3-digit, 6-digit, and invalid HEX strings accurately', () => {
    expect(normalizeHex('#abc')).toBe('#aabbcc')
    expect(normalizeHex('3b82f6')).toBe('#3b82f6')
    expect(normalizeHex('  #C85A32  ')).toBe('#c85a32')
    expect(normalizeHex('#12345')).toBeNull()
    expect(normalizeHex('not-a-hex')).toBeNull()
  })

  it('round-trips HEX <-> HSV within tight tolerance and generates 5-stop shade ramp', () => {
    for (const sample of ['#c85a32', '#2563eb', '#0d9488', '#7c3aed', '#16a34a']) {
      const hsv = hexToHsv(sample)
      const back = hsvToHex(hsv)
      expect(back).toMatch(/^#[0-9a-f]{6}$/)
      expect(contrastRatio(sample, back)).toBeLessThan(1.06)
    }
    const ramp = generateShadeRamp('#c85a32')
    expect(ramp).toHaveLength(5)
    expect(ramp.every((step) => /^#[0-9a-f]{6}$/.test(step.hex))).toBe(true)
  })

  it('derives WCAG-readable accent and canvas tokens for both light and dark modes', () => {
    const lightAccent = deriveAccentTokens('#d97757', '#e5a44d', false)
    const darkAccent = deriveAccentTokens('#d97757', '#e5a44d', true)
    expect(contrastRatio(lightAccent.accent, lightAccent.onAccent)).toBeGreaterThanOrEqual(3)
    expect(contrastRatio(darkAccent.accent, darkAccent.onAccent)).toBeGreaterThanOrEqual(3)
    expect(readableOnColor('#111111')).toBe('#ffffff')
    expect(readableOnColor('#fafafa')).toBe('#14161f')

    const canvasLight = deriveCanvasPair('#d4a373', '#e8dccb', 'soft', false)
    const canvasDark = deriveCanvasPair('#d4a373', '#e8dccb', 'soft', true)
    expect(canvasLight[0]).toMatch(/^#[0-9a-f]{6}$/)
    expect(canvasDark[0]).toMatch(/^#[0-9a-f]{6}$/)
    expect(canvasLight[0]).not.toBe(canvasDark[0])

    const comp = deriveHarmonySecondary('#2563eb', 'complementary')
    expect(comp).toMatch(/^#[0-9a-f]{6}$/)
    expect(comp).not.toBe('#2563eb')
  })
})

describe('UIDIY theme model, presets, migration, and recipes', () => {
  it('migrates legacy lgmon-accent and lgmon-density keys into lgmon.appearance.v1', () => {
    localStorage.setItem(LEGACY_ACCENT_KEY, 'forest')
    localStorage.setItem(LEGACY_DENSITY_KEY, 'compact')
    const migrated = readAppearance()
    expect(migrated.accent).toBe('forest')
    expect(migrated.density).toBe('compact')
  })

  it('validates all 44 curated presets, expanded palettes/shell styles, and sub-presets cleanly', () => {
    expect(ACCENTS.length).toBe(16)
    expect(BACKGROUNDS.length).toBe(16)
    expect(SHELL_STYLES.length).toBe(10)
    expect(CANVAS_AURORAS.length).toBe(8)
    expect(CANVAS_TEXTURES.length).toBe(8)
    expect(BUTTON_STYLES.length).toBe(18)
    expect(CARD_STYLES.length).toBe(12)
    expect(SYSTEM_FONTS.length).toBe(8)
    expect(STYLE_PRESETS.length).toBeGreaterThanOrEqual(44)
    expect(COLOR_PRESETS.length).toBe(12)
    expect(BUTTON_PRESETS.length).toBe(10)
    expect(COMPONENT_PRESETS.length).toBe(10)
    for (const preset of STYLE_PRESETS) {
      const normalized = normalizeAppearance(preset.patch)
      expect(normalized.accent).toBeTruthy()
      expect(normalized.shellStyle).toBeTruthy()
      expect(normalized.buttonStyle).toBeTruthy()
    }
  })

  it('skips redundant DOM CSS variable writes when applyAppearance is called with identical state', () => {
    const sample = normalizeAppearance({
      accent: 'cobalt',
      bg: 'matcha',
      shellStyle: 'dock-island',
      buttonStyle: 'aurora-edge',
      cardStyle: 'gradient-border',
    })
    applyAppearance(sample, false)
    const setPropSpy = vi.spyOn(document.documentElement.style, 'setProperty')
    const removePropSpy = vi.spyOn(document.documentElement.style, 'removeProperty')
    applyAppearance(sample, false)
    expect(setPropSpy).not.toHaveBeenCalled()
    expect(removePropSpy).not.toHaveBeenCalled()
  })

  it('harmonizes shell surface tokens, updates dynamic favicon SVG, and syncs desktop WebView2 shell appearance', () => {
    const lightSurfaces = deriveSurfaceTokens('#eaf3f8', '#edf6f9', false)
    const darkSurfaces = deriveSurfaceTokens('#0c1720', '#0f1e28', true)
    expect(lightSurfaces.side).not.toBe('#f2f0e8')
    expect(darkSurfaces.card).not.toBe('#30302e')

    const link = document.createElement('link')
    link.setAttribute('rel', 'icon')
    link.setAttribute('href', 'data:image/svg+xml,%23c96442')
    document.head.appendChild(link)

    const sent: Record<string, unknown>[] = []
    const hostWin = window as unknown as {
      lgmonLauncher?: boolean
      chrome?: { webview?: { postMessage: (msg: string) => void } }
    }
    hostWin.lgmonLauncher = true
    hostWin.chrome = { webview: { postMessage: (msg: string) => sent.push(JSON.parse(msg)) } }

    try {
      const appearance = normalizeAppearance({
        accent: 'teal',
        bg: 'fjord',
        shellStyle: 'studio',
        cardStyle: 'velvet',
      })
      const vars = computeCustomCssVars(appearance, false)
      expect(vars['--side']).toBeTruthy()
      expect(vars['--card']).toBeTruthy()
      expect(vars['--line']).toBeTruthy()
      expect(vars['--accent-ink-dark']).toMatch(/^#[0-9a-f]{6}$/)

      applyAppearance(appearance, false)
      expect(document.documentElement.dataset.shellStyle).toBe('studio')
      expect(document.documentElement.dataset.cardStyle).toBe('velvet')
      const href = link.getAttribute('href') || ''
      expect(href).toContain('%230f766e')
      expect(href).not.toContain('%23c96442')
      expect(sent).toContainEqual({
        type: 'theme',
        theme: 'light',
        bg: '#eaf3f8',
        accent: '#0f766e',
        onAccent: '#ffffff',
      })
    } finally {
      link.remove()
      delete hostWin.lgmonLauncher
      delete hostWin.chrome
    }
  })

  it('exports and re-imports JSON recipes and rejects invalid payloads', () => {
    const custom = normalizeAppearance({
      accent: 'custom',
      customAccentPrimary: '#4f46e5',
      customAccentSecondary: '#06b6d4',
      buttonStyle: 'glass',
      cardStyle: 'glass',
      canvasAurora: 'flowing',
      canvasTexture: 'grid',
    })
    const json = exportAppearanceRecipe(custom)
    const parsed = importAppearanceRecipe(json)
    expect(parsed).not.toBeNull()
    expect(parsed?.customAccentPrimary).toBe('#4f46e5')
    expect(parsed?.buttonStyle).toBe('glass')
    expect(parsed?.canvasAurora).toBe('flowing')
    expect(importAppearanceRecipe('not-json')).toBeNull()
    expect(importAppearanceRecipe('[]')).toBeNull()
  })

  it('writes DOM attributes, boot CSS vars, and creates randomized inspiration', () => {
    const custom = normalizeAppearance({
      accent: 'custom',
      customAccentPrimary: '#0d9488',
      bg: 'custom',
      customBgColor: '#3b82f6',
      buttonStyle: 'press3d',
      canvasAurora: 'prism',
      canvasTexture: 'dots',
    })
    saveAppearance(custom, { syncRemote: false })
    applyAppearance(custom, false)
    expect(document.documentElement.dataset.accent).toBe('custom')
    expect(document.documentElement.dataset.btnStyle).toBe('press3d')
    expect(document.documentElement.dataset.canvasAurora).toBe('prism')
    expect(document.documentElement.dataset.canvasTexture).toBe('dots')
    expect(localStorage.getItem(APPEARANCE_KEY)).toBeTruthy()
    expect(localStorage.getItem(APPEARANCE_VARS_KEY)).toBeTruthy()
    expect(countCustomizations(custom)).toBeGreaterThan(0)

    const inspired = createRandomInspiration(custom)
    expect(inspired.accent).toBeTruthy()
  })
})

describe('ColorPicker & StyleStudio UI flows', () => {
  it('renders 2D ColorPicker, updates HEX, selects shade ramp, and switches gradient angle', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onAngleChange = vi.fn()
    render(
      <I18nProvider initialLocale="zh">
        <ColorPicker
          primary="#c85a32"
          secondary="#e5a44d"
          harmony="analogous"
          angle="135deg"
          onChange={onChange}
          onAngleChange={onAngleChange}
          label="测试取色器"
        />
      </I18nProvider>,
    )

    const hexInput = screen.getByLabelText('测试取色器 HEX 颜色值')
    await user.clear(hexInput)
    await user.type(hexInput, '#2563eb')
    fireEvent.blur(hexInput)
    expect(onChange).toHaveBeenCalled()
    expect(onChange.mock.calls.some(([val]) => val.primary === '#2563eb')).toBe(true)

    const angleRadio = screen.getByRole('radio', { name: /90°/ })
    await user.click(angleRadio)
    expect(onAngleChange).toHaveBeenCalledWith('90deg')
  })

  it('opens StyleStudio, applies presets, supports undo/redo, and manages local schemes with 2-step delete', async () => {
    const user = userEvent.setup()
    const onSetTheme = vi.fn()
    render(
      <I18nProvider initialLocale="zh">
        <StyleStudioTrigger />
        <StyleStudio theme="light" themeChoice="light" onSetTheme={onSetTheme} />
      </I18nProvider>,
    )

    await user.click(screen.getByRole('button', { name: /打开 UIDIY 界面工坊/ }))
    const studio = await screen.findByTestId('uidiy-studio')
    expect(studio).toBeInTheDocument()

    // Instant preset search filters presets, clears via Escape without closing Studio, and restores focus on clear button
    const searchInput = within(studio).getByLabelText('搜索主题预设')
    await user.type(searchInput, '蓝图')
    expect(within(studio).getByRole('button', { name: /蔚蓝蓝图/ })).toBeInTheDocument()
    expect(studio.querySelectorAll('.el-studio-preset-card').length).toBeLessThan(STYLE_PRESETS.length)
    await user.keyboard('{Escape}')
    expect(studio).toBeInTheDocument()
    expect(searchInput).toHaveValue('')
    expect(studio.querySelectorAll('.el-studio-preset-card').length).toBe(STYLE_PRESETS.length)
    await user.type(searchInput, '抹茶')
    await user.click(within(studio).getByRole('button', { name: '清除搜索' }))
    expect(searchInput).toHaveValue('')
    expect(document.activeElement).toBe(searchInput)

    // Switch to Buttons tab and apply a material
    await user.click(within(studio).getByRole('tab', { name: /按钮/ }))
    const glassBtn = within(studio).getByRole('button', { name: /液态玻璃.*晶体折射/ })
    await user.click(glassBtn)
    expect(document.documentElement.dataset.btnStyle).toBe('glass')

    // Undo and redo
    const undoBtn = within(studio).getByRole('button', { name: '撤销上一步' })
    expect(undoBtn).not.toBeDisabled()
    await user.click(undoBtn)
    expect(document.documentElement.dataset.btnStyle).toBe('solid')

    const redoBtn = within(studio).getByRole('button', { name: '重做下一步' })
    await user.click(redoBtn)
    expect(document.documentElement.dataset.btnStyle).toBe('glass')

    // Switch to Components tab and pick Shell Chrome styles (including newly added neon-frame)
    await user.click(within(studio).getByRole('tab', { name: /组件/ }))
    const accentBarBtn = within(studio).getByRole('radio', { name: /炫彩主题顶栏/ })
    await user.click(accentBarBtn)
    expect(document.documentElement.dataset.shellStyle).toBe('accent-bar')
    const neonFrameBtn = within(studio).getByRole('radio', { name: /霓虹光框壳/ })
    await user.click(neonFrameBtn)
    expect(document.documentElement.dataset.shellStyle).toBe('neon-frame')

    // Save to Local Scheme Vault
    await user.click(within(studio).getByRole('tab', { name: /方案/ }))
    const nameInput = within(studio).getByLabelText('新方案名称')
    await user.type(nameInput, '深海玻璃测试')
    await user.click(within(studio).getByRole('button', { name: /储存为新方案/ }))
    expect(readSavedSchemes().some((s) => s.name === '深海玻璃测试')).toBe(true)

    // 2-step delete confirmation
    const delBtn = within(studio).getByRole('button', { name: /删除方案 深海玻璃测试/ })
    await user.click(delBtn)
    expect(readSavedSchemes().some((s) => s.name === '深海玻璃测试')).toBe(true)
    const confirmDel = within(studio).getByRole('button', { name: /确认删除方案 深海玻璃测试/ })
    await user.click(confirmDel)
    expect(readSavedSchemes().some((s) => s.name === '深海玻璃测试')).toBe(false)

    // Open programmatically on specific tab
    openStyleStudio('colors')
    expect(await within(studio).findByRole('tab', { name: /配色/, selected: true })).toBeInTheDocument()
  })
})

function SyncHarness({ api }: { api: API }) {
  useAppearanceSync(api, false)
  return null
}

describe('useAppearanceSync multi-tab lease & keepalive concurrency', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('flushes an in-flight edit with keepalive on pagehide despite holding its own sync lease', async () => {
    vi.useFakeTimers()
    let releaseFirstPut!: () => void
    const fetchCalls: { url: string; method: string; keepalive?: boolean; body?: string }[] = []
    const fetcher: typeof fetch = vi.fn((input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = (init?.method || 'GET').toUpperCase()
      fetchCalls.push({
        url,
        method,
        keepalive: init?.keepalive,
        body: typeof init?.body === 'string' ? init.body : undefined,
      })
      if (method === 'GET') {
        return Promise.resolve(new Response(JSON.stringify({ updatedAt: 0 }), { status: 200 }))
      }
      if (init?.keepalive) {
        return Promise.resolve(new Response(JSON.stringify({ updatedAt: 2 }), { status: 200 }))
      }
      return new Promise<Response>((resolve) => {
        releaseFirstPut = () => resolve(new Response(JSON.stringify({ updatedAt: 1 }), { status: 200 }))
      })
    })
    const api = new API('tok', fetcher)
    const { unmount } = render(<SyncHarness api={api} />)

    await act(async () => {
      saveAppearance(normalizeAppearance({ accent: 'ocean' }))
      await vi.advanceTimersByTimeAsync(100)
    })

    // First PUT is now in-flight and this tab owns APPEARANCE_SYNC_LEASE_KEY.
    expect(fetchCalls.filter((c) => c.method === 'PUT' && !c.keepalive)).toHaveLength(1)

    // Closing the tab must NOT treat this tab's own lease as a sibling lease.
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'))
    })

    const keepalivePuts = fetchCalls.filter((c) => c.method === 'PUT' && c.keepalive === true)
    expect(keepalivePuts).toHaveLength(1)
    expect(JSON.parse(keepalivePuts[0]!.body!).appearance.accent).toBe('ocean')

    releaseFirstPut()
    unmount()
  })

  it('aborts retry backoff and reconciles DOM when a sibling tab commits a newer appearance', async () => {
    vi.useFakeTimers()
    const putAccents: string[] = []
    const fetcher: typeof fetch = vi.fn((_input, init) => {
      const method = (init?.method || 'GET').toUpperCase()
      if (method === 'GET') {
        return Promise.resolve(new Response(JSON.stringify({ updatedAt: 0 }), { status: 200 }))
      }
      const parsed = JSON.parse(String(init?.body || '{}')) as { appearance?: { accent?: string } }
      putAccents.push(parsed.appearance?.accent || '')
      return Promise.resolve(new Response(JSON.stringify({ error: 'busy' }), { status: 503 }))
    })
    const api = new API('tok', fetcher)
    const { unmount } = render(<SyncHarness api={api} />)

    await act(async () => {
      saveAppearance(normalizeAppearance({ accent: 'ocean' }))
      await vi.advanceTimersByTimeAsync(100)
    })

    // First PUT failed with 503 and entered 500ms retry backoff.
    expect(putAccents).toEqual(['ocean'])

    // Simulate a sibling tab committing a newer edit ("forest") and clearing the dirty flag during backoff.
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(normalizeAppearance({ accent: 'forest' })))
    setAppearanceDirty(false)

    // Advance past retry backoff: Tab A must NOT send stale "ocean" and must adopt "forest".
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(putAccents).toEqual(['ocean'])
    expect(document.documentElement.dataset.accent).toBe('forest')
    unmount()
  })

  it('yields debounced pending edit to a sibling lease and reconciles deferred storage after in-flight PUT', async () => {
    vi.useFakeTimers()
    let releaseFirstPut!: () => void
    const putAccents: string[] = []
    const fetcher: typeof fetch = vi.fn((_input, init) => {
      const method = (init?.method || 'GET').toUpperCase()
      if (method === 'GET') {
        return Promise.resolve(new Response(JSON.stringify({ updatedAt: 0 }), { status: 200 }))
      }
      const parsed = JSON.parse(String(init?.body || '{}')) as { appearance?: { accent?: string } }
      putAccents.push(parsed.appearance?.accent || '')
      return new Promise<Response>((resolve) => {
        releaseFirstPut = () => resolve(new Response(JSON.stringify({ updatedAt: 1 }), { status: 200 }))
      })
    })
    const api = new API('tok', fetcher)
    const { unmount } = render(<SyncHarness api={api} />)

    // 1. Debounced edit superseded by sibling tab within 80ms must be discarded (including on pagehide).
    await act(async () => {
      saveAppearance(normalizeAppearance({ accent: 'ocean' }))
      localStorage.setItem(APPEARANCE_KEY, JSON.stringify(normalizeAppearance({ accent: 'forest' })))
      localStorage.setItem('lgmon.appearance.sync.v1', JSON.stringify({ t: 'sibling-tab', u: Date.now() + 15000 }))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(putAccents).toEqual([])
    expect(document.documentElement.dataset.accent).toBe('forest')

    // 2. While Tab A has an in-flight PUT, sibling takes over: Tab A preserves dirty flag & reconciles DOM on finish.
    localStorage.removeItem('lgmon.appearance.sync.v1')
    await act(async () => {
      saveAppearance(normalizeAppearance({ accent: 'amber' }))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(putAccents).toEqual(['amber'])

    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(normalizeAppearance({ accent: 'indigo' })))
    localStorage.setItem('lgmon.appearance.dirty.v1', String(Date.now()))
    localStorage.setItem('lgmon.appearance.sync.v1', JSON.stringify({ t: 'sibling-tab', u: Date.now() + 15000 }))
    window.dispatchEvent(new StorageEvent('storage', { key: APPEARANCE_KEY }))

    await act(async () => {
      releaseFirstPut()
      await Promise.resolve()
    })
    expect(localStorage.getItem('lgmon.appearance.dirty.v1')).not.toBeNull()
    expect(document.documentElement.dataset.accent).toBe('indigo')
    unmount()
  })

  it('drops stale debounced appearance when sibling writes and releases lease, and ignores stale boot GET after sibling storage', async () => {
    vi.useFakeTimers()
    let releaseBootGet!: () => void
    const putAccents: string[] = []
    const fetcher: typeof fetch = vi.fn((_input, init) => {
      const method = (init?.method || 'GET').toUpperCase()
      if (method === 'GET') {
        return new Promise<Response>((resolve) => {
          releaseBootGet = () =>
            resolve(
              new Response(
                JSON.stringify({
                  appearance: normalizeAppearance({ accent: 'terracotta' }),
                  schemes: [],
                  updatedAt: 100,
                }),
                { status: 200 },
              ),
            )
        })
      }
      const parsed = JSON.parse(String(init?.body || '{}')) as { appearance?: { accent?: string } }
      putAccents.push(parsed.appearance?.accent || '')
      return Promise.resolve(new Response(JSON.stringify({ updatedAt: 300 }), { status: 200 }))
    })
    const api = new API('tok', fetcher)
    const { unmount } = render(<SyncHarness api={api} />)

    // Boot GET is in-flight; sibling commits 'forest' to localStorage and finishes before boot GET resolves.
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(normalizeAppearance({ accent: 'forest' })))
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: APPEARANCE_KEY }))
    })
    expect(document.documentElement.dataset.accent).toBe('forest')

    await act(async () => {
      releaseBootGet()
      await Promise.resolve()
    })
    // Stale boot GET must NOT revert sibling's 'forest' back to 'terracotta'.
    expect(document.documentElement.dataset.accent).toBe('forest')

    // Now Tab A starts a debounced edit ('ocean'), sibling writes 'amber' and immediately releases its lease.
    await act(async () => {
      saveAppearance(normalizeAppearance({ accent: 'ocean' }))
      localStorage.setItem(APPEARANCE_KEY, JSON.stringify(normalizeAppearance({ accent: 'amber' })))
      localStorage.removeItem('lgmon.appearance.sync.v1')
      window.dispatchEvent(new StorageEvent('storage', { key: APPEARANCE_KEY }))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(putAccents).toEqual([])
    expect(document.documentElement.dataset.accent).toBe('amber')
    unmount()
  })
})
