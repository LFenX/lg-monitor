/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import { type MessageKey, useI18n } from './i18n'
import { ago } from './kit'
import { bytes } from './model'
import { AddMonitorDialog } from './Monitors'
import type { MonitorPreset } from './Monitors'
import { useAppEnv, useAppLive, useResource } from './state'
import type { ExploreItem, ExploreKind, ExploreResult } from './types'
import { Badge, Empty, ErrorNotice, Icon } from './ui'

const pageSize = 50
const tabs: { id: ExploreKind; labelKey: MessageKey; hintKey: MessageKey }[] = [
  { id: 'ports', labelKey: 'vw_exploreTabPorts', hintKey: 'vw_exploreTabPortsHint' },
  { id: 'services', labelKey: 'vw_exploreTabServices', hintKey: 'vw_exploreTabServicesHint' },
  { id: 'processes', labelKey: 'vw_exploreTabProcesses', hintKey: 'vw_exploreTabProcessesHint' },
]
const serviceStateKeys: Record<string, MessageKey> = {
  running: 'vw_exploreSvcRunning',
  stopped: 'vw_exploreSvcStopped',
  start_pending: 'vw_exploreSvcStartPending',
  stop_pending: 'vw_exploreSvcStopPending',
  paused: 'vw_exploreSvcPaused',
}
const startTypeKeys: Record<string, MessageKey> = {
  automatic: 'vw_exploreStartAuto',
  auto: 'vw_exploreStartAuto',
  automatic_delayed: 'vw_exploreStartAutoDelayed',
  manual: 'vw_exploreStartManual',
  disabled: 'vw_exploreStartDisabled',
  boot: 'vw_exploreStartBoot',
  system: 'vw_exploreStartSystem',
}

function hashParam(name: string) {
  return new URLSearchParams(window.location.hash.split('?')[1] || '').get(name) || ''
}

function initialTab(): ExploreKind {
  const value = hashParam('kind')
  return value === 'services' || value === 'processes' ? value : 'ports'
}

