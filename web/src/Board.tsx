/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, memo, Suspense, useCallback, useDeferredValue, useMemo, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import {
  BoardToolbar,
  defaultBoardFilter,
  filterAndSortGroups,
  hasActiveBoardFilter,
  readPinnedMonitors,
  sectionizeGroups,
  writePinnedMonitors,
} from './BoardToolbar'
import type { BoardFilterState } from './BoardToolbar'
import type { BoardLayout } from './BoardViews'
import { ServiceCard, styleOf } from './cards'
import type { StyleChoice } from './cards'
import type { ParentOption } from './AddService'
import { Glyph, kindLabel } from './glyphs'
import type { GlyphName } from './glyphs'
import { Avatar } from './avatar'
import { OSBadge } from './os'
import { useI18n } from './i18n'
import type { Lang, Translate } from './i18n'
import { JobBriefText, JobStatusBadge } from './Job'
import { ago } from './kit'
import { localizeReason, localizeWatchingList } from './monitor-text'
import { useGate } from './access'
import { isMonitorPaused, useMonitorPause } from './MonitorPause'
import { Dialog, Menu } from './parts'
import { RoleIcon, roleLabel, roleOf } from './roles'
import {
  Beats,
  Dot,
  EntryLink,
  UptimePill,
  latencyText,
  ownIssue,
  percentText,
  rowSlots,
  severity,
} from './status'
import type { BeatSlot } from './status'
import { useMonitorHref } from './shared'
import { PageLoading } from './loading'
import { useApp, useResource } from './state'
import type { BoardView, CardStyle, Monitor } from './types'
import { ExternalNote, ExternalSection } from './External'

const AddService = lazy(() => import('./AddService').then((value) => ({ default: value.AddService })))
const AgentAdd = lazy(() => import('./AddService').then((value) => ({ default: value.AgentAdd })))
const CardGallery = lazy(() => import('./CardGallery').then((value) => ({ default: value.CardGallery })))
const BoardMapContent = lazy(() =>
  import('./BoardMap').then((value) => ({ default: value.BoardMapContent })),
)
const loadBoardViews = () => import('./BoardViews')
const ServiceTable = lazy(() => loadBoardViews().then((value) => ({ default: value.ServiceTable })))
const ServiceMatrix = lazy(() => loadBoardViews().then((value) => ({ default: value.ServiceMatrix })))
const ServiceMetricsWall = lazy(() => loadBoardViews().then((value) => ({ default: value.ServiceMetricsWall })))
const WallboardOverlay = lazy(() => loadBoardViews().then((value) => ({ default: value.WallboardOverlay })))

const WALLBOARD_ROTATE_KEY = 'lgmon-wallboard-rotate'

function readWallboardRotate(): number {
  try {
    const raw = sessionStorage.getItem(WALLBOARD_ROTATE_KEY)
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  } catch {
    return 0
  }
}

function clearWallboardRotate() {
  try {
    sessionStorage.removeItem(WALLBOARD_ROTATE_KEY)
  } catch {
    /* Ignore storage failures. */
  }
}

function parseBoardLayout(saved: string): BoardLayout {
  return saved === 'cards' ||
    saved === 'table' ||
    saved === 'matrix' ||
    saved === 'metrics' ||
    saved === 'map'
    ? saved
    : 'list'
}

function BoardViewSwitcher({
  layout,
  onChange,
  includeMap = true,
}: {
  layout: BoardLayout
  onChange: (next: BoardLayout) => void
  includeMap?: boolean
}) {
  const { t } = useI18n()
  const items: { id: BoardLayout; glyph: GlyphName; label: string }[] = [
    { id: 'list', glyph: 'list', label: t('viewList') },
    { id: 'cards', glyph: 'cards', label: t('viewCards') },
    { id: 'table', glyph: 'table', label: t('viewTable') },
    { id: 'matrix', glyph: 'grid', label: t('viewMatrix') },
    { id: 'metrics', glyph: 'activity', label: t('viewMetrics') },
    ...(includeMap ? [{ id: 'map' as const, glyph: 'graph' as const, label: t('viewMap') }] : []),
  ]
  return (
    <div className="lm-seg lm-view-seg" role="group" aria-label={t('boardDisplayMode')}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={layout === item.id}
          aria-label={item.label}
          title={item.label}
          onClick={() => onChange(item.id)}
        >
          <Glyph name={item.glyph} size={15} />
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  )
}

type Group = { item: Monitor; below: Monitor[] }
type Layout = BoardLayout

