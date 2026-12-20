/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { allows, useGate } from './access'
import {
  clearAndroidWebCache,
  isAndroidApp,
  openAndroidNotificationSettings,
  removeAndroidSavedHost,
  requestAndroidNotificationPermission,
  restartAndroidEngine,
  setAndroidBackgroundService,
  setAndroidLocalMonitorEnabled,
  startAndroidApkUpdate,
  switchAndroidToLocalMode,
  switchAndroidToRemoteHost,
  triggerAndroidHaptic,
  useAndroidApkUpdate,
  useAndroidHostInfo,
} from './android'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { Dialog } from './parts'
import { Group, Row } from './settings-rows'
import { useApp } from './state'
import { useSystemUpdate } from './WebUpdate'

function normalizeHostURL(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : 'http://' + trimmed
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    const hasExplicitPort = /^https?:\/\/(?:\[[^\]]+\]|[^/:?#]+):\d+(?:[/?#]|$)/i.test(candidate)
    if (!parsed.port && parsed.protocol === 'http:' && !hasExplicitPort) {
      parsed.port = '7444'
    }
    return parsed.origin
  } catch {
    return null
  }
}

export function AndroidHostSwitcherDialog({ close, inPlace }: { close: () => void; inPlace?: boolean }) {
  const { t } = useI18n()
  const [info, refreshInfo] = useAndroidHostInfo()
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  const handleConnect = (event: React.FormEvent) => {
    event.preventDefault()
    const normalized = normalizeHostURL(address)
    if (!normalized) {
      setError(t('st_andErrInvalidHost'))
      return
    }
    setError('')
    triggerAndroidHaptic('confirm')
    const ok = switchAndroidToRemoteHost(normalized, name.trim() || new URL(normalized).host)
    if (!ok) {
      setError(t('st_andErrSwitchHost'))
      return
    }
    close()
  }

  return (
    <Dialog inPlace={inPlace} title={t('st_andDialogTitle')} close={close}>
      <div className="lm-android-switcher">
        <div className="lm-android-mode-card" data-active={info?.mode !== 'remote' ? 'true' : undefined}>
          <div className="lm-android-mode-meta">
            <strong>{t('st_andBuiltInTitle')}</strong>
            <p>{t('st_andBuiltInDesc')}</p>
          </div>
          {info?.mode === 'remote' ? (
            <button
              type="button"
              className="lm-btn primary small"
              onClick={() => {
                triggerAndroidHaptic('confirm')
                switchAndroidToLocalMode()
                close()
              }}
            >
              {t('st_andSwitchLocalBtn')}
            </button>
          ) : (
            <span className="set-chip" data-tone="up">
              {t('st_andActiveBadge')}
            </span>
          )}
        </div>

        <form className="lm-android-host-form" onSubmit={handleConnect}>
          <label className="lm-android-field">
            <span>{t('st_andDirectLabel')}</span>
            <input
              className="lm-input"
              type="text"
              inputMode="url"
              placeholder={t('st_andDirectPlaceholder')}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </label>
          <label className="lm-android-field">
            <span>{t('st_andAliasLabel')}</span>
            <input
              className="lm-input"
              type="text"
              placeholder={t('st_andAliasPlaceholder')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {error && (
            <div className="lm-note" data-tone="down">
              {error}
            </div>
          )}
          <div className="lm-android-form-actions">
            <button type="submit" className="lm-btn primary small">
              <Glyph name="external" size={14} />
              {t('st_andConnectBtn')}
            </button>
          </div>
        </form>

        {info && info.savedHosts.length > 0 && (
          <div className="lm-android-saved">
            <div className="lm-android-saved-title">{t('st_andSavedHostsTitle')}</div>
            {info.savedHosts.map((host) => {
              const active = info.mode === 'remote' && info.serverUrl === host.url
              return (
                <div key={host.url} className="lm-android-saved-row" data-active={active ? 'true' : undefined}>
                  <button
                    type="button"
                    className="lm-android-saved-pick"
                    onClick={() => {
                      triggerAndroidHaptic('confirm')
                      switchAndroidToRemoteHost(host.url, host.name)
                      close()
                    }}
                  >
                    <strong>{host.name || host.url}</strong>
                    <small>{host.url}</small>
                  </button>
                  {active ? (
                    <span className="set-chip" data-tone="up">
                      {t('st_andConnectedBadge')}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="lm-btn ghost small icon"
                      aria-label={t('st_andRemoveHostAria')}
                      onClick={() => {
                        removeAndroidSavedHost(host.url)
                        refreshInfo()
                      }}
                    >
                      <Glyph name="trash" size={14} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </Dialog>
  )
}

export function AndroidSettingsSection({ version }: { version: string }) {
  const { scope } = useApp()
  const { t } = useI18n()
  const gate = useGate()
  const android = isAndroidApp()
  const [info, refreshInfo] = useAndroidHostInfo()
  const apkUpdate = useAndroidApkUpdate()
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [cacheCleared, setCacheCleared] = useState(false)
  const dev = !version || version === 'dev'
  const remoteMode = info?.mode === 'remote'
  const { update, actionError, checkNow } = useSystemUpdate(android && !dev && !remoteMode, allows(scope, 'config'))

  if (!android) return null

  const bgEnabled = info?.backgroundService ?? true
  const localMonitorEnabled = info?.localMonitorEnabled ?? false
  const notifyGranted = info?.notificationsGranted ?? false
  const canInstallApk =
    !remoteMode &&
    update?.state === 'available' &&
    update.platform === 'android' &&
    !!update.downloadUrl &&
    update.downloadUrl.toLowerCase().endsWith('.apk') &&
    !!update.version
  const pct =
    apkUpdate.total && apkUpdate.total > 0 && apkUpdate.done
      ? Math.min(100, Math.round((apkUpdate.done / apkUpdate.total) * 100))
      : 0
  const displayVer = info?.version || version.replace(/^v/, '')

  return (
    <>
      <Group title={t('st_andGroupTitle')} note={t('st_andGroupNote')}>
        <Row
          title={t('st_andConnModeTitle')}
          hint={
            remoteMode
              ? t('st_andConnModeRemote', { host: info?.serverName || info?.serverUrl || '' })
              : t('st_andConnModeLocal', { model: info?.deviceModel || 'Android' })
          }
        >
          <button
            type="button"
            className="set-btn"
            onClick={() => {
              triggerAndroidHaptic('tap')
              setSwitcherOpen(true)
            }}
          >
            <Glyph name="computer" size={14} />
            {t('st_andSwitchHostBtn')}
          </button>
        </Row>

        {!remoteMode && (
          <Row
            title={t('st_andLocalMonTitle')}
            hint={localMonitorEnabled ? t('st_andLocalMonOn') : t('st_andLocalMonOff')}
          >
            <label className="lm-switch">
              <input
                type="checkbox"
                checked={localMonitorEnabled}
                onChange={(e) => {
                  triggerAndroidHaptic('tap')
                  setAndroidLocalMonitorEnabled(e.target.checked)
                  refreshInfo()
                }}
              />
              <span className="lm-switch-track" aria-hidden="true" />
            </label>
          </Row>
        )}

        <Row title={t('st_andBgTitle')} hint={t('st_andBgHint')}>
          <label className="lm-switch">
            <input
              type="checkbox"
              checked={bgEnabled}
              onChange={(e) => {
                triggerAndroidHaptic('tap')
                setAndroidBackgroundService(e.target.checked)
                refreshInfo()
              }}
            />
            <span className="lm-switch-track" aria-hidden="true" />
          </label>
        </Row>

        <Row
          title={t('st_andNotifPermTitle')}
          hint={notifyGranted ? t('st_andNotifPermOn') : t('st_andNotifPermOff')}
        >
          {notifyGranted ? (
            <button type="button" className="set-btn" onClick={() => openAndroidNotificationSettings()}>
              <Glyph name="bell" size={14} />
              {t('st_andNotifChannelBtn')}
            </button>
          ) : (
            <button
              type="button"
              className="set-btn"
              onClick={() => {
                requestAndroidNotificationPermission()
                setTimeout(refreshInfo, 600)
              }}
            >
              <Glyph name="bell" size={14} />
              {t('st_andNotifEnableBtn')}
            </button>
          )}
        </Row>

        {!dev && (
          <Row
            title={t('st_andApkUpdateTitle')}
            hint={
              remoteMode
                ? t('st_andApkRemoteHint')
                : apkUpdate.state === 'downloading'
                  ? t('st_andApkDownloading', { pct })
                  : apkUpdate.state === 'verifying'
                    ? t('st_andApkVerifying')
                    : apkUpdate.state === 'permission_required'
                      ? apkUpdate.message || t('st_andApkPermRequired')
                      : apkUpdate.state === 'ready'
                        ? apkUpdate.message || t('st_andApkReady')
                        : apkUpdate.state === 'installing'
                          ? t('st_andApkInstalling')
                          : apkUpdate.state === 'error'
                            ? apkUpdate.message || t('st_andApkError')
                            : actionError
                              ? actionError
                              : update?.state === 'checking'
                                ? t('st_andApkChecking')
                              : update?.state === 'error'
                                ? update.message || t('st_andApkCheckError')
                                : canInstallApk
                                  ? t('st_andApkNewVersion', { version: update.version })
                                  : update?.state === 'none'
                                    ? t('st_andApkUpToDate', { version: displayVer })
                                    : t('st_andApkCurrentVer', { version: displayVer })
            }
          >
            {remoteMode ? (
              <button
                type="button"
                className="set-btn"
                onClick={() => {
                  triggerAndroidHaptic('tap')
                  switchAndroidToLocalMode()
                }}
              >
                <Glyph name="computer" size={14} />
                {t('st_andSwitchToLocalBtn')}
              </button>
            ) : canInstallApk ? (
              <button
                type="button"
                className="lm-btn primary small"
                disabled={apkUpdate.state === 'downloading' || apkUpdate.state === 'verifying'}
                onClick={() => {
                  triggerAndroidHaptic('confirm')
                  startAndroidApkUpdate(update.downloadUrl!, update.sha256 || '', update.version || '')
                }}
              >
                <Glyph name="download" size={14} />
                {apkUpdate.state === 'downloading'
                  ? `${pct}%`
                  : apkUpdate.state === 'permission_required'
                    ? t('st_andApkContinueBtn')
                    : apkUpdate.state === 'ready'
                      ? t('st_andApkInstallNowBtn')
                      : t('st_andApkDownloadBtn')}
              </button>
            ) : (
              <button
                type="button"
                className="set-btn"
                disabled={update?.state === 'checking'}
                onClick={() => {
                  triggerAndroidHaptic('tap')
                  gate('config', t('st_andApkCheckBtn'), () => void checkNow())
                }}
              >
                <Glyph name="refresh" size={14} />
                {update?.state === 'checking' ? t('st_andApkCheckingBtn') : t('st_andApkCheckBtn')}
              </button>
            )}
          </Row>
        )}

        {!remoteMode && (
          <Row
            title={t('st_andRestartTitle')}
            hint={restarting ? t('st_andRestartBusyHint') : t('st_andRestartHint')}
          >
            <button
              type="button"
              className="set-btn"
              disabled={restarting}
              onClick={() => {
                triggerAndroidHaptic('warn')
                setRestarting(true)
                restartAndroidEngine()
                setTimeout(() => setRestarting(false), 3500)
              }}
            >
              <Glyph name="refresh" size={14} />
              {restarting ? t('st_andRestartingBtn') : t('st_andRestartBtn')}
            </button>
          </Row>
        )}

        <Row
          title={t('st_andCacheTitle')}
          hint={cacheCleared ? t('st_andCacheDoneHint') : t('st_andCacheHint')}
        >
          <button
            type="button"
            className="set-btn"
            onClick={() => {
              triggerAndroidHaptic('tap')
              clearAndroidWebCache()
              setCacheCleared(true)
            }}
          >
            <Glyph name="trash" size={14} />
            {t('st_andCacheBtn')}
          </button>
        </Row>
      </Group>

      {switcherOpen && <AndroidHostSwitcherDialog close={() => setSwitcherOpen(false)} />}
    </>
  )
}
