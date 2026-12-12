/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { Icon } from './ui'
import { AssistantWidget } from './AssistantWidgets'
import type {
  Ask,
  CommandItem,
  FileChangeItem,
  PlanItem,
  ReasoningItem,
  TimelineItem,
  TokenUsage,
  ToolItem,
  Turn,
} from './assistant-types'

/*
 * Codex-grade Coding Agent process timeline:
 *   - Live working status bar with elapsed timer & current action
 *   - Execution plan checklist
 *   - Collapsible Reasoning accordion
 *   - Commentary narration between tool/shell steps
 *   - Streaming shell terminal card with cleaned command, exit code, duration & auto-scroll output
 *   - Unified file diff card (+N -M)
 *   - Expandable lgmon / MCP tool call inspector
 *   - Interactive approval cards (once / session / decline)
 *   - Token & model telemetry badge
 */

function formatMs(ms?: number): string {
  if (!ms || ms <= 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function countDiff(diff?: string): { add: number; del: number } {
  if (!diff) return { add: 0, del: 0 }
  let add = 0
  let del = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) add++
    else if (line.startsWith('-') && !line.startsWith('---')) del++
  }
  return { add, del }
}

function prettyJSON(raw?: string): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed[0] === '{' || trimmed[0] === '[') {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2)
    } catch {
      return trimmed
    }
  }
  return trimmed
}

/* ---------- Individual Timeline Blocks ---------- */

function ReasoningBlock({ item }: { item: ReasoningItem }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const [open, setOpen] = useState(false)
  const preview = item.text.replace(/\s+/g, ' ').trim()
  const running = item.state === 'running'
  const hasDetail = preview.length > 0
  return (
    <div className={`ai-ca-reason${open && hasDetail ? ' is-open' : ''}`} data-state={item.state}>
      <button
        type="button"
        className="ai-ca-reason-btn"
        disabled={!hasDetail}
        aria-expanded={hasDetail ? open : undefined}
        onClick={() => hasDetail && setOpen((v) => !v)}
      >
        <span className={`ai-ca-ic${running ? ' is-spin' : ''}`}>
          <Glyph name="sparkle" size={12} />
        </span>
        <span className={`ai-ca-reason-title${running ? ' ai-shimmer' : ''}`}>
          {running
            ? en
              ? 'Thinking…'
              : '正在思考…'
            : hasDetail
              ? en
                ? 'Thought process'
                : '思考过程'
              : en
                ? 'Internal reasoning completed'
                : '已完成内部推理'}
        </span>
        {!open && hasDetail && <span className="ai-ca-reason-preview">{preview}</span>}
        {hasDetail && <Glyph name="chevron" size={12} className="ai-ca-chev" />}
      </button>
      {open && hasDetail && <div className="ai-ca-reason-body">{item.text}</div>}
    </div>
  )
}

