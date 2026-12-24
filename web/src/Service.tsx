/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import { AddService } from './AddService'
import { buildCSV, downloadText, safeFilename } from './export'
import { Incidents } from './Incidents'
import { JobSection } from './Job'
import { ServiceRow, monitorHref, parentOptions } from './Board'
import { isMonitorPaused, useMonitorPause } from './MonitorPause'
import { Glyph, kindGlyph, kindLabel } from './glyphs'
import { useI18n } from './i18n'
import { APIError } from './api'
import { ago } from './kit'
import { useGate } from './access'
import { AgentCard } from './AgentCard'
import { useAgentSetup } from './agent-setup'
import {
  localizeHistoryNotice,
  localizeNotifierName,
  localizeReason,
  localizeRuleText,
  localizeWatchingList,
} from './monitor-text'
import { Dialog, Menu } from './parts'
import { changePrompt } from './prompts'
import { RoleIcon, roleLabel, roleOf, roles } from './roles'
import { ServiceDoc, ServiceRelations } from './ServiceDocs'
import {
  Beats,
  EntryLink,
  StateBadge,
  LatencyChart,
  dayText,
  healthLabel,
  ownIssue,
  latencyText,
  percentText,
} from './status'
import { useAppEnv, useAppLive, useAppNav, useResource, useVisibleInterval } from './state'
import { useToast } from './toast'
import { sharedApiPrefix, sharedBoardHref, useMonitorHref, useShared } from './shared'
import { Avatar } from './avatar'
import { PageLoading } from './loading'
import type { MonitorDetail, Role } from './types'

const slotSpan = 15 * 60 * 1000
const daySpan = 24 * 60 * 60 * 1000

function certificateDays(expires: number, now: number) {
  return Math.floor((expires - now) / daySpan)
}

function RemoveService({ detail, close }: { detail: MonitorDetail; close: () => void }) {
  const { api, refresh } = useAppEnv()
  const { t } = useI18n()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const children = detail.children.length
  return (
    <Dialog
      title={t('serviceDeleteTitle', { name: detail.monitor.name })}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            {t('cancel')}
          </button>
          <button
            className="lm-btn danger solid"
            disabled={busy}
            onClick={() => {
              setError('')
              setBusy(true)
              const suffix = children ? '?children=true' : ''
              api
                .request('/monitors/' + encodeURIComponent(detail.monitor.id) + suffix, { method: 'DELETE' })
                .then(() => {
                  refresh()
                  const parent = detail.lineage[detail.lineage.length - 1]
                  window.location.hash = parent
                    ? monitorHref(parent.id)
                    : detail.boards[0]
                      ? '#/boards/' + encodeURIComponent(detail.boards[0].id)
                      : '#/'
                })
                .catch((err: unknown) => setError(err instanceof Error ? err.message : t('deleteFailed')))
                .finally(() => setBusy(false))
            }}
          >
            {t('delete')}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>
        {t('serviceDeleteNote')}
        {children > 0 && <strong>{t('serviceDeleteChildrenNote', { count: children })}</strong>}
      </p>
    </Dialog>
  )
}

/*
 * What a person can change by hand: the name and where it hangs. Changing what is checked or when it alerts
 * goes to the agent, which rebuilds the monitor's checks and rules together.
 */
