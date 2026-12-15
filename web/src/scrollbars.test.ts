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
})
