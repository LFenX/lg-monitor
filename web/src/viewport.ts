/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useRef } from 'react'
import type {
  CompositionEvent as ReactCompositionEvent,
  KeyboardEvent as ReactKeyboardEvent,
  RefObject,
} from 'react'

export type VisualViewportRect = {
  left: number
  top: number
  width: number
  height: number
  right: number
  bottom: number
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

export function isCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(pointer: coarse)').matches
}

export function isEditableElement(el: Element | null | undefined): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase()
    return !NON_TEXT_INPUT_TYPES.has(type)
  }
  return false
}

export function getVisualViewportRect(): VisualViewportRect {
  if (typeof window === 'undefined') {
    return { left: 0, top: 0, width: 1024, height: 768, right: 1024, bottom: 768 }
  }
  const vv = window.visualViewport
  if (vv && vv.width > 0 && vv.height > 0) {
    const left = Math.max(0, vv.offsetLeft)
    const top = Math.max(0, vv.offsetTop)
    return {
      left,
      top,
      width: vv.width,
      height: vv.height,
      right: left + vv.width,
      bottom: top + vv.height,
    }
  }
  const width = window.innerWidth || document.documentElement.clientWidth || 1024
  const height = window.innerHeight || document.documentElement.clientHeight || 768
  return { left: 0, top: 0, width, height, right: width, bottom: height }
}

function nowPerf(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
}

/**
 * Detects active CJK/dead-key IME composition across Chromium, Firefox, Android Gboard,
 * and Safari/iOS WebKit (where `compositionend` can fire synchronously right before the
 * confirming `Enter` `keydown` event).
 */
export function isIMEEvent(
  event: KeyboardEvent | ReactKeyboardEvent<Element>,
  lastCompositionEndAt = 0,
): boolean {
  const native = ('nativeEvent' in event ? event.nativeEvent : event) as KeyboardEvent
  if (native.isComposing || native.key === 'Process' || native.keyCode === 229) return true
  if (
    lastCompositionEndAt > 0 &&
    (native.key === 'Enter' || native.key === 'Escape') &&
    nowPerf() - lastCompositionEndAt < 60
  ) {
    return true
  }
  return false
}

export function useIMEComposition() {
  const composingRef = useRef(false)
  const endedAtRef = useRef(0)

  const onCompositionStart = useCallback((_event?: ReactCompositionEvent<Element>) => {
    composingRef.current = true
  }, [])

  const onCompositionEnd = useCallback((_event?: ReactCompositionEvent<Element>) => {
    composingRef.current = false
    endedAtRef.current = nowPerf()
  }, [])

  const isComposing = useCallback((event: KeyboardEvent | ReactKeyboardEvent<Element>) => {
    return composingRef.current || isIMEEvent(event, endedAtRef.current)
  }, [])

  return { onCompositionStart, onCompositionEnd, isComposing }
}

/**
 * Synchronizes `window.visualViewport` metrics onto `:root` CSS custom properties
 * (`--vvh`, `--vv-top`, `--kb-inset`, and `data-kb="open"`) so bottom composers,
 * mobile sheets, dialogs, and popovers stay aligned right above the virtual keyboard
 * on both iOS Safari (`resizes-visual`) and Android Chrome (`interactive-widget=resizes-content`).
 */
