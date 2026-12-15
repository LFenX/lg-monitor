/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Suspense, lazy, useState } from 'react'
import { useGate } from './access'
import { AgentCard } from './AgentCard'
import { BohemiaMark } from './bohemia'
import { DependencyMap, neighbourhood } from './DependencyMap'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { useAgentSetup } from './agent-setup'
import { Dialog } from './parts'
import { docPrompt, editDocPrompt, serviceDependencyPrompt } from './prompts'
import { RelationLine, RoleIcon, relationLabel, relationVerb, roleOf } from './roles'
import { sharedApiPrefix, useMonitorHref, useMonitors, useShared } from './shared'
import { useApp, useResource } from './state'
import type { Dependency, Monitor, MonitorDetail } from './types'

const DocView = lazy(() => import('./DocView'))

/* What this service uses and what uses it, as a small map and two plain lists. */
export function ServiceRelations({ detail }: { detail: MonitorDetail }) {
  const { guest } = useApp()
  const monitors = useMonitors()
  const shared = useShared()
  const { lang, t } = useI18n()
  const setup = useAgentSetup('all')
  const href = useMonitorHref()
  const [agentOpen, setAgentOpen] = useState(false)
  const monitor = detail.monitor
  const depends = monitor.depends || []
  const dependents = monitor.dependents || []
  if (!depends.length && !dependents.length) return null
  const all = monitors.some((item) => item.id === monitor.id)
    ? monitors.map((item) => (item.id === monitor.id ? monitor : item))
    : [monitor, ...monitors]
  const byID = new Map(all.map((item) => [item.id, item]))
  const list = (title: string, items: Dependency[], outward: boolean) =>
    items.length > 0 && (
      <div className="lm-deps-list">
        <h3>{title}</h3>
        <ul>
          {items.map((item) => {
            const other = byID.get(item.id)
            return (
              <li key={item.id}>
                <span className="relation" data-relation={item.relation}>
                  <RelationLine relation={item.relation} optional={item.optional} />
                  {outward ? relationVerb(item.relation, t) : relationLabel(item.relation, t)}
                  {item.optional && <em className="optional">{t('optional')}</em>}
                </span>
                {item.restrictedName ? (
                  <span aria-disabled="true" className="lm-muted">
                    {item.restrictedName} · {t('lanRestrictedService')}
                  </span>
                ) : (
                  <a href={href(item.id)}>
                    {other && <RoleIcon role={roleOf(other)} size={20} title="" />}
                    {other?.name || item.id}
                  </a>
                )}
                {item.note && <small>{item.note}</small>}
              </li>
            )
          })}
        </ul>
      </div>
    )
  return (
    <section className="lm-section" aria-label={t('serviceRelTitle')}>
      <header className="lm-doc-head">
        <div>
          <h2 className="lm-h2">{t('serviceRelTitle')}</h2>
          <small>{t('serviceRelHint')}</small>
        </div>
        {!shared && !guest && (
          <button
            type="button"
            className="lm-btn small agent-mini-trigger"
            aria-expanded={agentOpen}
            onClick={() => setAgentOpen((value) => !value)}
          >
            <BohemiaMark size={16} />
            {t('serviceDepsAgentEditBtn')}
          </button>
        )}
      </header>
      {agentOpen && !shared && !guest && (
        <div className="agent-inline-drawer">
          <AgentCard
            quiet
            status={false}
            title={t('serviceDepsAgentEditTitle', { name: monitor.name })}
            lead={t('serviceDepsAgentEditLead')}
            text={serviceDependencyPrompt(monitor, setup, lang)}
          />
        </div>
      )}
      <DependencyMap
        monitors={all}
        ids={neighbourhood(all, monitor.id)}
        focus={monitor.id}
        label={t('serviceRelMapLabel', { name: monitor.name })}
      />
      <div className="lm-deps">
        {list(t('serviceRelDependsOn'), depends, true)}
        {list(t('serviceRelUsedBy'), dependents, false)}
      </div>
    </section>
  )
}

