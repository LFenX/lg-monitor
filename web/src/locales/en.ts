/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { enAssistant } from './en-assistant'
import { enCore } from './en-core'
import { enSettings } from './en-settings'
import { enUidiy } from './en-uidiy'
import { enViews } from './en-views'
import type { MessageKey } from './zh'

export const en: Record<MessageKey, string> = {
  ...enCore,
  ...enSettings,
  ...enViews,
  ...enAssistant,
  ...enUidiy,
}
