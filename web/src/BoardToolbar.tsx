/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { buildCSV, copyText, downloadText, safeFilename } from './export'
import { Glyph, kindName } from './glyphs'
import { useI18n } from './i18n'
import { roleOf, roles } from './roles'
import { healthText, latencyText, percentText, severity } from './status'
import { useToast } from './toast'
import { getVisualViewportRect, isIMEEvent } from './viewport'
import type { BoardView, Health, Monitor } from './types'

export type StatusFilter = 'all' | 'down' | 'unknown' | 'up'
export type SortMode = 'severity' | 'name' | 'uptimeAsc' | 'uptimeDesc' | 'latencyDesc' | 'checked'
export type GroupByMode = 'none' | 'role' | 'kind' | 'status' | 'host'

export type BoardFilterState = {
  query: string
  status: StatusFilter
  kind: string
  sort: SortMode
  groupBy: GroupByMode
  onlyPinned: boolean
}

export const defaultBoardFilter: BoardFilterState = {
  query: '',
  status: 'all',
  kind: '',
  sort: 'severity',
  groupBy: 'none',
  onlyPinned: false,
}

const PINS_KEY = 'lgmon-pinned-monitors'

export function readPinnedMonitors(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(PINS_KEY) || '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

export function writePinnedMonitors(ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(PINS_KEY, JSON.stringify(ids))
    else localStorage.removeItem(PINS_KEY)
  } catch {
    /* Ignore private storage refusal. */
  }
}

export type ServiceGroup = { item: Monitor; below: Monitor[] }
export type GroupSection = { key: string; label: string; groups: ServiceGroup[] }

function groupWorstState(group: ServiceGroup): Health {
  let worst = group.item.state
  for (const child of group.below) {
    if (severity(child.state) < severity(worst)) worst = child.state
  }
  return worst
}

export function hasActiveBoardFilter(state: BoardFilterState): boolean {
  return !!state.query.trim() || state.status !== 'all' || !!state.kind || state.onlyPinned
}

export function filterAndSortGroups(
  groups: ServiceGroup[],
  state: BoardFilterState,
  pins: Set<string>,
): ServiceGroup[] {
  const words = state.query.trim().toLowerCase()
  const hitText = (item: Monitor) =>
    [item.name, item.id, item.description || '', ...item.watching, ...(item.hosts || []).map((h) => h.hostname)]
      .join(' ')
      .toLowerCase()
      .includes(words)

  const filtered = groups.filter((group) => {
    if (state.onlyPinned && !pins.has(group.item.id)) return false
    if (state.status !== 'all') {
      const worst = groupWorstState(group)
      const selfHit = group.item.state === state.status
      const childHit = group.below.some((c) => c.state === state.status)
      if (state.status === 'up' ? worst !== 'up' : !selfHit && !childHit) return false
    }
    if (state.kind && group.item.kind !== state.kind && !group.below.some((c) => c.kind === state.kind)) {
      return false
    }
    if (words && !hitText(group.item) && !group.below.some(hitText)) return false
    return true
  })

  return filtered
    .map((group, index) => ({ group, index }))
    .sort((a, b) => {
      const pa = pins.has(a.group.item.id) ? 0 : 1
      const pb = pins.has(b.group.item.id) ? 0 : 1
      if (pa !== pb) return pa - pb
      const ia = a.group.item
      const ib = b.group.item
      switch (state.sort) {
        case 'name':
          return ia.name.localeCompare(ib.name)
        case 'uptimeAsc':
          return (ia.uptime ?? 101) - (ib.uptime ?? 101) || a.index - b.index
        case 'uptimeDesc':
          return (ib.uptime ?? -1) - (ia.uptime ?? -1) || a.index - b.index
        case 'latencyDesc':
          return (ib.latencyMs ?? -1) - (ia.latencyMs ?? -1) || a.index - b.index
        case 'checked':
          return (ib.hosts[0]?.ts ?? 0) - (ia.hosts[0]?.ts ?? 0) || a.index - b.index
        default:
          return a.index - b.index
      }
    })
    .map((entry) => entry.group)
}