export function Explore() {
  const { api, now } = useAppEnv()
  const { data, version } = useAppLive()
  const { lang, t } = useI18n()
  const [kind, setKind] = useState<ExploreKind>(initialTab),
    [input, setInput] = useState(() => hashParam('q')),
    [query, setQuery] = useState(() => hashParam('q').trim()),
    [state, setState] = useState(''),
    [offset, setOffset] = useState(0),
    [collector, setCollector] = useState(''),
    [adding, setAdding] = useState<MonitorPreset>()
  useEffect(() => {
    const sync = () => {
      if (!window.location.hash.startsWith('#/explore')) return
      const nextKind = initialTab()
      const nextQ = hashParam('q')
      setKind(nextKind)
      setInput(nextQ)
      setQuery(nextQ.trim())
      setOffset(0)
    }
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])
  useEffect(() => {
    const next = input.trim()
    if (next === query) return
    const timer = setTimeout(() => {
      setQuery(next)
      setOffset(0)
    }, 220)
    return () => clearTimeout(timer)
  }, [input, query])
  const hosts = data?.collectors || []
  const host = collector || hosts.find((item) => item.online)?.id || hosts[0]?.id || ''
  // Refresh on the shared snapshot clock only every few ticks: a process list is costly for the collector.
  const tick = Math.floor(version / 4)
  const result = useResource(
    (signal) => {
      const params = new URLSearchParams({ kind, limit: String(pageSize), offset: String(offset) })
      if (query) params.set('q', query)
      if (state) params.set('state', state)
      if (host) params.set('collector', host)
      return api.request<ExploreResult>('/explore?' + params.toString(), { signal })
    },
    [api, kind, query, state, offset, host, tick],
    kind + ':' + host,
    {
      cacheKey: 'explore:' + kind + ':' + host,
      abortKey: `${query}\0${state}\0${offset}`,
    },
  )
  const value = result.value
  const counts = value?.counts || {}
  const tab = tabs.find((item) => item.id === kind)!
  const chips: [string, string, number | undefined][] =
    kind === 'services'
      ? [
          ['', t('vw_exploreChipAll'), value?.total],
          ['running', t('vw_exploreSvcRunning'), counts.running],
          ['stopped', t('vw_exploreSvcStopped'), counts.stopped],
          ['attention', t('vw_exploreChipAttention'), counts.attention],
        ]
      : []
  return (
    <div className="fade-in">
      <div className="page-heading">
        <div>
          <p className="eyebrow">EXPLORE</p>
          <h1>{t('vw_exploreTitle')}</h1>
          <p className="muted">{t('vw_exploreLead')}</p>
        </div>
        {hosts.length > 1 && (
          <label className="range-control">
            <Icon name="server" size={16} />
            <span className="sr-only">{t('vw_exploreHostSrLabel')}</span>
            <select
              value={host}
              onChange={(event) => {
                setCollector(event.target.value)
                setOffset(0)
              }}
            >
              {hosts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.hostname || item.id}
                  {item.online ? '' : t('vw_exploreHostOfflineSuffix')}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="explore-tabs" role="tablist" aria-label={t('vw_exploreKindTablistAria')}>
        {tabs.map((item) => (
          <button
            key={item.id}
            role="tab"
            aria-selected={kind === item.id}
            onClick={() => {
              setKind(item.id)
              setState('')
              setOffset(0)
            }}
          >
            {t(item.labelKey)}
          </button>
        ))}
      </div>
      <div className="explore-toolbar">
        <label className="search-field">
          <Icon name="search" size={16} />
          <span className="sr-only">{t('search')}</span>
          <input
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={
              kind === 'ports'
                ? t('vw_exploreSearchPortsPlaceholder')
                : kind === 'services'
                  ? t('vw_exploreSearchServicesPlaceholder')
                  : t('vw_exploreSearchProcessesPlaceholder')
            }
            type="search"
          />
        </label>
        {!!chips.length && (
          <div className="chips">
            {chips.map(([id, label, count]) => (
              <button
                className="chip"
                key={id || 'all'}
                aria-pressed={state === id}
                onClick={() => {
                  setState(id)
                  setOffset(0)
                }}
              >
                {label} {count != null && <span className="n">{count}</span>}
              </button>
            ))}
          </div>
        )}
        {kind === 'ports' && value && (
          <span className="muted small">
            {t('vw_explorePortsExposureSummary', {
              network: counts.network || 0,
              local: counts.localOnly || 0,
            })}
          </span>
        )}
      </div>
      <p className="muted small" style={{ margin: '0 0 12px' }}>
        {t(tab.hintKey)}
        {value?.collectedAt
          ? t('vw_exploreCollectedAt', { ago: ago(value.collectedAt, now(), lang, t) })
          : ''}
      </p>
      <ErrorNotice message={result.error} />
      {value?.notes
        // i18n-exempt: filters backend-generated Chinese pagination note prefix
        ?.filter((note) => !note.startsWith('还有'))
        .map((note) => (
          <div className="notice notice-warning" key={note}>
            {note}
          </div>
        ))}
      {value && value.items.length ? (
        <div className="explore-table">
          <div className="table-scroll">
            <table>
              <thead>
                {kind === 'ports' ? (
                  <tr>
                    <th>{t('vw_exploreColPort')}</th>
                    <th>{t('vw_exploreColProgram')}</th>
                    <th>{t('vw_exploreColListenAddr')}</th>
                    <th>{t('vw_exploreColMemory')}</th>
                    <th aria-label={t('vw_exploreColActionAria')} />
                  </tr>
                ) : kind === 'services' ? (
                  <tr>
                    <th>{t('vw_exploreColService')}</th>
                    <th>{t('vw_invColState')}</th>
                    <th>{t('vw_exploreColStartType')}</th>
                    <th>PID</th>
                    <th aria-label={t('vw_exploreColActionAria')} />
                  </tr>
                ) : (
                  <tr>
                    <th>{t('vw_exploreColProcess')}</th>
                    <th>{t('vw_exploreColMemory')}</th>
                    <th>CPU</th>
                    <th>{t('vw_exploreColPort')}</th>
                    <th aria-label={t('vw_exploreColActionAria')} />
                  </tr>
                )}
              </thead>
              <tbody>
                {value.items.map((item, index) => (
                  <Row
                    key={`${item.kind}:${item.port ?? ''}:${item.pid ?? ''}:${item.address ?? ''}:${item.name}:${index}`}
                    item={item}
                    add={setAdding}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <div className="explore-foot">
            <span>
              {value.matched === value.total
                ? t('vw_exploreFootTotal', { total: value.total })
                : t('vw_exploreFootMatched', { matched: value.matched, total: value.total })}
              {t('vw_exploreFootShowing', {
                from: value.offset + 1,
                to: value.offset + value.items.length,
              })}
            </span>
            <span className="row-actions">
              <button
                className="button small-button"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - pageSize))}
              >
                {t('vw_explorePrevPage')}
              </button>
              <button
                className="button small-button"
                disabled={value.offset + value.items.length >= value.matched}
                onClick={() => setOffset(offset + pageSize)}
              >
                {t('vw_exploreNextPage')}
              </button>
            </span>
          </div>
        </div>
      ) : (
        <Empty
          title={
            result.loading
              ? t('vw_exploreLoading')
              : query
                ? t('vw_exploreNoMatch', { query })
                : t('vw_exploreEmptyTitle')
          }
        >
          {query ? t('vw_exploreNoMatchHint') : !hosts.length ? t('vw_exploreNoHostsHint') : ''}
        </Empty>
      )}
      {adding && <AddMonitorDialog preset={adding} close={() => setAdding(undefined)} />}
    </div>
  )
}

function Row({ item, add }: { item: ExploreItem; add: (preset: MonitorPreset) => void }) {
  const { t } = useI18n()
  const action = item.monitoredBy ? (
    <a
      className="badge badge-up"
      href={'#/monitors/' + encodeURIComponent(item.monitoredBy)}
      title={t('vw_exploreCoveredByTitle', { name: item.monitoredBy })}
    >
      <span className="dot" />
      {t('vw_exploreMonitored')}
    </a>
  ) : item.suggest ? (
    <button className="button small-button" onClick={() => add(item.suggest!)}>
      <Icon name="plus" size={14} />
      {t('vw_exploreMonitorBtn')}
    </button>
  ) : null
  if (item.kind === 'port') {
    const local = item.address?.startsWith('127.') || item.address === '::1'
    return (
      <tr>
        <td className="port">{item.port}</td>
        <td>
          <div className="primary-line">{item.process}</div>
          <div className="secondary-line mono">
            {item.executable ||
              (item.services?.length
                ? t('vw_exploreServicesPrefix', { names: item.services.join(t('vw_listSep')) })
                : 'PID ' + item.pid)}
          </div>
        </td>
        <td>
          <span className="tag">{local ? t('vw_exploreTagLocal') : t('vw_exploreTagExternal')}</span>{' '}
          <span className="mono small">{item.address}</span>
        </td>
        <td className="small">{bytes(item.rss)}</td>
        <td>{action}</td>
      </tr>
    )
  }
  if (item.kind === 'service') {
    const attention =
      item.state === 'stopped' && (item.startType === 'automatic' || item.startType === 'auto')
    return (
      <tr>
        <td>
          <div className="primary-line">{item.displayName}</div>
          <div className="secondary-line mono">{item.name}</div>
        </td>
        <td>
          <Badge state={item.state === 'running' ? 'up' : attention ? 'warning' : 'unknown'}>
            {serviceStateKeys[item.state || ''] ? t(serviceStateKeys[item.state || '']) : item.state}
          </Badge>
        </td>
        <td className="small">
          {startTypeKeys[item.startType || ''] ? t(startTypeKeys[item.startType || '']) : item.startType}
        </td>
        <td className="mono small">{item.pid || '—'}</td>
        <td>{action}</td>
      </tr>
    )
  }
  return (
    <tr>
      <td>
        <div className="primary-line">{item.name}</div>
        <div className="secondary-line mono">{item.executable || 'PID ' + item.pid}</div>
      </td>
      <td className="small">{bytes(item.rss)}</td>
      <td className="small">
        {typeof item.cpuPercent === 'number' ? item.cpuPercent.toFixed(1) + '%' : '0.0%'}
      </td>
      <td className="mono small">{item.port || '—'}</td>
      <td>{action}</td>
    </tr>
  )
}
