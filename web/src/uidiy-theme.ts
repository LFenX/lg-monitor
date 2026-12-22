/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { syncAndroidTheme } from './android'
import {
  deriveAccentTokens,
  deriveCanvasPair,
  deriveHarmonySecondary,
  deriveSurfaceTokens,
  GRADIENT_ANGLES,
  hslToHex,
  normalizeHex,
  type CanvasIntensity,
  type GradientAngle,
  type HarmonyMode,
} from './uidiy-color'

/**
 * UIDIY Tier-1 Appearance & Style Engine for lg-monitor:
 * - Default preserves lgmon's warm-paper + terracotta look with zero visual regression.
 * - Supports 7 accent presets + arbitrary dual-tone custom accent, 9 canvas presets + custom canvas,
 *   5 aurora glows x 5 surface textures, 14 craft button materials x 4 shapes + dedicated button color,
 *   7 card materials x 3 strips, 6 input styles, 7 nav active styles, 5 tag styles x 3 shapes,
 *   4 interactive control styles, 5 tab styles, 4 table styles, 6 zero-bloat system font stacks,
 *   global radius / density / ink tone / elevation / motion.
 * - 26 curated full-site inspiration presets + 8 color / 8 button / 8 component one-click sub-presets.
 * - Local multi-scheme vault (up to 30 schemes) + JSON recipe export/import + legacy lgmon-accent/density migration.
 */

export const APPEARANCE_KEY = 'lgmon.appearance.v1'
export const APPEARANCE_VARS_KEY = 'lgmon.appearance.vars.v1'
export const APPEARANCE_DIRTY_KEY = 'lgmon.appearance.dirty.v1'
export const RECENT_COLORS_KEY = 'lgmon.recent-colors.v1'
export const SAVED_SCHEMES_KEY = 'lgmon.uidiy.schemes.v1'
export const LEGACY_ACCENT_KEY = 'lgmon-accent'
export const LEGACY_DENSITY_KEY = 'lgmon-density'

export const APPEARANCE_EVENT = 'lgmon:appearance'
export const APPEARANCE_PREVIEW_EVENT = 'lgmon:appearance-preview'
export const OPEN_STUDIO_EVENT = 'lgmon:open-style-studio'

export const MAX_SAVED_SCHEMES = 30

export type StudioTab = 'schemes' | 'presets' | 'colors' | 'buttons' | 'components'

export const ACCENTS = [
  { id: 'terracotta', from: '#b85332', to: '#9d4528', darkFrom: '#d97757', darkTo: '#eb9d7e' },
  { id: 'ocean', from: '#246f8f', to: '#1c5f7d', darkFrom: '#58b3d8', darkTo: '#7acae8' },
  { id: 'forest', from: '#21744d', to: '#186340', darkFrom: '#4cc48d', darkTo: '#6dd9a7' },
  { id: 'indigo', from: '#5558c4', to: '#4a42c9', darkFrom: '#8b8ff0', darkTo: '#a89cf8' },
  { id: 'amber', from: '#b87414', to: '#d68f1e', darkFrom: '#e8aa42', darkTo: '#f5c266' },
  { id: 'violet', from: '#6644f0', to: '#2660d8', darkFrom: '#9b82ff', darkTo: '#6ba0ff' },
  { id: 'coral', from: '#ff6b5b', to: '#f472b6', darkFrom: '#ff8a7d', darkTo: '#f46a8f' },
  { id: 'rose', from: '#be185d', to: '#9d174d', darkFrom: '#f472b6', darkTo: '#fb7185' },
  { id: 'teal', from: '#0f766e', to: '#0d9488', darkFrom: '#2dd4bf', darkTo: '#38bdf8' },
  { id: 'slate', from: '#334155', to: '#475569', darkFrom: '#94a3b8', darkTo: '#cbd5e1' },
  { id: 'cobalt', from: '#1d4ed8', to: '#2563eb', darkFrom: '#60a5fa', darkTo: '#38bdf8' },
  { id: 'emerald', from: '#047857', to: '#059669', darkFrom: '#34d399', darkTo: '#2dd4bf' },
  { id: 'crimson', from: '#b91c1c', to: '#dc2626', darkFrom: '#f87171', darkTo: '#fb7185' },
  { id: 'plum', from: '#7e22ce', to: '#9333ea', darkFrom: '#c084fc', darkTo: '#e879f9' },
  { id: 'bronze', from: '#8c5228', to: '#a86432', darkFrom: '#d49b6a', darkTo: '#e5b98e' },
  { id: 'cyan', from: '#0369a1', to: '#0e7490', darkFrom: '#22d3ee', darkTo: '#38bdf8' },
] as const

export const BACKGROUNDS = [
  { id: 'paper', dot: '#d9c8b4', light: ['#faf9f5', '#f5f2ea'], dark: ['#262624', '#222220'] },
  { id: 'moon', dot: '#8e9ce8', light: ['#edf0f8', '#f3eff9'], dark: ['#0f111a', '#14111e'] },
  { id: 'cloud', dot: '#c3c8d6', light: ['#f7f8fc', '#f6f7fb'], dark: ['#12141b', '#151822'] },
  { id: 'mist', dot: '#7cb0ef', light: ['#e9f0fa', '#eef5fb'], dark: ['#0e1524', '#101a2c'] },
  { id: 'lavender', dot: '#a68cf0', light: ['#f0ecfa', '#f6f0fa'], dark: ['#151223', '#1a142d'] },
  { id: 'blossom', dot: '#f096bb', light: ['#faeff3', '#f6eff8'], dark: ['#1b131e', '#201322'] },
  { id: 'peach', dot: '#f4a77c', light: ['#fbf1ea', '#faefee'], dark: ['#1b1512', '#1f1615'] },
  { id: 'mint', dot: '#62c7a0', light: ['#e9f5f0', '#eef6f6'], dark: ['#0e1917', '#101d1d'] },
  { id: 'sage', dot: '#9db487', light: ['#eef2ea', '#f1f3ee'], dark: ['#131712', '#161a14'] },
  { id: 'fjord', dot: '#5ea6c8', light: ['#eaf3f8', '#edf6f9'], dark: ['#0c1720', '#0f1e28'] },
  { id: 'sand', dot: '#d8b787', light: ['#f8f3e8', '#f5eee0'], dark: ['#1b1812', '#211c15'] },
  { id: 'obsidian', dot: '#64748b', light: ['#f1f3f6', '#eceff4'], dark: ['#0c0e14', '#11141c'] },
  { id: 'matcha', dot: '#88b36c', light: ['#eef4ea', '#e6f0e4'], dark: ['#0f1812', '#131f17'] },
  { id: 'ivory', dot: '#e2d7be', light: ['#fbfaf4', '#f7f3e8'], dark: ['#1b1915', '#211e18'] },
  { id: 'twilight', dot: '#7c8ce0', light: ['#eceffb', '#f1ecfb'], dark: ['#0d1022', '#141129'] },
  { id: 'espresso', dot: '#a8846a', light: ['#f6f0ea', '#f3e8df'], dark: ['#181210', '#201714'] },
] as const

export const SHELL_STYLES = [
  { id: 'classic' },
  { id: 'glass' },
  { id: 'tinted' },
  { id: 'floating' },
  { id: 'dock-island' },
  { id: 'minimal-line' },
  { id: 'studio' },
  { id: 'accent-bar' },
  { id: 'neon-frame' },
  { id: 'gradient-rail' },
] as const

export const RADII = [
  { id: 'sharp' },
  { id: 'crisp' },
  { id: 'balanced' },
  { id: 'round' },
] as const

export const HARMONY_MODES = [
  { id: 'analogous' },
  { id: 'complementary' },
  { id: 'monochrome' },
  { id: 'manual' },
] as const

export const CANVAS_INTENSITIES = [{ id: 'mist' }, { id: 'soft' }, { id: 'vivid' }] as const

export const CANVAS_AURORAS = [
  { id: 'off' },
  { id: 'flowing' },
  { id: 'still' },
  { id: 'spotlight' },
  { id: 'prism' },
  { id: 'horizon' },
  { id: 'mesh' },
  { id: 'halo' },
] as const

export const CANVAS_TEXTURES = [
  { id: 'clean' },
  { id: 'grain' },
  { id: 'dots' },
  { id: 'grid' },
  { id: 'diagonal' },
  { id: 'crosshatch' },
  { id: 'blueprint' },
  { id: 'waves' },
] as const

export const BUTTON_COLOR_MODES = [{ id: 'accent' }, { id: 'custom' }] as const

export const BUTTON_COLOR_SWATCHES = [
  { id: 'terracotta', primary: '#b85332', secondary: '#9d4528' },
  { id: 'amber', primary: '#ff6a14', secondary: '#f59e0b' },
  { id: 'coral', primary: '#ff6b5b', secondary: '#fb7185' },
  { id: 'jade', primary: '#10b981', secondary: '#0d9488' },
  { id: 'obsidian', primary: '#1f2433', secondary: '#3b4259' },
  { id: 'violet', primary: '#6644f0', secondary: '#2660d8' },
  { id: 'rose', primary: '#d1206f', secondary: '#9333ea' },
  { id: 'ocean', primary: '#0369a1', secondary: '#1d4ed8' },
] as const

export const BUTTON_STYLE_CATEGORIES = [
  { id: 'all' },
  { id: 'light' },
  { id: 'tactile' },
  { id: 'avant' },
  { id: 'minimal' },
] as const

export const BUTTON_STYLES = [
  { id: 'solid', category: 'minimal' },
  { id: 'gradient', category: 'light' },
  { id: 'glass', category: 'light' },
  { id: 'metallic', category: 'light' },
  { id: 'velvet', category: 'light' },
  { id: 'gloss', category: 'tactile' },
  { id: 'press3d', category: 'tactile' },
  { id: 'clay', category: 'tactile' },
  { id: 'bevel', category: 'tactile' },
  { id: 'neon', category: 'avant' },
  { id: 'duo', category: 'avant' },
  { id: 'hologram', category: 'avant' },
  { id: 'cyber', category: 'avant' },
  { id: 'aurora-edge', category: 'avant' },
  { id: 'soft', category: 'minimal' },
  { id: 'outline', category: 'minimal' },
  { id: 'stamp', category: 'minimal' },
  { id: 'ghost-tint', category: 'minimal' },
] as const

export const BUTTON_SHAPES = [
  { id: 'default' },
  { id: 'sharp' },
  { id: 'squircle' },
  { id: 'pill' },
] as const

export const CARD_STYLES = [
  { id: 'elevated' },
  { id: 'glass' },
  { id: 'outlined' },
  { id: 'tonal' },
  { id: 'prism' },
  { id: 'paper' },
  { id: 'glow' },
  { id: 'neubrutal' },
  { id: 'velvet' },
  { id: 'inset' },
  { id: 'gradient-border' },
  { id: 'floating-depth' },
] as const

export const CARD_STRIPS = [{ id: 'none' }, { id: 'glow' }, { id: 'full' }] as const

export const NAV_STYLES = [
  { id: 'soft' },
  { id: 'capsule' },
  { id: 'solid' },
  { id: 'minimal' },
  { id: 'bracket' },
  { id: 'pill-rail' },
  { id: 'underline' },
] as const

export const INPUT_STYLES = [
  { id: 'outlined' },
  { id: 'filled' },
  { id: 'underlined' },
  { id: 'glass' },
  { id: 'pill' },
  { id: 'tinted-line' },
] as const

export const TAG_STYLES = [
  { id: 'soft' },
  { id: 'outline' },
  { id: 'solid' },
  { id: 'gradient' },
  { id: 'glass' },
] as const

export const TAG_SHAPES = [{ id: 'pill' }, { id: 'rounded' }, { id: 'square' }] as const

