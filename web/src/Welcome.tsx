/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense, useRef, useState } from 'react'
import { isAndroidApp, setAndroidLocalMonitorEnabled, triggerAndroidHaptic, useAndroidHostInfo } from './android'
import { BrandMark } from './brand'
import { CloudLoginDialog } from './CloudAuth'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { useGate } from './access'
import { AgentCard } from './AgentCard'
import { useAgentSetup } from './agent-setup'
import { Dialog } from './parts'
import { firstPrompt } from './prompts'
import { useApp } from './state'
import type { BoardView } from './types'

const AndroidHostSwitcherDialog = lazy(() =>
  import('./AndroidSettings').then((value) => ({ default: value.AndroidHostSwitcherDialog })),
)

function useCreateBoard(complete?: () => void) {
  const { api, refresh } = useApp()
  const { t } = useI18n()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const pending = useRef(false)
  const gate = useGate()
  const create = (name: string, description = '') => gate('config', t('newBoard'), () => send(name, description))
  const send = (name: string, description: string) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    api
      .request<BoardView>('/boards', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim(), description: description.trim() }),
      })
      .then((board) => {
        refresh()
        window.location.hash = '#/boards/' + encodeURIComponent(board.id)
        complete?.()
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : t('newBoardCreateFailed')))
      .finally(() => {
        pending.current = false
        setBusy(false)
      })
  }
  return { busy, error, create }
}

/*
 * The very first screen. Sending one message to an agent is the whole setup, so that comes first; building the
 * board by hand stays right below for anyone who prefers it.
 */
export function Welcome() {
  const { cloudStatus, cloudDevices } = useApp()
  const { lang, t } = useI18n()
  const android = isAndroidApp()
  const [androidHost, refreshAndroidHost] = useAndroidHostInfo()
  const [loginOpen, setLoginOpen] = useState(false)
  const [hostOpen, setHostOpen] = useState(false)
  const [name, setName] = useState(() => t('defaultBoardName'))
  const { busy, error, create } = useCreateBoard()
  const setup = useAgentSetup()
  const en = lang === 'en'

  if (android && androidHost?.mode !== 'remote' && !androidHost?.localMonitorEnabled) {
    const loggedIn = !!cloudStatus?.loggedIn
    const syncedCount = cloudDevices.filter((d) => !d.isCurrent).length
    return (
      <div className="lm-page">
        <div className="lm-android-welcome">
          <BrandMark size={52} />
          <h1>{en ? 'Welcome to lgmon' : '欢迎使用 lgmon'}</h1>
          <p className="lead">
            {loggedIn
              ? en
                ? syncedCount > 0
                  ? 'Your account is connected, but no boards have been created on your synced PCs or servers yet.'
                  : 'Your account is connected. Sign in to the same Cloud Sync account on your Windows or Linux computer to view its boards and run remote Bohemia here.'
                : syncedCount > 0
                  ? '云同步账号已连接，同步过来的电脑/服务器暂未创建监控面板。请先在电脑端创建面板，稍后会自动同步到这里。'
                  : '云同步账号已登录。请在你常用的 Windows / Linux 电脑或服务器上登录同一个云同步账号，所有服务看板、资源监控和远端波西米亚会自动出现在这里。'
              : en
                ? 'Sign in to Cloud Sync to monitor all your PCs and servers from your phone, receive real-time alerts, and run remote Bohemia.'
                : '登录云同步账号，在手机上随时查看你所有电脑与服务器的服务状态、接收实时告警，并远程指挥波西米亚排查问题。'}
          </p>
          <div className="lm-android-welcome-actions">
            {!loggedIn ? (
              <button
                type="button"
                className="lm-btn primary"
                onClick={() => {
                  triggerAndroidHaptic('tap')
                  setLoginOpen(true)
                }}
              >
                <Glyph name="cloud" size={16} />
                {en ? 'Sign in to Cloud Sync' : '登录云同步账号'}
              </button>
            ) : (
              <a className="lm-btn primary" href="#/settings/account">
                <Glyph name="cloud" size={16} />
                {en ? 'Manage synced devices' : '查看已绑定设备'}
              </a>
            )}
            <button
              type="button"
              className="lm-btn"
              onClick={() => {
                triggerAndroidHaptic('tap')
                setHostOpen(true)
              }}
            >
              <Glyph name="computer" size={16} />
              {en ? 'Connect LAN / Tailscale host' : '直连局域网 / Tailscale 主机'}
            </button>
          </div>
          <p className="lm-android-welcome-foot">
            {en
              ? 'Phones default to Companion Mode without an empty local board. '
              : '手机端默认采用伴侣模式，不额外建立空的手机看板。'}
            <button
              type="button"
              className="lm-link-btn"
              onClick={() => {
                triggerAndroidHaptic('tap')
                setAndroidLocalMonitorEnabled(true)
                refreshAndroidHost()
              }}
            >
              {en ? 'Enable phone-local monitoring instead' : '如需在手机本机新建探测面板，点此开启'}
            </button>
          </p>
        </div>
        {loginOpen && <CloudLoginDialog close={() => setLoginOpen(false)} />}
        {hostOpen && (
          <Suspense fallback={null}>
            <AndroidHostSwitcherDialog close={() => setHostOpen(false)} />
          </Suspense>
        )}
      </div>
    )
  }

  return (
    <div className="lm-page">
      <div className="lm-welcome">
        <div>
          <BrandMark size={48} />
          <h1>{t('welcomeTitle')}</h1>
          <p className="lead">{t('welcomeLead')}</p>
          <AgentCard
            title={t('welcomeAgentTitle')}
            lead={t('welcomeAgentLead')}
            text={firstPrompt(name, '', setup, '', lang)}
          />
          <form
            className="lm-welcome-manual"
            onSubmit={(event) => {
              event.preventDefault()
              create(name)
            }}
          >
            <span>{t('welcomeManualHint')}</span>
            <input
              className="lm-input"
              aria-label={t('welcomeBoardNameAria')}
              required
              maxLength={40}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <button className="lm-btn" disabled={busy}>
              {t('newBoard')}
            </button>
          </form>
          {error && <p className="lm-error">{error}</p>}
        </div>
      </div>
    </div>
  )
}

export function NewBoard({ close }: { close: () => void }) {
  const { lang, t } = useI18n()
  const [name, setName] = useState(''),
    [description, setDescription] = useState('')
  const { busy, error, create } = useCreateBoard(close)
  const setup = useAgentSetup()
  return (
    <Dialog
      title={t('newBoard')}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            {t('cancel')}
          </button>
          <button className="lm-btn primary" form="lm-new-board" disabled={busy}>
            {t('newBoardCreate')}
          </button>
        </>
      }
    >
      <p className="lm-muted" style={{ margin: 0 }}>
        {t('newBoardHint')}
      </p>
      <form
        id="lm-new-board"
        style={{ display: 'grid', gap: 14 }}
        onSubmit={(event) => {
          event.preventDefault()
          create(name, description)
        }}
      >
        <label className="lm-field">
          {t('boardNameLabel')}
          <input
            className="lm-input"
            required
            maxLength={40}
            placeholder={t('newBoardPlaceholder')}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="lm-field">
          {t('newBoardDescOptional')}
          <input
            className="lm-input"
            maxLength={200}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
      </form>
      <AgentCard
        art={false}
        title={t('newBoardAgentTitle')}
        lead={t('newBoardAgentLead')}
        text={firstPrompt(name, description, setup, '', lang)}
      />
    </Dialog>
  )
}
