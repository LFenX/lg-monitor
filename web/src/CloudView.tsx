/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { Avatar } from './avatar'
import { BoardMap, ServiceCards, ServiceList, Stats, groupItems } from './Board'
import {
  BoardToolbar,
  defaultBoardFilter,
  filterAndSortGroups,
  hasActiveBoardFilter,
  sectionizeGroups,
} from './BoardToolbar'
import type { BoardFilterState } from './BoardToolbar'
import {
  BoardViewSwitcher,
  ServiceMatrix,
  ServiceMetricsWall,
  ServiceTable,
  parseBoardLayout,
} from './BoardViews'
import type { BoardLayout } from './BoardViews'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { ago } from './kit'
import { PageLoading } from './loading'
import { OSBadge } from './os'
import { SharedScope } from './shared'
import type { Shared } from './shared'
import { useAppEnv, useAppLive, useAppNav, useResource } from './state'
import type { CloudBoardView } from './types'

type Translate = ReturnType<typeof useI18n>['t']

const ServicePage = lazy(() => import('./Service').then((v) => ({ default: v.ServicePage })))
const EMPTY_PINS = new Set<string>()
const LAST_CLOUD_BOARD_PREFIX = 'lgmon-cloud-last-board:'

export function cloudBoardHref(deviceId: string, boardId: string) {
  return '#/cloud/' + encodeURIComponent(deviceId) + '/boards/' + encodeURIComponent(boardId)
}

export function cloudMonitorHref(deviceId: string, monitorId: string) {
  return '#/cloud/' + encodeURIComponent(deviceId) + '/monitors/' + encodeURIComponent(monitorId)
}

function rememberCloudBoard(deviceId: string, boardId: string, boardName: string) {
  try {
    sessionStorage.setItem(LAST_CLOUD_BOARD_PREFIX + deviceId, JSON.stringify({ id: boardId, name: boardName }))
  } catch {
    /* Ignore private storage refusal. */
  }
}

function readRememberedCloudBoard(deviceId: string): { id: string; name: string } | null {
  try {
    const raw = sessionStorage.getItem(LAST_CLOUD_BOARD_PREFIX + deviceId)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { id?: unknown; name?: unknown }
    return typeof parsed.id === 'string' && typeof parsed.name === 'string'
      ? { id: parsed.id, name: parsed.name }
      : null
  } catch {
    return null
  }
}

function cloudShared(view: CloudBoardView, t: Translate): Shared {
  return {
    id: 'cloud:' + view.deviceId + ':' + view.board.id,
    boardName: view.board.name,
    ownerName: view.deviceName,
    ownerAvatar: view.deviceAvatar,
    monitors: view.board.items,
    apiPrefix: '/cloud/devices/' + encodeURIComponent(view.deviceId),
    boardHref: cloudBoardHref(view.deviceId, view.board.id),
    monitorHref: (monitorId) => cloudMonitorHref(view.deviceId, monitorId),
    badgeLabel: t('cloudBadge'),
    badgeTitle: t('cloudBadgeTitle', { name: view.deviceName }),
    supportsJobs: true,
  }
}

