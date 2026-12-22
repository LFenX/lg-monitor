/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { en } from './locales/en'
import { zh } from './locales/zh'
import {
  extractTemplatePlaceholders,
  formatMessage,
  matchBrowserLocale,
  normalizeLocale,
  parseAcceptLanguage,
  resolveLocale,
} from './locales/meta'
import {
  localizeHistoryNotice,
  localizeNotifierName,
  localizeReason,
  localizeRuleText,
  localizeWatchingItem,
} from './monitor-text'
import {
  contrastRatio,
  deriveAccentTokens,
  deriveCanvasPair,
  deriveHarmonySecondary,
  deriveSurfaceTokens,
  generateShadeRamp,
  hexToHsl,
  hexToHsv,
  hslToHex,
  hsvToHex,
  mixHex,
  normalizeHex,
  readableOnColor,
} from './uidiy-color'
import type { CanvasIntensity, HarmonyMode } from './uidiy-color'
import {
  BUTTON_PRESETS,
  COLOR_PRESETS,
  COMPONENT_PRESETS,
  DEFAULT_APPEARANCE,
  STYLE_PRESETS,
  computeCustomCssVars,
  createRandomInspiration,
  exportAppearanceRecipe,
  importAppearanceRecipe,
  normalizeAppearance,
  readSavedSchemes,
  writeSavedSchemes,
} from './uidiy-theme'

/* Deterministic PRNG so 1,000+ fuzz rounds are 100% reproducible. */
function makeRng(seed = 0x5eed1234) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function randomHex(rng: () => number): string {
  const n = Math.floor(rng() * 0x1000000)
  return '#' + n.toString(16).padStart(6, '0')
}

