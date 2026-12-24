/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useSyncExternalStore } from 'react'
import { APIError, readEvents } from './api'
import type { API } from './api'
import {
  canShowDesktopTakeover,
  classifyToolPageScenario,
  isContentPagePath,
  isTakeoverEligiblePrompt,
  phaseForScenario,
} from './assistant-aura-logic'
import { dropChat, keepChat, newChatID, readChats } from './assistant-history'
import type { SavedChat } from './assistant-history'
import {
  IDLE_PAGE_ACTIVITY,
  publishAssistantSignals,
  registerPageControlHandlers,
  useAssistantIndicator,
  useAssistantPageActivity,
} from './assistant-signals'
import type {
  AssistantIndicatorSnapshot,
  PageActivity,
  PageActivityPhase,
  PageActivityScenario,
  PageOperatorActionKind,
} from './assistant-signals'
import { translateAssistant } from './assistant-ansi'
import { inferToolHref } from './assistant-tools-ui'
import { readActiveClientLocale } from './i18n'
import type { Lang } from './i18n'
import { compactTurnForStorage, normalizeTurn } from './assistant-types'
import type {
  Ask,
  CommandItem,
  CommentaryItem,
  FileChangeItem,
  PlanItem,
  QuestionOption,
  QuestionPrompt,
  ReasoningItem,
  SteerItem,
  TimelineItem,
  TokenUsage,
  ToolItem,
  Turn,
  UserQuestion,
  WidgetPayload,
} from './assistant-types'

export { useAssistantIndicator, useAssistantPageActivity }
export type { AssistantIndicatorSnapshot, PageActivity, PageActivityPhase, PageActivityScenario }

/*
 * Persistent background Bohemia store:
 * Lives outside React component trees so navigating away from #/assistant, switching between
 * popup <-> workspace mode, or closing the panel NEVER aborts an active Codex turn.
 * Also persists { activeRunId, lastSeq } in sessionStorage so a full page reload (F5) reattaches
 * seamlessly to GET /api/v1/assistant/runs/:id/events?after=:seq without duplicating work.
 */

const STORAGE_TURNS = 'lgmon-assistant-turns'
const STORAGE_CHAT = 'lgmon-assistant-chat'
const STORAGE_THREAD = 'lgmon-assistant-thread'
const STORAGE_DEVICE = 'lgmon-assistant-device'
const STORAGE_DEVICE_NAME = 'lgmon-assistant-device-name'
const STORAGE_RUN = 'lgmon-assistant-active-run'
const STORAGE_PREFS = 'lgmon-assistant-prefs'

export type SandboxMode = '' | 'read-only' | 'workspace-write' | 'danger-full-access'

export type PageContextPayload = {
  path: string
  title: string
  summary?: string
  name?: string
}

export type AssistantStoreSnapshot = {
  turns: Turn[]
  chatId: string
  threadId: string
  deviceId: string
  deviceName: string
  activeRunId: string
  lastSeq: number
  busy: boolean
  queue: string[]
  chats: SavedChat<Turn>[]
  modelChoice: string
  effortChoice: string
  sandboxChoice: SandboxMode
  pendingApprovalCount: number
  pendingQuestionCount: number
  pageActivity: PageActivity
}

export type SendOptions = {
  earlier?: Turn[]
  lang?: 'zh' | 'en'
  model?: string
  effort?: string
  sandbox?: string
  deviceId?: string
  deviceName?: string
  pageContext?: PageContextPayload
  stoppedText?: string
  noReplyText?: string
  connectFailedText?: string
}

function readSessionJSON<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function readSessionStr(key: string): string {
  try {
    return sessionStorage.getItem(key) || ''
  } catch {
    return ''
  }
}

export function restoredTurns(value: unknown): Turn[] {
  if (!Array.isArray(value)) return []
  return value
    .map(normalizeTurn)
    .filter((item): item is Turn => item !== null)
    .slice(-30)
}

function upsertItem<T extends TimelineItem>(
  items: TimelineItem[],
  kind: T['kind'],
  id: string,
  updater: (prev: T | undefined) => T,
): TimelineItem[] {
  const next = [...items]
  const idx = next.findIndex((it) => it.kind === kind && it.id === id)
  if (idx >= 0) {
    next[idx] = updater(next[idx] as T)
  } else {
    next.push(updater(undefined))
  }
  return next
}

function countPendingApprovals(turns: Turn[]): number {
  let count = 0
  for (const turn of turns) {
    for (const ask of turn.asks) {
      if (ask.state === 'waiting') count++
    }
  }
  return count
}

function countPendingQuestions(turns: Turn[]): number {
  let count = 0
  for (const turn of turns) {
    for (const q of turn.questions || []) {
      if (q.state === 'waiting') count++
    }
  }
  return count
}

function isLoopbackHost(): boolean {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname.toLowerCase()
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
}

function notifyQuestionArrived(question: UserQuestion, lang: Lang) {
  if (typeof window === 'undefined') return
  const firstPrompt = question.questions[0]
  const heading = question.title || firstPrompt?.header || translateAssistant(lang, 'as_qToastTitle')
  const preview = firstPrompt?.question || ''
  try {
    window.dispatchEvent(
      new CustomEvent('lgmon-bohemia-question', {
        detail: {
          id: question.id,
          title: heading,
          preview,
          count: question.questions.length,
        },
      }),
    )
  } catch {
    /* ignore */
  }
  // On localhost Windows/Android, the backend already pops the native OS Toast notification;
  // only fire a Web Notification for remote LAN/Tailscale browser tabs that are currently hidden.
  if (
    document.hidden &&
    !isLoopbackHost() &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  ) {
    try {
      const n = new Notification(heading, {
        body: preview,
        tag: 'lgmon-bohemia-q-' + question.id.slice(0, 16),
      })
      n.onclick = () => {
        try {
          window.focus()
          window.location.hash = '#/assistant'
        } catch {
          /* ignore */
        }
        n.close()
      }
    } catch {
      /* ignore */
    }
  }
}

function buildInitialState(): AssistantStoreSnapshot {
  const activeRun = readSessionJSON<{ runId?: string; lastSeq?: number } | null>(STORAGE_RUN, null)
  const rawTurns = readSessionJSON<unknown>(STORAGE_TURNS, [])
  let turns: Turn[] = []
  if (activeRun?.runId && Array.isArray(rawTurns)) {
    turns = (rawTurns as Turn[]).filter((x) => !!x && typeof x.question === 'string').slice(-30)
  } else {
    turns = restoredTurns(rawTurns)
  }
  const chatId = readSessionStr(STORAGE_CHAT) || newChatID()
  const prefs = readSessionJSON<{ model?: string; effort?: string; sandbox?: SandboxMode } | null>(STORAGE_PREFS, null)
  return {
    turns,
    chatId,
    threadId: readSessionStr(STORAGE_THREAD),
    deviceId: readSessionStr(STORAGE_DEVICE),
    deviceName: readSessionStr(STORAGE_DEVICE_NAME),
    activeRunId: activeRun?.runId || '',
    lastSeq: typeof activeRun?.lastSeq === 'number' ? activeRun.lastSeq : 0,
    busy: !!activeRun?.runId,
    queue: [],
    chats: readChats<Turn>(),
    modelChoice: typeof prefs?.model === 'string' ? prefs.model : '',
    effortChoice: typeof prefs?.effort === 'string' ? prefs.effort : '',
    sandboxChoice:
      prefs?.sandbox === 'read-only' || prefs?.sandbox === 'workspace-write' || prefs?.sandbox === 'danger-full-access'
        ? prefs.sandbox
        : '',
    pendingApprovalCount: countPendingApprovals(turns),
    pendingQuestionCount: countPendingQuestions(turns),
    pageActivity: IDLE_PAGE_ACTIVITY,
  }
}

const PERSIST_DEBOUNCE_MS = 1200
const EMIT_THROTTLE_MS = 32
const compactedTurnCache = new WeakMap<Turn, Turn>()

export function compactTurnCached(turn: Turn): Turn {
  const cached = compactedTurnCache.get(turn)
  if (cached) return cached
  const compacted = compactTurnForStorage(turn)
  compactedTurnCache.set(turn, compacted)
  return compacted
}

