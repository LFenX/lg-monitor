/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAssistantIndicator } from './assistant-signals'
import { BohemiaMark } from './bohemia'
import { BrandMark } from './brand'
import { Glyph } from './glyphs'
import type { GlyphName } from './glyphs'
import { useI18n } from './i18n'
import type { MessageKey } from './i18n'
import { LanguageSwitcher } from './LanguageSwitcher'
import { StyleStudioTrigger } from './StyleStudioTrigger'
import { openCurrentInBrowser, setHostWindowMode } from './launcher'
import type { TopResizeEdge } from './launcher'
import { NotificationBell } from './NotificationBell'
import { SideToggle } from './rail'
import type { RailPage } from './rail'
import { Dot } from './status'
import { getVisualViewportRect, isIMEEvent } from './viewport'
import type { Theme } from './types'

const MAX_COMPACT = 5
const INTERACTIVE_SEL =
  'a, button, input, select, textarea, [role="button"], [role="menuitem"], .lm-win-resize-top, .lm-win-ctrls'

function blurOnMouseClick(event: ReactMouseEvent<HTMLButtonElement>) {
  if (event.detail > 0) event.currentTarget.blur()
}

let lastChromeClick = { at: 0, x: 0, y: 0 }

export function resetChromeClickForTest() {
  lastChromeClick = { at: 0, x: 0, y: 0 }
}

export function onChromeMouseDown(
  event: ReactMouseEvent<HTMLElement>,
  handlers: {
    enabled?: boolean
    onDragStart?: () => void
    onToggleMaximize?: () => void
  },
) {
  if (!handlers.enabled || event.button !== 0) return
  // Ignore React synthetic events bubbling out of createPortal popovers/dialogs mounted outside the header DOM.
  if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
  if (event.target instanceof Element && event.target.closest(INTERACTIVE_SEL)) return
  const now = Date.now()
  // ReleaseCapture during a native Win32 drag can reset Chromium's event.detail back to 1; also match
  // two quick mousedowns within 420ms and 6px so double-click maximize always responds smoothly.
  const quickSecond =
    now - lastChromeClick.at <= 420 &&
    Math.abs(event.clientX - lastChromeClick.x) <= 6 &&
    Math.abs(event.clientY - lastChromeClick.y) <= 6
  if ((event.detail === 2 || quickSecond) && handlers.onToggleMaximize) {
    lastChromeClick = { at: 0, x: 0, y: 0 }
    event.preventDefault()
    handlers.onToggleMaximize()
    return
  }
  lastChromeClick = { at: now, x: event.clientX, y: event.clientY }
  event.preventDefault()
  handlers.onDragStart?.()
}

export function TopResizeStrip({
  enabled,
  onResizeTop,
}: {
  enabled?: boolean
  onResizeTop?: (edge: TopResizeEdge) => void
}) {
  if (!enabled || !onResizeTop) return null
  return (
    <div
      className="lm-win-resize-top"
      aria-hidden="true"
      onMouseDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        const width = window.innerWidth || document.documentElement.clientWidth || 0
        const edge: TopResizeEdge =
          event.clientX <= 12 ? 'top-left' : width > 0 && event.clientX >= width - 12 ? 'top-right' : 'top'
        onResizeTop(edge)
      }}
    />
  )
}

