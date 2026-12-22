/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/**
 * Pure-function color science engine (ported from EchoLoop):
 * HEX / RGB / HSL / HSV conversion, WCAG 2.1 contrast ratio, harmonious dual-tone
 * derivation, shade ramp generation, and light/dark semantic token derivation.
 */

export type Rgb = { r: number; g: number; b: number }
export type Hsl = { h: number; s: number; l: number }
export type Hsv = { h: number; s: number; v: number }

export type HarmonyMode = 'analogous' | 'complementary' | 'monochrome' | 'manual'
export type CanvasIntensity = 'mist' | 'soft' | 'vivid'
export type GradientAngle = '135deg' | '90deg' | '180deg' | '45deg'

export const GRADIENT_ANGLES = [
  { id: '135deg', label: '↘ 135°' },
  { id: '90deg', label: '→ 90°' },
  { id: '180deg', label: '↓ 180°' },
  { id: '45deg', label: '↗ 45°' },
] as const

export type ShadeStep = {
  step: '100' | '300' | '500' | '700' | '900'
  hex: string
}

export type StudioSwatch = {
  id: string
  primary: string
  secondary?: string
}

export type ColorCollection = {
  id: 'signature' | 'heritage' | 'morandi' | 'dopamine' | 'neon'
  swatches: readonly StudioSwatch[]
}

export const STUDIO_COLOR_COLLECTIONS: readonly ColorCollection[] = [
  {
    id: 'signature',
    swatches: [
      { id: 'terracotta', primary: '#b85332', secondary: '#9d4528' },
      { id: 'violet', primary: '#6644f0', secondary: '#2660d8' },
      { id: 'amber', primary: '#ff6a14', secondary: '#f59e0b' },
      { id: 'coral', primary: '#ff6b5b', secondary: '#fb7185' },
      { id: 'jade', primary: '#10b981', secondary: '#22d3ee' },
      { id: 'sky', primary: '#1565c0', secondary: '#0259a8' },
    ],
  },
  {
    id: 'heritage',
    swatches: [
      { id: 'celadon', primary: '#3a8fb7', secondary: '#63b3c4' },
      { id: 'cinnabar', primary: '#c0352b', secondary: '#a83c1c' },
      { id: 'bamboo', primary: '#2e937a', secondary: '#5da8b8' },
      { id: 'plum', primary: '#b03660', secondary: '#962b52' },
      { id: 'ochre', primary: '#d98a16', secondary: '#f2b84b' },
      { id: 'indigoInk', primary: '#2b4670', secondary: '#4f6d9a' },
    ],
  },
  {
    id: 'morandi',
    swatches: [
      { id: 'mistBlue', primary: '#4f6882', secondary: '#3f5870' },
      { id: 'dustyRose', primary: '#bf7e8e', secondary: '#d49fa8' },
      { id: 'cardamom', primary: '#628b79', secondary: '#84a99a' },
      { id: 'twilightLilac', primary: '#6f5c88', secondary: '#5f4e78' },
      { id: 'warmClay', primary: '#bd7458', secondary: '#d49678' },
      { id: 'oatTaupe', primary: '#9c8670', secondary: '#b8a28c' },
    ],
  },
  {
    id: 'dopamine',
    swatches: [
      { id: 'voltOrange', primary: '#ff5d02', secondary: '#ff9f1c' },
      { id: 'berryPop', primary: '#ff2e93', secondary: '#ff6b6b' },
      { id: 'limeMint', primary: '#00c27a', secondary: '#2ec4b6' },
      { id: 'cobaltRush', primary: '#1d4ed8', secondary: '#0369a1' },
      { id: 'hyperViolet', primary: '#a78bfa', secondary: '#f472b6' },
      { id: 'flameRed', primary: '#ef4444', secondary: '#f97316' },
    ],
  },
  {
    id: 'neon',
    swatches: [
      { id: 'neonCyan', primary: '#06b6d4', secondary: '#3b82f6' },
      { id: 'laserMagenta', primary: '#c81986', secondary: '#7c3aed' },
      { id: 'plasmaPurple', primary: '#6d28d9', secondary: '#2563eb' },
      { id: 'auroraGreen', primary: '#10b981', secondary: '#06b6d4' },
      { id: 'starAmber', primary: '#f59e0b', secondary: '#ef4444' },
      { id: 'midnightIndigo', primary: '#4338ca', secondary: '#1d4ed8' },
    ],
  },
] as const

