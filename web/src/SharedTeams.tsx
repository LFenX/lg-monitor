/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useMemo, useState } from 'react'
import { DashboardPanel } from './DashboardPanel'
import { useI18n } from './i18n'
import { useAppEnv } from './state'
import { teamPath, useTeamResource } from './team'
import type { Joined, Shared, SharedData, TeamState } from './team'
import { Empty, ErrorNotice, Icon, Panel } from './ui'
import './teams.css'

export function TeamDashboardGroup() {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const state = useTeamResource((signal) => api.request<TeamState>('/teams/state', { signal }), [api])
  if (!state.value?.enabled) return null
  return (
    <section className="team-group">
      <div className="dashboard-heading">
        <div>
          <h2>{t('vw_sharedTeamsTitle')}</h2>
          <p className="muted">{t('vw_sharedTeamsLead')}</p>
        </div>
        <a className="button" href="#/teams">
          {t('vw_sharedTeamsManageBtn')}
        </a>
      </div>
      {state.value.joined > 0 ? (
        <SharedTeamList />
      ) : (
        <Panel title={t('vw_sharedTeamsEnabledTitle')}>
          <p className="team-padding muted">{t('vw_sharedTeamsEnabledBody')}</p>
        </Panel>
      )}
    </section>
  )
}

function SharedOwner({ joined }: { joined: Joined }) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const source = useTeamResource(
    (signal) => api.request<Shared[]>('/team-joins/' + teamPath(joined.id) + '/shares', { signal }),
    [api, joined.id],
  )
  return (
    <Panel
      title={joined.ownerName + ' · ' + joined.teamName}
      extra={
        <button className="button small-button" disabled={source.loading} onClick={source.reload}>
          {t('vw_refresh')}
        </button>
      }
    >
      <div className="team-padding">
        <ErrorNotice message={source.error} />
        {source.value?.length ? (
          <div className="team-shared-list">
            {source.value.map((share) => (
              <a
                key={share.id}
                className="team-shared-link"
                href={'#/teams/' + teamPath(joined.id) + '/' + teamPath(share.id)}
              >
                <strong>{share.title}</strong>
                <span>{t('vw_sharedTeamsCardCountReadOnly', { count: share.panels.length })}</span>
                <Icon name="arrow" size={16} />
              </a>
            ))}
          </div>
        ) : (
          !source.error && (
            <Empty title={source.loading ? t('vw_sharedTeamsLoading') : t('vw_sharedTeamsNoCards')} />
          )
        )}
      </div>
    </Panel>
  )
}

export function SharedTeamList() {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const source = useTeamResource((signal) => api.request<Joined[]>('/team-joins', { signal }), [api])
  return (
    <div className="team-owner-list">
      <ErrorNotice message={source.error} />
      {source.value?.map((joined) => (
        <SharedOwner key={joined.id} joined={joined} />
      ))}
      {source.value?.length === 0 && <Empty title={t('vw_sharedTeamsNotJoined')} />}
    </div>
  )
}

