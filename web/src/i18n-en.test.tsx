/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { DependencyMap } from './DependencyMap'
import { ServiceCard } from './cards'
import { display, parts } from './format'
import { I18nProvider, type Translate } from './i18n'
import { ago } from './kit'
import { formatMessage } from './locales/meta'
import { en } from './locales/en'
import {
  localizeHistoryNotice,
  localizeNotifierName,
  localizeReason,
  localizeRuleText,
  localizeWatchingList,
} from './monitor-text'
import type { Monitor } from './types'

vi.mock('./state', () => ({
  useApp: () => ({ now: () => 1_700_000_010_000 }),
}))

const CJK = /[\u4e00-\u9fff]/
const tEn: Translate = (key, params) => formatMessage(en[key], params)

const sampleMonitors: Monitor[] = [
  {
    id: 'demo-web',
    name: 'Demo Web',
    kind: 'url',
    role: 'web',
    state: 'up',
    watching: ['端口 8080', '网址 http://127.0.0.1:8080/health'],
    entry: 'http://127.0.0.1:8080',
    hosts: [{ collectorId: 'local', hostname: 'DESKTOP-DEMO', state: 'up', ts: 1_700_000_000_000 }],
    rules: [],
    firing: 0,
    beats: ['up', 'up'],
    beatSlots: [
      { from: 1_699_999_100_000, state: 'up', uptime: 100 },
      { from: 1_700_000_000_000, state: 'up', uptime: 100 },
    ],
    uptime: 99.95,
    uptime7d: 99.92,
    uptime30d: 99.9,
    latencyMs: 24,
    latency: [
      { ts: 1_699_999_400_000, ms: 20 },
      { ts: 1_700_000_000_000, ms: 24 },
    ],
    depends: [
      { id: 'demo-api', relation: 'calls', note: 'REST' },
      { id: 'demo-tunnel', relation: 'via' },
      { id: 'demo-db', relation: 'data', optional: true },
    ],
  },
  {
    id: 'demo-api',
    name: 'Demo API',
    kind: 'url',
    role: 'api',
    parent: 'demo-web',
    state: 'up',
    watching: ['端口 8081'],
    hosts: [{ collectorId: 'local', hostname: 'DESKTOP-DEMO', state: 'up', ts: 1_700_000_000_000 }],
    rules: [],
    firing: 0,
    beats: ['up'],
    beatSlots: [{ from: 1_700_000_000_000, state: 'up', uptime: 100 }],
    uptime: 100,
    latencyMs: 12,
    depends: [{ id: 'demo-db', relation: 'data' }],
  },
  {
    id: 'demo-tunnel',
    name: 'Demo Tunnel',
    kind: 'port',
    role: 'tunnel',
    state: 'down',
    watching: ['端口 9001'],
    hosts: [
      {
        collectorId: 'local',
        hostname: 'DESKTOP-DEMO',
        state: 'down',
        reason: '没有在监听 9001',
        ts: 1_700_000_000_000,
      },
    ],
    rules: [],
    firing: 1,
    beats: ['down'],
    beatSlots: [{ from: 1_700_000_000_000, state: 'down', uptime: 0 }],
    uptime: 95.0,
    latencyMs: null,
    depends: [{ id: 'demo-api', relation: 'forwards' }],
  },
  {
    id: 'demo-db',
    name: 'Demo Database',
    kind: 'port',
    role: 'database',
    state: 'up',
    watching: ['端口 5432'],
    hosts: [{ collectorId: 'local', hostname: 'DESKTOP-DEMO', state: 'up', ts: 1_700_000_000_000 }],
    rules: [],
    firing: 0,
    beats: ['up'],
    beatSlots: [{ from: 1_700_000_000_000, state: 'up', uptime: 100 }],
    uptime: 100,
    latencyMs: null,
    depends: [],
  },
]

