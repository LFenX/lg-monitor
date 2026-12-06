/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BohemiaMark } from './bohemia'
import { BrandMark } from './brand'
import { Glyph } from './glyphs'
import type { GlyphName } from './glyphs'
import { useI18n } from './i18n'
import { openCurrentInBrowser, setHostWindowMode } from './launcher'
import { NotificationBell } from './NotificationBell'
import { SideToggle } from './rail'
import type { RailPage } from './rail'
import { Dot } from './status'
import type { Theme } from './types'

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
  const vw = window.innerWidth || document.documentElement.clientWidth || 1280
  const vh = window.innerHeight || document.documentElement.clientHeight || 800
  const pad = 10
  const w = Math.min(width, vw - pad * 2)
  const left = Math.max(pad, Math.min(rect.left, vw - pad - w))
  const top = Math.min(rect.bottom + 8, Math.max(pad, vh - 160))
  return { left: Math.round(left), top: Math.round(top), maxHeight: Math.max(200, vh - top - pad) }
}

export function TopMenuBar({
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
}) {
  const { lang, setLang, t } = useI18n()
  const en = lang === 'en'
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<MenuPos | null>(null)
  const groupRef = useRef<HTMLDivElement | null>(null)
  const caretRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setMenuOpen(false)
  }, [hash, isMobile, guest])

  useLayoutEffect(() => {
    if (!menuOpen || !groupRef.current) return
    setMenuPos(placeMenu(groupRef.current))
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (groupRef.current?.contains(target) || popRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuOpen(false)
        caretRef.current?.focus({ preventScroll: true })
      }
    }
    const sync = () => {
      if (groupRef.current) setMenuPos(placeMenu(groupRef.current))
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('scroll', sync, { passive: true, capture: true })
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [menuOpen])

  if (isMobile) {
    return (
      <header className="lm-menubar is-mobile" aria-label={en ? 'Top menu bar' : '顶部菜单栏'}>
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
            className="lm-btn ghost small icon"
            aria-pressed={assistant}
            onClick={onToggleAssistant}
            title={t('bohemiaTitle')}
            aria-label={t('bohemia')}
          >
            <BohemiaMark size={18} />
          </button>
        </div>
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
    <header className="lm-menubar" aria-label={en ? 'Top menu bar' : '顶部菜单栏'}>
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
          return (
            <a
              key={page.href}
              href={page.href}
              className="lm-mb-item"
              aria-current={page.match ? 'page' : undefined}
            >
              <Glyph name={page.glyph} size={15} />
              <span>{page.label}</span>
              {page.count ? (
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
                onClick={() => {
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
                onClick={() => openCurrentInBrowser()}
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
            onClick={onToggleAssistant}
            title={t('bohemiaTitle')}
            aria-label={t('bohemia')}
          >
            <BohemiaMark size={18} />
          </button>
        </div>
      </div>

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
                  {item.glyph && <Glyph name={item.glyph} size={15} />}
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
}
