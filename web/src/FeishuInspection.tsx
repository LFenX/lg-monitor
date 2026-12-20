/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { safeLink } from './CardPreview'
import { useI18n } from './i18n'
import { useApp } from './state'
import { Empty, ErrorNotice, Panel } from './ui'
import './notifications.css'

export type FeishuChat = { id: string; name: string; memberCount: number | null }
type Permission = { name: string; description: string; required: boolean; granted: boolean }
export type FeishuStep = {
  step: string
  status: string
  message: string
  url?: string
  permissions?: Permission[]
  chats?: FeishuChat[]
}
export type FeishuReport = { steps: FeishuStep[]; botName?: string }

export function officialFeishuURL(value?: string) {
  const link = safeLink(value)
  if (!link) return
  const url = new URL(link)
  if (url.protocol === 'https:' && ['open.feishu.cn', 'open.larksuite.com'].includes(url.hostname))
    return link
}

export function useFeishuReport(app: string, enabled: boolean) {
  const { api } = useApp()
  const { t } = useI18n()
  const [report, setReport] = useState<FeishuReport>(),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false)
  const [revision, setRevision] = useState(0),
    [newChats, setNewChats] = useState(new Set<string>())
  const known = useRef<{ app: string; ids?: Set<string> }>({ app: '' })
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    if (known.current.app !== app) {
      known.current = { app }
      setNewChats(new Set())
      setReport(undefined)
    }
    if (!app || !enabled) {
      setLoading(false)
      return
    }
    const load = async () => {
      setLoading(true)
      try {
        const result = await api.request<FeishuReport>('/feishu/check?app=' + encodeURIComponent(app), {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        const chatStep = result.steps.find((step) => step.step === 'chat')
        if (chatStep?.status === 'ok' || chatStep?.status === 'action_required') {
          const ids = new Set((chatStep.chats || []).map((chat) => chat.id)),
            previous = known.current.ids
          if (previous)
            setNewChats(
              (current) =>
                new Set(
                  [...current].filter((id) => ids.has(id)).concat([...ids].filter((id) => !previous.has(id))),
                ),
            )
          known.current.ids = ids
        }
        setReport(result)
        setError('')
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t('st_feishuErrStatus'))
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
          timer = setTimeout(() => void load(), 5000)
        }
      }
    }
    void load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [api, app, enabled, revision])
  return { report, error, loading, newChats, refresh: () => setRevision((value) => value + 1) }
}

function StepStatus({ step }: { step?: FeishuStep }) {
  const { t } = useI18n()
  const label =
    step?.status === 'ok'
      ? t('st_feishuStepOk')
      : step?.status === 'error'
        ? t('st_feishuStepError')
        : step?.status === 'action_required'
          ? t('st_feishuStepAction')
          : t('st_feishuStepChecking')
  return <span className={'setup-status setup-status-' + (step?.status || 'loading')}>{label}</span>
}

export function FeishuInspection({
  app,
  enabled,
}: {
  app: { id: string; domain: string }
  enabled: boolean
}) {
  const inspection = useFeishuReport(app.id, enabled)
  return <FeishuInspectionView app={app} enabled={enabled} inspection={inspection} />
}

