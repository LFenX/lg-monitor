/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { API } from './api'
import { StorageSettings } from './StorageSettings'
import { AppEnvContext, AppLiveContext, AppNavContext } from './state'
import type { AppEnvState, AppLiveState, AppNavState } from './state'
import type { ArchiveListResult, StorageStatus } from './types'

const baseStorage: StorageStatus = {
  home: 'C:\\FakeData',
  defaultHome: 'C:\\FakeData',
  redirected: false,
  dataBytes: 24 * 1024 * 1024,
  dbBytes: 20 * 1024 * 1024,
  configBytes: 2 * 1024 * 1024,
  logsBytes: 1 * 1024 * 1024,
  otherBytes: 1 * 1024 * 1024,
  fileCount: 12,
  currentDrive: {
    root: 'C:\\',
    totalBytes: 256 * 1024 ** 3,
    freeBytes: 42 * 1024 ** 3,
    usedBytes: 214 * 1024 ** 3,
    current: true,
  },
  drives: [
    {
      root: 'C:\\',
      totalBytes: 256 * 1024 ** 3,
      freeBytes: 42 * 1024 ** 3,
      usedBytes: 214 * 1024 ** 3,
      suggestedPath: 'C:\\FakeData',
      current: true,
    },
  ],
}

function Provider({ api, children }: { api: API; children: React.ReactNode }) {
  const env: AppEnvState = {
    api,
    scope: 'config',
    guest: false,
    theme: 'light',
    now: () => 1_000_000,
    refresh: () => {},
    showProfile: () => {},
    subscribeLive: () => () => {},
  }
  const nav: AppNavState = {
    boardList: [],
    boardsLoaded: true,
    monitors: [],
    monitorsLoaded: true,
    remoteBoards: [],
    cloudDevices: [],
    boards: [],
  }
  const live: AppLiveState = {
    status: 'connected',
    error: '',
    updated: 0,
    version: 0,
    pulse: 0,
    manualRefresh: 0,
    dashboardChanges: {},
    staleSince: 0,
  }
  return (
    <AppEnvContext.Provider value={env}>
      <AppNavContext.Provider value={nav}>
        <AppLiveContext.Provider value={live}>{children}</AppLiveContext.Provider>
      </AppNavContext.Provider>
    </AppEnvContext.Provider>
  )
}

describe('StorageSettings non-blocking archive prefetch', () => {
  it('paints /storage immediately while /storage/archives is still pending, and aborts archives on active migration', async () => {
    let releaseArchives!: (res: Response) => void
    let archiveSignal: AbortSignal | undefined
    const fetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace('/api/v1', '')
      if (path === '/storage') {
        return Promise.resolve(Response.json(baseStorage))
      }
      if (path === '/storage/archives') {
        archiveSignal = init?.signal ?? undefined
        return new Promise<Response>((resolve) => {
          releaseArchives = resolve
        })
      }
      return Promise.resolve(Response.json({}))
    })

    const api = new API('fake-token', fetcher)
    const view = render(
      <Provider api={api}>
        <StorageSettings />
      </Provider>,
    )

    // Both /storage and /storage/archives start concurrently, AND main status renders BEFORE /storage/archives resolves!
    const matches = await screen.findAllByText('C:\\FakeData')
    expect(matches.length).toBeGreaterThan(0)
    expect(matches[0]).toBeVisible()
    expect(archiveSignal).toBeDefined()
    expect(archiveSignal?.aborted).toBe(false)
    const archivePayload: ArchiveListResult = {
      summary: {
        archiveDir: 'C:\\FakeData\\archives',
        chunkCount: 0,
        totalRecords: 0,
        compressedBytes: 0,
        uncompressedBytes: 0,
        tables: {},
      },
      chunks: [],
    }
    await act(async () => {
      releaseArchives(Response.json(archivePayload))
    })
    view.unmount()

    // When /storage reports an active migration, the concurrent /storage/archives request is aborted immediately.
    let migArchiveSignal: AbortSignal | undefined
    const migFetcher = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace('/api/v1', '')
      if (path === '/storage') {
        const migratingStatus: StorageStatus = {
          ...baseStorage,
          migration: {
            state: 'copying',
            source: 'C:\\FakeData',
            target: 'D:\\FakeData',
            percent: 25,
            copiedBytes: 512,
            totalBytes: 2048,
            copiedFiles: 1,
            totalFiles: 2,
            startedAt: 1_000,
            updatedAt: 1_500,
          },
        }
        return Promise.resolve(Response.json(migratingStatus))
      }
      if (path === '/storage/archives') {
        migArchiveSignal = init?.signal ?? undefined
        return new Promise<Response>(() => {})
      }
      return Promise.resolve(Response.json({}))
    })
    const migView = render(
      <Provider api={new API('fake-token-2', migFetcher)}>
        <StorageSettings />
      </Provider>,
    )
    await waitFor(() => expect(migArchiveSignal?.aborted).toBe(true))
    migView.unmount()
  })
})
