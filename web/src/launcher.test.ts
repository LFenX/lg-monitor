/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  inLauncher,
  openCurrentInBrowser,
  setHostWindowMode,
  syncHostTheme,
  syncHostTitle,
} from './launcher'
import type { Host } from './launcher'

const win = window as unknown as Host

afterEach(() => {
  delete win.lgmonLauncher
  delete win.lgmonDesktop
  delete win.chrome
})

describe('Windows desktop host bridge helpers', () => {
  it('stays silent when running inside a regular browser', () => {
    expect(inLauncher()).toBe(false)
    expect(() => {
      syncHostTheme('dark')
      syncHostTitle('核心服务总览')
      setHostWindowMode('compact')
      openCurrentInBrowser('#/alerts')
    }).not.toThrow()
  })

  it('posts theme, title, window-mode, and open-browser messages inside lgmon-window', () => {
    const sent: Record<string, unknown>[] = []
    win.lgmonLauncher = true
    win.chrome = { webview: { postMessage: vi.fn((raw: string) => sent.push(JSON.parse(raw))) } }

    expect(inLauncher()).toBe(true)
    syncHostTheme('dark')
    syncHostTitle('核心服务总览')
    syncHostTitle('lgmon')
    setHostWindowMode('compact')
    setHostWindowMode('desktop')
    openCurrentInBrowser('#/boards/core')

    expect(sent).toEqual([
      { type: 'theme', theme: 'dark' },
      { type: 'title', title: '核心服务总览 — lgmon' },
      { type: 'title', title: 'lgmon' },
      { type: 'window-mode', mode: 'compact' },
      { type: 'window-mode', mode: 'desktop' },
      { type: 'open-browser', url: window.location.origin + window.location.pathname + '#/boards/core' },
    ])
  })
})
