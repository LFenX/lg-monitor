/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BohemiaMark } from './bohemia'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import type { Translate } from './i18n'
import {
  dismissPageAura,
  reclaimPageControl,
  stopPageControlRun,
} from './assistant-signals'
import type { PageActivity, PageOperatorTarget } from './assistant-signals'
import { isIMEEvent } from './viewport'

/*
 * Scenario-adaptive AI manipulation aura & ChatGPT Computer-Use style Operator takeover for `.lm-main`.
 *
 * Design principles:
 *   1. Strictly silent (renders null) when `activity.scenario === 'none'` — pure Q&A / unrelated chat
 *      never illuminates or distracts the left pane.
 *   2. Seven distinct scenario visual languages (`inspect`, `diagnose`, `navigate`, `mutate`, `approval`,
 *      `takeover`, `completed`) matched to the real action Bohemia is executing.
 *   3. In `takeover` mode (real interactive workspace tasks), mounts a true input-lock shield over `.lm-main`,
 *      blocks click/scroll/contextmenu with realistic tactile feedback, drives a live virtual AI cursor &
 *      bounding reticle onto real DOM elements inside `#main-content`, and surfaces a ChatGPT Operator-style
 *      control capsule with instant "Take over" / Esc escape and "Stop".
 */

type TargetRect = {
  x: number
  y: number
  w: number
  h: number
  cx: number
  cy: number
  found: boolean
  tagInside: boolean
}

type ClickRipple = {
  id: number
  x: number
  y: number
  kind: 'ai' | 'blocked'
}

const DESTRUCTIVE_TEXT_RE = /\b(delete|remove|drop|destroy|reset|uninstall|wipe|revoke|logout)\b|删除|移除|清空|卸载|重置|退出登录/i

