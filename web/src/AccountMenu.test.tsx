/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AccountMenu } from './AccountMenu'
import { API } from './api'
import { I18nProvider } from './i18n'
import { State } from './state'

describe('AccountMenu', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens popover from local avatar, supports choosing avatar and shuffling avatar', async () => {
    const profilePuts: unknown[] = []
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith('/api/v1/stream')) {
        return new Response(new ReadableStream(), { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (url.endsWith('/api/v1/lan')) {
        return json({
          visible: true,
          web: false,
          name: 'LFen-FunPlus',
          hostname: 'LFen-FunPlus',
          fingerprint: 'abcdef1234567890',
          avatar: 'fiora-0',
          pending: 0,
        })
      }
      if (url.endsWith('/api/v1/cloud/status')) {
        return json({ loggedIn: true, email: 'fli.gda@foxmail.com', deviceId: 'dev-1', deviceName: 'LFen-FunPlus' })
      }
      if (url.endsWith('/api/v1/departments')) {
        return json({ me: 'self', departments: [] })
      }
      if (url.endsWith('/api/v1/profile') && init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body || '{}'))
        profilePuts.push(parsed)
        return json({ nickname: 'LFen-FunPlus', avatar: 'fiora-2', createdAt: 1, updatedAt: 2 })
      }
      if (url.endsWith('/api/v1/config/targets')) return json({ targets: [] })
      if (url.endsWith('/api/v1/config/notifiers')) return json({ feishuApps: [], notifiers: [] })
      if (url.endsWith('/api/v1/query')) return json({ columns: [], rows: [] })
      if (url.endsWith('/api/v1/ui/lang')) return json({ lang: 'zh' })
      if (url.endsWith('/api/v1/guide')) return json({ install: {}, state: {} })
      if (url.endsWith('/api/v1/notifications/pause')) return json({ active: false })
      return json([])
    }
    vi.stubGlobal('fetch', mockFetch)
    const api = new API('token', mockFetch)

    render(
      <I18nProvider>
        <State api={api} scope="config" theme="light" keep={false}>
          <AccountMenu size={26} />
        </State>
      </I18nProvider>,
    )

    const trigger = await screen.findByRole('button', { name: /LFen-FunPlus/ })
    await userEvent.click(trigger)

    const menu = await screen.findByRole('menu', { name: '我的账户' })
    expect(menu).toBeInTheDocument()
    expect(screen.getByText('fli.gda@foxmail.com')).toBeInTheDocument()

    // Shuffle avatar directly from the popover.
    await userEvent.click(screen.getByRole('menuitem', { name: '随机换一个头像' }))
    await waitFor(() => expect(profilePuts).toContainEqual({ shuffle: true }))

    // Open AvatarPicker dialog from the menu.
    await userEvent.click(screen.getByRole('menuitem', { name: '选择头像' }))
    expect(await screen.findByRole('dialog', { name: '选择头像' })).toBeInTheDocument()
  })
})
