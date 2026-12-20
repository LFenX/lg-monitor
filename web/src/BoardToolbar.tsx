/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { buildCSV, copyText, downloadText, safeFilename } from './export'
import { Glyph, kindLabel } from './glyphs'
import { getLocaleOption, translate, useI18n } from './i18n'
import type { Lang, MessageKey, Translate } from './i18n'
import { localizeWatchingList } from './monitor-text'
import { roleLabel, roleOf } from './roles'
import { healthLabel, latencyText, percentText, severity } from './status'
import { useToast } from './toast'
import { getVisualViewportRect, isIMEEvent } from './viewport'
import type { BoardView, Health, Monitor } from './types'

export type StatusFilter = 'all' | 'down' | 'unknown' | 'up' | 'paused'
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
  lang: Lang = 'zh',
  t?: Translate,
): ServiceGroup[] {
  const words = state.query.trim().toLowerCase()
  const tr: Translate = t ?? ((key, params) => translate(lang, key, params))
  const hitText = (item: Monitor) =>
    [
      item.name,
      item.id,
      item.description || '',
      ...item.watching,
      ...localizeWatchingList(item.watching, lang, tr),
      ...(item.hosts || []).map((h) => h.hostname),
    ]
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

export function sectionizeGroups(
  groups: ServiceGroup[],
  groupBy: GroupByMode,
  lang: Lang = 'zh',
  t?: Translate,
): GroupSection[] {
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
      add(r, roleLabel(r, t), group)
    } else if (groupBy === 'kind') {
      add(item.kind, kindLabel(item.kind, t), group)
    } else if (groupBy === 'status') {
      const worst = groupWorstState(group)
      add(worst, healthLabel(worst, t), group)
    } else if (groupBy === 'host') {
      const host =
        item.hosts[0]?.hostname ||
        item.collector ||
        (t ? t('boardGroupUnassignedHost') : translate(lang, 'boardGroupUnassignedHost'))
      add(host, host, group)
    }
  }
  return [...buckets.values()]
}

export function buildBoardMarkdown(board: BoardView, lang: Lang = 'zh', t?: Translate): string {
  const s = board.summary
  const tr: Translate = t ?? ((key, params) => translate(lang, key, params))
  const pausedText = (s.paused ?? 0) > 0 ? tr('vw_boardMdPaused', { count: s.paused ?? 0 }) : ''
  const lines = [
    tr('vw_boardMdHeading', { name: board.name }),
    '',
    tr('vw_boardMdGenerated', { time: new Date().toLocaleString(getLocaleOption(lang).intlLocale) }),
    tr('vw_boardMdSummary', {
      up: s.up,
      down: s.down,
      unknown: s.unknown,
      paused: pausedText,
      services: s.services,
      children: s.children,
    }),
    '',
    tr('vw_boardMdTableHeader'),
    '| --- | --- | ---: | ---: | ---: | --- | --- |',
  ]
  for (const item of board.items) {
    const prefix = item.depth ? '↳ '.repeat(Math.min(item.depth, 3)) : ''
    const watching = localizeWatchingList(item.watching, lang, tr)
    lines.push(
      `| ${prefix}${item.name.replace(/\|/g, '\\|')} | ${healthLabel(item.state, tr)} | ${percentText(item.uptime)} | ${percentText(item.uptime7d)} | ${item.latencyMs != null ? latencyText(item.latencyMs) : '—'} | ${item.hosts[0]?.hostname || '—'} | ${watching.join(' · ').replace(/\|/g, '\\|')} |`,
    )
  }
  return lines.join('\n') + '\n'
}

const sortKeys: Record<SortMode, MessageKey> = {
  severity: 'boardSortSeverity',
  name: 'boardSortName',
  uptimeAsc: 'boardSortUptimeAsc',
  uptimeDesc: 'boardSortUptimeDesc',
  latencyDesc: 'boardSortLatencyDesc',
  checked: 'boardSortChecked',
}

const groupKeys: Record<GroupByMode, MessageKey> = {
  none: 'boardGroupNone',
  role: 'boardGroupRole',
  kind: 'boardGroupKind',
  status: 'boardGroupStatus',
  host: 'boardGroupHost',
}