export function sectionizeGroups(groups: ServiceGroup[], groupBy: GroupByMode): GroupSection[] {
  if (groupBy === 'none') return [{ key: 'all', label: '', groups }]
  const buckets = new Map<string, GroupSection>()
  const add = (key: string, label: string, group: ServiceGroup) => {
    const existing = buckets.get(key)
    if (existing) existing.groups.push(group)
    else buckets.set(key, { key, label, groups: [group] })
  }
  for (const group of groups) {
    const item = group.item
    if (groupBy === 'role') {
      const r = roleOf(item)
      add(r, roles[r]?.name || r, group)
    } else if (groupBy === 'kind') {
      add(item.kind, kindName[item.kind] || item.kind, group)
    } else if (groupBy === 'status') {
      const worst = groupWorstState(group)
      add(worst, healthText[worst] || worst, group)
    } else if (groupBy === 'host') {
      const host = item.hosts[0]?.hostname || item.collector || '未指定主机'
      add(host, host, group)
    }
  }
  return [...buckets.values()]
}

export function buildBoardMarkdown(board: BoardView): string {
  const s = board.summary
  const lines = [
    `# ${board.name} 状态摘要`,
    '',
    `- 生成时间：${new Date().toLocaleString()}`,
    `- 概况：正常 ${s.up} · 异常 ${s.down} · 等待 ${s.unknown}（共 ${s.services} 个服务，${s.children} 个子服务）`,
    '',
    '| 服务 | 状态 | 24h 可用率 | 7d 可用率 | 响应 | 主机 | 监控项 |',
    '| --- | --- | ---: | ---: | ---: | --- | --- |',
  ]
  for (const item of board.items) {
    const prefix = item.depth ? '↳ '.repeat(Math.min(item.depth, 3)) : ''
    lines.push(
      `| ${prefix}${item.name.replace(/\|/g, '\\|')} | ${healthText[item.state]} | ${percentText(item.uptime)} | ${percentText(item.uptime7d)} | ${item.latencyMs != null ? latencyText(item.latencyMs) : '—'} | ${item.hosts[0]?.hostname || '—'} | ${item.watching.join(' · ').replace(/\|/g, '\\|')} |`,
    )
  }
  return lines.join('\n') + '\n'
}

const sortLabels: Record<SortMode, { zh: string; en: string }> = {
  severity: { zh: '异常优先', en: 'Severity' },
  name: { zh: '名称 A→Z', en: 'Name A→Z' },
  uptimeAsc: { zh: '可用率低→高', en: 'Uptime ↑' },
  uptimeDesc: { zh: '可用率高→低', en: 'Uptime ↓' },
  latencyDesc: { zh: '响应慢→快', en: 'Slowest' },
  checked: { zh: '最近检查', en: 'Last check' },
}

const groupLabels: Record<GroupByMode, { zh: string; en: string }> = {
  none: { zh: '无', en: 'None' },
  role: { zh: '角色', en: 'Role' },
  kind: { zh: '类型', en: 'Kind' },
  status: { zh: '状态', en: 'State' },
  host: { zh: '主机', en: 'Host' },
}

const statusLabels: Record<StatusFilter, { zh: string; en: string }> = {
  all: { zh: '全部', en: 'All' },
  down: { zh: '异常', en: 'Down' },
  unknown: { zh: '等待', en: 'Wait' },
  up: { zh: '正常', en: 'Up' },
}

type PanelPos = { left: number; top: number; maxHeight: number }

function placePopover(anchor: HTMLElement, panelWidth = 296): PanelPos {
  const rect = anchor.getBoundingClientRect()
  const vp = getVisualViewportRect()
  const pad = 10
  const width = Math.min(panelWidth, vp.width - pad * 2)
  let left = rect.right - width
  left = Math.max(vp.left + pad, Math.min(left, vp.right - pad - width))
  const top = Math.min(rect.bottom + 6, Math.max(vp.top + pad, vp.bottom - 160))
  const maxHeight = Math.max(160, Math.round(vp.bottom - top - pad))
  return { left: Math.round(left), top: Math.round(top), maxHeight }
}

