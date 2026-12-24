/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TopMenuBar,
  clampTierWidthsMonotonic,
  computeCompactLevel,
  resetChromeClickForTest,
} from './TopMenuBar'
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
    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const flushRaf = () => {
      while (rafQueue.length > 0) {
        const next = rafQueue.shift()
        next?.(performance.now())
      }
    }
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

      act(() => {
        callbacks.forEach((fn) => fn())
        flushRaf()
      })
      expect(header).toHaveAttribute('data-compact', '3')

      available = 850
      act(() => {
        callbacks.forEach((fn) => fn())
        flushRaf()
      })
      expect(header).toHaveAttribute('data-compact', '5')

      available = 1440
      act(() => {
        callbacks.forEach((fn) => fn())
        flushRaf()
      })
      expect(header).toHaveAttribute('data-compact', '0')
    } finally {
      globalThis.ResizeObserver = origRO
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
    }
  })

  it('computes compact level in a single slot-read pass, coalesces ResizeObserver into rAF, and narrows MutationObserver', () => {
    expect(computeCompactLevel(1400, [1300, 1200, 1100, 1000, 900, 800])).toBe(0)
    expect(computeCompactLevel(1050, [1300, 1200, 1100, 1000, 900, 800])).toBe(3)
    expect(computeCompactLevel(700, [1300, 1200, 1100, 1000, 900, 800])).toBe(5)

    const roCallbacks: Array<() => void> = []
    const moObserveCalls: MutationObserverInit[] = []
    const origRO = globalThis.ResizeObserver
    const origMO = globalThis.MutationObserver
    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    globalThis.ResizeObserver = class MockRO {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(() => cb([], this as unknown as ResizeObserver))
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    globalThis.MutationObserver = class MockMO {
      observe(_target: Node, opts?: MutationObserverInit) {
        if (opts) moObserveCalls.push(opts)
      }
      disconnect() {}
      takeRecords() {
        return []
      }
    } as unknown as typeof MutationObserver

    try {
      renderBar({ launcher: true })
      const header = screen.getByRole('banner', { name: '顶部菜单栏' })

      // MutationObserver must NOT watch characterData (high-frequency text updates).
      expect(moObserveCalls.length).toBeGreaterThan(0)
      for (const opts of moObserveCalls) {
        expect(opts.characterData).toBeFalsy()
      }

      // Mock real non-zero slot widths so single-pass slot measurement runs without read/write while-loops.
      let available = 960
      let scrollReads = 0
      const mockRect = (width: number, left = 0): DOMRect =>
        ({
          x: left,
          y: 0,
          left,
          top: 0,
          right: left + width,
          bottom: 40,
          width,
          height: 40,
          toJSON: () => ({}),
        }) as DOMRect

      const leftEl = header.querySelector('.lm-mb-left') as HTMLElement
      const navEl = header.querySelector('.lm-mb-nav') as HTMLElement
      const rightEl = header.querySelector('.lm-mb-right') as HTMLElement
      vi.spyOn(leftEl, 'getBoundingClientRect').mockImplementation(() => mockRect(220, 0))
      vi.spyOn(navEl, 'getBoundingClientRect').mockImplementation(() => mockRect(420, 230))
      vi.spyOn(rightEl, 'getBoundingClientRect').mockImplementation(() => mockRect(520, 660))
      const kbd = header.querySelector('.lm-mb-search kbd') as HTMLElement | null
      if (kbd) vi.spyOn(kbd, 'getBoundingClientRect').mockImplementation(() => mockRect(60, 0))
      const searchText = header.querySelector('.lm-mb-search-text') as HTMLElement | null
      if (searchText) vi.spyOn(searchText, 'getBoundingClientRect').mockImplementation(() => mockRect(80, 0))
      const liveText = header.querySelector('.lm-mb-live span:last-child') as HTMLElement | null
      if (liveText) vi.spyOn(liveText, 'getBoundingClientRect').mockImplementation(() => mockRect(60, 0))

      Object.defineProperty(header, 'clientWidth', { configurable: true, get: () => available })
      Object.defineProperty(header, 'scrollWidth', {
        configurable: true,
        get: () => {
          scrollReads++
          return 1200
        },
      })

      // Firing ResizeObserver 5 times rapidly coalesces into a single rAF callback.
      act(() => {
        for (let i = 0; i < 5; i++) roCallbacks.forEach((fn) => fn())
      })
      expect(rafQueue).toHaveLength(1)
      expect(scrollReads).toBe(0)

      act(() => {
        rafQueue.shift()?.(performance.now())
      })
      // Single read pass per rAF frame: header.scrollWidth read ONCE (no 6-iteration synchronous read/write while loop!).
      expect(scrollReads).toBe(1)
      expect(Number(header.dataset.compact)).toBeGreaterThan(0)
      // Tier change schedules at most ONE bounded follow-up verification rAF.
      expect(rafQueue).toHaveLength(1)
      act(() => {
        rafQueue.shift()?.(performance.now())
      })
      expect(scrollReads).toBe(2)
      expect(rafQueue).toHaveLength(0)
    } finally {
      globalThis.ResizeObserver = origRO
      globalThis.MutationObserver = origMO
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
    }
  })

  it('self-calibrates overflowing estimates in one verification rAF and prevents oscillation on pill arrival', () => {
    // Bidirectional monotonic clamp: growing tier 2 above stale tier 0 lifts tiers 0 and 1 so computeCompactLevel never snaps back to 0.
    const tiers = [900, 840, 780, 720, 660, 600]
    tiers[2] = 960
    clampTierWidthsMonotonic(tiers, 2)
    expect(tiers).toEqual([960, 960, 960, 720, 660, 600])
    expect(computeCompactLevel(920, tiers)).toBe(3)

    vi.useFakeTimers()
    const roCallbacks: Array<() => void> = []
    const moCallbacks: Array<() => void> = []
    const origRO = globalThis.ResizeObserver
    const origMO = globalThis.MutationObserver
    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    globalThis.ResizeObserver = class MockRO {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(() => cb([], this as unknown as ResizeObserver))
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver

    globalThis.MutationObserver = class MockMO {
      constructor(cb: MutationCallback) {
        moCallbacks.push(() => cb([], this as unknown as MutationObserver))
      }
      observe() {}
      disconnect() {}
      takeRecords() {
        return []
      }
    } as unknown as typeof MutationObserver

    try {
      renderBar({
        launcher: true,
        agentsNode: (
          <span className="lm-side-agents">
            <span className="name">Agent</span>
          </span>
        ),
      })
      const header = screen.getByRole('banner', { name: '顶部菜单栏' })
      const mockRect = (width: number, left = 0): DOMRect =>
        ({
          x: left,
          y: 0,
          left,
          top: 0,
          right: left + width,
          bottom: 40,
          width,
          height: 40,
          toJSON: () => ({}),
        }) as DOMRect

      const leftEl = header.querySelector('.lm-mb-left') as HTMLElement
      const navEl = header.querySelector('.lm-mb-nav') as HTMLElement
      const rightEl = header.querySelector('.lm-mb-right') as HTMLElement

      // Initial width 900 at tier 0: estimated savings look big enough for tier 3,
      // but actual rendered layout at tier 3 still overflows (requires 940px) while tier 4 fits (860px).
      let available = 900
      let pillBonus = 0
      const requiredForTier = (tier: number) => {
        const base = [1150, 1080, 1010, 940, 860, 760][tier] ?? 760
        return base + pillBonus
      }

      vi.spyOn(leftEl, 'getBoundingClientRect').mockImplementation(() => mockRect(200, 0))
      vi.spyOn(navEl, 'getBoundingClientRect').mockImplementation(() => mockRect(320, 210))
      vi.spyOn(rightEl, 'getBoundingClientRect').mockImplementation(() => {
        const tier = Number(header.dataset.compact || '0')
        const rightW = Math.max(100, requiredForTier(tier) - 200 - 320 - 44)
        return mockRect(rightW, 540)
      })
      // Over-estimate savings on tier 1..3 so pass 0 optimistically jumps straight to tier 3.
      const kbd = header.querySelector('.lm-mb-search kbd') as HTMLElement | null
      if (kbd) vi.spyOn(kbd, 'getBoundingClientRect').mockImplementation(() => mockRect(66, 0))
      const agentName = header.querySelector('.lm-mb-status-pills .lm-side-agents .name') as HTMLElement | null
      if (agentName) vi.spyOn(agentName, 'getBoundingClientRect').mockImplementation(() => mockRect(66, 0))
      const searchText = header.querySelector('.lm-mb-search-text') as HTMLElement | null
      if (searchText) vi.spyOn(searchText, 'getBoundingClientRect').mockImplementation(() => mockRect(110, 0))
      const liveText = header.querySelector('.lm-mb-live span:last-child') as HTMLElement | null
      if (liveText) vi.spyOn(liveText, 'getBoundingClientRect').mockImplementation(() => mockRect(90, 0))

      Object.defineProperty(header, 'clientWidth', { configurable: true, get: () => available })
      Object.defineProperty(header, 'scrollWidth', {
        configurable: true,
        get: () => {
          const tier = Number(header.dataset.compact || '0')
          return Math.max(available, requiredForTier(tier))
        },
      })

      // Pass 0: RO fires -> optimistic jump from 0 -> 3 -> schedules 1 follow-up verification rAF.
      act(() => {
        roCallbacks.forEach((fn) => fn())
        rafQueue.shift()?.(performance.now())
      })
      expect(header.dataset.compact).toBe('3')
      expect(rafQueue).toHaveLength(1)

      // Pass 1 (bounded verification rAF): sees tier 3 still overflows (940 > 900) and steps up to tier 4 without looping.
      act(() => {
        rafQueue.shift()?.(performance.now())
      })
      expect(header.dataset.compact).toBe('4')
      expect(rafQueue).toHaveLength(0)

      // Now widen so tier 2 fits (tiers[1]=1080 > 1020, tiers[2]=1010 <= 1020), then simulate a new pill arriving at tier 2.
      available = 1020
      act(() => {
        roCallbacks.forEach((fn) => fn())
        while (rafQueue.length > 0) rafQueue.shift()?.(performance.now())
      })
      expect(header.dataset.compact).toBe('2')

      // Pill arrives (+180px): MutationObserver clears cached tiers, debounced rAF measures without snapping back to 0.
      pillBonus = 180
      act(() => {
        moCallbacks.forEach((fn) => fn())
        vi.advanceTimersByTime(60)
        while (rafQueue.length > 0) rafQueue.shift()?.(performance.now())
      })
      expect(Number(header.dataset.compact)).toBeGreaterThanOrEqual(3)
      expect(rafQueue).toHaveLength(0)
    } finally {
      vi.useRealTimers()
      globalThis.ResizeObserver = origRO
      globalThis.MutationObserver = origMO
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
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