const statusKeys: Record<StatusFilter, MessageKey> = {
  all: 'all',
  down: 'statDown',
  unknown: 'waiting',
  up: 'statUp',
  paused: 'boardToolbarPaused',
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
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<PanelPos | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)

  const counts = useMemo(() => {
    let up = 0,
      down = 0,
      unknown = 0,
      paused = 0,
      pinned = 0
    for (const g of groups) {
      const worst = groupWorstState(g)
      if (worst === 'down') down++
      else if (worst === 'unknown') unknown++
      else if (worst === 'up') up++
      if (g.item.state === 'paused' || g.below.some((c) => c.state === 'paused')) paused++
      if (pins.has(g.item.id)) pinned++
    }
    return { all: groups.length, up, down, unknown, paused, pinned }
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
        label: t('boardToolbarChipState', { value: t(statusKeys[state.status]) }),
        clear: () => onChange({ status: 'all' }),
      })
    }
    if (state.onlyPinned) {
      chips.push({
        key: 'pinned',
        label: t('boardToolbarPinnedOnly'),
        clear: () => onChange({ onlyPinned: false }),
      })
    }
    if (state.kind) {
      chips.push({
        key: 'kind',
        label: t('boardToolbarChipKind', { value: kindLabel(state.kind, t) }),
        clear: () => onChange({ kind: '' }),
      })
    }
    if (state.sort !== 'severity') {
      chips.push({
        key: 'sort',
        label: t('boardToolbarChipSort', { value: t(sortKeys[state.sort]) }),
        clear: () => onChange({ sort: 'severity' }),
      })
    }
    if (state.groupBy !== 'none') {
      chips.push({
        key: 'group',
        label: t('boardToolbarChipGroup', { value: t(groupKeys[state.groupBy]) }),
        clear: () => onChange({ groupBy: 'none' }),
      })
    }
    return chips
  }, [state.status, state.onlyPinned, state.kind, state.sort, state.groupBy, t, onChange])

  const activeCount = activeChips.length

  useEffect(() => {
    if (!showControls && open) setOpen(false)
  }, [showControls, open])

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    setPos(placePopover(triggerRef.current))
  }, [open])

  const hasPos = pos !== null
  useEffect(() => {
    if (!open || !hasPos) return
    const first = popRef.current?.querySelector<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    ;(first || popRef.current)?.focus({ preventScroll: true })
  }, [open, hasPos])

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
      if (isIMEEvent(event) || event.defaultPrevented) return
      const mobileBohemia =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 820px)').matches &&
        !!document.querySelector('.ai-dock, .ai-panel')
      if (
        mobileBohemia ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-select-pop, .lm-menu-list, .lm-lang-popover, .lm-me-menu, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim',
        )
      ) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
        return
      }
      if (event.key === 'Tab' && popRef.current) {
        const nodes = [
          ...popRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ].filter((el) => el.offsetParent !== null || el === document.activeElement)
        const active = document.activeElement as HTMLElement | null
        const atStart = !nodes.length || active === nodes[0] || active === popRef.current
        const atEnd = !nodes.length || active === nodes[nodes.length - 1]
        if ((event.shiftKey && atStart) || (!event.shiftKey && atEnd)) {
          event.preventDefault()
          setOpen(false)
          triggerRef.current?.focus({ preventScroll: true })
        }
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
    document.addEventListener('focusin', onOutside)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('lgmon-vv', sync)
    window.addEventListener('scroll', sync, { passive: true, capture: true })
    window.addEventListener('hashchange', dismiss)
    return () => {
      if (syncRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncRaf)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('focusin', onOutside)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', sync)
      window.removeEventListener('lgmon-vv', sync)
      window.removeEventListener('scroll', sync, true)
      window.removeEventListener('hashchange', dismiss)
    }
  }, [open])

  const exportCSV = () => {
    const headers = [
      t('vw_csvId'),
      t('vw_csvName'),
      t('vw_csvDepth'),
      t('vw_csvState'),
      t('vw_csvKind'),
      t('vw_csvUptime24h'),
      t('vw_csvUptime7d'),
      t('vw_csvUptime30d'),
      t('vw_csvLatency'),
      t('vw_csvHost'),
      t('vw_csvWatching'),
    ]
    const csv = buildCSV(
      headers,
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
        localizeWatchingList(item.watching, lang, t).join(' | '),
      ]),
    )
    downloadText(safeFilename(board.name, 'csv'), csv, 'text/csv;charset=utf-8')
    toast.success(t('boardToolbarCsvDone'))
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
    toast.success(t('boardToolbarJsonDone'))
    setOpen(false)
  }

  const copyMarkdown = () => {
    void copyText(buildBoardMarkdown(board, lang, t)).then((ok) => {
      if (ok) toast.success(t('boardToolbarMdDone'))
      else toast.error(t('copyFailed'))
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
      <div className="lm-btool" role="region" aria-label={t('boardToolbarAria')}>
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
                title={t('boardToolbarOnlyDownTitle')}
              >
                {t('statDown')}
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
              aria-label={t('boardToolbarDisplayAria')}
              onClick={() => setOpen((prev) => !prev)}
            >
              <Glyph name="settings" size={14} />
              <span>{t('boardToolbarDisplay')}</span>
              {activeCount > 0 && <b className="lm-bdisp-badge">{activeCount}</b>}
            </button>
          </div>
        )}
      </div>

      {showControls && activeChips.length > 0 && (
        <div className="lm-bactive" role="region" aria-label={t('boardToolbarActiveAria')}>
          {activeChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              className="lm-bactive-chip"
              onClick={chip.clear}
              title={t('boardToolbarRemoveFilter')}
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
              {t('boardToolbarResetAll')}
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
            tabIndex={-1}
            className="lm-bdisp-pop"
            role="dialog"
            aria-label={t('boardToolbarDisplayAria')}
            style={{ left: pos.left, top: pos.top, maxHeight: pos.maxHeight }}
          >
            <div className="lm-bdisp-sec">
              <span className="lm-bdisp-label">{t('boardToolbarStatus')}</span>
              <div className="lm-bdisp-chips" role="group" aria-label={t('boardToolbarStatusAria')}>
                {(
                  [
                    ['all', counts.all],
                    ['down', counts.down],
                    ['unknown', counts.unknown],
                    ['up', counts.up],
                    ...(counts.paused > 0 || state.status === 'paused'
                      ? ([['paused', counts.paused]] as [StatusFilter, number][])
                      : []),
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
                    {t(statusKeys[id])}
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
                    {t('boardToolbarPinned')}
                    <span>{counts.pinned}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="lm-bdisp-grid">
              {kinds.length > 1 && (
                <label className="lm-bdisp-row">
                  <span>{t('boardToolbarKind')}</span>
                  <select
                    className="lm-input"
                    aria-label={t('boardToolbarKindAria')}
                    value={state.kind}
                    onChange={(e) => onChange({ kind: e.target.value })}
                  >
                    <option value="">{t('boardToolbarAllKinds')}</option>
                    {kinds.map((k) => (
                      <option key={k} value={k}>
                        {kindLabel(k, t)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="lm-bdisp-row">
                <span>{t('boardToolbarSort')}</span>
                <select
                  className="lm-input"
                  aria-label={t('boardToolbarSortAria')}
                  value={state.sort}
                  onChange={(e) => onChange({ sort: e.target.value as SortMode })}
                >
                  {(Object.keys(sortKeys) as SortMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {t(sortKeys[mode])}
                    </option>
                  ))}
                </select>
              </label>

              <label className="lm-bdisp-row">
                <span>{t('boardToolbarGroup')}</span>
                <select
                  className="lm-input"
                  aria-label={t('boardToolbarGroupAria')}
                  value={state.groupBy}
                  onChange={(e) => onChange({ groupBy: e.target.value as GroupByMode })}
                >
                  {(Object.keys(groupKeys) as GroupByMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {t(groupKeys[mode])}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {showExpand && onExpandAll && onCollapseAll && (
              <div className="lm-bdisp-sec">
                <span className="lm-bdisp-label">{t('boardToolbarChildrenLevel')}</span>
                <div className="lm-bdisp-btns">
                  <button
                    type="button"
                    onClick={() => {
                      onExpandAll()
                      setOpen(false)
                    }}
                  >
                    {t('boardToolbarExpandAll')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCollapseAll()
                      setOpen(false)
                    }}
                  >
                    {t('boardToolbarCollapseAll')}
                  </button>
                </div>
              </div>
            )}

            <div className="lm-bdisp-sec">
              <span className="lm-bdisp-label">{t('boardToolbarExport')}</span>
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
                  {t('boardToolbarResetDefault')}
                </button>
              </div>
            )}
          </div>,
          portalRoot,
        )}
    </div>
  )
}
