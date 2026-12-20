/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { ReadOnlyNote } from './access'
import { useEffect, useRef, useState } from 'react'
import { APIError } from './api'
import { FeishuInspectionView, useFeishuReport } from './FeishuInspection'
import type { FeishuChat } from './FeishuInspection'
import { useApp, useResource } from './state'
import { Empty, ErrorNotice, Panel } from './ui'
import type { Notifier, Template } from './types'
import './notifications.css'
import { useAgentSetup } from './agent-setup'
import { feishuPrompt } from './prompts'
import { useI18n } from './i18n'
import { AgentCard } from './AgentCard'

type App = { id: string; appId: string; domain: string }
type Rule = { id: string; name?: string; severity?: string }
export type Confirmation = { ok: boolean; message: string }

export function FeishuSetup() {
  const { data } = useApp()
  const { lang, t } = useI18n()
  const [manual, setManual] = useState(false)
  const apps = data?.notifiers.feishuApps || []
  const setup = useAgentSetup('all')
  return (
    <>
      <div className="breadcrumbs">
        <a href="#/notifications">{t('paneNotifications')}</a>
        <span>/</span>
        <span>{t('feishuTitle')}</span>
      </div>
      <div className="page-heading">
        <div>
          <h1>{t('feishuTitle')}</h1>
          <p className="muted">{t('feishuLead')}</p>
        </div>
      </div>
      <AgentCard
        title={t('feishuAgentTitle')}
        lead={apps.length ? t('feishuAgentLeadHasApp') : t('feishuAgentLeadNoApp')}
        text={feishuPrompt(
          setup,
          apps.map((app) => app.id),
          lang,
        )}
      />
      <Panel title={t('st_feishuHumanTitle')}>
        <div className="form-body" role="region" aria-label={t('st_feishuHumanTitle')}>
          <ol className="numbered-guide">
            <li>{t('st_feishuHumanStep1')}</li>
            <li>{t('st_feishuHumanStep2')}</li>
            <li>{t('st_feishuHumanStep3')}</li>
            <li>{t('st_feishuHumanStep4')}</li>
          </ol>
          <div>
            <a className="button" href="https://open.feishu.cn/app" target="_blank" rel="noopener noreferrer">
              {t('st_feishuOpenFeishuConsole')}
            </a>
          </div>
          <p className="small muted">{t('st_feishuHumanFooter')}</p>
        </div>
      </Panel>
      <div className="form-body">
        <button className="button" aria-expanded={manual} onClick={() => setManual((value) => !value)}>
          {manual ? t('st_feishuManualCollapse') : t('st_feishuManualExpand')}
        </button>
      </div>
      {manual && <ManualFeishuSetup />}
    </>
  )
}

