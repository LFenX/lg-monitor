/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import './notifications.css'
import { CardPreview } from './CardPreview'
import { useI18n } from './i18n'
import { useApp, useResource } from './state'
import { Empty, ErrorNotice, Panel } from './ui'
import type { Template } from './types'
import type { PreviewResult } from './templates'
import { ruleTemplatePatch } from './templates'
import { ReadOnlyNote } from './access'

export function TemplateLibrary() {
  const { api, version } = useApp()
  const { t } = useI18n()
  const [revision, setRevision] = useState(0)
  const resource = useResource(
    (signal) => api.request<Template[]>('/templates', { signal }),
    [api, version, revision],
  )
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
            <TemplateCard entry={entry} revision={revision} key={entry.id} />
          ))}
        </div>
      ) : (
        <Empty title={resource.loading ? t('st_tplLibLoading') : t('st_tplLibEmpty')} />
      )}
    </Panel>
  )
}

function TemplateCard({ entry, revision }: { entry: Template; revision: number }) {
  const { api } = useApp()
  const { t } = useI18n()
  const [preview, setPreview] = useState<PreviewResult[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setError('')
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
        if (!controller.signal.aborted) setPreview(value)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t('st_tplErrPreview'))
      })
    return () => controller.abort()
  }, [api, entry.id, revision, t])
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
  const { api, scope, version, refresh } = useApp()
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
  const { api, data, scope, version, refresh } = useApp()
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
