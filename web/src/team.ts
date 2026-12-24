/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { DashboardPanelType } from './dashboard'
import { copyText } from './export'
import { readActiveClientLocale, translate } from './i18n'
import type { Query } from './types'

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], b[i])) return false
    }
    return true
  }
  if (Array.isArray(b)) return false
  const aObj = a as Record<string, unknown>
  const bObj = b as Record<string, unknown>
  const aKeys = Object.keys(aObj)
  const bKeys = Object.keys(bObj)
  if (aKeys.length !== bKeys.length) return false
  for (let i = 0; i < aKeys.length; i++) {
    const key = aKeys[i]
    if (!Object.prototype.hasOwnProperty.call(bObj, key)) return false
    if (!sameValue(aObj[key], bObj[key])) return false
  }
  return true
}

export type Team = { id: string; name: string; ownerName: string; createdAt: number }
export type Member = {
  id: string
  teamId: string
  name: string
  joinedAt: number
  revokedAt: number
  lastAccess: number
  accessCount: number
}
export type Share = {
  id: string
  teamId: string
  dashboardId: string
  panels?: string[]
  collectors?: string[]
  targets?: string[]
  members?: string[]
  revision: number
  revokedAt: number
}
export type Joined = {
  id: string
  teamId: string
  teamName: string
  ownerName: string
  memberId: string
  address: string
  fingerprint: string
  joinedAt: number
}
export type Shared = {
  id: string
  teamId: string
  teamName: string
  ownerName: string
  dashboardId: string
  title: string
  revision: number
  version: string
  refresh: string
  defaultRange: string
  panels: { id: string; type: DashboardPanelType; title: string; width: number }[]
  collectors: { id: string; name: string }[]
}
export type SharedData = Query & {
  version: string
  revision: number
  params: { from: number; to: number; collector: string | null }
}
export type TeamState = { owned: number; joined: number; enabled: boolean }
export const teamPath = (value: string) => encodeURIComponent(value)

// Remote results are transient: an error or a changed scope immediately clears the old rows.
export function useTeamResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  dependencies: unknown[],
  interval = 10000,
  options?: { keepPreviousOnChange?: boolean },
) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const loader = useRef(load)
  loader.current = load
  const hasValueRef = useRef(false)
  const prevDepsRef = useRef<unknown[]>(dependencies)
  const keepPrevious = options?.keepPreviousOnChange === true
  const reload = useCallback(() => setRevision((v) => v + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    let active = true,
      busy = false,
      staleWhileHidden = false
    const depsChanged =
      prevDepsRef.current.length !== dependencies.length ||
      dependencies.some((dep, i) => !Object.is(dep, prevDepsRef.current[i]))
    prevDepsRef.current = dependencies
    if (depsChanged && !keepPrevious) {
      hasValueRef.current = false
      setValue(undefined)
      setError('')
    }
    const run = async () => {
      if (busy) return
      busy = true
      if (!hasValueRef.current) setLoading(true)
      try {
        const next = await loader.current(controller.signal)
        if (active && !controller.signal.aborted) {
          hasValueRef.current = true
          setValue((prev) => (sameValue(prev, next) ? prev : next))
          setError((prev) => (prev === '' ? prev : ''))
        }
      } catch (err) {
        if (active && !controller.signal.aborted) {
          hasValueRef.current = false
          setValue(undefined)
          setError(
            err instanceof Error ? err.message : translate(readActiveClientLocale(), 'vw_teamLoadFailed'),
          )
        }
      } finally {
        busy = false
        if (active) setLoading((prev) => (prev ? false : prev))
      }
    }
    void run()
    const timer =
      interval > 0
        ? setInterval(() => {
            if (document.hidden) {
              staleWhileHidden = true
              return
            }
            void run()
          }, interval)
        : undefined
    const onVisibility = () => {
      if (!document.hidden && staleWhileHidden) {
        staleWhileHidden = false
        void run()
      }
    }
    if (interval > 0) document.addEventListener('visibilitychange', onVisibility)
    return () => {
      active = false
      controller.abort()
      if (timer) clearInterval(timer)
      if (interval > 0) document.removeEventListener('visibilitychange', onVisibility)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...dependencies, revision, interval, keepPrevious])
  return { value, error, loading, reload }
}

export async function copyTeamText(text: string) {
  const ok = await copyText(text)
  if (!ok) throw new Error(translate(readActiveClientLocale(), 'vw_teamCopyUnavailable'))
}