export function WindowControls({
  compact = false,
  maximized = false,
  showMaximize = true,
  onMinimize,
  onToggleMaximize,
  onClose,
}: {
  en?: boolean
  compact?: boolean
  maximized?: boolean
  showMaximize?: boolean
  onMinimize?: () => void
  onToggleMaximize?: () => void
  onClose?: () => void
}) {
  const { t } = useI18n()
  const minLabel = t('sh_winMinimize')
  const maxLabel = maximized ? t('sh_winRestore') : t('sh_winMaximize')
  const closeLabel = t('sh_winClose')
  return (
    <div className={'lm-win-ctrls' + (compact ? ' is-compact' : '')} role="group" aria-label={t('sh_winControlsAria')}>
      <button
        type="button"
        className="lm-win-btn"
        title={minLabel}
        aria-label={minLabel}
        onClick={(event) => {
          blurOnMouseClick(event)
          onMinimize?.()
        }}
      >
        <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true" focusable="false">
          <line x1="1" y1="5.5" x2="10" y2="5.5" stroke="currentColor" strokeWidth="1.15" shapeRendering="crispEdges" />
        </svg>
      </button>
      {showMaximize && (
        <button
          type="button"
          className="lm-win-btn"
          title={maxLabel}
          aria-label={maxLabel}
          onClick={(event) => {
            blurOnMouseClick(event)
            onToggleMaximize?.()
          }}
        >
          {maximized ? (
            <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true" focusable="false">
              <path
                d="M3.2 3.2V1.6h6.2v6.2H7.8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.05"
                shapeRendering="crispEdges"
              />
              <rect
                x="1.6"
                y="3.2"
                width="6.2"
                height="6.2"
                rx="0.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.05"
                shapeRendering="crispEdges"
              />
            </svg>
          ) : (
            <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true" focusable="false">
              <rect
                x="1.6"
                y="1.6"
                width="7.8"
                height="7.8"
                rx="0.8"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.05"
                shapeRendering="crispEdges"
              />
            </svg>
          )}
        </button>
      )}
      <button
        type="button"
        className="lm-win-btn is-close"
        title={closeLabel}
        aria-label={closeLabel}
        onClick={(event) => {
          blurOnMouseClick(event)
          onClose?.()
        }}
      >
        <svg width="11" height="11" viewBox="0 0 11 11" aria-hidden="true" focusable="false">
          <path
            d="M2 2l7 7M9 2L2 9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  )
}

function hasBarOverflow(el: HTMLElement): boolean {
  if (el.scrollWidth > el.clientWidth + 1) return true
  const right = el.querySelector<HTMLElement>('.lm-mb-right')
  if (right && right.scrollWidth > right.clientWidth + 1) return true
  const pills = el.querySelector<HTMLElement>('.lm-mb-status-pills')
  if (pills && pills.scrollWidth > pills.clientWidth + 1) return true
  const nav = el.querySelector<HTMLElement>('.lm-mb-nav')
  if (nav && nav.scrollWidth > nav.clientWidth + 1) return true
  const left = el.querySelector<HTMLElement>('.lm-mb-left')
  if (left && nav && left.getBoundingClientRect().right > nav.getBoundingClientRect().left + 0.5) return true
  if (nav && right && nav.getBoundingClientRect().right > right.getBoundingClientRect().left + 0.5) return true
  return false
}

const MOBILE_QUERY = '(max-width: 820px)'

export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    return window.matchMedia(MOBILE_QUERY).matches
  })
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia(MOBILE_QUERY)
    const update = () => setMobile(mq.matches)
    update()
    if (mq.addEventListener) {
      mq.addEventListener('change', update)
      return () => mq.removeEventListener('change', update)
    }
    mq.addListener(update)
    return () => mq.removeListener(update)
  }, [])
  return mobile
}

type QuickItem = {
  href: string
  glyph?: GlyphName
  bohemia?: boolean
  labelKey: MessageKey
  match: (hash: string) => boolean
}

const SETTINGS_ITEMS: QuickItem[] = [
  {
    href: '#/settings',
    glyph: 'settings',
    labelKey: 'sh_topSetGeneral',
    match: (h) => h === '#/settings' || h === '#/settings/' || h === '#/settings/general',
  },
  {
    href: '#/settings/notifications',
    glyph: 'bell',
    labelKey: 'sh_topSetNotifications',
    match: (h) => h.startsWith('#/settings/notifications'),
  },
  {
    href: '#/settings/account',
    glyph: 'cloud',
    labelKey: 'sh_topSetAccount',
    match: (h) => h.startsWith('#/settings/account'),
  },
  {
    href: '#/settings/storage',
    glyph: 'storage',
    labelKey: 'sh_topSetStorage',
    match: (h) => h.startsWith('#/settings/storage'),
  },
  {
    href: '#/settings/computers',
    glyph: 'computer',
    labelKey: 'sh_topSetComputers',
    match: (h) => h.startsWith('#/settings/computers') || h.startsWith('#/hosts'),
  },
  {
    href: '#/settings/agent',
    glyph: 'agent',
    labelKey: 'sh_topSetAgent',
    match: (h) => h.startsWith('#/settings/agent') || h.startsWith('#/connect'),
  },
  {
    href: '#/settings/assistant',
    bohemia: true,
    labelKey: 'sh_topSetAssistant',
    match: (h) => h.startsWith('#/settings/assistant'),
  },
  {
    href: '#/settings/access',
    glyph: 'key',
    labelKey: 'sh_topSetAccess',
    match: (h) => h.startsWith('#/settings/access'),
  },
]

