/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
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
import { useSystemUpdate } from './WebUpdate'

function normalizeHostURL(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : 'http://' + trimmed
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (!parsed.hostname) return null
    if (!parsed.port && parsed.protocol === 'http:') {
      parsed.port = '7444'
    }
    return parsed.origin
  } catch {
    return null
  }
}

export function AndroidHostSwitcherDialog({ close }: { close: () => void }) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const [info, refreshInfo] = useAndroidHostInfo()
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  const handleConnect = (event: React.FormEvent) => {
    event.preventDefault()
    const normalized = normalizeHostURL(address)
    if (!normalized) {
      setError(en ? 'Enter a valid LAN or Tailscale address, e.g. 100.64.0.10:7444' : '请输入有效的内网或 Tailscale 地址，例如 100.64.0.10:7444')
      return
    }
    setError('')
    triggerAndroidHaptic('confirm')
    const ok = switchAndroidToRemoteHost(normalized, name.trim() || new URL(normalized).host)
    if (!ok) {
      setError(en ? 'Failed to switch host.' : '切换远程主机失败，请检查地址后重试')
      return
    }
    close()
  }

  return (
    <Dialog
      title={en ? 'Connection Mode & Hosts' : '连接模式与主机切换'}
      close={close}
    >
      <div className="lm-android-switcher">
        <div className="lm-android-mode-card" data-active={info?.mode !== 'remote' ? 'true' : undefined}>
          <div className="lm-android-mode-meta">
            <strong>{en ? 'Built-in Engine + Cloud Sync (Recommended)' : '本机内置引擎 + 云同步（推荐）'}</strong>
            <p>
              {en
                ? 'Runs lgmon locally on Android, syncs all Windows/Linux devices over 4G/5G/Wi-Fi, and launches remote Bohemia.'
                : '在手机本机运行完整 lgmon 引擎，4G/5G/Wi-Fi 下随时登录云同步查看全部电脑与服务器，并远程调用波西米亚。'}
            </p>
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
              {en ? 'Switch' : '切回本机'}
            </button>
          ) : (
            <span className="set-chip" data-tone="up">
              {en ? 'Active' : '当前使用'}
            </span>
          )}
        </div>

        <form className="lm-android-host-form" onSubmit={handleConnect}>
          <label className="lm-android-field">
            <span>{en ? 'Connect directly to a LAN / Tailscale lgmon host' : '直连局域网 / Tailscale 电脑端 lgmon'}</span>
            <input
              className="lm-input"
              type="url"
              inputMode="url"
              placeholder={en ? '100.64.0.10:7444 or http://192.168.1.10:7444' : '100.64.0.10:7444 或 http://192.168.1.10:7444'}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </label>
          <label className="lm-android-field">
            <span>{en ? 'Display name (optional)' : '备注名称（选填）'}</span>
            <input
              className="lm-input"
              type="text"
              placeholder={en ? 'e.g. Home PC' : '例如：家里台式机'}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {error && <div className="lm-note" data-tone="down">{error}</div>}
          <div className="lm-android-form-actions">
            <button type="submit" className="lm-btn primary small">
              <Glyph name="external" size={14} />
              {en ? 'Connect host' : '连接远程主机'}
            </button>
          </div>
        </form>

        {info && info.savedHosts.length > 0 && (
          <div className="lm-android-saved">
            <div className="lm-android-saved-title">{en ? 'Saved hosts' : '已保存的远程主机'}</div>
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
                    <span className="set-chip" data-tone="up">{en ? 'Connected' : '已连接'}</span>
                  ) : (
                    <button
                      type="button"
                      className="lm-btn ghost small icon"
                      aria-label={en ? 'Remove host' : '删除主机'}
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
  const { lang } = useI18n()
  const en = lang === 'en'
  const [info, refreshInfo] = useAndroidHostInfo()
  const apkUpdate = useAndroidApkUpdate()
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [cacheCleared, setCacheCleared] = useState(false)
  const dev = !version || version === 'dev'
  const remoteMode = info?.mode === 'remote'
  const { update, checkNow } = useSystemUpdate(!dev && !remoteMode)

  if (!isAndroidApp()) return null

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

  return (
    <>
      <Group
        title={en ? 'Android Client' : 'Android 客户端'}
        note={
          en
            ? 'Native runtime controls for embedded engine, remote hosts, background keep-alive, and APK updates.'
            : '控制手机端内置引擎、远程电脑直连、后台保活服务、系统通知权限与 APK 应用内更新。'
        }
      >
        <Row
          title={en ? 'Connection mode' : '连接模式'}
          hint={
            remoteMode
              ? `${en ? 'Direct remote host' : '直连远程主机'}：${info?.serverName || info?.serverUrl}`
              : `${en ? 'Built-in lgmon engine' : '本机内置 lgmon 引擎'} · ${info?.deviceModel || 'Android'}`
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
            {en ? 'Switch host' : '切换主机'}
          </button>
        </Row>

        {!remoteMode && (
          <Row
            title={en ? 'Phone local monitoring mode' : '手机本机监控模式'}
            hint={
              localMonitorEnabled
                ? en
                  ? 'Enabled — shows this phone in the board sidebar so you can create local monitors.'
                  : '已开启：侧边栏将显示手机本机卡片，可在手机上创建本地面板与监控探测。'
                : en
                  ? 'Off (Companion mode) — focuses on synced PCs and servers without showing an empty phone board.'
                  : '默认关闭（伴侣模式）：专注查看同步的电脑与服务器，不在侧边栏显示空的手机看板。'
            }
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

        <Row
          title={en ? 'Background monitoring service' : '后台监控保活服务'}
          hint={
            en
              ? 'Keeps a lightweight status notification so Android preserves live alerting and cloud sync.'
              : '开启前台常驻状态通知，避免系统清理后台进程，确保告警通知与云同步持续在线。'
          }
        >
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
          title={en ? 'Android alert notifications' : 'Android 系统通知权限'}
          hint={
            notifyGranted
              ? en
                ? 'Enabled — alerts open directly to diagnostics.'
                : '已开启：告警将按严重级别弹出系统通知，点击直达诊断页。'
              : en
                ? 'Permission needed to show alert notifications.'
                : '尚未授予通知权限，开启后可即时接收服务异常与恢复提醒。'
          }
        >
          {notifyGranted ? (
            <button type="button" className="set-btn" onClick={() => openAndroidNotificationSettings()}>
              <Glyph name="bell" size={14} />
              {en ? 'Channel settings' : '通知频道设置'}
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
              {en ? 'Enable notifications' : '开启通知权限'}
            </button>
          )}
        </Row>

        {!dev && (
          <Row
            title={en ? 'Android APK update' : 'Android 客户端更新'}
            hint={
              remoteMode
                ? en
                  ? 'Switch back to the built-in engine to check and install Android APK updates.'
                  : '当前为直连远程主机模式，切回本机内置引擎后可检查并安装 Android 客户端更新。'
                : apkUpdate.state === 'downloading'
                  ? `${en ? 'Downloading' : '正在下载安装包'} ${pct}%…`
                  : apkUpdate.state === 'verifying'
                    ? en
                      ? 'Verifying SHA-256 checksum…'
                      : '正在核对 SHA-256 校验值…'
                    : apkUpdate.state === 'permission_required'
                      ? apkUpdate.message ||
                        (en
                          ? 'Allow lgmon to install unknown apps in system settings, then return to continue.'
                          : '请在系统设置中允许 lgmon 安装未知应用，授权返回后将自动继续安装。')
                      : apkUpdate.state === 'ready'
                        ? apkUpdate.message ||
                          (en
                            ? 'APK verified and ready to install.'
                            : '安装包已下载并校验完成，点击即可立即安装。')
                        : apkUpdate.state === 'installing'
                          ? en
                            ? 'Opening Android installer…'
                            : '已拉起系统安装界面…'
                          : apkUpdate.state === 'error'
                            ? apkUpdate.message || (en ? 'Update failed' : '更新失败，请重试')
                            : update?.state === 'checking'
                              ? en
                                ? 'Checking GitHub Releases…'
                                : '正在向 GitHub Releases 检查新版本…'
                              : update?.state === 'error'
                                ? update.message || (en ? 'Failed to check updates' : '检查更新失败，请稍后重试')
                                : canInstallApk
                                  ? `${en ? 'New version' : '发现新版本'} v${update.version}（SHA-256 自动校验）`
                                  : update?.state === 'none'
                                    ? `${en ? 'Up to date' : '已是最新版本'} · v${info?.version || version.replace(/^v/, '')}`
                                    : `${en ? 'Current' : '当前版本'} v${info?.version || version.replace(/^v/, '')}`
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
                {en ? 'Switch to local' : '切回本机'}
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
                    ? en
                      ? 'Continue install'
                      : '继续安装'
                    : apkUpdate.state === 'ready'
                      ? en
                        ? 'Install now'
                        : '立即安装'
                      : en
                        ? 'Download & Install'
                        : '下载并安装'}
              </button>
            ) : (
              <button
                type="button"
                className="set-btn"
                disabled={update?.state === 'checking'}
                onClick={() => {
                  triggerAndroidHaptic('tap')
                  void checkNow()
                }}
              >
                <Glyph name="refresh" size={14} />
                {update?.state === 'checking'
                  ? en
                    ? 'Checking…'
                    : '检查中…'
                  : en
                    ? 'Check APK update'
                    : '检查更新'}
              </button>
            )}
          </Row>
        )}

        {!remoteMode && (
          <Row
            title={en ? 'Restart local engine' : '重启本机内置引擎'}
            hint={
              restarting
                ? en
                  ? 'Restarting embedded lgmon engine…'
                  : '正在重启手机端内置 lgmon 引擎，请稍候…'
                : en
                  ? 'Reloads local SQLite, cloud sync, and network resolver without losing data.'
                  : '重新拉起内置 Go 引擎并刷新网络/DNS，所有配置与数据均会保留。'
            }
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
              {restarting ? (en ? 'Restarting…' : '重启中…') : en ? 'Restart engine' : '重启引擎'}
            </button>
          </Row>
        )}

        <Row
          title={en ? 'Clear WebView cache' : '清理界面缓存'}
          hint={
            cacheCleared
              ? en
                ? 'Cache cleared.'
                : '界面静态缓存已清理，登录态与监控数据不受影响。'
              : en
                ? 'Frees temporary browser cache without signing out.'
                : '清理 WebView 临时缓存，不影响云同步登录态与本地数据。'
          }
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
            {en ? 'Clear cache' : '清理缓存'}
          </button>
        </Row>
      </Group>

      {switcherOpen && <AndroidHostSwitcherDialog close={() => setSwitcherOpen(false)} />}
    </>
  )
}