export function CloudBoardPage({ deviceId, boardId }: { deviceId: string; boardId: string }) {
  const { api, now, guest } = useAppEnv()
  const { lan } = useAppNav()
  const { pulse } = useAppLive()
  const { lang, t } = useI18n()
  const storageKey = `lgmon-cloud-layout-${deviceId}-${boardId}`
  const [layout, setLayout] = useState<BoardLayout>(() => {
    try {
      return parseBoardLayout(localStorage.getItem(storageKey) || '')
    } catch {
      return 'list'
    }
  })
  const [filterState, setFilterState] = useState<BoardFilterState>(defaultBoardFilter)
  const [expandOverride, setExpandOverride] = useState<{ mode: 'all' | 'none'; seq: number }>()

  const chooseLayout = (next: BoardLayout) => {
    setLayout(next)
    try {
      localStorage.setItem(storageKey, next)
    } catch {
      /* Ignore storage restrictions. */
    }
  }

  const resource = useResource(
    (signal) =>
      api.request<CloudBoardView>(
        '/cloud/devices/' + encodeURIComponent(deviceId) + '/boards/' + encodeURIComponent(boardId),
        { signal },
      ),
    [pulse],
    deviceId + '/' + boardId,
    { cacheKey: 'cloud-board:' + deviceId + '/' + boardId },
  )

  const view = resource.value
  useEffect(() => {
    if (view) rememberCloudBoard(view.deviceId, view.board.id, view.board.name)
  }, [view])

  const groups = useMemo(() => groupItems(view?.board.items || []), [view])
  const hasChildren = useMemo(() => groups.some((g) => g.below.length > 0), [groups])
  const shown = useMemo(
    () => filterAndSortGroups(groups, filterState, EMPTY_PINS, lang, t),
    [groups, filterState, lang, t],
  )
  const sections = useMemo(
    () => sectionizeGroups(shown, filterState.groupBy, lang, t),
    [shown, filterState.groupBy, lang, t],
  )
  const shared = useMemo(() => (view ? cloudShared(view, t) : undefined), [view, t])

  if (!view || !shared) {
    return (
      <div className="lm-page">
        {resource.error ? (
          <div className="lm-note" data-tone="down">
            {resource.error}
            <button type="button" className="lm-btn small" onClick={resource.reload}>
              {t('retry')}
            </button>
            <a className="lm-btn small" href="#/">
              {t('cloudBackToBoards')}
            </a>
          </div>
        ) : (
          <PageLoading label={t('boardLoading')} />
        )}
      </div>
    )
  }

  const updatedAt = view.stateUpdated || view.lastSeen
  const empty = view.board.items.length === 0
  return (
    <SharedScope value={shared}>
      <div className="lm-page">
        <header className="lm-head lm-head-remote">
          <div className="lm-head-main">
            <h1 className="lm-title">{view.board.name}</h1>
            <div className="lm-remote-meta">
              {guest && lan && (
                <span className="lm-remote-source">
                  <Avatar value={lan.avatar} seed={lan.fingerprint || lan.name} size={20} />
                  <span>{t('guestFromAccount', { name: lan.name || lan.hostname })}</span>
                </span>
              )}
              <span className={guest ? 'lm-remote-device' : 'lm-remote-source'}>
                {guest ? (
                  <>
                    <Glyph name="computer" size={14} />
                    <span>{view.deviceName}</span>
                  </>
                ) : (
                  <>
                    <Avatar value={view.deviceAvatar} seed={view.deviceId} size={20} />
                    <span>{t('cloudFromDevice', { name: view.deviceName })}</span>
                  </>
                )}
              </span>
              <OSBadge os={view.deviceOs} compact={guest} />
            </div>
            {view.board.description && <p className="lm-lead lm-remote-desc">{view.board.description}</p>}
          </div>
          <div className="lm-actions lm-remote-actions">
            {updatedAt > 0 && (
              <span className="lm-fresh is-pill" data-stale={!view.online || undefined}>
                <i aria-hidden="true" />
                {view.online
                  ? t('cloudUpdatedAgo', { ago: ago(updatedAt, now(), lang, t) })
                  : `${t('cloudDeviceOffline')} · ${ago(updatedAt, now(), lang, t)}`}
              </span>
            )}
            {!guest && (
              <a
                className="lm-btn ghost small"
                href={'#/cloud/' + encodeURIComponent(view.deviceId) + '/devices'}
              >
                <Glyph name="computer" size={14} />
                {t('devicesNav')}
              </a>
            )}
          </div>
        </header>
        {empty ? (
          <div className="lm-filter-empty">
            <p>{t('boardCloudEmpty')}</p>
          </div>
        ) : (
          <>
            <Stats board={view.board} />
            <BoardToolbar
              board={view.board}
              groups={groups}
              state={filterState}
              onChange={(patch) => setFilterState((prev) => ({ ...prev, ...patch }))}
              pins={EMPTY_PINS}
              left={<BoardViewSwitcher layout={layout} onChange={chooseLayout} />}
              showControls={layout !== 'map'}
              showExpand={layout === 'list' && hasChildren}
              onExpandAll={() => setExpandOverride((prev) => ({ mode: 'all', seq: (prev?.seq || 0) + 1 }))}
              onCollapseAll={() => setExpandOverride((prev) => ({ mode: 'none', seq: (prev?.seq || 0) + 1 }))}
            />
            {layout === 'map' ? (
              <BoardMap board={view.board} remote />
            ) : shown.length === 0 ? (
              <div className="lm-filter-empty">
                <p>{t('boardFilterEmpty')}</p>
                {hasActiveBoardFilter(filterState) && (
                  <button
                    type="button"
                    className="lm-btn small"
                    onClick={() => setFilterState(defaultBoardFilter)}
                  >
                    {t('boardFilterClear')}
                  </button>
                )}
              </div>
            ) : (
              <div className={filterState.groupBy === 'none' ? undefined : 'lm-bsections'}>
                {sections.map((section) => (
                  <section key={section.key} className={section.label ? 'lm-bsection' : undefined}>
                    {section.label && (
                      <h2 className="lm-bsection-head">
                        <span>{section.label}</span>
                        <small>{section.groups.length}</small>
                      </h2>
                    )}
                    {layout === 'cards' ? (
                      <ServiceCards groups={section.groups} board={view.board} />
                    ) : layout === 'table' ? (
                      <ServiceTable groups={section.groups} />
                    ) : layout === 'matrix' ? (
                      <ServiceMatrix groups={section.groups} />
                    ) : layout === 'metrics' ? (
                      <ServiceMetricsWall groups={section.groups} />
                    ) : (
                      <ServiceList
                        groups={section.groups}
                        forceOpen={
                          !!filterState.query.trim() ||
                          filterState.status === 'down' ||
                          filterState.status === 'paused'
                        }
                        expandOverride={expandOverride}
                      />
                    )}
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </SharedScope>
  )
}

export function CloudServicePage({ deviceId, monitorId }: { deviceId: string; monitorId: string }) {
  const { cloudDevices } = useAppNav()
  const { t } = useI18n()
  const device = cloudDevices.find((d) => d.id === deviceId)
  const remembered = useMemo(() => readRememberedCloudBoard(deviceId), [deviceId])
  const matchedBoard =
    (remembered && device?.boards.find((b) => b.id === remembered.id)) ||
    device?.boards.find((b) =>
      (b as { monitors?: string[] }).monitors?.includes(monitorId),
    ) ||
    remembered ||
    device?.boards[0]
  const shared = useMemo<Shared>(
    () => ({
      id: 'cloud:' + deviceId,
      boardName: matchedBoard?.name || device?.name || deviceId,
      ownerName: device?.name || deviceId,
      ownerAvatar: device?.avatar,
      monitors: [],
      apiPrefix: '/cloud/devices/' + encodeURIComponent(deviceId),
      boardHref: matchedBoard ? cloudBoardHref(deviceId, matchedBoard.id) : '#/settings/account',
      monitorHref: (id) => cloudMonitorHref(deviceId, id),
      badgeLabel: t('cloudBadge'),
      badgeTitle: t('cloudBadgeTitle', { name: device?.name || deviceId }),
      supportsJobs: true,
    }),
    [deviceId, device?.name, device?.avatar, matchedBoard, t],
  )
  return (
    <SharedScope value={shared}>
      <Suspense
        fallback={
          <div className="lm-page">
            <PageLoading label={t('cloudOpeningService')} />
          </div>
        }
      >
        <ServicePage key={deviceId + ':' + monitorId} id={monitorId} />
      </Suspense>
    </SharedScope>
  )
}