const TOOL_ITEMS: QuickItem[] = [
  {
    href: '#/assistant',
    bohemia: true,
    labelKey: 'sh_topToolAssistant',
    match: (h) => h === '#/assistant' || h.startsWith('#/assistant/'),
  },
  {
    href: '#/notifications',
    glyph: 'mail',
    labelKey: 'sh_topToolNotifications',
    match: (h) => h.startsWith('#/notifications'),
  },
  {
    href: '#/views',
    glyph: 'cards',
    labelKey: 'sh_topToolViews',
    match: (h) => h.startsWith('#/views'),
  },
  {
    href: '#/explore',
    glyph: 'table',
    labelKey: 'sh_topToolExplore',
    match: (h) => h.startsWith('#/explore'),
  },
]

type MenuPos = { left: number; top: number; maxHeight: number }

function placeMenu(anchor: HTMLElement, width = 232): MenuPos {
  const rect = anchor.getBoundingClientRect()
  const vp = getVisualViewportRect()
  const pad = 10
  const w = Math.min(width, vp.width - pad * 2)
  const left = Math.max(vp.left + pad, Math.min(rect.left, vp.right - pad - w))
  const top = Math.min(rect.bottom + 8, Math.max(vp.top + pad, vp.bottom - 160))
  return { left: Math.round(left), top: Math.round(top), maxHeight: Math.max(160, Math.round(vp.bottom - top - pad)) }
}

