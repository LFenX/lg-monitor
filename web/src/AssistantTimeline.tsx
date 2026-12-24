/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  commandSemanticLabel,
  compactCwd,
  explainExitCode,
  extractLastMeaningfulLine,
  parseAnsiOutput,
  redactSensitiveCommand,
  stripAnsi,
  summarizeCommandRich,
  translateAssistant,
} from './assistant-ansi'
import {
  diffStatBlocks,
  normalizeFileChangeKind,
  parseUnifiedDiff,
  splitFilePath,
} from './assistant-diff'
import type { ParsedUnifiedDiff } from './assistant-diff'
import type { ParsedTerminalLine } from './assistant-ansi'
import { displayCodeLang, highlightCode } from './assistant-syntax'
import { isIMEEvent } from './viewport'
import {
  classifyApprovalRisk,
  extractToolErrorText,
  getToolMeta,
  inferToolHref,
  localizedToolLabel,
  parseToolArgs,
} from './assistant-tools-ui'
import { copyText } from './export'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import type { Lang } from './i18n'
import { Icon } from './ui'
import { AssistantWidget, resolveWidgetHref } from './AssistantWidgets'
import type {
  Ask,
  CommandItem,
  FileChangeEntry,
  FileChangeItem,
  PlanItem,
  ReasoningItem,
  TimelineItem,
  TokenUsage,
  ToolItem,
  Turn,
  UserQuestion,
} from './assistant-types'

/*
 * Codex-standard hairline process timeline adapted for lg-monitor:
 *   - Full-width Codex hairline divider ("Worked for Xs · N steps · +A -D")
 *   - Rich reasoning & commentary parser (preserves preambles, headings, lists, links, inline code)
 *   - ANSI-colored, search/wrap/line-numbered terminal consoles with auto-open on failure
 *   - Dual-column line-numbered, word-diff highlighted multi-file diff viewer
 *   - Bespoke lg-monitor tool rows across all 16 modules + exploratory command/tool coalescing
 *   - Risk-graded approval cards with structured argument preview & live expiry timer
 *   - Interactive token / cache-hit / TTFT / context-window telemetry breakdown popover
 */

function formatMs(ms?: number): string {
  if (!ms || ms <= 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
  const totalSec = Math.round(ms / 1000)
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return s === 0 ? `${m}m` : `${m}m ${s}s`
}

export function formatWorkedDuration(ms: number | undefined, langOrEn: Lang | boolean): string {
  if (!ms || ms <= 0) return translateAssistant(langOrEn, 'as_tlViewProcess')
  if (ms < 1000) return translateAssistant(langOrEn, 'as_tlWorkedSubSec')
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return translateAssistant(langOrEn, 'as_tlWorkedSec', { sec: totalSec })
  const min = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (sec === 0) return translateAssistant(langOrEn, 'as_tlWorkedMin', { min })
  return translateAssistant(langOrEn, 'as_tlWorkedMinSec', { min, sec })
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function clipText(raw: string, max = 56): string {
  const clean = raw.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const slice = clean.slice(0, max)
  const sp = slice.lastIndexOf(' ')
  if (sp > Math.floor(max * 0.62)) {
    return slice.slice(0, sp).trimEnd() + '…'
  }
  return slice.trimEnd() + '…'
}

function shortModelName(model?: string): string {
  if (!model) return ''
  // Trim trailing date snapshots like -2026-04-14 for calm footer density; full ID stays in tooltip.
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, '')
}

/* Safe lightweight inline Markdown renderer for reasoning, commentary & plan items (code, bold, italic, links). */
function RichInlineText({
  text,
  deviceId,
  onNavigate,
}: {
  text: string
  deviceId?: string
  onNavigate?: () => void
}) {
  if (!text) return null
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\((?:#\/[^\s)]+|https?:\/\/[^\s)]+)\))/g
  const parts = text.split(tokenRe)
  return (
    <>
      {parts.map((part, i) => {
        if (!part) return null
        if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
          return (
            <code key={i} className="ai-inline-code">
              {part.slice(1, -1)}
            </code>
          )
        }
        if (part.length >= 4 && part.startsWith('**') && part.endsWith('**')) {
          return <strong key={i}>{part.slice(2, -2)}</strong>
        }
        const linkMatch = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/.exec(part)
        if (linkMatch) {
          const label = linkMatch[1]
          const href = linkMatch[2]
          const isInternal = href.startsWith('#/')
          const resolved = isInternal ? resolveWidgetHref(href, deviceId) || href : href
          return (
            <a
              key={i}
              href={resolved}
              className={isInternal ? 'ai-inline-link' : 'ai-inline-ext'}
              target={isInternal ? undefined : '_blank'}
              rel={isInternal ? undefined : 'noopener noreferrer'}
              onClick={isInternal ? onNavigate : undefined}
            >
              {label}
            </a>
          )
        }
        return <span key={i}>{part}</span>
      })}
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
 * Parse Codex reasoning summary text into structured titled sections and a scannable headline.
 * Preserves preamble text before the first heading, supports line-start **Bold Headings**,
 * Markdown ### headings, and numbered 1. steps without falsely splitting inline bold phrases.
 */
export function parseReasoningSummary(rawText: string): {
  headline: string
  sections: ReasoningSection[]
  hasDetail: boolean
} {
  const raw = rawText.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!raw) return { headline: '', sections: [], hasDetail: false }

  const sections: ReasoningSection[] = []
  // Match line-start **Bold Heading** or Markdown ### Heading (never splitting inline **a** and **b**).
  const headingRe = /(?:^|\n)\s*(?:\*\*([^*\n]{2,140})\*\*|#{2,4}\s+([^\n]{2,140}))(?=\s*(?:\n|$))/g
  const matches = Array.from(raw.matchAll(headingRe))

  if (matches.length > 0) {
    const firstIdx = matches[0].index ?? 0
    if (firstIdx > 0) {
      const preamble = raw.slice(0, firstIdx).trim()
      if (preamble) {
        sections.push({ title: '', body: preamble })
      }
    }
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i]
      const title = stripHeadingMarkdown(m[1] || m[2] || '')
      const start = (m.index ?? 0) + m[0].length
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? raw.length) : raw.length
      const body = raw.slice(start, end).trim()
      if (title || body) sections.push({ title, body })
    }
    const titled = sections.filter((s) => s.title)
    const latest = titled[titled.length - 1] || sections[0]
    return {
      headline: clipText(latest?.title || stripHeadingMarkdown(latest?.body || ''), 64),
      sections,
      hasDetail: sections.some((s) => s.body.length > 0) || sections.length > 1,
    }
  }

  // Fallback: check numbered steps (1. ...\n2. ...)
  const numberedLines = raw.split('\n').filter((l) => /^\s*\d+[.)]\s+\S/.test(l))
  if (numberedLines.length >= 2) {
    const blocks = raw.split(/(?=(?:^|\n)\s*\d+[.)]\s+)/)
    for (const blk of blocks) {
      const t = blk.trim()
      if (!t) continue
      const firstNl = t.indexOf('\n')
      if (firstNl > 0) {
        sections.push({ title: stripHeadingMarkdown(t.slice(0, firstNl)), body: t.slice(firstNl + 1).trim() })
      } else {
        sections.push({ title: '', body: t })
      }
    }
    const lastLine = numberedLines[numberedLines.length - 1].replace(/^\s*\d+[.)]\s+/, '')
    return {
      headline: clipText(stripHeadingMarkdown(lastLine), 60),
      sections,
      hasDetail: true,
    }
  }

  // Plain prose fallback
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

