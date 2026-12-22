/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AndroidSettingsSection } from './AndroidSettings'
import {
  androidDeviceCopy,
  getAndroidHostInfo,
  isAndroidApp,
  isAndroidCompanionMode,
  isEmptyAndroidCompanionDevice,
  readAndroidClipboard,
  registerAndroidBackHandler,
  setAndroidLocalMonitorEnabled,
  syncAndroidTheme,
} from './android'
import type { LgmonAndroidBridge } from './android'
import { API } from './api'
import { copyText, downloadText } from './export'
import { I18nProvider } from './i18n'
import { MobileBottomNav } from './MobileBottomNav'
import { OSBadge, formatOS } from './os'
import { State } from './state'
import { WebUpdatePill } from './WebUpdate'

type TestWin = Window & {
  lgmonAndroid?: boolean
  LgmonAndroid?: LgmonAndroidBridge
  __lgmonAndroidBack?: () => boolean
}

function installAndroidBridge(bridge: LgmonAndroidBridge) {
  const w = window as unknown as TestWin
  w.lgmonAndroid = true
  w.LgmonAndroid = bridge
  document.documentElement.dataset.android = '1'
}

afterEach(() => {
  cleanup()
  const w = window as unknown as TestWin
  delete w.lgmonAndroid
  delete w.LgmonAndroid
  delete w.__lgmonAndroidBack
  delete document.documentElement.dataset.android
  vi.restoreAllMocks()
})

