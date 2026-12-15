/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { allows, useGate } from './access'
import { isAndroidApp } from './android'
import { CardActionsSettings } from './CardActionsSettings'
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

const kinds: Record<string, string> = {
  feishu_app: '飞书应用',
  feishu_webhook: '飞书自定义机器人',
  webhook: '通用 Webhook',
  toast: 'Windows 通知',
}

export function Notifications() {
  const { api, data, scope, guest } = useApp()
  const gate = useGate()
  const toast = useToast()
  const android = isAndroidApp()
  const [testing, setTesting] = useState('')
  const apps = data?.notifiers.feishuApps || [],
    channels = data?.notifiers.notifiers || []
  const canEdit = !guest && allows(scope, 'config')

  const testChannel = (id: string, name: string) => {
    gate('config', '发送测试通知', () => {
      setTesting(id)
      void api
        .request('/notifiers/' + encodeURIComponent(id) + '/test', {
          method: 'POST',
          body: JSON.stringify({}),
        })
        .then(() => toast.success(`测试通知已发送到 ${name}`))
        .catch((err: unknown) =>
          toast.error('测试发送失败', err instanceof Error ? err.message : undefined),
        )
        .finally(() => setTesting(''))
    })
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">NOTIFICATIONS</p>
          <h1>通知</h1>
          <p className="muted">
            {android
              ? '管理 Android 系统通知防打扰、全局暂停、免打扰时段、静音规则、发送记录与飞书渠道。'
              : '管理桌面弹窗防打扰、全局暂停、免打扰时段、静音规则、发送记录与飞书渠道。'}
          </p>
        </div>
        <a className="button primary" href="#/notifications/setup">
          <Icon name="bell" size={17} />
          接入飞书
        </a>
      </div>

      <div style={{ marginBottom: 16 }}>
        <GlobalPauseBar />
      </div>

      <Panel
        title={android ? 'Android 系统通知与防打扰' : 'Windows 桌面弹窗与防打扰'}
        extra={<span className="small muted">单通道合并 · 声音冷却</span>}
      >
        <div className="lm-nt-panel-body">
          <DesktopToastSettings />
        </div>
      </Panel>

      <Panel title="通知渠道" extra={<span className="count">{channels.length}</span>}>
        {channels.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>渠道</th>
                  <th>类型</th>
                  <th>状态</th>
                  <th>默认模板</th>
                  <th>筛选条件</th>
                  {canEdit && <th>测试</th>}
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
                          ? '飞书个人通知'
                          : channel.type === 'toast' && android
                            ? 'Android 系统通知'
                            : kinds[channel.type] || channel.type}
                      </td>
                      <td>
                        <span className="lm-nc-pill" data-tone={enabled ? 'ok' : 'skip'}>
                          {enabled ? '已启用' : '已停用'}
                        </span>
                      </td>
                      <td>
                        {channel.type === 'webhook' || channel.type === 'toast'
                          ? '不使用卡片'
                          : channel.template || 'standard'}
                      </td>
                      <td className="small muted">
                        {channel.filter && Object.values(channel.filter).some((values) => values?.length)
                          ? Object.entries(channel.filter)
                              .filter(([, values]) => Array.isArray(values) && values.length > 0)
                              .map(
                                ([key, values]) =>
                                  ((
                                    ({ severity: '级别', tags: '标签', collectors: '主机' }) as Record<
                                      string,
                                      string
                                    >
                                  )[key] || key) +
                                  '：' +
                                  values!.join('、'),
                              )
                              .join('；')
                          : '全部接收'}
                      </td>
                      {canEdit && (
                        <td>
                          <button
                            type="button"
                            className="button small-button"
                            disabled={!enabled || testing === channel.id}
                            onClick={() => testChannel(channel.id, channel.chatName || channel.id)}
                          >
                            {testing === channel.id ? '发送中…' : '发测试'}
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
          <Empty title="还没有设置通知渠道">
            <a href="#/notifications/setup">查看飞书接入步骤</a>
          </Empty>
        )}
      </Panel>

      <div style={{ display: 'grid', gap: 16, marginBottom: 16 }}>
        <ActiveSilencesPanel />
        <NotificationHistoryPanel />
      </div>

      <CardActionsSettings channels={channels} />
      <Panel title="飞书应用">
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
                    {app.domain === 'lark' ? 'Lark' : '飞书'} · 凭据通过密钥库管理
                  </p>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <Empty title="还没有接入飞书应用" />
        )}
      </Panel>
      <TemplateLibrary />
      <RuleTemplates />
      <div className="empty-action">
        <a className="button" href="#/notifications/rules">
          管理规则通知渠道
        </a>
      </div>
    </>
  )
}
