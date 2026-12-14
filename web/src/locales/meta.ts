/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

export type Lang = 'zh' | 'en'

export const defaultLang: Lang = 'zh'

export const langOptions: ReadonlyArray<{ id: Lang; label: string }> = [
  { id: 'zh', label: '中文' },
  { id: 'en', label: 'English' },
]

export function isLang(value: unknown): value is Lang {
  return value === 'zh' || value === 'en'
}

export function formatMessage(template: string, params?: Record<string, string | number>): string {
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    key in params ? String(params[key]) : `{${key}}`,
  )
}
