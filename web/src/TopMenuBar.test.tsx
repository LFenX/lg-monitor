/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TopMenuBar } from './TopMenuBar'
import type { RailPage } from './rail'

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
})
