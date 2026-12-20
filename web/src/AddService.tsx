/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Glyph } from './glyphs'
import { type MessageKey, type Translate, useI18n } from './i18n'
import type { GlyphName } from './glyphs'
import { useGate } from './access'
import { AgentCard } from './AgentCard'
import { useAgentSetup } from './agent-setup'
import { Dialog } from './parts'
import { boardPrompt, childPrompt } from './prompts'
import { roleLabel, roles } from './roles'
import { useApp, useResource } from './state'
import { useToast } from './toast'
import type { ExploreItem, ExploreKind, ExploreResult, Role } from './types'

type Kind = 'port' | 'url' | 'service' | 'process' | 'task'
export type ParentOption = { id: string; name: string; depth: number }

const kinds: { id: Kind; labelKey: MessageKey; glyph: GlyphName; explore?: ExploreKind; helpKey: MessageKey }[] = [
  {
    id: 'port',
    labelKey: 'vw_addSvcKindPort',
    glyph: 'plug',
    explore: 'ports',
    helpKey: 'vw_addSvcKindPortHelp',
  },
  {
    id: 'url',
    labelKey: 'vw_addSvcKindUrl',
    glyph: 'globe',
    helpKey: 'vw_addSvcKindUrlHelp',
  },
  {
    id: 'service',
    labelKey: 'vw_addSvcKindService',
    glyph: 'service',
    explore: 'services',
    helpKey: 'vw_addSvcKindServiceHelp',
  },
  {
    id: 'process',
    labelKey: 'vw_addSvcKindProcess',
    glyph: 'process',
    explore: 'processes',
    helpKey: 'vw_addSvcKindProcessHelp',
  },
  {
    id: 'task',
    labelKey: 'vw_addSvcKindTask',
    glyph: 'task',
    explore: 'tasks',
    helpKey: 'vw_addSvcKindTaskHelp',
  },
]

function describe(item: ExploreItem, t: Translate): [string, string] {
  switch (item.kind) {
    case 'port':
      return [
        ':' + item.port + (item.process ? '  ' + item.process : ''),
        (item.address || '') +
          (item.services?.length
            ? t('vw_addSvcPortServicesSuffix', { names: item.services.join(t('vw_listSep')) })
            : ''),
      ]
    case 'service':
      return [
        item.displayName || item.name,
        item.name +
          ' · ' +
          (item.state === 'running'
            ? t('vw_exploreSvcRunning')
            : item.state === 'stopped'
              ? t('vw_exploreSvcStopped')
              : item.state || ''),
      ]
    case 'task':
      return [item.name, (item.task || '') + (item.result ? ' · ' + item.result : '')]
  }
  const memory = item.rss ? ' · ' + Math.round(item.rss / 1048576) + ' MB' : ''
  return [item.name, 'PID ' + item.pid + memory]
}

/*
 * Adding a service starts with the agent: send it one message and it asks what to monitor, finds it on this
 * computer and adds it. The same card sits in the dialog and on an empty board.
 */
export function AgentAdd({
  board,
  parent,
}: {
  board?: { id: string; name: string }
  parent?: { id: string; name: string }
}) {
  const { lang, t } = useI18n()
  const setup = useAgentSetup()
  const seen = (useApp().guide?.state.agentSeenAt || 0) > 0
  const fallbackName = t('defaultBoardName')
  const text = parent
    ? childPrompt(parent, setup, lang)
    : boardPrompt(board || { id: 'main', name: fallbackName }, setup, lang)
  const leadBase = parent
    ? t('addServiceAgentLeadChild', { name: parent.name })
    : t('addServiceAgentLeadBoard', { name: board?.name || fallbackName })
  return (
    <AgentCard
      art={false}
      title={parent ? t('addServiceAgentChildTitle', { name: parent.name }) : t('addServiceAgentTitle')}
      lead={leadBase + (seen ? '' : t('addServiceAgentSetupNote'))}
      text={text}
    />
  )
}

const ADD_MODE_KEY = 'lgmon-add-service-mode'