function remembered(key: string) {
  try {
    return localStorage.getItem(key) || ''
  } catch {
    return ''
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* A private window may refuse storage; the default layout still works. */
  }
}

export function monitorHref(id: string) {
  return '#/monitors/' + encodeURIComponent(id)
}

/* Items arrive in display order (each service followed by its subtree); this regroups them. */
export type { Group }

export function groupItems(items: Monitor[]): Group[] {
  const groups: Group[] = []
  for (const item of items) {
    if (!item.depth || !groups.length) groups.push({ item, below: [] })
    else groups[groups.length - 1].below.push(item)
  }
  return groups
    .map((group, index) => ({
      group,
      index,
      rank: group.below.reduce(
        (rank, child) => Math.min(rank, severity(child.state)),
        severity(group.item.state),
      ),
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ group }) => group)
}

export function parentOptions(items: Monitor[]): ParentOption[] {
  return items.map((item) => ({ id: item.id, name: item.name, depth: item.depth || 0 }))
}

/* What the row says under the name: the problem when there is one, otherwise what is watched. */
function subtitle(item: Monitor, childCount: number, lang: Lang, t: Translate) {
  const host = item.hosts[0]
  if (isMonitorPaused(item)) {
    return (
      <span className="paused">
        {t('reasonMonitorPaused')}
        {childCount > 0 ? ' · ' + t('boardSubServicesCount', { count: childCount }) : ''}
      </span>
    )
  }
  const issue = ownIssue(item)
  if (issue) return <span className="issue">{localizeReason(issue, lang, t)}</span>
  // A job has no host checks: its line is its latest day.
  if (item.kind === 'job') return <JobBriefText brief={item.job} />
  if (item.state === 'down')
    return <span className="issue">{localizeReason(host?.reason, lang, t) || t('boardCheckFailed')}</span>
  if (item.state === 'unknown')
    return <span className="wait">{localizeReason(host?.reason, lang, t) || t('boardWaitingFirstCheck')}</span>
  const parts = item.description ? [item.description] : [...localizeWatchingList(item.watching, lang, t)]
  if (childCount) parts.push(t('boardSubServicesCount', { count: childCount }))
  const links = (item.depends?.length || 0) + (item.external?.length || 0)
  if (links) parts.push(t('boardDependsCount', { count: links }))
  return parts.join(' · ')
}

const EMPTY_GUIDES: boolean[] = []
const EMPTY_BEAT_SLOTS: BeatSlot[] = []

function useSafeAppNow(): () => number {
  try {
    return useApp().now
  } catch {
    return Date.now
  }
}

type ServiceRowProps = {
  item: Monitor
  depth?: number
  childCount?: number
  expanded?: boolean
  toggle?: () => void
  onToggleExpand?: (id: string, currentExpanded: boolean) => void
  /* For each level above this row, whether that level's line still runs on below it. */
  guides?: boolean[]
  last?: boolean
  pinned?: boolean
  onTogglePin?: (id: string) => void
  onTogglePause?: (item: Monitor) => void
  pauseBusyId?: string
  now?: () => number
}

function ServiceRowWithAppNow(props: Omit<ServiceRowProps, 'now'>) {
  const now = useSafeAppNow()
  return <ServiceRowInner {...props} now={now} />
}