export const CONTROL_STYLES = [
  { id: 'ios' },
  { id: 'material' },
  { id: 'minimal' },
  { id: 'cyber' },
] as const

export const TAB_STYLES = [
  { id: 'pill' },
  { id: 'underline' },
  { id: 'segmented' },
  { id: 'lifted' },
  { id: 'minimal' },
] as const

export const TABLE_STYLES = [
  { id: 'clean' },
  { id: 'striped' },
  { id: 'bordered' },
  { id: 'cards' },
] as const

export const DENSITIES = [{ id: 'compact' }, { id: 'comfortable' }, { id: 'spacious' }] as const

export const INK_TONES = [
  { id: 'neutral', dot: '#20201e' },
  { id: 'cool', dot: '#1a2740' },
  { id: 'warm', dot: '#2d231b' },
  { id: 'contrast', dot: '#0b0c10' },
] as const

export const ELEVATIONS = [
  { id: 'flat' },
  { id: 'soft' },
  { id: 'floating' },
  { id: 'crisp' },
] as const

export const MOTIONS = [
  { id: 'none' },
  { id: 'snappy' },
  { id: 'smooth' },
  { id: 'spring' },
] as const

/** Curated offline-safe cross-platform system font stacks (zero extra binary size). */
export const SYSTEM_FONTS = [
  {
    id: 'editorial',
    sans: "'Inter', 'Segoe UI Variable Text', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif",
    serif: "Georgia, 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', serif",
    mono: "'JetBrains Mono', 'Cascadia Code', Consolas, ui-monospace, monospace",
  },
  {
    id: 'modern',
    sans: "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif",
    serif: "'Segoe UI Variable Display', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
    mono: "'Cascadia Code', 'JetBrains Mono', Consolas, ui-monospace, monospace",
  },
  {
    id: 'swiss',
    sans: "'Helvetica Neue', 'Arial', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
    serif: "'Helvetica Neue', 'Arial', 'PingFang SC', sans-serif",
    mono: "'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace",
  },
  {
    id: 'rounded',
    sans: "ui-rounded, 'SF Pro Rounded', 'Hiragino Maru Gothic ProN', 'Yuanti SC', 'YouYuan', 'Microsoft YaHei UI', system-ui, sans-serif",
    serif: "ui-rounded, 'SF Pro Rounded', 'Yuanti SC', 'Microsoft YaHei UI', sans-serif",
    mono: "'Cascadia Mono', 'JetBrains Mono', ui-monospace, monospace",
  },
  {
    id: 'book',
    sans: "'Kaiti SC', 'STKaiti', 'KaiTi', 'Noto Serif SC', 'Songti SC', Georgia, serif",
    serif: "'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', 'SimSun', Georgia, serif",
    mono: "'JetBrains Mono', Consolas, ui-monospace, monospace",
  },
  {
    id: 'terminal',
    sans: "'Cascadia Code', 'JetBrains Mono', 'SFMono-Regular', Consolas, 'Microsoft YaHei UI', monospace",
    serif: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
    mono: "'Cascadia Code', 'JetBrains Mono', Consolas, ui-monospace, monospace",
  },
  {
    id: 'humanist',
    sans: "'Optima', 'Candara', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
    serif: "Georgia, 'Palatino Linotype', 'Noto Serif SC', 'Songti SC', serif",
    mono: "'JetBrains Mono', 'Cascadia Code', Consolas, ui-monospace, monospace",
  },
  {
    id: 'display',
    sans: "'Bahnschrift', 'DIN Alternate', 'Avenir Next', 'PingFang SC', 'Microsoft YaHei UI', sans-serif",
    serif: "'Bahnschrift', 'Avenir Next', 'PingFang SC', sans-serif",
    mono: "'Cascadia Code', 'JetBrains Mono', Consolas, ui-monospace, monospace",
  },
] as const

export type AccentPresetId = (typeof ACCENTS)[number]['id']
export type AccentId = AccentPresetId | 'custom'
export type BackgroundPresetId = (typeof BACKGROUNDS)[number]['id']
export type BackgroundId = BackgroundPresetId | 'custom'
export type ShellStyleId = (typeof SHELL_STYLES)[number]['id']
export type RadiusId = (typeof RADII)[number]['id']
export type CanvasAuroraId = (typeof CANVAS_AURORAS)[number]['id']
export type CanvasTextureId = (typeof CANVAS_TEXTURES)[number]['id']
export type ButtonColorMode = (typeof BUTTON_COLOR_MODES)[number]['id']
export type ButtonStyleCategory = (typeof BUTTON_STYLE_CATEGORIES)[number]['id']
export type ButtonStyleId = (typeof BUTTON_STYLES)[number]['id']
export type ButtonShapeId = (typeof BUTTON_SHAPES)[number]['id']
export type CardStyleId = (typeof CARD_STYLES)[number]['id']
export type CardStripId = (typeof CARD_STRIPS)[number]['id']
export type NavStyleId = (typeof NAV_STYLES)[number]['id']
export type InputStyleId = (typeof INPUT_STYLES)[number]['id']
export type TagStyleId = (typeof TAG_STYLES)[number]['id']
export type TagShapeId = (typeof TAG_SHAPES)[number]['id']
export type ControlStyleId = (typeof CONTROL_STYLES)[number]['id']
export type TabStyleId = (typeof TAB_STYLES)[number]['id']
export type TableStyleId = (typeof TABLE_STYLES)[number]['id']
export type DensityId = (typeof DENSITIES)[number]['id']
export type InkToneId = (typeof INK_TONES)[number]['id']
export type ElevationId = (typeof ELEVATIONS)[number]['id']
export type MotionId = (typeof MOTIONS)[number]['id']
export type FontFamilyId = (typeof SYSTEM_FONTS)[number]['id']

export type Appearance = {
  accent: AccentId
  customAccentPrimary: string
  customAccentSecondary: string
  customAccentHarmony: HarmonyMode
  customAccentAngle: GradientAngle
  bg: BackgroundId
  customBgColor: string
  customBgSecondary: string
  customBgHarmony: HarmonyMode
  customBgIntensity: CanvasIntensity
  canvasAurora: CanvasAuroraId
  canvasTexture: CanvasTextureId
  radius: RadiusId
  buttonColorMode: ButtonColorMode
  customButtonPrimary: string
  customButtonSecondary: string
  customButtonHarmony: HarmonyMode
  customButtonAngle: GradientAngle
  buttonStyle: ButtonStyleId
  buttonShape: ButtonShapeId
  shellStyle: ShellStyleId
  cardStyle: CardStyleId
  cardStrip: CardStripId
  navStyle: NavStyleId
  inputStyle: InputStyleId
  tagStyle: TagStyleId
  tagShape: TagShapeId
  controlStyle: ControlStyleId
  tabStyle: TabStyleId
  tableStyle: TableStyleId
  density: DensityId
  inkTone: InkToneId
  fontFamily: FontFamilyId
  elevation: ElevationId
  motion: MotionId
}

export const DEFAULT_APPEARANCE: Appearance = {
  accent: 'terracotta',
  customAccentPrimary: '#c96442',
  customAccentSecondary: '#e08952',
  customAccentHarmony: 'analogous',
  customAccentAngle: '135deg',
  bg: 'paper',
  customBgColor: '#d9c8b4',
  customBgSecondary: '#e8dccb',
  customBgHarmony: 'analogous',
  customBgIntensity: 'soft',
  canvasAurora: 'off',
  canvasTexture: 'clean',
  radius: 'balanced',
  buttonColorMode: 'accent',
  customButtonPrimary: '#c96442',
  customButtonSecondary: '#e08952',
  customButtonHarmony: 'analogous',
  customButtonAngle: '135deg',
  buttonStyle: 'solid',
  buttonShape: 'default',
  shellStyle: 'classic',
  cardStyle: 'elevated',
  cardStrip: 'none',
  navStyle: 'soft',
  inputStyle: 'outlined',
  tagStyle: 'soft',
  tagShape: 'pill',
  controlStyle: 'ios',
  tabStyle: 'pill',
  tableStyle: 'clean',
  density: 'comfortable',
  inkTone: 'neutral',
  fontFamily: 'editorial',
  elevation: 'soft',
  motion: 'smooth',
}

export type PresetMood = 'all' | 'modern' | 'editorial' | 'playful' | 'cyber'

export const PRESET_MOODS: readonly { id: PresetMood }[] = [
  { id: 'all' },
  { id: 'modern' },
  { id: 'editorial' },
  { id: 'playful' },
  { id: 'cyber' },
] as const

export type StylePreset = {
  id: string
  mood: Exclude<PresetMood, 'all'>
  recommendedTheme?: 'light' | 'dark'
  swatches: [string, string, string]
  patch: Partial<Appearance>
}

