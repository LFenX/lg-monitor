/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense, useEffect, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { AccountMenu } from './AccountMenu'
import { AgentCard } from './AgentCard'
import { Avatar, byOwner } from './avatar'
import { BrandMark, Wordmark } from './brand'
import { Glyph } from './glyphs'
import { readActiveClientLocale, translateCached, useI18n } from './i18n'
import type { Lang, Translate } from './i18n'
import { localizeReason } from './monitor-text'
import { OSBadge } from './os'
import { useAgentSetup } from './agent-setup'
import { promptChoices, startPrompt } from './prompts'
import { openBoardPage } from './reveal'
import { useApp, useResource } from './state'
import { Dot, ownIssue } from './status'
import type {
  BoardInfo,
  BoardStats,
  CloudBoardView,
  CloudDeviceSummary,
  LANOutgoing,
  LANRemoteBoard,
  Monitor,
} from './types'
import {
  closeHostWindow,
  hasCustomChrome,
  inLauncher,
  minimizeHostWindow,
  openCurrentInBrowser,
  setHostWindowMode,
  startHostDrag,
  startHostResizeTop,
  syncHostTheme,
  useHostMaximized,
} from './launcher'
import { TopResizeStrip, WindowControls, onChromeMouseDown } from './TopMenuBar'
import { useTripleClick } from './license'
import { Credits, Signature } from './credits'
import { ago } from './kit'
import './start.css'

function boardLink(href: string, after?: () => void) {
  if (inLauncher()) {
    return {
      href,
      onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => {
        after?.()
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
        event.preventDefault()
        setHostWindowMode('desktop')
        window.location.hash = href
      },
    }
  }
  return {
    href,
    target: '_blank' as const,
    onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => {
      after?.()
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
      event.preventDefault()
      openBoardPage(href)
    },
  }
}

/*
 * What opening lgmon shows, in lgmon's own window: whether it runs, how the services are, and the one next step.
 * A headline, the services with their sub-services, the agent card, and the board at the bottom.
 */

// Updates exist only inside lgmon's own window, so a browser never downloads that code.
const UpdateCard = lazy(() => import('./update').then((module) => ({ default: module.UpdateCard })))
const UpdateLink = lazy(() => import('./update').then((module) => ({ default: module.UpdateLink })))

const shown = 6

type Mood = 'loading' | 'offline' | 'empty' | 'down' | 'waiting' | 'paused' | 'up'

function mood(loading: boolean, offline: boolean, services: Monitor[], down: Monitor[]): Mood {
  if (offline) return 'offline'
  if (loading) return 'loading'
  if (!services.length) return 'empty'
  if (down.length) return 'down'
  const active = services.filter((monitor) => monitor.state !== 'paused')
  if (!active.length) return 'paused'
  return active.some((monitor) => monitor.state !== 'up') ? 'waiting' : 'up'
}

// "All clear" only when every active service has answered; a fresh service without data yet is said as such.
function headline(state: Mood, services: Monitor[], down: Monitor[], t: Translate) {
  switch (state) {
    case 'offline':
      return t('sh_startHeadOffline')
    case 'loading':
      return t('sh_startHeadLoading')
    case 'empty':
      return t('sh_startHeadEmpty')
    case 'down':
      return down.every((item) => item.parent)
        ? t('sh_startHeadSubDown', { count: down.length })
        : t('sh_startHeadSvcDown', { count: down.length })
    case 'paused':
      return t('sh_startHeadPaused')
    case 'waiting': {
      const active = services.filter((monitor) => monitor.state !== 'paused')
      const waiting = active.filter((monitor) => monitor.state !== 'up').length
      return waiting === active.length ? t('sh_startHeadChecking') : t('sh_startHeadWaiting', { count: waiting })
    }
  }
  return t('sh_startHeadAllUp')
}

// Troubled ones first, so the window answers "is anything wrong" at a glance; otherwise the board's order.
function troubledFirst(items: Monitor[], families?: Set<string>) {
  const troubled = (item: Monitor) => item.state === 'down' || families?.has(item.id)
  return [...items.filter(troubled), ...items.filter((item) => !troubled(item))]
}