function ServiceRowInner({
  item,
  depth = 0,
  childCount = 0,
  expanded,
  toggle,
  onToggleExpand,
  guides = EMPTY_GUIDES,
  last = false,
  pinned = false,
  onTogglePin,
  onTogglePause,
  pauseBusyId,
  now,
}: Omit<ServiceRowProps, 'now'> & { now: () => number }) {
  const { lang, t } = useI18n()
  const href = useMonitorHref()
  const overall = item.state
  const { beats, uptime } = item
  const beatSlots = useMemo(
    () => (item.kind === 'job' ? EMPTY_BEAT_SLOTS : rowSlots(beats, now(), item.beatSlots)),
    [item.kind, beats, item.beatSlots, now],
  )
  const canToggle = !!(toggle || (childCount > 0 && onToggleExpand))
  const doToggle = () => {
    if (toggle) toggle()
    else if (onToggleExpand) onToggleExpand(item.id, !!expanded)
  }
  const open = () => {
    if (canToggle) doToggle()
    else window.location.hash = href(item.id)
  }
  const role = roleOf(item)
  const label = (
    <>
      <RoleIcon role={role} size={depth ? 22 : 28} title={roleLabel(role, t) + ' · ' + kindLabel(item.kind, t)} />
      <strong>{item.name}</strong>
    </>
  )
  return (
    <div
      className={'lm-row' + (depth ? ' child' : '') + (childCount ? ' parent' : '')}
      data-overall={overall}
      data-open={childCount && expanded ? '' : undefined}
      data-last={last || undefined}
      role="listitem"
      tabIndex={0}
      onClick={open}
      onKeyDown={(event: KeyboardEvent) => {
        if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
          event.preventDefault()
          open()
        }
      }}
    >
      {canToggle ? (
        <button
          className="lm-chev"
          aria-expanded={!!expanded}
          aria-label={t(expanded ? 'boardCollapseChildren' : 'boardExpandChildren', { name: item.name })}
          onClick={(event: MouseEvent) => {
            event.stopPropagation()
            doToggle()
          }}
        >
          <Glyph name="chevron" size={14} />
        </button>
      ) : (
        <span />
      )}
      <UptimePill value={uptime} state={overall} />
      <div className="lm-row-name" style={{ ['--depth' as string]: depth }}>
        {depth > 0 && (
          <span className="lm-tree" aria-hidden="true">
            {guides.map((on, index) => (
              <i key={index} data-on={on || undefined} />
            ))}
            <i data-elbow="" data-last={last || undefined} />
          </span>
        )}
        <span className="lm-row-head">
          <a
            href={href(item.id)}
            onClick={(event) => event.stopPropagation()}
            title={kindLabel(item.kind, t) + ' · ' + localizeWatchingList(item.watching, lang, t).join(' · ')}
          >
            {label}
          </a>
          <EntryLink href={item.entry} name={item.name} />
          {onTogglePause && (
            <button
              type="button"
              className="lm-pause-btn"
              data-paused={isMonitorPaused(item) || undefined}
              disabled={pauseBusyId === item.id}
              aria-pressed={isMonitorPaused(item)}
              aria-label={t(isMonitorPaused(item) ? 'monitorResumeAria' : 'monitorPauseAria', { name: item.name })}
              title={t(isMonitorPaused(item) ? 'monitorResumeBtn' : 'monitorPauseBtn')}
              onClick={(event) => {
                event.stopPropagation()
                onTogglePause(item)
              }}
            >
              <Glyph name={isMonitorPaused(item) ? 'play' : 'pause'} size={12} />
            </button>
          )}
          {onTogglePin && (
            <button
              type="button"
              className="lm-pin-btn"
              data-pinned={pinned || undefined}
              aria-pressed={pinned}
              aria-label={t(pinned ? 'boardUnpinItem' : 'boardPinItem', { name: item.name })}
              title={t(pinned ? 'boardUnpinTitle' : 'boardPinTitle')}
              onClick={(event) => {
                event.stopPropagation()
                onTogglePin(item.id)
              }}
            >
              <Glyph name="pin" size={12} />
            </button>
          )}
        </span>
        <span className="lm-row-sub">{subtitle(item, childCount, lang, t)}</span>
      </div>
      {item.kind === 'job' ? (
        <span className="lm-job-row">{item.job && <JobStatusBadge status={item.job.status} />}</span>
      ) : (
        <Beats
          slots={beatSlots}
          liveState={overall}
          label={t('serviceLast24hLabel', { name: item.name })}
        />
      )}
      <span className="lm-latency" title={t('boardLatency5mTitle')}>
        {item.latencyMs != null
          ? latencyText(item.latencyMs)
          : item.hosts[0]?.ts
            ? ago(item.hosts[0].ts, now(), lang, t)
            : ''}
      </span>
    </div>
  )
}

export const ServiceRow = memo(function ServiceRow(props: ServiceRowProps) {
  return props.now ? <ServiceRowInner {...props} now={props.now} /> : <ServiceRowWithAppNow {...props} />
})

type ServiceListProps = {
  groups: Group[]
  forceOpen: boolean
  expandOverride?: { mode: 'all' | 'none'; seq: number }
  pins?: Set<string>
  onTogglePin?: (id: string) => void
  onTogglePause?: (item: Monitor) => void
  pauseBusyId?: string
  now?: () => number
}

function ServiceListWithAppNow(props: Omit<ServiceListProps, 'now'>) {
  const now = useSafeAppNow()
  return <ServiceListInner {...props} now={now} />
}

export function ServiceList(props: ServiceListProps) {
  return props.now ? <ServiceListInner {...props} now={props.now} /> : <ServiceListWithAppNow {...props} />
}

