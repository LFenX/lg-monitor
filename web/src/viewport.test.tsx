/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { copyTextFallback } from './export'
import { SelectEnhancer } from './SelectEnhancer'
import {
  getVisualViewportRect,
  installVisualViewportSync,
  isIMEEvent,
  useIMEComposition,
} from './viewport'

function installFakeVisualViewport(initial: { width: number; height: number; offsetTop?: number; offsetLeft?: number }) {
  const listeners = new Map<string, Set<() => void>>()
  const state = {
    width: initial.width,
    height: initial.height,
    offsetTop: initial.offsetTop ?? 0,
    offsetLeft: initial.offsetLeft ?? 0,
    scale: 1,
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(fn)
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn)
    },
    emit(type: string) {
      for (const fn of listeners.get(type) || []) fn()
    },
  }
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    value: state,
  })
  return state
}

const origMatchMedia = window.matchMedia

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: origMatchMedia })
})

describe('viewport & virtual keyboard sync', () => {
  it('tracks iOS Safari visualViewport shrink and offsetTop cleanly', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 })
    const vv = installFakeVisualViewport({ width: 390, height: 844, offsetTop: 0 })
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })

    const vvEvents: CustomEvent[] = []
    const onVV = (ev: Event) => vvEvents.push(ev as CustomEvent)
    window.addEventListener('lgmon-vv', onVV)

    const dispose = installVisualViewportSync()
    const root = document.documentElement
    expect(root.style.getPropertyValue('--vvh')).toBe('844px')
    expect(root.style.getPropertyValue('--vv-top')).toBe('0px')
    expect(root.dataset.kb).toBeUndefined()

    // Focus an input and simulate iOS virtual keyboard opening (resizes visual viewport only).
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.focus()
    vv.height = 500
    vv.offsetTop = 24
    vv.emit('resize')

    expect(root.style.getPropertyValue('--vvh')).toBe('500px')
    expect(root.style.getPropertyValue('--vv-top')).toBe('24px')
    expect(root.style.getPropertyValue('--kb-inset')).toBe('320px')
    expect(root.dataset.kb).toBe('open')
    expect(getVisualViewportRect()).toMatchObject({ top: 24, height: 500, bottom: 524 })
    expect(vvEvents.at(-1)?.detail).toMatchObject({ height: 500, top: 24, kbOpen: true })

    // Close virtual keyboard.
    vv.height = 844
    vv.offsetTop = 0
    vv.emit('resize')
    expect(root.dataset.kb).toBeUndefined()
    expect(root.style.getPropertyValue('--kb-inset')).toBe('0px')

    dispose()
    textarea.remove()
    window.removeEventListener('lgmon-vv', onVV)
    expect(root.style.getPropertyValue('--vvh')).toBe('')
    rafSpy.mockRestore()
  })

  it('detects virtual keyboard under Android interactive-widget=resizes-content', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 412 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 820 })
    const vv = installFakeVisualViewport({ width: 412, height: 820, offsetTop: 0 })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })

    const dispose = installVisualViewportSync()
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()

    // Under resizes-content, BOTH innerHeight and visualViewport.height shrink together.
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 470 })
    vv.height = 470
    vv.emit('resize')

    expect(document.documentElement.dataset.kb).toBe('open')
    expect(document.documentElement.style.getPropertyValue('--vvh')).toBe('470px')

    dispose()
    input.remove()
  })
})

describe('CJK IME composition guard', () => {
  it('blocks Enter/Escape during composition and WebKit immediate post-compositionend Enter', () => {
    expect(isIMEEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))).toBe(true)
    expect(isIMEEvent(new KeyboardEvent('keydown', { key: 'Process' }))).toBe(true)

    const key229 = new KeyboardEvent('keydown', { key: 'Enter' })
    Object.defineProperty(key229, 'keyCode', { value: 229 })
    expect(isIMEEvent(key229)).toBe(true)

    const submits = vi.fn()
    function Probe() {
      const ime = useIMEComposition()
      return (
        <input
          aria-label="ime-probe"
          onCompositionStart={ime.onCompositionStart}
          onCompositionEnd={ime.onCompositionEnd}
          onKeyDown={(e) => {
            if (ime.isComposing(e)) return
            if (e.key === 'Enter') submits()
          }}
        />
      )
    }

    render(<Probe />)
    const box = screen.getByLabelText('ime-probe')

    // Active composition + Enter must not submit.
    fireEvent.compositionStart(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(submits).not.toHaveBeenCalled()

    // WebKit fires compositionEnd immediately before confirming Enter keydown.
    fireEvent.compositionEnd(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(submits).not.toHaveBeenCalled()

    // A deliberate second Enter after the grace window submits cleanly.
    const origNow = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => origNow() + 200)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(submits).toHaveBeenCalledTimes(1)
  })
})

describe('mobile touch select & safe clipboard fallback', () => {
  it('does not hijack native <select> on coarse-pointer touch devices', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query === '(pointer: coarse)',
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })),
    })

    render(
      <>
        <SelectEnhancer />
        <select aria-label="mobile-select" defaultValue="a">
          <option value="a">Alpha</option>
          <option value="b">Beta</option>
        </select>
      </>,
    )

    const sel = screen.getByLabelText('mobile-select')
    act(() => {
      fireEvent.mouseDown(sel, { button: 0 })
    })
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('uses readOnly 16px hidden textarea and restores focus in copyTextFallback', () => {
    const btn = document.createElement('button')
    document.body.appendChild(btn)
    btn.focus()

    let observedArea: HTMLTextAreaElement | null = null
    const execSpy = vi.fn(() => {
      observedArea = document.querySelector('textarea[aria-hidden="true"]')
      return true
    })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execSpy })

    const ok = copyTextFallback('sudo lgmon update -y')
    expect(ok).toBe(true)
    expect(observedArea).not.toBeNull()
    expect(observedArea!.readOnly).toBe(true)
    expect(observedArea!.style.fontSize).toBe('16px')
    expect(document.activeElement).toBe(btn)
    expect(document.querySelector('textarea[aria-hidden="true"]')).toBeNull()
    btn.remove()
  })
})
