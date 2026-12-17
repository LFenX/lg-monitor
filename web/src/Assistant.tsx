/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { isValidElement, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { edges, useFrame } from './assistant-window'
import { resolveActivePageContext } from './assistant-page-context'
import { suggestions } from './assistant-suggest'
import type { SavedChat } from './assistant-history'
import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useGate } from './access'
import { isAndroidApp, triggerAndroidHaptic } from './android'
import { BohemiaMark } from './bohemia'
import { Glyph } from './glyphs'
import type { GlyphName } from './glyphs'
import { useI18n } from './i18n'
import { copyText } from './export'
import { CopyBox } from './kit'
import { useApp, useResource } from './state'
import { useIsMobile } from './TopMenuBar'
import { isCoarsePointer, isIMEEvent, useIMEComposition } from './viewport'
import type { AssistantModelInfo, AssistantStatus, AssistantTarget } from './types'
import { Icon } from './ui'
import { AgentTimeline, ApprovalCard, UsageTelemetry } from './AssistantTimeline'
import { resolveWidgetHref } from './AssistantWidgets'
import {
  displayCodeLang,
  formatConversationAsMarkdown,
  formatTurnAsMarkdown,
  highlightCode,
  parseFenceMeta,
  stabilizeStreamingMarkdown,
  stripMarkdownToPlainText,
} from './assistant-syntax'
import { classifyTurnError, getToolMeta, resolveInternalLinkMeta } from './assistant-tools-ui'
import {
  answerAssistantConfirm,
  dropSavedAssistantChat,
  flushAssistantSession,
  interjectAssistantMessage,
  interjectQueuedAssistantMessage,
  pickSavedAssistantChat,
  queueAssistantMessage,
  reattachAssistantRun,
  removeQueuedAssistantMessage,
  selectAssistantDevice,
  sendAssistantMessage,
  setAssistantEffortChoice,
  setAssistantModelChoice,
  setAssistantSandboxChoice,
  startNewAssistantChat,
  stopAssistantRun,
  useAssistantStore,
} from './assistant-store'
import type { Change, Turn } from './assistant-types'
import './assistant.css'

type SlashCommand = {
  cmd: string
  glyph: GlyphName
  tone: 'sky' | 'mint' | 'green' | 'rose' | 'amber' | 'accent'
  labelZh: string
  labelEn: string
  promptZh: string
  promptEn: string
}

const SLASH_COMMANDS: SlashCommand[] = [
  {
    cmd: '/ps',
    glyph: 'process',
    tone: 'sky',
    labelZh: '实时高占用进程与端口（进程卡片）',
    labelEn: 'Top live processes & ports widget',
    promptZh: '查看这台电脑当前 CPU 和内存占用最高的前 12 个进程及监听端口，并输出进程可视化卡片。',
    promptEn: 'Inspect the top 12 CPU/memory processes and listening ports on this machine and render a process widget.',
  },
  {
    cmd: '/ports',
    glyph: 'plug',
    tone: 'mint',
    labelZh: '扫描监听端口并识别未监控服务',
    labelEn: 'Scan listening ports & unmonitored services',
    promptZh: '扫描本机所有监听端口，找出还没有加入 lgmon 监控的服务并给出推荐监控项。',
    promptEn: 'Scan all listening ports on this machine and highlight services not yet monitored in lgmon.',
  },
  {
    cmd: '/health',
    glyph: 'activity',
    tone: 'green',
    labelZh: '所有已监控服务健康体检',
    labelEn: 'Health summary of all monitored services',
    promptZh: '检查 lgmon 中所有已监控服务的实时健康状况、可用率与异常原因。',
    promptEn: 'Check live health, uptime, and any issues across all monitored services.',
  },
  {
    cmd: '/alerts',
    glyph: 'bell',
    tone: 'rose',
    labelZh: '当前触发告警与快捷处置卡',
    labelEn: 'Firing alerts with triage actions',
    promptZh: '列出当前触发中的告警，分析可能根因，并提供快捷确认/静音处置卡片。',
    promptEn: 'List firing alerts, analyze probable root causes, and show an alert triage widget.',
  },
  {
    cmd: '/devices',
    glyph: 'computer',
    tone: 'amber',
    labelZh: '设备 CPU / 内存 / 磁盘遥测',
    labelEn: 'Device CPU / memory / disk telemetry',
    promptZh: '查看本机及各采集设备的 CPU、内存、Swap 和磁盘使用率，检查是否存在瓶颈。',
    promptEn: 'Inspect CPU, memory, swap, and disk telemetry across devices and flag bottlenecks.',
  },
  {
    cmd: '/add',
    glyph: 'plus',
    tone: 'accent',
    labelZh: '发现本机服务并添加监控',
    labelEn: 'Discover local service and add monitor',
    promptZh: '请先探索这台电脑上正在监听的端口和进程，列出尚未监控的服务，等我确认或帮你挑选后直接调用 add_monitor 添加监控。',
    promptEn: 'Explore listening ports and processes on this computer, list unmonitored services, and help add them via add_monitor.',
  },
  {
    cmd: '/optimize',
    glyph: 'sparkle',
    tone: 'accent',
    labelZh: '接管并整理优化当前面板布局与分组',
    labelEn: 'Take over and optimize current board layout',
    promptZh: '请接管并直接优化我当前正在看的监控面板：检查服务归类、分组结构与布局，自动整理到位并说明改动。',
    promptEn: 'Take over and directly optimize the board I am currently viewing: inspect groupings and layout, reorganize it, and summarize changes.',
  },
  {
    cmd: '/diag',
    glyph: 'search',
    tone: 'rose',
    labelZh: '端到端根因诊断（服务 + 告警 + 日志）',
    labelEn: 'End-to-end root cause diagnosis',
    promptZh: '请对当前异常的服务与告警做端到端根因诊断：关联探测历史、本机进程/端口和系统日志，输出带证据的结论与修复步骤。',
    promptEn: 'Run an end-to-end root cause diagnosis across firing alerts and down services, correlating probe history, processes/ports, and logs.',
  },
  {
    cmd: '/sql',
    glyph: 'database',
    tone: 'sky',
    labelZh: '只读 SQL 查询历史监控指标',
    labelEn: 'Query historical metrics with read-only SQL',
    promptZh: '请使用只读 SQL（query_metrics）查询最近 24 小时各服务的可用率、平均延迟和故障次数，并输出对比表格。',
    promptEn: 'Use read-only SQL (query_metrics) to query 24h uptime, average latency, and outage counts across monitors and display a table.',
  },
]

const SANDBOX_OPTIONS: {
  id: 'read-only' | 'workspace-write' | 'danger-full-access'
  zh: string
  en: string
  shortZh: string
  shortEn: string
  badgeZh?: string
  badgeEn?: string
  tone: 'sky' | 'mint' | 'amber'
  hintZh: string
  hintEn: string
}[] = [
  {
    id: 'read-only',
    zh: '只读',
    en: 'Read-only',
    shortZh: '只读',
    shortEn: 'Read-only',
    tone: 'sky',
    hintZh: '仅查看进程、文件与监控数据，不修改系统文件',
    hintEn: 'Inspect processes, files, and monitors without editing files',
  },
  {
    id: 'workspace-write',
    zh: '协作读写',
    en: 'Workspace',
    shortZh: '协作',
    shortEn: 'Workspace',
    badgeZh: '推荐',
    badgeEn: 'Default',
    tone: 'mint',
    hintZh: '可读进程与工作区读写，敏感命令先弹窗确认',
    hintEn: 'Inspect processes and edit workspace with approvals',
  },
  {
    id: 'danger-full-access',
    zh: '完全权限',
    en: 'Full access',
    shortZh: '完全权限',
    shortEn: 'Full access',
    tone: 'amber',
    hintZh: '允许完整系统访问（高风险操作仍受确认策略保护）',
    hintEn: 'Full system access (destructive operations still respect approval policy)',
  },
]

type EffortTier = 'auto' | 'low' | 'mid' | 'high' | 'max'

const EFFORT_META: Record<
  string,
  {
    zh: string
    en: string
    shortZh: string
    shortEn: string
    hintZh: string
    hintEn: string
    level: number
    tier: EffortTier
    fillPct: number
  }
> = {
  '': {
    zh: '默认',
    en: 'Auto',
    shortZh: '默认',
    shortEn: 'Auto',
    hintZh: '跟随模型推荐的推理深度',
    hintEn: 'Follow the model default depth',
    level: 0,
    tier: 'auto',
    fillPct: 48,
  },
  minimal: {
    zh: '极简',
    en: 'Minimal',
    shortZh: '极简',
    shortEn: 'Min',
    hintZh: '几乎零思考，秒级直接回复',
    hintEn: 'Instant replies with minimal thought',
    level: 1,
    tier: 'low',
    fillPct: 18,
  },
  low: {
    zh: '低 · 快速',
    en: 'Low',
    shortZh: '低',
    shortEn: 'Low',
    hintZh: '快速响应，适合轻量查询',
    hintEn: 'Fast responses for simple lookups',
    level: 1,
    tier: 'low',
    fillPct: 34,
  },
  medium: {
    zh: '中 · 均衡',
    en: 'Medium',
    shortZh: '中',
    shortEn: 'Med',
    hintZh: '兼顾速度与准确度，日常首选',
    hintEn: 'Balanced speed and accuracy',
    level: 2,
    tier: 'mid',
    fillPct: 58,
  },
  high: {
    zh: '高 · 深度',
    en: 'High',
    shortZh: '高',
    shortEn: 'High',
    hintZh: '多步根因诊断与代码级排查',
    hintEn: 'Deep multi-step diagnosis',
    level: 3,
    tier: 'high',
    fillPct: 82,
  },
  xhigh: {
    zh: '极高 · 详查',
    en: 'XHigh',
    shortZh: '极高',
    shortEn: 'XHigh',
    hintZh: '复杂跨服务异常深度分析',
    hintEn: 'Thorough cross-service root-cause analysis',
    level: 4,
    tier: 'max',
    fillPct: 100,
  },
  max: {
    zh: '满档 · Max',
    en: 'Max',
    shortZh: '满档',
    shortEn: 'Max',
    hintZh: '最大推理预算，攻克棘手故障',
    hintEn: 'Maximum reasoning budget',
    level: 4,
    tier: 'max',
    fillPct: 100,
  },
  ultra: {
    zh: '极致 · Ultra',
    en: 'Ultra',
    shortZh: '极致',
    shortEn: 'Ultra',
    hintZh: '超高深度连续推理',
    hintEn: 'Ultra-deep sustained reasoning',
    level: 4,
    tier: 'max',
    fillPct: 100,
  },
  persistent: {
    zh: '持久 · Persistent',
    en: 'Persistent',
    shortZh: '持久',
    shortEn: 'Persist',
    hintZh: '持续深度思考直到彻底验证',
    hintEn: 'Persistent verification until resolved',
    level: 4,
    tier: 'max',
    fillPct: 100,
  },
}

function effortMeta(effort: string) {
  const key = effort.toLowerCase()
  return (
    EFFORT_META[key] || {
      zh: effort || '默认',
      en: effort || 'Auto',
      shortZh: effort || '默认',
      shortEn: effort || 'Auto',
      hintZh: '自定义推理强度档位',
      hintEn: 'Custom reasoning effort tier',
      level: 3,
      tier: 'high' as EffortTier,
      fillPct: 78,
    }
  )
}

/* Precision multi-tier energy meter icon for Reasoning Effort. */
function EffortMeter({ effort, size = 14 }: { effort: string; size?: number }) {
  const meta = effortMeta(effort)
  const level = meta.level
  const activeCount = level === 0 ? 2 : level
  const isAuto = level === 0
  return (
    <svg
      className={`ai-effort-meter is-tier-${meta.tier}${level >= 4 ? ' is-max' : isAuto ? ' is-auto' : ''}`}
      data-tier={meta.tier}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      {[
        { x: 1.5, y: 10, h: 4.5 },
        { x: 5.1, y: 7.6, h: 6.9 },
        { x: 8.7, y: 5.1, h: 9.4 },
        { x: 12.3, y: 2.5, h: 12 },
      ].map((bar, idx) => {
        const on = isAuto ? idx < 2 : idx < activeCount
        return (
          <rect
            key={idx}
            x={bar.x}
            y={bar.y}
            width="2.4"
            height={bar.h}
            rx="1.2"
            className={on ? 'ai-em-bar is-on' : 'ai-em-bar is-off'}
            fill="currentColor"
            opacity={on ? (isAuto ? 0.72 : 1) : 0.2}
          />
        )
      })}
      {meta.tier === 'max' && <circle cx="13.5" cy="1.3" r="1" fill="currentColor" className="ai-em-spark" />}
    </svg>
  )
}

/* Crisp faceted dual-star core emblem for the Codex model switcher. */
function ModelSparkIcon({ size = 13 }: { size?: number }) {
  return (
    <svg
      className="ai-model-spark"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M7.2 1.8c.28-.72 1.32-.72 1.6 0l1.12 2.94a2.4 2.4 0 0 0 1.34 1.34l2.94 1.12c.72.28.72 1.32 0 1.6l-2.94 1.12a2.4 2.4 0 0 0-1.34 1.34L8.8 14.2c-.28.72-1.32.72-1.6 0l-1.12-2.94a2.4 2.4 0 0 0-1.34-1.34L1.8 8.8c-.72-.28-.72-1.32 0-1.6l2.94-1.12a2.4 2.4 0 0 0 1.34-1.34L7.2 1.8Z"
        fill="currentColor"
      />
      <circle cx="13.2" cy="2.8" r="1.15" fill="currentColor" opacity="0.58" />
    </svg>
  )
}

