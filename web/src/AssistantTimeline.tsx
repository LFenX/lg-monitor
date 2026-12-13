/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useRef, useState } from 'react'
import { copyText } from './export'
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
 * Codex-inspired hairline process rail with lgmon warm telemetry polish:
 *   - Borderless vertical hairline rail (no stacked nested card clutter)
 *   - Codex-style reasoning summaries extracted live from **Heading** markers or first sentence
 *   - Smart 1-line command headlines; auto-collapses once exit 0, click to inspect full command & stdout
 *   - Approval cards put the human reason first, never duplicate commands, cap tall scripts behind a
 *     toggle, and auto-collapse into a single quiet rail line immediately after answering
 *   - Entire execution process auto-collapses into one concise summary toggle once the turn finishes
 */

function formatMs(ms?: number): string {
  if (!ms || ms <= 0) return ''
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
}

/* Codex-style calm elapsed duration summary for the collapsed process pill. */
export function formatWorkedDuration(ms: number | undefined, en: boolean): string {
  if (!ms || ms <= 0) return en ? 'View process' : '查看执行过程'
  if (ms < 1000) return en ? 'Worked for <1s' : '用时不到 1 秒'
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return en ? `Worked for ${totalSec}s` : `用时 ${totalSec} 秒`
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (sec === 0) return en ? `Worked for ${min}m` : `用时 ${min} 分`
  return en ? `Worked for ${min}m ${sec}s` : `用时 ${min} 分 ${sec} 秒`
}

const MAX_COLORED_LINES = 400

function classifyTerminalLine(line: string): string {
  const trimmed = line.trim()
  if (!trimmed) return ''
  if (/^##\s+/.test(trimmed)) return 'is-branch'
  if (/^@@\s+.*@@/.test(trimmed)) return 'is-hunk'
  if (/^\+(?!\+\+)/.test(line) || /^(?:A|AM)\s+/.test(line)) return 'is-add'
  if (/^-(?!--)/.test(line) || /^D\s+/.test(line)) return 'is-del'
  if (/^\?\?\s+/.test(line) || /^\s*M\s+/.test(line) || /^MM\s+/.test(line)) return 'is-mod'
  if (/^[-=─━\s]{6,}$/.test(trimmed)) return 'is-sep'
  if (
    /^(?:fatal|error|err):/i.test(trimmed) ||
    /\b(?:ERROR|FATAL|EXCEPTION|FAILED|FAIL|DENIED|REFUSED|CRITICAL|PANIC|TIMEOUT)\b/.test(trimmed)
  ) {
    return 'is-err'
  }
  if (/^(?:warn|warning):/i.test(trimmed) || /\b(?:WARN|WARNING|DEPRECATED|SKIPPED)\b/.test(trimmed)) {
    return 'is-warn'
  }
  if (/\b(?:PASS|PASSED|SUCCESS|OK|READY|HEALTHY|LISTENING|RUNNING|CONNECTED|200\s+OK)\b/.test(trimmed)) {
    return 'is-ok'
  }
  return ''
}

function renderTerminalValue(val: string) {
  const trimmed = val.trim()
  if (!trimmed) return val
  if (/^(?:true|running|up|ok|healthy|listening|connected|active|pass|passed)$/i.test(trimmed)) {
    return <span className="ai-tl-ok">{val}</span>
  }
  if (/^(?:false|stopped|down|error|failed|dead|exited|inactive)$/i.test(trimmed)) {
    return <span className="ai-tl-err">{val}</span>
  }
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return <span className="ai-tl-url">{val}</span>
  }
  if (/^(?:[A-Za-z]:\\|\\\\|\/[\w.-]+\/)/.test(trimmed)) {
    return <span className="ai-tl-path">{val}</span>
  }
  if (/^\d{4}[-/]\d{2}[-/]\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/.test(trimmed) || /^\d+(?:\.\d+)?(?:\s*(?:ms|s|m|%|KB|MB|GB|B))?$/i.test(trimmed)) {
    return <span className="ai-tl-num">{val}</span>
  }
  return <span className="ai-tl-val">{val}</span>
}

function renderTerminalLine(line: string, idx: number) {
  const cls = classifyTerminalLine(line)
  if (cls) {
    return (
      <span key={idx} className={`ai-tl ${cls}`}>
        {line}
        {'\n'}
      </span>
    )
  }

  // Git log lines: "a1b2c3d 2026-12-12 ... subject"
  const gitLog = /^([0-9a-f]{7,40})(\s+)(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2}(?:\s*[+-]\d{4})?)?)(\s+)(.*)$/.exec(line)
  if (gitLog) {
    return (
      <span key={idx} className="ai-tl">
        <span className="ai-tl-hash">{gitLog[1]}</span>
        {gitLog[2]}
        <span className="ai-tl-num">{gitLog[3]}</span>
        {gitLog[4]}
        <span className="ai-tl-val">{gitLog[5]}</span>
        {'\n'}
      </span>
    )
  }

  // PowerShell Format-List / YAML-style "Key : Value" lines
  const kv = /^(\s*)([A-Za-z_][\w.-]{0,36})(\s*:\s*)(.*)$/.exec(line)
  if (kv && !/^https?$/i.test(kv[2])) {
    return (
      <span key={idx} className="ai-tl">
        {kv[1]}
        <span className="ai-tl-key">{kv[2]}</span>
        <span className="ai-tl-punct">{kv[3]}</span>
        {renderTerminalValue(kv[4])}
        {'\n'}
      </span>
    )
  }

  // Standalone directory or file path lines
  if (/^\s*(?:[A-Za-z]:\\|\\\\)/.test(line)) {
    return (
      <span key={idx} className="ai-tl is-path">
        {line}
        {'\n'}
      </span>
    )
  }

  return (
    <span key={idx} className="ai-tl">
      {line}
      {'\n'}
    </span>
  )
}

