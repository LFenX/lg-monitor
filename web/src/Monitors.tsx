/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { type Lang, type MessageKey, type Translate, useI18n } from './i18n'
import { AskAgent, Heartbeat, SectionTitle, ago, canConfigure, stateName } from './kit'
import { localizeReason, localizeWatchingList } from './monitor-text'
import { useApp } from './state'
import type { Monitor } from './types'
import { Empty, ErrorNotice, Icon, Modal } from './ui'
import { isCoarsePointer } from './viewport'

type Kind = 'port' | 'process' | 'service' | 'url'
export type MonitorPreset = { name?: string; port?: number; process?: string; service?: string; url?: string }
type Created = {
  monitor: Monitor
  created: boolean
  board?: string
  boardCreated?: boolean
  monitorUrl?: string
  next: string[]
}

const kinds: {
  id: Kind
  labelKey: MessageKey
  fieldKey: MessageKey
  placeholderKey?: MessageKey
  placeholderLiteral?: string
  helpKey: MessageKey
}[] = [
  {
    id: 'port',
    labelKey: 'vw_addSvcKindPort',
    fieldKey: 'vw_monKindPortField',
    placeholderKey: 'vw_monKindPortPlaceholder',
    helpKey: 'vw_monKindPortHelp',
  },
  {
    id: 'url',
    labelKey: 'vw_addSvcKindUrl',
    fieldKey: 'vw_addSvcKindUrl',
    placeholderLiteral: 'https://example.com/health',
    helpKey: 'vw_monKindUrlHelp',
  },
  {
    id: 'service',
    labelKey: 'vw_addSvcKindService',
    fieldKey: 'vw_monKindServiceField',
    placeholderKey: 'vw_monKindServicePlaceholder',
    helpKey: 'vw_monKindServiceHelp',
  },
  {
    id: 'process',
    labelKey: 'vw_addSvcKindProcess',
    fieldKey: 'vw_monKindProcessField',
    placeholderKey: 'vw_monKindProcessPlaceholder',
    helpKey: 'vw_monKindProcessHelp',
  },
]

const kindLabelKeys: Record<Monitor['kind'], MessageKey> = {
  port: 'vw_addSvcKindPort',
  url: 'vw_addSvcKindUrl',
  service: 'vw_addSvcKindService',
  process: 'vw_addSvcKindProcess',
  task: 'vw_addSvcKindTask',
  job: 'vw_monKindJob',
  other: 'vw_monKindOther',
}
const kindIcons: Record<Monitor['kind'], 'plug' | 'globe' | 'layers' | 'cpu' | 'radar'> = {
  task: 'radar',
  port: 'plug',
  url: 'globe',
  service: 'layers',
  process: 'cpu',
  job: 'radar',
  other: 'radar',
}

export function monitorLink(monitor: Monitor) {
  return '#/monitors/' + encodeURIComponent(monitor.id)
}

function percentText(value: number | null) {
  if (value == null) return '—'
  return (value >= 99.995 ? '100' : value.toFixed(value >= 99 ? 2 : 1)) + '%'
}

function latencyText(value: number | null) {
  if (value == null) return '—'
  if (value < 1) return '<1 ms'
  return value >= 1000 ? (value / 1000).toFixed(2) + ' s' : Math.round(value) + ' ms'
}

/* Abnormal first, then unknown, then healthy; the same order everywhere a list of monitors appears. */
export function bySeverity(a: Monitor, b: Monitor) {
  const rank = (item: Monitor) =>
    item.state === 'down' || item.firing ? 0 : item.state === 'unknown' ? 1 : item.state === 'paused' ? 3 : 2
  return rank(a) - rank(b) || a.name.localeCompare(b.name)
}