let state: AssistantStoreSnapshot = buildInitialState()
let activeController: AbortController | null = null
let activeApi: API | null = null
let interjectText = ''
let userStopped = false
let lastSendOpts: SendOptions = {}
let persistTimer: ReturnType<typeof setTimeout> | null = null
let emitTimer: ReturnType<typeof setTimeout> | null = null
let pageAuraSettleTimer: ReturnType<typeof setTimeout> | null = null
let runHadPageMutation = false
let runHadTakeover = false
let runTakeoverEligible = false
let runUserReclaimed = false
let runMutationCount = 0
let runActionSeq = 0
let runScenarioBeforeApproval: PageActivityScenario = 'none'
let runTakeoverBeforeApproval = false
let runSawTerminalDone = false
let lastEmitAt = 0

function clearAuraSettleTimer() {
  if (pageAuraSettleTimer !== null) {
    clearTimeout(pageAuraSettleTimer)
    pageAuraSettleTimer = null
  }
}

function setPageActivity(updater: (prev: PageActivity) => PageActivity) {
  setState((prev) => ({ ...prev, pageActivity: updater(prev.pageActivity) }), { deferPersist: true })
}

function resetPageActivityNow() {
  clearAuraSettleTimer()
  runHadPageMutation = false
  runHadTakeover = false
  runTakeoverEligible = false
  runUserReclaimed = false
  runMutationCount = 0
  runScenarioBeforeApproval = 'none'
  runTakeoverBeforeApproval = false
  setPageActivity((prev) => ({
    ...IDLE_PAGE_ACTIVITY,
    mutationSeq: prev.mutationSeq,
  }))
}

const completedRunIds = new Set<string>()
const listeners = new Set<() => void>()

function markRunCompleted(runId: string) {
  if (!runId) return
  completedRunIds.add(runId)
  if (completedRunIds.size > 64) {
    const first = completedRunIds.values().next().value
    if (first) completedRunIds.delete(first)
  }
}

function writeSessionTurnsWithFallback(compacted: Turn[]) {
  try {
    sessionStorage.setItem(STORAGE_TURNS, JSON.stringify(compacted))
  } catch {
    // Gracefully shed older turns if sessionStorage hits quota so the latest turn always survives F5.
    for (const keep of [12, 5, 2, 1]) {
      try {
        sessionStorage.setItem(STORAGE_TURNS, JSON.stringify(compacted.slice(-keep)))
        return
      } catch {
        /* Try smaller slice. */
      }
    }
  }
}

function persistSessionNow() {
  if (persistTimer !== null) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  try {
    const compacted = state.turns
      .filter((turn) => turn.answer || turn.error || turn.items.length > 0 || state.busy)
      .map(compactTurnCached)
    writeSessionTurnsWithFallback(compacted)
    sessionStorage.setItem(STORAGE_CHAT, state.chatId)
    sessionStorage.setItem(STORAGE_THREAD, state.threadId)
    sessionStorage.setItem(STORAGE_DEVICE, state.deviceId)
    sessionStorage.setItem(STORAGE_DEVICE_NAME, state.deviceName)
    if (state.activeRunId && state.busy) {
      sessionStorage.setItem(STORAGE_RUN, JSON.stringify({ runId: state.activeRunId, lastSeq: state.lastSeq }))
    } else {
      sessionStorage.removeItem(STORAGE_RUN)
    }
  } catch {
    /* Storage full or blocked. */
  }
}

function schedulePersistSession() {
  if (persistTimer !== null) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistSessionNow()
  }, PERSIST_DEBOUNCE_MS)
}

if (typeof window !== 'undefined') {
  const flushOnUnload = () => {
    if (persistTimer !== null) persistSessionNow()
  }
  window.addEventListener('pagehide', flushOnUnload)
  window.addEventListener('beforeunload', flushOnUnload)
}

function persistHistoryIfDone() {
  if (state.busy) return
  const done = state.turns
    .filter((turn) => turn.answer || turn.error || turn.items.length > 0)
    .map(compactTurnCached)
  if (!done.length) return
  const updatedChats = keepChat(
    state.chatId,
    done,
    state.threadId || undefined,
    state.deviceId || undefined,
    state.deviceName || undefined,
  )
  state = { ...state, chats: updatedChats }
}

function syncPublishedSignals() {
  publishAssistantSignals(
    {
      busy: state.busy,
      pendingApprovalCount: state.pendingApprovalCount,
      pendingQuestionCount: state.pendingQuestionCount,
      deviceName: state.deviceId ? state.deviceName : '',
    },
    state.pageActivity,
  )
}

function emitNow() {
  if (emitTimer !== null) {
    clearTimeout(emitTimer)
    emitTimer = null
  }
  lastEmitAt = Date.now()
  syncPublishedSignals()
  for (const listener of listeners) listener()
}

function emitThrottled() {
  const now = Date.now()
  const wait = EMIT_THROTTLE_MS - (now - lastEmitAt)
  if (wait <= 0) {
    emitNow()
    return
  }
  if (emitTimer === null) {
    emitTimer = setTimeout(() => {
      emitTimer = null
      emitNow()
    }, wait)
  }
}

function setState(
  updater: (prev: AssistantStoreSnapshot) => AssistantStoreSnapshot,
  options?: { saveHistory?: boolean; streamDelta?: boolean; deferPersist?: boolean },
) {
  const next = updater(state)
  const pendingApprovalCount = countPendingApprovals(next.turns)
  const pendingQuestionCount = countPendingQuestions(next.turns)
  state =
    pendingApprovalCount === next.pendingApprovalCount && pendingQuestionCount === next.pendingQuestionCount
      ? next
      : { ...next, pendingApprovalCount, pendingQuestionCount }
  if (options?.streamDelta) {
    schedulePersistSession()
    emitThrottled()
    return
  }
  if (options?.deferPersist) {
    schedulePersistSession()
    emitNow()
    return
  }
  persistSessionNow()
  if (options?.saveHistory) {
    persistHistoryIfDone()
  }
  emitNow()
}

function updateLastTurn(
  change: (last: Turn) => Turn,
  mode: boolean | { streamDelta?: boolean; deferPersist?: boolean } = false,
) {
  const options =
    typeof mode === 'boolean' ? (mode ? { streamDelta: true } : undefined) : mode
  setState(
    (prev) => {
      if (!prev.turns.length) return prev
      const last = prev.turns[prev.turns.length - 1]
      return { ...prev, turns: [...prev.turns.slice(0, -1), change(last)] }
    },
    options,
  )
}

function activeLang(): Lang {
  return lastSendOpts.lang ?? readActiveClientLocale()
}

function currentHashSafe(): string {
  return typeof window !== 'undefined' ? window.location.hash || '#/' : '#/'
}

function isValidInternalHash(raw?: string): raw is string {
  return !!raw && /^#\/[\w./:%-]*$/.test(raw)
}