function ColoredTerminalOutput({ output }: { output: string }) {
  const { head, tail } = useMemo(() => {
    const clean = output.replace(/\r\n/g, '\n')
    const allLines = clean.split('\n')
    if (allLines.length <= MAX_COLORED_LINES) {
      return { head: allLines, tail: '' }
    }
    return {
      head: allLines.slice(0, MAX_COLORED_LINES),
      tail: allLines.slice(MAX_COLORED_LINES).join('\n'),
    }
  }, [output])

  return (
    <>
      {head.map(renderTerminalLine)}
      {tail ? <span className="ai-tl">{tail}</span> : null}
    </>
  )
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

function clipText(raw: string, max = 56): string {
  const clean = raw.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return clean.slice(0, max).trimEnd() + '…'
}

/* Render lightweight inline `code` pills inside hairline rail commentary & reasoning text. */
function InlineCodeText({ text }: { text: string }) {
  if (!text.includes('`')) return <>{text}</>
  const parts = text.split(/(`[^`\n]+`)/g)
  return (
    <>
      {parts.map((part, i) =>
        part.length >= 2 && part.startsWith('`') && part.endsWith('`') ? (
          <code key={i} className="ai-inline-code">
            {part.slice(1, -1)}
          </code>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  )
}

function stripHeadingMarkdown(raw: string): string {
  return raw
    .replace(/[`*_~]+/g, '')
    .replace(/^[-*#>\s]+/, '')
    .replace(/[:：。]+$/, '')
    .trim()
}

export type ReasoningSection = {
  title: string
  body: string
}

/*
 * Parse Codex reasoning summary text into Codex-style titled sections and a scannable headline.
 * Codex app-server emits reasoning summaries with **Bold Headline** paragraphs; when plain prose
 * arrives without bold markers, synthesize a crisp single-line summary from the opening clause.
 */
export function parseReasoningSummary(rawText: string): {
  headline: string
  sections: ReasoningSection[]
  hasDetail: boolean
} {
  const raw = rawText.trim()
  if (!raw) return { headline: '', sections: [], hasDetail: false }

  const sections: ReasoningSection[] = []
  const headingRe = /\*\*([^*\n]{2,140})\*\*/g
  const matches = Array.from(raw.matchAll(headingRe))

  if (matches.length > 0) {
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i]
      const title = stripHeadingMarkdown(m[1])
      const start = (m.index ?? 0) + m[0].length
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? raw.length) : raw.length
      const body = raw.slice(start, end).trim()
      if (title) sections.push({ title, body })
    }
    const latest = sections[sections.length - 1]
    return {
      headline: clipText(latest?.title || sections[0].title, 64),
      sections,
      hasDetail: sections.some((s) => s.body.length > 0) || sections.length > 1,
    }
  }

  // Fallback when reasoning has no **Bold** markers: check for "短标题：说明" or first sentence.
  const firstLine = raw.split(/\n+/)[0].replace(/^[-*#>\s]+/, '').trim()
  const colonIdx = firstLine.search(/[：:]/)
  if (colonIdx >= 2 && colonIdx <= 28) {
    const title = stripHeadingMarkdown(firstLine.slice(0, colonIdx))
    if (title) {
      return {
        headline: clipText(title, 52),
        sections: [{ title, body: raw.slice(colonIdx + 1).trim() }],
        hasDetail: raw.length > title.length + 4,
      }
    }
  }
  const sentence = stripHeadingMarkdown(firstLine.split(/(?<=[。！？.!?])\s*/)[0] || firstLine)
  const headline = clipText(sentence, 52)
  return {
    headline,
    sections: [{ title: '', body: raw }],
    hasDetail: raw.length > headline.length + 6 || raw.includes('\n'),
  }
}

/*
 * Extract the freshest single-line thought from an active Codex reasoning stream:
 * prefers the latest **Bold Heading** (so multi-paragraph deep reasoning tracks the
 * model's current step rather than staying stuck on paragraph 1), falling back to
 * the latest non-empty streaming prose line.
 */
export function extractLiveThought(rawText: string): string {
  const raw = rawText.trim()
  if (!raw) return ''
  const parsed = parseReasoningSummary(raw)
  if (parsed.sections.length > 0 && parsed.sections.some((s) => s.title)) {
    const titled = parsed.sections.filter((s) => s.title)
    const latest = titled[titled.length - 1]
    const bodyLines = latest.body
      .split(/\r?\n/)
      .map((l) => stripHeadingMarkdown(l))
      .filter((l) => l.length > 2)
    const tail = bodyLines.length > 0 ? bodyLines[bodyLines.length - 1] : ''
    if (tail && tail !== latest.title) {
      return clipText(`${latest.title} · ${tail}`, 78)
    }
    return clipText(latest.title, 78)
  }
  const lines = raw
    .split(/\r?\n/)
    .map((l) => stripHeadingMarkdown(l))
    .filter((l) => l.length > 1)
  if (lines.length > 0) {
    return clipText(lines[lines.length - 1], 78)
  }
  return clipText(parsed.headline, 78)
}

export type LiveThinkingState = {
  kind: 'waiting' | 'action' | 'thinking' | 'writing' | 'status'
  tag?: string
  text: string
  thoughtText?: string
}

/*
 * Build strictly grounded, 1-line live execution/thinking state from what the agent is actually
 * doing right now — never random or off-topic filler.
 */
export function deriveLiveThinkingState(
  turn: Turn,
  waitingAsk: Ask | undefined,
  runningCmd: CommandItem | undefined,
  runningTool: ToolItem | undefined,
  runningReason: ReasoningItem | undefined,
  en: boolean,
  waitingFallback: string,
): LiveThinkingState {
  if (waitingAsk) {
    const label = waitingAsk.label ? clipText(waitingAsk.label, 38) : ''
    return {
      kind: 'waiting',
      text: label ? (en ? `Waiting for approval: ${label}` : `等待确认：${label}`) : waitingFallback,
    }
  }
  if (runningCmd) {
    const one = summarizeCommand(runningCmd.displayCommand || runningCmd.command, en).oneLine
    return {
      kind: 'action',
      text: one
        ? en
          ? `Running: ${clipText(one, 48)}`
          : `正在执行：${clipText(one, 42)}`
        : en
          ? 'Running command…'
          : '正在执行命令…',
    }
  }
  if (runningTool) {
    const detail = runningTool.detail ? `「${clipText(runningTool.detail, 24)}」` : ''
    return {
      kind: 'action',
      text: en ? `${runningTool.label}${detail}…` : `正在${runningTool.label}${detail}…`,
    }
  }

  // Once final response text is streaming (and no tool/command is running), state that accurately
  // instead of lingering on an earlier reasoning block or duplicating a blinking cursor below text.
  if (turn.answer.trim()) {
    return {
      kind: 'writing',
      text: en ? 'Writing response…' : '正在输出回复…',
    }
  }

  // Real live reasoning stream (active running reasoning with text, or freshest reasoning before answer starts).
  const activeThoughtItem =
    (runningReason && runningReason.text.trim() ? runningReason : undefined) ||
    (() => {
      const lastNonWidget = [...turn.items].reverse().find((it) => it.kind !== 'widget')
      return lastNonWidget && lastNonWidget.kind === 'reasoning' && lastNonWidget.text.trim()
        ? lastNonWidget
        : undefined
    })()

  if (activeThoughtItem) {
    const line = extractLiveThought(activeThoughtItem.text)
    if (line) {
      return {
        kind: 'thinking',
        tag: en ? 'Thinking' : '思考',
        text: line,
        thoughtText: activeThoughtItem.text,
      }
    }
  }

  // If Codex emitted a live execution plan with an in-progress step, show that exact step.
  const activePlan = [...turn.items].reverse().find((it): it is PlanItem => it.kind === 'plan')
  const currentStep = activePlan?.steps.find((s) => s.status === 'inProgress' || s.status === 'in_progress')
  if (currentStep?.step) {
    return {
      kind: 'status',
      text: en ? `Step: ${clipText(currentStep.step, 46)}` : `当前步骤：${clipText(currentStep.step, 40)}`,
    }
  }

  // If a reasoning block is running with hidden/encrypted summary text (empty string), be accurate.
  if (runningReason) {
    return {
      kind: 'thinking',
      tag: en ? 'Thinking' : '思考',
      text: en ? 'Reasoning through next step…' : '正在推演下一步分析方案…',
    }
  }

  // Otherwise derive a factual status strictly from the agent's latest concrete step in this turn.
  const latestItem = [...turn.items].reverse().find((it) => it.kind !== 'reasoning')
  if (latestItem) {
    if (latestItem.kind === 'command') {
      const cmdCount = turn.items.filter((it) => it.kind === 'command').length
      return {
        kind: 'status',
        text: en
          ? cmdCount > 1
            ? `Analyzed ${cmdCount} commands — synthesizing next step…`
            : 'Analyzing command output…'
          : cmdCount > 1
            ? `已完成 ${cmdCount} 条命令，正在分析输出并规划下一步…`
            : '已执行命令，正在分析输出结果…',
      }
    }
    if (latestItem.kind === 'tool') {
      const detail = latestItem.detail ? `「${clipText(latestItem.detail, 20)}」` : ''
      if (latestItem.change) {
        return {
          kind: 'status',
          text: en
            ? `Applied ${latestItem.label}${detail} — verifying result…`
            : `已完成${latestItem.label}${detail}，正在核验结果…`,
        }
      }
      return {
        kind: 'status',
        text: en
          ? `Reviewed ${latestItem.label}${detail} — continuing analysis…`
          : `已${latestItem.label}${detail}，正在结合结果分析…`,
      }
    }
    if (latestItem.kind === 'file_change') {
      return {
        kind: 'status',
        text: en ? 'Applied file changes — verifying…' : '已完成文件变更，正在核验结果…',
      }
    }
    if (latestItem.kind === 'widget') {
      return {
        kind: 'status',
        text: en ? 'Prepared live telemetry view — summarizing findings…' : '已整理实时数据视图，正在汇总结论…',
      }
    }
    if (latestItem.kind === 'commentary') {
      return {
        kind: 'status',
        text: en ? 'Advancing current investigation step…' : '正在推进当前排查步骤…',
      }
    }
  }

  if (turn.meta?.remoteDeviceName) {
    return {
      kind: 'status',
      text: en
        ? `Connecting to ${turn.meta.remoteDeviceName} and loading context…`
        : `正在连接「${turn.meta.remoteDeviceName}」并读取实时上下文…`,
    }
  }
  return {
    kind: 'status',
    text: en ? 'Reading current page & monitor context…' : '正在读取当前页面与监控上下文…',
  }
}

/* Produce a calm single-line summary for multi-line PowerShell / bash scripts. */
export function summarizeCommand(cmd: string, en: boolean): { oneLine: string; lineCount: number; isMultiline: boolean } {
  const trimmed = (cmd || '')
    .trim()
    .replace(/^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\s+(?:-[A-Za-z]+\s+)*-Command\s+/i, '')
    .trim()
  if (!trimmed) return { oneLine: '', lineCount: 0, isMultiline: false }
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const lineCount = lines.length
  const isMultiline = lineCount > 1 || trimmed.length > 140
  const isBoilerplate = (line: string) =>
    line.startsWith('#') ||
    /^\$(?:ErrorActionPreference|ProgressPreference|OutputEncoding|[a-zA-Z_][\w]*)\s*=/.test(line) ||
    /^\[Console\]::OutputEncoding\s*=/.test(line) ||
    /^Set-StrictMode\b/i.test(line)
  const firstMeaningful = lines.find((l) => !isBoilerplate(l)) || lines[0] || trimmed
  if (lineCount > 2) {
    return {
      oneLine: `${clipText(firstMeaningful, 54)} · ${en ? `${lineCount} lines` : `${lineCount} 行脚本`}`,
      lineCount,
      isMultiline: true,
    }
  }
  return { oneLine: clipText(firstMeaningful, 72), lineCount, isMultiline }
}

/* Extract a crisp result count stat ("3 项", "12 行") from structured tool outputs for the hairline rail. */
function extractToolStat(output: string | undefined, name: string, en: boolean): string {
  if (!output) return ''
  const trimmed = output.trim()
  if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) return ''
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (Array.isArray(parsed)) {
      if (name === 'list_boards') return en ? `${parsed.length} boards` : `${parsed.length} 个面板`
      if (name === 'list_alerts') return en ? `${parsed.length} alerts` : `${parsed.length} 条告警`
      if (name === 'list_devices') return en ? `${parsed.length} hosts` : `${parsed.length} 台设备`
      return en ? `${parsed.length} items` : `${parsed.length} 项`
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      if (name === 'get_target_history') {
        if (Array.isArray(obj.probes) && obj.probes.length > 0) {
          return en ? `${obj.probes.length} probes` : `${obj.probes.length} 条探测`
        }
        if (Array.isArray(obj.status) && obj.status.length > 0) {
          return en ? `${obj.status.length} states` : `${obj.status.length} 条状态`
        }
        if (Array.isArray(obj.processes)) {
          return en ? `${obj.processes.length} samples` : `${obj.processes.length} 条采样`
        }
        return ''
      }
      if (Array.isArray(obj.rows)) return en ? `${obj.rows.length} rows` : `${obj.rows.length} 行`
      if (Array.isArray(obj.items)) return en ? `${obj.items.length} items` : `${obj.items.length} 项`
      if (Array.isArray(obj.archives)) return en ? `${obj.archives.length} archives` : `${obj.archives.length} 个归档`
      if (Array.isArray(obj.tools)) return en ? `${obj.tools.length} tools` : `${obj.tools.length} 个工具`
      if (Array.isArray(obj.processes)) return en ? `${obj.processes.length} procs` : `${obj.processes.length} 个进程`
      if (Array.isArray(obj.collectors)) return en ? `${obj.collectors.length} hosts` : `${obj.collectors.length} 台采集器`
    }
  } catch {
    /* Non-JSON output: omit stat pill. */
  }
  return ''
}

