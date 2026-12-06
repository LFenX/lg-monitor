/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useMemo } from 'react'
import { buildCSV, copyText, downloadText, safeFilename } from './export'
import { Glyph, kindName } from './glyphs'
import { useI18n } from './i18n'
import { Menu } from './parts'
import { roleOf, roles } from './roles'
import { healthText, latencyText, percentText, severity } from './status'
import { useToast } from './toast'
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
  return (
    !!state.query.trim() ||
    state.status !== 'all' ||
    !!state.kind ||
    state.onlyPinned
  )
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

export function BoardToolbar({
  board,
  groups,
  state,
  onChange,
  pins,
  showExpand,
  onExpandAll,
  onCollapseAll,
}: {
  board: BoardView
  groups: ServiceGroup[]
  state: BoardFilterState
  onChange: (patch: Partial<BoardFilterState>) => void
  pins: Set<string>
  showExpand?: boolean
  onExpandAll?: () => void
  onCollapseAll?: () => void
}) {
  const { t, lang } = useI18n()
  const toast = useToast()
  const en = lang === 'en'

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
  }

  const exportJSON = () => {
    downloadText(
      safeFilename(board.name, 'json'),
      JSON.stringify({ id: board.id, name: board.name, exportedAt: new Date().toISOString(), summary: board.summary, items: board.items }, null, 2),
      'application/json;charset=utf-8',
    )
    toast.success(en ? 'JSON exported' : '已导出 JSON')
  }

  const copyMarkdown = () => {
    void copyText(buildBoardMarkdown(board)).then((ok) => {
      if (ok) toast.success(en ? 'Markdown summary copied' : '已复制 Markdown 状态摘要')
      else toast.error(en ? 'Copy failed' : '复制失败')
    })
  }

  return (
    <div className="lm-btool" role="region" aria-label={en ? 'Filter and sort services' : '筛选与排序服务'}>
      <div className="lm-btool-left">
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
        <div className="lm-btool-chips" role="group" aria-label={en ? 'Status filter' : '按状态筛选'}>
          {(
            [
              ['all', en ? 'All' : '全部', counts.all],
              ['down', en ? 'Down' : '异常', counts.down],
              ['unknown', en ? 'Wait' : '等待', counts.unknown],
              ['up', en ? 'Up' : '正常', counts.up],
            ] as [StatusFilter, string, number][]
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              className="lm-fchip"
              data-tone={id === 'down' && count > 0 ? 'down' : id === 'unknown' && count > 0 ? 'warn' : undefined}
              aria-pressed={state.status === id}
              onClick={() => onChange({ status: id })}
            >
              {label}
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

      <div className="lm-btool-right">
        {kinds.length > 1 && (
          <select
            className="lm-input lm-btool-sel"
            data-filtered={state.kind ? 'true' : undefined}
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
        )}
        <select
          className="lm-input lm-btool-sel"
          data-filtered={state.sort !== 'severity' ? 'true' : undefined}
          aria-label={en ? 'Sort services' : '排序方式'}
          value={state.sort}
          onChange={(e) => onChange({ sort: e.target.value as SortMode })}
        >
          <option value="severity">{en ? 'Sort: Severity' : '排序：异常优先'}</option>
          <option value="name">{en ? 'Sort: Name' : '排序：名称 A→Z'}</option>
          <option value="uptimeAsc">{en ? 'Sort: Uptime ↑' : '排序：可用率低→高'}</option>
          <option value="uptimeDesc">{en ? 'Sort: Uptime ↓' : '排序：可用率高→低'}</option>
          <option value="latencyDesc">{en ? 'Sort: Slowest' : '排序：响应慢→快'}</option>
          <option value="checked">{en ? 'Sort: Last check' : '排序：最近检查'}</option>
        </select>
        <select
          className="lm-input lm-btool-sel"
          data-filtered={state.groupBy !== 'none' ? 'true' : undefined}
          aria-label={en ? 'Group services' : '分组方式'}
          value={state.groupBy}
          onChange={(e) => onChange({ groupBy: e.target.value as GroupByMode })}
        >
          <option value="none">{en ? 'Group: None' : '分组：无'}</option>
          <option value="role">{en ? 'Group: Role' : '分组：角色'}</option>
          <option value="kind">{en ? 'Group: Kind' : '分组：类型'}</option>
          <option value="status">{en ? 'Group: State' : '分组：状态'}</option>
          <option value="host">{en ? 'Group: Host' : '分组：主机'}</option>
        </select>
        {(hasActiveBoardFilter(state) || state.sort !== 'severity' || state.groupBy !== 'none') && (
          <button
            type="button"
            className="lm-btool-reset"
            onClick={() => onChange(defaultBoardFilter)}
            title={en ? 'Reset filters and sorting' : '重置全部筛选与排序'}
          >
            <Glyph name="close" size={12} />
            {en ? 'Reset' : '重置'}
          </button>
        )}
        {showExpand && onExpandAll && onCollapseAll && (
          <>
            <button type="button" className="lm-btn ghost small" onClick={onExpandAll}>
              {en ? 'Expand' : '全部展开'}
            </button>
            <button type="button" className="lm-btn ghost small" onClick={onCollapseAll}>
              {en ? 'Collapse' : '全部收起'}
            </button>
          </>
        )}
        <Menu label={en ? 'Export board' : '导出状态'}>
          <button type="button" onClick={exportCSV}>
            <Glyph name="download" size={15} />
            {en ? 'Export CSV' : '导出 CSV 表格'}
          </button>
          <button type="button" onClick={exportJSON}>
            <Glyph name="download" size={15} />
            {en ? 'Export JSON' : '导出 JSON 数据'}
          </button>
          <button type="button" onClick={copyMarkdown}>
            <Glyph name="copy" size={15} />
            {en ? 'Copy Markdown report' : '复制 Markdown 摘要'}
          </button>
        </Menu>
      </div>
    </div>
  )
}