export const STYLE_PRESETS: readonly StylePreset[] = [
  {
    id: 'lgmon-paper',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#faf9f5', '#c96442', '#e8e5db'],
    patch: {},
  },
  {
    id: 'liquid-aurora',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#edf0f8', '#7c5cff', '#3d7bff'],
    patch: {
      accent: 'violet',
      bg: 'moon',
      canvasAurora: 'flowing',
      canvasTexture: 'grain',
      buttonStyle: 'glass',
      buttonShape: 'squircle',
      shellStyle: 'glass',
      cardStyle: 'glass',
      cardStrip: 'glow',
      navStyle: 'capsule',
      inputStyle: 'glass',
      tagStyle: 'glass',
      fontFamily: 'modern',
      elevation: 'floating',
    },
  },
  {
    id: 'ocean-glass',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#e9f0fa', '#2b7a9b', '#38a0c8'],
    patch: {
      accent: 'ocean',
      bg: 'mist',
      canvasAurora: 'still',
      canvasTexture: 'clean',
      buttonStyle: 'gradient',
      shellStyle: 'glass',
      cardStyle: 'glass',
      cardStrip: 'glow',
      navStyle: 'capsule',
      inputStyle: 'filled',
      fontFamily: 'modern',
    },
  },
  {
    id: 'swiss-precision',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#f7f8fc', '#1f2433', '#3b82f6'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#2563eb',
      customAccentSecondary: '#1d4ed8',
      bg: 'cloud',
      canvasAurora: 'off',
      canvasTexture: 'grid',
      radius: 'crisp',
      buttonStyle: 'solid',
      buttonShape: 'sharp',
      shellStyle: 'classic',
      cardStyle: 'outlined',
      cardStrip: 'none',
      navStyle: 'minimal',
      inputStyle: 'outlined',
      tagStyle: 'outline',
      tagShape: 'square',
      tableStyle: 'bordered',
      fontFamily: 'swiss',
      elevation: 'flat',
      motion: 'snappy',
    },
  },
  {
    id: 'porcelain-ink',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#f0f5f7', '#3a8fb7', '#63b3c4'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#3a8fb7',
      customAccentSecondary: '#63b3c4',
      bg: 'mist',
      canvasAurora: 'still',
      canvasTexture: 'grain',
      buttonStyle: 'stamp',
      shellStyle: 'tinted',
      cardStyle: 'paper',
      cardStrip: 'none',
      navStyle: 'bracket',
      inputStyle: 'underlined',
      tagStyle: 'outline',
      inkTone: 'cool',
      fontFamily: 'book',
    },
  },
  {
    id: 'forest-sanctuary',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#eef2ea', '#268055', '#38a878'],
    patch: {
      accent: 'forest',
      bg: 'sage',
      canvasAurora: 'still',
      canvasTexture: 'grain',
      buttonStyle: 'soft',
      shellStyle: 'tinted',
      cardStyle: 'tonal',
      navStyle: 'soft',
      inputStyle: 'filled',
      inkTone: 'warm',
      fontFamily: 'editorial',
    },
  },
  {
    id: 'crimson-seal',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#fbf1ea', '#d9483b', '#f07c4f'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#c0352b',
      customAccentSecondary: '#a83c1c',
      bg: 'peach',
      canvasAurora: 'spotlight',
      canvasTexture: 'grain',
      radius: 'crisp',
      buttonStyle: 'stamp',
      shellStyle: 'tinted',
      cardStyle: 'paper',
      cardStrip: 'full',
      navStyle: 'bracket',
      inputStyle: 'underlined',
      tagStyle: 'outline',
      tagShape: 'square',
      inkTone: 'warm',
      fontFamily: 'book',
    },
  },
  {
    id: 'cyber-neon',
    mood: 'cyber',
    recommendedTheme: 'dark',
    swatches: ['#0e1524', '#06b6d4', '#7c3aed'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#06b6d4',
      customAccentSecondary: '#a78bfa',
      customAccentHarmony: 'manual',
      bg: 'mist',
      canvasAurora: 'prism',
      canvasTexture: 'grid',
      radius: 'sharp',
      buttonStyle: 'neon',
      buttonShape: 'sharp',
      shellStyle: 'studio',
      cardStyle: 'glow',
      cardStrip: 'glow',
      navStyle: 'bracket',
      inputStyle: 'tinted-line',
      tagStyle: 'outline',
      tagShape: 'square',
      controlStyle: 'cyber',
      tabStyle: 'underline',
      fontFamily: 'terminal',
      inkTone: 'contrast',
      motion: 'snappy',
    },
  },
  {
    id: 'mecha-ops',
    mood: 'cyber',
    recommendedTheme: 'dark',
    swatches: ['#0f111a', '#f59e0b', '#ef4444'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#f59e0b',
      customAccentSecondary: '#ef4444',
      customAccentHarmony: 'manual',
      bg: 'moon',
      canvasAurora: 'spotlight',
      canvasTexture: 'diagonal',
      radius: 'sharp',
      buttonStyle: 'cyber',
      buttonShape: 'sharp',
      shellStyle: 'studio',
      cardStyle: 'outlined',
      cardStrip: 'full',
      navStyle: 'minimal',
      inputStyle: 'tinted-line',
      tagStyle: 'solid',
      tagShape: 'square',
      controlStyle: 'cyber',
      tableStyle: 'bordered',
      fontFamily: 'terminal',
      density: 'compact',
    },
  },
  {
    id: 'titanium-pro',
    mood: 'modern',
    recommendedTheme: 'dark',
    swatches: ['#12141b', '#64748b', '#94a3b8'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#526278',
      customAccentSecondary: '#475569',
      bg: 'cloud',
      canvasAurora: 'spotlight',
      canvasTexture: 'clean',
      radius: 'crisp',
      buttonStyle: 'metallic',
      shellStyle: 'studio',
      cardStyle: 'prism',
      cardStrip: 'glow',
      navStyle: 'capsule',
      inputStyle: 'glass',
      fontFamily: 'modern',
      elevation: 'crisp',
    },
  },
  {
    id: 'sakura-clay',
    mood: 'playful',
    recommendedTheme: 'light',
    swatches: ['#faeff3', '#ec4899', '#f472b6'],
    patch: {
      accent: 'coral',
      bg: 'blossom',
      canvasAurora: 'flowing',
      canvasTexture: 'dots',
      radius: 'round',
      buttonStyle: 'clay',
      buttonShape: 'pill',
      shellStyle: 'floating',
      cardStyle: 'elevated',
      navStyle: 'pill-rail',
      inputStyle: 'pill',
      tagStyle: 'soft',
      tagShape: 'pill',
      fontFamily: 'rounded',
      motion: 'spring',
    },
  },
  {
    id: 'pop-print',
    mood: 'playful',
    recommendedTheme: 'light',
    swatches: ['#fbf1ea', '#ff5d02', '#ff2e93'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#ff5d02',
      customAccentSecondary: '#ff2e93',
      customAccentHarmony: 'manual',
      bg: 'peach',
      canvasAurora: 'off',
      canvasTexture: 'dots',
      radius: 'crisp',
      buttonStyle: 'duo',
      shellStyle: 'accent-bar',
      cardStyle: 'neubrutal',
      cardStrip: 'full',
      navStyle: 'solid',
      tagStyle: 'solid',
      elevation: 'crisp',
      motion: 'spring',
    },
  },
  {
    id: 'keycap-desk',
    mood: 'playful',
    recommendedTheme: 'light',
    swatches: ['#eef2ea', '#5b5fc7', '#7c6cf0'],
    patch: {
      accent: 'indigo',
      bg: 'sage',
      canvasAurora: 'off',
      canvasTexture: 'dots',
      radius: 'balanced',
      buttonStyle: 'press3d',
      buttonShape: 'squircle',
      shellStyle: 'floating',
      cardStyle: 'outlined',
      navStyle: 'capsule',
      inputStyle: 'filled',
      controlStyle: 'material',
      motion: 'snappy',
    },
  },
  {
    id: 'hologram-prism',
    mood: 'cyber',
    recommendedTheme: 'light',
    swatches: ['#f0ecfa', '#8b5cf6', '#06b6d4'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#a78bfa',
      customAccentSecondary: '#22d3ee',
      customAccentHarmony: 'manual',
      bg: 'lavender',
      canvasAurora: 'prism',
      canvasTexture: 'clean',
      radius: 'round',
      buttonStyle: 'hologram',
      buttonShape: 'pill',
      shellStyle: 'glass',
      cardStyle: 'prism',
      cardStrip: 'glow',
      navStyle: 'pill-rail',
      tagStyle: 'gradient',
      elevation: 'floating',
    },
  },
  {
    id: 'mint-gloss',
    mood: 'playful',
    recommendedTheme: 'light',
    swatches: ['#e9f5f0', '#10b981', '#06b6d4'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#10b981',
      customAccentSecondary: '#06b6d4',
      bg: 'mint',
      canvasAurora: 'flowing',
      canvasTexture: 'clean',
      radius: 'round',
      buttonStyle: 'gloss',
      buttonShape: 'pill',
      shellStyle: 'floating',
      cardStyle: 'glass',
      navStyle: 'pill-rail',
      inputStyle: 'pill',
      fontFamily: 'rounded',
    },
  },
  {
    id: 'amber-studio',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#fbf1ea', '#b87414', '#e09826'],
    patch: {
      accent: 'amber',
      bg: 'peach',
      canvasAurora: 'spotlight',
      canvasTexture: 'grain',
      buttonStyle: 'gradient',
      shellStyle: 'tinted',
      cardStyle: 'paper',
      cardStrip: 'glow',
      navStyle: 'underline',
      inkTone: 'warm',
      fontFamily: 'editorial',
    },
  },
  {
    id: 'lavender-mist',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#f0ecfa', '#826f9b', '#a492ba'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#6f5c88',
      customAccentSecondary: '#5f4e78',
      bg: 'lavender',
      canvasAurora: 'still',
      canvasTexture: 'grain',
      buttonStyle: 'soft',
      shellStyle: 'tinted',
      cardStyle: 'tonal',
      navStyle: 'soft',
      inputStyle: 'filled',
      tagStyle: 'soft',
      elevation: 'soft',
    },
  },
  {
    id: 'emerald-terminal',
    mood: 'cyber',
    recommendedTheme: 'dark',
    swatches: ['#0e1917', '#10b981', '#34d399'],
    patch: {
      accent: 'forest',
      bg: 'mint',
      canvasAurora: 'still',
      canvasTexture: 'grid',
      radius: 'sharp',
      buttonStyle: 'outline',
      buttonShape: 'sharp',
      shellStyle: 'studio',
      cardStyle: 'outlined',
      cardStrip: 'glow',
      navStyle: 'bracket',
      inputStyle: 'tinted-line',
      tagStyle: 'outline',
      tagShape: 'square',
      tableStyle: 'striped',
      fontFamily: 'terminal',
      density: 'compact',
    },
  },
  {
    id: 'midnight-velvet',
    mood: 'modern',
    recommendedTheme: 'dark',
    swatches: ['#151223', '#9b82ff', '#ec4899'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#9b82ff',
      customAccentSecondary: '#ec4899',
      customAccentHarmony: 'manual',
      bg: 'lavender',
      canvasAurora: 'flowing',
      canvasTexture: 'grain',
      buttonStyle: 'glass',
      shellStyle: 'glass',
      cardStyle: 'velvet',
      cardStrip: 'glow',
      navStyle: 'capsule',
      inputStyle: 'glass',
      tagStyle: 'glass',
      elevation: 'floating',
    },
  },
  {
    id: 'cobalt-command',
    mood: 'modern',
    recommendedTheme: 'dark',
    swatches: ['#0e1524', '#3b82f6', '#06b6d4'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#3b82f6',
      customAccentSecondary: '#06b6d4',
      bg: 'mist',
      canvasAurora: 'spotlight',
      canvasTexture: 'grid',
      radius: 'crisp',
      buttonStyle: 'gradient',
      shellStyle: 'accent-bar',
      cardStyle: 'glow',
      cardStrip: 'glow',
      navStyle: 'solid',
      inputStyle: 'filled',
      tableStyle: 'striped',
      density: 'compact',
    },
  },
  {
    id: 'morandi-slate',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#f7f8fc', '#627d98', '#8da2b8'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#4f6882',
      customAccentSecondary: '#3f5870',
      bg: 'cloud',
      canvasAurora: 'off',
      canvasTexture: 'diagonal',
      buttonStyle: 'soft',
      shellStyle: 'classic',
      cardStyle: 'outlined',
      navStyle: 'underline',
      inputStyle: 'underlined',
      tagStyle: 'soft',
      inkTone: 'cool',
      elevation: 'flat',
    },
  },
  {
    id: 'espresso-journal',
    mood: 'editorial',
    recommendedTheme: 'dark',
    swatches: ['#1b1512', '#d97757', '#d49678'],
    patch: {
      accent: 'terracotta',
      bg: 'peach',
      canvasAurora: 'still',
      canvasTexture: 'grain',
      buttonStyle: 'stamp',
      shellStyle: 'tinted',
      cardStyle: 'paper',
      cardStrip: 'none',
      navStyle: 'underline',
      inputStyle: 'underlined',
      inkTone: 'warm',
      fontFamily: 'book',
    },
  },
  {
    id: 'coral-sunset',
    mood: 'playful',
    recommendedTheme: 'light',
    swatches: ['#fbf1ea', '#ff6b5b', '#f59e0b'],
    patch: {
      accent: 'coral',
      bg: 'peach',
      canvasAurora: 'flowing',
      canvasTexture: 'clean',
      radius: 'round',
      buttonStyle: 'gradient',
      buttonShape: 'pill',
      shellStyle: 'accent-bar',
      cardStyle: 'tonal',
      cardStrip: 'full',
      navStyle: 'pill-rail',
      tagStyle: 'gradient',
      motion: 'spring',
    },
  },
  {
    id: 'glacier-frost',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#e9f0fa', '#0ea5e9', '#6366f1'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#38bdf8',
      customAccentSecondary: '#818cf8',
      bg: 'mist',
      canvasAurora: 'prism',
      canvasTexture: 'clean',
      buttonStyle: 'glass',
      shellStyle: 'glass',
      cardStyle: 'glass',
      cardStrip: 'glow',
      navStyle: 'capsule',
      inputStyle: 'glass',
      tagStyle: 'glass',
      inkTone: 'cool',
      elevation: 'floating',
    },
  },
  {
    id: 'obsidian-laser',
    mood: 'cyber',
    recommendedTheme: 'dark',
    swatches: ['#1b131e', '#e11d98', '#7c3aed'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#c81986',
      customAccentSecondary: '#7c3aed',
      customAccentHarmony: 'manual',
      bg: 'blossom',
      canvasAurora: 'prism',
      canvasTexture: 'diagonal',
      radius: 'crisp',
      buttonStyle: 'neon',
      shellStyle: 'studio',
      cardStyle: 'prism',
      cardStrip: 'glow',
      navStyle: 'solid',
      controlStyle: 'cyber',
      tabStyle: 'lifted',
      inkTone: 'contrast',
    },
  },
  {
    id: 'nordic-minimal',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#faf9f5', '#20201e', '#73726c'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#262624',
      customAccentSecondary: '#52524e',
      bg: 'paper',
      canvasAurora: 'off',
      canvasTexture: 'clean',
      radius: 'crisp',
      buttonStyle: 'outline',
      shellStyle: 'classic',
      cardStyle: 'outlined',
      cardStrip: 'none',
      navStyle: 'minimal',
      inputStyle: 'outlined',
      tagStyle: 'outline',
      tableStyle: 'clean',
      elevation: 'flat',
      inkTone: 'contrast',
      fontFamily: 'swiss',
    },
  },
  {
    id: 'tokyo-dusk',
    mood: 'modern',
    recommendedTheme: 'dark',
    swatches: ['#0c0e14', '#f472b6', '#fb7185'],
    patch: {
      accent: 'rose',
      bg: 'obsidian',
      canvasAurora: 'flowing',
      canvasTexture: 'grain',
      radius: 'balanced',
      buttonStyle: 'gradient',
      shellStyle: 'studio',
      cardStyle: 'velvet',
      cardStrip: 'glow',
      navStyle: 'capsule',
      inputStyle: 'glass',
      tagStyle: 'glass',
      fontFamily: 'modern',
      elevation: 'floating',
    },
  },
  {
    id: 'nordic-fjord',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#eaf3f8', '#0f766e', '#2dd4bf'],
    patch: {
      accent: 'teal',
      bg: 'fjord',
      canvasAurora: 'still',
      canvasTexture: 'clean',
      radius: 'round',
      buttonStyle: 'glass',
      buttonShape: 'squircle',
      shellStyle: 'floating',
      cardStyle: 'glass',
      cardStrip: 'glow',
      navStyle: 'pill-rail',
      inputStyle: 'glass',
      inkTone: 'cool',
      fontFamily: 'modern',
      elevation: 'floating',
    },
  },
  {
    id: 'royal-cobalt',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#eaf3f8', '#246f8f', '#1c5f7d'],
    patch: {
      accent: 'ocean',
      bg: 'fjord',
      canvasAurora: 'spotlight',
      canvasTexture: 'grid',
      radius: 'crisp',
      buttonStyle: 'metallic',
      shellStyle: 'accent-bar',
      cardStyle: 'elevated',
      cardStrip: 'full',
      navStyle: 'solid',
      inputStyle: 'filled',
      tabStyle: 'segmented',
      inkTone: 'cool',
      fontFamily: 'swiss',
    },
  },
  {
    id: 'jade-atelier',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#e9f5f0', '#0f766e', '#0d9488'],
    patch: {
      accent: 'teal',
      bg: 'mint',
      canvasAurora: 'still',
      canvasTexture: 'grain',
      radius: 'balanced',
      buttonStyle: 'soft',
      shellStyle: 'glass',
      cardStyle: 'paper',
      cardStrip: 'none',
      navStyle: 'bracket',
      inputStyle: 'underlined',
      tagStyle: 'outline',
      fontFamily: 'book',
    },
  },
  {
    id: 'velvet-noir',
    mood: 'cyber',
    recommendedTheme: 'dark',
    swatches: ['#0c0e14', '#e8aa42', '#f5c266'],
    patch: {
      accent: 'amber',
      bg: 'obsidian',
      canvasAurora: 'spotlight',
      canvasTexture: 'diagonal',
      radius: 'crisp',
      buttonStyle: 'metallic',
      shellStyle: 'studio',
      cardStyle: 'velvet',
      cardStrip: 'glow',
      navStyle: 'minimal',
      inputStyle: 'tinted-line',
      tagStyle: 'outline',
      inkTone: 'warm',
      fontFamily: 'modern',
      elevation: 'floating',
    },
  },
  {
    id: 'sunlit-sand',
    mood: 'playful',
    recommendedTheme: 'light',
    swatches: ['#f8f3e8', '#be185d', '#f472b6'],
    patch: {
      accent: 'rose',
      bg: 'sand',
      canvasAurora: 'flowing',
      canvasTexture: 'dots',
      radius: 'round',
      buttonStyle: 'clay',
      buttonShape: 'pill',
      shellStyle: 'floating',
      cardStyle: 'tonal',
      cardStrip: 'none',
      navStyle: 'pill-rail',
      inputStyle: 'pill',
      tagStyle: 'soft',
      inkTone: 'warm',
      fontFamily: 'rounded',
      motion: 'spring',
    },
  },
  {
    id: 'kyoto-matcha',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#eef4ea', '#047857', '#88b36c'],
    patch: {
      accent: 'emerald',
      bg: 'matcha',
      canvasAurora: 'horizon',
      canvasTexture: 'crosshatch',
      radius: 'balanced',
      buttonStyle: 'ghost-tint',
      shellStyle: 'minimal-line',
      cardStyle: 'paper',
      cardStrip: 'none',
      navStyle: 'underline',
      inputStyle: 'underlined',
      tagStyle: 'soft',
      inkTone: 'warm',
      fontFamily: 'humanist',
    },
  },
  {
    id: 'ivory-atelier',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#fbfaf4', '#8c5228', '#d49b6a'],
    patch: {
      accent: 'bronze',
      bg: 'ivory',
      canvasAurora: 'still',
      canvasTexture: 'grain',
      radius: 'crisp',
      buttonStyle: 'velvet',
      shellStyle: 'gradient-rail',
      cardStyle: 'inset',
      cardStrip: 'none',
      navStyle: 'bracket',
      inputStyle: 'filled',
      tagStyle: 'outline',
      inkTone: 'warm',
      fontFamily: 'humanist',
    },
  },
  {
    id: 'azure-blueprint',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#eaf3f8', '#1d4ed8', '#38bdf8'],
    patch: {
      accent: 'cobalt',
      bg: 'fjord',
      canvasAurora: 'halo',
      canvasTexture: 'blueprint',
      radius: 'crisp',
      buttonStyle: 'bevel',
      buttonShape: 'squircle',
      shellStyle: 'dock-island',
      cardStyle: 'gradient-border',
      cardStrip: 'glow',
      navStyle: 'capsule',
      inputStyle: 'outlined',
      tableStyle: 'bordered',
      inkTone: 'cool',
      fontFamily: 'display',
    },
  },
  {
    id: 'twilight-plum',
    mood: 'modern',
    recommendedTheme: 'dark',
    swatches: ['#0d1022', '#c084fc', '#e879f9'],
    patch: {
      accent: 'plum',
      bg: 'twilight',
      canvasAurora: 'mesh',
      canvasTexture: 'clean',
      radius: 'round',
      buttonStyle: 'aurora-edge',
      buttonShape: 'pill',
      shellStyle: 'neon-frame',
      cardStyle: 'floating-depth',
      cardStrip: 'glow',
      navStyle: 'pill-rail',
      inputStyle: 'glass',
      tagStyle: 'glass',
      fontFamily: 'modern',
      elevation: 'floating',
    },
  },
  {
    id: 'crimson-ops',
    mood: 'cyber',
    recommendedTheme: 'dark',
    swatches: ['#0c0e14', '#f87171', '#fb7185'],
    patch: {
      accent: 'crimson',
      bg: 'obsidian',
      canvasAurora: 'horizon',
      canvasTexture: 'waves',
      radius: 'sharp',
      buttonStyle: 'bevel',
      buttonShape: 'sharp',
      shellStyle: 'neon-frame',
      cardStyle: 'inset',
      cardStrip: 'full',
      navStyle: 'bracket',
      inputStyle: 'tinted-line',
      tagStyle: 'outline',
      tagShape: 'square',
      controlStyle: 'cyber',
      fontFamily: 'display',
      density: 'compact',
    },
  },
  {
    id: 'lagoon-ribbon',
    mood: 'modern',
    recommendedTheme: 'light',
    swatches: ['#e9f5f0', '#0369a1', '#22d3ee'],
    patch: {
      accent: 'cyan',
      bg: 'mint',
      canvasAurora: 'mesh',
      canvasTexture: 'clean',
      radius: 'balanced',
      buttonStyle: 'velvet',
      buttonShape: 'squircle',
      shellStyle: 'gradient-rail',
      cardStyle: 'floating-depth',
      cardStrip: 'glow',
      navStyle: 'soft',
      inputStyle: 'filled',
      tagStyle: 'soft',
      inkTone: 'cool',
      fontFamily: 'modern',
      elevation: 'floating',
    },
  },
  {
    id: 'roast-espresso',
    mood: 'editorial',
    recommendedTheme: 'dark',
    swatches: ['#181210', '#d49b6a', '#e5b98e'],
    patch: {
      accent: 'bronze',
      bg: 'espresso',
      canvasAurora: 'horizon',
      canvasTexture: 'crosshatch',
      radius: 'balanced',
      buttonStyle: 'velvet',
      shellStyle: 'dock-island',
      cardStyle: 'velvet',
      cardStrip: 'none',
      navStyle: 'underline',
      inputStyle: 'underlined',
      tagStyle: 'soft',
      inkTone: 'warm',
      fontFamily: 'humanist',
    },
  },
  {
    id: 'aurora-cyberdeck',
    mood: 'cyber',
    recommendedTheme: 'dark',
    swatches: ['#0d1022', '#22d3ee', '#c084fc'],
    patch: {
      accent: 'cyan',
      bg: 'twilight',
      canvasAurora: 'halo',
      canvasTexture: 'blueprint',
      radius: 'crisp',
      buttonStyle: 'aurora-edge',
      buttonShape: 'sharp',
      shellStyle: 'neon-frame',
      cardStyle: 'gradient-border',
      cardStrip: 'glow',
      navStyle: 'minimal',
      inputStyle: 'tinted-line',
      controlStyle: 'cyber',
      tableStyle: 'striped',
      fontFamily: 'terminal',
    },
  },
  {
    id: 'paper-hairline',
    mood: 'editorial',
    recommendedTheme: 'light',
    swatches: ['#fbfaf4', '#334155', '#64748b'],
    patch: {
      accent: 'slate',
      bg: 'ivory',
      canvasAurora: 'off',
      canvasTexture: 'clean',
      radius: 'crisp',
      buttonStyle: 'ghost-tint',
      shellStyle: 'minimal-line',
      cardStyle: 'outlined',
      cardStrip: 'none',
      navStyle: 'minimal',
      inputStyle: 'outlined',
      tagStyle: 'outline',
      tableStyle: 'clean',
      elevation: 'flat',
      inkTone: 'contrast',
      fontFamily: 'swiss',
    },
  },
  {
    id: 'berry-ribbon',
    mood: 'playful',
    recommendedTheme: 'light',
    swatches: ['#faeff3', '#7e22ce', '#f472b6'],
    patch: {
      accent: 'plum',
      bg: 'blossom',
      canvasAurora: 'halo',
      canvasTexture: 'dots',
      radius: 'round',
      buttonStyle: 'gloss',
      buttonShape: 'pill',
      shellStyle: 'gradient-rail',
      cardStyle: 'floating-depth',
      cardStrip: 'glow',
      navStyle: 'pill-rail',
      inputStyle: 'pill',
      tagStyle: 'gradient',
      fontFamily: 'rounded',
      motion: 'spring',
    },
  },
  {
    id: 'emerald-island',
    mood: 'modern',
    recommendedTheme: 'dark',
    swatches: ['#0f1812', '#34d399', '#2dd4bf'],
    patch: {
      accent: 'emerald',
      bg: 'matcha',
      canvasAurora: 'mesh',
      canvasTexture: 'grain',
      radius: 'round',
      buttonStyle: 'bevel',
      buttonShape: 'squircle',
      shellStyle: 'dock-island',
      cardStyle: 'inset',
      cardStrip: 'glow',
      navStyle: 'capsule',
      inputStyle: 'filled',
      tagStyle: 'soft',
      fontFamily: 'modern',
    },
  },
  {
    id: 'cinnabar-editorial',
    mood: 'playful',
    recommendedTheme: 'light',
    swatches: ['#f6f0ea', '#b91c1c', '#dc2626'],
    patch: {
      accent: 'crimson',
      bg: 'espresso',
      canvasAurora: 'spotlight',
      canvasTexture: 'crosshatch',
      radius: 'crisp',
      buttonStyle: 'duo',
      shellStyle: 'accent-bar',
      cardStyle: 'neubrutal',
      cardStrip: 'full',
      navStyle: 'solid',
      inputStyle: 'outlined',
      tagStyle: 'solid',
      fontFamily: 'display',
      elevation: 'crisp',
    },
  },
] as const