export function AddService({
  board,
  parents,
  parent = '',
  close,
  manual = false,
}: {
  board?: { id: string; name: string }
  parents: ParentOption[]
  parent?: string
  close: () => void
  manual?: boolean
}) {
  const { t } = useI18n()
  const [mode, setMode] = useState<'agent' | 'manual'>(() => {
    if (manual) return 'manual'
    try {
      return sessionStorage.getItem(ADD_MODE_KEY) === 'manual' ? 'manual' : 'agent'
    } catch {
      return 'agent'
    }
  })
  const gate = useGate()
  const switchMode = (next: 'agent' | 'manual') => {
    const commit = () => {
      setMode(next)
      try {
        sessionStorage.setItem(ADD_MODE_KEY, next)
      } catch {
        /* Ignore sessionStorage refusal. */
      }
    }
    if (next === 'manual') gate('config', t('boardManualAddAction'), commit)
    else commit()
  }
  const target = parents.find((item) => item.id === parent)
  const title = target ? t('vw_addSvcChildTitle') : t('addService')
  const switcher = (
    <div className="lm-seg" role="group" aria-label={t('vw_addSvcModeGroupAria')}>
      <button
        type="button"
        aria-pressed={mode === 'agent'}
        onClick={() => switchMode('agent')}
      >
        <Glyph name="agent" size={14} />
        {t('vw_addSvcModeAgent')}
      </button>
      <button
        type="button"
        aria-pressed={mode === 'manual'}
        onClick={() => switchMode('manual')}
      >
        <Glyph name="edit" size={14} />
        {t('boardManualCreate')}
      </button>
    </div>
  )
  if (mode === 'agent')
    return (
      <Dialog
        title={target ? t('vw_addSvcChildUnderTitle', { title, name: target.name }) : title}
        close={close}
        action={switcher}
      >
        <AgentAdd board={board} parent={target} />
      </Dialog>
    )
  return (
    <ManualAdd board={board} parents={parents} parent={parent} close={close} switcher={switcher} />
  )
}