export function extractLiveThought(rawText: string): string {
  const raw = rawText.trim()
  if (!raw) return ''
  const parsed = parseReasoningSummary(raw)
  const isCleanTail = (s: string) => s.length > 2 && !/^[`~*#=\-_.:;，。]+$/.test(s)
  if (parsed.sections.length > 0 && parsed.sections.some((s) => s.title)) {
    const titled = parsed.sections.filter((s) => s.title)
    const latest = titled[titled.length - 1]
    const bodyLines = latest.body
      .split(/\r?\n/)
      .map((l) => stripHeadingMarkdown(l))
      .filter(isCleanTail)
    const tail = bodyLines.length > 0 ? bodyLines[bodyLines.length - 1] : ''
    if (tail && tail !== latest.title) {
      return clipText(`${latest.title} · ${tail}`, 78)
    }
    return clipText(latest.title, 78)
  }
  const lines = raw
    .split(/\r?\n/)
    .map((l) => stripHeadingMarkdown(l))
    .filter(isCleanTail)
  if (lines.length > 0) {
    return clipText(lines[lines.length - 1], 78)
  }
  return clipText(parsed.headline, 78)
}

export function summarizeCommand(
  cmd: string,
  langOrEn: Lang | boolean,
): { oneLine: string; lineCount: number; isMultiline: boolean } {
  const rich = summarizeCommandRich(cmd, undefined, langOrEn)
  return { oneLine: rich.oneLine, lineCount: rich.lineCount, isMultiline: rich.isMultiline }
}

export type LiveThinkingState = {
  kind: 'waiting' | 'action' | 'thinking' | 'writing' | 'status'
  tag?: string
  text: string
  thoughtText?: string
}

export function deriveLiveThinkingState(
  turn: Turn,
  waitingAsk: Ask | undefined,
  runningCmd: CommandItem | undefined,
  runningTool: ToolItem | undefined,
  runningReason: ReasoningItem | undefined,
  langOrEn: Lang | boolean,
  waitingFallback: string,
  waitingQuestion?: UserQuestion,
): LiveThinkingState {
  if (waitingQuestion) {
    const title = waitingQuestion.title || waitingQuestion.questions[0]?.header || waitingQuestion.questions[0]?.question || ''
    return {
      kind: 'waiting',
      tag: translateAssistant(langOrEn, 'as_tlLiveTagQuestion'),
      text: title
        ? translateAssistant(langOrEn, 'as_tlLiveWaitingQuestion', { title: clipText(title, 38) })
        : translateAssistant(langOrEn, 'as_tlLiveWaitingQuestionGeneric'),
    }
  }

  if (waitingAsk) {
    const label = waitingAsk.label ? clipText(waitingAsk.label, 38) : ''
    return {
      kind: 'waiting',
      tag: translateAssistant(langOrEn, 'as_tlLiveTagApproval'),
      text: label ? translateAssistant(langOrEn, 'as_tlLiveWaitingLabel', { label }) : waitingFallback,
    }
  }

  const runningFileChange = [...turn.items]
    .reverse()
    .find((it): it is FileChangeItem => it.kind === 'file_change' && it.state === 'running')
  if (runningFileChange) {
    const count = runningFileChange.changes.length
    return {
      kind: 'action',
      tag: translateAssistant(langOrEn, 'as_tlLiveTagPatch'),
      text:
        count > 0
          ? translateAssistant(langOrEn, 'as_tlLivePatchCount', { count })
          : translateAssistant(langOrEn, 'as_tlLivePatchGeneric'),
    }
  }

  const runningTools = turn.items.filter((it): it is ToolItem => it.kind === 'tool' && it.state === 'running')
  if (runningTools.length > 1) {
    return {
      kind: 'action',
      tag: translateAssistant(langOrEn, 'as_tlLiveTagParallel'),
      text: translateAssistant(langOrEn, 'as_tlLiveParallelTools', { count: runningTools.length }),
    }
  }

  if (runningCmd) {
    const rich = summarizeCommandRich(runningCmd.displayCommand || runningCmd.command, runningCmd.actionKind, langOrEn)
    return {
      kind: 'action',
      tag: commandSemanticLabel(rich.semanticKind, langOrEn),
      text: rich.oneLine
        ? translateAssistant(langOrEn, 'as_tlLiveRunningCmd', { cmd: clipText(rich.oneLine, 44) })
        : translateAssistant(langOrEn, 'as_tlLiveRunningCmdGeneric'),
    }
  }

  if (runningTool) {
    const label = localizedToolLabel(runningTool.name, runningTool.label, langOrEn, runningTool.server)
    const detail = runningTool.detail ? clipText(runningTool.detail, 24) : ''
    const text = detail
      ? translateAssistant(langOrEn, 'as_tlLiveRunningToolDetail', { label, detail })
      : translateAssistant(langOrEn, 'as_tlLiveRunningTool', { label })
    if (runningTool.name === 'control_ui' || runningTool.name === 'open_page') {
      return {
        kind: 'action',
        tag: translateAssistant(langOrEn, 'as_tlLiveTagControl'),
        text,
      }
    }
    return {
      kind: 'action',
      tag: translateAssistant(langOrEn, 'as_tlLiveTagTool'),
      text,
    }
  }

  if (turn.answer.trim()) {
    return {
      kind: 'writing',
      text: translateAssistant(langOrEn, 'as_tlLiveWriting'),
    }
  }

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
        tag: translateAssistant(langOrEn, 'as_tlLiveTagThinking'),
        text: line,
        thoughtText: activeThoughtItem.text,
      }
    }
  }

  const activePlan = [...turn.items].reverse().find((it): it is PlanItem => it.kind === 'plan')
  if (activePlan) {
    const currentStep = activePlan.steps.find(
      (s) => s.status === 'inProgress' || s.status === 'in_progress' || s.status === 'running' || s.status === 'active',
    )
    if (currentStep?.step) {
      return {
        kind: 'status',
        tag: translateAssistant(langOrEn, 'as_tlLiveTagPlan'),
        text: translateAssistant(langOrEn, 'as_tlLivePlanStep', { step: clipText(currentStep.step, 42) }),
      }
    }
    const doneSteps = activePlan.steps.filter((s) => s.status === 'completed').length
    if (doneSteps > 0 && doneSteps < activePlan.steps.length) {
      return {
        kind: 'status',
        tag: translateAssistant(langOrEn, 'as_tlLiveTagPlan'),
        text: translateAssistant(langOrEn, 'as_tlLivePlanProgress', {
          done: doneSteps,
          total: activePlan.steps.length,
        }),
      }
    }
  }

  if (runningReason) {
    return {
      kind: 'thinking',
      tag: translateAssistant(langOrEn, 'as_tlLiveTagThinking'),
      text: translateAssistant(langOrEn, 'as_tlLiveReasoningNext'),
    }
  }

  const latestItem = [...turn.items].reverse().find((it) => it.kind !== 'reasoning')
  if (latestItem) {
    if (latestItem.kind === 'command') {
      const failed = latestItem.state === 'failed' || (latestItem.exitCode !== undefined && latestItem.exitCode !== 0)
      if (failed) {
        return {
          kind: 'status',
          text: translateAssistant(langOrEn, 'as_tlLiveCmdErrAdjust'),
        }
      }
      const cmdCount = turn.items.filter((it) => it.kind === 'command').length
      return {
        kind: 'status',
        text:
          cmdCount > 1
            ? translateAssistant(langOrEn, 'as_tlLiveCmdsMulti', { count: cmdCount })
            : translateAssistant(langOrEn, 'as_tlLiveCmdOne'),
      }
    }
    if (latestItem.kind === 'tool') {
      if (latestItem.state === 'failed') {
        return {
          kind: 'status',
          text: translateAssistant(langOrEn, 'as_tlLiveToolErrAdjust'),
        }
      }
      const label = localizedToolLabel(latestItem.name, latestItem.label, langOrEn, latestItem.server)
      const detail = latestItem.detail ? clipText(latestItem.detail, 20) : ''
      if (latestItem.change) {
        return {
          kind: 'status',
          text: detail
            ? translateAssistant(langOrEn, 'as_tlLiveToolAppliedDetail', { label, detail })
            : translateAssistant(langOrEn, 'as_tlLiveToolApplied', { label }),
        }
      }
      return {
        kind: 'status',
        text: detail
          ? translateAssistant(langOrEn, 'as_tlLiveToolReviewedDetail', { label, detail })
          : translateAssistant(langOrEn, 'as_tlLiveToolReviewed', { label }),
      }
    }
    if (latestItem.kind === 'file_change') {
      return {
        kind: 'status',
        text: translateAssistant(langOrEn, 'as_tlLiveFileChanged'),
      }
    }
    if (latestItem.kind === 'widget') {
      return {
        kind: 'status',
        text: translateAssistant(langOrEn, 'as_tlLiveWidgetPrepared'),
      }
    }
    if (latestItem.kind === 'commentary') {
      return {
        kind: 'status',
        text: translateAssistant(langOrEn, 'as_tlLiveAdvancing'),
      }
    }
  }

  if (turn.meta?.remoteDeviceName) {
    return {
      kind: 'status',
      text: translateAssistant(langOrEn, 'as_tlLiveConnectingRemote', { device: turn.meta.remoteDeviceName }),
    }
  }
  return {
    kind: 'status',
    text: translateAssistant(langOrEn, 'as_tlLiveConnectingLocal'),
  }
}

/* Extract a crisp bilingual stat pill from structured tool outputs when backend didn't supply one. */
function extractToolStat(output: string | undefined, name: string, langOrEn: Lang | boolean): string {
  if (!output) return ''
  const trimmed = output.trim()
  if (!trimmed || (trimmed[0] !== '[' && trimmed[0] !== '{')) return ''
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (Array.isArray(parsed)) {
      const count = parsed.length
      if (name === 'list_boards') return translateAssistant(langOrEn, 'as_tlStatBoards', { count })
      if (name === 'list_alerts') return translateAssistant(langOrEn, 'as_tlStatAlerts', { count })
      if (name === 'list_devices') return translateAssistant(langOrEn, 'as_tlStatHosts', { count })
      if (name === 'list_dashboards') return translateAssistant(langOrEn, 'as_tlStatViews', { count })
      if (name === 'list_templates') return translateAssistant(langOrEn, 'as_tlStatTemplates', { count })
      if (name === 'list_job_days') return translateAssistant(langOrEn, 'as_tlStatDays', { count })
      return translateAssistant(langOrEn, 'as_itemsCount', { count })
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      if (name === 'get_target_history') {
        if (Array.isArray(obj.probes) && obj.probes.length > 0)
          return translateAssistant(langOrEn, 'as_tlStatProbes', { count: obj.probes.length })
        if (Array.isArray(obj.status) && obj.status.length > 0)
          return translateAssistant(langOrEn, 'as_tlStatStates', { count: obj.status.length })
        if (Array.isArray(obj.processes))
          return translateAssistant(langOrEn, 'as_tlStatSamples', { count: obj.processes.length })
        return ''
      }
      if (name === 'get_storage' && typeof obj.totalBytes === 'number' && obj.totalBytes > 0) {
        return `${(obj.totalBytes / (1024 * 1024)).toFixed(1)} MB`
      }
      if (Array.isArray(obj.passages))
        return translateAssistant(langOrEn, 'as_tlStatHits', { count: obj.passages.length })
      if (Array.isArray(obj.rows))
        return translateAssistant(langOrEn, 'as_tlStatRows', { count: obj.rows.length })
      if (Array.isArray(obj.items))
        return translateAssistant(langOrEn, 'as_itemsCount', { count: obj.items.length })
      if (Array.isArray(obj.archives))
        return translateAssistant(langOrEn, 'as_tlStatArchives', { count: obj.archives.length })
      if (Array.isArray(obj.tools))
        return translateAssistant(langOrEn, 'as_tlStatTools', { count: obj.tools.length })
      if (Array.isArray(obj.processes))
        return translateAssistant(langOrEn, 'as_tlStatProcs', { count: obj.processes.length })
      if (Array.isArray(obj.collectors))
        return translateAssistant(langOrEn, 'as_tlStatCollectors', { count: obj.collectors.length })
    }
  } catch {
    /* Non-JSON output. */
  }
  return ''
}

/* ---------- Terminal Line Classifier & ANSI Renderer ---------- */

const MAX_COLORED_LINES = 500
const TERMINAL_PREVIEW_CAP = 120

function classifyPlainTerminalLine(line: string): string {
  const trimmed = line.trim()
  if (!trimmed) return ''
  if (/^##\s+/.test(trimmed)) return 'is-branch'
  if (/^@@\s+.*@@/.test(trimmed)) return 'is-hunk'
  if (/^\+(?!\+\+)/.test(line) || /^(?:A|AM)\s+/.test(line)) return 'is-add'
  if (/^-(?!--)/.test(line) || /^D\s+/.test(line)) return 'is-del'
  if (/^\?\?\s+/.test(line) || /^\s*M\s+/.test(line) || /^MM\s+/.test(line)) return 'is-mod'
  if (/^[-=─━\s]{6,}$/.test(trimmed)) return 'is-sep'
  if (/^(?:---\s+FAIL:|FAIL\b|✗\s|×\s)/.test(trimmed)) return 'is-err'
  if (/^(?:---\s+PASS:|PASS\b|ok\s+\S+|✓\s)/.test(trimmed)) return 'is-ok'
  if (
    /^(?:fatal|error|err):/i.test(trimmed) ||
    /\b(?:ERROR|FATAL|EXCEPTION|FAILED|DENIED|REFUSED|CRITICAL|PANIC|TIMEOUT)\b/.test(trimmed)
  ) {
    return 'is-err'
  }
  if (/^(?:warn|warning):/i.test(trimmed) || /\b(?:WARN|WARNING|DEPRECATED|SKIPPED)\b/.test(trimmed)) {
    return 'is-warn'
  }
  if (/\b(?:PASSED|SUCCESS|READY|HEALTHY|LISTENING|RUNNING|CONNECTED|200\s+OK)\b/.test(trimmed)) {
    return 'is-ok'
  }
  return ''
}

function renderEnrichedPlainTokens(line: string) {
  // Highlight URLs, host:port pairs, PIDs, and socket states inside non-ANSI output.
  const tokenRe = /(https?:\/\/[^\s"'<>]+|\b(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}\b|\[::\]:\d{1,5}|\bPID[=:\s]+\d+\b|\b(?:LISTENING|ESTABLISHED|TIME_WAIT|CLOSE_WAIT)\b)/gi
  const parts = line.split(tokenRe)
  if (parts.length === 1) return line
  return parts.map((p, idx) => {
    if (!p) return null
    if (/^https?:\/\//i.test(p)) {
      return (
        <a key={idx} className="ai-tl-url" href={p} target="_blank" rel="noopener noreferrer">
          {p}
        </a>
      )
    }
    if (/^(?:\d{1,3}\.){3}\d{1,3}:\d+$|^\[::\]:\d+$/.test(p)) {
      return (
        <span key={idx} className="ai-tl-path">
          {p}
        </span>
      )
    }
    if (/^PID[=:\s]+\d+$/i.test(p)) {
      return (
        <span key={idx} className="ai-tl-num">
          {p}
        </span>
      )
    }
    if (/^(?:LISTENING|ESTABLISHED)$/i.test(p)) {
      return (
        <span key={idx} className="ai-tl-ok">
          {p}
        </span>
      )
    }
    if (/^(?:TIME_WAIT|CLOSE_WAIT)$/i.test(p)) {
      return (
        <span key={idx} className="ai-tl-warn">
          {p}
        </span>
      )
    }
    return p
  })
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
    return (
      <a className="ai-tl-url" href={trimmed} target="_blank" rel="noopener noreferrer">
        {val}
      </a>
    )
  }
  if (/^(?:[A-Za-z]:\\|\\\\|\/[\w.-]+\/)/.test(trimmed)) {
    return <span className="ai-tl-path">{val}</span>
  }
  if (
    /^\d{4}[-/]\d{2}[-/]\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/.test(trimmed) ||
    /^\d+(?:\.\d+)?(?:\s*(?:ms|s|m|%|KB|MB|GB|B))?$/i.test(trimmed)
  ) {
    return <span className="ai-tl-num">{val}</span>
  }
  return <span className="ai-tl-val">{renderEnrichedPlainTokens(val)}</span>
}

function renderSingleTerminalLine(line: ReturnType<typeof parseAnsiOutput>[number]) {
  if (line.hasAnsi) {
    return line.spans.map((sp, i) => (
      <span
        key={i}
        style={{
          color: sp.fg,
          backgroundColor: sp.bg,
          fontWeight: sp.bold ? 600 : undefined,
          opacity: sp.dim ? 0.65 : undefined,
          fontStyle: sp.italic ? 'italic' : undefined,
          textDecoration: [sp.underline ? 'underline' : '', sp.strike ? 'line-through' : ''].filter(Boolean).join(' ') || undefined,
        }}
      >
        {sp.text}
      </span>
    ))
  }

  const plain = line.plain
  const cls = classifyPlainTerminalLine(plain)
  if (cls) {
    return <span className={`ai-tl ${cls}`}>{renderEnrichedPlainTokens(plain)}</span>
  }

  // Git log lines
  const gitLog = /^([0-9a-f]{7,40})(\s+)(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2}(?:\s*[+-]\d{4})?)?)(\s+)(.*)$/.exec(plain)
  if (gitLog) {
    return (
      <span className="ai-tl">
        <span className="ai-tl-hash">{gitLog[1]}</span>
        {gitLog[2]}
        <span className="ai-tl-num">{gitLog[3]}</span>
        {gitLog[4]}
        <span className="ai-tl-val">{gitLog[5]}</span>
      </span>
    )
  }

  // Key : Value lines (PowerShell Format-List, YAML, JSON keys)
  const kv = /^(\s*"?)([A-Za-z_][\w.-]{0,36})("?\s*:\s*)(.*)$/.exec(plain)
  if (kv && !/^https?$/i.test(kv[2])) {
    return (
      <span className="ai-tl">
        {kv[1]}
        <span className="ai-tl-key">{kv[2]}</span>
        <span className="ai-tl-punct">{kv[3]}</span>
        {renderTerminalValue(kv[4])}
      </span>
    )
  }

  // Standalone paths
  if (/^\s*(?:"?[A-Za-z]:\\|\\\\)/.test(plain)) {
    return <span className="ai-tl is-path">{plain}</span>
  }

  return <span className="ai-tl">{renderEnrichedPlainTokens(plain)}</span>
}

/* Lightweight linear line counter used while CommandRow is collapsed to avoid ANSI parsing. */
export function countOutputLines(raw?: string): number {
  if (!raw) return 0
  let end = raw.length
  while (end > 0 && (raw.charCodeAt(end - 1) === 10 || raw.charCodeAt(end - 1) === 13)) {
    end--
  }
  if (end === 0) return 0
  let lines = 1
  for (let i = 0; i < end; i++) {
    if (raw.charCodeAt(i) === 10) lines++
  }
  return lines
}

/* Lightweight linear diff +/- counter used while FileChangeRow/AgentTimeline is collapsed. */
export function countUnifiedDiffStats(diff?: string): { add: number; del: number } {
  if (!diff) return { add: 0, del: 0 }
  let add = 0
  let del = 0
  let start = 0
  const len = diff.length
  while (start < len) {
    let end = diff.indexOf('\n', start)
    if (end < 0) end = len
    const ch = diff.charCodeAt(start)
    if (ch === 43 /* '+' */) {
      if (!(end - start >= 4 && diff.startsWith('+++ ', start))) add++
    } else if (ch === 45 /* '-' */) {
      if (!(end - start >= 4 && diff.startsWith('--- ', start))) del++
    }
    start = end + 1
  }
  return { add, del }
}

const EMPTY_PARSED_LINES: ParsedTerminalLine[] = []
const EMPTY_TIMELINE_BLOCKS: TimelineBlock[] = []
const EMPTY_COALESCED: CoalescedEntry[] = []

/* ---------- Individual Codex Hairline Rows ---------- */

const ReasoningRow = memo(function ReasoningRow({
  item,
  forceOpen,
  deviceId,
  onNavigate,
}: {
  item: ReasoningItem
  forceOpen?: boolean | null
  deviceId?: string
  onNavigate?: () => void
}) {
  const { t } = useI18n()
  const detailId = useId()
  const [open, setOpen] = useState(false)
  const [tall, setTall] = useState(false)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(copyTimer.current), [])
  useEffect(() => {
    if (forceOpen !== undefined && forceOpen !== null) setOpen(forceOpen)
  }, [forceOpen])

  const running = item.state === 'running'
  const parsed = useMemo(() => parseReasoningSummary(item.text), [item.text])
  const dur = formatMs(item.durationMs)
  const label = parsed.headline
    ? parsed.headline
    : running
      ? t('as_tlThinkingEllipsis')
      : dur
        ? t('as_tlThoughtFor', { dur })
        : t('as_tlReasonedDone')

  const expandable = parsed.hasDetail || item.text.trim().length > 0

  const copyReasoning = (e: React.MouseEvent) => {
    e.stopPropagation()
    void copyText(item.text).then((ok) => {
      if (!ok) return
      setCopied(true)
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 1200)
    })
  }

  return (
    <div className={`ai-rail-item ai-rail-reason${open ? ' is-open' : ''}`} data-state={item.state}>
      <div className="ai-rail-row-wrap">
        <button
          type="button"
          className="ai-rail-row"
          disabled={!expandable}
          aria-expanded={expandable ? open : undefined}
          aria-controls={expandable ? detailId : undefined}
          onClick={() => expandable && setOpen((v) => !v)}
        >
          <span className={`ai-rail-ic is-reason${running ? ' is-spin' : ''}`} aria-hidden="true">
            <Glyph name="sparkle" size={12} />
          </span>
          <span className="ai-rail-tag">{running ? t('as_tlTagThinking') : t('as_tlTagThought')}</span>
          <span className={`ai-rail-text${running ? ' ai-shimmer' : ''}`}>{label}</span>
          <span className="ai-rail-meta">
            {parsed.sections.length > 1 && (
              <span>{t('as_tlReasonSections', { count: parsed.sections.length })}</span>
            )}
            {dur && <span>{dur}</span>}
          </span>
          {expandable && <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />}
        </button>
        {expandable && (
          <button
            type="button"
            className="ai-ca-mini-btn"
            title={copied ? t('as_copied') : t('as_tlCopyReasoning')}
            aria-label={t('as_tlCopyReasoning')}
            onClick={copyReasoning}
          >
            <Glyph name={copied ? 'check' : 'copy'} size={11} />
          </button>
        )}
      </div>
      {open && expandable && (
        <div id={detailId} className={`ai-rail-detail ai-rail-reason-detail${tall ? ' is-tall' : ''}`}>
          {parsed.sections.map((sec, idx) => {
            const hideDupTitle = idx === 0 && parsed.sections.length === 1 && sec.title === parsed.headline
            return (
              <div key={idx} className="ai-rail-reason-sec">
                {sec.title && !hideDupTitle && <b>{sec.title}</b>}
                {sec.body && (
                  <p>
                    <RichInlineText text={sec.body} deviceId={deviceId} onNavigate={onNavigate} />
                  </p>
                )}
              </div>
            )
          })}
          {item.text.length > 480 && (
            <div className="ai-rail-detail-acts">
              <button type="button" onClick={() => setTall((v) => !v)}>
                {tall ? t('as_tlCompactHeight') : t('as_tlFullHeight')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

const PlanRow = memo(function PlanRow({
  item,
  live,
  deviceId,
  onNavigate,
}: {
  item: PlanItem
  live: boolean
  deviceId?: string
  onNavigate?: () => void
}) {
  const { t } = useI18n()
  const done = item.steps.filter((s) => s.status === 'completed').length
  const failedCount = item.steps.filter((s) => s.status === 'failed').length
  const total = item.steps.length
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  const allDone = total > 0 && done === total
  const [open, setOpen] = useState(live)
  const [copied, setCopied] = useState(false)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(copyTimer.current), [])

  const activeStep = item.steps.find(
    (s) => s.status === 'inProgress' || s.status === 'in_progress' || s.status === 'running' || s.status === 'active',
  )

  useEffect(() => {
    if (allDone && !live) setOpen(false)
  }, [allDone, live])

  const copyPlan = (e: React.MouseEvent) => {
    e.stopPropagation()
    const md = [
      item.explanation ? `> ${item.explanation}\n` : '',
      ...item.steps.map((s) => `- [${s.status === 'completed' ? 'x' : ' '}] ${s.step}`),
    ]
      .filter(Boolean)
      .join('\n')
    void copyText(md).then((ok) => {
      if (!ok) return
      setCopied(true)
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 1200)
    })
  }

  return (
    <div
      className={`ai-rail-item ai-rail-plan${open ? ' is-open' : ''}${allDone ? ' is-complete' : ''}${failedCount > 0 ? ' has-fail' : ''}`}
      role="region"
      aria-label={t('as_tlPlanAria')}
    >
      <div className="ai-rail-row-wrap">
        <button type="button" className="ai-rail-row" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <span
            className={`ai-rail-ic is-plan${allDone ? ' is-ok' : failedCount > 0 ? ' is-err' : !live && done < total ? ' is-warn' : ''}`}
            aria-hidden="true"
          >
            <Glyph name={allDone ? 'check' : 'list'} size={12} />
          </span>
          <span className="ai-rail-tag">{t('as_tlLiveTagPlan')}</span>
          <span className="ai-rail-text">
            {activeStep
              ? activeStep.step
              : allDone
                ? t('as_tlPlanAllDone')
                : item.explanation || t('as_tlPlanDefault')}
          </span>
          <span
            className="ai-plan-prog"
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={t('as_tlPlanPctAria', { pct })}
          >
            <i style={{ width: `${pct}%` }} />
          </span>
          <span className="ai-rail-meta">
            {done}/{total} · {pct}%
          </span>
          <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
        </button>
        <button
          type="button"
          className="ai-ca-mini-btn"
          title={copied ? t('as_tlPlanCopied') : t('as_tlPlanCopyTitle')}
          aria-label={t('as_tlPlanCopyAria')}
          onClick={copyPlan}
        >
          <Glyph name={copied ? 'check' : 'copy'} size={11} />
        </button>
      </div>
      {open && (
        <div className="ai-rail-plan-body">
          {item.explanation && (
            <p className="ai-rail-plan-exp">
              <RichInlineText text={item.explanation} deviceId={deviceId} onNavigate={onNavigate} />
            </p>
          )}
          <ol className="ai-rail-plan-steps">
            {item.steps.map((step, i) => {
              const normStatus =
                step.status === 'in_progress' || step.status === 'running' || step.status === 'active'
                  ? 'inProgress'
                  : step.status === 'completed' || step.status === 'failed' || step.status === 'skipped'
                    ? step.status
                    : 'pending'
              return (
                <li key={i} data-status={normStatus}>
                  <span className="ai-ca-plan-dot" aria-hidden="true">
                    {normStatus === 'completed' ? (
                      <Glyph name="check" size={9} />
                    ) : normStatus === 'failed' ? (
                      <Glyph name="close" size={8} />
                    ) : null}
                  </span>
                  <span className="ai-plan-step-idx">{i + 1}.</span>
                  <span className="ai-plan-step-copy">
                    <RichInlineText text={step.step} deviceId={deviceId} onNavigate={onNavigate} />
                  </span>
                  {normStatus === 'inProgress' && (
                    <span className="ai-plan-step-live">{t('as_tlPlanStepActive')}</span>
                  )}
                </li>
              )
            })}
          </ol>
        </div>
      )}
    </div>
  )
})

const CommandRow = memo(function CommandRow({ item, forceOpen }: { item: CommandItem; forceOpen?: boolean | null }) {
  const { lang, t } = useI18n()
  const running = item.state === 'running'
  const declined = item.state === 'declined'
  const stopped = item.state === 'stopped'
  const failed = !declined && !stopped && (item.state === 'failed' || (item.exitCode !== undefined && item.exitCode !== 0))

  // Codex standard: keep actively running AND failed commands open so errors are immediately visible!
  const [open, setOpen] = useState(running || failed)
  const [userToggled, setUserToggled] = useState(false)
  const [wrap, setWrap] = useState(true)
  const [showLineNums, setShowLineNums] = useState(false)
  const [tall, setTall] = useState(false)
  const [showAllLines, setShowAllLines] = useState(false)
  const [filterText, setFilterText] = useState('')
  const [copied, setCopied] = useState(false)
  const [copiedOut, setCopiedOut] = useState<'' | 'out' | 'both'>('')

  const preRef = useRef<HTMLPreElement>(null)
  const stickBottomRef = useRef(true)
  const cmdCopyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const outCopyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      clearTimeout(cmdCopyTimer.current)
      clearTimeout(outCopyTimer.current)
    },
    [],
  )

  const rawCmd = redactSensitiveCommand(item.displayCommand || item.command)
  const cmdSummary = useMemo(
    () => summarizeCommandRich(item.displayCommand || item.command, item.actionKind, lang),
    [item.displayCommand, item.command, item.actionKind, lang],
  )
  const parsedLines = useMemo(
    () => (open ? parseAnsiOutput(item.output || '') : EMPTY_PARSED_LINES),
    [open, item.output],
  )
  const lineCount = useMemo(
    () => (open ? parsedLines.length : countOutputLines(item.output)),
    [open, parsedLines.length, item.output],
  )
  const filteredLines = useMemo(() => {
    if (!open) return EMPTY_PARSED_LINES
    const q = filterText.trim().toLowerCase()
    if (!q) return parsedLines
    return parsedLines.filter((l) => l.plain.toLowerCase().includes(q))
  }, [open, parsedLines, filterText])

  // i18n-exempt: matches Go backend terminal truncation sentinel string
  const isTruncatedByBackend = open && !!item.output?.includes('…（输出过长已截断）')
  const visibleLines = useMemo(() => {
    if (!open) return EMPTY_PARSED_LINES
    const src = filteredLines
    if (showAllLines || filterText.trim() || src.length <= TERMINAL_PREVIEW_CAP) {
      return src.slice(0, MAX_COLORED_LINES)
    }
    return src.slice(0, TERMINAL_PREVIEW_CAP)
  }, [open, filteredLines, showAllLines, filterText])
  const hiddenCount = Math.max(0, filteredLines.length - visibleLines.length)

  const errPreview = useMemo(
    () => (failed && !open && item.output ? extractLastMeaningfulLine(item.output) : ''),
    [failed, open, item.output],
  )
  const exitHint = explainExitCode(item.exitCode, lang)

  useEffect(() => {
    if (forceOpen !== undefined && forceOpen !== null) {
      setUserToggled(true)
      setOpen(forceOpen)
    }
  }, [forceOpen])

  useEffect(() => {
    if (userToggled) return
    setOpen(running || failed)
  }, [running, failed, userToggled])

  useEffect(() => {
    if (running && open && stickBottomRef.current && preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight
    }
  }, [item.output, running, open])

  const copyCmd = (e: React.MouseEvent) => {
    e.stopPropagation()
    void copyText(cmdSummary.cleanCommand || rawCmd).then((ok) => {
      if (!ok) return
      setCopied(true)
      clearTimeout(cmdCopyTimer.current)
      cmdCopyTimer.current = setTimeout(() => setCopied(false), 1200)
    })
  }

  const copyOut = (mode: 'out' | 'both') => (e: React.MouseEvent) => {
    e.stopPropagation()
    const cleanOut = stripAnsi(item.output || '')
    const payload =
      mode === 'both'
        ? `\`\`\`sh\n$ ${cmdSummary.cleanCommand || rawCmd}\n\`\`\`\n\n\`\`\`text\n${cleanOut}\n\`\`\``
        : cleanOut
    if (!payload) return
    void copyText(payload).then((ok) => {
      if (!ok) return
      setCopiedOut(mode)
      clearTimeout(outCopyTimer.current)
      outCopyTimer.current = setTimeout(() => setCopiedOut(''), 1200)
    })
  }

  const verbLabel = commandSemanticLabel(cmdSummary.semanticKind, lang)
  const slowCmd = (item.durationMs || 0) >= 5000

  return (
    <div
      className={`ai-rail-item ai-rail-cmd${open ? ' is-open' : ''}${failed ? ' is-failed' : ''}`}
      data-state={item.state}
    >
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
          <span
            className={`ai-rail-ic${failed ? ' is-err' : declined ? ' is-warn' : stopped ? ' is-stopped' : running ? '' : ' is-ok'}`}
            aria-hidden="true"
          >
            {running ? (
              <i className="ai-spin" />
            ) : failed || declined ? (
              <Icon name="alert" size={12} />
            ) : (
              <Glyph name="terminal" size={12} />
            )}
          </span>
          <span className={`ai-rail-tag is-cmd-${cmdSummary.semanticKind}`}>{verbLabel}</span>
          <code className="ai-rail-code" title={rawCmd}>
            $ {cmdSummary.oneLine}
          </code>
          <span className="ai-rail-meta">
            {lineCount > 0 && !running && (
              <span>{t('as_tlLinesShort', { count: lineCount })}</span>
            )}
            {item.durationMs ? (
              <span className={slowCmd ? 'is-slow' : undefined}>{formatMs(item.durationMs)}</span>
            ) : null}
            {stopped && <span className="ai-rail-stopped-tag">{t('as_tlStopped')}</span>}
            {declined && <span className="ai-rail-exit is-warn">{t('as_tlDeclined')}</span>}
            {!declined && !stopped && item.exitCode !== undefined && item.exitCode !== 0 && (
              <span className="ai-rail-exit is-err" title={exitHint || undefined}>
                exit {item.exitCode}
              </span>
            )}
            {running && (
              <span className="ai-rail-live-tag">
                {lineCount > 0
                  ? t('as_tlRunningLines', { count: lineCount })
                  : t('as_tlRunning')}
              </span>
            )}
          </span>
          <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
        </button>
        <button
          type="button"
          className="ai-ca-mini-btn"
          title={copied ? t('as_copied') : t('as_tlCopyCommand')}
          aria-label={t('as_tlCopyCommand')}
          onClick={copyCmd}
        >
          <Glyph name={copied ? 'check' : 'copy'} size={11} />
        </button>
      </div>
      {errPreview && <div className="ai-cmd-err-preview">{errPreview}</div>}
      {open && (
        <div className="ai-rail-console-wrap">
          <div className="ai-term-bar">
            <span className="ai-term-badge">
              <Glyph name="terminal" size={11} />
              <span>{verbLabel}</span>
            </span>
            <span className="ai-term-cwd" title={item.cwd || undefined}>
              {compactCwd(item.cwd) || t('as_tlShellOutput')}
            </span>
            <div className="ai-term-bar-r">
              {parsedLines.length > 0 && (
                <span className="ai-term-lines">{t('as_tlLinesCount', { count: parsedLines.length })}</span>
              )}
              {item.exitCode !== undefined && (
                <span
                  className={`ai-term-exit${item.exitCode === 0 ? ' is-ok' : ' is-err'}`}
                  title={exitHint || undefined}
                >
                  exit {item.exitCode}
                  {exitHint ? ` · ${exitHint}` : ''}
                </span>
              )}
              {parsedLines.length > 0 && (
                <>
                  <button
                    type="button"
                    className={`ai-term-ctl${showLineNums ? ' is-on' : ''}`}
                    title={t('as_tlToggleLineNums')}
                    aria-pressed={showLineNums}
                    onClick={() => setShowLineNums((v) => !v)}
                  >
                    #
                  </button>
                  <button
                    type="button"
                    className={`ai-term-ctl${wrap ? ' is-on' : ''}`}
                    title={t('as_tlToggleWrap')}
                    aria-pressed={wrap}
                    onClick={() => setWrap((v) => !v)}
                  >
                    {t('as_wrap')}
                  </button>
                  {parsedLines.length > 10 && (
                    <button
                      type="button"
                      className={`ai-term-ctl${tall ? ' is-on' : ''}`}
                      title={t('as_tlToggleHeight')}
                      aria-pressed={tall}
                      onClick={() => setTall((v) => !v)}
                    >
                      {tall ? t('as_tlCompactShort') : t('as_tlExpandTall')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="ai-term-copy"
                    title={t('as_tlCopyOutput')}
                    onClick={copyOut('out')}
                  >
                    <Glyph name={copiedOut === 'out' ? 'check' : 'copy'} size={11} />
                    <span>{copiedOut === 'out' ? t('as_copied') : t('as_copy')}</span>
                  </button>
                  <button
                    type="button"
                    className="ai-term-ctl"
                    title={t('as_tlCopyCmdOutMd')}
                    onClick={copyOut('both')}
                  >
                    {copiedOut === 'both' ? '✓' : 'MD'}
                  </button>
                </>
              )}
            </div>
          </div>
          {cmdSummary.isMultiline && (
            <pre className="ai-rail-cmd-full">
              <code>
                <span className="ai-term-prompt">$ </span>
                {cmdSummary.cleanCommand || rawCmd}
              </code>
            </pre>
          )}
          {parsedLines.length >= 20 && (
            <div className="ai-term-filter">
              <Glyph name="search" size={11} />
              <input
                type="search"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={t('as_tlFilterOutPlaceholder')}
                aria-label={t('as_tlFilterOutAria')}
              />
              {filterText && (
                <span className="ai-term-filter-cnt">
                  {filteredLines.length}/{parsedLines.length}
                </span>
              )}
            </div>
          )}
          {parsedLines.length > 0 ? (
            <>
              <pre
                ref={preRef}
                tabIndex={0}
                className={`ai-ca-console${wrap ? ' is-wrap' : ' is-nowrap'}${tall ? ' is-tall' : ''}${showLineNums ? ' has-ln' : ''}`}
                onScroll={(e) => {
                  const el = e.currentTarget
                  stickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 28
                }}
              >
                {visibleLines.map((line, i) => (
                  <span key={i} className="ai-term-row">
                    {showLineNums && <span className="ai-term-ln" aria-hidden="true">{i + 1}</span>}
                    <span className="ai-term-code">{renderSingleTerminalLine(line)}</span>
                    {'\n'}
                  </span>
                ))}
              </pre>
              {(hiddenCount > 0 || isTruncatedByBackend) && (
                <div className="ai-term-foot">
                  {hiddenCount > 0 && (
                    <button type="button" className="ai-term-more" onClick={() => setShowAllLines(true)}>
                      {t('as_tlShowRemainingLines', { count: hiddenCount })}
                    </button>
                  )}
                  {isTruncatedByBackend && (
                    <span className="ai-term-trunc">{t('as_tlOutputTruncated16k')}</span>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="ai-ca-console-empty">
              {running
                ? t('as_tlWaitingOutput')
                : declined
                  ? t('as_tlCmdDeclinedMsg')
                  : failed
                    ? t('as_tlCmdFailedNoStdout')
                    : t('as_tlCmdOkNoStdout')}
            </div>
          )}
        </div>
      )}
    </div>
  )
})

/* ---------- Codex Dual-Column Line-Numbered & Word-Diff File Viewer ---------- */

const DIFF_INITIAL_LINE_CAP = 120

function DiffViewer({
  fc,
  parsed: parsedProp,
  onAskExplain,
}: {
  fc: FileChangeEntry
  parsed?: ParsedUnifiedDiff
  onAskExplain?: (prompt: string) => void
}) {
  const { lang, t } = useI18n()
  const [wrap, setWrap] = useState(false)
  const [changesOnly, setChangesOnly] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [copiedDiff, setCopiedDiff] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timerRef.current), [])

  const parsed = useMemo(() => parsedProp ?? parseUnifiedDiff(fc.diff), [parsedProp, fc.diff])
  const pathMeta = useMemo(() => splitFilePath(fc.path), [fc.path])

  const filteredRows = useMemo(() => {
    const noMeta = parsed.rows.filter((r) => r.kind !== 'meta')
    if (!changesOnly) return noMeta
    return noMeta.filter((r) => r.kind === 'add' || r.kind === 'del' || r.kind === 'hunk')
  }, [parsed.rows, changesOnly])

  const visibleRows = showAll ? filteredRows : filteredRows.slice(0, DIFF_INITIAL_LINE_CAP)
  const hiddenRows = Math.max(0, filteredRows.length - visibleRows.length)

  if (!fc.diff || parsed.isBinary) {
    return (
      <div className="ai-diff-empty">
        {parsed.isBinary ? t('as_tlDiffBinary') : t('as_tlDiffNoPayload')}
      </div>
    )
  }

  return (
    <div className="ai-diff-wrap">
      <div className="ai-diff-bar">
        <span className="ai-diff-lang">{displayCodeLang(pathMeta.ext, lang)}</span>
        {parsed.hunks > 0 && (
          <span className="ai-diff-hunks">{t('as_tlDiffHunks', { count: parsed.hunks })}</span>
        )}
        <div className="ai-diff-bar-r">
          <button
            type="button"
            className={changesOnly ? 'is-on' : undefined}
            aria-pressed={changesOnly}
            onClick={() => setChangesOnly((v) => !v)}
          >
            {t('as_tlDiffChangesOnly')}
          </button>
          <button
            type="button"
            className={wrap ? 'is-on' : undefined}
            aria-pressed={wrap}
            onClick={() => setWrap((v) => !v)}
          >
            {t('as_wrap')}
          </button>
          {onAskExplain && (
            <button
              type="button"
              onClick={() => onAskExplain(t('as_tlDiffExplainPrompt', { path: fc.path }))}
            >
              {t('as_tlDiffExplainBtn')}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void copyText(fc.diff || '').then((ok) => {
                if (!ok) return
                setCopiedDiff(true)
                clearTimeout(timerRef.current)
                timerRef.current = setTimeout(() => setCopiedDiff(false), 1200)
              })
            }}
          >
            {copiedDiff ? t('as_copied') : t('as_tlDiffCopyBtn')}
          </button>
        </div>
      </div>
      <div className={`ai-diff-scroll${wrap ? ' is-wrap' : ''}`} role="region" aria-label={t('as_tlDiffRegionAria')}>
        <table className="ai-diff-table">
          <tbody>
            {visibleRows.map((row, idx) => {
              if (row.kind === 'hunk') {
                return (
                  <tr key={idx} className="ai-diff-row is-hunk">
                    <td className="ai-diff-ln" colSpan={2} aria-hidden="true">
                      @@
                    </td>
                    <td className="ai-diff-sign" aria-hidden="true" />
                    <td className="ai-diff-code">
                      <span className="ai-diff-hunk-range">{row.hunkRange}</span>
                      {row.hunkContext && <span className="ai-diff-hunk-ctx">{row.hunkContext}</span>}
                    </td>
                  </tr>
                )
              }
              if (row.kind === 'note') {
                return (
                  <tr key={idx} className="ai-diff-row is-note">
                    <td className="ai-diff-ln" colSpan={2} aria-hidden="true" />
                    <td className="ai-diff-sign" aria-hidden="true" />
                    <td className="ai-diff-code">{row.text}</td>
                  </tr>
                )
              }
              const sign = row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' '
              return (
                <tr key={idx} className={`ai-diff-row is-${row.kind}`}>
                  <td className="ai-diff-ln is-old" aria-hidden="true">
                    {row.oldLine ?? ''}
                  </td>
                  <td className="ai-diff-ln is-new" aria-hidden="true">
                    {row.newLine ?? ''}
                  </td>
                  <td className="ai-diff-sign" aria-hidden="true">
                    {sign}
                  </td>
                  <td className="ai-diff-code">
                    {row.segments ? (
                      row.segments.map((seg, si) =>
                        seg.changed ? (
                          <mark key={si} className={`ai-diff-mark is-${row.kind}`}>
                            {seg.text}
                          </mark>
                        ) : (
                          <span key={si}>{seg.text}</span>
                        ),
                      )
                    ) : (
                      row.text || '\u00a0'
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {hiddenRows > 0 && (
        <button type="button" className="ai-diff-more" onClick={() => setShowAll(true)}>
          {t('as_tlDiffMoreLines', { count: hiddenRows })}
        </button>
      )}
    </div>
  )
}

const FileChangeRow = memo(function FileChangeRow({
  item,
  forceOpen,
  onActionPrompt,
}: {
  item: FileChangeItem
  forceOpen?: boolean | null
  onActionPrompt?: (prompt: string) => void
}) {
  const { t } = useI18n()
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({})
  const [showAllFiles, setShowAllFiles] = useState(false)
  const [copiedKey, setCopiedKey] = useState('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const parsedCacheRef = useRef<Map<string, { raw: string | undefined; parsed: ParsedUnifiedDiff }>>(new Map())
  useEffect(() => () => clearTimeout(timerRef.current), [])

  const statsList = useMemo(
    () => item.changes.map((fc) => countUnifiedDiffStats(fc.diff)),
    [item.changes],
  )
  // Lazily parse full unified diffs ONLY for files that are currently open, reusing cached results.
  const parsedOpenDiffs = useMemo(() => {
    const cache = parsedCacheRef.current
    const out = new Map<string, ParsedUnifiedDiff>()
    for (const fc of item.changes) {
      if (!openMap[fc.path] || !fc.diff) continue
      const cached = cache.get(fc.path)
      if (cached && cached.raw === fc.diff) {
        out.set(fc.path, cached.parsed)
      } else {
        const parsed = parseUnifiedDiff(fc.diff)
        cache.set(fc.path, { raw: fc.diff, parsed })
        out.set(fc.path, parsed)
      }
    }
    return out
  }, [item.changes, openMap])
  const totals = useMemo(() => {
    let add = 0
    let del = 0
    let allAdd = item.changes.length > 0
    let allDel = item.changes.length > 0
    item.changes.forEach((fc, idx) => {
      add += statsList[idx].add
      del += statsList[idx].del
      const nk = normalizeFileChangeKind(fc.kind, fc.movePath)
      if (nk !== 'add') allAdd = false
      if (nk !== 'delete') allDel = false
    })
    return { add, del, allAdd, allDel }
  }, [item.changes, statsList])

  useEffect(() => {
    if (forceOpen === undefined || forceOpen === null) return
    const next: Record<string, boolean> = {}
    for (const fc of item.changes) {
      if (fc.diff) next[fc.path] = forceOpen
    }
    setOpenMap(next)
  }, [forceOpen, item.changes])

  const anyOpen = item.changes.some((fc) => openMap[fc.path])
  const toggleAll = () => {
    const target = !anyOpen
    const next: Record<string, boolean> = {}
    for (const fc of item.changes) {
      if (fc.diff) next[fc.path] = target
    }
    setOpenMap(next)
  }

  const copyAllPatches = () => {
    const full = item.changes
      .map((fc) => fc.diff || `# ${fc.kind.toUpperCase()} ${fc.path}`)
      .join('\n\n')
    void copyText(full).then((ok) => {
      if (!ok) return
      setCopiedKey('all')
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopiedKey(''), 1200)
    })
  }

  const visibleChanges = showAllFiles ? item.changes : item.changes.slice(0, 8)
  const hiddenFiles = Math.max(0, item.changes.length - visibleChanges.length)
  const count = item.changes.length
  const verb = totals.allAdd
    ? t('as_tlFilesCreated', { count })
    : totals.allDel
      ? t('as_tlFilesDeleted', { count })
      : t('as_tlFilesEdited', { count })

  return (
    <div className="ai-rail-item ai-rail-files" data-state={item.state}>
      {(item.changes.length > 1 || item.state !== 'done') && (
        <div className="ai-files-head">
          <span
            className={`ai-rail-ic${item.state === 'failed' ? ' is-err' : item.state === 'declined' ? ' is-warn' : item.state === 'stopped' ? ' is-stopped' : item.state === 'running' ? '' : ' is-ok'}`}
            aria-hidden="true"
          >
            {item.state === 'running' ? <i className="ai-spin" /> : <Glyph name="edit" size={12} />}
          </span>
          <b className="ai-files-title">{verb}</b>
          {(totals.add > 0 || totals.del > 0) && (
            <span className="ai-ca-fstats">
              {totals.add > 0 && <em className="is-add">+{totals.add}</em>}
              {totals.del > 0 && <em className="is-del">-{totals.del}</em>}
            </span>
          )}
          {item.state === 'running' && (
            <span className="ai-rail-live-tag">{t('as_tlFilesWriting')}</span>
          )}
          {item.state === 'stopped' && (
            <span className="ai-rail-stopped-tag">{t('as_tlStopped')}</span>
          )}
          {item.state === 'declined' && (
            <span className="ai-rail-exit is-warn">{t('as_tlDeclined')}</span>
          )}
          {item.state === 'failed' && (
            <span className="ai-rail-exit is-err">{t('as_tlFailedShort')}</span>
          )}
          <div className="ai-files-head-r">
            {item.changes.some((fc) => fc.diff) && (
              <button type="button" onClick={toggleAll}>
                {anyOpen ? t('as_tlCollapseAllFiles') : t('as_tlExpandAll')}
              </button>
            )}
            <button type="button" onClick={copyAllPatches}>
              {copiedKey === 'all' ? t('as_copied') : t('as_tlCopyPatch')}
            </button>
          </div>
        </div>
      )}
      {visibleChanges.map((fc, idx) => {
        const st = statsList[idx]
        const normKind = normalizeFileChangeKind(fc.kind, fc.movePath)
        const kindTag =
          normKind === 'add' ? 'ADD' : normKind === 'delete' ? 'DEL' : normKind === 'rename' ? 'MOV' : 'MOD'
        const pathMeta = splitFilePath(fc.path)
        const moveMeta = fc.movePath ? splitFilePath(fc.movePath) : null
        const isOpen = !!openMap[fc.path]
        const blocks = diffStatBlocks(st.add, st.del)
        return (
          <div key={fc.path + ':' + idx} className="ai-rail-file">
            <div className="ai-rail-row-wrap">
              <button
                type="button"
                className="ai-rail-row"
                aria-expanded={fc.diff ? isOpen : undefined}
                aria-label={`${kindTag} ${fc.path}`}
                onClick={() => fc.diff && setOpenMap((prev) => ({ ...prev, [fc.path]: !prev[fc.path] }))}
              >
                <span className={`ai-ca-fkind is-${normKind}`}>{kindTag}</span>
                <span className="ai-file-path" title={fc.movePath ? `${fc.path} → ${fc.movePath}` : fc.path}>
                  {pathMeta.dir && <span className="ai-file-dir">{pathMeta.dir}</span>}
                  <b className="ai-file-base">{pathMeta.base}</b>
                  {moveMeta && (
                    <>
                      <span className="ai-file-arrow">→</span>
                      <b className="ai-file-base">{moveMeta.base}</b>
                    </>
                  )}
                </span>
                {pathMeta.isLgmonConfig && (
                  <span className="ai-file-cfg-tag">{t('as_tlLgmonCfgTag')}</span>
                )}
                {(st.add > 0 || st.del > 0) && (
                  <span className="ai-ca-fstats">
                    {st.add > 0 && <em className="is-add">+{st.add}</em>}
                    {st.del > 0 && <em className="is-del">-{st.del}</em>}
                    <span className="ai-diff-blocks" aria-hidden="true">
                      {blocks.map((b, bi) => (
                        <i key={bi} className={`is-${b}`} />
                      ))}
                    </span>
                  </span>
                )}
                {fc.diff && <Glyph name="chevron" size={11} className={`ai-ca-chev${isOpen ? ' is-open' : ''}`} />}
              </button>
              <button
                type="button"
                className="ai-ca-mini-btn"
                title={copiedKey === fc.path ? t('as_tlCopiedPath') : t('as_tlCopyPath')}
                aria-label={t('as_tlCopyPath')}
                onClick={(e) => {
                  e.stopPropagation()
                  void copyText(fc.movePath || fc.path).then((ok) => {
                    if (!ok) return
                    setCopiedKey(fc.path)
                    clearTimeout(timerRef.current)
                    timerRef.current = setTimeout(() => setCopiedKey(''), 1200)
                  })
                }}
              >
                <Glyph name={copiedKey === fc.path ? 'check' : 'copy'} size={11} />
              </button>
            </div>
            {isOpen && (
              <DiffViewer fc={fc} parsed={parsedOpenDiffs.get(fc.path)} onAskExplain={onActionPrompt} />
            )}
          </div>
        )
      })}
      {hiddenFiles > 0 && (
        <button type="button" className="ai-diff-more" onClick={() => setShowAllFiles(true)}>
          {t('as_tlShowMoreFiles', { count: hiddenFiles })}
        </button>
      )}
    </div>
  )
})

/* ---------- Bespoke lg-monitor Adapted Tool Row ---------- */

const ToolRow = memo(function ToolRow({
  item,
  forceOpen,
  deviceId,
  onNavigate,
}: {
  item: ToolItem
  forceOpen?: boolean | null
  deviceId?: string
  onNavigate?: () => void
}) {
  const { lang, t } = useI18n()
  const [open, setOpen] = useState(false)
  const [showRawJson, setShowRawJson] = useState(false)
  const [copiedOut, setCopiedOut] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timerRef.current), [])
  useEffect(() => {
    if (forceOpen !== undefined && forceOpen !== null) setOpen(forceOpen)
  }, [forceOpen])

  const meta = useMemo(() => getToolMeta(item.name, item.server), [item.name, item.server])
  const label = useMemo(
    () => localizedToolLabel(item.name, item.label, lang, item.server),
    [item.name, item.label, lang, item.server],
  )
  const parsedArgs = useMemo(
    () => (open ? parseToolArgs(item.name, item.args, lang) : null),
    [open, item.name, item.args, lang],
  )
  const hasPayload = !!(item.args || item.output)
  const running = item.state === 'running'
  const failed = item.state === 'failed'
  const declined = item.state === 'declined'
  const stopped = item.state === 'stopped'
  const stat = useMemo(
    () => (running ? '' : item.stat || extractToolStat(item.output, item.name, lang)),
    [item.stat, item.output, item.name, lang, running],
  )
  const errSummary = useMemo(
    () => (failed ? extractToolErrorText(item.output) : ''),
    [failed, item.output],
  )
  const jumpHref = useMemo(
    () => resolveWidgetHref(inferToolHref(item.name, item.args, item.output), deviceId),
    [item.name, item.args, item.output, deviceId],
  )

  const sqlTokens = useMemo(
    () => (open && parsedArgs?.sql ? highlightCode(parsedArgs.sql, 'sql') : null),
    [open, parsedArgs?.sql],
  )

  const prettyOut = useMemo(() => {
    if (!open || !item.output) return ''
    const trimmed = item.output.trim()
    if (trimmed[0] === '{' || trimmed[0] === '[') {
      try {
        return JSON.stringify(JSON.parse(trimmed), null, 2)
      } catch {
        return trimmed
      }
    }
    return trimmed
  }, [open, item.output])

  return (
    <div
      className={`ai-rail-item ai-rail-tool is-cat-${meta.category}${open ? ' is-open' : ''}`}
      data-state={item.state}
    >
      <div className="ai-rail-row-wrap">
        <button
          type="button"
          className="ai-rail-row"
          disabled={!hasPayload}
          aria-expanded={hasPayload ? open : undefined}
          onClick={() => hasPayload && setOpen((v) => !v)}
        >
          <span
            className={`ai-rail-ic ai-tool-tone-${meta.tone}${item.state === 'done' ? ' is-done' : failed ? ' is-err' : declined ? ' is-warn' : stopped ? ' is-stopped' : ''}`}
            aria-hidden="true"
          >
            {running ? (
              <i className="ai-spin" />
            ) : failed || declined ? (
              <Icon name="alert" size={12} />
            ) : (
              <Glyph name={meta.glyph} size={12} />
            )}
          </span>
          <span className={`ai-rail-text${running ? ' ai-shimmer' : ''}`}>
            {declined && t('aiDeclinedPrefix')}
            {failed && t('aiFailedPrefix')}
            {label}
            {item.detail && <q>{item.detail}</q>}
          </span>
          <span className="ai-rail-meta">
            {stat && <span className="ai-rail-stat">{stat}</span>}
            {item.server && <span className="ai-ca-srv">MCP · {item.server}</span>}
            {item.durationMs ? <span>{formatMs(item.durationMs)}</span> : null}
          </span>
          {hasPayload && <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />}
        </button>
        {jumpHref && !running && !failed && (
          <a
            className="ai-ca-mini-btn ai-tool-jump"
            href={jumpHref}
            title={t('as_tlOpenInWorkspace')}
            aria-label={t('as_tlOpenInWorkspace')}
            onClick={onNavigate}
          >
            <Icon name="arrow" size={11} />
          </a>
        )}
      </div>

      {errSummary && !open && <div className="ai-tool-err-inline">{errSummary}</div>}

      {open && hasPayload && (
        <div className="ai-rail-detail ai-rail-tool-detail">
          {errSummary && (
            <div className="ai-tool-err-box" role="alert">
              <Icon name="alert" size={12} />
              <span>{errSummary}</span>
            </div>
          )}

          {item.args && parsedArgs && (
            <div className="ai-ca-tool-sec">
              <div className="ai-ca-tool-sec-h">
                <small>{t('as_tlToolParams')}</small>
                {parsedArgs.chips.length > 0 && (
                  <button type="button" onClick={() => setShowRawJson((v) => !v)}>
                    {showRawJson ? t('as_tlToolStructured') : 'JSON'}
                  </button>
                )}
              </div>
              {!showRawJson && (parsedArgs.chips.length > 0 || sqlTokens || parsedArgs.markdown) ? (
                <div className="ai-tool-structured">
                  {parsedArgs.chips.length > 0 && (
                    <div className="ai-tool-arg-chips">
                      {parsedArgs.chips.map((c, idx) => (
                        <span key={idx} className="ai-tool-arg-chip">
                          <em>{c.key}</em>
                          <b className={c.mono ? 'is-mono' : undefined}>{c.value}</b>
                        </span>
                      ))}
                    </div>
                  )}
                  {sqlTokens && (
                    <pre className="ai-tool-sql-pre">
                      <code>
                        {sqlTokens.map((line, li) => (
                          <span key={li} className="ai-syn-line">
                            {line.map((tok, ti) => (
                              <span key={ti} className={tok.type ? `ai-syn-${tok.type}` : undefined}>
                                {tok.text}
                              </span>
                            ))}
                            {'\n'}
                          </span>
                        ))}
                      </code>
                    </pre>
                  )}
                  {parsedArgs.markdown && (
                    <div className="ai-tool-md-preview">
                      {parsedArgs.markdown.slice(0, 600)}
                      {parsedArgs.markdown.length > 600 ? '…' : ''}
                    </div>
                  )}
                </div>
              ) : (
                <pre>{parsedArgs.rawPretty}</pre>
              )}
            </div>
          )}

          {item.output && (
            <div className="ai-ca-tool-sec">
              <div className="ai-ca-tool-sec-h">
                <small>{t('as_tlToolResult')}</small>
                <button
                  type="button"
                  onClick={() => {
                    void copyText(prettyOut).then((ok) => {
                      if (!ok) return
                      setCopiedOut(true)
                      clearTimeout(timerRef.current)
                      timerRef.current = setTimeout(() => setCopiedOut(false), 1200)
                    })
                  }}
                >
                  {copiedOut ? t('as_copied') : t('as_copy')}
                </button>
              </div>
              <pre>{prettyOut}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

function AnsweredAskRow({ ask, forceOpen }: { ask: Ask; forceOpen?: boolean | null }) {
  const { lang, t } = useI18n()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (forceOpen !== undefined && forceOpen !== null) setOpen(forceOpen)
  }, [forceOpen])

  const parsedArgs = useMemo(
    () => (ask.arguments ? parseToolArgs(ask.toolName || '', JSON.stringify(ask.arguments), lang) : null),
    [ask.arguments, ask.toolName, lang],
  )
  const hasDetail = !!(ask.command || ask.consequence || ask.cwd || (parsedArgs && parsedArgs.chips.length > 0))
  const statusLabel =
    ask.state === 'approved'
      ? ask.scope === 'session'
        ? t('as_tlAllowedSession')
        : t('as_tlAllowed')
      : ask.state === 'declined'
        ? t('aiDeclined')
        : t('aiExpired')
  const summary =
    (ask.consequence && clipText(ask.consequence, 64)) ||
    (ask.subject && clipText(ask.subject, 64)) ||
    (ask.command && summarizeCommand(ask.command, lang).oneLine) ||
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
        <span
          className={`ai-rail-ic${ask.state === 'approved' ? ' is-ok' : ask.state === 'expired' ? ' is-muted' : ' is-warn'}`}
          aria-hidden="true"
        >
          {ask.state === 'approved' ? (
            <Icon name="check" size={12} />
          ) : ask.state === 'expired' ? (
            <Icon name="clock" size={12} />
          ) : (
            <Icon name="alert" size={12} />
          )}
        </span>
        <span className="ai-rail-tag">{statusLabel}</span>
        <span className="ai-rail-text">{summary}</span>
        {hasDetail && <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />}
      </button>
      {open && hasDetail && (
        <div className="ai-rail-detail">
          {ask.consequence && <p className="ai-rail-ask-reason">{ask.consequence}</p>}
          {parsedArgs && parsedArgs.chips.length > 0 && (
            <div className="ai-tool-arg-chips">
              {parsedArgs.chips.map((c, idx) => (
                <span key={idx} className="ai-tool-arg-chip">
                  <em>{c.key}</em>
                  <b className={c.mono ? 'is-mono' : undefined}>{c.value}</b>
                </span>
              ))}
            </div>
          )}
          {ask.command && (
            <pre className="ai-rail-cmd-full">
              <code>$ {redactSensitiveCommand(ask.command)}</code>
            </pre>
          )}
          {ask.cwd && <div className="ai-rail-ask-cwd">{ask.cwd}</div>}
        </div>
      )}
    </div>
  )
}

/* ---------- Live Elapsed Timer (Codex-style 0.1s -> 1m 12s formatting) ---------- */

function LiveTimer({ since }: { since: number }) {
  const [elapsed, setElapsed] = useState(() => Math.max(0, Date.now() - since))
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setElapsed(Math.max(0, Date.now() - since))
    }
    const id = window.setInterval(tick, 250)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [since])
  const label =
    elapsed >= 60_000
      ? formatMs(elapsed)
      : `${(elapsed / 1000).toFixed(1)}s`
  return <span className="ai-ca-timer">{label}</span>
}

/* ---------- Codex Phase & Exploratory Step Clustering ---------- */

type ClusterEntry =
  | { kind: 'item'; item: ReasoningItem | CommandItem | FileChangeItem | ToolItem }
  | { kind: 'ask'; ask: Ask }

type TimelineBlock =
  | { kind: 'narrative'; id: string; text: string }
  | { kind: 'plan'; id: string; item: PlanItem }
  | { kind: 'steer'; id: string; text: string; at: number }
  | { kind: 'cluster'; id: string; entries: ClusterEntry[] }

type CoalescedEntry =
  | { kind: 'single'; key: string; entry: ClusterEntry }
  | { kind: 'tool_batch'; key: string; label: string; detail?: string; items: ToolItem[] }
  | { kind: 'cmd_explore_batch'; key: string; items: CommandItem[] }

function isEntryRunning(entry: ClusterEntry): boolean {
  if (entry.kind === 'ask') return false
  return entry.item.state === 'running'
}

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

  let lastNarrativeText = ''
  for (const item of cleaned) {
    if (item.kind === 'commentary') {
      flushCluster()
      const cleanText = item.text.replace(/\n{3,}/g, '\n\n').trim()
      if (cleanText && cleanText !== lastNarrativeText) {
        lastNarrativeText = cleanText
        blocks.push({ kind: 'narrative', id: item.id, text: cleanText })
      }
      continue
    }
    if (item.kind === 'plan') {
      flushCluster()
      blocks.push({ kind: 'plan', id: item.id, item })
      continue
    }
    if (item.kind === 'steer') {
      flushCluster()
      blocks.push({ kind: 'steer', id: item.id, text: item.text, at: item.at })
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

function isExploratoryDoneCmd(item: CommandItem): boolean {
  if (item.state !== 'done') return false
  if (item.exitCode !== undefined && item.exitCode !== 0) return false
  return summarizeCommandRich(item.displayCommand || item.command, item.actionKind, true).isExploratory
}

function coalesceClusterEntries(entries: ClusterEntry[]): CoalescedEntry[] {
  const out: CoalescedEntry[] = []
  let i = 0
  while (i < entries.length) {
    const cur = entries[i]
    // 1. Coalesce consecutive identical finished tool calls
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
    // 2. Coalesce consecutive completed exploratory shell commands (Codex "Explored N commands")
    if (cur.kind === 'item' && cur.item.kind === 'command' && isExploratoryDoneCmd(cur.item)) {
      const cmdBatch: CommandItem[] = [cur.item]
      let j = i + 1
      while (j < entries.length) {
        const nxt = entries[j]
        if (nxt.kind === 'item' && nxt.item.kind === 'command' && isExploratoryDoneCmd(nxt.item)) {
          cmdBatch.push(nxt.item)
          j++
        } else {
          break
        }
      }
      if (cmdBatch.length >= 2) {
        out.push({
          kind: 'cmd_explore_batch',
          key: `cmd-exp-${cmdBatch[0].id}-${cmdBatch.length}`,
          items: cmdBatch,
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
  return label.replace(/^(?:查看|看|读取|读|查询|查|搜索|查找|探测|运行|List |Inspect |Read |Check |Explore )/i, '').trim() || label
}

export function summarizeStepCluster(
  entries: ClusterEntry[],
  langOrEn: Lang | boolean,
): { title: string; detail: string; totalMs: number; hasErr: boolean; running: boolean } {
  let tools = 0
  let cmds = 0
  let exploreCmds = 0
  let files = 0
  let asks = 0
  let thoughts = 0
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
      const lbl = localizedToolLabel(item.name, item.label, langOrEn, item.server)
      const cat = shortCategoryName(lbl)
      catCounts.set(cat, (catCounts.get(cat) || 0) + 1)
    } else if (item.kind === 'command') {
      cmds++
      if (summarizeCommandRich(item.displayCommand || item.command, item.actionKind, langOrEn).isExploratory) {
        exploreCmds++
      }
      if (item.durationMs) totalMs += item.durationMs
      if (item.state === 'failed' || (item.exitCode !== undefined && item.exitCode !== 0)) hasErr = true
    } else if (item.kind === 'file_change') {
      files += item.changes.length || 1
      if (item.state === 'failed') hasErr = true
    } else if (item.kind === 'reasoning' && item.text.trim()) {
      thoughts++
      if (item.durationMs) totalMs += item.durationMs
      const h = parseReasoningSummary(item.text).headline
      if (h) latestThought = h
    }
  }

  const headParts: string[] = []
  if (files > 0) headParts.push(translateAssistant(langOrEn, 'as_tlClusterEditedFiles', { count: files }))
  if (cmds > 0) {
    if (exploreCmds === cmds) {
      headParts.push(translateAssistant(langOrEn, 'as_tlClusterExplored', { count: cmds }))
    } else {
      headParts.push(translateAssistant(langOrEn, 'as_tlClusterRanCmds', { count: cmds }))
    }
  }
  if (tools > 0) headParts.push(translateAssistant(langOrEn, 'as_tlClusterCheckedTools', { count: tools }))
  if (asks > 0 && headParts.length === 0) {
    headParts.push(translateAssistant(langOrEn, 'as_tlClusterApprovals', { count: asks }))
  }
  if (headParts.length === 0 && latestThought) {
    return {
      title: translateAssistant(langOrEn, 'as_tlClusterThought', { title: clipText(latestThought, 40) }),
      detail: thoughts > 1 ? translateAssistant(langOrEn, 'as_tlClusterThoughtNotes', { count: thoughts }) : '',
      totalMs,
      hasErr,
      running,
    }
  }
  const title = headParts.join(' · ') || translateAssistant(langOrEn, 'as_tlClusterSteps', { count: entries.length })

  const topCats = Array.from(catCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
  const detail = topCats.join(translateAssistant(langOrEn, 'as_listSep'))

  return { title, detail, totalMs, hasErr, running }
}

function CoalescedToolGroupRow({
  label,
  detail,
  items,
  forceOpen,
  deviceId,
  onNavigate,
}: {
  label: string
  detail?: string
  items: ToolItem[]
  forceOpen?: boolean | null
  deviceId?: string
  onNavigate?: () => void
}) {
  const { lang } = useI18n()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (forceOpen !== undefined && forceOpen !== null) setOpen(forceOpen)
  }, [forceOpen])

  const totalMs = items.reduce((sum, it) => sum + (it.durationMs || 0), 0)
  const hasErr = items.some((it) => it.state === 'failed' || it.state === 'declined')
  const meta = getToolMeta(items[0].name, items[0].server)
  const localized = localizedToolLabel(items[0].name, label, lang, items[0].server)

  return (
    <div className={`ai-rail-item ai-rail-batch${open ? ' is-open' : ''}`}>
      <button type="button" className="ai-rail-row" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className={`ai-rail-ic ai-tool-tone-${meta.tone}${hasErr ? ' is-warn' : ' is-done'}`} aria-hidden="true">
          <Glyph name={meta.glyph} size={12} />
        </span>
        <span className="ai-rail-text">
          {localized}
          {detail && <q>{detail}</q>}
          <span className="ai-rail-count">×{items.length}</span>
        </span>
        <span className="ai-rail-meta">{totalMs > 0 ? <span>{formatMs(totalMs)}</span> : null}</span>
        <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
      </button>
      {open && (
        <div className="ai-rail-batch-list">
          {items.map((item) => (
            <ToolRow key={item.id} item={item} forceOpen={forceOpen} deviceId={deviceId} onNavigate={onNavigate} />
          ))}
        </div>
      )}
    </div>
  )
}

function CoalescedExploreCmdRow({
  items,
  forceOpen,
}: {
  items: CommandItem[]
  forceOpen?: boolean | null
}) {
  const { lang, t } = useI18n()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (forceOpen !== undefined && forceOpen !== null) setOpen(forceOpen)
  }, [forceOpen])

  const totalMs = items.reduce((sum, it) => sum + (it.durationMs || 0), 0)
  const breakdown = useMemo(() => {
    const counts = new Map<string, number>()
    for (const it of items) {
      const k = summarizeCommandRich(it.displayCommand || it.command, it.actionKind, lang).semanticKind
      const lbl = commandSemanticLabel(k, lang)
      counts.set(lbl, (counts.get(lbl) || 0) + 1)
    }
    return Array.from(counts.entries())
      .map(([lbl, c]) => (c > 1 ? `${lbl} ×${c}` : lbl))
      .join(t('as_listSep'))
  }, [items, lang, t])

  return (
    <div className={`ai-rail-item ai-rail-batch${open ? ' is-open' : ''}`}>
      <button type="button" className="ai-rail-row" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="ai-rail-ic is-ok" aria-hidden="true">
          <Glyph name="search" size={12} />
        </span>
        <span className="ai-rail-tag">{t('as_tlExploredTag')}</span>
        <span className="ai-rail-text">
          {t('as_tlExploredLocalChecks', { count: items.length })}
          {breakdown && <q>{breakdown}</q>}
        </span>
        <span className="ai-rail-meta">{totalMs > 0 ? <span>{formatMs(totalMs)}</span> : null}</span>
        <Glyph name="chevron" size={11} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
      </button>
      {open && (
        <div className="ai-rail-batch-list">
          {items.map((item) => (
            <CommandRow key={item.id} item={item} forceOpen={forceOpen} />
          ))}
        </div>
      )}
    </div>
  )
}

function renderClusterEntry(
  entry: ClusterEntry,
  forceOpen: boolean | null,
  deviceId: string | undefined,
  onActionPrompt?: (prompt: string) => void,
  onNavigate?: () => void,
) {
  if (entry.kind === 'ask') {
    return <AnsweredAskRow key={`ask-${entry.ask.id}`} ask={entry.ask} forceOpen={forceOpen} />
  }
  const item = entry.item
  switch (item.kind) {
    case 'reasoning':
      return (
        <ReasoningRow
          key={item.id}
          item={item}
          forceOpen={forceOpen}
          deviceId={deviceId}
          onNavigate={onNavigate}
        />
      )
    case 'command':
      return <CommandRow key={item.id} item={item} forceOpen={forceOpen} />
    case 'file_change':
      return <FileChangeRow key={item.id} item={item} forceOpen={forceOpen} onActionPrompt={onActionPrompt} />
    case 'tool':
      return (
        <ToolRow
          key={item.id}
          item={item}
          forceOpen={forceOpen}
          deviceId={deviceId}
          onNavigate={onNavigate}
        />
      )
  }
}

const StepClusterBlock = memo(function StepClusterBlock({
  entries,
  defaultCollapsed,
  isLiveTail,
  forceOpen,
  deviceId,
  onActionPrompt,
  onNavigate,
}: {
  entries: ClusterEntry[]
  defaultCollapsed: boolean
  isLiveTail: boolean
  forceOpen: boolean | null
  deviceId?: string
  onActionPrompt?: (prompt: string) => void
  onNavigate?: () => void
}) {
  const { lang } = useI18n()
  const [open, setOpen] = useState(!defaultCollapsed)
  const [userToggled, setUserToggled] = useState(false)

  useEffect(() => {
    if (forceOpen !== undefined && forceOpen !== null) {
      setUserToggled(true)
      setOpen(forceOpen)
    }
  }, [forceOpen])

  useEffect(() => {
    if (!userToggled) {
      setOpen(!defaultCollapsed)
    }
  }, [defaultCollapsed, userToggled])

  const livePartition = useMemo(() => {
    if (!isLiveTail || entries.length <= 1) return null
    const settled: ClusterEntry[] = []
    const active: ClusterEntry[] = []
    for (const e of entries) {
      if (isEntryRunning(e)) active.push(e)
      else settled.push(e)
    }
    return { settled, active }
  }, [isLiveTail, entries])

  const clusterEntries = useMemo(() => {
    if (entries.length <= 1) return null
    if (isLiveTail) {
      return livePartition && livePartition.settled.length >= 2 ? livePartition.settled : null
    }
    return entries
  }, [entries, isLiveTail, livePartition])

  const summary = useMemo(
    () => (clusterEntries ? summarizeStepCluster(clusterEntries, lang) : null),
    [clusterEntries, lang],
  )
  const coalesced = useMemo(
    () => (clusterEntries && open ? coalesceClusterEntries(clusterEntries) : EMPTY_COALESCED),
    [clusterEntries, open],
  )

  if (entries.length === 1) {
    return (
      <div className="ai-step-single">
        {renderClusterEntry(entries[0], forceOpen, deviceId, onActionPrompt, onNavigate)}
      </div>
    )
  }

  if (isLiveTail) {
    if (livePartition && livePartition.settled.length >= 2 && summary) {
      return (
        <div className="ai-step-cluster-wrap">
          <div className={`ai-step-cluster${open ? ' is-open' : ''}${summary.hasErr ? ' has-err' : ''}`}>
            <button
              type="button"
              className="ai-step-cluster-btn"
              aria-expanded={open}
              onClick={() => {
                setUserToggled(true)
                setOpen((v) => !v)
              }}
            >
              <span className={`ai-step-cluster-ic${summary.hasErr ? ' is-warn' : ' is-ok'}`} aria-hidden="true">
                <Icon name={summary.hasErr ? 'alert' : 'check'} size={11} />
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
                    <CoalescedToolGroupRow
                      key={c.key}
                      label={c.label}
                      detail={c.detail}
                      items={c.items}
                      forceOpen={forceOpen}
                      deviceId={deviceId}
                      onNavigate={onNavigate}
                    />
                  ) : c.kind === 'cmd_explore_batch' ? (
                    <CoalescedExploreCmdRow key={c.key} items={c.items} forceOpen={forceOpen} />
                  ) : (
                    renderClusterEntry(c.entry, forceOpen, deviceId, onActionPrompt, onNavigate)
                  ),
                )}
              </div>
            )}
          </div>
          {livePartition.active.length > 0 && (
            <div className="ai-step-active">
              {livePartition.active.map((e) => renderClusterEntry(e, forceOpen, deviceId, onActionPrompt, onNavigate))}
            </div>
          )}
        </div>
      )
    }
    return (
      <div className="ai-rail ai-step-rail is-bare">
        {entries.map((e) => renderClusterEntry(e, forceOpen, deviceId, onActionPrompt, onNavigate))}
      </div>
    )
  }

  if (!summary) return null
  return (
    <div className={`ai-step-cluster${open ? ' is-open' : ''}${summary.hasErr ? ' has-err' : ''}`}>
      <button
        type="button"
        className="ai-step-cluster-btn"
        aria-expanded={open}
        onClick={() => {
          setUserToggled(true)
          setOpen((v) => !v)
        }}
      >
        <span
          className={`ai-step-cluster-ic${summary.running ? '' : summary.hasErr ? ' is-warn' : ' is-ok'}`}
          aria-hidden="true"
        >
          {summary.running ? <i className="ai-spin" /> : <Icon name={summary.hasErr ? 'alert' : 'check'} size={11} />}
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
              <CoalescedToolGroupRow
                key={c.key}
                label={c.label}
                detail={c.detail}
                items={c.items}
                forceOpen={forceOpen}
                deviceId={deviceId}
                onNavigate={onNavigate}
              />
            ) : c.kind === 'cmd_explore_batch' ? (
              <CoalescedExploreCmdRow key={c.key} items={c.items} forceOpen={forceOpen} />
            ) : (
              renderClusterEntry(c.entry, forceOpen, deviceId, onActionPrompt, onNavigate)
            ),
          )}
        </div>
      )}
    </div>
  )
})

/* Memoized phase stream renderer (B-036) */
const PhaseStream = memo(function PhaseStream({
  blocks,
  isLiveStream,
  forceOpen,
  deviceId,
  onActionPrompt,
  onNavigate,
}: {
  blocks: TimelineBlock[]
  isLiveStream: boolean
  forceOpen: boolean | null
  deviceId?: string
  onActionPrompt?: (prompt: string) => void
  onNavigate?: () => void
}) {
  return (
    <div className={`ai-phase-stream${isLiveStream ? ' is-live' : ' is-folded'}`}>
      {blocks.map((block, idx) => {
        const isLast = idx === blocks.length - 1
        if (block.kind === 'narrative') {
          return (
            <div key={block.id} className="ai-phase-note">
              <RichInlineText text={block.text} deviceId={deviceId} onNavigate={onNavigate} />
            </div>
          )
        }
        if (block.kind === 'plan') {
          return (
            <PlanRow
              key={block.id}
              item={block.item}
              live={isLiveStream}
              deviceId={deviceId}
              onNavigate={onNavigate}
            />
          )
        }
        if (block.kind === 'steer') {
          return (
            <div key={block.id} className="ai-steer-row">
              <div className="ai-steer-card">
                <div className="ai-steer-body">{block.text}</div>
              </div>
            </div>
          )
        }
        const defaultCollapsed = isLiveStream ? true : block.entries.length >= 4
        return (
          <StepClusterBlock
            key={block.id}
            entries={block.entries}
            defaultCollapsed={defaultCollapsed}
            isLiveTail={isLiveStream && isLast}
            forceOpen={forceOpen}
            deviceId={deviceId}
            onActionPrompt={onActionPrompt}
            onNavigate={onNavigate}
          />
        )
      })}
    </div>
  )
})

/* ---------- Main Codex Timeline Component ---------- */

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
  const [expanded, setExpanded] = useState(false)
  const [forceOpen, setForceOpen] = useState<boolean | null>(null)
  const [copiedThink, setCopiedThink] = useState(false)
  const thinkStickRef = useRef(true)
  const turnDeviceId = turn.deviceId || turn.meta?.remoteDeviceId

  const { rawTraceItems, traceItems, steerItems, widgetItems, foldMeta } = useMemo(() => {
    const raw: TimelineItem[] = []
    const steers: Extract<TimelineItem, { kind: 'steer' }>[] = []
    const widgets: Extract<TimelineItem, { kind: 'widget' }>[] = []
    let hasConcrete = false
    let toolCount = 0
    let cmdCount = 0
    let fileAdd = 0
    let fileDel = 0
    let fileCount = 0
    let changeCount = 0
    let hasIssue = false
    let onlySingleReason: ReasoningItem | null = null

    for (const item of turn.items) {
      if (item.kind === 'widget') {
        widgets.push(item)
      } else {
        raw.push(item)
        if (item.kind === 'steer') {
          steers.push(item)
          continue
        }
        if (item.kind !== 'reasoning') hasConcrete = true
        if (item.kind === 'tool') {
          toolCount++
          if (item.change) changeCount++
          if (item.state === 'failed' || item.state === 'declined') hasIssue = true
        } else if (item.kind === 'command') {
          cmdCount++
          if (item.state === 'failed' || item.state === 'declined' || (item.state !== 'stopped' && item.exitCode !== undefined && item.exitCode !== 0)) {
            hasIssue = true
          }
        } else if (item.kind === 'file_change') {
          fileCount += item.changes.length
          if (item.state === 'failed' || item.state === 'declined') hasIssue = true
          for (const ch of item.changes) {
            const p = countUnifiedDiffStats(ch.diff)
            fileAdd += p.add
            fileDel += p.del
          }
        }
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

    if (filteredTrace.length === 1 && filteredTrace[0].kind === 'reasoning' && turn.asks.length === 0) {
      onlySingleReason = filteredTrace[0]
    }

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

    return {
      rawTraceItems: raw,
      traceItems: filteredTrace,
      steerItems: steers,
      widgetItems: dedupedWidgets,
      foldMeta: { toolCount, cmdCount, fileCount, fileAdd, fileDel, changeCount, hasIssue, onlySingleReason },
    }
  }, [turn.items, turn.asks.length])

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

  const waitingQuestion = useMemo(
    () => (turn.questions || []).find((q) => q.state === 'waiting' || q.state === 'sending'),
    [turn.questions],
  )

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

  const needBlocks = live || expanded
  const displayItems = useMemo(
    () =>
      live
        ? traceItems.filter((it) => !(it.kind === 'reasoning' && it.state === 'running'))
        : traceItems.filter((it) => it.kind !== 'steer'),
    [live, traceItems],
  )
  const blocks = useMemo(
    () => (needBlocks ? buildTimelineBlocks(displayItems, answeredAsks) : EMPTY_TIMELINE_BLOCKS),
    [needBlocks, displayItems, answeredAsks],
  )

  const foldLabel = useMemo(() => {
    if (foldMeta.onlySingleReason) {
      const dur = formatMs(foldMeta.onlySingleReason.durationMs || turn.ms)
      return dur ? t('as_tlThoughtFor', { dur }) : t('as_tlViewThoughtProcess')
    }
    return formatWorkedDuration(turn.ms, lang)
  }, [foldMeta.onlySingleReason, turn.ms, lang, t])

  const foldStats = useMemo(() => {
    const parts: string[] = []
    if (foldMeta.toolCount > 0) parts.push(t('as_tlFoldTools', { count: foldMeta.toolCount }))
    if (foldMeta.cmdCount > 0) parts.push(t('as_tlFoldCmds', { count: foldMeta.cmdCount }))
    if (foldMeta.fileCount > 0) parts.push(t('as_tlFoldFiles', { count: foldMeta.fileCount }))
    return parts.join(' · ')
  }, [foldMeta, t])

  const hasTrace = useMemo(() => {
    if (needBlocks) return blocks.length > 0
    if (answeredAsks.length > 0) return true
    for (const item of displayItems) {
      if (item.kind === 'widget') continue
      if (item.kind === 'commentary') {
        if (item.text.trim().length > 0) return true
        continue
      }
      return true
    }
    return false
  }, [needBlocks, blocks.length, answeredAsks.length, displayItems])

  const [thinkOpen, setThinkOpen] = useState(false)
  const thinkDrawerRef = useRef<HTMLDivElement>(null)

  const liveState = useMemo(
    () =>
      deriveLiveThinkingState(
        turn,
        waitingAsk,
        runningCmd,
        runningTool,
        runningReason,
        lang,
        t('aiWaitingConfirm'),
        waitingQuestion,
      ),
    [turn, waitingAsk, runningCmd, runningTool, runningReason, lang, t, waitingQuestion],
  )

  useEffect(() => {
    if (!live || !liveState.thoughtText) setThinkOpen(false)
  }, [live, liveState.thoughtText])

  useEffect(() => {
    if (thinkOpen && thinkStickRef.current && thinkDrawerRef.current) {
      thinkDrawerRef.current.scrollTop = thinkDrawerRef.current.scrollHeight
    }
  }, [thinkOpen, liveState.thoughtText])

  const parsedLiveThought = useMemo(
    () => (liveState.thoughtText ? parseReasoningSummary(liveState.thoughtText) : null),
    [liveState.thoughtText],
  )

  // Suppress redundant top "Writing response..." pill once answer text is streaming cleanly below.
  const hideWorkingBarDuringWriting = live && liveState.kind === 'writing' && turn.answer.trim().length > 0

  return (
    <>
      {live ? (
        <div className="ai-ca-live" aria-live="polite">
          {hasTrace && (
            <PhaseStream
              blocks={blocks}
              isLiveStream={true}
              forceOpen={null}
              deviceId={turnDeviceId}
              onActionPrompt={onActionPrompt}
              onNavigate={onNavigate}
            />
          )}
          {!hideWorkingBarDuringWriting && (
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
                    title={t('as_tlToggleLiveThinkTitle')}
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
                {turn.meta?.model && (
                  <span className="ai-ca-meta-chip" title={turn.meta.model}>
                    {shortModelName(turn.meta.model)}
                  </span>
                )}
                <LiveTimer since={turn.at} />
                {liveState.thoughtText && (
                  <button
                    type="button"
                    className="ai-live-think-chev-btn"
                    aria-label={thinkOpen ? t('as_tlCollapseThinkingAria') : t('as_tlExpandThinkingAria')}
                    aria-expanded={thinkOpen}
                    onClick={() => setThinkOpen((v) => !v)}
                  >
                    <Glyph name="chevron" size={11} className={`ai-ca-chev${thinkOpen ? ' is-open' : ''}`} />
                  </button>
                )}
              </div>
              {thinkOpen && liveState.thoughtText && (
                <div
                  className="ai-live-think-drawer"
                  ref={thinkDrawerRef}
                  onScroll={(e) => {
                    const el = e.currentTarget
                    thinkStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20
                  }}
                >
                  <div className="ai-live-think-drawer-h">
                    <span>{t('as_tlLiveReasoningHead')}</span>
                    <button
                      type="button"
                      onClick={() => {
                        void copyText(liveState.thoughtText || '').then((ok) => {
                          if (!ok) return
                          setCopiedThink(true)
                          setTimeout(() => setCopiedThink(false), 1200)
                        })
                      }}
                    >
                      {copiedThink ? t('as_copied') : t('as_copy')}
                    </button>
                  </div>
                  {parsedLiveThought && parsedLiveThought.sections.length > 0 && parsedLiveThought.sections.some((s) => s.title) ? (
                    parsedLiveThought.sections.map((sec, idx) => (
                      <div key={idx} className="ai-live-think-sec">
                        {sec.title && <div className="ai-live-think-sec-h">{sec.title}</div>}
                        {sec.body && (
                          <div className="ai-live-think-sec-b">
                            <RichInlineText text={sec.body} deviceId={turnDeviceId} onNavigate={onNavigate} />
                          </div>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="ai-live-think-sec-b">
                      <RichInlineText text={liveState.thoughtText} deviceId={turnDeviceId} onNavigate={onNavigate} />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {!turn.answer && !hasTrace && !waitingAsk && (
            <div className="ai-skel" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
          )}
        </div>
      ) : hasTrace ? (
        <div className={`ai-codex-fold${expanded ? ' is-open' : ''}${foldMeta.hasIssue ? ' has-issue' : ''}`}>
          <div className="ai-codex-divider">
            <span className="ai-codex-rule is-left" aria-hidden="true" />
            <button
              type="button"
              className="ai-codex-fold-btn"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {foldMeta.hasIssue && (
                <span className="ai-codex-fold-ic is-warn" aria-hidden="true">
                  <Icon name="alert" size={11} />
                </span>
              )}
              <span className="ai-codex-fold-summary">{foldLabel}</span>
              {foldStats && <span className="ai-codex-fold-stats">· {foldStats}</span>}
              {(foldMeta.fileAdd > 0 || foldMeta.fileDel > 0) && (
                <span className="ai-ca-fstats">
                  {foldMeta.fileAdd > 0 && <em className="is-add">+{foldMeta.fileAdd}</em>}
                  {foldMeta.fileDel > 0 && <em className="is-del">-{foldMeta.fileDel}</em>}
                </span>
              )}
              {foldMeta.changeCount > 0 && (
                <span className="ai-codex-fold-chg">
                  {t('as_tlFoldChanged', { count: foldMeta.changeCount })}
                </span>
              )}
              <Glyph name="chevron" size={10} className={`ai-ca-chev${expanded ? ' is-open' : ''}`} />
            </button>
            <span className="ai-codex-rule is-right" aria-hidden="true" />
            {expanded && blocks.length > 1 && (
              <button
                type="button"
                className="ai-codex-expand-all"
                onClick={() => setForceOpen((prev) => (prev === true ? false : true))}
              >
                {forceOpen === true ? t('as_tlCollapseAllSteps') : t('as_tlExpandAll')}
              </button>
            )}
          </div>
          {expanded && (
            <PhaseStream
              blocks={blocks}
              isLiveStream={false}
              forceOpen={forceOpen}
              deviceId={turnDeviceId}
              onActionPrompt={onActionPrompt}
              onNavigate={onNavigate}
            />
          )}
        </div>
      ) : null}

      {!live && steerItems.length > 0 && (
        <div className="ai-steer-stack">
          {steerItems.map((st) => (
            <div key={st.id} className="ai-steer-row">
              <div className="ai-steer-card">
                <div className="ai-steer-body">{st.text}</div>
              </div>
            </div>
          ))}
        </div>
      )}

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

/* ---------- Risk-Graded Interactive Approval Card ---------- */

const APPROVAL_TTL_MS = 5 * 60 * 1000

export function ApprovalCard({
  ask,
  index,
  totalPending,
  answer,
}: {
  ask: Ask
  index?: number
  totalPending?: number
  answer: (approve: boolean, scope?: 'once' | 'session') => void
}) {
  const { lang, t } = useI18n()
  const waiting = ask.state === 'waiting'
  const sending = ask.state === 'sending'
  const [cmdExpanded, setCmdExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const [remainingSec, setRemainingSec] = useState(() =>
    ask.createdAt ? Math.max(0, Math.ceil((APPROVAL_TTL_MS - (Date.now() - ask.createdAt)) / 1000)) : 0,
  )
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(copyTimer.current), [])

  useEffect(() => {
    if (!waiting || !ask.createdAt) return
    const tick = () => {
      setRemainingSec(Math.max(0, Math.ceil((APPROVAL_TTL_MS - (Date.now() - ask.createdAt!)) / 1000)))
    }
    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [waiting, ask.createdAt])

  if (!waiting && !sending) {
    return null
  }

  const risk = classifyApprovalRisk(ask)
  const riskLabel =
    risk === 'destructive'
      ? t('as_tlRiskDestructive')
      : risk === 'high'
        ? t('as_tlRiskHigh')
        : risk === 'medium'
          ? t('as_tlRiskMedium')
          : t('as_tlRiskLow')

  const isCodexNative = ask.kind === 'command' || ask.kind === 'file_change' || ask.kind === 'permissions'
  const rawCmd = redactSensitiveCommand((ask.command || '').trim())
  const cmdInfo = summarizeCommand(rawCmd, lang)
  const isLongCmd = cmdInfo.lineCount > 3 || rawCmd.length > 220

  const argPreview = ask.arguments ? parseToolArgs(ask.toolName || '', JSON.stringify(ask.arguments), lang) : null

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
      clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(false), 1200)
    })
  }

  const countdownText =
    remainingSec > 0
      ? `${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, '0')}`
      : ''

  return (
    <div
      className={`ai-ask is-risk-${risk}${isCodexNative ? ' is-codex' : ''}`}
      data-state={ask.state}
      data-risk={risk}
      role="group"
      aria-label={t('aiConfirmNeeded', { label: ask.label })}
    >
      <div className="ai-ask-h">
        <span className={`ai-ask-ic is-risk-${risk}`}>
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
          <span className={`ai-ask-risk-pill is-risk-${risk}`}>{riskLabel}</span>
          {totalPending && totalPending > 1 && index !== undefined && (
            <span className="ai-ask-count-pill">
              {index + 1}/{totalPending}
            </span>
          )}
          {ask.remoteDeviceName && (
            <span className="ai-ask-host-pill">
              <Glyph name="computer" size={11} />
              {ask.remoteDeviceName}
            </span>
          )}
          {cleanSubject && <q>{cleanSubject}</q>}
          {ask.cwd && (
            <span className="ai-ask-cwd-pill" title={ask.cwd}>
              {compactCwd(ask.cwd)}
            </span>
          )}
        </div>
        {countdownText && (
          <span className="ai-ask-ttl" title={t('as_tlApprovalTtlTitle')}>
            <Icon name="clock" size={11} />
            {countdownText}
          </span>
        )}
      </div>

      {ask.consequence && <p className="ai-ask-reason">{ask.consequence}</p>}

      {argPreview && argPreview.chips.length > 0 && (
        <div className="ai-ask-args">
          {argPreview.chips.map((c, idx) => (
            <span key={idx} className="ai-tool-arg-chip">
              <em>{c.key}</em>
              <b className={c.mono ? 'is-mono' : undefined}>{c.value}</b>
            </span>
          ))}
        </div>
      )}

      {ask.files && ask.files.length > 0 && (
        <div className="ai-ask-files">
          <small>{t('as_tlAffectedFiles', { count: ask.files.length })}</small>
          <ul>
            {ask.files.slice(0, 6).map((f) => (
              <li key={f}>
                <code>{f}</code>
              </li>
            ))}
            {ask.files.length > 6 && (
              <li className="ai-ask-files-more">
                {t('as_tlMoreFilesEllipsis', { count: ask.files.length - 6 })}
              </li>
            )}
          </ul>
        </div>
      )}

      {rawCmd && (
        <div className={`ai-ask-cmd-box${cmdExpanded ? ' is-expanded' : ''}`}>
          {isLongCmd ? (
            <>
              <div className="ai-ask-cmd-bar">
                {cmdExpanded ? (
                  <span className="ai-ask-cmd-label">
                    {t('as_tlFullCmdLines', { count: cmdInfo.lineCount })}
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
                      ? t('as_tlCollapseCmd')
                      : t('as_tlInspectCmdLines', { count: cmdInfo.lineCount })}
                  </button>
                  <button
                    type="button"
                    className="ai-ca-mini-btn"
                    title={copied ? t('as_copied') : t('as_tlCopyCommand')}
                    aria-label={t('as_tlCopyCommand')}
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
                title={copied ? t('as_copied') : t('as_tlCopyCommand')}
                aria-label={t('as_tlCopyCommand')}
                onClick={copyCommand}
              >
                <Glyph name={copied ? 'check' : 'copy'} size={11} />
              </button>
            </div>
          )}
        </div>
      )}

      {ask.problem && (
        <p className="ai-ask-problem" role="alert">
          {ask.problem}
        </p>
      )}

      <div className="ai-ask-b">
        <button type="button" className="ai-ask-no" disabled={sending} onClick={() => answer(false)}>
          {isCodexNative ? t('as_tlDeclineBtn') : t('cancel')}
        </button>
        {ask.allowSession && (
          <button
            type="button"
            className="ai-ask-session"
            disabled={sending}
            onClick={() => answer(true, 'session')}
          >
            {t('as_tlAllowSessionBtn')}
          </button>
        )}
        <button
          type="button"
          className={`ai-ask-yes${risk === 'destructive' ? ' is-danger' : ''}`}
          disabled={sending}
          onClick={() => answer(true, 'once')}
        >
          {sending && <i className="ai-spin is-btn" aria-hidden="true" />}
          {isCodexNative ? t('as_tlAllowOnceBtn') : t('aiConfirmAction', { label: ask.label })}
        </button>
      </div>
    </div>
  )
}

/* ---------- Interactive Question Card (Bohemia ask_user & Codex requestUserInput) ---------- */

const DEFAULT_QUESTION_TTL_MS = 30 * 60 * 1000

export function QuestionCard({
  question,
  index,
  totalPending,
  onSubmit,
}: {
  question: UserQuestion
  index?: number
  totalPending?: number
  onSubmit: (answers: Record<string, string[]>, cancel?: boolean) => void
}) {
  const { t } = useI18n()
  const waiting = question.state === 'waiting'
  const sending = question.state === 'sending'

  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [otherText, setOtherText] = useState<Record<string, string>>({})
  const [otherActive, setOtherActive] = useState<Record<string, boolean>>({})
  const [showSecret, setShowSecret] = useState<Record<string, boolean>>({})
  const [localError, setLocalError] = useState('')
  const [remainingSec, setRemainingSec] = useState(() => {
    const target = question.expiresAt || (question.createdAt ? question.createdAt + DEFAULT_QUESTION_TTL_MS : 0)
    return target ? Math.max(0, Math.ceil((target - Date.now()) / 1000)) : 0
  })

  useEffect(() => {
    if (!waiting) return
    const target = question.expiresAt || (question.createdAt ? question.createdAt + DEFAULT_QUESTION_TTL_MS : 0)
    if (!target) return
    const tick = () => setRemainingSec(Math.max(0, Math.ceil((target - Date.now()) / 1000)))
    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [waiting, question.expiresAt, question.createdAt])

  if (!waiting && !sending) {
    return null
  }

  const cardTitle = question.title || t('as_qcardTitle')

  const toggleOption = (qid: string, label: string, multi: boolean) => {
    setLocalError('')
    if (multi) {
      setSelected((prev) => {
        const cur = prev[qid] || []
        const exists = cur.includes(label)
        return { ...prev, [qid]: exists ? cur.filter((item) => item !== label) : [...cur, label] }
      })
      return
    }
    setSelected((prev) => ({ ...prev, [qid]: [label] }))
    setOtherActive((prev) => ({ ...prev, [qid]: false }))
  }

  const updateOther = (qid: string, value: string, multi: boolean) => {
    setLocalError('')
    setOtherText((prev) => ({ ...prev, [qid]: value }))
    const hasText = value.trim().length > 0
    if (!multi && hasText) {
      setSelected((prev) => ({ ...prev, [qid]: [] }))
      setOtherActive((prev) => ({ ...prev, [qid]: true }))
    } else if (!hasText) {
      setOtherActive((prev) => ({ ...prev, [qid]: false }))
    }
  }

  const collectAnswers = (): { payload: Record<string, string[]>; allAnswered: boolean } => {
    const payload: Record<string, string[]> = {}
    let allAnswered = true
    for (const q of question.questions) {
      const vals: string[] = []
      for (const pick of selected[q.id] || []) {
        if (pick.trim()) vals.push(pick.trim())
      }
      const typed = (otherText[q.id] || '').trim()
      const hasOpts = (q.options?.length || 0) > 0
      if (typed && (!hasOpts || q.multiSelect || otherActive[q.id] || vals.length === 0)) {
        if (!vals.includes(typed)) vals.push(typed)
      }
      if (vals.length > 0) {
        payload[q.id] = vals
      } else {
        allAnswered = false
      }
    }
    return { payload, allAnswered }
  }

  const { payload, allAnswered } = collectAnswers()

  const handleSubmit = () => {
    if (sending) return
    if (!allAnswered || Object.keys(payload).length === 0) {
      setLocalError(t('as_qcardNeedAnswer'))
      return
    }
    setLocalError('')
    onSubmit(payload, false)
  }

  const countdownText =
    remainingSec > 0
      ? `${Math.floor(remainingSec / 60)}:${String(remainingSec % 60).padStart(2, '0')}`
      : ''

  return (
    <div
      className="ai-qcard"
      data-state={question.state}
      role="group"
      aria-label={t('as_qcardAria', { title: cardTitle })}
    >
      <div className="ai-qcard-h">
        <span className="ai-qcard-ic" aria-hidden="true">
          <Glyph name="chat" size={14} />
        </span>
        <div className="ai-qcard-ht">
          <b>{cardTitle}</b>
          <span className="ai-qcard-notify-pill" title={t('as_qcardDesktopNotified')}>
            <Glyph name="bell" size={10} />
            {t('as_qcardDesktopNotified')}
          </span>
          {totalPending && totalPending > 1 && index !== undefined && (
            <span className="ai-ask-count-pill">
              {index + 1}/{totalPending}
            </span>
          )}
          {question.remoteDeviceName && (
            <span className="ai-ask-host-pill">
              <Glyph name="computer" size={11} />
              {question.remoteDeviceName}
            </span>
          )}
        </div>
        {countdownText && (
          <span className="ai-ask-ttl" title={t('as_qcardTtlTitle')}>
            <Icon name="clock" size={11} />
            {countdownText}
          </span>
        )}
      </div>

      <div className="ai-qcard-body">
        {question.questions.map((q, qIdx) => {
          const opts = q.options || []
          const picks = selected[q.id] || []
          const multi = q.multiSelect === true
          const showOther = q.allowOther !== false || opts.length === 0
          const customVal = otherText[q.id] || ''
          const secretShown = showSecret[q.id] === true

          return (
            <div key={q.id} className="ai-qcard-item">
              <div className="ai-qcard-prompt-row">
                {question.questions.length > 1 && (
                  <span className="ai-qcard-num">{qIdx + 1}</span>
                )}
                {q.header && <span className="ai-qcard-tag">{q.header}</span>}
                {multi && <span className="ai-qcard-multi">{t('as_qcardMultiHint')}</span>}
              </div>
              <p className="ai-qcard-prompt">
                <RichInlineText text={q.question} />
              </p>

              {opts.length > 0 && (
                <div
                  className="ai-qcard-opts"
                  role={multi ? 'group' : 'radiogroup'}
                  aria-label={q.header || q.question}
                >
                  {opts.map((opt) => {
                    const isSelected = picks.includes(opt.label)
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        role={multi ? 'checkbox' : 'radio'}
                        aria-checked={isSelected}
                        className={`ai-qcard-opt${isSelected ? ' is-selected' : ''}`}
                        disabled={sending}
                        onClick={() => toggleOption(q.id, opt.label, multi)}
                      >
                        <span className={`ai-qcard-check${multi ? ' is-multi' : ''}`} aria-hidden="true">
                          {isSelected && <Glyph name="check" size={10} />}
                        </span>
                        <span className="ai-qcard-opt-copy">
                          <span className="ai-qcard-opt-label">{opt.label}</span>
                          {opt.description && <span className="ai-qcard-opt-desc">{opt.description}</span>}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}

              {showOther && (
                <div className={`ai-qcard-other${customVal.trim() ? ' has-value' : ''}`}>
                  <input
                    type={q.isSecret && !secretShown ? 'password' : 'text'}
                    className="ai-qcard-input"
                    value={customVal}
                    disabled={sending}
                    autoComplete="off"
                    placeholder={q.isSecret ? t('as_qcardSecretPlaceholder') : t('as_qcardOtherPlaceholder')}
                    aria-label={q.header ? `${q.header} - ${t('as_qcardOtherLabel')}` : t('as_qcardOtherLabel')}
                    onChange={(e) => updateOther(q.id, e.target.value, multi)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !isIMEEvent(e)) {
                        e.preventDefault()
                        handleSubmit()
                      }
                    }}
                  />
                  {q.isSecret && (
                    <button
                      type="button"
                      className="ai-qcard-eye"
                      aria-label={secretShown ? t('as_qcardHideSecret') : t('as_qcardShowSecret')}
                      aria-pressed={secretShown}
                      onClick={() => setShowSecret((prev) => ({ ...prev, [q.id]: !prev[q.id] }))}
                    >
                      <Glyph name="eye" size={13} />
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {(localError || question.problem) && (
        <p className="ai-ask-problem" role="alert">
          {localError || question.problem}
        </p>
      )}

      <div className="ai-qcard-foot">
        <button
          type="button"
          className="ai-ask-no"
          disabled={sending}
          onClick={() => onSubmit({}, true)}
        >
          {t('as_qcardSkipBtn')}
        </button>
        <button
          type="button"
          className="ai-qcard-submit"
          disabled={sending || !allAnswered}
          onClick={handleSubmit}
        >
          {sending && <i className="ai-spin is-btn" aria-hidden="true" />}
          {sending ? t('as_qcardSubmitting') : t('as_qcardSubmitBtn')}
        </button>
      </div>
    </div>
  )
}

export function AnsweredQuestionCard({ question }: { question: UserQuestion }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)

  if (question.state === 'waiting' || question.state === 'sending') {
    return null
  }

  const statusText =
    question.state === 'answered'
      ? t('as_qcardAnsweredBadge')
      : question.state === 'cancelled'
        ? t('as_qcardSkippedBadge')
        : t('as_qcardExpiredBadge')

  const summaryParts: string[] = []
  if (question.state === 'answered' && question.answers) {
    for (const q of question.questions) {
      const vals = question.answers[q.id]
      if (!vals?.length) continue
      const prefix = q.header ? `${q.header}: ` : ''
      summaryParts.push(prefix + vals.join(', '))
    }
  }
  const headline =
    question.title ||
    question.questions[0]?.header ||
    clipText(question.questions[0]?.question || '', 48) ||
    t('as_qcardTitle')

  return (
    <div className={`ai-qcard-done is-state-${question.state}`} data-state={question.state}>
      <button
        type="button"
        className="ai-qcard-done-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`ai-qcard-done-ic is-${question.state}`} aria-hidden="true">
          <Glyph name={question.state === 'answered' ? 'check' : 'chat'} size={11} />
        </span>
        <span className="ai-qcard-done-tag">{t('as_qcardAnsweredRowTag')}</span>
        <span className="ai-qcard-done-head">{headline}</span>
        {summaryParts.length > 0 && (
          <span className="ai-qcard-done-ans">{clipText(summaryParts.join(' · '), 64)}</span>
        )}
        <span className={`ai-qcard-done-pill is-${question.state}`}>{statusText}</span>
        <Glyph name="chevron" size={10} className={`ai-ca-chev${open ? ' is-open' : ''}`} />
      </button>
      {open && (
        <div className="ai-qcard-done-body">
          {question.questions.map((q) => {
            const vals = question.answers?.[q.id]
            return (
              <div key={q.id} className="ai-qcard-done-item">
                <div className="ai-qcard-done-q">
                  {q.header && <span className="ai-qcard-tag">{q.header}</span>}
                  <span>{q.question}</span>
                </div>
                <div className="ai-qcard-done-a">
                  {vals && vals.length > 0 ? vals.join(' · ') : statusText}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/* ---------- Token, Cache-Hit, TTFT & Context Telemetry Popover ---------- */

export function UsageTelemetry({
  usage,
  meta,
  ms,
  ttftMs,
}: {
  usage?: TokenUsage
  meta?: Turn['meta']
  ms?: number
  ttftMs?: number
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onOutside = (event: Event) => {
      const target = event.target
      if (target instanceof Node && wrapRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented || event.key !== 'Escape') return
      const inMobileSheet =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 820px)').matches &&
        !!wrapRef.current?.closest('.ai-dock, .ai-panel')
      const higherSelector = inMobileSheet
        ? 'dialog[open], [role="dialog"][aria-modal="true"], .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .lm-overlay, .lm-admin, .lm-gate, .palette-backdrop, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop, .ai-pop-menu, .ai-history, .ai-slash-pop, .ai-workspace[data-side="open"]'
        : 'dialog[open], [role="dialog"][aria-modal="true"], .el-studio, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .lm-overlay, .lm-admin, .lm-gate, .palette-backdrop, .lm-app[data-drawer="open"], .lm-nc-panel, .lm-bdisp-pop, .lm-mb-menu, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop, .ai-pop-menu, .ai-history, .ai-slash-pop, .ai-workspace[data-side="open"]'
      if (document.querySelector(higherSelector)) return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('focusin', onOutside)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('focusin', onOutside)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!usage && !meta?.model && !ms) return null

  const pct =
    usage && usage.contextWindow && usage.contextWindow > 0
      ? Math.min(100, Math.round((usage.totalTokens / usage.contextWindow) * 100))
      : undefined
  const pctTone = pct === undefined ? '' : pct >= 82 ? 'is-high' : pct >= 60 ? 'is-mid' : 'is-low'
  const cachePct =
    usage && usage.inputTokens > 0 && usage.cachedInputTokens > 0
      ? Math.min(100, Math.round((usage.cachedInputTokens / usage.inputTokens) * 100))
      : 0

  const leadParts: string[] = []
  if (meta?.remoteDeviceName) leadParts.push(meta.remoteDeviceName)
  if (meta?.model) leadParts.push(shortModelName(meta.model) + (meta.effort ? ` · ${meta.effort}` : ''))
  const metricParts: string[] = []
  if (usage && usage.totalTokens > 0) {
    metricParts.push(`${formatTokens(usage.totalTokens)} tok${pct !== undefined ? ` (${pct}%)` : ''}`)
  }
  if (ms && ms >= 100) metricParts.push(formatMs(ms))
  const allParts = [...leadParts, ...metricParts]
  if (allParts.length === 0) return null

  const hasBreakdown = Boolean(usage || meta?.sandbox || meta?.model || ttftMs)

  return (
    <span className="ai-ca-telemetry-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`ai-ca-telemetry${open ? ' is-open' : ''}`}
        aria-expanded={hasBreakdown ? open : undefined}
        title={allParts.join(' · ')}
        onClick={() => hasBreakdown && setOpen((v) => !v)}
      >
        {pct !== undefined && (
          <span className={`ai-ctx-meter ${pctTone}`} aria-hidden="true">
            <i style={{ width: `${Math.max(4, pct)}%` }} />
          </span>
        )}
        {leadParts.length > 0 && <span className="ai-ca-tel-lead">{leadParts.join(' · ')}</span>}
        {leadParts.length > 0 && metricParts.length > 0 && <span className="ai-ca-tel-sep" aria-hidden="true">·</span>}
        {metricParts.length > 0 && <span className="ai-ca-tel-stat">{metricParts.join(' · ')}</span>}
      </button>
      {open && hasBreakdown && (
        <div className="ai-tel-pop" role="region" aria-label={t('as_tlTelemetryAria')}>
          <div className="ai-tel-pop-grid">
            {meta?.model && (
              <>
                <span>{t('as_tlTelModel')}</span>
                <b className="is-mono">{meta.model}</b>
              </>
            )}
            {meta?.effort && (
              <>
                <span>{t('as_tlTelEffort')}</span>
                <b>{meta.effort}</b>
              </>
            )}
            {meta?.sandbox && (
              <>
                <span>{t('as_tlTelSandbox')}</span>
                <b className="is-mono">{meta.sandbox}</b>
              </>
            )}
            {usage && (
              <>
                <span>{t('as_tlTelInput')}</span>
                <b className="is-mono">
                  {formatTokens(usage.inputTokens)}
                  {cachePct > 0 ? ` (${t('as_tlTelCached', { pct: cachePct })})` : ''}
                </b>
                <span>{t('as_tlTelOutput')}</span>
                <b className="is-mono">{formatTokens(usage.outputTokens)}</b>
                {usage.reasoningTokens > 0 && (
                  <>
                    <span>{t('as_tlTelReasoning')}</span>
                    <b className="is-mono">{formatTokens(usage.reasoningTokens)}</b>
                  </>
                )}
                {usage.contextWindow ? (
                  <>
                    <span>{t('as_tlTelContext')}</span>
                    <b className="is-mono">
                      {formatTokens(usage.totalTokens)} / {formatTokens(usage.contextWindow)} ({pct}%)
                    </b>
                  </>
                ) : null}
              </>
            )}
            {ttftMs && ttftMs > 0 ? (
              <>
                <span>{t('as_tlTelFirstToken')}</span>
                <b className="is-mono">{formatMs(ttftMs)}</b>
              </>
            ) : null}
            {ms && ms > 0 ? (
              <>
                <span>{t('as_tlTelElapsed')}</span>
                <b className="is-mono">{formatMs(ms)}</b>
              </>
            ) : null}
          </div>
          {pct !== undefined && pct >= 82 && <p className="ai-tel-warn">{t('as_tlTelCtxWarn')}</p>}
        </div>
      )}
    </span>
  )
}
