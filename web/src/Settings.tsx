/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import { askAccess, scopeName, useGate } from './access'
import {
  ACCENT_PRESETS,
  DENSITY_OPTIONS,
  applyAccent,
  applyDensity,
  readDensity,
} from './appearance'
import type { Accent, Density } from './appearance'
import { UIDIY_ACCENT_KEY, UIDIY_DENSITY_KEY } from './uidiy-catalog'
import { APPEARANCE_EVENT, openStyleStudio, readAppearance } from './uidiy-theme'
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
import type { MessageKey } from './i18n'
import { useI18n } from './i18n'
import { LanguageSwitcher } from './LanguageSwitcher'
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
import { UpdateRow, inLauncher } from './launcher'
import { HostUpdateRow } from './update'
import { VersionRollbackRow } from './VersionRollback'
import './settings.css'

/*
 * Settings the way Claude and ChatGPT lay them out: a short list of groups on the left, one group at a time on the
 * right, and every setting a row of "what it is, in a line" beside its control.
 */

const channelTextKey: Record<string, MessageKey> = {
  toast: 'sh_setChanToast',
  feishu_app: 'sh_setChanFeishuApp',
  feishu_webhook: 'sh_setChanFeishuWebhook',
  webhook: 'sh_setChanWebhook',
}

type PaneID =
  'general' | 'account' | 'storage' | 'notifications' | 'computers' | 'agent' | 'assistant' | 'access'
const panes: { id: PaneID; glyph?: GlyphName }[] = [
  { id: 'general', glyph: 'settings' },
  { id: 'account', glyph: 'cloud' },
  { id: 'storage', glyph: 'storage' },
  { id: 'notifications', glyph: 'bell' },
  { id: 'computers', glyph: 'computer' },
  { id: 'agent', glyph: 'agent' },
  { id: 'assistant' },
  { id: 'access', glyph: 'key' },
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
  const { t } = useI18n()
  const gate = useGate()
  const android = isAndroidApp()
  const [androidHost] = useAndroidHostInfo()
  const androidLocal = android && androidHost?.mode !== 'remote'
  const { restarting, restartMessage, restartError, triggerRestart } = useSystemRestart(api)
  const [confirmRestart, setConfirmRestart] = useState(false)
  const [localChoice, setLocalChoice] = useState<ThemeChoice>(readThemeChoice)
  const [density, setDensityState] = useState<Density>(readDensity)
  const [accent, setAccentState] = useState<string>(() => readAppearance().accent)
  useEffect(() => {
    const sync = () => {
      setDensityState(readDensity())
      setAccentState(readAppearance().accent)
    }
    window.addEventListener(APPEARANCE_EVENT, sync)
    return () => window.removeEventListener(APPEARANCE_EVENT, sync)
  }, [])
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
          hint={androidLocal ? t('sh_setLangLocalHint') : t('languageHint')}
        >
          <LanguageSwitcher variant="segmented" />
        </Row>
        <Row
          title={t('sh_setDensityTitle')}
          hint={t('sh_setDensityHint')}
        >
          <div className="lm-seg" role="group" aria-label={t('sh_setDensityTitle')}>
            {DENSITY_OPTIONS.map((opt) => (
              <button key={opt.id} aria-pressed={density === opt.id} onClick={() => pickDensity(opt.id)}>
                {t(UIDIY_DENSITY_KEY[opt.id])}
              </button>
            ))}
          </div>
        </Row>
        <Row
          title={t('sh_setAccentTitle')}
          hint={t('sh_setAccentHint')}
        >
          <div className="lm-swatch-row" role="group" aria-label={t('sh_setAccentTitle')}>
            {ACCENT_PRESETS.map((preset) => {
              const label = t(UIDIY_ACCENT_KEY[preset.id])
              return (
                <button
                  key={preset.id}
                  type="button"
                  className="lm-swatch"
                  aria-pressed={accent === preset.id}
                  title={label}
                  onClick={() => pickAccent(preset.id)}
                >
                  <i style={{ background: preset.swatch }} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              )
            })}
          </div>
        </Row>
        <Row title={t('uidiySettingsRowTitle')} hint={t('uidiySettingsRowHint')}>
          <button type="button" className="set-btn primary" onClick={() => openStyleStudio()}>
            <Glyph name="sparkle" size={14} />
            {t('uidiySettingsOpenBtn')}
          </button>
        </Row>
      </Group>
      <AndroidSettingsSection version={guide?.version || ''} />
      <Group title={t('sh_setAboutGroup')}>
        {androidLocal ? (
          <Row
            title={t('sh_versionLabel')}
            hint={`lgmon ${!guide?.version ? '' : guide.version === 'dev' ? 'dev' : 'v' + guide.version.replace(/^v/, '')} · Android`}
          />
        ) : inLauncher() ? (
          <HostUpdateRow version={guide?.version || ''} />
        ) : (
          <UpdateRow version={guide?.version || ''} />
        )}
        <VersionRollbackRow version={guide?.version || ''} />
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
          title={t('sh_setDocsTitle')}
          hint={t('sh_setDocsHint')}
          href="https://github.com/LFenX/lg-monitor#readme"
          external
        />
        <Row title={t('sh_setAuthorTitle')} hint={t('sh_setAuthorHint')}>
          <Credits />
        </Row>
        <Row
          title={t('sh_setLicenseTitle')}
          hint={t('sh_setLicenseHint')}
          href="https://github.com/LFenX/lg-monitor/blob/main/LICENSE.md"
          external
        />
      </Group>
      {!androidLocal && (
        <Group title={t('sh_setWebAccessGroup')}>
          <Row
            title={scopeName(scope, t)}
            hint={
              hasKeptToken()
                ? t('sh_setKeptTokenHint')
                : t('sh_setKeepTokenTip')
            }
          >
            {hasKeptToken() ? (
              <button className="set-btn" onClick={forgetKeptToken}>
                {t('sh_setForgetTokenBtn')}
              </button>
            ) : (
              scope === 'read' && (
                <button className="set-btn" onClick={() => askAccess('config', t('sh_setGetConfigAction'))}>
                  {t('sh_setGetConfigBtn')}
                </button>
              )
            )}
          </Row>
        </Group>
      )}
      <Group title={t('sh_setMoreGroup')}>
        <Row
          title={t('sh_setViewsTitle')}
          hint={boards.length ? t('sh_setViewsCountHint', { count: boards.length }) : t('sh_setViewsEmptyHint')}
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
  const { t } = useI18n()
  const [androidHost] = useAndroidHostInfo()
  const androidLocal = isAndroidApp() && androidHost?.mode !== 'remote'
  const channels = [...(data?.notifiers.notifiers || [])]
  const feishu = channels.some((channel) => channel.type.startsWith('feishu'))
  return (
    <>
      <Group title={t('sh_setNotifPauseGroup')}>
        <GlobalPauseBar frameless />
      </Group>
      <Group
        title={androidLocal ? t('sh_setNotifAndroidGroup') : t('sh_setNotifWinGroup')}
        note={androidLocal ? t('sh_setNotifAndroidNote') : t('sh_setNotifWinNote')}
      >
        <div className="lm-nt-panel-body">
          <DesktopToastSettings compact />
        </div>
      </Group>
      <Group title={t('sh_setNotifChannelsGroup')}>
        {channels.length ? (
          channels.map((channel) => {
            const on = channel.enabled !== false
            const soundLabel =
              channel.sound === 'silent'
                ? t('sh_setSoundSilent')
                : channel.sound === 'always'
                  ? t('sh_setSoundAlways')
                  : t('sh_setSoundSmart')
            const titleKey = channelTextKey[channel.type]
            return (
              <Row
                key={channel.id}
                title={
                  channel.type === 'toast' && androidLocal
                    ? t('sh_setNotifAndroidGroup')
                    : titleKey
                      ? t(titleKey)
                      : channel.type
                }
                hint={
                  channel.chatName ||
                  (channel.type === 'toast'
                    ? t('sh_setToastHint', {
                        window: channel.batchWindow || '4s',
                        sound: soundLabel,
                        cooldown: channel.soundCooldown || '1m',
                      })
                    : channel.id)
                }
              >
                <span className="set-chip" data-tone={on ? 'up' : undefined}>
                  {on ? t('sh_setChipEnabled') : t('sh_setChipDisabled')}
                </span>
              </Row>
            )
          })
        ) : (
          <Row
            title={<a href="#/notifications/setup">{t('sh_setNotifEmptyTitle')}</a>}
            hint={androidLocal ? t('sh_setNotifEmptyAndroidHint') : t('sh_setNotifEmptyWinHint')}
          />
        )}
      </Group>
      <Group>
        <Row
          title={androidLocal ? t('sh_setNotifManageAndroidTitle') : t('sh_setNotifManageWinTitle')}
          hint={androidLocal ? t('sh_setNotifManageAndroidHint') : t('sh_setNotifManageWinHint')}
          href="#/notifications"
        />
        {!feishu && <Row title={t('sh_setNotifFeishuTitle')} hint={t('sh_setNotifFeishuHint')} href="#/notifications/setup" />}
        <Row title={t('sh_setNotifTemplateTitle')} hint={t('sh_setNotifTemplateHint')} href="#/notifications" />
      </Group>
    </>
  )
}

