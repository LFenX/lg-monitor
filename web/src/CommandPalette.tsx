/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useRef, useState } from 'react'
import { allows } from './access'
import { useI18n } from './i18n'
import { inLauncher, openCurrentInBrowser, setHostWindowMode } from './launcher'
import { localizeWatchingList } from './monitor-text'
import { useApp } from './state'
import { useToast } from './toast'
import type { ExploreItem, ExploreResult, ThemeChoice } from './types'
import { Icon } from './ui'
import type { IconName } from './ui'
import { isCoarsePointer, isEditableElement, lockBodyScroll, useIMEComposition } from './viewport'

type Entry = {
  id: string
  group: string
  icon: IconName
  title: string
  secondary?: string
  hint?: string
  run: () => void
}

const go = (hash: string) => () => {
  window.location.hash = hash
}

export function CommandPalette({
  close,
  askAssistant,
  setTheme,
  toggleRail,
  openShortcuts,
  openNewBoard,
}: {
  close: () => void
  askAssistant: () => void
  setTheme?: (next: ThemeChoice) => void
  toggleRail?: () => void
  openShortcuts?: () => void
  openNewBoard?: () => void
}) {
  const {
    api,
    monitors,
    boards,
    boardList,
    cloudDevices,
    remoteBoards,
    data,
    theme,
    scope,
    guest,
    refresh,
  } = useApp()
  const { lang, setLang, t } = useI18n()
  const toast = useToast()
  const [query, setQuery] = useState(''),
    [selected, setSelected] = useState(0),
    [remote, setRemote] = useState<ExploreItem[]>([])
  const input = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const ime = useIMEComposition()
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const releaseScroll = lockBodyScroll()
    input.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent) => {
      if (ime.isComposing(event) || event.defaultPrevented) return
      if (document.querySelector('dialog[open], .lm-admin, .lm-select-pop')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        input.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      releaseScroll()
      if (opener && opener.isConnected && opener.focus && !(isCoarsePointer() && isEditableElement(opener))) {
        opener.focus({ preventScroll: true })
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const keyword = query.trim().toLowerCase()
  const canEdit = !guest && allows(scope, 'config')

  useEffect(() => {
    setRemote([])
    if (guest || keyword.length < 2 || !data?.collectors.length) return
    const controller = new AbortController()
    // Services and ports live on the collector, so they are searched only after the user pauses.
    const timer = setTimeout(() => {
      for (const kind of ['services', 'ports'] as const) {
        const itemKind = kind === 'services' ? 'service' : 'port'
        void api
          .request<ExploreResult>(
            '/explore?' + new URLSearchParams({ kind, q: keyword, limit: '6' }).toString(),
            { signal: controller.signal },
          )
          .then((result) => {
            if (!controller.signal.aborted)
              setRemote((items) => [...items.filter((item) => item.kind !== itemKind), ...result.items])
          })
          .catch(() => {})
      }
    }, 250)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, guest, keyword, data?.collectors.length])

  const entries = useMemo(() => {
    const match = (...values: (string | undefined)[]) =>
      !keyword || values.some((value) => value?.toLowerCase().includes(keyword))
    const result: Entry[] = []
    const paused = !!data?.pause?.paused

    const pages: [string, string, IconName, string][] = [
      [t('sh_cmdPageAlerts'), '#/alerts', 'alert', 'alerts'],
      [t('sh_cmdPageAssistant'), '#/assistant', 'sparkles', 'bohemia ai chat assistant'],
      ...(!guest
        ? ([
            [t('sh_cmdPageDevices'), '#/devices', 'server', 'devices cpu memory disk'],
            [t('sh_cmdPageNotifications'), '#/notifications', 'bell', 'notifications toast quiet hours feishu'],
            [t('sh_cmdPageLan'), '#/lan', 'globe', 'lan share'],
            [t('sh_cmdPageTeams'), '#/teams', 'layers', 'teams'],
            [t('sh_cmdPageViews'), '#/views', 'board', 'dashboards views'],
            [t('sh_cmdPageExplore'), '#/explore', 'compass', 'explore ports services processes'],
            [t('sh_cmdPageConnect'), '#/connect', 'plug', 'mcp agent'],
            [t('sh_cmdPageStorage'), '#/settings/storage', 'layers', 'storage archive sqlite'],
            [t('sh_cmdPageNotifSettings'), '#/settings/notifications', 'bell', 'toast popup mute'],
            [t('sh_cmdPageSettings'), '#/settings', 'settings', 'settings general'],
          ] as [string, string, IconName, string][])
        : []),
    ]

    for (const board of boardList)
      if (match(board.name, board.id, board.description))
        result.push({
          id: 'board:' + board.id,
          group: t('sh_cmdGroupBoards'),
          icon: 'board',
          title: board.name,
          secondary: board.description,
          hint: board.summary.down ? t('sh_cmdDownHint', { count: board.summary.down }) : '',
          run: go('#/boards/' + encodeURIComponent(board.id)),
        })

    for (const [title, hash, icon, alias] of pages)
      if (match(title, alias))
        result.push({ id: 'page:' + hash, group: t('sh_cmdGroupPages'), icon, title, run: go(hash) })

    for (const item of monitors) {
      const watching = localizeWatchingList(item.watching, lang, t)
      if (match(item.name, item.id, item.description, ...watching, ...item.watching)) {
        result.push({
          id: 'mon:' + item.id,
          group: t('sh_cmdGroupServices'),
          icon: 'radar',
          title: item.name,
          secondary: watching.join(' · '),
          hint:
            item.state === 'up'
              ? t('healthUp')
              : item.state === 'down'
                ? t('healthDown')
                : item.state === 'paused'
                  ? t('healthPaused')
                  : t('healthUnknown'),
          run: go('#/monitors/' + encodeURIComponent(item.id)),
        })
      }
    }

    if (!guest) {
      for (const dev of cloudDevices) {
        if (dev.isCurrent) continue
        if (match(dev.name, dev.id)) {
          result.push({
            id: 'cdev:' + dev.id,
            group: t('sh_cmdGroupCloud'),
            icon: 'server',
            title: dev.name,
            secondary: t('sh_cmdDeviceStatus'),
            hint: dev.online ? t('sh_cmdOnline') : t('sh_cmdOffline'),
            run: go('#/cloud/' + encodeURIComponent(dev.id) + '/devices'),
          })
        }
        for (const b of dev.boards || []) {
          if (match(b.name, dev.name, b.id)) {
            result.push({
              id: 'cboard:' + dev.id + ':' + b.id,
              group: t('sh_cmdGroupCloud'),
              icon: 'board',
              title: b.name,
              secondary: dev.name,
              hint: b.summary?.down > 0 ? t('sh_cmdDownHint', { count: b.summary.down }) : '',
              run: go('#/cloud/' + encodeURIComponent(dev.id) + '/boards/' + encodeURIComponent(b.id)),
            })
          }
        }
      }

      for (const rb of remoteBoards) {
        if (match(rb.boardName, rb.ownerName, rb.id)) {
          result.push({
            id: 'rboard:' + rb.id,
            group: t('sh_cmdGroupShared'),
            icon: 'board',
            title: rb.boardName,
            secondary: rb.ownerName,
            run: go('#/lan/remote/' + encodeURIComponent(rb.id)),
          })
        }
      }
    }

    for (const page of boards)
      if (match(page.title, page.id, page.description))
        result.push({
          id: 'view:' + page.id,
          group: t('sh_cmdGroupViews'),
          icon: 'board',
          title: page.title,
          secondary: page.description,
          run: go('#/views/' + encodeURIComponent(page.id)),
        })

    for (const host of data?.collectors || [])
      if (match(host.hostname, host.id))
        result.push({
          id: 'host:' + host.id,
          group: t('sh_cmdGroupHosts'),
          icon: 'server',
          title: host.hostname || host.id,
          hint: host.online ? t('sh_cmdOnline') : t('sh_cmdOffline'),
          run: go('#/devices/' + encodeURIComponent(host.id)),
        })

    // Quick actions
    const nextLang = lang === 'zh' ? 'en' : 'zh' // i18n-exempt: toggles active locale
    const actions: { id: string; title: string; alias: string; icon: IconName; hint?: string; run: () => void }[] = [
      {
        id: 'act:refresh',
        title: t('sh_cmdActRefresh'),
        alias: 'refresh reload',
        icon: 'refresh',
        hint: 'R',
        run: () => {
          refresh()
          toast.info(t('sh_cmdActRefreshing'))
        },
      },
      ...(setTheme
        ? [
            {
              id: 'act:theme',
              title: theme === 'dark' ? t('sh_cmdActThemeLight') : t('sh_cmdActThemeDark'),
              alias: 'theme dark light appearance',
              icon: 'settings' as IconName,
              run: () => setTheme(theme === 'dark' ? 'light' : 'dark'),
            },
          ]
        : []),
      {
        id: 'act:lang',
        title: t('sh_langSwitchTarget'),
        alias: 'language english chinese i18n',
        icon: 'globe',
        run: () => setLang(nextLang),
      },
      ...(inLauncher()
        ? [
            {
              id: 'act:open-browser',
              title: t('sh_winOpenBrowserAlt'),
              alias: 'browser web external open tab',
              icon: 'globe' as IconName,
              run: () => openCurrentInBrowser(),
            },
            {
              id: 'act:compact-window',
              title: t('sh_winCompactTitle'),
              alias: 'compact mini start overview window',
              icon: 'board' as IconName,
              run: () => {
                setHostWindowMode('compact')
                window.location.hash = '#/start'
              },
            },
          ]
        : []),
      ...(canEdit
        ? [
            {
              id: 'act:pause',
              title: paused ? t('sh_cmdActResumeNotif') : t('sh_cmdActPauseNotif'),
              alias: 'pause mute snooze resume notification',
              icon: 'bell' as IconName,
              run: () => {
                void api
                  .request('/notifications/pause', {
                    method: paused ? 'DELETE' : 'PUT',
                    ...(paused ? {} : { body: JSON.stringify({ for: '1h', reason: t('sh_cmdActPauseReason') }) }),
                  })
                  .then(() => {
                    toast.success(paused ? t('sh_cmdActResumedToast') : t('sh_cmdActPausedToast'))
                    refresh()
                  })
                  .catch((err: unknown) =>
                    toast.error(t('sh_cmdActFailed'), err instanceof Error ? err.message : undefined),
                  )
              },
            },
          ]
        : []),
      ...(openNewBoard && !guest
        ? [
            {
              id: 'act:new-board',
              title: t('sh_cmdActNewBoard'),
              alias: 'new create board',
              icon: 'plus' as IconName,
              run: openNewBoard,
            },
          ]
        : []),
      ...(toggleRail
        ? [
            {
              id: 'act:rail',
              title: t('sh_cmdActToggleRail'),
              alias: 'sidebar rail fold toggle',
              icon: 'board' as IconName,
              hint: '[',
              run: toggleRail,
            },
          ]
        : []),
      ...(openShortcuts
        ? [
            {
              id: 'act:shortcuts',
              title: t('sh_cmdActShortcuts'),
              alias: 'shortcuts keyboard help',
              icon: 'settings' as IconName,
              hint: '?',
              run: openShortcuts,
            },
          ]
        : []),
    ]

    for (const act of actions) {
      if (match(act.title, act.alias)) {
        result.push({
          id: act.id,
          group: t('sh_cmdGroupActions'),
          icon: act.icon,
          title: act.title,
          hint: act.hint,
          run: act.run,
        })
      }
    }

    for (const item of remote)
      result.push({
        id: 'rem:' + item.kind + ':' + item.name + ':' + (item.port || ''),
        group: item.kind === 'service' ? t('sh_cmdGroupWinServices') : t('sh_cmdGroupPorts'),
        icon: item.kind === 'service' ? 'layers' : 'globe',
        title:
          item.kind === 'service'
            ? item.displayName || item.name
            : ':' + item.port + ' ' + (item.process || ''),
        secondary: item.kind === 'service' ? item.name : item.address,
        hint: item.monitoredBy
          ? t('sh_cmdMonitored')
          : item.kind === 'service'
            ? item.state === 'running'
              ? t('sh_cmdRunning')
              : t('sh_cmdStopped')
            : '',
        run: go(
          '#/explore?' +
            new URLSearchParams({
              kind: item.kind === 'service' ? 'services' : 'ports',
              q: item.kind === 'service' ? item.name : String(item.port),
            }).toString(),
        ),
      })

    if (keyword)
      result.push({
        id: 'ai:ask',
        group: 'AI',
        icon: 'sparkles',
        title: t('sh_cmdAskBohemia', { query: query.trim() }),
        secondary: t('sh_cmdAskBohemiaSub'),
        run: () => {
          askAssistant()
          try {
            sessionStorage.setItem('lgmon-assistant-draft', query.trim())
          } catch {
            /* The question just needs retyping. */
          }
          window.dispatchEvent(new CustomEvent('lgmon-ask'))
        },
      })
    return result.slice(0, 45)
  }, [
    keyword,
    query,
    guest,
    canEdit,
    boardList,
    monitors,
    cloudDevices,
    remoteBoards,
    boards,
    data?.collectors,
    data?.pause?.paused,
    remote,
    theme,
    lang,
    t,
    api,
    refresh,
    setTheme,
    setLang,
    toggleRail,
    openShortcuts,
    openNewBoard,
    askAssistant,
    toast,
  ])

  const clamped = entries.length ? Math.min(selected, entries.length - 1) : 0
  useEffect(() => setSelected(0), [keyword])
  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    active?.scrollIntoView?.({ block: 'nearest' })
  }, [clamped, entries.length])

  const choose = (entry?: Entry) => {
    if (!entry) return
    entry.run()
    close()
  }
  const activeOptionId = entries[clamped] ? 'palette-opt-' + clamped : undefined
  let group = ''
  return (
    <div
      className="palette-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && close()}
    >
      <div className="palette" role="dialog" aria-modal="true" aria-label={t('sh_cmdDialogAria')}>
        <div className="palette-input">
          <Icon name="search" size={18} />
          <input
            ref={input}
            role="combobox"
            enterKeyHint="go"
            aria-expanded={entries.length > 0}
            aria-controls="palette-listbox"
            aria-activedescendant={activeOptionId}
            value={query}
            placeholder={t('sh_cmdPlaceholder')}
            aria-label={t('sh_topSearch')}
            onChange={(event) => setQuery(event.target.value)}
            onCompositionStart={ime.onCompositionStart}
            onCompositionEnd={ime.onCompositionEnd}
            onKeyDown={(event) => {
              if (ime.isComposing(event)) return
              if (event.key === 'Tab') {
                event.preventDefault()
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                close()
                return
              }
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setSelected((value) => Math.min(entries.length - 1, value + 1))
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setSelected((value) => Math.max(0, value - 1))
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                choose(entries[clamped])
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        {entries.length ? (
          <ul id="palette-listbox" ref={listRef} className="palette-results" role="listbox">
            {entries.map((entry, index) => {
              const heading = entry.group !== group
              group = entry.group
              return (
                <li key={entry.id + '-' + index} role="presentation">
                  {heading && <div className="palette-group">{entry.group}</div>}
                  <div
                    id={'palette-opt-' + index}
                    className="palette-item"
                    role="option"
                    aria-selected={index === clamped}
                    onMouseEnter={() => setSelected(index)}
                    onClick={() => choose(entry)}
                  >
                    <Icon name={entry.icon} size={17} />
                    <span>
                      {entry.title}
                      {entry.secondary && <span className="secondary"> · {entry.secondary}</span>}
                    </span>
                    {entry.hint && <small>{entry.hint}</small>}
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="palette-empty">{t('sh_cmdEmpty')}</div>
        )}
      </div>
    </div>
  )
}
