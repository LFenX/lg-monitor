/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import './notifications.css'
import { APIError } from './api'
import type { API } from './api'
import { CardPreview } from './CardPreview'
import { useI18n } from './i18n'
import { useAppEnv, useAppLive, useResource } from './state'
import { Empty, ErrorNotice, Panel } from './ui'
import type { Template } from './types'
import type { PreviewResult } from './templates'
import { ruleTemplatePatch } from './templates'
import { ReadOnlyNote } from './access'

const batchPreviewsUnsupported = new WeakSet<API>()

type BatchPreviewEntry = { previews?: PreviewResult[]; error?: string }

function parseBatchEntry(raw: unknown): BatchPreviewEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  if (Array.isArray(raw)) {
    const list = raw.filter((item): item is PreviewResult => !!item && typeof item === 'object' && 'card' in item)
    return list.length ? { previews: list } : undefined
  }
  const obj = raw as {
    firing?: PreviewResult
    resolved?: PreviewResult
    previews?: PreviewResult[]
    error?: unknown
  }
  if (typeof obj.error === 'string' && obj.error) return { error: obj.error }
  if (Array.isArray(obj.previews) && obj.previews.length) return { previews: obj.previews }
  if (obj.firing && obj.resolved) return { previews: [obj.firing, obj.resolved] }
  return undefined
}

function parseBatchPreviews(payload: unknown): Record<string, BatchPreviewEntry> | null {
  if (!payload || typeof payload !== 'object') return null
  const out: Record<string, BatchPreviewEntry> = {}
  const record = payload as Record<string, unknown>
  if (Array.isArray(record.items)) {
    for (const item of record.items) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.id !== 'string' || !row.id) continue
      const parsed = parseBatchEntry(row)
      if (parsed) out[row.id] = parsed
    }
    return Object.keys(out).length ? out : null
  }
  const source =
    record.previews && typeof record.previews === 'object' && !Array.isArray(record.previews)
      ? (record.previews as Record<string, unknown>)
      : record
  for (const [id, raw] of Object.entries(source)) {
    const parsed = parseBatchEntry(raw)
    if (parsed) out[id] = parsed
  }
  return Object.keys(out).length ? out : null
}

export function TemplateLibrary() {
  const { api } = useAppEnv()
  const { version } = useAppLive()
  const { t } = useI18n()
  const [revision, setRevision] = useState(0)
  const resource = useResource(
    (signal) => api.request<Template[]>('/templates', { signal }),
    [api, version, revision],
    'templates',
    { cacheKey: 'templates' },
  )
  const idsKey = (resource.value || []).map((entry) => entry.id).join(',')
  const [batchState, setBatchState] = useState<{
    mode: 'pending' | 'ready' | 'fallback'
    map: Record<string, BatchPreviewEntry>
  }>(() => ({ mode: batchPreviewsUnsupported.has(api) ? 'fallback' : 'pending', map: {} }))

  useEffect(() => {
    if (!idsKey) return
    if (batchPreviewsUnsupported.has(api)) {
      setBatchState({ mode: 'fallback', map: {} })
      return
    }
    const controller = new AbortController()
    const ids = idsKey.split(',')
    setBatchState((prev) => (prev.mode === 'ready' ? prev : { mode: 'pending', map: {} }))
    api
      .request<unknown>('/templates/previews', {
        method: 'POST',
        body: JSON.stringify({ ids, states: ['firing', 'resolved'] }),
        signal: controller.signal,
      })
      .then((payload) => {
        if (controller.signal.aborted) return
        const parsed = parseBatchPreviews(payload)
        if (parsed) {
          setBatchState({ mode: 'ready', map: parsed })
        } else {
          batchPreviewsUnsupported.add(api)
          setBatchState({ mode: 'fallback', map: {} })
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof APIError && [400, 404, 405, 501].includes(err.status)) {
          batchPreviewsUnsupported.add(api)
        }
        setBatchState({ mode: 'fallback', map: {} })
      })
    return () => controller.abort()
  }, [api, idsKey, revision])

  return (
    <Panel
      title={t('st_tplLibTitle')}
      className="template-library"
      extra={
        <div className="inline">
          <button className="button" onClick={() => setRevision((value) => value + 1)}>
            {t('st_tplLibRefresh')}
          </button>
          <a className="button primary" href="#/notifications/templates/new">
            {t('st_tplLibNew')}
          </a>
        </div>
      }
    >
      <ErrorNotice message={resource.error} />
      {resource.value?.length ? (
        <div className="preview-library">
          {resource.value.map((entry) => (
            <TemplateCard
              entry={entry}
              revision={revision}
              batchMode={batchState.mode}
              prefetched={batchState.map[entry.id]}
              key={entry.id}
            />
          ))}
        </div>
      ) : (
        <Empty title={resource.loading ? t('st_tplLibLoading') : t('st_tplLibEmpty')} />
      )}
    </Panel>
  )
}

