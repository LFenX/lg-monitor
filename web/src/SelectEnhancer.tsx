/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getVisualViewportRect, isCoarsePointer, isIMEEvent } from './viewport'

type SelectEntry =
  | { kind: 'group'; key: string; label: string }
  | {
      kind: 'option'
      key: string
      index: number
      value: string
      label: string
      disabled: boolean
      selected: boolean
    }

type ActiveSelect = {
  el: HTMLSelectElement
  id: string
  entries: SelectEntry[]
  optionIndices: number[]
  activeIndex: number
  value: string
}

type PopPos = {
  left: number
  top?: number
  bottom?: number
  minWidth: number
  maxWidth: number
  maxHeight: number
  placement: 'down' | 'up'
}

const nativeValueSetter =
  typeof HTMLSelectElement !== 'undefined'
    ? Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    : undefined

function isEnhanceableSelect(target: EventTarget | null): target is HTMLSelectElement {
  if (!(target instanceof HTMLSelectElement)) return false
  if (target.disabled || target.multiple || target.size > 1) return false
  if (target.dataset.nativeSelect === 'true') return false
  return true
}

function readEntries(select: HTMLSelectElement): {
  entries: SelectEntry[]
  optionIndices: number[]
  selectedIdx: number
} {
  const entries: SelectEntry[] = []
  const optionIndices: number[] = []
  let optCounter = 0
  let selectedIdx = -1

  const pushOption = (opt: HTMLOptionElement, groupDisabled = false) => {
    if (opt.hidden) return
    const disabled = opt.disabled || groupDisabled
    const selected = opt.selected || (selectedIdx === -1 && opt.value === select.value)
    const idx = optCounter++
    entries.push({
      kind: 'option',
      key: `o-${idx}-${opt.value}`,
      index: idx,
      value: opt.value,
      label: (opt.label || opt.textContent || '').trim(),
      disabled,
      selected,
    })
    if (!disabled) optionIndices.push(idx)
    if (selected && !disabled) selectedIdx = idx
  }

  let groupCounter = 0
  for (const child of Array.from(select.children)) {
    if (child instanceof HTMLOptGroupElement) {
      if (child.hidden) continue
      const label = (child.label || '').trim()
      if (label) {
        entries.push({ kind: 'group', key: `g-${groupCounter++}-${label}`, label })
      }
      for (const nested of Array.from(child.children)) {
        if (nested instanceof HTMLOptionElement) pushOption(nested, child.disabled)
      }
    } else if (child instanceof HTMLOptionElement) {
      pushOption(child, false)
    }
  }

  if (selectedIdx === -1 && optionIndices.length > 0) {
    selectedIdx = optionIndices[0]
  }
  return { entries, optionIndices, selectedIdx }
}

function computePosition(select: HTMLSelectElement, menuWidthHint = 0): PopPos {
  const rect = select.getBoundingClientRect()
  const vp = getVisualViewportRect()
  const vw = vp.width || 1024
  const pad = 8
  const gap = 6
  const spaceBelow = Math.max(0, vp.bottom - rect.bottom - pad - gap)
  const spaceAbove = Math.max(0, rect.top - vp.top - pad - gap)
  const placement: 'down' | 'up' = spaceBelow >= 190 || spaceBelow >= spaceAbove ? 'down' : 'up'
  const avail = placement === 'down' ? spaceBelow : spaceAbove
  const maxHeight = Math.max(96, Math.min(312, avail))
  const minWidth = Math.min(Math.max(Math.ceil(rect.width), 132), vw - pad * 2)
  const maxWidth = Math.min(Math.max(minWidth, 340), vw - pad * 2)
  const estWidth = Math.min(maxWidth, Math.max(minWidth, menuWidthHint))
  let left = rect.left
  if (left + estWidth > vp.right - pad) left = rect.right - estWidth
  left = Math.max(vp.left + pad, Math.min(left, vp.right - pad - estWidth))

  if (placement === 'down') {
    return { left: Math.round(left), top: Math.round(rect.bottom + gap), minWidth, maxWidth, maxHeight, placement }
  }
  const layoutH = window.innerHeight || document.documentElement.clientHeight || vp.bottom
  return {
    left: Math.round(left),
    bottom: Math.round(layoutH - rect.top + gap),
    minWidth,
    maxWidth,
    maxHeight,
    placement,
  }
}

