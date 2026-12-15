/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import { askAccess, scopeName, useGate } from './access'
import {
  ACCENT_PRESETS,
  DENSITY_OPTIONS,
  applyAccent,
  applyDensity,
  readAccent,
  readDensity,
} from './appearance'
import type { Accent, Density } from './appearance'
import { AgentCard } from './AgentCard'
import { AndroidSettingsSection } from './AndroidSettings'
import { isAndroidApp, isAndroidCompanionMode, useAndroidHostInfo } from './android'
import { AgentIcon, Signal, agentName, useAgents } from './agents'
import { AssistantSettings } from './AssistantSettings'
import { BohemiaMark } from './bohemia'
import { CloudSettings } from './CloudSettings'
import { DesktopToastSettings, GlobalPauseBar } from './NotificationControls'
import { Computers } from './Computers'
import { Glyph } from './glyphs'
import type { GlyphName } from './glyphs'
import { useI18n } from './i18n'
import { useAgentSetup } from './agent-setup'
import { Dialog } from './parts'
import { promptChoices, startPrompt } from './prompts'
import { useSystemRestart } from './restart'
import { scrollMainToTop } from './scrollbars'
import { ago } from './kit'
import { Group, Row } from './settings-rows'
import { useApp } from './state'
import { StorageSettings } from './StorageSettings'
import { forgetKeptToken, hasKeptToken } from './tokens'
import { Credits } from './credits'
import type { ThemeChoice } from './types'
import { UpdateRow } from './launcher'
import './settings.css'

/*
 * Settings the way Claude and ChatGPT lay them out: a short list of groups on the left, one group at a time on the
 * right, and every setting a row of "what it is, in a line" beside its control.
 */

const channelText: Record<string, string> = {
  toast: '本机 Windows 通知',
  feishu_app: '飞书应用',
  feishu_webhook: '飞书群机器人',
  webhook: 'Webhook',
}

type PaneID =
  'general' | 'account' | 'storage' | 'notifications' | 'computers' | 'agent' | 'assistant' | 'access'
const panes: { id: PaneID; label: string; glyph?: GlyphName; lead: string }[] = [
  { id: 'general', label: '通用', glyph: 'settings', lead: '外观、版本和更新。' },
  {
    id: 'account',
    label: '账号与同步',
    glyph: 'cloud',
    lead: '用邮箱登录并绑定多台设备，省流增量同步各设备的服务状态与活文档。',
  },
  {
    id: 'storage',
    label: '存储目录',
    glyph: 'storage',
    lead: '查看数据占用，或把数据目录从 C 盘安全迁移到其他磁盘。',
  },
  { id: 'notifications', label: '通知', glyph: 'bell', lead: '服务出问题时，lgmon 通知谁、怎么通知。' },
  { id: 'computers', label: '电脑', glyph: 'computer', lead: '被监控的电脑、资源占用和离线缓存。' },
  {
    id: 'agent',
    label: 'Agent',
    glyph: 'agent',
    lead: '让 Claude Code、Codex 等通过 MCP 替你加服务、查问题。',
  },
  {
    id: 'assistant',
    label: '波西米亚',
    lead: '面板里的助手：回答服务状况和 lgmon 怎么用，也能改已有的服务；删除和对外发送之前先问你。',
  },
  { id: 'access', label: '访问权限', glyph: 'key', lead: '这个网页能做什么，以及怎么获得更多权限。' },
]

function readThemeChoice(): ThemeChoice {
  try {
    const saved = localStorage.getItem('lgmon-theme')
    return saved === 'light' || saved === 'dark' ? saved : 'system'
  } catch {
    return 'system'
  }
}