function ManualAdd({
  board,
  parents,
  parent,
  close,
  switcher,
}: {
  board?: { id: string; name: string }
  parents: ParentOption[]
  parent: string
  close: () => void
  switcher: ReactNode
}) {
  const { api, guide, refresh } = useApp()
  const { t } = useI18n()
  const toast = useToast()
  const [kind, setKind] = useState<Kind>('port')
  const [query, setQuery] = useState(''),
    [search, setSearch] = useState('')
  const [picked, setPicked] = useState<ExploreItem>()
  const [customTarget, setCustomTarget] = useState('')
  const [url, setUrl] = useState('')
  const [name, setName] = useState(''),
    [named, setNamed] = useState(false)
  const [under, setUnder] = useState(parent)
  const [computer, setComputer] = useState('')
  const [severity, setSeverity] = useState<'critical' | 'warning' | 'info'>('critical')
  const [holdFor, setHoldFor] = useState('1m')
  const [role, setRole] = useState<Role | ''>('')
  const [description, setDescription] = useState('')
  const [entry, setEntry] = useState('')
  const [tagsRaw, setTagsRaw] = useState('')
  const [cmdline, setCmdline] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const spec = kinds.find((item) => item.id === kind)!
  const specLabel = t(spec.labelKey)
  const computers = guide?.collectors || []
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 250)
    return () => clearTimeout(timer)
  }, [query])
  const list = useResource(
    (signal) => {
      if (!spec.explore) return Promise.resolve(undefined)
      const params = new URLSearchParams({ kind: spec.explore, limit: '80' })
      if (search) params.set('q', search)
      if (computer) params.set('collector', computer)
      return api.request<ExploreResult>('/explore?' + params.toString(), { signal })
    },
    [kind, search, computer],
    kind + '|' + search + '|' + computer,
  )
  const choose = (next: Kind) => {
    setKind(next)
    setPicked(undefined)
    setCustomTarget('')
    setQuery('')
    setSearch('')
    setError('')
    if (!named) setName('')
  }
  const pick = (item: ExploreItem) => {
    setPicked(item)
    setCustomTarget('')
    setError('')
    if (!named) setName(item.suggest?.name || item.displayName || item.name)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmedName = name.trim()
    const body: Record<string, unknown> = { name: trimmedName }
    if (board) body.board = board.id
    if (under) body.parent = under
    if (computer) body.collector = computer
    const manualValue = customTarget.trim()
    if (kind === 'url') {
      const cleanedUrl = url.trim()
      if (!/^https?:\/\//i.test(cleanedUrl)) return setError(t('vw_addSvcErrUrlPrefix'))
      body.url = cleanedUrl
    } else if (picked?.suggest) {
      Object.assign(body, { ...picked.suggest, name: trimmedName })
    } else if (manualValue) {
      if (kind === 'port') {
        const cleaned = manualValue.replace(/^:/, '')
        const parsed = Number(cleaned)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
          return setError(t('vw_addSvcErrPortRange'))
        }
        body.port = parsed
      } else if (kind === 'service') {
        body.service = manualValue
      } else if (kind === 'process') {
        body.process = manualValue
      } else if (kind === 'task') {
        if (!manualValue.startsWith('\\')) return setError(t('vw_addSvcErrTaskPrefix'))
        body.task = manualValue
      }
    } else {
      return setError(t('vw_addSvcErrTargetRequired'))
    }
    if (!trimmedName) return setError(t('vw_addSvcErrNameRequired'))
    if (severity !== 'critical') body.severity = severity
    if (holdFor && holdFor !== '1m') body.for = holdFor
    if (role) body.role = role
    if (description.trim()) body.description = description.trim()
    if (entry.trim()) {
      if (!/^https?:\/\//i.test(entry.trim())) return setError(t('vw_addSvcErrEntryPrefix'))
      body.entry = entry.trim()
    }
    if (kind === 'process' && cmdline.trim()) body.cmdline = cmdline.trim()
    const tags = tagsRaw
      .split(/[,，\s]+/)
      .map((item) => item.trim())
      .filter(Boolean)
    if (tags.length) body.tags = tags
    setBusy(true)
    setError('')
    api
      .request('/monitors', { method: 'POST', body: JSON.stringify(body) })
      .then(() => {
        toast.success(t('vw_addSvcAddedToast', { name: trimmedName }))
        refresh()
        close()
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : t('vw_addSvcAddFailed')))
      .finally(() => setBusy(false))
  }
  const items = list.value?.items || []
  const customPlaceholder =
    kind === 'port'
      ? t('vw_addSvcPlaceholderPort')
      : kind === 'service'
        ? t('vw_addSvcPlaceholderService')
        : kind === 'task'
          ? t('vw_addSvcPlaceholderTask')
          : t('vw_addSvcPlaceholderProcess')
  const searchExample =
    kind === 'port'
      ? t('vw_addSvcSearchExamplePort')
      : kind === 'service'
        ? 'cloudflared'
        : kind === 'task'
          ? 'backup'
          : 'nginx'
  return (
    <Dialog
      title={under ? t('vw_addSvcChildTitle') : t('addService')}
      close={close}
      action={switcher}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close} type="button">
            {t('cancel')}
          </button>
          <button className="lm-btn primary" form="lm-add-service" disabled={busy}>
            {busy ? t('vw_addSvcAdding') : t('vw_addSvcAddBtn')}
          </button>
        </>
      }
    >
      <form id="lm-add-service" onSubmit={submit} style={{ display: 'grid', gap: 16 }}>
        <div className="lm-kinds" role="group" aria-label={t('vw_addSvcWhatGroupAria')}>
          {kinds.map((item) => (
            <button
              type="button"
              key={item.id}
              className="lm-kind"
              aria-pressed={kind === item.id}
              onClick={() => choose(item.id)}
            >
              <Glyph name={item.glyph} size={20} />
              {t(item.labelKey)}
            </button>
          ))}
        </div>
        <p className="lm-muted lm-small" style={{ margin: '-4px 0 0' }}>
          {t(spec.helpKey)}
        </p>
        {computers.length > 1 && spec.explore && (
          <label className="lm-field">
            {t('vw_addSvcWhichHost')}
            <select
              className="lm-input"
              value={computer}
              onChange={(event) => setComputer(event.target.value)}
            >
              <option value="">{t('vw_addSvcHostAuto')}</option>
              {computers.map((host) => (
                <option key={host.id} value={host.id}>
                  {host.hostname || host.id}
                  {host.online ? '' : t('vw_exploreHostOfflineSuffix')}
                </option>
              ))}
            </select>
          </label>
        )}
        {kind === 'url' ? (
          <label className="lm-field">
            {t('vw_addSvcKindUrl')}
            <input
              className="lm-input"
              type="url"
              required
              placeholder="https://example.com/health"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            <label className="lm-field">
              <span>{t('vw_addSvcDirectInputLabel', { label: specLabel })}</span>
              <input
                className="lm-input"
                type="text"
                inputMode={kind === 'port' ? 'numeric' : undefined}
                placeholder={customPlaceholder}
                value={customTarget}
                onChange={(event) => {
                  const val = event.target.value
                  setCustomTarget(val)
                  if (val.trim()) setPicked(undefined)
                  if (!named && val.trim()) {
                    setName(
                      kind === 'port'
                        ? t('vw_addSvcDefaultPortName', { port: val.trim().replace(/^:/, '') })
                        : val.trim(),
                    )
                  }
                }}
              />
            </label>
            <input
              className="lm-input"
              type="search"
              placeholder={t('vw_addSvcSearchPickPlaceholder', { label: specLabel, example: searchExample })}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t('vw_addSvcSearchAria', { label: specLabel })}
            />
            <div className="lm-pick" role="radiogroup" aria-label={t('vw_addSvcListAria', { label: specLabel })}>
              {list.error ? (
                <p className="lm-pick-empty">{list.error}</p>
              ) : !list.value && list.loading ? (
                <p className="lm-pick-empty">{t('vw_addSvcLoadingList', { label: specLabel })}</p>
              ) : items.length === 0 ? (
                <p className="lm-pick-empty">{list.value?.notes?.[0] || t('vw_addSvcEmptyList')}</p>
              ) : (
                items.map((item) => {
                  const [title, detail] = describe(item, t)
                  const taken = !!item.monitoredBy
                  const key =
                    item.kind +
                    ':' +
                    (item.task || item.name) +
                    ':' +
                    (item.port || '') +
                    ':' +
                    (item.pid || '')
                  return (
                    <label key={key} aria-disabled={taken || undefined}>
                      <input
                        type="radio"
                        name="pick"
                        disabled={taken}
                        checked={picked === item}
                        onChange={() => pick(item)}
                      />
                      <span className="name">
                        <strong>{title}</strong>
                        <small>{detail}</small>
                      </span>
                      <span className="tag">{taken ? t('vw_exploreMonitored') : ''}</span>
                    </label>
                  )
                })
              )}
            </div>
            {list.value?.notes?.length && items.length > 0 ? (
              <p className="lm-muted lm-small" style={{ margin: 0 }}>
                {list.value.notes.join(' ')}
              </p>
            ) : null}
          </div>
        )}
        <div className="lm-grid-2">
          <label className="lm-field">
            {t('vw_addSvcFieldName')}
            <input
              className="lm-input"
              required
              maxLength={80}
              placeholder={t('vw_addSvcFieldNamePlaceholder')}
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setNamed(true)
              }}
            />
          </label>
          <label className="lm-field">
            {t('vw_addSvcFieldParent')}
            <select className="lm-input" value={under} onChange={(event) => setUnder(event.target.value)}>
              <option value="">{t('vw_addSvcParentNone')}</option>
              {parents
                .filter((item) => item.depth < 2)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {'　'.repeat(item.depth) + item.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <details
          style={{
            border: '1px solid var(--line)',
            borderRadius: 10,
            padding: '8px 12px',
            background: 'var(--fill)',
          }}
        >
          <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: 'var(--text-2)' }}>
            {t('vw_addSvcAdvancedSummary')}
          </summary>
          <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
            <div className="lm-grid-2">
              <label className="lm-field">
                {t('vw_addSvcSeverityLabel')}
                <select
                  className="lm-input"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as 'critical' | 'warning' | 'info')}
                >
                  <option value="critical">{t('vw_addSvcSeverityCritical')}</option>
                  <option value="warning">{t('vw_addSvcSeverityWarning')}</option>
                  <option value="info">{t('vw_addSvcSeverityInfo')}</option>
                </select>
              </label>
              <label className="lm-field">
                {t('vw_addSvcHoldForLabel')}
                <select className="lm-input" value={holdFor} onChange={(e) => setHoldFor(e.target.value)}>
                  <option value="1m">{t('vw_addSvcHold1m')}</option>
                  <option value="2m">{t('vw_addSvcHold2m')}</option>
                  <option value="5m">{t('vw_addSvcHold5m')}</option>
                  <option value="10m">{t('vw_addSvcHold10m')}</option>
                  <option value="15m">{t('vw_addSvcHold15m')}</option>
                  <option value="30m">{t('vw_addSvcHold30m')}</option>
                </select>
              </label>
            </div>
            <div className="lm-grid-2">
              <label className="lm-field">
                {t('vw_addSvcRoleLabel')}
                <select className="lm-input" value={role} onChange={(e) => setRole(e.target.value as Role | '')}>
                  <option value="">{t('vw_addSvcRoleAuto')}</option>
                  {(Object.keys(roles) as Role[]).map((id) => (
                    <option key={id} value={id}>
                      {roleLabel(id, t)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="lm-field">
                {t('vw_addSvcTagsLabel')}
                <input
                  className="lm-input"
                  placeholder={t('vw_addSvcTagsPlaceholder')}
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                />
              </label>
            </div>
            <label className="lm-field">
              {t('vw_addSvcEntryLabel')}
              <input
                className="lm-input"
                type="url"
                placeholder="https://app.example.com"
                value={entry}
                onChange={(e) => setEntry(e.target.value)}
              />
            </label>
            {kind === 'process' && (
              <label className="lm-field">
                {t('vw_addSvcCmdlineLabel')}
                <input
                  className="lm-input"
                  placeholder={t('vw_addSvcCmdlinePlaceholder')}
                  value={cmdline}
                  onChange={(e) => setCmdline(e.target.value)}
                />
              </label>
            )}
            <label className="lm-field">
              {t('vw_addSvcDescLabel')}
              <input
                className="lm-input"
                maxLength={300}
                placeholder={t('vw_addSvcDescPlaceholder')}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </div>
        </details>
      </form>
    </Dialog>
  )
}