describe('English UI localization', () => {
  afterEach(() => {
    cleanup()
    localStorage.clear()
  })

  it('localizes backend watching, reason, rules, notifiers, history notices, relative times, and units', () => {
    expect(localizeWatchingList(['端口 8080', '网址 https://a.b', '进程 node.exe'], 'en', tEn)).toEqual([
      'Port 8080',
      'URL https://a.b',
      'Process node.exe',
    ])
    expect(localizeReason('没有在监听 9001', 'en', tEn)).toBe('Not listening on port 9001')
    expect(localizeReason('docker stats 失败：pipe unavailable', 'en', tEn)).toBe(
      'docker stats failed: pipe unavailable',
    )
    expect(localizeReason('Tunnel Rule：Demo Tunnel 端口未监听', 'en', tEn)).toBe(
      'Tunnel Rule: Demo Tunnel — Port not listening',
    )
    expect(localizeRuleText('端口不再监听持续 1m 后告警', 'en', tEn)).toBe(
      'Alert when port stops listening (after 1m)',
    )
    expect(localizeNotifierName('本机 Windows 通知', 'en', tEn)).toBe('Local Windows notifications')
    expect(
      localizeHistoryNotice(
        '云同步展示最近 24 小时状态摘要；详细历史与告警记录保存在原设备本机。',
        'en',
        tEn,
      ),
    ).not.toMatch(CJK)

    const now = 1_700_000_000_000
    expect(ago(now - 1000, now, 'en', tEn)).toBe('just now')
    expect(ago(now - 15_000, now, 'en', tEn)).toBe('15s ago')
    expect(ago(now - 180_000, now, 'en', tEn)).toBe('3m ago')
    expect(ago(now - 7_200_000, now, 'en', tEn)).toBe('2h ago')
    expect(parts(120, 'seconds', 'en', tEn)).toEqual(['2', 'm'])
    expect(display(3600, 'seconds', 'en', tEn)).toBe('1 h')
  })

  it('renders DependencyMap in English without CJK UI strings', async () => {
    localStorage.setItem('lgmon-lang', 'en')
    const { container } = render(
      <I18nProvider>
        <DependencyMap
          monitors={sampleMonitors}
          ids={new Set(sampleMonitors.map((m) => m.id))}
          label="Demo Services"
        />
      </I18nProvider>,
    )
    await waitFor(() => expect(document.documentElement.lang).toBe('en'))
    const text = container.textContent || ''
    expect(text).toContain('Calls API')
    expect(text).toContain('Via')
    expect(text).toContain('Forwards to')
    expect(text).toContain('Reads & writes')
    expect(text).toContain('Website')
    expect(text).toContain('Database')
    expect(text).toContain('Text')
    expect(text).toContain('Fullscreen')
    expect(text).not.toMatch(CJK)
  })

  it('renders ServiceCard styles (pulse, latency, sla, percentiles) in English without CJK UI strings', async () => {
    localStorage.setItem('lgmon-lang', 'en')
    const { container } = render(
      <I18nProvider>
        <>
          <ServiceCard item={sampleMonitors[0]} below={[sampleMonitors[1]]} style="pulse" />
          <ServiceCard item={sampleMonitors[0]} below={[]} style="latency" />
          <ServiceCard item={sampleMonitors[2]} below={[]} style="sla" />
          <ServiceCard item={sampleMonitors[3]} below={[]} style="percentiles" />
        </>
      </I18nProvider>,
    )
    await waitFor(() => expect(document.documentElement.lang).toBe('en'))
    const text = container.textContent || ''
    expect(text).toContain('24h avg')
    expect(text).toContain('Checked 10s ago')
    expect(text).toContain('1 sub-service')
    expect(text).toContain('All up')
    expect(text).toContain('Budget exceeded')
    expect(text).toContain('Target 99.9%')
    expect(text).toContain('Est. downtime')
    expect(text).toContain('No network probe configured')
    expect(text).not.toMatch(CJK)
  })
})
