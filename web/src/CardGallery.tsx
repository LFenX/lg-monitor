/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { useGate } from './access'
import { ServiceCard, cardStyles, styleName } from './cards'
import type { StyleChoice } from './cards'
import { Dialog } from './parts'
import { useApp } from './state'
import type { BoardView, CardStyle, Monitor } from './types'

/* Sample data that makes each style show what it is for. */
function sampleMonitor(now: number): { item: Monitor; below: Monitor[] } {
  const hour = 3600 * 1000,
    day = 24 * hour
  const beats = Array.from(
    { length: 48 },
    (_, index) => (index === 31 ? 'down' : 'up') as Monitor['beats'][number],
  )
  const base = {
    collector: 'fake',
    hosts: [{ collectorId: 'fake', hostname: '这台电脑', state: 'up', ts: now - 20000 }],
    rules: [],
    firing: 0,
    kind: 'url' as const,
    children: [],
  }
  const item: Monitor = {
    ...base,
    id: 'sample',
    name: '示例网站',
    watching: ['网址 https://example.com'],
    state: 'up',
    overall: 'up',
    beats,
    uptime: 99.4,
    latencyMs: 86,
    uptime7d: 99.8,
    uptime30d: 99.94,
    certExpiresAt: now + 68 * day,
    entry: 'https://example.com',
    days: Array.from({ length: 30 }, (_, index) => ({
      from: now - (29 - index) * day,
      state: index === 12 ? 'down' : 'up',
      uptime: index === 12 ? 96.5 : 100,
    })),
    latency: Array.from({ length: 96 }, (_, index) => ({
      ts: now - 24 * hour + index * 15 * 60 * 1000,
      ms: 70 + 25 * Math.sin(index / 7) + (index % 11 === 0 ? 40 : 0),
    })),
  }
  const below: Monitor[] = [
    {
      ...base,
      id: 'sample-tunnel',
      name: 'Cloudflare 隧道',
      watching: ['进程 cloudflared.exe'],
      state: 'up',
      beats,
      uptime: 100,
      latencyMs: null,
      kind: 'process',
      depth: 1,
    },
  ]
  return { item, below }
}

export function CardGallery({
  board,
  close,
  saved,
  apply,
}: {
  board: BoardView
  close: () => void
  saved: () => void
  /* Shows a choice on the board at once; returns how to take it back if saving fails. */
  apply?: (choice: StyleChoice) => () => void
}) {
  const { api, now, refresh } = useApp()
  const gate = useGate()
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const { item, below } = sampleMonitor(now())
  const save = (body: StyleChoice, key: string) =>
    gate('config', '修改卡片样式', () => {
      setBusy(key)
      setError('')
      const undo = apply?.(body)
      api
        .request('/boards/' + encodeURIComponent(board.id), { method: 'PUT', body: JSON.stringify(body) })
        .then(() => {
          refresh()
          saved()
        })
        .catch((err: unknown) => {
          undo?.()
          setError(err instanceof Error ? err.message : '保存失败')
        })
        .finally(() => setBusy(''))
    })
  const top = board.items.filter((service) => !service.depth)
  const fallback = board.cardStyle || 'pulse'
  return (
    <Dialog title="卡片样式" close={close} wide>
      <p className="lm-muted" style={{ margin: 0 }}>
        卡片视图里每个服务都可以用不同的样式。下面是同一个示例服务的十一种样子：点“设为默认”让整个面板用它，或在最下面给单个服务换。
      </p>
      {error && <p className="lm-error">{error}</p>}
      <div className="lm-gallery">
        {cardStyles.map((style) => (
          <section key={style.id} className="lm-gallery-item" aria-label={'样式 ' + style.name}>
            <ServiceCard item={item} below={below} style={style.id} sample />
            <div className="about">
              <strong>{style.name}</strong>
              <span>{style.use}</span>
              {fallback === style.id ? (
                <span className="lm-tag">当前默认</span>
              ) : (
                <button
                  className="lm-btn small"
                  disabled={!!busy}
                  onClick={() => save({ cardStyle: style.id }, 'default')}
                >
                  设为默认
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
      {top.length > 0 && (
        <section className="lm-gallery-services" aria-label="按服务选择样式">
          <h3>给单个服务换样式</h3>
          {top.map((service) => (
            <label key={service.id} className="lm-field-row">
              <span>{service.name}</span>
              <select
                className="lm-input"
                value={board.cards?.[service.id] || ''}
                disabled={!!busy}
                onChange={(event) =>
                  save({ cards: { [service.id]: event.target.value as CardStyle | '' } }, service.id)
                }
              >
                <option value="">跟随默认（{styleName(fallback)}）</option>
                {cardStyles.map((style) => (
                  <option key={style.id} value={style.id}>
                    {style.name}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </section>
      )}
    </Dialog>
  )
}