export type SubPreset = {
  id: string
  swatches: [string, string, string]
  patch: Partial<Appearance>
}

export const COLOR_PRESETS: readonly SubPreset[] = [
  {
    id: 'col-paper',
    swatches: ['#faf9f5', '#c96442', '#e08952'],
    patch: { accent: 'terracotta', bg: 'paper', canvasAurora: 'off', canvasTexture: 'clean' },
  },
  {
    id: 'col-aurora',
    swatches: ['#edf0f8', '#7c5cff', '#3d7bff'],
    patch: { accent: 'violet', bg: 'moon', canvasAurora: 'flowing', canvasTexture: 'grain' },
  },
  {
    id: 'col-ocean',
    swatches: ['#e9f0fa', '#2b7a9b', '#38a0c8'],
    patch: { accent: 'ocean', bg: 'mist', canvasAurora: 'still', canvasTexture: 'clean' },
  },
  {
    id: 'col-forest',
    swatches: ['#eef2ea', '#268055', '#38a878'],
    patch: { accent: 'forest', bg: 'sage', canvasAurora: 'still', canvasTexture: 'grain' },
  },
  {
    id: 'col-sakura',
    swatches: ['#faeff3', '#ff6b5b', '#ec3b6a'],
    patch: { accent: 'coral', bg: 'blossom', canvasAurora: 'flowing', canvasTexture: 'dots' },
  },
  {
    id: 'col-amber',
    swatches: ['#fbf1ea', '#b87414', '#e09826'],
    patch: { accent: 'amber', bg: 'peach', canvasAurora: 'spotlight', canvasTexture: 'grain' },
  },
  {
    id: 'col-cyber',
    swatches: ['#0e1524', '#06b6d4', '#7c3aed'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#06b6d4',
      customAccentSecondary: '#a78bfa',
      customAccentHarmony: 'manual',
      bg: 'mist',
      canvasAurora: 'prism',
      canvasTexture: 'grid',
    },
  },
  {
    id: 'col-mint',
    swatches: ['#e9f5f0', '#10b981', '#06b6d4'],
    patch: {
      accent: 'custom',
      customAccentPrimary: '#10b981',
      customAccentSecondary: '#06b6d4',
      bg: 'mint',
      canvasAurora: 'flowing',
      canvasTexture: 'clean',
    },
  },
  {
    id: 'col-matcha',
    swatches: ['#eef4ea', '#047857', '#88b36c'],
    patch: { accent: 'emerald', bg: 'matcha', canvasAurora: 'horizon', canvasTexture: 'crosshatch' },
  },
  {
    id: 'col-twilight',
    swatches: ['#0d1022', '#c084fc', '#e879f9'],
    patch: { accent: 'plum', bg: 'twilight', canvasAurora: 'mesh', canvasTexture: 'clean' },
  },
  {
    id: 'col-cobalt',
    swatches: ['#eaf3f8', '#1d4ed8', '#38bdf8'],
    patch: { accent: 'cobalt', bg: 'fjord', canvasAurora: 'halo', canvasTexture: 'blueprint' },
  },
  {
    id: 'col-bronze',
    swatches: ['#fbfaf4', '#8c5228', '#d49b6a'],
    patch: { accent: 'bronze', bg: 'ivory', canvasAurora: 'still', canvasTexture: 'grain' },
  },
] as const

