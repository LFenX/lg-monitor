/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/*
 * Structured timeline & bespoke widget types for 波西米亚's Codex-powered Coding Agent UI.
 */

export type WidgetKind = 'services' | 'processes' | 'alerts' | 'devices' | 'query' | 'receipt'

export type WidgetPayload = {
  id: string
  kind: WidgetKind
  source?: 'auto' | 'explicit'
  deviceId?: string
  title: string
  subtitle?: string
  data: Record<string, unknown>
}

export type ReasoningItem = {
  kind: 'reasoning'
  id: string
  text: string
  state: 'running' | 'done'
}

export type CommentaryItem = {
  kind: 'commentary'
  id: string
  text: string
  state: 'running' | 'done'
}

export type CommandItem = {
  kind: 'command'
  id: string
  command: string
  displayCommand: string
  actionKind?: string
  cwd?: string
  output: string
  exitCode?: number
  durationMs?: number
  state: 'running' | 'done' | 'failed' | 'declined'
}

export type FileChangeEntry = {
  path: string
  kind: 'add' | 'update' | 'delete' | string
  diff?: string
}

export type FileChangeItem = {
  kind: 'file_change'
  id: string
  changes: FileChangeEntry[]
  state: 'running' | 'done' | 'failed' | 'declined'
}

export type PlanStep = {
  step: string
  status: 'pending' | 'inProgress' | 'completed' | string
}

export type PlanItem = {
  kind: 'plan'
  id: string
  explanation?: string
  steps: PlanStep[]
}

export type ToolItem = {
  kind: 'tool'
  id: string
  name: string
  label: string
  detail?: string
  stat?: string
  args?: string
  output?: string
  durationMs?: number
  change?: boolean
  server?: string
  state: 'running' | 'done' | 'failed' | 'declined'
}

export type WidgetItem = {
  kind: 'widget'
  id: string
  widget: WidgetPayload
}

export type TimelineItem =
  | ReasoningItem
  | CommentaryItem
  | CommandItem
  | FileChangeItem
  | PlanItem
  | ToolItem
  | WidgetItem

export type Change = {
  id: string
  label: string
  subject?: string
  href?: string
}

export type Ask = {
  id: string
  kind?: 'tool' | 'command' | 'file_change' | 'permissions'
  label: string
  subject?: string
  consequence?: string
  command?: string
  cwd?: string
  remoteDeviceName?: string
  allowSession?: boolean
  scope?: 'once' | 'session'
  state: 'waiting' | 'sending' | 'approved' | 'declined' | 'expired'
  problem?: string
}

export type TokenUsage = {
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
  contextWindow?: number
}

export type TurnMeta = {
  threadId?: string
  version?: string
  model?: string
  effort?: string
  sandbox?: string
  approvalPolicy?: string
  remoteDeviceId?: string
  remoteDeviceName?: string
  jobId?: string
}

export type Turn = {
  question: string
  answer: string
  items: TimelineItem[]
  changes: Change[]
  asks: Ask[]
  usage?: TokenUsage
  meta?: TurnMeta
  deviceId?: string
  deviceName?: string
  error?: string
  at: number
  ms?: number
}

/* Safely migrate legacy saved turns (which used `steps` instead of `items`) without throwing. */
export function normalizeTurn(raw: unknown): Turn | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.question !== 'string' || typeof value.answer !== 'string') return null
  let items: TimelineItem[] = []
  if (Array.isArray(value.items)) {
    items = (value.items as TimelineItem[]).map((item) => {
      if (item.kind === 'reasoning' || item.kind === 'commentary') {
        return { ...item, state: 'done' as const }
      }
      if (item.kind === 'command' || item.kind === 'file_change' || item.kind === 'tool') {
        return { ...item, state: item.state === 'running' ? ('failed' as const) : item.state }
      }
      return item
    })
  } else if (Array.isArray(value.steps)) {
    items = (value.steps as Record<string, unknown>[]).map((step, idx) => ({
      kind: 'tool',
      id: typeof step.id === 'string' ? step.id : 'legacy-' + idx,
      name: typeof step.name === 'string' ? step.name : 'tool',
      label: typeof step.label === 'string' ? step.label : '工具调用',
      detail: typeof step.detail === 'string' ? step.detail : undefined,
      change: step.change === true,
      state: step.state === 'running' ? 'failed' : ((step.state as ToolItem['state']) || 'done'),
    }))
  }
  const changes = Array.isArray(value.changes) ? (value.changes as Change[]) : []
  const asks = Array.isArray(value.asks)
    ? (value.asks as Ask[]).map((ask) =>
        ask.state === 'waiting' || ask.state === 'sending' ? { ...ask, state: 'expired' as const } : ask,
      )
    : []
  return {
    question: value.question,
    answer: value.answer,
    items,
    changes,
    asks,
    usage: value.usage as TokenUsage | undefined,
    meta: value.meta as TurnMeta | undefined,
    deviceId: typeof value.deviceId === 'string' ? value.deviceId : undefined,
    deviceName: typeof value.deviceName === 'string' ? value.deviceName : undefined,
    error: typeof value.error === 'string' ? value.error : undefined,
    at: typeof value.at === 'number' ? value.at : 0,
    ms: typeof value.ms === 'number' ? value.ms : undefined,
  }
}

/* Strip giant terminal outputs/diffs before storing in localStorage so history never hits quota. */
export function compactTurnForStorage(turn: Turn): Turn {
  return {
    ...turn,
    items: turn.items.map((item) => {
      if (item.kind === 'command' && item.output.length > 4000) {
        return { ...item, output: item.output.slice(-4000) }
      }
      if (item.kind === 'tool' && item.output && item.output.length > 2000) {
        return { ...item, output: item.output.slice(0, 2000) + '…' }
      }
      return item
    }),
  }
}