export function installVisualViewportSync(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}

  const root = document.documentElement
  const vv = window.visualViewport
  let rafId = 0
  let pendingRaf = false
  let focusScrollTimer: ReturnType<typeof setTimeout> | undefined
  let lastOrientation = ''
  let baselineHeight = window.innerHeight || 0
  let lastVvh = ''
  let lastVvTop = ''
  let lastKbInset = ''
  let lastKbOpen = false

  const ensureActiveInputVisible = () => {
    const active = document.activeElement
    if (!isEditableElement(active)) return
    // Composers and CommandPalette are already pinned to the visual viewport directly.
    if (active.closest('.ai-compose-shell, .palette-input')) return
    const rect = active.getBoundingClientRect()
    const vp = getVisualViewportRect()
    const topBarRaw = getComputedStyle(root).getPropertyValue('--topbar-h').trim()
    const topBar = Number.parseFloat(topBarRaw) || 52
    const safeTop = vp.top + (active.closest('.lm-dialog') ? 16 : topBar + 12)
    const safeBottom = vp.bottom - 16
    if (rect.bottom > safeBottom || rect.top < safeTop) {
      active.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
  }

  const apply = () => {
    const innerW = window.innerWidth || root.clientWidth || 0
    const innerH = window.innerHeight || root.clientHeight || 0
    const orientation = innerW > innerH ? 'landscape' : 'portrait'
    const activeEditable = isEditableElement(document.activeElement)

    if (orientation !== lastOrientation) {
      lastOrientation = orientation
      baselineHeight = innerH
    } else if (!activeEditable && innerH > baselineHeight) {
      baselineHeight = innerH
    } else if (!activeEditable && vv && Math.abs(innerH - vv.height) < 32) {
      // Track normal browser address-bar show/hide height when no keyboard is open.
      baselineHeight = Math.max(baselineHeight, innerH)
    }

    const vvhNum = vv && vv.height > 0 ? Math.round(vv.height) : innerH
    const vvTopNum = vv ? Math.round(Math.max(0, vv.offsetTop)) : 0
    const visualDelta = vv ? Math.max(0, Math.round(innerH - vv.height)) : 0
    const layoutDelta = Math.max(0, Math.round(baselineHeight - vvhNum))

    // Detect virtual keyboard across iOS Safari (visualDelta) and Android resizes-content (layoutDelta).
    const mobileLike = isCoarsePointer() || innerW <= 1024
    const kbOpen =
      (activeEditable && (visualDelta >= 100 || (mobileLike && layoutDelta >= 110))) ||
      (mobileLike && visualDelta >= 130)
    const kbInsetNum = kbOpen ? Math.max(0, Math.round(innerH - vvhNum - vvTopNum)) : 0

    const nextVvh = vvhNum > 0 ? `${vvhNum}px` : ''
    const nextVvTop = `${vvTopNum}px`
    const nextKbInset = `${kbInsetNum}px`

    let changed = false
    if (nextVvh && nextVvh !== lastVvh) {
      root.style.setProperty('--vvh', nextVvh)
      lastVvh = nextVvh
      changed = true
    }
    if (nextVvTop !== lastVvTop) {
      root.style.setProperty('--vv-top', nextVvTop)
      lastVvTop = nextVvTop
      changed = true
    }
    if (nextKbInset !== lastKbInset) {
      root.style.setProperty('--kb-inset', nextKbInset)
      lastKbInset = nextKbInset
      changed = true
    }
    if (kbOpen !== lastKbOpen) {
      if (kbOpen) root.dataset.kb = 'open'
      else delete root.dataset.kb
      lastKbOpen = kbOpen
      changed = true
      if (kbOpen && activeEditable) {
        clearTimeout(focusScrollTimer)
        focusScrollTimer = setTimeout(ensureActiveInputVisible, 60)
      }
    }

    if (changed) {
      window.dispatchEvent(new CustomEvent('lgmon-vv', { detail: { height: vvhNum, top: vvTopNum, kbOpen } }))
    }
  }

  const schedule = () => {
    if (pendingRaf) return
    pendingRaf = true
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        pendingRaf = false
        rafId = 0
        apply()
      })
    } else {
      pendingRaf = false
      apply()
    }
  }

  const onFocusIn = (event: FocusEvent) => {
    if (!isEditableElement(event.target as Element | null)) return
    schedule()
    if (isCoarsePointer() || (window.innerWidth || 1024) <= 820) {
      clearTimeout(focusScrollTimer)
      focusScrollTimer = setTimeout(() => {
        apply()
        ensureActiveInputVisible()
      }, 140)
    }
  }

  const onFocusOut = () => {
    // Allow focus transfer between sibling inputs before declaring the keyboard closed.
    clearTimeout(focusScrollTimer)
    focusScrollTimer = setTimeout(apply, 80)
  }

  apply()
  vv?.addEventListener('resize', schedule)
  vv?.addEventListener('scroll', schedule)
  window.addEventListener('resize', schedule, { passive: true })
  window.addEventListener('orientationchange', schedule, { passive: true })
  document.addEventListener('focusin', onFocusIn, true)
  document.addEventListener('focusout', onFocusOut, true)

  return () => {
    if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    clearTimeout(focusScrollTimer)
    vv?.removeEventListener('resize', schedule)
    vv?.removeEventListener('scroll', schedule)
    window.removeEventListener('resize', schedule)
    window.removeEventListener('orientationchange', schedule)
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('focusout', onFocusOut, true)
    root.style.removeProperty('--vvh')
    root.style.removeProperty('--vv-top')
    root.style.removeProperty('--kb-inset')
    delete root.dataset.kb
  }
}

let scrollLockCount = 0
let prevBodyOverflow = ''
let prevHtmlOverflow = ''

/** Reference-counted scroll lock shared by modals, drawers, and fullscreen sheets. */
export function lockBodyScroll(): () => void {
  if (typeof document === 'undefined') return () => {}
  if (scrollLockCount === 0) {
    prevBodyOverflow = document.body.style.overflow
    prevHtmlOverflow = document.documentElement.style.overflow
    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
  }
  scrollLockCount++
  let released = false
  return () => {
    if (released) return
    released = true
    scrollLockCount = Math.max(0, scrollLockCount - 1)
    if (scrollLockCount === 0) {
      document.body.style.overflow = prevBodyOverflow
      document.documentElement.style.overflow = prevHtmlOverflow
    }
  }
}

const MODAL_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Traps Tab focus inside an aria-modal container, moves initial focus in on mount/activation,
 * and restores focus to the triggering element on unmount/deactivation.
 */
export function useModalFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  active = true,
  deferSelector = '.lm-select-pop, .palette-backdrop, dialog[open]',
) {
  useEffect(() => {
    if (!active) return
    const box = containerRef.current
    if (!box) return
    const opener = document.activeElement as HTMLElement | null
    if (!box.contains(opener)) {
      if (isCoarsePointer()) {
        box.focus({ preventScroll: true })
      } else {
        const first = box.querySelector<HTMLElement>(MODAL_FOCUSABLE)
        ;(first || box).focus({ preventScroll: true })
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || isIMEEvent(event) || event.defaultPrevented) return
      const currentBox = containerRef.current
      if (!currentBox) return
      if (deferSelector) {
        const higher = document.querySelectorAll(deferSelector)
        for (const el of higher) {
          if (el !== currentBox && !currentBox.contains(el)) return
        }
      }
      const nodes = [...currentBox.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE)].filter(
        (el) => el.offsetParent !== null || el === document.activeElement,
      )
      if (!nodes.length) {
        event.preventDefault()
        currentBox.focus({ preventScroll: true })
        return
      }
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      const current = document.activeElement as HTMLElement | null
      const inside = !!current && currentBox.contains(current) && current !== currentBox
      if (!inside) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus({ preventScroll: true })
      } else if (event.shiftKey && current === first) {
        event.preventDefault()
        last.focus({ preventScroll: true })
      } else if (!event.shiftKey && current === last) {
        event.preventDefault()
        first.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (opener && opener.isConnected && opener.focus && !(isCoarsePointer() && isEditableElement(opener))) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [active, containerRef, deferSelector])
}