export const BUTTON_PRESETS: readonly SubPreset[] = [
  {
    id: 'btn-clean',
    swatches: ['#c96442', '#b0553a', '#faf9f5'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'solid', buttonShape: 'default', inputStyle: 'outlined' },
  },
  {
    id: 'btn-glass',
    swatches: ['#7c5cff', '#3d7bff', '#e0e7ff'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'glass', buttonShape: 'squircle', inputStyle: 'glass' },
  },
  {
    id: 'btn-silk',
    swatches: ['#2b7a9b', '#38a0c8', '#eef5fb'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'gradient', buttonShape: 'pill', inputStyle: 'pill' },
  },
  {
    id: 'btn-keycap',
    swatches: ['#5b5fc7', '#3f43a8', '#eef2ea'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'press3d', buttonShape: 'squircle', inputStyle: 'filled' },
  },
  {
    id: 'btn-clay',
    swatches: ['#ff6b5b', '#ec3b6a', '#faeff3'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'clay', buttonShape: 'pill', inputStyle: 'pill' },
  },
  {
    id: 'btn-neon',
    swatches: ['#0f111a', '#06b6d4', '#7c3aed'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'neon', buttonShape: 'sharp', inputStyle: 'tinted-line' },
  },
  {
    id: 'btn-pop',
    swatches: ['#ff5d02', '#141413', '#fbf1ea'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'duo', buttonShape: 'sharp', inputStyle: 'outlined' },
  },
  {
    id: 'btn-stamp',
    swatches: ['#d9483b', '#faf9f5', '#2d231b'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'stamp', buttonShape: 'sharp', inputStyle: 'underlined' },
  },
  {
    id: 'btn-bevel',
    swatches: ['#1d4ed8', '#38bdf8', '#eaf3f8'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'bevel', buttonShape: 'squircle', inputStyle: 'outlined' },
  },
  {
    id: 'btn-aurora',
    swatches: ['#0d1022', '#22d3ee', '#c084fc'],
    patch: { buttonColorMode: 'accent', buttonStyle: 'aurora-edge', buttonShape: 'pill', inputStyle: 'glass' },
  },
] as const

export const COMPONENT_PRESETS: readonly SubPreset[] = [
  {
    id: 'cmp-paper',
    swatches: ['#ffffff', '#e8e5db', '#c96442'],
    patch: {
      shellStyle: 'classic',
      cardStyle: 'elevated',
      cardStrip: 'none',
      navStyle: 'soft',
      tagStyle: 'soft',
      tagShape: 'pill',
      controlStyle: 'ios',
      tabStyle: 'pill',
      tableStyle: 'clean',
      radius: 'balanced',
      density: 'comfortable',
      elevation: 'soft',
    },
  },
  {
    id: 'cmp-glass',
    swatches: ['#eef2ff', '#7c5cff', '#ffffff'],
    patch: {
      shellStyle: 'glass',
      cardStyle: 'glass',
      cardStrip: 'glow',
      navStyle: 'capsule',
      tagStyle: 'glass',
      tagShape: 'pill',
      controlStyle: 'ios',
      tabStyle: 'pill',
      tableStyle: 'clean',
      radius: 'round',
      elevation: 'floating',
    },
  },
  {
    id: 'cmp-swiss',
    swatches: ['#ffffff', '#cbd5e1', '#1e293b'],
    patch: {
      shellStyle: 'classic',
      cardStyle: 'outlined',
      cardStrip: 'none',
      navStyle: 'minimal',
      tagStyle: 'outline',
      tagShape: 'square',
      controlStyle: 'minimal',
      tabStyle: 'underline',
      tableStyle: 'bordered',
      radius: 'sharp',
      density: 'compact',
      elevation: 'flat',
    },
  },
  {
    id: 'cmp-prism',
    swatches: ['#f5f3ff', '#8b5cf6', '#06b6d4'],
    patch: {
      shellStyle: 'floating',
      cardStyle: 'prism',
      cardStrip: 'glow',
      navStyle: 'pill-rail',
      tagStyle: 'gradient',
      tagShape: 'pill',
      controlStyle: 'ios',
      tabStyle: 'lifted',
      tableStyle: 'cards',
      radius: 'round',
      elevation: 'floating',
    },
  },
  {
    id: 'cmp-editorial',
    swatches: ['#faf9f5', '#d9d5c8', '#b87414'],
    patch: {
      shellStyle: 'tinted',
      cardStyle: 'paper',
      cardStrip: 'none',
      navStyle: 'bracket',
      tagStyle: 'outline',
      tagShape: 'rounded',
      controlStyle: 'minimal',
      tabStyle: 'underline',
      tableStyle: 'clean',
      radius: 'crisp',
      density: 'spacious',
      elevation: 'soft',
    },
  },
  {
    id: 'cmp-tonal',
    swatches: ['#eef5fb', '#2b7a9b', '#ffffff'],
    patch: {
      shellStyle: 'tinted',
      cardStyle: 'tonal',
      cardStrip: 'full',
      navStyle: 'soft',
      tagStyle: 'soft',
      tagShape: 'rounded',
      controlStyle: 'material',
      tabStyle: 'segmented',
      tableStyle: 'striped',
      radius: 'balanced',
      elevation: 'soft',
    },
  },
  {
    id: 'cmp-cyber',
    swatches: ['#0f172a', '#06b6d4', '#7c3aed'],
    patch: {
      shellStyle: 'studio',
      cardStyle: 'glow',
      cardStrip: 'glow',
      navStyle: 'bracket',
      tagStyle: 'outline',
      tagShape: 'square',
      controlStyle: 'cyber',
      tabStyle: 'underline',
      tableStyle: 'bordered',
      radius: 'sharp',
      density: 'compact',
      elevation: 'crisp',
    },
  },
  {
    id: 'cmp-cards',
    swatches: ['#ffffff', '#268055', '#eef2ea'],
    patch: {
      shellStyle: 'accent-bar',
      cardStyle: 'elevated',
      cardStrip: 'full',
      navStyle: 'solid',
      tagStyle: 'solid',
      tagShape: 'pill',
      controlStyle: 'material',
      tabStyle: 'segmented',
      tableStyle: 'cards',
      radius: 'round',
      density: 'comfortable',
      elevation: 'floating',
    },
  },
  {
    id: 'cmp-dock-island',
    swatches: ['#eaf3f8', '#1d4ed8', '#38bdf8'],
    patch: {
      shellStyle: 'dock-island',
      cardStyle: 'gradient-border',
      cardStrip: 'glow',
      navStyle: 'capsule',
      tagStyle: 'soft',
      tagShape: 'pill',
      controlStyle: 'ios',
      tabStyle: 'pill',
      tableStyle: 'striped',
      radius: 'round',
      density: 'comfortable',
      elevation: 'floating',
    },
  },
  {
    id: 'cmp-neon-frame',
    swatches: ['#0d1022', '#22d3ee', '#c084fc'],
    patch: {
      shellStyle: 'neon-frame',
      cardStyle: 'floating-depth',
      cardStrip: 'glow',
      navStyle: 'minimal',
      tagStyle: 'outline',
      tagShape: 'square',
      controlStyle: 'cyber',
      tabStyle: 'underline',
      tableStyle: 'bordered',
      radius: 'crisp',
      density: 'compact',
      elevation: 'floating',
    },
  },
] as const

export type SavedUiScheme = {
  id: string
  name: string
  description: string
  appearance: Appearance
  createdAt: string
  updatedAt: string
}

