/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useSyncExternalStore } from 'react'
import { APIError, readEvents } from './api'
import type { API } from './api'
import { dropChat, keepChat, newChatID, readChats } from './assistant-history'
import type { SavedChat } from './assistant-history'
import { compactTurnForStorage, normalizeTurn } from './assistant-types'
import type {
  Ask,
  CommandItem,
  CommentaryItem,
  FileChangeItem,
  PlanItem,
  ReasoningItem,
  TimelineItem,
  TokenUsage,
  ToolItem,
  Turn,
  WidgetPayload,
} from './assistant-types'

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

export type PageContextPayload = {
  path: string
  title: string
  summary?: string
  name?: string
}

const IDLE_PAGE_ACTIVITY: PageActivity = {
  phase: 'idle',
  label: '',
  mutationSeq: 0,
  touchedHrefs: [],
  updatedAt: 0,
}

const PAGE_MODIFY_INTENT_RE =
  /修改|优化|调整|整理|美化|重命名|改成|添加|新增|删除|移除|编辑|修复|确认告警|静音|更新|补上|补齐|写文档|新建|放进|分组|润色|edit|update|optimize|modify|fix|organize|rename|add\s+monitor|create\s+board|silence|ack/i

const PAGE_MUTATING_TOOLS = new Set([
  'add_monitor',
  'edit_monitor',
  'remove_monitor',
  'create_board',
  'update_board',
  'delete_board',
  'put_monitor_doc',
  'ack_alert',
  'silence',
  'delete_silence',
  'put_device_alerts',
  'create_dashboard',
  'put_dashboard',
  'delete_dashboard',
  'restart_service',
  'open_page',
])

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
  pageActivity: PageActivity
}

export type SendOptions = {
  earlier?: Turn[]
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

function buildInitialState(): AssistantStoreSnapshot {
  const activeRun = readSessionJSON<{ runId?: string; lastSeq?: number } | null>(STORAGE_RUN, null)
  const rawTurns = readSessionJSON<unknown>(STORAGE_TURNS, [])
  // Preserve running states when an activeRunId exists so F5 reattach resumes smoothly.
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
    pageActivity: IDLE_PAGE_ACTIVITY,
  }
}

const PERSIST_THROTTLE_MS = 400
const EMIT_THROTTLE_MS = 32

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
let lastEmitAt = 0

function clearAuraSettleTimer() {
  if (pageAuraSettleTimer !== null) {
    clearTimeout(pageAuraSettleTimer)
    pageAuraSettleTimer = null
  }
}

