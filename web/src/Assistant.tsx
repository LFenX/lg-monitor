/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { edges, useFrame } from './assistant-window'
import { suggestions } from './assistant-suggest'
import { dropChat, keepChat, newChatID, readChats } from './assistant-history'
import type { SavedChat } from './assistant-history'
import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useGate } from './access'
import { APIError, readEvents } from './api'
import { BohemiaMark } from './bohemia'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { CopyBox } from './kit'
import { useApp, useResource } from './state'
import type { AssistantModelInfo, AssistantStatus } from './types'
import { Icon } from './ui'
import { AgentTimeline, ApprovalCard, UsageTelemetry } from './AssistantTimeline'
import { compactTurnForStorage, normalizeTurn } from './assistant-types'
import type {
  Ask,
  Change,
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
import './assistant.css'

const storageKey = 'lgmon-assistant-turns'
const chatKey = 'lgmon-assistant-chat'
const threadKey = 'lgmon-assistant-thread'

type SlashCommand = {
  cmd: string
  labelZh: string
  labelEn: string
  promptZh: string
  promptEn: string
}

const SLASH_COMMANDS: SlashCommand[] = [
  {
    cmd: '/ps',
    labelZh: '实时高占用进程与端口（进程卡片）',
    labelEn: 'Top live processes & ports widget',
    promptZh: '查看这台电脑当前 CPU 和内存占用最高的前 12 个进程及监听端口，并输出进程可视化卡片。',
    promptEn: 'Inspect the top 12 CPU/memory processes and listening ports on this machine and render a process widget.',
  },
  {
    cmd: '/ports',
    labelZh: '扫描监听端口并识别未监控服务',
    labelEn: 'Scan listening ports & unmonitored services',
    promptZh: '扫描本机所有监听端口，找出还没有加入 lgmon 监控的服务并给出推荐监控项。',
    promptEn: 'Scan all listening ports on this machine and highlight services not yet monitored in lgmon.',
  },
  {
    cmd: '/health',
    labelZh: '所有已监控服务健康体检',
    labelEn: 'Health summary of all monitored services',
    promptZh: '检查 lgmon 中所有已监控服务的实时健康状况、可用率与异常原因。',
    promptEn: 'Check live health, uptime, and any issues across all monitored services.',
  },
  {
    cmd: '/alerts',
    labelZh: '当前触发告警与快捷处置卡',
    labelEn: 'Firing alerts with triage actions',
    promptZh: '列出当前触发中的告警，分析可能根因，并提供快捷确认/静音处置卡片。',
    promptEn: 'List firing alerts, analyze probable root causes, and show an alert triage widget.',
  },
  {
    cmd: '/devices',
    labelZh: '设备 CPU / 内存 / 磁盘遥测',
    labelEn: 'Device CPU / memory / disk telemetry',
    promptZh: '查看本机及各采集设备的 CPU、内存、Swap 和磁盘使用率，检查是否存在瓶颈。',
    promptEn: 'Inspect CPU, memory, swap, and disk telemetry across devices and flag bottlenecks.',
  },
  {
    cmd: '/add',
    labelZh: '发现本机服务并添加监控',
    labelEn: 'Discover local service and add monitor',
    promptZh: '请先探索这台电脑上正在监听的端口和进程，列出尚未监控的服务，等我确认或帮你挑选后直接调用 add_monitor 添加监控。',
    promptEn: 'Explore listening ports and processes on this computer, list unmonitored services, and help add them via add_monitor.',
  },
]

const SANDBOX_OPTIONS: {
  id: 'read-only' | 'workspace-write' | 'danger-full-access'
  zh: string
  en: string
  hintZh: string
  hintEn: string
}[] = [
  {
    id: 'read-only',
    zh: '只读',
    en: 'Read-only',
    hintZh: '只查看进程、文件与监控数据，不改写本机文件',
    hintEn: 'Inspect processes, files, and monitors without editing local files',
  },
  {
    id: 'workspace-write',
    zh: '协作',
    en: 'Workspace',
    hintZh: '默认档位：可读进程与工作区读写，敏感命令先确认',
    hintEn: 'Default: inspect processes and write workspace with approvals',
  },
  {
    id: 'danger-full-access',
    zh: '完全权限',
    en: 'Full access',
    hintZh: '允许完整本机系统访问（仍遵守危险操作确认策略）',
    hintEn: 'Full local system access (destructive operations still respect approval policy)',
  },
]

/*
 * Codex CLI Prompt-Paste Onboarding:
 * The primary flow is copying the tailored prompt and pasting it to the user's local Codex CLI,
 * which binds itself to Bohemia automatically. A 1-click Auto-Detect button is also offered.
 */
function CodexConnectCard({
  status,
  close,
  onSaved,
  onPoll,
}: {
  status: AssistantStatus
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

  const codex = status.codex

  // Poll silently every 3s while onboarding is open so pasting the prompt in local Codex unlocks Bohemia automatically.
  useEffect(() => {
    if (guest) return
    const timer = window.setInterval(() => onPoll(), 3000)
    return () => window.clearInterval(timer)
  }, [guest, onPoll])

  const copyPrompt = () => {
    const prompt = codex?.connectPrompt || ''
    if (!prompt) return
    void navigator.clipboard?.writeText(prompt).then(() => {
      setCopiedPrompt(true)
      setFeedback({
        ok: true,
        text: en
          ? 'Prompt copied! Paste it into your local Codex CLI — this page unlocks automatically once connected.'
          : '接入提示词已复制！请直接粘贴发给本机 Codex，接入完成后本页会自动解锁。',
      })
      setTimeout(() => setCopiedPrompt(false), 3500)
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
        <h2>{en ? 'Owner-only local Codex assistant' : '波西米亚仅限本机负责人使用'}</h2>
        <p>
          {en
            ? 'Bohemia runs directly on the host machine’s local Codex CLI with process & shell access, so it is disabled for read-only LAN guests.'
            : '波西米亚直接驱动本机 Codex CLI 并具备本机进程访问能力，为保障主机安全，内网只读访客无法调用。'}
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
          ? 'Paste the prompt below into your local Codex CLI. Bohemia will inherit your local Codex session, real process inspection, shell execution, and lgmon interactive tools.'
          : '把下面这段接入提示词直接粘贴给本机 Codex，即可在 lgmon 里获得与本机 Codex 完全一致的进程访问、命令执行与交互式监控卡片体验。'}
      </p>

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

/* Turns read back from storage, with whatever was still waiting at the time closed off. */
function restored(value: unknown): Turn[] {
  if (!Array.isArray(value)) return []
  return value
    .map(normalizeTurn)
    .filter((item): item is Turn => item !== null)
    .slice(-30)
}

function restore(): Turn[] {
  try {
    return restored(JSON.parse(sessionStorage.getItem(storageKey) || '[]'))
  } catch {
    return []
  }
}

function currentChat() {
  try {
    const id = sessionStorage.getItem(chatKey)
    if (id) return id
  } catch {
    /* A fresh id below. */
  }
  return newChatID()
}

function currentThread() {
  try {
    return sessionStorage.getItem(threadKey) || ''
  } catch {
    return ''
  }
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

function History({
  chats,
  current,
  pick,
  drop,
  close,
}: {
  chats: SavedChat<Turn>[]
  current: string
  pick: (chat: SavedChat<Turn>) => void
  drop: (id: string) => void
  close: () => void
}) {
  const { lang, t } = useI18n()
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
        <ul>
          {chats.map((chat) => (
            <li key={chat.id} aria-current={chat.id === current || undefined}>
              <button className="ai-history-pick" onClick={() => pick(chat)}>
                <span className="ai-history-t">{chat.title || t('aiHistoryUntitled')}</span>
                <small>
                  {when(chat.at, lang, t)} · {t('aiHistoryQuestions', { count: chat.turns.length })}
                  {chat.id === current ? ' · ' + t('aiHistoryCurrent') : ''}
                </small>
              </button>
              <button
                className="icon-button"
                aria-label={chat.title || t('aiHistoryUntitled')}
                onClick={() => drop(chat.id)}
              >
                <Icon name="trash" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const markdown: Components = {
  a: ({ href, children }) => {
    const inside = typeof href === 'string' && href.startsWith('#/')
    const safe = inside || (typeof href === 'string' && /^https?:\/\//.test(href))
    return safe ? (
      <a
        href={href}
        className={inside ? 'ai-link' : undefined}
        target={inside ? undefined : '_blank'}
        rel="noreferrer"
      >
        {children}
      </a>
    ) : (
      <span>{children}</span>
    )
  },
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  ),
  img: () => null,
}
const plugins = [remarkGfm]

function Reply({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={plugins} skipHtml components={markdown}>
      {text}
    </ReactMarkdown>
  )
}

function clock(at: number) {
  return at
    ? new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : ''
}

function Changes({ changes }: { changes: Change[] }) {
  if (!changes.length) return null
  return (
    <div className="ai-changes">
      {changes.map((change) => {
        const body = (
          <>
            <span className="ai-ch-ic">
              <Icon name="check" size={13} />
            </span>
            <span className="ai-ch-t">
              {change.label}
              {change.subject && <b>{change.subject}</b>}
            </span>
            {change.href && <Icon name="arrow" size={14} />}
          </>
        )
        return change.href ? (
          <a key={change.id} className="ai-change" href={change.href}>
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

/* Upsert a TimelineItem in place by (kind, id) while preserving chronological order. */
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

export function Assistant({
  close,
  mode = 'panel',
  onSwitchToPanel,
}: {
  close: () => void
  mode?: 'panel' | 'page'
  onSwitchToPanel?: () => void
}) {
  const isPage = mode === 'page'
  const { api, version, monitors = [], boardList = [], lan, remoteBoards = [], guest } = useApp()
  const { lang, t } = useI18n()
  const en = lang === 'en'
  const frame = useFrame()
  const [wsSideOpen, setWsSideOpen] = useState(false)
  const [round, setRound] = useState(0)
  const starters = useMemo(
    () => suggestions({ monitors, boardList, lan, remoteBoards, page: location.hash || '#/', lang, guest }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [round, monitors.length > 0, lang, guest],
  )
  const status = useResource(
    (signal) => api.request<AssistantStatus>('/assistant', { signal }),
    [api, version],
  )
  const [turns, setTurns] = useState<Turn[]>(restore),
    [chat, setChat] = useState(currentChat),
    [threadId, setThreadId] = useState(currentThread),
    [chats, setChats] = useState(() => readChats<Turn>()),
    [history, setHistory] = useState(false),
    [input, setInput] = useState(''),
    [busy, setBusy] = useState(false),
    [scrolled, setScrolled] = useState(false),
    [copied, setCopied] = useState(-1)

  // Live per-conversation Codex controls (model, reasoning effort, sandbox mode)
  const [modelChoice, setModelChoice] = useState('')
  const [effortChoice, setEffortChoice] = useState('')
  const [sandboxChoice, setSandboxChoice] = useState<'' | 'read-only' | 'workspace-write' | 'danger-full-access'>('')
  const [openMenu, setOpenMenu] = useState<'' | 'model' | 'sandbox'>('')
  const [slashIdx, setSlashIdx] = useState(0)

  const [queue, setQueue] = useState<string[]>([])
  const interject = useRef(''),
    latest = useRef<Turn[]>([]),
    threadRef = useRef(threadId)
  useEffect(() => {
    latest.current = turns
  })
  useEffect(() => {
    threadRef.current = threadId
  }, [threadId])

  const pending = useRef<AbortController | null>(null),
    list = useRef<HTMLDivElement>(null),
    flow = useRef<HTMLDivElement>(null),
    stick = useRef(true),
    field = useRef<HTMLTextAreaElement>(null),
    controlsRef = useRef<HTMLDivElement>(null)

  useEffect(() => () => pending.current?.abort(), [])

  // Dismiss composer popovers when clicking outside.
  useEffect(() => {
    if (!openMenu) return
    const onDown = (e: MouseEvent) => {
      if (controlsRef.current && !controlsRef.current.contains(e.target as Node)) {
        setOpenMenu('')
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [openMenu])

  useEffect(() => {
    try {
      const done = turns
        .filter((turn) => turn.answer || turn.error || turn.items.length > 0)
        .map(compactTurnForStorage)
      sessionStorage.setItem(storageKey, JSON.stringify(done))
      sessionStorage.setItem(chatKey, chat)
      sessionStorage.setItem(threadKey, threadId)
    } catch {
      /* Storage full or blocked. */
    }
  }, [turns, chat, threadId])

  useEffect(() => {
    if (busy) return
    const done = turns
      .filter((turn) => turn.answer || turn.error || turn.items.length > 0)
      .map(compactTurnForStorage)
    if (done.length) setChats(keepChat(chat, done, threadId || undefined))
  }, [turns, chat, threadId, busy])

  useLayoutEffect(() => {
    const element = list.current,
      inner = flow.current
    if (!element || !inner) return
    const follow = () => {
      if (latest.current.length > 0 && stick.current) element.scrollTop = element.scrollHeight
    }
    follow()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(follow)
    observer.observe(inner)
    return () => observer.disconnect()
  }, [])

  const configured = !!status.value?.configured && !guest
  const activeModel = modelChoice || status.value?.model || ''
  const activeEffort = effortChoice || status.value?.codex?.reasoningEffort || ''
  const activeSandbox = (sandboxChoice || status.value?.codex?.sandbox || 'workspace-write') as
    | 'read-only'
    | 'workspace-write'
    | 'danger-full-access'

  const catalog: AssistantModelInfo[] = useMemo(() => {
    if (status.value?.modelCatalog?.length) return status.value.modelCatalog
    return (status.value?.models || []).map((id) => ({ id, displayName: id }))
  }, [status.value])

  const selectedModelInfo = catalog.find((m) => m.id === activeModel)
  const availableEfforts = selectedModelInfo?.efforts?.length
    ? selectedModelInfo.efforts
    : ['low', 'medium', 'high', 'xhigh']

  // Slash command filtering when user types `/...`
  const slashMatches = useMemo(() => {
    if (!configured || !input.startsWith('/') || /\s/.test(input)) return []
    const needle = input.toLowerCase()
    return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(needle))
  }, [configured, input])

  useEffect(() => {
    setSlashIdx(0)
  }, [slashMatches.length])

  useEffect(() => {
    if (!list.current) return
    if (turns.length === 0) {
      stick.current = false
      list.current.scrollTop = 0
    } else {
      stick.current = true
      list.current.scrollTop = list.current.scrollHeight
    }
  }, [turns.length, configured])

  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = Math.min(132, element.scrollHeight) + 'px'
  }, [input])

  useEffect(() => {
    if (isPage) return
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy && !document.querySelector('dialog[open]')) {
        if (openMenu) setOpenMenu('')
        else close()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [isPage, busy, openMenu, close])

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

  const update = (change: (last: Turn) => Turn) =>
    setTurns((current) => [...current.slice(0, -1), change(current[current.length - 1])])

  const setAsk = (id: string, change: Partial<Ask>) =>
    setTurns((current) =>
      current.map((turn) =>
        turn.asks.some((ask) => ask.id === id)
          ? { ...turn, asks: turn.asks.map((ask) => (ask.id === id ? { ...ask, ...change } : ask)) }
          : turn,
      ),
    )

  const answerConfirm = async (id: string, approve: boolean, scope?: 'once' | 'session') => {
    setAsk(id, { state: 'sending', problem: undefined })
    try {
      const payload: Record<string, unknown> = { id, approve }
      if (scope) payload.scope = scope
      await api.request('/assistant/confirm', { method: 'POST', body: JSON.stringify(payload) })
      setAsk(id, { state: approve ? 'approved' : 'declined', scope })
    } catch (err) {
      setAsk(id, { state: 'waiting', problem: err instanceof Error ? err.message : '没有发出去，请再点一次' })
    }
  }

  const send = async (text: string, earlier: Turn[] = latest.current) => {
    let question = text.trim()
    if (!question || pending.current) return
    // Expand exact slash command on submit
    const exactSlash = SLASH_COMMANDS.find((c) => c.cmd === question.toLowerCase())
    if (exactSlash) {
      question = en ? exactSlash.promptEn : exactSlash.promptZh
    }
    const historyMsgs = earlier
      .filter((turn) => turn.answer && !turn.error)
      .slice(-8)
      .flatMap((turn) => [
        { role: 'user', text: turn.question },
        { role: 'assistant', text: turn.answer },
      ])
    const started = Date.now()
    setTurns([
      ...earlier,
      {
        question,
        answer: '',
        items: [],
        changes: [],
        asks: [],
        meta: {
          model: activeModel || undefined,
          effort: activeEffort || undefined,
          sandbox: activeSandbox,
        },
        at: started,
      },
    ])
    setInput('')
    setOpenMenu('')
    setBusy(true)
    const controller = new AbortController()
    pending.current = controller
    try {
      const body: Record<string, unknown> = {
        messages: [...historyMsgs, { role: 'user', text: question }],
        page: { path: location.hash || '#/', title: document.title },
      }
      if (threadRef.current && earlier.length > 0) body.threadId = threadRef.current
      if (modelChoice) body.model = modelChoice
      if (effortChoice) body.reasoningEffort = effortChoice
      if (sandboxChoice) body.sandbox = sandboxChoice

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

      await readEvents(response.body, controller.signal, (event, raw) => {
        let data: Record<string, unknown> = {}
        try {
          data = JSON.parse(raw)
        } catch {
          return
        }
        const s = (k: string) => (typeof data[k] === 'string' ? (data[k] as string) : undefined)
        const n = (k: string) => (typeof data[k] === 'number' ? (data[k] as number) : undefined)

        if (event === 'meta') {
          const tid = s('threadId')
          if (tid) setThreadId(tid)
          update((last) => ({
            ...last,
            meta: {
              ...last.meta,
              threadId: tid || last.meta?.threadId,
              version: s('version') || last.meta?.version,
              model: s('model') || last.meta?.model,
              effort: s('effort') || last.meta?.effort,
              sandbox: s('sandbox') || last.meta?.sandbox,
            },
          }))
          return
        }

        if (event === 'text' && s('delta') !== undefined) {
          update((last) => ({ ...last, answer: last.answer + s('delta')! }))
          return
        }

        if (event === 'reasoning') {
          const id = s('id') || 'reasoning-0'
          const delta = s('delta') || ''
          const full = s('text') || ''
          const state = (s('state') as ReasoningItem['state']) || 'running'
          update((last) => ({
            ...last,
            items: upsertItem<ReasoningItem>(last.items, 'reasoning', id, (prev) => ({
              kind: 'reasoning',
              id,
              text: full || (prev?.text || '') + delta,
              state,
            })),
          }))
          return
        }

        if (event === 'commentary') {
          const id = s('id') || 'commentary-0'
          const delta = s('delta') || ''
          const full = s('text') || ''
          const state = (s('state') as 'running' | 'done') || 'running'
          update((last) => ({
            ...last,
            items: upsertItem<CommentaryItem>(last.items, 'commentary', id, (prev) => ({
              kind: 'commentary',
              id,
              text: full || (prev?.text || '') + delta,
              state,
            })),
          }))
          return
        }

        if (event === 'command' && s('id')) {
          const id = s('id')!
          const delta = s('outputDelta') || ''
          const fullOut = s('output')
          const state = (s('state') as CommandItem['state']) || 'running'
          update((last) => ({
            ...last,
            items: upsertItem<CommandItem>(last.items, 'command', id, (prev) => ({
              kind: 'command',
              id,
              command: s('command') || prev?.command || '',
              displayCommand: s('displayCommand') || prev?.displayCommand || s('command') || '',
              actionKind: s('actionKind') || prev?.actionKind,
              cwd: s('cwd') || prev?.cwd,
              output: fullOut !== undefined ? fullOut : (prev?.output || '') + delta,
              exitCode: n('exitCode') !== undefined ? n('exitCode') : prev?.exitCode,
              durationMs: n('durationMs') !== undefined ? n('durationMs') : prev?.durationMs,
              state,
            })),
          }))
          return
        }

        if (event === 'file_change' && s('id')) {
          const id = s('id')!
          const changes = Array.isArray(data.changes) ? (data.changes as FileChangeItem['changes']) : []
          const state = (s('state') as FileChangeItem['state']) || 'done'
          update((last) => ({
            ...last,
            items: upsertItem<FileChangeItem>(last.items, 'file_change', id, (prev) => ({
              kind: 'file_change',
              id,
              changes: changes.length ? changes : prev?.changes || [],
              state,
            })),
          }))
          return
        }

        if (event === 'plan') {
          const steps = Array.isArray(data.steps) ? (data.steps as PlanItem['steps']) : []
          if (!steps.length) return
          update((last) => ({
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
          const id = s('id')!
          update((last) => ({
            ...last,
            items: upsertItem<ToolItem>(last.items, 'tool', id, (prev) => ({
              kind: 'tool',
              id,
              name: s('name') || prev?.name || '',
              label: s('label') || s('name') || prev?.label || '',
              detail: s('detail') ?? prev?.detail,
              args: s('arguments') ?? s('args') ?? prev?.args,
              output: s('output') ?? prev?.output,
              durationMs: n('durationMs') ?? prev?.durationMs,
              change: data.change === true || prev?.change,
              server: s('server') ?? prev?.server,
              state: (s('state') as ToolItem['state']) || prev?.state || 'running',
            })),
          }))
          return
        }

        if (event === 'widget' && s('kind')) {
          const widget: WidgetPayload = {
            id: s('id') || 'w-' + Date.now(),
            kind: s('kind') as WidgetPayload['kind'],
            title: s('title') || '',
            subtitle: s('subtitle'),
            data: (data.data && typeof data.data === 'object' ? (data.data as Record<string, unknown>) : {}),
          }
          update((last) => ({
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
          update((last) => ({
            ...last,
            asks: [
              ...last.asks,
              {
                id: s('id')!,
                kind: (s('kind') as Ask['kind']) || 'tool',
                label: s('label') || '',
                subject: s('subject'),
                consequence: s('consequence'),
                command: s('command'),
                cwd: s('cwd'),
                allowSession: data.allowSession === true,
                state: 'waiting',
              },
            ],
          }))
          return
        }

        if (event === 'confirmed' && s('id')) {
          update((last) => ({
            ...last,
            asks: last.asks.map((ask) =>
              ask.id === s('id')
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
          update((last) => ({
            ...last,
            changes: [
              ...last.changes,
              { id: s('id')!, label: s('label') || '', subject: s('subject'), href: s('href') },
            ],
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
          update((last) => ({ ...last, usage }))
          return
        }

        if (event === 'error') {
          update((last) => ({ ...last, error: s('message') || '波西米亚出错了' }))
          return
        }

        if (event === 'navigate' && /^#\/[\w./:-]*$/.test(s('hash') || '')) {
          window.location.hash = s('hash')!
        }
      })
    } catch (err) {
      if (!controller.signal.aborted)
        update((last) => ({ ...last, error: err instanceof Error ? err.message : t('aiConnectFailed') }))
    } finally {
      if (pending.current === controller) pending.current = null
      setBusy(false)
      const next = interject.current
      interject.current = ''
      if (next) setQueue((value) => [next, ...value])
      update((last) => ({
        ...last,
        ms: Date.now() - started,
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
            : controller.signal.aborted
              ? t('aiStopped')
              : t('aiNoReply')),
      }))
    }
  }

  useEffect(() => {
    if (busy || !queue.length || !configured) return
    const [next, ...rest] = queue
    setQueue(rest)
    void send(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, queue, configured])

  const submit = (later: boolean) => {
    const text = input.trim()
    if (!text) return
    if (!busy) return void send(text)
    setInput('')
    if (later) setQueue((value) => [...value, text])
    else {
      interject.current = text
      pending.current?.abort()
    }
  }

  const triggerPrompt = (prompt: string) => {
    if (!configured) return
    if (!busy) void send(prompt)
    else setQueue((value) => [...value, prompt])
  }

  useEffect(() => {
    if (!draft || status.loading) return
    setDraft('')
    if (configured) void send(draft)
    else setInput(draft)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, configured, status.loading])

  const subtitle = status.value
    ? configured
      ? `Codex${status.value.codex?.version ? ' ' + status.value.codex.version : ''} · ${activeModel || (en ? 'default' : '默认模型')}`
      : guest
        ? t('bohemiaReadOnly')
        : en
          ? 'Local Codex CLI · Not connected'
          : '本机 Codex CLI · 待接入'
    : t('loading')

  const copy = (index: number, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(index)
      setTimeout(() => setCopied(-1), 1400)
    })
  }

  const flushSession = () => {
    try {
      const done = latest.current
        .filter((turn) => turn.answer || turn.error || turn.items.length > 0)
        .map(compactTurnForStorage)
      sessionStorage.setItem(storageKey, JSON.stringify(done))
      sessionStorage.setItem(chatKey, chat)
      sessionStorage.setItem(threadKey, threadRef.current)
      if (done.length) keepChat(chat, done, threadRef.current || undefined)
    } catch {
      /* Ignore storage refusal. */
    }
  }

  const startNewChat = () => {
    pending.current?.abort()
    setQueue([])
    setTurns([])
    setChat(newChatID())
    setThreadId('')
    setHistory(false)
    setWsSideOpen(false)
    field.current?.focus()
  }

  const pickSavedChat = (saved: SavedChat<Turn>) => {
    pending.current?.abort()
    setQueue([])
    setTurns(restored(saved.turns))
    setChat(saved.id)
    setThreadId(saved.threadId || '')
    setHistory(false)
    setWsSideOpen(false)
  }

  const dropSavedChat = (id: string) => {
    setChats(dropChat<Turn>(id))
    if (id === chat) {
      pending.current?.abort()
      setTurns([])
      setChat(newChatID())
      setThreadId('')
    }
  }

  const currentSandboxInfo = SANDBOX_OPTIONS.find((o) => o.id === activeSandbox) || SANDBOX_OPTIONS[1]

  const streamContent = (
    <>
      <div
        className="ai-scroll"
        ref={list}
        onScroll={(event) => {
          const element = event.currentTarget
          stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
          setScrolled(element.scrollTop > 4)
        }}
      >
        <div className="ai-flow" ref={flow}>
          {status.value && !configured ? (
            <CodexConnectCard
              status={status.value}
              close={close}
              onSaved={status.reload}
              onPoll={status.reload}
            />
          ) : !turns.length ? (
            <div className="ai-hello">
              <span className="ai-hello-mark">
                <BohemiaMark size={54} />
              </span>
              <h2>{t('aiHelloTitle')}</h2>
              <p>
                {en
                  ? 'Powered by your local Codex CLI: inspect real processes & listening ports, run shell diagnostics, render interactive lgmon cards, and add or manage monitors directly.'
                  : '由本机 Codex CLI 直接驱动：可实时查看本机进程与监听端口、执行诊断命令、在对话里渲染交互式监控卡片，并直接为你添加或管理服务。'}
              </p>
              <div className="ai-starters" aria-label={t('aiStartersAria')}>
                {starters.map((item) => (
                  <button
                    key={item.text}
                    className={'st-' + item.tone}
                    disabled={!configured}
                    onClick={() => void send(item.text)}
                  >
                    <span className="ai-st-k">{item.kind}</span>
                    <span className="ai-st-t">{item.text}</span>
                  </button>
                ))}
              </div>
              <button className="ai-reroll" onClick={() => setRound((value) => value + 1)}>
                <Icon name="refresh" size={13} />
                {t('aiReroll')}
              </button>
              <p className="ai-note">
                {en
                  ? 'Tip: type / for quick commands (/ps, /ports, /health, /alerts, /devices, /add). Destructive or privileged actions always ask for approval first.'
                  : '小技巧：输入 / 可唤起快捷命令（/ps、/ports、/health、/alerts、/devices、/add）；删除或高权限命令执行前都会先请你确认。'}
              </p>
            </div>
          ) : (
            turns.map((turn, index) => {
              const last = index === turns.length - 1
              const live = busy && last
              const before = turns[index - 1]
              const pause = !before || turn.at - before.at > 30 * 60 * 1000
              return (
                <section className="ai-turn" key={index} aria-busy={live}>
                  {pause && clock(turn.at) && (
                    <div className="ai-when">
                      <span>{clock(turn.at)}</span>
                    </div>
                  )}
                  <div className="ai-q">
                    <span>{turn.question}</span>
                  </div>
                  <div className="ai-a">
                    <AgentTimeline
                      turn={turn}
                      live={live}
                      onActionPrompt={triggerPrompt}
                      onNavigate={isPage ? undefined : close}
                    />
                    {turn.asks.map((ask) => (
                      <ApprovalCard
                        key={ask.id}
                        ask={ask}
                        answer={(approve, scope) => void answerConfirm(ask.id, approve, scope)}
                      />
                    ))}
                    {turn.answer && (
                      <div className="ai-text">
                        <Reply text={turn.answer} />
                        {live && <i className="ai-caret" />}
                      </div>
                    )}
                    <Changes changes={turn.changes} />
                    {turn.error && (
                      <div className="ai-error" role="alert">
                        <Icon name="alert" size={16} />
                        <span>{turn.error}</span>
                        {last && !busy && turn.error !== t('aiStopped') && (
                          <button onClick={() => void send(turn.question, turns.slice(0, -1))}>
                            {t('aiRetry')}
                          </button>
                        )}
                      </div>
                    )}
                    {!live && (turn.answer || turn.usage) && !turn.error && (
                      <div className="ai-acts">
                        {turn.answer && (
                          <button
                            type="button"
                            className="icon-button"
                            title={copied === index ? t('copied') : t('copy')}
                            aria-label={t('aiCopyAnswer')}
                            onClick={() => copy(index, turn.answer)}
                          >
                            <Icon name={copied === index ? 'check' : 'copy'} size={15} />
                          </button>
                        )}
                        {last && !busy && (
                          <button
                            type="button"
                            className="icon-button"
                            title={t('aiRegenerate')}
                            aria-label={t('aiRegenerate')}
                            onClick={() => void send(turn.question, turns.slice(0, -1))}
                          >
                            <Icon name="refresh" size={15} />
                          </button>
                        )}
                        <UsageTelemetry usage={turn.usage} meta={turn.meta} ms={turn.ms} />
                      </div>
                    )}
                  </div>
                </section>
              )
            })
          )}
        </div>
      </div>

      <div className="ai-bottom">
        {queue.length > 0 && (
          <ul className="ai-queue" aria-label={t('aiQueueAria')}>
            {queue.map((item, index) => (
              <li key={index}>
                <span>{item}</span>
                <button
                  aria-label={t('aiRemoveQueue')}
                  onClick={() => setQueue((value) => value.filter((_, at) => at !== index))}
                >
                  <Icon name="close" size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="ai-compose-wrap" ref={controlsRef}>
          {slashMatches.length > 0 && (
            <ul className="ai-slash-menu" role="listbox" aria-label={en ? 'Slash commands' : '快捷命令'}>
              {slashMatches.map((item, idx) => (
                <li key={item.cmd} role="option" aria-selected={idx === slashIdx}>
                  <button
                    type="button"
                    className={idx === slashIdx ? 'is-active' : undefined}
                    onMouseEnter={() => setSlashIdx(idx)}
                    onClick={() => {
                      const expanded = en ? item.promptEn : item.promptZh
                      setInput('')
                      void send(expanded)
                    }}
                  >
                    <code>{item.cmd}</code>
                    <span>{en ? item.labelEn : item.labelZh}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {openMenu === 'model' && configured && (
            <div className="ai-ctrl-pop" role="dialog" aria-label={en ? 'Model & effort' : '选择 Codex 模型与推理强度'}>
              <div className="ai-ctrl-pop-sec">
                <small>{en ? 'Reasoning Effort' : '推理强度'}</small>
                <div className="ai-ctrl-pills">
                  <button
                    type="button"
                    aria-pressed={effortChoice === ''}
                    onClick={() => setEffortChoice('')}
                  >
                    {en ? 'Auto' : '默认'}
                  </button>
                  {availableEfforts.map((eff) => (
                    <button
                      key={eff}
                      type="button"
                      aria-pressed={effortChoice === eff}
                      onClick={() => setEffortChoice(eff)}
                    >
                      {eff}
                    </button>
                  ))}
                </div>
              </div>
              <div className="ai-ctrl-pop-sec">
                <small>{en ? 'Codex Model' : 'Codex 模型'}</small>
                <div className="ai-ctrl-model-list">
                  <button
                    type="button"
                    aria-pressed={modelChoice === ''}
                    onClick={() => {
                      setModelChoice('')
                      setOpenMenu('')
                    }}
                  >
                    <b>{en ? 'Default' : '跟随默认'}</b>
                    <span>{status.value?.model || 'Codex default'}</span>
                  </button>
                  {catalog.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={activeModel === m.id && modelChoice !== ''}
                      onClick={() => {
                        setModelChoice(m.id)
                        setOpenMenu('')
                      }}
                    >
                      <b>{m.displayName || m.id}</b>
                      <span>{m.id}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {openMenu === 'sandbox' && configured && (
            <div className="ai-ctrl-pop" role="dialog" aria-label={en ? 'Sandbox mode' : '权限与沙箱档位'}>
              <div className="ai-ctrl-pop-sec">
                <small>{en ? 'Execution Sandbox' : '本机执行权限档位'}</small>
                <div className="ai-ctrl-model-list">
                  {SANDBOX_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={activeSandbox === opt.id}
                      onClick={() => {
                        setSandboxChoice(opt.id)
                        setOpenMenu('')
                      }}
                    >
                      <b>{en ? opt.en : opt.zh}</b>
                      <span>{en ? opt.hintEn : opt.hintZh}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          <form
            className="ai-compose-shell"
            onSubmit={(event) => {
              event.preventDefault()
              submit(false)
            }}
          >
            <div className="ai-compose-row">
              <textarea
                ref={field}
                rows={1}
                value={input}
                maxLength={16000}
                disabled={!configured}
                placeholder={
                  configured
                    ? busy
                      ? t('aiPlaceholderBusy')
                      : turns.length
                        ? t('aiPlaceholderFollow')
                        : en
                          ? 'Inspect local processes, debug services, or type / for commands…'
                          : '查本机进程/端口、排查服务或输入 / 唤起快捷命令…'
                    : guest
                      ? en
                        ? 'Owner-only local Codex mode'
                        : '仅本机负责人可用'
                      : en
                        ? 'Connect local Codex CLI above to start'
                        : '先在上方接入本机 Codex CLI'
                }
                aria-label={t('aiInputAria')}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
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
                    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing)) {
                      event.preventDefault()
                      const chosen = slashMatches[slashIdx] || slashMatches[0]
                      if (chosen) {
                        const expanded = en ? chosen.promptEn : chosen.promptZh
                        if (event.key === 'Tab') {
                          setInput(expanded)
                        } else {
                          setInput('')
                          void send(expanded)
                        }
                      }
                      return
                    }
                  }
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    submit(event.ctrlKey || event.metaKey)
                  }
                }}
              />
              {busy && !input.trim() ? (
                <button
                  type="button"
                  className="ai-send stop"
                  aria-label={t('aiStop')}
                  title={t('aiStop')}
                  onClick={() => pending.current?.abort()}
                >
                  <Icon name="stop" size={14} />
                </button>
              ) : (
                <button
                  className="ai-send"
                  aria-label={t('aiSend')}
                  title={busy ? t('aiSendTitleBusy') : t('aiSendTitleIdle')}
                  disabled={!configured || !input.trim()}
                >
                  <Icon name="send" size={16} />
                </button>
              )}
            </div>

            {configured && (
              <div className="ai-ctrl-bar">
                <button
                  type="button"
                  className="ai-ctrl-chip"
                  aria-expanded={openMenu === 'model'}
                  onClick={() => setOpenMenu((m) => (m === 'model' ? '' : 'model'))}
                >
                  <Glyph name="sparkle" size={11} />
                  <span>{activeModel || (en ? 'Codex default' : 'Codex 默认')}</span>
                  {activeEffort && <em>{activeEffort}</em>}
                  <Glyph name="chevron" size={10} />
                </button>
                <button
                  type="button"
                  className={`ai-ctrl-chip${activeSandbox === 'danger-full-access' ? ' is-warn' : ''}`}
                  aria-expanded={openMenu === 'sandbox'}
                  onClick={() => setOpenMenu((m) => (m === 'sandbox' ? '' : 'sandbox'))}
                >
                  <Glyph name={activeSandbox === 'read-only' ? 'lock' : 'terminal'} size={11} />
                  <span>{en ? currentSandboxInfo.en : currentSandboxInfo.zh}</span>
                  <Glyph name="chevron" size={10} />
                </button>
                <button
                  type="button"
                  className="ai-ctrl-chip is-slash"
                  title={en ? 'Quick commands' : '快捷命令'}
                  onClick={() => {
                    setInput('/')
                    field.current?.focus()
                  }}
                >
                  <span>/ {en ? 'Commands' : '命令'}</span>
                </button>
                {threadId && (
                  <span className="ai-ctrl-thread" title={`Codex thread ${threadId}`}>
                    {en ? 'Thread linked' : '上下文已续接'}
                  </span>
                )}
              </div>
            )}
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
              <ul>
                {chats.map((item) => (
                  <li key={item.id} aria-current={item.id === chat ? 'true' : undefined}>
                    <button type="button" className="ai-history-pick" onClick={() => pickSavedChat(item)}>
                      <span className="ai-history-t">{item.title || t('aiHistoryUntitled')}</span>
                      <small>
                        {when(item.at, lang, t)} · {t('aiHistoryQuestions', { count: item.turns.length })}
                      </small>
                    </button>
                    <button
                      type="button"
                      className="icon-button ai-ws-drop"
                      aria-label={item.title || t('aiHistoryUntitled')}
                      title={en ? 'Delete conversation' : '删除对话'}
                      onClick={() => dropSavedChat(item.id)}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="ai-ws-foot">
            {!guest && (
              <a className="ai-ws-status" href="#/settings/assistant">
                <i className="ai-ws-dot" data-ready={configured || undefined} aria-hidden="true" />
                <span>
                  <b>
                    {configured
                      ? activeModel || `Codex ${status.value?.codex?.version || 'CLI'}`
                      : en
                        ? 'Connect local Codex'
                        : '待接入本机 Codex'}
                  </b>
                  <small>
                    {configured
                      ? `${status.value?.codex?.account || 'Codex CLI'} · ${ragHint}`
                      : en
                        ? 'Paste prompt to local Codex'
                        : '粘贴提示词给本机 Codex'}
                  </small>
                </span>
                <Icon name="settings" size={14} />
              </a>
            )}
            {onSwitchToPanel && (
              <button
                type="button"
                className="ai-ws-float-btn"
                onClick={() => {
                  flushSession()
                  onSwitchToPanel()
                }}
              >
                <Glyph name="minimize" size={14} />
                <span>{en ? 'Switch to floating popup' : '切换为浮窗模式'}</span>
              </button>
            )}
          </div>
        </aside>

        <div className="ai-ws-main ai-box" data-scrolled={scrolled || undefined}>
          <header className={'ai-head ai-ws-head' + (busy ? ' busy' : '')}>
            <button
              type="button"
              className="icon-button ai-ws-side-toggle"
              aria-label={t('aiHistoryTitle')}
              aria-expanded={wsSideOpen}
              onClick={() => setWsSideOpen((v) => !v)}
            >
              <Icon name="clock" size={16} />
            </button>
            <BohemiaMark size={28} think={busy} />
            <div className="ai-head-t">
              <b>{t('bohemia')}</b>
              <span className="ai-head-sub">
                {guest ? t('bohemiaReadOnly') : configured ? `${subtitle} · ${ragHint}` : subtitle}
              </span>
            </div>
            <div className="ai-head-r">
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
              {onSwitchToPanel && (
                <button
                  type="button"
                  className="ai-ws-pill-btn"
                  title={en ? 'Return to board with floating popup' : '收起为右下角浮窗'}
                  aria-label={en ? 'Floating mode' : '收为浮窗'}
                  onClick={() => {
                    flushSession()
                    onSwitchToPanel()
                  }}
                >
                  <Glyph name="minimize" size={14} />
                  <span>{en ? 'Popup' : '收为浮窗'}</span>
                </button>
              )}
              {!guest && (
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

  const placed = frame.frame
  return (
    <aside
      className={'ai-panel' + (placed ? ' placed' : '') + (frame.moving ? ' moving' : '')}
      aria-label={t('bohemia')}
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
          className={'ai-head' + (busy ? ' busy' : '') + (frame.desk ? ' handle' : '')}
          onPointerDown={(event) => {
            if (!(event.target as HTMLElement).closest('button, a')) frame.begin(event, 'move')
          }}
          onDoubleClick={(event) => {
            if (!(event.target as HTMLElement).closest('button, a')) frame.toggle()
          }}
        >
          <BohemiaMark size={30} think={busy} />
          <div className="ai-head-t">
            <b>{t('bohemia')}</b>
            <span className="ai-head-sub">{guest ? t('bohemiaReadOnly') : subtitle}</span>
          </div>
          <div className="ai-head-r">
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
            <a
              className="icon-button"
              href="#/assistant"
              title={en ? 'Open full-page chat workspace' : '切换为页面对话模式'}
              aria-label={en ? 'Page mode' : '页面模式'}
              onClick={() => {
                flushSession()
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
          <i className="ai-head-line" aria-hidden="true" />
        </div>
        {history && (
          <History
            chats={chats}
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

export function AssistantPage({ openPanel }: { openPanel: () => void }) {
  return <Assistant mode="page" close={() => {}} onSwitchToPanel={openPanel} />
}