function commitSelectValue(select: HTMLSelectElement, value: string) {
  const changed = select.value !== value
  if (changed) {
    if (nativeValueSetter) nativeValueSetter.call(select, value)
    else select.value = value
    select.dispatchEvent(new Event('input', { bubbles: true }))
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

let seq = 0

/**
 * Replaces the native OS popup menu of every single-select `<select>` with a themed Bohemian
 * portal listbox, while preserving real `<select>` semantics, labels, `role="combobox"`, and
 * programmatic `selectOption` / `selectOptions` test helpers across the entire app.
 */
export function SelectEnhancer() {
  const [active, setActive] = useState<ActiveSelect | null>(null)
  const [pos, setPos] = useState<PopPos | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const activeRef = useRef<ActiveSelect | null>(null)
  const typeBufferRef = useRef<{ text: string; at: number }>({ text: '', at: 0 })

  activeRef.current = active

  useEffect(() => {
    const close = (refocus = false) => {
      const current = activeRef.current
      if (!current) return
      delete current.el.dataset.selectOpen
      current.el.removeAttribute('aria-expanded')
      current.el.removeAttribute('aria-controls')
      activeRef.current = null
      setActive(null)
      setPos(null)
      if (refocus && current.el.isConnected) {
        current.el.focus({ preventScroll: true })
      }
    }

    const openFor = (select: HTMLSelectElement, initialOffset = 0) => {
      const prev = activeRef.current
      if (prev && prev.el !== select) {
        delete prev.el.dataset.selectOpen
        prev.el.removeAttribute('aria-expanded')
        prev.el.removeAttribute('aria-controls')
      }
      const { entries, optionIndices, selectedIdx } = readEntries(select)
      if (optionIndices.length === 0) return
      let startIndex = selectedIdx
      if (initialOffset !== 0) {
        const posInEnabled = Math.max(0, optionIndices.indexOf(selectedIdx))
        const nextPos = (posInEnabled + initialOffset + optionIndices.length) % optionIndices.length
        startIndex = optionIndices[nextPos]
      }
      const id = `lm-sel-pop-${++seq}`
      select.dataset.selectOpen = 'true'
      select.setAttribute('aria-expanded', 'true')
      select.setAttribute('aria-controls', id)
      const next: ActiveSelect = {
        el: select,
        id,
        entries,
        optionIndices,
        activeIndex: startIndex,
        value: select.value,
      }
      activeRef.current = next
      setPos(computePosition(select))
      setActive(next)
    }

    const MODAL_BACKDROP_SEL = '.lm-overlay, dialog[open], .lm-admin, .agent-sheet-scrim, .palette-backdrop'
    let suppressBackdropTarget: EventTarget | null = null
    let suppressTimer: ReturnType<typeof setTimeout> | undefined

    const clearBackdropSuppression = () => {
      suppressBackdropTarget = null
      if (suppressTimer) {
        clearTimeout(suppressTimer)
        suppressTimer = undefined
      }
    }

    const armBackdropSuppression = (target: EventTarget | null) => {
      clearBackdropSuppression()
      suppressBackdropTarget = target
      suppressTimer = setTimeout(clearBackdropSuppression, 400)
    }

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || event.defaultPrevented) return
      const target = event.target
      if (suppressBackdropTarget && target === suppressBackdropTarget) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      // Keep focus inside select while pressing an option item inside the custom popup.
      if (target instanceof Node && popRef.current?.contains(target)) {
        event.preventDefault()
        return
      }
      if (isEnhanceableSelect(target)) {
        // On touch devices (iOS/Android), let the native OS wheel/sheet picker handle <select>
        // so both native and custom menus never open on top of each other.
        if (isCoarsePointer()) return
        // Suppress Chromium/WebView2/Firefox/Safari native OS dropdown popup.
        event.preventDefault()
        target.focus({ preventScroll: true })
        if (activeRef.current?.el === target) {
          close(false)
        } else {
          openFor(target)
        }
        return
      }
      if (activeRef.current) {
        if (target instanceof Element && target.matches(MODAL_BACKDROP_SEL)) {
          event.preventDefault()
          event.stopPropagation()
          armBackdropSuppression(target)
        }
        close(false)
      }
    }

    const onOutsidePointerDown = (event: PointerEvent) => {
      const current = activeRef.current
      if (!current) return
      const target = event.target
      if (target === current.el || (target instanceof Node && popRef.current?.contains(target))) return
      if (target instanceof Element && target.matches(MODAL_BACKDROP_SEL)) {
        event.stopPropagation()
        armBackdropSuppression(target)
      }
      close(false)
    }

    const onOutsideClick = (event: MouseEvent) => {
      if (!suppressBackdropTarget) return
      const matched = event.target === suppressBackdropTarget
      clearBackdropSuppression()
      if (matched) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (isIMEEvent(event)) return
      const current = activeRef.current
      if (current) {
        if (!current.el.isConnected || current.el.disabled) {
          close(false)
          return
        }
        const key = event.key
        if (key === 'Escape') {
          // Stop Escape here so closing a dropdown inside a Dialog never dismisses the Dialog.
          event.preventDefault()
          event.stopPropagation()
          event.stopImmediatePropagation()
          close(true)
          return
        }
        if (key === 'Tab') {
          close(false)
          return
        }
        if (key === 'ArrowDown' || key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          const list = current.optionIndices
          if (!list.length) return
          const curPos = list.indexOf(current.activeIndex)
          const step = key === 'ArrowDown' ? 1 : -1
          const nextPos = curPos === -1 ? 0 : (curPos + step + list.length) % list.length
          const nextIndex = list[nextPos]
          activeRef.current = { ...current, activeIndex: nextIndex }
          setActive((prev) => (prev ? { ...prev, activeIndex: nextIndex } : prev))
          return
        }
        if (key === 'Home' || key === 'End') {
          event.preventDefault()
          event.stopPropagation()
          const list = current.optionIndices
          if (!list.length) return
          const targetIdx = key === 'Home' ? list[0] : list[list.length - 1]
          activeRef.current = { ...current, activeIndex: targetIdx }
          setActive((prev) => (prev ? { ...prev, activeIndex: targetIdx } : prev))
          return
        }
        if (key === 'Enter' || key === ' ') {
          event.preventDefault()
          event.stopPropagation()
          const chosen = current.entries.find(
            (e): e is Extract<SelectEntry, { kind: 'option' }> =>
              e.kind === 'option' && e.index === current.activeIndex && !e.disabled,
          )
          const el = current.el
          close(true)
          if (chosen) commitSelectValue(el, chosen.value)
          return
        }
        if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const now = Date.now()
          const buf = typeBufferRef.current
          const text = now - buf.at < 650 ? buf.text + key.toLowerCase() : key.toLowerCase()
          typeBufferRef.current = { text, at: now }
          const opts = current.entries.filter(
            (e): e is Extract<SelectEntry, { kind: 'option' }> => e.kind === 'option' && !e.disabled,
          )
          const match =
            opts.find((o) => o.label.toLowerCase().startsWith(text)) ||
            opts.find((o) => o.label.toLowerCase().includes(text))
          if (match) {
            event.preventDefault()
            setActive((prev) => (prev ? { ...prev, activeIndex: match.index } : prev))
          }
        }
        return
      }

      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      if (!isEnhanceableSelect(event.target)) return
      if (event.key === ' ' || event.key === 'Enter' || event.key === 'F4') {
        event.preventDefault()
        openFor(event.target)
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        openFor(event.target, 1)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        openFor(event.target, -1)
      }
    }

    let syncRaf = 0
    const syncPositionNow = () => {
      syncRaf = 0
      const current = activeRef.current
      if (!current) return
      if (!current.el.isConnected || current.el.disabled) {
        close(false)
        return
      }
      const rect = current.el.getBoundingClientRect()
      const vp = getVisualViewportRect()
      if (rect.width === 0 && rect.height === 0) {
        close(false)
        return
      }
      if (rect.bottom < vp.top || rect.top > vp.bottom) {
        close(false)
        return
      }
      setPos(computePosition(current.el, popRef.current?.offsetWidth || 0))
    }

    const onSyncPosition = (event: Event) => {
      if (!activeRef.current) return
      if (event.target instanceof Node && popRef.current?.contains(event.target)) return
      if (syncRaf) return
      if (typeof requestAnimationFrame === 'function') {
        syncRaf = requestAnimationFrame(syncPositionNow)
      } else {
        syncPositionNow()
      }
    }

    const onDismiss = () => close(false)

    const onBlurWindow = () => close(false)

    const onFocusIn = (event: FocusEvent) => {
      const current = activeRef.current
      if (!current) return
      const t = event.target
      if (t === current.el || (t instanceof Node && popRef.current?.contains(t))) return
      close(false)
    }

    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('pointerdown', onOutsidePointerDown, true)
    document.addEventListener('click', onOutsideClick, true)
    window.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('focusin', onFocusIn, true)
    window.addEventListener('resize', onSyncPosition, { passive: true })
    window.addEventListener('lgmon-vv', onSyncPosition)
    window.addEventListener('scroll', onSyncPosition, { passive: true, capture: true })
    window.addEventListener('hashchange', onDismiss)
    window.addEventListener('blur', onBlurWindow)
    document.addEventListener('fullscreenchange', onDismiss)

    return () => {
      if (syncRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncRaf)
      clearBackdropSuppression()
      close(false)
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('pointerdown', onOutsidePointerDown, true)
      document.removeEventListener('click', onOutsideClick, true)
      window.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('focusin', onFocusIn, true)
      window.removeEventListener('resize', onSyncPosition)
      window.removeEventListener('lgmon-vv', onSyncPosition)
      window.removeEventListener('scroll', onSyncPosition, true)
      window.removeEventListener('hashchange', onDismiss)
      window.removeEventListener('blur', onBlurWindow)
      document.removeEventListener('fullscreenchange', onDismiss)
    }
  }, [])

  // Refine horizontal clamping after the popup renders with its natural content width.
  useLayoutEffect(() => {
    if (!active || !popRef.current) return
    const measuredWidth = popRef.current.offsetWidth
    if (measuredWidth > 0) {
      setPos((prev) => {
        const next = computePosition(active.el, measuredWidth)
        if (
          prev &&
          prev.left === next.left &&
          prev.top === next.top &&
          prev.bottom === next.bottom &&
          prev.maxHeight === next.maxHeight
        ) {
          return prev
        }
        return next
      })
    }
  }, [active?.id, active?.el])

  // Keep keyboard-highlighted or initially selected option visible inside the scrollable popup.
  useEffect(() => {
    if (!active || !popRef.current) return
    const item = popRef.current.querySelector<HTMLElement>(`[data-opt-idx="${active.activeIndex}"]`)
    item?.scrollIntoView?.({ block: 'nearest' })
  }, [active?.activeIndex, active?.id])

  if (!active || !pos || typeof document === 'undefined') return null

  // Native <dialog open> runs in the browser Top Layer and marks document.body inert, so portal inside it.
  const topDialog = active.el.closest('dialog[open]')
  const container =
    topDialog instanceof HTMLElement
      ? topDialog
      : document.fullscreenElement instanceof HTMLElement
        ? document.fullscreenElement
        : document.body

  const pick = (value: string) => {
    const el = active.el
    delete el.dataset.selectOpen
    el.removeAttribute('aria-expanded')
    el.removeAttribute('aria-controls')
    activeRef.current = null
    setActive(null)
    setPos(null)
    commitSelectValue(el, value)
    if (el.isConnected) el.focus({ preventScroll: true })
  }

  return createPortal(
    <div
      ref={popRef}
      id={active.id}
      className="lm-select-pop"
      data-placement={pos.placement}
      role="listbox"
      aria-label={active.el.getAttribute('aria-label') || undefined}
      style={{
        left: pos.left,
        top: pos.top,
        bottom: pos.bottom,
        minWidth: pos.minWidth,
        maxWidth: pos.maxWidth,
        maxHeight: pos.maxHeight,
      }}
    >
      {active.entries.map((entry) => {
        if (entry.kind === 'group') {
          return (
            <div key={entry.key} className="lm-select-group" role="presentation">
              {entry.label}
            </div>
          )
        }
        const isHighlighted = entry.index === active.activeIndex
        const isSelected = entry.value === active.value && entry.selected
        return (
          <button
            key={entry.key}
            type="button"
            role="option"
            tabIndex={-1}
            data-opt-idx={entry.index}
            data-active={isHighlighted ? 'true' : undefined}
            aria-selected={isSelected}
            disabled={entry.disabled}
            className="lm-select-opt"
            onMouseEnter={() => {
              if (!entry.disabled && active.activeIndex !== entry.index) {
                setActive((prev) => (prev ? { ...prev, activeIndex: entry.index } : prev))
              }
            }}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (!entry.disabled) pick(entry.value)
            }}
          >
            <span className="lm-select-opt-label">{entry.label}</span>
            {isSelected && (
              <svg
                className="lm-select-check"
                viewBox="0 0 20 20"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4.5 10.5l3.5 3.5 7.5-8" />
              </svg>
            )}
          </button>
        )
      })}
    </div>,
    container,
  )
}