const enumSets = {
  accent: new Set<string>([...ACCENTS.map((x) => x.id), 'custom']),
  bg: new Set<string>([...BACKGROUNDS.map((x) => x.id), 'custom']),
  radius: new Set<string>(RADII.map((x) => x.id)),
  harmony: new Set<string>(HARMONY_MODES.map((x) => x.id)),
  angle: new Set<string>(GRADIENT_ANGLES.map((x) => x.id)),
  intensity: new Set<string>(CANVAS_INTENSITIES.map((x) => x.id)),
  aurora: new Set<string>(CANVAS_AURORAS.map((x) => x.id)),
  texture: new Set<string>(CANVAS_TEXTURES.map((x) => x.id)),
  buttonColorMode: new Set<string>(BUTTON_COLOR_MODES.map((x) => x.id)),
  buttonStyle: new Set<string>(BUTTON_STYLES.map((x) => x.id)),
  buttonShape: new Set<string>(BUTTON_SHAPES.map((x) => x.id)),
  shellStyle: new Set<string>(SHELL_STYLES.map((x) => x.id)),
  cardStyle: new Set<string>(CARD_STYLES.map((x) => x.id)),
  cardStrip: new Set<string>(CARD_STRIPS.map((x) => x.id)),
  navStyle: new Set<string>(NAV_STYLES.map((x) => x.id)),
  inputStyle: new Set<string>(INPUT_STYLES.map((x) => x.id)),
  tagStyle: new Set<string>(TAG_STYLES.map((x) => x.id)),
  tagShape: new Set<string>(TAG_SHAPES.map((x) => x.id)),
  controlStyle: new Set<string>(CONTROL_STYLES.map((x) => x.id)),
  tabStyle: new Set<string>(TAB_STYLES.map((x) => x.id)),
  tableStyle: new Set<string>(TABLE_STYLES.map((x) => x.id)),
  density: new Set<string>(DENSITIES.map((x) => x.id)),
  inkTone: new Set<string>(INK_TONES.map((x) => x.id)),
  fontFamily: new Set<string>(SYSTEM_FONTS.map((x) => x.id)),
  elevation: new Set<string>(ELEVATIONS.map((x) => x.id)),
  motion: new Set<string>(MOTIONS.map((x) => x.id)),
}

function pickEnum<T extends string>(val: unknown, allowed: Set<string>, fallback: T): T {
  return typeof val === 'string' && allowed.has(val) ? (val as T) : fallback
}

export function normalizeAppearance(raw: unknown): Appearance {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const customAccentPrimary = normalizeHex(input.customAccentPrimary) ?? DEFAULT_APPEARANCE.customAccentPrimary
  const customAccentHarmony = pickEnum<HarmonyMode>(
    input.customAccentHarmony,
    enumSets.harmony,
    DEFAULT_APPEARANCE.customAccentHarmony,
  )
  const customAccentSecondary =
    normalizeHex(input.customAccentSecondary) ??
    deriveHarmonySecondary(customAccentPrimary, customAccentHarmony)

  const customBgColor = normalizeHex(input.customBgColor) ?? DEFAULT_APPEARANCE.customBgColor
  const customBgHarmony = pickEnum<HarmonyMode>(
    input.customBgHarmony,
    enumSets.harmony,
    DEFAULT_APPEARANCE.customBgHarmony,
  )
  const customBgSecondary =
    normalizeHex(input.customBgSecondary) ?? deriveHarmonySecondary(customBgColor, customBgHarmony)

  const customButtonPrimary = normalizeHex(input.customButtonPrimary) ?? DEFAULT_APPEARANCE.customButtonPrimary
  const customButtonHarmony = pickEnum<HarmonyMode>(
    input.customButtonHarmony,
    enumSets.harmony,
    DEFAULT_APPEARANCE.customButtonHarmony,
  )
  const customButtonSecondary =
    normalizeHex(input.customButtonSecondary) ??
    deriveHarmonySecondary(customButtonPrimary, customButtonHarmony)

  return {
    accent: pickEnum<AccentId>(input.accent, enumSets.accent, DEFAULT_APPEARANCE.accent),
    customAccentPrimary,
    customAccentSecondary,
    customAccentHarmony,
    customAccentAngle: pickEnum<GradientAngle>(
      input.customAccentAngle,
      enumSets.angle,
      DEFAULT_APPEARANCE.customAccentAngle,
    ),
    bg: pickEnum<BackgroundId>(input.bg, enumSets.bg, DEFAULT_APPEARANCE.bg),
    customBgColor,
    customBgSecondary,
    customBgHarmony,
    customBgIntensity: pickEnum<CanvasIntensity>(
      input.customBgIntensity,
      enumSets.intensity,
      DEFAULT_APPEARANCE.customBgIntensity,
    ),
    canvasAurora: pickEnum<CanvasAuroraId>(input.canvasAurora, enumSets.aurora, DEFAULT_APPEARANCE.canvasAurora),
    canvasTexture: pickEnum<CanvasTextureId>(
      input.canvasTexture,
      enumSets.texture,
      DEFAULT_APPEARANCE.canvasTexture,
    ),
    radius: pickEnum<RadiusId>(input.radius, enumSets.radius, DEFAULT_APPEARANCE.radius),
    buttonColorMode: pickEnum<ButtonColorMode>(
      input.buttonColorMode,
      enumSets.buttonColorMode,
      DEFAULT_APPEARANCE.buttonColorMode,
    ),
    customButtonPrimary,
    customButtonSecondary,
    customButtonHarmony,
    customButtonAngle: pickEnum<GradientAngle>(
      input.customButtonAngle,
      enumSets.angle,
      DEFAULT_APPEARANCE.customButtonAngle,
    ),
    buttonStyle: pickEnum<ButtonStyleId>(input.buttonStyle, enumSets.buttonStyle, DEFAULT_APPEARANCE.buttonStyle),
    buttonShape: pickEnum<ButtonShapeId>(input.buttonShape, enumSets.buttonShape, DEFAULT_APPEARANCE.buttonShape),
    shellStyle: pickEnum<ShellStyleId>(input.shellStyle, enumSets.shellStyle, DEFAULT_APPEARANCE.shellStyle),
    cardStyle: pickEnum<CardStyleId>(input.cardStyle, enumSets.cardStyle, DEFAULT_APPEARANCE.cardStyle),
    cardStrip: pickEnum<CardStripId>(input.cardStrip, enumSets.cardStrip, DEFAULT_APPEARANCE.cardStrip),
    navStyle: pickEnum<NavStyleId>(input.navStyle, enumSets.navStyle, DEFAULT_APPEARANCE.navStyle),
    inputStyle: pickEnum<InputStyleId>(input.inputStyle, enumSets.inputStyle, DEFAULT_APPEARANCE.inputStyle),
    tagStyle: pickEnum<TagStyleId>(input.tagStyle, enumSets.tagStyle, DEFAULT_APPEARANCE.tagStyle),
    tagShape: pickEnum<TagShapeId>(input.tagShape, enumSets.tagShape, DEFAULT_APPEARANCE.tagShape),
    controlStyle: pickEnum<ControlStyleId>(
      input.controlStyle,
      enumSets.controlStyle,
      DEFAULT_APPEARANCE.controlStyle,
    ),
    tabStyle: pickEnum<TabStyleId>(input.tabStyle, enumSets.tabStyle, DEFAULT_APPEARANCE.tabStyle),
    tableStyle: pickEnum<TableStyleId>(input.tableStyle, enumSets.tableStyle, DEFAULT_APPEARANCE.tableStyle),
    density: pickEnum<DensityId>(input.density, enumSets.density, DEFAULT_APPEARANCE.density),
    inkTone: pickEnum<InkToneId>(input.inkTone, enumSets.inkTone, DEFAULT_APPEARANCE.inkTone),
    fontFamily: pickEnum<FontFamilyId>(input.fontFamily, enumSets.fontFamily, DEFAULT_APPEARANCE.fontFamily),
    elevation: pickEnum<ElevationId>(input.elevation, enumSets.elevation, DEFAULT_APPEARANCE.elevation),
    motion: pickEnum<MotionId>(input.motion, enumSets.motion, DEFAULT_APPEARANCE.motion),
  }
}

export function resolveAccentPreview(appearance: Appearance, dark = false): { from: string; to: string; angle: string } {
  if (appearance.accent === 'custom') {
    return {
      from: appearance.customAccentPrimary,
      to: appearance.customAccentSecondary,
      angle: appearance.customAccentAngle,
    }
  }
  const preset = ACCENTS.find((item) => item.id === appearance.accent) ?? ACCENTS[0]
  return {
    from: dark ? preset.darkFrom : preset.from,
    to: dark ? preset.darkTo : preset.to,
    angle: '135deg',
  }
}

export function resolveButtonPreview(appearance: Appearance, dark = false): { from: string; to: string; angle: string } {
  if (appearance.buttonColorMode === 'custom') {
    return {
      from: appearance.customButtonPrimary,
      to: appearance.customButtonSecondary,
      angle: appearance.customButtonAngle,
    }
  }
  return resolveAccentPreview(appearance, dark)
}

export function resolveCanvasPreview(appearance: Appearance, dark = false): [string, string] {
  if (appearance.bg === 'custom') {
    return deriveCanvasPair(
      appearance.customBgColor,
      appearance.customBgSecondary,
      appearance.customBgIntensity,
      dark,
    )
  }
  const preset = BACKGROUNDS.find((item) => item.id === appearance.bg) ?? BACKGROUNDS[0]
  return dark ? [preset.dark[0], preset.dark[1]] : [preset.light[0], preset.light[1]]
}

const CUSTOM_ACCENT_CSS_KEYS = [
  '--accent',
  '--accent-2',
  '--accent-angle',
  '--accent-grad',
  '--accent-hover',
  '--accent-soft',
  '--accent-ink',
  '--accent-ink-dark',
  '--accent-glow',
  '--on-accent',
  '--on-accent-pill',
  '--accent-depth-mix',
  '--brand',
  '--primary',
  '--c1',
  '--rail-active',
  '--rail-active-ring',
] as const

const CUSTOM_BUTTON_CSS_KEYS = [
  '--btn-accent',
  '--btn-accent-2',
  '--btn-accent-angle',
  '--btn-accent-grad',
  '--btn-accent-hover',
  '--btn-accent-soft',
  '--btn-accent-ink',
  '--btn-accent-glow',
  '--btn-on-accent',
  '--btn-depth-mix',
] as const

const CUSTOM_CANVAS_CSS_KEYS = [
  '--canvas',
  '--canvas-2',
  '--bg',
  '--background',
  '--side',
  '--card',
  '--raised',
  '--surface-2',
  '--elev',
  '--line',
  '--line-2',
  '--border',
  '--border-strong',
  '--sep',
  '--sep-2',
] as const

const ALL_MANAGED_CSS_KEYS = [
  ...CUSTOM_ACCENT_CSS_KEYS,
  ...CUSTOM_BUTTON_CSS_KEYS,
  ...CUSTOM_CANVAS_CSS_KEYS,
  '--sans',
  '--serif',
  '--mono',
] as const

