/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { en } from './en'
import { zh } from './zh'
import type { MessageKey } from './zh'
export { defaultLang, formatMessage, isLang, langOptions } from './meta'
export type { Lang } from './meta'

export type { MessageKey }

export const locales = {
  zh,
  en,
} as const