function ManualFeishuSetup() {
  const { api, data, scope, version, refresh } = useApp()
  const { t } = useI18n()
  const apps = data?.notifiers.feishuApps || []
  const [selected, setSelected] = useState(''),
    [created, setCreated] = useState<App>()
  const [newApp, setNewApp] = useState(false),
    [appId, setAppId] = useState(''),
    [secret, setSecret] = useState(''),
    [domain, setDomain] = useState('feishu')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [groups, setGroups] = useState<string[]>([])
  const action = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => action.current?.abort(), [])
  useEffect(() => {
    if (!selected && apps.length) setSelected(apps[0].id)
  }, [apps, selected])
  const current = apps.find((app) => app.id === selected) || (created?.id === selected ? created : undefined)
  const editable = scope === 'config' || scope === 'admin'
  const inspection = useFeishuReport(current?.id || '', editable && !newApp)
  const source = useResource(
    async (signal) => {
      const [rules, templates] = await Promise.all([
        api.request<{ rules?: Rule[] }>('/config/rules', { signal }),
        api.request<Template[]>('/templates', { signal }),
      ])
      return { rules: rules.rules || [], templates }
    },
    [api, version],
  )
  const chats = inspection.report?.steps.find((step) => step.step === 'chat')?.chats || []
  const ready = inspection.report?.steps.find((step) => step.step === 'chat')?.status === 'ok'
  const saveApp = async () => {
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError('')
    let id = 'default'
    for (let suffix = 2; apps.some((app) => app.id === id); suffix++) id = 'app-' + suffix
    try {
      const result = await api.request<Confirmation>('/feishu/apps', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ id, appId: appId.trim(), domain, secret }),
      })
      if (controller.signal.aborted) return
      if (!result.ok) {
        setError(result.message)
        return
      }
      setCreated({ id, appId: appId.trim(), domain })
      setSelected(id)
      setNewApp(false)
      setGroups([])
      refresh()
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t('st_feishuErrSaveApp'))
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false)
        setSecret('')
      }
    }
  }
  return (
    <>
      <Panel
        title={t('st_feishuStep1Title')}
        extra={
          <span className="setup-status">
            {error ? t('st_feishuStepError') : current && !newApp ? t('st_feishuStepOk') : t('st_feishuStepAction')}
          </span>
        }
      >
        <div className="form-body">
          {apps.length > 0 && (
            <label>
              {t('st_feishuUseExistingApp')}
              <select
                aria-label={t('st_feishuAppAria')}
                value={newApp ? '__new' : selected}
                onChange={(event) => {
                  setNewApp(event.target.value === '__new')
                  setSelected(event.target.value === '__new' ? '' : event.target.value)
                  setGroups([])
                }}
              >
                {apps.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.id}
                  </option>
                ))}
                <option value="__new">{t('st_feishuAddAnotherApp')}</option>
              </select>
            </label>
          )}
          {(!current || newApp) &&
            (scope === 'admin' ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void saveApp()
                }}
              >
                <ol className="numbered-guide">
                  <li>{t('st_feishuAppGuide1')}</li>
                  <li>{t('st_feishuAppGuide2')}</li>
                </ol>
                <a
                  className="button"
                  href={domain === 'lark' ? 'https://open.larksuite.com/app' : 'https://open.feishu.cn/app'}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('st_feishuOpenConsoleLink')}
                </a>
                <label>
                  {t('st_feishuPlatformLabel')}
                  <select value={domain} onChange={(event) => setDomain(event.target.value)} disabled={busy}>
                    <option value="feishu">{t('st_feishuPlatformFeishu')}</option>
                    <option value="lark">Lark</option>
                  </select>
                </label>
                <label>
                  App ID
                  <input
                    required
                    value={appId}
                    disabled={busy}
                    onChange={(event) => setAppId(event.target.value)}
                    autoComplete="off"
                  />
                </label>
                <label>
                  App Secret
                  <input
                    required
                    type="password"
                    value={secret}
                    disabled={busy}
                    onChange={(event) => setSecret(event.target.value)}
                    autoComplete="new-password"
                  />
                </label>
                <p className="small muted">{t('st_feishuSecretNote')}</p>
                <button className="button primary" disabled={busy || !appId.trim() || !secret}>
                  {busy ? t('st_feishuVerifyingBtn') : t('st_feishuVerifySaveBtn')}
                </button>
              </form>
            ) : (
              <>
                <ReadOnlyNote need="admin" what={t('st_feishuReadOnlyCreds')} />
                <p className="small muted">
                  {t('st_feishuCliHintPrefix')}
                  <code>lgmon feishu setup</code>
                  {t('st_feishuCliHintSuffix')}
                </p>
              </>
            ))}
          {current && !newApp && <p className="muted">{t('st_feishuCredsSavedMsg')}</p>}
          <ReadOnlyNote what={t('st_feishuReadOnlyInspect')} />
          <ErrorNotice message={error} />
        </div>
      </Panel>
      {current && !newApp && (
        <FeishuInspectionView
          app={current}
          enabled={editable}
          inspection={inspection}
          renderChats={(available, newChats) => (
            <ul className="discovered-chats">
              {available.map((chat) => (
                <li key={chat.id} className={newChats.has(chat.id) ? 'new-chat' : ''}>
                  <label className="chat-choice">
                    <input
                      type="checkbox"
                      checked={groups.includes(chat.id)}
                      onChange={(event) =>
                        setGroups((values) =>
                          event.target.checked ? [...values, chat.id] : values.filter((id) => id !== chat.id),
                        )
                      }
                    />
                    <span>
                      <strong>{chat.name || t('st_feishuUnnamedGroup')}</strong>
                      <small>
                        {chat.memberCount == null
                          ? t('st_feishuMembersUnknown')
                          : t('st_feishuMembersCount', { count: chat.memberCount })}
                      </small>
                    </span>
                  </label>
                  {newChats.has(chat.id) && <span className="soft-label">{t('st_feishuNewChatBadge')}</span>}
                </li>
              ))}
            </ul>
          )}
        />
      )}
      <Panel
        title={t('st_feishuStep5Title')}
        extra={
          <span className="setup-status">
            {current &&
            groups.length > 0 &&
            groups.every((id) =>
              data?.notifiers.notifiers?.some(
                (channel) =>
                  channel.type === 'feishu_app' && channel.app === current.id && channel.chatId === id,
              ),
            )
              ? t('st_feishuStepOk')
              : t('st_feishuStepAction')}
          </span>
        }
      >
        <ErrorNotice message={source.error} />
        {current && ready && editable && source.value ? (
          <div className="form-body">
            {groups.length === 0 && (
              <Empty title={t('st_feishuPickGroupEmptyTitle')}>{t('st_feishuPickGroupEmptyNote')}</Empty>
            )}
            {chats
              .filter((chat) => groups.includes(chat.id))
              .map((chat) => (
                <GroupSetup
                  key={current.id + ':' + chat.id}
                  app={current.id}
                  chat={chat}
                  templates={source.value!.templates}
                  rules={source.value!.rules}
                  existing={data?.notifiers.notifiers?.find(
                    (channel) =>
                      channel.type === 'feishu_app' &&
                      channel.app === current.id &&
                      channel.chatId === chat.id,
                  )}
                />
              ))}
          </div>
        ) : (
          <Empty title={t('st_feishuFinishPrevSteps')} />
        )}
      </Panel>
    </>
  )
}