function applySSEEvent(event: string, raw: string, id?: string) {
  if (id) {
    const parsedSeq = Number.parseInt(id, 10)
    if (Number.isFinite(parsedSeq)) {
      if (event !== 'run' && parsedSeq <= state.lastSeq) {
        return
      }
      if (parsedSeq > state.lastSeq) {
        state = { ...state, lastSeq: parsedSeq }
      }
    }
  }
  let data: Record<string, unknown> = {}
  try {
    data = JSON.parse(raw)
  } catch {
    return
  }
  const s = (k: string) => (typeof data[k] === 'string' ? (data[k] as string) : undefined)
  const n = (k: string) => (typeof data[k] === 'number' ? (data[k] as number) : undefined)
  const lang = activeLang()

  if (event === 'run') {
    const rid = s('runId')
    const q = s('question')
    const devId = s('deviceId') || ''
    const startedAt = n('at') || Date.now()
    if (rid) {
      setState((prev) => {
        const needsSeed = prev.turns.length === 0 && !!q
        return {
          ...prev,
          busy: true,
          activeRunId: rid,
          deviceId: devId || prev.deviceId,
          turns: needsSeed
            ? [
                {
                  question: q,
                  answer: '',
                  items: [],
                  changes: [],
                  asks: [],
                  deviceId: devId || undefined,
                  at: startedAt,
                },
              ]
            : prev.turns,
        }
      })
    }
    return
  }

  if (event === 'meta') {
    const tid = s('threadId')
    const remoteDev = s('remoteDeviceId')
    const remoteName = s('remoteDeviceName')
    setState((prev) => {
      if (!prev.turns.length) {
        return {
          ...prev,
          threadId: tid || prev.threadId,
          deviceName: remoteName || prev.deviceName,
        }
      }
      const last = prev.turns[prev.turns.length - 1]
      const updatedTurn: Turn = {
        ...last,
        deviceId: remoteDev || last.deviceId,
        deviceName: remoteName || last.deviceName,
        meta: {
          ...last.meta,
          threadId: tid || last.meta?.threadId,
          version: s('codexVersion') || s('version') || last.meta?.version,
          model: s('model') || last.meta?.model,
          effort: s('effort') || last.meta?.effort,
          sandbox: s('sandbox') || last.meta?.sandbox,
          approvalPolicy: s('approvalPolicy') || last.meta?.approvalPolicy,
          remoteDeviceId: remoteDev || last.meta?.remoteDeviceId,
          remoteDeviceName: remoteName || last.meta?.remoteDeviceName,
          jobId: s('jobId') || last.meta?.jobId,
        },
      }
      return {
        ...prev,
        threadId: tid || prev.threadId,
        deviceName: remoteName || prev.deviceName,
        turns: [...prev.turns.slice(0, -1), updatedTurn],
      }
    })
    return
  }

  if (event === 'text' && s('delta') !== undefined) {
    const now = Date.now()
    updateLastTurn(
      (last) => {
        const hasRunningReasoning = last.items.some((i) => i.kind === 'reasoning' && i.state === 'running')
        return {
          ...last,
          firstTokenAt: last.firstTokenAt || now,
          answer: last.answer + s('delta')!,
          items: hasRunningReasoning
            ? last.items.map((i) =>
                i.kind === 'reasoning' && i.state === 'running'
                  ? { ...i, state: 'done' as const, durationMs: i.durationMs || (i.startedAt ? now - i.startedAt : undefined) }
                  : i,
              )
            : last.items,
        }
      },
      true,
    )
    return
  }

  if (event === 'reasoning') {
    const itemId = s('id') || 'reasoning-0'
    const delta = s('delta') || ''
    const full = s('text') || ''
    const rState = (s('state') as ReasoningItem['state']) || 'running'
    const now = Date.now()
    updateLastTurn(
      (last) => ({
        ...last,
        items: upsertItem<ReasoningItem>(last.items, 'reasoning', itemId, (prev) => {
          const startedAt = prev?.startedAt || now
          const durationMs = rState === 'done' ? prev?.durationMs || Math.max(0, now - startedAt) : prev?.durationMs
          return {
            kind: 'reasoning',
            id: itemId,
            text: full || (prev?.text || '') + delta,
            startedAt,
            durationMs,
            state: rState,
          }
        }),
      }),
      rState === 'running' && !full && delta.length > 0 ? { streamDelta: true } : { deferPersist: true },
    )
    return
  }

  if (event === 'commentary') {
    const itemId = s('id') || 'commentary-0'
    const delta = s('delta') || ''
    const full = s('text') || ''
    const cState = (s('state') as 'running' | 'done') || 'running'
    updateLastTurn(
      (last) => ({
        ...last,
        items: upsertItem<CommentaryItem>(last.items, 'commentary', itemId, (prev) => ({
          kind: 'commentary',
          id: itemId,
          text: full || (prev?.text || '') + delta,
          state: cState,
        })),
      }),
      cState === 'running' && !full && delta.length > 0 ? { streamDelta: true } : { deferPersist: true },
    )
    return
  }

  if (event === 'command' && s('id')) {
    const itemId = s('id')!
    const delta = s('outputDelta') || ''
    const fullOut = s('output')
    const cmdState = (s('state') as CommandItem['state']) || 'running'
    const now = Date.now()
    updateLastTurn(
      (last) => ({
        ...last,
        items: upsertItem<CommandItem>(last.items, 'command', itemId, (prev) => {
          const startedAt = prev?.startedAt || now
          const reportedDur = n('durationMs')
          const durationMs =
            reportedDur !== undefined
              ? reportedDur
              : cmdState !== 'running'
                ? prev?.durationMs ?? Math.max(0, now - startedAt)
                : prev?.durationMs
          return {
            kind: 'command',
            id: itemId,
            command: s('command') || prev?.command || '',
            displayCommand: s('displayCommand') || prev?.displayCommand || s('command') || '',
            actionKind: s('actionKind') || prev?.actionKind,
            cwd: s('cwd') || prev?.cwd,
            output: fullOut !== undefined ? fullOut : (prev?.output || '') + delta,
            exitCode: n('exitCode') !== undefined ? n('exitCode') : prev?.exitCode,
            startedAt,
            durationMs,
            state: cmdState,
          }
        }),
      }),
      cmdState === 'running' && fullOut === undefined && delta.length > 0
        ? { streamDelta: true }
        : { deferPersist: true },
    )
    return
  }

  if (event === 'file_change' && s('id')) {
    const itemId = s('id')!
    const changes = Array.isArray(data.changes) ? (data.changes as FileChangeItem['changes']) : []
    const fcState = (s('state') as FileChangeItem['state']) || 'done'
    updateLastTurn(
      (last) => ({
        ...last,
        items: upsertItem<FileChangeItem>(last.items, 'file_change', itemId, (prev) => ({
          kind: 'file_change',
          id: itemId,
          changes: changes.length ? changes : prev?.changes || [],
          state: fcState,
        })),
      }),
      { deferPersist: true },
    )
    return
  }

  if (event === 'plan') {
    const steps = Array.isArray(data.steps) ? (data.steps as PlanItem['steps']) : []
    if (!steps.length) return
    const now = Date.now()
    updateLastTurn(
      (last) => ({
        ...last,
        items: upsertItem<PlanItem>(last.items, 'plan', 'active-plan', (prev) => ({
          kind: 'plan',
          id: 'active-plan',
          explanation: s('explanation') ?? prev?.explanation,
          steps,
          version: (prev?.version || 0) + 1,
          updatedAt: now,
        })),
      }),
      { deferPersist: true },
    )
    return
  }

  if (event === 'ui_action') {
    const action = (s('action') || 'focus') as PageOperatorActionKind
    const route = s('route')
    const target = s('target')
    const label = s('label')
    const reason = s('reason')
    const step = n('step')
    const totalSteps = n('totalSteps')
    const now = Date.now()
    const activeHash = currentHashSafe()

    if (!isContentPagePath(activeHash)) return

    if (action === 'release') {
      if (state.pageActivity.takeover || runHadTakeover || runHadPageMutation) {
        clearAuraSettleTimer()
        setPageActivity((prev) => ({
          ...prev,
          phase: 'completed',
          scenario: 'completed',
          takeover: false,
          label: label || translateAssistant(lang, 'as_storeControlReturned'),
          activeTarget: undefined,
          updatedAt: now,
        }))
        const settleEpoch = runEpoch
        pageAuraSettleTimer = setTimeout(() => {
          pageAuraSettleTimer = null
          if (settleEpoch !== runEpoch) return
          setPageActivity((prev) =>
            prev.scenario === 'completed' ? { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.mutationSeq } : prev,
          )
        }, 2400)
      }
      return
    }

    if (route && isValidInternalHash(route) && window.location.hash !== route) {
      window.location.hash = route
    }

    const canLock = !runUserReclaimed && canShowDesktopTakeover()
    const shouldTakeover =
      canLock && (action === 'takeover' || action === 'click' || action === 'scroll' || action === 'focus' || runHadTakeover)
    if (shouldTakeover) runHadTakeover = true
    clearAuraSettleTimer()
    const seq = ++runActionSeq
    const fallbackLabel =
      label ||
      (action === 'takeover'
        ? translateAssistant(lang, 'as_storeTakingControl')
        : action === 'navigate'
          ? translateAssistant(lang, 'as_storeNavigatingTo', {
              target: s('routeName') || route || translateAssistant(lang, 'as_storeTargetPage'),
            })
          : translateAssistant(lang, 'as_storeOperatingTarget', {
              target: target || translateAssistant(lang, 'as_storeCurrentWorkspace'),
            }))

    setPageActivity((prev) => ({
      ...prev,
      phase: 'modifying',
      scenario: shouldTakeover ? 'takeover' : 'navigate',
      takeover: shouldTakeover,
      userReclaimed: runUserReclaimed,
      label: fallbackLabel,
      detail: target || s('routeName') || prev.detail,
      reason: reason || prev.reason,
      step: step ?? prev.step,
      totalSteps: totalSteps ?? prev.totalSteps,
      lastDoneLabel: prev.label && prev.label !== fallbackLabel ? prev.label : prev.lastDoneLabel,
      actionCount: prev.actionCount + 1,
      activeTarget: {
        action,
        label: fallbackLabel,
        target,
        route,
        href: route,
        seq,
      },
      startedAt: prev.startedAt || now,
      updatedAt: now,
    }))
    return
  }

  if (event === 'tool' && s('id')) {
    const itemId = s('id')!
    const toolName = s('name') || ''
    const toolLabel = s('label') || toolName
    const toolDetail = s('detail')
    const toolArgs = s('arguments') ?? s('args')
    const toolOutput = s('output')
    const toolState = (s('state') as ToolItem['state']) || 'running'
    const now = Date.now()
    updateLastTurn((last) => ({
      ...last,
      items: upsertItem<ToolItem>(last.items, 'tool', itemId, (prev) => {
        const startedAt = n('startedAt') ?? prev?.startedAt ?? now
        const reportedDur = n('durationMs')
        const durationMs =
          reportedDur !== undefined
            ? reportedDur
            : toolState !== 'running'
              ? prev?.durationMs ?? Math.max(0, now - startedAt)
              : prev?.durationMs
        return {
          kind: 'tool',
          id: itemId,
          name: toolName || prev?.name || '',
          label: toolLabel || prev?.label || '',
          detail: toolDetail ?? prev?.detail,
          stat: s('stat') ?? prev?.stat,
          args: toolArgs ?? prev?.args,
          output: toolOutput ?? prev?.output,
          startedAt,
          durationMs,
          change: data.change === true || prev?.change,
          server: s('server') ?? prev?.server,
          source: s('source') ?? prev?.source,
          category: s('category') ?? prev?.category,
          state: toolState || prev?.state || 'running',
        }
      }),
    }), { deferPersist: true })

    // Selective PageAura & Computer-Use takeover classification based on actual tool & active page.
    if (toolName && toolName !== 'control_ui') {
      const decision = classifyToolPageScenario({
        toolName,
        activeHash: currentHashSafe(),
        targetDeviceId: state.deviceId || undefined,
        takeoverEligible: runTakeoverEligible,
        alreadyTakeover: state.pageActivity.takeover || runHadTakeover,
        userReclaimed: runUserReclaimed,
        mutationCount: runMutationCount,
        isMutatingFlag: data.change === true,
      })

      if (decision.scenario !== 'none') {
        clearAuraSettleTimer()
        if (decision.isMutation) {
          runHadPageMutation = true
          if (toolState === 'done') runMutationCount++
        }
        if (decision.takeover) {
          runHadTakeover = true
        }
        const href = inferToolHref(toolName, toolArgs, toolOutput)
        const seq = ++runActionSeq
        const actionText = toolLabel
          ? toolDetail
            ? translateAssistant(lang, 'as_storeToolRunningDetail', {
                label: toolLabel,
                detail: toolDetail.slice(0, 24),
              })
            : translateAssistant(lang, 'as_storeToolRunning', { label: toolLabel })
          : translateAssistant(lang, 'as_storeUpdatingWorkspace')

        setPageActivity((prev) => ({
          ...prev,
          phase: decision.phase,
          scenario: decision.scenario,
          takeover: decision.takeover,
          userReclaimed: runUserReclaimed,
          label: actionText,
          detail: toolDetail || prev.detail,
          lastDoneLabel:
            toolState === 'done'
              ? toolDetail
                ? translateAssistant(lang, 'as_storeToolDoneDetail', {
                    label: toolLabel,
                    detail: toolDetail.slice(0, 18),
                  })
                : toolLabel
              : prev.lastDoneLabel,
          actionCount: toolState === 'running' ? prev.actionCount + 1 : prev.actionCount,
          mutationSeq: decision.isMutation && toolState === 'done' ? prev.mutationSeq + 1 : prev.mutationSeq,
          touchedHrefs:
            decision.isMutation && href
              ? [...new Set([...prev.touchedHrefs.slice(-11), href])]
              : prev.touchedHrefs,
          activeTarget:
            decision.takeover || decision.scenario === 'navigate' || decision.scenario === 'mutate'
              ? {
                  action: toolName === 'open_page' ? 'navigate' : decision.isMutation ? 'mutate' : 'focus',
                  label: actionText,
                  target: toolDetail,
                  href,
                  seq,
                }
              : prev.activeTarget,
          startedAt: prev.startedAt || now,
          updatedAt: now,
        }))
      }
    }
    return
  }

  if (event === 'widget' && s('kind')) {
    const sourceRaw = s('source')
    const widget: WidgetPayload = {
      id: s('id') || 'w-' + Date.now(),
      kind: s('kind') as WidgetPayload['kind'],
      source: sourceRaw === 'explicit' ? 'explicit' : sourceRaw === 'auto' ? 'auto' : undefined,
      deviceId: s('deviceId') || state.deviceId || undefined,
      title: s('title') || '',
      subtitle: s('subtitle'),
      data: data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : {},
    }
    updateLastTurn((last) => ({
      ...last,
      items: upsertItem(last.items, 'widget', widget.id, () => ({
        kind: 'widget',
        id: widget.id,
        widget,
      })),
    }))
    return
  }

  if (event === 'confirm' && s('id')) {
    const askId = s('id')!
    const askLabel = s('label') || ''
    const askArgs =
      data.arguments && typeof data.arguments === 'object' && !Array.isArray(data.arguments)
        ? (data.arguments as Record<string, unknown>)
        : undefined
    const askFiles = Array.isArray(data.files)
      ? data.files.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined
    updateLastTurn((last) => {
      if (last.asks.some((a) => a.id === askId)) return last
      return {
        ...last,
        asks: [
          ...last.asks,
          {
            id: askId,
            kind: (s('kind') as Ask['kind']) || 'tool',
            toolName: s('name'),
            label: askLabel,
            subject: s('subject'),
            consequence: s('consequence'),
            command: s('command'),
            cwd: s('cwd'),
            arguments: askArgs,
            files: askFiles,
            remoteDeviceName: s('remoteDeviceName'),
            allowSession: data.allowSession === true,
            createdAt: Date.now(),
            state: 'waiting',
          },
        ],
      }
    })
    if (state.pageActivity.scenario !== 'none') {
      runScenarioBeforeApproval = state.pageActivity.scenario
      runTakeoverBeforeApproval = state.pageActivity.takeover
      setPageActivity((prev) => ({
        ...prev,
        phase: 'modifying',
        scenario: 'approval',
        // Pause input lock softly while awaiting user confirmation on the right so UI never feels stuck.
        takeover: false,
        label: askLabel
          ? translateAssistant(lang, 'as_storeApprovalPausedDetail', { label: askLabel })
          : translateAssistant(lang, 'as_storeApprovalPaused'),
        updatedAt: Date.now(),
      }))
    }
    return
  }

  if (event === 'confirmed' && s('id')) {
    const askId = s('id')!
    const approved = data.approved === true
    updateLastTurn((last) => ({
      ...last,
      asks: last.asks.map((ask) =>
        ask.id === askId
          ? {
              ...ask,
              state: approved ? 'approved' : 'declined',
              scope: (s('scope') as Ask['scope']) || ask.scope,
            }
          : ask,
      ),
    }))
    if (state.pageActivity.scenario === 'approval') {
      if (approved && runScenarioBeforeApproval !== 'none') {
        const resumeTakeover = runTakeoverBeforeApproval && !runUserReclaimed && canShowDesktopTakeover()
        setPageActivity((prev) => ({
          ...prev,
          scenario: resumeTakeover ? 'takeover' : runScenarioBeforeApproval,
          phase: phaseForScenario(resumeTakeover ? 'takeover' : runScenarioBeforeApproval),
          takeover: resumeTakeover,
          label: translateAssistant(lang, 'as_storeApprovalResuming'),
          updatedAt: Date.now(),
        }))
      } else {
        setPageActivity((prev) => ({
          ...IDLE_PAGE_ACTIVITY,
          mutationSeq: prev.mutationSeq,
        }))
      }
    }
    return
  }

  if (event === 'question' && s('id')) {
    const qId = s('id')!
    const rawList = Array.isArray(data.questions) ? data.questions : []
    const parsedQuestions: QuestionPrompt[] = []
    for (const rawItem of rawList) {
      if (!rawItem || typeof rawItem !== 'object') continue
      const obj = rawItem as Record<string, unknown>
      const prompt = typeof obj.question === 'string' ? obj.question.trim() : ''
      if (!prompt) continue
      const opts: QuestionOption[] = []
      if (Array.isArray(obj.options)) {
        for (const rawOpt of obj.options) {
          if (!rawOpt || typeof rawOpt !== 'object') continue
          const o = rawOpt as Record<string, unknown>
          const label = typeof o.label === 'string' ? o.label.trim() : ''
          if (!label) continue
          opts.push({
            label,
            description: typeof o.description === 'string' ? o.description.trim() || undefined : undefined,
          })
        }
      }
      const itemId =
        typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `q${parsedQuestions.length + 1}`
      parsedQuestions.push({
        id: itemId,
        header: typeof obj.header === 'string' ? obj.header.trim() || undefined : undefined,
        question: prompt,
        options: opts.length > 0 ? opts : undefined,
        multiSelect: obj.multiSelect === true,
        allowOther: obj.allowOther === false && opts.length > 0 ? false : true,
        isSecret: obj.isSecret === true,
      })
    }
    if (!parsedQuestions.length) return
    const qTitle = s('title')
    const newQuestion: UserQuestion = {
      id: qId,
      call: s('call'),
      title: qTitle,
      source: s('source') === 'codex' ? 'codex' : 'tool',
      questions: parsedQuestions,
      remoteDeviceName: s('remoteDeviceName'),
      createdAt: n('createdAt') || Date.now(),
      expiresAt: n('expiresAt'),
      state: 'waiting',
    }
    let added = false
    updateLastTurn((last) => {
      const existing = last.questions || []
      if (existing.some((q) => q.id === qId)) return last
      added = true
      return {
        ...last,
        questions: [...existing, newQuestion],
      }
    })
    if (added) {
      notifyQuestionArrived(newQuestion, lang)
    }
    if (state.pageActivity.scenario !== 'none') {
      runScenarioBeforeApproval = state.pageActivity.scenario
      runTakeoverBeforeApproval = state.pageActivity.takeover
      const labelTitle = qTitle || parsedQuestions[0]?.header || ''
      setPageActivity((prev) => ({
        ...prev,
        phase: 'modifying',
        scenario: 'approval',
        takeover: false,
        label: labelTitle
          ? translateAssistant(lang, 'as_storeQuestionPausedDetail', { title: labelTitle })
          : translateAssistant(lang, 'as_storeQuestionPaused'),
        updatedAt: Date.now(),
      }))
    }
    return
  }

  if (event === 'question_answered' && s('id')) {
    const qId = s('id')!
    const cancelled = data.cancelled === true
    const timedOut = data.timedOut === true
    const redacted = data.redacted === true
    const rawAnswers =
      data.answers && typeof data.answers === 'object' && !Array.isArray(data.answers)
        ? (data.answers as Record<string, string[]>)
        : undefined
    const nextState: UserQuestion['state'] = timedOut ? 'expired' : cancelled ? 'cancelled' : 'answered'
    updateLastTurn((last) => ({
      ...last,
      questions: (last.questions || []).map((q) =>
        q.id === qId
          ? {
              ...q,
              state: nextState,
              answers: rawAnswers ?? q.answers,
              redacted: redacted || q.redacted,
              problem: undefined,
            }
          : q,
      ),
    }))
    if (state.pageActivity.scenario === 'approval') {
      if (nextState === 'answered' && runScenarioBeforeApproval !== 'none') {
        const resumeTakeover = runTakeoverBeforeApproval && !runUserReclaimed && canShowDesktopTakeover()
        setPageActivity((prev) => ({
          ...prev,
          scenario: resumeTakeover ? 'takeover' : runScenarioBeforeApproval,
          phase: phaseForScenario(resumeTakeover ? 'takeover' : runScenarioBeforeApproval),
          takeover: resumeTakeover,
          label: translateAssistant(lang, 'as_storeApprovalResuming'),
          updatedAt: Date.now(),
        }))
      } else {
        setPageActivity((prev) => ({
          ...IDLE_PAGE_ACTIVITY,
          mutationSeq: prev.mutationSeq,
        }))
      }
    }
    return
  }

  if (event === 'change' && s('id')) {
    const chId = s('id')!
    const chLabel = s('label') || ''
    const chSubject = s('subject')
    const chHref = s('href')
    const chTool = s('name')
    updateLastTurn((last) => {
      if (last.changes.some((c) => c.id === chId)) return last
      return {
        ...last,
        changes: [
          ...last.changes,
          { id: chId, tool: chTool, label: chLabel, subject: chSubject, href: chHref },
        ],
      }
    })
    if (isContentPagePath(currentHashSafe())) {
      clearAuraSettleTimer()
      runHadPageMutation = true
      const keepTakeover = (state.pageActivity.takeover || runHadTakeover) && !runUserReclaimed && canShowDesktopTakeover()
      const labelText = chLabel
        ? chSubject
          ? translateAssistant(lang, 'as_storeAppliedDetail', {
              label: chLabel,
              subject: chSubject.slice(0, 24),
            })
          : translateAssistant(lang, 'as_storeApplied', { label: chLabel })
        : translateAssistant(lang, 'as_storeApplyingUpdate')
      setPageActivity((prev) => ({
        ...prev,
        phase: 'modifying',
        scenario: keepTakeover ? 'takeover' : 'mutate',
        takeover: keepTakeover,
        label: labelText,
        detail: chSubject || prev.detail,
        lastDoneLabel: labelText,
        mutationSeq: prev.mutationSeq + 1,
        touchedHrefs: chHref
          ? [...new Set([...prev.touchedHrefs.slice(-11), chHref])]
          : prev.touchedHrefs,
        activeTarget: chHref
          ? {
              action: 'highlight',
              label: labelText,
              target: chSubject,
              href: chHref,
              seq: ++runActionSeq,
            }
          : prev.activeTarget,
        updatedAt: Date.now(),
      }))
    }
    return
  }

  if (event === 'usage') {
    const usage: TokenUsage = {
      inputTokens: n('inputTokens') || 0,
      cachedInputTokens: n('cachedInputTokens') || 0,
      outputTokens: n('outputTokens') || 0,
      reasoningTokens: n('reasoningTokens') || 0,
      totalTokens: n('totalTokens') || 0,
      contextWindow: n('contextWindow'),
    }
    updateLastTurn((last) => ({ ...last, usage }), { deferPersist: true })
    return
  }

  if (event === 'steered') {
    const text = (s('text') || '').trim()
    if (!text) return
    const steerId = s('id') || 'steer-' + Date.now()
    const at = n('at') || Date.now()
    updateLastTurn((last) => {
      if (last.items.some((i) => i.kind === 'steer' && i.id === steerId)) return last
      const settled = last.items.map((i) =>
        i.kind === 'reasoning' && i.state === 'running'
          ? { ...i, state: 'done' as const, durationMs: i.durationMs || (i.startedAt ? at - i.startedAt : undefined) }
          : i,
      )
      const item: SteerItem = { kind: 'steer', id: steerId, text, at }
      return {
        ...last,
        items: [...settled, item],
      }
    })
    return
  }

  if (event === 'recovery') {
    const reason = (s('reason') || '').trim()
    updateLastTurn((last) => {
      const cleaned = last.items.filter(
        (i) => !((i.kind === 'command' || i.kind === 'tool' || i.kind === 'file_change') && i.state === 'failed'),
      )
      const note: CommentaryItem | null = reason
        ? { kind: 'commentary', id: 'recovery-' + Date.now(), text: reason, state: 'done' }
        : null
      return {
        ...last,
        error: undefined,
        recovered: true,
        items: note ? [...cleaned, note] : cleaned,
      }
    })
    return
  }

  if (event === 'error') {
    updateLastTurn((last) => ({ ...last, error: s('message') || translateAssistant(lang, 'as_storeErrorGeneric') }))
    return
  }

  if (event === 'done') {
    runSawTerminalDone = true
    if (data.cancelled === true) {
      userStopped = true
    }
    return
  }

  if (event === 'navigate' && isValidInternalHash(s('hash'))) {
    const targetHash = s('hash')!
    window.location.hash = targetHash
    if (isContentPagePath(targetHash)) {
      const keepTakeover = (state.pageActivity.takeover || runHadTakeover) && !runUserReclaimed && canShowDesktopTakeover()
      const navLabel = translateAssistant(lang, 'as_storeOpenedHash', { hash: targetHash })
      setPageActivity((prev) => ({
        ...prev,
        phase: 'modifying',
        scenario: keepTakeover ? 'takeover' : 'navigate',
        takeover: keepTakeover,
        label: navLabel,
        activeTarget: {
          action: 'navigate',
          label: navLabel,
          route: targetHash,
          href: targetHash,
          seq: ++runActionSeq,
        },
        startedAt: prev.startedAt || Date.now(),
        updatedAt: Date.now(),
      }))
    }
  }
}

