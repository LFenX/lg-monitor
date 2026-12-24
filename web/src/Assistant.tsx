/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import {
  createContext,
  isValidElement,
  memo,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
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
import { getLocaleOption, useI18n } from './i18n'
import type { Lang, Translate } from './i18n'
import type { AssistantMessageKey } from './locales/zh-assistant'
import { copyText } from './export'
import { CopyBox } from './kit'
import { useApp, useResource } from './state'
import { useIsMobile } from './TopMenuBar'
import { isCoarsePointer, isIMEEvent, useIMEComposition } from './viewport'
import type { AssistantModelInfo, AssistantStatus, AssistantTarget } from './types'
import { Icon } from './ui'
import { AgentTimeline, AnsweredQuestionCard, ApprovalCard, QuestionCard, UsageTelemetry } from './AssistantTimeline'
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
  answerAssistantQuestion,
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
  labelKey: AssistantMessageKey
  promptKey: AssistantMessageKey
}

const SLASH_COMMANDS: SlashCommand[] = [
  {
    cmd: '/ps',
    glyph: 'process',
    tone: 'sky',
    labelKey: 'as_slashPsLabel',
    promptKey: 'as_slashPsPrompt',
  },
  {
    cmd: '/ports',
    glyph: 'plug',
    tone: 'mint',
    labelKey: 'as_slashPortsLabel',
    promptKey: 'as_slashPortsPrompt',
  },
  {
    cmd: '/health',
    glyph: 'activity',
    tone: 'green',
    labelKey: 'as_slashHealthLabel',
    promptKey: 'as_slashHealthPrompt',
  },
  {
    cmd: '/alerts',
    glyph: 'bell',
    tone: 'rose',
    labelKey: 'as_slashAlertsLabel',
    promptKey: 'as_slashAlertsPrompt',
  },
  {
    cmd: '/devices',
    glyph: 'computer',
    tone: 'amber',
    labelKey: 'as_slashDevicesLabel',
    promptKey: 'as_slashDevicesPrompt',
  },
  {
    cmd: '/add',
    glyph: 'plus',
    tone: 'accent',
    labelKey: 'as_slashAddLabel',
    promptKey: 'as_slashAddPrompt',
  },
  {
    cmd: '/optimize',
    glyph: 'sparkle',
    tone: 'accent',
    labelKey: 'as_slashOptimizeLabel',
    promptKey: 'as_slashOptimizePrompt',
  },
  {
    cmd: '/diag',
    glyph: 'search',
    tone: 'rose',
    labelKey: 'as_slashDiagLabel',
    promptKey: 'as_slashDiagPrompt',
  },
  {
    cmd: '/sql',
    glyph: 'database',
    tone: 'sky',
    labelKey: 'as_slashSqlLabel',
    promptKey: 'as_slashSqlPrompt',
  },
]

const SANDBOX_OPTIONS: {
  id: 'read-only' | 'workspace-write' | 'danger-full-access'
  labelKey: AssistantMessageKey
  shortKey: AssistantMessageKey
  badgeKey?: AssistantMessageKey
  tone: 'sky' | 'mint' | 'amber'
  hintKey: AssistantMessageKey
}[] = [
  {
    id: 'read-only',
    labelKey: 'as_sbReadOnly',
    shortKey: 'as_sbReadOnlyShort',
    tone: 'sky',
    hintKey: 'as_sbReadOnlyHint',
  },
  {
    id: 'workspace-write',
    labelKey: 'as_sbWorkspace',
    shortKey: 'as_sbWorkspaceShort',
    badgeKey: 'as_sbRecommendedBadge',
    tone: 'mint',
    hintKey: 'as_sbWorkspaceHint',
  },
  {
    id: 'danger-full-access',
    labelKey: 'as_sbFullAccess',
    shortKey: 'as_sbFullAccessShort',
    tone: 'amber',
    hintKey: 'as_sbFullAccessHint',
  },
]

type EffortTier = 'auto' | 'low' | 'mid' | 'high' | 'max'

type EffortMeta = {
  labelKey?: AssistantMessageKey
  shortKey?: AssistantMessageKey
  fallback?: string
  hintKey: AssistantMessageKey
  level: number
  tier: EffortTier
  fillPct: number
}

const EFFORT_META: Record<string, EffortMeta> = {
  '': {
    labelKey: 'as_effAuto',
    shortKey: 'as_effAutoShort',
    hintKey: 'as_effAutoHint',
    level: 0,
    tier: 'auto',
    fillPct: 48,
  },
  minimal: {
    labelKey: 'as_effMinimal',
    shortKey: 'as_effMinimalShort',
    hintKey: 'as_effMinimalHint',
    level: 1,
    tier: 'low',
    fillPct: 18,
  },
  low: {
    labelKey: 'as_effLow',
    shortKey: 'as_effLowShort',
    hintKey: 'as_effLowHint',
    level: 1,
    tier: 'low',
    fillPct: 34,
  },
  medium: {
    labelKey: 'as_effMedium',
    shortKey: 'as_effMediumShort',
    hintKey: 'as_effMediumHint',
    level: 2,
    tier: 'mid',
    fillPct: 58,
  },
  high: {
    labelKey: 'as_effHigh',
    shortKey: 'as_effHighShort',
    hintKey: 'as_effHighHint',
    level: 3,
    tier: 'high',
    fillPct: 82,
  },
  xhigh: {
    labelKey: 'as_effXhigh',
    shortKey: 'as_effXhighShort',
    hintKey: 'as_effXhighHint',
    level: 4,
    tier: 'max',
    fillPct: 100,
  },
  max: {
    labelKey: 'as_effMax',
    shortKey: 'as_effMaxShort',
    hintKey: 'as_effMaxHint',
    level: 4,
    tier: 'max',
    fillPct: 100,
  },
  ultra: {
    labelKey: 'as_effUltra',
    shortKey: 'as_effUltraShort',
    hintKey: 'as_effUltraHint',
    level: 4,
    tier: 'max',
    fillPct: 100,
  },
  persistent: {
    labelKey: 'as_effPersistent',
    shortKey: 'as_effPersistentShort',
    hintKey: 'as_effPersistentHint',
    level: 4,
    tier: 'max',
    fillPct: 100,
  },
}

function effortMeta(effort: string): EffortMeta {
  const key = effort.toLowerCase()
  return (
    EFFORT_META[key] || {
      labelKey: effort ? undefined : 'as_effAuto',
      shortKey: effort ? undefined : 'as_effAutoShort',
      fallback: effort || undefined,
      hintKey: 'as_effCustomHint',
      level: 3,
      tier: 'high',
      fillPct: 78,
    }
  )
}

function effortLabel(meta: EffortMeta, t: Translate): string {
  return meta.labelKey ? t(meta.labelKey) : meta.fallback || t('as_effAuto')
}