export function computeCustomCssVars(appearance: Appearance, dark: boolean): Record<string, string> {
  const vars: Record<string, string> = {}

  const font = SYSTEM_FONTS.find((f) => f.id === appearance.fontFamily) ?? SYSTEM_FONTS[0]
  if (appearance.fontFamily !== DEFAULT_APPEARANCE.fontFamily) {
    vars['--sans'] = font.sans
    vars['--serif'] = font.serif
    vars['--mono'] = font.mono
  }

  if (appearance.accent === 'custom') {
    const tokens = deriveAccentTokens(appearance.customAccentPrimary, appearance.customAccentSecondary, dark)
    const darkInkTokens = dark
      ? tokens
      : deriveAccentTokens(appearance.customAccentPrimary, appearance.customAccentSecondary, true)
    vars['--accent'] = tokens.accent
    vars['--accent-2'] = tokens.accent2
    vars['--accent-angle'] = appearance.customAccentAngle
    vars['--accent-grad'] = `linear-gradient(${appearance.customAccentAngle}, ${tokens.accent}, ${tokens.accent2})`
    vars['--accent-hover'] = tokens.accentHover
    vars['--accent-soft'] = tokens.accentSoft
    vars['--accent-ink'] = tokens.accentInk
    vars['--accent-ink-dark'] = darkInkTokens.accentInk
    vars['--accent-glow'] = tokens.accentGlow
    vars['--on-accent'] = tokens.onAccent
    vars['--on-accent-pill'] = tokens.onAccent === '#ffffff' ? 'rgb(0 0 0 / 24%)' : 'rgb(255 255 255 / 32%)'
    vars['--accent-depth-mix'] = tokens.onAccent === '#ffffff' ? '#000000' : '#ffffff'
    vars['--brand'] = tokens.accent
    vars['--primary'] = tokens.accent
    vars['--c1'] = tokens.accent
    vars['--rail-active'] = tokens.railActive
    vars['--rail-active-ring'] = tokens.railActiveRing
  } else if (appearance.accent !== DEFAULT_APPEARANCE.accent) {
    const preset = ACCENTS.find((item) => item.id === appearance.accent) ?? ACCENTS[0]
    const tokens = deriveAccentTokens(dark ? preset.darkFrom : preset.from, dark ? preset.darkTo : preset.to, dark)
    const darkInkTokens = dark ? tokens : deriveAccentTokens(preset.darkFrom, preset.darkTo, true)
    vars['--accent'] = tokens.accent
    vars['--accent-2'] = tokens.accent2
    vars['--accent-angle'] = '135deg'
    vars['--accent-grad'] = `linear-gradient(135deg, ${tokens.accent}, ${tokens.accent2})`
    vars['--accent-hover'] = tokens.accentHover
    vars['--accent-soft'] = tokens.accentSoft
    vars['--accent-ink'] = tokens.accentInk
    vars['--accent-ink-dark'] = darkInkTokens.accentInk
    vars['--accent-glow'] = tokens.accentGlow
    vars['--on-accent'] = tokens.onAccent
    vars['--on-accent-pill'] = tokens.onAccent === '#ffffff' ? 'rgb(0 0 0 / 24%)' : 'rgb(255 255 255 / 32%)'
    vars['--accent-depth-mix'] = tokens.onAccent === '#ffffff' ? '#000000' : '#ffffff'
    vars['--brand'] = tokens.accent
    vars['--primary'] = tokens.accent
    vars['--c1'] = tokens.accent
    vars['--rail-active'] = tokens.railActive
    vars['--rail-active-ring'] = tokens.railActiveRing
  }

  if (appearance.buttonColorMode === 'custom') {
    const tokens = deriveAccentTokens(appearance.customButtonPrimary, appearance.customButtonSecondary, dark)
    vars['--btn-accent'] = tokens.accent
    vars['--btn-accent-2'] = tokens.accent2
    vars['--btn-accent-angle'] = appearance.customButtonAngle
    vars['--btn-accent-grad'] = `linear-gradient(${appearance.customButtonAngle}, ${tokens.accent}, ${tokens.accent2})`
    vars['--btn-accent-hover'] = tokens.accentHover
    vars['--btn-accent-soft'] = tokens.accentSoft
    vars['--btn-accent-ink'] = tokens.accentInk
    vars['--btn-accent-glow'] = tokens.accentGlow
    vars['--btn-on-accent'] = tokens.onAccent
    vars['--btn-depth-mix'] = tokens.onAccent === '#ffffff' ? '#000000' : '#ffffff'
  }

  let canvasPair: [string, string] | null = null
  if (appearance.bg === 'custom') {
    canvasPair = deriveCanvasPair(
      appearance.customBgColor,
      appearance.customBgSecondary,
      appearance.customBgIntensity,
      dark,
    )
  } else if (appearance.bg !== DEFAULT_APPEARANCE.bg) {
    const preset = BACKGROUNDS.find((item) => item.id === appearance.bg) ?? BACKGROUNDS[0]
    canvasPair = dark ? [preset.dark[0], preset.dark[1]] : [preset.light[0], preset.light[1]]
  }
  if (canvasPair) {
    const [c1, c2] = canvasPair
    const surfaces = deriveSurfaceTokens(c1, c2, dark)
    vars['--canvas'] = c1
    vars['--canvas-2'] = c2
    vars['--bg'] = c1
    vars['--background'] = c1
    vars['--side'] = surfaces.side
    vars['--card'] = surfaces.card
    vars['--raised'] = surfaces.raised
    vars['--surface-2'] = surfaces.surface2
    vars['--elev'] = surfaces.card
    vars['--line'] = surfaces.line
    vars['--line-2'] = surfaces.line2
    vars['--border'] = surfaces.line
    vars['--border-strong'] = surfaces.line2
    vars['--sep'] = surfaces.line
    vars['--sep-2'] = surfaces.line2
  }

  return vars
}