let runEpoch = 0

registerPageControlHandlers({
  reclaim: () => {
    runUserReclaimed = true
    clearAuraSettleTimer()
    const lang = activeLang()
    setPageActivity((prev) => ({
      ...prev,
      phase: 'completed',
      scenario: 'completed',
      takeover: false,
      userReclaimed: true,
      label: translateAssistant(lang, 'as_storeReclaimed'),
      activeTarget: undefined,
      updatedAt: Date.now(),
    }))
    const expectedEpoch = runEpoch
    pageAuraSettleTimer = setTimeout(() => {
      pageAuraSettleTimer = null
      if (expectedEpoch !== runEpoch) return
      setPageActivity((prev) =>
        prev.scenario === 'completed' ? { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.mutationSeq } : prev,
      )
    }, 2200)
  },
  stop: () => {
    stopAssistantRun()
  },
  dismiss: () => {
    clearAuraSettleTimer()
    setPageActivity((prev) => ({
      ...IDLE_PAGE_ACTIVITY,
      mutationSeq: prev.mutationSeq,
    }))
  },
})

syncPublishedSignals()

function finalizeRun(started: number, aborted: boolean, expectedEpoch: number, completedRunId?: string) {
  markRunCompleted(completedRunId || state.activeRunId)
  if (expectedEpoch !== runEpoch) return
  const lang = activeLang()
  const noReplyMsg = lastSendOpts.noReplyText || translateAssistant(lang, 'as_storeNoReplyRetry')
  const nextInterject = interjectText
  interjectText = ''
  const wasInterjected = Boolean(nextInterject)
  const wasStopped = aborted || userStopped || wasInterjected
  userStopped = false
  const hadMutation = runHadPageMutation
  const hadTakeover = runHadTakeover
  const reclaimed = runUserReclaimed
  runHadPageMutation = false
  runHadTakeover = false
  runTakeoverEligible = false
  runUserReclaimed = false
  runMutationCount = 0
  runScenarioBeforeApproval = 'none'
  runTakeoverBeforeApproval = false
  const sawDone = runSawTerminalDone
  runSawTerminalDone = false
  clearAuraSettleTimer()

  const shouldCelebrate = (hadMutation || hadTakeover) && !wasStopped && !reclaimed

  setState(
    (prev) => {
      const nextQueue = nextInterject ? [nextInterject, ...prev.queue] : prev.queue
      const nextPageActivity: PageActivity = shouldCelebrate
        ? {
            ...prev.pageActivity,
            phase: 'completed',
            scenario: 'completed',
            takeover: false,
            activeTarget: undefined,
            label: hadTakeover
              ? translateAssistant(lang, 'as_storeCompletedTakeover')
              : prev.pageActivity.pageName
                ? translateAssistant(lang, 'as_storeUpdatedPage', { name: prev.pageActivity.pageName })
                : translateAssistant(lang, 'as_storeUpdatedCurrentPage'),
            mutationSeq: hadMutation ? prev.pageActivity.mutationSeq + 1 : prev.pageActivity.mutationSeq,
            updatedAt: Date.now(),
          }
        : {
            ...IDLE_PAGE_ACTIVITY,
            mutationSeq: prev.pageActivity.mutationSeq,
          }

      if (!prev.turns.length) {
        return {
          ...prev,
          busy: false,
          activeRunId: '',
          lastSeq: 0,
          queue: nextQueue,
          pageActivity: nextPageActivity,
        }
      }
      const last = prev.turns[prev.turns.length - 1]
      const hasUsefulOutput = Boolean(
        last.answer.trim() || last.changes.length > 0 || last.items.some((i) => i.kind === 'widget'),
      )
      const streamDropped = !sawDone && !wasStopped && !last.error && !hasUsefulOutput
      const updatedLast: Turn = {
        ...last,
        ms: last.ms || Math.max(0, Date.now() - started),
        stopped: wasStopped ? true : last.stopped,
        continuedByFollowUp: wasInterjected ? true : last.continuedByFollowUp,
        items: last.items.map((item) => {
          if (item.kind === 'reasoning' || item.kind === 'commentary') {
            return { ...item, state: 'done' as const }
          }
          if (item.kind === 'command' || item.kind === 'file_change' || item.kind === 'tool') {
            return item.state === 'running'
              ? { ...item, state: wasStopped ? ('stopped' as const) : ('failed' as const) }
              : item
          }
          return item
        }),
        asks: last.asks.map((ask) =>
          ask.state === 'waiting' || ask.state === 'sending' ? { ...ask, state: 'expired' } : ask,
        ),
        questions: last.questions?.map((q) =>
          q.state === 'waiting' || q.state === 'sending' ? { ...q, state: 'expired' } : q,
        ),
        error:
          wasStopped
            ? undefined
            : last.error ||
              (hasUsefulOutput
                ? undefined
                : streamDropped
                  ? translateAssistant(lang, 'as_storeStreamDropped')
                  : noReplyMsg),
      }
      return {
        ...prev,
        busy: false,
        activeRunId: '',
        lastSeq: 0,
        queue: nextQueue,
        pageActivity: nextPageActivity,
        turns: [...prev.turns.slice(0, -1), updatedLast],
      }
    },
    { saveHistory: true },
  )

  if (shouldCelebrate) {
    pageAuraSettleTimer = setTimeout(() => {
      pageAuraSettleTimer = null
      if (expectedEpoch !== runEpoch) return
      setPageActivity((prev) =>
        prev.scenario === 'completed'
          ? { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.mutationSeq }
          : prev,
      )
    }, 2600)
  }

  if (state.queue.length > 0 && activeApi) {
    const [nextText, ...rest] = state.queue
    setState((prev) => ({ ...prev, queue: rest }))
    void sendAssistantMessage(activeApi, nextText, { ...lastSendOpts, earlier: undefined })
  }
}

