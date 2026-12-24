/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { APIError } from './api'
import type { API } from './api'
import { DashboardPanel } from './DashboardPanel'
import { HTMLDashboard } from './HTMLDashboard'
import { type MessageKey, type Translate, useI18n } from './i18n'
import { TeamDashboardGroup } from './SharedTeams'
import type { DashboardDefinition, DashboardPanelDefinition } from './dashboard'
import {
  AskAgent,
  CopyBox,
  LayoutPreview,
  SectionTitle,
  boardIcon,
  canConfigure,
  panelTypeName,
  themeName,
  themeNameKeys,
} from './kit'
import { useAppEnv, useAppLive, useAppNav, useResource, useVisibleInterval } from './state'
import type { BoardTemplate, Monitor, Query } from './types'
import { Empty, ErrorNotice, Icon, Modal } from './ui'
import './dashboards.css'

const BUILTIN_TEMPLATE_KEYS: Record<string, { title: MessageKey; desc: MessageKey }> = {
  system: { title: 'vw_dashTplSystemTitle', desc: 'vw_dashTplSystemDesc' },
  services: { title: 'vw_dashTplServicesTitle', desc: 'vw_dashTplServicesDesc' },
  websites: { title: 'vw_dashTplWebsitesTitle', desc: 'vw_dashTplWebsitesDesc' },
  alerts: { title: 'vw_dashTplAlertsTitle', desc: 'vw_dashTplAlertsDesc' },
  windows: { title: 'vw_dashTplWindowsTitle', desc: 'vw_dashTplWindowsDesc' },
}

function templateTitle(template: BoardTemplate, t: Translate) {
  const entry = BUILTIN_TEMPLATE_KEYS[template.id]
  return entry ? t(entry.title) : template.title
}

function templateDesc(template: BoardTemplate, t: Translate) {
  const entry = BUILTIN_TEMPLATE_KEYS[template.id]
  return entry ? t(entry.desc) : template.description
}

type Definition = Omit<DashboardDefinition, 'panels'> & {
  html?: { file: string; source: string }
  defaultRange: string
  file: string
  version: string
  error: string | null
  description?: string
  theme?: string
  icon?: string
  panels: (DashboardPanelDefinition & { parameters: string[]; error: string | null })[]
}
type Data = Query & { version: string; params: { from: number; to: number; collector: string | null } }

export function durationMillis(value: string) {
  const units: Record<string, number> = {
    ns: 0.000001,
    us: 0.001,
    µs: 0.001,
    μs: 0.001,
    ms: 1,
    s: 1000,
    m: 60000,
    h: 3600000,
    d: 86400000,
  }
  const parts = [...value.replace(/^\+/, '').matchAll(/(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h|d)/g)]
  const total = parts.reduce((sum, part) => sum + Number(part[1]) * units[part[2]], 0)
  return total > 0 ? Math.max(1000, Math.round(total)) : 30000
}

export function Dashboards({ id }: { id?: string }) {
  if (id) return <DashboardView key={id} id={id} />
  return <Gallery />
}