function TemplateCard({
  entry,
  revision,
  batchMode,
  prefetched,
}: {
  entry: Template
  revision: number
  batchMode: 'pending' | 'ready' | 'fallback'
  prefetched?: BatchPreviewEntry
}) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t
  const [fallbackPreview, setFallbackPreview] = useState<PreviewResult[]>()
  const [fallbackError, setFallbackError] = useState('')
  const needsFallback = batchMode === 'fallback' || (batchMode === 'ready' && !prefetched)

  useEffect(() => {
    if (!needsFallback) return
    const controller = new AbortController()
    setFallbackError('')
    Promise.all(
      ['firing', 'resolved'].map((state) =>
        api.request<PreviewResult>('/templates/' + encodeURIComponent(entry.id) + '/preview', {
          method: 'POST',
          body: JSON.stringify({ state }),
          signal: controller.signal,
        }),
      ),
    )
      .then((value) => {
        if (!controller.signal.aborted) setFallbackPreview(value)
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setFallbackError(err instanceof Error ? err.message : tRef.current('st_tplErrPreview'))
      })
    return () => controller.abort()
  }, [api, entry.id, revision, needsFallback])

  const preview = prefetched?.previews ?? fallbackPreview
  const error = prefetched?.error ?? fallbackError
  return (
    <article className="template-card">
      <div className="template-card-heading">
        <div>
          <h3>{entry.name || entry.id}</h3>
          <span className="soft-label small">
            {entry.preset ? t('st_tplBadgePreset') : t('st_tplBadgeCustom')}
          </span>
        </div>
        <a className="button" href={'#/notifications/templates/' + encodeURIComponent(entry.id)}>
          {entry.preset ? t('st_tplCustomizeBtn') : t('st_tplEditBtn')}
        </a>
      </div>
      <ErrorNotice message={error} />
      {preview ? (
        <div className="preview-pair">
          {preview.map((value, index) => (
            <div key={index}>
              <p className="preview-state">{index ? t('st_stateResolved') : t('st_stateFiring')}</p>
              {value.warning && <p className="notice small">{value.warning}</p>}
              <CardPreview
                card={value.card}
                label={t(index ? 'st_tplPreviewResolvedLabel' : 'st_tplPreviewFiringLabel', {
                  name: entry.name || entry.id,
                })}
              />
            </div>
          ))}
        </div>
      ) : (
        !error && (
          <p className="muted preview-loading" role="status">
            {t('st_tplPreviewLoading')}
          </p>
        )
      )}
    </article>
  )
}

