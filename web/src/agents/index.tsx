/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useContext, useEffect, useId, useState } from 'react'
import type { API } from '../api'
import { Glyph } from '../glyphs'
import { AppEnvContext, sameJSONValue, useApp } from '../state'
import type { AgentSession } from '../types'
import { useI18n } from '../i18n'
import './agents.css'

/*
 * Which agents are talking to lgmon right now. lgmon mcp names its agent (Claude Code, Codex, Cursor…) and
 * reports in every 30 seconds, so the page can show one signal per connected agent, each with its own logo.
 */

// Keyed by the kind ids in internal/agents; keeps data-kind synchronous while loading the SVG pack on demand.
const KNOWN_KINDS = new Set([
  'claude-code',
  'claude',
  'codex',
  'cursor',
  'opencode',
  'kimi',
  'dsh',
  'zcode',
  'gemini',
  'copilot',
  'vscode',
  'windsurf',
  'trae',
  'qwen',
  'codebuddy',
  'qoder',
  'cline',
  'roo',
  'kilo',
  'amp',
  'antigravity',
  'pi',
  'muse',
  'grok',
  'goose',
  'cherry',
])

let cachedIcons: Record<string, string> | null = null
let iconsPromise: Promise<Record<string, string>> | null = null

function loadIcons(): Promise<Record<string, string>> {
  if (cachedIcons) return Promise.resolve(cachedIcons)
  if (!iconsPromise) {
    iconsPromise = import('./icons').then((mod) => {
      cachedIcons = mod.agentIcons
      return mod.agentIcons
    })
  }
  return iconsPromise
}

export function agentName(agent: Pick<AgentSession, 'name' | 'token'>) {
  return agent.name || agent.token || 'Agent'
}

/* An agent's logo on a small tile, so dark and light logos both read on either theme. */
export function AgentIcon({ kind, size = 22, title }: { kind?: string; size?: number; title?: string }) {
  // Logos with gradients carry an id; each copy on the page needs its own.
  const prefix = 'a' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const known = !!kind && KNOWN_KINDS.has(kind)
  const [icons, setIcons] = useState<Record<string, string> | null>(() => cachedIcons)
  useEffect(() => {
    if (!known || icons) return
    let active = true
    void loadIcons().then((pack) => {
      if (active) setIcons(pack)
    })
    return () => {
      active = false
    }
  }, [known, icons])
  const svg = known && icons && kind ? icons[kind] : undefined
  return (
    <span
      className="agent-icon"
      data-kind={known ? kind : 'other'}
      style={{ fontSize: Math.round(size * 0.62), width: size, height: size }}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      title={title}
    >
      {svg ? (
        <span
          className="agent-icon-art"
          dangerouslySetInnerHTML={{
            __html: svg
              .replace(/<title>[^<]*<\/title>/, '')
              .replaceAll('lobe-icons-', prefix + '-lobe-icons-'),
          }}
        />
      ) : (
        <Glyph name="agent" size={Math.round(size * 0.62)} />
      )}
    </span>
  )
}

/* Three rising bars, lgmon's own mark, standing for a live connection. */
export function Signal({ live = true }: { live?: boolean }) {
  return (
    <span className="agent-signal" data-live={live || undefined} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  )
}

type Shared = {
  list?: AgentSession[]
  listeners: Set<(list?: AgentSession[]) => void>
  timer?: number
  controller?: AbortController
  stale: boolean
  onVisibility?: () => void
}
const shared = new WeakMap<API, Shared>()

// One poll for the whole page, however many places show the agents.
function subscribe(api: API, listener: (list?: AgentSession[]) => void) {
  let entry = shared.get(api)
  if (!entry) {
    entry = { listeners: new Set(), stale: false }
    shared.set(api, entry)
  }
  const state = entry
  const ask = () => {
    if (typeof document !== 'undefined' && document.hidden) {
      state.stale = true
      return
    }
    state.controller?.abort()
    const controller = new AbortController()
    state.controller = controller
    api
      .request<AgentSession[]>('/agents', { signal: controller.signal })
      .then((value) => {
        if (controller.signal.aborted || !Array.isArray(value)) return
        if (state.list && sameJSONValue(state.list, value)) return
        state.list = value
        state.listeners.forEach((notify) => notify(value))
      })
      .catch(() => {})
      .finally(() => {
        if (state.controller === controller) state.controller = undefined
      })
  }
  state.listeners.add(listener)
  if (state.list) listener(state.list)
  if (state.listeners.size === 1) {
    ask()
    state.timer = window.setInterval(ask, 15000)
    const onVisibility = () => {
      if (!document.hidden && state.stale) {
        state.stale = false
        ask()
      }
    }
    state.onVisibility = onVisibility
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
  }
  return () => {
    state.listeners.delete(listener)
    if (state.listeners.size === 0) {
      state.controller?.abort()
      state.controller = undefined
      clearInterval(state.timer)
      state.timer = undefined
      if (state.onVisibility && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', state.onVisibility)
        state.onVisibility = undefined
      }
      state.stale = false
    }
  }
}

/* The agents lgmon knows, connected first; undefined until the first answer. */
export function useAgents() {
  const env = useContext(AppEnvContext)
  // Subscribe only to AppEnvContext inside <State>; fall back to useApp() for unit tests mocking only useApp.
  const api = env ? env.api : useApp().api
  const [list, setList] = useState<AgentSession[] | undefined>(() => shared.get(api)?.list)
  useEffect(() => subscribe(api, setList), [api])
  return list
}

export type AgentGroup = { key: string; kind?: string; name: string; count: number; version?: string }

/* Two Claude Code windows are one signal with ×2, not two identical chips. */
export function groupAgents(list: AgentSession[]) {
  const groups: AgentGroup[] = []
  for (const agent of list) {
    const name = agentName(agent)
    const key = agent.kind || 'name:' + name
    const found = groups.find((group) => group.key === key)
    if (found) found.count++
    else groups.push({ key, kind: agent.kind, name, count: 1, version: agent.version })
  }
  return groups
}

/* The connected agents as a row of signals, each with its logo and name. */
export function AgentSignals({ list }: { list: AgentSession[] }) {
  const { t } = useI18n()
  return (
    <ul className="agent-signals" aria-label={t('agentConnectedSignalsAria')}>
      {groupAgents(list).map((group) => (
        <li
          key={group.key}
          title={t('agentSignalConnectedTitle', {
            name: group.name + (group.version ? ' ' + group.version : ''),
          })}
        >
          <AgentIcon kind={group.kind} size={20} />
          <span className="name">{group.name}</span>
          {group.count > 1 && <span className="count">×{group.count}</span>}
          <Signal />
        </li>
      ))}
    </ul>
  )
}

/* The overlapping logos of the connected agents, for tight spots such as the side bar. */
export function AgentStack({ list, max = 4 }: { list: AgentSession[]; max?: number }) {
  const groups = groupAgents(list)
  const shown = groups.slice(0, max)
  return (
    <span className="agent-stack">
      {shown.map((group) => (
        <AgentIcon key={group.key} kind={group.kind} size={20} />
      ))}
      {groups.length > max && <span className="agent-stack-more">+{groups.length - max}</span>}
    </span>
  )
}