function GroupSetup({
  app,
  chat,
  templates,
  rules,
  existing,
}: {
  app: string
  chat: FeishuChat
  templates: Template[]
  rules: Rule[]
  existing?: Notifier
}) {
  const { api, refresh } = useApp()
  const { t } = useI18n()
  const initialPolicy = existing?.filter
    ? existing.filter.tags?.length || existing.filter.collectors?.length
      ? 'keep'
      : existing.filter.severity?.length === 1 && existing.filter.severity[0] === 'critical'
        ? 'critical'
        : existing.filter.severity?.length === 2 &&
            ['critical', 'warning'].every((s) => existing.filter!.severity!.includes(s))
          ? 'warning'
          : existing.filter.severity?.length
            ? 'keep'
            : 'all'
    : 'all'
  const [template, setTemplate] = useState(existing?.template || 'standard'),
    [policy, setPolicy] = useState(initialPolicy)
  const [selected, setSelected] = useState(rules.map((rule) => rule.id))
  const [receipt, setReceipt] = useState(false),
    [missed, setMissed] = useState(false),
    [done, setDone] = useState(false),
    [partial, setPartial] = useState(false)
  const [busy, setBusy] = useState(''),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [cooldown, setCooldown] = useState(0)
  const action = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => action.current?.abort(), [])
  useEffect(() => {
    if (!cooldown) return
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000)
    return () => clearTimeout(timer)
  }, [cooldown])
  const incompatible = rules.filter(
    (rule) =>
      selected.includes(rule.id) &&
      (policy === 'critical'
        ? rule.severity !== 'critical'
        : policy === 'warning'
          ? !['critical', 'warning'].includes(rule.severity || '')
          : false),
  )
  const send = async () => {
    const controller = new AbortController()
    action.current = controller
    setBusy('send')
    setReceipt(false)
    setMissed(false)
    setMessage('')
    setError('')
    try {
      const result = await api.request<Confirmation>('/feishu/test', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ app, chatId: chat.id, template, state: 'firing' }),
      })
      if (controller.signal.aborted) return
      setMessage(result.message)
      setReceipt(result.ok)
      setCooldown(10)
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : t('st_feishuErrTestSend'))
        if (err instanceof APIError && err.status === 429) setCooldown(10)
      }
    } finally {
      if (!controller.signal.aborted) setBusy('')
    }
  }
  const save = async () => {
    if (!receipt) return
    const controller = new AbortController()
    action.current = controller
    setBusy('save')
    setError('')
    const filter =
      policy === 'keep'
        ? undefined
        : policy === 'critical'
          ? { severity: ['critical'] }
          : policy === 'warning'
            ? { severity: ['critical', 'warning'] }
            : existing?.filter
              ? {}
              : undefined
    try {
      const result = await api.request<Confirmation>('/feishu/notifiers', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ app, chatId: chat.id, template, filter, rules: selected }),
      })
      if (controller.signal.aborted) return
      setMessage(result.message)
      setPartial(!result.ok)
      setDone(true)
      setReceipt(false)
      refresh()
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t('st_feishuErrSaveGroup'))
    } finally {
      if (!controller.signal.aborted) setBusy('')
    }
  }
  return (
    <section className="group-setup" aria-label={t('st_feishuGroupSettingsAria', { name: chat.name })}>
      <h3>{chat.name}</h3>
      {error && <span className="setup-status setup-status-error">{t('st_feishuStepError')}</span>}
      {done ? (
        <>
          <p className={partial ? 'notice' : 'notice notice-success'} role="status">
            {message}
          </p>
          <a className="button" href={partial ? '#/notifications/rules' : '#/notifications'}>
            {partial ? t('st_feishuGoToRules') : t('st_feishuViewChannels')}
          </a>
          <button
            className="button"
            onClick={() => {
              setDone(false)
              setMessage('')
            }}
          >
            {t('st_feishuContinueEdit')}
          </button>
        </>
      ) : (
        <>
          <label>
            {t('st_feishuDefaultTemplate')}
            <select
              value={template}
              disabled={!!busy}
              onChange={(event) => {
                setTemplate(event.target.value)
                setReceipt(false)
                setMissed(false)
                setMessage('')
              }}
            >
              {templates.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name || item.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('st_feishuAlertScope')}
            <select value={policy} disabled={!!busy} onChange={(event) => setPolicy(event.target.value)}>
              {initialPolicy === 'keep' && <option value="keep">{t('st_feishuPolicyKeep')}</option>}
              <option value="all">{t('st_feishuPolicyAll')}</option>
              <option value="critical">{t('st_feishuPolicyCritical')}</option>
              <option value="warning">{t('st_feishuPolicyWarning')}</option>
            </select>
          </label>
          <fieldset className="form-section">
            <legend>{t('st_feishuAttachRulesLegend')}</legend>
            {rules.length ? (
              rules.map((rule) => (
                <label className="chat-choice" key={rule.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(rule.id)}
                    disabled={!!busy}
                    onChange={(event) =>
                      setSelected((ids) =>
                        event.target.checked ? [...ids, rule.id] : ids.filter((id) => id !== rule.id),
                      )
                    }
                  />
                  {rule.name || rule.id}
                </label>
              ))
            ) : (
              <p className="small muted">{t('st_feishuNoRulesNote')}</p>
            )}
          </fieldset>
          {!!incompatible.length && (
            <p className="notice">
              {t('st_feishuIncompatibleRules', {
                rules: incompatible.map((rule) => rule.name || rule.id).join(t('st_listSep')),
              })}
            </p>
          )}
          <ErrorNotice message={error} />
          {message && (
            <p className="notice" role="status">
              {message}
            </p>
          )}
          <button className="button primary" disabled={!!busy || cooldown > 0} onClick={() => void send()}>
            {busy === 'send'
              ? t('st_sending')
              : cooldown
                ? t('st_resendCooldown', { seconds: cooldown })
                : t('st_feishuSendTestCardBtn')}
          </button>
          {receipt && (
            <div className="receipt-confirmation">
              <p>
                <strong>{t('st_feishuReceivedQuestion')}</strong>
              </p>
              <button
                className="button primary"
                disabled={!!busy || !!incompatible.length}
                onClick={() => void save()}
              >
                {busy === 'save' ? t('st_caSaving') : t('st_feishuReceivedSaveBtn')}
              </button>
              <button
                className="button"
                disabled={!!busy}
                onClick={() => {
                  setReceipt(false)
                  setMissed(true)
                }}
              >
                {t('st_feishuNotReceivedBtn')}
              </button>
            </div>
          )}
          {missed && (
            <div className="notice">
              <p>{t('st_feishuMissedTitle')}</p>
              <ol className="numbered-guide">
                <li>{t('st_feishuMissed1')}</li>
                <li>{t('st_feishuMissed2')}</li>
                <li>{t('st_feishuMissed3')}</li>
              </ol>
              <p>{t('st_feishuMissedFooter')}</p>
            </div>
          )}
        </>
      )}
    </section>
  )
}
