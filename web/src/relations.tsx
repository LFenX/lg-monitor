// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Avatar } from './avatar'
import { Glyph } from './glyphs'
import { type Lang, type Translate, useI18n } from './i18n'
import { localizeReason } from './monitor-text'
import { relationLabel, relations as relationDefs } from './roles'
import { useApp, useResource } from './state'
import { Dot } from './status'
import { isIMEEvent, lockBodyScroll, useModalFocusTrap } from './viewport'
import type { CrossDeviceRelation, CrossDeviceRelations, Relation, RelationEnd } from './types'
import './relations.css'

const shown = 3

function endLink(end: RelationEnd) {
  return end.current
    ? '#/monitors/' + encodeURIComponent(end.id)
    : '#/cloud/' + encodeURIComponent(end.device) + '/monitors/' + encodeURIComponent(end.id)
}

function troubled(end: RelationEnd) {
  return (end.state !== 'up' && end.state !== 'paused') || !end.online
}

function endState(end: RelationEnd): 'up' | 'down' | 'unknown' | 'paused' {
  if (!end.online) return 'unknown'
  return end.state === 'up' || end.state === 'down' || end.state === 'paused' ? end.state : 'unknown'
}

/* A service with whose computer it is on: services of the same name on two devices stay apart by face and name. */
function End({ end, size = 16 }: { end: RelationEnd; size?: number }) {
  const { t } = useI18n()
  return (
    <span className="lm-xdev-end" data-state={endState(end)}>
      <Avatar value={end.deviceAvatar} seed={end.device} size={size} />
      <span className="lm-xdev-names">
        <b>{end.name}</b>
        <small>{end.current ? t('cloudDeviceThis') : end.deviceName}</small>
      </span>
    </span>
  )
}

function useRelations() {
  const { api, pulse } = useApp()
  return useResource((signal) => api.request<CrossDeviceRelations>('/cloud/relations', { signal }), [pulse])
}

function sentence(relation: CrossDeviceRelation, lang: Lang, t: Translate) {
  const fromDevice = relation.from.current ? t('cloudDeviceThis') : relation.from.deviceName
  const toDevice = relation.to.current ? t('cloudDeviceThis') : relation.to.deviceName
  const issueText = relation.to.issue ? localizeReason(relation.to.issue, lang, t) : ''
  const issue = issueText ? t('vw_relationsIssueSep', { issue: issueText }) : ''
  return t('xdevSentence', {
    from: relation.from.name,
    fromDevice,
    to: relation.to.name,
    toDevice,
    issue,
  })
}

/* Above "other people's boards": how many cross-device dependencies there are, between which devices, and
   which are in trouble, with a way into the full view. It stays out of the way when there are none. */
export function CrossDeviceCard() {
  const { lang, t } = useI18n()
  const relations = useRelations()
  const [full, setFull] = useState(false)
  const value = relations.value
  // An older lgmon answers without the list; the card simply stays away.
  if (!value || !Array.isArray(value.relations) || value.relations.length === 0) return null
  const rest = value.relations.length - shown
  return (
    <section className="lm-side-sec lm-xdev" aria-label={t('xdevTitle')}>
      <div className="lm-sec-head">
        <span className="lm-sec-title">{t('xdevShortTitle')}</span>
        <span className="lm-sec-meta">
          {value.problems > 0 && (
            <span className="lm-sec-pill is-bad">{t('xdevIssues', { count: value.problems })}</span>
          )}
          <button
            type="button"
            className="lm-xdev-open"
            aria-label={t('xdevOpenAria')}
            title={t('xdevOpenTitle')}
            onClick={() => setFull(true)}
          >
            <Glyph name="graph" size={13} />
          </button>
        </span>
      </div>
      <p className="lm-xdev-sum">
        {t('xdevSummary', { links: value.relations.length, devices: value.devices })}
      </p>
      <ul className="lm-xdev-list">
        {value.relations.slice(0, shown).map((relation) => (
          <li key={relation.from.device + relation.from.id + relation.to.device + relation.to.id}>
            <a
              href={endLink(relation.from)}
              title={sentence(relation, lang, t)}
              aria-label={sentence(relation, lang, t)}
            >
              <End end={relation.from} />
              <span className="lm-xdev-arrow" aria-hidden="true">
                →
              </span>
              <End end={relation.to} />
              <Dot state={endState(relation.to)} />
            </a>
          </li>
        ))}
      </ul>
      {rest > 0 && (
        <button type="button" className="lm-xdev-more" onClick={() => setFull(true)}>
          {t('xdevMore', { count: rest })}
        </button>
      )}
      {/* The sidebar is its own stacking layer; the full view goes to the page body to cover everything. */}
      {full && createPortal(<CrossDeviceView value={value} close={() => setFull(false)} />, document.body)}
    </section>
  )
}

