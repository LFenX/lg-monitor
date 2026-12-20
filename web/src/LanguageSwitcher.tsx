/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Glyph } from './glyphs'
import { LOCALE_OPTIONS, getLocaleOption, translateCached, useI18n } from './i18n'
import type { Lang } from './i18n'
import { useToast } from './toast'
import { getVisualViewportRect, isIMEEvent } from './viewport'

type PopPos = { left: number; top: number }

function placeLangMenu(anchor: HTMLElement, width = 176): PopPos {
  const rect = anchor.getBoundingClientRect()
  const vp = getVisualViewportRect()
  const pad = 10
  const left = Math.max(vp.left + pad, Math.min(rect.right - width, vp.right - pad - width))
  const spaceBelow = vp.bottom - rect.bottom - pad - 8
  const top = spaceBelow < 110 && rect.top - vp.top > spaceBelow ? Math.max(vp.top + pad, rect.top - 104) : rect.bottom + 8
  return { left: Math.round(left), top: Math.round(top) }
}

function moveOptionFocus(container: HTMLElement | null, key: string, activate = false): boolean {
  if (!container) return false
  const items = Array.from(
    container.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"], button[role="radio"]'),
  )
  if (!items.length) return false
  const currentIdx = items.findIndex((el) => el === document.activeElement)
  const checkedIdx = items.findIndex((el) => el.getAttribute('aria-checked') === 'true')
  const baseIdx = currentIdx >= 0 ? currentIdx : checkedIdx
  let nextIdx = -1
  if (key === 'ArrowDown' || key === 'ArrowRight') {
    nextIdx = baseIdx < 0 ? 0 : (baseIdx + 1) % items.length
  } else if (key === 'ArrowUp' || key === 'ArrowLeft') {
    nextIdx = baseIdx < 0 ? items.length - 1 : (baseIdx - 1 + items.length) % items.length
  } else if (key === 'Home') {
    nextIdx = 0
  } else if (key === 'End') {
    nextIdx = items.length - 1
  }
  if (nextIdx < 0) return false
  const target = items[nextIdx]
  if (!target) return false
  target.focus({ preventScroll: true })
  if (activate) target.click()
  return true
}

/**
 * Endonym language switcher (ported from EchoLoop):
 * - Always displays recognizable globe icon + native endonym labels so users can always switch back;
 * - Switches in-place without reloading the page, preserving filters and forms;
 * - Keeps previous locale and notifies via toast if loading a language pack fails.
 */
