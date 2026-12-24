/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Fragment, useCallback, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Avatar, byOwner } from './avatar'
import { byDepartment } from './departments'
import { useDeviceOrder } from './device-order'
import type { CardSort } from './device-order'
import { Glyph } from './glyphs'
import { type Lang, type Translate, useI18n } from './i18n'
import { ago } from './kit'
import { groupOwnerBoardsByDevice, resolveRemoteDevice } from './lan-devices'
import type { RemoteDeviceGroup } from './lan-devices'
import { localizeReason } from './monitor-text'
import { OSBadge, formatOS } from './os'
import { useRemoteBoard, useRemoteSummaries } from './remote-cache'
import type { RemoteSummaryEntry } from './remote-cache'
import { sharedHref } from './shared'
import { useAppEnv, useAppLive, useAppNav, useResource } from './state'
import { Dot, ownIssue, percentText } from './status'
import type { CloudBoardView, CloudDeviceSummary, DepartmentList, LANOutgoing, Monitor } from './types'
import './side.css'

/*
 * Boards in the sidebar fold open to their services, like lgmon's small window: a glance shows how every service
 * of every board is doing, yours and the ones other people share.
 */

const key = 'lgmon-side-open'
const deptFoldKey = 'lgmon-side-dept-collapsed'
const devFoldKey = 'lgmon-side-dev-collapsed'
const sharedDimKey = 'lgmon-lan-shared-dim'

function readMap(storageKey: string): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(storageKey) || '{}') as Record<string, boolean>
  } catch {
    return {}
  }
}

function useStoredToggle(storageKey: string) {
  const [map, setMap] = useState(() => readMap(storageKey))
  const toggle = useCallback(
    (id: string) =>
      setMap((previous) => {
        const next = { ...previous, [id]: !previous[id] }
        try {
          localStorage.setItem(storageKey, JSON.stringify(next))
        } catch {
          // Without storage the fold still works until the page closes.
        }
        return next
      }),
    [storageKey],
  )
  return { map, toggle }
}

export function useSideFolds() {
  const { map: open, toggle } = useStoredToggle(key)
  return useMemo(() => ({ open, toggle }), [open, toggle])
}

export function useDeptFolds() {
  const { map: collapsed, toggle } = useStoredToggle(deptFoldKey)
  return useMemo(() => ({ collapsed, toggle }), [collapsed, toggle])
}

export function useDeviceFolds() {
  const { map: collapsed, toggle } = useStoredToggle(devFoldKey)
  return useMemo(() => ({ collapsed, toggle }), [collapsed, toggle])
}

const rank = (state: string) => (state === 'down' ? 0 : state === 'unknown' ? 1 : state === 'paused' ? 3 : 2)

function note(monitor: Monitor, t: Translate) {
  const state = monitor.state
  if (state === 'down') return t('healthDown')
  if (state === 'paused') return t('healthPaused')
  if (state !== 'up') return t('noDataShort')
  const uptime = monitor.uptime
  return typeof uptime === 'number' ? (uptime >= 99.95 ? '100%' : uptime.toFixed(1) + '%') : ''
}

/* The fold button beside a board's link. */
export function SideFold({
  id,
  name,
  open,
  toggle,
}: {
  id: string
  name: string
  open: boolean
  toggle: (id: string) => void
}) {
  const { t } = useI18n()
  return (
    <button
      type="button"
      className="lm-side-fold"
      aria-expanded={open}
      aria-label={t(open ? 'sideCollapseBoard' : 'sideExpandBoard', { name })}
      onClick={(event) => {
        event.preventDefault()
        toggle(id)
      }}
    >
      <Glyph name="chevron" size={13} />
    </button>
  )
}

