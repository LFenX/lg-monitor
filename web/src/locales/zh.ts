/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { zhAssistant } from './zh-assistant'
import { zhCore } from './zh-core'
import { zhSettings } from './zh-settings'
import { zhUidiy } from './zh-uidiy'
import { zhViews } from './zh-views'

export const zh = {
  ...zhCore,
  ...zhSettings,
  ...zhViews,
  ...zhAssistant,
  ...zhUidiy,
} as const

export type MessageKey = keyof typeof zh
