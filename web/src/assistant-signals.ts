/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useSyncExternalStore } from 'react'

export type PageActivityPhase = 'idle' | 'inspecting' | 'modifying' | 'completed'

export type PageActivityScenario =
  | 'none'
  | 'inspect'
  | 'diagnose'
  | 'navigate'
  | 'mutate'
  | 'approval'
  | 'takeover'
  | 'completed'

export type PageOperatorActionKind =
  | 'takeover'
  | 'navigate'
  | 'focus'
  | 'click'
  | 'scroll'
  | 'highlight'
  | 'mutate'
  | 'release'

export type PageOperatorTarget = {
  action: PageOperatorActionKind
  label: string
  target?: string
  href?: string
  route?: string
  seq: number
}

export type PageActivity = {
  phase: PageActivityPhase
  scenario: PageActivityScenario
  takeover: boolean
  userReclaimed: boolean
  label: string
  detail?: string
  reason?: string
  pageName?: string
  step?: number
  totalSteps?: number
  lastDoneLabel?: string
  actionCount: number
  mutationSeq: number
  touchedHrefs: string[]
  activeTarget?: PageOperatorTarget
  startedAt: number
  updatedAt: number
}

export type AssistantIndicatorSnapshot = {
  busy: boolean
  pendingApprovalCount: number
  pendingQuestionCount: number
  deviceName: string
}

export const IDLE_PAGE_ACTIVITY: PageActivity = {
  phase: 'idle',
  scenario: 'none',
  takeover: false,
  userReclaimed: false,
  label: '',
  actionCount: 0,
  mutationSeq: 0,
  touchedHrefs: [],
  startedAt: 0,
  updatedAt: 0,
}

let indicator: AssistantIndicatorSnapshot = {
  busy: false,
  pendingApprovalCount: 0,
  pendingQuestionCount: 0,
  deviceName: '',
}
let pageActivity: PageActivity = IDLE_PAGE_ACTIVITY

type ControlHandlers = {
  reclaim?: () => void
  stop?: () => void
  dismiss?: () => void
}
let controlHandlers: ControlHandlers = {}

const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getIndicatorSnapshot(): AssistantIndicatorSnapshot {
  return indicator
}

function getPageActivitySnapshot(): PageActivity {
  return pageActivity
}

/* Registered by assistant-store once hydrated so PageAura's Take-Over / Stop controls work without heavy eager imports. */
export function registerPageControlHandlers(handlers: ControlHandlers) {
  controlHandlers = handlers
}

export function reclaimPageControl() {
  controlHandlers.reclaim?.()
}

export function stopPageControlRun() {
  controlHandlers.stop?.()
}

export function dismissPageAura() {
  controlHandlers.dismiss?.()
}

/* Called by the lazily-loaded assistant store whenever run indicator or page activity changes. */
export function publishAssistantSignals(nextIndicator: AssistantIndicatorSnapshot, nextActivity: PageActivity) {
  let changed = false
  if (
    indicator.busy !== nextIndicator.busy ||
    indicator.pendingApprovalCount !== nextIndicator.pendingApprovalCount ||
    indicator.pendingQuestionCount !== nextIndicator.pendingQuestionCount ||
    indicator.deviceName !== nextIndicator.deviceName
  ) {
    indicator = nextIndicator
    changed = true
  }
  if (pageActivity !== nextActivity) {
    pageActivity = nextActivity
    changed = true
  }
  if (changed) {
    for (const listener of listeners) listener()
  }
}

/* Lightweight hook for TopMenuBar to show when Bohemia is running or waiting for approval in the background. */
export function useAssistantIndicator(): AssistantIndicatorSnapshot {
  return useSyncExternalStore(subscribe, getIndicatorSnapshot, getIndicatorSnapshot)
}

/* Reactive page-manipulation aura & auto-refresh hook for the main viewport. */
export function useAssistantPageActivity(): PageActivity {
  return useSyncExternalStore(subscribe, getPageActivitySnapshot, getPageActivitySnapshot)
}