function rowNote(monitor: Monitor, lang: Lang = 'zh', t?: Translate) {
  const tr: Translate = t ?? ((key, vars) => translateCached(lang, key, vars))
  const state = monitor.state
  if (state === 'down') {
    const issue = ownIssue(monitor)
    return issue ? localizeReason(issue, lang, tr) : tr('healthDown')
  }
  if (state === 'paused') return tr('healthPaused')
  if (state !== 'up') return tr('sh_startNoDataYet')
  const uptime = monitor.uptime
  return typeof uptime === 'number'
    ? uptime >= 99.95
      ? '100%'
      : uptime.toFixed(1) + '%'
    : tr('healthUp')
}

/* Every state under a service, so a collapsed row still tells whether something below it is wrong. */
function descendants(monitor: Monitor, all: Monitor[], depth = 0): Monitor[] {
  if (depth > 3) return []
  const direct = all.filter((item) => item.parent === monitor.id)
  return direct.flatMap((child) => [child, ...descendants(child, all, depth + 1)])
}

const foldKey = 'lgmon-start-fold'
function readFolds(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(foldKey) || '{}') as Record<string, boolean>
  } catch {
    return {}
  }
}

/* Open or closed per service, remembered; a service whose parts are failing opens until the person closes it. */
function useFolds() {
  const [folds, setFolds] = useState(readFolds)
  const toggle = (id: string, open: boolean) =>
    setFolds((previous) => {
      const next = { ...previous, [id]: open }
      try {
        localStorage.setItem(foldKey, JSON.stringify(next))
      } catch {
        // A window without storage still folds for this session.
      }
      return next
    })
  return { folds, toggle }
}

const subShown = 6