export type DerivedAccentTokens = {
  accent: string
  accent2: string
  accentHover: string
  accentSoft: string
  accentInk: string
  accentGlow: string
  onAccent: '#ffffff' | '#14161f' | '#000000'
  railActive: string
  railActiveRing: string
}

export type DerivedSurfaceTokens = {
  side: string
  card: string
  raised: string
  surface2: string
  line: string
  line2: string
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const wrapHue = (hue: number) => ((hue % 360) + 360) % 360

export function normalizeHex(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const cleaned = input.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned
      .split('')
      .map((ch) => ch + ch)
      .join('')
      .toLowerCase()
    return `#${expanded}`
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toLowerCase()}`
  }
  return null
}

export function hexToRgb(hex: string): Rgb {
  const valid = normalizeHex(hex) ?? '#c96442'
  const num = parseInt(valid.slice(1), 16)
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  }
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const part = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`
}

export function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const delta = max - min
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (delta !== 0) {
    s = delta / (1 - Math.abs(2 * l - 1))
    if (max === rn) h = 60 * (((gn - bn) / delta) % 6)
    else if (max === gn) h = 60 * ((bn - rn) / delta + 2)
    else h = 60 * ((rn - gn) / delta + 4)
  }
  return {
    h: Math.round(wrapHue(h)) % 360,
    s: Math.round(clamp(s * 100, 0, 100)),
    l: Math.round(clamp(l * 100, 0, 100)),
  }
}

export function hslToRgb({ h, s, l }: Hsl): Rgb {
  const hn = wrapHue(h)
  const sn = clamp(s, 0, 100) / 100
  const ln = clamp(l, 0, 100) / 100
  const c = (1 - Math.abs(2 * ln - 1)) * sn
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1))
  const m = ln - c / 2
  let rp = 0
  let gp = 0
  let bp = 0
  if (hn < 60) {
    rp = c
    gp = x
  } else if (hn < 120) {
    rp = x
    gp = c
  } else if (hn < 180) {
    gp = c
    bp = x
  } else if (hn < 240) {
    gp = x
    bp = c
  } else if (hn < 300) {
    rp = x
    bp = c
  } else {
    rp = c
    bp = x
  }
  return {
    r: Math.round((rp + m) * 255),
    g: Math.round((gp + m) * 255),
    b: Math.round((bp + m) * 255),
  }
}

export function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const delta = max - min
  let h = 0
  if (delta !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / delta) % 6)
    else if (max === gn) h = 60 * ((bn - rn) / delta + 2)
    else h = 60 * ((rn - gn) / delta + 4)
  }
  const s = max === 0 ? 0 : delta / max
  return {
    h: Math.round(wrapHue(h)) % 360,
    s: Math.round(clamp(s * 100, 0, 100)),
    v: Math.round(clamp(max * 100, 0, 100)),
  }
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const hn = wrapHue(h)
  const sn = clamp(s, 0, 100) / 100
  const vn = clamp(v, 0, 100) / 100
  const c = vn * sn
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1))
  const m = vn - c
  let rp = 0
  let gp = 0
  let bp = 0
  if (hn < 60) {
    rp = c
    gp = x
  } else if (hn < 120) {
    rp = x
    gp = c
  } else if (hn < 180) {
    gp = c
    bp = x
  } else if (hn < 240) {
    gp = x
    bp = c
  } else if (hn < 300) {
    rp = x
    bp = c
  } else {
    rp = c
    bp = x
  }
  return {
    r: Math.round((rp + m) * 255),
    g: Math.round((gp + m) * 255),
    b: Math.round((bp + m) * 255),
  }
}

export function hexToHsl(hex: string): Hsl {
  return rgbToHsl(hexToRgb(hex))
}

export function hslToHex(hsl: Hsl): string {
  return rgbToHex(hslToRgb(hsl))
}

export function hexToHsv(hex: string): Hsv {
  return rgbToHsv(hexToRgb(hex))
}

