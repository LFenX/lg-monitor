/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useRef, useState } from 'react'
import { allows } from './access'
import { useI18n } from './i18n'
import { inLauncher, openCurrentInBrowser, setHostWindowMode } from './launcher'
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
  const { lang, setLang } = useI18n()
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
    const onEscape = (event: KeyboardEvent) => {
      if (ime.isComposing(event)) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onEscape)
    return () => {
      window.removeEventListener('keydown', onEscape)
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
      ['告警中心', '#/alerts', 'alert', 'alerts'],
      ['波西米亚对话页', '#/assistant', 'sparkles', 'bohemia ai chat assistant 全屏 页面'],
      ...(!guest
        ? ([
            ['设备监控', '#/devices', 'server', 'devices cpu memory disk'],
            ['通知与桌面弹窗', '#/notifications', 'bell', 'notifications toast quiet hours feishu'],
            ['局域网与共享', '#/lan', 'globe', 'lan share'],
            ['团队', '#/teams', 'layers', 'teams'],
            ['自定义视图', '#/views', 'board', 'dashboards views'],
            ['探索这台电脑', '#/explore', 'compass', 'explore ports services processes'],
            ['接入 Agent', '#/connect', 'plug', 'mcp agent'],
            ['存储与归档', '#/settings/storage', 'layers', 'storage archive sqlite'],
            ['弹窗免打扰设置', '#/settings/notifications', 'bell', 'toast popup mute'],
            ['系统设置', '#/settings', 'settings', 'settings general'],
          ] as [string, string, IconName, string][])
        : []),
    ]

    for (const board of boardList)
      if (match(board.name, board.id, board.description))
        result.push({
          id: 'board:' + board.id,
          group: '面板',
          icon: 'board',
          title: board.name,
          secondary: board.description,
          hint: board.summary.down ? board.summary.down + ' 个异常' : '',
          run: go('#/boards/' + encodeURIComponent(board.id)),
        })

    for (const [title, hash, icon, alias] of pages)
      if (match(title, alias))
        result.push({ id: 'page:' + hash, group: '页面', icon, title, run: go(hash) })

    for (const item of monitors)
      if (match(item.name, item.id, item.description, ...item.watching)) {
        result.push({
          id: 'mon:' + item.id,
          group: '服务',
          icon: 'radar',
          title: item.name,
          secondary: item.watching.join(' · '),
          hint:
            item.state === 'up'
              ? '正常'
              : item.state === 'down'
                ? '异常'
                : item.state === 'paused'
                  ? '已暂停'
                  : '等待',
          run: go('#/monitors/' + encodeURIComponent(item.id)),
        })
      }

    if (!guest) {
      for (const dev of cloudDevices) {
        if (dev.isCurrent) continue
        if (match(dev.name, dev.id)) {
          result.push({
            id: 'cdev:' + dev.id,
            group: '云端设备',
            icon: 'server',
            title: dev.name,
            secondary: '设备状态',
            hint: dev.online ? '在线' : '离线',
            run: go('#/cloud/' + encodeURIComponent(dev.id) + '/devices'),
          })
        }
        for (const b of dev.boards || []) {
          if (match(b.name, dev.name, b.id)) {
            result.push({
              id: 'cboard:' + dev.id + ':' + b.id,
              group: '云端设备',
              icon: 'board',
              title: b.name,
              secondary: dev.name,
              hint: b.summary?.down > 0 ? b.summary.down + ' 个异常' : '',
              run: go('#/cloud/' + encodeURIComponent(dev.id) + '/boards/' + encodeURIComponent(b.id)),
            })
          }
        }
      }

      for (const rb of remoteBoards) {
        if (match(rb.boardName, rb.ownerName, rb.id)) {
          result.push({
            id: 'rboard:' + rb.id,
            group: '共享面板',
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
          group: '自定义视图',
          icon: 'board',
          title: page.title,
          secondary: page.description,
          run: go('#/views/' + encodeURIComponent(page.id)),
        })

    for (const host of data?.collectors || [])
      if (match(host.hostname, host.id))
        result.push({
          id: 'host:' + host.id,
          group: '电脑',
          icon: 'server',
          title: host.hostname || host.id,
          hint: host.online ? '在线' : '离线',
          run: go('#/devices/' + encodeURIComponent(host.id)),
        })

    // Quick actions
    const actions: { id: string; title: string; alias: string; icon: IconName; hint?: string; run: () => void }[] = [
      {
        id: 'act:refresh',
        title: '立即刷新监控数据',
        alias: 'refresh reload',
        icon: 'refresh',
        hint: 'R',
        run: () => {
          refresh()
          toast.info('正在刷新数据')
        },
      },
      ...(setTheme
        ? [
            {
              id: 'act:theme',
              title: theme === 'dark' ? '切换到浅色主题' : '切换到深色主题',
              alias: 'theme dark light appearance',
              icon: 'settings' as IconName,
              run: () => setTheme(theme === 'dark' ? 'light' : 'dark'),
            },
          ]
        : []),
      {
        id: 'act:lang',
        title: lang === 'zh' ? 'Switch language to English' : '切换界面语言为简体中文',
        alias: 'language english chinese i18n',
        icon: 'globe',
        run: () => setLang(lang === 'zh' ? 'en' : 'zh'),
      },
      ...(inLauncher()
        ? [
            {
              id: 'act:open-browser',
              title: lang === 'en' ? 'Open current page in browser' : '在浏览器中打开当前网页',
              alias: 'browser web external open tab 网页版',
              icon: 'globe' as IconName,
              run: () => openCurrentInBrowser(),
            },
            {
              id: 'act:compact-window',
              title: lang === 'en' ? 'Switch to compact overview window' : '切换到迷你概览小窗',
              alias: 'compact mini start overview window 小窗 概览',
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
              title: paused ? '恢复全部告警通知' : '暂停告警通知 1 小时（免打扰）',
              alias: 'pause mute snooze resume notification',
              icon: 'bell' as IconName,
              run: () => {
                void api
                  .request('/notifications/pause', {
                    method: paused ? 'DELETE' : 'PUT',
                    ...(paused ? {} : { body: JSON.stringify({ for: '1h', reason: '命令面板快捷暂停' }) }),
                  })
                  .then(() => {
                    toast.success(paused ? '已恢复告警通知' : '已暂停告警通知 1 小时')
                    refresh()
                  })
                  .catch((err: unknown) =>
                    toast.error('操作失败', err instanceof Error ? err.message : undefined),
                  )
              },
            },
          ]
        : []),
      ...(openNewBoard && !guest
        ? [
            {
              id: 'act:new-board',
              title: '新建监控面板',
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
              title: '收起 / 展开侧边栏',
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
              title: '查看键盘快捷键说明',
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
          group: '快捷操作',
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
        group: item.kind === 'service' ? 'Windows 服务' : '端口',
        icon: item.kind === 'service' ? 'layers' : 'globe',
        title:
          item.kind === 'service'
            ? item.displayName || item.name
            : ':' + item.port + ' ' + (item.process || ''),
        secondary: item.kind === 'service' ? item.name : item.address,
        hint: item.monitoredBy
          ? '已监控'
          : item.kind === 'service'
            ? item.state === 'running'
              ? '运行中'
              : '已停止'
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
        title: '问波西米亚：' + query.trim(),
        secondary: '让助手查询并回答',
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
      <div className="palette" role="dialog" aria-modal="true" aria-label="命令面板与搜索">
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
            placeholder="搜索服务、面板、设备、快捷操作、端口…"
            aria-label="搜索"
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
          <div className="palette-empty">没有找到。按 Enter 也可以直接问波西米亚。</div>
        )}
      </div>
    </div>
  )
}