function setPageActivity(updater: (prev: PageActivity) => PageActivity) {
  setState((prev) => ({ ...prev, pageActivity: updater(prev.pageActivity) }))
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

function persistSessionNow() {
  if (persistTimer !== null) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  try {
    const compacted = state.turns
      .filter((turn) => turn.answer || turn.error || turn.items.length > 0 || state.busy)
      .map(compactTurnForStorage)
    sessionStorage.setItem(STORAGE_TURNS, JSON.stringify(compacted))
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
  if (persistTimer !== null) return
  persistTimer = setTimeout(() => {
    persistTimer = null
    persistSessionNow()
  }, PERSIST_THROTTLE_MS)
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
    .map(compactTurnForStorage)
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

function emitNow() {
  if (emitTimer !== null) {
    clearTimeout(emitTimer)
    emitTimer = null
  }
  lastEmitAt = Date.now()
  for (const listener of listeners) listener()
}

// Leading + trailing 32ms coalescer: first streaming delta paints immediately (0ms),
// rapid bursts render at a smooth ~30fps, and structural events flush synchronously.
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
  options?: { saveHistory?: boolean; streamDelta?: boolean },
) {
  const next = updater(state)
  const pendingApprovalCount = countPendingApprovals(next.turns)
  state = pendingApprovalCount === next.pendingApprovalCount ? next : { ...next, pendingApprovalCount }
  if (options?.streamDelta) {
    schedulePersistSession()
    emitThrottled()
    return
  }
  persistSessionNow()
  if (options?.saveHistory) {
    persistHistoryIfDone()
  }
  emitNow()
}

function updateLastTurn(change: (last: Turn) => Turn, streamDelta = false) {
  setState(
    (prev) => {
      if (!prev.turns.length) return prev
      const last = prev.turns[prev.turns.length - 1]
      return { ...prev, turns: [...prev.turns.slice(0, -1), change(last)] }
    },
    streamDelta ? { streamDelta: true } : undefined,
  )
}

function applySSEEvent(event: string, raw: string, id?: string) {
  if (id) {
    const parsedSeq = Number.parseInt(id, 10)
    if (Number.isFinite(parsedSeq)) {
      // Drop already-applied sequence frames to guarantee idempotency across reconnects/replays.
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

  if (event === 'run') {
    const rid = s('runId')
    const q = s('question')
    const devId = s('deviceId') || ''
    const startedAt = n('at') || Date.now()
    if (rid) {
      setState((prev) => {
        // When another browser tab attaches to an active run, seed the turn shell from event: run.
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
    updateLastTurn((last) => ({ ...last, answer: last.answer + s('delta')! }), true)
    return
  }

  if (event === 'reasoning') {
    const itemId = s('id') || 'reasoning-0'
    const delta = s('delta') || ''
    const full = s('text') || ''
    const rState = (s('state') as ReasoningItem['state']) || 'running'
    updateLastTurn(
      (last) => ({
        ...last,
        items: upsertItem<ReasoningItem>(last.items, 'reasoning', itemId, (prev) => ({
          kind: 'reasoning',
          id: itemId,
          text: full || (prev?.text || '') + delta,
          state: rState,
        })),
      }),
      rState === 'running' && !full && delta.length > 0,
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
      cState === 'running' && !full && delta.length > 0,
    )
    return
  }

  if (event === 'command' && s('id')) {
    const itemId = s('id')!
    const delta = s('outputDelta') || ''
    const fullOut = s('output')
    const cmdState = (s('state') as CommandItem['state']) || 'running'
    updateLastTurn(
      (last) => ({
        ...last,
        items: upsertItem<CommandItem>(last.items, 'command', itemId, (prev) => ({
          kind: 'command',
          id: itemId,
          command: s('command') || prev?.command || '',
          displayCommand: s('displayCommand') || prev?.displayCommand || s('command') || '',
          actionKind: s('actionKind') || prev?.actionKind,
          cwd: s('cwd') || prev?.cwd,
          output: fullOut !== undefined ? fullOut : (prev?.output || '') + delta,
          exitCode: n('exitCode') !== undefined ? n('exitCode') : prev?.exitCode,
          durationMs: n('durationMs') !== undefined ? n('durationMs') : prev?.durationMs,
          state: cmdState,
        })),
      }),
      cmdState === 'running' && fullOut === undefined && delta.length > 0,
    )
    return
  }

  if (event === 'file_change' && s('id')) {
    const itemId = s('id')!
    const changes = Array.isArray(data.changes) ? (data.changes as FileChangeItem['changes']) : []
    const fcState = (s('state') as FileChangeItem['state']) || 'done'
    updateLastTurn((last) => ({
      ...last,
      items: upsertItem<FileChangeItem>(last.items, 'file_change', itemId, (prev) => ({
        kind: 'file_change',
        id: itemId,
        changes: changes.length ? changes : prev?.changes || [],
        state: fcState,
      })),
    }))
    return
  }

  if (event === 'plan') {
    const steps = Array.isArray(data.steps) ? (data.steps as PlanItem['steps']) : []
    if (!steps.length) return
    updateLastTurn((last) => ({
      ...last,
      items: upsertItem<PlanItem>(last.items, 'plan', 'active-plan', () => ({
        kind: 'plan',
        id: 'active-plan',
        explanation: s('explanation'),
        steps,
      })),
    }))
    return
  }

  if (event === 'tool' && s('id')) {
    const itemId = s('id')!
    const toolName = s('name') || ''
    const toolLabel = s('label') || toolName
    const toolDetail = s('detail')
    const toolState = (s('state') as ToolItem['state']) || 'running'
    const isMutating = data.change === true || PAGE_MUTATING_TOOLS.has(toolName)
    updateLastTurn((last) => ({
      ...last,
      items: upsertItem<ToolItem>(last.items, 'tool', itemId, (prev) => ({
        kind: 'tool',
        id: itemId,
        name: toolName || prev?.name || '',
        label: toolLabel || prev?.label || '',
        detail: toolDetail ?? prev?.detail,
        stat: s('stat') ?? prev?.stat,
        args: s('arguments') ?? s('args') ?? prev?.args,
        output: s('output') ?? prev?.output,
        durationMs: n('durationMs') ?? prev?.durationMs,
        change: data.change === true || prev?.change,
        server: s('server') ?? prev?.server,
        state: toolState || prev?.state || 'running',
      })),
    }))
    if (isMutating) {
      clearAuraSettleTimer()
      runHadPageMutation = true
      const actionText = toolLabel
        ? toolDetail
          ? `正在${toolLabel}「${toolDetail.slice(0, 24)}」…`
          : `正在${toolLabel}…`
        : '正在更新当前页面内容…'
      setPageActivity((prev) => ({
        ...prev,
        phase: 'modifying',
        label: actionText,
        detail: toolDetail || prev.detail,
        mutationSeq: toolState === 'done' ? prev.mutationSeq + 1 : prev.mutationSeq,
        updatedAt: Date.now(),
      }))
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
    updateLastTurn((last) => {
      if (last.asks.some((a) => a.id === askId)) return last
      return {
        ...last,
        asks: [
          ...last.asks,
          {
            id: askId,
            kind: (s('kind') as Ask['kind']) || 'tool',
            label: askLabel,
            subject: s('subject'),
            consequence: s('consequence'),
            command: s('command'),
            cwd: s('cwd'),
            remoteDeviceName: s('remoteDeviceName'),
            allowSession: data.allowSession === true,
            state: 'waiting',
          },
        ],
      }
    })
    if (state.pageActivity.phase !== 'idle') {
      setPageActivity((prev) => ({
        ...prev,
        phase: 'modifying',
        label: askLabel ? `等待你确认：${askLabel}` : '等待你确认页面操作…',
        updatedAt: Date.now(),
      }))
    }
    return
  }

  if (event === 'confirmed' && s('id')) {
    const askId = s('id')!
    updateLastTurn((last) => ({
      ...last,
      asks: last.asks.map((ask) =>
        ask.id === askId
          ? {
              ...ask,
              state: data.approved ? 'approved' : 'declined',
              scope: (s('scope') as Ask['scope']) || ask.scope,
            }
          : ask,
      ),
    }))
    return
  }

  if (event === 'change' && s('id')) {
    const chId = s('id')!
    const chLabel = s('label') || ''
    const chSubject = s('subject')
    const chHref = s('href')
    updateLastTurn((last) => {
      if (last.changes.some((c) => c.id === chId)) return last
      return {
        ...last,
        changes: [
          ...last.changes,
          { id: chId, label: chLabel, subject: chSubject, href: chHref },
        ],
      }
    })
    clearAuraSettleTimer()
    runHadPageMutation = true
    setPageActivity((prev) => ({
      ...prev,
      phase: 'modifying',
      label: chLabel
        ? chSubject
          ? `已${chLabel}「${chSubject.slice(0, 24)}」`
          : `已${chLabel}`
        : '正在应用页面变更…',
      detail: chSubject || prev.detail,
      mutationSeq: prev.mutationSeq + 1,
      touchedHrefs: chHref
        ? [...new Set([...prev.touchedHrefs.slice(-11), chHref])]
        : prev.touchedHrefs,
      updatedAt: Date.now(),
    }))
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
    updateLastTurn((last) => ({ ...last, usage }))
    return
  }

  if (event === 'error') {
    updateLastTurn((last) => ({ ...last, error: s('message') || '波西米亚出错了' }))
    return
  }

  if (event === 'done' && data.cancelled === true) {
    userStopped = true
    return
  }

  if (event === 'navigate' && /^#\/[\w./:-]*$/.test(s('hash') || '')) {
    window.location.hash = s('hash')!
  }
}

let runEpoch = 0

type AssistantIndicatorSnapshot = {
  busy: boolean
  pendingApprovalCount: number
  deviceName: string
}

let cachedIndicator: AssistantIndicatorSnapshot = {
  busy: false,
  pendingApprovalCount: 0,
  deviceName: '',
}

function getIndicatorSnapshot(): AssistantIndicatorSnapshot {
  const nextBusy = state.busy
  const nextPending = state.pendingApprovalCount
  const nextDevice = state.deviceId ? state.deviceName : ''
  if (
    cachedIndicator.busy !== nextBusy ||
    cachedIndicator.pendingApprovalCount !== nextPending ||
    cachedIndicator.deviceName !== nextDevice
  ) {
    cachedIndicator = {
      busy: nextBusy,
      pendingApprovalCount: nextPending,
      deviceName: nextDevice,
    }
  }
  return cachedIndicator
}

function getPageActivitySnapshot(): PageActivity {
  return state.pageActivity
}

function finalizeRun(started: number, aborted: boolean, expectedEpoch: number, completedRunId?: string) {
  markRunCompleted(completedRunId || state.activeRunId)
  if (expectedEpoch !== runEpoch) return
  const stoppedMsg = lastSendOpts.stoppedText || '已停止回答'
  const noReplyMsg = lastSendOpts.noReplyText || '没有收到回答，请重试'
  const nextInterject = interjectText
  interjectText = ''
  const wasStopped = aborted || userStopped
  userStopped = false
  const hadMutation = runHadPageMutation
  runHadPageMutation = false
  clearAuraSettleTimer()

  setState(
    (prev) => {
      const nextQueue = nextInterject ? [nextInterject, ...prev.queue] : prev.queue
      const nextPageActivity: PageActivity =
        hadMutation && !wasStopped
          ? {
              ...prev.pageActivity,
              phase: 'completed',
              label: prev.pageActivity.pageName
                ? `已更新「${prev.pageActivity.pageName}」`
                : '已完成当前页面更新',
              mutationSeq: prev.pageActivity.mutationSeq + 1,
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
      const updatedLast: Turn = {
        ...last,
        ms: last.ms || Math.max(0, Date.now() - started),
        items: last.items.map((item) => {
          if (item.kind === 'reasoning' || item.kind === 'commentary') {
            return { ...item, state: 'done' as const }
          }
          if (item.kind === 'command' || item.kind === 'file_change' || item.kind === 'tool') {
            return item.state === 'running' ? { ...item, state: 'failed' as const } : item
          }
          return item
        }),
        asks: last.asks.map((ask) =>
          ask.state === 'waiting' || ask.state === 'sending' ? { ...ask, state: 'expired' } : ask,
        ),
        error:
          last.error ||
          (last.answer || last.changes.length || last.items.some((i) => i.kind === 'widget')
            ? undefined
            : wasStopped
              ? stoppedMsg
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

  if (hadMutation && !wasStopped) {
    pageAuraSettleTimer = setTimeout(() => {
      pageAuraSettleTimer = null
      setPageActivity((prev) =>
        prev.phase === 'completed'
          ? { ...IDLE_PAGE_ACTIVITY, mutationSeq: prev.mutationSeq }
          : prev,
      )
    }, 2800)
  }

  // Drain the next queued message even if the user is browsing another page.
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
    .filter((turn) => turn.answer && !turn.error)
    .slice(-8)
    .flatMap((turn) => [
      { role: 'user', text: turn.question },
      { role: 'assistant', text: turn.answer },
    ])

  const started = Date.now()
  const myEpoch = ++runEpoch
  const controller = new AbortController()
  activeController = controller
  runHadPageMutation = false
  clearAuraSettleTimer()

  const activePath = opts.pageContext?.path || location.hash || '#/'
  const isContentPage =
    !activePath.startsWith('#/assistant') && !activePath.startsWith('#/start')
  const wantsPageEdit = isContentPage && PAGE_MODIFY_INTENT_RE.test(question)
  const initialPageActivity: PageActivity = wantsPageEdit
    ? {
        phase: 'inspecting',
        label: opts.pageContext?.name
          ? `正在审视「${opts.pageContext.name}」并准备优化…`
          : '正在审视当前页面并准备调整…',
        pageName: opts.pageContext?.name,
        mutationSeq: state.pageActivity.mutationSeq,
        touchedHrefs: [],
        updatedAt: started,
      }
    : {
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
      let message = '波西米亚暂时不可用（HTTP ' + response.status + '）'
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
    if (!controller.signal.aborted && myEpoch === runEpoch) {
      updateLastTurn((last) => ({
        ...last,
        error: err instanceof Error ? err.message : opts.connectFailedText || '连接波西米亚失败',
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

export function interjectAssistantMessage(api: API, text: string, opts: SendOptions = {}) {
  const trimmed = text.trim()
  if (!trimmed) return
  activeApi = api
  lastSendOpts = opts
  if (!state.busy) {
    void sendAssistantMessage(api, trimmed, opts)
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
    setAsk({
      state: 'waiting',
      problem: err instanceof Error ? err.message : '没有发出去，请再点一次',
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
  // Save current conversation before switching machines; Codex threadIds belong to one host.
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
    }))
  } else {
    setState((prev) => ({
      ...prev,
      busy: false,
      deviceId,
      deviceName,
      modelChoice: '',
      threadId: '',
    }))
  }
}

export function startNewAssistantChat(api?: API) {
  if (state.busy) stopAssistantRun(api)
  runEpoch++
  interjectText = ''
  setState((prev) => ({
    ...prev,
    busy: false,
    queue: [],
    turns: [],
    chatId: newChatID(),
    threadId: '',
    activeRunId: '',
    lastSeq: 0,
  }))
}

export function pickSavedAssistantChat(saved: SavedChat<Turn>, api?: API) {
  if (state.busy) stopAssistantRun(api)
  runEpoch++
  interjectText = ''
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
  }))
}

export function dropSavedAssistantChat(id: string, api?: API) {
  const nextChats = dropChat<Turn>(id)
  if (id === state.chatId) {
    if (state.busy) stopAssistantRun(api)
    runEpoch++
    interjectText = ''
    setState((prev) => ({
      ...prev,
      busy: false,
      chats: nextChats,
      turns: [],
      chatId: newChatID(),
      threadId: '',
      activeRunId: '',
      lastSeq: 0,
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

/* Lightweight hook for TopMenuBar to show when Bohemia is running or waiting for approval in the background. */
export function useAssistantIndicator() {
  return useSyncExternalStore(subscribe, getIndicatorSnapshot, getIndicatorSnapshot)
}

/* Reactive page-manipulation aura & auto-refresh hook for the main viewport. */
export function useAssistantPageActivity(): PageActivity {
  return useSyncExternalStore(subscribe, getPageActivitySnapshot, getPageActivitySnapshot)
}

/* Test-only helper to cleanly isolate unit tests between runs. */
export function resetAssistantStoreForTest(fromStorage = false) {
  runEpoch++
  cachedIndicator = { busy: false, pendingApprovalCount: 0, deviceName: '' }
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
        pageActivity: IDLE_PAGE_ACTIVITY,
      }
  emitNow()
}