export function hsvToHex(hsv: Hsv): string {
  return rgbToHex(hsvToRgb(hsv))
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex)
  const channel = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA)
  const lb = relativeLuminance(hexB)
  const lighter = Math.max(la, lb)
  const darker = Math.min(la, lb)
  return (lighter + 0.05) / (darker + 0.05)
}

export function readableOnColor(bgHex: string): '#ffffff' | '#14161f' | '#000000' {
  const whiteCR = contrastRatio('#ffffff', bgHex)
  const inkCR = contrastRatio('#14161f', bgHex)
  if (whiteCR >= 4.5 && whiteCR >= inkCR) return '#ffffff'
  if (inkCR >= 4.5 && inkCR > whiteCR) return '#14161f'
  return whiteCR >= contrastRatio('#000000', bgHex) ? '#ffffff' : '#000000'
}

export function mixHex(first: string, second: string, ratio = 0.5): string {
  const a = hexToRgb(first)
  const b = hexToRgb(second)
  const t = clamp(ratio, 0, 1)
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  })
}

export function deriveHarmonySecondary(
  primaryHex: string,
  mode: HarmonyMode,
  manualSecondary?: string,
): string {
  const base = normalizeHex(primaryHex) ?? '#c96442'
  if (mode === 'manual') {
    const manual = normalizeHex(manualSecondary)
    if (manual) return manual
  }
  const hsl = hexToHsl(base)
  if (mode === 'monochrome') {
    const nextL = hsl.l > 52 ? clamp(hsl.l - 15, 16, 86) : clamp(hsl.l + 15, 22, 88)
    const nextS = hsl.s < 12 ? hsl.s : clamp(hsl.s + 6, 12, 96)
    return hslToHex({ h: hsl.h, s: nextS, l: nextL })
  }
  if (mode === 'complementary') {
    const shift = hsl.s < 10 ? 0 : 145
    const nextS = hsl.s < 10 ? hsl.s : clamp(Math.max(hsl.s, 62), 45, 92)
    const nextL = clamp(hsl.l < 35 ? hsl.l + 14 : hsl.l > 70 ? hsl.l - 12 : hsl.l, 34, 68)
    return hslToHex({ h: wrapHue(hsl.h + shift), s: nextS, l: nextL })
  }
  if (hsl.s < 10) {
    const nextL = hsl.l > 50 ? clamp(hsl.l - 14, 14, 88) : clamp(hsl.l + 14, 20, 88)
    return hslToHex({ h: hsl.h, s: hsl.s, l: nextL })
  }
  const hueStep = hsl.h >= 20 && hsl.h <= 65 ? -24 : 28
  const nextL = clamp(hsl.l + (hsl.l > 56 ? -5 : 4), 26, 74)
  return hslToHex({ h: wrapHue(hsl.h + hueStep), s: clamp(hsl.s + 4, 24, 96), l: nextL })
}

function ensureLegibleInk(hex: string, darkSurface: boolean): string {
  const hsl = hexToHsl(hex)
  // Verify against BOTH the tightest possible canvas/side surface (#dcdef2 vivid light side / #383835 dark --raised)
  // AND 18%/24%-tinted soft pill/button surfaces so WCAG AA holds across every built-in, custom canvas, and shell chrome.
  const surfaceBg = darkSurface ? '#383835' : '#dcdef2'
  const softBg18 = mixHex(surfaceBg, hex, 0.18)
  const softBg24 = mixHex(surfaceBg, hex, 0.24)
  const minSurface = 5.0
  const minSoft = 4.65

  let l = darkSurface ? Math.max(hsl.l, 70) : Math.min(hsl.l, 42)
  const s = hsl.s < 8 ? hsl.s : clamp(hsl.s, darkSurface ? 48 : 42, darkSurface ? 92 : 90)
  let candidate = hslToHex({ h: hsl.h, s, l })

  for (
    let i = 0;
    i < 24 &&
    (contrastRatio(candidate, surfaceBg) < minSurface ||
      contrastRatio(candidate, softBg18) < minSoft ||
      contrastRatio(candidate, softBg24) < minSoft);
    i++
  ) {
    l = darkSurface ? clamp(l + 2.5, 55, 97) : clamp(l - 2.5, 8, 50)
    candidate = hslToHex({ h: hsl.h, s, l })
  }
  return candidate
}