function PlanBlock({ item }: { item: PlanItem }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const done = item.steps.filter((s) => s.status === 'completed').length
  const total = item.steps.length
  return (
    <div className="ai-ca-plan" role="region" aria-label={en ? 'Execution plan' : '执行计划'}>
      <div className="ai-ca-plan-head">
        <Glyph name="list" size={13} />
        <b>{en ? 'Plan' : '执行计划'}</b>
        <span className="ai-ca-plan-count">
          {done} / {total}
        </span>
        {item.explanation && <small>{item.explanation}</small>}
      </div>
      <ol className="ai-ca-plan-steps">
        {item.steps.map((step, i) => (
          <li key={i} data-status={step.status}>
            <span className="ai-ca-plan-dot" aria-hidden="true">
              {step.status === 'completed' ? <Glyph name="check" size={10} /> : null}
            </span>
            <span>{step.step}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function CommandBlock({ item }: { item: CommandItem }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const running = item.state === 'running'
  const failed = item.state === 'failed' || (item.exitCode !== undefined && item.exitCode !== 0)
  const [open, setOpen] = useState(running || failed)
  const [copied, setCopied] = useState(false)
  const preRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (running || failed) setOpen(true)
  }, [running, failed])

  useEffect(() => {
    if (running && open && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight
    }
  }, [item.output, running, open])

  const copyCmd = (e: React.MouseEvent) => {
    e.stopPropagation()
    void navigator.clipboard?.writeText(item.displayCommand || item.command).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
  }

  const badgeLabel =
    item.actionKind === 'read'
      ? en
        ? 'Read'
        : '读取'
      : item.actionKind === 'search'
        ? en
          ? 'Search'
          : '搜索'
        : item.actionKind === 'list'
          ? en
            ? 'List'
            : '列举'
          : 'Shell'

  const lines = item.output ? item.output.split('\n').length : 0

  return (
    <div className="ai-ca-cmd" data-state={item.state}>
      <div className="ai-ca-cmd-head">
        <button
          type="button"
          className="ai-ca-cmd-toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="ai-ca-cmd-ic">
            {running ? <i className="ai-spin" /> : <Glyph name="terminal" size={13} />}
          </span>
          <span className="ai-ca-cmd-badge">{badgeLabel}</span>
          <code className="ai-ca-cmd-text" title={item.command}>
            $ {item.displayCommand || item.command}
          </code>
          <span className="ai-ca-cmd-meta">
            {item.durationMs ? <span>{formatMs(item.durationMs)}</span> : null}
            {item.exitCode !== undefined && (
              <span className={`ai-ca-exit ${item.exitCode === 0 ? 'is-ok' : 'is-err'}`}>
                {item.exitCode === 0 ? '0' : `exit ${item.exitCode}`}
              </span>
            )}
            {running && <span className="ai-ca-run-tag">{en ? 'Running' : '执行中'}</span>}
          </span>
          <Glyph name="chevron" size={12} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
        </button>
        <button
          type="button"
          className="ai-ca-mini-btn"
          title={copied ? (en ? 'Copied' : '已复制') : en ? 'Copy command' : '复制命令'}
          aria-label={en ? 'Copy command' : '复制命令'}
          onClick={copyCmd}
        >
          <Glyph name={copied ? 'check' : 'copy'} size={12} />
        </button>
      </div>
      {open && (
        <div className="ai-ca-cmd-body">
          {item.cwd && <div className="ai-ca-cmd-cwd">{item.cwd}</div>}
          {item.output ? (
            <pre ref={preRef} className="ai-ca-console">
              {item.output}
            </pre>
          ) : (
            <div className="ai-ca-console-empty">
              {running
                ? en
                  ? 'Waiting for output…'
                  : '正在等待命令输出…'
                : en
                  ? '(no output)'
                  : '（无标准输出）'}
            </div>
          )}
          {lines > 1 && (
            <div className="ai-ca-cmd-foot">
              <span>{en ? `${lines} lines` : `共 ${lines} 行`}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function FileChangeBlock({ item }: { item: FileChangeItem }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const [openIdx, setOpenIdx] = useState<Record<number, boolean>>({})

  return (
    <div className="ai-ca-files" data-state={item.state}>
      {item.changes.map((fc, idx) => {
        const stats = countDiff(fc.diff)
        const isOpen = !!openIdx[idx]
        const kindTag =
          fc.kind === 'add' ? 'ADD' : fc.kind === 'delete' ? 'DEL' : 'MOD'
        return (
          <div key={fc.path + idx} className="ai-ca-file">
            <button
              type="button"
              className="ai-ca-file-head"
              aria-expanded={isOpen}
              onClick={() => setOpenIdx((prev) => ({ ...prev, [idx]: !prev[idx] }))}
            >
              <span className={`ai-ca-fkind is-${fc.kind}`}>{kindTag}</span>
              <code className="ai-ca-fpath" title={fc.path}>
                {fc.path}
              </code>
              {(stats.add > 0 || stats.del > 0) && (
                <span className="ai-ca-fstats">
                  {stats.add > 0 && <em className="is-add">+{stats.add}</em>}
                  {stats.del > 0 && <em className="is-del">-{stats.del}</em>}
                </span>
              )}
              {fc.diff && <Glyph name="chevron" size={12} className={`ai-ca-chev${isOpen ? ' is-open' : ''}`} />}
            </button>
            {isOpen && fc.diff && (
              <pre className="ai-ca-diff" aria-label={en ? 'File diff' : '文件改动'}>
                {fc.diff.split('\n').map((line, li) => {
                  const cls =
                    line.startsWith('+') && !line.startsWith('+++')
                      ? 'is-add'
                      : line.startsWith('-') && !line.startsWith('---')
                        ? 'is-del'
                        : line.startsWith('@@')
                          ? 'is-hunk'
                          : ''
                  return (
                    <span key={li} className={cls}>
                      {line}
                      {'\n'}
                    </span>
                  )
                })}
              </pre>
            )}
          </div>
        )
      })}
    </div>
  )
}

function ToolBlock({ item }: { item: ToolItem }) {
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const [open, setOpen] = useState(false)
  const hasPayload = !!(item.args || item.output)
  const running = item.state === 'running'
  return (
    <div className="ai-ca-tool" data-state={item.state}>
      <button
        type="button"
        className="ai-ca-tool-head"
        disabled={!hasPayload}
        aria-expanded={hasPayload ? open : undefined}
        onClick={() => hasPayload && setOpen((v) => !v)}
      >
        <span className="ai-ca-tool-ic">
          {running ? (
            <i className="ai-spin" />
          ) : item.state === 'done' ? (
            <Icon name="check" size={13} />
          ) : (
            <Icon name="alert" size={13} />
          )}
        </span>
        <span className={`ai-ca-tool-label${running ? ' ai-shimmer' : ''}`}>
          {item.state === 'declined' && t('aiDeclinedPrefix')}
          {item.state === 'failed' && t('aiFailedPrefix')}
          {item.label}
          {item.detail && <q>{item.detail}</q>}
        </span>
        <span className="ai-ca-tool-meta">
          {item.server && <span className="ai-ca-srv">{item.server}</span>}
          {item.durationMs ? <span>{formatMs(item.durationMs)}</span> : null}
          {hasPayload && <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />}
        </span>
      </button>
      {open && hasPayload && (
        <div className="ai-ca-tool-body">
          {item.args && (
            <div className="ai-ca-tool-sec">
              <small>{en ? 'Arguments' : '调用参数'}</small>
              <pre>{prettyJSON(item.args)}</pre>
            </div>
          )}
          {item.output && (
            <div className="ai-ca-tool-sec">
              <small>{en ? 'Result' : '返回结果'}</small>
              <pre>{prettyJSON(item.output)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ---------- Live Elapsed Timer ---------- */

function LiveTimer({ since }: { since: number }) {
  const [elapsed, setElapsed] = useState(() => Math.max(0, Date.now() - since))
  useEffect(() => {
    const id = window.setInterval(() => setElapsed(Math.max(0, Date.now() - since)), 200)
    return () => window.clearInterval(id)
  }, [since])
  return <span className="ai-ca-timer">{(elapsed / 1000).toFixed(1)}s</span>
}

/* ---------- Main Timeline Component ---------- */

export function AgentTimeline({
  turn,
  live,
  onActionPrompt,
  onNavigate,
}: {
  turn: Turn
  live: boolean
  onActionPrompt?: (prompt: string) => void
  onNavigate?: () => void
}) {
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const [expanded, setExpanded] = useState(false)

  const rawTraceItems = turn.items.filter((item) => item.kind !== 'widget')
  // Omit redundant empty completed reasoning rows when other concrete steps exist, so traces stay crisp.
  const hasConcreteSteps = rawTraceItems.some((item) => item.kind !== 'reasoning')
  const traceItems = rawTraceItems.filter((item, idx, arr) => {
    if (item.kind !== 'reasoning' || item.state === 'running' || item.text.trim() !== '') return true
    if (hasConcreteSteps) return false
    // Collapse consecutive empty reasoning items into one quiet row.
    const prev = arr[idx - 1]
    return !(prev && prev.kind === 'reasoning' && prev.state === 'done' && prev.text.trim() === '')
  })
  const widgetItems = turn.items.filter((item): item is Extract<TimelineItem, { kind: 'widget' }> => item.kind === 'widget')

  const waitingAsk = turn.asks.find((a) => a.state === 'waiting')
  const runningCmd = [...traceItems].reverse().find((it): it is CommandItem => it.kind === 'command' && it.state === 'running')
  const runningTool = [...traceItems].reverse().find((it): it is ToolItem => it.kind === 'tool' && it.state === 'running')
  const runningReason = [...traceItems].reverse().find((it): it is ReasoningItem => it.kind === 'reasoning' && it.state === 'running')

  // Summary counts for the post-completion collapsed Codex pill
  const toolItems = traceItems.filter((it): it is ToolItem => it.kind === 'tool')
  const cmdItems = traceItems.filter((it): it is CommandItem => it.kind === 'command')
  const fileItems = traceItems.filter((it): it is FileChangeItem => it.kind === 'file_change')
  const reasonItems = traceItems.filter((it): it is ReasoningItem => it.kind === 'reasoning')

  const looked = toolItems.filter((s) => !s.change && s.state !== 'declined').length
  const changed = toolItems.filter((s) => s.change && s.state === 'done').length
  const failedCount =
    toolItems.filter((s) => s.state === 'failed').length +
    cmdItems.filter((c) => c.state === 'failed' || (c.exitCode !== undefined && c.exitCode !== 0)).length

  const summaryParts: string[] = []
  if (looked) summaryParts.push(t('aiCheckedCount', { count: looked }))
  if (changed) summaryParts.push(t('aiChangedCount', { count: changed }))
  if (cmdItems.length) summaryParts.push(en ? `${cmdItems.length} cmd` : `运行 ${cmdItems.length} 条命令`)
  if (fileItems.length) summaryParts.push(en ? `${fileItems.length} edit` : `改动 ${fileItems.length} 处文件`)
  if (reasonItems.length && summaryParts.length === 0) summaryParts.push(en ? 'Reasoned' : '已思考')
  if (failedCount) summaryParts.push(t('aiFailedCount', { count: failedCount }))
  if (turn.ms && turn.ms >= 1000) summaryParts.push(t('aiSec', { n: Math.round(turn.ms / 1000) }))

  const renderItem = (item: TimelineItem) => {
    switch (item.kind) {
      case 'plan':
        return <PlanBlock key={item.id} item={item} />
      case 'reasoning':
        return <ReasoningBlock key={item.id} item={item} />
      case 'commentary':
        return (
          <div key={item.id} className="ai-ca-commentary">
            <span className="ai-ca-commentary-dot" aria-hidden="true" />
            <span>{item.text}</span>
          </div>
        )
      case 'command':
        return <CommandBlock key={item.id} item={item} />
      case 'file_change':
        return <FileChangeBlock key={item.id} item={item} />
      case 'tool':
        return <ToolBlock key={item.id} item={item} />
      default:
        return null
    }
  }

  const liveHeadline = waitingAsk
    ? t('aiWaitingConfirm')
    : runningCmd
      ? (en ? 'Running: ' : '正在执行命令：') + (runningCmd.displayCommand || runningCmd.command)
      : runningTool
        ? (en ? 'Calling: ' : '正在调用：') + runningTool.label
        : runningReason
          ? en
            ? 'Thinking…'
            : '正在思考…'
          : t('aiThinking')

  return (
    <>
      {live ? (
        <div className="ai-ca-live" aria-live="polite">
          <div className="ai-ca-working">
            <i className="ai-ca-pulse" aria-hidden="true" />
            <span className="ai-ca-working-text ai-shimmer">{liveHeadline}</span>
            {turn.meta?.model && <span className="ai-ca-meta-chip">{turn.meta.model}</span>}
            <LiveTimer since={turn.at} />
          </div>
          {traceItems.length > 0 && <div className="ai-ca-stream">{traceItems.map(renderItem)}</div>}
          {!turn.answer && traceItems.length === 0 && !turn.asks.length && (
            <div className="ai-skel" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
          )}
        </div>
      ) : traceItems.length > 0 ? (
        <div className={'ai-fold' + (expanded ? ' open' : '')} data-warn={failedCount ? '' : undefined}>
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            <Icon name={failedCount ? 'alert' : 'check'} size={13} />
            <span>
              {(summaryParts.length ? summaryParts : [en ? 'Execution trace' : '执行过程']).map((part, i) => (
                <span key={i}>
                  {i > 0 && <i>·</i>}
                  {part}
                </span>
              ))}
            </span>
            <Icon name="chevron" size={12} />
          </button>
          {expanded && <div className="ai-ca-stream is-folded">{traceItems.map(renderItem)}</div>}
        </div>
      ) : null}

      {widgetItems.length > 0 && (
        <div className="ai-w-stack">
          {widgetItems.map((item) => (
            <AssistantWidget
              key={item.id}
              widget={item.widget}
              onActionPrompt={onActionPrompt}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}
    </>
  )
}

/* ---------- Upgraded Interactive Approval Card ---------- */

export function ApprovalCard({
  ask,
  answer,
}: {
  ask: Ask
  answer: (approve: boolean, scope?: 'once' | 'session') => void
}) {
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const waiting = ask.state === 'waiting'
  const sending = ask.state === 'sending'
  const isCodexNative = ask.kind === 'command' || ask.kind === 'file_change' || ask.kind === 'permissions'

  return (
    <div
      className={`ai-ask${isCodexNative ? ' is-codex' : ''}`}
      data-state={ask.state}
      role="group"
      aria-label={t('aiConfirmNeeded', { label: ask.label })}
    >
      <div className="ai-ask-h">
        <span className="ai-ask-ic">
          {ask.kind === 'command' ? (
            <Glyph name="terminal" size={15} />
          ) : ask.kind === 'file_change' ? (
            <Glyph name="edit" size={15} />
          ) : (
            <Icon name="alert" size={16} />
          )}
        </span>
        <div>
          <b>{ask.label}</b>
          {ask.subject && <q>{ask.subject}</q>}
        </div>
      </div>
      {ask.command && (
        <pre className="ai-ask-cmd">
          <code>$ {ask.command}</code>
          {ask.cwd && <small className="ai-ask-cwd">{ask.cwd}</small>}
        </pre>
      )}
      {ask.consequence && <p>{ask.consequence}</p>}
      {ask.problem && <p className="ai-ask-problem">{ask.problem}</p>}
      <div className="ai-ask-b">
        {waiting || sending ? (
          <>
            <button type="button" className="ai-ask-no" disabled={sending} onClick={() => answer(false)}>
              {isCodexNative ? (en ? 'Decline' : '拒绝') : t('cancel')}
            </button>
            {ask.allowSession && (
              <button
                type="button"
                className="ai-ask-session"
                disabled={sending}
                onClick={() => answer(true, 'session')}
              >
                {en ? 'Allow for session' : '本次对话允许'}
              </button>
            )}
            <button
              type="button"
              className="ai-ask-yes"
              disabled={sending}
              onClick={() => answer(true, 'once')}
            >
              {isCodexNative
                ? en
                  ? 'Allow once'
                  : '允许本次'
                : t('aiConfirmAction', { label: ask.label })}
            </button>
          </>
        ) : (
          <span className="ai-ask-done">
            {ask.state === 'approved'
              ? ask.scope === 'session'
                ? en
                  ? 'Allowed for session'
                  : '已允许（本次对话）'
                : t('aiConfirmed')
              : ask.state === 'declined'
                ? t('aiDeclined')
                : t('aiExpired')}
          </span>
        )}
      </div>
    </div>
  )
}

/* ---------- Token & Model Telemetry Line ---------- */

export function UsageTelemetry({
  usage,
  meta,
  ms,
}: {
  usage?: TokenUsage
  meta?: Turn['meta']
  ms?: number
}) {
  if (!usage && !meta?.model && !ms) return null
  const pct =
    usage && usage.contextWindow && usage.contextWindow > 0
      ? Math.min(100, Math.round((usage.totalTokens / usage.contextWindow) * 100))
      : undefined
  const parts: string[] = []
  if (meta?.model) parts.push(meta.model + (meta.effort ? ` · ${meta.effort}` : ''))
  if (usage && usage.totalTokens > 0) {
    parts.push(`${formatTokens(usage.totalTokens)} tok${pct !== undefined ? ` (${pct}%)` : ''}`)
  }
  if (ms && ms >= 100) parts.push(formatMs(ms))
  if (parts.length === 0) return null
  return <span className="ai-ca-telemetry">{parts.join(' · ')}</span>
}