export async function sendAssistantMessage(api: API, rawText: string, opts: SendOptions = {}) {
  const question = rawText.trim()
  if (!question || activeController) return

  activeApi = api
  lastSendOpts = opts
  userStopped = false

  const earlier = opts.earlier ?? state.turns
  const targetDeviceId = opts.deviceId !== undefined ? opts.deviceId : state.deviceId
  const targetDeviceName = opts.deviceName !== undefined ? opts.deviceName : state.deviceName

  const historyMsgs = earlier
    .filter((turn) => !turn.error && (turn.answer.trim() || turn.stopped || turn.items.some((i) => i.kind === 'steer')))
    .slice(-8)
    .flatMap((turn) => {
      const steers = turn.items.filter((i): i is SteerItem => i.kind === 'steer').map((i) => i.text)
      const userText = steers.length ? [turn.question, ...steers].join('\n\n') : turn.question
      const lang = opts.lang ?? readActiveClientLocale()
      const assistantText =
        turn.answer.trim() ||
        (turn.continuedByFollowUp
          ? translateAssistant(lang, 'as_storeContinuedByFollowUp')
          : translateAssistant(lang, 'as_storeStoppedByUser'))
      return [
        { role: 'user', text: userText },
        { role: 'assistant', text: assistantText },
      ]
    })

  const started = Date.now()
  const myEpoch = ++runEpoch
  const controller = new AbortController()
  activeController = controller
  runHadPageMutation = false
  runHadTakeover = false
  runUserReclaimed = false
  runMutationCount = 0
  runScenarioBeforeApproval = 'none'
  runTakeoverBeforeApproval = false
  runSawTerminalDone = false
  clearAuraSettleTimer()

  const activePath = opts.pageContext?.path || currentHashSafe()
  // Never blindly illuminate the left aura for generic chat or conceptual questions.
  // Only mark takeoverEligible when the prompt explicitly asks to control/optimize the active left page,
  // and wait for actual page-relevant tool execution or control_ui to visually activate the aura/lock.
  runTakeoverEligible = isTakeoverEligiblePrompt(question, activePath, targetDeviceId || undefined)

  const initialPageActivity: PageActivity = {
    ...IDLE_PAGE_ACTIVITY,
    pageName: opts.pageContext?.name,
    mutationSeq: state.pageActivity.mutationSeq,
  }

  setState((prev) => ({
    ...prev,
    busy: true,
    activeRunId: '',
    lastSeq: 0,
    pageActivity: initialPageActivity,
    turns: [
      ...earlier,
      {
        question,
        answer: '',
        items: [],
        changes: [],
        asks: [],
        deviceId: targetDeviceId || undefined,
        deviceName: targetDeviceName || undefined,
        meta: {
          model: opts.model || prev.modelChoice || undefined,
          effort: opts.effort || prev.effortChoice || undefined,
          sandbox: opts.sandbox || prev.sandboxChoice || undefined,
          remoteDeviceId: targetDeviceId || undefined,
          remoteDeviceName: targetDeviceId ? targetDeviceName || undefined : undefined,
        },
        at: started,
      },
    ],
  }))

  try {
    const pagePayload: Record<string, string> = {
      path: activePath,
      title: opts.pageContext?.title || document.title,
    }
    if (opts.pageContext?.summary) pagePayload.summary = opts.pageContext.summary
    const body: Record<string, unknown> = {
      messages: [...historyMsgs, { role: 'user', text: question }],
      page: pagePayload,
    }
    if (opts.lang) body.lang = opts.lang
    if (state.threadId && earlier.length > 0) body.threadId = state.threadId
    if (targetDeviceId) body.deviceId = targetDeviceId
    if (state.modelChoice) body.model = state.modelChoice
    if (state.effortChoice) body.reasoningEffort = state.effortChoice
    if (state.sandboxChoice) body.sandbox = state.sandboxChoice

    const response = await api.fetcher('/api/v1/assistant/chat', {
      method: 'POST',
      signal: controller.signal,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      headers: { Authorization: 'Bearer ' + api.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok || !response.body) {
      let message = translateAssistant(opts.lang ?? readActiveClientLocale(), 'as_storeHttpUnavailable', {
        status: response.status,
      })
      try {
        const value = await response.json()
        if (typeof value?.error?.message === 'string') message = value.error.message
      } catch {
        /* Status line is enough. */
      }
      throw new APIError(message, response.status)
    }

    await readEvents(response.body, controller.signal, (ev, raw, id) => {
      if (myEpoch === runEpoch) applySSEEvent(ev, raw, id)
    })
  } catch (err) {
    if (!controller.signal.aborted && !userStopped && myEpoch === runEpoch) {
      updateLastTurn((last) => ({
        ...last,
        error:
          err instanceof Error
            ? err.message
            : opts.connectFailedText || translateAssistant(opts.lang ?? readActiveClientLocale(), 'as_storeConnectFailed'),
      }))
    }
  } finally {
    const aborted = controller.signal.aborted
    if (activeController === controller) activeController = null
    finalizeRun(started, aborted, myEpoch)
  }
}

/* Reattach after a full browser refresh (F5) or join an active run started in another tab. */
export async function reattachAssistantRun(
  api: API,
  explicitRunId?: string,
  opts?: { activeOnly?: boolean },
) {
  const runId = explicitRunId || state.activeRunId
  if (activeController || !runId || completedRunIds.has(runId)) return
  if (opts?.activeOnly && state.turns.length > 0) return
  activeApi = api
  const afterSeq = explicitRunId && explicitRunId !== state.activeRunId ? 0 : state.lastSeq
  const started = state.turns[state.turns.length - 1]?.at || Date.now()
  const myEpoch = ++runEpoch
  const controller = new AbortController()
  activeController = controller
  runSawTerminalDone = false
  let attached = false

  try {
    const query = `after=${afterSeq}${opts?.activeOnly ? '&activeOnly=1' : ''}`
    const response = await api.fetcher(
      `/api/v1/assistant/runs/${encodeURIComponent(runId)}/events?${query}`,
      {
        method: 'GET',
        signal: controller.signal,
        redirect: 'error',
        cache: 'no-store',
        credentials: 'omit',
        headers: { Authorization: 'Bearer ' + api.token },
      },
    )
    if (response.status === 204 || !response.ok || !response.body) {
      markRunCompleted(runId)
      return
    }
    attached = true
    await readEvents(response.body, controller.signal, (ev, raw, id) => {
      if (myEpoch === runEpoch) applySSEEvent(ev, raw, id)
    })
  } catch {
    /* Finalize cleanly below if network dropped permanently. */
  } finally {
    const aborted = controller.signal.aborted
    if (activeController === controller) activeController = null
    if (attached || !opts?.activeOnly) {
      finalizeRun(state.turns[state.turns.length - 1]?.at || started, aborted, myEpoch, runId)
    }
  }
}

export function stopAssistantRun(api?: API) {
  userStopped = true
  resetPageActivityNow()
  const runId = state.activeRunId
  const client = api || activeApi
  if (runId && client) {
    void client
      .request(`/assistant/runs/${encodeURIComponent(runId)}/cancel`, {
        method: 'POST',
        body: '{}',
      })
      .catch(() => {})
  }
  activeController?.abort()
}

export function queueAssistantMessage(text: string) {
  const trimmed = text.trim()
  if (!trimmed) return
  setState((prev) => ({ ...prev, queue: [...prev.queue, trimmed] }))
}

export function removeQueuedAssistantMessage(index: number) {
  setState((prev) => ({ ...prev, queue: prev.queue.filter((_, at) => at !== index) }))
}

export function interjectQueuedAssistantMessage(api: API, index: number, opts: SendOptions = {}) {
  const target = state.queue[index]
  if (!target) return
  setState((prev) => ({ ...prev, queue: prev.queue.filter((_, at) => at !== index) }))
  interjectAssistantMessage(api, target, opts)
}

export function interjectAssistantMessage(api: API, text: string, opts: SendOptions = {}) {
  const trimmed = text.trim()
  if (!trimmed) return
  activeApi = api
  lastSendOpts = opts
  if (!state.busy) {
    void sendAssistantMessage(api, trimmed, opts)
    return
  }
  const runId = state.activeRunId
  const isLocal = !state.deviceId
  if (runId && isLocal) {
    // Prefer native Codex turn/steer so the active turn pivots seamlessly without stopping or showing an error.
    void api
      .request(`/assistant/runs/${encodeURIComponent(runId)}/steer`, {
        method: 'POST',
        body: JSON.stringify({ text: trimmed }),
      })
      .catch(() => {
        if (state.busy && state.activeRunId === runId) {
          interjectText = trimmed
          stopAssistantRun(api)
        } else if (!state.busy) {
          void sendAssistantMessage(api, trimmed, opts)
        } else {
          queueAssistantMessage(trimmed)
        }
      })
    return
  }
  interjectText = trimmed
  stopAssistantRun(api)
}

export async function answerAssistantConfirm(
  api: API,
  id: string,
  approve: boolean,
  scope?: 'once' | 'session',
) {
  const setAsk = (change: Partial<Ask>) =>
    setState((prev) => ({
      ...prev,
      turns: prev.turns.map((turn) =>
        turn.asks.some((ask) => ask.id === id)
          ? { ...turn, asks: turn.asks.map((ask) => (ask.id === id ? { ...ask, ...change } : ask)) }
          : turn,
      ),
    }))
  setAsk({ state: 'sending', problem: undefined })
  try {
    const payload: Record<string, unknown> = { id, approve }
    if (scope) payload.scope = scope
    await api.request('/assistant/confirm', { method: 'POST', body: JSON.stringify(payload) })
    setAsk({ state: approve ? 'approved' : 'declined', scope })
  } catch (err) {
    if (err instanceof APIError && (err.status === 404 || err.status === 409)) {
      setAsk({
        state: 'expired',
        problem: err.message,
      })
      return
    }
    setAsk({
      state: 'waiting',
      problem: err instanceof Error ? err.message : translateAssistant(activeLang(), 'as_storeConfirmSendFailed'),
    })
  }
}

export async function answerAssistantQuestion(
  api: API,
  id: string,
  answers: Record<string, string[]>,
  cancel = false,
) {
  const setQuestion = (change: Partial<UserQuestion>) =>
    setState((prev) => ({
      ...prev,
      turns: prev.turns.map((turn) =>
        turn.questions?.some((q) => q.id === id)
          ? {
              ...turn,
              questions: turn.questions.map((q) => (q.id === id ? { ...q, ...change } : q)),
            }
          : turn,
      ),
    }))
  setQuestion({ state: 'sending', problem: undefined })
  try {
    const payload: Record<string, unknown> = { id }
    if (cancel) {
      payload.cancel = true
    } else {
      payload.answers = answers
    }
    await api.request('/assistant/question', { method: 'POST', body: JSON.stringify(payload) })
    // Redact secret question values locally right away before persisting to sessionStorage.
    let redacted = false
    const safeAnswers: Record<string, string[]> = {}
    const current = state.turns.flatMap((t) => t.questions || []).find((q) => q.id === id)
    const secretIds = new Set((current?.questions || []).filter((p) => p.isSecret).map((p) => p.id))
    for (const [qid, vals] of Object.entries(answers)) {
      if (secretIds.has(qid)) {
        safeAnswers[qid] = ['••••••']
        redacted = true
      } else {
        safeAnswers[qid] = vals
      }
    }
    setQuestion({
      state: cancel ? 'cancelled' : 'answered',
      answers: cancel ? undefined : safeAnswers,
      redacted: redacted || undefined,
      problem: undefined,
    })
  } catch (err) {
    if (err instanceof APIError && (err.status === 404 || err.status === 409)) {
      setQuestion({
        state: 'expired',
        problem: err.message,
      })
      return
    }
    setQuestion({
      state: 'waiting',
      problem: err instanceof Error ? err.message : translateAssistant(activeLang(), 'as_qcardSendFailed'),
    })
  }
}

function savePrefs() {
  try {
    sessionStorage.setItem(
      STORAGE_PREFS,
      JSON.stringify({
        model: state.modelChoice,
        effort: state.effortChoice,
        sandbox: state.sandboxChoice,
      }),
    )
  } catch {
    /* ignore */
  }
}

export function setAssistantModelChoice(modelChoice: string) {
  setState((prev) => ({ ...prev, modelChoice }))
  savePrefs()
}

export function setAssistantEffortChoice(effortChoice: string) {
  setState((prev) => ({ ...prev, effortChoice }))
  savePrefs()
}

export function setAssistantSandboxChoice(sandboxChoice: SandboxMode) {
  setState((prev) => ({ ...prev, sandboxChoice }))
  savePrefs()
}

export function selectAssistantDevice(deviceId: string, deviceName: string, api?: API) {
  if (deviceId === state.deviceId) {
    if (deviceName && deviceName !== state.deviceName) {
      setState((prev) => ({ ...prev, deviceName }))
    }
    return
  }
  if (state.busy) {
    stopAssistantRun(api)
  }
  runEpoch++
  interjectText = ''
  resetPageActivityNow()
  if (state.turns.length > 0) {
    persistHistoryIfDone()
    setState((prev) => ({
      ...prev,
      busy: false,
      deviceId,
      deviceName,
      modelChoice: '',
      turns: [],
      chatId: newChatID(),
      threadId: '',
      queue: [],
      activeRunId: '',
      lastSeq: 0,
      pageActivity: { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.pageActivity.mutationSeq },
    }))
  } else {
    setState((prev) => ({
      ...prev,
      busy: false,
      deviceId,
      deviceName,
      modelChoice: '',
      threadId: '',
      pageActivity: { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.pageActivity.mutationSeq },
    }))
  }
}

export function startNewAssistantChat(api?: API) {
  if (state.busy) stopAssistantRun(api)
  runEpoch++
  interjectText = ''
  resetPageActivityNow()
  setState((prev) => ({
    ...prev,
    busy: false,
    queue: [],
    turns: [],
    chatId: newChatID(),
    threadId: '',
    activeRunId: '',
    lastSeq: 0,
    pageActivity: { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.pageActivity.mutationSeq },
  }))
}

export function pickSavedAssistantChat(saved: SavedChat<Turn>, api?: API) {
  if (state.busy) stopAssistantRun(api)
  runEpoch++
  interjectText = ''
  resetPageActivityNow()
  setState((prev) => ({
    ...prev,
    busy: false,
    queue: [],
    turns: restoredTurns(saved.turns),
    chatId: saved.id,
    threadId: saved.threadId || '',
    deviceId: saved.deviceId || '',
    deviceName: saved.deviceName || '',
    activeRunId: '',
    lastSeq: 0,
    pageActivity: { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.pageActivity.mutationSeq },
  }))
}

export function dropSavedAssistantChat(id: string, api?: API) {
  const nextChats = dropChat<Turn>(id)
  if (id === state.chatId) {
    if (state.busy) stopAssistantRun(api)
    runEpoch++
    interjectText = ''
    resetPageActivityNow()
    setState((prev) => ({
      ...prev,
      busy: false,
      chats: nextChats,
      turns: [],
      chatId: newChatID(),
      threadId: '',
      activeRunId: '',
      lastSeq: 0,
      pageActivity: { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.pageActivity.mutationSeq },
    }))
  } else {
    setState((prev) => ({ ...prev, chats: nextChats }))
  }
}

export function flushAssistantSession() {
  persistSessionNow()
  persistHistoryIfDone()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): AssistantStoreSnapshot {
  return state
}

export function useAssistantStore(): AssistantStoreSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/* Test-only helper to cleanly isolate unit tests between runs. */
export function resetAssistantStoreForTest(fromStorage = false) {
  runEpoch++
  if (persistTimer !== null) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  if (emitTimer !== null) {
    clearTimeout(emitTimer)
    emitTimer = null
  }
  clearAuraSettleTimer()
  runHadPageMutation = false
  runHadTakeover = false
  runTakeoverEligible = false
  runUserReclaimed = false
  runMutationCount = 0
  runActionSeq = 0
  runScenarioBeforeApproval = 'none'
  runTakeoverBeforeApproval = false
  runSawTerminalDone = false
  lastEmitAt = 0
  activeController?.abort()
  activeController = null
  activeApi = null
  completedRunIds.clear()
  interjectText = ''
  userStopped = false
  lastSendOpts = {}
  state = fromStorage
    ? buildInitialState()
    : {
        turns: [],
        chatId: newChatID(),
        threadId: '',
        deviceId: '',
        deviceName: '',
        activeRunId: '',
        lastSeq: 0,
        busy: false,
        queue: [],
        chats: [],
        modelChoice: '',
        effortChoice: '',
        sandboxChoice: '',
        pendingApprovalCount: 0,
        pendingQuestionCount: 0,
        pageActivity: IDLE_PAGE_ACTIVITY,
      }
  emitNow()
}
