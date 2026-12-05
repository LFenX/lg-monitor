/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

export type Density = 'compact' | 'comfortable' | 'spacious'
export type Accent = 'terracotta' | 'ocean' | 'forest' | 'indigo' | 'amber'

export const DENSITY_OPTIONS: { id: Density; zh: string; en: string }[] = [
  { id: 'compact', zh: '紧凑', en: 'Compact' },
  { id: 'comfortable', zh: '舒适', en: 'Comfortable' },
  { id: 'spacious', zh: '宽松', en: 'Spacious' },
]

export const ACCENT_PRESETS: { id: Accent; zh: string; en: string; swatch: string }[] = [
  { id: 'terracotta', zh: '陶土红', en: 'Terracotta', swatch: '#c96442' },
  { id: 'ocean', zh: '海湾蓝', en: 'Ocean', swatch: '#2b7a9b' },
  { id: 'forest', zh: '松林绿', en: 'Forest', swatch: '#268055' },
  { id: 'indigo', zh: '靛青紫', en: 'Indigo', swatch: '#5b5fc7' },
  { id: 'amber', zh: '琥珀金', en: 'Amber', swatch: '#b87414' },
]

const DENSITY_KEY = 'lgmon-density'
const ACCENT_KEY = 'lgmon-accent'

export function readDensity(): Density {
  try {
    const v = localStorage.getItem(DENSITY_KEY)
    return v === 'compact' || v === 'spacious' ? v : 'comfortable'
  } catch {
    return 'comfortable'
  }
}

export function applyDensity(next: Density) {
  if (next === 'comfortable') delete document.documentElement.dataset.density
  else document.documentElement.dataset.density = next
  try {
    if (next === 'comfortable') localStorage.removeItem(DENSITY_KEY)
    else localStorage.setItem(DENSITY_KEY, next)
  } catch {
    /* Ignore storage restrictions. */
  }
}

export function readAccent(): Accent {
  try {
    const v = localStorage.getItem(ACCENT_KEY)
    return v === 'ocean' || v === 'forest' || v === 'indigo' || v === 'amber' ? v : 'terracotta'
  } catch {
    return 'terracotta'
  }
}

export function applyAccent(next: Accent) {
  if (next === 'terracotta') delete document.documentElement.dataset.accent
  else document.documentElement.dataset.accent = next
  try {
    if (next === 'terracotta') localStorage.removeItem(ACCENT_KEY)
    else localStorage.setItem(ACCENT_KEY, next)
  } catch {
    /* Ignore storage restrictions. */
  }
}

export function initAppearance() {
  const density = readDensity()
  if (density !== 'comfortable') document.documentElement.dataset.density = density
  const accent = readAccent()
  if (accent !== 'terracotta') document.documentElement.dataset.accent = accent
}