function effortShortLabel(meta: EffortMeta, t: Translate): string {
  return meta.shortKey ? t(meta.shortKey) : meta.fallback || t('as_effAutoShort')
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
  const { t } = useI18n()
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
        text: t('as_onboardPromptCopied'),
      })
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopiedPrompt(false), 3500)
    })
  }

  const autoDetect = () =>
    gate('config', t('as_onboardGateConnect'), () => {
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
            text: t('as_onboardAutoSuccess', {
              version: next.codex?.version ? ' v' + next.codex.version : '',
            }),
          })
          onSaved()
        })
        .catch((err: unknown) =>
          setFeedback({
            ok: false,
            text: err instanceof Error ? err.message : t('as_onboardAutoFail'),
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
        <h2>{t('as_guestTitle')}</h2>
        <p>{t('as_guestDesc')}</p>
      </div>
    )
  }

  return (
    <div className="ai-hello ai-hello-setup ai-codex-onboard">
      <span className="ai-hello-mark">
        <BohemiaMark size={46} />
      </span>
      <h2>{t('as_onboardTitle')}</h2>
      <p>{t('as_onboardDesc')}</p>

      {remoteReadyTargets.length > 0 && (
        <div className="ai-remote-banner" role="region" aria-label={t('as_onboardRemoteAria')}>
          <div className="ai-remote-banner-h">
            <i className="ai-w-dot is-up" aria-hidden="true" />
            <span>{t('as_onboardRemoteBanner', { count: remoteReadyTargets.length })}</span>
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

      <ol className="ai-codex-steps" aria-label={t('as_onboardStepsAria')}>
        <li data-done={codex?.installed || undefined}>
          <b>{t('as_setLocalCodexTitle')}</b>
          <span>
            {codex?.installed
              ? t('as_onboardStepDetected', { version: codex.version ? ' v' + codex.version : '' })
              : t('as_onboardStepWaitingCli')}
          </span>
        </li>
        <li data-done={codex?.loggedIn || undefined}>
          <b>{t('as_onboardStepLoginTitle')}</b>
          <span>
            {codex?.loggedIn ? codex.account || t('as_onboardStepSignedIn') : t('as_onboardStepWaitingLogin')}
          </span>
        </li>
        <li data-done={codex?.connected || undefined} data-waiting={!codex?.connected || undefined}>
          <b>{t('as_onboardStepBindTitle')}</b>
          <span>{codex?.connected ? t('as_onboardStepBound') : t('as_onboardStepListening')}</span>
        </li>
      </ol>

      <div className="ai-codex-hero" role="region" aria-label={t('as_onboardHeroAria')}>
        <div className="ai-codex-hero-head">
          <span className="ai-codex-badge">
            <Glyph name="sparkle" size={12} />
            {t('as_onboardHeroBadge')}
          </span>
          <button
            type="button"
            className="ai-codex-peek"
            aria-expanded={showPrompt}
            onClick={() => setShowPrompt((v) => !v)}
          >
            {showPrompt ? t('as_setHidePrompt') : t('as_onboardViewPrompt')}
          </button>
        </div>

        <p className="ai-codex-hero-desc">{t('as_onboardHeroDesc')}</p>

        {showPrompt && (
          <pre className="ai-codex-prompt-box">{codex?.connectPrompt || status.setup}</pre>
        )}

        <div className="ai-codex-actions">
          <button type="button" className="ai-qs-submit ai-codex-copy-btn" onClick={copyPrompt}>
            <Glyph name={copiedPrompt ? 'check' : 'copy'} size={15} />
            <span>{copiedPrompt ? t('as_onboardCopiedBtn') : t('as_onboardCopyPromptBtn')}</span>
          </button>

          <button
            type="button"
            className="ai-codex-auto-btn"
            disabled={detecting}
            onClick={autoDetect}
          >
            <Glyph name="bolt" size={14} />
            <span>{detecting ? t('as_setDetecting') : t('as_onboardAutoBtn')}</span>
          </button>
        </div>

        {feedback && (
          <p className={feedback.ok ? 'lm-ai-ok' : 'lm-error'} role={feedback.ok ? 'status' : 'alert'}>
            {feedback.text}
          </p>
        )}
      </div>

      <p className="ai-codex-opt-note">{t('as_onboardOptNote')}</p>

      <div className="ai-codex-more">
        <button
          type="button"
          className="ai-qs-toggle"
          aria-expanded={showManual}
          onClick={() => setShowManual((v) => !v)}
        >
          <Glyph name="chevron" size={12} />
          <span>{t('as_onboardManualToggle')}</span>
        </button>
        {showManual && (
          <div className="ai-codex-manual">
            <CopyBox text={codex?.connectCommand || status.setup} />
            <a className="ai-resume is-subtle" href="#/settings/assistant" onClick={close}>
              <Icon name="settings" size={15} />
              <span className="ai-resume-t">
                <b>{t('as_onboardGoSettings')}</b>
              </span>
              <small>{t('as_onboardGoSettingsHint')}</small>
            </a>
          </div>
        )}
      </div>
    </div>
  )
}

function when(at: number, lang: Lang, t: Translate) {
  const locale = getLocaleOption(lang).intlLocale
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
  t: Translate,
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
          label: t('as_thisPc'),
          isLocal: true,
          ready: !!localTarget?.codexReady,
          items: [],
        }
      } else {
        const matched = targets.find((target) => target.id === devId)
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
  const groups = useMemo(
    () => groupChatsByDevice(chats, targets, activeDeviceId, t),
    [chats, targets, activeDeviceId, t],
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
  const { lang: uiLang, t } = useI18n()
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
          <span className="ai-code-lang">{displayCodeLang(lang, uiLang)}</span>
          {filename && (
            <span className="ai-code-file" title={filename}>
              {filename}
            </span>
          )}
          {lines.length > 1 && (
            <span className="ai-code-lines">{t('as_tlLinesShort', { count: lines.length })}</span>
          )}
        </div>
        <div className="ai-code-head-r">
          {lines.length > 1 && (
            <button
              type="button"
              className={`ai-code-ctl${showLineNums ? ' is-on' : ''}`}
              aria-pressed={showLineNums}
              title={t('as_tlToggleLineNums')}
              onClick={() => setShowLineNums((v) => !v)}
            >
              #
            </button>
          )}
          <button
            type="button"
            className={`ai-code-ctl${wrap ? ' is-on' : ''}`}
            aria-pressed={wrap}
            title={t('as_tlToggleWrap')}
            onClick={() => setWrap((v) => !v)}
          >
            {t('as_wrap')}
          </button>
          {isTall && (
            <button
              type="button"
              className="ai-code-ctl"
              onClick={() => setCollapsed((v) => !v)}
            >
              {collapsed ? t('as_expand') : t('as_collapse')}
            </button>
          )}
          <button
            type="button"
            className={`ai-code-copy${copied ? ' is-copied' : ''}`}
            aria-label={t('as_codeCopyAria')}
            onClick={onCopy}
          >
            <Glyph name={copied ? 'check' : 'copy'} size={11} />
            <span>{copied ? t('as_copied') : t('as_copy')}</span>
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
                  ? rowTokens.map((tok, ti) =>
                      !tok.type ? (
                        <span key={ti}>{tok.text}</span>
                      ) : (
                        <span key={ti} className={`ai-syn-${tok.type}`}>
                          {tok.text}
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
          {t('as_codeShowAllLines', { count: lines.length })}
        </button>
      )}
    </div>
  )
}

const MarkdownLiveContext = createContext(false)

function MarkdownTable({ children }: { children?: ReactNode }) {
  const { t } = useI18n()
  const live = useContext(MarkdownLiveContext)
  const tableRef = useRef<HTMLTableElement>(null)
  const [copied, setCopied] = useState<'' | 'csv' | 'md'>('')
  const [meta, setMeta] = useState({ rows: 0, cols: 0 })

  useEffect(() => {
    if (live) return
    const measure = () => {
      const tbl = tableRef.current
      if (!tbl) return
      const headCols = tbl.querySelectorAll('thead th').length
      const bodyRows = tbl.querySelectorAll('tbody tr').length
      setMeta((prev) => (prev.rows === bodyRows && prev.cols === headCols ? prev : { rows: bodyRows, cols: headCols }))
    }
    if (typeof requestAnimationFrame === 'function') {
      const raf = requestAnimationFrame(measure)
      return () => cancelAnimationFrame(raf)
    }
    measure()
  }, [children, live])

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
      <div className="ai-md-table-acts" aria-label={t('as_tableExportAria')}>
        {meta.rows > 0 && (
          <span className="ai-md-table-meta">
            {meta.rows}×{meta.cols || 1}
          </span>
        )}
        <button type="button" onClick={() => exportTable('csv')}>
          {copied === 'csv' ? t('as_copied') : 'CSV'}
        </button>
        <button type="button" onClick={() => exportTable('md')}>
          {copied === 'md' ? t('as_copied') : 'MD'}
        </button>
      </div>
      <div className="table-wrap">
        <table ref={tableRef}>{children}</table>
      </div>
    </div>
  )
}

