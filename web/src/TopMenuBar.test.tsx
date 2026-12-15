/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TopMenuBar, resetChromeClickForTest } from './TopMenuBar'
import type { RailPage } from './rail'

afterEach(() => {
  resetChromeClickForTest()
})

vi.mock('./NotificationBell', () => ({
  NotificationBell: () => <button type="button" aria-label="通知中心" />,
}))

const samplePages: RailPage[] = [
  { href: '#/alerts', glyph: 'bell', label: '告警', count: 2, match: false },
  { href: '#/lan', glyph: 'lan', label: '内网', count: 1, match: false },
  { href: '#/settings', glyph: 'settings', label: '设置', match: false },
]

function renderBar(overrides: Partial<Parameters<typeof TopMenuBar>[0]> = {}) {
  const onOpenShortcuts = vi.fn()
  const onToggleTheme = vi.fn()
  const onOpenSearch = vi.fn()
  render(
    <TopMenuBar
      isMobile={false}
      title="测试面板"
      hash="#/"
      brand={<a href="#/">lgmon</a>}
      rail={false}
      toggleRail={vi.fn()}
      onOpenDrawer={vi.fn()}
      boardsActive
      pages={samplePages}
      guest={false}
      launcher={false}
      theme="light"
      onToggleTheme={onToggleTheme}
      assistant={false}
      onToggleAssistant={vi.fn()}
      onOpenSearch={onOpenSearch}
      onOpenShortcuts={onOpenShortcuts}
      liveConnected
      liveState="实时"
      liveTitle="实时连接"
      onRefresh={vi.fn()}
      accountNode={<a href="#/settings/account">demo@example.com</a>}
      {...overrides}
    />,
  )
  return { onOpenShortcuts, onToggleTheme, onOpenSearch }
}

