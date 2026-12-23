/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { safeTruncateTerminalTail, translateAssistant } from './assistant-ansi'
import { readActiveClientLocale } from './i18n'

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
  startedAt?: number
  durationMs?: number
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
  startedAt?: number
  durationMs?: number
  state: 'running' | 'done' | 'failed' | 'declined' | 'stopped'
}

export type FileChangeEntry = {
  path: string
  kind: 'add' | 'update' | 'delete' | 'rename' | string
  movePath?: string
  diff?: string
}

export type FileChangeItem = {
  kind: 'file_change'
  id: string
  changes: FileChangeEntry[]
  state: 'running' | 'done' | 'failed' | 'declined' | 'stopped'
}

export type PlanStep = {
  step: string
  status: 'pending' | 'inProgress' | 'in_progress' | 'completed' | 'failed' | 'skipped' | string
}

export type PlanItem = {
  kind: 'plan'
  id: string
  explanation?: string
  steps: PlanStep[]
  version?: number
  updatedAt?: number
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
  startedAt?: number
  durationMs?: number
  change?: boolean
  server?: string
  source?: string
  category?: string
  state: 'running' | 'done' | 'failed' | 'declined' | 'stopped'
}

export type SteerItem = {
  kind: 'steer'
  id: string
  text: string
  at: number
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
  | SteerItem
  | WidgetItem

export type Change = {
  id: string
  tool?: string
  label: string
  subject?: string
  href?: string
}

export type Ask = {
  id: string
  kind?: 'tool' | 'command' | 'file_change' | 'permissions'
  toolName?: string
  label: string
  subject?: string
  consequence?: string
  command?: string
  cwd?: string
  arguments?: Record<string, unknown>
  files?: string[]
  remoteDeviceName?: string
  allowSession?: boolean
  scope?: 'once' | 'session'
  createdAt?: number
  state: 'waiting' | 'sending' | 'approved' | 'declined' | 'expired'
  problem?: string
}

export type QuestionOption = {
  label: string
  description?: string
}

export type QuestionPrompt = {
  id: string
  header?: string
  question: string
  options?: QuestionOption[]
  multiSelect?: boolean
  allowOther?: boolean
  isSecret?: boolean
}

export type UserQuestion = {
  id: string
  call?: string
  title?: string
  source?: 'codex' | 'tool'
  questions: QuestionPrompt[]
  remoteDeviceName?: string
  createdAt?: number
  expiresAt?: number
  state: 'waiting' | 'sending' | 'answered' | 'cancelled' | 'expired'
  answers?: Record<string, string[]>
  redacted?: boolean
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
  questions?: UserQuestion[]
  usage?: TokenUsage
  meta?: TurnMeta
  deviceId?: string
  deviceName?: string
  error?: string
  stopped?: boolean
  continuedByFollowUp?: boolean
  recovered?: boolean
  firstTokenAt?: number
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
        return { ...item, state: item.state === 'running' ? ('stopped' as const) : item.state }
      }
      return item
    })
  } else if (Array.isArray(value.steps)) {
    items = (value.steps as Record<string, unknown>[]).map((step, idx) => ({
      kind: 'tool',
      id: typeof step.id === 'string' ? step.id : 'legacy-' + idx,
      name: typeof step.name === 'string' ? step.name : 'tool',
      label: typeof step.label === 'string' ? step.label : translateAssistant(readActiveClientLocale(), 'as_toolCall'),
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
  const questions = Array.isArray(value.questions)
    ? (value.questions as UserQuestion[])
        .filter((q) => q && typeof q.id === 'string' && Array.isArray(q.questions))
        .map((q) => (q.state === 'waiting' || q.state === 'sending' ? { ...q, state: 'expired' as const } : q))
    : []
  return {
    question: value.question,
    answer: value.answer,
    items,
    changes,
    asks,
    questions: questions.length > 0 ? questions : undefined,
    usage: value.usage as TokenUsage | undefined,
    meta: value.meta as TurnMeta | undefined,
    deviceId: typeof value.deviceId === 'string' ? value.deviceId : undefined,
    deviceName: typeof value.deviceName === 'string' ? value.deviceName : undefined,
    error: typeof value.error === 'string' ? value.error : undefined,
    stopped: value.stopped === true ? true : undefined,
    continuedByFollowUp: value.continuedByFollowUp === true ? true : undefined,
    recovered: value.recovered === true ? true : undefined,
    firstTokenAt: typeof value.firstTokenAt === 'number' ? value.firstTokenAt : undefined,
    at: typeof value.at === 'number' ? value.at : 0,
    ms: typeof value.ms === 'number' ? value.ms : undefined,
  }
}

/* Strip giant terminal outputs, diffs, reasoning blobs, and tool payloads before storage so history never hits quota. */
export function compactTurnForStorage(turn: Turn): Turn {
  return {
    ...turn,
    questions: turn.questions?.map((q) => {
      if (!q.answers) return q
      const secretIds = new Set(q.questions.filter((item) => item.isSecret).map((item) => item.id))
      if (secretIds.size === 0) return q
      const safeAnswers: Record<string, string[]> = {}
      for (const [qid, vals] of Object.entries(q.answers)) {
        safeAnswers[qid] = secretIds.has(qid) ? ['••••••'] : vals
      }
      return { ...q, answers: safeAnswers, redacted: true }
    }),
    items: turn.items.map((item) => {
      if (item.kind === 'reasoning' && item.text.length > 6000) {
        return { ...item, text: item.text.slice(0, 6000) + '\n…' }
      }
      if (item.kind === 'command' && item.output.length > 4000) {
        return { ...item, output: safeTruncateTerminalTail(item.output, 4000) }
      }
      if (item.kind === 'file_change') {
        return {
          ...item,
          changes: item.changes.slice(0, 16).map((ch) =>
            ch.diff && ch.diff.length > 5000 ? { ...ch, diff: ch.diff.slice(0, 5000) + '\n…' } : ch,
          ),
        }
      }
      if (item.kind === 'tool') {
        const nextArgs = item.args && item.args.length > 1500 ? item.args.slice(0, 1500) + '…' : item.args
        const nextOut = item.output && item.output.length > 2200 ? item.output.slice(0, 2200) + '…' : item.output
        if (nextArgs !== item.args || nextOut !== item.output) {
          return { ...item, args: nextArgs, output: nextOut }
        }
      }
      return item
    }),
  }
}