function alignSecondaryContrast(secondaryHex: string, onAccent: string): string {
  if (contrastRatio(onAccent, secondaryHex) >= 4.55) return secondaryHex
  const hsl = hexToHsl(secondaryHex)
  const wantDarkBg = onAccent === '#ffffff'
  let lo = wantDarkBg ? 4 : hsl.l
  let hi = wantDarkBg ? hsl.l : 96
  let best = hslToHex({ h: hsl.h, s: hsl.s, l: wantDarkBg ? 4 : 96 })
  for (let i = 0; i < 14; i += 1) {
    const mid = (lo + hi) / 2
    const candidate = hslToHex({ h: hsl.h, s: hsl.s, l: mid })
    if (contrastRatio(onAccent, candidate) >= 4.6) {
      best = candidate
      if (wantDarkBg) lo = mid
      else hi = mid
    } else if (wantDarkBg) {
      hi = mid
    } else {
      lo = mid
    }
  }
  return best
}

export function deriveAccentTokens(
  primaryHex: string,
  secondaryHex: string,
  dark: boolean,
): DerivedAccentTokens {
  const accent = normalizeHex(primaryHex) ?? '#c96442'
  const rawAccent2 = normalizeHex(secondaryHex) ?? accent
  const onAccent = readableOnColor(accent)
  const accent2 = alignSecondaryContrast(rawAccent2, onAccent)
  const rgb = hexToRgb(accent)
  const rgb2 = hexToRgb(accent2)
  const hsl = hexToHsl(accent)

  const hoverL = onAccent !== '#ffffff' ? clamp(hsl.l + 7, 18, 90) : clamp(hsl.l - 7, 12, 82)
  const accentHover = hslToHex({ h: hsl.h, s: hsl.s, l: hoverL })
  const accentInk = ensureLegibleInk(accent, dark)

  return {
    accent,
    accent2,
    accentHover,
    accentSoft: `rgb(${rgb.r} ${rgb.g} ${rgb.b} / ${dark ? 0.18 : 0.11})`,
    accentInk,
    accentGlow: `rgb(${rgb2.r} ${rgb2.g} ${rgb2.b} / ${dark ? 0.34 : 0.26})`,
    onAccent,
    railActive: `rgb(${rgb.r} ${rgb.g} ${rgb.b} / ${dark ? 0.16 : 0.1})`,
    railActiveRing: `rgb(${rgb.r} ${rgb.g} ${rgb.b} / ${dark ? 0.3 : 0.22})`,
  }
}

export function deriveCanvasPair(
  baseHex: string,
  secondaryHex: string,
  intensity: CanvasIntensity,
  dark: boolean,
): [string, string] {
  const first = hexToHsl(normalizeHex(baseHex) ?? '#c96442')
  const second = hexToHsl(normalizeHex(secondaryHex) ?? deriveHarmonySecondary(baseHex, 'analogous'))

  if (dark) {
    const profile =
      intensity === 'mist'
        ? { l1: 9.5, l2: 11, sCap: 22, sFloor: 8 }
        : intensity === 'vivid'
          ? { l1: 12.5, l2: 15, sCap: 44, sFloor: 22 }
          : { l1: 10.5, l2: 12.5, sCap: 32, sFloor: 14 }
    const s1 = first.s < 8 ? first.s : clamp(Math.round(first.s * 0.55), profile.sFloor, profile.sCap)
    const s2 = second.s < 8 ? second.s : clamp(Math.round(second.s * 0.55), profile.sFloor, profile.sCap)
    return [
      hslToHex({ h: first.h, s: s1, l: profile.l1 }),
      hslToHex({ h: second.h, s: s2, l: profile.l2 }),
    ]
  }

  const profile =
    intensity === 'mist'
      ? { l1: 96.5, l2: 97.2, sCap: 32, sFloor: 10 }
      : intensity === 'vivid'
        ? { l1: 93.5, l2: 94.5, sCap: 54, sFloor: 24 }
        : { l1: 94.8, l2: 95.8, sCap: 44, sFloor: 18 }
  const s1 = first.s < 8 ? first.s : clamp(Math.round(first.s * 0.72), profile.sFloor, profile.sCap)
  const s2 = second.s < 8 ? second.s : clamp(Math.round(second.s * 0.72), profile.sFloor, profile.sCap)
  return [
    hslToHex({ h: first.h, s: s1, l: profile.l1 }),
    hslToHex({ h: second.h, s: s2, l: profile.l2 }),
  ]
}