export function SharedTeamView({ joined, share }: { joined: string; share: string }) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const path = '/team-joins/' + teamPath(joined) + '/shares/' + teamPath(share)
  const source = useTeamResource((signal) => api.request<Shared>(path, { signal }), [api, path])
  const [range, setRange] = useState('')
  const [mode, setMode] = useState('relative')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [collector, setCollector] = useState('')
  const definition = source.value
  const request = useMemo(() => {
    const values = new URLSearchParams()
    if (mode === 'relative') values.set('range', range || definition?.defaultRange || '1h')
    else {
      const start = new Date(from).getTime(),
        end = new Date(to).getTime()
      if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
        return { error: t('vw_sharedTeamsInvalidRange'), query: '' }
      values.set('from', String(start))
      values.set('to', String(end))
    }
    if (collector) values.set('collector', collector)
    return { error: '', query: values.toString() }
  }, [mode, from, to, range, collector, definition?.defaultRange, t])
  return (
    <div className="team-page">
      <div className="breadcrumbs">
        <a href="#/boards">{t('boards')}</a>
        <span>/</span>
        <a href="#/teams">{t('vw_sharedTeamsTitle')}</a>
      </div>
      <div className="page-heading">
        <div>
          <p className="eyebrow">SHARED DASHBOARD</p>
          <h1>{definition?.title || t('vw_sharedTeamsDefaultTitle')}</h1>
          <p className="muted">
            {definition
              ? definition.ownerName + ' · ' + definition.teamName
              : t('vw_sharedTeamsReadOnlyLead')}
          </p>
        </div>
        <button className="button" disabled={source.loading} onClick={source.reload}>
          <Icon name="refresh" size={16} />
          {t('vw_sharedTeamsRefreshBtn')}
        </button>
      </div>
      <ErrorNotice message={source.error} />
      {source.error && (
        <Panel title={t('vw_sharedTeamsUnavailableTitle')}>
          <p className="team-padding">{t('vw_sharedTeamsUnavailableBody')}</p>
        </Panel>
      )}
      {!definition && !source.error && <Empty title={t('vw_sharedTeamsLoadingScope')} />}
      {definition && (
        <>
          <div className="team-filters">
            <label>
              {t('vw_sharedTeamsTimeMode')}
              <select
                aria-label={t('vw_sharedTeamsTimeMode')}
                value={mode}
                onChange={(e) => setMode(e.target.value)}
              >
                <option value="relative">{t('vw_sharedTeamsTimeRelative')}</option>
                <option value="fixed">{t('vw_sharedTeamsTimeFixed')}</option>
              </select>
            </label>
            {mode === 'relative' ? (
              <label>
                {t('vw_sharedTeamsTimeRange')}
                <select
                  aria-label={t('vw_sharedTeamsTimeRange')}
                  value={range || definition.defaultRange}
                  onChange={(e) => setRange(e.target.value)}
                >
                  {[...new Set([definition.defaultRange, '1h', '6h', '24h', '7d'])].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label>
                  {t('vw_sharedTeamsStartTime')}
                  <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label>
                  {t('vw_sharedTeamsEndTime')}
                  <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
              </>
            )}
            <label>
              {t('vw_sharedTeamsHost')}
              <select
                aria-label={t('vw_sharedTeamsHost')}
                value={collector}
                onChange={(e) => setCollector(e.target.value)}
              >
                <option value="">{t('vw_sharedTeamsAllHosts')}</option>
                {definition.collectors.map((c) => (
                  <option value={c.id} key={c.id}>
                    {c.name} · {c.id}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="small muted">{t('vw_sharedTeamsFooterNote')}</p>
          <ErrorNotice message={request.error} />
          {!request.error && (
            <div className="dashboard-grid">
              {definition.panels.map((panel) => (
                <SharedCard
                  key={panel.id}
                  panel={panel}
                  path={path}
                  query={request.query}
                  definition={definition}
                />
              ))}
            </div>
          )}
          {definition.panels.length === 0 && <Empty title={t('vw_sharedTeamsEmptyPanels')} />}
        </>
      )}
    </div>
  )
}

function SharedCard({
  panel,
  path,
  query,
  definition,
}: {
  panel: Shared['panels'][number]
  path: string
  query: string
  definition: Shared
}) {
  const { api } = useAppEnv()
  // One definition refresh owns the card reads; independent timers can consume the same rate slot twice.
  // Keep previous rows visible across version refreshes so panels never blank out while updating.
  const source = useTeamResource(
    (signal) => api.request<SharedData>(path + '/panels/' + teamPath(panel.id) + '?' + query, { signal }),
    [api, path, panel.id, query, definition],
    0,
    { keepPreviousOnChange: true },
  )
  return (
    <DashboardPanel
      panel={{ ...panel, query: '' }}
      result={source.value}
      error={source.error}
      loading={source.loading}
      params={source.value?.params}
    />
  )
}