function Rows({
  items,
  all,
  href,
  label,
  activeMonitorId,
}: {
  items: Monitor[]
  all: Monitor[]
  href: (id: string) => string
  label: string
  activeMonitorId?: string
}) {
  const { lang, t } = useI18n()
  const childrenByParent = useMemo(() => {
    const map = new Map<string, Monitor[]>()
    for (const item of all) {
      if (!item.parent) continue
      const list = map.get(item.parent)
      if (list) list.push(item)
      else map.set(item.parent, [item])
    }
    return map
  }, [all])
  if (!items.length) return <p className="lm-side-empty">{t('sideNoServices')}</p>
  return (
    <ul className="lm-side-svcs" aria-label={label}>
      {items.map((monitor) => {
        const kids = childrenByParent.get(monitor.id) || []
        const issue = ownIssue(monitor)
        return (
          <li key={monitor.id} data-state={monitor.state}>
            <a
              href={href(monitor.id)}
              aria-current={activeMonitorId === monitor.id ? 'page' : undefined}
              title={issue ? localizeReason(issue, lang, t) : monitor.name}
            >
              <Dot state={monitor.state} />
              <span className="name">{monitor.name}</span>
              {kids.length > 0 && (
                <span className="lm-side-kids" aria-label={t('boardSubServicesCount', { count: kids.length })}>
                  {/* The ones in trouble come first, so a fold of eight still shows the red one. */}
                  {[...kids]
                    .sort((a, b) => rank(a.state) - rank(b.state))
                    .slice(0, kids.length > 6 ? 5 : 6)
                    .map((kid) => (
                      <i key={kid.id} data-state={kid.state} />
                    ))}
                  {kids.length > 6 && <b>+{kids.length - 5}</b>}
                </span>
              )}
              <span className="note">{note(monitor, t)}</span>
            </a>
          </li>
        )
      })}
    </ul>
  )
}

/* A board of this computer, folded open: its services from the live list. */
export function OwnServices({
  ids,
  name,
  activeMonitorId,
}: {
  ids: string[]
  name: string
  activeMonitorId?: string
}) {
  const { monitors } = useAppNav()
  const { t } = useI18n()
  const byID = new Map(monitors.map((monitor) => [monitor.id, monitor]))
  const items = ids.map((id) => byID.get(id)).filter((item): item is Monitor => !!item)
  return (
    <Rows
      items={items}
      all={monitors}
      href={(id) => '#/monitors/' + encodeURIComponent(id)}
      label={t('sideBoardServicesAria', { name })}
      activeMonitorId={activeMonitorId}
    />
  )
}

/* Someone else's board, folded open: read through this computer only while it is open. */
export function RemoteServices({
  id,
  name,
  activeMonitorId,
}: {
  id: string
  name: string
  activeMonitorId?: string
}) {
  const { t } = useI18n()
  const copy = useRemoteBoard(id)
  const board = copy.board?.board
  let body: ReactNode
  if (board) {
    const items = board.items.filter((item) => !item.parent)
    body = (
      <Rows
        items={items}
        all={board.items}
        href={(monitor) => sharedHref(id, monitor)}
        label={t('sideBoardServicesAria', { name })}
        activeMonitorId={activeMonitorId}
      />
    )
  } else if (copy.gone || copy.error) body = <p className="lm-side-empty">{t('unreachable')}</p>
  else body = <p className="lm-side-empty">{t('loading')}</p>
  return <>{body}</>
}

/* One board of a cloud-synced device, folded open inline in the sidebar. */
export function CloudServices({
  deviceId,
  boardId,
  name,
  activeMonitorId,
}: {
  deviceId: string
  boardId: string
  name: string
  activeMonitorId?: string
}) {
  const { api } = useAppEnv()
  const { pulse } = useAppLive()
  const { t } = useI18n()
  const resource = useResource(
    (signal) =>
      api.request<CloudBoardView>(
        '/cloud/devices/' + encodeURIComponent(deviceId) + '/boards/' + encodeURIComponent(boardId),
        { signal },
      ),
    [pulse],
    'cloud-side:' + deviceId + '/' + boardId,
    { cacheKey: 'cloud-side:' + deviceId + '/' + boardId },
  )
  const board = resource.value?.board
  if (board) {
    const items = board.items.filter((item) => !item.parent)
    return (
      <Rows
        items={items}
        all={board.items}
        href={(mid) => '#/cloud/' + encodeURIComponent(deviceId) + '/monitors/' + encodeURIComponent(mid)}
        label={t('sideBoardServicesAria', { name })}
        activeMonitorId={activeMonitorId}
      />
    )
  }
  if (resource.error) return <p className="lm-side-empty">{t('unreachable')}</p>
  return <p className="lm-side-empty">{t('loading')}</p>
}