const CALLOUT_LABELS: Record<string, { labelKey: AssistantMessageKey; glyph: GlyphName }> = {
  note: { labelKey: 'as_calloutNote', glyph: 'doc' },
  tip: { labelKey: 'as_calloutTip', glyph: 'sparkle' },
  important: { labelKey: 'as_calloutImportant', glyph: 'bolt' },
  warning: { labelKey: 'as_calloutWarning', glyph: 'bell' },
  caution: { labelKey: 'as_calloutCaution', glyph: 'lock' },
}

function CalloutBlockquote({ children }: { children?: ReactNode }) {
  const { t } = useI18n()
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
        <b>{t(meta.labelKey)}</b>
      </div>
      {stripped && <p className="ai-callout-b">{stripped}</p>}
    </div>
  )
}

function makeMarkdownComponents(
  deviceId?: string,
  liveHash?: string,
  lang: Lang = 'zh',
): Components {
  return {
    a: ({ href, children }) => {
      const inside = typeof href === 'string' && href.startsWith('#/')
      const safe = inside || (typeof href === 'string' && /^https?:\/\//.test(href))
      const resolved = inside ? resolveWidgetHref(href, deviceId) || href : href
      if (!safe) return <span>{children}</span>
      if (inside && resolved) {
        const linkMeta = resolveInternalLinkMeta(resolved, lang)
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

const REF_LINK_OR_FOOTNOTE_RE = /(?:^|\n) {0,3}\[[^\]]+\]:|\[\^[^\]]+\]/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/
const INDENTED_CONTINUATION_RE = /^(?: {2,}|\t)/
const ORDERED_LIST_ITEM_RE = /^ {0,3}\d+[.)]\s/
const UNORDERED_LIST_ITEM_RE = /^ {0,3}[-*+]\s/
const THEMATIC_BREAK_RE = /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/

function isMarkdownListContinuation(current: string[], nextLine: string): boolean {
  if (INDENTED_CONTINUATION_RE.test(nextLine)) return true
  if (THEMATIC_BREAK_RE.test(nextLine)) return false
  if (ORDERED_LIST_ITEM_RE.test(nextLine)) {
    return current.some((line) => ORDERED_LIST_ITEM_RE.test(line))
  }
  if (UNORDERED_LIST_ITEM_RE.test(nextLine)) {
    return current.some((line) => UNORDERED_LIST_ITEM_RE.test(line))
  }
  return false
}

/*
 * Splits live streaming Markdown into immutable settled blocks and a single trailing open block.
 * Respects fenced code blocks (``` / ~~~), GFM tables, ordered lists, and indented continuations
 * so settled paragraphs/code/tables stay memoized across 32ms streaming deltas.
 */
export function splitStreamingMarkdownBlocks(text: string): { settled: string[]; tail: string } {
  if (!text || text.indexOf('\n\n') === -1 && text.indexOf('\r\n\r\n') === -1) {
    return { settled: [], tail: text }
  }
  if (REF_LINK_OR_FOOTNOTE_RE.test(text)) {
    return { settled: [], tail: text }
  }
  const normalized = text.includes('\r') ? text.replace(/\r\n/g, '\n') : text
  const lines = normalized.split('\n')
  const settled: string[] = []
  let current: string[] = []
  let fenceChar = ''
  let fenceLen = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trim()

    if (fenceChar) {
      current.push(line)
      const closeMatch = FENCE_OPEN_RE.exec(line)
      if (
        closeMatch &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen &&
        line.slice(closeMatch[0].length).trim() === ''
      ) {
        fenceChar = ''
        fenceLen = 0
      }
      continue
    }

    const openMatch = FENCE_OPEN_RE.exec(line)
    if (openMatch) {
      const marker = openMatch[1]
      const info = line.slice(openMatch[0].length)
      // Backtick info strings cannot contain backticks per CommonMark.
      if (marker[0] !== '`' || !info.includes('`')) {
        fenceChar = marker[0]
        fenceLen = marker.length
      }
      current.push(line)
      continue
    }

    if (trimmed === '') {
      // Find next non-blank line to decide if the current block is completely settled.
      let nextIdx = i + 1
      while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx++
      if (nextIdx >= lines.length) {
        current.push(line)
        continue
      }
      const nextLine = lines[nextIdx]
      const hasContent = current.some((l) => l.trim() !== '')
      if (hasContent && !isMarkdownListContinuation(current, nextLine)) {
        settled.push(current.join('\n'))
        current = []
        i = nextIdx - 1
        continue
      }
      current.push(line)
      continue
    }

    current.push(line)
  }

  return { settled, tail: current.join('\n') }
}

const MemoMarkdownBlock = memo(function MemoMarkdownBlock({
  content,
  components,
}: {
  content: string
  components: Components
}) {
  return (
    <ReactMarkdown remarkPlugins={plugins} skipHtml components={components}>
      {content}
    </ReactMarkdown>
  )
})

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
  // Keep components object identity invariant across live -> done so mounted CodeBlock/table nodes never remount.
  const components = useMemo(
    () => makeMarkdownComponents(deviceId, liveHash, lang),
    [deviceId, liveHash, lang],
  )
  // Keep block structure stable across live -> done transitions so settled blocks never unmount/re-parse on completion.
  const split = useMemo(() => splitStreamingMarkdownBlocks(text), [text])
  const tailContent = useMemo(
    () => (live && split.tail ? stabilizeStreamingMarkdown(split.tail) : split.tail),
    [split.tail, live],
  )

  return (
    <>
      {split.settled.map((block, idx) => (
        <MemoMarkdownBlock key={idx} content={block} components={components} />
      ))}
      {tailContent && (
        <MarkdownLiveContext.Provider value={!!live}>
          <MemoMarkdownBlock key={split.settled.length} content={tailContent} components={components} />
        </MarkdownLiveContext.Provider>
      )}
    </>
  )
})