function ServiceListInner({
  groups,
  forceOpen,
  expandOverride,
  pins,
  onTogglePin,
  onTogglePause,
  pauseBusyId,
  now,
}: Omit<ServiceListProps, 'now'> & { now: () => number }) {
  const { t } = useI18n()
  const [toggled, setToggled] = useState<Record<string, boolean>>({})
  const [lastSeq, setLastSeq] = useState(0)
  if (expandOverride && expandOverride.seq !== lastSeq) {
    setLastSeq(expandOverride.seq)
    const next: Record<string, boolean> = {}
    for (const g of groups) {
      if (g.below.length) next[g.item.id] = expandOverride.mode === 'all'
    }
    setToggled(next)
  }
  const handleToggleExpand = useCallback((id: string, currentExpanded: boolean) => {
    setToggled((value) => ({ ...value, [id]: !currentExpanded }))
  }, [])
  // Precompute stable tree-guide arrays per child row so memo(ServiceRow) skips re-renders on sibling toggles.
  const childTreeMeta = useMemo(() => {
    const meta = new Map<string, { depth: number; guides: boolean[]; last: boolean }>()
    for (const { below } of groups) {
      for (let index = 0; index < below.length; index++) {
        const child = below[index]
        const depth = child.depth || 1
        const runs = (level: number) => {
          for (let i = index + 1; i < below.length; i++) {
            const at = below[i].depth || 1
            if (at < level) return false
            if (at === level) return true
          }
          return false
        }
        const guides = depth > 1 ? Array.from({ length: depth - 1 }, (_, level) => runs(level + 1)) : EMPTY_GUIDES
        meta.set(child.id, { depth, guides, last: !runs(depth) })
      }
    }
    return meta
  }, [groups])
  return (
    <div className="lm-list" role="list" aria-label={t('boardServiceListAria')}>
      {groups.map(({ item, below }) => {
        const expanded =
          forceOpen ||
          (toggled[item.id] ?? (item.state === 'down' || below.some((child) => child.state === 'down')))
        return [
          <ServiceRow
            key={item.id}
            item={item}
            childCount={below.length}
            expanded={expanded}
            pinned={!!pins?.has(item.id)}
            onTogglePin={onTogglePin}
            onTogglePause={onTogglePause}
            pauseBusyId={pauseBusyId}
            onToggleExpand={below.length ? handleToggleExpand : undefined}
            now={now}
          />,
          ...(expanded
            ? below.map((child) => {
                const tree = childTreeMeta.get(child.id)
                return (
                  <ServiceRow
                    key={child.id}
                    item={child}
                    depth={tree?.depth ?? (child.depth || 1)}
                    guides={tree?.guides ?? EMPTY_GUIDES}
                    last={tree?.last ?? false}
                    onTogglePause={onTogglePause}
                    pauseBusyId={pauseBusyId}
                    now={now}
                  />
                )
              })
            : []),
        ]
      })}
    </div>
  )
}

type ServiceCardsProps = {
  groups: Group[]
  board?: Pick<BoardView, 'cardStyle' | 'cards'>
  pick?: (id: string, style: CardStyle) => void
  more?: () => void
  onTogglePause?: (item: Monitor) => void
  pauseBusyId?: string
  now?: () => number
}

function ServiceCardsWithAppNow(props: Omit<ServiceCardsProps, 'now'>) {
  const now = useSafeAppNow()
  return <ServiceCardsInner {...props} now={now} />
}

export function ServiceCards(props: ServiceCardsProps) {
  return props.now ? <ServiceCardsInner {...props} now={props.now} /> : <ServiceCardsWithAppNow {...props} />
}

function ServiceCardsInner({
  groups,
  board,
  pick,
  more,
  onTogglePause,
  pauseBusyId,
  now,
}: Omit<ServiceCardsProps, 'now'> & { now: () => number }) {
  const { t } = useI18n()
  return (
    <div className="lm-cards" role="list" aria-label={t('boardServiceCardsAria')}>
      {groups.map(({ item, below }) => (
        <ServiceCard
          key={item.id}
          item={item}
          below={below}
          style={styleOf(board, item.id)}
          pick={pick}
          more={more}
          onTogglePause={onTogglePause}
          pauseBusyId={pauseBusyId}
          now={now}
        />
      ))}
    </div>
  )
}