/* Synced devices belonging to the signed-in user, rendered as collapsible cards right under this PC's boards. */
/* A device card's health at a glance: red with the count when something is down, grey when the computer is
   offline (its last state may be stale), green otherwise. A bare number read as a count of boards. */
export function HealthPill({ down, offline, empty }: { down: number; offline?: boolean; empty?: boolean }) {
  const { t } = useI18n()
  if (down > 0)
    return (
      <span className="lm-health-pill" data-tone="down">
        <i aria-hidden="true" />
        {t('sideDownCount', { count: down })}
      </span>
    )
  if (offline)
    return (
      <span className="lm-health-pill" data-tone="off">
        <i aria-hidden="true" />
        {t('cloudDeviceOffline')}
      </span>
    )
  if (empty) return null
  return (
    <span className="lm-health-pill" data-tone="up">
      <i aria-hidden="true" />
      {t('sideHealthUp')}
    </span>
  )
}

/* The Devices entry inside a device card: that computer's CPU, memory, disks and what programs use. */
export function DeviceNavLink({
  href,
  label,
  count,
  current,
}: {
  href: string
  label: string
  count?: number
  current?: boolean
}) {
  return (
    <div className="lm-nav-board lm-nav-device">
      <a href={href} aria-current={current ? 'page' : undefined}>
        <Glyph name="computer" size={14} />
        <span className="name">{label}</span>
        {count ? <span className="count bad">{count}</span> : null}
      </a>
    </div>
  )
}