const EMPTY_SUPERSEDED = new Set<string>()

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const v of a) {
    if (!b.has(v)) return false
  }
  return true
}

/*
 * Computes per-turn superseded widget sets while preserving Set object identity across ticks
 * whenever a turn's superseded set has not changed, allowing memo(TurnSection) to skip historical turns.
 */
export function computeStableSupersededByTurn(
  turns: readonly Turn[],
  prevSets: readonly Set<string>[],
): Set<string>[] {
  const seenLater = new Set<string>()
  const result: Set<string>[] = new Array(turns.length)
  for (let i = turns.length - 1; i >= 0; i--) {
    if (seenLater.size === 0) {
      result[i] = EMPTY_SUPERSEDED
    } else {
      const prev = prevSets[i]
      result[i] = prev && setsEqual(prev, seenLater) ? prev : new Set(seenLater)
    }
    for (const item of turns[i].items) {
      if (item.kind === 'widget' && item.widget.kind !== 'receipt') {
        seenLater.add(item.widget.kind)
      }
    }
  }
  return result
}

let cachedFieldSizingSupport: boolean | null = null
function supportsFieldSizing(): boolean {
  if (cachedFieldSizingSupport !== null) return cachedFieldSizingSupport
  cachedFieldSizingSupport =
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content')
  return cachedFieldSizingSupport
}

function countNewlines(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++
  }
  return count
}

