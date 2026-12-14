/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useSyncExternalStore } from 'react'

export type PageActivityPhase = 'idle' | 'inspecting' | 'modifying' | 'completed'

export type PageActivity = {
  phase: PageActivityPhase
  label: string
  detail?: string
  pageName?: string
  mutationSeq: number
  touchedHrefs: string[]
  updatedAt: number
}

export type AssistantIndicatorSnapshot = {
  busy: boolean
  pendingApprovalCount: number
  deviceName: string
}

export const IDLE_PAGE_ACTIVITY: PageActivity = {
  phase: 'idle',
  label: '',
  mutationSeq: 0,
  touchedHrefs: [],
  updatedAt: 0,
}

let indicator: AssistantIndicatorSnapshot = {
  busy: false,
  pendingApprovalCount: 0,
  deviceName: '',
}
let pageActivity: PageActivity = IDLE_PAGE_ACTIVITY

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

/* Called by the lazily-loaded assistant store whenever run indicator or page activity changes. */
export function publishAssistantSignals(nextIndicator: AssistantIndicatorSnapshot, nextActivity: PageActivity) {
  let changed = false
  if (
    indicator.busy !== nextIndicator.busy ||
    indicator.pendingApprovalCount !== nextIndicator.pendingApprovalCount ||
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