export function Stats({ board }: { board: BoardView }) {
  const { t } = useI18n()
  const stats = board.summary
  return (
    <dl className="lm-stats" aria-label={t('boardOverviewAria')}>
      <div className="lm-stat">
        <dt>{t('statServices')}</dt>
        <dd>{stats.services}</dd>
      </div>
      <div className="lm-stat">
        <dt>{t('statChildren')}</dt>
        <dd>{stats.children}</dd>
      </div>
      <div className="lm-stat">
        <dt>
          <Dot state="up" />
          {t('statUp')}
        </dt>
        <dd>
          {stats.up}
          {stats.unknown > 0 && <small>{t('statWaiting', { count: stats.unknown })}</small>}
          {(stats.paused ?? 0) > 0 && <small>{t('statPaused', { count: stats.paused! })}</small>}
        </dd>
      </div>
      <div className="lm-stat" data-tone={stats.down ? 'down' : undefined}>
        <dt>
          <Dot state={stats.down ? 'down' : 'empty'} />
          {t('statDown')}
        </dt>
        <dd>{stats.down}</dd>
      </div>
      <div className="lm-stat">
        <dt>{t('statUptime24h')}</dt>
        <dd>{percentText(stats.uptime)}</dd>
      </div>
    </dl>
  )
}

function EmptyBoard({ board, manual }: { board: BoardView; manual: () => void }) {
  const gate = useGate()
  const { t } = useI18n()
  return (
    <section className="lm-empty" aria-label={t('boardEmptyAria')}>
      <header className="lm-empty-head">
        <div>
          <h2>{t('boardEmptyTitle')}</h2>
          <p>{t('boardEmptyLead')}</p>
        </div>
        <button className="lm-btn" onClick={() => gate('config', t('boardManualAddAction'), manual)}>
          <Glyph name="edit" size={15} />
          {t('boardManualCreate')}
        </button>
      </header>
      <Suspense fallback={null}>
        <AgentAdd board={board} />
      </Suspense>
    </section>
  )
}

function EditBoard({ board, close }: { board: BoardView; close: () => void }) {
  const { api, refresh } = useApp()
  const { t } = useI18n()
  const [name, setName] = useState(board.name),
    [description, setDescription] = useState(board.description || '')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  return (
    <Dialog
      title={t('boardEditTitle')}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            {t('cancel')}
          </button>
          <button className="lm-btn primary" form="lm-edit-board" disabled={busy}>
            {t('save')}
          </button>
        </>
      }
    >
      <form
        id="lm-edit-board"
        style={{ display: 'grid', gap: 14 }}
        onSubmit={(event) => {
          event.preventDefault()
          const trimmed = name.trim()
          if (!trimmed) {
            setError(t('boardNameRequired'))
            return
          }
          setError('')
          setBusy(true)
          api
            .request('/boards/' + encodeURIComponent(board.id), {
              method: 'PUT',
              body: JSON.stringify({ name: trimmed, description: description.trim() }),
            })
            .then(() => {
              refresh()
              close()
            })
            .catch((err: unknown) => setError(err instanceof Error ? err.message : t('saveFailed')))
            .finally(() => setBusy(false))
        }}
      >
        <label className="lm-field">
          {t('boardNameLabel')}
          <input
            className="lm-input"
            required
            maxLength={40}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="lm-field">
          {t('boardDescLabel')}
          <textarea
            className="lm-input"
            maxLength={200}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <small>{t('boardDescHint')}</small>
        </label>
      </form>
    </Dialog>
  )
}

function RemoveBoard({ board, close }: { board: BoardView; close: () => void }) {
  const { api, refresh } = useApp()
  const { t } = useI18n()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  return (
    <Dialog
      title={t('boardDeleteTitle', { name: board.name })}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            {t('cancel')}
          </button>
          <button
            className="lm-btn danger solid"
            disabled={busy}
            onClick={() => {
              setError('')
              setBusy(true)
              api
                .request('/boards/' + encodeURIComponent(board.id), { method: 'DELETE' })
                .then(() => {
                  refresh()
                  window.location.hash = '#/'
                })
                .catch((err: unknown) => setError(err instanceof Error ? err.message : t('deleteFailed')))
                .finally(() => setBusy(false))
            }}
          >
            {t('boardDelete')}
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>{t('boardDeleteNote', { count: board.summary.services })}</p>
    </Dialog>
  )
}

