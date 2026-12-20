/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API } from './api'
import { I18nProvider } from './i18n'
import { State } from './state'
import type { SystemReleasesResult } from './types'
import { VersionRollbackRow } from './VersionRollback'

const CJK = /[\u4e00-\u9fff]/

const sampleReleases: SystemReleasesResult = {
  current: '0.45.0',
  platform: 'windows',
  minRollbackVersion: '0.45.0',
  releases: [
    {
      version: '0.46.0',
      notes: 'Future patch release',
      page: 'https://github.com/LFenX/lg-monitor/releases/tag/v0.46.0',
      published: '2026-12-25T00:00:00Z',
      file: 'lgmon-setup-0.46.0.exe',
      downloadUrl: 'https://github.com/LFenX/lg-monitor/releases/download/v0.46.0/lgmon-setup-0.46.0.exe',
      size: 16_000_000,
      available: true,
      current: false,
      latest: true,
      older: false,
      newer: true,
      supportsRollback: true,
    },
    {
      version: '0.45.0',
      notes: 'UIDIY + Version Rollback',
      page: 'https://github.com/LFenX/lg-monitor/releases/tag/v0.45.0',
      published: '2026-12-20T00:00:00Z',
      file: 'lgmon-setup-0.45.0.exe',
      downloadUrl: 'https://github.com/LFenX/lg-monitor/releases/download/v0.45.0/lgmon-setup-0.45.0.exe',
      size: 15_800_000,
      available: true,
      current: true,
      latest: false,
      older: false,
      newer: false,
      supportsRollback: true,
    },
    {
      version: '0.44.1',
      notes: 'Pre-rollback historical build',
      page: 'https://github.com/LFenX/lg-monitor/releases/tag/v0.44.1',
      published: '2026-12-10T00:00:00Z',
      file: 'lgmon-setup-0.44.1.exe',
      downloadUrl: 'https://github.com/LFenX/lg-monitor/releases/download/v0.44.1/lgmon-setup-0.44.1.exe',
      size: 15_200_000,
      available: true,
      current: false,
      latest: false,
      older: true,
      newer: false,
      supportsRollback: false,
    },
  ],
}

function makeStubAPI(onRollback?: (body: Record<string, unknown>) => void) {
  return new API('fake-token', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('/api/v1', '')
    if (path === '/stream')
      return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
    if (path === '/system/releases') return Response.json(sampleReleases)
    if (path === '/system/update' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}')) as Record<string, unknown>
      onRollback?.(body)
      return Response.json({
        state: 'window',
        mode: 'rollback',
        current: '0.45.0',
        version: body.version,
        platform: 'windows',
      })
    }
    if (path === '/notifiers') return Response.json({ notifiers: [] })
    if (path === '/notifications/pause') return Response.json({ paused: false, until: null })
    if (path === '/guide')
      return Response.json({
        product: 'lgmon',
        version: '0.45.0',
        scope: 'admin',
        canConfigure: true,
        install: { executable: 'lgmon', home: 'home', personal: true, url: 'http://127.0.0.1:7444' },
        state: {},
        collectors: [],
        steps: [],
        modules: [],
        workflow: [],
      })
    return Response.json([])
  }) as typeof fetch)
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  const host = window as unknown as {
    lgmonLauncher?: boolean
    chrome?: { webview?: { postMessage: (msg: string) => void } }
  }
  delete host.lgmonLauncher
  delete host.chrome
  vi.restoreAllMocks()
})

describe('VersionRollback UI & pre-rollback legacy warning', () => {
  it('lists releases with rollback capability badges, warns prominently on < 0.45.0, and dispatches rollback in web mode', async () => {
    const user = userEvent.setup()
    const calls: Record<string, unknown>[] = []
    const api = makeStubAPI((body) => calls.push(body))

    render(
      <I18nProvider initialLocale="zh">
        <State api={api} scope="admin" guest={false} theme="light" keep={false}>
          <VersionRollbackRow version="0.45.0" />
        </State>
      </I18nProvider>,
    )

    await user.click(screen.getByRole('button', { name: /版本历史/ }))
    const dialog = await screen.findByRole('dialog', { name: '版本历史与回滚' })

    // Verify all 3 releases & badges render
    await waitFor(() => expect(within(dialog).getByText('v0.44.1')).toBeInTheDocument())
    expect(within(dialog).getByText('当前版本')).toBeInTheDocument()
    expect(within(dialog).getByText('最新')).toBeInTheDocument()
    expect(within(dialog).getAllByText('支持回滚').length).toBe(2)
    expect(within(dialog).getByText('无回滚功能')).toBeInTheDocument()

    // Selecting v0.46.0 (supportsRollback=true) does NOT show the pre-rollback warning
    await user.click(within(dialog).getByRole('button', { name: /更新到此版本/ }))
    expect(within(dialog).getByText('确认更新到 v0.46.0？')).toBeInTheDocument()
    expect(within(dialog).queryByText(/不包含回滚功能/)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '取消' }))

    // Selecting v0.44.1 (supportsRollback=false) MUST show prominent warning about needing to update to latest before rolling back again
    await user.click(within(dialog).getByRole('button', { name: /回滚到此版本/ }))
    const warn = within(dialog).getByRole('alert')
    expect(warn).toHaveTextContent('注意：该历史版本不包含回滚功能')
    expect(warn).toHaveTextContent('v0.45.0')
    expect(warn).toHaveTextContent('只能先在应用内更新回最新版本，再执行回滚')

    // Confirm dispatches POST /api/v1/system/update { action: 'rollback', version: '0.44.1' }
    await user.click(within(dialog).getByRole('button', { name: /确认回滚并重启/ }))
    await waitFor(() => expect(calls).toEqual([{ action: 'rollback', version: '0.44.1' }]))
    expect(within(dialog).getByText(/已在 lgmon 桌面窗口中启动 v0\.44\.1 切换/)).toBeInTheDocument()
  })

  it('sends update-rollback IPC message in desktop launcher mode and renders zero Chinese in English locale', async () => {
    const user = userEvent.setup()
    const posted: string[] = []
    const host = window as unknown as {
      lgmonLauncher?: boolean
      chrome?: { webview?: { postMessage: (msg: string) => void } }
    }
    host.lgmonLauncher = true
    host.chrome = { webview: { postMessage: (msg) => posted.push(msg) } }

    const api = makeStubAPI()
    render(
      <I18nProvider initialLocale="en">
        <State api={api} scope="admin" guest={false} theme="dark" keep={false}>
          <VersionRollbackRow version="0.45.0" />
        </State>
      </I18nProvider>,
    )

    const openBtn = await screen.findByRole('button', { name: /Version History/ })
    await user.click(openBtn)
    const dialog = await screen.findByRole('dialog', { name: 'Version History & Rollback' })
    await waitFor(() => expect(within(dialog).getByText('v0.44.1')).toBeInTheDocument())
    expect(within(dialog).getByText('No Rollback')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: /Roll Back/ }))
    const warn = within(dialog).getByRole('alert')
    expect(warn).toHaveTextContent('Warning: This release predates version rollback')
    expect(warn).toHaveTextContent('update to the latest release')
    expect(dialog.textContent || '').not.toMatch(CJK)

    await user.click(within(dialog).getByRole('button', { name: /Confirm Rollback & Restart/ }))
    expect(posted.some((raw) => raw.includes('"type":"update-rollback"') && raw.includes('"version":"0.44.1"'))).toBe(
      true,
    )
  })
})