function clock(at: number, lang: Lang) {
  if (!at) return ''
  return new Date(at).toLocaleTimeString(getLocaleOption(lang).intlLocale, {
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
  onAnswerQuestion,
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
  onAnswerQuestion: (questionId: string, answers: Record<string, string[]>, cancel?: boolean) => void
  onContinue: () => void
  onRetry: (index: number, question: string) => void
  onCopy: (index: number, text: string) => void
}) {
  const { lang, t } = useI18n()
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
  const { pendingQuestions, answeredQuestions } = useMemo(() => {
    const pending: NonNullable<Turn['questions']> = []
    const answered: NonNullable<Turn['questions']> = []
    for (const q of turn.questions || []) {
      if (q.state === 'waiting' || q.state === 'sending') pending.push(q)
      else answered.push(q)
    }
    return { pendingQuestions: pending, answeredQuestions: answered }
  }, [turn.questions])
  const classifiedErr = useMemo(() => {
    if (!turn.error) return null
    const kind = classifyTurnError(turn.error, t('aiStopped'))
    const map: Record<string, { title: string; hint?: string; showSettings?: boolean }> = {
      stopped: { title: t('as_errStoppedTitle') },
      codex_host_missing: {
        title: t('as_errCodexHostTitle'),
        hint: t('as_errCodexHostHint'),
        showSettings: true,
      },
      codex_login: {
        title: t('as_errCodexLoginTitle'),
        hint: t('as_errCodexLoginHint'),
        showSettings: true,
      },
      codex_setup: {
        title: t('as_errCodexSetupTitle'),
        hint: t('as_errCodexSetupHint'),
        showSettings: true,
      },
      guest: {
        title: t('as_errGuestTitle'),
      },
      remote_offline: {
        title: t('as_errRemoteOfflineTitle'),
        hint: t('as_errRemoteOfflineHint'),
      },
      timeout: {
        title: t('as_errTimeoutTitle'),
        hint: t('as_errTimeoutHint'),
      },
      rate_limit: {
        title: t('as_errRateLimitTitle'),
        hint: t('as_errRateLimitHint'),
      },
      network: {
        title: t('as_errNetworkTitle'),
        hint: t('as_errNetworkHint'),
      },
      generic: {
        title: t('as_errGenericTitle'),
      },
    }
    return { kind, ...(map[kind] || map.generic) }
  }, [turn.error, t])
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
              {promptExpanded ? t('as_promptShowLess') : t('as_promptShowFull')}
            </button>
          )}
          <div className="ai-q-acts" aria-label={t('as_promptActionsAria')}>
            <button
              type="button"
              className="ai-q-act"
              title={copiedPrompt ? t('as_copied') : t('as_copyPrompt')}
              aria-label={t('as_copyPrompt')}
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
              title={t('as_editResend')}
              aria-label={t('as_editResend')}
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
        {answeredQuestions.length > 0 && (
          <div className="ai-qcard-done-stack">
            {answeredQuestions.map((q) => (
              <AnsweredQuestionCard key={q.id} question={q} />
            ))}
          </div>
        )}
        {pendingQuestions.map((q, qIdx) => (
          <QuestionCard
            key={q.id}
            question={q}
            index={qIdx}
            totalPending={pendingQuestions.length}
            onSubmit={(answers, cancel) => onAnswerQuestion(q.id, answers, cancel)}
          />
        ))}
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
                <span>{t('as_continuedBelow')}</span>
                <span className="ai-continued-rule" aria-hidden="true" />
              </div>
            ) : null
          ) : (
            <div className="ai-stopped-bar">
              <span className="ai-stopped-dot" aria-hidden="true" />
              <span>{turn.answer ? t('as_stoppedEarly') : t('as_stoppedRun')}</span>
              {last && !busy && (
                <div className="ai-stopped-acts">
                  <button type="button" onClick={onContinue}>
                    {t('as_continue')}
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
                  {t('as_settingsLink')}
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
                {copiedMode === 'err' ? t('as_copied') : t('as_copy')}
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
                  title={copied ? t('copied') : t('as_copyMarkdown')}
                  aria-label={t('aiCopyAnswer')}
                  onClick={() => onCopy(index, turn.answer)}
                >
                  <Icon name={copied ? 'check' : 'copy'} size={15} />
                </button>
                <button
                  type="button"
                  className="ai-act-pill"
                  title={t('as_copyPlainTitle')}
                  onClick={() => {
                    void copyText(stripMarkdownToPlainText(turn.answer)).then((ok) => {
                      if (ok) flashMode('plain')
                    })
                  }}
                >
                  {copiedMode === 'plain' ? t('as_copied') : t('as_copyPlainLabel')}
                </button>
                <button
                  type="button"
                  className="ai-act-pill"
                  title={t('as_copyTurnTitle')}
                  onClick={() => {
                    void copyText(formatTurnAsMarkdown(turn, lang)).then((ok) => {
                      if (ok) flashMode('full')
                    })
                  }}
                >
                  {copiedMode === 'full' ? t('as_copied') : t('as_copyTurnLabel')}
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
  const deferredThreadQuery = useDeferredValue(threadQuery)
  const [exportedChat, setExportedChat] = useState(false)
  const [openMenu, setOpenMenu] = useState<'' | 'device' | 'model' | 'effort' | 'sandbox' | 'mobile_opts'>('')
  const [modelQuery, setModelQuery] = useState('')
  const deferredModelQuery = useDeferredValue(modelQuery)
  const [slashIdx, setSlashIdx] = useState(0)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const inputMetricsRef = useRef({ len: 0, lines: 0, height: 0 })
  const supersededCacheRef = useRef<Set<string>[]>([])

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
      if (isIMEEvent(e) || e.defaultPrevented) return
      if (e.key === 'Escape') {
        const isMobileSheet =
          !isPage &&
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(max-width: 820px)').matches
        const higherSelector = isMobileSheet
          ? 'dialog[open], [role="dialog"][aria-modal="true"], .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .lm-overlay, .lm-admin, .lm-gate, .palette-backdrop, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop'
          : 'dialog[open], [role="dialog"][aria-modal="true"], .el-studio, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .lm-overlay, .lm-admin, .lm-gate, .palette-backdrop, .lm-app[data-drawer="open"], .lm-nc-panel, .lm-bdisp-pop, .lm-mb-menu, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop'
        if (document.querySelector(higherSelector)) {
          return
        }
        e.preventDefault()
        e.stopPropagation()
        setOpenMenu('')
        if (!isCoarsePointer()) field.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('mousedown', onDown)
    document.addEventListener('focusin', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('mousedown', onDown)
      document.removeEventListener('focusin', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openMenu, isPage])

  // Build available target devices (local first + all cloud peers reported by backend).
  const targets: AssistantTarget[] = useMemo(() => {
    const val = status.value
    if (!val) return []
    if (val.targets && val.targets.length > 0) return val.targets
    return [
      {
        id: '',
        name: t('as_thisComputer'),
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
  }, [status.value, t])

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
    () => groupChatsByDevice(chats, targets, deviceId, t),
    [chats, targets, deviceId, t],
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
    if (!canChat || openMenu || slashDismissed || !input.startsWith('/') || /\s/.test(input)) return []
    const needle = input.toLowerCase()
    return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(needle))
  }, [canChat, openMenu, slashDismissed, input])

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
    if (supportsFieldSizing()) return
    const element = field.current
    if (!element) return
    const prev = inputMetricsRef.current
    const len = input.length
    const lines = countNewlines(input)
    if (len === 0) {
      if (prev.height !== 0 || element.style.height) element.style.height = ''
      inputMetricsRef.current = { len: 0, lines: 0, height: 0 }
      return
    }
    const shrinking = len < prev.len || lines < prev.lines
    if (shrinking) {
      // Only force a shrink-measurement pass when text length or line count decreased.
      element.style.height = 'auto'
    }
    const nextHeight = Math.min(132, element.scrollHeight)
    if (nextHeight !== prev.height || shrinking) {
      element.style.height = nextHeight + 'px'
    }
    inputMetricsRef.current = { len, lines, height: nextHeight }
  }, [input])

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented || event.key !== 'Escape') return
      const isMobileSheet =
        !isPage &&
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 820px)').matches
      const higherSelector = isMobileSheet
        ? 'dialog[open], [role="dialog"][aria-modal="true"], .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .lm-overlay, .lm-admin, .lm-gate, .palette-backdrop, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop'
        : 'dialog[open], [role="dialog"][aria-modal="true"], .el-studio, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .lm-overlay, .lm-admin, .lm-gate, .palette-backdrop, .lm-app[data-drawer="open"], .lm-nc-panel, .lm-bdisp-pop, .lm-mb-menu, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop'
      if (document.querySelector(higherSelector)) {
        return
      }
      if (openMenu) {
        event.preventDefault()
        event.stopPropagation()
        setOpenMenu('')
        return
      }
      if (slashMatches.length > 0) {
        event.preventDefault()
        event.stopPropagation()
        setSlashDismissed(true)
        return
      }
      if (history) {
        event.preventDefault()
        event.stopPropagation()
        setHistory(false)
        return
      }
      if (wsSideOpen) {
        event.preventDefault()
        event.stopPropagation()
        setWsSideOpen(false)
        return
      }
      if (document.querySelector('.ai-tel-pop')) {
        return
      }
      if (!isPage && (!isDock || isMobileSheet) && !busy) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [isPage, isDock, busy, slashMatches.length, openMenu, history, wsSideOpen, close])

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
        question = t(exactSlash.promptKey)
      }
      setSlashDismissed(false)
      setInput('')
      setOpenMenu('')
      void sendAssistantMessage(api, question, { ...sendOpts, earlier })
    },
    [api, sendOpts, t],
  )

  const submit = (later: boolean) => {
    const text = input.trim()
    if (!text) return
    if (!busy) return send(text)
    setSlashDismissed(false)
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

  const handleAnswerQuestion = useCallback(
    (questionId: string, answers: Record<string, string[]>, cancel?: boolean) => {
      void answerAssistantQuestion(api, questionId, answers, cancel)
    },
    [api],
  )

  const handleContinueTurn = useCallback(() => {
    send(t('as_continue'))
  }, [send, t])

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
    const md = formatConversationAsMarkdown(turns, title, lang)
    void copyText(md).then((ok) => {
      if (!ok) return
      setExportedChat(true)
      setTimeout(() => setExportedChat(false), 1600)
    })
  }, [turns, t, lang])

  const filteredTurns = useMemo(() => {
    const q = deferredThreadQuery.trim().toLowerCase()
    if (!q) return turns.map((turn, index) => ({ turn, index }))
    return turns
      .map((turn, index) => ({ turn, index }))
      .filter(({ turn }) => {
        if (turn.question.toLowerCase().includes(q)) return true
        if (turn.answer.toLowerCase().includes(q)) return true
        if (
          (turn.questions || []).some(
            (uq) =>
              (uq.title || '').toLowerCase().includes(q) ||
              uq.questions.some((p) => `${p.header || ''} ${p.question}`.toLowerCase().includes(q)),
          )
        ) {
          return true
        }
        return turn.items.some((item) => {
          if (item.kind === 'tool') return `${item.name} ${item.label} ${item.detail || ''}`.toLowerCase().includes(q)
          if (item.kind === 'command') return `${item.command} ${item.output || ''}`.toLowerCase().includes(q)
          if (item.kind === 'reasoning' || item.kind === 'commentary') return item.text.toLowerCase().includes(q)
          return false
        })
      })
  }, [turns, deferredThreadQuery])

  const filteredCatalog = useMemo(() => {
    const q = deferredModelQuery.trim().toLowerCase()
    if (!q) return catalog
    return catalog.filter(
      (m) => m.id.toLowerCase().includes(q) || (m.displayName || '').toLowerCase().includes(q),
    )
  }, [catalog, deferredModelQuery])

  const remoteStarters = useMemo(() => {
    if (!isRemoteTarget || !activeTarget) return null
    const host = activeTarget.name
    return [
      { kind: t('as_remoteStarterHealthKind'), tone: 'sky', text: t('as_remoteStarterHealthText', { host }) },
      { kind: t('as_remoteStarterProcsKind'), tone: 'mint', text: t('as_remoteStarterProcsText', { host }) },
      { kind: t('as_remoteStarterAlertsKind'), tone: 'rose', text: t('as_remoteStarterAlertsText', { host }) },
      { kind: t('as_remoteStarterDevicesKind'), tone: 'yellow', text: t('as_remoteStarterDevicesText', { host }) },
    ]
  }, [isRemoteTarget, activeTarget, t])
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
    const next = computeStableSupersededByTurn(turns, supersededCacheRef.current)
    supersededCacheRef.current = next
    return next
  }, [turns])

  const codexVerTag = activeTarget?.codexVersion ? `v${activeTarget.codexVersion.replace(/^v/i, '')}` : ''
  const subtitle = status.value
    ? canChat
      ? isRemoteTarget
        ? t('as_subRemote', { name: activeTarget?.name || '' })
        : isPage
          ? `Codex${codexVerTag ? ' ' + codexVerTag : ''} · ${activeModel || t('as_subDefaultModel')}`
          : `Codex${codexVerTag ? ' ' + codexVerTag : ' CLI'}`
      : guest
        ? t('bohemiaReadOnly')
        : isRemoteTarget
          ? `${activeTarget?.name} · ${activeTarget?.problem || t('as_subUnavailable')}`
          : t('as_subLocalNotConnected')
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
      aria-label={t('as_chooseDeviceAria')}
    >
      <div className="ai-pop-head">
        <b>{t('as_targetDeviceHead')}</b>
        <small>{selectableTargets.length}</small>
      </div>
      <div className="ai-pop-list">
        {selectableTargets.map((target) => {
          const selected = activeTarget?.id === target.id
          const stateText = target.codexReady
            ? t('as_setTargetCodexReady', { model: target.model ? ` · ${target.model}` : '' })
            : target.online
              ? target.problem || t('as_targetCodexNotConnected')
              : t('as_offline')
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
                  {target.local && <em className="ai-pop-tag">{t('as_thisDevice')}</em>}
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
          title={t('as_switchDeviceTitle')}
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
            {activeTarget?.local ? t('as_localShort') : activeTarget?.name || t('as_selectDevice')}
          </span>
          <Glyph name="chevron" size={10} className="ai-dock-chev" />
        </button>
        {openMenu === 'device' && renderDevicePickerMenu('head')}
      </div>
    ) : null

  const streamContent = (
    <>
      {threadSearchOpen && turns.length > 0 && (
        <div className="ai-thread-search" role="search" aria-label={t('as_searchConvAria')}>
          <Glyph name="search" size={12} />
          <input
            type="search"
            value={threadQuery}
            onChange={(e) => setThreadQuery(e.target.value)}
            placeholder={t('as_searchConvPlaceholder')}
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
            aria-label={t('as_closeSearchAria')}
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
                <h2>{t('as_remoteNotReadyTitle', { name: activeTarget?.name || '' })}</h2>
                <p>{activeTarget?.problem || t('as_remoteNotReadyDesc')}</p>
                <div className="ai-remote-banner-list" style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="ai-remote-quick-btn"
                    onClick={() => handleSelectDevice(targets[0])}
                  >
                    <Glyph name="computer" size={13} />
                    <b>{t('as_backToThisPc')}</b>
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
                <h2>{t('as_androidConnectTitle')}</h2>
                <p>{t('as_androidConnectDesc')}</p>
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
                      {t('as_cloudSyncSettingsBtn')}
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
                    ? t('as_remoteHelloMobileTitle', { name: activeTarget?.name || '' })
                    : t('as_remoteHelloTitle', { name: activeTarget?.name || '' })
                  : t('aiHelloTitle')}
              </h2>
              <p>
                {isRemoteTarget
                  ? isMobile
                    ? t('as_remoteHelloMobileDesc', { name: activeTarget?.name || '' })
                    : t('as_remoteHelloDesc', { name: activeTarget?.name || '' })
                  : t('as_localHelloDesc')}
              </p>
              {isMobile && (
                <button
                  type="button"
                  className={'ai-mob-rec-toggle' + (mobileStartersOpen ? ' is-open' : '')}
                  aria-expanded={mobileStartersOpen}
                  onClick={() => setMobileStartersOpen((value) => !value)}
                >
                  <Glyph name="sparkle" size={13} />
                  <span>{t('as_recommendedPrompts')}</span>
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
              {!isMobile && <p className="ai-note">{t('as_composerTip')}</p>}
            </div>
          ) : filteredTurns.length === 0 ? (
            <div className="ai-thread-empty">
              <Glyph name="search" size={16} />
              <span>{t('as_searchEmpty')}</span>
              <button type="button" onClick={() => setThreadQuery('')}>
                {t('as_clearSearch')}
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
                  onAnswerQuestion={handleAnswerQuestion}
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
            <span>{busy ? t('as_jumpFollowLive') : t('as_jumpToLatest')}</span>
          </button>
        )}
        {queue.length > 0 && (
          <ul className="ai-queue" aria-label={t('aiQueueAria')}>
            {queue.map((item, index) => (
              <li key={index}>
                <em className="ai-queue-tag">{t('as_queueTag')}</em>
                <span>{item}</span>
                <button
                  type="button"
                  className="ai-queue-now"
                  title={t('as_queueSteerTitle')}
                  onClick={() => interjectQueuedAssistantMessage(api, index, sendOpts)}
                >
                  {t('as_queueSteerBtn')}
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
            <div className="ai-slash-pop" role="region" aria-label={t('as_slashMenuTitle')}>
              <div className="ai-slash-head">
                <b>{t('as_slashMenuTitle')}</b>
                <small>{t('as_slashMenuHint')}</small>
              </div>
              <ul className="ai-slash-menu" role="listbox" aria-label={t('as_slashMenuTitle')}>
                {slashMatches.map((item, idx) => (
                  <li key={item.cmd} role="option" aria-selected={idx === slashIdx}>
                    <button
                      type="button"
                      className={idx === slashIdx ? 'is-active' : undefined}
                      onPointerDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setSlashIdx(idx)}
                      onClick={() => send(t(item.promptKey))}
                    >
                      <span className={`ai-slash-ic is-${item.tone}`} aria-hidden="true">
                        <Glyph name={item.glyph} size={13} />
                      </span>
                      <code>{item.cmd}</code>
                      <span>{t(item.labelKey)}</span>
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
                        ? t('as_placeholderMobileBusy')
                        : t('aiPlaceholderBusy')
                      : turns.length
                        ? t('aiPlaceholderFollow')
                        : isRemoteTarget
                          ? t('as_placeholderRemoteFirst', { name: activeTarget?.name || '' })
                          : t('as_placeholderLocalFirst')
                    : guest
                      ? t('as_placeholderGuestOnly')
                      : t('as_placeholderConnectFirst')
                }
                aria-label={t('aiInputAria')}
                onChange={(event) => {
                  setSlashDismissed(false)
                  setInput(event.target.value)
                }}
                onCompositionStart={ime.onCompositionStart}
                onCompositionEnd={ime.onCompositionEnd}
                onKeyDown={(event) => {
                  if (ime.isComposing(event)) return
                  if (slashMatches.length > 0) {
                    if (event.key === 'Escape') {
                      event.preventDefault()
                      event.nativeEvent.stopPropagation()
                      setSlashDismissed(true)
                      return
                    }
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
                        const expanded = t(chosen.promptKey)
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
                          title={t('as_slashBtnTitle')}
                          aria-label={t('as_slashMenuTitle')}
                          onClick={() => {
                            triggerAndroidHaptic('tap')
                            setOpenMenu('')
                            setSlashDismissed(false)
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
                            title={t('as_chooseModelTitle')}
                            onClick={() => {
                              triggerAndroidHaptic('tap')
                              setOpenMenu((m) => (m === 'model' ? '' : 'model'))
                            }}
                          >
                            <ModelSparkIcon size={13} />
                            <span className="ai-dock-model-name">
                              {activeModel || t('as_mobileDefaultModel')}
                            </span>
                          </button>
                          {openMenu === 'model' && (
                            <div className="ai-pop-menu ai-pop-model" role="dialog" aria-label={t('as_chooseModelTitle')}>
                              <div className="ai-pop-head">
                                <span className="ai-pop-head-l">
                                  <ModelSparkIcon size={12} />
                                  <b>{t('as_codexModelHead')}</b>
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
                                    placeholder={t('as_filterModelsPlaceholder')}
                                    aria-label={t('as_filterModelsAria')}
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
                                        <b>{t('as_followDefault')}</b>
                                        <em className="ai-pop-tag">{t('as_autoRecommendedTag')}</em>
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
                                {filteredCatalog.map((m) => {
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
                            title={t('as_mobileOptsTitle')}
                            onClick={() => {
                              triggerAndroidHaptic('tap')
                              setOpenMenu((m) => (m === 'mobile_opts' ? '' : 'mobile_opts'))
                            }}
                          >
                            <EffortMeter effort={activeEffort} size={12} />
                            <span>
                              {effortShortLabel(effortMeta(activeEffort), t)}
                              {' · '}
                              {t(currentSandboxInfo.shortKey)}
                            </span>
                          </button>
                          {openMenu === 'mobile_opts' && (
                            <div
                              className="ai-pop-menu ai-pop-mobile-opts"
                              role="dialog"
                              aria-label={t('as_mobileOptsAria')}
                            >
                              <div className="ai-pop-head">
                                <b>{t('as_sessionOptionsHead')}</b>
                                <button
                                  type="button"
                                  className="ai-pop-done-btn"
                                  onClick={() => setOpenMenu('')}
                                >
                                  {t('as_done')}
                                </button>
                              </div>
                              <div className="ai-mob-sheet-body">
                                <div className="ai-mob-sheet-sec">
                                  <span className="ai-mob-sheet-lbl">{t('as_effortHeading')}</span>
                                  <div className="ai-mob-chip-grid" role="group" aria-label={t('as_effortHeading')}>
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
                                          <span>{effortShortLabel(meta, t)}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                </div>

                                <div className="ai-mob-sheet-sec">
                                  <span className="ai-mob-sheet-lbl">{t('as_permissionHeading')}</span>
                                  <div className="ai-mob-chip-grid" role="group" aria-label={t('as_permissionHeading')}>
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
                                          <span>{t(opt.shortKey)}</span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                  <small className="ai-mob-sheet-hint">{t(currentSandboxInfo.hintKey)}</small>
                                </div>

                                {selectableTargets.length > 1 && (
                                  <div className="ai-mob-sheet-sec">
                                    <span className="ai-mob-sheet-lbl">{t('as_targetDeviceSec')}</span>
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
                            title={t('as_chooseDeviceAria')}
                            onClick={() => setOpenMenu((m) => (m === 'device' ? '' : 'device'))}
                          >
                            <i
                              className={`ai-ctrl-dot is-${activeTarget?.codexReady ? 'up' : 'off'}`}
                              aria-hidden="true"
                            />
                            <Glyph name="computer" size={12} />
                            <span>{activeTarget?.local ? t('as_thisPc') : activeTarget?.name || t('as_thisPc')}</span>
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
                              title={t('as_chooseModelTitle')}
                              onClick={() => setOpenMenu((m) => (m === 'model' ? '' : 'model'))}
                            >
                              <ModelSparkIcon size={13} />
                              <span className="ai-dock-model-name">
                                {activeModel || t('as_setCodexDefaultModel')}
                              </span>
                              <Glyph name="chevron" size={10} className="ai-dock-chev" />
                            </button>
                            {openMenu === 'model' && (
                              <div className="ai-pop-menu ai-pop-model" role="dialog" aria-label={t('as_chooseModelTitle')}>
                                <div className="ai-pop-head">
                                  <span className="ai-pop-head-l">
                                    <ModelSparkIcon size={12} />
                                    <b>{t('as_codexModelHead')}</b>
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
                                      placeholder={t('as_filterModelsPlaceholder')}
                                      aria-label={t('as_filterModelsAria')}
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
                                          <b>{t('as_followDefault')}</b>
                                          <em className="ai-pop-tag">{t('as_autoRecommendedTag')}</em>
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
                                  {filteredCatalog.map((m) => {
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
                                                <em className="ai-pop-tag">
                                                  {t('as_modelEffortTiers', { count: m.efforts.length })}
                                                </em>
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
                              title={t('as_effortTitleFull')}
                              onClick={() => setOpenMenu((m) => (m === 'effort' ? '' : 'effort'))}
                            >
                              <EffortMeter effort={activeEffort} size={13} />
                              <span>{effortShortLabel(effortMeta(activeEffort), t)}</span>
                              <Glyph name="chevron" size={10} className="ai-dock-chev" />
                            </button>
                            {openMenu === 'effort' && (
                              <div className="ai-pop-menu ai-pop-effort" role="dialog" aria-label={t('as_chooseEffortAria')}>
                                <div className="ai-pop-head">
                                  <span className="ai-pop-head-l">
                                    <EffortMeter effort={activeEffort} size={13} />
                                    <b>{t('as_effortHeading')}</b>
                                  </span>
                                  <small>{t('as_effortDepthLabel')}</small>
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
                                            <b>{effortLabel(meta, t)}</b>
                                            {eff && <code className="ai-pop-code">{eff}</code>}
                                          </span>
                                          <span className="ai-pop-sub">{t(meta.hintKey)}</span>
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
                              title={t('as_sandboxTitle', { label: t(currentSandboxInfo.labelKey) })}
                              onClick={() => setOpenMenu((m) => (m === 'sandbox' ? '' : 'sandbox'))}
                            >
                              <SandboxGlyph mode={activeSandbox} size={12} />
                              <span>{t(currentSandboxInfo.shortKey)}</span>
                              <Glyph name="chevron" size={10} className="ai-dock-chev" />
                            </button>
                            {openMenu === 'sandbox' && (
                              <div className="ai-pop-menu ai-pop-sandbox" role="dialog" aria-label={t('as_sandboxMenuAria')}>
                                <div className="ai-pop-head">
                                  <span className="ai-pop-head-l">
                                    <SandboxGlyph mode={activeSandbox} size={12} />
                                    <b>{t('as_permissionHeading')}</b>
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
                                            <b>{t(opt.labelKey)}</b>
                                            {opt.badgeKey && (
                                              <em className="ai-pop-tag is-mint">{t(opt.badgeKey)}</em>
                                            )}
                                          </span>
                                          <span className="ai-pop-sub">{t(opt.hintKey)}</span>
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
                            title={t('as_slashBtnTitle')}
                            aria-label={t('as_slashMenuTitle')}
                            onClick={() => {
                              setOpenMenu('')
                              setSlashDismissed(false)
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
                    title={t('as_threadLinkedTitle', { id: threadId })}
                  >
                    <i aria-hidden="true" />
                    <span>{t('as_threadLinkedLabel')}</span>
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
                      aria-label={busy ? t('as_steerConvAria') : t('aiSend')}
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
    const ragHint = status.value?.dashscopeKey ? t('as_ragVectorEnabled') : t('as_ragKeywordBuiltIn')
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
                            aria-label={t('as_deleteConvAria')}
                            title={t('as_deleteConvAria')}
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
                        : t('as_connectLocalCodexShort')}
                  </b>
                  <small>
                    {isRemoteTarget
                      ? `${t('as_remoteCodexLabel')} · ${activeModel || 'default'}`
                      : canChat
                        ? `Codex ${status.value?.codex?.version ? 'v' + status.value.codex.version : 'CLI'} · ${ragHint}`
                        : t('as_pastePromptShort')}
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
                    <span>{t('as_dockRightBtn')}</span>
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
                    <span>{t('as_floatModeBtn')}</span>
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
                    title={t('as_searchConvAria')}
                    aria-label={t('as_searchConvAria')}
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
                    title={exportedChat ? t('as_copiedMarkdown') : t('as_exportMarkdownTitle')}
                    aria-label={t('as_exportConvAria')}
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
                  title={t('as_dockRightTitle')}
                  aria-label={t('as_setPlacementDock')}
                  onClick={() => {
                    flushAssistantSession()
                    onSwitchToDock()
                  }}
                >
                  <Glyph name="panelRight" size={14} />
                  <span>{t('as_setPlacementDock')}</span>
                </button>
              )}
              {!isMobile && onSwitchToPanel && (
                <button
                  type="button"
                  className="ai-ws-pill-btn"
                  title={t('as_popupModeTitle')}
                  aria-label={t('as_popupModeBtn')}
                  onClick={() => {
                    flushAssistantSession()
                    onSwitchToPanel()
                  }}
                >
                  <Glyph name="floatWin" size={14} />
                  <span>{t('as_popupModeBtn')}</span>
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
        return t('as_ctxBadgeTakeover')
      case 'inspect':
        return t('as_ctxBadgeInspect')
      case 'diagnose':
        return t('as_ctxBadgeDiagnose')
      case 'navigate':
        return t('as_ctxBadgeNavigate')
      case 'mutate':
        return t('as_ctxBadgeMutate')
      case 'approval':
        return t('as_ctxBadgeApproval')
      case 'completed':
        return t('as_ctxBadgeCompleted')
      default:
        return ''
    }
  })()

  const pageContextBar = !isPage && !isMobile && pageCtx.kind !== 'assistant' && (
    <div
      className={`ai-page-ctx${pageCtx.issueCount > 0 ? ' has-issue' : ''}${pageActivity.scenario !== 'none' ? ' is-editing' : ''}`}
      data-phase={pageActivity.phase}
      data-scenario={pageActivity.scenario}
      aria-label={t('as_pageCtxAria')}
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
            title={t('as_switchTargetDeviceTitle', { name: matchingCloudTarget.name })}
            onClick={() => handleSelectDevice(matchingCloudTarget)}
          >
            {t('as_switchTargetDeviceBtn', { name: matchingCloudTarget.name })}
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
            aria-label={t('as_dockResizeAria')}
            title={t('as_dockResizeTitle')}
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
                        title={t('as_searchConvAria')}
                        aria-label={t('as_searchConvAria')}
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
                        title={exportedChat ? t('as_copiedMarkdown') : t('as_exportMarkdownTitle')}
                        aria-label={t('as_exportConvAria')}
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
                      title={t('as_switchToPopupTitle')}
                      aria-label={t('as_switchToPopupAria')}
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
                    title={t('as_openPageModeTitle')}
                    aria-label={t('as_pageModeAria')}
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
                    title={t('as_hideDockTitle')}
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
                      title={t('as_searchConvAria')}
                      aria-label={t('as_searchConvAria')}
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
                      title={exportedChat ? t('as_copiedMarkdown') : t('as_exportMarkdownTitle')}
                      aria-label={t('as_exportConvAria')}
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
                    title={t('as_dockColumnTitle')}
                    aria-label={t('as_dockColumnAria')}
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
                  title={t('as_openPageModePanelTitle')}
                  aria-label={t('as_pageModeAria')}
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