describe('Android host bridge & UI parity', () => {
  it('recognizes Android OS family and renders badge', () => {
    expect(formatOS('Android 16')).toEqual({ family: 'android', label: 'Android 16', short: 'Android 16' })
    expect(formatOS('android')).toEqual({ family: 'android', label: 'Android', short: 'Android' })

    const { container } = render(<OSBadge os="Android 16" compact />)
    const tag = container.querySelector('.lm-os-tag')
    expect(tag?.getAttribute('data-os')).toBe('android')
    expect(tag?.textContent).toContain('Android 16')
  })

  it('reads Android host info and syncs theme colors', () => {
    const setTheme = vi.fn()
    installAndroidBridge({
      setTheme,
      getHostInfo: () =>
        JSON.stringify({
          version: '0.42.0',
          versionCode: 4200,
          sdkInt: 36,
          deviceModel: 'Pixel 9 Pro',
          mode: 'local',
          serverUrl: 'http://127.0.0.1:7444',
          serverName: '本机引擎',
          backgroundService: true,
          notificationsGranted: true,
          savedHosts: [{ url: 'http://100.64.0.10:7444', name: 'Office PC' }],
        }),
    })

    expect(isAndroidApp()).toBe(true)
    const info = getAndroidHostInfo()
    expect(info?.deviceModel).toBe('Pixel 9 Pro')
    expect(info?.mode).toBe('local')
    expect(info?.savedHosts).toHaveLength(1)

    syncAndroidTheme('dark')
    expect(setTheme).toHaveBeenCalledWith('dark', '#262624')
    syncAndroidTheme('light')
    expect(setTheme).toHaveBeenCalledWith('light', '#faf9f5')

    // When the newer Android APK bridge exposes setAppearance, prefer passing live bg + accent + onAccent.
    const setAppearance = vi.fn()
    installAndroidBridge({ setTheme, setAppearance })
    syncAndroidTheme('dark', '#0c1720', '#2dd4bf', '#14161f')
    expect(setAppearance).toHaveBeenCalledWith('dark', '#0c1720', '#2dd4bf', '#14161f')
    syncAndroidTheme('light', 'not-a-hex', '#0f766e', '#ffffff')
    expect(setAppearance).toHaveBeenCalledWith('light', '#faf9f5', '#0f766e', '#ffffff')
  })

  it('delegates file download and clipboard copy to Android bridge', async () => {
    const saveTextFile = vi.fn(() => true)
    const copyTextMock = vi.fn(() => true)
    installAndroidBridge({ saveTextFile, copyText: copyTextMock })

    downloadText('alerts.csv', 'a,b\n1,2', 'text/csv')
    expect(saveTextFile).toHaveBeenCalledWith('alerts.csv', 'a,b\n1,2', 'text/csv')

    const ok = await copyText('lgmon-secret-free-snippet')
    expect(ok).toBe(true)
    expect(copyTextMock).toHaveBeenCalledWith('lgmon-secret-free-snippet')
  })

  it('renders frosted MobileBottomNav only inside Android app and handles Bohemia toggle', () => {
    const toggle = vi.fn()
    const first = render(
      <I18nProvider>
        <MobileBottomNav
          hash="#/boards/main"
          boardsHref="#/boards/main"
          boardsActive
          devicesHref="#/devices"
          devicesActive={false}
          alertsCount={3}
          guest={false}
          assistantOpen={false}
          onToggleAssistant={toggle}
        />
      </I18nProvider>,
    )
    expect(screen.queryByRole('navigation', { name: '底部导航' })).toBeNull()
    first.unmount()

    const haptic = vi.fn()
    installAndroidBridge({ haptic })
    render(
      <I18nProvider>
        <MobileBottomNav
          hash="#/boards/main"
          boardsHref="#/boards/main"
          boardsActive
          devicesHref="#/cloud/dev-pc/devices"
          devicesActive={false}
          alertsCount={3}
          guest={false}
          assistantOpen={false}
          onToggleAssistant={toggle}
        />
      </I18nProvider>,
    )

    const nav = screen.getByRole('navigation', { name: '底部导航' })
    expect(nav).toBeInTheDocument()
    expect(nav.textContent).toContain('3')

    const bohemiaBtn = screen.getByRole('button', { name: /波西米亚/ })
    fireEvent.click(bohemiaBtn)
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(haptic).toHaveBeenCalledWith('tap')
    cleanup()

    // Even if boardsActive is true on #/cloud/dev-pc/devices, only the Devices tab may be highlighted.
    render(
      <I18nProvider>
        <MobileBottomNav
          hash="#/cloud/dev-pc/devices"
          boardsHref="#/cloud/dev-pc/boards/main"
          boardsActive
          devicesHref="#/cloud/dev-pc/devices"
          devicesActive
          alertsCount={0}
          guest={false}
          assistantOpen={false}
          onToggleAssistant={toggle}
        />
      </I18nProvider>,
    )
    const links = screen.getAllByRole('link')
    const activeLinks = links.filter((el) => el.getAttribute('aria-current') === 'page')
    expect(activeLinks).toHaveLength(1)
    expect(activeLinks[0].getAttribute('href')).toBe('#/cloud/dev-pc/devices')
  })

  it('activates Android Companion Mode by default, filters empty phone cards, and adapts device copy', () => {
    expect(isAndroidCompanionMode(null, 0)).toBe(false)
    expect(androidDeviceCopy('激活这台电脑')).toBe('激活这台电脑')

    const setLocal = vi.fn(() => true)
    const readClip = vi.fn(() => 'LGMON-AAAAA-BBBBB-CCCCC-DDDDD')
    installAndroidBridge({
      setLocalMonitorEnabled: setLocal,
      readClipboard: readClip,
      getHostInfo: () =>
        JSON.stringify({
          version: '0.42.1',
          versionCode: 4201,
          sdkInt: 36,
          deviceModel: 'Pixel 9',
          mode: 'local',
          serverUrl: 'http://127.0.0.1:7444',
          serverName: 'Pixel 9',
          backgroundService: true,
          localMonitorEnabled: false,
          notificationsGranted: true,
          savedHosts: [],
        }),
    })

    const info = getAndroidHostInfo()
    expect(info?.localMonitorEnabled).toBe(false)
    expect(isAndroidCompanionMode(info, 0)).toBe(true)
    expect(isAndroidCompanionMode(info, 1)).toBe(false)
    expect(isAndroidCompanionMode({ ...info!, localMonitorEnabled: true }, 0)).toBe(false)
    expect(isAndroidCompanionMode({ ...info!, mode: 'remote' }, 0)).toBe(false)

    expect(isEmptyAndroidCompanionDevice({ os: 'Android 16', boards: [], totalCount: 0 })).toBe(true)
    expect(isEmptyAndroidCompanionDevice({ os: 'Android 16', boards: [{ id: 'b1' }], totalCount: 1 })).toBe(false)
    expect(isEmptyAndroidCompanionDevice({ os: 'windows/11', boards: [], totalCount: 0 })).toBe(false)

    expect(androidDeviceCopy('激活后这台电脑会记住它，每台电脑都能登录')).toBe(
      '激活后这台设备会记住它，每台设备都能登录',
    )
    expect(readAndroidClipboard()).toBe('LGMON-AAAAA-BBBBB-CCCCC-DDDDD')
    expect(setAndroidLocalMonitorEnabled(true)).toBe(true)
    expect(setLocal).toHaveBeenCalledWith(true)
  })

  it('handles Android back navigation priority: dialog -> drawer -> assistant -> route -> root exit', () => {
    const closeDrawer = vi.fn()
    const closePalette = vi.fn()
    const closeShortcuts = vi.fn()
    const closeAssistant = vi.fn()
    const state = {
      drawerOpen: true,
      paletteOpen: false,
      shortcutsOpen: false,
      assistantOpen: true,
      hash: '#/alerts',
      defaultBoardHash: '#/boards/main',
    }
    const unregister = registerAndroidBackHandler(() => ({
      ...state,
      closeDrawer,
      closePalette,
      closeShortcuts,
      closeAssistant,
    }))
    const back = (window as unknown as TestWin).__lgmonAndroidBack!

    // 1. Drawer closes first.
    expect(back()).toBe(true)
    expect(closeDrawer).toHaveBeenCalledTimes(1)
    state.drawerOpen = false

    // 2. Bohemia closes next.
    expect(back()).toBe(true)
    expect(closeAssistant).toHaveBeenCalledTimes(1)
    state.assistantOpen = false

    // 3. Non-root route navigates back.
    const historyBack = vi.spyOn(window.history, 'back').mockImplementation(() => {})
    Object.defineProperty(window.history, 'length', { value: 3, configurable: true })
    expect(back()).toBe(true)
    expect(historyBack).toHaveBeenCalledTimes(1)

    // 4. Root board returns false so Android can handle double-back exit.
    state.hash = '#/boards/main'
    expect(back()).toBe(false)

    unregister()
    expect((window as unknown as TestWin).__lgmonAndroidBack).toBeUndefined()
  })

  it('routes WebUpdatePill on Android to native APK updater instead of desktop window handoff', async () => {
    const startApkUpdate = vi.fn(() => true)
    const haptic = vi.fn()
    installAndroidBridge({
      startApkUpdate,
      haptic,
      getHostInfo: () =>
        JSON.stringify({
          version: '0.42.1',
          versionCode: 42001,
          sdkInt: 36,
          deviceModel: 'Pixel 9',
          mode: 'local',
          serverUrl: 'http://127.0.0.1:7444',
          serverName: 'Pixel 9',
          backgroundService: true,
          localMonitorEnabled: false,
          notificationsGranted: true,
          savedHosts: [],
        }),
    })

    const requests: string[] = []
    const api = new API('fake-token')
    vi.spyOn(api, 'query').mockResolvedValue([])
    vi.spyOn(api, 'request').mockImplementation(async (path: string, init?: RequestInit) => {
      requests.push(`${init?.method || 'GET'} ${path}`)
      if (path === '/guide') {
        return { version: '0.42.1', steps: [], monitors: [], boards: [], collectors: [], rules: [], notifiers: [] }
      }
      if (path === '/system/update') {
        return {
          state: 'available',
          current: '0.42.1',
          version: '0.42.2',
          platform: 'android',
          downloadUrl: 'https://github.com/LFenX/lg-monitor/releases/download/v0.42.2/lgmon-android-0.42.2.apk',
          sha256: 'a'.repeat(64),
        }
      }
      return {}
    })

    window.location.hash = '#/boards/main'
    render(
      <I18nProvider>
        <State api={api} scope="config" theme="light">
          <WebUpdatePill compact />
        </State>
      </I18nProvider>,
    )

    const btn = await screen.findByRole('button', { name: /v0\.42\.1 → v0\.42\.2/ })
    fireEvent.click(btn)

    expect(startApkUpdate).toHaveBeenCalledWith(
      'https://github.com/LFenX/lg-monitor/releases/download/v0.42.2/lgmon-android-0.42.2.apk',
      'a'.repeat(64),
      '0.42.2',
    )
    expect(window.location.hash).toBe('#/settings/general')
    expect(requests.filter((r) => r === 'POST /system/update')).toHaveLength(0)
  })

  it('guards AndroidSettingsSection against desktop installers in remote mode and renders permission_required state', async () => {
    const startApkUpdate = vi.fn(() => true)
    installAndroidBridge({
      startApkUpdate,
      getHostInfo: () =>
        JSON.stringify({
          version: '0.42.1',
          versionCode: 42001,
          sdkInt: 36,
          deviceModel: 'Pixel 9',
          mode: 'remote',
          serverUrl: 'http://100.64.0.10:7444',
          serverName: 'Office PC',
          backgroundService: true,
          localMonitorEnabled: false,
          notificationsGranted: true,
          savedHosts: [],
        }),
    })

    const api = new API('fake-token')
    vi.spyOn(api, 'query').mockResolvedValue([])
    vi.spyOn(api, 'request').mockImplementation(async (path: string) => {
      if (path === '/system/update') {
        return {
          state: 'available',
          current: '0.42.1',
          version: '0.42.2',
          platform: 'windows',
          downloadUrl: 'https://github.com/LFenX/lg-monitor/releases/download/v0.42.2/lgmon-setup-0.42.2.exe',
          sha256: 'b'.repeat(64),
        }
      }
      return {}
    })

    const { unmount } = render(
      <I18nProvider>
        <State api={api} scope="config" theme="light">
          <AndroidSettingsSection version="0.42.1" />
        </State>
      </I18nProvider>,
    )

    expect(screen.getByText(/直连远程主机模式，切回本机内置引擎后可检查并安装/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下载并安装' })).toBeNull()
    unmount()

    // Local mode: verify permission_required & ready event transitions
    installAndroidBridge({
      startApkUpdate,
      getHostInfo: () =>
        JSON.stringify({
          version: '0.42.1',
          versionCode: 42001,
          sdkInt: 36,
          deviceModel: 'Pixel 9',
          mode: 'local',
          serverUrl: 'http://127.0.0.1:7444',
          serverName: 'Pixel 9',
          backgroundService: true,
          localMonitorEnabled: false,
          notificationsGranted: true,
          savedHosts: [],
        }),
    })

    const localApi = new API('fake-token')
    vi.spyOn(localApi, 'query').mockResolvedValue([])
    vi.spyOn(localApi, 'request').mockImplementation(async (path: string) => {
      if (path === '/system/update') {
        return {
          state: 'available',
          current: '0.42.1',
          version: '0.42.2',
          platform: 'android',
          downloadUrl: 'https://github.com/LFenX/lg-monitor/releases/download/v0.42.2/lgmon-android-0.42.2.apk',
          sha256: 'c'.repeat(64),
        }
      }
      return {}
    })

    render(
      <I18nProvider>
        <State api={localApi} scope="config" theme="light">
          <AndroidSettingsSection version="0.42.1" />
        </State>
      </I18nProvider>,
    )

    await waitFor(() => expect(screen.getByRole('button', { name: '下载并安装' })).toBeInTheDocument())
    act(() => {
      window.dispatchEvent(
        new CustomEvent('lgmon-android-update', {
          detail: {
            state: 'permission_required',
            version: '0.42.2',
            message: '请在系统设置中允许 lgmon 安装未知应用，开启后返回将自动继续安装',
          },
        }),
      )
    })
    expect(screen.getByText(/允许 lgmon 安装未知应用/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '继续安装' })).toBeInTheDocument()
  })
})