function EditDoc({
  monitor,
  text,
  close,
}: {
  monitor: Monitor
  text: string
  close: (saved: boolean) => void
}) {
  const { api, monitors, refresh } = useApp()
  const { t } = useI18n()
  const [draft, setDraft] = useState(text),
    [preview, setPreview] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const save = (markdown: string) => {
    setBusy(true)
    setError('')
    api
      .request('/monitors/' + encodeURIComponent(monitor.id) + '/doc', {
        method: 'PUT',
        body: JSON.stringify({ markdown }),
      })
      .then(() => {
        refresh()
        close(true)
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : t('saveFailed')))
      .finally(() => setBusy(false))
  }
  return (
    <Dialog
      title={t('serviceDocDialogTitle', { name: monitor.name })}
      full
      close={() => close(false)}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          {text && (
            <button className="lm-btn danger" disabled={busy} onClick={() => save('')}>
              {t('serviceDocDeleteBtn')}
            </button>
          )}
          <button className="lm-btn" onClick={() => close(false)}>
            {t('cancel')}
          </button>
          <button className="lm-btn primary" disabled={busy} onClick={() => save(draft)}>
            {busy ? t('saving') : t('save')}
          </button>
        </>
      }
    >
      {/* Side by side on a wide window: write on the left, the finished page on the right as you type. */}
      <div className="lm-seg lm-doc-tabs" role="group" aria-label={t('serviceDocModeAria')}>
        <button aria-pressed={!preview} onClick={() => setPreview(false)}>
          <Glyph name="edit" size={15} />
          {t('edit')}
        </button>
        <button aria-pressed={preview} onClick={() => setPreview(true)}>
          <Glyph name="eye" size={15} />
          {t('serviceDocPreviewTab')}
        </button>
      </div>
      <div className="lm-doc-split" data-preview={preview || undefined}>
        <textarea
          className="lm-input lm-doc-editor"
          aria-label={t('serviceDocTextareaAria')}
          value={draft}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t('serviceDocPlaceholder', { name: monitor.name })}
        />
        <div className="lm-doc-preview" aria-label={t('serviceDocPreviewTab')}>
          <Suspense fallback={<p className="lm-muted">{t('serviceDocPreviewLoading')}</p>}>
            <DocView markdown={draft} monitors={monitors} focus={monitor.id} />
          </Suspense>
        </div>
      </div>
      <p className="lm-small lm-muted" style={{ margin: 0 }}>
        {t('serviceDocHelp')}
      </p>
    </Dialog>
  )
}

/* The service's document, when it has one; otherwise a quiet way to start one. */
export function ServiceDoc({ monitor }: { monitor: Monitor }) {
  const { api, guest, pulse, scope } = useApp()
  const monitors = useMonitors()
  const shared = useShared()
  const { lang, t } = useI18n()
  const gate = useGate()
  const setup = useAgentSetup('all')
  const [editing, setEditing] = useState(false)
  const [agentOpen, setAgentOpen] = useState(false)
  const [version, setVersion] = useState(0)
  const resource = useResource(
    (signal) =>
      monitor.hasDoc
        ? api.request<{ markdown: string }>(
            (shared ? sharedApiPrefix(shared) : '') + '/monitors/' + encodeURIComponent(monitor.id) + '/doc',
            { signal },
          )
        : Promise.resolve({ markdown: '' }),
    [pulse, monitor.hasDoc, version],
    (shared?.id || '') + '/' + monitor.id,
  )
  const text = resource.value?.markdown || ''
  const edit = () => gate('config', t('serviceDocEditAction'), () => setEditing(true))
  return (
    <section className="lm-section lm-doc-section" aria-label={t('serviceDocTitle')}>
      <header className="lm-doc-head">
        <div>
          <h2 className="lm-h2">{t('serviceDocTitle')}</h2>
          {!text && <small>{t('serviceDocEmptyHint')}</small>}
        </div>
        {!shared && (
          <div className="lm-doc-head-actions">
            {text && !guest && (
              <button
                type="button"
                className="lm-btn small agent-mini-trigger"
                aria-expanded={agentOpen}
                onClick={() => setAgentOpen((value) => !value)}
              >
                <BohemiaMark size={16} />
                {t('serviceDocAgentEditBtn')}
              </button>
            )}
            {(text || scope !== 'read') && (
              <button className="lm-btn small" onClick={edit}>
                <Glyph name={text ? 'edit' : 'plus'} size={15} />
                {text ? t('edit') : t('serviceDocWriteBtn')}
              </button>
            )}
          </div>
        )}
      </header>
      {text && agentOpen && !shared && !guest && (
        <div className="agent-inline-drawer">
          <AgentCard
            quiet
            status={false}
            title={t('serviceDocAgentEditTitle')}
            lead={t('serviceDocAgentEditLead')}
            text={editDocPrompt(monitor, setup, lang)}
          />
        </div>
      )}
      {text ? (
        <Suspense fallback={<p className="lm-muted">{t('serviceDocOpening')}</p>}>
          <DocView markdown={text} monitors={monitors} focus={monitor.id} />
        </Suspense>
      ) : resource.error ? (
        <div className="lm-note" data-tone="down">
          <span>{resource.error}</span>
          <button type="button" className="lm-btn small" onClick={resource.reload}>
            {t('retry')}
          </button>
        </div>
      ) : (
        !monitor.hasDoc &&
        (shared ? (
          <p className="lm-muted lm-small" style={{ margin: 0 }}>
            {t('serviceDocEmptyRemote', { owner: shared.ownerName })}
          </p>
        ) : (
          <AgentCard
            quiet
            status={false}
            title={t('serviceDocAgentTitle')}
            lead={t('serviceDocAgentLead')}
            text={docPrompt(monitor, setup, lang)}
          />
        ))
      )}
      {editing && (
        <EditDoc
          monitor={monitor}
          text={text}
          close={(saved) => {
            setEditing(false)
            if (saved) setVersion((value) => value + 1)
          }}
        />
      )}
    </section>
  )
}