export function BoardPage({ id }: { id: string }) {
  const { api, pulse, refresh, guest, lan, now } = useApp()
  const { lang, t } = useI18n()
  const resource = useResource(
    (signal) => api.request<BoardView>('/boards/' + encodeURIComponent(id), { signal }),
    [pulse],
    id,
  )
  const loaded = resource.value
  // A chosen card style shows at once; the saved board catches up in the background.
  const [styles, setStyles] = useState<StyleChoice>({})
  const board = useMemo(() => {
    if (!loaded) return loaded
    const cards: Record<string, CardStyle> = { ...loaded.cards }
    for (const [id, style] of Object.entries(styles.cards || {})) {
      if (style) cards[id] = style
      else delete cards[id]
    }
    return { ...loaded, cardStyle: styles.cardStyle || loaded.cardStyle, cards }
  }, [loaded, styles])
  const [actionError, setActionError] = useState('')
  const applyStyle = (choice: StyleChoice) => {
    let previousCardStyle: CardStyle | undefined
    const previousCards: Record<string, CardStyle | '' | undefined> = {}
    setStyles((value) => {
      previousCardStyle = value.cardStyle
      const nextCards = { ...value.cards }
      for (const [key, style] of Object.entries(choice.cards || {})) {
        previousCards[key] = value.cards?.[key]
        nextCards[key] = style
      }
      return {
        cardStyle: choice.cardStyle ?? value.cardStyle,
        cards: nextCards,
      }
    })
    return () => {
      setStyles((value) => {
        const nextCards = { ...value.cards }
        for (const [key, prev] of Object.entries(previousCards)) {
          if (prev === undefined) delete nextCards[key]
          else nextCards[key] = prev
        }
        return {
          cardStyle: choice.cardStyle !== undefined ? previousCardStyle : value.cardStyle,
          cards: nextCards,
        }
      })
    }
  }
  const gate = useGate()
  const pause = useMonitorPause(board?.items, resource.reload)
  const [layout, setLayout] = useState<Layout>(() => parseBoardLayout(remembered('lgmon-layout-' + id)))
  const [wallboard, setWallboard] = useState(() => readWallboardRotate() > 0)
  const [dialog, setDialog] = useState<'' | 'add' | 'manual' | 'edit' | 'remove' | 'cards'>('')
  const [filterState, setFilterState] = useState<BoardFilterState>(defaultBoardFilter)
  const [pinList, setPinList] = useState<string[]>(readPinnedMonitors)
  const [expandOverride, setExpandOverride] = useState<{ mode: 'all' | 'none'; seq: number }>()
  const [adopting, setAdopting] = useState(false)
  const pins = useMemo(() => new Set(pinList), [pinList])
  const togglePin = useCallback((serviceId: string) => {
    setPinList((prev) => {
      const next = prev.includes(serviceId) ? prev.filter((x) => x !== serviceId) : [serviceId, ...prev]
      writePinnedMonitors(next)
      return next
    })
  }, [])
  const updateFilter = useCallback(
    (patch: Partial<BoardFilterState>) => setFilterState((prev) => ({ ...prev, ...patch })),
    [],
  )
  const deferredQuery = useDeferredValue(filterState.query)
  const deferredFilter = useMemo(
    () => (deferredQuery === filterState.query ? filterState : { ...filterState, query: deferredQuery }),
    [filterState, deferredQuery],
  )
  const groups = useMemo(() => groupItems(board?.items || []), [board])
  const hasChildren = useMemo(() => groups.some((g) => g.below.length > 0), [groups])
  const shown = useMemo(
    () => filterAndSortGroups(groups, deferredFilter, pins, lang, t),
    [groups, deferredFilter, pins, lang, t],
  )
  const sections = useMemo(
    () => sectionizeGroups(shown, deferredFilter.groupBy, lang, t),
    [shown, deferredFilter.groupBy, lang, t],
  )
  const filteredActive = hasActiveBoardFilter(filterState)
  const pickCardStyle = useCallback(
    (service: string, style: CardStyle) => {
      if (!board) return
      gate('config', t('boardChangeCardStyle'), () => {
        setActionError('')
        const undo = applyStyle({ cards: { [service]: style } })
        api
          .request('/boards/' + encodeURIComponent(board.id), {
            method: 'PUT',
            body: JSON.stringify({ cards: { [service]: style } }),
          })
          .then(refresh)
          .catch((err: unknown) => {
            undo()
            setActionError(err instanceof Error ? err.message : t('boardCardStyleSaveFailed'))
          })
      })
    },
    [api, board, gate, refresh, t],
  )
  const openCardsDialog = useCallback(() => setDialog('cards'), [])
  if (!board)
    return (
      <div className="lm-page">
        {resource.error ? (
          <div className="lm-note" data-tone="down">
            <span>{resource.error}</span>
            <button type="button" className="lm-btn small" onClick={resource.reload}>
              {t('retry')}
            </button>
          </div>
        ) : (
          <PageLoading label={t('boardLoading')} />
        )}
      </div>
    )
  const choose = (next: Layout) => {
    setLayout(next)
    remember('lgmon-layout-' + id, next)
  }
  const empty = board.items.length === 0
  return (
    <div className="lm-page">
      <header className="lm-head">
        <div>
          <h1 className="lm-title">{board.name}</h1>
          {guest && lan && (
            <div className="lm-remote-meta">
              <span className="lm-remote-source">
                <Avatar value={lan.avatar} seed={lan.fingerprint || lan.name} size={20} />
                <span>{t('guestFromAccount', { name: lan.name || lan.hostname })}</span>
              </span>
              {(lan.deviceName || lan.hostname) && (
                <span className="lm-remote-device">
                  <Glyph name="computer" size={14} />
                  <span>{lan.deviceName || lan.hostname}</span>
                </span>
              )}
              <OSBadge os={lan.os} compact />
            </div>
          )}
          {board.description && <p className="lm-lead">{board.description}</p>}
        </div>
        <div className="lm-actions">
          {(!empty || !!board.graph?.length) && (
            <button
              type="button"
              className="lm-btn ghost icon"
              title={t('boardWallboardTitle')}
              aria-label={t('boardWallboardAria')}
              onClick={() => setWallboard(true)}
            >
              <Glyph name="expand" size={16} />
            </button>
          )}
          {!guest && (
            <button className="lm-btn primary" onClick={() => setDialog('add')}>
              <Glyph name="plus" size={16} />
              {t('addService')}
            </button>
          )}
          {!guest && (
            <Menu>
              <button onClick={() => setDialog('cards')}>
                <Glyph name="cards" size={16} />
                {t('boardCardStyle')}
              </button>
              <button onClick={() => gate('config', t('boardRenameDesc'), () => setDialog('edit'))}>
                <Glyph name="edit" size={16} />
                {t('boardRenameDesc')}
              </button>
              <button
                className="danger"
                onClick={() => gate('config', t('boardDelete'), () => setDialog('remove'))}
              >
                <Glyph name="trash" size={16} />
                {t('boardDelete')}
              </button>
            </Menu>
          )}
        </div>
      </header>
      {actionError && (
        <div className="lm-note" data-tone="down" role="alert">
          {actionError}
          <button className="lm-btn small ghost" onClick={() => setActionError('')}>
            {t('close')}
          </button>
        </div>
      )}
      {!guest && (board.unassigned?.length ?? 0) > 0 && (
        <div className="lm-note" data-tone="accent">
          {t('boardUnassigned', { count: board.unassigned.length })}
          <button
            className="lm-btn small"
            disabled={adopting}
            onClick={() =>
              gate('config', t('boardAdopt'), () => {
                setActionError('')
                setAdopting(true)
                api
                  .request('/boards/' + encodeURIComponent(board.id), {
                    method: 'PUT',
                    body: JSON.stringify({ add: board.unassigned }),
                  })
                  .then(refresh)
                  .catch((err: unknown) =>
                    setActionError(err instanceof Error ? err.message : t('boardAdoptFailed')),
                  )
                  .finally(() => setAdopting(false))
              })
            }
          >
            {t('boardAdopt')}
          </button>
        </div>
      )}
      {empty && guest ? (
        <>
          {!!board.graph?.length && (
            <div className="lm-btool-wrap">
              <div className="lm-btool">
                <div className="lm-btool-views">
                  <BoardViewSwitcher layout={layout} onChange={choose} />
                </div>
              </div>
            </div>
          )}
          {layout === 'map' && board.graph?.length ? (
            <BoardMap board={board} />
          ) : (
            <p className="lm-muted">{t('lanNoSharedServices')}</p>
          )}
        </>
      ) : empty ? (
        <>
          {!!board.graph?.length && (
            <div className="lm-btool-wrap">
              <div className="lm-btool">
                <div className="lm-btool-views">
                  <BoardViewSwitcher layout={layout} onChange={choose} />
                </div>
              </div>
            </div>
          )}
          <EmptyBoard board={board} manual={() => setDialog('manual')} />
        </>
      ) : (
        <>
          <ExternalNote board={board} />
          <Stats board={board} />
          <BoardToolbar
            board={board}
            groups={groups}
            state={filterState}
            onChange={updateFilter}
            pins={pins}
            left={<BoardViewSwitcher layout={layout} onChange={choose} />}
            showControls={layout !== 'map'}
            showExpand={layout === 'list' && hasChildren}
            onExpandAll={() => setExpandOverride((prev) => ({ mode: 'all', seq: (prev?.seq || 0) + 1 }))}
            onCollapseAll={() => setExpandOverride((prev) => ({ mode: 'none', seq: (prev?.seq || 0) + 1 }))}
          />
          {wallboard ? (
            <Suspense fallback={<PageLoading label={t('boardLoading')} />}>
              <WallboardOverlay
                board={board}
                layout={layout}
                onLayout={choose}
                onExit={() => {
                  clearWallboardRotate()
                  setWallboard(false)
                }}
              >
                {layout === 'map' ? (
                  <BoardMap board={board} />
                ) : layout === 'cards' ? (
                  <ServiceCards groups={shown} board={board} now={now} />
                ) : layout === 'table' ? (
                  <ServiceTable groups={shown} />
                ) : layout === 'matrix' ? (
                  <ServiceMatrix groups={shown} />
                ) : layout === 'metrics' ? (
                  <ServiceMetricsWall groups={shown} />
                ) : (
                  <ServiceList groups={shown} forceOpen={!!deferredQuery.trim()} now={now} />
                )}
              </WallboardOverlay>
            </Suspense>
          ) : layout === 'map' ? (
            <BoardMap board={board} />
          ) : shown.length === 0 ? (
            <div className="lm-filter-empty">
              <p>{t('boardFilterEmpty')}</p>
              {filteredActive && (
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
                    <ServiceCards
                      groups={section.groups}
                      board={board}
                      pick={pickCardStyle}
                      more={openCardsDialog}
                      onTogglePause={guest ? undefined : pause.toggle}
                      pauseBusyId={pause.busyId}
                      now={now}
                    />
                  ) : layout === 'table' ? (
                    <Suspense fallback={<PageLoading label={t('boardLoading')} />}>
                      <ServiceTable
                        groups={section.groups}
                        onTogglePause={guest ? undefined : pause.toggle}
                        pauseBusyId={pause.busyId}
                      />
                    </Suspense>
                  ) : layout === 'matrix' ? (
                    <Suspense fallback={<PageLoading label={t('boardLoading')} />}>
                      <ServiceMatrix groups={section.groups} />
                    </Suspense>
                  ) : layout === 'metrics' ? (
                    <Suspense fallback={<PageLoading label={t('boardLoading')} />}>
                      <ServiceMetricsWall groups={section.groups} />
                    </Suspense>
                  ) : (
                    <ServiceList
                      groups={section.groups}
                      forceOpen={
                        !!deferredQuery.trim() ||
                        filterState.status === 'down' ||
                        filterState.status === 'paused'
                      }
                      expandOverride={expandOverride}
                      pins={pins}
                      onTogglePin={guest ? undefined : togglePin}
                      onTogglePause={guest ? undefined : pause.toggle}
                      pauseBusyId={pause.busyId}
                      now={now}
                    />
                  )}
                </section>
              ))}
            </div>
          )}
          {layout !== 'map' && <ExternalSection board={board} />}
        </>
      )}
      {(dialog === 'add' || dialog === 'manual') && (
        <Suspense fallback={null}>
          <AddService
            board={board}
            parents={parentOptions(board.items)}
            manual={dialog === 'manual'}
            close={() => setDialog('')}
          />
        </Suspense>
      )}
      {dialog === 'edit' && <EditBoard board={board} close={() => setDialog('')} />}
      {dialog === 'cards' && (
        <Suspense fallback={null}>
          <CardGallery
            board={board}
            close={() => setDialog('')}
            saved={() => choose('cards')}
            apply={applyStyle}
          />
        </Suspense>
      )}
      {dialog === 'remove' && <RemoveBoard board={board} close={() => setDialog('')} />}
      {pause.dialog}
    </div>
  )
}

/* The board as a dependency map; lazily loads prompts and AgentCard only when Map view is opened. */
export function BoardMap({ board, remote = false }: { board: BoardView; remote?: boolean }) {
  const { t } = useI18n()
  return (
    <Suspense fallback={<PageLoading label={t('boardMapDrawing')} />}>
      <BoardMapContent board={board} remote={remote} />
    </Suspense>
  )
}