export function deriveSurfaceTokens(bg1: string, bg2: string, dark: boolean): DerivedSurfaceTokens {
  const h1 = hexToHsl(normalizeHex(bg1) ?? (dark ? '#262624' : '#faf9f5'))
  const h2 = hexToHsl(normalizeHex(bg2) ?? bg1)
  const hue = h1.s >= 4 ? h1.h : h2.h
  const sat = Math.max(h1.s, h2.s)

  if (dark) {
    const sCard = sat < 6 ? sat : clamp(Math.round(sat * 0.78), 8, 26)
    const sSide = sat < 6 ? sat : clamp(Math.round(sat * 0.85), 8, 28)
    const sideL = clamp(h1.l - 1.8, 6.5, 11.5)
    const cardL = clamp(h1.l + 4.4, 13.5, 17.5)
    const raisedL = clamp(h1.l + 7.2, 17, 20.5)
    const surface2L = clamp(h1.l + 2.2, 11, 14.5)
    const lineRgb = hslToRgb({ h: hue, s: sat < 6 ? 4 : clamp(Math.round(sat * 0.42), 8, 26), l: 84 })
    return {
      side: hslToHex({ h: hue, s: sSide, l: sideL }),
      card: hslToHex({ h: hue, s: sCard, l: cardL }),
      raised: hslToHex({ h: hue, s: clamp(sCard - 2, 0, 24), l: raisedL }),
      surface2: hslToHex({ h: hue, s: sCard, l: surface2L }),
      line: `rgb(${lineRgb.r} ${lineRgb.g} ${lineRgb.b} / 14%)`,
      line2: `rgb(${lineRgb.r} ${lineRgb.g} ${lineRgb.b} / 24%)`,
    }
  }

  const sSide = sat < 6 ? sat : clamp(Math.round(sat * 0.68), 8, 30)
  const sCard = sat < 6 ? 0 : clamp(Math.round(sat * 0.35), 4, 18)
  const sLine = sat < 6 ? 6 : clamp(Math.round(sat * 0.42), 10, 24)
  const sideL = clamp(h1.l - 2.6, 90.8, 95)
  return {
    side: hslToHex({ h: hue, s: sSide, l: sideL }),
    card: hslToHex({ h: hue, s: sCard, l: 99.4 }),
    raised: '#ffffff',
    surface2: hslToHex({ h: hue, s: clamp(Math.round(sSide * 0.82), 0, 26), l: clamp(h1.l - 1.2, 92.5, 96.5) }),
    line: hslToHex({ h: hue, s: sLine, l: 87.5 }),
    line2: hslToHex({ h: hue, s: sLine, l: 80.5 }),
  }
}

export function generateShadeRamp(hex: string): ShadeStep[] {
  const valid = normalizeHex(hex) ?? '#c96442'
  const hsl = hexToHsl(valid)
  const neutral = hsl.s < 8
  const s = (factor: number, floor: number, ceil: number) =>
    neutral ? hsl.s : clamp(Math.round(hsl.s * factor), floor, ceil)

  return [
    { step: '100', hex: hslToHex({ h: hsl.h, s: s(0.62, 16, 72), l: 93 }) },
    { step: '300', hex: hslToHex({ h: hsl.h, s: s(0.84, 24, 88), l: 74 }) },
    { step: '500', hex: valid },
    {
      step: '700',
      hex: hslToHex({ h: hsl.h, s: s(0.96, 22, 94), l: clamp(Math.min(hsl.l - 14, 40), 22, 42) }),
    },
    { step: '900', hex: hslToHex({ h: hsl.h, s: s(0.75, 16, 82), l: 18 }) },
  ]
}