/* Distinct security-level glyph for Read-only / Workspace / Full access. */
function SandboxGlyph({ mode, size = 12 }: { mode: 'read-only' | 'workspace-write' | 'danger-full-access'; size?: number }) {
  if (mode === 'read-only') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 1.8 3 3.9v3.7c0 3.25 2.13 5.75 5 6.6 2.87-.85 5-3.35 5-6.6V3.9L8 1.8Z"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        <rect x="6" y="7.2" width="4" height="3.1" rx="0.9" fill="currentColor" />
        <path d="M6.85 7.2V6.3a1.15 1.15 0 0 1 2.3 0v.9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    )
  }
  if (mode === 'danger-full-access') {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M9.15 1.75 3.6 8.85h4.15l-.9 5.4 5.55-7.1H8.25l.9-5.4Z"
          fill="currentColor"
          stroke="currentColor"
          strokeWidth="0.7"
          strokeLinejoin="round"
        />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 1.8 3 3.9v3.7c0 3.25 2.13 5.75 5 6.6 2.87-.85 5-3.35 5-6.6V3.9L8 1.8Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path d="M5.75 8.1 7.3 9.65 10.45 6.35" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/*
 * Codex CLI Prompt-Paste Onboarding:
 * If another online computer under the same cloud account already has Codex connected,
 * also offers a 1-click switch to run Bohemia remotely on that machine immediately.
 */
function CodexConnectCard({
  status,
  remoteReadyTargets,
  onSelectTarget,
  close,
  onSaved,
  onPoll,
}: {
  status: AssistantStatus
  remoteReadyTargets: AssistantTarget[]
  onSelectTarget: (target: AssistantTarget) => void
  close: () => void
  onSaved: () => void
  onPoll: () => void
}) {
  const { api, guest } = useApp()
  const { lang } = useI18n()
  const en = lang === 'en'
  const gate = useGate()
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)
  const [showManual, setShowManual] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const codex = status.codex

  useEffect(() => () => clearTimeout(copyTimerRef.current), [])

  useEffect(() => {
    if (guest) return
    const timer = window.setInterval(() => {
      if (!document.hidden) onPoll()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [guest, onPoll])

  const copyPrompt = () => {
    const prompt = codex?.connectPrompt || ''
    if (!prompt) return
    void copyText(prompt).then((ok) => {
      if (!ok) return
      setCopiedPrompt(true)
      setFeedback({
        ok: true,
        text: en
          ? 'Prompt copied! Paste it into your local Codex CLI — this page unlocks automatically once connected.'
          : '接入提示词已复制！请直接粘贴发给本机 Codex，接入完成后本页会自动解锁。',
      })
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedPrompt(false), 3500)
    })
  }

  const autoDetect = () =>
    gate('config', '接入本机 Codex CLI', () => {
      setDetecting(true)
      setFeedback(null)
      api
        .request<AssistantStatus>('/assistant', {
          method: 'PUT',
          body: JSON.stringify({ action: 'auto_detect' }),
        })
        .then((next) => {
          setFeedback({
            ok: true,
            text: en
              ? `Connected local Codex ${next.codex?.version || ''} — ready to chat.`
              : `已自动接入本机 Codex CLI${next.codex?.version ? ' v' + next.codex.version : ''}，可以开始对话了！`,
          })
          onSaved()
        })
        .catch((err: unknown) =>
          setFeedback({
            ok: false,
            text:
              err instanceof Error
                ? err.message
                : en
                  ? 'Could not auto-detect Codex CLI. Paste the prompt to local Codex instead.'
                  : '自动探测未就绪，建议直接复制上方提示词粘贴给本机 Codex 完成接入。',
          }),
        )
        .finally(() => setDetecting(false))
    })

  if (guest) {
    return (
      <div className="ai-hello ai-hello-setup">
        <span className="ai-hello-mark">
          <BohemiaMark size={48} />
        </span>
        <h2>{en ? 'Owner-only Codex assistant' : '波西米亚仅限本机负责人使用'}</h2>
        <p>
          {en
            ? 'Bohemia runs Codex CLI with process & shell access, so it is disabled for read-only LAN guests.'
            : '波西米亚直接驱动 Codex CLI 并具备主机进程访问能力，为保障安全，内网只读访客无法调用。'}
        </p>
      </div>
    )
  }

  return (
    <div className="ai-hello ai-hello-setup ai-codex-onboard">
      <span className="ai-hello-mark">
        <BohemiaMark size={46} />
      </span>
      <h2>{en ? 'Connect Bohemia to your local Codex CLI' : '接入本机 Codex CLI，解锁完整编码助手'}</h2>
      <p>
        {en
          ? 'Paste the prompt below into your local Codex CLI. Bohemia inherits your local Codex session, real process inspection, shell execution, and lgmon interactive tools.'
          : '把下面这段接入提示词直接粘贴给本机 Codex，即可在 lgmon 里获得与本机 Codex 完全一致的进程访问、命令执行与交互式监控卡片体验。'}
      </p>

      {remoteReadyTargets.length > 0 && (
        <div className="ai-remote-banner" role="region" aria-label={en ? 'Remote ready devices' : '已就绪的远端设备'}>
          <div className="ai-remote-banner-h">
            <i className="ai-w-dot is-up" aria-hidden="true" />
            <span>
              {en
                ? `${remoteReadyTargets.length} remote device(s) in your account already have Codex ready:`
                : `同账号下有 ${remoteReadyTargets.length} 台设备已接入 Codex，可直接远程运行：`}
            </span>
          </div>
          <div className="ai-remote-banner-list">
            {remoteReadyTargets.map((target) => (
              <button
                key={target.id}
                type="button"
                className="ai-remote-quick-btn"
                onClick={() => onSelectTarget(target)}
              >
                <Glyph name="computer" size={13} />
                <b>{target.name}</b>
                {target.model && <small>{target.model}</small>}
                <Icon name="arrow" size={12} />
              </button>
            ))}
          </div>
        </div>
      )}

      <ol className="ai-codex-steps" aria-label={en ? 'Connection status' : '本机 Codex 检测进度'}>
        <li data-done={codex?.installed || undefined}>
          <b>{en ? 'Local Codex CLI' : '本机 Codex CLI'}</b>
          <span>
            {codex?.installed
              ? `${en ? 'Detected' : '已检测到'}${codex.version ? ' v' + codex.version : ''}`
              : en
                ? 'Waiting for local Codex'
                : '尚未自动发现（可由本机 Codex 自动上报）'}
          </span>
        </li>
        <li data-done={codex?.loggedIn || undefined}>
          <b>{en ? 'Codex Login' : 'Codex 账号登录'}</b>
          <span>
            {codex?.loggedIn
              ? codex.account || (en ? 'Signed in' : '已登录')
              : en
                ? 'Run codex login if needed'
                : '等待本机 Codex 登录态'}
          </span>
        </li>
        <li data-done={codex?.connected || undefined} data-waiting={!codex?.connected || undefined}>
          <b>{en ? 'Bind to Bohemia' : '绑定到波西米亚'}</b>
          <span>
            {codex?.connected
              ? en
                ? 'Bound'
                : '已绑定'
              : en
                ? 'Listening for connection…'
                : '等待粘贴提示词或一键接入…'}
          </span>
        </li>
      </ol>

      <div className="ai-codex-hero" role="region" aria-label={en ? 'Paste prompt to Codex' : '粘贴提示词给本机 Codex'}>
        <div className="ai-codex-hero-head">
          <span className="ai-codex-badge">
            <Glyph name="sparkle" size={12} />
            {en ? 'Recommended · 1-step setup' : '推荐方式 · 粘贴即接入'}
          </span>
          <button
            type="button"
            className="ai-codex-peek"
            aria-expanded={showPrompt}
            onClick={() => setShowPrompt((v) => !v)}
          >
            {showPrompt ? (en ? 'Hide prompt' : '收起提示词') : en ? 'Preview prompt' : '查看提示词'}
          </button>
        </div>

        <p className="ai-codex-hero-desc">
          {en
            ? 'Copy this prompt and send it to your local Codex CLI (terminal or Codex Desktop). It will detect your exact binary, CODEX_HOME, and bind lgmon automatically.'
            : '点击复制后，直接粘贴发给你本机的 Codex（终端或桌面端）。它会自动定位当前生效的 Codex 路径与配置目录并完成绑定，无需手动填写任何 API Key。'}
        </p>

        {showPrompt && (
          <pre className="ai-codex-prompt-box">{codex?.connectPrompt || status.setup}</pre>
        )}

        <div className="ai-codex-actions">
          <button type="button" className="ai-qs-submit ai-codex-copy-btn" onClick={copyPrompt}>
            <Glyph name={copiedPrompt ? 'check' : 'copy'} size={15} />
            <span>
              {copiedPrompt
                ? en
                  ? 'Copied! Paste to your local Codex'
                  : '已复制！去本机 Codex 粘贴发送即可'
                : en
                  ? 'Copy prompt for local Codex'
                  : '复制接入提示词，粘贴给本机 Codex'}
            </span>
          </button>

          <button
            type="button"
            className="ai-codex-auto-btn"
            disabled={detecting}
            onClick={autoDetect}
          >
            <Glyph name="bolt" size={14} />
            <span>
              {detecting
                ? en
                  ? 'Detecting local Codex…'
                  : '正在探测本机 Codex…'
                : en
                  ? 'Or auto-detect & connect now'
                  : '或直接一键自动检测并接入'}
            </span>
          </button>
        </div>

        {feedback && (
          <p className={feedback.ok ? 'lm-ai-ok' : 'lm-error'} role={feedback.ok ? 'status' : 'alert'}>
            {feedback.text}
          </p>
        )}
      </div>

      <p className="ai-codex-opt-note">
        {en
          ? 'No DeepSeek key required. Alibaba Bailian vector search is strictly optional (built-in keyword search works out of the box).'
          : '已移除 DeepSeek 链路，无需云端 API Key；阿里云百炼向量模型为选配，不配置也能正常对话和访问本机进程。'}
      </p>

      <div className="ai-codex-more">
        <button
          type="button"
          className="ai-qs-toggle"
          aria-expanded={showManual}
          onClick={() => setShowManual((v) => !v)}
        >
          <Glyph name="chevron" size={12} />
          <span>{en ? 'Manual terminal command & advanced settings' : '手动终端命令或高级路径设置'}</span>
        </button>
        {showManual && (
          <div className="ai-codex-manual">
            <CopyBox text={codex?.connectCommand || status.setup} />
            <a className="ai-resume is-subtle" href="#/settings/assistant" onClick={close}>
              <Icon name="settings" size={15} />
              <span className="ai-resume-t">
                <b>{en ? 'Open Bohemia Settings' : '前往设置 → 波西米亚'}</b>
              </span>
              <small>{en ? 'Paths, sandbox & optional Bailian' : '路径、权限与选配百炼'}</small>
            </a>
          </div>
        )}
      </div>
    </div>
  )
}

function when(at: number, lang: 'zh' | 'en', t: ReturnType<typeof useI18n>['t']) {
  const locale = lang === 'en' ? 'en-US' : 'zh-CN'
  const date = new Date(at),
    now = new Date()
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  if (date.toDateString() === now.toDateString()) return t('aiToday') + ' ' + time
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return t('aiYesterday') + ' ' + time
  return date.toLocaleDateString(locale, { month: 'numeric', day: 'numeric' }) + ' ' + time
}

type ChatDeviceGroup = {
  key: string
  label: string
  isLocal: boolean
  ready: boolean
  items: SavedChat<Turn>[]
}

function groupChatsByDevice(
  chats: SavedChat<Turn>[],
  targets: AssistantTarget[],
  activeDeviceId: string,
  en: boolean,
): ChatDeviceGroup[] {
  const byKey = new Map<string, ChatDeviceGroup>()
  const localTarget = targets.find((item) => item.local)
  for (const item of chats) {
    const devId = (item.deviceId || '').trim()
    const key = devId || 'local'
    let group = byKey.get(key)
    if (!group) {
      if (!devId) {
        group = {
          key,
          label: en ? 'This PC' : '本机',
          isLocal: true,
          ready: !!localTarget?.codexReady,
          items: [],
        }
      } else {
        const matched = targets.find((t) => t.id === devId)
        group = {
          key,
          label: matched?.name || item.deviceName || devId,
          isLocal: false,
          ready: !!matched?.codexReady,
          items: [],
        }
      }
      byKey.set(key, group)
    }
    group.items.push(item)
  }
  const activeKey = (activeDeviceId || '').trim() || 'local'
  return Array.from(byKey.values()).sort((a, b) => {
    if (a.key === activeKey && b.key !== activeKey) return -1
    if (b.key === activeKey && a.key !== activeKey) return 1
    if (a.isLocal && !b.isLocal) return -1
    if (b.isLocal && !a.isLocal) return 1
    return (b.items[0]?.at || 0) - (a.items[0]?.at || 0)
  })
}

function History({
  chats,
  targets,
  activeDeviceId,
  current,
  pick,
  drop,
  close,
}: {
  chats: SavedChat<Turn>[]
  targets: AssistantTarget[]
  activeDeviceId: string
  current: string
  pick: (chat: SavedChat<Turn>) => void
  drop: (id: string) => void
  close: () => void
}) {
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const groups = useMemo(
    () => groupChatsByDevice(chats, targets, activeDeviceId, en),
    [chats, targets, activeDeviceId, en],
  )
  return (
    <div className="ai-history" role="dialog" aria-label={t('aiHistoryTitle')}>
      <header>
        <b>{t('aiHistoryTitle')}</b>
        <small>
          {chats.length > 0 ? t('aiHistoryNote', { count: chats.length }) : t('aiHistoryNoteEmpty')}
        </small>
        <button className="icon-button" aria-label={t('aiHistoryClose')} onClick={close}>
          <Icon name="close" size={15} />
        </button>
      </header>
      {chats.length === 0 ? (
        <p className="ai-history-empty">{t('aiHistoryEmpty')}</p>
      ) : (
        <div className="ai-history-groups">
          {groups.map((group) => (
            <section key={group.key} className="ai-ws-group" aria-label={group.label}>
              <div className="ai-ws-group-head">
                <i className={`ai-ws-gdot${group.ready ? ' is-up' : ''}`} aria-hidden="true" />
                <Glyph name="computer" size={11} />
                <span className="ai-ws-group-name">{group.label}</span>
                <small>{group.items.length}</small>
              </div>
              <ul>
                {group.items.map((chat) => (
                  <li key={chat.id} aria-current={chat.id === current ? 'true' : undefined}>
                    <button type="button" className="ai-history-pick" onClick={() => pick(chat)}>
                      <span className="ai-history-t">{chat.title || t('aiHistoryUntitled')}</span>
                      <small>
                        {when(chat.at, lang, t)} · {t('aiHistoryQuestions', { count: chat.turns.length })}
                        {chat.id === current ? ' · ' + t('aiHistoryCurrent') : ''}
                      </small>
                    </button>
                    <button
                      type="button"
                      className="icon-button ai-ws-drop"
                      aria-label={chat.title || t('aiHistoryUntitled')}
                      onClick={() => drop(chat.id)}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractNodeText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return extractNodeText(node.props.children)
  return ''
}

const CODE_COLLAPSE_THRESHOLD = 24

function CodeBlock({ lang, filename, code }: { lang: string; filename?: string; code: string }) {
  const { lang: uiLang } = useI18n()
  const en = uiLang === 'en'
  const clean = code.replace(/\n$/, '')
  const lines = useMemo(() => clean.split('\n'), [clean])
  const isTall = lines.length > CODE_COLLAPSE_THRESHOLD
  const [collapsed, setCollapsed] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [showLineNums, setShowLineNums] = useState(lines.length >= 6)
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timerRef.current), [])

  const visibleCode = useMemo(
    () => (collapsed ? lines.slice(0, CODE_COLLAPSE_THRESHOLD).join('\n') : clean),
    [collapsed, lines, clean],
  )
  const highlightedLines = useMemo(() => highlightCode(visibleCode, lang), [visibleCode, lang])

  const onCopy = () => {
    void copyText(clean).then((ok) => {
      if (!ok) return
      setCopied(true)
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1400)
    })
  }

  return (
    <div className="ai-code-block">
      <div className="ai-code-head">
        <div className="ai-code-head-l">
          <span className="ai-code-lang">{displayCodeLang(lang, en)}</span>
          {filename && (
            <span className="ai-code-file" title={filename}>
              {filename}
            </span>
          )}
          {lines.length > 1 && (
            <span className="ai-code-lines">{en ? `${lines.length}L` : `${lines.length} 行`}</span>
          )}
        </div>
        <div className="ai-code-head-r">
          {lines.length > 1 && (
            <button
              type="button"
              className={`ai-code-ctl${showLineNums ? ' is-on' : ''}`}
              aria-pressed={showLineNums}
              title={en ? 'Toggle line numbers' : '切换行号'}
              onClick={() => setShowLineNums((v) => !v)}
            >
              #
            </button>
          )}
          <button
            type="button"
            className={`ai-code-ctl${wrap ? ' is-on' : ''}`}
            aria-pressed={wrap}
            title={en ? 'Toggle word wrap' : '切换自动换行'}
            onClick={() => setWrap((v) => !v)}
          >
            {en ? 'Wrap' : '换行'}
          </button>
          {isTall && (
            <button
              type="button"
              className="ai-code-ctl"
              onClick={() => setCollapsed((v) => !v)}
            >
              {collapsed ? (en ? 'Expand' : '展开') : en ? 'Collapse' : '折叠'}
            </button>
          )}
          <button
            type="button"
            className={`ai-code-copy${copied ? ' is-copied' : ''}`}
            aria-label={en ? 'Copy code' : '复制代码'}
            onClick={onCopy}
          >
            <Glyph name={copied ? 'check' : 'copy'} size={11} />
            <span>{copied ? (en ? 'Copied' : '已复制') : en ? 'Copy' : '复制'}</span>
          </button>
        </div>
      </div>
      <pre className={`ai-code-pre${wrap ? ' is-wrap' : ''}${showLineNums ? ' has-ln' : ''}`}>
        <code>
          {highlightedLines.map((rowTokens, rowIdx) => (
            <span key={rowIdx} className="ai-code-row">
              {showLineNums && (
                <span className="ai-code-ln" aria-hidden="true">
                  {rowIdx + 1}
                </span>
              )}
              <span className="ai-code-line">
                {rowTokens.length > 0
                  ? rowTokens.map((t, ti) =>
                      !t.type ? (
                        <span key={ti}>{t.text}</span>
                      ) : (
                        <span key={ti} className={`ai-syn-${t.type}`}>
                          {t.text}
                        </span>
                      ),
                    )
                  : '\u200b'}
              </span>
              {'\n'}
            </span>
          ))}
        </code>
      </pre>
      {collapsed && (
        <button type="button" className="ai-code-more" onClick={() => setCollapsed(false)}>
          {en ? `Show all ${lines.length} lines` : `展开全部 ${lines.length} 行`}
        </button>
      )}
    </div>
  )
}

function MarkdownTable({ children }: { children?: ReactNode }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const tableRef = useRef<HTMLTableElement>(null)
  const [copied, setCopied] = useState<'' | 'csv' | 'md'>('')
  const [meta, setMeta] = useState({ rows: 0, cols: 0 })

  useEffect(() => {
    const tbl = tableRef.current
    if (!tbl) return
    const headCols = tbl.querySelectorAll('thead th').length
    const bodyRows = tbl.querySelectorAll('tbody tr').length
    setMeta({ rows: bodyRows, cols: headCols })
  }, [children])

  const exportTable = (kind: 'csv' | 'md') => {
    const tbl = tableRef.current
    if (!tbl) return
    const readRow = (tr: Element) =>
      Array.from(tr.querySelectorAll('th, td')).map((cell) => (cell.textContent || '').trim())
    const headers = Array.from(tbl.querySelectorAll('thead tr')).flatMap(readRow)
    const body = Array.from(tbl.querySelectorAll('tbody tr')).map(readRow)
    let out = ''
    if (kind === 'csv') {
      const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
      out = [headers.map(esc).join(','), ...body.map((r) => r.map(esc).join(','))].filter(Boolean).join('\n')
    } else {
      const esc = (s: string) => s.replace(/\|/g, '\\|')
      const colCount = Math.max(headers.length, body[0]?.length || 0)
      const head = headers.length ? headers : Array.from({ length: colCount }, (_, i) => `Col ${i + 1}`)
      out = [
        `| ${head.map(esc).join(' | ')} |`,
        `| ${head.map(() => '---').join(' | ')} |`,
        ...body.map((r) => `| ${r.map(esc).join(' | ')} |`),
      ].join('\n')
    }
    void copyText(out).then((ok) => {
      if (!ok) return
      setCopied(kind)
      setTimeout(() => setCopied(''), 1400)
    })
  }

  return (
    <div className="ai-md-table-box">
      <div className="ai-md-table-acts" aria-label={en ? 'Table export' : '导出表格'}>
        {meta.rows > 0 && (
          <span className="ai-md-table-meta">
            {meta.rows}×{meta.cols || 1}
          </span>
        )}
        <button type="button" onClick={() => exportTable('csv')}>
          {copied === 'csv' ? (en ? 'Copied' : '已复制') : 'CSV'}
        </button>
        <button type="button" onClick={() => exportTable('md')}>
          {copied === 'md' ? (en ? 'Copied' : '已复制') : 'MD'}
        </button>
      </div>
      <div className="table-wrap">
        <table ref={tableRef}>{children}</table>
      </div>
    </div>
  )
}

const CALLOUT_LABELS: Record<string, { zh: string; en: string; glyph: GlyphName }> = {
  note: { zh: '说明', en: 'Note', glyph: 'doc' },
  tip: { zh: '提示', en: 'Tip', glyph: 'sparkle' },
  important: { zh: '重要', en: 'Important', glyph: 'bolt' },
  warning: { zh: '注意', en: 'Warning', glyph: 'bell' },
  caution: { zh: '高危警告', en: 'Caution', glyph: 'lock' },
}

function CalloutBlockquote({ children }: { children?: ReactNode }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const raw = extractNodeText(children).trim()
  const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(raw)
  if (!match) {
    return <blockquote>{children}</blockquote>
  }
  const kind = match[1].toLowerCase()
  const meta = CALLOUT_LABELS[kind] || CALLOUT_LABELS.note
  const stripped = raw.slice(match[0].length).trim()
  return (
    <div className={`ai-callout is-${kind}`} role="note">
      <div className="ai-callout-h">
        <Glyph name={meta.glyph} size={13} />
        <b>{en ? meta.en : meta.zh}</b>
      </div>
      {stripped && <p className="ai-callout-b">{stripped}</p>}
    </div>
  )
}

function makeMarkdownComponents(deviceId?: string, liveHash?: string, en = false): Components {
  return {
    a: ({ href, children }) => {
      const inside = typeof href === 'string' && href.startsWith('#/')
      const safe = inside || (typeof href === 'string' && /^https?:\/\//.test(href))
      const resolved = inside ? resolveWidgetHref(href, deviceId) || href : href
      if (!safe) return <span>{children}</span>
      if (inside && resolved) {
        const linkMeta = resolveInternalLinkMeta(resolved, en)
        const isCurrent = !!liveHash && resolved === liveHash
        return (
          <a
            href={resolved}
            className={`ai-link${isCurrent ? ' is-current' : ''}`}
            aria-current={isCurrent ? 'page' : undefined}
          >
            {linkMeta && <Glyph name={linkMeta.glyph} size={11} className="ai-link-ic" />}
            <span>{children}</span>
          </a>
        )
      }
      return (
        <a href={resolved} className="ai-ext-link" target="_blank" rel="noreferrer">
          <span>{children}</span>
          <span className="ai-ext-arrow" aria-hidden="true">
            ↗
          </span>
        </a>
      )
    },
    pre: ({ children }) => {
      let lang = ''
      let filename: string | undefined
      let code = ''
      const child = Array.isArray(children) ? children[0] : children
      if (isValidElement<{ className?: string; node?: { data?: { meta?: string } }; children?: ReactNode }>(child)) {
        const parsed = parseFenceMeta(child.props.className, child.props.node?.data?.meta)
        lang = parsed.lang
        filename = parsed.filename
        code = extractNodeText(child.props.children)
      } else {
        code = extractNodeText(children)
      }
      return <CodeBlock lang={lang} filename={filename} code={code} />
    },
    blockquote: ({ children }) => <CalloutBlockquote>{children}</CalloutBlockquote>,
    table: ({ children }) => <MarkdownTable>{children}</MarkdownTable>,
    img: ({ alt }) => (
      <span className="ai-img-fallback">[{alt ? alt : 'image'}]</span>
    ),
  }
}
const plugins = [remarkGfm]

const Reply = memo(function Reply({
  text,
  deviceId,
  live,
  liveHash,
}: {
  text: string
  deviceId?: string
  live?: boolean
  liveHash?: string
}) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const components = useMemo(
    () => makeMarkdownComponents(deviceId, liveHash, en),
    [deviceId, liveHash, en],
  )
  const content = useMemo(() => (live ? stabilizeStreamingMarkdown(text) : text), [text, live])
  return (
    <ReactMarkdown remarkPlugins={plugins} skipHtml components={components}>
      {content}
    </ReactMarkdown>
  )
})

function clock(at: number, lang: 'zh' | 'en') {
  if (!at) return ''
  return new Date(at).toLocaleTimeString(lang === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

function Changes({ changes, deviceId, onNavigate }: { changes: Change[]; deviceId?: string; onNavigate?: () => void }) {
  if (!changes.length) return null
  return (
    <div className="ai-changes">
      {changes.map((change) => {
        const href = resolveWidgetHref(change.href, deviceId)
        const meta = change.tool ? getToolMeta(change.tool) : null
        const body = (
          <>
            <span className={`ai-ch-ic${meta ? ` is-tone-${meta.tone}` : ''}`}>
              {meta ? <Glyph name={meta.glyph} size={13} /> : <Icon name="check" size={13} />}
            </span>
            <span className="ai-ch-t">
              {change.label}
              {change.subject && <b>{change.subject}</b>}
            </span>
            {href && <Icon name="arrow" size={14} />}
          </>
        )
        return href ? (
          <a key={change.id} className="ai-change" href={href} onClick={onNavigate}>
            {body}
          </a>
        ) : (
          <div key={change.id} className="ai-change">
            {body}
          </div>
        )
      })}
    </div>
  )
}

/* Memoized turn view so high-frequency token streaming in Turn N never re-renders Turns 1..N-1. */
const TurnSection = memo(function TurnSection({
  turn,
  index,
  last,
  live,
  pause,
  busy,
  copied,
  liveHash,
  supersededKinds,
  onActionPrompt,
  onEditPrompt,
  onNavigate,
  onAnswerConfirm,
  onContinue,
  onRetry,
  onCopy,
}: {
  turn: Turn
  index: number
  last: boolean
  live: boolean
  pause: boolean
  busy: boolean
  copied: boolean
  liveHash?: string
  supersededKinds?: Set<string>
  onActionPrompt: (prompt: string) => void
  onEditPrompt: (prompt: string) => void
  onNavigate?: () => void
  onAnswerConfirm: (askId: string, approve: boolean, scope?: 'once' | 'session') => void
  onContinue: () => void
  onRetry: (index: number, question: string) => void
  onCopy: (index: number, text: string) => void
}) {
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const turnDeviceId = turn.deviceId || turn.meta?.remoteDeviceId
  const remoteHostName = turn.meta?.remoteDeviceName || (turn.deviceId ? turn.deviceName : '')

  const isLongPrompt = turn.question.length > 320 || turn.question.split('\n').length > 5
  const [promptExpanded, setPromptExpanded] = useState(false)
  const [copiedPrompt, setCopiedPrompt] = useState(false)
  const [copiedMode, setCopiedMode] = useState<'' | 'plain' | 'full' | 'err'>('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timerRef.current), [])

  const flashMode = (mode: 'plain' | 'full' | 'err') => {
    setCopiedMode(mode)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setCopiedMode(''), 1400)
  }

  // Avoid double-stacking a Change row when an equivalent receipt widget ("r-<id>" or same tool+href) is already rendered.
  const visibleChanges = useMemo(() => {
    if (!turn.changes.length) return turn.changes
    const receiptIds = new Set<string>()
    const receiptSigs = new Set<string>()
    for (const item of turn.items) {
      if (item.kind === 'widget' && item.widget.kind === 'receipt') {
        receiptIds.add(item.widget.id)
        if (item.widget.id.startsWith('r-')) receiptIds.add(item.widget.id.slice(2))
        const rTool = typeof item.widget.data.tool === 'string' ? item.widget.data.tool : ''
        const rHref = typeof item.widget.data.href === 'string' ? item.widget.data.href : ''
        if (rTool || rHref) receiptSigs.add(`${rTool}|${rHref}`)
      }
    }
    if (receiptIds.size === 0 && receiptSigs.size === 0) return turn.changes
    return turn.changes.filter((c) => {
      if (receiptIds.has(c.id)) return false
      const sig = `${c.tool || ''}|${c.href || ''}`
      if ((c.tool || c.href) && receiptSigs.has(sig)) return false
      return true
    })
  }, [turn.changes, turn.items])

  const pendingAsks = useMemo(
    () => turn.asks.filter((a) => a.state === 'waiting' || a.state === 'sending'),
    [turn.asks],
  )
  const classifiedErr = useMemo(() => {
    if (!turn.error) return null
    const kind = classifyTurnError(turn.error, t('aiStopped'))
    const map: Record<string, { title: string; hint?: string; showSettings?: boolean }> = {
      stopped: { title: en ? 'Run stopped' : '已停止运行' },
      codex_host_missing: {
        title: en ? 'Codex execution host missing' : 'Codex 执行环境组件缺失',
        hint: en
          ? 'Codex updated and pruned an older code-mode host. Re-detect Codex in Bohemia Settings or update Codex CLI.'
          : 'Codex 更新后旧版执行组件已被清理。请前往「设置 → 波西米亚」重新自动检测 Codex，或重新安装/更新本机 Codex。',
        showSettings: true,
      },
      codex_login: {
        title: en ? 'Codex login required' : '需要先登录 Codex CLI',
        hint: en ? 'Run `codex login` in your terminal or reconnect in Bohemia Settings.' : '请在本机终端执行 codex login，或在波西米亚设置中重新检测。',
        showSettings: true,
      },
      codex_setup: {
        title: en ? 'Codex CLI not connected' : '本机 Codex CLI 未接入',
        hint: en ? 'Check binary path & status in Bohemia Settings.' : '请前往「设置 → 波西米亚」检查 Codex CLI 路径与接入状态。',
        showSettings: true,
      },
      guest: {
        title: en ? 'Owner-only permission' : '需要本机负责人权限',
      },
      remote_offline: {
        title: en ? 'Remote device offline' : '远端设备离线或不可达',
        hint: en ? 'Verify Cloud Sync on the target machine or switch back to this PC.' : '请检查目标电脑的云同步连接状态，或切回本机继续对话。',
      },
      timeout: {
        title: en ? 'Request timed out' : '执行超时',
        hint: en ? 'You can retry or narrow down the query.' : '可直接重试，或缩小单次排查范围。',
      },
      rate_limit: {
        title: en ? 'Model rate limited' : '模型触发限流或配额不足',
        hint: en ? 'Wait a moment or switch to another Codex model.' : '请稍后重试，或在输入框下方切换其他 Codex 模型。',
      },
      network: {
        title: en ? 'Connection interrupted' : '连接中断',
        hint: en ? 'Check local network or proxy settings, then retry.' : '请检查本地网络/代理状态后重试。',
      },
      generic: {
        title: en ? 'Bohemia encountered an error' : '波西米亚执行出错',
      },
    }
    return { kind, ...(map[kind] || map.generic) }
  }, [turn.error, en, t])
  const ttftMs = turn.firstTokenAt && turn.at && turn.firstTokenAt > turn.at ? turn.firstTokenAt - turn.at : undefined

  return (
    <section className="ai-turn" aria-busy={live}>
      {pause && clock(turn.at, lang) && (
        <div className="ai-when">
          <span>{clock(turn.at, lang)}</span>
        </div>
      )}
      <div className={`ai-q${isLongPrompt && !promptExpanded ? ' is-clamped' : ''}`}>
        <div className="ai-q-card">
          {remoteHostName && (
            <div className="ai-q-host">
              <Glyph name="computer" size={10} />
              <em>{remoteHostName}</em>
            </div>
          )}
          <div className="ai-q-body">{turn.question}</div>
          {isLongPrompt && (
            <button
              type="button"
              className="ai-q-more"
              aria-expanded={promptExpanded}
              onClick={() => setPromptExpanded((v) => !v)}
            >
              {promptExpanded ? (en ? 'Show less' : '收起') : en ? 'Show full prompt' : '展开全部'}
            </button>
          )}
          <div className="ai-q-acts" aria-label={en ? 'Prompt actions' : '提问操作'}>
            <button
              type="button"
              className="ai-q-act"
              title={copiedPrompt ? (en ? 'Copied' : '已复制') : en ? 'Copy prompt' : '复制提问'}
              aria-label={en ? 'Copy prompt' : '复制提问'}
              onClick={() => {
                void copyText(turn.question).then((ok) => {
                  if (!ok) return
                  setCopiedPrompt(true)
                  setTimeout(() => setCopiedPrompt(false), 1200)
                })
              }}
            >
              <Glyph name={copiedPrompt ? 'check' : 'copy'} size={12} />
            </button>
            <button
              type="button"
              className="ai-q-act"
              title={en ? 'Edit & resend' : '编辑并重发'}
              aria-label={en ? 'Edit & resend' : '编辑并重发'}
              onClick={() => onEditPrompt(turn.question)}
            >
              <Glyph name="edit" size={12} />
            </button>
          </div>
        </div>
      </div>
      <div className="ai-a">
        <AgentTimeline
          turn={turn}
          live={live}
          supersededKinds={supersededKinds}
          onActionPrompt={onActionPrompt}
          onNavigate={onNavigate}
        />
        {pendingAsks.map((ask, askIdx) => (
          <ApprovalCard
            key={ask.id}
            ask={ask}
            index={askIdx}
            totalPending={pendingAsks.length}
            answer={(approve, scope) => onAnswerConfirm(ask.id, approve, scope)}
          />
        ))}
        {turn.answer && (
          <div className={`ai-text${live ? ' is-streaming' : ''}`}>
            <Reply text={turn.answer} deviceId={turnDeviceId} live={live} liveHash={liveHash} />
            {live && <span className="ai-stream-caret" aria-hidden="true" />}
          </div>
        )}
        {!live && turn.stopped && !turn.error && (
          turn.continuedByFollowUp ? (
            !turn.answer ? (
              <div className="ai-continued-note">
                <span className="ai-continued-rule" aria-hidden="true" />
                <span>{en ? 'Continued with follow-up below' : '已由下方新指令接续'}</span>
                <span className="ai-continued-rule" aria-hidden="true" />
              </div>
            ) : null
          ) : (
            <div className="ai-stopped-bar">
              <span className="ai-stopped-dot" aria-hidden="true" />
              <span>
                {turn.answer
                  ? en
                    ? 'Stopped early'
                    : '已停止生成'
                  : en
                    ? 'Stopped'
                    : '已停止'}
              </span>
              {last && !busy && (
                <div className="ai-stopped-acts">
                  <button type="button" onClick={onContinue}>
                    {en ? 'Continue' : '继续'}
                  </button>
                  <button type="button" onClick={() => onRetry(index, turn.question)}>
                    {t('aiRetry')}
                  </button>
                </div>
              )}
            </div>
          )
        )}
        <Changes changes={visibleChanges} deviceId={turnDeviceId} onNavigate={onNavigate} />
        {turn.error && classifiedErr && (
          <div className={`ai-error is-kind-${classifiedErr.kind}`} role="alert">
            <div className="ai-error-main">
              <Icon name="alert" size={16} />
              <div className="ai-error-copy">
                <b>{classifiedErr.title}</b>
                <span>{turn.error}</span>
                {classifiedErr.hint && <small>{classifiedErr.hint}</small>}
              </div>
            </div>
            <div className="ai-error-acts">
              {classifiedErr.showSettings && (
                <a className="ai-error-link" href="#/settings/assistant" onClick={onNavigate}>
                  {en ? 'Settings' : '前往设置'}
                </a>
              )}
              <button
                type="button"
                className="is-subtle"
                onClick={() => {
                  void copyText(turn.error || '').then((ok) => {
                    if (ok) flashMode('err')
                  })
                }}
              >
                {copiedMode === 'err' ? (en ? 'Copied' : '已复制') : en ? 'Copy' : '复制'}
              </button>
              {last && !busy && (
                <button type="button" onClick={() => onRetry(index, turn.question)}>
                  {t('aiRetry')}
                </button>
              )}
            </div>
          </div>
        )}
        {!live && (turn.answer || turn.usage) && !turn.error && (
          <div className="ai-acts">
            {turn.answer && (
              <>
                <button
                  type="button"
                  className="icon-button"
                  title={copied ? t('copied') : en ? 'Copy Markdown' : '复制 Markdown'}
                  aria-label={t('aiCopyAnswer')}
                  onClick={() => onCopy(index, turn.answer)}
                >
                  <Icon name={copied ? 'check' : 'copy'} size={15} />
                </button>
                <button
                  type="button"
                  className="ai-act-pill"
                  title={en ? 'Copy as plain text' : '复制纯文本'}
                  onClick={() => {
                    void copyText(stripMarkdownToPlainText(turn.answer)).then((ok) => {
                      if (ok) flashMode('plain')
                    })
                  }}
                >
                  {copiedMode === 'plain' ? (en ? 'Copied' : '已复制') : en ? 'Text' : '纯文本'}
                </button>
                <button
                  type="button"
                  className="ai-act-pill"
                  title={en ? 'Copy full turn (Q&A + steps)' : '复制完整回合（问答与步骤）'}
                  onClick={() => {
                    void copyText(formatTurnAsMarkdown(turn, en)).then((ok) => {
                      if (ok) flashMode('full')
                    })
                  }}
                >
                  {copiedMode === 'full' ? (en ? 'Copied' : '已复制') : en ? 'Turn MD' : '完整记录'}
                </button>
              </>
            )}
            {last && !busy && (
              <button
                type="button"
                className="icon-button"
                title={t('aiRegenerate')}
                aria-label={t('aiRegenerate')}
                onClick={() => onRetry(index, turn.question)}
              >
                <Icon name="refresh" size={15} />
              </button>
            )}
            <UsageTelemetry usage={turn.usage} meta={turn.meta} ms={turn.ms} ttftMs={ttftMs} />
          </div>
        )}
      </div>
    </section>
  )
})

export function Assistant({
  close,
  mode = 'panel',
  onSwitchToPanel,
  onSwitchToDock,
  onSwitchPlacement,
  dockWidth = 420,
  onResizeDock,
}: {
  close: () => void
  mode?: 'panel' | 'dock' | 'page'
  onSwitchToPanel?: () => void
  onSwitchToDock?: () => void
  onSwitchPlacement?: (next: 'dock' | 'panel') => void
  dockWidth?: number
  onResizeDock?: (nextWidth: number) => void
}) {
  const isPage = mode === 'page'
  const isDock = mode === 'dock'
  const {
    api,
    data,
    monitors = [],
    boardList = [],
    lan,
    remoteBoards = [],
    cloudDevices = [],
    guest,
  } = useApp()
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const isMobile = useIsMobile()
  const android = isAndroidApp()
  const frame = useFrame()

  const store = useAssistantStore()
  const {
    turns,
    chatId: chat,
    threadId,
    deviceId,
    deviceName,
    busy,
    queue,
    chats,
    modelChoice,
    effortChoice,
    sandboxChoice,
    pageActivity,
  } = store

  const [liveHash, setLiveHash] = useState(() => (typeof window !== 'undefined' ? window.location.hash || '#/' : '#/'))
  useEffect(() => {
    const sync = () => setLiveHash(window.location.hash || '#/')
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])

  const pageCtx = useMemo(
    () =>
      resolveActivePageContext({
        hash: liveHash,
        boardList,
        monitors,
        alerts: data?.alerts || [],
        remoteBoards,
        cloudDevices,
        lang,
      }),
    [liveHash, boardList, monitors, data?.alerts, remoteBoards, cloudDevices, lang],
  )

  const [wsSideOpen, setWsSideOpen] = useState(false)
  const [dockDragging, setDockDragging] = useState(false)
  const [round, setRound] = useState(0)
  const [mobileStartersOpen, setMobileStartersOpen] = useState(false)
  const [history, setHistory] = useState(false)
  const [input, setInput] = useState('')
  const [scrolled, setScrolled] = useState(false)
  const [showJumpBottom, setShowJumpBottom] = useState(false)
  const [copied, setCopied] = useState(-1)
  const [threadSearchOpen, setThreadSearchOpen] = useState(false)
  const [threadQuery, setThreadQuery] = useState('')
  const [exportedChat, setExportedChat] = useState(false)
  const [openMenu, setOpenMenu] = useState<'' | 'device' | 'model' | 'effort' | 'sandbox' | 'mobile_opts'>('')
  const [modelQuery, setModelQuery] = useState('')
  const [slashIdx, setSlashIdx] = useState(0)

  const starters = useMemo(
    () => suggestions({ monitors, boardList, lan, remoteBoards, page: pageCtx.path, lang, guest }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [round, monitors.length > 0, pageCtx.path, lang, guest],
  )
  const status = useResource(
    (signal) => api.request<AssistantStatus>('/assistant', { signal }),
    [api, guest, cloudDevices.length],
  )

  const list = useRef<HTMLDivElement>(null)
  const flow = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const field = useRef<HTMLTextAreaElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const headerDeviceRef = useRef<HTMLDivElement>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const dockDragCleanupRef = useRef<(() => void) | null>(null)
  const ime = useIMEComposition()
  const latestTurnsRef = useRef(turns)
  latestTurnsRef.current = turns

  useEffect(
    () => () => {
      clearTimeout(copyTimerRef.current)
      dockDragCleanupRef.current?.()
    },
    [],
  )

  // Reattach after F5 reload (store.activeRunId) or join an active run from another tab when empty.
  useEffect(() => {
    if (guest) return
    if (store.activeRunId) {
      void reattachAssistantRun(api, store.activeRunId)
    } else if (!store.busy && turns.length === 0 && status.value?.activeRunId) {
      void reattachAssistantRun(api, status.value.activeRunId, { activeOnly: true })
    }
  }, [api, guest, store.activeRunId, store.busy, turns.length, status.value?.activeRunId])

  // Keep Device Picker targets fresh when opened (and every 30s while open).
  useEffect(() => {
    if (openMenu !== 'device' || guest) return
    status.reload()
    const timer = window.setInterval(() => {
      if (!document.hidden) status.reload()
    }, 30_000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openMenu, guest])

  // Dismiss composer popovers when clicking outside or pressing Escape.
  useEffect(() => {
    if (!openMenu) {
      setModelQuery('')
      return
    }
    const onDown = (e: Event) => {
      const target = e.target as Node
      const insideControls = !!controlsRef.current?.contains(target)
      const insideHeaderDevice = !!headerDeviceRef.current?.contains(target)
      if (!insideControls && !insideHeaderDevice) {
        setOpenMenu('')
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (isIMEEvent(e)) return
      if (e.key === 'Escape') {
        setOpenMenu('')
        if (!isCoarsePointer()) field.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  // Build available target devices (local first + all cloud peers reported by backend).
  const targets: AssistantTarget[] = useMemo(() => {
    const val = status.value
    if (!val) return []
    if (val.targets && val.targets.length > 0) return val.targets
    return [
      {
        id: '',
        name: en ? 'This computer' : '本机',
        local: true,
        online: true,
        codexReady: !!val.configured,
        codexVersion: val.codex?.version,
        model: val.model,
        models: val.models,
        account: val.codex?.account,
        sandbox: val.codex?.sandbox,
        reasoningEffort: val.codex?.reasoningEffort,
        problem: val.problem,
      },
    ]
  }, [status.value, en])

  const activeTarget = useMemo(() => {
    if (!targets.length) return undefined
    return targets.find((item) => item.id === deviceId) || targets[0]
  }, [targets, deviceId])

  const isRemoteTarget = !!activeTarget && !activeTarget.local && activeTarget.id !== ''
  const remoteReadyTargets = useMemo(
    () => targets.filter((item) => !item.local && item.codexReady),
    [targets],
  )
  const localCodexReady = targets.some((item) => item.local && item.codexReady)
  const selectableTargets = useMemo(
    () => (android && !localCodexReady && remoteReadyTargets.length > 0 ? targets.filter((item) => !item.local) : targets),
    [android, localCodexReady, remoteReadyTargets.length, targets],
  )

  // On Android, local Codex CLI is unavailable; auto-target the active cloud board's PC or first ready PC.
  useEffect(() => {
    if (!android || guest || turns.length > 0 || busy || deviceId !== '' || localCodexReady) return
    const preferred =
      (pageCtx.cloudDeviceId && remoteReadyTargets.find((item) => item.id === pageCtx.cloudDeviceId)) ||
      remoteReadyTargets[0]
    if (preferred) {
      selectAssistantDevice(preferred.id, preferred.name, api)
    }
  }, [android, guest, turns.length, busy, deviceId, localCodexReady, pageCtx.cloudDeviceId, remoteReadyTargets, api])

  const chatGroups = useMemo(
    () => groupChatsByDevice(chats, targets, deviceId, en),
    [chats, targets, deviceId, en],
  )
  const canChat = !guest && !!activeTarget?.codexReady

  const activeModel = modelChoice || activeTarget?.model || status.value?.model || ''
  const activeEffort = effortChoice || activeTarget?.reasoningEffort || status.value?.codex?.reasoningEffort || ''
  const activeSandbox = (sandboxChoice || activeTarget?.sandbox || status.value?.codex?.sandbox || 'workspace-write') as
    | 'read-only'
    | 'workspace-write'
    | 'danger-full-access'

  const catalog: AssistantModelInfo[] = useMemo(() => {
    if (isRemoteTarget) {
      return (activeTarget?.models || []).map((id) => ({ id, displayName: id }))
    }
    if (status.value?.modelCatalog?.length) return status.value.modelCatalog
    return (status.value?.models || []).map((id) => ({ id, displayName: id }))
  }, [isRemoteTarget, activeTarget, status.value])

  const selectedModelInfo = catalog.find((m) => m.id === activeModel)
  const availableEfforts = selectedModelInfo?.efforts?.length
    ? selectedModelInfo.efforts
    : ['low', 'medium', 'high', 'xhigh']

  const slashMatches = useMemo(() => {
    if (!canChat || !input.startsWith('/') || /\s/.test(input)) return []
    const needle = input.toLowerCase()
    return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(needle))
  }, [canChat, input])

  useEffect(() => {
    setSlashIdx(0)
  }, [slashMatches.length])

  useLayoutEffect(() => {
    const element = list.current,
      inner = flow.current
    if (!element || !inner) return
    const follow = () => {
      if (latestTurnsRef.current.length > 0 && stick.current) element.scrollTop = element.scrollHeight
    }
    follow()
    window.addEventListener('lgmon-vv', follow)
    if (typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('lgmon-vv', follow)
    }
    const observer = new ResizeObserver(follow)
    observer.observe(inner)
    observer.observe(element)
    return () => {
      observer.disconnect()
      window.removeEventListener('lgmon-vv', follow)
    }
  }, [mode])

  useEffect(() => {
    if (!list.current) return
    if (turns.length === 0) {
      stick.current = false
      list.current.scrollTop = 0
    } else {
      stick.current = true
      list.current.scrollTop = list.current.scrollHeight
    }
  }, [turns.length, canChat])

  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = Math.min(132, element.scrollHeight) + 'px'
  }, [input])

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (isIMEEvent(event)) return
      if (event.key !== 'Escape' || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return
      if (openMenu) {
        setOpenMenu('')
        return
      }
      if (history) {
        setHistory(false)
        return
      }
      if (!isPage && !isDock && !busy) close()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [isPage, isDock, busy, openMenu, history, close])

  const beginDockResize = useCallback(
    (event: ReactPointerEvent<HTMLSpanElement>) => {
      if (!onResizeDock || event.button !== 0) return
      dockDragCleanupRef.current?.()
      event.preventDefault()
      const startX = event.clientX
      const dockEl = event.currentTarget.parentElement
      const startW = Math.round(dockEl?.getBoundingClientRect().width || dockWidth)
      const sideEl = document.querySelector<HTMLElement>('.lm-side')
      const sideW = sideEl ? Math.round(sideEl.getBoundingClientRect().width) : 258
      setDockDragging(true)
      const prevSelect = document.body.style.userSelect
      const prevCursor = document.body.style.cursor
      document.body.style.userSelect = 'none'
      document.body.style.cursor = 'ew-resize'
      const onMove = (moveEvent: PointerEvent) => {
        const vw = document.documentElement.clientWidth || window.innerWidth
        const maxW = Math.max(340, Math.min(680, Math.floor(vw - sideW - 520)))
        const nextW = Math.max(340, Math.min(maxW, Math.round(startW + (startX - moveEvent.clientX))))
        onResizeDock(nextW)
      }
      const cleanup = () => {
        document.body.style.userSelect = prevSelect
        document.body.style.cursor = prevCursor
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        dockDragCleanupRef.current = null
      }
      const onUp = () => {
        cleanup()
        setDockDragging(false)
      }
      dockDragCleanupRef.current = cleanup
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    },
    [dockWidth, onResizeDock],
  )

  const [draft, setDraft] = useState('')
  useEffect(() => {
    const take = () => {
      try {
        const value = sessionStorage.getItem('lgmon-assistant-draft') || ''
        sessionStorage.removeItem('lgmon-assistant-draft')
        if (value) setDraft(value)
      } catch {
        /* Nothing to take over. */
      }
    }
    take()
    window.addEventListener('lgmon-ask', take)
    return () => window.removeEventListener('lgmon-ask', take)
  }, [])

  const sendOpts = useMemo(
    () => ({
      lang,
      model: activeModel || undefined,
      effort: activeEffort || undefined,
      sandbox: activeSandbox,
      deviceId: activeTarget?.id || '',
      deviceName: activeTarget?.name || deviceName || '',
      pageContext: {
        path: pageCtx.path,
        title: pageCtx.title,
        summary: pageCtx.summary || undefined,
        name: pageCtx.name,
      },
      stoppedText: t('aiStopped'),
      noReplyText: t('aiNoReply'),
      connectFailedText: t('aiConnectFailed'),
    }),
    [lang, activeModel, activeEffort, activeSandbox, activeTarget, deviceName, pageCtx, t],
  )

  const send = useCallback(
    (text: string, earlier?: Turn[]) => {
      let question = text.trim()
      if (!question) return
      const exactSlash = SLASH_COMMANDS.find((c) => c.cmd === question.toLowerCase())
      if (exactSlash) {
        question = en ? exactSlash.promptEn : exactSlash.promptZh
      }
      setInput('')
      setOpenMenu('')
      void sendAssistantMessage(api, question, { ...sendOpts, earlier })
    },
    [api, en, sendOpts],
  )

  const submit = (later: boolean) => {
    const text = input.trim()
    if (!text) return
    if (!busy) return send(text)
    setInput('')
    setOpenMenu('')
    if (later) {
      queueAssistantMessage(text)
    } else {
      interjectAssistantMessage(api, text, sendOpts)
    }
  }

  const triggerPrompt = useCallback(
    (prompt: string) => {
      if (!canChat) return
      if (!busy) send(prompt)
      else queueAssistantMessage(prompt)
    },
    [canChat, busy, send],
  )

  const handleAnswerConfirm = useCallback(
    (askId: string, approve: boolean, scope?: 'once' | 'session') => {
      void answerAssistantConfirm(api, askId, approve, scope)
    },
    [api],
  )

  const handleContinueTurn = useCallback(() => {
    send(en ? 'Continue' : '继续')
  }, [send, en])

  const handleRetryTurn = useCallback(
    (idx: number, question: string) => {
      send(question, latestTurnsRef.current.slice(0, idx))
    },
    [send],
  )

  const copy = useCallback((index: number, text: string) => {
    void copyText(text).then((ok) => {
      if (!ok) return
      setCopied(index)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(-1), 1400)
    })
  }, [])

  const handleEditPrompt = useCallback((prompt: string) => {
    setInput(prompt)
    if (!isCoarsePointer()) field.current?.focus({ preventScroll: true })
  }, [])

  const exportConversation = useCallback(() => {
    if (!turns.length) return
    const title = turns[0]?.question?.slice(0, 60) || t('bohemia')
    const md = formatConversationAsMarkdown(turns, title, en)
    void copyText(md).then((ok) => {
      if (!ok) return
      setExportedChat(true)
      setTimeout(() => setExportedChat(false), 1600)
    })
  }, [turns, t, en])

  const filteredTurns = useMemo(() => {
    const q = threadQuery.trim().toLowerCase()
    if (!q) return turns.map((turn, index) => ({ turn, index }))
    return turns
      .map((turn, index) => ({ turn, index }))
      .filter(({ turn }) => {
        if (turn.question.toLowerCase().includes(q)) return true
        if (turn.answer.toLowerCase().includes(q)) return true
        return turn.items.some((item) => {
          if (item.kind === 'tool') return `${item.name} ${item.label} ${item.detail || ''}`.toLowerCase().includes(q)
          if (item.kind === 'command') return `${item.command} ${item.output || ''}`.toLowerCase().includes(q)
          if (item.kind === 'reasoning' || item.kind === 'commentary') return item.text.toLowerCase().includes(q)
          return false
        })
      })
  }, [turns, threadQuery])

  const remoteStarters = useMemo(() => {
    if (!isRemoteTarget || !activeTarget) return null
    const host = activeTarget.name
    return en
      ? [
          { kind: 'Health', tone: 'sky', text: `Check all services on ${host} and highlight any outages or high latency.` },
          { kind: 'Procs', tone: 'mint', text: `Inspect the top 10 CPU/memory processes and listening ports on ${host}.` },
          { kind: 'Alerts', tone: 'rose', text: `List firing alerts on ${host}, diagnose root causes, and suggest fixes.` },
          { kind: 'Devices', tone: 'yellow', text: `Inspect CPU, memory, and disk usage on ${host} for bottlenecks.` },
        ]
      : [
          { kind: '现状', tone: 'sky', text: `检查「${host}」上所有服务的实时状态，重点列出异常和慢响应项。` },
          { kind: '进程', tone: 'mint', text: `查看「${host}」当前 CPU 和内存占用最高的前 10 个进程及监听端口。` },
          { kind: '排查', tone: 'rose', text: `排查「${host}」当前触发中的告警和异常服务，分析根因并给出修复方案。` },
          { kind: '资源', tone: 'yellow', text: `检查「${host}」的 CPU、内存、Swap 和磁盘使用率，看看有没有瓶颈。` },
        ]
  }, [isRemoteTarget, activeTarget, en])
  const displayedStarters = remoteStarters || starters

  useEffect(() => {
    if (!draft || status.loading) return
    setDraft('')
    if (canChat) send(draft)
    else setInput(draft)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, canChat, status.loading])

  // Track which auto-widget kinds appear again in later turns so older turns auto-collapse duplicates.
  const supersededByTurn = useMemo(() => {
    const seenLater = new Set<string>()
    const result: Set<string>[] = new Array(turns.length)
    for (let i = turns.length - 1; i >= 0; i--) {
      result[i] = new Set(seenLater)
      for (const item of turns[i].items) {
        if (item.kind === 'widget' && item.widget.kind !== 'receipt') {
          seenLater.add(item.widget.kind)
        }
      }
    }
    return result
  }, [turns])

  const codexVerTag = activeTarget?.codexVersion ? `v${activeTarget.codexVersion.replace(/^v/i, '')}` : ''
  const subtitle = status.value
    ? canChat
      ? isRemoteTarget
        ? `${en ? 'Remote' : '远端'} · ${activeTarget?.name}`
        : isPage
          ? `Codex${codexVerTag ? ' ' + codexVerTag : ''} · ${activeModel || (en ? 'default' : '默认模型')}`
          : `Codex${codexVerTag ? ' ' + codexVerTag : ' CLI'}`
      : guest
        ? t('bohemiaReadOnly')
        : isRemoteTarget
          ? `${activeTarget?.name} · ${activeTarget?.problem || (en ? 'Unavailable' : '不可用')}`
          : en
            ? 'Local Codex CLI · Not connected'
            : '本机 Codex CLI · 待接入'
    : t('loading')

  const handleSelectDevice = (target: AssistantTarget) => {
    selectAssistantDevice(target.id, target.name, api)
    setOpenMenu('')
  }

  const startNewChat = () => {
    startNewAssistantChat(api)
    setHistory(false)
    setWsSideOpen(false)
    if (!isCoarsePointer()) field.current?.focus({ preventScroll: true })
  }

  const pickSavedChat = (saved: SavedChat<Turn>) => {
    pickSavedAssistantChat(saved, api)
    setHistory(false)
    setWsSideOpen(false)
  }

  const dropSavedChat = (id: string) => {
    dropSavedAssistantChat(id, api)
  }

  const currentSandboxInfo = SANDBOX_OPTIONS.find((o) => o.id === activeSandbox) || SANDBOX_OPTIONS[1]
  const showDeviceSwitcher = !guest && selectableTargets.length > 0

  const renderDevicePickerMenu = (placement: 'head' | 'foot') => (
    <div
      className={`ai-pop-menu ai-pop-device${placement === 'head' ? ' is-from-head' : ''}`}
      role="dialog"
      aria-label={en ? 'Choose target device' : '选择执行设备'}
    >
      <div className="ai-pop-head">
        <b>{en ? 'Target Device' : '运行设备'}</b>
        <small>{selectableTargets.length}</small>
      </div>
      <div className="ai-pop-list">
        {selectableTargets.map((target) => {
          const selected = activeTarget?.id === target.id
          const stateText = target.codexReady
            ? `${en ? 'Codex ready' : 'Codex 就绪'}${target.model ? ` · ${target.model}` : ''}`
            : target.online
              ? target.problem || (en ? 'Codex not connected' : '未接入 Codex')
              : en
                ? 'Offline'
                : '离线'
          return (
            <button
              key={target.id || 'local'}
              type="button"
              className="ai-pop-opt"
              aria-pressed={selected}
              disabled={!target.local && !target.codexReady}
              onClick={() => {
                triggerAndroidHaptic('tap')
                handleSelectDevice(target)
              }}
            >
              <span
                className={`ai-pop-dot is-${target.codexReady ? 'up' : target.online ? 'unknown' : 'down'}`}
                aria-hidden="true"
              />
              <span className="ai-pop-copy">
                <span className="ai-pop-line">
                  <b>{target.name}</b>
                  {target.local && <em className="ai-pop-tag">{en ? 'This device' : '本机'}</em>}
                  {target.os && <small className="ai-pop-os">{target.os}</small>}
                </span>
                <span className="ai-pop-sub">{stateText}</span>
              </span>
              {selected && (
                <span className="ai-pop-check-pill" aria-hidden="true">
                  <Glyph name="check" size={11} />
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )

  const mobileTargetPill =
    showDeviceSwitcher ? (
      <div className="ai-head-device-anchor" ref={headerDeviceRef}>
        <button
          type="button"
          className={`ai-head-device-btn${isRemoteTarget ? ' is-remote' : ''}`}
          aria-expanded={openMenu === 'device'}
          aria-haspopup="dialog"
          title={en ? 'Choose target device' : '切换执行设备'}
          onClick={() => {
            triggerAndroidHaptic('tap')
            setHistory(false)
            setOpenMenu((m) => (m === 'device' ? '' : 'device'))
          }}
        >
          <i
            className={`ai-ctrl-dot is-${activeTarget?.codexReady ? 'up' : 'off'}`}
            aria-hidden="true"
          />
          <span>
            {activeTarget?.local
              ? en
                ? 'Local'
                : '本机'
              : activeTarget?.name || (en ? 'Select device' : '选择设备')}
          </span>
          <Glyph name="chevron" size={10} className="ai-dock-chev" />
        </button>
        {openMenu === 'device' && renderDevicePickerMenu('head')}
      </div>
    ) : null

  const streamContent = (
    <>
      {threadSearchOpen && turns.length > 0 && (
        <div className="ai-thread-search" role="search" aria-label={en ? 'Search conversation' : '搜索当前对话'}>
          <Glyph name="search" size={12} />
          <input
            type="search"
            value={threadQuery}
            onChange={(e) => setThreadQuery(e.target.value)}
            placeholder={en ? 'Search turns, commands, tools…' : '搜索问答、命令输出或工具…'}
            autoFocus={!isCoarsePointer()}
          />
          {threadQuery.trim() && (
            <span className="ai-thread-search-cnt">
              {filteredTurns.length}/{turns.length}
            </span>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={en ? 'Close search' : '关闭搜索'}
            onClick={() => {
              setThreadQuery('')
              setThreadSearchOpen(false)
            }}
          >
            <Icon name="close" size={13} />
          </button>
        </div>
      )}
      <div
        className="ai-scroll"
        ref={list}
        onScroll={(event) => {
          const element = event.currentTarget
          const gap = element.scrollHeight - element.scrollTop - element.clientHeight
          stick.current = gap < 48
          setScrolled(element.scrollTop > 4)
          setShowJumpBottom(latestTurnsRef.current.length > 0 && gap > 120)
        }}
      >
        <div className="ai-flow" ref={flow}>
          {status.value && !canChat && !turns.length ? (
            isRemoteTarget ? (
              <div className="ai-hello ai-hello-setup">
                <span className="ai-hello-mark">
                  <BohemiaMark size={46} />
                </span>
                <h2>
                  {en ? `${activeTarget?.name} is not ready for remote Bohemia` : `「${activeTarget?.name}」当前无法执行远端波西米亚`}
                </h2>
                <p>{activeTarget?.problem || (en ? 'Connect Codex CLI on that computer first.' : '请先在该设备上接入本机 Codex CLI 并保持在线。')}</p>
                <div className="ai-remote-banner-list" style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="ai-remote-quick-btn"
                    onClick={() => handleSelectDevice(targets[0])}
                  >
                    <Glyph name="computer" size={13} />
                    <b>{en ? 'Back to this computer' : '切回本机'}</b>
                  </button>
                  {remoteReadyTargets.map((target) => (
                    <button
                      key={target.id}
                      type="button"
                      className="ai-remote-quick-btn"
                      onClick={() => handleSelectDevice(target)}
                    >
                      <Glyph name="computer" size={13} />
                      <b>{target.name}</b>
                      {target.model && <small>{target.model}</small>}
                    </button>
                  ))}
                </div>
              </div>
            ) : android ? (
              <div className="ai-hello ai-hello-setup">
                <span className="ai-hello-mark">
                  <BohemiaMark size={40} />
                </span>
                <h2>{en ? 'Connect a PC to run Bohemia' : '接入电脑端 Codex 后即可使用波西米亚'}</h2>
                <p>
                  {en
                    ? 'Bohemia runs via Codex CLI on your Windows or Linux computers. Sign in to the same Cloud Sync account on your PC and connect Codex there to diagnose and fix services from your phone.'
                    : '手机端波西米亚通过云同步远程驱动你电脑/服务器上的 Codex CLI。请在电脑端登录同一云同步账号并接入 Codex，随后即可在手机上实时排查和修复服务。'}
                </p>
                {remoteReadyTargets.length > 0 ? (
                  <div className="ai-remote-banner-list" style={{ marginTop: 12 }}>
                    {remoteReadyTargets.map((target) => (
                      <button
                        key={target.id}
                        type="button"
                        className="ai-remote-quick-btn"
                        onClick={() => handleSelectDevice(target)}
                      >
                        <Glyph name="computer" size={13} />
                        <b>{target.name}</b>
                        {target.model && <small>{target.model}</small>}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="ai-remote-banner-list" style={{ marginTop: 12 }}>
                    <a className="lm-btn primary small" href="#/settings/account" onClick={close}>
                      <Glyph name="cloud" size={14} />
                      {en ? 'Cloud Sync settings' : '检查云同步账号'}
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <CodexConnectCard
                status={status.value}
                remoteReadyTargets={remoteReadyTargets}
                onSelectTarget={handleSelectDevice}
                close={close}
                onSaved={status.reload}
                onPoll={status.reload}
              />
            )
          ) : !turns.length ? (
            <div className={'ai-hello' + (isMobile ? ' is-mobile-hello' : '')}>
              <span className="ai-hello-mark">
                <BohemiaMark size={isMobile ? 36 : 54} />
              </span>
              <h2>
                {isRemoteTarget
                  ? isMobile
                    ? en
                      ? `Bohemia · ${activeTarget?.name}`
                      : `连向「${activeTarget?.name}」`
                    : en
                      ? `Running Bohemia on ${activeTarget?.name}`
                      : `正在连向「${activeTarget?.name}」的波西米亚`
                  : t('aiHelloTitle')}
              </h2>
              <p>
                {isRemoteTarget
                  ? isMobile
                    ? en
                      ? `Runs on ${activeTarget?.name} via Codex CLI to inspect processes, logs, and fix services.`
                      : `指令将由「${activeTarget?.name}」上的 Codex CLI 执行，可查进程、日志并修复服务。`
                    : en
                      ? `Prompts sent here execute on ${activeTarget?.name} via its local Codex CLI — inspect remote processes, diagnose outages, and repair services right from this screen.`
                      : `在这里发出的指令将由「${activeTarget?.name}」上的 Codex CLI 执行：可实时排查那台机器的进程、端口和日志，经你确认后直接修复远端服务。`
                  : en
                    ? 'Powered by your local Codex CLI: inspect real processes & listening ports, run shell diagnostics, render interactive lgmon cards, and add or manage monitors directly.'
                    : '由本机 Codex CLI 直接驱动：可实时查看本机进程与监听端口、执行诊断命令、在对话里渲染交互式监控卡片，并直接为你添加或管理服务。'}
              </p>
              {isMobile && (
                <button
                  type="button"
                  className={'ai-mob-rec-toggle' + (mobileStartersOpen ? ' is-open' : '')}
                  aria-expanded={mobileStartersOpen}
                  onClick={() => setMobileStartersOpen((value) => !value)}
                >
                  <Glyph name="sparkle" size={13} />
                  <span>{en ? 'Recommended prompts' : '推荐提问'}</span>
                  <Glyph name="chevron" size={11} className="ai-mob-rec-chev" />
                </button>
              )}
              {(!isMobile || mobileStartersOpen) && (
                <>
                  <div
                    className={'ai-starters' + (isMobile ? ' is-mobile-compact' : '')}
                    aria-label={t('aiStartersAria')}
                  >
                    {displayedStarters.map((item) => (
                      <button
                        key={item.text}
                        className={'st-' + item.tone}
                        disabled={!canChat}
                        onClick={() => {
                          setMobileStartersOpen(false)
                          send(item.text)
                        }}
                      >
                        {isMobile ? (
                          <>
                            <span className="ai-st-k">{item.kind}</span>
                            <span className="ai-st-t">{item.text}</span>
                          </>
                        ) : (
                          <>
                            <span className="ai-st-top">
                              <span className="ai-st-k">{item.kind}</span>
                              <span className="ai-st-go" aria-hidden="true">
                                <Icon name="arrow" size={12} />
                              </span>
                            </span>
                            <span className="ai-st-t">{item.text}</span>
                          </>
                        )}
                      </button>
                    ))}
                  </div>
                  {!isRemoteTarget && (
                    <button className="ai-reroll" onClick={() => setRound((value) => value + 1)}>
                      <Icon name="refresh" size={13} />
                      {t('aiReroll')}
                    </button>
                  )}
                </>
              )}
              {!isMobile && (
                <p className="ai-note">
                  {en
                    ? 'Tip: type / for quick commands — conversations keep running in the background while you browse.'
                    : '小技巧：输入 / 唤起快捷命令；切页看看板时波西米亚会在后台持续运行。'}
                </p>
              )}
            </div>
          ) : filteredTurns.length === 0 ? (
            <div className="ai-thread-empty">
              <Glyph name="search" size={16} />
              <span>{en ? 'No matching turns in this conversation' : '当前对话中没有匹配的记录'}</span>
              <button type="button" onClick={() => setThreadQuery('')}>
                {en ? 'Clear search' : '清除筛选'}
              </button>
            </div>
          ) : (
            filteredTurns.map(({ turn, index }) => {
              const last = index === turns.length - 1
              const live = busy && last
              const before = turns[index - 1]
              const pause = !before || turn.at - before.at > 30 * 60 * 1000
              return (
                <TurnSection
                  key={`turn-${turn.at || 0}-${index}`}
                  turn={turn}
                  index={index}
                  last={last}
                  live={live}
                  pause={pause}
                  busy={busy}
                  copied={copied === index}
                  liveHash={liveHash}
                  supersededKinds={supersededByTurn[index]}
                  onActionPrompt={triggerPrompt}
                  onEditPrompt={handleEditPrompt}
                  onNavigate={isPage || isDock ? undefined : close}
                  onAnswerConfirm={handleAnswerConfirm}
                  onContinue={handleContinueTurn}
                  onRetry={handleRetryTurn}
                  onCopy={copy}
                />
              )
            })
          )}
        </div>
      </div>

      <div className="ai-bottom">
        {showJumpBottom && (
          <button
            type="button"
            className={`ai-jump-bottom${busy ? ' is-live' : ''}`}
            onClick={() => {
              stick.current = true
              setShowJumpBottom(false)
              list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' })
            }}
          >
            <Glyph name="chevron" size={11} className="ai-jump-chev" />
            <span>{busy ? (en ? 'Follow live output' : '回到底部看实时输出') : en ? 'Jump to latest' : '回到最新'}</span>
          </button>
        )}
        {queue.length > 0 && (
          <ul className="ai-queue" aria-label={t('aiQueueAria')}>
            {queue.map((item, index) => (
              <li key={index}>
                <em className="ai-queue-tag">{en ? 'Queued' : '排队'}</em>
                <span>{item}</span>
                <button
                  type="button"
                  className="ai-queue-now"
                  title={en ? 'Steer the active run immediately' : '立即发送并实时引导当前对话'}
                  onClick={() => interjectQueuedAssistantMessage(api, index, sendOpts)}
                >
                  {en ? 'Steer' : '立即引导'}
                </button>
                <button
                  type="button"
                  aria-label={t('aiRemoveQueue')}
                  onClick={() => removeQueuedAssistantMessage(index)}
                >
                  <Icon name="close" size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="ai-compose-wrap" ref={controlsRef}>
          {slashMatches.length > 0 && (
            <div className="ai-slash-pop" role="region" aria-label={en ? 'Slash commands' : '快捷命令'}>
              <div className="ai-slash-head">
                <b>{en ? 'Quick Commands' : '快捷命令'}</b>
                <small>{en ? '↑↓ Navigate · Enter Run · Tab Fill' : '↑↓ 选择 · Enter 发送 · Tab 填入'}</small>
              </div>
              <ul className="ai-slash-menu" role="listbox" aria-label={en ? 'Slash commands' : '快捷命令'}>
                {slashMatches.map((item, idx) => (
                  <li key={item.cmd} role="option" aria-selected={idx === slashIdx}>
                    <button
                      type="button"
                      className={idx === slashIdx ? 'is-active' : undefined}
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setSlashIdx(idx)}
                      onClick={() => {
                        const expanded = en ? item.promptEn : item.promptZh
                        send(expanded)
                      }}
                    >
                      <span className={`ai-slash-ic is-${item.tone}`} aria-hidden="true">
                        <Glyph name={item.glyph} size={13} />
                      </span>
                      <code>{item.cmd}</code>
                      <span>{en ? item.labelEn : item.labelZh}</span>
                      <kbd className="ai-slash-ret" aria-hidden="true">↵</kbd>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form
            className="ai-compose-shell"
            onSubmit={(event) => {
              event.preventDefault()
              submit(false)
            }}
          >
            <div className="ai-compose-body">
              <textarea
                ref={field}
                rows={1}
                value={input}
                maxLength={16000}
                enterKeyHint="send"
                disabled={!canChat}
                placeholder={
                  canChat
                    ? busy
                      ? isAndroidApp() || isCoarsePointer()
                        ? en
                          ? 'Type to steer live or queue a follow-up…'
                          : '输入内容可实时引导当前对话或排队追问…'
                        : t('aiPlaceholderBusy')
                      : turns.length
                        ? t('aiPlaceholderFollow')
                        : isRemoteTarget
                          ? en
                            ? `Query or fix services on ${activeTarget?.name}, or type /…`
                            : `向「${activeTarget?.name}」下达排查或修复指令，或输入 / …`
                          : en
                            ? 'Inspect local processes, debug services, or type /…'
                            : '查进程/端口、排查服务，或输入 / 快捷命令…'
                    : guest
                      ? en
                        ? 'Owner-only Codex mode'
                        : '仅本机负责人可用'
                      : en
                        ? 'Connect Codex CLI above or switch to a ready device'
                        : '先在上方接入 Codex CLI，或左下角切换至已就绪设备'
                }
                aria-label={t('aiInputAria')}
                onChange={(event) => setInput(event.target.value)}
                onCompositionStart={ime.onCompositionStart}
                onCompositionEnd={ime.onCompositionEnd}
                onKeyDown={(event) => {
                  if (ime.isComposing(event)) return
                  if (slashMatches.length > 0) {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault()
                      setSlashIdx((i) => (i + 1) % slashMatches.length)
                      return
                    }
                    if (event.key === 'ArrowUp') {
                      event.preventDefault()
                      setSlashIdx((i) => (i - 1 + slashMatches.length) % slashMatches.length)
                      return
                    }
                    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
                      event.preventDefault()
                      const chosen = slashMatches[slashIdx] || slashMatches[0]
                      if (chosen) {
                        const expanded = en ? chosen.promptEn : chosen.promptZh
                        if (event.key === 'Tab') {
                          setInput(expanded)
                        } else {
                          send(expanded)
                        }
                      }
                      return
                    }
                  }
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    submit(event.ctrlKey || event.metaKey)
                  }
                }}
              />
            </div>

            <div className={'ai-compose-foot' + (isMobile ? ' is-mobile-foot' : '')}>
              {(canChat || showDeviceSwitcher) && (
                <div className="ai-dock-tools">
                  {isMobile ? (
                    <>
                      {canChat && (
                        <button
                          type="button"
                          className="ai-dock-btn ai-dock-slash"
                          title={en ? 'Quick commands (/)' : '快捷命令（/）'}
                          aria-label={en ? 'Quick commands' : '快捷命令'}
                          onClick={() => {
                            triggerAndroidHaptic('tap')
                            setOpenMenu('')
                            setInput('/')
                            field.current?.focus({ preventScroll: true })
                          }}
                        >
                          <span className="ai-dock-slash-k">/</span>
                        </button>
                      )}

                      {canChat && (
                        <div className="ai-dock-anchor ai-mob-model-anchor">
                          <button
                            type="button"
                            className="ai-dock-btn ai-dock-model"
                            aria-expanded={openMenu === 'model'}
                            aria-haspopup="dialog"
                            title={en ? 'Choose Codex model' : '选择 Codex 模型'}
                            onClick={() => {
                              triggerAndroidHaptic('tap')
                              setOpenMenu((m) => (m === 'model' ? '' : 'model'))
                            }}
                          >
                            <ModelSparkIcon size={13} />
                            <span className="ai-dock-model-name">
                              {activeModel || (en ? 'Default' : '默认模型')}
                            </span>
                          </button>
                          {openMenu === 'model' && (
                            <div className="ai-pop-menu ai-pop-model" role="dialog" aria-label={en ? 'Codex Model' : '选择 Codex 模型'}>
                              <div className="ai-pop-head">
                                <span className="ai-pop-head-l">
                                  <ModelSparkIcon size={12} />
                                  <b>{en ? 'Codex Model' : 'Codex 模型'}</b>
                                </span>
                                <small>{catalog.length || 1}</small>
                              </div>
                              {catalog.length >= 5 && (
                                <div className="ai-pop-search">
                                  <Glyph name="search" size={12} className="ai-pop-search-ic" />
                                  <input
                                    type="search"
                                    value={modelQuery}
                                    onChange={(e) => setModelQuery(e.target.value)}
                                    placeholder={en ? 'Filter models…' : '搜索模型…'}
                                    aria-label={en ? 'Filter models' : '搜索模型'}
                                  />
                                </div>
                              )}
                              <div className="ai-pop-list">
                                {!modelQuery.trim() && (
                                  <button
                                    type="button"
                                    className="ai-pop-opt"
                                    aria-pressed={modelChoice === ''}
                                    onClick={() => {
                                      setAssistantModelChoice('')
                                      setOpenMenu('')
                                    }}
                                  >
                                    <span className="ai-pop-ic is-model is-auto" aria-hidden="true">
                                      <ModelSparkIcon size={13} />
                                    </span>
                                    <span className="ai-pop-copy">
                                      <span className="ai-pop-line">
                                        <b>{en ? 'Default' : '跟随默认'}</b>
                                        <em className="ai-pop-tag">{en ? 'Auto' : '推荐'}</em>
                                      </span>
                                      <span className="ai-pop-sub is-mono">
                                        {activeTarget?.model || status.value?.model || 'Codex default'}
                                      </span>
                                    </span>
                                    {modelChoice === '' && (
                                      <span className="ai-pop-check-pill" aria-hidden="true">
                                        <Glyph name="check" size={11} />
                                      </span>
                                    )}
                                  </button>
                                )}
                                {catalog
                                  .filter((m) => {
                                    const q = modelQuery.trim().toLowerCase()
                                    if (!q) return true
                                    return (
                                      m.id.toLowerCase().includes(q) ||
                                      (m.displayName || '').toLowerCase().includes(q)
                                    )
                                  })
                                  .map((m) => {
                                    const selected = activeModel === m.id && modelChoice !== ''
                                    return (
                                      <button
                                        key={m.id}
                                        type="button"
                                        className="ai-pop-opt"
                                        aria-pressed={selected}
                                        onClick={() => {
                                          setAssistantModelChoice(m.id)
                                          setOpenMenu('')
                                        }}
                                      >
                                        <span className="ai-pop-ic is-model" aria-hidden="true">
                                          <ModelSparkIcon size={13} />
                                        </span>
                                        <span className="ai-pop-copy">
                                          <span className="ai-pop-line">
                                            <b>{m.displayName || m.id}</b>
                                          </span>
                                          <span className="ai-pop-sub is-mono">{m.id}</span>
                                        </span>
                                        {selected && (
                                          <span className="ai-pop-check-pill" aria-hidden="true">
                                            <Glyph name="check" size={11} />
                                          </span>
                                        )}
                                      </button>
                                    )
                                  })}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {canChat && (
                        <div className="ai-dock-anchor">
                          <button
                            type="button"
                            className={`ai-dock-btn ai-dock-mob-opts${effortChoice || activeSandbox === 'danger-full-access' ? ' is-tuned' : ''}`}
                            aria-expanded={openMenu === 'mobile_opts'}
                            aria-haspopup="dialog"
                            title={en ? 'Thinking & permission options' : '思考强度与执行权限'}
                            onClick={() => {
                              triggerAndroidHaptic('tap')
                              setOpenMenu((m) => (m === 'mobile_opts' ? '' : 'mobile_opts'))
                            }}
                          >
                            <EffortMeter effort={activeEffort} size={12} />
                            <span>
                              {en ? effortMeta(activeEffort).shortEn : effortMeta(activeEffort).shortZh}
                              {' · '}
                              {en ? currentSandboxInfo.shortEn : currentSandboxInfo.shortZh}
                            </span>
                          </button>
                          {openMenu === 'mobile_opts' && (
                            <div
                              className="ai-pop-menu ai-pop-mobile-opts"
                              role="dialog"
                              aria-label={en ? 'Chat options' : '对话选项'}
                            >
                              <div className="ai-pop-head">
                                <b>{en ? 'Session Options' : '对话参数'}</b>
                                <button
                                  type="button"
                                  className="ai-pop-done-btn"
                                  onClick={() => setOpenMenu('')}
                                >
                                  {en ? 'Done' : '完成'}
                                </button>
                              </div>
                              <div className="ai-mob-sheet-body">
                                <div className="ai-mob-sheet-sec">
                                  <span className="ai-mob-sheet-lbl">
                                    {en ? 'Reasoning Effort' : '思考强度'}
                                  </span>
                                  <div className="ai-mob-chip-grid" role="group" aria-label={en ? 'Reasoning Effort' : '思考强度'}>
                                    {['', ...availableEfforts].map((eff) => {
                                      const meta = effortMeta(eff)
                                      const selected = effortChoice === eff
                                      return (
                                        <button
                                          key={eff || 'auto'}
                                          type="button"
                                          className="ai-mob-chip"
                                          aria-pressed={selected}
                                          onClick={() => {
                                            triggerAndroidHaptic('tap')
                                            setAssistantEffortChoice(eff)
                                          }}
                                        >
                                          <EffortMeter effort={eff} size={12} />
                                          <span>{en ? meta.shortEn : meta.shortZh}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                </div>

                                <div className="ai-mob-sheet-sec">
                                  <span className="ai-mob-sheet-lbl">
                                    {en ? 'Execution Permission' : '执行权限'}
                                  </span>
                                  <div className="ai-mob-chip-grid" role="group" aria-label={en ? 'Execution Permission' : '执行权限'}>
                                    {SANDBOX_OPTIONS.map((opt) => {
                                      const selected = activeSandbox === opt.id
                                      return (
                                        <button
                                          key={opt.id}
                                          type="button"
                                          className={`ai-mob-chip is-${opt.tone}`}
                                          aria-pressed={selected}
                                          onClick={() => {
                                            triggerAndroidHaptic('tap')
                                            setAssistantSandboxChoice(opt.id)
                                          }}
                                        >
                                          <SandboxGlyph mode={opt.id} size={12} />
                                          <span>{en ? opt.shortEn : opt.shortZh}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                  <small className="ai-mob-sheet-hint">
                                    {en ? currentSandboxInfo.hintEn : currentSandboxInfo.hintZh}
                                  </small>
                                </div>

                                {selectableTargets.length > 1 && (
                                  <div className="ai-mob-sheet-sec">
                                    <span className="ai-mob-sheet-lbl">
                                      {en ? 'Target Device' : '执行设备'}
                                    </span>
                                    <div className="ai-mob-chip-grid">
                                      {selectableTargets.map((target) => {
                                        const selected = activeTarget?.id === target.id
                                        return (
                                          <button
                                            key={target.id || 'local'}
                                            type="button"
                                            className="ai-mob-chip"
                                            aria-pressed={selected}
                                            disabled={!target.local && !target.codexReady}
                                            onClick={() => {
                                              triggerAndroidHaptic('tap')
                                              handleSelectDevice(target)
                                            }}
                                          >
                                            <i
                                              className={`ai-ctrl-dot is-${target.codexReady ? 'up' : 'off'}`}
                                              aria-hidden="true"
                                            />
                                            <span>{target.name}</span>
                                          </button>
                                        )
                                      })}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      {showDeviceSwitcher && (
                        <div className="ai-dock-anchor">
                          <button
                            type="button"
                            className={`ai-dock-btn ai-dock-device${isRemoteTarget ? ' is-remote' : ''}`}
                            aria-expanded={openMenu === 'device'}
                            aria-haspopup="dialog"
                            title={en ? 'Choose target device' : '选择执行设备'}
                            onClick={() => setOpenMenu((m) => (m === 'device' ? '' : 'device'))}
                          >
                            <i
                              className={`ai-ctrl-dot is-${activeTarget?.codexReady ? 'up' : 'off'}`}
                              aria-hidden="true"
                            />
                            <Glyph name="computer" size={12} />
                            <span>{activeTarget?.local ? (en ? 'This PC' : '本机') : activeTarget?.name || (en ? 'This PC' : '本机')}</span>
                            <Glyph name="chevron" size={10} className="ai-dock-chev" />
                          </button>
                          {openMenu === 'device' && renderDevicePickerMenu('foot')}
                        </div>
                      )}

                      {showDeviceSwitcher && canChat && <span className="ai-dock-sep" aria-hidden="true" />}

                      {canChat && (
                        <>
                          <div className="ai-dock-anchor">
                            <button
                              type="button"
                              className="ai-dock-btn ai-dock-model"
                              aria-expanded={openMenu === 'model'}
                              aria-haspopup="dialog"
                              title={en ? 'Choose Codex model' : '选择 Codex 模型'}
                              onClick={() => setOpenMenu((m) => (m === 'model' ? '' : 'model'))}
                            >
                              <ModelSparkIcon size={13} />
                              <span className="ai-dock-model-name">
                                {activeModel || (en ? 'Codex default' : 'Codex 默认')}
                              </span>
                              <Glyph name="chevron" size={10} className="ai-dock-chev" />
                            </button>
                            {openMenu === 'model' && (
                              <div className="ai-pop-menu ai-pop-model" role="dialog" aria-label={en ? 'Codex Model' : '选择 Codex 模型'}>
                                <div className="ai-pop-head">
                                  <span className="ai-pop-head-l">
                                    <ModelSparkIcon size={12} />
                                    <b>{en ? 'Codex Model' : 'Codex 模型'}</b>
                                  </span>
                                  <small>{catalog.length || 1}</small>
                                </div>
                                {catalog.length >= 5 && (
                                  <div className="ai-pop-search">
                                    <Glyph name="search" size={12} className="ai-pop-search-ic" />
                                    <input
                                      type="search"
                                      value={modelQuery}
                                      onChange={(e) => setModelQuery(e.target.value)}
                                      placeholder={en ? 'Filter models…' : '搜索模型…'}
                                      aria-label={en ? 'Filter models' : '搜索模型'}
                                      autoFocus={!isCoarsePointer()}
                                    />
                                  </div>
                                )}
                                <div className="ai-pop-list">
                                  {!modelQuery.trim() && (
                                    <button
                                      type="button"
                                      className="ai-pop-opt"
                                      aria-pressed={modelChoice === ''}
                                      onClick={() => {
                                        setAssistantModelChoice('')
                                        setOpenMenu('')
                                      }}
                                    >
                                      <span className="ai-pop-ic is-model is-auto" aria-hidden="true">
                                        <ModelSparkIcon size={13} />
                                      </span>
                                      <span className="ai-pop-copy">
                                        <span className="ai-pop-line">
                                          <b>{en ? 'Default' : '跟随默认'}</b>
                                          <em className="ai-pop-tag">{en ? 'Auto' : '推荐'}</em>
                                        </span>
                                        <span className="ai-pop-sub is-mono">
                                          {activeTarget?.model || status.value?.model || 'Codex default'}
                                        </span>
                                      </span>
                                      {modelChoice === '' && (
                                        <span className="ai-pop-check-pill" aria-hidden="true">
                                          <Glyph name="check" size={11} />
                                        </span>
                                      )}
                                    </button>
                                  )}
                                  {catalog
                                    .filter((m) => {
                                      const q = modelQuery.trim().toLowerCase()
                                      if (!q) return true
                                      return (
                                        m.id.toLowerCase().includes(q) ||
                                        (m.displayName || '').toLowerCase().includes(q)
                                      )
                                    })
                                    .map((m) => {
                                      const selected = activeModel === m.id && modelChoice !== ''
                                      return (
                                        <button
                                          key={m.id}
                                          type="button"
                                          className="ai-pop-opt"
                                          aria-pressed={selected}
                                          onClick={() => {
                                            setAssistantModelChoice(m.id)
                                            setOpenMenu('')
                                          }}
                                        >
                                          <span className="ai-pop-ic is-model" aria-hidden="true">
                                            <ModelSparkIcon size={13} />
                                          </span>
                                          <span className="ai-pop-copy">
                                            <span className="ai-pop-line">
                                              <b>{m.displayName || m.id}</b>
                                              {m.efforts && m.efforts.length > 0 && (
                                                <em className="ai-pop-tag">{m.efforts.length} {en ? 'tiers' : '档思考'}</em>
                                              )}
                                            </span>
                                            <span className="ai-pop-sub is-mono">{m.id}</span>
                                          </span>
                                          {selected && (
                                            <span className="ai-pop-check-pill" aria-hidden="true">
                                              <Glyph name="check" size={11} />
                                            </span>
                                          )}
                                        </button>
                                      )
                                    })}
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="ai-dock-anchor">
                            <button
                              type="button"
                              className={`ai-dock-btn ai-dock-effort${effortChoice ? ' is-tuned' : ''}`}
                              data-tier={effortMeta(activeEffort).tier}
                              aria-expanded={openMenu === 'effort'}
                              aria-haspopup="dialog"
                              title={en ? 'Reasoning Effort' : '思考强度（Reasoning Effort）'}
                              onClick={() => setOpenMenu((m) => (m === 'effort' ? '' : 'effort'))}
                            >
                              <EffortMeter effort={activeEffort} size={13} />
                              <span>{en ? effortMeta(activeEffort).shortEn : effortMeta(activeEffort).shortZh}</span>
                              <Glyph name="chevron" size={10} className="ai-dock-chev" />
                            </button>
                            {openMenu === 'effort' && (
                              <div className="ai-pop-menu ai-pop-effort" role="dialog" aria-label={en ? 'Reasoning Effort' : '选择思考强度'}>
                                <div className="ai-pop-head">
                                  <span className="ai-pop-head-l">
                                    <EffortMeter effort={activeEffort} size={13} />
                                    <b>{en ? 'Reasoning Effort' : '思考强度'}</b>
                                  </span>
                                  <small>{en ? 'Depth' : '深度'}</small>
                                </div>
                                <div className="ai-pop-list">
                                  {['', ...availableEfforts].map((eff) => {
                                    const meta = effortMeta(eff)
                                    const selected = effortChoice === eff
                                    return (
                                      <button
                                        key={eff || 'auto'}
                                        type="button"
                                        className="ai-pop-opt ai-pop-opt-effort"
                                        data-tier={meta.tier}
                                        aria-pressed={selected}
                                        onClick={() => {
                                          setAssistantEffortChoice(eff)
                                          setOpenMenu('')
                                        }}
                                      >
                                        <span className={`ai-pop-ic is-effort is-tier-${meta.tier}`} aria-hidden="true">
                                          <EffortMeter effort={eff} size={15} />
                                        </span>
                                        <span className="ai-pop-copy">
                                          <span className="ai-pop-line">
                                            <b>{en ? meta.en : meta.zh}</b>
                                            {eff && <code className="ai-pop-code">{eff}</code>}
                                          </span>
                                          <span className="ai-pop-sub">{en ? meta.hintEn : meta.hintZh}</span>
                                          <span className={`ai-pop-gauge is-tier-${meta.tier}`} aria-hidden="true">
                                            <i style={{ width: `${meta.fillPct}%` }} />
                                          </span>
                                        </span>
                                        {selected && (
                                          <span className="ai-pop-check-pill" aria-hidden="true">
                                            <Glyph name="check" size={11} />
                                          </span>
                                        )}
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            )}
                          </div>

                          <span className="ai-dock-sep" aria-hidden="true" />

                          <div className="ai-dock-anchor">
                            <button
                              type="button"
                              className={`ai-dock-btn ai-dock-sandbox is-${currentSandboxInfo.tone}`}
                              aria-expanded={openMenu === 'sandbox'}
                              aria-haspopup="dialog"
                              title={en ? `Execution permission: ${currentSandboxInfo.en}` : `执行权限：${currentSandboxInfo.zh}`}
                              onClick={() => setOpenMenu((m) => (m === 'sandbox' ? '' : 'sandbox'))}
                            >
                              <SandboxGlyph mode={activeSandbox} size={12} />
                              <span>{en ? currentSandboxInfo.shortEn : currentSandboxInfo.shortZh}</span>
                              <Glyph name="chevron" size={10} className="ai-dock-chev" />
                            </button>
                            {openMenu === 'sandbox' && (
                              <div className="ai-pop-menu ai-pop-sandbox" role="dialog" aria-label={en ? 'Sandbox mode' : '权限与沙箱档位'}>
                                <div className="ai-pop-head">
                                  <span className="ai-pop-head-l">
                                    <SandboxGlyph mode={activeSandbox} size={12} />
                                    <b>{en ? 'Execution Permission' : '执行权限'}</b>
                                  </span>
                                  <small>Sandbox</small>
                                </div>
                                <div className="ai-pop-list">
                                  {SANDBOX_OPTIONS.map((opt) => {
                                    const selected = activeSandbox === opt.id
                                    return (
                                      <button
                                        key={opt.id}
                                        type="button"
                                        className="ai-pop-opt"
                                        aria-pressed={selected}
                                        onClick={() => {
                                          setAssistantSandboxChoice(opt.id)
                                          setOpenMenu('')
                                        }}
                                      >
                                        <span className={`ai-pop-ic is-${opt.tone}`} aria-hidden="true">
                                          <SandboxGlyph mode={opt.id} size={14} />
                                        </span>
                                        <span className="ai-pop-copy">
                                          <span className="ai-pop-line">
                                            <b>{en ? opt.en : opt.zh}</b>
                                            {(en ? opt.badgeEn : opt.badgeZh) && (
                                              <em className="ai-pop-tag is-mint">{en ? opt.badgeEn : opt.badgeZh}</em>
                                            )}
                                          </span>
                                          <span className="ai-pop-sub">{en ? opt.hintEn : opt.hintZh}</span>
                                        </span>
                                        {selected && (
                                          <span className="ai-pop-check-pill" aria-hidden="true">
                                            <Glyph name="check" size={11} />
                                          </span>
                                        )}
                                      </button>
                                    )
                                  })}
                                </div>
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            className="ai-dock-btn ai-dock-slash"
                            title={en ? 'Quick commands (/)' : '快捷命令（/）'}
                            aria-label={en ? 'Quick commands' : '快捷命令'}
                            onClick={() => {
                              setOpenMenu('')
                              setInput('/')
                              field.current?.focus({ preventScroll: true })
                            }}
                          >
                            <span className="ai-dock-slash-k">/</span>
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="ai-dock-right">
                {threadId && (
                  <span
                    className="ai-ctrl-thread"
                    title={en ? `Codex thread linked (${threadId})` : `Codex 上下文已续接 (${threadId})`}
                  >
                    <i aria-hidden="true" />
                    <span>{en ? 'Linked' : '已续接'}</span>
                  </span>
                )}
                {busy && !input.trim() ? (
                  <button
                    type="button"
                    className="ai-send stop"
                    aria-label={t('aiStop')}
                    title={t('aiStop')}
                    onClick={() => stopAssistantRun(api)}
                  >
                    <Icon name="stop" size={13} />
                  </button>
                ) : (
                  <>
                    {busy && (
                      <button
                        type="button"
                        className="ai-send stop is-secondary"
                        aria-label={t('aiStop')}
                        title={t('aiStop')}
                        onClick={() => stopAssistantRun(api)}
                      >
                        <Icon name="stop" size={11} />
                      </button>
                    )}
                    <button
                      className={`ai-send${busy ? ' is-steer' : ''}`}
                      aria-label={busy ? (en ? 'Steer conversation' : '实时引导') : t('aiSend')}
                      title={busy ? t('aiSendTitleBusy') : t('aiSendTitleIdle')}
                      disabled={!canChat || !input.trim()}
                      onPointerDown={(event) => {
                        // Prevent tapping Send on mobile from blurring the textarea and shifting layout mid-tap.
                        if (canChat && input.trim()) event.preventDefault()
                      }}
                    >
                      <Icon name="send" size={15} />
                    </button>
                  </>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </>
  )

  if (isPage) {
    const ragHint = status.value?.dashscopeKey
      ? en
        ? 'Semantic vector search'
        : '百炼向量已开'
      : en
        ? 'Keyword search'
        : '内置关键词检索'
    return (
      <section
        className="ai-workspace"
        data-side={wsSideOpen ? 'open' : undefined}
        aria-label={t('bohemia')}
      >
        <div className="ai-ws-scrim" onClick={() => setWsSideOpen(false)} />
        <aside className="ai-ws-side" aria-label={t('aiHistoryTitle')}>
          <div className="ai-ws-side-top">
            <button type="button" className="ai-ws-new" onClick={startNewChat}>
              <Icon name="plus" size={15} />
              <span>{t('aiNewChat')}</span>
            </button>
            <button
              type="button"
              className="icon-button ai-ws-side-close"
              aria-label={t('aiHistoryClose')}
              onClick={() => setWsSideOpen(false)}
            >
              <Icon name="close" size={15} />
            </button>
          </div>
          <div className="ai-ws-side-label">
            <span>{t('aiHistoryTitle')}</span>
            {chats.length > 0 && <small>{chats.length}</small>}
          </div>
          <div className="ai-ws-list">
            {chats.length === 0 ? (
              <p className="ai-ws-empty">{t('aiHistoryEmpty')}</p>
            ) : (
              <div className="ai-ws-groups">
                {chatGroups.map((group) => (
                  <section key={group.key} className="ai-ws-group" aria-label={group.label}>
                    <div className="ai-ws-group-head">
                      <i className={`ai-ws-gdot${group.ready ? ' is-up' : ''}`} aria-hidden="true" />
                      <Glyph name="computer" size={11} />
                      <span className="ai-ws-group-name">{group.label}</span>
                      <small>{group.items.length}</small>
                    </div>
                    <ul>
                      {group.items.map((item) => (
                        <li key={item.id} aria-current={item.id === chat ? 'true' : undefined}>
                          <button
                            type="button"
                            className="ai-history-pick"
                            aria-label={item.title || t('aiHistoryUntitled')}
                            onClick={() => pickSavedChat(item)}
                          >
                            <span className="ai-history-t">{item.title || t('aiHistoryUntitled')}</span>
                            <small>
                              {when(item.at, lang, t)} · {t('aiHistoryQuestions', { count: item.turns.length })}
                            </small>
                          </button>
                          <button
                            type="button"
                            className="icon-button ai-ws-drop"
                            aria-label={en ? 'Delete conversation' : '删除对话'}
                            title={en ? 'Delete conversation' : '删除对话'}
                            onClick={() => dropSavedChat(item.id)}
                          >
                            <Icon name="trash" size={13} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>
          <div className="ai-ws-foot">
            {!guest && (
              <a
                className="ai-ws-status"
                href="#/settings/assistant"
                title={
                  isRemoteTarget
                    ? `${activeTarget?.name} · ${activeModel || 'default'}`
                    : status.value?.codex?.account || undefined
                }
              >
                <i className="ai-ws-dot" data-ready={canChat || undefined} aria-hidden="true" />
                <span>
                  <b>
                    {isRemoteTarget
                      ? `${activeTarget?.name}`
                      : canChat
                        ? activeModel || `Codex ${status.value?.codex?.version || 'CLI'}`
                        : en
                          ? 'Connect local Codex'
                          : '待接入本机 Codex'}
                  </b>
                  <small>
                    {isRemoteTarget
                      ? `${en ? 'Remote Codex' : '远端 Codex'} · ${activeModel || 'default'}`
                      : canChat
                        ? `Codex ${status.value?.codex?.version ? 'v' + status.value.codex.version : 'CLI'} · ${ragHint}`
                        : en
                          ? 'Paste prompt to local Codex'
                          : '粘贴提示词给本机 Codex'}
                  </small>
                </span>
                <Icon name="settings" size={14} />
              </a>
            )}
            {(onSwitchToDock || onSwitchToPanel) && (
              <div className="ai-ws-place-row is-mob-only">
                {onSwitchToDock && (
                  <button
                    type="button"
                    className="ai-ws-float-btn"
                    onClick={() => {
                      flushAssistantSession()
                      onSwitchToDock()
                    }}
                  >
                    <Glyph name="panelRight" size={14} />
                    <span>{en ? 'Dock right' : '右侧分栏'}</span>
                  </button>
                )}
                {onSwitchToPanel && (
                  <button
                    type="button"
                    className="ai-ws-float-btn"
                    onClick={() => {
                      flushAssistantSession()
                      onSwitchToPanel()
                    }}
                  >
                    <Glyph name="floatWin" size={14} />
                    <span>{en ? 'Floating' : '浮窗模式'}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </aside>

        <div className="ai-ws-main ai-box" data-scrolled={scrolled || undefined}>
          <header className={'ai-head ai-ws-head' + (busy ? ' busy' : '') + (isMobile ? ' is-mobile-chat' : '')}>
            <button
              type="button"
              className="icon-button ai-ws-side-toggle"
              aria-label={t('aiHistoryTitle')}
              aria-expanded={wsSideOpen}
              onClick={() => setWsSideOpen((v) => !v)}
            >
              <Icon name="clock" size={16} />
            </button>
            <BohemiaMark size={isMobile ? 22 : 28} think={busy} />
            {isMobile ? (
              <>
                <b className="ai-head-name">{t('bohemia')}</b>
                {mobileTargetPill}
              </>
            ) : (
              <div className="ai-head-t">
                <div className="ai-head-title-row">
                  <b className="ai-head-name">{t('bohemia')}</b>
                  {isRemoteTarget && (
                    <span className="ai-head-remote-pill">
                      <Glyph name="computer" size={11} />
                      <span>{activeTarget?.name}</span>
                    </span>
                  )}
                </div>
                <span className="ai-head-sub">
                  {guest ? t('bohemiaReadOnly') : canChat && !isRemoteTarget ? `${subtitle} · ${ragHint}` : subtitle}
                </span>
              </div>
            )}
            <div className="ai-head-r">
              {!!turns.length && !isMobile && (
                <>
                  <button
                    type="button"
                    className={`icon-button${threadSearchOpen ? ' is-active' : ''}`}
                    title={en ? 'Search conversation' : '搜索当前对话'}
                    aria-label={en ? 'Search conversation' : '搜索当前对话'}
                    aria-pressed={threadSearchOpen}
                    onClick={() => {
                      setThreadSearchOpen((v) => {
                        if (v) setThreadQuery('')
                        return !v
                      })
                    }}
                  >
                    <Glyph name="search" size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    title={exportedChat ? (en ? 'Copied Markdown' : '已复制 Markdown') : en ? 'Export conversation as Markdown' : '导出对话为 Markdown'}
                    aria-label={en ? 'Export conversation' : '导出对话'}
                    onClick={exportConversation}
                  >
                    <Glyph name={exportedChat ? 'check' : 'download'} size={15} />
                  </button>
                </>
              )}
              {!!turns.length && (
                <button
                  type="button"
                  className="icon-button ai-ws-mob-new"
                  title={t('aiNewChat')}
                  aria-label={t('aiNewChat')}
                  onClick={startNewChat}
                >
                  <Icon name="plus" size={16} />
                </button>
              )}
              {!isMobile && onSwitchToDock && (
                <button
                  type="button"
                  className="ai-ws-pill-btn"
                  title={en ? 'Pin Bohemia as a right-side column beside any page' : '固定到页面右侧单独一列，边看页面边对话'}
                  aria-label={en ? 'Right column mode' : '右侧分栏'}
                  onClick={() => {
                    flushAssistantSession()
                    onSwitchToDock()
                  }}
                >
                  <Glyph name="panelRight" size={14} />
                  <span>{en ? 'Right column' : '右侧分栏'}</span>
                </button>
              )}
              {!isMobile && onSwitchToPanel && (
                <button
                  type="button"
                  className="ai-ws-pill-btn"
                  title={en ? 'Return to board with floating popup' : '收起为右下角浮窗'}
                  aria-label={en ? 'Floating mode' : '收为浮窗'}
                  onClick={() => {
                    flushAssistantSession()
                    onSwitchToPanel()
                  }}
                >
                  <Glyph name="floatWin" size={14} />
                  <span>{en ? 'Popup' : '收为浮窗'}</span>
                </button>
              )}
              {!isMobile && !guest && (
                <a
                  className="icon-button"
                  title={t('settings')}
                  aria-label={t('aiSettingsAria')}
                  href="#/settings/assistant"
                >
                  <Icon name="settings" size={16} />
                </a>
              )}
            </div>
            <i className="ai-head-line" aria-hidden="true" />
          </header>
          {streamContent}
        </div>
      </section>
    )
  }

  const matchingCloudTarget =
    pageCtx.cloudDeviceId && pageCtx.cloudDeviceId !== deviceId
      ? targets.find((item) => item.id === pageCtx.cloudDeviceId && item.codexReady)
      : undefined

  const scenarioBadgeText = (() => {
    switch (pageActivity.scenario) {
      case 'takeover':
        return en ? 'AI Control' : 'AI 接管中'
      case 'inspect':
        return en ? 'Inspecting' : '巡检中'
      case 'diagnose':
        return en ? 'Diagnosing' : '排查中'
      case 'navigate':
        return en ? 'Navigating' : '切换中'
      case 'mutate':
        return en ? 'Updating' : '更新中'
      case 'approval':
        return en ? 'Approval' : '待确认'
      case 'completed':
        return en ? 'Updated' : '已完成'
      default:
        return ''
    }
  })()

  const pageContextBar = !isPage && !isMobile && pageCtx.kind !== 'assistant' && (
    <div
      className={`ai-page-ctx${pageCtx.issueCount > 0 ? ' has-issue' : ''}${pageActivity.scenario !== 'none' ? ' is-editing' : ''}`}
      data-phase={pageActivity.phase}
      data-scenario={pageActivity.scenario}
      aria-label={en ? 'Current page context' : '当前页面感知'}
    >
      <span className="ai-page-ctx-ic" aria-hidden="true">
        <Glyph name={pageActivity.takeover ? 'lock' : 'compass'} size={13} />
      </span>
      <span className="ai-page-ctx-tag">{pageCtx.tag}</span>
      <span className="ai-page-ctx-name" title={pageCtx.summary || pageCtx.title}>
        {pageCtx.name}
      </span>
      {pageCtx.detail && (
        <span className={`ai-page-ctx-stat${pageCtx.issueCount > 0 ? ' is-bad' : ''}`}>
          {pageCtx.detail}
        </span>
      )}
      <div className="ai-page-ctx-act">
        {pageActivity.scenario !== 'none' ? (
          <span className={`ai-page-ctx-live is-${pageActivity.scenario}`}>
            <i aria-hidden="true" />
            {scenarioBadgeText}
          </span>
        ) : matchingCloudTarget ? (
          <button
            type="button"
            className="ai-page-ctx-btn is-remote"
            title={
              en
                ? `Run Bohemia directly on ${matchingCloudTarget.name}`
                : `将执行设备切换到「${matchingCloudTarget.name}」`
            }
            onClick={() => handleSelectDevice(matchingCloudTarget)}
          >
            {en ? `Run on ${matchingCloudTarget.name}` : `切到 ${matchingCloudTarget.name}`}
          </button>
        ) : canChat && !busy ? (
          pageCtx.issueCount > 0 && pageCtx.quickPrompt ? (
            <button
              type="button"
              className="ai-page-ctx-btn is-warn"
              onClick={() => send(pageCtx.quickPrompt!.prompt)}
            >
              {pageCtx.quickPrompt.label}
            </button>
          ) : pageCtx.optimizePrompt ? (
            <button
              type="button"
              className="ai-page-ctx-btn"
              onClick={() => send(pageCtx.optimizePrompt!.prompt)}
            >
              {pageCtx.optimizePrompt.label}
            </button>
          ) : pageCtx.quickPrompt ? (
            <button
              type="button"
              className="ai-page-ctx-btn"
              onClick={() => send(pageCtx.quickPrompt!.prompt)}
            >
              {pageCtx.quickPrompt.label}
            </button>
          ) : null
        ) : null}
      </div>
    </div>
  )

  if (isDock) {
    return (
      <aside
        className={'ai-dock' + (dockDragging ? ' is-resizing' : '')}
        aria-label={t('bohemia')}
        data-mode="dock"
      >
        {onResizeDock && (
          <span
            className="ai-dock-rz"
            role="separator"
            aria-orientation="vertical"
            aria-label={en ? 'Resize Bohemia column' : '拖拽调整波西米亚栏宽'}
            title={en ? 'Drag to resize · Double-click to reset' : '拖拽调整栏宽 · 双击恢复默认'}
            onPointerDown={beginDockResize}
            onDoubleClick={() => onResizeDock(420)}
          />
        )}
        <div className="ai-box" data-scrolled={scrolled || undefined}>
          <div className={'ai-head ai-dock-head' + (busy ? ' busy' : '') + (isMobile ? ' is-mobile-chat' : '')}>
            {isMobile ? (
              <>
                <button
                  type="button"
                  className="icon-button ai-mob-back"
                  title={t('aiCloseAria')}
                  aria-label={t('aiCloseAria')}
                  onClick={close}
                >
                  <Glyph name="back" size={17} />
                </button>
                <BohemiaMark size={22} think={busy} />
                <b className="ai-head-name">{t('bohemia')}</b>
                {mobileTargetPill}
                <div className="ai-head-r">
                  <button
                    type="button"
                    className="icon-button"
                    title={t('aiHistoryTitle')}
                    aria-label={t('aiHistoryTitle')}
                    aria-expanded={history}
                    onClick={() => {
                      setOpenMenu('')
                      setHistory((value) => !value)
                    }}
                  >
                    <Icon name="clock" size={16} />
                  </button>
                  {!!turns.length && (
                    <button
                      type="button"
                      className="icon-button"
                      title={t('aiNewChat')}
                      aria-label={t('aiNewChat')}
                      onClick={startNewChat}
                    >
                      <Icon name="plus" size={17} />
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <BohemiaMark size={28} think={busy} />
                <div className="ai-head-t">
                  <div className="ai-head-title-row">
                    <b className="ai-head-name">{t('bohemia')}</b>
                    {isRemoteTarget && (
                      <span className="ai-head-remote-pill">
                        <Glyph name="computer" size={10} />
                        <span>{activeTarget?.name}</span>
                      </span>
                    )}
                  </div>
                  <span className="ai-head-sub">{guest ? t('bohemiaReadOnly') : subtitle}</span>
                </div>
                <div className="ai-head-r">
                  {!!turns.length && (
                    <>
                      <button
                        type="button"
                        className={`icon-button${threadSearchOpen ? ' is-active' : ''}`}
                        title={en ? 'Search conversation' : '搜索当前对话'}
                        aria-label={en ? 'Search conversation' : '搜索当前对话'}
                        aria-pressed={threadSearchOpen}
                        onClick={() => {
                          setThreadSearchOpen((v) => {
                            if (v) setThreadQuery('')
                            return !v
                          })
                        }}
                      >
                        <Glyph name="search" size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        title={exportedChat ? (en ? 'Copied Markdown' : '已复制 Markdown') : en ? 'Export conversation as Markdown' : '导出对话为 Markdown'}
                        aria-label={en ? 'Export conversation' : '导出对话'}
                        onClick={exportConversation}
                      >
                        <Glyph name={exportedChat ? 'check' : 'download'} size={15} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="icon-button"
                    title={t('aiHistoryTitle')}
                    aria-label={t('aiHistoryTitle')}
                    aria-expanded={history}
                    onClick={() => setHistory((value) => !value)}
                  >
                    <Icon name="clock" size={16} />
                  </button>
                  {!!turns.length && (
                    <button
                      type="button"
                      className="icon-button"
                      title={t('aiNewChat')}
                      aria-label={t('aiNewChat')}
                      onClick={startNewChat}
                    >
                      <Icon name="plus" size={17} />
                    </button>
                  )}
                  <span className="ai-head-sep" aria-hidden="true" />
                  {onSwitchPlacement && (
                    <button
                      type="button"
                      className="icon-button"
                      title={en ? 'Switch to floating popup' : '切换为悬浮窗模式'}
                      aria-label={en ? 'Switch to floating popup' : '切换为浮窗'}
                      onClick={() => {
                        flushAssistantSession()
                        onSwitchPlacement('panel')
                      }}
                    >
                      <Glyph name="floatWin" size={16} />
                    </button>
                  )}
                  <a
                    className="icon-button"
                    href="#/assistant"
                    title={en ? 'Open full-page chat workspace' : '切换为独立对话页面'}
                    aria-label={en ? 'Page mode' : '页面模式'}
                    onClick={() => {
                      flushAssistantSession()
                      close()
                    }}
                  >
                    <Glyph name="sidebar" size={16} />
                  </a>
                  {!guest && (
                    <a
                      className="icon-button"
                      title={t('settings')}
                      aria-label={t('aiSettingsAria')}
                      href="#/settings/assistant"
                    >
                      <Icon name="settings" size={17} />
                    </a>
                  )}
                  <button
                    type="button"
                    className="icon-button"
                    title={en ? 'Hide right column (Ctrl+J)' : '收起右侧波西米亚栏 (Ctrl+J)'}
                    aria-label={t('aiCloseAria')}
                    onClick={close}
                  >
                    <Icon name="close" size={17} />
                  </button>
                </div>
              </>
            )}
            <i className="ai-head-line" aria-hidden="true" />
          </div>
          {pageContextBar}
          {history && (
            <History
              chats={chats}
              targets={targets}
              activeDeviceId={deviceId}
              current={chat}
              close={() => setHistory(false)}
              pick={pickSavedChat}
              drop={dropSavedChat}
            />
          )}
          {streamContent}
        </div>
      </aside>
    )
  }

  const placed = frame.frame
  return (
    <aside
      className={'ai-panel' + (placed ? ' placed' : '') + (frame.moving ? ' moving' : '')}
      aria-label={t('bohemia')}
      data-mode="panel"
      style={
        placed
          ? {
              left: placed.x,
              top: placed.y,
              width: placed.w,
              height: placed.h,
              right: 'auto',
              bottom: 'auto',
            }
          : undefined
      }
    >
      <div className="ai-box" data-scrolled={scrolled || undefined}>
        <div
          className={'ai-head' + (busy ? ' busy' : '') + (frame.desk ? ' handle' : '') + (isMobile ? ' is-mobile-chat' : '')}
          onPointerDown={(event) => {
            if (!isMobile && !(event.target as HTMLElement).closest('button, a')) frame.begin(event, 'move')
          }}
          onDoubleClick={(event) => {
            if (!isMobile && !(event.target as HTMLElement).closest('button, a')) frame.toggle()
          }}
        >
          {isMobile ? (
            <>
              <button
                type="button"
                className="icon-button ai-mob-back"
                title={t('aiCloseAria')}
                aria-label={t('aiCloseAria')}
                onClick={close}
              >
                <Glyph name="back" size={17} />
              </button>
              <BohemiaMark size={22} think={busy} />
              <b className="ai-head-name">{t('bohemia')}</b>
              {mobileTargetPill}
              <div className="ai-head-r">
                <button
                  type="button"
                  className="icon-button"
                  title={t('aiHistoryTitle')}
                  aria-label={t('aiHistoryTitle')}
                  aria-expanded={history}
                  onClick={() => {
                    setOpenMenu('')
                    setHistory((value) => !value)
                  }}
                >
                  <Icon name="clock" size={16} />
                </button>
                {!!turns.length && (
                  <button
                    type="button"
                    className="icon-button"
                    title={t('aiNewChat')}
                    aria-label={t('aiNewChat')}
                    onClick={startNewChat}
                  >
                    <Icon name="plus" size={17} />
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <BohemiaMark size={30} think={busy} />
              <div className="ai-head-t">
                <div className="ai-head-title-row">
                  <b className="ai-head-name">{t('bohemia')}</b>
                  {isRemoteTarget && (
                    <span className="ai-head-remote-pill">
                      <Glyph name="computer" size={10} />
                      <span>{activeTarget?.name}</span>
                    </span>
                  )}
                </div>
                <span className="ai-head-sub">{guest ? t('bohemiaReadOnly') : subtitle}</span>
              </div>
              <div className="ai-head-r">
                {!!turns.length && (
                  <>
                    <button
                      type="button"
                      className={`icon-button${threadSearchOpen ? ' is-active' : ''}`}
                      title={en ? 'Search conversation' : '搜索当前对话'}
                      aria-label={en ? 'Search conversation' : '搜索当前对话'}
                      aria-pressed={threadSearchOpen}
                      onClick={() => {
                        setThreadSearchOpen((v) => {
                          if (v) setThreadQuery('')
                          return !v
                        })
                      }}
                    >
                      <Glyph name="search" size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      title={exportedChat ? (en ? 'Copied Markdown' : '已复制 Markdown') : en ? 'Export conversation as Markdown' : '导出对话为 Markdown'}
                      aria-label={en ? 'Export conversation' : '导出对话'}
                      onClick={exportConversation}
                    >
                      <Glyph name={exportedChat ? 'check' : 'download'} size={15} />
                    </button>
                  </>
                )}
                <button
                  className="icon-button"
                  title={t('aiHistoryTitle')}
                  aria-label={t('aiHistoryTitle')}
                  aria-expanded={history}
                  onClick={() => setHistory((value) => !value)}
                >
                  <Icon name="clock" size={16} />
                </button>
                {!!turns.length && (
                  <button
                    className="icon-button"
                    title={t('aiNewChat')}
                    aria-label={t('aiNewChat')}
                    onClick={startNewChat}
                  >
                    <Icon name="plus" size={17} />
                  </button>
                )}
                <span className="ai-head-sep" aria-hidden="true" />
                {onSwitchPlacement && (
                  <button
                    type="button"
                    className="icon-button"
                    title={en ? 'Dock Bohemia as a right-side column' : '固定到页面右侧单独一列'}
                    aria-label={en ? 'Dock to right column' : '固定到右侧分栏'}
                    onClick={() => {
                      flushAssistantSession()
                      onSwitchPlacement('dock')
                    }}
                  >
                    <Glyph name="panelRight" size={16} />
                  </button>
                )}
                <a
                  className="icon-button"
                  href="#/assistant"
                  title={en ? 'Open full-page chat workspace' : '切换为页面对话模式'}
                  aria-label={en ? 'Page mode' : '页面模式'}
                  onClick={() => {
                    flushAssistantSession()
                    close()
                  }}
                >
                  <Glyph name="sidebar" size={16} />
                </a>
                {frame.desk && (
                  <button
                    className="icon-button"
                    title={frame.expanded ? t('aiRestoreSize') : t('aiMaximize')}
                    aria-label={frame.expanded ? t('aiRestoreSize') : t('aiMaximize')}
                    onClick={frame.toggle}
                  >
                    <Icon name={frame.expanded ? 'minimize' : 'maximize'} size={16} />
                  </button>
                )}
                {!guest && (
                  <a
                    className="icon-button"
                    title={t('settings')}
                    aria-label={t('aiSettingsAria')}
                    href="#/settings/assistant"
                    onClick={close}
                  >
                    <Icon name="settings" size={17} />
                  </a>
                )}
                <button
                  className="icon-button"
                  title={t('aiCloseEsc')}
                  aria-label={t('aiCloseAria')}
                  onClick={close}
                >
                  <Icon name="close" size={17} />
                </button>
              </div>
            </>
          )}
          <i className="ai-head-line" aria-hidden="true" />
        </div>
        {pageContextBar}
        {history && (
          <History
            chats={chats}
            targets={targets}
            activeDeviceId={deviceId}
            current={chat}
            close={() => setHistory(false)}
            pick={pickSavedChat}
            drop={dropSavedChat}
          />
        )}
        {streamContent}
      </div>
      {frame.desk &&
        edges.map((edge) => (
          <span
            key={edge}
            className={'ai-rz ai-rz-' + edge}
            aria-hidden="true"
            onPointerDown={(event) => frame.begin(event, edge)}
            onDoubleClick={frame.reset}
          />
        ))}
    </aside>
  )
}

export function AssistantPage({
  openPanel,
  openDock,
}: {
  openPanel: () => void
  openDock?: () => void
}) {
  return <Assistant mode="page" close={() => {}} onSwitchToPanel={openPanel} onSwitchToDock={openDock} />
}