function ComputersPane() {
  const { t } = useI18n()
  return (
    <>
      <Computers />
      <Group>
        <Row title={t('sh_setExploreTitle')} hint={t('sh_setExploreHint')} href="#/explore" />
      </Group>
    </>
  )
}

/* Every agent that connected today: the connected ones first, each with its logo, token and how busy it was. */
function AgentList() {
  const { now } = useApp()
  const { lang, t } = useI18n()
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
            agent.token && t('sh_setAgentToken', { token: agent.token }),
            agent.connected && t('sh_setAgentSince', { ago: ago(agent.since, now(), lang, t) }),
            agent.calls ? t('sh_setAgentCalls', { count: agent.calls }) : t('sh_setAgentNoCalls'),
          ]
            .filter(Boolean)
            .join(' · ')}
        >
          <span className="set-agent-state" data-live={agent.connected || undefined}>
            <Signal live={agent.connected} />
            {agent.connected
              ? t('sh_setAgentConnected')
              : t('sh_setAgentDisconnected', { ago: ago(agent.lastSeenAt, now(), lang, t) })}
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
      <Row title={t('settingsAccessCurrent')} hint={scopeName(scope, t)}>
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
  const { t } = useI18n()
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
      lead: androidCompanion ? t('sh_setAssistantCompanionLead') : t('paneAssistantLead'),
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
        <nav className="set-nav" ref={navRef} aria-label={t('sh_setNavAria')}>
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