function Gallery() {
  const { api, scope, refresh } = useAppEnv()
  const { boards, monitors } = useAppNav()
  const { t } = useI18n()
  const templates = useResource(
    (signal) => api.request<BoardTemplate[]>('/dashboard-templates', { signal }),
    [api],
    'dashboard-templates',
    { cacheKey: 'dashboard-templates' },
  )
  const [chosen, setChosen] = useState<BoardTemplate>()
  const categories = templates.value || []
  const custom = boards.filter((page) => !categories.some((template) => template.id === page.id))
  return (
    <div className="fade-in">
      <div className="page-head">
        <div>
          <h1>{t('boards')}</h1>
          <p className="muted">{t('vw_dashGalleryLead')}</p>
        </div>
      </div>
      <ErrorNotice message={templates.error} />
      {!boards.length && (
        <div className="notice setup-banner">
          <Icon name="board" size={18} />
          <span>
            <strong>{t('vw_dashEmptyTitle')}</strong>
            <span>{t('vw_dashEmptyDesc')}</span>
          </span>
        </div>
      )}
      <div className="board-gallery">
        {categories.map((template) => {
          const page = boards.find((item) => item.id === template.id)
          const inner = (
            <>
              <div className="bc-head">
                <span className="board-icon">
                  <Icon name={boardIcon(template.icon)} size={18} />
                </span>
                <span>
                  <strong>{templateTitle(template, t)}</strong>
                  <small>{t('vw_dashCardCount', { count: page?.panelCount ?? template.layout.length })}</small>
                </span>
                {page ? (
                  <span className="bc-tag on">{t('vw_dashTagGenerated')}</span>
                ) : (
                  <span className="bc-tag">{t('vw_dashTagPending')}</span>
                )}
              </div>
              <LayoutPreview layout={page?.layout || template.layout} />
              <p>{templateDesc(template, t)}</p>
            </>
          )
          return page ? (
            <a className="board-card" key={template.id} href={'#/views/' + encodeURIComponent(page.id)}>
              {inner}
              <span className="bc-foot">
                {t('vw_lanOpenBtn')} <Icon name="arrow" size={14} />
              </span>
            </a>
          ) : (
            <article className="board-card pending" key={template.id}>
              {inner}
              <span className="bc-foot">
                <button className="button primary small-button" onClick={() => setChosen(template)}>
                  <Icon name="plus" size={14} />
                  {t('vw_dashGeneratePageBtn')}
                </button>
              </span>
            </article>
          )
        })}
      </div>
      <SectionTitle
        title={t('vw_dashCustomSectionTitle')}
        count={custom.length ? t('vw_dashCustomPagesCount', { count: custom.length }) : undefined}
      />
      {custom.length ? (
        <div className="board-gallery">
          {custom.map((page) => (
            <a className="board-card" key={page.id} href={'#/views/' + encodeURIComponent(page.id)}>
              <div className="bc-head">
                <span className="board-icon">
                  <Icon name={boardIcon(page.icon)} size={18} />
                </span>
                <span>
                  <strong>{page.title}</strong>
                  <small>
                    {page.html ? t('vw_dashCustomHtml') : t('vw_dashCardCount', { count: page.panelCount })}
                  </small>
                </span>
                {page.theme && <span className="bc-tag">{themeName(page.theme, t)}</span>}
              </div>
              <LayoutPreview layout={page.layout} />
              <p>{page.error ? t('vw_dashFileErrorPrefix', { error: page.error }) : page.description || page.id}</p>
              <span className="bc-foot">
                {t('vw_lanOpenBtn')} <Icon name="arrow" size={14} />
              </span>
            </a>
          ))}
        </div>
      ) : (
        <AskAgent prompt={t('vw_dashCustomAgentPrompt')} note={t('vw_dashCustomAgentNote')} />
      )}
      <TeamDashboardGroup />
      {chosen && (
        <TemplateDialog
          template={chosen}
          monitors={monitors}
          editable={canConfigure(scope)}
          close={() => setChosen(undefined)}
          done={(id) => {
            setChosen(undefined)
            refresh()
            window.location.hash = '#/views/' + encodeURIComponent(id)
          }}
        />
      )}
    </div>
  )
}