export function FeishuInspectionView({
  app,
  enabled,
  inspection,
  renderChats,
}: {
  app: { id: string; domain: string }
  enabled: boolean
  inspection: ReturnType<typeof useFeishuReport>
  renderChats?: (chats: FeishuChat[], newChats: Set<string>) => ReactNode
}) {
  const { t } = useI18n()
  const { report, error, loading, newChats, refresh } = inspection
  const step = (name: string) => report?.steps.find((item) => item.step === name)
  const bot = step('bot'),
    permissions = step('permissions'),
    chat = step('chat')
  const credentialsFailed = report && step('credentials')?.status !== 'ok'
  const developerURL = app.domain === 'lark' ? 'https://open.larksuite.com/app' : 'https://open.feishu.cn/app'
  const applyURL = officialFeishuURL(permissions?.url)
  const chats = chat?.chats || []
  return (
    <div className="setup-inspection">
      <ErrorNotice message={error} />
      <ErrorNotice message={credentialsFailed ? t('st_feishuCredsFailed') : ''} />
      <div className="inspection-toolbar">
        <span className="small muted">{enabled ? t('st_feishuAutoCheckHint') : t('st_feishuNeedTokenHint')}</span>
        <button className="button" disabled={!enabled || loading} onClick={refresh}>
          {loading ? t('st_feishuCheckingBtn') : t('st_feishuRecheckBtn')}
        </button>
      </div>
      {enabled && !credentialsFailed && (
        <Panel title={t('st_feishuStep2Title')} extra={<StepStatus step={bot} />}>
          <div className="form-body">
            {bot?.status === 'ok' ? (
              <p>
                {t('st_feishuBotEnabledPrefix')}
                <strong>{report?.botName || t('st_feishuAppBotFallback')}</strong>
              </p>
            ) : (
              <>
                <ol className="numbered-guide">
                  <li>{t('st_feishuBotGuide1')}</li>
                  <li>{t('st_feishuBotGuide2')}</li>
                </ol>
                <a
                  className="button primary"
                  href={officialFeishuURL(bot?.url) || developerURL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('st_feishuEnableBotLink')}
                </a>
              </>
            )}
          </div>
        </Panel>
      )}
      {enabled && !credentialsFailed && (
        <Panel title={t('st_feishuStep3Title')} extra={<StepStatus step={permissions} />}>
          <div className="form-body">
            <ul className="permission-list">
              {(permissions?.permissions || [])
                .filter((item) => item.required)
                .map((permission) => (
                  <li key={permission.name}>
                    <span>
                      {permission.name === 'im:message:send_as_bot'
                        ? t('st_feishuPermSendCard')
                        : permission.name === 'im:chat:read'
                          ? t('st_feishuPermReadChat')
                          : t('st_feishuPermExtra')}
                      <small>
                        {permission.name === 'im:chat:read'
                          ? t('st_feishuPermReadChatDesc')
                          : permission.description}
                      </small>
                    </span>
                    <span className={permission.granted ? 'positive' : 'muted'}>
                      {permission.granted ? t('st_feishuPermGranted') : t('st_feishuPermMissing')}
                    </span>
                  </li>
                ))}
            </ul>
            {permissions?.status !== 'ok' && (
              <>
                <ol className="numbered-guide">
                  <li>{t('st_feishuPermGuide1')}</li>
                  <li>{t('st_feishuPermGuide2')}</li>
                  <li>{t('st_feishuPermGuide3')}</li>
                </ol>
                <a
                  className="button primary"
                  href={applyURL || developerURL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {applyURL ? t('st_feishuGrantPermLink') : t('st_feishuOpenConsoleLink')}
                </a>
              </>
            )}
          </div>
        </Panel>
      )}
      {enabled && !credentialsFailed && (
        <Panel title={t('st_feishuStep4Title')} extra={<StepStatus step={chat} />}>
          <div className="form-body">
            <ol className="numbered-guide">
              <li>{t('st_feishuChatGuide1')}</li>
              <li>{t('st_feishuChatGuide2')}</li>
              <li>{t('st_feishuChatGuide3', { bot: report?.botName || t('st_feishuAppBotFallback') })}</li>
            </ol>
            <p className="small muted">{t('st_feishuChatNotFoundHint')}</p>
            {chats.length && renderChats ? (
              renderChats(chats, newChats)
            ) : chats.length ? (
              <ul className="discovered-chats">
                {chats.map((item) => (
                  <li key={item.id} className={newChats.has(item.id) ? 'new-chat' : ''}>
                    <span>
                      <strong>{item.name || t('st_feishuUnnamedGroup')}</strong>
                      <small>
                        {item.memberCount == null
                          ? t('st_feishuMembersUnknown')
                          : t('st_feishuMembersCount', { count: item.memberCount })}
                      </small>
                    </span>
                    {newChats.has(item.id) && <span className="soft-label">{t('st_feishuNewChatBadge')}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty title={chat?.status === 'error' ? t('st_feishuChatsLoadErr') : t('st_feishuChatsEmpty')}>
                {t('st_feishuChatsEmptyNote')}
              </Empty>
            )}
          </div>
        </Panel>
      )}
      {report && (
        <details className="inspection-details">
          <summary>{t('st_feishuTechDetails')}</summary>
          <pre>{JSON.stringify(report, null, 2)}</pre>
        </details>
      )}
    </div>
  )
}