function safeCssEscape(raw: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(raw)
  }
  return raw.replace(/["\\]/g, '\\$&')
}

function isElementVisible(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false
  const rect = el.getBoundingClientRect()
  return rect.width > 4 && rect.height > 4
}

function normalizeNeedle(raw?: string): string {
  return (raw || '').trim().toLowerCase()
}

/* Locate the best real DOM element inside `#main-content` matching Bohemia's current operator target. */
export function resolveOperatorElement(
  main: HTMLElement | null,
  target?: PageOperatorTarget,
): HTMLElement | null {
  if (!main) return null

  const hrefCandidates = [target?.href, target?.route].filter(
    (v): v is string => typeof v === 'string' && v.startsWith('#/'),
  )
  for (const href of hrefCandidates) {
    const exact = main.querySelector<HTMLElement>(`a[href="${safeCssEscape(href)}"]`)
    if (exact) {
      const host =
        (exact.closest('.lm-srv-card, .lm-srv-row, .lm-card, tr, li') as HTMLElement | null) || exact
      if (isElementVisible(host)) return host
    }
    // Partial monitor/board ID match inside href
    const tail = href.split('/').filter(Boolean).pop()
    if (tail && tail.length >= 2) {
      const links = Array.from(main.querySelectorAll<HTMLAnchorElement>('a[href]'))
      const found = links.find((a) => a.getAttribute('href')?.includes(tail))
      if (found) {
        const host =
          (found.closest('.lm-srv-card, .lm-srv-row, .lm-card, tr, li') as HTMLElement | null) || found
        if (isElementVisible(host)) return host
      }
    }
  }

  const needle = normalizeNeedle(target?.target)
  if (needle) {
    // 1. Direct data-id / id / aria-label match
    const byAttr = main.querySelector<HTMLElement>(
      `[data-id="${safeCssEscape(target!.target!)}"], [data-monitor-id="${safeCssEscape(target!.target!)}"], [data-board-id="${safeCssEscape(target!.target!)}"]`,
    )
    if (isElementVisible(byAttr)) return byAttr

    // 2. Match visible cards, rows, headings, tabs, buttons by text content
    const candidates = Array.from(
      main.querySelectorAll<HTMLElement>(
        '.lm-srv-card, .lm-srv-row, .lm-card, [role="tab"], button, a[href], h1, h2, h3, tr',
      ),
    )
    const exactText = candidates.find(
      (el) => isElementVisible(el) && (el.textContent || '').trim().toLowerCase() === needle,
    )
    if (exactText) return exactText

    const partialText = candidates.find(
      (el) => isElementVisible(el) && (el.textContent || '').toLowerCase().includes(needle),
    )
    if (partialText) return partialText
  }

  // Fallback to a real visible landmark currently inside the viewport of #main-content.
  const frameBox = main.parentElement?.getBoundingClientRect()
  const isInFrame = (el: HTMLElement) => {
    if (!isElementVisible(el)) return false
    if (!frameBox) return true
    const r = el.getBoundingClientRect()
    return r.bottom > frameBox.top + 32 && r.top < frameBox.bottom - 96
  }
  const landmarks = Array.from(
    main.querySelectorAll<HTMLElement>('.lm-srv-card, .lm-srv-row, .lm-card, .lm-set-card, .lm-head, h2, h1, section'),
  )
  const visibleLandmark = landmarks.find(isInFrame)
  if (visibleLandmark) return visibleLandmark
  const fallback = landmarks.find(isElementVisible) || main
  return isElementVisible(fallback) ? fallback : null
}

function isSafeAutoClickElement(el: HTMLElement): boolean {
  const tag = el.tagName.toLowerCase()
  const text = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`.trim()
  if (DESTRUCTIVE_TEXT_RE.test(text)) return false
  if (el.classList.contains('danger') || el.classList.contains('is-danger')) return false
  if (tag === 'a') {
    const href = el.getAttribute('href') || ''
    return href.startsWith('#/')
  }
  if (el.getAttribute('role') === 'tab') return true
  if (tag === 'button') {
    const type = (el.getAttribute('type') || 'button').toLowerCase()
    return type === 'button'
  }
  return false
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

function scenarioFallbackLabel(activity: PageActivity, t: Translate): string {
  switch (activity.scenario) {
    case 'takeover':
      return t('as_auraLabelTakeover')
    case 'inspect':
      return t('as_auraLabelInspect')
    case 'diagnose':
      return t('as_auraLabelDiagnose')
    case 'navigate':
      return t('as_auraLabelNavigate')
    case 'mutate':
      return t('as_auraLabelMutate')
    case 'approval':
      return t('as_auraLabelApproval')
    case 'completed':
      return t('as_auraLabelCompleted')
    default:
      return ''
  }
}

function scenarioBadge(
  scenario: PageActivity['scenario'],
  t: Translate,
): { text: string; glyph: 'eye' | 'search' | 'compass' | 'sparkle' | 'lock' | 'check' | 'bolt' } {
  switch (scenario) {
    case 'inspect':
      return { text: t('as_auraBadgeInspect'), glyph: 'eye' }
    case 'diagnose':
      return { text: t('as_auraBadgeDiagnose'), glyph: 'search' }
    case 'navigate':
      return { text: t('as_auraBadgeNavigate'), glyph: 'compass' }
    case 'mutate':
      return { text: t('as_auraBadgeMutate'), glyph: 'sparkle' }
    case 'approval':
      return { text: t('as_auraBadgeApproval'), glyph: 'lock' }
    case 'takeover':
      return { text: t('as_auraBadgeTakeover'), glyph: 'bolt' }
    case 'completed':
      return { text: t('as_auraBadgeCompleted'), glyph: 'check' }
    default:
      return { text: '', glyph: 'sparkle' }
  }
}

export function PageAura({
  activity,
  hidden,
}: {
  activity: PageActivity
  hidden?: boolean
}) {
  const { t } = useI18n()
  const active = !hidden && activity.scenario !== 'none'
  const isTakeover = active && activity.takeover && activity.scenario === 'takeover'

  const frameRef = useRef<HTMLDivElement>(null)
  const [targetRect, setTargetRect] = useState<TargetRect | null>(null)
  const [cursorPressing, setCursorPressing] = useState(false)
  const [ripples, setRipples] = useState<ClickRipple[]>([])
  const [blockedHint, setBlockedHint] = useState(false)
  const [nudgeSeq, setNudgeSeq] = useState(0)
  const [elapsedSec, setElapsedSec] = useState(0)

  const lastBlockedAtRef = useRef(0)
  const lastClickedSeqRef = useRef(0)
  const rippleIdRef = useRef(1)
  const blockedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pressTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(
    () => () => {
      clearTimeout(blockedTimerRef.current)
      clearTimeout(pressTimerRef.current)
    },
    [],
  )

  const spawnRipple = useCallback((x: number, y: number, kind: 'ai' | 'blocked') => {
    const id = rippleIdRef.current++
    setRipples((prev) => [...prev.slice(-4), { id, x, y, kind }])
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id))
    }, 680)
  }, [])

  // Live elapsed timer during takeover / active work
  useEffect(() => {
    if (!isTakeover) {
      setElapsedSec(0)
      return
    }
    const base = activity.startedAt || Date.now()
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - base) / 1000)))
    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [isTakeover, activity.startedAt])

  // Escape key reclaims manual control during takeover once no higher overlay, menu, or Bohemia popup is open.
  useEffect(() => {
    if (!isTakeover) return
    const onKey = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented || event.key !== 'Escape') return
      const mobileBohemia =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 820px)').matches &&
        !!document.querySelector('.ai-dock, .ai-panel')
      if (
        mobileBohemia ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-select-pop, .lm-menu-list, .lm-lang-popover, .lm-me-menu, .lm-nc-panel, .lm-bdisp-pop, .lm-mb-menu, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .el-studio, .lm-app[data-drawer="open"], .ai-pop-menu, .ai-history, .ai-slash-pop, .ai-tel-pop, .ai-workspace[data-side="open"]',
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      reclaimPageControl()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isTakeover])

  // Pulse-highlight any service/board item inside #main-content that Bohemia just modified.
  useEffect(() => {
    if (hidden || !activity.touchedHrefs.length) return
    const main = document.getElementById('main-content')
    if (!main) return
    const matched: HTMLElement[] = []
    for (const href of activity.touchedHrefs) {
      if (!href) continue
      const links = main.querySelectorAll<HTMLAnchorElement>(`a[href="${safeCssEscape(href)}"]`)
      links.forEach((link) => {
        const host =
          (link.closest('.lm-srv-row, .lm-srv-card, .lm-card, tr, li') as HTMLElement | null) || link
        host.classList.add('lm-ai-touched')
        matched.push(host)
      })
    }
    if (!matched.length) return
    const timer = window.setTimeout(() => {
      matched.forEach((el) => el.classList.remove('lm-ai-touched'))
    }, 2400)
    return () => {
      window.clearTimeout(timer)
      matched.forEach((el) => el.classList.remove('lm-ai-touched'))
    }
  }, [activity.mutationSeq, activity.touchedHrefs, hidden])

  // Real DOM targeting & virtual AI cursor positioning during takeover mode.
  useEffect(() => {
    if (!isTakeover) {
      setTargetRect(null)
      return
    }

    let rafId = 0
    // Cache resolved operator target across scroll/resize so scrolling never re-scans all cards with querySelectorAll.
    let cachedTargetEl: HTMLElement | null = null

    const updateTargetRect = (next: TargetRect) => {
      setTargetRect((prev) =>
        prev &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.w === next.w &&
        prev.h === next.h &&
        prev.cx === next.cx &&
        prev.cy === next.cy &&
        prev.found === next.found &&
        prev.tagInside === next.tagInside
          ? prev
          : next,
      )
    }

    const measure = (allowEffects: boolean, forceResolve = false) => {
      const frame = frameRef.current
      if (!frame) return
      const frameRect = frame.getBoundingClientRect()
      if (frameRect.width <= 0 || frameRect.height <= 0) return

      let el = !forceResolve && cachedTargetEl && cachedTargetEl.isConnected ? cachedTargetEl : null
      if (!el) {
        const main = document.getElementById('main-content')
        el = resolveOperatorElement(main, activity.activeTarget)
        cachedTargetEl = el
      }

      if (el && allowEffects && typeof el.scrollIntoView === 'function') {
        try {
          el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        } catch {
          /* jsdom or unsupported option */
        }
      }

      if (el) {
        const r = el.getBoundingClientRect()
        const scrolledOut = r.bottom < frameRect.top + 28 || r.top > frameRect.bottom - 92
        if (scrolledOut) {
          const cx = Math.round(frameRect.width * 0.46)
          const cy = Math.round(Math.min(180, frameRect.height * 0.34))
          updateTargetRect({ x: cx - 72, y: cy - 22, w: 144, h: 44, cx, cy, found: false, tagInside: false })
        } else {
          const relX = r.left - frameRect.left
          const relY = r.top - frameRect.top
          const clampedW = Math.min(Math.max(r.width, 32), Math.max(48, frameRect.width - 24))
          const clampedH = Math.min(Math.max(r.height, 26), Math.max(40, frameRect.height - 110))
          const x = Math.max(10, Math.min(frameRect.width - clampedW - 10, relX))
          const y = Math.max(10, Math.min(frameRect.height - clampedH - 86, relY))
          const cx = Math.max(24, Math.min(frameRect.width - 36, x + Math.min(clampedW * 0.58, 160)))
          const cy = Math.max(24, Math.min(frameRect.height - 96, y + Math.min(clampedH * 0.52, 64)))
          updateTargetRect({ x, y, w: clampedW, h: clampedH, cx, cy, found: true, tagInside: y < 32 })
        }

        const seq = activity.activeTarget?.seq || 0
        if (allowEffects && seq > 0 && seq !== lastClickedSeqRef.current) {
          lastClickedSeqRef.current = seq
          setCursorPressing(true)
          const clickX = Math.max(24, Math.min(frameRect.width - 36, r.left - frameRect.left + Math.min(r.width * 0.58, 160)))
          const clickY = Math.max(24, Math.min(frameRect.height - 96, r.top - frameRect.top + Math.min(r.height * 0.52, 64)))
          spawnRipple(clickX, clickY, 'ai')
          clearTimeout(pressTimerRef.current)
          pressTimerRef.current = setTimeout(() => setCursorPressing(false), 320)

          // Safely execute real click only when Bohemia explicitly sent `control_ui` action='click' on a safe target.
          if (activity.activeTarget?.action === 'click' && isSafeAutoClickElement(el)) {
            window.setTimeout(() => {
              try {
                el.click()
              } catch {
                /* ignore */
              }
            }, 220)
          }
        }
      } else {
        // Fallback resting coordinate inside upper-center workspace while route mounts
        const cx = Math.round(frameRect.width * 0.44)
        const cy = Math.round(Math.min(180, frameRect.height * 0.34))
        updateTargetRect({ x: cx - 72, y: cy - 22, w: 144, h: 44, cx, cy, found: false, tagInside: false })
      }
    }

    const scheduleMeasure = (allowEffects = false, forceResolve = false) => {
      cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => measure(allowEffects, forceResolve))
    }

    scheduleMeasure(true, true)
    const retryTimer = window.setTimeout(() => {
      if (!cachedTargetEl || !cachedTargetEl.isConnected) scheduleMeasure(false, true)
    }, 260)

    const onViewportChange = () => scheduleMeasure(false, false)
    window.addEventListener('resize', onViewportChange, { passive: true })
    const mainWrap = document.querySelector('.lm-main')
    mainWrap?.addEventListener('scroll', onViewportChange, { passive: true })

    return () => {
      cancelAnimationFrame(rafId)
      window.clearTimeout(retryTimer)
      window.removeEventListener('resize', onViewportChange)
      mainWrap?.removeEventListener('scroll', onViewportChange)
    }
  }, [isTakeover, activity.activeTarget, activity.mutationSeq, spawnRipple])

  const handleBlockedInteraction = useCallback(
    (event: React.SyntheticEvent, clientX?: number, clientY?: number) => {
      event.preventDefault()
      event.stopPropagation()
      const now = Date.now()
      if (frameRef.current && clientX !== undefined && clientY !== undefined) {
        const rect = frameRef.current.getBoundingClientRect()
        spawnRipple(clientX - rect.left, clientY - rect.top, 'blocked')
      }
      if (now - lastBlockedAtRef.current >= 550) {
        lastBlockedAtRef.current = now
        setBlockedHint(true)
        setNudgeSeq((n) => n + 1)
        clearTimeout(blockedTimerRef.current)
        blockedTimerRef.current = setTimeout(() => setBlockedHint(false), 2600)
      }
    },
    [spawnRipple],
  )

  const badge = useMemo(() => scenarioBadge(activity.scenario, t), [activity.scenario, t])

  if (!active) return null

  const label = activity.label || scenarioFallbackLabel(activity, t)
  const stepText =
    activity.step && activity.totalSteps
      ? `${activity.step}/${activity.totalSteps}`
      : activity.actionCount > 0
        ? t('as_auraOpsCount', { count: activity.actionCount })
        : ''

  return (
    <div
      className={`lm-ai-aura-host is-sc-${activity.scenario}${isTakeover ? ' is-takeover' : ''}`}
      data-phase={activity.phase}
      data-scenario={activity.scenario}
      data-takeover={isTakeover ? '1' : undefined}
      aria-live="polite"
      aria-label={label}
    >
      <div className="lm-ai-aura-frame" ref={frameRef}>
        <div className="lm-ai-aura-bloom" aria-hidden="true" />
        <div className="lm-ai-aura-ring" aria-hidden="true" />
        <div className="lm-ai-aura-corners" aria-hidden="true" />

        {/* Scenario-specific ambient motion layers */}
        {(activity.scenario === 'inspect' || activity.scenario === 'diagnose' || activity.scenario === 'mutate') && (
          <div className="lm-ai-aura-scan" aria-hidden="true" />
        )}
        {activity.scenario === 'takeover' && <div className="lm-ai-op-rail" aria-hidden="true" />}

        {/* Real Input Lock Shield during ChatGPT Computer-Use Takeover */}
        {isTakeover && (
          <div
            className="lm-ai-lock-shield"
            role="presentation"
            aria-label={t('as_auraShieldAria')}
            onClick={(e) => handleBlockedInteraction(e, e.clientX, e.clientY)}
            onMouseDown={(e) => handleBlockedInteraction(e, e.clientX, e.clientY)}
            onPointerDown={(e) => handleBlockedInteraction(e, e.clientX, e.clientY)}
            onContextMenu={(e) => handleBlockedInteraction(e, e.clientX, e.clientY)}
            onWheel={(e) => handleBlockedInteraction(e)}
            onTouchStart={(e) => {
              const t = e.touches[0]
              handleBlockedInteraction(e, t?.clientX, t?.clientY)
            }}
            onTouchMove={(e) => handleBlockedInteraction(e)}
          />
        )}

        {/* Live DOM Target Focus Reticle & Virtual AI Cursor (Takeover only) */}
        {isTakeover && targetRect && (
          <>
            {targetRect.found && (
              <div
                className={`lm-ai-op-reticle${targetRect.tagInside ? ' is-tag-inside' : ''}`}
                aria-hidden="true"
                style={{
                  transform: `translate3d(${Math.round(targetRect.x)}px, ${Math.round(targetRect.y)}px, 0)`,
                  width: `${Math.round(targetRect.w)}px`,
                  height: `${Math.round(targetRect.h)}px`,
                }}
              >
                {activity.activeTarget?.target && (
                  <span className="lm-ai-op-reticle-tag">{activity.activeTarget.target}</span>
                )}
              </div>
            )}
            <div
              className={`lm-ai-op-cursor${cursorPressing ? ' is-clicking' : ''}`}
              aria-hidden="true"
              style={{
                transform: `translate3d(${Math.round(targetRect.cx)}px, ${Math.round(targetRect.cy)}px, 0)`,
              }}
            >
              <svg className="lm-ai-op-ptr" width="22" height="22" viewBox="0 0 24 24" fill="none">
                <path
                  d="M4.5 3.2L19.2 10.6L12.6 12.9L9.8 19.6L4.5 3.2Z"
                  fill="currentColor"
                  stroke="#ffffff"
                  strokeWidth="1.75"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="lm-ai-op-cursor-tag">
                <BohemiaMark size={11} think />
                <span>{t('bohemia')}</span>
              </span>
            </div>
          </>
        )}

        {/* Click ripples (blue for AI clicks, amber lock-ring for blocked user interactions) */}
        {ripples.map((r) => (
          <span
            key={r.id}
            className={`lm-ai-op-ripple is-${r.kind}`}
            aria-hidden="true"
            style={{ left: `${Math.round(r.x)}px`, top: `${Math.round(r.y)}px` }}
          />
        ))}

        {/* Bottom HUD: Full Operator Control Capsule in Takeover mode, or compact scenario pill otherwise */}
        {isTakeover ? (
          <div
            className={`lm-ai-op-capsule${blockedHint ? ' is-nudged' : ''}`}
            data-nudge={nudgeSeq}
            role="region"
            aria-label={t('as_auraControlBarAria')}
          >
            {blockedHint && (
              <div className="lm-ai-op-blocked-toast" role="alert">
                <Glyph name="lock" size={12} />
                <span>{t('as_auraBlockedToast')}</span>
              </div>
            )}
            <div className="lm-ai-op-main">
              <div className="lm-ai-op-left">
                <span className="lm-ai-op-orb" aria-hidden="true">
                  <BohemiaMark size={18} think />
                </span>
                <div className="lm-ai-op-copy">
                  <div className="lm-ai-op-top">
                    <span className="lm-ai-op-badge">
                      <i aria-hidden="true" />
                      {badge.text}
                    </span>
                    {stepText && <span className="lm-ai-op-step">{stepText}</span>}
                    <span className="lm-ai-op-clock">{formatClock(elapsedSec)}</span>
                  </div>
                  <div className="lm-ai-op-label" title={label}>
                    {label}
                  </div>
                  {(activity.reason || activity.lastDoneLabel) && (
                    <div className="lm-ai-op-sub">
                      {activity.reason || t('as_auraPreviousDone', { label: activity.lastDoneLabel ?? '' })}
                    </div>
                  )}
                </div>
              </div>
              <div className="lm-ai-op-acts">
                <button
                  type="button"
                  className="lm-ai-op-takeover-btn"
                  title={t('as_auraTakeOverTitle')}
                  onClick={() => reclaimPageControl()}
                >
                  <Glyph name="user" size={13} />
                  <span>{t('as_auraTakeOverBtn')}</span>
                </button>
                <button
                  type="button"
                  className="lm-ai-op-stop-btn"
                  title={t('as_auraStopTitle')}
                  onClick={() => stopPageControlRun()}
                >
                  <Glyph name="close" size={12} />
                  <span>{t('aiStop')}</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className={`lm-ai-aura-pill is-sc-${activity.scenario}`} role="status">
            <span className="lm-ai-aura-pill-ic" aria-hidden="true">
              {activity.scenario === 'completed' ? (
                <Glyph name="check" size={14} />
              ) : activity.scenario === 'approval' ? (
                <Glyph name="lock" size={13} />
              ) : (
                <BohemiaMark size={16} think />
              )}
            </span>
            <span className="lm-ai-aura-pill-tag">{badge.text}</span>
            <span className="lm-ai-aura-pill-text">{label}</span>
            {activity.scenario !== 'completed' && activity.scenario !== 'approval' && (
              <i className="lm-ai-aura-pill-dot" aria-hidden="true" />
            )}
            {(activity.scenario === 'completed' || activity.scenario === 'inspect' || activity.scenario === 'navigate') && (
              <button
                type="button"
                className="lm-ai-aura-dismiss"
                aria-label={t('as_auraDismissAria')}
                onClick={() => dismissPageAura()}
              >
                <Glyph name="close" size={10} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
