/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { useGate } from './access'
import { ServiceCard, cardStyles, styleName, styleUse } from './cards'
import type { StyleChoice } from './cards'
import { useI18n } from './i18n'
import type { Translate } from './i18n'
import { Dialog } from './parts'
import { useApp } from './state'
import type { BoardView, CardStyle, Monitor } from './types'

/* Sample data that makes each style show what it is for. */
function sampleMonitor(now: number, t: Translate): { item: Monitor; below: Monitor[] } {
  const hour = 3600 * 1000,
    day = 24 * hour
  const beats = Array.from(
    { length: 48 },
    (_, index) => (index === 31 ? 'down' : 'up') as Monitor['beats'][number],
  )
  const base = {
    collector: 'fake',
    hosts: [{ collectorId: 'fake', hostname: t('cardGallerySampleHost'), state: 'up', ts: now - 20000 }],
    rules: [],
    firing: 0,
    kind: 'url' as const,
    children: [],
  }
  const item: Monitor = {
    ...base,
    id: 'sample',
    name: t('cardGallerySampleSite'),
    watching: [t('watchUrl', { url: 'https://example.com' })],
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
      name: t('cardGallerySampleTunnel'),
      watching: [t('watchProcess', { name: 'cloudflared.exe' })],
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
  const { t } = useI18n()
  const gate = useGate()
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const { item, below } = sampleMonitor(now(), t)
  const save = (body: StyleChoice, key: string) =>
    gate('config', t('boardChangeCardStyle'), () => {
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
          setError(err instanceof Error ? err.message : t('saveFailed'))
        })
        .finally(() => setBusy(''))
    })
  const top = board.items.filter((service) => !service.depth)
  const fallback = board.cardStyle || 'pulse'
  return (
    <Dialog title={t('boardCardStyle')} close={close} wide>
      <p className="lm-muted" style={{ margin: 0 }}>
        {t('cardGalleryIntro')}
      </p>
      {error && <p className="lm-error">{error}</p>}
      <div className="lm-gallery">
        {cardStyles.map((style) => {
          const name = styleName(style.id, t)
          return (
            <section key={style.id} className="lm-gallery-item" aria-label={t('cardGalleryItemAria', { name })}>
              <ServiceCard item={item} below={below} style={style.id} sample />
              <div className="about">
                <strong>{name}</strong>
                <span>{styleUse(style.id, t)}</span>
                {fallback === style.id ? (
                  <span className="lm-tag">{t('cardGalleryDefaultTag')}</span>
                ) : (
                  <button
                    className="lm-btn small"
                    disabled={!!busy}
                    onClick={() => save({ cardStyle: style.id }, 'default')}
                  >
                    {t('cardGallerySetDefault')}
                  </button>
                )}
              </div>
            </section>
          )
        })}
      </div>
      {top.length > 0 && (
        <section className="lm-gallery-services" aria-label={t('cardGalleryPerServiceAria')}>
          <h3>{t('cardGalleryPerServiceTitle')}</h3>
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
                <option value="">{t('cardGalleryFollowDefault', { style: styleName(fallback, t) })}</option>
                {cardStyles.map((style) => (
                  <option key={style.id} value={style.id}>
                    {styleName(style.id, t)}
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