function EditService({ detail, close }: { detail: MonitorDetail; close: () => void }) {
  const { api, refresh } = useAppEnv()
  const { monitors } = useAppNav()
  const setup = useAgentSetup()
  const { lang, t } = useI18n()
  const monitor = detail.monitor
  const [name, setName] = useState(monitor.name),
    [parent, setParent] = useState(monitor.parent || ''),
    [description, setDescription] = useState(monitor.description || ''),
    [role, setRole] = useState<Role | ''>(monitor.roleGuessed ? '' : monitor.role || ''),
    [entry, setEntry] = useState(monitor.entryGuessed ? '' : monitor.entry || ''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  // A service cannot hang under itself or anything below it.
  const below = new Set([monitor.id, ...detail.children.map((child) => child.id)])
  const options = monitors.filter((item) => !below.has(item.id))
  return (
    <Dialog
      title={t('serviceEditTitle')}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            {t('cancel')}
          </button>
          <button className="lm-btn primary" form="lm-edit-service" disabled={busy}>
            {busy ? t('saving') : t('save')}
          </button>
        </>
      }
    >
      <form
        id="lm-edit-service"
        style={{ display: 'grid', gap: 14 }}
        onSubmit={(event) => {
          event.preventDefault()
          const trimmed = name.trim()
          if (!trimmed) {
            setError(t('serviceNameRequired'))
            return
          }
          setBusy(true)
          setError('')
          api
            .request('/monitors/' + encodeURIComponent(monitor.id), {
              method: 'PUT',
              body: JSON.stringify({
                name: trimmed,
                parent,
                description: description.trim(),
                role,
                entry: entry.trim(),
              }),
            })
            .then(() => {
              refresh()
              close()
            })
            .catch((err: unknown) => setError(err instanceof Error ? err.message : t('saveFailed')))
            .finally(() => setBusy(false))
        }}
      >
        <label className="lm-field">
          {t('serviceFieldName')}
          <input
            className="lm-input"
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="lm-field">
          {t('serviceFieldDesc')}
          <textarea
            className="lm-input"
            rows={2}
            maxLength={300}
            placeholder={t('serviceFieldDescPlaceholder')}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <label className="lm-field">
          {t('serviceFieldEntry')}
          <input
            className="lm-input"
            type="url"
            inputMode="url"
            maxLength={500}
            pattern="https?://.+"
            placeholder={
              monitor.entryGuessed && monitor.entry
                ? t('serviceFieldEntryAuto', { url: monitor.entry })
                : t('serviceFieldEntryPlaceholder')
            }
            value={entry}
            onChange={(event) => setEntry(event.target.value)}
          />
          <small className="lm-muted">{t('serviceFieldEntryHint')}</small>
        </label>
        <label className="lm-field">
          {t('serviceFieldRole')}
          <select
            className="lm-input"
            value={role}
            onChange={(event) => setRole(event.target.value as Role | '')}
          >
            <option value="">
              {t('serviceFieldRoleAuto', {
                role: roleLabel(roleOf({ ...monitor, role: monitor.roleGuessed ? monitor.role : undefined }), t),
              })}
            </option>
            {(Object.keys(roles) as Role[]).map((key) => (
              <option key={key} value={key}>
                {roleLabel(key, t)}
              </option>
            ))}
          </select>
        </label>
        <label className="lm-field">
          {t('serviceFieldParent')}
          <select className="lm-input" value={parent} onChange={(event) => setParent(event.target.value)}>
            <option value="">{t('serviceFieldParentNone')}</option>
            {options.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </form>
      <AgentCard
        art={false}
        status={false}
        title={t('serviceEditAgentTitle')}
        lead={t('serviceEditAgentLead')}
        text={changePrompt(monitor, setup, lang)}
      />
    </Dialog>
  )
}

/* The part of an address worth reading on a button: its host and port, or the address itself. */
function entryHost(entry: string) {
  try {
    return new URL(entry).host
  } catch {
    return entry
  }
}

/*
 * One service's page. Inside a shared board (see shared.tsx) it reads the owner's copy through this computer and
 * shows everything the owner sees, without the buttons that change anything.
 */
export function ServicePage({ id }: { id: string }) {
  const { api, now, scope: own, guest } = useAppEnv()
  const { monitors } = useAppNav()
  const { pulse, manualRefresh } = useAppLive()
  const { t, lang } = useI18n()
  const shared = useShared()
  const href = useMonitorHref()
  // Someone else's service can only be looked at, whatever this page may do with its own services.
  const scope = shared ? 'read' : own
  // Changes on the owner's computer do not reach this page's live feed, so a shared service is read again now and then.
  const [tick, setTick] = useState(0)
  useVisibleInterval(() => setTick((value) => value + 1), 10_000, !!shared)
  // Start loading secondary panels concurrently when State.monitors already knows this monitor's shape.
  const knownMonitor = useMemo(
    () => (shared ? shared.monitors : monitors).find((item) => item.id === id),
    [shared, monitors, id],
  )
  const knownHasDoc = !!knownMonitor?.hasDoc
  const knownIsJob = knownMonitor?.kind === 'job' && (!shared || !!shared.supportsJobs)
  useEffect(() => {
    if (!knownHasDoc && !knownIsJob) return
    const controller = new AbortController()
    const prefix = shared ? sharedApiPrefix(shared) : ''
    const encodedId = encodeURIComponent(id)
    if (knownHasDoc) {
      api.prefetch(prefix + '/monitors/' + encodedId + '/doc', controller.signal)
    }
    if (knownIsJob) {
      api.prefetch(prefix + '/jobs/' + encodedId + '/days?days=30', controller.signal)
    }
    return () => controller.abort()
  }, [api, shared, id, knownHasDoc, knownIsJob])
  const resource = useResource(
    (signal) =>
      api
        .request<MonitorDetail>(
          (shared ? sharedApiPrefix(shared) : '') + '/monitors/' + encodeURIComponent(id),
          { signal },
        )
        .catch((err: unknown) => {
          // The API's 404 text is written for agents ("call list_monitors"); a person followed a stale link.
          if (err instanceof APIError && err.status === 404 && !shared)
            throw new Error(t('serviceNotFound'))
          throw err
        }),
    [shared ? tick : pulse, manualRefresh],
    (shared?.id || '') + '/' + id,
    { cacheKey: 'service:' + (shared?.id || '') + '/' + id },
  )
  const [dialog, setDialog] = useState<'' | 'child' | 'edit' | 'remove'>('')
  const [silencing, setSilencing] = useState(false)
  const [slaTarget, setSlaTarget] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('lgmon-sla-target'))
      return saved === 99 || saved === 99.95 ? saved : 99.9
    } catch {
      return 99.9
    }
  })
  const pickSla = (next: number) => {
    setSlaTarget(next)
    try {
      localStorage.setItem('lgmon-sla-target', String(next))
    } catch {
      /* Ignore storage refusal. */
    }
  }
  const gate = useGate()
  const toast = useToast()
  const detail = resource.value
  const pausePool = useMemo(
    () => (detail ? [detail.monitor, ...detail.children] : undefined),
    [detail],
  )
  const pause = useMonitorPause(pausePool, resource.reload)
  const latencyStats = useMemo(() => {
    const pts = detail?.latency || []
    if (!pts.length) return null
    const sorted = pts.map((p) => p.ms).sort((a, b) => a - b)
    const pctAt = (p: number) =>
      sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]
    const avg = sorted.reduce((sum, v) => sum + v, 0) / sorted.length
    return {
      min: sorted[0],
      p50: pctAt(50),
      p95: pctAt(95),
      p99: pctAt(99),
      max: sorted[sorted.length - 1],
      avg,
      count: sorted.length,
    }
  }, [detail?.latency])
  if (!detail)
    return (
      <div className="lm-page">
        {resource.error ? (
          <div className="lm-note" data-tone="down">
            {resource.error}
            <button type="button" className="lm-btn small" onClick={resource.reload}>
              {t('retry')}
            </button>
            <a className="lm-btn small" href={shared ? sharedBoardHref(shared) : '#/'}>
              {t('cloudBackToBoards')}
            </a>
          </div>
        ) : (
          <PageLoading label={t('serviceLoading')} />
        )}
      </div>
    )
  const monitor = detail.monitor
  const overall = monitor.state
  const paused = isMonitorPaused(monitor)
  const canPause = !shared && !guest
  const issue = ownIssue(monitor)
  const current = now()
  const hosts = monitor.hosts
  const reasons = hosts.filter((host) => host.reason)
  const probed = detail.latency.length > 0 || detail.latencyNow != null
  const lastCheck = Math.max(0, ...hosts.map((host) => host.ts))
  const tiles: { label: string; value: string; tone?: string }[] = []
  if (probed) {
    tiles.push({ label: t('serviceTileLatencyNow'), value: latencyText(detail.latencyNow) })
    tiles.push({ label: t('serviceTileLatencyAvg24h'), value: latencyText(detail.latencyAvg) })
  }
  tiles.push({ label: t('serviceTileUptime24h'), value: percentText(detail.uptime24h) })
  tiles.push({ label: t('serviceTileUptime7d'), value: percentText(detail.uptime7d) })
  tiles.push({ label: t('serviceTileUptime30d'), value: percentText(detail.uptime30d) })
  if (detail.certExpiresAt) {
    const days = certificateDays(detail.certExpiresAt, current)
    tiles.push({
      label: t('serviceTileCertLeft'),
      value: t('certDaysValue', { days }),
      tone: days < 14 ? 'down' : undefined,
    })
  }
  if (!probed)
    tiles.push({
      label: t('serviceTileLastCheck'),
      value: lastCheck ? ago(lastCheck, current, lang, t) : '—',
    })
  const days = detail.days
  const effectiveSlotSpan =
    detail.slots.length >= 2 && detail.slots[1].from > detail.slots[0].from
      ? detail.slots[1].from - detail.slots[0].from
      : slotSpan
  const hasExactSlots = detail.slots.some((slot) => slot.segments?.some((segment) => !segment.summary))
  const legacySummarySlots =
    !hasExactSlots && detail.slots.some((slot) => slot.segments?.some((segment) => segment.summary))
  return (
    <div className="lm-page">
      <nav className="lm-crumbs" aria-label={t('serviceBreadcrumbAria')}>
        {shared ? (
          <a href={sharedBoardHref(shared)} className="lm-crumb-owner">
            <Avatar value={shared.ownerAvatar} seed={shared.ownerName} size={18} />
            {t('sharedBoardOf', { owner: shared.ownerName, board: shared.boardName })}
          </a>
        ) : detail.boards[0] ? (
          <a href={'#/boards/' + encodeURIComponent(detail.boards[0].id)}>{detail.boards[0].name}</a>
        ) : (
          <a href="#/">{t('boards')}</a>
        )}
        {detail.lineage.map((parent) => (
          <span key={parent.id} style={{ display: 'contents' }}>
            <Glyph name="chevron" size={12} />
            <a href={href(parent.id)}>{parent.name}</a>
          </span>
        ))}
        <Glyph name="chevron" size={12} />
        <span>{monitor.name}</span>
      </nav>
      <header className="lm-svc-head">
        <div style={{ minWidth: 0 }}>
          <div className="lm-svc-title">
            <RoleIcon role={roleOf(monitor)} size={34} />
            <h1 className="lm-title">{monitor.name}</h1>
            <StateBadge state={overall} />
          </div>
          {monitor.description ? (
            <p className="lm-svc-desc">{monitor.description}</p>
          ) : (
            scope !== 'read' && (
              <button
                className="lm-svc-desc-add"
                onClick={() => gate('config', t('serviceEditTitle'), () => setDialog('edit'))}
              >
                <Glyph name="plus" size={14} />
                {t('serviceAddDesc')}
              </button>
            )
          )}
          <p className="watch">
            <span>
              <Glyph name={kindGlyph[monitor.kind] || 'other'} size={15} />
              {localizeWatchingList(monitor.watching, lang, t).join(' · ') || kindLabel(monitor.kind, t)}
            </span>
            {hosts.length > 0 && (
              <span>
                <Glyph name="computer" size={15} />
                {hosts.map((host) => host.hostname || host.collectorId).join(t('vw_listSep'))}
              </span>
            )}
            {lastCheck > 0 && <span>{t('cardCheckedAgo', { ago: ago(lastCheck, current, lang, t) })}</span>}
          </p>
        </div>
        <div className="lm-actions">
          {monitor.entry ? (
            <EntryLink
              href={monitor.entry}
              name={monitor.name}
              label={t('entryOpenHost', { host: entryHost(monitor.entry) })}
            />
          ) : (
            (monitor.kind === 'url' || monitor.kind === 'port') &&
            scope !== 'read' && (
              <button
                className="lm-btn"
                onClick={() => gate('config', t('serviceAddEntry'), () => setDialog('edit'))}
              >
                <Glyph name="external" size={16} />
                {t('serviceAddEntry')}
              </button>
            )
          )}
          {shared ? (
            <span
              className="lm-badge"
              title={shared.badgeTitle || t('serviceSharedReadOnly', { owner: shared.ownerName })}
            >
              <Glyph name="eye" size={14} />
              {shared.badgeLabel || t('readOnly')}
            </span>
          ) : !guest ? (
            <>
              <button
                type="button"
                className={paused ? 'lm-btn primary' : 'lm-btn'}
                disabled={pause.busyId === monitor.id}
                onClick={() => pause.toggle(monitor)}
              >
                <Glyph name={paused ? 'play' : 'pause'} size={16} />
                {pause.busyId === monitor.id
                  ? t(paused ? 'monitorResuming' : 'monitorPausing')
                  : t(paused ? 'monitorResumeBtn' : 'monitorPauseBtn')}
              </button>
              <button className="lm-btn" onClick={() => setDialog('child')}>
                <Glyph name="plus" size={16} />
                {t('serviceAddChild')}
              </button>
              <Menu>
                {!paused && (
                  <button
                    disabled={silencing}
                    onClick={() =>
                      gate('config', t('serviceSilence1h'), () => {
                        setSilencing(true)
                        void api
                          .request('/silences', {
                            method: 'POST',
                            body: JSON.stringify({
                              target: monitor.id,
                              for: '1h',
                              reason: t('serviceSilenceReason', { name: monitor.name }),
                            }),
                          })
                          .then(() => {
                            toast.success(
                              t('serviceSilenceDoneTitle', { name: monitor.name }),
                              t('serviceSilenceDoneDetail'),
                            )
                          })
                          .catch((err: unknown) =>
                            toast.error(t('serviceSilenceFailed'), err instanceof Error ? err.message : undefined),
                          )
                          .finally(() => setSilencing(false))
                      })
                    }
                  >
                    <Glyph name="bellOff" size={16} />
                    {t('serviceSilence1h')}
                  </button>
                )}
                <button
                  onClick={() => {
                    const csv = detail.latency.length
                      ? buildCSV(
                          [t('vw_csvTimestampIso'), t('vw_csvLatencyMs')],
                          detail.latency.map((p) => [new Date(p.ts).toISOString(), p.ms]),
                        )
                      : buildCSV(
                          [t('vw_csvDate'), t('vw_csvState'), t('vw_csvUptimePct')],
                          detail.days.map((d) => [new Date(d.from).toISOString().slice(0, 10), d.state, d.uptime ?? '']),
                        )
                    downloadText(safeFilename(monitor.name, 'csv'), csv, 'text/csv;charset=utf-8')
                    toast.success(t('serviceExportCsvDone'))
                  }}
                >
                  <Glyph name="download" size={16} />
                  {t('serviceExportCsv')}
                </button>
                <button onClick={() => gate('config', t('serviceEditTitle'), () => setDialog('edit'))}>
                  <Glyph name="edit" size={16} />
                  {t('edit')}
                </button>
                <button
                  className="danger"
                  onClick={() => gate('config', t('serviceDeleteAction'), () => setDialog('remove'))}
                >
                  <Glyph name="trash" size={16} />
                  {t('delete')}
                </button>
              </Menu>
            </>
          ) : null}
        </div>
      </header>

      {paused && (
        <div className="lm-note lm-paused-banner" data-tone="paused" role="status">
          <span className="lm-paused-banner-copy">
            <Glyph name="pause" size={15} />
            <span>{t('monitorPausedBanner')}</span>
          </span>
          {canPause && (
            <button
              type="button"
              className="lm-btn small primary"
              disabled={pause.busyId === monitor.id}
              onClick={() => pause.toggle(monitor)}
            >
              <Glyph name="play" size={13} />
              {pause.busyId === monitor.id ? t('monitorResuming') : t('monitorResumeBtn')}
            </button>
          )}
        </div>
      )}

      {monitor.kind === 'job' ? (
        shared && !shared.supportsJobs ? (
          <p className="lm-note">{t('serviceJobRemoteNote', { owner: shared.ownerName })}</p>
        ) : (
          <JobSection monitor={monitor} />
        )
      ) : (
        <>
          <section className="lm-section" aria-label={t('serviceLast24h')}>
            <header>
              <h2 className="lm-h2">{t('serviceLast24h')}</h2>
              <small>
                {legacySummarySlots
                  ? t('serviceLast24hLegacyHint', { mins: Math.round(effectiveSlotSpan / 60000) })
                  : t('serviceLast24hHint')}
              </small>
            </header>
            <Beats
              slots={detail.slots.map((slot) => ({ ...slot, span: effectiveSlotSpan }))}
              size="large"
              label={t('serviceLast24hStatusAria')}
              liveState={overall}
            />
            <div className="lm-axis">
              <span>{t('service24hAgo')}</span>
              <span>{t('latencyChartNow')}</span>
            </div>
            <p className="lm-muted lm-small">
              {legacySummarySlots ? t('serviceLast24hLegacyNote') : t('serviceLast24hNote')}
            </p>
            {detail.historyNotice && (
              <p className="lm-muted lm-small">{localizeHistoryNotice(detail.historyNotice, lang, t)}</p>
            )}
            {issue && (
              <p className="lm-reason" data-state="down">
                {localizeReason(issue, lang, t)}
              </p>
            )}
            {reasons.map((host) => (
              <p className="lm-reason" data-state={host.state} key={host.collectorId}>
                {hosts.length > 1 && (
                  <strong>
                    {host.hostname || host.collectorId}
                    {t('vw_colonSep')}
                  </strong>
                )}
                {healthLabel(host.state, t)} · {localizeReason(host.reason || '', lang, t)}
              </p>
            ))}
          </section>

          <dl className="lm-stats" style={{ marginTop: 16, '--tiles': tiles.length } as CSSProperties}>
            {tiles.map((tile) => (
              <div className="lm-stat" key={tile.label} data-tone={tile.tone}>
                <dt>{tile.label}</dt>
                <dd>{tile.value}</dd>
              </div>
            ))}
          </dl>

          <section className="lm-section" aria-label={t('serviceLast30d')}>
            <header>
              <h2 className="lm-h2">{t('serviceLast30d')}</h2>
              <small>{t('serviceLast30dHint')}</small>
            </header>
            <Beats
              slots={days.map((day) => ({ ...day, span: daySpan }))}
              size="day"
              label={t('serviceLast30dStatusAria')}
              liveState={overall}
            />
            {days.some(
              (day) =>
                (day.uptime != null && !day.segments?.length) ||
                day.segments?.some((segment) => segment.summary),
            ) && <p className="lm-muted lm-small">{t('serviceLast30dSummaryNote')}</p>}
            <div className="lm-axis">
              <span>{days[0] ? dayText(days[0].from, lang) : ''}</span>
              <span>{t('aiToday')}</span>
            </div>
            {(() => {
              const actual = detail.uptime30d ?? detail.uptime24h
              const use30 = detail.uptime30d != null
              const totalMins = use30 ? 30 * 24 * 60 : 24 * 60
              const budgetMins = totalMins * ((100 - slaTarget) / 100)
              const usedMins = actual == null ? 0 : Math.max(0, totalMins * ((100 - actual) / 100))
              const remainPct =
                actual == null ? 100 : Math.max(0, Math.min(100, ((budgetMins - usedMins) / budgetMins) * 100))
              const tone =
                actual == null ? 'none' : actual >= slaTarget ? (remainPct < 30 ? 'warn' : 'up') : 'down'
              const fmtM = (m: number) =>
                m < 1
                  ? t('vw_serviceSlaUnitValue', { value: Math.round(m * 60), unit: t('unitSec') })
                  : m < 60
                    ? t('vw_serviceSlaUnitValue', { value: m.toFixed(1), unit: t('unitMin') })
                    : t('vw_serviceSlaUnitValue', { value: (m / 60).toFixed(1), unit: t('unitHour') })
              return (
                <div className="lm-svc-sla" data-tone={tone}>
                  <div className="lm-svc-sla-head">
                    <span>
                      <strong>{t('serviceSlaTitle')}</strong>
                      <small>
                        {t('serviceSlaLine', {
                          period: use30 ? t('period30d') : t('period24h'),
                          budget: fmtM(budgetMins),
                          used: actual == null ? '—' : fmtM(usedMins),
                        })}
                      </small>
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="lm-sla-pill" data-tone={tone}>
                        {actual == null
                          ? t('slaPending')
                          : tone === 'down'
                            ? t('slaExceeded')
                            : t('slaRemainPct', { pct: remainPct.toFixed(0) })}
                      </span>
                      <div className="lm-seg" role="group" aria-label={t('serviceSlaTargetAria')}>
                        {[99, 99.9, 99.95].map((goal) => (
                          <button
                            key={goal}
                            type="button"
                            aria-pressed={slaTarget === goal}
                            onClick={() => pickSla(goal)}
                          >
                            {goal}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="lm-sla-bar" data-tone={tone}>
                    <i style={{ width: remainPct + '%' }} />
                  </div>
                </div>
              )
            })()}
          </section>

          {probed && (
            <section className="lm-section" aria-label={t('serviceLatencyTitle')}>
              <header>
                <h2 className="lm-h2">{t('serviceLatencyTitle')}</h2>
                <small>
                  {t('serviceLatencyHint')}
                  {latencyStats ? t('serviceLatencySamples', { count: latencyStats.count }) : ''}
                </small>
              </header>
              {latencyStats && (
                <dl className="lm-lat-strip" aria-label={t('serviceLatencyStatsAria')}>
                  <div>
                    <dt>{t('latencyMin')}</dt>
                    <dd>{latencyText(latencyStats.min)}</dd>
                  </div>
                  <div>
                    <dt>P50</dt>
                    <dd>{latencyText(latencyStats.p50)}</dd>
                  </div>
                  <div>
                    <dt>{t('latencyAvg')}</dt>
                    <dd>{latencyText(latencyStats.avg)}</dd>
                  </div>
                  <div>
                    <dt>P95</dt>
                    <dd>{latencyText(latencyStats.p95)}</dd>
                  </div>
                  <div>
                    <dt>P99</dt>
                    <dd>{latencyText(latencyStats.p99)}</dd>
                  </div>
                  <div>
                    <dt>{t('latencyMax')}</dt>
                    <dd>{latencyText(latencyStats.max)}</dd>
                  </div>
                </dl>
              )}
              <LatencyChart points={detail.latency} from={current - 24 * 3600 * 1000} to={current} />
            </section>
          )}
        </>
      )}

      {detail.children.length > 0 && (
        <section className="lm-section" aria-label={t('depPart')} style={{ padding: 0, overflow: 'hidden' }}>
          <header style={{ padding: '16px 20px 0', marginBottom: 10 }}>
            <h2 className="lm-h2">{t('depPart')}</h2>
            <small>{t('serviceChildrenHint')}</small>
          </header>
          <div
            className="lm-list"
            role="list"
            style={{ border: 0, borderRadius: 0, borderTop: '1px solid var(--line)' }}
          >
            {detail.children.map((child, index) => {
              const depth = Math.max(0, (child.depth || 1) - 1)
              const runs = (level: number) => {
                for (const next of detail.children.slice(index + 1)) {
                  const at = Math.max(0, (next.depth || 1) - 1)
                  if (at < level) return false
                  if (at === level) return true
                }
                return false
              }
              return (
                <ServiceRow
                  key={child.id}
                  item={child}
                  depth={depth}
                  guides={depth > 0 ? Array.from({ length: depth - 1 }, (_, level) => runs(level + 1)) : []}
                  last={depth > 0 ? !runs(depth) : false}
                  onTogglePause={canPause ? pause.toggle : undefined}
                  pauseBusyId={pause.busyId}
                />
              )
            })}
          </div>
        </section>
      )}

      <ServiceRelations detail={detail} />

      {monitor.kind !== 'job' && <Incidents detail={detail} />}

      <ServiceDoc monitor={monitor} />

      {monitor.kind !== 'job' && (
        <section className="lm-section" aria-label={t('serviceRulesAria')}>
          <header>
            <h2 className="lm-h2">{t('serviceRulesTitle')}</h2>
            <small>{paused ? t('serviceRulesPausedHint') : t('serviceRulesHint')}</small>
          </header>
          {detail.rules.length ? (
            <ul className="lm-rules" data-paused={paused || undefined}>
              {detail.rules.map((rule) => (
                <li key={rule.id}>
                  <span>{localizeRuleText(rule.text, lang, t)}</span>
                  <small>
                    {t('serviceRulesNotify', {
                      channels:
                        rule.notify.map((n) => localizeNotifierName(n, lang, t)).join(t('vw_listSep')) ||
                        t('serviceRulesNoChannel'),
                    })}
                  </small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="lm-muted lm-small" style={{ margin: 0 }}>
              {t('serviceRulesEmpty')}
            </p>
          )}
        </section>
      )}

      {dialog === 'child' && (
        <AddService
          board={detail.boards[0]}
          parents={[
            { id: monitor.id, name: monitor.name, depth: detail.lineage.length },
            ...parentOptions(detail.children).map((item) => ({
              ...item,
              depth: item.depth + detail.lineage.length,
            })),
          ]}
          parent={monitor.id}
          close={() => setDialog('')}
        />
      )}
      {dialog === 'edit' && <EditService detail={detail} close={() => setDialog('')} />}
      {dialog === 'remove' && <RemoveService detail={detail} close={() => setDialog('')} />}
      {pause.dialog}
    </div>
  )
}