/* ---------- Individual Hairline Rail Rows ---------- */

function ReasoningRow({ item }: { item: ReasoningItem }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const [open, setOpen] = useState(false)
  const running = item.state === 'running'
  const parsed = useMemo(() => parseReasoningSummary(item.text), [item.text])

  const label = parsed.headline
    ? parsed.headline
    : running
      ? en
        ? 'Thinking…'
        : '正在思考…'
      : en
        ? 'Reasoned through problem'
        : '已完成推理'

  const expandable = parsed.hasDetail || item.text.trim().length > 0

  return (
    <div className={`ai-rail-item ai-rail-reason${open ? ' is-open' : ''}`} data-state={item.state}>
      <button
        type="button"
        className="ai-rail-row"
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        onClick={() => expandable && setOpen((v) => !v)}
      >
        <span className={`ai-rail-ic is-reason${running ? ' is-spin' : ''}`} aria-hidden="true">
          <Glyph name="sparkle" size={12} />
        </span>
        <span className="ai-rail-tag">{running ? (en ? 'Thinking' : '思考中') : en ? 'Thought' : '思考'}</span>
        <span className={`ai-rail-text${running ? ' ai-shimmer' : ''}`}>{label}</span>
        {parsed.sections.length > 1 && (
          <span className="ai-rail-meta">{en ? `${parsed.sections.length} notes` : `${parsed.sections.length} 段`}</span>
        )}
        {expandable && <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />}
      </button>
      {open && expandable && (
        <div className="ai-rail-detail ai-rail-reason-detail">
          {parsed.sections.map((sec, idx) => (
            <div key={idx} className="ai-rail-reason-sec">
              {sec.title && <b>{sec.title}</b>}
              {sec.body && (
                <p>
                  <InlineCodeText text={sec.body} />
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function PlanRow({ item, live }: { item: PlanItem; live: boolean }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const done = item.steps.filter((s) => s.status === 'completed').length
  const total = item.steps.length
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  const allDone = total > 0 && done === total
  const [open, setOpen] = useState(live && !allDone)
  const activeStep = item.steps.find((s) => s.status === 'inProgress' || s.status === 'in_progress')

  useEffect(() => {
    if (allDone && !live) setOpen(false)
  }, [allDone, live])

  return (
    <div
      className={`ai-rail-item ai-rail-plan${open ? ' is-open' : ''}${allDone ? ' is-complete' : ''}`}
      role="region"
      aria-label={en ? 'Execution plan' : '执行计划'}
    >
      <button type="button" className="ai-rail-row" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={`ai-rail-ic is-plan${allDone ? ' is-ok' : ''}`} aria-hidden="true">
          <Glyph name={allDone ? 'check' : 'list'} size={12} />
        </span>
        <span className="ai-rail-tag">{en ? 'Plan' : '计划'}</span>
        <span className="ai-rail-text">
          {activeStep ? activeStep.step : item.explanation || (en ? 'Execution checklist' : '执行步骤')}
        </span>
        <span className="ai-plan-prog" aria-hidden="true">
          <i style={{ width: `${pct}%` }} />
        </span>
        <span className="ai-rail-meta">
          {done}/{total}
        </span>
        <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
      </button>
      {open && (
        <ol className="ai-rail-plan-steps">
          {item.steps.map((step, i) => (
            <li key={i} data-status={step.status === 'in_progress' ? 'inProgress' : step.status}>
              <span className="ai-ca-plan-dot" aria-hidden="true">
                {step.status === 'completed' ? <Glyph name="check" size={9} /> : null}
              </span>
              <span>{step.step}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

function CommandRow({ item }: { item: CommandItem }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const running = item.state === 'running'
  const failed = item.state === 'failed' || (item.exitCode !== undefined && item.exitCode !== 0)
  // Auto-open only while actively streaming; completed commands stay neatly collapsed on demand.
  const [open, setOpen] = useState(running)
  const [userToggled, setUserToggled] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copiedOut, setCopiedOut] = useState(false)
  const preRef = useRef<HTMLPreElement>(null)

  const rawCmd = item.displayCommand || item.command
  const cmdSummary = useMemo(() => summarizeCommand(rawCmd, en), [rawCmd, en])

  useEffect(() => {
    if (userToggled) return
    setOpen(running)
  }, [running, userToggled])

  useEffect(() => {
    if (running && open && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight
    }
  }, [item.output, running, open])

  const copyCmd = (e: React.MouseEvent) => {
    e.stopPropagation()
    void copyText(rawCmd).then((ok) => {
      if (!ok) return
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
  }

  const copyOut = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!item.output) return
    void copyText(item.output).then((ok) => {
      if (!ok) return
      setCopiedOut(true)
      setTimeout(() => setCopiedOut(false), 1200)
    })
  }

  const verbLabel =
    item.actionKind === 'read'
      ? en
        ? 'Read'
        : '读取'
      : item.actionKind === 'search'
        ? en
          ? 'Search'
          : '检索'
        : item.actionKind === 'list'
          ? en
            ? 'List'
            : '列目录'
          : en
            ? 'Ran'
            : '命令'

  return (
    <div className={`ai-rail-item ai-rail-cmd${open ? ' is-open' : ''}`} data-state={item.state}>
      <div className="ai-rail-row-wrap">
        <button
          type="button"
          className="ai-rail-row"
          aria-expanded={open}
          onClick={() => {
            setUserToggled(true)
            setOpen((v) => !v)
          }}
        >
          <span className={`ai-rail-ic${failed ? ' is-err' : running ? '' : ' is-ok'}`} aria-hidden="true">
            {running ? <i className="ai-spin" /> : failed ? <Icon name="alert" size={12} /> : <Glyph name="terminal" size={12} />}
          </span>
          <span className="ai-rail-tag">{verbLabel}</span>
          <code className="ai-rail-code" title={rawCmd}>
            $ {cmdSummary.oneLine}
          </code>
          <span className="ai-rail-meta">
            {item.durationMs ? <span>{formatMs(item.durationMs)}</span> : null}
            {item.exitCode !== undefined && item.exitCode !== 0 && (
              <span className="ai-rail-exit is-err">exit {item.exitCode}</span>
            )}
            {running && <span className="ai-rail-live-tag">{en ? 'Running' : '执行中'}</span>}
          </span>
          <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
        </button>
        <button
          type="button"
          className="ai-ca-mini-btn"
          title={copied ? (en ? 'Copied' : '已复制') : en ? 'Copy command' : '复制命令'}
          aria-label={en ? 'Copy command' : '复制命令'}
          onClick={copyCmd}
        >
          <Glyph name={copied ? 'check' : 'copy'} size={11} />
        </button>
      </div>
      {open && (
        <div className="ai-rail-console-wrap">
          <div className="ai-term-bar">
            <span className="ai-term-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="ai-term-cwd" title={item.cwd || undefined}>
              {item.cwd || (en ? 'Shell output' : '终端输出')}
            </span>
            <div className="ai-term-bar-r">
              {item.exitCode !== undefined && (
                <span className={`ai-term-exit${item.exitCode === 0 ? ' is-ok' : ' is-err'}`}>
                  exit {item.exitCode}
                </span>
              )}
              {item.output && (
                <button
                  type="button"
                  className="ai-term-copy"
                  title={copiedOut ? (en ? 'Copied output' : '已复制输出') : en ? 'Copy output' : '复制输出'}
                  aria-label={en ? 'Copy output' : '复制输出'}
                  onClick={copyOut}
                >
                  <Glyph name={copiedOut ? 'check' : 'copy'} size={11} />
                  <span>{copiedOut ? (en ? 'Copied' : '已复制') : en ? 'Copy' : '复制输出'}</span>
                </button>
              )}
            </div>
          </div>
          {cmdSummary.isMultiline && (
            <pre className="ai-rail-cmd-full">
              <code>
                <span className="ai-term-prompt">$ </span>
                {rawCmd}
              </code>
            </pre>
          )}
          {item.output ? (
            <pre ref={preRef} className="ai-ca-console">
              <ColoredTerminalOutput output={item.output} />
            </pre>
          ) : (
            <div className="ai-ca-console-empty">
              {running
                ? en
                  ? 'Waiting for output…'
                  : '等待输出…'
                : en
                  ? '(no output)'
                  : '（无标准输出）'}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function FileChangeRow({ item }: { item: FileChangeItem }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const [openIdx, setOpenIdx] = useState<Record<number, boolean>>({})

  return (
    <div className="ai-rail-item ai-rail-files" data-state={item.state}>
      {item.changes.map((fc, idx) => {
        const stats = countDiff(fc.diff)
        const isOpen = !!openIdx[idx]
        const kindTag = fc.kind === 'add' ? 'ADD' : fc.kind === 'delete' ? 'DEL' : 'MOD'
        return (
          <div key={fc.path + idx} className="ai-rail-file">
            <button
              type="button"
              className="ai-rail-row"
              aria-expanded={fc.diff ? isOpen : undefined}
              onClick={() => fc.diff && setOpenIdx((prev) => ({ ...prev, [idx]: !prev[idx] }))}
            >
              <span className={`ai-ca-fkind is-${fc.kind}`}>{kindTag}</span>
              <code className="ai-rail-code" title={fc.path}>
                {fc.path}
              </code>
              {(stats.add > 0 || stats.del > 0) && (
                <span className="ai-ca-fstats">
                  {stats.add > 0 && <em className="is-add">+{stats.add}</em>}
                  {stats.del > 0 && <em className="is-del">-{stats.del}</em>}
                </span>
              )}
              {fc.diff && <Glyph name="chevron" size={11} className={`ai-ca-chev${isOpen ? ' is-open' : ''}`} />}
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

function ToolRow({ item }: { item: ToolItem }) {
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const [open, setOpen] = useState(false)
  const hasPayload = !!(item.args || item.output)
  const running = item.state === 'running'
  const stat = useMemo(
    () => (running ? '' : item.stat || extractToolStat(item.output, item.name, en)),
    [item.stat, item.output, item.name, en, running],
  )
  return (
    <div className={`ai-rail-item ai-rail-tool${open ? ' is-open' : ''}`} data-state={item.state}>
      <button
        type="button"
        className="ai-rail-row"
        disabled={!hasPayload}
        aria-expanded={hasPayload ? open : undefined}
        onClick={() => hasPayload && setOpen((v) => !v)}
      >
        <span className={`ai-rail-ic${item.state === 'done' ? ' is-ok' : item.state === 'failed' || item.state === 'declined' ? ' is-warn' : ''}`}>
          {running ? (
            <i className="ai-spin" />
          ) : item.state === 'done' ? (
            <Icon name="check" size={12} />
          ) : (
            <Icon name="alert" size={12} />
          )}
        </span>
        <span className={`ai-rail-text${running ? ' ai-shimmer' : ''}`}>
          {item.state === 'declined' && t('aiDeclinedPrefix')}
          {item.state === 'failed' && t('aiFailedPrefix')}
          {item.label}
          {item.detail && <q>{item.detail}</q>}
        </span>
        <span className="ai-rail-meta">
          {stat && <span className="ai-rail-stat">{stat}</span>}
          {item.server && <span className="ai-ca-srv">{item.server}</span>}
          {item.durationMs ? <span>{formatMs(item.durationMs)}</span> : null}
        </span>
        {hasPayload && <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />}
      </button>
      {open && hasPayload && (
        <div className="ai-rail-detail ai-rail-tool-detail">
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

/* Compact 1-line record for an already-answered approval (kept cleanly inside the rail, expandable on click). */
function AnsweredAskRow({ ask }: { ask: Ask }) {
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const [open, setOpen] = useState(false)
  const hasDetail = !!(ask.command || ask.consequence || ask.cwd)
  const statusLabel =
    ask.state === 'approved'
      ? ask.scope === 'session'
        ? en
          ? 'Allowed (session)'
          : '已允许（本次对话）'
        : en
          ? 'Allowed'
          : '已允许'
      : ask.state === 'declined'
        ? t('aiDeclined')
        : t('aiExpired')
  const summary =
    (ask.consequence && clipText(ask.consequence, 64)) ||
    (ask.subject && clipText(ask.subject, 64)) ||
    (ask.command && summarizeCommand(ask.command, en).oneLine) ||
    ask.label

  return (
    <div className={`ai-rail-item ai-rail-ask${open ? ' is-open' : ''}`} data-state={ask.state}>
      <button
        type="button"
        className="ai-rail-row"
        disabled={!hasDetail}
        aria-expanded={hasDetail ? open : undefined}
        onClick={() => hasDetail && setOpen((v) => !v)}
      >
        <span className={`ai-rail-ic${ask.state === 'approved' ? ' is-ok' : ' is-warn'}`} aria-hidden="true">
          <Icon name={ask.state === 'approved' ? 'check' : 'alert'} size={12} />
        </span>
        <span className="ai-rail-tag">{statusLabel}</span>
        <span className="ai-rail-text">{summary}</span>
        {hasDetail && <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />}
      </button>
      {open && hasDetail && (
        <div className="ai-rail-detail">
          {ask.consequence && <p className="ai-rail-ask-reason">{ask.consequence}</p>}
          {ask.command && (
            <pre className="ai-rail-cmd-full">
              <code>$ {ask.command}</code>
            </pre>
          )}
          {ask.cwd && <div className="ai-rail-ask-cwd">{ask.cwd}</div>}
        </div>
      )}
    </div>
  )
}

/* ---------- Live Elapsed Timer ---------- */

function LiveTimer({ since }: { since: number }) {
  const [elapsed, setElapsed] = useState(() => Math.max(0, Date.now() - since))
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setElapsed(Math.max(0, Date.now() - since))
    }
    const id = window.setInterval(tick, 200)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [since])
  return <span className="ai-ca-timer">{(elapsed / 1000).toFixed(1)}s</span>
}

/* ---------- Step-Grouped Phase Organization (Codex / Antigravity style) ---------- */

type ClusterEntry =
  | { kind: 'item'; item: ReasoningItem | CommandItem | FileChangeItem | ToolItem }
  | { kind: 'ask'; ask: Ask }

type TimelineBlock =
  | { kind: 'narrative'; id: string; text: string }
  | { kind: 'plan'; id: string; item: PlanItem }
  | { kind: 'cluster'; id: string; entries: ClusterEntry[] }

type CoalescedEntry =
  | { kind: 'single'; key: string; entry: ClusterEntry }
  | { kind: 'tool_batch'; key: string; label: string; detail?: string; items: ToolItem[] }

function isEntryRunning(entry: ClusterEntry): boolean {
  if (entry.kind === 'ask') return false
  return entry.item.state === 'running'
}

/* Strip redundant legacy lgmon_call wrapper rows when the real inner tool call follows right after. */
function dedupeMetaToolWrappers(items: TimelineItem[]): TimelineItem[] {
  return items.filter((item, idx) => {
    if (item.kind !== 'tool' || item.name !== 'lgmon_call') return true
    const next = items[idx + 1]
    if (next && next.kind === 'tool' && item.detail && next.name === item.detail) {
      return false
    }
    return true
  })
}

export function buildTimelineBlocks(traceItems: TimelineItem[], answeredAsks: Ask[]): TimelineBlock[] {
  const cleaned = dedupeMetaToolWrappers(traceItems)
  const blocks: TimelineBlock[] = []
  let currentEntries: ClusterEntry[] = []

  const flushCluster = () => {
    if (!currentEntries.length) return
    const first = currentEntries[0]
    const id = first.kind === 'item' ? `cl-${first.item.id}` : `cl-ask-${first.ask.id}`
    blocks.push({ kind: 'cluster', id, entries: currentEntries })
    currentEntries = []
  }

  for (const item of cleaned) {
    if (item.kind === 'commentary') {
      flushCluster()
      if (item.text.trim()) {
        blocks.push({ kind: 'narrative', id: item.id, text: item.text })
      }
      continue
    }
    if (item.kind === 'plan') {
      flushCluster()
      blocks.push({ kind: 'plan', id: item.id, item })
      continue
    }
    if (item.kind === 'widget') continue
    currentEntries.push({ kind: 'item', item })
  }
  for (const ask of answeredAsks) {
    currentEntries.push({ kind: 'ask', ask })
  }
  flushCluster()
  return blocks
}

function coalesceClusterEntries(entries: ClusterEntry[]): CoalescedEntry[] {
  const out: CoalescedEntry[] = []
  let i = 0
  while (i < entries.length) {
    const cur = entries[i]
    if (cur.kind === 'item' && cur.item.kind === 'tool' && cur.item.state !== 'running') {
      const batch: ToolItem[] = [cur.item]
      let j = i + 1
      while (j < entries.length) {
        const nxt = entries[j]
        if (
          nxt.kind === 'item' &&
          nxt.item.kind === 'tool' &&
          nxt.item.state !== 'running' &&
          nxt.item.name === cur.item.name &&
          (nxt.item.detail || '') === (cur.item.detail || '') &&
          nxt.item.state === cur.item.state
        ) {
          batch.push(nxt.item)
          j++
        } else {
          break
        }
      }
      if (batch.length >= 2) {
        out.push({
          kind: 'tool_batch',
          key: `batch-${batch[0].id}-${batch.length}`,
          label: batch[0].label,
          detail: batch[0].detail,
          items: batch,
        })
        i = j
        continue
      }
    }
    out.push({
      kind: 'single',
      key: cur.kind === 'item' ? cur.item.id : `ask-${cur.ask.id}`,
      entry: cur,
    })
    i++
  }
  return out
}

function shortCategoryName(label: string): string {
  return label.replace(/^(?:查看|看|读取|读|查询|查|搜索|查找|探测|运行)/, '').trim() || label
}

export function summarizeStepCluster(
  entries: ClusterEntry[],
  en: boolean,
): { title: string; detail: string; totalMs: number; hasErr: boolean; running: boolean } {
  let tools = 0
  let cmds = 0
  let files = 0
  let asks = 0
  let totalMs = 0
  let hasErr = false
  let running = false
  const catCounts = new Map<string, number>()
  let latestThought = ''

  for (const entry of entries) {
    if (entry.kind === 'ask') {
      asks++
      if (entry.ask.state === 'declined') hasErr = true
      continue
    }
    const item = entry.item
    if (item.state === 'running') running = true
    if (item.kind === 'tool') {
      tools++
      if (item.durationMs) totalMs += item.durationMs
      if (item.state === 'failed') hasErr = true
      const cat = shortCategoryName(item.label)
      catCounts.set(cat, (catCounts.get(cat) || 0) + 1)
    } else if (item.kind === 'command') {
      cmds++
      if (item.durationMs) totalMs += item.durationMs
      if (item.state === 'failed' || (item.exitCode !== undefined && item.exitCode !== 0)) hasErr = true
    } else if (item.kind === 'file_change') {
      files += item.changes.length || 1
      if (item.state === 'failed') hasErr = true
    } else if (item.kind === 'reasoning' && item.text.trim()) {
      const h = parseReasoningSummary(item.text).headline
      if (h) latestThought = h
    }
  }

  const headParts: string[] = []
  if (files > 0) headParts.push(en ? `Edited ${files} ${files === 1 ? 'file' : 'files'}` : `修改 ${files} 处文件`)
  if (cmds > 0) headParts.push(en ? `Ran ${cmds} ${cmds === 1 ? 'command' : 'commands'}` : `运行 ${cmds} 条命令`)
  if (tools > 0) headParts.push(en ? `Explored ${tools} ${tools === 1 ? 'item' : 'items'}` : `已探索 ${tools} 项`)
  if (asks > 0 && headParts.length === 0) headParts.push(en ? `${asks} approval` : `${asks} 次确认`)
  if (headParts.length === 0 && latestThought) {
    return {
      title: en ? `Thought: ${clipText(latestThought, 44)}` : `思考：${clipText(latestThought, 36)}`,
      detail: '',
      totalMs,
      hasErr,
      running,
    }
  }
  const title = headParts.join(' · ') || (en ? `${entries.length} steps` : `${entries.length} 步操作`)

  const topCats = Array.from(catCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
  const detail = topCats.join('、')

  return { title, detail, totalMs, hasErr, running }
}

function CoalescedToolGroupRow({
  label,
  detail,
  items,
}: {
  label: string
  detail?: string
  items: ToolItem[]
}) {
  const [open, setOpen] = useState(false)
  const totalMs = items.reduce((sum, it) => sum + (it.durationMs || 0), 0)
  const hasErr = items.some((it) => it.state === 'failed' || it.state === 'declined')

  return (
    <div className={`ai-rail-item ai-rail-batch${open ? ' is-open' : ''}`}>
      <button type="button" className="ai-rail-row" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={`ai-rail-ic${hasErr ? ' is-warn' : ' is-ok'}`} aria-hidden="true">
          <Icon name={hasErr ? 'alert' : 'check'} size={12} />
        </span>
        <span className="ai-rail-text">
          {label}
          {detail && <q>{detail}</q>}
          <span className="ai-rail-count">×{items.length}</span>
        </span>
        <span className="ai-rail-meta">
          {totalMs > 0 ? <span>{formatMs(totalMs)}</span> : null}
        </span>
        <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
      </button>
      {open && (
        <div className="ai-rail-batch-list">
          {items.map((item) => (
            <ToolRow key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  )
}

function renderClusterEntry(entry: ClusterEntry) {
  if (entry.kind === 'ask') return <AnsweredAskRow key={`ask-${entry.ask.id}`} ask={entry.ask} />
  const item = entry.item
  switch (item.kind) {
    case 'reasoning':
      return <ReasoningRow key={item.id} item={item} />
    case 'command':
      return <CommandRow key={item.id} item={item} />
    case 'file_change':
      return <FileChangeRow key={item.id} item={item} />
    case 'tool':
      return <ToolRow key={item.id} item={item} />
  }
}

function StepClusterBlock({
  entries,
  defaultCollapsed,
  isLiveTail,
}: {
  entries: ClusterEntry[]
  defaultCollapsed: boolean
  isLiveTail: boolean
}) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const [open, setOpen] = useState(!defaultCollapsed)
  const [userToggled, setUserToggled] = useState(false)

  // Auto-collapse earlier phases as soon as the agent moves to the next narrative beat (unless user clicked it).
  useEffect(() => {
    if (!userToggled) {
      setOpen(!defaultCollapsed)
    }
  }, [defaultCollapsed, userToggled])

  // Single-item clusters render cleanly without an extra wrapper layer.
  if (entries.length === 1) {
    return <div className="ai-step-single">{renderClusterEntry(entries[0])}</div>
  }

  // While streaming the latest active cluster, auto-fold already-finished items above active running items
  // so long tool bursts stay calm & compact instead of pushing the screen 2000px down.
  if (isLiveTail) {
    const settled = entries.filter((e) => !isEntryRunning(e))
    const active = entries.filter((e) => isEntryRunning(e))
    if (settled.length >= 2) {
      const summary = summarizeStepCluster(settled, en)
      const coalesced = coalesceClusterEntries(settled)
      return (
        <div className="ai-step-cluster-wrap">
          <div className={`ai-step-cluster${open ? ' is-open' : ''}`}>
            <button
              type="button"
              className="ai-step-cluster-btn"
              aria-expanded={open}
              onClick={() => {
                setUserToggled(true)
                setOpen((v) => !v)
              }}
            >
              <span className="ai-step-cluster-ic is-ok" aria-hidden="true">
                <Icon name="check" size={11} />
              </span>
              <span className="ai-step-cluster-title">{summary.title}</span>
              {summary.detail && <span className="ai-step-cluster-detail">{summary.detail}</span>}
              {summary.totalMs > 0 && <span className="ai-step-cluster-ms">{formatMs(summary.totalMs)}</span>}
              <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
            </button>
            {open && (
              <div className="ai-rail ai-step-rail">
                {coalesced.map((c) =>
                  c.kind === 'tool_batch' ? (
                    <CoalescedToolGroupRow key={c.key} label={c.label} detail={c.detail} items={c.items} />
                  ) : (
                    renderClusterEntry(c.entry)
                  ),
                )}
              </div>
            )}
          </div>
          {active.length > 0 && <div className="ai-step-active">{active.map(renderClusterEntry)}</div>}
        </div>
      )
    }
    return (
      <div className="ai-rail ai-step-rail is-bare">
        {entries.map(renderClusterEntry)}
      </div>
    )
  }

  const summary = summarizeStepCluster(entries, en)
  const coalesced = coalesceClusterEntries(entries)
  return (
    <div className={`ai-step-cluster${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="ai-step-cluster-btn"
        aria-expanded={open}
        onClick={() => {
          setUserToggled(true)
          setOpen((v) => !v)
        }}
      >
        <span className={`ai-step-cluster-ic${summary.running ? '' : ' is-ok'}`} aria-hidden="true">
          {summary.running ? <i className="ai-spin" /> : <Icon name="check" size={11} />}
        </span>
        <span className="ai-step-cluster-title">{summary.title}</span>
        {summary.detail && <span className="ai-step-cluster-detail">{summary.detail}</span>}
        {summary.totalMs > 0 && <span className="ai-step-cluster-ms">{formatMs(summary.totalMs)}</span>}
        <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
      </button>
      {open && (
        <div className="ai-rail ai-step-rail">
          {coalesced.map((c) =>
            c.kind === 'tool_batch' ? (
              <CoalescedToolGroupRow key={c.key} label={c.label} detail={c.detail} items={c.items} />
            ) : (
              renderClusterEntry(c.entry)
            ),
          )}
        </div>
      )}
    </div>
  )
}

/* ---------- Main Timeline Component ---------- */

export function AgentTimeline({
  turn,
  live,
  supersededKinds,
  onActionPrompt,
  onNavigate,
}: {
  turn: Turn
  live: boolean
  supersededKinds?: Set<string>
  onActionPrompt?: (prompt: string) => void
  onNavigate?: () => void
}) {
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const [expanded, setExpanded] = useState(false)

  const { rawTraceItems, traceItems, widgetItems } = useMemo(() => {
    const raw: TimelineItem[] = []
    const widgets: Extract<TimelineItem, { kind: 'widget' }>[] = []
    let hasConcrete = false
    for (const item of turn.items) {
      if (item.kind === 'widget') {
        widgets.push(item)
      } else {
        raw.push(item)
        if (item.kind !== 'reasoning') hasConcrete = true
      }
    }
    const filteredTrace = raw.filter((item, idx, arr) => {
      if (item.kind !== 'reasoning') return true
      if (item.text.trim() === '') {
        if (item.state === 'running' || hasConcrete) return false
        const prev = arr[idx - 1]
        return !(prev && prev.kind === 'reasoning' && prev.state === 'done' && prev.text.trim() === '')
      }
      return true
    })
    // Deduplicate repeated auto-lookup widgets of the same kind within a turn (keeping the freshest snapshot).
    const lastAutoByKind = new Map<string, string>()
    for (const item of widgets) {
      if (item.widget.source !== 'explicit' && item.widget.kind !== 'receipt' && item.widget.kind !== 'alerts') {
        lastAutoByKind.set(item.widget.kind, item.id)
      }
    }
    const dedupedWidgets = widgets.filter((item) => {
      if (item.widget.source === 'explicit' || item.widget.kind === 'receipt' || item.widget.kind === 'alerts') {
        return true
      }
      return lastAutoByKind.get(item.widget.kind) === item.id
    })
    return { rawTraceItems: raw, traceItems: filteredTrace, widgetItems: dedupedWidgets }
  }, [turn.items])

  const { answeredAsks, waitingAsk } = useMemo(() => {
    const answered: Ask[] = []
    let waiting: Ask | undefined
    for (const ask of turn.asks) {
      if (ask.state === 'waiting' || ask.state === 'sending') {
        if (!waiting) waiting = ask
      } else {
        answered.push(ask)
      }
    }
    return { answeredAsks: answered, waitingAsk: waiting }
  }, [turn.asks])

  const { runningCmd, runningTool, runningReason } = useMemo(() => {
    let cmd: CommandItem | undefined
    let tool: ToolItem | undefined
    let reason: ReasoningItem | undefined
    for (let i = rawTraceItems.length - 1; i >= 0; i--) {
      const it = rawTraceItems[i]
      if (!cmd && it.kind === 'command' && it.state === 'running') cmd = it
      else if (!tool && it.kind === 'tool' && it.state === 'running') tool = it
      else if (!reason && it.kind === 'reasoning' && it.state === 'running') reason = it
      if (cmd && tool && reason) break
    }
    return { runningCmd: cmd, runningTool: tool, runningReason: reason }
  }, [rawTraceItems])

  // While streaming, active running reasoning is rendered exclusively in the dedicated 1-line live thinking bar.
  const displayItems = useMemo(
    () => (live ? traceItems.filter((it) => !(it.kind === 'reasoning' && it.state === 'running')) : traceItems),
    [live, traceItems],
  )
  const blocks = useMemo(() => buildTimelineBlocks(displayItems, answeredAsks), [displayItems, answeredAsks])

  // Minimal Codex-style top summary: calm elapsed duration only (no noisy step/failure counts).
  const foldLabel = formatWorkedDuration(turn.ms, en)
  const hasTrace = blocks.length > 0

  const renderPhaseStream = (isLiveStream: boolean) => (
    <div className={`ai-phase-stream${isLiveStream ? ' is-live' : ' is-folded'}`}>
      {blocks.map((block, idx) => {
        const isLast = idx === blocks.length - 1
        if (block.kind === 'narrative') {
          return (
            <div key={block.id} className="ai-phase-note">
              <InlineCodeText text={block.text} />
            </div>
          )
        }
        if (block.kind === 'plan') {
          return <PlanRow key={block.id} item={block.item} live={isLiveStream} />
        }
        // In live streaming: earlier phases always auto-collapse; trailing active cluster folds settled bursts (>=2).
        // In manually-expanded finished trace: large clusters (>=4) start neatly folded, small ones stay 1-click visible.
        const defaultCollapsed = isLiveStream ? true : block.entries.length >= 4
        return (
          <StepClusterBlock
            key={block.id}
            entries={block.entries}
            defaultCollapsed={defaultCollapsed}
            isLiveTail={isLiveStream && isLast}
          />
        )
      })}
    </div>
  )

  const [thinkOpen, setThinkOpen] = useState(false)
  const thinkDrawerRef = useRef<HTMLDivElement>(null)

  const liveState = useMemo(
    () => deriveLiveThinkingState(turn, waitingAsk, runningCmd, runningTool, runningReason, en, t('aiWaitingConfirm')),
    [turn, waitingAsk, runningCmd, runningTool, runningReason, en, t],
  )

  // Auto-collapse live thought drawer once thinking gives way to final response or turn completes.
  useEffect(() => {
    if (!live || !liveState.thoughtText) setThinkOpen(false)
  }, [live, liveState.thoughtText])

  // Follow live thinking stream when user opened the inline thought peek box.
  useEffect(() => {
    if (thinkOpen && thinkDrawerRef.current) {
      thinkDrawerRef.current.scrollTop = thinkDrawerRef.current.scrollHeight
    }
  }, [thinkOpen, liveState.thoughtText])

  const parsedLiveThought = useMemo(
    () => (liveState.thoughtText ? parseReasoningSummary(liveState.thoughtText) : null),
    [liveState.thoughtText],
  )

  return (
    <>
      {live ? (
        <div className="ai-ca-live" aria-live="polite">
          {hasTrace && renderPhaseStream(true)}
          <div className="ai-live-think-wrap">
            <div
              className={`ai-ca-working is-bottom ai-live-think is-${liveState.kind}${thinkOpen ? ' is-open' : ''}`}
              data-kind={liveState.kind}
            >
              <i className={`ai-ca-pulse${liveState.kind === 'waiting' ? ' is-warn' : ''}`} aria-hidden="true" />
              {liveState.tag && <span className="ai-live-think-tag">{liveState.tag}</span>}
              {liveState.thoughtText ? (
                <button
                  type="button"
                  className="ai-live-think-btn"
                  aria-expanded={thinkOpen}
                  title={en ? 'Toggle live thinking details' : '点击展开或收起实时思考内容'}
                  onClick={() => setThinkOpen((v) => !v)}
                >
                  <span className="ai-ca-working-text ai-shimmer">{liveState.text}</span>
                </button>
              ) : (
                <span className="ai-ca-working-text ai-shimmer">{liveState.text}</span>
              )}
              {turn.meta?.remoteDeviceName && (
                <span className="ai-ca-meta-chip is-remote">{turn.meta.remoteDeviceName}</span>
              )}
              {turn.meta?.model && <span className="ai-ca-meta-chip">{turn.meta.model}</span>}
              <LiveTimer since={turn.at} />
              {liveState.thoughtText && (
                <button
                  type="button"
                  className="ai-live-think-chev-btn"
                  aria-label={thinkOpen ? (en ? 'Collapse thinking' : '收起思考') : en ? 'Expand thinking' : '展开思考'}
                  aria-expanded={thinkOpen}
                  onClick={() => setThinkOpen((v) => !v)}
                >
                  <Glyph name="chevron" size={11} className={`ai-ca-chev${thinkOpen ? ' is-open' : ''}`} />
                </button>
              )}
            </div>
            {thinkOpen && liveState.thoughtText && (
              <div className="ai-live-think-drawer" ref={thinkDrawerRef}>
                {parsedLiveThought && parsedLiveThought.sections.length > 0 && parsedLiveThought.sections.some((s) => s.title) ? (
                  parsedLiveThought.sections.map((sec, idx) => (
                    <div key={idx} className="ai-live-think-sec">
                      {sec.title && <div className="ai-live-think-sec-h">{sec.title}</div>}
                      {sec.body && (
                        <div className="ai-live-think-sec-b">
                          <InlineCodeText text={sec.body} />
                        </div>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="ai-live-think-sec-b">
                    <InlineCodeText text={liveState.thoughtText} />
                  </div>
                )}
              </div>
            )}
          </div>
          {!turn.answer && !hasTrace && !waitingAsk && (
            <div className="ai-skel" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
          )}
        </div>
      ) : hasTrace ? (
        <div className={'ai-codex-fold' + (expanded ? ' is-open' : '')}>
          <button
            type="button"
            className="ai-codex-fold-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <span className="ai-codex-fold-ic" aria-hidden="true">
              <Icon name="clock" size={12} />
            </span>
            <span className="ai-codex-fold-summary">{foldLabel}</span>
            <Glyph name="chevron" size={11} className={`ai-ca-chev${expanded ? ' is-open' : ''}`} />
          </button>
          {expanded && renderPhaseStream(false)}
        </div>
      ) : null}

      {widgetItems.length > 0 && (
        <div className="ai-w-stack">
          {widgetItems.map((item) => (
            <AssistantWidget
              key={item.id}
              widget={item.widget}
              defaultCollapsed={
                item.widget.source === 'auto' || !!supersededKinds?.has(item.widget.kind)
              }
              onActionPrompt={onActionPrompt}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}
    </>
  )
}

/* ---------- Clean Interactive Approval Card (only pending asks stay expanded; answered asks auto-collapse) ---------- */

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
  const [cmdExpanded, setCmdExpanded] = useState(false)
  const [copied, setCopied] = useState(false)

  // Answered approvals are rendered compactly inside the Codex hairline rail (AnsweredAskRow),
  // never left behind as giant expanded black terminal boxes.
  if (!waiting && !sending) {
    return null
  }

  const isCodexNative = ask.kind === 'command' || ask.kind === 'file_change' || ask.kind === 'permissions'
  const rawCmd = (ask.command || '').trim()
  const cmdInfo = summarizeCommand(rawCmd, en)
  const isLongCmd = cmdInfo.lineCount > 3 || rawCmd.length > 220

  // Avoid duplicating the raw command if subject accidentally equals or starts with the command.
  const cleanSubject =
    ask.subject &&
    ask.subject.trim() !== rawCmd &&
    (!rawCmd || !ask.subject.trim().startsWith(rawCmd.slice(0, 32))) &&
    ask.subject.trim() !== (ask.cwd || '').trim()
      ? clipText(ask.subject, 72)
      : ''

  const copyCommand = () => {
    if (!rawCmd) return
    void copyText(rawCmd).then((ok) => {
      if (!ok) return
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    })
  }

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
            <Glyph name="terminal" size={14} />
          ) : ask.kind === 'file_change' ? (
            <Glyph name="edit" size={14} />
          ) : (
            <Icon name="alert" size={15} />
          )}
        </span>
        <div className="ai-ask-ht">
          <b>{ask.label}</b>
          {ask.remoteDeviceName && (
            <span className="ai-ask-host-pill">
              <Glyph name="computer" size={11} />
              {ask.remoteDeviceName}
            </span>
          )}
          {cleanSubject && <q>{cleanSubject}</q>}
          {ask.cwd && <span className="ai-ask-cwd-pill" title={ask.cwd}>{ask.cwd}</span>}
        </div>
      </div>

      {ask.consequence && <p className="ai-ask-reason">{ask.consequence}</p>}

      {rawCmd && (
        <div className={`ai-ask-cmd-box${cmdExpanded ? ' is-expanded' : ''}`}>
          {isLongCmd ? (
            <>
              <div className="ai-ask-cmd-bar">
                {cmdExpanded ? (
                  <span className="ai-ask-cmd-label">
                    {en ? `Full command (${cmdInfo.lineCount} lines)` : `完整命令（${cmdInfo.lineCount} 行）`}
                  </span>
                ) : (
                  <code className="ai-ask-cmd-preview">$ {cmdInfo.oneLine}</code>
                )}
                <div className="ai-ask-cmd-bar-acts">
                  <button
                    type="button"
                    className="ai-ask-cmd-toggle"
                    aria-expanded={cmdExpanded}
                    onClick={() => setCmdExpanded((v) => !v)}
                  >
                    {cmdExpanded
                      ? en
                        ? 'Collapse'
                        : '收起命令'
                      : en
                        ? `Inspect (${cmdInfo.lineCount}L)`
                        : `查看完整命令（${cmdInfo.lineCount} 行）`}
                  </button>
                  <button
                    type="button"
                    className="ai-ca-mini-btn"
                    title={copied ? (en ? 'Copied' : '已复制') : en ? 'Copy command' : '复制命令'}
                    aria-label={en ? 'Copy command' : '复制命令'}
                    onClick={copyCommand}
                  >
                    <Glyph name={copied ? 'check' : 'copy'} size={11} />
                  </button>
                </div>
              </div>
              {cmdExpanded && (
                <pre className="ai-ask-cmd">
                  <code>$ {rawCmd}</code>
                </pre>
              )}
            </>
          ) : (
            <div className="ai-ask-cmd-single">
              <pre className="ai-ask-cmd is-inline">
                <code>$ {rawCmd}</code>
              </pre>
              <button
                type="button"
                className="ai-ca-mini-btn"
                title={copied ? (en ? 'Copied' : '已复制') : en ? 'Copy command' : '复制命令'}
                aria-label={en ? 'Copy command' : '复制命令'}
                onClick={copyCommand}
              >
                <Glyph name={copied ? 'check' : 'copy'} size={11} />
              </button>
            </div>
          )}
        </div>
      )}

      {ask.problem && <p className="ai-ask-problem">{ask.problem}</p>}

      <div className="ai-ask-b">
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
  const pctTone = pct === undefined ? '' : pct >= 82 ? 'is-high' : pct >= 60 ? 'is-mid' : 'is-low'
  const leadParts: string[] = []
  if (meta?.remoteDeviceName) leadParts.push(meta.remoteDeviceName)
  if (meta?.model) leadParts.push(meta.model + (meta.effort ? ` · ${meta.effort}` : ''))
  const metricParts: string[] = []
  if (usage && usage.totalTokens > 0) {
    metricParts.push(`${formatTokens(usage.totalTokens)} tok${pct !== undefined ? ` (${pct}%)` : ''}`)
  }
  if (ms && ms >= 100) metricParts.push(formatMs(ms))
  const allParts = [...leadParts, ...metricParts]
  if (allParts.length === 0) return null
  return (
    <span className="ai-ca-telemetry" title={allParts.join(' · ')}>
      {pct !== undefined && (
        <span className={`ai-ctx-meter ${pctTone}`} aria-hidden="true">
          <i style={{ width: `${Math.max(4, pct)}%` }} />
        </span>
      )}
      {leadParts.length > 0 && <span className="ai-ca-tel-lead">{leadParts.join(' · ')}</span>}
      {leadParts.length > 0 && metricParts.length > 0 && <span className="ai-ca-tel-sep" aria-hidden="true">·</span>}
      {metricParts.length > 0 && <span className="ai-ca-tel-stat">{metricParts.join(' · ')}</span>}
    </span>
  )
}