function reasonText(monitor: Monitor, lang: Lang, t: Translate) {
  const host = monitor.hosts[0]
  if (monitor.state === 'paused') return t('vw_monReasonPaused')
  if (monitor.firing) return t('vw_monReasonFiring', { count: monitor.firing })
  if (!host) return t('vw_monReasonWaiting')
  const reason = localizeReason(host.reason, lang, t)
  if (monitor.state === 'up') return reason || t('vw_monReasonHealthy')
  return reason || (monitor.state === 'down' ? t('boardCheckFailed') : t('vw_monReasonNoData'))
}

export function MonitorCard({ monitor }: { monitor: Monitor }) {
  const { now } = useApp()
  const { lang, t } = useI18n()
  const host = monitor.hosts[0]
  const watching = localizeWatchingList(monitor.watching, lang, t).join(' · ')
  return (
    <a
      className="mon-card"
      data-state={monitor.state}
      data-firing={monitor.firing > 0 || undefined}
      href={monitorLink(monitor)}
    >
      <header>
        <span className="mon-kind" title={t(kindLabelKeys[monitor.kind])}>
          <Icon name={kindIcons[monitor.kind]} size={15} />
        </span>
        <strong title={monitor.name}>{monitor.name}</strong>
        <span className="mon-pill">{stateName(monitor.state, lang, t)}</span>
      </header>
      <p className="mon-target" title={watching}>
        {watching}
      </p>
      <Heartbeat beats={monitor.beats} />
      <dl className="mon-stats">
        <div>
          <dt>{t('vw_monStat24h')}</dt>
          <dd>{percentText(monitor.uptime)}</dd>
        </div>
        <div>
          <dt>{t('vw_monStatLatency')}</dt>
          <dd>{latencyText(monitor.latencyMs)}</dd>
        </div>
        <div>
          <dt>{t('vw_monStatChecked')}</dt>
          <dd>{host?.ts ? ago(host.ts, now(), lang, t) : '—'}</dd>
        </div>
      </dl>
      <p className="mon-reason">{reasonText(monitor, lang, t)}</p>
    </a>
  )
}

