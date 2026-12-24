/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider } from './i18n'
import { BohemiaMark } from './bohemia'
import { PageAura, resolveOperatorElement } from './PageAura'
import { IDLE_PAGE_ACTIVITY, registerPageControlHandlers } from './assistant-signals'
import type { PageActivity } from './assistant-signals'

function wrap(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

describe('PageAura scenario visuals & ChatGPT Computer-Use takeover', () => {
  it('renders nothing (null) when scenario is none or hidden', () => {
    const { container } = wrap(<PageAura activity={IDLE_PAGE_ACTIVITY} />)
    expect(container.querySelector('.lm-ai-aura-host')).toBeNull()

    const active: PageActivity = {
      ...IDLE_PAGE_ACTIVITY,
      phase: 'inspecting',
      scenario: 'inspect',
      label: '巡检服务状态',
    }
    const { container: hiddenWrap } = wrap(<PageAura activity={active} hidden />)
    expect(hiddenWrap.querySelector('.lm-ai-aura-host')).toBeNull()
  })

  it('renders distinct non-locking scenario pills for inspect, diagnose, approval, and completed', () => {
    const scenarios: { scenario: PageActivity['scenario']; phase: PageActivity['phase']; tag: string }[] = [
      { scenario: 'inspect', phase: 'inspecting', tag: '巡检扫描' },
      { scenario: 'diagnose', phase: 'inspecting', tag: '故障排查' },
      { scenario: 'approval', phase: 'modifying', tag: '等待确认' },
      { scenario: 'completed', phase: 'completed', tag: '已完成' },
    ]
    for (const s of scenarios) {
      const act: PageActivity = {
        ...IDLE_PAGE_ACTIVITY,
        phase: s.phase,
        scenario: s.scenario,
        takeover: false,
        label: `测试 ${s.scenario}`,
      }
      const view = wrap(<PageAura activity={act} />)
      const host = view.container.querySelector('.lm-ai-aura-host')
      expect(host).toHaveAttribute('data-scenario', s.scenario)
      expect(view.container.querySelector('.lm-ai-lock-shield')).toBeNull()
      expect(view.container.querySelector('.lm-ai-aura-pill-tag')?.textContent).toBe(s.tag)
      view.unmount()
    }
  })

  it('mounts lock shield, blocks manual clicks with toast feedback, and lets user Take Over or Stop immediately', () => {
    const onReclaim = vi.fn()
    const onStop = vi.fn()
    registerPageControlHandlers({ reclaim: onReclaim, stop: onStop, dismiss: vi.fn() })

    const takeoverAct: PageActivity = {
      ...IDLE_PAGE_ACTIVITY,
      phase: 'modifying',
      scenario: 'takeover',
      takeover: true,
      label: '正在整理看板分组「核心服务」…',
      reason: '把 3 个数据库监控归类到数据层分组',
      step: 2,
      totalSteps: 4,
      actionCount: 2,
      startedAt: Date.now() - 3000,
      activeTarget: {
        action: 'focus',
        label: '聚焦 PostgreSQL',
        target: 'PostgreSQL',
        href: '#/monitors/pg',
        seq: 1,
      },
    }

    const view = wrap(
      <div>
        <PageAura activity={takeoverAct} />
        <main id="main-content">
          <div className="lm-srv-card">
            <a href="#/monitors/pg">PostgreSQL</a>
          </div>
        </main>
      </div>,
    )

    const host = view.container.querySelector('.lm-ai-aura-host')
    expect(host).toHaveAttribute('data-scenario', 'takeover')
    expect(host).toHaveAttribute('data-takeover', '1')

    // Lock shield blocks clicks and surfaces explicit "no manual interaction" warning toast
    const shield = view.container.querySelector('.lm-ai-lock-shield') as HTMLElement
    expect(shield).toBeTruthy()
    fireEvent.click(shield, { clientX: 120, clientY: 160 })
    expect(screen.getByRole('alert').textContent).toContain('接管控制')

    // Operator Control Capsule displays step counter, label, Take over and Stop buttons
    expect(screen.getByText('AI 接管中')).toBeVisible()
    expect(screen.getByText('2/4')).toBeVisible()
    expect(screen.getByText('正在整理看板分组「核心服务」…')).toBeVisible()

    // Clicking "接管控制" calls reclaim handler
    fireEvent.click(screen.getByRole('button', { name: '接管控制' }))
    expect(onReclaim).toHaveBeenCalledTimes(1)

    // Pressing Escape also reclaims control
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onReclaim).toHaveBeenCalledTimes(2)

    // Clicking "停止" calls stop handler
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    expect(onStop).toHaveBeenCalledTimes(1)

    // resolveOperatorElement finds the card hosting #/monitors/pg when sized
    const main = view.container.querySelector('#main-content') as HTMLElement
    const card = view.container.querySelector('.lm-srv-card') as HTMLElement
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
      x: 20,
      y: 40,
      width: 240,
      height: 80,
      top: 40,
      left: 20,
      bottom: 120,
      right: 260,
      toJSON: () => ({}),
    })
    expect(resolveOperatorElement(main, { action: 'focus', label: 'PG', href: '#/monitors/pg', seq: 1 })).toBe(card)
  })

  it('mounts SVG feGaussianBlur filter and glow in BohemiaMark only when think is true', () => {
    const { container, rerender } = render(<BohemiaMark size={20} think={false} />)
    expect(container.querySelector('filter')).toBeNull()
    expect(container.querySelector('.bh-glow')).toBeNull()

    rerender(<BohemiaMark size={20} think />)
    expect(container.querySelector('filter')).not.toBeNull()
    expect(container.querySelector('.bh-glow')).not.toBeNull()
  })
})