function TemplateDialog({
  template,
  monitors,
  editable,
  close,
  done,
}: {
  template: BoardTemplate
  monitors: Monitor[]
  editable: boolean
  close: () => void
  done: (id: string) => void
}) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const [target, setTarget] = useState(''),
    [theme, setTheme] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const prompt = t('vw_dashTemplatePrompt', {
    id: template.id,
    target: target ? t('vw_dashTemplatePromptTarget', { target }) : '',
    theme: theme ? t('vw_dashTemplatePromptTheme', { theme }) : '',
  })
  return (
    <Modal title={t('vw_dashTemplateModalTitle', { title: templateTitle(template, t) })} close={close}>
      <div className="form-grid">
        <p className="muted small" style={{ margin: 0 }}>
          {templateDesc(template, t)}
        </p>
        <LayoutPreview layout={template.layout} />
        {template.targeted && monitors.length > 0 && (
          <label>
            {t('vw_dashTemplateScopeLabel')}
            <select value={target} onChange={(event) => setTarget(event.target.value)}>
              <option value="">{t('vw_dashTemplateAllMonitors')}</option>
              {monitors.map((item) => (
                <option key={item.id} value={item.id}>
                  {t('vw_dashTemplateOnlyMonitor', { name: item.name })}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t('vw_dashTemplateThemeLabel')}
          <select value={theme} onChange={(event) => setTheme(event.target.value)}>
            <option value="">{t('vw_dashTemplateThemeAuto')}</option>
            {Object.entries(themeNameKeys).map(([id, key]) => (
              <option key={id} value={id}>
                {t(key)}
              </option>
            ))}
          </select>
        </label>
        <ErrorNotice message={error} />
        {editable ? (
          <div className="modal-actions">
            <button className="button" onClick={close}>
              {t('cancel')}
            </button>
            <button
              className="button primary"
              disabled={busy}
              onClick={() => {
                const controller = new AbortController()
                pending.current?.abort()
                pending.current = controller
                setBusy(true)
                setError('')
                const body: Record<string, string> = { template: template.id }
                if (theme) body.theme = theme
                if (target) body.target = target
                void api
                  .request<{ id: string }>('/dashboards', {
                    method: 'POST',
                    body: JSON.stringify(body),
                    signal: controller.signal,
                  })
                  .then((result) => {
                    if (!controller.signal.aborted) done(result.id)
                  })
                  .catch((err: unknown) => {
                    if (!controller.signal.aborted)
                      setError(err instanceof Error ? err.message : t('vw_dashTemplateCreateFailed'))
                  })
                  .finally(() => {
                    if (!controller.signal.aborted) setBusy(false)
                  })
              }}
            >
              {busy ? t('vw_dashTemplateGenerating') : t('vw_dashTemplateGenerateBtn')}
            </button>
          </div>
        ) : (
          <AskAgent prompt={prompt} note={t('vw_dashTemplateReadOnlyNote')} />
        )}
      </div>
    </Modal>
  )
}

const rangeNameKeys: Record<string, MessageKey> = {
  '15m': 'vw_dashRange15m',
  '1h': 'vw_dashRange1h',
  '6h': 'vw_dashRange6h',
  '24h': 'vw_dashRange24h',
  '7d': 'vw_dashRange7d',
}

/* Sharing goes through the existing team feature; this explains where it lives and what it needs. */
function ShareDialog({
  id,
  title,
  html,
  close,
}: {
  id: string
  title: string
  html: boolean
  close: () => void
}) {
  const { scope } = useAppEnv()
  const { t } = useI18n()
  return (
    <Modal title={t('vw_dashShareModalTitle', { title })} close={close}>
      {html ? (
        <p>{t('vw_dashShareHtmlUnsupported')}</p>
      ) : (
        <>
          <p>{t('vw_dashShareIntro')}</p>
          <ol className="share-steps">
            <li>{t('vw_dashShareStep1')}</li>
            <li>{t('vw_dashShareStep2')}</li>
          </ol>
          {scope === 'admin' ? (
            <div className="modal-actions">
              <button className="button" onClick={close}>
                {t('cancel')}
              </button>
              <a className="button primary" href={'#/teams?share=' + encodeURIComponent(id)} onClick={close}>
                {t('vw_dashShareGoBtn')} <Icon name="arrow" size={16} />
              </a>
            </div>
          ) : (
            <AskAgent prompt={t('vw_dashShareAgentPrompt', { id })} note={t('vw_dashShareAdminNote')} />
          )}
        </>
      )}
    </Modal>
  )
}

function BoardPicker({ current }: { current: string }) {
  const { boards } = useAppNav()
  const { t } = useI18n()
  if (boards.length < 2 && boards.some((page) => page.id === current)) return null
  return (
    <label>
      <span className="sr-only">{t('vw_dashPickerSrLabel')}</span>
      <select
        value={current}
        onChange={(event) => {
          window.location.hash = '#/views/' + encodeURIComponent(event.target.value)
        }}
      >
        {!boards.some((page) => page.id === current) && (
          <option value={current} disabled>
            {t('vw_dashPickerDeleted')}
          </option>
        )}
        {boards.map((page) => (
          <option key={page.id} value={page.id}>
            {page.title}
            {page.error ? t('vw_dashPickerFileErrorSuffix') : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

const batchDashboardPanelsUnsupported = new WeakSet<API>()

type PanelState = { data?: Data; error: string; loading: boolean }

function parseBatchPanelResults(
  payload: unknown,
): { version?: string; map: Record<string, { data?: Data; error?: string }> } | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  const source =
    record.panels && typeof record.panels === 'object' && !Array.isArray(record.panels)
      ? (record.panels as Record<string, unknown>)
      : record.results && typeof record.results === 'object' && !Array.isArray(record.results)
        ? (record.results as Record<string, unknown>)
        : null
  if (!source) return null
  const map: Record<string, { data?: Data; error?: string }> = {}
  for (const [panelId, raw] of Object.entries(source)) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (typeof item.error === 'string' && item.error) {
      map[panelId] = { error: item.error }
    } else if (item.error && typeof item.error === 'object') {
      const errObj = item.error as Record<string, unknown>
      if (typeof errObj.message === 'string' && errObj.message) {
        map[panelId] = { error: errObj.message }
      }
    } else if (item.data && typeof item.data === 'object') {
      const dataObj = item.data as Record<string, unknown>
      if (Array.isArray(dataObj.columns) && Array.isArray(dataObj.rows)) {
        map[panelId] = { data: dataObj as unknown as Data }
      }
    } else if (Array.isArray(item.columns) && Array.isArray(item.rows)) {
      map[panelId] = { data: item as unknown as Data }
    }
  }
  return {
    version: typeof record.version === 'string' ? record.version : undefined,
    map,
  }
}

/* Coordinates polling across all declarative dashboard panels via one timer, one visibility listener, and batched fetch. */
function useDashboardPanels({
  api,
  page,
  definition,
  query,
  invalid,
  reload,
  refreshKey,
  paused,
}: {
  api: API
  page: string
  definition?: Definition
  query: string
  invalid: string
  reload: () => void
  refreshKey: number
  paused: boolean
}): Record<string, PanelState> {
  const { t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t
  const reloadRef = useRef(reload)
  reloadRef.current = reload
  const [pollTick, setPollTick] = useState(0)
  const [results, setResults] = useState<Record<string, PanelState>>({})

  const enabled = !!definition && !definition.html && !invalid
  const intervalMs = definition ? Math.min(2147483647, durationMillis(definition.refresh)) : 0
  useVisibleInterval(() => setPollTick((v) => v + 1), intervalMs, enabled && !paused)

  const panelsSig = useMemo(
    () =>
      definition && !definition.html
        ? definition.panels.map((p) => `${p.id}\0${p.error || ''}\0${p.query}`).join('\n')
        : '',
    [definition],
  )
  const panelsRef = useRef(definition?.panels || [])
  panelsRef.current = definition?.panels || []
  const version = definition?.version || ''

  useEffect(() => {
    if (!enabled) return
    const runnable = panelsRef.current.filter((panel) => !panel.error)
    if (!runnable.length) return
    const controller = new AbortController()
    const base = '/dashboards/' + encodeURIComponent(page)

    // Only show loading spinner for panels that do not have data yet (prevents background poll flicker).
    setResults((prev) => {
      let changed = false
      const next: Record<string, PanelState> = { ...prev }
      for (const panel of runnable) {
        const cur = next[panel.id]
        if (!cur || (!cur.data && !cur.loading)) {
          next[panel.id] = { data: cur?.data, error: '', loading: true }
          changed = true
        }
      }
      return changed ? next : prev
    })

    const applyUpdate = (updates: Record<string, { data?: Data; error?: string }>, panels = runnable): boolean => {
      if (controller.signal.aborted) return false
      let versionMismatch = false
      for (const item of Object.values(updates)) {
        if (item.data?.version && item.data.version !== version) {
          versionMismatch = true
          break
        }
      }
      if (versionMismatch) {
        reloadRef.current()
        return false
      }
      setResults((prev) => {
        const next: Record<string, PanelState> = { ...prev }
        for (const panel of panels) {
          const incoming = updates[panel.id]
          if (!incoming) continue
          const cur = prev[panel.id]
          if (incoming.error) {
            next[panel.id] = { data: cur?.data, error: incoming.error, loading: false }
          } else {
            next[panel.id] = { data: incoming.data ?? cur?.data, error: '', loading: false }
          }
        }
        return next
      })
      return true
    }

    const runIndividual = async (panels = runnable) => {
      if (panels.length === 0) return
      const settled = await Promise.allSettled(
        panels.map((panel) =>
          api
            .request<Data>(base + '/panels/' + encodeURIComponent(panel.id) + '/data?' + query, {
              signal: controller.signal,
            })
            .then((data) => ({ id: panel.id, data })),
        ),
      )
      if (controller.signal.aborted) return
      const updates: Record<string, { data?: Data; error?: string }> = {}
      settled.forEach((outcome, index) => {
        const panel = panels[index]
        if (outcome.status === 'fulfilled') {
          updates[panel.id] = { data: outcome.value.data }
        } else {
          const err = outcome.reason
          updates[panel.id] = {
            error: err instanceof Error ? err.message : tRef.current('vw_dashCardLoadFailed'),
          }
        }
      })
      applyUpdate(updates, panels)
    }

    const loadWave = async () => {
      if (!batchDashboardPanelsUnsupported.has(api) && runnable.length > 1) {
        try {
          const payload = await api.request<unknown>(base + '/panels/data?' + query, {
            method: 'POST',
            body: JSON.stringify({
              panels: runnable.map((panel) => panel.id),
            }),
            signal: controller.signal,
          })
          if (controller.signal.aborted) return
          const parsed = parseBatchPanelResults(payload)
          if (parsed) {
            if (parsed.version && parsed.version !== version) {
              reloadRef.current()
              return
            }
            if (!applyUpdate(parsed.map)) return
            // Partial batch responses must not leave omitted panels stuck in loading state.
            const missing = runnable.filter((panel) => !parsed.map[panel.id])
            if (missing.length > 0) {
              await runIndividual(missing)
            }
            return
          }
          batchDashboardPanelsUnsupported.add(api)
        } catch (err: unknown) {
          if (controller.signal.aborted) return
          if (err instanceof APIError && [400, 404, 405, 501].includes(err.status)) {
            batchDashboardPanelsUnsupported.add(api)
          }
        }
      }
      await runIndividual()
    }

    void loadWave()
    return () => controller.abort()
  }, [api, page, enabled, panelsSig, version, query, refreshKey, pollTick])

  return results
}

function DashboardView({ id }: { id: string }) {
  const { api, scope, refresh } = useAppEnv()
  const { data, dashboardChanges, status } = useAppLive()
  const { t } = useI18n()
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  const prevStatusRef = useRef(status)
  const [reconnectCount, setReconnectCount] = useState(0)
  useEffect(() => {
    const prev = prevStatusRef.current
    prevStatusRef.current = status
    if (prev === 'reconnecting' && status === 'connected') {
      setReconnectCount((count) => count + 1)
    }
  }, [status])
  const source = useResource(
    (signal) => api.request<Definition>('/dashboards/' + encodeURIComponent(id), { signal }),
    [api, id, dashboardChanges?.[id], revision, reconnectCount],
    id,
    { cacheKey: 'dashboard:' + id },
  )
  const definition = source.value
  const [range, setRange] = useState(''),
    [mode, setMode] = useState('relative'),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [collector, setCollector] = useState(''),
    [editing, setEditing] = useState(false),
    [sharing, setSharing] = useState(false),
    [removing, setRemoving] = useState(false),
    [deleting, setDeleting] = useState(false),
    [error, setError] = useState('')
  const effectiveRange = range || definition?.defaultRange || '1h'
  const usesCollector =
    !!definition?.html || !!definition?.panels.some((panel) => panel.parameters.includes('collector'))
  const request = useMemo(() => {
    const params = new URLSearchParams()
    if (mode === 'relative') params.set('range', effectiveRange)
    else {
      const start = new Date(from).getTime(),
        stop = new Date(to).getTime()
      if (!Number.isFinite(start) || !Number.isFinite(stop) || start >= stop)
        return { error: t('vw_dashInvalidFixedRange'), query: '' }
      params.set('from', String(start))
      params.set('to', String(stop))
    }
    if (usesCollector && collector) params.set('collector', collector)
    return { error: '', query: params.toString() }
  }, [mode, effectiveRange, from, to, collector, usesCollector, t])
  const query = request.query
  const htmlParams = useMemo<Record<string, unknown>>(
    () =>
      Object.fromEntries(
        [...new URLSearchParams(query)].map(([key, value]) => [
          key,
          key === 'from' || key === 'to' ? Number(value) : value,
        ]),
      ),
    [query],
  )
  const panelResults = useDashboardPanels({
    api,
    page: id,
    definition,
    query,
    invalid: request.error,
    reload,
    refreshKey: revision,
    paused: mode === 'fixed',
  })
  const picker = <BoardPicker current={id} />
  if (source.error && !definition)
    return (
      <div className="fade-in">
        <div className="board-head">
          <a className="back" href="#/views" aria-label={t('vw_dashBackToGalleryAria')}>
            <Icon name="arrow" size={17} />
          </a>
          <div className="board-tools">{picker}</div>
        </div>
        <ErrorNotice message={source.error} />
        <Empty title={t('vw_dashOpenFailedTitle')}>
          {t('vw_dashOpenFailedBefore')}
          <a href="#/views">{t('vw_dashBackToGalleryAria')}</a>
          {t('vw_dashOpenFailedAfter')}
        </Empty>
      </div>
    )
  if (!definition) return <div className="loading-state">{t('vw_dashLoading')}</div>
  const ranges = ['15m', '1h', '6h', '24h', '7d']
  if (!ranges.includes(definition.defaultRange)) ranges.unshift(definition.defaultRange)
  return (
    <div className="board-view fade-in" data-board-theme={definition.theme || undefined}>
      <div className="board-head">
        <a className="back" href="#/views" aria-label={t('vw_dashBackToGalleryAria')}>
          <Icon name="arrow" size={17} />
        </a>
        <span className="board-icon lg">
          <Icon name={boardIcon(definition.icon)} size={19} />
        </span>
        <div>
          <h1>{definition.title}</h1>
          <p>
            {definition.description ||
              (definition.html
                ? t('vw_dashCustomPage')
                : t('vw_dashCardCount', { count: definition.panels.length }))}
          </p>
        </div>
        <div className="board-tools">
          <span className="live-dot">
            <i />
            {t('vw_dashRefreshEvery', { interval: definition.refresh })}
          </span>
          {picker}
          <label>
            <span className="sr-only">{t('vw_sharedTeamsTimeMode')}</span>
            <select value={mode} onChange={(event) => setMode(event.target.value)}>
              <option value="relative">{t('vw_dashModeRelative')}</option>
              <option value="fixed">{t('vw_dashModeFixed')}</option>
            </select>
          </label>
          {mode === 'relative' ? (
            <label>
              <span className="sr-only">{t('vw_sharedTeamsTimeRange')}</span>
              <select value={effectiveRange} onChange={(event) => setRange(event.target.value)}>
                {ranges.map((value) => (
                  <option key={value} value={value}>
                    {t('vw_dashRecentRange', { range: rangeNameKeys[value] ? t(rangeNameKeys[value]) : value })}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <>
              <label>
                <span className="sr-only">{t('vw_sharedTeamsStartTime')}</span>
                <input type="datetime-local" value={from} onChange={(event) => setFrom(event.target.value)} />
              </label>
              <label>
                <span className="sr-only">{t('vw_sharedTeamsEndTime')}</span>
                <input type="datetime-local" value={to} onChange={(event) => setTo(event.target.value)} />
              </label>
            </>
          )}
          {usesCollector && (data?.collectors.length || 0) > 1 && (
            <label>
              <span className="sr-only">{t('vw_sharedTeamsHost')}</span>
              <select
                aria-label={t('vw_sharedTeamsHost')}
                value={collector}
                onChange={(event) => setCollector(event.target.value)}
              >
                <option value="">{t('vw_dashAllComputers')}</option>
                {data?.collectors.map((host) => (
                  <option key={host.id} value={host.id}>
                    {host.hostname || host.id}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="icon-button"
            title={t('vw_dashRefreshAria')}
            aria-label={t('vw_dashRefreshAria')}
            onClick={reload}
          >
            <Icon name="refresh" size={18} />
          </button>
          <button className="button small-button" onClick={() => setSharing(true)}>
            <Icon name="share" size={15} />
            {t('vw_dashShareBtn')}
          </button>
          <button className="button small-button" onClick={() => setEditing(true)}>
            <Icon name="sparkles" size={15} />
            {t('vw_dashEditPageBtn')}
          </button>
          {canConfigure(scope) && !definition.html && (
            <button
              className="icon-button"
              title={t('boardDelete')}
              aria-label={t('boardDelete')}
              onClick={() => setRemoving(true)}
            >
              <Icon name="trash" size={17} />
            </button>
          )}
        </div>
      </div>
      <ErrorNotice
        message={definition.error ? t('vw_dashFileErrorKeepLast', { error: definition.error }) : ''}
      />
      <ErrorNotice message={source.error} />
      <ErrorNotice message={error} />
      <ErrorNotice message={request.error} />
      {definition.html ? (
        !request.error && (
          <HTMLDashboard
            html={definition.html}
            version={definition.version}
            title={definition.title}
            refresh={definition.refresh}
            params={htmlParams}
            revision={revision}
          />
        )
      ) : (
        <div className="dashboard-grid">
          {definition.panels.map((panel) => (
            <LivePanel
              key={panel.id}
              panel={panel}
              state={panelResults[panel.id]}
              invalid={request.error}
            />
          ))}
        </div>
      )}
      <details className="dashboard-details">
        <summary>{t('vw_dashQueryDetails')}</summary>
        <p>{t('vw_dashFileVersion', { file: definition.file, version: definition.version })}</p>
        {definition.panels.map((panel) => (
          <div key={panel.id}>
            <strong>
              {t('vw_dashPanelTitleWithType', {
                title: panel.title,
                type: panelTypeName(panel.type, t),
              })}
            </strong>
            <pre>{panel.query}</pre>
          </div>
        ))}
      </details>
      {sharing && (
        <ShareDialog
          id={id}
          title={definition.title}
          html={!!definition.html}
          close={() => setSharing(false)}
        />
      )}
      {editing && (
        <Modal title={t('vw_dashEditModalTitle')} close={() => setEditing(false)}>
          <AskAgent prompt={t('vw_dashEditAgentPrompt', { id })} note={t('vw_dashEditAgentNote')} />
          <p className="muted small" style={{ marginTop: 14 }}>
            {t('vw_dashIdLabel')}
          </p>
          <CopyBox text={id} />
        </Modal>
      )}
      {removing && (
        <Modal title={t('boardDelete')} close={() => setRemoving(false)}>
          <p>
            {t('vw_dashDeleteConfirmBefore')}
            <strong>{definition.title}</strong>
            {t('vw_dashDeleteConfirmAfter')}
          </p>
          <div className="modal-actions">
            <button className="button" disabled={deleting} onClick={() => setRemoving(false)}>
              {t('cancel')}
            </button>
            <button
              className="button danger"
              disabled={deleting}
              onClick={() => {
                setDeleting(true)
                setError('')
                void api
                  .request('/dashboards/' + encodeURIComponent(id), { method: 'DELETE' })
                  .then(() => {
                    refresh()
                    window.location.hash = '#/views'
                  })
                  .catch((err: unknown) =>
                    setError(err instanceof Error ? err.message : t('vw_dashDeleteFailed')),
                  )
                  .finally(() => {
                    setDeleting(false)
                    setRemoving(false)
                  })
              }}
            >
              {deleting ? t('vw_dashDeleting') : t('delete')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function LivePanel({
  panel,
  state,
  invalid,
}: {
  panel: Definition['panels'][number]
  state?: PanelState
  invalid: string
}) {
  return (
    <DashboardPanel
      panel={panel}
      result={state?.data}
      params={state?.data?.params}
      loading={state?.loading ?? false}
      error={panel.error || invalid || state?.error || ''}
    />
  )
}
