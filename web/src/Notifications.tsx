/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { allows, useGate } from './access'
import { isAndroidApp } from './android'
import { CardActionsSettings } from './CardActionsSettings'
import { useI18n } from './i18n'
import type { SettingsMessageKey } from './locales/zh-settings'
import {
  ActiveSilencesPanel,
  DesktopToastSettings,
  GlobalPauseBar,
  NotificationHistoryPanel,
} from './NotificationControls'
import { useApp } from './state'
import { RuleTemplates, TemplateLibrary } from './TemplateLibrary'
import { useToast } from './toast'
import { Empty, Icon, Panel } from './ui'
export { FeishuSetup as Setup } from './FeishuSetup'

const kindKeys: Record<string, SettingsMessageKey> = {
  feishu_app: 'st_notifKindFeishuApp',
  feishu_webhook: 'st_notifKindFeishuWebhook',
  webhook: 'st_notifKindWebhook',
  toast: 'st_notifKindToast',
}

const filterKeys: Record<string, SettingsMessageKey> = {
  severity: 'st_notifFilterSeverity',
  tags: 'st_notifFilterTags',
  collectors: 'st_notifFilterCollectors',
}

export function Notifications() {
  const { api, data, scope, guest } = useApp()
  const { t } = useI18n()
  const gate = useGate()
  const toast = useToast()
  const android = isAndroidApp()
  const [testing, setTesting] = useState('')
  const apps = data?.notifiers.feishuApps || [],
    channels = data?.notifiers.notifiers || []
  const canEdit = !guest && allows(scope, 'config')

  const testChannel = (id: string, name: string) => {
    gate('config', t('st_notifTestAction'), () => {
      setTesting(id)
      void api
        .request('/notifiers/' + encodeURIComponent(id) + '/test', {
          method: 'POST',
          body: JSON.stringify({}),
        })
        .then(() => toast.success(t('st_notifTestSent', { name })))
        .catch((err: unknown) =>
          toast.error(t('st_feishuErrTestSend'), err instanceof Error ? err.message : undefined),
        )
        .finally(() => setTesting(''))
    })
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">NOTIFICATIONS</p>
          <h1>{t('st_tplBreadNotif')}</h1>
          <p className="muted">{android ? t('st_notifLeadAndroid') : t('st_notifLeadDesktop')}</p>
        </div>
        <a className="button primary" href="#/notifications/setup">
          <Icon name="bell" size={17} />
          {t('st_notifConnectFeishuBtn')}
        </a>
      </div>

      <div style={{ marginBottom: 16 }}>
        <GlobalPauseBar />
      </div>

      <Panel
        title={android ? t('st_notifToastPanelAndroid') : t('st_notifToastPanelDesktop')}
        extra={<span className="small muted">{t('st_notifToastPanelExtra')}</span>}
      >
        <div className="lm-nt-panel-body">
          <DesktopToastSettings />
        </div>
      </Panel>

      <Panel title={t('st_tplChannelsTitle')} extra={<span className="count">{channels.length}</span>}>
        {channels.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('st_notifColChannel')}</th>
                  <th>{t('st_notifColType')}</th>
                  <th>{t('st_notifColStatus')}</th>
                  <th>{t('st_notifColDefaultTpl')}</th>
                  <th>{t('st_notifColFilter')}</th>
                  {canEdit && <th>{t('st_notifColTest')}</th>}
                </tr>
              </thead>
              <tbody>
                {channels.map((channel) => {
                  const enabled = channel.enabled !== false
                  return (
                    <tr key={channel.id}>
                      <td>
                        <strong>{channel.chatName || channel.id}</strong>
                        {channel.chatName && channel.chatName !== channel.id && (
                          <p className="small muted mono">{channel.id}</p>
                        )}
                      </td>
                      <td>
                        {channel.openId
                          ? t('st_notifKindFeishuPersonal')
                          : channel.type === 'toast' && android
                            ? t('st_notifKindToastAndroid')
                            : kindKeys[channel.type]
                              ? t(kindKeys[channel.type])
                              : channel.type}
                      </td>
                      <td>
                        <span className="lm-nc-pill" data-tone={enabled ? 'ok' : 'skip'}>
                          {enabled ? t('st_notifEnabled') : t('st_notifDisabled')}
                        </span>
                      </td>
                      <td>
                        {channel.type === 'webhook' || channel.type === 'toast'
                          ? t('st_notifNoCard')
                          : channel.template || 'standard'}
                      </td>
                      <td className="small muted">
                        {channel.filter && Object.values(channel.filter).some((values) => values?.length)
                          ? Object.entries(channel.filter)
                              .filter(([, values]) => Array.isArray(values) && values.length > 0)
                              .map(([key, values]) =>
                                t('st_notifFilterEntry', {
                                  key: filterKeys[key] ? t(filterKeys[key]) : key,
                                  values: values!.join(t('st_listSep')),
                                }),
                              )
                              .join(t('st_notifFilterSep'))
                          : t('st_notifFilterAll')}
                      </td>
                      {canEdit && (
                        <td>
                          <button
                            type="button"
                            className="button small-button"
                            disabled={!enabled || testing === channel.id}
                            onClick={() => testChannel(channel.id, channel.chatName || channel.id)}
                          >
                            {testing === channel.id ? t('st_notifSendingShort') : t('st_notifSendTestShort')}
                          </button>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={t('st_notifChannelsEmpty')}>
            <a href="#/notifications/setup">{t('st_notifViewFeishuSetup')}</a>
          </Empty>
        )}
      </Panel>

      <div style={{ display: 'grid', gap: 16, marginBottom: 16 }}>
        <ActiveSilencesPanel />
        <NotificationHistoryPanel />
      </div>

      <CardActionsSettings channels={channels} />
      <Panel title={t('st_notifKindFeishuApp')}>
        {apps.length ? (
          <div className="app-list">
            {apps.map((app) => (
              <article key={app.id}>
                <span className="host-icon">
                  <Icon name="bell" />
                </span>
                <div>
                  <strong>{app.id}</strong>
                  <p className="muted small">
                    {t('st_notifAppKeychainHint', {
                      platform: app.domain === 'lark' ? 'Lark' : t('st_feishuPlatformFeishu'),
                    })}
                  </p>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <Empty title={t('st_notifAppsEmpty')} />
        )}
      </Panel>
      <TemplateLibrary />
      <RuleTemplates />
      <div className="empty-action">
        <a className="button" href="#/notifications/rules">
          {t('st_notifManageRuleChannels')}
        </a>
      </div>
    </>
  )
}
