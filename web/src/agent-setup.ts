/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useI18n } from './i18n'
import { agentSetup } from './prompts'
import { useApp } from './state'

export function useAgentSetup(tools: 'essential' | 'all' = 'all') {
  const { lang } = useI18n()
  return agentSetup(useApp().guide?.install, tools, lang)
}