export function LanguageSwitcher({
  variant = 'pill',
  className = '',
}: {
  variant?: 'pill' | 'menu' | 'segmented'
  className?: string
}) {
  const { lang, setLang, t } = useI18n()
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [pos, setPos] = useState<PopPos | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuToggleRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const menuListRef = useRef<HTMLDivElement | null>(null)
  const segRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(true)
  const current = getLocaleOption(lang)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useLayoutEffect(() => {
    if (variant !== 'pill' || !open || !triggerRef.current) return
    const next = placeLangMenu(triggerRef.current)
    setPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next))
  }, [variant, open])

  const hasPos = pos !== null

  // Move focus into the portaled menu (or expanded inline submenu) once per open transition so keyboard arrows work immediately.
  useEffect(() => {
    if (!open) return
    if (variant === 'pill' && hasPos) {
      const active =
        popRef.current?.querySelector<HTMLButtonElement>('button[aria-checked="true"]') ??
        popRef.current?.querySelector<HTMLButtonElement>('button[role="menuitemradio"]')
      active?.focus({ preventScroll: true })
    } else if (variant === 'menu') {
      const active =
        menuListRef.current?.querySelector<HTMLButtonElement>('button[aria-checked="true"]') ??
        menuListRef.current?.querySelector<HTMLButtonElement>('button[role="menuitemradio"]')
      active?.focus({ preventScroll: true })
    }
  }, [variant, open, hasPos])

  useEffect(() => {
    if (variant !== 'pill' || !open) return
    const onOutside = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return
      setOpen(false)
    }
    const closeMenu = () => setOpen(false)
    const onKeyDown = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented) return
      // If a higher overlay or another modal dialog opened above the popover (e.g. via Ctrl+K), close silently without stealing focus.
      if (document.querySelector('.palette-backdrop, .lm-admin, .lm-select-pop, .lm-menu-list')) {
        setOpen(false)
        return
      }
      const topModal = document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')
      if (topModal && !topModal.contains(triggerRef.current)) {
        setOpen(false)
        return
      }
      const active = document.activeElement
      const inside =
        active instanceof Node &&
        (triggerRef.current?.contains(active) || popRef.current?.contains(active))
      if (!inside && active !== document.body) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
        return
      }
      if (event.key === 'Tab') {
        // Restore focus onto the trigger synchronously so browser Tab advances cleanly from the trigger instead of body.
        triggerRef.current?.focus({ preventScroll: true })
        setOpen(false)
        return
      }
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        if (moveOptionFocus(popRef.current, event.key)) {
          event.preventDefault()
        }
      }
    }
    const sync = () => {
      if (!triggerRef.current) return
      const next = placeLangMenu(triggerRef.current)
      setPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next))
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('focusin', onOutside)
    window.addEventListener('hashchange', closeMenu)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('scroll', sync, { passive: true, capture: true })
    return () => {
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('focusin', onOutside)
      window.removeEventListener('hashchange', closeMenu)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [variant, open])

  // Allow window-level Escape (including Android Back synthetic Escape) to close an expanded inline menu submenu before closing its parent AccountMenu.
  useEffect(() => {
    if (variant !== 'menu' || !open) return
    const onEscape = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented || event.key !== 'Escape') return
      if (
        document.querySelector(
          '.palette-backdrop, .lm-admin, .lm-select-pop, .lm-lang-popover, .lm-menu-list, dialog[open], [role="dialog"][aria-modal="true"]',
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      menuToggleRef.current?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [variant, open])

  const handleSelect = async (next: Lang, restoreFocusTo?: HTMLButtonElement | null) => {
    if (switching) return
    setOpen(false)
    if (restoreFocusTo) {
      restoreFocusTo.focus({ preventScroll: true })
    }
    if (next === lang) return
    setSwitching(true)
    try {
      const result = await setLang(next)
      if (result === 'failed') {
        toast.error(translateCached(lang, 'langLoadFailed'))
      }
    } finally {
      if (mountedRef.current) setSwitching(false)
    }
  }

  const onSegmentedKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      if (moveOptionFocus(segRef.current, event.key, true)) {
        event.preventDefault()
      }
    }
  }

  const onMenuListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      menuToggleRef.current?.focus({ preventScroll: true })
      return
    }
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      if (moveOptionFocus(menuListRef.current, event.key)) {
        event.preventDefault()
      }
    }
  }

  if (variant === 'segmented') {
    return (
      <div
        ref={segRef}
        className={'lm-seg' + (className ? ' ' + className : '')}
        role="radiogroup"
        aria-label={t('langSwitcherLabel')}
        aria-busy={switching || undefined}
        onKeyDown={onSegmentedKeyDown}
      >
        {LOCALE_OPTIONS.map((option) => {
          const active = option.code === lang
          return (
            <button
              key={option.code}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active ? 0 : -1}
              aria-disabled={switching || undefined}
              onClick={() => void handleSelect(option.code)}
            >
              {option.nativeLabel}
            </button>
          )
        })}
      </div>
    )
  }

  if (variant === 'menu') {
    return (
      <div className={'lm-lang-menu' + (className ? ' ' + className : '')}>
        <button
          ref={menuToggleRef}
          type="button"
          role="menuitem"
          className="lm-lang-menu-toggle"
          aria-disabled={switching || undefined}
          aria-busy={switching || undefined}
          onClick={() => {
            if (!switching) setOpen((prev) => !prev)
          }}
          aria-expanded={open}
          aria-label={t('langSwitcherAria', { current: current.nativeLabel })}
        >
          <Glyph name="globe" size={15} />
          <span className="lm-lang-menu-label">{t('langMenuTitle')}</span>
          <span className="lm-lang-menu-badge">
            <span>{current.nativeLabel}</span>
            <Glyph name="chevron" size={11} className={open ? 'is-open' : undefined} />
          </span>
        </button>
        {open && (
          <div
            ref={menuListRef}
            className="lm-lang-radio-list"
            role="menu"
            aria-label={t('langSwitcherLabel')}
            onKeyDown={onMenuListKeyDown}
          >
            {LOCALE_OPTIONS.map((option) => {
              const active = option.code === lang
              return (
                <button
                  key={option.code}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  aria-disabled={switching || undefined}
                  className={'lm-lang-option' + (active ? ' is-active' : '')}
                  onClick={() => void handleSelect(option.code, menuToggleRef.current)}
                >
                  <span>{option.nativeLabel}</span>
                  {active && <Glyph name="check" size={13} />}
                </button>
              )
            })}
          </div>
        )}
      </div>
    )
  }

  const portalRoot =
    typeof document !== 'undefined'
      ? (triggerRef.current?.closest('dialog[open]') as HTMLElement | null) ??
        (document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body)
      : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={'lm-btn ghost small lm-lang-pill' + (open ? ' is-open' : '') + (className ? ' ' + className : '')}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={switching || undefined}
        aria-disabled={switching || undefined}
        aria-label={t('langSwitcherAria', { current: current.nativeLabel })}
        title={t('langSwitchTitle')}
        onClick={() => {
          if (!switching) setOpen((prev) => !prev)
        }}
      >
        <Glyph name="globe" size={14} />
        <span className="lm-lang-pill-code">{current.shortLabel}</span>
      </button>
      {open &&
        pos &&
        portalRoot &&
        createPortal(
          <div
            ref={popRef}
            className="lm-lang-popover"
            role="menu"
            aria-label={t('langSwitcherLabel')}
            style={{ left: pos.left, top: pos.top }}
          >
            {LOCALE_OPTIONS.map((option) => {
              const active = option.code === lang
              return (
                <button
                  key={option.code}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  aria-disabled={switching || undefined}
                  className={'lm-lang-option' + (active ? ' is-active' : '')}
                  onClick={() => void handleSelect(option.code, triggerRef.current)}
                >
                  <span className="lm-lang-option-name">{option.nativeLabel}</span>
                  <span className="lm-lang-option-meta">
                    {active ? <Glyph name="check" size={13} /> : option.shortLabel}
                  </span>
                </button>
              )
            })}
          </div>,
          portalRoot,
        )}
    </>
  )
}