const CJK_RE = /[\u4e00-\u9fff]/
const UNSAFE_CSS_RE = /[;{}]|url\s*\(|expression\s*\(|@import|javascript:|undefined|NaN/i

describe('1,050+ automated stress & fuzz rounds across UIDIY, boot-v1.js, and i18n', () => {
  it('Rounds 1-300: fuzzes color science, conversions, harmony, and WCAG contrast invariants', () => {
    const rng = makeRng(101)
    const boundaryHexes = [
      '#000000', '#ffffff', '#010101', '#fefefe', '#ff0000', '#00ff00', '#0000ff',
      '#ffff00', '#00ffff', '#ff00ff', '#777777', '#808080', '#c96442', '#141413',
      '#faf9f5', '#262624', '#ffea00', '#00ff88', '#110022', '#ffeeee', '#eefeff',
      '#123456', '#abcdef', '#fedcba', '#0f172a', '#f8fafc', '#1e293b', '#334155',
      '#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6',
      '#6366f1', '#8b5cf6', '#a855f7', '#d946ef', '#ec4899', '#f43f5e', '#78716c',
      '#020617', '#18181b', '#27272a', '#fafafa', '#fffbeb', '#ecfdf5', '#eff6ff',
      '#fdf2f8',
    ]
    const harmonies: HarmonyMode[] = ['analogous', 'complementary', 'monochrome', 'manual']
    const intensities: CanvasIntensity[] = ['mist', 'soft', 'vivid']

    // 250 color rounds (50 extreme boundaries + 200 pseudo-random full-gamut RGB colors)
    for (let round = 0; round < 250; round += 1) {
      const hex = round < boundaryHexes.length ? boundaryHexes[round]! : randomHex(rng)
      const sec = deriveHarmonySecondary(hex, harmonies[round % harmonies.length]!)
      expect(normalizeHex(hex)).toBe(hex)
      expect(normalizeHex(sec)).toBe(sec)

      const hsv = hexToHsv(hex)
      expect(Number.isFinite(hsv.h) && hsv.h >= 0 && hsv.h <= 360).toBe(true)
      expect(Number.isFinite(hsv.s) && hsv.s >= 0 && hsv.s <= 100).toBe(true)
      expect(Number.isFinite(hsv.v) && hsv.v >= 0 && hsv.v <= 100).toBe(true)
      const hsvBack = hsvToHex(hsv)
      expect(hsvBack).toMatch(/^#[0-9a-f]{6}$/)
      expect(contrastRatio(hex, hsvBack)).toBeLessThan(1.08)

      const hsl = hexToHsl(hex)
      expect(Number.isFinite(hsl.h) && hsl.h >= 0 && hsl.h <= 360).toBe(true)
      expect(Number.isFinite(hsl.s) && hsl.s >= 0 && hsl.s <= 100).toBe(true)
      expect(Number.isFinite(hsl.l) && hsl.l >= 0 && hsl.l <= 100).toBe(true)
      expect(hslToHex(hsl)).toMatch(/^#[0-9a-f]{6}$/)

      const ramp = generateShadeRamp(hex)
      expect(ramp).toHaveLength(5)
      for (const step of ramp) expect(step.hex).toMatch(/^#[0-9a-f]{6}$/)

      for (const dark of [false, true]) {
        const tokens = deriveAccentTokens(hex, sec, dark)
        const tightSurface = dark ? '#383835' : '#e5e5f7'
        // accentInk MUST achieve WCAG AA readability (>= 4.5:1) even on tightest raised/vivid surfaces and soft pills.
        expect(contrastRatio(tokens.accentInk, tightSurface)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(tokens.accentInk, mixHex(tightSurface, tokens.accent, 0.18))).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(tokens.accentInk, mixHex(tightSurface, tokens.accent, 0.24))).toBeGreaterThanOrEqual(4.5)
        expect(tokens.onAccent).toBe(readableOnColor(tokens.accent))
        const alt = tokens.onAccent === '#ffffff' ? '#14161f' : '#ffffff'
        expect(contrastRatio(tokens.onAccent, tokens.accent)).toBeGreaterThanOrEqual(
          contrastRatio(alt, tokens.accent),
        )
        expect(contrastRatio(tokens.onAccent, tokens.accent)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(tokens.onAccent, tokens.accent2)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(tokens.onAccent, tokens.accentHover)).toBeGreaterThanOrEqual(4.5)

        const intensity = intensities[round % intensities.length]!
        const [bg1, bg2] = deriveCanvasPair(hex, sec, intensity, dark)
        expect(bg1).toMatch(/^#[0-9a-f]{6}$/)
        expect(bg2).toMatch(/^#[0-9a-f]{6}$/)
        const ink = dark ? '#faf9f5' : '#141413'
        // Canvas background and harmonized shell surfaces MUST preserve crisp contrast with primary & accent ink.
        expect(contrastRatio(bg1, ink)).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(bg2, ink)).toBeGreaterThanOrEqual(7)
        const surfaces = deriveSurfaceTokens(bg1, bg2, dark)
        expect(contrastRatio(surfaces.side, ink)).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(surfaces.card, ink)).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(surfaces.raised, ink)).toBeGreaterThanOrEqual(7)
        expect(contrastRatio(tokens.accentInk, surfaces.side)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(tokens.accentInk, surfaces.card)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(tokens.accentInk, surfaces.raised)).toBeGreaterThanOrEqual(4.5)
      }
    }

    // 50 adversarial normalizeHex rejection rounds
    const badHexInputs: unknown[] = [
      null, undefined, 0, 123456, true, {}, [], '', '   ', '#', '#1', '#12', '#1234', '#12345',
      '#1234567', '#gggggg', 'xyz', 'rgb(0,0,0)', 'hsl(0,0%,0%)', 'red', 'transparent',
      '#fff; color: red', '#fff\nfff', 'url(javascript:alert(1))', 'expression(1)', '#000000)',
    ]
    for (let i = 0; i < 50; i += 1) {
      const sample = i < badHexInputs.length ? badHexInputs[i] : `#${'g'.repeat((i % 8) + 1)}`
      expect(normalizeHex(sample)).toBeNull()
    }
  })

  it('Rounds 301-600: fuzzes UIDIY normalization, CSS injection resistance, presets, vault & boot-v1.js VM', () => {
    const rng = makeRng(202)

    // 50 rounds: Exhaustive preset & sub-preset matrix + CSS safety check
    const allPatches = [
      ...STYLE_PRESETS.map((p) => p.patch),
      ...COLOR_PRESETS.map((p) => p.patch),
      ...BUTTON_PRESETS.map((p) => p.patch),
      ...COMPONENT_PRESETS.map((p) => p.patch),
    ]
    expect(allPatches.length).toBeGreaterThanOrEqual(50)
    for (const patch of allPatches) {
      const norm = normalizeAppearance(patch)
      for (const dark of [false, true]) {
        const vars = computeCustomCssVars(norm, dark)
        for (const [k, v] of Object.entries(vars)) {
          expect(k).toMatch(/^--[a-z0-9-]+$/i)
          expect(v).not.toMatch(UNSAFE_CSS_RE)
        }
      }
      const roundtrip = importAppearanceRecipe(exportAppearanceRecipe(norm))
      expect(roundtrip).toEqual(norm)
    }

    // 100 rounds: Random inspiration generator stability & CSS injection safety
    let cur = DEFAULT_APPEARANCE
    for (let i = 0; i < 100; i += 1) {
      cur = createRandomInspiration(cur)
      const varsLight = computeCustomCssVars(cur, false)
      const varsDark = computeCustomCssVars(cur, true)
      for (const vars of [varsLight, varsDark]) {
        for (const [k, v] of Object.entries(vars)) {
          expect(k).toMatch(/^--[a-z0-9-]+$/i)
          expect(v).not.toMatch(UNSAFE_CSS_RE)
        }
      }
    }

    // 100 rounds: Adversarial payloads (prototype pollution, CSS injection, giant strings, wrong types)
    const maliciousStrings = [
      '"; } body { display: none } /*',
      'url(javascript:alert(1))',
      'expression(alert(1))',
      '__proto__',
      'constructor',
      '<img src=x onerror=alert(1)>',
      'x'.repeat(50000),
      'red; background: url(https://evil.example/leak)',
    ]
    for (let i = 0; i < 100; i += 1) {
      const poison = maliciousStrings[i % maliciousStrings.length]!
      const raw = JSON.parse(
        `{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"accent":${JSON.stringify(poison)},"customAccentPrimary":${JSON.stringify(poison)},"bg":${JSON.stringify(poison)},"customBgColor":${JSON.stringify(poison)},"shellStyle":${JSON.stringify(poison)},"buttonStyle":${JSON.stringify(poison)},"fontFamily":${JSON.stringify(poison)},"canvasAurora":${JSON.stringify(poison)},"canvasTexture":${JSON.stringify(poison)}}`,
      )
      const norm = normalizeAppearance(raw)
      expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
      expect(norm.accent).toBe(DEFAULT_APPEARANCE.accent)
      expect(norm.customAccentPrimary).toMatch(/^#[0-9a-f]{6}$/)
      expect(norm.bg).toBe(DEFAULT_APPEARANCE.bg)
      expect(norm.shellStyle).toBe(DEFAULT_APPEARANCE.shellStyle)
      expect(norm.buttonStyle).toBe(DEFAULT_APPEARANCE.buttonStyle)
      expect(norm.fontFamily).toBe(DEFAULT_APPEARANCE.fontFamily)

      const recipeRes = importAppearanceRecipe(JSON.stringify({ version: 1, appearance: raw }))
      expect(recipeRes).not.toBeNull()
      expect(recipeRes?.customAccentPrimary).toMatch(/^#[0-9a-f]{6}$/)
    }

    // Scheme vault 30-item cap and corruption recovery
    localStorage.clear()
    const fiftySchemes = Array.from({ length: 50 }, (_, idx) => ({
      id: `s-${idx}`,
      name: `Scheme ${idx} <script>alert(1)</script>`,
      description: 'd'.repeat(200),
      appearance: createRandomInspiration(DEFAULT_APPEARANCE),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }))
    writeSavedSchemes(fiftySchemes, { syncRemote: false })
    const readBack = readSavedSchemes()
    expect(readBack).toHaveLength(30)
    expect(readBack.every((s) => s.name.length <= 28 && s.description.length <= 120)).toBe(true)

    // 60 rounds: Execute real public/assets/boot-v2.js in isolated node:vm against all 32 presets, tampered, corrupt & legacy storage
    const bootSource = fs.readFileSync(path.resolve(__dirname, '../public/assets/boot-v2.js'), 'utf8')
    const bootScript = new vm.Script(bootSource)
    const presetCount = STYLE_PRESETS.length
    expect(presetCount).toBeGreaterThanOrEqual(32)
    for (let i = 0; i < 60; i += 1) {
      const store = new Map<string, string>()
      if (i < presetCount) {
        const preset = normalizeAppearance(STYLE_PRESETS[i]!.patch)
        store.set('lgmon-theme', i % 2 === 0 ? 'dark' : 'light')
        store.set('lgmon.appearance.v1', JSON.stringify(preset))
        store.set(
          'lgmon.appearance.vars.v1',
          JSON.stringify({ light: computeCustomCssVars(preset, false), dark: computeCustomCssVars(preset, true) }),
        )
        store.set('lgmon-lang', i % 3 === 0 ? 'en-GB' : 'zh-CN')
      } else if (i < presetCount + 10) {
        // Malicious localStorage tampering test: boot-v2.js must enforce strict var allowlist and block CSS escapes & image-set!
        store.set(
          'lgmon.appearance.v1',
          JSON.stringify({ accent: 'bad;color:red', buttonStyle: 'glass', shellStyle: 'bad;shell', bg: 'url(evil)' }),
        )
        store.set(
          'lgmon.appearance.vars.v1',
          JSON.stringify({
            light: {
              '--bg': 'url(https://evil.example/x)',
              '--side': 'url(https://evil.example/side)',
              '--card': 'expression(1)',
              '--line': '\\75 rl(/api/v1/secret)',
              '--accent': '#2563eb; background: red',
              '--accent-2': '\\75 rl(/api/v1/secret)',
              '--canvas': 'image-set("x.png" 1x)',
              'background-image': 'url(evil)',
              '--unlisted-var': '#10b981',
              '--brand': '#10b981',
            },
            dark: {},
          }),
        )
      } else if (i < presetCount + 18) {
        // Corrupt JSON / non-object JSON
        const badPayloads = ['{broken', 'null', '[]', '123', '"hello"', 'undefined', '{"accent":123}', '']
        store.set('lgmon.appearance.v1', badPayloads[i - (presetCount + 10)]!)
        store.set('lgmon.appearance.vars.v1', badPayloads[(i - (presetCount + 9)) % badPayloads.length]!)
      } else {
        // Legacy keys only
        store.set('lgmon-accent', i % 2 === 0 ? 'ocean' : 'invalid-accent')
        store.set('lgmon-density', i % 2 === 0 ? 'compact' : 'invalid-density')
        void rng()
      }

      const styleMap = new Map<string, string>()
      const dataset: Record<string, string> = {}
      const metaAttrs: Record<string, string> = {}
      const iconAttrs: Record<string, string> = {}
      const root = {
        dataset,
        lang: 'zh-CN',
        style: {
          setProperty: (k: string, v: string) => styleMap.set(k, v),
          getPropertyValue: (k: string) => styleMap.get(k) || '',
        },
      }
      const sandbox = {
        document: {
          documentElement: root,
          querySelector: (sel: string) => {
            if (sel === 'link[rel="icon"]') return { setAttribute: (k: string, v: string) => (iconAttrs[k] = v) }
            return { setAttribute: (k: string, v: string) => (metaAttrs[k] = v) }
          },
        },
        window: { matchMedia: () => ({ matches: false }) },
        localStorage: { getItem: (k: string) => store.get(k) ?? null },
      }
      expect(() => bootScript.runInNewContext(sandbox)).not.toThrow()
      if (i < presetCount) {
        const preset = normalizeAppearance(STYLE_PRESETS[i]!.patch)
        const expectedVars = computeCustomCssVars(preset, i % 2 === 0)
        expect(dataset.shellStyle).toBe(preset.shellStyle)
        for (const [k, v] of Object.entries(expectedVars)) {
          expect(styleMap.get(k), `boot-v2.js must allow and restore ${k}`).toBe(v)
        }
        const expectedAccent = expectedVars['--accent'] || (i % 2 === 0 ? '#d97757' : '#b85332')
        expect(iconAttrs.href).toContain(encodeURIComponent(expectedAccent))
      }
      if (i >= presetCount && i < presetCount + 10) {
        expect(dataset.accent).toBeUndefined()
        expect(dataset.bg).toBeUndefined()
        expect(dataset.shellStyle).toBeUndefined()
        expect(dataset.btnStyle).toBe('glass')
        expect(styleMap.has('--bg')).toBe(false)
        expect(styleMap.has('--side')).toBe(false)
        expect(styleMap.has('--card')).toBe(false)
        expect(styleMap.has('--line')).toBe(false)
        expect(styleMap.has('--accent')).toBe(false)
        expect(styleMap.has('--accent-2')).toBe(false)
        expect(styleMap.has('--canvas')).toBe(false)
        expect(styleMap.has('background-image')).toBe(false)
        expect(styleMap.has('--unlisted-var')).toBe(false)
        expect(styleMap.get('--brand')).toBe('#10b981')
        // Tampered non-hex accent must fall back to safe default hex in favicon SVG.
        expect(iconAttrs.href).toContain('%23b85332')
      }
    }
  })

  it('Rounds 601-1050: audits ALL 5,314 catalog keys, ICU/BCP-47 fuzzing, and monitor-text translation', () => {
    const zhKeys = Object.keys(zh) as (keyof typeof zh)[]
    const enKeys = Object.keys(en) as (keyof typeof en)[]
    expect(zhKeys.length).toBe(enKeys.length)
    expect(zhKeys.length).toBeGreaterThanOrEqual(5300)

    // Only explicit language-toggle / endonym keys may legitimately contain CJK in the English catalog.
    const intentionalEnglishCjkKeys = new Set<string>([
      'sh_langToggleShort',
      'sh_langSwitchTarget',
      'langSwitchTitle',
      'creditsAuthorTitle',
      'creditsMarginTitle',
      'creditsMarginAria',
    ])

    const leakedCjk: string[] = []
    for (const key of zhKeys) {
      const enVal = en[key]
      const zhVal = zh[key]
      if (!intentionalEnglishCjkKeys.has(key) && CJK_RE.test(enVal)) {
        leakedCjk.push(`${key}: ${enVal}`)
      }
      // Exercise formatMessage on EVERY SINGLE KEY x 2 locales with $-traps and numeric values
      const vars = extractTemplatePlaceholders(zhVal)
      const params: Record<string, string | number> = {}
      for (const v of vars) {
        params[v] = /count|n|num|days|sec|hours|index|max|total|down|port|code|status|h|s|v|ratio/i.test(v)
          ? 2
          : 'VAL_$&_$$_$1'
      }
      const renderedZh = formatMessage(zhVal, params, 'zh')
      const renderedEn = formatMessage(enVal, params, 'en')
      expect(renderedZh.length).toBeGreaterThan(0)
      expect(renderedEn.length).toBeGreaterThan(0)
      for (const [k, val] of Object.entries(params)) {
        if (typeof val === 'string') {
          // Ensure String.prototype.replace special patterns ($&, $$, $1) are never corrupted!
          expect(renderedZh).toContain('VAL_$&_$$_$1')
          expect(renderedEn).toContain('VAL_$&_$$_$1')
        }
        expect(renderedZh).not.toContain(`{${k}}`)
        expect(renderedEn).not.toContain(`{${k}}`)
      }
    }
    expect(leakedCjk).toEqual([])

    // 150 rounds: BCP-47 & Accept-Language fuzzing
    const bcpCases: [string | null | undefined, 'zh' | 'en' | null][] = [
      ['zh', 'zh'], ['zh-CN', 'zh'], ['zh-Hans', 'zh'], ['zh-Hans-SG', 'zh'], ['zh_TW', 'zh'], ['ZH-hk', 'zh'],
      ['en', 'en'], ['en-US', 'en'], ['en-GB', 'en'], ['en_AU', 'en'], ['EN-ca', 'en'],
      ['fr', null], ['ja-JP', null], ['ko-KR', null], ['', null], ['   ', null], [null, null], [undefined, null],
      ['english', null], ['chinese', null], ['en2', null], ['zh9', null],
    ]
    for (let i = 0; i < 150; i += 1) {
      const [input, expected] = bcpCases[i % bcpCases.length]!
      expect(normalizeLocale(input)).toBe(expected)
      const header = `fr-FR;q=0.9, de;q=0.8, ${i % 2 === 0 ? 'en-GB;q=0.7, zh-CN;q=0.3' : 'zh-TW;q=0.7, en-US;q=0.2'}, *;q=0.1`
      const parsed = parseAcceptLanguage(header)
      expect(parsed.length).toBeGreaterThanOrEqual(4)
      expect(matchBrowserLocale(header)).toBe(i % 2 === 0 ? 'en' : 'zh')
      expect(
        resolveLocale({
          accountLocale: i % 5 === 0 ? 'en-US' : null,
          manualLocale: i % 3 === 0 ? 'zh-CN' : null,
          browserLanguages: header,
        }),
      ).toMatch(/^(zh|en)$/)
    }

    // 100 rounds: ICU plural edge cases
    const pluralTpl = '{count, plural, =0 {Zero} one {# item for {name}} other {# items for {name}}}'
    for (let n = -5; n < 95; n += 1) {
      const out = formatMessage(pluralTpl, { count: n, name: 'A$&B' }, 'en')
      expect(out).not.toContain('{count')
      expect(out).not.toContain('{name}')
      if (n === 0) expect(out).toBe('Zero')
      else if (Math.abs(n) === 1) expect(out).toBe(`${n} item for A$&B`)
      else expect(out).toContain('items for A$&B')
    }

    // 100 rounds: Go backend Chinese status strings -> English localization (zero leaked CJK)
    const tEn = (key: keyof typeof en, params?: Record<string, string | number | boolean | null | undefined>) =>
      formatMessage(en[key], params, 'en')
    const reasonSamples = [
      '正常', '异常', '监控已暂停', '没有找到匹配的进程', '进程命令行不匹配', '进程名匹配，但命令行不匹配',
      '进程目录不匹配', '服务状态不可读取，请检查采集器的服务查询权限', '等待第一次访问结果',
      '等待第一次读取计划任务（约一分钟）', '网址访问正常', 'HTTP 探测请求失败，请检查地址、网络或证书',
      'HTTP 探测请求失败：超时，请检查服务响应或增大 timeout', 'HTTPS 证书已过期', 'HTTPS 证书域名不符',
      '没有在监听 8080', '进程名匹配，但没有在监听 5432', '匹配到 3 个进程', '服务 postgresql 已停止',
      '服务 nginx 正在运行', 'HTTP 状态码 502 不符合期望 200', '访问失败：HTTP 探测未收到响应',
      '端口未监听', '进程不在', '服务已停止', '采集器失联，请检查采集器进程与网络',
      '第 1 个探测失败：TCP 探测未建立连接', '证书将在 7 天后到期（2026-12-27）',
      'RuleA：api 端口未监听', 'RuleB：web 已恢复', 'RuleC：采集器 host1 已恢复连接',
    ]
    const watchSamples = [
      '端口 8080', '网址 https://example.com', '进程 node.exe', '服务 Spooler',
      '计划任务 Backup', '程序目录 C:\\app', '脚本 check.ps1', '自定义匹配条件', '批处理任务', '每天 03:00',
    ]
    const ruleSamples = [
      '计划任务上次运行失败、被禁用或找不到时告警',
      'HTTPS 证书剩余不到 14 天时提醒',
      '进程消失立即告警',
      '端口不再监听持续 30s 后告警',
      '无法访问持续 1m 后告警',
      'Windows 服务停止立即告警',
      '脚本探测报错持续 2m 后告警',
    ]
    for (let i = 0; i < 100; i += 1) {
      const rOut = localizeReason(reasonSamples[i % reasonSamples.length]!, 'en', tEn)
      expect(rOut, `reason leaked CJK: ${rOut}`).not.toMatch(CJK_RE)
      const wOut = localizeWatchingItem(watchSamples[i % watchSamples.length]!, 'en', tEn)
      expect(wOut, `watch leaked CJK: ${wOut}`).not.toMatch(CJK_RE)
      const ruleOut = localizeRuleText(ruleSamples[i % ruleSamples.length]!, 'en', tEn)
      expect(ruleOut, `rule leaked CJK: ${ruleOut}`).not.toMatch(CJK_RE)
      const nOut = localizeNotifierName(i % 2 === 0 ? '本机 Windows 通知' : '飞书 运维群', 'en', tEn)
      expect(nOut.replace('运维群', '')).not.toMatch(CJK_RE)
      const hOut = localizeHistoryNotice(
        '云同步展示最近 24 小时状态摘要；详细历史与告警记录保存在原设备本机。',
        'en',
        tEn,
      )
      expect(hOut).not.toMatch(CJK_RE)
    }
  })
})
