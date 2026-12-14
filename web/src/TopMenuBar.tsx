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
  en,
  compact = false,
  maximized = false,
  showMaximize = true,
  onMinimize,
  onToggleMaximize,
  onClose,
}: {
  en: boolean
  compact?: boolean
  maximized?: boolean
  showMaximize?: boolean
  onMinimize?: () => void
  onToggleMaximize?: () => void
  onClose?: () => void
}) {
  const minLabel = en ? 'Minimize' : '最小化'
  const maxLabel = maximized ? (en ? 'Restore' : '向下还原') : en ? 'Maximize' : '最大化'
  const closeLabel = en ? 'Close' : '关闭'
  return (
    <div className={'lm-win-ctrls' + (compact ? ' is-compact' : '')} role="group" aria-label={en ? 'Window controls' : '窗口控制'}>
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
  zh: string
  en: string
  match: (hash: string) => boolean
}

const SETTINGS_ITEMS: QuickItem[] = [
  {
    href: '#/settings',
    glyph: 'settings',
    zh: '通用与外观',
    en: 'General & Appearance',
    match: (h) => h === '#/settings' || h === '#/settings/' || h === '#/settings/general',
  },
  {
    href: '#/settings/notifications',
    glyph: 'bell',
    zh: '通知与弹窗',
    en: 'Notifications & Toasts',
    match: (h) => h.startsWith('#/settings/notifications'),
  },
  {
    href: '#/settings/account',
    glyph: 'cloud',
    zh: '账号与云同步',
    en: 'Account & Cloud Sync',
    match: (h) => h.startsWith('#/settings/account'),
  },
  {
    href: '#/settings/storage',
    glyph: 'storage',
    zh: '存储与自动瘦身',
    en: 'Storage & Auto-Clean',
    match: (h) => h.startsWith('#/settings/storage'),
  },
  {
    href: '#/settings/computers',
    glyph: 'computer',
    zh: '电脑与采集器',
    en: 'Computers & Collectors',
    match: (h) => h.startsWith('#/settings/computers') || h.startsWith('#/hosts'),
  },
  {
    href: '#/settings/agent',
    glyph: 'agent',
    zh: '接入 Agent (MCP)',
    en: 'Connect Agent (MCP)',
    match: (h) => h.startsWith('#/settings/agent') || h.startsWith('#/connect'),
  },
  {
    href: '#/settings/assistant',
    bohemia: true,
    zh: '波西米亚助手',
    en: 'Bohemia Assistant',
    match: (h) => h.startsWith('#/settings/assistant'),
  },
  {
    href: '#/settings/access',
    glyph: 'key',
    zh: '访问权限与令牌',
    en: 'Access & Tokens',
    match: (h) => h.startsWith('#/settings/access'),
  },
]

const TOOL_ITEMS: QuickItem[] = [
  {
    href: '#/assistant',
    bohemia: true,
    zh: '波西米亚对话页',
    en: 'Bohemia Chat Page',
    match: (h) => h === '#/assistant' || h.startsWith('#/assistant/'),
  },
  {
    href: '#/notifications',
    glyph: 'mail',
    zh: '通知渠道与记录',
    en: 'Channels & History',
    match: (h) => h.startsWith('#/notifications'),
  },
  {
    href: '#/views',
    glyph: 'cards',
    zh: '自定义视图',
    en: 'Custom Views',
    match: (h) => h.startsWith('#/views'),
  },
  {
    href: '#/explore',
    glyph: 'table',
    zh: 'SQL 数据查询',
    en: 'SQL Explore',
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
  agentsNode,
  visitorsNode,
  updateNode,
  accountNode,
  customChrome = false,
  maximized = false,
  onDragStart,
  onResizeTop,
  onMinimize,
  onToggleMaximize,
  onCloseWindow,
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
  liveConnected: boolean
  liveState: string
  liveTitle: string
  onRefresh: () => void
  agentsNode?: ReactNode
  visitorsNode?: ReactNode
  updateNode?: ReactNode
  accountNode?: ReactNode
  customChrome?: boolean
  maximized?: boolean
  onDragStart?: () => void
  onResizeTop?: (edge: TopResizeEdge) => void
  onMinimize?: () => void
  onToggleMaximize?: () => void
  onCloseWindow?: () => void
}) {
  const { lang, setLang, t } = useI18n()
  const en = lang === 'en'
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

  useEffect(() => {
    if (!menuOpen) return
    const onOutside = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (groupRef.current?.contains(target) || popRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isIMEEvent(event)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        caretRef.current?.focus({ preventScroll: true })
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
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('lgmon-vv', sync)
    window.addEventListener('scroll', sync, { passive: true, capture: true })
    return () => {
      if (syncRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncRaf)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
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
        aria-label={en ? 'Top menu bar' : '顶部菜单栏'}
        onMouseDown={(event) =>
          onChromeMouseDown(event, { enabled: customChrome, onDragStart, onToggleMaximize })
        }
      >
        <TopResizeStrip enabled={customChrome && !maximized} onResizeTop={onResizeTop} />
        <button type="button" className="lm-btn ghost icon" aria-label="打开导航" onClick={onOpenDrawer}>
          <Glyph name="menu" />
        </button>
        <BrandMark size={22} />
        <strong className="lm-mb-mobile-title">{title}</strong>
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
            className="lm-btn ghost small icon"
            onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            title={t('langSwitchTitle')}
            aria-label={t('langSwitchTitle')}
            style={{ fontSize: 11.5, fontWeight: 600 }}
          >
            {lang === 'zh' ? 'EN' : '中'}
          </button>
          <button
            type="button"
            className="lm-btn ghost small icon"
            onClick={onToggleTheme}
            title={theme === 'light' ? t('toDark') : t('toLight')}
            aria-label={theme === 'light' ? t('toDark') : t('toLight')}
          >
            <Glyph name={theme === 'light' ? 'moon' : 'sun'} size={16} />
          </button>
          <button
            type="button"
            className="lm-btn ghost small icon lm-mb-bohemia"
            aria-pressed={assistant}
            data-busy={aiIndicator.busy ? 'true' : undefined}
            data-waiting={aiIndicator.pendingApprovalCount > 0 ? 'true' : undefined}
            onClick={onToggleAssistant}
            title={
              aiIndicator.pendingApprovalCount > 0
                ? en
                  ? 'Bohemia is waiting for your approval'
                  : '波西米亚正在等待你的确认'
                : aiIndicator.busy
                  ? en
                    ? 'Bohemia is running in the background'
                    : '波西米亚正在后台执行中'
                  : t('bohemiaTitle')
            }
            aria-label={t('bohemia')}
          >
            <BohemiaMark size={18} think={aiIndicator.busy} />
            {aiIndicator.pendingApprovalCount > 0 ? (
              <i className="lm-mb-bohemia-dot is-warn" aria-hidden="true" />
            ) : aiIndicator.busy ? (
              <i className="lm-mb-bohemia-dot is-busy" aria-hidden="true" />
            ) : null}
          </button>
        </div>
        {customChrome && (
          <WindowControls
            en={en}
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
      aria-label={en ? 'Top menu bar' : '顶部菜单栏'}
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

      <nav className="lm-mb-nav" aria-label="主导航">
        <a href="#/" className="lm-mb-item" aria-current={boardsActive ? 'page' : undefined}>
          <Glyph name="board" size={15} />
          <span>{en ? 'Boards' : '看板'}</span>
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
                  aria-label={en ? 'Settings quick menu' : '设置快捷菜单'}
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  title={en ? 'Jump to settings section' : '快速跳转设置项'}
                  onClick={() => setMenuOpen((prev) => !prev)}
                >
                  <Glyph name="chevron" size={12} />
                </button>
              </div>
            )
          }
          const bohemiaBusy = page.bohemia && (aiIndicator.busy || aiIndicator.pendingApprovalCount > 0)
          const bohemiaTitle = page.bohemia
            ? aiIndicator.pendingApprovalCount > 0
              ? en
                ? `Bohemia needs ${aiIndicator.pendingApprovalCount} confirmation(s)`
                : `波西米亚有 ${aiIndicator.pendingApprovalCount} 项操作待确认`
              : aiIndicator.busy
                ? en
                  ? 'Bohemia is running in the background'
                  : '波西米亚正在后台处理中…'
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
                  className={`lm-mb-nav-dot${aiIndicator.pendingApprovalCount > 0 ? ' is-warn' : ' is-busy'}`}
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
          <span className="lm-mb-search-text">{en ? 'Search' : '搜索'}</span>
          <kbd>Ctrl K</kbd>
        </button>

        {!guest && (
          <div className="lm-mb-status-pills">
            {agentsNode}
            {visitorsNode}
            {updateNode}
            {accountNode}
          </div>
        )}

        <button
          type="button"
          className="lm-mb-live"
          onClick={onRefresh}
          aria-label="刷新数据"
          title={liveTitle}
          data-connected={liveConnected ? 'true' : undefined}
        >
          <Dot state={liveConnected ? 'up' : 'unknown'} />
          <span>{liveState}</span>
        </button>

        <span className="lm-mb-sep" aria-hidden="true" />

        <div className="lm-mb-icons">
          <NotificationBell placement="top" />
          <button
            type="button"
            className="lm-btn ghost small icon lm-mb-lang"
            onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
            title={t('langSwitchTitle')}
            aria-label={t('langSwitchTitle')}
          >
            {lang === 'zh' ? 'EN' : '中'}
          </button>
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
                title={en ? 'Switch to compact overview window' : '切换到迷你概览小窗'}
                aria-label={en ? 'Compact window' : '概览小窗'}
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
                title={en ? 'Open current page in default browser' : '在系统浏览器中打开当前页面'}
                aria-label={en ? 'Open in browser' : '网页版'}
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
            data-waiting={aiIndicator.pendingApprovalCount > 0 ? 'true' : undefined}
            onClick={onToggleAssistant}
            title={
              aiIndicator.pendingApprovalCount > 0
                ? en
                  ? 'Bohemia is waiting for your approval'
                  : '波西米亚正在等待你的确认'
                : aiIndicator.busy
                  ? en
                    ? 'Bohemia is running in the background'
                    : '波西米亚正在后台执行中'
                  : t('bohemiaTitle')
            }
            aria-label={t('bohemia')}
          >
            <BohemiaMark size={18} think={aiIndicator.busy} />
            {aiIndicator.pendingApprovalCount > 0 ? (
              <i className="lm-mb-bohemia-dot is-warn" aria-hidden="true" />
            ) : aiIndicator.busy ? (
              <i className="lm-mb-bohemia-dot is-busy" aria-hidden="true" />
            ) : null}
          </button>
        </div>
      </div>

      {customChrome && (
        <WindowControls
          en={en}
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
            aria-label={en ? 'Settings quick menu' : '设置快捷菜单'}
            style={{ left: menuPos.left, top: menuPos.top, maxHeight: menuPos.maxHeight }}
          >
            <div className="lm-mb-menu-head">{en ? 'Settings' : '系统设置'}</div>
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
                  <span>{en ? item.en : item.zh}</span>
                  {active && <Glyph name="check" size={13} className="lm-mb-menu-check" />}
                </a>
              )
            })}
            <hr />
            <div className="lm-mb-menu-head">{en ? 'Tools' : '高级工具'}</div>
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
                  <span>{en ? item.en : item.zh}</span>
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
              <span>{en ? 'Keyboard shortcuts' : '键盘快捷键'}</span>
              <kbd>?</kbd>
            </button>
          </div>,
          portalRoot,
        )}
    </header>
  )
})