export const TopMenuBar = memo(function TopMenuBar({
  isMobile,
  title,
  hash,
  brand,
  rail,
  toggleRail,
  onOpenDrawer,
  boardsActive,
  pages,
  guest,
  launcher,
  theme,
  onToggleTheme,
  assistant,
  onToggleAssistant,
  onOpenSearch,
  onOpenShortcuts,
  liveConnected,
  liveState,
  liveTitle,
  onRefresh,
  liveNode,
  agentsNode,
  visitorsNode,
  updateNode,
  accountNode,
  profileNode,
  customChrome = false,
  maximized = false,
  onDragStart,
  onResizeTop,
  onMinimize,
  onToggleMaximize,
  onCloseWindow,
  androidRemoteNode,
}: {
  isMobile: boolean
  title: string
  hash: string
  brand: ReactNode
  rail: boolean
  toggleRail: () => void
  onOpenDrawer: () => void
  boardsActive: boolean
  pages: RailPage[]
  guest: boolean
  launcher: boolean
  theme: Theme
  onToggleTheme: () => void
  assistant: boolean
  onToggleAssistant: () => void
  onOpenSearch: () => void
  onOpenShortcuts: () => void
  liveConnected?: boolean
  liveState?: string
  liveTitle?: string
  onRefresh?: () => void
  liveNode?: ReactNode
  agentsNode?: ReactNode
  visitorsNode?: ReactNode
  updateNode?: ReactNode
  accountNode?: ReactNode
  profileNode?: ReactNode
  customChrome?: boolean
  maximized?: boolean
  onDragStart?: () => void
  onResizeTop?: (edge: TopResizeEdge) => void
  onMinimize?: () => void
  onToggleMaximize?: () => void
  onCloseWindow?: () => void
  androidRemoteNode?: ReactNode
}) {
  const { lang, t } = useI18n()
  const aiIndicator = useAssistantIndicator()
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<MenuPos | null>(null)
  const [compactLevel, setCompactLevel] = useState(0)
  const barRef = useRef<HTMLElement | null>(null)
  const groupRef = useRef<HTMLDivElement | null>(null)
  const caretRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  const compactRef = useRef(0)

  useEffect(() => {
    setMenuOpen(false)
  }, [hash, isMobile, guest])

  useLayoutEffect(() => {
    if (isMobile) {
      compactRef.current = 0
      setCompactLevel(0)
      return
    }
    const el = barRef.current
    if (!el) return
    // Probe incrementally from the current compaction tier to avoid 6 forced reflows on every resize tick.
    const measure = () => {
      if (el.clientWidth === 0 && el.scrollWidth === 0) return
      let chosen = compactRef.current
      el.dataset.compact = String(chosen)
      if (hasBarOverflow(el)) {
        while (chosen < MAX_COMPACT) {
          chosen++
          el.dataset.compact = String(chosen)
          if (!hasBarOverflow(el)) break
        }
      } else {
        while (chosen > 0) {
          el.dataset.compact = String(chosen - 1)
          if (hasBarOverflow(el)) {
            el.dataset.compact = String(chosen)
            break
          }
          chosen--
        }
      }
      compactRef.current = chosen
      el.dataset.compact = String(chosen)
      setCompactLevel((prev) => (prev === chosen ? prev : chosen))
    }
    measure()
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        measure()
      })
    }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(el)
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(schedule) : null
    mo?.observe(el, { childList: true, subtree: true, characterData: true })
    window.addEventListener('resize', schedule, { passive: true })
    const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts
    let alive = true
    void fonts?.ready?.then(() => {
      if (alive) schedule()
    })
    return () => {
      alive = false
      if (raf) cancelAnimationFrame(raf)
      ro?.disconnect()
      mo?.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [isMobile, pages.length, guest, launcher, customChrome, lang, liveState])

  useLayoutEffect(() => {
    if (!menuOpen || !groupRef.current) return
    setMenuPos(placeMenu(groupRef.current))
  }, [menuOpen])

  const hasMenuPos = menuPos !== null
  useEffect(() => {
    if (!menuOpen || !hasMenuPos) return
    const first = popRef.current?.querySelector<HTMLElement>('a[href], button:not([disabled])')
    first?.focus({ preventScroll: true })
  }, [menuOpen, hasMenuPos])

  useEffect(() => {
    if (!menuOpen) return
    const onOutside = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (groupRef.current?.contains(target) || popRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const closeMenu = () => setMenuOpen(false)
    const onKeyDown = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented) return
      const mobileBohemia =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 820px)').matches &&
        !!document.querySelector('.ai-dock, .ai-panel')
      if (
        mobileBohemia ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-select-pop, .lm-lang-popover, .lm-me-menu, .lm-menu-list, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim',
        )
      ) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setMenuOpen(false)
        caretRef.current?.focus({ preventScroll: true })
        return
      }
      if (event.key === 'Tab') {
        caretRef.current?.focus({ preventScroll: true })
        setMenuOpen(false)
        return
      }
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        const items = popRef.current
          ? Array.from(popRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'))
          : []
        if (!items.length) return
        const cur = items.indexOf(document.activeElement as HTMLElement)
        let nextIdx = 0
        if (event.key === 'ArrowDown') nextIdx = cur < 0 ? 0 : (cur + 1) % items.length
        else if (event.key === 'ArrowUp') nextIdx = cur < 0 ? items.length - 1 : (cur - 1 + items.length) % items.length
        else if (event.key === 'Home') nextIdx = 0
        else if (event.key === 'End') nextIdx = items.length - 1
        event.preventDefault()
        items[nextIdx]?.focus({ preventScroll: true })
      }
    }
    let syncRaf = 0
    const sync = (event?: Event) => {
      if (event?.target instanceof Node && popRef.current?.contains(event.target)) return
      if (syncRaf) return
      if (typeof requestAnimationFrame === 'function') {
        syncRaf = requestAnimationFrame(() => {
          syncRaf = 0
          if (groupRef.current) setMenuPos(placeMenu(groupRef.current))
        })
      } else if (groupRef.current) {
        setMenuPos(placeMenu(groupRef.current))
      }
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('focusin', onOutside)
    window.addEventListener('hashchange', closeMenu)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('lgmon-vv', sync)
    window.addEventListener('scroll', sync, { passive: true, capture: true })
    return () => {
      if (syncRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncRaf)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('focusin', onOutside)
      window.removeEventListener('hashchange', closeMenu)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', sync)
      window.removeEventListener('lgmon-vv', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [menuOpen])

  if (isMobile) {
    return (
      <header
        className={'lm-menubar is-mobile' + (customChrome ? ' has-chrome' : '')}
        aria-label={t('sh_topBarAria')}
        onMouseDown={(event) =>
          onChromeMouseDown(event, { enabled: customChrome, onDragStart, onToggleMaximize })
        }
      >
        <TopResizeStrip enabled={customChrome && !maximized} onResizeTop={onResizeTop} />
        <button type="button" className="lm-btn ghost icon" aria-label={t('appOpenNavAria')} onClick={onOpenDrawer}>
          <Glyph name="menu" />
        </button>
        <BrandMark size={22} />
        <strong className="lm-mb-mobile-title">{title}</strong>
        {androidRemoteNode}
        <div className="lm-top-actions">
          <button
            type="button"
            className="lm-btn ghost small icon"
            onClick={onOpenSearch}
            title={t('searchTitle')}
            aria-label={t('search')}
          >
            <Glyph name="search" size={16} />
          </button>
          <NotificationBell placement="top" />
          <button
            type="button"
            className="lm-btn ghost small icon lm-mb-bohemia"
            aria-pressed={assistant}
            data-busy={aiIndicator.busy ? 'true' : undefined}
            data-waiting={
              aiIndicator.pendingApprovalCount > 0 || aiIndicator.pendingQuestionCount > 0 ? 'true' : undefined
            }
            onClick={onToggleAssistant}
            title={
              aiIndicator.pendingQuestionCount > 0
                ? t('sh_topBohemiaQuestionWaiting')
                : aiIndicator.pendingApprovalCount > 0
                  ? t('sh_topBohemiaWaiting')
                  : aiIndicator.busy
                    ? t('sh_topBohemiaBusy')
                    : t('bohemiaTitle')
            }
            aria-label={t('bohemia')}
          >
            <BohemiaMark size={18} think={aiIndicator.busy} />
            {aiIndicator.pendingQuestionCount > 0 || aiIndicator.pendingApprovalCount > 0 ? (
              <i className="lm-mb-bohemia-dot is-warn" aria-hidden="true" />
            ) : aiIndicator.busy ? (
              <i className="lm-mb-bohemia-dot is-busy" aria-hidden="true" />
            ) : null}
          </button>
          {!guest && profileNode && <div className="lm-mb-profile is-mobile">{profileNode}</div>}
        </div>
        {customChrome && (
          <WindowControls
            maximized={maximized}
            onMinimize={onMinimize}
            onToggleMaximize={onToggleMaximize}
            onClose={onCloseWindow}
          />
        )}
      </header>
    )
  }

  const normalizedHash = hash.split('?')[0] || '#/'
  const portalRoot =
    typeof document !== 'undefined'
      ? document.fullscreenElement instanceof HTMLElement
        ? document.fullscreenElement
        : document.body
      : null

  return (
    <header
      ref={barRef}
      className={'lm-menubar' + (customChrome ? ' has-chrome' : '')}
      data-compact={String(compactLevel)}
      aria-label={t('sh_topBarAria')}
      onMouseDown={(event) =>
        onChromeMouseDown(event, { enabled: customChrome, onDragStart, onToggleMaximize })
      }
    >
      <TopResizeStrip enabled={customChrome && !maximized} onResizeTop={onResizeTop} />
      <div className="lm-mb-left">
        <SideToggle rail={rail} toggle={toggleRail} />
        {brand}
      </div>

      <span className="lm-mb-sep" aria-hidden="true" />

      <nav className="lm-mb-nav" aria-label={t('appMainNavAria')}>
        <a href="#/" className="lm-mb-item" aria-current={boardsActive ? 'page' : undefined}>
          <Glyph name="board" size={15} />
          <span>{t('sh_topBoards')}</span>
        </a>
        {pages.map((page) => {
          if (page.href === '#/settings') {
            return (
              <div
                key={page.href}
                ref={groupRef}
                className="lm-mb-set-group"
                data-active={page.match || menuOpen ? 'true' : undefined}
              >
                <a
                  href={page.href}
                  className="lm-mb-item lm-mb-set-link"
                  aria-current={page.match ? 'page' : undefined}
                >
                  <Glyph name={page.glyph} size={15} />
                  <span>{page.label}</span>
                </a>
                <button
                  ref={caretRef}
                  type="button"
                  className="lm-mb-set-caret"
                  aria-label={t('sh_topSettingsMenuAria')}
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  title={t('sh_topSettingsJumpTitle')}
                  onClick={() => setMenuOpen((prev) => !prev)}
                >
                  <Glyph name="chevron" size={12} />
                </button>
              </div>
            )
          }
          const bohemiaWaiting = aiIndicator.pendingQuestionCount > 0 || aiIndicator.pendingApprovalCount > 0
          const bohemiaBusy = page.bohemia && (aiIndicator.busy || bohemiaWaiting)
          const bohemiaTitle = page.bohemia
            ? aiIndicator.pendingQuestionCount > 0
              ? t('sh_topBohemiaQuestionWaitingCount', { count: aiIndicator.pendingQuestionCount })
              : aiIndicator.pendingApprovalCount > 0
                ? t('sh_topBohemiaWaitingCount', { count: aiIndicator.pendingApprovalCount })
                : aiIndicator.busy
                  ? t('sh_topBohemiaBusyEllipsis')
                  : undefined
            : undefined
          return (
            <a
              key={page.href}
              href={page.href}
              className="lm-mb-item"
              aria-current={page.match ? 'page' : undefined}
              title={bohemiaTitle}
            >
              {page.bohemia ? <BohemiaMark size={15} think={aiIndicator.busy} /> : <Glyph name={page.glyph} size={15} />}
              <span>{page.label}</span>
              {bohemiaBusy ? (
                <i
                  className={`lm-mb-nav-dot${bohemiaWaiting ? ' is-warn' : ' is-busy'}`}
                  aria-hidden="true"
                />
              ) : page.count ? (
                <span className={'lm-mb-badge ' + (page.href === '#/alerts' ? 'is-bad' : 'is-accent')}>
                  {page.count > 99 ? '99+' : page.count}
                </span>
              ) : null}
            </a>
          )
        })}
      </nav>

      <div className="lm-mb-right">
        <button
          type="button"
          className="lm-mb-search"
          onClick={onOpenSearch}
          title={t('searchTitle')}
          aria-label={t('search')}
        >
          <Glyph name="search" size={14} />
          <span className="lm-mb-search-text">{t('sh_topSearch')}</span>
          <kbd>Ctrl K</kbd>
        </button>

        {!guest && (
          <>
            <div className="lm-mb-status-pills">
              {agentsNode}
              {visitorsNode}
              {updateNode}
              {accountNode}
            </div>
            {profileNode && <div className="lm-mb-profile">{profileNode}</div>}
          </>
        )}

        {liveNode ?? (
          <button
            type="button"
            className="lm-mb-live"
            onClick={onRefresh}
            aria-label={t('appRefreshAria')}
            title={liveTitle}
            data-connected={liveConnected ? 'true' : undefined}
          >
            <Dot state={liveConnected ? 'up' : 'unknown'} />
            <span>{liveState}</span>
          </button>
        )}

        <span className="lm-mb-sep" aria-hidden="true" />

        <div className="lm-mb-icons">
          <NotificationBell placement="top" />
          <StyleStudioTrigger />
          <LanguageSwitcher variant="pill" className="lm-mb-lang" />
          <button
            type="button"
            className="lm-btn ghost small icon"
            onClick={onToggleTheme}
            title={theme === 'light' ? t('toDark') : t('toLight')}
            aria-label={theme === 'light' ? t('toDark') : t('toLight')}
          >
            <Glyph name={theme === 'light' ? 'moon' : 'sun'} size={15} />
          </button>
          {launcher && (
            <>
              <button
                type="button"
                className="lm-btn ghost small icon"
                onClick={(event) => {
                  blurOnMouseClick(event)
                  setHostWindowMode('compact')
                  window.location.hash = '#/start'
                }}
                title={t('sh_winCompactTitle')}
                aria-label={t('sh_winCompactLabel')}
              >
                <Glyph name="minimize" size={15} />
              </button>
              <button
                type="button"
                className="lm-btn ghost small icon"
                onClick={(event) => {
                  blurOnMouseClick(event)
                  openCurrentInBrowser()
                }}
                title={t('sh_winBrowserTitle')}
                aria-label={t('sh_winBrowserLabel')}
              >
                <Glyph name="external" size={14} />
              </button>
            </>
          )}
          <button
            type="button"
            className="lm-btn ghost small icon lm-mb-bohemia"
            aria-pressed={assistant}
            data-busy={aiIndicator.busy ? 'true' : undefined}
            data-waiting={
              aiIndicator.pendingApprovalCount > 0 || aiIndicator.pendingQuestionCount > 0 ? 'true' : undefined
            }
            onClick={onToggleAssistant}
            title={
              aiIndicator.pendingQuestionCount > 0
                ? t('sh_topBohemiaQuestionWaiting')
                : aiIndicator.pendingApprovalCount > 0
                  ? t('sh_topBohemiaWaiting')
                  : aiIndicator.busy
                    ? t('sh_topBohemiaBusy')
                    : t('bohemiaTitle')
            }
            aria-label={t('bohemia')}
          >
            <BohemiaMark size={18} think={aiIndicator.busy} />
            {aiIndicator.pendingQuestionCount > 0 || aiIndicator.pendingApprovalCount > 0 ? (
              <i className="lm-mb-bohemia-dot is-warn" aria-hidden="true" />
            ) : aiIndicator.busy ? (
              <i className="lm-mb-bohemia-dot is-busy" aria-hidden="true" />
            ) : null}
          </button>
        </div>
      </div>

      {customChrome && (
        <WindowControls
          maximized={maximized}
          onMinimize={onMinimize}
          onToggleMaximize={onToggleMaximize}
          onClose={onCloseWindow}
        />
      )}

      {menuOpen &&
        menuPos &&
        portalRoot &&
        createPortal(
          <div
            ref={popRef}
            className="lm-mb-menu"
            role="menu"
            aria-label={t('sh_topSettingsMenuAria')}
            style={{ left: menuPos.left, top: menuPos.top, maxHeight: menuPos.maxHeight }}
          >
            <div className="lm-mb-menu-head">{t('sh_topSettingsHead')}</div>
            {SETTINGS_ITEMS.map((item) => {
              const active = item.match(normalizedHash)
              return (
                <a
                  key={item.href}
                  href={item.href}
                  role="menuitem"
                  className="lm-mb-menu-item"
                  data-active={active ? 'true' : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  {item.bohemia ? (
                    <BohemiaMark size={15} />
                  ) : (
                    item.glyph && <Glyph name={item.glyph} size={15} />
                  )}
                  <span>{t(item.labelKey)}</span>
                  {active && <Glyph name="check" size={13} className="lm-mb-menu-check" />}
                </a>
              )
            })}
            <hr />
            <div className="lm-mb-menu-head">{t('sh_topToolsHead')}</div>
            {TOOL_ITEMS.map((item) => {
              const active = item.match(normalizedHash)
              return (
                <a
                  key={item.href}
                  href={item.href}
                  role="menuitem"
                  className="lm-mb-menu-item"
                  data-active={active ? 'true' : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  {item.bohemia ? (
                    <BohemiaMark size={15} />
                  ) : (
                    item.glyph && <Glyph name={item.glyph} size={15} />
                  )}
                  <span>{t(item.labelKey)}</span>
                  {active && <Glyph name="check" size={13} className="lm-mb-menu-check" />}
                </a>
              )
            })}
            <hr />
            <button
              type="button"
              role="menuitem"
              className="lm-mb-menu-item"
              onClick={() => {
                setMenuOpen(false)
                onOpenShortcuts()
              }}
            >
              <Glyph name="keyboard" size={15} />
              <span>{t('sh_topShortcuts')}</span>
              <kbd>?</kbd>
            </button>
          </div>,
          portalRoot,
        )}
    </header>
  )
})
