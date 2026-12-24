/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { initScrollbars, scrollMainToTop } from './scrollbars'

describe('scrollbars', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  it('reveals scrollbar only while actively scrolling and clears after idle', () => {
    vi.useFakeTimers()
    const dispose = initScrollbars()
    const box = document.createElement('div')
    Object.defineProperty(box, 'scrollHeight', { value: 600, configurable: true })
    Object.defineProperty(box, 'clientHeight', { value: 200, configurable: true })
    document.body.appendChild(box)

    expect(box.dataset.sbActive).toBeUndefined()
    box.dispatchEvent(new Event('scroll', { bubbles: false }))
    expect(box.dataset.sbActive).toBe('1')

    vi.advanceTimersByTime(700)
    expect(box.dataset.sbActive).toBeUndefined()
    dispose()
  })

  it('ignores scroll events on non-overflowing containers', () => {
    const dispose = initScrollbars()
    const box = document.createElement('div')
    Object.defineProperty(box, 'scrollHeight', { value: 200, configurable: true })
    Object.defineProperty(box, 'clientHeight', { value: 200, configurable: true })
    document.body.appendChild(box)

    box.dispatchEvent(new Event('scroll', { bubbles: false }))
    expect(box.dataset.sbActive).toBeUndefined()
    dispose()
  })

  it('scrollMainToTop resets both window and .lm-main scroll container', () => {
    const winSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const main = document.createElement('div')
    main.className = 'lm-main'
    const mainSpy = vi.fn()
    main.scrollTo = mainSpy
    document.body.appendChild(main)

    scrollMainToTop()
    expect(winSpy).toHaveBeenCalledWith({ top: 0 })
    expect(mainSpy).toHaveBeenCalledWith({ top: 0 })
    winSpy.mockRestore()
  })

  it('caches computed overflow scrollability in a WeakMap across pointermove frames and invalidates on resize', () => {
    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const flushRaf = () => {
      while (rafQueue.length > 0) rafQueue.shift()?.(performance.now())
    }

    const dispose = initScrollbars()
    const box = document.createElement('div')
    box.style.overflowY = 'auto'
    Object.defineProperty(box, 'scrollHeight', { value: 800, configurable: true })
    Object.defineProperty(box, 'clientHeight', { value: 200, configurable: true })
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 300,
      bottom: 200,
      width: 300,
      height: 200,
      toJSON: () => ({}),
    } as DOMRect)
    document.body.appendChild(box)

    const styleSpy = vi.spyOn(window, 'getComputedStyle')
    try {
      const fireMove = (clientX: number, clientY: number) => {
        const ev = new Event('pointermove', { bubbles: true }) as PointerEvent
        Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
        Object.defineProperty(ev, 'clientX', { value: clientX })
        Object.defineProperty(ev, 'clientY', { value: clientY })
        box.dispatchEvent(ev)
        flushRaf()
      }

      // First hover near right edge reads getComputedStyle once and caches the result.
      fireMove(295, 100)
      expect(box.dataset.sbHot).toBe('1')
      const callsAfterFirst = styleSpy.mock.calls.length
      expect(callsAfterFirst).toBe(1)

      // Subsequent pointermove frames reuse the WeakMap cache without calling getComputedStyle again.
      fireMove(292, 110)
      fireMove(100, 110)
      expect(box.dataset.sbHot).toBeUndefined()
      fireMove(296, 120)
      expect(box.dataset.sbHot).toBe('1')
      expect(styleSpy).toHaveBeenCalledTimes(callsAfterFirst)

      // Window resize invalidates the WeakMap cache so the next pointermove re-reads computed overflow once.
      window.dispatchEvent(new Event('resize'))
      fireMove(295, 125)
      expect(styleSpy).toHaveBeenCalledTimes(callsAfterFirst + 1)
    } finally {
      styleSpy.mockRestore()
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
      dispose()
    }
  })

  it('fast-paths cached non-scrollable ancestors without re-reading scrollHeight or clientHeight', () => {
    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const flushRaf = () => {
      while (rafQueue.length > 0) rafQueue.shift()?.(performance.now())
    }

    const dispose = initScrollbars()
    const clipped = document.createElement('div')
    clipped.style.overflowX = 'hidden'
    clipped.style.overflowY = 'hidden'
    let scrollHeightReads = 0
    Object.defineProperty(clipped, 'scrollHeight', {
      configurable: true,
      get: () => {
        scrollHeightReads++
        return 600
      },
    })
    Object.defineProperty(clipped, 'clientHeight', { value: 200, configurable: true })
    const leaf = document.createElement('span')
    Object.defineProperty(leaf, 'scrollHeight', { value: 20, configurable: true })
    Object.defineProperty(leaf, 'clientHeight', { value: 20, configurable: true })
    clipped.appendChild(leaf)
    document.body.appendChild(clipped)

    const styleSpy = vi.spyOn(window, 'getComputedStyle')
    try {
      const fireMove = (clientX: number, clientY: number) => {
        const ev = new Event('pointermove', { bubbles: true }) as PointerEvent
        Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
        Object.defineProperty(ev, 'clientX', { value: clientX })
        Object.defineProperty(ev, 'clientY', { value: clientY })
        leaf.dispatchEvent(ev)
        flushRaf()
      }

      // First pointermove discovers overflow: hidden and caches { x: false, y: false }.
      fireMove(100, 100)
      expect(scrollHeightReads).toBe(1)
      expect(styleSpy).toHaveBeenCalledTimes(1)

      // Subsequent pointermove frames bail via WeakMap BEFORE touching scrollHeight/clientHeight.
      fireMove(110, 105)
      fireMove(120, 110)
      fireMove(130, 115)
      expect(scrollHeightReads).toBe(1)
      expect(styleSpy).toHaveBeenCalledTimes(1)
    } finally {
      styleSpy.mockRestore()
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
      dispose()
    }
  })
})