export function MonitorTable({
  monitors,
  remove,
}: {
  monitors: Monitor[]
  remove?: (monitor: Monitor) => void
}) {
  const { now } = useApp()
  const { lang, t } = useI18n()
  return (
    <div className="mon-table">
      <table>
        <thead>
          <tr>
            <th>{t('statServices')}</th>
            <th>{t('vw_invColState')}</th>
            <th className="hide-narrow">{t('vw_monColRecent24h')}</th>
            <th>{t('vw_monColUptime')}</th>
            <th className="hide-narrow">{t('vw_monStatLatency')}</th>
            <th className="hide-narrow">{t('vw_monColLastCheck')}</th>
            <th aria-label={t('vw_exploreColActionAria')} />
          </tr>
        </thead>
        <tbody>
          {monitors.map((item) => {
            const host = item.hosts[0]
            return (
              <tr key={item.id} data-state={item.state} data-firing={item.firing > 0 || undefined}>
                <td>
                  <a className="mon-name" href={monitorLink(item)}>
                    <span className="mon-kind">
                      <Icon name={kindIcons[item.kind]} size={14} />
                    </span>
                    <span>
                      <strong>{item.name}</strong>
                      <small>{localizeWatchingList(item.watching, lang, t).join(' · ')}</small>
                    </span>
                  </a>
                </td>
                <td>
                  <span className="mon-pill">{stateName(item.state, lang, t)}</span>
                  <small className="mon-why">{reasonText(item, lang, t)}</small>
                </td>
                <td className="hide-narrow">
                  <Heartbeat beats={item.beats} size="sm" />
                </td>
                <td className="num">{percentText(item.uptime)}</td>
                <td className="num hide-narrow">{latencyText(item.latencyMs)}</td>
                <td className="muted small hide-narrow">{host?.ts ? ago(host.ts, now(), lang, t) : '—'}</td>
                <td>
                  <div className="row-actions">
                    {remove && (
                      <button
                        className="icon-button"
                        title={t('vw_monDeleteTitle')}
                        aria-label={t('vw_monDeleteAria', { name: item.name })}
                        onClick={() => remove(item)}
                      >
                        <Icon name="trash" size={16} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function AddMonitorDialog({ close, preset }: { close: () => void; preset?: MonitorPreset }) {
  const { api, scope, refresh } = useApp()
  const { lang, t } = useI18n()
  const initial: Kind = preset?.url
    ? 'url'
    : preset?.service
      ? 'service'
      : preset?.process
        ? 'process'
        : 'port'
  const [kind, setKind] = useState<Kind>(initial),
    [name, setName] = useState(preset?.name || ''),
    [value, setValue] = useState(
      String(preset?.url || preset?.service || preset?.process || preset?.port || ''),
    )
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [created, setCreated] = useState<Created>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const spec = kinds.find((item) => item.id === kind)!
  const editable = canConfigure(scope)
  const trimmed = value.trim()
  const valid =
    !!name.trim() &&
    !!trimmed &&
    (kind !== 'port' || (/^\d{1,5}$/.test(trimmed) && Number(trimmed) >= 1 && Number(trimmed) <= 65535)) &&
    (kind !== 'url' || /^https?:\/\/\S+$/i.test(trimmed))
  const prompt = t('vw_monAgentAddPrompt', {
    kind: t(spec.labelKey),
    target: trimmed || '<' + t(spec.fieldKey) + '>',
    name: name.trim() || t('vw_monNameToken'),
  })
  if (created)
    return (
      <Modal title={t('vw_monAddedModalTitle')} close={close}>
        <p>
          <strong>{created.monitor.name}</strong>
          {t('vw_monAddedStartPrefix')}
          {created.monitor.watching.length
            ? t('vw_monAddedWatching', { list: localizeWatchingList(created.monitor.watching, lang, t).join(t('vw_listSep')) })
            : ''}
          {t('vw_monAddedStartSuffix')}
        </p>
        <p className="muted small">
          {t('vw_monAddedRulesPrefix')}
          {created.board
            ? t(created.boardCreated ? 'vw_monAddedBoardCreated' : 'vw_monAddedBoardJoined')
            : ''}
          {t('vw_monAddedRulesSuffix')}
        </p>
        <div className="modal-actions">
          <button className="button" onClick={close}>
            {t('vw_monDoneBtn')}
          </button>
          {created.board && (
            <a className="button" href={'#/boards/' + encodeURIComponent(created.board)} onClick={close}>
              {t('vw_monOpenBoardBtn')}
            </a>
          )}
          <a
            className="button primary"
            href={'#/monitors/' + encodeURIComponent(created.monitor.id)}
            onClick={close}
          >
            {t('vw_monViewMonitorBtn')} <Icon name="arrow" size={16} />
          </a>
        </div>
      </Modal>
    )
  return (
    <Modal title={t('vw_monAddModalTitle')} close={close}>
      <form
        className="form-grid"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid || !editable) return
          const controller = new AbortController()
          pending.current?.abort()
          pending.current = controller
          setBusy(true)
          setError('')
          const body: Record<string, unknown> = { name: name.trim() }
          body[kind] = kind === 'port' ? Number(trimmed) : trimmed
          void api
            .request<Created>('/monitors', {
              method: 'POST',
              body: JSON.stringify(body),
              signal: controller.signal,
            })
            .then((result) => {
              if (controller.signal.aborted) return
              setCreated(result)
              refresh()
            })
            .catch((err: unknown) => {
              if (!controller.signal.aborted)
                setError(err instanceof Error ? err.message : t('vw_monAddFailed'))
            })
            .finally(() => {
              if (!controller.signal.aborted) setBusy(false)
            })
        }}
      >
        <div className="segmented" role="group" aria-label={t('vw_monKindGroupAria')}>
          {kinds.map((item) => (
            <button
              type="button"
              key={item.id}
              aria-pressed={kind === item.id}
              onClick={() => {
                setKind(item.id)
                setValue('')
              }}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {t(spec.helpKey)}
        </p>
        <label>
          {t(spec.fieldKey)}
          <input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={spec.placeholderKey ? t(spec.placeholderKey) : spec.placeholderLiteral}
            inputMode={kind === 'port' ? 'numeric' : undefined}
            spellCheck={false}
            autoFocus={!isCoarsePointer()}
            required
          />
        </label>
        <label>
          {t('vw_addSvcFieldName')}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('vw_monNamePlaceholder')}
            maxLength={80}
            required
          />
        </label>
        <ErrorNotice message={error} />
        {editable ? (
          <div className="modal-actions">
            <button type="button" className="button" onClick={close}>
              {t('cancel')}
            </button>
            <button className="button primary" disabled={!valid || busy}>
              {busy ? t('vw_addSvcAdding') : t('vw_monAddModalTitle')}
            </button>
          </div>
        ) : (
          <AskAgent prompt={prompt} note={t('vw_monReadOnlyAgentNote')} />
        )}
      </form>
    </Modal>
  )
}

function storedView(): 'cards' | 'list' {
  try {
    return localStorage.getItem('lgmon-monitor-view') === 'list' ? 'list' : 'cards'
  } catch {
    return 'cards'
  }
}

export function Monitors() {
  const { api, monitors, scope, refresh, data } = useApp()
  const { lang, t } = useI18n()
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState<'all' | 'down' | 'unknown' | 'up'>('all'),
    [kind, setKind] = useState<'' | Monitor['kind']>(''),
    [view, setView] = useState<'cards' | 'list'>(storedView),
    [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Monitor>(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const deferredQuery = useDeferredValue(query)
  const { counts, average } = useMemo(() => {
    let down = 0
    let unknown = 0
    let up = 0
    let uptimeSum = 0
    let uptimeCount = 0
    for (const item of monitors) {
      if (item.state === 'down') down++
      else if (item.state === 'unknown') unknown++
      else if (item.state === 'up') up++
      if (item.uptime != null) {
        uptimeSum += item.uptime
        uptimeCount++
      }
    }
    return {
      counts: { all: monitors.length, down, unknown, up },
      average: uptimeCount ? uptimeSum / uptimeCount : null,
    }
  }, [monitors])
  const kinds = useMemo(() => [...new Set(monitors.map((item) => item.kind))], [monitors])
  const shown = useMemo(() => {
    const keyword = deferredQuery.trim().toLowerCase()
    return monitors
      .filter(
        (item) =>
          (filter === 'all' || item.state === filter) &&
          (!kind || item.kind === kind) &&
          (!keyword ||
            (
              item.name +
              ' ' +
              item.id +
              ' ' +
              item.watching.join(' ') +
              ' ' +
              localizeWatchingList(item.watching, lang, t).join(' ')
            )
              .toLowerCase()
              .includes(keyword)),
      )
      .sort(bySeverity)
  }, [monitors, filter, kind, deferredQuery, lang, t])
  const pick = (value: 'cards' | 'list') => {
    setView(value)
    try {
      localStorage.setItem('lgmon-monitor-view', value)
    } catch {
      /* The view resets to cards next time. */
    }
  }
  if (!data) return null
  return (
    <div className="fade-in">
      <div className="page-head">
        <div>
          <h1>{t('statServices')}</h1>
          <p className="muted">{t('vw_monPageLead')}</p>
        </div>
        <div className="page-head-stats">
          <span>
            <b className="tone-up">{counts.up}</b>
            {t('up')}
          </span>
          <span>
            <b className={counts.down ? 'tone-down' : ''}>{counts.down}</b>
            {t('down')}
          </span>
          <span>
            <b className={counts.unknown ? 'tone-unknown' : ''}>{counts.unknown}</b>
            {t('unknown')}
          </span>
          <span>
            <b>{percentText(average)}</b>
            {t('vw_monAvgUptime')}
          </span>
        </div>
      </div>
      <div className="toolbar">
        <label className="search-field">
          <Icon name="search" size={16} />
          <span className="sr-only">{t('vw_monSearchSrLabel')}</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('vw_monSearchPlaceholder')}
          />
        </label>
        <div className="seg" role="group" aria-label={t('vw_monFilterStateAria')}>
          {(
            [
              ['all', t('vw_exploreChipAll')],
              ['down', t('down')],
              ['unknown', t('unknown')],
              ['up', t('up')],
            ] as const
          ).map(([id, label]) => (
            <button key={id} aria-pressed={filter === id} data-tone={id} onClick={() => setFilter(id)}>
              {label} <span className="n">{counts[id]}</span>
            </button>
          ))}
        </div>
        {kinds.length > 1 && (
          <label className="select-wrap">
            <span className="sr-only">{t('vw_exploreKindTablistAria')}</span>
            <select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
              <option value="">{t('vw_monAllKindsOption')}</option>
              {kinds.map((value) => (
                <option key={value} value={value}>
                  {t(kindLabelKeys[value])}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="toolbar-end">
          <div className="seg icon-seg" role="group" aria-label={t('boardDisplayMode')}>
            <button
              aria-pressed={view === 'cards'}
              onClick={() => pick('cards')}
              title={t('viewCards')}
              aria-label={t('vw_monViewCardsAria')}
            >
              <Icon name="grid" size={16} />
            </button>
            <button
              aria-pressed={view === 'list'}
              onClick={() => pick('list')}
              title={t('viewList')}
              aria-label={t('vw_monViewListAria')}
            >
              <Icon name="list" size={16} />
            </button>
          </div>
          <button className="button primary" onClick={() => setAdding(true)}>
            <Icon name="plus" size={16} />
            {t('vw_monAddModalTitle')}
          </button>
        </div>
      </div>
      <ErrorNotice message={error} />
      {shown.length ? (
        view === 'cards' ? (
          <div className="mon-grid">
            {shown.map((item) => (
              <MonitorCard key={item.id} monitor={item} />
            ))}
          </div>
        ) : (
          <MonitorTable monitors={shown} remove={canConfigure(scope) ? setRemoving : undefined} />
        )
      ) : monitors.length ? (
        <Empty title={t('vw_monNoMatchTitle')}>{t('vw_monNoMatchBody')}</Empty>
      ) : (
        <>
          <Empty title={t('vw_monEmptyTitle')}>
            {t('vw_monEmptyBefore')}
            <a href="#/explore">{t('vw_monEmptyExploreLink')}</a>
            {t('vw_monEmptyAfter')}
          </Empty>
          <SectionTitle title={t('vw_monAlsoAskAgentTitle')} />
          <AskAgent prompt={t('vw_monAlsoAskAgentPrompt')} />
        </>
      )}
      {adding && <AddMonitorDialog close={() => setAdding(false)} />}
      {removing && (
        <Modal title={t('vw_monDeleteTitle')} close={() => setRemoving(undefined)}>
          <p>
            {t('vw_monDeleteConfirmBefore')}
            <strong>{removing.name}</strong>
            {t('vw_monDeleteConfirmAfter')}
          </p>
          <div className="modal-actions">
            <button className="button" onClick={() => setRemoving(undefined)}>
              {t('cancel')}
            </button>
            <button
              className="button danger"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                setError('')
                void api
                  .request('/monitors/' + encodeURIComponent(removing.id), { method: 'DELETE' })
                  .then(() => refresh())
                  .catch((err: unknown) =>
                    setError(err instanceof Error ? err.message : t('vw_monDeleteFailed')),
                  )
                  .finally(() => {
                    setBusy(false)
                    setRemoving(undefined)
                  })
              }}
            >
              {busy ? t('vw_monDeleting') : t('delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