export function BoardToolbar({
  board,
  groups,
  state,
  onChange,
  pins,
  left,
  showControls = true,
  showExpand,
  onExpandAll,
  onCollapseAll,
}: {
  board: BoardView
  groups: ServiceGroup[]
  state: BoardFilterState
  onChange: (patch: Partial<BoardFilterState>) => void
  pins: Set<string>
  left?: ReactNode
  showControls?: boolean
  showExpand?: boolean
  onExpandAll?: () => void
  onCollapseAll?: () => void
}) {
  const { t, lang } = useI18n()
  const toast = useToast()
  const en = lang === 'en'
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<PanelPos | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  const counts = useMemo(() => {
    let up = 0,
      down = 0,
      unknown = 0,
      pinned = 0
    for (const g of groups) {
      const worst = groupWorstState(g)
      if (worst === 'down') down++
      else if (worst === 'unknown') unknown++
      else up++
      if (pins.has(g.item.id)) pinned++
    }
    return { all: groups.length, up, down, unknown, pinned }
  }, [groups, pins])

  const kinds = useMemo(() => {
    const set = new Set<string>()
    for (const g of groups) {
      set.add(g.item.kind)
      for (const c of g.below) set.add(c.kind)
    }
    return [...set]
  }, [groups])

  const activeChips = useMemo(() => {
    const chips: { key: string; label: string; clear: () => void }[] = []
    if (state.status !== 'all') {
      chips.push({
        key: 'status',
        label: (en ? 'State: ' : '状态：') + (en ? statusLabels[state.status].en : statusLabels[state.status].zh),
        clear: () => onChange({ status: 'all' }),
      })
    }
    if (state.onlyPinned) {
      chips.push({
        key: 'pinned',
        label: en ? 'Pinned only' : '仅看置顶',
        clear: () => onChange({ onlyPinned: false }),
      })
    }
    if (state.kind) {
      chips.push({
        key: 'kind',
        label: (en ? 'Kind: ' : '类型：') + (kindName[state.kind] || state.kind),
        clear: () => onChange({ kind: '' }),
      })
    }
    if (state.sort !== 'severity') {
      chips.push({
        key: 'sort',
        label: (en ? 'Sort: ' : '排序：') + (en ? sortLabels[state.sort].en : sortLabels[state.sort].zh),
        clear: () => onChange({ sort: 'severity' }),
      })
    }
    if (state.groupBy !== 'none') {
      chips.push({
        key: 'group',
        label: (en ? 'Group: ' : '分组：') + (en ? groupLabels[state.groupBy].en : groupLabels[state.groupBy].zh),
        clear: () => onChange({ groupBy: 'none' }),
      })
    }
    return chips
  }, [state.status, state.onlyPinned, state.kind, state.sort, state.groupBy, en, onChange])

  const activeCount = activeChips.length

  useEffect(() => {
    if (!showControls && open) setOpen(false)
  }, [showControls, open])

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    setPos(placePopover(triggerRef.current))
  }, [open])

  useEffect(() => {
    if (!open) return
    const onOutside = (event: Event) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return
      // Keep the Display popover open while interacting with a portaled SelectEnhancer menu.
      if (target.closest('.lm-select-pop')) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isIMEEvent(event)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
      }
    }
    let syncRaf = 0
    const sync = (event?: Event) => {
      if (event?.target instanceof Node && popRef.current?.contains(event.target)) return
      if (syncRaf) return
      if (typeof requestAnimationFrame === 'function') {
        syncRaf = requestAnimationFrame(() => {
          syncRaf = 0
          if (triggerRef.current) setPos(placePopover(triggerRef.current))
        })
      } else if (triggerRef.current) {
        setPos(placePopover(triggerRef.current))
      }
    }
    const dismiss = () => setOpen(false)
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('mousedown', onOutside)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('lgmon-vv', sync)
    window.addEventListener('scroll', sync, { passive: true, capture: true })
    window.addEventListener('hashchange', dismiss)
    return () => {
      if (syncRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncRaf)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', sync)
      window.removeEventListener('lgmon-vv', sync)
      window.removeEventListener('scroll', sync, true)
      window.removeEventListener('hashchange', dismiss)
    }
  }, [open])

  const exportCSV = () => {
    const csv = buildCSV(
      ['ID', '名称', '层级', '状态', '类型', '24h可用率(%)', '7d可用率(%)', '30d可用率(%)', '响应(ms)', '主机', '监控项'],
      board.items.map((item) => [
        item.id,
        item.name,
        item.depth || 0,
        item.state,
        item.kind,
        item.uptime ?? '',
        item.uptime7d ?? '',
        item.uptime30d ?? '',
        item.latencyMs ?? '',
        item.hosts[0]?.hostname || '',
        item.watching.join(' | '),
      ]),
    )
    downloadText(safeFilename(board.name, 'csv'), csv, 'text/csv;charset=utf-8')
    toast.success(en ? 'CSV exported' : '已导出 CSV')
    setOpen(false)
  }

  const exportJSON = () => {
    downloadText(
      safeFilename(board.name, 'json'),
      JSON.stringify(
        { id: board.id, name: board.name, exportedAt: new Date().toISOString(), summary: board.summary, items: board.items },
        null,
        2,
      ),
      'application/json;charset=utf-8',
    )
    toast.success(en ? 'JSON exported' : '已导出 JSON')
    setOpen(false)
  }

  const copyMarkdown = () => {
    void copyText(buildBoardMarkdown(board)).then((ok) => {
      if (ok) toast.success(en ? 'Markdown summary copied' : '已复制 Markdown 状态摘要')
      else toast.error(en ? 'Copy failed' : '复制失败')
    })
    setOpen(false)
  }

  const portalRoot =
    typeof document !== 'undefined'
      ? document.fullscreenElement instanceof HTMLElement
        ? document.fullscreenElement
        : document.body
      : null

  return (
    <div className="lm-btool-wrap">
      <div className="lm-btool" role="region" aria-label={en ? 'View, filter and sort services' : '视图、筛选与排序'}>
        {left && <div className="lm-btool-views">{left}</div>}

        {showControls && (
          <div className="lm-btool-right">
            <div className="lm-btool-search">
              <Glyph name="search" size={14} />
              <input
                className="lm-input"
                type="search"
                placeholder={t('boardFilterPlaceholder')}
                aria-label={t('boardFilterPlaceholder')}
                value={state.query}
                onChange={(e) => onChange({ query: e.target.value })}
              />
            </div>

            {counts.down > 0 && (
              <button
                type="button"
                className="lm-fchip"
                data-tone="down"
                aria-pressed={state.status === 'down'}
                onClick={() => onChange({ status: state.status === 'down' ? 'all' : 'down' })}
                title={en ? 'Toggle failing services only' : '一键只看异常服务'}
              >
                {en ? 'Down' : '异常'}
                <span>{counts.down}</span>
              </button>
            )}

            <button
              ref={triggerRef}
              type="button"
              className="lm-bdisp-btn"
              data-active={open || activeCount > 0 ? 'true' : undefined}
              aria-expanded={open}
              aria-haspopup="dialog"
              aria-label={en ? 'Display and filter options' : '筛选与显示选项'}
              onClick={() => setOpen((prev) => !prev)}
            >
              <Glyph name="settings" size={14} />
              <span>{en ? 'Display' : '筛选与显示'}</span>
              {activeCount > 0 && <b className="lm-bdisp-badge">{activeCount}</b>}
            </button>
          </div>
        )}
      </div>

      {showControls && activeChips.length > 0 && (
        <div className="lm-bactive" role="region" aria-label={en ? 'Active filters' : '当前已启用筛选'}>
          {activeChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              className="lm-bactive-chip"
              onClick={chip.clear}
              title={en ? 'Remove filter' : '取消此项'}
            >
              <span>{chip.label}</span>
              <Glyph name="close" size={11} />
            </button>
          ))}
          {(activeChips.length > 1 || !!state.query.trim()) && (
            <button
              type="button"
              className="lm-bactive-clear"
              onClick={() => onChange(defaultBoardFilter)}
            >
              {en ? 'Reset all' : '重置全部'}
            </button>
          )}
        </div>
      )}

      {open &&
        pos &&
        portalRoot &&
        createPortal(
          <div
            ref={popRef}
            className="lm-bdisp-pop"
            role="dialog"
            aria-label={en ? 'Display and filter options' : '筛选与显示选项'}
            style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
          >
            <div className="lm-bdisp-sec">
              <span className="lm-bdisp-label">{en ? 'Status' : '状态'}</span>
              <div className="lm-bdisp-chips" role="group" aria-label={en ? 'Status filter' : '按状态筛选'}>
                {(
                  [
                    ['all', counts.all],
                    ['down', counts.down],
                    ['unknown', counts.unknown],
                    ['up', counts.up],
                  ] as [StatusFilter, number][]
                ).map(([id, count]) => (
                  <button
                    key={id}
                    type="button"
                    className="lm-fchip"
                    data-tone={
                      id === 'down' && count > 0 ? 'down' : id === 'unknown' && count > 0 ? 'warn' : undefined
                    }
                    aria-pressed={state.status === id}
                    onClick={() => onChange({ status: id })}
                  >
                    {en ? statusLabels[id].en : statusLabels[id].zh}
                    <span>{count}</span>
                  </button>
                ))}
                {counts.pinned > 0 && (
                  <button
                    type="button"
                    className="lm-fchip"
                    aria-pressed={state.onlyPinned}
                    onClick={() => onChange({ onlyPinned: !state.onlyPinned })}
                  >
                    <Glyph name="pin" size={12} />
                    {en ? 'Pinned' : '置顶'}
                    <span>{counts.pinned}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="lm-bdisp-grid">
              {kinds.length > 1 && (
                <label className="lm-bdisp-row">
                  <span>{en ? 'Kind' : '类型'}</span>
                  <select
                    className="lm-input"
                    aria-label={en ? 'Kind filter' : '按类型筛选'}
                    value={state.kind}
                    onChange={(e) => onChange({ kind: e.target.value })}
                  >
                    <option value="">{en ? 'All kinds' : '全部类型'}</option>
                    {kinds.map((k) => (
                      <option key={k} value={k}>
                        {kindName[k] || k}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="lm-bdisp-row">
                <span>{en ? 'Sort' : '排序'}</span>
                <select
                  className="lm-input"
                  aria-label={en ? 'Sort services' : '排序方式'}
                  value={state.sort}
                  onChange={(e) => onChange({ sort: e.target.value as SortMode })}
                >
                  {(Object.keys(sortLabels) as SortMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {en ? sortLabels[mode].en : sortLabels[mode].zh}
                    </option>
                  ))}
                </select>
              </label>

              <label className="lm-bdisp-row">
                <span>{en ? 'Group' : '分组'}</span>
                <select
                  className="lm-input"
                  aria-label={en ? 'Group services' : '分组方式'}
                  value={state.groupBy}
                  onChange={(e) => onChange({ groupBy: e.target.value as GroupByMode })}
                >
                  {(Object.keys(groupLabels) as GroupByMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {en ? groupLabels[mode].en : groupLabels[mode].zh}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {showExpand && onExpandAll && onCollapseAll && (
              <div className="lm-bdisp-sec">
                <span className="lm-bdisp-label">{en ? 'Sub-services' : '子服务层级'}</span>
                <div className="lm-bdisp-btns">
                  <button
                    type="button"
                    onClick={() => {
                      onExpandAll()
                      setOpen(false)
                    }}
                  >
                    {en ? 'Expand all' : '全部展开'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCollapseAll()
                      setOpen(false)
                    }}
                  >
                    {en ? 'Collapse all' : '全部收起'}
                  </button>
                </div>
              </div>
            )}

            <div className="lm-bdisp-sec">
              <span className="lm-bdisp-label">{en ? 'Export snapshot' : '导出状态'}</span>
              <div className="lm-bdisp-btns">
                <button type="button" onClick={exportCSV}>
                  <Glyph name="download" size={13} />
                  CSV
                </button>
                <button type="button" onClick={exportJSON}>
                  <Glyph name="download" size={13} />
                  JSON
                </button>
                <button type="button" onClick={copyMarkdown}>
                  <Glyph name="copy" size={13} />
                  Markdown
                </button>
              </div>
            </div>

            {(activeCount > 0 || !!state.query.trim()) && (
              <div className="lm-bdisp-foot">
                <button
                  type="button"
                  onClick={() => {
                    onChange(defaultBoardFilter)
                    setOpen(false)
                  }}
                >
                  {en ? 'Reset to default' : '恢复默认显示'}
                </button>
              </div>
            )}
          </div>,
          portalRoot,
        )}
    </div>
  )
}