/* A service and, under it, the parts it depends on (a tunnel, a gateway, a database), folded behind a count. */
function ServiceRow({
  monitor,
  all,
  folds,
  level = 0,
  href = (id) => '#/monitors/' + encodeURIComponent(id),
  foldKey = '',
}: {
  monitor: Monitor
  all: Monitor[]
  folds: ReturnType<typeof useFolds>
  level?: number
  /* Where a row leads: this computer's service page, or another device's synced one. */
  href?: (id: string) => string
  /* Keeps another device's folds apart from this computer's services of the same ID. */
  foldKey?: string
}) {
  const { lang, t } = useI18n()
  const [more, setMore] = useState(false)
  const children = level < 3 ? troubledFirst(all.filter((item) => item.parent === monitor.id)) : []
  const below = children.length ? descendants(monitor, all) : []
  const failing = below.filter((item) => item.state === 'down').length
  const fold = (foldKey ? foldKey + ':' : '') + monitor.id
  const open = folds.folds[fold] ?? failing > 0
  const visible = more ? children : children.slice(0, subShown)
  return (
    <li data-state={monitor.state} data-open={children.length ? open : undefined}>
      <div className="lm-start-row">
        <a {...boardLink(href(monitor.id))}>
          <Dot state={monitor.state} />
          <span className="name">{monitor.name}</span>
          <span className="note">{rowNote(monitor, lang, t)}</span>
        </a>
        {children.length > 0 && (
          <button
            className="lm-start-fold"
            aria-expanded={open}
            aria-label={
              open
                ? t('sh_startFoldCollapse', { name: monitor.name })
                : t('sh_startFoldExpand', { name: monitor.name })
            }
            title={
              failing
                ? t('sh_startSubCountDownTitle', { total: below.length, down: failing })
                : t('sh_startSubCountTitle', { total: below.length })
            }
            onClick={() => folds.toggle(fold, !open)}
          >
            <span className="lm-start-kids" aria-hidden="true">
              {below.slice(0, 6).map((item) => (
                <i key={item.id} data-state={item.state} />
              ))}
            </span>
            <small>{failing ? t('sh_startSubDownShort', { count: failing }) : below.length}</small>
            <Glyph name="chevron" size={14} />
          </button>
        )}
      </div>
      {open && children.length > 0 && (
        <ul
          className="lm-start-sub"
          aria-label={t('sh_startSubListAria', { name: monitor.name })}
        >
          {visible.map((child) => (
            <ServiceRow
              key={child.id}
              monitor={child}
              all={all}
              folds={folds}
              level={level + 1}
              href={href}
              foldKey={foldKey}
            />
          ))}
          {children.length > visible.length && (
            <li className="more">
              <button onClick={() => setMore(true)}>
                {t('sh_startShowMore', { count: children.length - visible.length })}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  )
}
type RemoteHealth = { summary?: BoardStats; error?: string }

/* Each shared board's health, read through this computer's lgmon from its owner, again every 20 seconds. */
function useRemoteHealth(items: LANOutgoing[]) {
  const { api } = useApp()
  const [health, setHealth] = useState<Record<string, RemoteHealth>>({})
  const key = items.map((item) => item.id).join(',')
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    const load = () =>
      Promise.all(
        key.split(',').map((id) =>
          api
            .request<LANRemoteBoard>('/lan/remote/' + encodeURIComponent(id), { signal: controller.signal })
            .then((remote): [string, RemoteHealth] => [id, { summary: remote.board.summary }])
            .catch((err: unknown): [string, RemoteHealth] => [
              id,
              { error: err instanceof Error ? err.message : translateCached(readActiveClientLocale(), 'sh_startRemoteUnreadable') },
            ]),
        ),
      ).then((entries) => {
        if (!controller.signal.aborted) setHealth(Object.fromEntries(entries))
      })
    let stale = false
    void load()
    const timer = setInterval(() => {
      if (document.hidden) {
        stale = true
        return
      }
      void load()
    }, 20_000)
    const onVisibility = () => {
      if (!document.hidden && stale) {
        stale = false
        void load()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [api, key])
  return health
}

function remoteNote(health: RemoteHealth | undefined, t: Translate) {
  const summary = health?.summary
  if (!summary) return health?.error ? t('sh_startRemoteUnreachable') : t('sh_startHeadLoading')
  if (summary.down) return t('sh_cmdDownHint', { count: summary.down })
  if (summary.state === 'empty') return t('sh_startRemoteEmpty')
  if (summary.state === 'paused') return t('healthPaused')
  if (summary.state !== 'up') return t('sh_startNoDataYet')
  return typeof summary.uptime === 'number'
    ? summary.uptime >= 99.95
      ? '100%'
      : summary.uptime.toFixed(1) + '%'
    : t('healthUp')
}

/* Boards other people let this computer see: one group per person, with their avatar and nickname. */
function RemoteBoards({ items, health }: { items: LANOutgoing[]; health: Record<string, RemoteHealth> }) {
  const { t } = useI18n()
  return (
    <section id="start-remote" className="lm-start-remote" aria-label={t('startSharedTitle')}>
      <h2>{t('startSharedTitle')}</h2>
      <ul className="lm-start-list">
        {byOwner(items).map(([key, boards]) => (
          <li key={key} className="lm-start-person">
            <p>
              <Avatar value={boards[0].ownerAvatar} seed={boards[0].fingerprint} size={22} />
              <span>{boards[0].ownerName}</span>
            </p>
            <ul>
              {boards.map((item) => {
                const state = health[item.id]?.summary?.state
                const dot = state === 'up' || state === 'down' || state === 'paused' ? state : 'unknown'
                return (
                  <li key={item.id} data-state={dot}>
                    <div className="lm-start-row">
                      <a {...boardLink('#/lan/remote/' + encodeURIComponent(item.id))}>
                        <Dot state={health[item.id]?.error ? 'unknown' : dot} />
                        <span className="name">{item.boardName}</span>
                        <span className="note" title={health[item.id]?.error}>
                          {remoteNote(health[item.id], t)}
                        </span>
                      </a>
                    </div>
                  </li>
                )
              })}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  )
}

type SharedPerson = { key: string; name: string; avatar?: string; boards: string[] }

/* Shown on hover or focus of the shared chip: everyone sharing with this computer and their boards. */
function SharedPeople({ people }: { people: SharedPerson[] }) {
  return (
    <span className="lm-start-chip-pop" role="tooltip">
      {people.map((person) => (
        <span key={person.key} className="lm-start-chip-person">
          <Avatar value={person.avatar} seed={person.key} size={18} />
          <span>
            <b>{person.name}</b>
            <small>{person.boards.join(' · ')}</small>
          </span>
        </span>
      ))}
    </span>
  )
}

function cloudBoardLink(deviceId: string, boardId: string) {
  return '#/cloud/' + encodeURIComponent(deviceId) + '/boards/' + encodeURIComponent(boardId)
}

type CloudTone = 'up' | 'down' | 'unknown' | 'paused' | 'off'

function cloudTone(device: CloudDeviceSummary): CloudTone {
  if (!device.online) return 'off'
  if (device.downCount > 0) return 'down'
  if (device.boards.some((board) => board.summary.up > 0)) return 'up'
  if (
    device.boards.length > 0 &&
    device.boards.every((board) => board.summary.state === 'paused' || board.summary.state === 'empty') &&
    device.boards.some((board) => board.summary.state === 'paused')
  ) {
    return 'paused'
  }
  return 'unknown'
}

/* "5 services · 17 sub-services": a device's total alone mixed the two and read as more services than it has. */
function countText(services: number, children: number, t: Translate) {
  const parts = [
    t('sh_startCountServices', { count: services }),
    children ? t('sh_startCountSubServices', { count: children }) : '',
  ]
  return parts.filter(Boolean).join(' · ')
}

/* One board of another device, opened: its services as they sync, each with its sub-services folded beneath. */
function CloudBoardServices({
  device,
  board,
  folds,
}: {
  device: CloudDeviceSummary
  board: BoardInfo
  folds: ReturnType<typeof useFolds>
}) {
  const { api } = useApp()
  const { t } = useI18n()
  const view = useResource(
    (signal) =>
      api.request<CloudBoardView>(
        '/cloud/devices/' + encodeURIComponent(device.id) + '/boards/' + encodeURIComponent(board.id),
        { signal },
      ),
    [device.stateUpdated],
    device.id + ':' + board.id,
  )
  const items = view.value?.board.items
  if (!items)
    return (
      <p className="lm-start-cloud-loading">
        {view.error ? view.error : t('sh_startLoadingServices')}
      </p>
    )
  const ids = new Set(items.map((item) => item.id))
  const roots = troubledFirst(items.filter((item) => !item.parent || !ids.has(item.parent)))
  const href = (id: string) =>
    '#/cloud/' + encodeURIComponent(device.id) + '/monitors/' + encodeURIComponent(id)
  return (
    <ul className="lm-start-list lm-start-cloud-services" aria-label={board.name}>
      {roots.map((monitor) => (
        <ServiceRow
          key={monitor.id}
          monitor={monitor}
          all={items}
          folds={folds}
          href={href}
          foldKey={device.id}
        />
      ))}
    </ul>
  )
}

/* The account's other computers, synced through the cloud. Each starts folded as a small card that says whether
   all is well; opening it lists its boards with their services and sub-services. */
function CloudDevices({ devices }: { devices: CloudDeviceSummary[] }) {
  const { lang, t } = useI18n()
  const { now } = useApp()
  const folds = useFolds()
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [boardOpen, setBoardOpen] = useState<Record<string, boolean>>({})
  return (
    <section id="start-cloud" className="lm-start-cloud" aria-label={t('startCloudTitle')}>
      <h2>
        <Glyph name="cloud" size={14} />
        <span>{t('startCloudTitle')}</span>
        <em>{devices.length}</em>
      </h2>
      <ul className="lm-start-cloud-list">
        {devices.map((device) => {
          const tone = cloudTone(device)
          const expanded = open[device.id] ?? false
          const seen = device.stateUpdated || device.lastSeen
          const services = device.boards.reduce((sum, board) => sum + board.summary.services, 0)
          const children = device.boards.reduce((sum, board) => sum + board.summary.children, 0)
          const counts = countText(services, children, t)
          const meta = device.online
            ? t('sh_startCloudOnlineMeta', { counts })
            : t('sh_startCloudLastSeenMeta', { ago: seen ? ago(seen, now(), lang, t) : '—', counts })
          const pill =
            tone === 'off'
              ? t('startCloudOffline')
              : tone === 'down'
                ? t('startCloudDownShort', { count: device.downCount })
                : tone === 'up'
                  ? t('startCloudAllUp')
                  : tone === 'paused'
                    ? t('healthPaused')
                    : t('startCloudWaiting')
          return (
            <li
              key={device.id}
              className="lm-start-cloud-dev"
              data-state={tone}
              data-open={expanded || undefined}
            >
              <button
                type="button"
                className="lm-start-cloud-head"
                aria-expanded={expanded}
                aria-label={t('startCloudToggle', { name: device.name })}
                onClick={() => setOpen((state) => ({ ...state, [device.id]: !expanded }))}
              >
                <span className="lm-start-cloud-face" data-online={device.online || undefined}>
                  <Avatar value={device.avatar} seed={device.id} size={30} />
                  <i aria-hidden="true" />
                </span>
                <span className="lm-start-cloud-name">
                  <span className="lm-start-cloud-title">
                    <b>{device.name}</b>
                    <OSBadge os={device.os} compact />
                  </span>
                  <small>{meta}</small>
                  {device.boards.length > 0 && (
                    <span className="lm-start-cloud-bar" aria-hidden="true">
                      {/* Each board splits into its failing and working parts, so one fault in twenty does not
                          paint the whole board red. */}
                      {device.boards.flatMap((board) => {
                        const total = Math.max(board.summary.services + board.summary.children, 1)
                        if (!device.online)
                          return [<i key={board.id} style={{ flexGrow: total }} data-state="unknown" />]
                        if (board.summary.state === 'paused')
                          return [<i key={board.id} style={{ flexGrow: total }} data-state="paused" />]
                        if (board.summary.state !== 'up' && !board.summary.down)
                          return [<i key={board.id} style={{ flexGrow: total }} data-state="unknown" />]
                        const down = Math.min(board.summary.down, total)
                        return [
                          down > 0 && (
                            <i key={board.id + ':down'} style={{ flexGrow: down }} data-state="down" />
                          ),
                          down < total && (
                            <i key={board.id + ':up'} style={{ flexGrow: total - down }} data-state="up" />
                          ),
                        ].filter(Boolean)
                      })}
                    </span>
                  )}
                </span>
                <span className="lm-start-cloud-pill" data-state={tone}>
                  {pill}
                </span>
                <Glyph name="chevron" size={14} />
              </button>
              {expanded && (
                <ul className="lm-start-cloud-boards" aria-label={device.name}>
                  {device.boards.length === 0 ? (
                    <li className="empty">{t('startCloudNoBoards')}</li>
                  ) : (
                    device.boards.map((board) => {
                      const state = !device.online
                        ? 'unknown'
                        : board.summary.state === 'up' ||
                            board.summary.state === 'down' ||
                            board.summary.state === 'paused'
                          ? board.summary.state
                          : 'unknown'
                      const key = device.id + ':' + board.id
                      const showing = boardOpen[key] ?? (device.boards.length === 1 || board.summary.down > 0)
                      return (
                        <li key={board.id} data-state={state} data-open={showing || undefined}>
                          <div className="lm-start-cloud-board">
                            <a {...boardLink(cloudBoardLink(device.id, board.id))}>
                              <Dot state={state} />
                              <span className="name">{board.name}</span>
                              <span className="svc">
                                {countText(board.summary.services, board.summary.children, t)}
                              </span>
                              <span className="note">{remoteNote({ summary: board.summary }, t)}</span>
                            </a>
                            <button
                              type="button"
                              className="lm-start-fold"
                              aria-expanded={showing}
                              aria-label={
                                showing
                                  ? t('sh_startCloudHideServices', { name: board.name })
                                  : t('sh_startCloudShowServices', { name: board.name })
                              }
                              onClick={() => setBoardOpen((value) => ({ ...value, [key]: !showing }))}
                            >
                              <Glyph name="chevron" size={14} />
                            </button>
                          </div>
                          {showing && <CloudBoardServices device={device} board={board} folds={folds} />}
                        </li>
                      )
                    })
                  )}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/* Local account popover menu is shared via AccountMenu.tsx so StartPage, desktop topbar, and mobile stay consistent. */

export function StartPage({
  theme,
  onSetTheme,
}: {
  theme?: 'light' | 'dark'
  onSetTheme?: (next: 'light' | 'dark') => void
} = {}) {
  const {
    data,
    error,
    monitors,
    monitorsLoaded,
    guide,
    status,
    lan,
    remoteBoards,
    staleSince,
    now,
    boardList,
    cloudStatus,
    cloudDevices,
  } = useApp()
  const currentCloudDevice = cloudDevices.find((device) => device.isCurrent)
  const otherDevices = cloudDevices.filter((device) => !device.isCurrent)
  const { lang, setLang, t } = useI18n()
  const selfName = cloudStatus?.deviceName || lan?.name || lan?.hostname || t('cloudDeviceThis')
  const selfAvatar = lan?.avatar || currentCloudDevice?.avatar
  const selfSeed = cloudStatus?.deviceId || lan?.fingerprint || 'self'
  const selfOS = cloudStatus?.os || lan?.os || currentCloudDevice?.os
  const remoteHealth = useRemoteHealth(remoteBoards)
  const setup = useAgentSetup('all')
  const triple = useTripleClick()
  const folds = useFolds()
  const launcher = inLauncher()
  // The copy from the last visit shows at once; if lgmon cannot be reached, it says that is what it is.
  const offline = !!error && (!data || staleSince > 0)
  const loading = !data || !guide || !monitorsLoaded
  const services = monitors.filter((monitor) => !monitor.parent)
  const children = monitors.length - services.length
  const down = monitors.filter((monitor) => monitor.state === 'down')
  const firing = data?.alerts.length || 0
  const state = mood(loading, offline, monitors, down)
  const parents = new Map(monitors.map((item) => [item.id, item.parent]))
  const families = new Set<string>()
  for (const item of down) {
    for (let parent = item.parent; parent && !families.has(parent); parent = parents.get(parent)) {
      families.add(parent)
    }
  }
  const ordered = troubledFirst(services, families)
  const listed = ordered.slice(0, shown)
  const live = status === 'connected'
  const empty = state === 'empty'
  // The headline and counts describe this computer only; other devices and shared boards have their own chips.
  const localCount = [
    services.length ? t('sh_startCountServices', { count: services.length }) : '',
    children ? t('sh_startCountSubServices', { count: children }) : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const scoped = (list: string[]) =>
    list.length ? [t('sh_startThisComputerPrefix', { text: list[0] }), ...list.slice(1)] : list
  const facts =
    state === 'offline'
      ? [
          staleSince
            ? t('startOfflineStale', { ago: ago(staleSince, now(), lang, t) })
            : t('startOfflineRetry'),
        ]
      : scoped(
          [localCount, firing ? t('sh_startAlertsCount', { count: firing }) : ''].filter(
            Boolean,
          ),
        )
  const sharedSummary = (() => {
    if (!remoteBoards.length) return null
    let downCount = 0
    let upCount = 0
    let unreachable = 0
    let pending = 0
    for (const item of remoteBoards) {
      const entry = remoteHealth[item.id]
      if (!entry) {
        pending++
        continue
      }
      if (entry.error || !entry.summary) {
        unreachable++
        continue
      }
      downCount += entry.summary.down || 0
      upCount += entry.summary.up || 0
    }
    const dotState: 'up' | 'down' | 'unknown' =
      downCount > 0 ? 'down' : pending === remoteBoards.length || unreachable > 0 ? 'unknown' : 'up'
    const countLabel = t('sh_startBoardsCount', { count: remoteBoards.length })
    let detail = t('startSharedAllUp')
    if (pending === remoteBoards.length) {
      detail = t('startSharedLoading')
    } else if (downCount > 0) {
      detail = t('sh_startSharedDown', { count: downCount })
    } else if (unreachable > 0) {
      detail = t('sh_startSharedUnreachable', { count: unreachable })
    } else if (upCount > 0) {
      detail = t('sh_startSharedUp', { count: upCount })
    }
    // The people behind the shared boards: a name or two reads at a glance, more stack like agent icons.
    const people = byOwner(remoteBoards).map(([key, boards]) => ({
      key,
      name: boards[0].ownerName,
      avatar: boards[0].ownerAvatar,
      boards: boards.map((item) => item.boardName),
    }))
    const named =
      people.length <= 2 ? people.map((person) => person.name).join(t('sh_listSep')) : ''
    return {
      dotState,
      title: `${named || t('startSharedSummary')} · ${countLabel}`,
      label: `${t('startSharedSummary')} · ${named ? named + ' · ' : ''}${countLabel}`,
      detail,
      faces: people.slice(0, 3).map((person) => ({ id: person.key, avatar: person.avatar })),
      people,
    }
  })()
  // Up to two other devices get a chip each, named and with their face, so the chip cannot be read as this
  // computer; more than that fold into one chip with stacked faces.
  const cloudChips = (() => {
    if (!otherDevices.length) return []
    const detailOf = (list: CloudDeviceSummary[]) => {
      const online = list.filter((device) => device.online)
      const downCount = online.reduce((sum, device) => sum + device.downCount, 0)
      const dotState: 'up' | 'down' | 'unknown' = downCount > 0 ? 'down' : online.length ? 'up' : 'unknown'
      let detail = t('startCloudAllUp')
      if (downCount > 0) detail = t('startCloudDown', { count: downCount })
      else if (!online.length) detail = t('startCloudOffline')
      else if (online.length < list.length)
        detail = t('startCloudSomeOffline', { count: list.length - online.length })
      return { dotState, detail }
    }
    if (otherDevices.length <= 2)
      return otherDevices.map((device) => {
        const { dotState, detail } = detailOf([device])
        return {
          key: 'cloud-' + device.id,
          target: 'start-cloud',
          dotState,
          title: device.name,
          os: device.os,
          detail:
            device.online && device.totalCount
              ? t('startCloudChipDetail', { count: device.totalCount, state: detail })
              : detail,
          faces: [{ id: device.id, avatar: device.avatar }],
          people: undefined as SharedPerson[] | undefined,
          label: t('startCloudChipLabel', { name: device.name }),
        }
      })
    const { dotState, detail } = detailOf(otherDevices)
    return [
      {
        key: 'cloud',
        target: 'start-cloud',
        dotState,
        title: t('startCloudSummary', { count: otherDevices.length }),
        os: undefined as string | undefined,
        detail,
        faces: otherDevices.slice(0, 3).map((device) => ({ id: device.id, avatar: device.avatar })),
        people: undefined as SharedPerson[] | undefined,
        label: t('startCloudSummary', { count: otherDevices.length }),
      },
    ]
  })()
  const chips = [
    ...cloudChips,
    ...(sharedSummary
      ? [
          {
            ...sharedSummary,
            key: 'shared',
            target: 'start-remote',
            os: undefined as string | undefined,
          },
        ]
      : []),
  ]
  const titleText = headline(state, monitors, down, t)
  const nextLang = lang === 'zh' ? 'en' : 'zh' // i18n-exempt: toggles active locale
  const [localDark, setLocalDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark',
  )
  const darkMode = theme ? theme === 'dark' : localDark
  const toggleTheme = () => {
    const next = darkMode ? 'light' : 'dark'
    if (onSetTheme) {
      onSetTheme(next)
    } else {
      document.documentElement.dataset.theme = next
      setLocalDark(next === 'dark')
      try {
        localStorage.setItem('lgmon-theme', next)
      } catch {
        /* Ignore storage refusal. */
      }
      syncHostTheme(next)
    }
  }
  const customChrome = hasCustomChrome()
  const hostMaximized = useHostMaximized(customChrome)
  return (
    <div className={'lm-start' + (customChrome ? ' has-chrome' : '')} data-mood={state}>
      <TopResizeStrip enabled={customChrome && !hostMaximized} onResizeTop={startHostResizeTop} />
      <i className="lm-start-glow" aria-hidden="true" />
      {customChrome && (
        <div
          className="lm-start-winbar"
          onMouseDown={(event) => onChromeMouseDown(event, { enabled: true, onDragStart: startHostDrag })}
        >
          <WindowControls
            compact
            showMaximize={false}
            onMinimize={minimizeHostWindow}
            onClose={closeHostWindow}
          />
        </div>
      )}
      <header
        className="lm-start-head"
        onMouseDown={(event) =>
          onChromeMouseDown(event, { enabled: customChrome, onDragStart: startHostDrag })
        }
      >
        <span className="lm-start-left">
          <button type="button" className="lm-start-brand" onClick={triple} aria-label="lgmon">
            <BrandMark size={28} />
            <Wordmark />
            <Signature />
          </button>
          <Credits />
        </span>
        <span className="lm-start-tools">
          {data?.pause?.paused && (
            <a
              className="lm-start-lang lm-start-muted"
              {...boardLink('#/settings/notifications')}
              title={t('sh_startMutedTitle')}
            >
              <Glyph name="bellOff" size={13} />
              {t('sh_startMutedBadge')}
            </a>
          )}
          <button
            type="button"
            className="lm-start-lang"
            onClick={toggleTheme}
            title={t('sh_startToggleTheme')}
            aria-label={t('sh_startToggleTheme')}
          >
            <Glyph name={darkMode ? 'sun' : 'moon'} size={13} />
          </button>
          <button
            type="button"
            className="lm-start-lang"
            onClick={() => setLang(nextLang)}
            title={t('langSwitchTitle')}
            aria-label={t('langSwitchTitle')}
          >
            {t('sh_langToggleShort')}
          </button>
          <span className="lm-start-live" data-live={live || undefined}>
            <i aria-hidden="true" />
            {offline ? t('startDisconnected') : live ? t('startRunning') : t('connecting')}
          </span>
          <AccountMenu size={28} linkProps={boardLink} />
        </span>
      </header>

      <main className="lm-start-main">
        {launcher && (
          <Suspense fallback={null}>
            <UpdateCard />
          </Suspense>
        )}
        <section className="lm-start-hero" aria-label={t('sh_startOverviewAria')}>
          <div className="lm-start-hero-main">
            <h1>{titleText}</h1>
            {facts.length > 0 && <p>{facts.join(' · ')}</p>}
          </div>
        </section>

        {listed.length > 0 && (
          <section className="lm-start-local" aria-label={selfName}>
            <div className="lm-start-local-head">
              <span className="lm-start-cloud-face" data-online={live || undefined}>
                <Avatar value={selfAvatar} seed={selfSeed} size={28} />
                <i aria-hidden="true" />
              </span>
              <span className="lm-start-local-meta">
                <b>{selfName}</b>
                <span className="lm-dev-self-tag">{t('cloudDeviceThis')}</span>
                <OSBadge os={selfOS} />
              </span>
              {localCount && <small className="lm-start-local-count">{localCount}</small>}
            </div>
            <ul
              className="lm-start-list"
              aria-label={t('sh_startLocalServicesAria')}
            >
              {listed.map((monitor) => (
                <ServiceRow key={monitor.id} monitor={monitor} all={monitors} folds={folds} />
              ))}
              {ordered.length > shown && (
                <li className="more">
                  <a {...boardLink('#/')}>
                    {t('sh_startMoreServicesLink', { count: ordered.length - shown })}
                  </a>
                </li>
              )}
            </ul>
          </section>
        )}

        {chips.length > 0 && (
          <nav
            className="lm-start-chips"
            data-count={chips.length}
            aria-label={t('sh_startOtherDevicesAria')}
          >
            {chips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                className="lm-start-shared-summary"
                data-state={chip.dotState}
                aria-label={chip.label + ' · ' + chip.detail}
                onClick={() => document.getElementById(chip.target)?.scrollIntoView({ behavior: 'smooth' })}
              >
                {chip.people && <SharedPeople people={chip.people} />}
                {chip.faces.length > 0 && (
                  <span
                    className="lm-start-chip-faces"
                    data-stacked={chip.faces.length > 1 || undefined}
                    aria-hidden="true"
                  >
                    {chip.faces.map((device) => (
                      <Avatar
                        key={device.id}
                        value={device.avatar}
                        seed={device.id}
                        size={chip.faces.length === 1 ? 26 : 18}
                      />
                    ))}
                  </span>
                )}
                <span className="lm-start-chip-body">
                  <span className="lm-start-shared-top">
                    {chip.faces.length === 0 && <Dot state={chip.dotState} />}
                    <span className="lm-start-chip-title">{chip.title}</span>
                    {chip.os && <OSBadge os={chip.os} compact />}
                  </span>
                  <span className="lm-start-shared-detail">
                    {chip.faces.length > 0 && <Dot state={chip.dotState} />}
                    {chip.detail}
                  </span>
                </span>
              </button>
            ))}
          </nav>
        )}

        {otherDevices.length > 0 && <CloudDevices devices={otherDevices} />}

        {remoteBoards.length > 0 && <RemoteBoards items={remoteBoards} health={remoteHealth} />}

        <AgentCard
          persona
          quiet={!empty}
          title={empty ? t('startAgentTitleEmpty') : t('startAgentTitleReady')}
          lead={empty ? t('startAgentLeadEmpty') : t('startAgentLeadReady')}
          text={startPrompt(setup, !empty, lang)}
          choices={promptChoices(setup, !empty, boardList[0], lang)}
        />
      </main>

      <footer className="lm-start-foot">
        <a className={'lm-start-board' + (empty ? ' soft' : '')} {...boardLink('#/')}>
          <Glyph name="board" size={17} />
          {t('startOpenBoard')}
        </a>
        <nav aria-label={t('settingsMore')}>
          <a {...boardLink('#/alerts')}>
            {t('alerts')}
            {firing ? ' ' + firing : ''}
          </a>
          <a {...boardLink('#/settings')}>{t('settings')}</a>
          {launcher && (
            <button
              type="button"
              className="lm-start-foot-link"
              onClick={() => openCurrentInBrowser('#/')}
            >
              {t('sh_winBrowserLabel')}
            </button>
          )}
          {launcher && (
            <Suspense fallback={null}>
              <UpdateLink />
            </Suspense>
          )}
        </nav>
        <div className="lm-start-foot-credits">
          <span>© 2026 LFen</span>
          <Credits />
        </div>
      </footer>
    </div>
  )
}
