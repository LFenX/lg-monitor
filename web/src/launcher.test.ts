/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  closeHostWindow,
  hasCustomChrome,
  inLauncher,
  minimizeHostWindow,
  openCurrentInBrowser,
  requestHostWindowState,
  setHostWindowMode,
  startHostDrag,
  startHostResizeTop,
  syncHostTheme,
  syncHostTitle,
  toggleHostMaximize,
} from './launcher'
import type { Host } from './launcher'

const win = window as unknown as Host

afterEach(() => {
  delete win.lgmonLauncher
  delete win.lgmonDesktop
  delete win.lgmonCustomChrome
  delete win.chrome
})

describe('Windows desktop host bridge helpers', () => {
  it('stays silent when running inside a regular browser', () => {
    expect(inLauncher()).toBe(false)
    expect(hasCustomChrome()).toBe(false)
    expect(() => {
      syncHostTheme('dark')
      syncHostTitle('核心服务总览')
      setHostWindowMode('compact')
      openCurrentInBrowser('#/alerts')
      startHostDrag()
      startHostResizeTop('top-right')
      minimizeHostWindow()
      toggleHostMaximize()
      closeHostWindow()
      requestHostWindowState()
    }).not.toThrow()
  })

  it('posts theme, title, window-mode, open-browser, and custom chrome messages inside lgmon-window', () => {
    const sent: Record<string, unknown>[] = []
    win.lgmonLauncher = true
    win.lgmonCustomChrome = true
    win.chrome = { webview: { postMessage: vi.fn((raw: string) => sent.push(JSON.parse(raw))) } }

    expect(inLauncher()).toBe(true)
    expect(hasCustomChrome()).toBe(true)
    syncHostTheme('dark')
    syncHostTheme('dark', { bg: '#0c1720', accent: '#2dd4bf', onAccent: '#14161f' })
    syncHostTheme('light', { bg: 'bad-color', accent: '#0f766e', onAccent: 'javascript:1' })
    syncHostTitle('核心服务总览')
    syncHostTitle('lgmon')
    setHostWindowMode('compact')
    setHostWindowMode('desktop')
    openCurrentInBrowser('#/boards/core')
    startHostDrag()
    startHostResizeTop('top-left')
    minimizeHostWindow()
    toggleHostMaximize()
    closeHostWindow()
    requestHostWindowState()

    expect(sent).toEqual([
      { type: 'theme', theme: 'dark' },
      { type: 'theme', theme: 'dark', bg: '#0c1720', accent: '#2dd4bf', onAccent: '#14161f' },
      { type: 'theme', theme: 'light', accent: '#0f766e' },
      { type: 'title', title: '核心服务总览 — lgmon' },
      { type: 'title', title: 'lgmon' },
      { type: 'window-mode', mode: 'compact' },
      { type: 'window-mode', mode: 'desktop' },
      { type: 'open-browser', url: window.location.origin + window.location.pathname + '#/boards/core' },
      { type: 'window-drag' },
      { type: 'window-resize-top', edge: 'top-left' },
      { type: 'window-minimize' },
      { type: 'window-toggle-max' },
      { type: 'window-close' },
      { type: 'window-state-query' },
    ])
  })
})