function syncDynamicFavicon(accentHex: string, onAccentHex: string) {
  if (typeof document === 'undefined') return
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) return
  const fill = encodeURIComponent(accentHex)
  const bar = encodeURIComponent(onAccentHex)
  const nextHref = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='${fill}'/%3E%3Crect x='7' y='9.5' width='3' height='13' rx='1.5' fill='${bar}' opacity='.42'/%3E%3Crect x='12' y='9.5' width='3' height='13' rx='1.5' fill='${bar}' opacity='.6'/%3E%3Crect x='17' y='9.5' width='3' height='13' rx='1.5' fill='${bar}' opacity='.8'/%3E%3Crect x='22' y='9.5' width='3' height='13' rx='1.5' fill='${bar}'/%3E%3C/svg%3E`
  if (link.getAttribute('href') !== nextHref) {
    link.setAttribute('href', nextHref)
  }
}

function syncNativeDesktopShell(theme: 'light' | 'dark', bg: string, accent: string, onAccent: string) {
  if (typeof window === 'undefined') return
  const host = window as unknown as {
    lgmonLauncher?: boolean
    chrome?: { webview?: { postMessage: (msg: string) => void } }
  }
  if (!host.lgmonLauncher || !host.chrome?.webview) return
  try {
    host.chrome.webview.postMessage(JSON.stringify({ type: 'theme', theme, bg, accent, onAccent }))
  } catch {
    /* Ignore transient detach during window close. */
  }
}

function setDataAttr(dataset: DOMStringMap, key: string, value: string | undefined) {
  if (value === undefined) {
    if (key in dataset) delete dataset[key]
  } else if (dataset[key] !== value) {
    dataset[key] = value
  }
}

export function applyAppearance(appearance: Appearance, darkOverride?: boolean) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const dark = darkOverride ?? root.getAttribute('data-theme') === 'dark'

  setDataAttr(root.dataset, 'accent', appearance.accent === 'terracotta' ? undefined : appearance.accent)
  setDataAttr(root.dataset, 'density', appearance.density === 'comfortable' ? undefined : appearance.density)
  setDataAttr(root.dataset, 'bg', appearance.bg)
  setDataAttr(root.dataset, 'radius', appearance.radius)
  setDataAttr(root.dataset, 'canvasAurora', appearance.canvasAurora)
  setDataAttr(root.dataset, 'canvasTexture', appearance.canvasTexture)
  setDataAttr(root.dataset, 'btnColor', appearance.buttonColorMode)
  setDataAttr(root.dataset, 'btnStyle', appearance.buttonStyle)
  setDataAttr(root.dataset, 'btnShape', appearance.buttonShape)
  setDataAttr(root.dataset, 'shellStyle', appearance.shellStyle)
  setDataAttr(root.dataset, 'cardStyle', appearance.cardStyle)
  setDataAttr(root.dataset, 'cardStrip', appearance.cardStrip)
  setDataAttr(root.dataset, 'navStyle', appearance.navStyle)
  setDataAttr(root.dataset, 'inputStyle', appearance.inputStyle)
  setDataAttr(root.dataset, 'tagStyle', appearance.tagStyle)
  setDataAttr(root.dataset, 'tagShape', appearance.tagShape)
  setDataAttr(root.dataset, 'controlStyle', appearance.controlStyle)
  setDataAttr(root.dataset, 'tabStyle', appearance.tabStyle)
  setDataAttr(root.dataset, 'tableStyle', appearance.tableStyle)
  setDataAttr(root.dataset, 'inkTone', appearance.inkTone)
  setDataAttr(root.dataset, 'font', appearance.fontFamily)
  setDataAttr(root.dataset, 'elevation', appearance.elevation)
  setDataAttr(root.dataset, 'motion', appearance.motion)

  // Diff inline CSS custom properties before mutating :root to avoid redundant style recalculations.
  const vars = computeCustomCssVars(appearance, dark)
  const style = root.style
  for (const key of ALL_MANAGED_CSS_KEYS) {
    const next = vars[key]
    if (next !== undefined) {
      if (style.getPropertyValue(key) !== next) style.setProperty(key, next)
    } else if (style.getPropertyValue(key) !== '') {
      style.removeProperty(key)
    }
  }
  const bgColor = vars['--bg'] || (dark ? '#262624' : '#faf9f5')
  const accentColor = vars['--accent'] || (dark ? '#d97757' : '#b85332')
  const onAccentColor = vars['--on-accent'] || (dark ? '#14161f' : '#ffffff')
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta && meta.getAttribute('content') !== bgColor) {
    meta.setAttribute('content', bgColor)
  }
  syncDynamicFavicon(accentColor, onAccentColor)
  const mode = dark ? 'dark' : 'light'
  syncAndroidTheme(mode, bgColor, accentColor, onAccentColor)
  syncNativeDesktopShell(mode, bgColor, accentColor, onAccentColor)
}

// In-memory mirrors activate only when localStorage throws (restricted context or QuotaExceededError)
// so edits never self-revert to defaults while normal tabs/tests continue reading localStorage directly.
let memoryAppearance: Appearance | null = null
let appearanceStorageFailed = false
let memorySchemes: SavedUiScheme[] | null = null
let schemesStorageFailed = false
let memoryDirtyAt = 0
let dirtyStorageFailed = false

export function clearAppearanceStorageFallback() {
  appearanceStorageFailed = false
  schemesStorageFailed = false
  dirtyStorageFailed = false
}

export function readAppearance(): Appearance {
  if (typeof window === 'undefined') return DEFAULT_APPEARANCE
  if (appearanceStorageFailed && memoryAppearance) return memoryAppearance
  try {
    const raw = localStorage.getItem(APPEARANCE_KEY)
    if (raw) {
      return normalizeAppearance(JSON.parse(raw))
    }
    // Smooth one-time migration from legacy lgmon-accent / lgmon-density keys.
    const legacyAccent = localStorage.getItem(LEGACY_ACCENT_KEY)
    const legacyDensity = localStorage.getItem(LEGACY_DENSITY_KEY)
    if (legacyAccent || legacyDensity) {
      return normalizeAppearance({
        accent: legacyAccent ?? DEFAULT_APPEARANCE.accent,
        density: legacyDensity ?? DEFAULT_APPEARANCE.density,
      })
    }
  } catch {
    if (memoryAppearance) return memoryAppearance
  }
  return DEFAULT_APPEARANCE
}

type AppearanceSyncHook = (payload: { appearance: Appearance; schemes: SavedUiScheme[] }) => void
let appearanceSyncHook: AppearanceSyncHook | null = null

export function registerAppearanceSyncHook(hook: AppearanceSyncHook | null) {
  appearanceSyncHook = hook
}

export function unregisterAppearanceSyncHook(hook: AppearanceSyncHook) {
  if (appearanceSyncHook === hook) {
    appearanceSyncHook = null
  }
}

export function readAppearanceDirtyAt(): number {
  if (typeof window === 'undefined') return 0
  if (dirtyStorageFailed) return memoryDirtyAt
  try {
    const raw = localStorage.getItem(APPEARANCE_DIRTY_KEY)
    if (!raw) return 0
    if (raw === '1') return 1
    const parsed = Number.parseInt(raw, 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return memoryDirtyAt
  }
}

export function isAppearanceDirty(): boolean {
  return readAppearanceDirtyAt() > 0
}

export function setAppearanceDirty(dirty: boolean) {
  if (typeof window === 'undefined') return
  const now = dirty ? Date.now() : 0
  memoryDirtyAt = now
  try {
    if (dirty) localStorage.setItem(APPEARANCE_DIRTY_KEY, String(now))
    else localStorage.removeItem(APPEARANCE_DIRTY_KEY)
    dirtyStorageFailed = false
  } catch {
    dirtyStorageFailed = true
  }
}

function notifyAppearanceChanged(syncRemote: boolean) {
  if (syncRemote && appearanceSyncHook) {
    setAppearanceDirty(true)
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(APPEARANCE_EVENT))
  }
  if (syncRemote && appearanceSyncHook) {
    appearanceSyncHook({ appearance: readAppearance(), schemes: readSavedSchemes() })
  }
}

export function saveAppearance(appearance: Appearance, options?: { syncRemote?: boolean }) {
  const normalized = normalizeAppearance(appearance)
  memoryAppearance = normalized
  applyAppearance(normalized)
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(normalized))
    appearanceStorageFailed = false
  } catch {
    appearanceStorageFailed = true
  }
  try {
    const precomputed = {
      light: computeCustomCssVars(normalized, false),
      dark: computeCustomCssVars(normalized, true),
    }
    localStorage.setItem(APPEARANCE_VARS_KEY, JSON.stringify(precomputed))
    // Keep legacy keys mirrored for backward compatibility.
    if (normalized.density === 'comfortable') localStorage.removeItem(LEGACY_DENSITY_KEY)
    else localStorage.setItem(LEGACY_DENSITY_KEY, normalized.density)
    if (
      normalized.accent === 'ocean' ||
      normalized.accent === 'forest' ||
      normalized.accent === 'indigo' ||
      normalized.accent === 'amber'
    ) {
      localStorage.setItem(LEGACY_ACCENT_KEY, normalized.accent)
    } else {
      localStorage.removeItem(LEGACY_ACCENT_KEY)
    }
  } catch {
    // Ignore secondary mirror storage restrictions.
  }
  notifyAppearanceChanged(options?.syncRemote ?? true)
}

export function reapplyStoredAppearance(darkOverride?: boolean) {
  const current = readAppearance()
  applyAppearance(current, darkOverride)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(APPEARANCE_EVENT))
  }
}

export function dispatchAppearancePreview(appearance: Appearance | null) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<Appearance | null>(APPEARANCE_PREVIEW_EVENT, { detail: appearance }))
}

export function openStyleStudio(tab?: StudioTab) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<{ tab?: StudioTab }>(OPEN_STUDIO_EVENT, { detail: { tab } }))
}

export function readRecentColors(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_COLORS_KEY) || '[]')
    if (!Array.isArray(raw)) return []
    return raw.map(normalizeHex).filter((v): v is string => !!v).slice(0, 12)
  } catch {
    return []
  }
}

export function pushRecentColor(hex: string): string[] {
  const valid = normalizeHex(hex)
  if (!valid) return readRecentColors()
  const next = [valid, ...readRecentColors().filter((item) => item !== valid)].slice(0, 12)
  try {
    localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage restrictions.
  }
  return next
}

function sanitizeSavedSchemes(raw: unknown): SavedUiScheme[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: SavedUiScheme[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    let id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().slice(0, 64)
        : `scheme-${Math.random().toString(36).slice(2, 8)}`
    if (seen.has(id)) {
      let suffix = 2
      while (seen.has(`${id.slice(0, 56)}-${suffix}`)) suffix++
      id = `${id.slice(0, 56)}-${suffix}`
    }
    seen.add(id)
    const nowIso = new Date().toISOString()
    out.push({
      id,
      name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim().slice(0, 28) : 'UIDIY',
      description: typeof rec.description === 'string' ? rec.description.trim().slice(0, 120) : '',
      appearance: normalizeAppearance(rec.appearance),
      createdAt: typeof rec.createdAt === 'string' && rec.createdAt.trim() ? rec.createdAt.trim().slice(0, 40) : nowIso,
      updatedAt: typeof rec.updatedAt === 'string' && rec.updatedAt.trim() ? rec.updatedAt.trim().slice(0, 40) : nowIso,
    })
    if (out.length >= MAX_SAVED_SCHEMES) break
  }
  return out
}

export function readSavedSchemes(): SavedUiScheme[] {
  if (typeof window === 'undefined') return []
  if (schemesStorageFailed && memorySchemes) return memorySchemes
  try {
    return sanitizeSavedSchemes(JSON.parse(localStorage.getItem(SAVED_SCHEMES_KEY) || '[]'))
  } catch {
    return memorySchemes ?? []
  }
}

export function writeSavedSchemes(schemes: SavedUiScheme[], options?: { syncRemote?: boolean }) {
  const clamped = sanitizeSavedSchemes(schemes)
  memorySchemes = clamped
  try {
    localStorage.setItem(SAVED_SCHEMES_KEY, JSON.stringify(clamped))
    schemesStorageFailed = false
  } catch {
    schemesStorageFailed = true
  }
  notifyAppearanceChanged(options?.syncRemote ?? true)
}

export function applyRemoteAppearancePayload(payload: { appearance?: unknown; schemes?: unknown }) {
  if (payload.appearance && typeof payload.appearance === 'object') {
    saveAppearance(normalizeAppearance(payload.appearance), { syncRemote: false })
  }
  if (Array.isArray(payload.schemes)) {
    writeSavedSchemes(sanitizeSavedSchemes(payload.schemes), { syncRemote: false })
  }
}

export function exportAppearanceRecipe(appearance: Appearance): string {
  return JSON.stringify(
    {
      schema: 'lgmon.uidiy.recipe.v1',
      appearance: normalizeAppearance(appearance),
    },
    null,
    2,
  )
}

export function importAppearanceRecipe(rawText: string): Appearance | null {
  try {
    const parsed = JSON.parse(rawText) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const rec = parsed as Record<string, unknown>
    const payload =
      rec.appearance && typeof rec.appearance === 'object' ? (rec.appearance as Record<string, unknown>) : rec
    const recognized = Object.keys(DEFAULT_APPEARANCE).some((k) => k in payload)
    if (!recognized) return null
    return normalizeAppearance(payload)
  } catch {
    return null
  }
}

const SECTION_KEYS: Record<'colors' | 'buttons' | 'components', readonly (keyof Appearance)[]> = {
  colors: [
    'accent',
    'customAccentPrimary',
    'customAccentSecondary',
    'customAccentHarmony',
    'customAccentAngle',
    'bg',
    'customBgColor',
    'customBgSecondary',
    'customBgHarmony',
    'customBgIntensity',
    'canvasAurora',
    'canvasTexture',
  ],
  buttons: [
    'buttonColorMode',
    'customButtonPrimary',
    'customButtonSecondary',
    'customButtonHarmony',
    'customButtonAngle',
    'buttonStyle',
    'buttonShape',
    'inputStyle',
  ],
  components: [
    'shellStyle',
    'cardStyle',
    'cardStrip',
    'navStyle',
    'tagStyle',
    'tagShape',
    'controlStyle',
    'tabStyle',
    'tableStyle',
    'radius',
    'density',
    'inkTone',
    'elevation',
    'motion',
  ],
}

export type ResettableStudioSection = keyof typeof SECTION_KEYS

export function countSectionCustomizations(appearance: Appearance, section: ResettableStudioSection): number {
  const keys = SECTION_KEYS[section]
  let count = 0
  for (const key of keys) {
    if (key.startsWith('customAccent') && appearance.accent !== 'custom') continue
    if (key.startsWith('customBg') && appearance.bg !== 'custom') continue
    if (key.startsWith('customButton') && appearance.buttonColorMode !== 'custom') continue
    if (appearance[key] !== DEFAULT_APPEARANCE[key]) count += 1
  }
  return count
}

export function countCustomizations(appearance: Appearance): number {
  let count =
    countSectionCustomizations(appearance, 'colors') +
    countSectionCustomizations(appearance, 'buttons') +
    countSectionCustomizations(appearance, 'components')
  if (appearance.fontFamily !== DEFAULT_APPEARANCE.fontFamily) count += 1
  return count
}

export function resetAppearanceSection(appearance: Appearance, section: ResettableStudioSection): Appearance {
  const next = { ...appearance }
  for (const key of SECTION_KEYS[section]) {
    ;(next as Record<string, unknown>)[key] = DEFAULT_APPEARANCE[key]
  }
  return normalizeAppearance(next)
}

export function isSubPresetMatched(appearance: Appearance, patch: Partial<Appearance>): boolean {
  return (Object.keys(patch) as (keyof Appearance)[]).every((key) => appearance[key] === patch[key])
}

const APPEARANCE_KEYS = Object.keys(DEFAULT_APPEARANCE) as (keyof Appearance)[]
const NORMALIZED_STYLE_PRESETS = STYLE_PRESETS.map((preset) => ({
  id: preset.id,
  full: normalizeAppearance({ ...DEFAULT_APPEARANCE, ...preset.patch }),
}))

export function findMatchingPresetId(appearance: Appearance): string | null {
  for (const entry of NORMALIZED_STYLE_PRESETS) {
    const full = entry.full
    const allMatch = APPEARANCE_KEYS.every((k) => {
      if (k.startsWith('customAccent') && full.accent !== 'custom') return true
      if (k.startsWith('customBg') && full.bg !== 'custom') return true
      if (k.startsWith('customButton') && full.buttonColorMode !== 'custom') return true
      return appearance[k] === full[k]
    })
    if (allMatch) return entry.id
  }
  return null
}

export function createRandomInspiration(current: Appearance): Appearance {
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)]!
  const hue = Math.floor(Math.random() * 360)
  const primary = hslToHex({ h: hue, s: 68 + Math.floor(Math.random() * 20), l: 46 + Math.floor(Math.random() * 12) })
  const harmony = pick<HarmonyMode>(['analogous', 'complementary', 'monochrome'])
  const secondary = deriveHarmonySecondary(primary, harmony)
  return normalizeAppearance({
    ...current,
    accent: 'custom',
    customAccentPrimary: primary,
    customAccentSecondary: secondary,
    customAccentHarmony: harmony,
    customAccentAngle: pick(GRADIENT_ANGLES).id,
    bg: pick(BACKGROUNDS).id,
    canvasAurora: pick(CANVAS_AURORAS).id,
    canvasTexture: pick(CANVAS_TEXTURES).id,
    buttonStyle: pick(BUTTON_STYLES).id,
    buttonShape: pick(BUTTON_SHAPES).id,
    shellStyle: pick(SHELL_STYLES).id,
    cardStyle: pick(CARD_STYLES).id,
    cardStrip: pick(CARD_STRIPS).id,
    navStyle: pick(NAV_STYLES).id,
    inputStyle: pick(INPUT_STYLES).id,
    tagStyle: pick(TAG_STYLES).id,
    tagShape: pick(TAG_SHAPES).id,
    radius: pick(RADII).id,
    elevation: pick(ELEVATIONS).id,
  })
}