export function RuleTemplates() {
  const { api, scope, refresh } = useAppEnv()
  const { version } = useAppLive()
  const { t } = useI18n()
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [success, setSuccess] = useState('')
  const resource = useResource(
    async (signal) => {
      const [rules, templates] = await Promise.all([
        api.request<{ rules?: Record<string, unknown>[] }>('/config/rules', { signal }),
        api.request<Template[]>('/templates', { signal }),
      ])
      return { rules: rules.rules || [], templates }
    },
    [api, version],
  )
  const editable = scope === 'config' || scope === 'admin'
  const save = async (id: string, template: string) => {
    setBusy(id)
    setError('')
    setSuccess('')
    try {
      const current = await api.request<{ rules?: Record<string, unknown>[] }>('/config/rules')
      await api.request('/config/rules', {
        method: 'PUT',
        body: JSON.stringify({
          rules: ruleTemplatePatch(current.rules || [], id, template, t),
        }),
      })
      setSuccess(t('st_tplRuleSaved'))
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('st_tplRuleSaveErr'))
    } finally {
      setBusy('')
    }
  }
  return (
    <Panel
      title={t('st_tplRuleTemplatesTitle')}
      extra={!editable && <span className="small muted">{t('st_tplReadOnlyTag')}</span>}
    >
      <ErrorNotice message={error || resource.error} />
      {success && (
        <p className="notice notice-success" role="status">
          {success}
        </p>
      )}
      {resource.value?.rules.length ? (
        <div className="rule-template-list">
          {resource.value.rules.map((rule) => (
            <label key={String(rule.id)}>
              <span>
                <strong>{String(rule.name || rule.id)}</strong>
                <span className="small muted">{String(rule.id)}</span>
              </span>
              <select
                aria-label={t('st_tplRuleSelectAria', { name: String(rule.name || rule.id) })}
                value={String(rule.template || '')}
                disabled={!editable || !!busy}
                onChange={(event) => void save(String(rule.id), event.target.value)}
              >
                <option value="">{t('st_tplFollowGroupDefault')}</option>
                {resource.value!.templates.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name || item.id}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      ) : (
        <Empty title={resource.loading ? t('st_tplRulesLoading') : t('st_tplRulesEmpty')} />
      )}
    </Panel>
  )
}

export function RuleNotifications() {
  const { api, scope, refresh } = useAppEnv()
  const { data, version } = useAppLive()
  const { t } = useI18n()
  const editable = scope === 'config' || scope === 'admin'
  const source = useResource(
    (signal) => api.request<{ rules?: Record<string, unknown>[] }>('/config/rules', { signal }),
    [api, version],
  )
  const [selected, setSelected] = useState<Record<string, string[]>>({}),
    [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [success, setSuccess] = useState('')
  const channels = data?.notifiers.notifiers || []
  const save = async (id: string) => {
    setBusy(id)
    setError('')
    setSuccess('')
    try {
      const current = await api.request<{ rules?: Record<string, unknown>[] }>('/config/rules')
      if (!current.rules?.some((rule) => rule.id === id)) throw new Error(t('st_tplRuleNotFound'))
      await api.request('/config/rules', {
        method: 'PUT',
        body: JSON.stringify({
          ...current,
          rules: current.rules.map((rule) => (rule.id === id ? { ...rule, notify: selected[id] } : rule)),
        }),
      })
      setSuccess(t('st_tplRuleNotifSaved'))
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('st_tplRuleNotifSaveErr'))
    } finally {
      setBusy('')
    }
  }
  return (
    <>
      <div className="breadcrumbs">
        <a href="#/notifications">{t('st_tplBreadNotif')}</a>
        <span>/</span>
        <span>{t('st_tplRuleNotifTitle')}</span>
      </div>
      <div className="page-heading">
        <div>
          <h1>{t('st_tplRuleNotifTitle')}</h1>
          <p className="muted">{t('st_tplRuleNotifLead')}</p>
        </div>
      </div>
      <Panel title={t('st_tplChannelsTitle')}>
        <div className="form-body">
          <ErrorNotice message={error || source.error} />
          {success && (
            <p role="status" className="notice notice-success">
              {success}
            </p>
          )}
          <ReadOnlyNote what={t('st_tplReadOnlyRuleTpl')} />
          {source.value?.rules?.length ? (
            source.value.rules.map((rule) => {
              const id = String(rule.id),
                recipients = selected[id] || (Array.isArray(rule.notify) ? (rule.notify as string[]) : [])
              return (
                <section className="group-setup" key={id}>
                  <h3>{String(rule.name || rule.id)}</h3>
                  {channels.map((channel) => (
                    <label className="chat-choice" key={channel.id}>
                      <input
                        type="checkbox"
                        checked={recipients.includes(channel.id)}
                        disabled={!editable || !!busy}
                        onChange={(event) =>
                          setSelected((values) => ({
                            ...values,
                            [id]: event.target.checked
                              ? [...recipients, channel.id]
                              : recipients.filter((value) => value !== channel.id),
                          }))
                        }
                      />
                      {channel.chatName || channel.id}
                    </label>
                  ))}
                  <p className="small muted">{t('st_tplRuleScopeHint')}</p>
                  <button
                    className="button primary"
                    disabled={!editable || !!busy || !selected[id]}
                    onClick={() => void save(id)}
                  >
                    {busy === id ? t('st_caSaving') : t('st_tplSaveChannelsBtn')}
                  </button>
                </section>
              )
            })
          ) : (
            <Empty title={source.loading ? t('st_tplRulesLoading') : t('st_tplRulesEmpty')} />
          )}
        </div>
      </Panel>
      <RuleTemplates />
    </>
  )
}