describe('TopMenuBar', () => {
  it('renders primary nav items including Settings and opens/closes Settings quick menu cleanly', () => {
    const { onOpenShortcuts, onToggleTheme } = renderBar()
    const nav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(nav).getByRole('link', { name: '看板' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('link', { name: /告警/ })).toHaveTextContent('2')
    expect(within(nav).getByRole('link', { name: /内网/ })).toHaveTextContent('1')
    expect(within(nav).getByRole('link', { name: '设置' })).toHaveAttribute('href', '#/settings')

    const caret = within(nav).getByRole('button', { name: '设置快捷菜单' })
    fireEvent.click(caret)
    const menu = screen.getByRole('menu', { name: '设置快捷菜单' })
    expect(within(menu).getByRole('menuitem', { name: '存储与自动瘦身' })).toHaveAttribute('href', '#/settings/storage')
    expect(within(menu).getByRole('menuitem', { name: '通知与弹窗' })).toHaveAttribute(
      'href',
      '#/settings/notifications',
    )

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: '设置快捷菜单' })).not.toBeInTheDocument()

    fireEvent.click(caret)
    fireEvent.click(screen.getByRole('menuitem', { name: /键盘快捷键/ }))
    expect(onOpenShortcuts).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu', { name: '设置快捷菜单' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '切换到深色' }))
    expect(onToggleTheme).toHaveBeenCalledTimes(1)
  })

  it('shows compact window and browser buttons in desktop launcher mode and hides account for guests', () => {
    const { rerender } = render(
      <TopMenuBar
        isMobile={false}
        title="测试"
        hash="#/"
        brand={<a href="#/">lgmon</a>}
        rail={false}
        toggleRail={vi.fn()}
        onOpenDrawer={vi.fn()}
        boardsActive
        pages={samplePages}
        guest={false}
        launcher
        theme="light"
        onToggleTheme={vi.fn()}
        assistant={false}
        onToggleAssistant={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenShortcuts={vi.fn()}
        liveConnected
        liveState="实时"
        liveTitle="实时"
        onRefresh={vi.fn()}
        accountNode={<a href="#/settings/account">demo@example.com</a>}
      />,
    )
    expect(screen.getByRole('button', { name: '概览小窗' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '网页版' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'demo@example.com' })).toBeInTheDocument()

    rerender(
      <TopMenuBar
        isMobile={false}
        title="访客"
        hash="#/"
        brand={<a href="#/">lgmon</a>}
        rail={false}
        toggleRail={vi.fn()}
        onOpenDrawer={vi.fn()}
        boardsActive
        pages={[samplePages[0]]}
        guest
        launcher={false}
        theme="dark"
        onToggleTheme={vi.fn()}
        assistant={false}
        onToggleAssistant={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenShortcuts={vi.fn()}
        liveConnected
        liveState="实时"
        liveTitle="实时"
        onRefresh={vi.fn()}
        accountNode={<a href="#/settings/account">demo@example.com</a>}
      />,
    )
    expect(screen.queryByRole('link', { name: 'demo@example.com' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '设置快捷菜单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '概览小窗' })).not.toBeInTheDocument()
  })

  it('adaptively raises and relaxes data-compact via ResizeObserver to eliminate overflow', () => {
    const callbacks: Array<() => void> = []
    const origRO = globalThis.ResizeObserver
    globalThis.ResizeObserver = class MockRO {
      cb: () => void
      constructor(cb: ResizeObserverCallback) {
        this.cb = () => cb([], this as unknown as ResizeObserver)
        callbacks.push(this.cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    try {
      let available = 1120
      const tierWidths: Record<string, number> = {
        '0': 1340,
        '1': 1250,
        '2': 1140,
        '3': 1020,
        '4': 940,
        '5': 810,
      }
      renderBar({
        launcher: true,
        customChrome: true,
        pages: [
          ...samplePages.slice(0, 2),
          { href: '#/admin/growth', glyph: 'graph', label: '应用发展', match: false },
          samplePages[2],
        ],
        visitorsNode: <button type="button">访客 0</button>,
      })
      const header = screen.getByRole('banner', { name: '顶部菜单栏' })
      Object.defineProperty(header, 'clientWidth', { configurable: true, get: () => available })
      Object.defineProperty(header, 'scrollWidth', {
        configurable: true,
        get: () => tierWidths[header.dataset.compact ?? '0'] ?? 1340,
      })

      act(() => callbacks.forEach((fn) => fn()))
      expect(header).toHaveAttribute('data-compact', '3')

      available = 850
      act(() => callbacks.forEach((fn) => fn()))
      expect(header).toHaveAttribute('data-compact', '5')

      available = 1440
      act(() => callbacks.forEach((fn) => fn()))
      expect(header).toHaveAttribute('data-compact', '0')
    } finally {
      globalThis.ResizeObserver = origRO
    }
  })

  it('renders custom frameless titlebar controls, handles drag/double-click, and preserves controls on narrow mobile width', () => {
    const onDragStart = vi.fn()
    const onResizeTop = vi.fn()
    const onMinimize = vi.fn()
    const onToggleMaximize = vi.fn()
    const onCloseWindow = vi.fn()

    const { rerender } = render(
      <TopMenuBar
        isMobile={false}
        title="核心服务"
        hash="#/"
        brand={<a href="#/">lgmon</a>}
        rail={false}
        toggleRail={vi.fn()}
        onOpenDrawer={vi.fn()}
        boardsActive
        pages={samplePages}
        guest={false}
        launcher
        customChrome
        maximized={false}
        onDragStart={onDragStart}
        onResizeTop={onResizeTop}
        onMinimize={onMinimize}
        onToggleMaximize={onToggleMaximize}
        onCloseWindow={onCloseWindow}
        theme="light"
        onToggleTheme={vi.fn()}
        assistant={false}
        onToggleAssistant={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenShortcuts={vi.fn()}
        liveConnected
        liveState="实时"
        liveTitle="实时"
        onRefresh={vi.fn()}
      />,
    )

    const header = screen.getByRole('banner', { name: '顶部菜单栏' })
    // Clicking an interactive nav link must not initiate a window drag.
    fireEvent.mouseDown(screen.getByRole('link', { name: '看板' }), { button: 0, clientX: 200, clientY: 20 })
    expect(onDragStart).not.toHaveBeenCalled()

    // First click on blank header surface starts native drag; quick second click toggles maximize even if detail resets to 1.
    fireEvent.mouseDown(header, { button: 0, detail: 1, clientX: 600, clientY: 18 })
    expect(onDragStart).toHaveBeenCalledTimes(1)
    fireEvent.mouseDown(header, { button: 0, detail: 1, clientX: 601, clientY: 18 })
    expect(onToggleMaximize).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '最小化' }))
    fireEvent.click(screen.getByRole('button', { name: '最大化' }))
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onMinimize).toHaveBeenCalledTimes(1)
    expect(onToggleMaximize).toHaveBeenCalledTimes(2)
    expect(onCloseWindow).toHaveBeenCalledTimes(1)

    const resizeStrip = header.querySelector('.lm-win-resize-top')
    expect(resizeStrip).not.toBeNull()
    fireEvent.mouseDown(resizeStrip!, { button: 0, clientX: 4, clientY: 1 })
    fireEvent.mouseDown(resizeStrip!, { button: 0, clientX: 400, clientY: 1 })
    expect(onResizeTop).toHaveBeenNthCalledWith(1, 'top-left')
    expect(onResizeTop).toHaveBeenNthCalledWith(2, 'top')

    // Maximized hides the top resize strip and switches tooltip to Restore.
    rerender(
      <TopMenuBar
        isMobile
        title="核心服务"
        hash="#/"
        brand={<a href="#/">lgmon</a>}
        rail={false}
        toggleRail={vi.fn()}
        onOpenDrawer={vi.fn()}
        boardsActive
        pages={samplePages}
        guest={false}
        launcher
        customChrome
        maximized
        onMinimize={onMinimize}
        onToggleMaximize={onToggleMaximize}
        onCloseWindow={onCloseWindow}
        theme="light"
        onToggleTheme={vi.fn()}
        assistant={false}
        onToggleAssistant={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenShortcuts={vi.fn()}
        liveConnected
        liveState="实时"
        liveTitle="实时"
        onRefresh={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: '向下还原' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '关闭' })).toBeInTheDocument()
    expect(document.querySelector('.lm-win-resize-top')).toBeNull()
  })

  it('renders profileNode next to accountNode on desktop and inside mobile actions when non-guest', () => {
    const { rerender } = render(
      <TopMenuBar
        isMobile={false}
        title="测试"
        hash="#/"
        brand={<a href="#/">lgmon</a>}
        rail={false}
        toggleRail={vi.fn()}
        onOpenDrawer={vi.fn()}
        boardsActive
        pages={samplePages}
        guest={false}
        launcher={false}
        theme="light"
        onToggleTheme={vi.fn()}
        assistant={false}
        onToggleAssistant={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenShortcuts={vi.fn()}
        liveConnected
        liveState="实时"
        liveTitle="实时"
        onRefresh={vi.fn()}
        accountNode={<a href="#/settings/account">demo@example.com</a>}
        profileNode={<button type="button" aria-label="本机头像菜单">AV</button>}
      />,
    )
    const emailLink = screen.getByRole('link', { name: 'demo@example.com' })
    const avatarBtn = screen.getByRole('button', { name: '本机头像菜单' })
    expect(emailLink.compareDocumentPosition(avatarBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    rerender(
      <TopMenuBar
        isMobile
        title="测试"
        hash="#/"
        brand={<a href="#/">lgmon</a>}
        rail={false}
        toggleRail={vi.fn()}
        onOpenDrawer={vi.fn()}
        boardsActive
        pages={samplePages}
        guest={false}
        launcher={false}
        theme="light"
        onToggleTheme={vi.fn()}
        assistant={false}
        onToggleAssistant={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenShortcuts={vi.fn()}
        liveConnected
        liveState="实时"
        liveTitle="实时"
        onRefresh={vi.fn()}
        profileNode={<button type="button" aria-label="本机头像菜单">AV</button>}
      />,
    )
    expect(screen.getByRole('button', { name: '本机头像菜单' })).toBeInTheDocument()

    // Guests never see the local account avatar menu.
    rerender(
      <TopMenuBar
        isMobile={false}
        title="访客"
        hash="#/"
        brand={<a href="#/">lgmon</a>}
        rail={false}
        toggleRail={vi.fn()}
        onOpenDrawer={vi.fn()}
        boardsActive
        pages={samplePages}
        guest
        launcher={false}
        theme="light"
        onToggleTheme={vi.fn()}
        assistant={false}
        onToggleAssistant={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenShortcuts={vi.fn()}
        liveConnected
        liveState="实时"
        liveTitle="实时"
        onRefresh={vi.fn()}
        profileNode={<button type="button" aria-label="本机头像菜单">AV</button>}
      />,
    )
    expect(screen.queryByRole('button', { name: '本机头像菜单' })).not.toBeInTheDocument()
  })
})