export function CloudDeviceGroups({
  devices,
  order,
  selfId,
  self,
  selfName,
  hideSelf = false,
  saveOrder,
  activeDeviceId,
  activeBoardId,
  activeMonitorId,
  activeDevices,
  devicesEntry,
  folds,
}: {
  devices: CloudDeviceSummary[]
  /* Device IDs in the order lgmon keeps them, this computer's among them. */
  order: string[]
  selfId?: string
  self: (sort: CardSort) => ReactNode
  selfName: string
  hideSelf?: boolean
  saveOrder?: (order: string[]) => Promise<unknown>
  activeDeviceId?: string
  activeBoardId?: string
  activeMonitorId?: string
  activeDevices?: boolean
  devicesEntry?: boolean
  folds: { open: Record<string, boolean>; toggle: (id: string) => void }
}) {
  const { t } = useI18n()
  const devFolds = useDeviceFolds()
  const me = selfId || 'self'
  const ids = order.filter((id) => (!hideSelf && id === selfId) || devices.some((dev) => dev.id === id))
  for (const dev of devices) {
    if (!ids.includes(dev.id)) ids.push(dev.id)
  }
  const orderedIds = hideSelf ? ids : ids.includes(me) ? ids : [me, ...ids]
  // A guest's list leaves this computer out; its card then leads.
  const sorting = useDeviceOrder(orderedIds, selfId ? saveOrder : undefined)
  const byID = new Map(devices.map((dev) => [dev.id, dev]))
  return (
    <div className="lm-dev-list" ref={sorting.list}>
      {sorting.order.map((id) => {
        const dev = byID.get(id)
        if (!dev) return hideSelf ? null : <Fragment key={id}>{self(sorting.sort(id, selfName))}</Fragment>
        const sort = sorting.sort(id, dev.name)
        const collapsed = !!devFolds.collapsed[dev.id]
        const tip = [
          dev.name,
          formatOS(dev.os)?.label || '',
          dev.online ? t('cloudDeviceOnline') : t('cloudDeviceOffline'),
          t('sideServiceCount', { count: dev.totalCount }),
          dev.downCount > 0 ? t('sideDownCount', { count: dev.downCount }) : '',
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <div
            key={dev.id}
            {...sort.card}
            role="group"
            aria-label={t('sideDeviceBoards', { name: dev.name })}
            className="lm-dev-card"
            data-bad={dev.downCount > 0 || undefined}
            data-offline={!dev.online || undefined}
          >
            {sort.grip}
            <button
              type="button"
              className="lm-dev-head"
              {...sort.head}
              aria-expanded={!collapsed}
              aria-label={t(collapsed ? 'cloudExpandDevice' : 'cloudCollapseDevice', { name: dev.name })}
              title={tip}
              onClick={() => devFolds.toggle(dev.id)}
            >
              <span className="lm-dev-ava">
                <Avatar value={dev.avatar} seed={dev.id} size={20} />
                <span className={'lm-dev-online' + (dev.online ? ' is-on' : '')} aria-hidden="true" />
              </span>
              <span className="lm-dev-ident">
                <span className="lm-dev-name">{dev.name}</span>
                <OSBadge os={dev.os} compact />
              </span>
              <span className="lm-dept-meta">
                <HealthPill down={dev.downCount} offline={!dev.online} empty={dev.boards.length === 0} />
                <Glyph name="chevron" size={12} className="lm-dept-chevron" />
              </span>
            </button>
            {!collapsed && (
              <div className="lm-dev-body">
                {dev.boards.length === 0 ? (
                  <p className="lm-dev-empty">{t('sideNoServices')}</p>
                ) : (
                  dev.boards.map((board) => {
                    const total = board.summary.services + board.summary.children
                    const foldId = 'cloud:' + dev.id + ':' + board.id
                    const isOpen = !!folds.open[foldId]
                    const isCurrent =
                      activeDeviceId === dev.id && activeBoardId === board.id && !activeMonitorId
                    return (
                      <div key={board.id} className="lm-nav-board">
                        <a
                          href={
                            '#/cloud/' +
                            encodeURIComponent(dev.id) +
                            '/boards/' +
                            encodeURIComponent(board.id)
                          }
                          aria-current={isCurrent ? 'page' : undefined}
                          title={`${dev.name} · ${board.description || board.name}`}
                        >
                          <Dot state={board.summary.state} />
                          <span className="name">{board.name}</span>
                          {board.summary.down > 0 ? (
                            <span className="count bad">{board.summary.down}</span>
                          ) : total > 0 ? (
                            <span className="count">{total}</span>
                          ) : null}
                        </a>
                        <SideFold id={foldId} name={board.name} open={isOpen} toggle={folds.toggle} />
                        {isOpen && (
                          <CloudServices
                            deviceId={dev.id}
                            boardId={board.id}
                            name={board.name}
                            activeMonitorId={activeDeviceId === dev.id ? activeMonitorId : undefined}
                          />
                        )}
                      </div>
                    )
                  })
                )}
                {devicesEntry && (
                  <DeviceNavLink
                    href={'#/cloud/' + encodeURIComponent(dev.id) + '/devices'}
                    label={t('devicesNav')}
                    current={activeDevices && activeDeviceId === dev.id}
                  />
                )}
                {/* An offline record may be one this computer left behind: say where to merge or delete it. */}
                {devicesEntry && !dev.online && (
                  <a className="lm-dev-manage" href="#/settings/account">
                    {t('cloudDeviceManage')}
                  </a>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function remoteTooltip(
  item: LANOutgoing,
  entry: RemoteSummaryEntry | undefined,
  nowTs: number,
  lang: Lang,
  t: Translate,
) {
  const parts = [t('sharedBoardOf', { owner: item.ownerName, board: item.boardName })]
  const summary = entry?.board?.board.summary
  if (summary) {
    const total = summary.services + summary.children
    if (summary.down > 0) parts.push(t('boardTipDown', { down: summary.down, total }))
    else if (total > 0) parts.push(t('boardTipUp', { total }))
    if (typeof summary.uptime === 'number') parts.push(`24h ${percentText(summary.uptime)}`)
  }
  if (entry?.board?.fetchedAt) parts.push(t('sideUpdatedAgo', { ago: ago(entry.board.fetchedAt, nowTs, lang, t) }))
  if (entry?.offline) parts.push(t('sideCurrentlyOffline'))
  return parts.join(' · ')
}

function RemoteSingleBoard({
  item,
  entry,
  activeRemoteId,
  activeRemoteMonitorId,
  folds,
}: {
  item: LANOutgoing
  entry?: RemoteSummaryEntry
  activeRemoteId?: string
  activeRemoteMonitorId?: string
  folds: { open: Record<string, boolean>; toggle: (id: string) => void }
}) {
  const { now } = useAppEnv()
  const { lang, t } = useI18n()
  const summary = entry?.board?.board.summary
  const offline = !!entry?.offline
  const totalSvcs = summary ? summary.services + summary.children : 0
  const down = summary?.down || 0
  const dotState = offline && !summary ? 'empty' : summary ? summary.state : 'empty'
  const resolved = resolveRemoteDevice(item, entry)
  const displayName = resolved.deviceName ? resolved.boardLabel : item.boardName
  const distinctDevice =
    resolved.deviceName &&
    resolved.deviceName.trim().toLowerCase() !== item.ownerName.trim().toLowerCase()
      ? resolved.deviceName
      : ''
  const sameName = displayName.trim().toLowerCase() === item.ownerName.trim().toLowerCase()
  const isCurrent = activeRemoteId === item.id && !activeRemoteMonitorId
  const foldId = 'remote:' + item.id
  const open = !!folds.open[foldId]

  let subtitle: ReactNode
  if (sameName && !distinctDevice) {
    if (offline && !summary) subtitle = t('sideOffline')
    else if (summary) {
      if (down > 0) {
        subtitle = (
          <>
            <strong className="is-bad">{t('sideDownCount', { count: down })}</strong>
            {totalSvcs > 0 && ` · ${t('sideServiceCount', { count: totalSvcs })}`}
            {offline && ` · ${t('sideOffline')}`}
          </>
        )
      } else if (totalSvcs > 0) {
        subtitle = (
          <>
            {t('sideServiceCount', { count: totalSvcs })}
            {typeof summary.uptime === 'number' && ` · ${percentText(summary.uptime)}`}
            {offline && ` · ${t('sideOffline')}`}
          </>
        )
      } else {
        subtitle = offline ? t('sideOffline') : t('sideNoServices')
      }
    } else {
      subtitle = t('sideOpenBoard')
    }
  } else {
    let statusPart: ReactNode = null
    if (offline && !summary) statusPart = t('sideOffline')
    else if (summary) {
      if (down > 0) statusPart = <strong className="is-bad">{t('sideDownCount', { count: down })}</strong>
      else if (typeof summary.uptime === 'number' && totalSvcs > 0) statusPart = percentText(summary.uptime)
      else if (totalSvcs > 0) statusPart = t('sideServiceCount', { count: totalSvcs })
      if (offline) {
        statusPart = statusPart ? (
          <>
            {statusPart} · {t('sideOffline')}
          </>
        ) : (
          t('sideOffline')
        )
      }
    }
    subtitle = (
      <>
        {!sameName && <span>{item.ownerName}</span>}
        {distinctDevice && (
          <>
            {!sameName && (
              <span className="lm-remote-sep" aria-hidden="true">
                ·
              </span>
            )}
            <span>{distinctDevice}</span>
          </>
        )}
        {statusPart && (
          <>
            <span className="lm-remote-sep" aria-hidden="true">
              ·
            </span>
            <span>{statusPart}</span>
          </>
        )}
      </>
    )
  }

  return (
    <div
      className="lm-nav-board lm-remote-single"
      data-state={summary?.state || undefined}
      data-offline={offline || undefined}
    >
      <a
        className="lm-nav-remote is-single"
        href={'#/lan/remote/' + encodeURIComponent(item.id)}
        aria-current={isCurrent ? 'page' : undefined}
        data-branch={activeRemoteId === item.id ? 'active' : undefined}
        title={remoteTooltip(item, entry, now(), lang, t)}
      >
        <span className="lm-remote-ava">
          <Avatar value={item.ownerAvatar} seed={item.fingerprint} size={24} />
          <span className="lm-ava-dot" data-state={dotState} aria-hidden="true" />
        </span>
        <span className="lm-remote-copy">
          <span className="name">{displayName}</span>
          <span className="lm-remote-sub">{subtitle}</span>
        </span>
        {down > 0 ? (
          <span className="count bad">{down}</span>
        ) : totalSvcs > 0 ? (
          <span className="count">{totalSvcs}</span>
        ) : null}
      </a>
      <SideFold id={foldId} name={displayName} open={open} toggle={folds.toggle} />
      {open && (
        <RemoteServices
          id={item.id}
          name={displayName}
          activeMonitorId={activeRemoteId === item.id ? activeRemoteMonitorId : undefined}
        />
      )}
    </div>
  )
}

function readSharedDim(): 'account' | 'device' {
  try {
    return localStorage.getItem(sharedDimKey) === 'device' ? 'device' : 'account'
  } catch {
    return 'account'
  }
}

function RemoteBoardRow({
  item,
  label,
  entry,
  activeRemoteId,
  activeRemoteMonitorId,
  folds,
}: {
  item: LANOutgoing
  label: string
  entry?: RemoteSummaryEntry
  activeRemoteId?: string
  activeRemoteMonitorId?: string
  folds: { open: Record<string, boolean>; toggle: (id: string) => void }
}) {
  const { now } = useAppEnv()
  const { lang, t } = useI18n()
  const summary = entry?.board?.board.summary
  const offline = !!entry?.offline
  const totalSvcs = summary ? summary.services + summary.children : 0
  const down = summary?.down || 0
  const foldId = 'remote:' + item.id
  const open = !!folds.open[foldId]
  return (
    <div className="lm-nav-board lm-remote-nested">
      <a
        className="lm-nav-remote is-nested"
        href={'#/lan/remote/' + encodeURIComponent(item.id)}
        aria-current={activeRemoteId === item.id && !activeRemoteMonitorId ? 'page' : undefined}
        title={remoteTooltip(item, entry, now(), lang, t)}
      >
        <Dot state={offline && !summary ? 'empty' : summary?.state || 'empty'} />
        <span className="name">{label}</span>
        {down > 0 ? (
          <span className="count bad">{down}</span>
        ) : totalSvcs > 0 ? (
          <span className="count">{totalSvcs}</span>
        ) : offline ? (
          <span className="lm-remote-tag">{t('sideOffline')}</span>
        ) : null}
      </a>
      <SideFold id={foldId} name={label} open={open} toggle={folds.toggle} />
      {open && (
        <RemoteServices
          id={item.id}
          name={label}
          activeMonitorId={activeRemoteId === item.id ? activeRemoteMonitorId : undefined}
        />
      )}
    </div>
  )
}

/*
 * Shared boards from colleagues on the LAN, structured by both Account dimension (department -> person -> device)
 * and Device dimension (grouped per shared machine with account attribution) so users can slice either way.
 */
export function SharedBoardsNav({
  remoteBoards,
  departments,
  activeRemoteId,
  activeRemoteMonitorId,
  folds,
}: {
  remoteBoards: LANOutgoing[]
  departments?: DepartmentList
  activeRemoteId?: string
  activeRemoteMonitorId?: string
  folds: { open: Record<string, boolean>; toggle: (id: string) => void }
}) {
  const { t } = useI18n()
  const deptFolds = useDeptFolds()
  const [dim, setDim] = useState<'account' | 'device'>(readSharedDim)
  const summaries = useRemoteSummaries(remoteBoards.map((item) => item.id))

  const chooseDim = useCallback((next: 'account' | 'device') => {
    setDim(next)
    try {
      localStorage.setItem(sharedDimKey, next)
    } catch {
      // Ignore storage errors in private mode.
    }
  }, [])

  const allDeviceGroups = useMemo<RemoteDeviceGroup[]>(() => {
    const out: RemoteDeviceGroup[] = []
    for (const [ownerKey, boards] of byOwner(remoteBoards)) {
      out.push(...groupOwnerBoardsByDevice(ownerKey, boards, summaries))
    }
    return out
  }, [remoteBoards, summaries])

  if (!remoteBoards.length) return null

  const groups = byDepartment(remoteBoards, departments)
  const hasDepartments = groups.some((group) => !!group.department)
  let totalDown = 0
  for (const item of remoteBoards) {
    totalDown += summaries.get(item.id)?.board?.board.summary.down || 0
  }

  return (
    <section className="lm-side-sec lm-side-shared" aria-label={t('sharedBoards')}>
      <div className="lm-sec-head">
        <span className="lm-sec-title">{t('sharedBoards')}</span>
        <span className="lm-sec-meta">
          {totalDown > 0 && (
            <span className="lm-sec-pill is-bad">{t('sideDownCount', { count: totalDown })}</span>
          )}
          <span className="lm-sec-count">{remoteBoards.length}</span>
        </span>
      </div>
      <div className="lm-dim-switch" role="group" aria-label={t('sideViewDimensionAria')}>
        <button type="button" aria-pressed={dim === 'account'} onClick={() => chooseDim('account')}>
          {t('sideViewByAccount')}
        </button>
        <button type="button" aria-pressed={dim === 'device'} onClick={() => chooseDim('device')}>
          {t('sideViewByDevice')}
        </button>
      </div>
      {dim === 'device' ? (
        <nav className="lm-nav lm-shared-nav lm-shared-devices" aria-label={t('sharedBoards')}>
          {allDeviceGroups.map((dev) => {
            const devTitle = dev.deviceName || dev.ownerName
            let devDown = 0
            let allOffline = true
            for (const row of dev.items) {
              const entry = summaries.get(row.item.id)
              devDown += entry?.board?.board.summary.down || 0
              if (!entry?.offline) allOffline = false
            }
            const showOwner =
              dev.ownerName && dev.ownerName.trim().toLowerCase() !== devTitle.trim().toLowerCase()
            return (
              <div
                key={dev.key}
                role="group"
                aria-label={t('sideDeviceBoards', { name: devTitle })}
                className="lm-dev-card is-remote-dev"
                data-bad={devDown > 0 || undefined}
                data-offline={allOffline || undefined}
              >
                <div className="lm-dev-head-static">
                  <span className="lm-dev-ava">
                    <Avatar value={dev.deviceAvatar || dev.ownerAvatar} seed={dev.ownerSeed} size={20} />
                    <span
                      className={'lm-dev-online ' + (allOffline ? 'is-off' : 'is-on')}
                      aria-hidden="true"
                    />
                  </span>
                  <span className="lm-dev-ident">
                    <span className="lm-dev-title-row">
                      <span
                        className="lm-dev-name"
                        title={[devTitle, showOwner ? dev.ownerName : '', formatOS(dev.deviceOs)?.label]
                          .filter(Boolean)
                          .join(' · ')}
                      >
                        {devTitle}
                      </span>
                      {showOwner && <span className="lm-remote-dev-owner">{dev.ownerName}</span>}
                    </span>
                    <OSBadge os={dev.deviceOs} compact />
                  </span>
                  <HealthPill down={devDown} offline={allOffline} />
                </div>
                <div className="lm-dev-body">
                  {dev.items.map(({ item, resolved }) => (
                    <RemoteBoardRow
                      key={item.id}
                      item={item}
                      label={resolved.boardLabel}
                      entry={summaries.get(item.id)}
                      activeRemoteId={activeRemoteId}
                      activeRemoteMonitorId={activeRemoteMonitorId}
                      folds={folds}
                    />
                  ))}
                </div>
              </div>
            )
          })}
        </nav>
      ) : (
        <nav className="lm-nav lm-shared-nav" aria-label={t('sharedBoards')}>
          {groups.map((group) => {
            const dept = group.department
            const deptKey = dept?.key || 'none'
            const collapsed = !!dept && !!deptFolds.collapsed[deptKey]
            const owners = byOwner(group.items)
            let deptDown = 0
            for (const item of group.items) {
              deptDown += summaries.get(item.id)?.board?.board.summary.down || 0
            }
            return (
              <div
                key={deptKey}
                role="group"
                aria-label={dept ? dept.name : t('sideOtherGroupAria')}
                className={'lm-dept-card' + (dept ? '' : hasDepartments ? ' is-unassigned' : ' is-flat')}
                data-collapsed={collapsed || undefined}
                data-bad={deptDown > 0 || undefined}
              >
                {dept ? (
                  <button
                    type="button"
                    className="lm-dept-head"
                    aria-expanded={!collapsed}
                    aria-label={t(collapsed ? 'sideExpandDept' : 'sideCollapseDept', { name: dept.name })}
                    onClick={() => deptFolds.toggle(deptKey)}
                    title={`${dept.name} · ${t('sideSharedSummary', { owners: owners.length, boards: group.items.length })}`}
                  >
                    <Avatar value={dept.avatar} seed={dept.key} size={20} />
                    <span className="lm-dept-name">{dept.name}</span>
                    <span className="lm-dept-meta">
                      {deptDown > 0 ? (
                        <span className="lm-mini-badge is-bad">{deptDown}</span>
                      ) : (
                        <span className="lm-mini-count">{group.items.length}</span>
                      )}
                      <Glyph name="chevron" size={12} className="lm-dept-chevron" />
                    </span>
                  </button>
                ) : hasDepartments ? (
                  <div className="lm-dept-sub">
                    <span>{t('sideUnassignedDept')}</span>
                    <span className="lm-mini-count">{group.items.length}</span>
                  </div>
                ) : null}
                {!collapsed && (
                  <div className="lm-dept-body">
                    {owners.map(([ownerKey, boards]) => {
                      const ownerName = boards[0].ownerName
                      const ownerAvatar = boards[0].ownerAvatar
                      const ownerSeed = boards[0].fingerprint
                      if (boards.length === 1) {
                        return (
                          <div
                            key={ownerKey}
                            role="group"
                            aria-label={t('sideDeviceBoards', { name: ownerName })}
                            className="lm-owner-block is-single"
                          >
                            <RemoteSingleBoard
                              item={boards[0]}
                              entry={summaries.get(boards[0].id)}
                              activeRemoteId={activeRemoteId}
                              activeRemoteMonitorId={activeRemoteMonitorId}
                              folds={folds}
                            />
                          </div>
                        )
                      }
                      const ownerDevices = groupOwnerBoardsByDevice(ownerKey, boards, summaries)
                      const showDeviceSubgroups =
                        ownerDevices.length > 1 ||
                        ownerDevices.some(
                          (dev) =>
                            dev.deviceName &&
                            dev.deviceName.trim().toLowerCase() !== ownerName.trim().toLowerCase(),
                        )
                      let ownerDown = 0
                      for (const item of boards) {
                        ownerDown += summaries.get(item.id)?.board?.board.summary.down || 0
                      }
                      return (
                        <div
                          key={ownerKey}
                          role="group"
                          aria-label={t('sideDeviceBoards', { name: ownerName })}
                          className="lm-owner-block is-multi"
                        >
                          <div className="lm-owner-head">
                            <Avatar value={ownerAvatar} seed={ownerSeed} size={18} />
                            <span className="lm-owner-name">{ownerName}</span>
                            {ownerDown > 0 ? (
                              <span className="lm-mini-badge is-bad">{ownerDown}</span>
                            ) : (
                              <span className="lm-owner-count">
                                {ownerDevices.length > 1
                                  ? t('sideDeviceCount', { count: ownerDevices.length })
                                  : t('sideBoardCount', { count: boards.length })}
                              </span>
                            )}
                          </div>
                          {showDeviceSubgroups ? (
                            <div className="lm-owner-devices">
                              {ownerDevices.map((dev) => {
                                const devLabel = dev.deviceName || ownerName
                                let devDown = 0
                                for (const row of dev.items) {
                                  devDown += summaries.get(row.item.id)?.board?.board.summary.down || 0
                                }
                                return (
                                  <div
                                    key={dev.key}
                                    role="group"
                                    aria-label={t('sideDeviceBoards', { name: devLabel })}
                                    className="lm-owner-dev"
                                  >
                                    <div className="lm-owner-dev-head">
                                      <Glyph name="computer" size={11} />
                                      <span className="lm-owner-dev-name">{devLabel}</span>
                                      <OSBadge os={dev.deviceOs} compact />
                                      {devDown > 0 && <span className="lm-mini-badge is-bad">{devDown}</span>}
                                    </div>
                                    <div className="lm-owner-boards">
                                      {dev.items.map(({ item, resolved }) => (
                                        <RemoteBoardRow
                                          key={item.id}
                                          item={item}
                                          label={resolved.boardLabel}
                                          entry={summaries.get(item.id)}
                                          activeRemoteId={activeRemoteId}
                                          activeRemoteMonitorId={activeRemoteMonitorId}
                                          folds={folds}
                                        />
                                      ))}
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          ) : (
                            <div className="lm-owner-boards">
                              {boards.map((item) => (
                                <RemoteBoardRow
                                  key={item.id}
                                  item={item}
                                  label={item.boardName}
                                  entry={summaries.get(item.id)}
                                  activeRemoteId={activeRemoteId}
                                  activeRemoteMonitorId={activeRemoteMonitorId}
                                  folds={folds}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </nav>
      )}
    </section>
  )
}