function General({
  themeChoice,
  setTheme,
}: {
  themeChoice?: ThemeChoice
  setTheme: (theme: ThemeChoice) => void
}) {
  const { api, guide, boards, scope } = useApp()
  const { lang, setLang, t } = useI18n()
  const gate = useGate()
  const android = isAndroidApp()
  const [androidHost] = useAndroidHostInfo()
  const androidLocal = android && androidHost?.mode !== 'remote'
  const { restarting, restartMessage, restartError, triggerRestart } = useSystemRestart(api)
  const [confirmRestart, setConfirmRestart] = useState(false)
  const [localChoice, setLocalChoice] = useState<ThemeChoice>(readThemeChoice)
  const [density, setDensityState] = useState<Density>(readDensity)
  const [accent, setAccentState] = useState<Accent>(readAccent)
  const choice = themeChoice ?? localChoice
  const pickTheme = (next: ThemeChoice) => {
    setLocalChoice(next)
    setTheme(next)
  }
  const pickDensity = (next: Density) => {
    setDensityState(next)
    applyDensity(next)
  }
  const pickAccent = (next: Accent) => {
    setAccentState(next)
    applyAccent(next)
  }
  return (
    <>
      <Group title={t('appearance')}>
        <Row title={t('themeLabel')} hint={t('themeHint')}>
          <div className="lm-seg" role="group" aria-label={t('themeLabel')}>
            {(
              [
                ['system', t('themeSystem'), 'computer'],
                ['light', t('themeLight'), 'sun'],
                ['dark', t('themeDark'), 'moon'],
              ] as [ThemeChoice, string, GlyphName][]
            ).map(([value, label, glyph]) => (
              <button key={value} aria-pressed={choice === value} onClick={() => pickTheme(value)}>
                <Glyph name={glyph} size={15} />
                {label}
              </button>
            ))}
          </div>
        </Row>
        <Row
          title={t('languageLabel')}
          hint={androidLocal ? (lang === 'en' ? 'Display language for this app.' : '界面显示语言。') : t('languageHint')}
        >
          <div className="lm-seg" role="group" aria-label={t('languageLabel')}>
            <button aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>
              简体中文
            </button>
            <button aria-pressed={lang === 'en'} onClick={() => setLang('en')}>
              English
            </button>
          </div>
        </Row>
        <Row
          title={lang === 'en' ? 'Interface density' : '界面密度'}
          hint={lang === 'en' ? 'Adjust row spacing across lists and cards.' : '调整服务列表、卡片与表格的留白密度。'}
        >
          <div className="lm-seg" role="group" aria-label={lang === 'en' ? 'Interface density' : '界面密度'}>
            {DENSITY_OPTIONS.map((opt) => (
              <button key={opt.id} aria-pressed={density === opt.id} onClick={() => pickDensity(opt.id)}>
                {lang === 'en' ? opt.en : opt.zh}
              </button>
            ))}
          </div>
        </Row>
        <Row
          title={lang === 'en' ? 'Accent color' : '主题强调色'}
          hint={lang === 'en' ? 'Applies to buttons, active navigation, and charts.' : '作用于主按钮、选中状态与图表主色，自动适配深浅色。'}
        >
          <div className="lm-swatch-row" role="group" aria-label={lang === 'en' ? 'Accent color' : '主题强调色'}>
            {ACCENT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="lm-swatch"
                aria-pressed={accent === preset.id}
                title={lang === 'en' ? preset.en : preset.zh}
                onClick={() => pickAccent(preset.id)}
              >
                <i style={{ background: preset.swatch }} aria-hidden="true" />
                <span>{lang === 'en' ? preset.en : preset.zh}</span>
              </button>
            ))}
          </div>
        </Row>
      </Group>
      <AndroidSettingsSection version={guide?.version || ''} />
      <Group title={lang === 'en' ? 'About lgmon' : '关于 lgmon'}>
        {androidLocal ? (
          <Row
            title={lang === 'en' ? 'Version' : '版本'}
            hint={`lgmon ${guide?.version ? 'v' + guide.version.replace(/^v/, '') : ''} · Android`}
          />
        ) : (
          <UpdateRow version={guide?.version || ''} />
        )}
        {!androidLocal && (
          <Row
            title={t('restartServiceTitle')}
            hint={restarting ? restartMessage || t('restartWaiting') : restartError || t('restartServiceHint')}
          >
            <button
              type="button"
              className="set-btn"
              disabled={restarting}
              onClick={() => gate('config', t('restartServiceBtn'), () => setConfirmRestart(true))}
            >
              <Glyph name="refresh" size={14} />
              {restarting ? t('restartInProgress') : t('restartServiceBtn')}
            </button>
          </Row>
        )}
        <Row
          title={lang === 'en' ? 'Documentation' : '使用说明'}
          hint={lang === 'en' ? 'Full guide for installation, monitors, alerts, and Agent MCP.' : '安装、添加服务、通知和 Agent 的完整说明'}
          href="https://github.com/LFenX/lg-monitor#readme"
          external
        />
        <Row title={lang === 'en' ? 'Author' : '作者'} hint="LFen · 代码、个人网站和留白">
          <Credits />
        </Row>
        <Row
          title={lang === 'en' ? 'License' : '许可'}
          hint="PolyForm Noncommercial 1.0.0：可以个人使用、学习和修改，非营利机构也可以用；不允许任何商业用途和营利行为"
          href="https://github.com/LFenX/lg-monitor/blob/main/LICENSE.md"
          external
        />
      </Group>
      {!androidLocal && (
        <Group title="这个网页的权限">
          <Row
            title={scopeName(scope)}
            hint={
              hasKeptToken()
                ? '这台电脑保存了一个长期令牌，新开的窗口自动有这个权限。'
                : '粘贴令牌时选“这台电脑上一直用”，以后就不用再粘贴。'
            }
          >
            {hasKeptToken() ? (
              <button className="set-btn" onClick={forgetKeptToken}>
                忘掉长期令牌
              </button>
            ) : (
              scope === 'read' && (
                <button className="set-btn" onClick={() => askAccess('config', '修改')}>
                  获得修改权限
                </button>
              )
            )}
          </Row>
        </Group>
      )}
      <Group title="更多">
        <Row
          title="自定义视图"
          hint={boards.length ? boards.length + ' 页 Agent 做的图表' : 'Agent 用 put_dashboard 做的图表页'}
          href="#/views"
        />
      </Group>
      {confirmRestart && (
        <Dialog title={t('restartConfirmTitle')} close={() => setConfirmRestart(false)}>
          <p style={{ margin: '0 0 18px', fontSize: 13.5, lineHeight: 1.6, color: 'var(--text-2)' }}>
            {t('restartConfirmBody')}
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="lm-btn" onClick={() => setConfirmRestart(false)}>
              {t('storageCancelBtn')}
            </button>
            <button
              type="button"
              className="lm-btn primary"
              onClick={() => {
                setConfirmRestart(false)
                void triggerRestart()
              }}
            >
              {t('restartConfirmBtn')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}

function Notifications() {
  const { data } = useApp()
  const android = isAndroidApp()
  const channels = [...(data?.notifiers.notifiers || [])]
  const feishu = channels.some((channel) => channel.type.startsWith('feishu'))
  return (
    <>
      <Group title="免打扰与暂停">
        <GlobalPauseBar frameless />
      </Group>
      <Group
        title={android ? 'Android 系统通知' : 'Windows 桌面弹窗'}
        note={
          android
            ? '突发告警默认在 4 秒窗口内合并为 1 条摘要，且 1 分钟内最多响铃一次，点击通知直达告警诊断页。'
            : '突发告警默认在 4 秒窗口内合并为 1 条摘要，且 1 分钟内最多响铃一次，全屏模式自动静默。'
        }
      >
        <div className="lm-nt-panel-body">
          <DesktopToastSettings compact />
        </div>
      </Group>
      <Group title="通知渠道">
        {channels.length ? (
          channels.map((channel) => {
            const on = channel.enabled !== false
            return (
              <Row
                key={channel.id}
                title={channel.type === 'toast' && android ? 'Android 系统通知' : channelText[channel.type] || channel.type}
                hint={
                  channel.chatName ||
                  (channel.type === 'toast'
                    ? `合并 ${channel.batchWindow || '4s'} · 声音 ${channel.sound === 'silent' ? '静音' : channel.sound === 'always' ? '每次' : '智能'}（冷却 ${channel.soundCooldown || '1m'}）`
                    : channel.id)
                }
              >
                <span className="set-chip" data-tone={on ? 'up' : undefined}>
                  {on ? '已启用' : '已停用'}
                </span>
              </Row>
            )
          })
        ) : (
          <Row
            title={<a href="#/notifications/setup">还没有设置告警通知</a>}
            hint={
              android
                ? '保存上方系统通知设置，或接入飞书渠道后即可实时接收服务异常提醒。'
                : '保存上方桌面弹窗设置，或加第一个服务时会自动启用本机 Windows 通知。'
            }
          />
        )}
      </Group>
      <Group>
        <Row
          title={android ? '管理全部通知与样式预览' : '管理全部通知与弹窗预览'}
          hint={android ? '通知样式预览、静音规则、最近发送记录与渠道测试' : '桌面弹窗预览、静音规则、最近发送记录与渠道测试'}
          href="#/notifications"
        />
        {!feishu && <Row title="接入飞书" hint="把告警发到手机上的飞书群" href="#/notifications/setup" />}
        <Row title="告警卡片模板" hint="飞书卡片的样式和字段" href="#/notifications" />
      </Group>
    </>
  )
}

function ComputersPane() {
  return (
    <>
      <Computers />
      <Group>
        <Row title="浏览这台电脑" hint="正在监听的端口、Windows 服务和进程" href="#/explore" />
      </Group>
    </>
  )
}

/* Every agent that connected today: the connected ones first, each with its logo, token and how busy it was. */
function AgentList() {
  const { now } = useApp()
  const { t } = useI18n()
  const agents = useAgents()
  const note = t('settingsAgentListNote')
  if (!agents)
    return (
      <Group title={t('settingsAgentListTitle')}>
        <Row title={t('loading')} />
      </Group>
    )
  if (!agents.length)
    return (
      <Group title={t('settingsAgentListTitle')} note={note}>
        <Row title={t('settingsAgentEmpty')} hint={t('settingsAgentEmptyHint')}>
          <span className="set-agent-state">
            <Signal live={false} />
            {t('settingsAgentWaiting')}
          </span>
        </Row>
      </Group>
    )
  return (
    <Group title={t('settingsAgentListTitle')} note={note}>
      {agents.map((agent) => (
        <Row
          key={agent.id}
          title={
            <span className="set-agent">
              <AgentIcon kind={agent.kind} size={26} />
              {agentName(agent)}
              {agent.version && <small>{agent.version}</small>}
            </span>
          }
          hint={[
            agent.token && '令牌 ' + agent.token,
            agent.connected && '连上于 ' + ago(agent.since, now()),
            agent.calls ? '调用工具 ' + agent.calls + ' 次' : '还没调用工具',
          ]
            .filter(Boolean)
            .join(' · ')}
        >
          <span className="set-agent-state" data-live={agent.connected || undefined}>
            <Signal live={agent.connected} />
            {agent.connected ? '已连接' : ago(agent.lastSeenAt, now()) + '断开'}
          </span>
        </Row>
      ))}
    </Group>
  )
}

function Agent() {
  const setup = useAgentSetup('all')
  const { boardList } = useApp()
  const { lang, t } = useI18n()
  return (
    <>
      <AgentList />
      <AgentCard
        quiet
        status={false}
        title={t('settingsAgentTitle')}
        lead={t('settingsAgentLead')}
        text={startPrompt(setup, true, lang)}
        choices={promptChoices(setup, true, boardList[0], lang)}
      />
      <Group>
        <Row title={t('settingsAgentManualTitle')} hint={t('settingsAgentManualHint')} href="#/connect" />
      </Group>
    </>
  )
}

function Access() {
  const { scope } = useApp()
  const { t } = useI18n()
  return (
    <Group title={t('settingsAccessTitle')} note={t('settingsAccessNote')}>
      <Row title={t('settingsAccessCurrent')} hint={scopeName(scope)}>
        {scope !== 'admin' && (
          <button className="set-btn" onClick={() => askAccess(scope === 'config' ? 'admin' : 'config')}>
            <Glyph name="key" size={15} />
            {scope === 'config' ? t('settingsAccessAdminBtn') : t('startGetAccess')}
          </button>
        )}
      </Row>
    </Group>
  )
}

export function Settings({
  section,
  themeChoice,
  setTheme,
  openAssistant,
}: {
  section?: string
  themeChoice?: ThemeChoice
  setTheme: (theme: ThemeChoice) => void
  openAssistant: () => void
}) {
  const { boardList } = useApp()
  const { lang, t } = useI18n()
  const [androidHost] = useAndroidHostInfo()
  const androidCompanion = isAndroidCompanionMode(androidHost, boardList.length)
  const visiblePanes = androidCompanion
    ? panes.filter((item) => ['general', 'account', 'notifications', 'assistant'].includes(item.id))
    : panes
  const paneLabels: Record<PaneID, { label: string; lead: string }> = {
    general: { label: t('paneGeneral'), lead: t('paneGeneralLead') },
    account: { label: t('paneAccount'), lead: t('paneAccountLead') },
    storage: { label: t('paneStorage'), lead: t('paneStorageLead') },
    notifications: { label: t('paneNotifications'), lead: t('paneNotificationsLead') },
    computers: { label: t('paneComputers'), lead: t('paneComputersLead') },
    agent: { label: t('paneAgent'), lead: t('paneAgentLead') },
    assistant: {
      label: t('paneAssistant'),
      lead: androidCompanion
        ? lang === 'en'
          ? 'Connect over Cloud Sync to Codex CLI on your ready PCs or servers: inspect processes, ports, and logs remotely, then fix services after your approval.'
          : '通过云同步连接已就绪电脑或服务器上的 Codex CLI：实时排查远端进程、端口与日志，确认后直接修复服务。'
        : t('paneAssistantLead'),
    },
    access: { label: t('paneAccess'), lead: t('paneAccessLead') },
  }
  const pane = visiblePanes.find((item) => item.id === section) || visiblePanes[0]
  const navRef = useRef<HTMLElement>(null)
  // Each group starts at the top, like a page of its own.
  useEffect(() => {
    scrollMainToTop()
  }, [pane.id])
  return (
    <div className="lm-page lm-settings">
      <header className="lm-head lm-settings-head">
        <div>
          <h1 className="lm-title">{t('settingsTitle')}</h1>
        </div>
      </header>
      <div className="set-layout">
        <nav className="set-nav" ref={navRef} aria-label="设置分组">
          {visiblePanes.map((item) => (
            <a
              key={item.id}
              href={'#/settings/' + item.id}
              aria-current={item.id === pane.id ? 'page' : undefined}
            >
              {item.glyph ? <Glyph name={item.glyph} size={16} /> : <BohemiaMark size={16} />}
              {paneLabels[item.id].label}
            </a>
          ))}
        </nav>
        <div className="set-pane" role="region" aria-label={paneLabels[pane.id].label}>
          <header className="set-pane-head">
            <h2>{paneLabels[pane.id].label}</h2>
            <p>{paneLabels[pane.id].lead}</p>
          </header>
          {pane.id === 'general' && <General themeChoice={themeChoice} setTheme={setTheme} />}
          {pane.id === 'account' && <CloudSettings />}
          {pane.id === 'storage' && <StorageSettings />}
          {pane.id === 'notifications' && <Notifications />}
          {pane.id === 'computers' && <ComputersPane />}
          {pane.id === 'agent' && <Agent />}
          {pane.id === 'assistant' && <AssistantSettings open={openAssistant} />}
          {pane.id === 'access' && <Access />}
        </div>
      </div>
    </div>
  )
}