/* The full picture: every link, grouped by the device whose service depends on the other one, searchable. */
function CrossDeviceView({ value, close }: { value: CrossDeviceRelations; close: () => void }) {
  const { lang, t } = useI18n()
  const [query, setQuery] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  useModalFocusTrap(
    dialogRef,
    true,
    '.lm-select-pop, dialog[open], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-me-menu, .lm-lang-popover, .lm-menu-list',
  )
  useEffect(() => {
    const releaseScroll = lockBodyScroll()
    const key = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented || event.key !== 'Escape') return
      if (
        document.querySelector(
          'dialog[open], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop',
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', key)
    return () => {
      releaseScroll()
      window.removeEventListener('keydown', key)
    }
  }, [close])
  const groups = useMemo(() => {
    const words = query.trim().toLowerCase()
    const match = (relation: CrossDeviceRelation) =>
      !words ||
      [
        relation.from.name,
        relation.from.deviceName,
        relation.to.name,
        relation.to.deviceName,
        relation.relation || '',
        relation.relation && relation.relation in relationDefs
          ? relationLabel(relation.relation as Relation, t)
          : '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(words)
    const result = new Map<string, { end: RelationEnd; items: CrossDeviceRelation[] }>()
    for (const relation of value.relations.filter(match)) {
      const group = result.get(relation.from.device) || { end: relation.from, items: [] }
      group.items.push(relation)
      result.set(relation.from.device, group)
    }
    return [...result.values()]
  }, [value, query, t])
  return (
    <div ref={dialogRef} tabIndex={-1} className="lm-xdev-full" role="dialog" aria-modal="true" aria-label={t('xdevTitle')}>
      <header>
        <button type="button" className="lm-btn small" onClick={close}>
          <Glyph name="back" size={14} />
          {t('back')}
        </button>
        <div>
          <h2>{t('xdevTitle')}</h2>
          <p>
            {t('xdevFullSub', {
              links: value.relations.length,
              devices: value.devices,
              problems: value.problems,
            })}
          </p>
        </div>
        <input
          className="lm-input"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('xdevSearchPlaceholder')}
          aria-label={t('xdevSearchPlaceholder')}
        />
      </header>
      <div className="lm-xdev-groups">
        {groups.length === 0 && <p className="lm-muted">{t('xdevNoMatch')}</p>}
        {groups.map((group) => (
          <section
            key={group.end.device}
            aria-label={group.end.current ? t('cloudDeviceThis') : group.end.deviceName}
          >
            <h3>
              <Avatar value={group.end.deviceAvatar} seed={group.end.device} size={20} />
              {group.end.current ? t('cloudDeviceThis') : group.end.deviceName}
              {!group.end.online && <small>{t('offline')}</small>}
            </h3>
            <ul>
              {group.items.map((relation) => (
                <li
                  key={relation.from.id + relation.to.device + relation.to.id}
                  data-trouble={troubled(relation.from) || troubled(relation.to) || undefined}
                >
                  <a href={endLink(relation.from)} onClick={close} title={relation.from.name}>
                    <Dot state={endState(relation.from)} />
                    <b>{relation.from.name}</b>
                  </a>
                  <span className="lm-xdev-rel">
                    {t('xdevDependsOn')}
                    {relation.relation
                      ? ' · ' +
                        (relation.relation in relationDefs
                          ? relationLabel(relation.relation as Relation, t)
                          : relation.relation)
                      : ''}{' '}
                    →
                  </span>
                  <a href={endLink(relation.to)} onClick={close} title={sentence(relation, lang, t)}>
                    <End end={relation.to} size={18} />
                    <Dot state={endState(relation.to)} />
                  </a>
                  {relation.to.issue && (
                    <small className="lm-xdev-issue">{localizeReason(relation.to.issue, lang, t)}</small>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
