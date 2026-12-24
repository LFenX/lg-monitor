/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useMonitorHref } from './shared'
import { Fragment, memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { downloadText, safeFilename } from './export'
import { RelationLine, RoleIcon, headPath, relationLabel, relations, roleLabel, roleOf, roles } from './roles'
import { healthLabel, latencyText, percentText } from './status'
import { Glyph } from './glyphs'
import { useCopy } from './kit'
import { type Lang, readActiveClientLocale, type Translate, translate, useI18n } from './i18n'
import { localizeReason } from './monitor-text'
import type { BoardGraphNode, Monitor, Relation } from './types'
import { cloudMonitorHref } from './External'
import { isIMEEvent, lockBodyScroll, useModalFocusTrap } from './viewport'
import './dependency-map.css'

/*
 * Who uses whom, drawn top-down: the services people reach first at the top, what they rest on (tunnels,
 * gateways, databases) below. Sub-services hang from their service on a thin grey line; dependencies are
 * coloured arrows with one line and arrowhead per relation. Hovering a service or a line lights up what it touches.
 */

export type MapEdge = {
  from: string
  to: string
  relation: Relation | 'part'
  note?: string
  optional?: boolean
}
export type MapNode = { id: string; x: number; y: number; layer: number }
/* One cubic piece of an edge: start, two controls, end. A straight piece has its controls on its ends. */
export type Piece = [number, number, number, number, number, number, number, number]
export type MapLayout = {
  nodes: MapNode[]
  edges: (MapEdge & { path: string; pieces: Piece[]; mid: [number, number] })[]
  width: number
  height: number
}

export const nodeWidth = 214
export const nodeHeight = 56
const gapX = 18
// Room between layers for the labels that sit on the lines there.
const gapY = 132
const pad = 24
const columnsFor = (room: number) => Math.max(1, Math.min(5, Math.floor(room / (nodeWidth + gapX))))
// Lines leaving or entering one side of a service spread out, so they and their labels do not start in one point.
const portStep = 26
const portMargin = 26

/* Where the line of the i-th of n edges on one side of a service meets it, relative to the side's centre. */
function spread(count: number, index: number) {
  if (count < 2) return 0
  const room = Math.min(nodeWidth - portMargin * 2, (count - 1) * portStep)
  return -room / 2 + (room * index) / (count - 1)
}

function pathOf(pieces: Piece[]) {
  let path = `M${pieces[0][0]} ${pieces[0][1]}`
  for (const [x0, y0, a, b, c, d, x1, y1] of pieces) {
    path +=
      a === x0 && b === y0 && c === x1 && d === y1 ? ` L${x1} ${y1}` : ` C${a} ${b} ${c} ${d} ${x1} ${y1}`
  }
  return path
}

function cubic(piece: Piece, t: number): [number, number] {
  const [x0, y0, a, b, c, d, x1, y1] = piece
  const s = 1 - t
  return [
    s * s * s * x0 + 3 * s * s * t * a + 3 * s * t * t * c + t * t * t * x1,
    s * s * s * y0 + 3 * s * s * t * b + 3 * s * t * t * d + t * t * t * y1,
  ]
}

/* The point a fraction t of the way along an edge, measured by an approximate length of each piece. */
export function pointAt(pieces: Piece[], t: number): [number, number] {
  const lengths = pieces.map(([x0, y0, a, b, c, d, x1, y1]) => {
    const chord = Math.hypot(x1 - x0, y1 - y0)
    const polygon = Math.hypot(a - x0, b - y0) + Math.hypot(c - a, d - b) + Math.hypot(x1 - c, y1 - d)
    return (chord + polygon) / 2
  })
  const total = lengths.reduce((sum, value) => sum + value, 0) || 1
  let left = Math.max(0, Math.min(1, t)) * total
  for (let index = 0; index < pieces.length; index++) {
    if (left <= lengths[index] || index === pieces.length - 1) {
      return cubic(pieces[index], lengths[index] ? Math.min(1, left / lengths[index]) : 0)
    }
    left -= lengths[index]
  }
  return [pieces[0][0], pieces[0][1]]
}

/*
 * The usual layered drawing: longest-path layers, a waypoint in every layer a long edge crosses (so it bends
 * around the services in between instead of running behind them), then a few barycenter sweeps to cut crossings.
 */
export function layoutMap(ids: string[], edges: MapEdge[], columns = 4): MapLayout {
  const known = new Set(ids)
  const usable = edges.filter((edge) => known.has(edge.from) && known.has(edge.to) && edge.from !== edge.to)
  const out = new Map<string, string[]>(ids.map((id) => [id, []]))
  for (const edge of usable) out.get(edge.from)!.push(edge.to)
  // A cycle (A uses B, B uses A) is drawn, but one of its edges does not push layers down.
  const visited = new Set<string>()
  const order: string[] = []
  const visit = (id: string) => {
    if (visited.has(id)) return
    visited.add(id)
    out.get(id)!.forEach(visit)
    order.push(id)
  }
  ids.forEach(visit)
  const layer = new Map<string, number>(ids.map((id) => [id, 0]))
  const done = new Set<string>()
  for (const id of order.reverse()) {
    done.add(id)
    for (const next of out.get(id)!)
      if (!done.has(next)) layer.set(next, Math.max(layer.get(next)!, layer.get(id)! + 1))
  }
  // Wrap before routing so every extra row is an obstacle, including for edges pointing back up.
  const levels: string[][] = Array.from({ length: Math.max(0, ...layer.values()) + 1 }, () => [])
  ids.forEach((id) => levels[layer.get(id)!].push(id))
  const rows: string[][] = []
  for (const level of levels) {
    // Put busy sources nearest the next level to shorten their bundles of outgoing lines.
    if (level.length > columns) level.sort((a, b) => out.get(a)!.length - out.get(b)!.length)
    const count = Math.max(1, Math.ceil(level.length / Math.max(1, columns)))
    const split = (i: number) => Math.floor((i * level.length) / count)
    for (let i = 0; i < count; i++) {
      const row = level.slice(split(i), split(i + 1))
      row.forEach((id) => layer.set(id, rows.length))
      rows.push(row)
    }
  }
  const links: [string, string][] = []
  const routes = usable.map((edge, index) => {
    const reverse = layer.get(edge.to)! < layer.get(edge.from)!
    const from = reverse ? edge.to : edge.from
    const to = reverse ? edge.from : edge.to
    let previous = from
    const chain: string[] = []
    for (let at = layer.get(from)! + 1; at < layer.get(to)!; at++) {
      const id = '#' + index + ':' + at
      rows[at].push(id)
      chain.push(id)
      links.push([previous, id])
      previous = id
    }
    links.push([previous, to])
    return { from, to, chain, reverse }
  })
  const isWaypoint = (id: string) => !known.has(id)
  const above = new Map<string, string[]>()
  const below = new Map<string, string[]>()
  for (const [a, b] of links) {
    let bList = below.get(a)
    if (!bList) {
      bList = []
      below.set(a, bList)
    }
    bList.push(b)
    let aList = above.get(b)
    if (!aList) {
      aList = []
      above.set(b, aList)
    }
    aList.push(a)
  }
  const position = new Map<string, number>()
  rows.forEach((row) => row.forEach((id, index) => position.set(id, index)))
  for (let sweep = 0; sweep < 8; sweep++) {
    const down = sweep % 2 === 0
    const order = down ? rows.slice(1) : rows.slice(0, -1).reverse()
    for (const row of order) {
      const weight = (id: string) => {
        const linked = (down ? above : below).get(id) || []
        return linked.length
          ? linked.reduce((sum, other) => sum + position.get(other)!, 0) / linked.length
          : position.get(id)!
      }
      const weights = new Map(row.map((id) => [id, weight(id)]))
      row.sort((a, b) => weights.get(a)! - weights.get(b)! || position.get(a)! - position.get(b)!)
      row.forEach((id, index) => position.set(id, index))
    }
  }
  // Cap the space reserved for through-lines, otherwise a large fan-out undoes the wrapping.
  const sizes = rows.map((row) => {
    const lanes = row.filter(isWaypoint).length
    const pitch = Math.min(16, 132 / Math.max(1, lanes))
    return { pitch, span: (row.length - lanes) * (nodeWidth + gapX) + lanes * pitch }
  })
  const width = pad * 2 + Math.max(nodeWidth, ...sizes.map(({ span }) => span - gapX))
  // Rows of unrelated services don't need a label gutter.
  const tops: number[] = [pad]
  for (const row of rows) {
    const gap = row.some((id) => below.has(id)) ? gapY : 32
    tops.push(tops[tops.length - 1] + nodeHeight + gap)
  }
  const height = tops[rows.length - 1] + nodeHeight + pad
  const nodes: MapNode[] = []
  const centers = new Map<string, number>()
  rows.forEach((row, index) => {
    const { pitch, span } = sizes[index]
    let x = (width - span) / 2
    for (const id of row) {
      const size = isWaypoint(id) ? pitch : nodeWidth + gapX
      centers.set(id, x + size / 2)
      if (!isWaypoint(id)) nodes.push({ id, layer: index, x: x + gapX / 2, y: tops[index] })
      x += size
    }
  })
  const at = new Map(nodes.map((node) => [node.id, node]))
  // Ports: the edges leaving a service's bottom are ordered by where they head, those entering its top by where
  // they come from, and each gets its own point along that side.
  const leaving = new Map<string, { index: number; toward: number }[]>()
  const entering = new Map<string, { index: number; from: number }[]>()
  routes.forEach((edge, index) => {
    const { chain } = edge
    const toward = centers.get(chain[0] ?? edge.to)!
    const from = centers.get(chain[chain.length - 1] ?? edge.from)!
    let outList = leaving.get(edge.from)
    if (!outList) {
      outList = []
      leaving.set(edge.from, outList)
    }
    outList.push({ index, toward })
    let inList = entering.get(edge.to)
    if (!inList) {
      inList = []
      entering.set(edge.to, inList)
    }
    inList.push({ index, from })
  })
  const startX = new Map<number, number>()
  const endX = new Map<number, number>()
  for (const [id, list] of leaving) {
    list.sort((a, b) => a.toward - b.toward || a.index - b.index)
    list.forEach((item, order) => startX.set(item.index, centers.get(id)! + spread(list.length, order)))
  }
  for (const [id, list] of entering) {
    list.sort((a, b) => a.from - b.from || a.index - b.index)
    list.forEach((item, order) => endX.set(item.index, centers.get(id)! + spread(list.length, order)))
  }
  const drawn = usable.map((edge, index) => {
    const { from, to, chain, reverse } = routes[index]
    const a = at.get(from)!
    const b = at.get(to)!
    // Down through each waypoint: enter it at the top of its layer, leave at the bottom.
    const points: [number, number][] = [[startX.get(index)!, a.y + nodeHeight]]
    chain.forEach((id, step) => {
      const x = centers.get(id)!
      const y = tops[a.layer + 1 + step]
      points.push([x, y], [x, y + nodeHeight])
    })
    points.push([endX.get(index)!, b.y])
    const pieces: Piece[] = []
    for (let step = 1; step < points.length; step++) {
      const [x0, y0] = points[step - 1]
      const [x1, y1] = points[step]
      if (x0 === x1 && step % 2 === 0) {
        pieces.push([x0, y0, x0, y0, x1, y1, x1, y1])
        continue
      }
      const bend = Math.max(20, (y1 - y0) / 2)
      pieces.push([x0, y0, x0, y0 + bend, x1, y1 - bend, x1, y1])
    }
    if (reverse) {
      pieces.reverse()
      pieces.forEach(([x, y, a, b, c, d, u, v], i) => {
        pieces[i] = [u, v, c, d, a, b, x, y]
      })
    }
    // The default label spot is on the first bend, between the source and the next layer.
    return { ...edge, path: pathOf(pieces), pieces, mid: pointAt([pieces[0]], 0.5) }
  })
  return { nodes, edges: drawn, width, height }
}

/* About how wide a label pill is: CJK characters are about twice as wide as Latin ones at 11px. */
export function labelWidth(text: string) {
  let width = 18
  for (const char of text) width += char.charCodeAt(0) >= 0x2e80 ? 11 : 6.4
  return Math.min(labelMax, Math.ceil(width))
}
const labelMax = 168
const labelHeight = 20

type Box = { left: number; top: number; right: number; bottom: number }
const overlap = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/*
 * Prefer the less crowded end of a line. The middle of a long line often shares a narrow
 * passage with dozens of other lines, far from the service the label belongs to.
 */
export function placeLabels(
  map: MapLayout,
  labels: { edge: number; width: number }[],
): ([number, number] | null)[] {
  const nodes: Box[] = map.nodes.map((node) => ({
    left: node.x - 4,
    top: node.y - 4,
    right: node.x + nodeWidth + 4,
    bottom: node.y + nodeHeight + 14,
  }))
  const placed: Box[] = []
  const incoming = new Map<string, number>()
  const outgoing = new Map<string, number>()
  for (const { from, to } of map.edges) {
    incoming.set(to, (incoming.get(to) || 0) + 1)
    outgoing.set(from, (outgoing.get(from) || 0) + 1)
  }
  const spots = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, 0.14, 0.86]
  return labels.map(({ edge, width }) => {
    const { pieces, from, to } = map.edges[edge]
    const ends = [cubic(pieces[pieces.length - 1], 0.8), cubic(pieces[0], 0.2)]
    if (incoming.get(to)! > outgoing.get(from)!) ends.reverse()
    for (let i = 0; i < ends.length + spots.length; i++) {
      const [px, py] = ends[i] ?? pointAt(pieces, spots[i - ends.length])
      for (const nudge of [0, -labelHeight * 0.75, labelHeight * 0.75]) {
        const x = Math.max(width / 2 + 2, Math.min(map.width - width / 2 - 2, px))
        const y = py + nudge
        const box = {
          left: x - width / 2 - 3,
          top: y - labelHeight / 2 - 2,
          right: x + width / 2 + 3,
          bottom: y + labelHeight / 2 + 2,
        }
        if (nodes.some((node) => overlap(box, node)) || placed.some((other) => overlap(box, other))) continue
        placed.push(box)
        return [x, y]
      }
    }
    // An occupied spot would obscure another link. Reveal this label on hover or keyboard focus.
    return null
  })
}

/* The edges among a set of services: sub-service lines and dependencies. */
export function mapEdges(monitors: Monitor[], ids: Set<string>): MapEdge[] {
  const edges: MapEdge[] = []
  for (const monitor of monitors) {
    if (!ids.has(monitor.id)) continue
    if (monitor.parent && ids.has(monitor.parent))
      edges.push({ from: monitor.parent, to: monitor.id, relation: 'part' })
    for (const item of monitor.depends || []) {
      if (ids.has(item.id))
        edges.push({
          from: monitor.id,
          to: item.id,
          relation: item.relation in relations ? item.relation : 'uses',
          note: item.note,
          optional: item.optional,
        })
    }
  }
  return edges
}

/*
 * The map as words, for pasting into an agent's context or a document: every service with its role, every link
 * "A → B：关系（说明）", the sub-services, and in Markdown a mermaid graph of the same.
 */
export function relationsText(
  monitors: Monitor[],
  ids: Set<string>,
  title: string,
  format: 'markdown' | 'text',
  lang: Lang = 'zh',
  t?: Translate,
) {
  const tr: Translate = t ?? ((key, params) => translate(lang, key, params))
  const byID = new Map(monitors.map((monitor) => [monitor.id, monitor]))
  const shown = monitors.filter((monitor) => ids.has(monitor.id))
  const edges = mapEdges(monitors, ids)
  const name = (id: string) => byID.get(id)?.name || id
  const role = (monitor: Monitor) => roleLabel(roleOf(monitor), tr)
  const desc = (monitor: Monitor) =>
    monitor.externalOf && monitor.description ? localizeReason(monitor.description, lang, tr) : monitor.description || ''
  const links = edges.filter((edge) => edge.relation !== 'part')
  const parts = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.relation === 'part') {
      let kids = parts.get(edge.from)
      if (!kids) {
        kids = []
        parts.set(edge.from, kids)
      }
      kids.push(name(edge.to))
    }
  }
  const relationName = (edge: MapEdge) =>
    edge.relation in relations ? relationLabel(edge.relation as Relation, tr) : tr('vw_depDefaultRelation')
  const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ')
  if (format === 'text') {
    const lines = [title, '', tr('vw_depTextServices')]
    for (const monitor of shown) {
      const text = desc(monitor)
      lines.push(
        text
          ? tr('vw_depTextServiceWithDesc', {
              name: monitor.name,
              role: role(monitor),
              desc: text,
            })
          : tr('vw_depTextService', { name: monitor.name, role: role(monitor) }),
      )
    }
    lines.push('', tr('vw_depTextDepsHeader'))
    if (!links.length) lines.push(tr('vw_depTextNoLinks'))
    for (const edge of links)
      lines.push(
        tr('vw_depTextLink', {
          from: name(edge.from),
          to: name(edge.to),
          relation: relationName(edge),
          optional: edge.optional ? tr('vw_depTextOptional') : '',
          note: edge.note ? tr('vw_depTextNote', { note: edge.note }) : '',
        }),
      )
    if (parts.size) {
      lines.push('', tr('vw_depTextPartsHeader'))
      for (const [parent, kids] of parts)
        lines.push(
          tr('vw_depTextPartLine', { parent: name(parent), kids: kids.join(tr('vw_listSep')) }),
        )
    }
    return lines.join('\n') + '\n'
  }
  const lines = [
    '# ' + title,
    '',
    tr('vw_depMdServicesHeading'),
    '',
    tr('vw_depMdServicesTableHeader'),
    '|---|---|---|---|---|',
  ]
  const stateText: Record<string, string> = {
    up: tr('up'),
    down: tr('down'),
    unknown: tr('unknown'),
    pending: tr('vw_depStatePending'),
  }
  for (const monitor of shown)
    lines.push(
      '| ' +
        [
          cell(monitor.name),
          '`' + monitor.id + '`',
          role(monitor),
          stateText[monitor.state] || tr('unknown'),
          cell(desc(monitor)),
        ].join(' | ') +
        ' |',
    )
  lines.push('', tr('vw_depMdDepsHeading'), '')
  if (links.length) {
    lines.push(tr('vw_depMdDepsTableHeader'), '|---|---|---|---|---|')
    for (const edge of links)
      lines.push(
        '| ' +
          [
            cell(name(edge.from)),
            relationName(edge),
            cell(name(edge.to)),
            edge.optional ? tr('vw_yes') : '',
            cell(edge.note || ''),
          ].join(' | ') +
          ' |',
      )
  } else lines.push(tr('vw_depMdNoLinks'))
  if (parts.size) {
    lines.push('', tr('vw_depMdPartsHeading'), '')
    for (const [parent, kids] of parts)
      lines.push(tr('vw_depMdPartLine', { parent: name(parent), kids: kids.join(tr('vw_listSep')) }))
  }
  const node = (id: string) => id.replace(/[^a-zA-Z0-9_]/g, '_') + '["' + name(id).replace(/"/g, "'") + '"]'
  lines.push('', '```mermaid', 'graph LR')
  for (const edge of edges)
    lines.push(
      '  ' +
        node(edge.from) +
        (edge.relation === 'part'
          ? tr('vw_depMermaidPartEdge')
          : edge.optional
            ? ' -.->|' + relationName(edge) + '| '
            : ' -->|' + relationName(edge) + '| ') +
        node(edge.to),
    )
  for (const monitor of shown)
    if (!edges.some((edge) => edge.from === monitor.id || edge.to === monitor.id))
      lines.push('  ' + node(monitor.id))
  lines.push('```', '')
  return lines.join('\n')
}

// Restricted neighbours exist only in the diagram. They never enter the service list or search.
function diagramPlaceholder(id: string, name: string): Monitor {
  return {
    id,
    name,
    kind: 'other',
    state: 'unknown',
    watching: [],
    hosts: [],
    rules: [],
    firing: 0,
    beats: [],
    uptime: null,
    latencyMs: null,
    depends: [],
  }
}

function diagramMonitors(monitors: Monitor[]) {
  const hidden = new Map<string, Monitor>()
  for (const monitor of monitors) {
    for (const [incoming, links] of [
      [false, monitor.depends],
      [true, monitor.dependents],
    ] as const) {
      for (const link of links || []) {
        if (!link.restrictedName) continue
        let node = hidden.get(link.id)
        if (!node) {
          node = diagramPlaceholder(link.id, link.restrictedName)
          hidden.set(link.id, node)
        }
        if (incoming) node.depends!.push({ id: monitor.id, relation: link.relation, optional: link.optional })
      }
    }
  }
  return { nodes: [...monitors.filter((m) => !hidden.has(m.id)), ...hidden.values()], hidden }
}

/* The services worth drawing around one service: its parent and children, what it uses and who uses it. */
export function neighbourhood(monitors: Monitor[], focus: string) {
  const byID = new Map(monitors.map((monitor) => [monitor.id, monitor]))
  const center = byID.get(focus)
  const ids = new Set<string>()
  if (!center) return ids
  ids.add(focus)
  if (center.parent) ids.add(center.parent)
  monitors.filter((monitor) => monitor.parent === focus).forEach((child) => ids.add(child.id))
  for (const item of [...(center.depends || []), ...(center.dependents || [])]) ids.add(item.id)
  return new Set(
    [...ids].filter(
      (id) =>
        byID.has(id) ||
        [...(center.depends || []), ...(center.dependents || [])].some(
          (link) => link.id === id && link.restrictedName,
        ),
    ),
  )
}

/* A board's services plus whatever they use or are used by elsewhere, marked as outside. */
export function boardScope(monitors: Monitor[], ids: string[]) {
  const inside = new Set(ids)
  const all = new Set(ids)
  for (const monitor of monitors) {
    if (!inside.has(monitor.id)) continue
    for (const item of [...(monitor.depends || []), ...(monitor.dependents || [])]) all.add(item.id)
  }
  const known = new Set(diagramMonitors(monitors).nodes.map((monitor) => monitor.id))
  return { all: new Set([...all].filter((id) => known.has(id))), inside }
}

/* What a line says in words: its relation, whether the service can live without the other, and the note. */
export function edgeText(edge: MapEdge, t?: Translate) {
  const tr: Translate = t ?? ((key, params) => translate(readActiveClientLocale(), key, params))
  if (edge.relation === 'part') return tr('depPart')
  return (
    relationLabel(edge.relation, tr) +
    (edge.optional ? tr('depOptionalSuffix') : '') +
    (edge.note ? ' · ' + edge.note : '')
  )
}

const labelled = (edge: MapEdge) =>
  edge.relation !== 'part' && (edge.relation !== 'uses' || !!edge.note || !!edge.optional)

const RELATION_KEYS = Object.keys(relations) as Relation[]

const MarkerDefs = memo(function MarkerDefs({ markerPrefix }: { markerPrefix: string }) {
  return (
    <defs>
      {RELATION_KEYS.map((relation) => (
        <marker
          key={relation}
          id={markerPrefix + relation}
          className="dm-head"
          data-relation={relation}
          data-head={relations[relation].head}
          viewBox="-1 -1 12 12"
          refX="9"
          refY="5"
          markerWidth="7.5"
          markerHeight="7.5"
          orient="auto-start-reverse"
        >
          <path d={headPath(relations[relation].head)} />
        </marker>
      ))}
    </defs>
  )
})

const EdgeItem = memo(function EdgeItem({
  edge,
  index,
  markerPrefix,
  failing,
  dim,
  isCrowded,
  fromName,
  toName,
  colonSep,
  edgeLabel,
  onHoverLine,
}: {
  edge: MapLayout['edges'][number]
  index: number
  markerPrefix: string
  failing: boolean
  dim: boolean
  isCrowded: boolean
  fromName: string
  toName: string
  colonSep: string
  edgeLabel: string
  onHoverLine: (idx: number | undefined) => void
}) {
  const meta = edge.relation === 'part' ? undefined : relations[edge.relation]
  const head = meta ? `url(#${markerPrefix}${edge.relation})` : undefined
  return (
    <g
      className="dm-link"
      data-relation={edge.relation}
      data-failing={failing || undefined}
      data-dim={dim ? '' : undefined}
      tabIndex={isCrowded ? 0 : undefined}
      onFocus={() => onHoverLine(index)}
      onBlur={() => onHoverLine(undefined)}
      onMouseEnter={() => onHoverLine(index)}
      onMouseLeave={() => onHoverLine(undefined)}
    >
      <title>{fromName + ' → ' + toName + colonSep + edgeLabel}</title>
      <path className="dm-hit" d={edge.path} />
      <path
        className="dm-edge"
        data-relation={edge.relation}
        data-dash={meta?.dash}
        data-optional={edge.optional || undefined}
        data-failing={failing || undefined}
        d={edge.path}
        markerEnd={head}
        markerStart={meta?.both ? head : undefined}
      />
    </g>
  )
})

const NodeItem = memo(function NodeItem({
  node,
  monitor,
  locked,
  outside,
  focused,
  alone,
  dim,
  kidsDim,
  hit,
  kids,
  opened,
  href,
  lang,
  t,
  onHoverNode,
  onToggleKids,
}: {
  node: MapNode
  monitor: Monitor
  locked: boolean
  outside: boolean
  focused: boolean
  alone: boolean
  dim: boolean
  kidsDim: boolean
  hit: boolean
  kids?: Monitor[]
  opened: boolean
  href: (id: string) => string
  lang: Lang
  t: Translate
  onHoverNode: (id: string | undefined) => void
  onToggleKids: (id: string) => void
}) {
  const Node = locked ? 'span' : 'a'
  const role = roleOf(monitor)
  const state = monitor.state
  const remote = monitor.externalOf
  const failing = kids?.filter((kid) => kid.state === 'down').length || 0
  return (
    <Fragment>
      <Node
        className="dm-node"
        aria-disabled={locked || undefined}
        data-restricted={locked || undefined}
        data-external={remote ? '' : undefined}
        href={locked ? undefined : remote ? cloudMonitorHref(remote.device, remote.id) : href(node.id)}
        style={{ left: node.x, top: node.y, width: nodeWidth, height: nodeHeight }}
        data-state={state}
        data-focus={focused || undefined}
        data-outside={outside || undefined}
        data-dim={dim ? '' : undefined}
        data-hit={hit ? '' : undefined}
        data-alone={alone ? '' : undefined}
        onMouseEnter={() => onHoverNode(node.id)}
        onMouseLeave={() => onHoverNode(undefined)}
        onFocus={() => onHoverNode(node.id)}
        onBlur={() => onHoverNode(undefined)}
        title={
          (remote && monitor.description ? localizeReason(monitor.description, lang, t) : monitor.description) ||
          monitor.name
        }
      >
        <RoleIcon role={role} size={30} title="" />
        <span className="dm-text">
          <b>{monitor.name}</b>
          <small>
            {remote
              ? t('externalNodeLabel', { device: remote.deviceName })
              : locked
                ? t('lanRestrictedService')
                : roleLabel(role, t)}
            {locked || remote
              ? ''
              : outside
                ? t('depOutsideBoard')
                : monitor.latencyMs != null
                  ? ' · ' + latencyText(monitor.latencyMs)
                  : monitor.uptime != null
                    ? ' · ' + percentText(monitor.uptime)
                    : monitor.parent
                      ? t('depChildSuffix')
                      : ''}
          </small>
        </span>
        <i
          className="dm-dot"
          aria-label={
            state === 'up'
              ? healthLabel('up', t)
              : state === 'down'
                ? healthLabel('down', t)
                : state === 'paused'
                  ? healthLabel('paused', t)
                  : t('unknown')
          }
        />
      </Node>
      {kids && (
        <button
          className="dm-kids"
          style={{ left: node.x + nodeWidth / 2, top: node.y + nodeHeight }}
          data-dim={kidsDim ? '' : undefined}
          data-failing={failing || undefined}
          aria-expanded={opened}
          aria-label={
            opened
              ? t('depCollapseKidsAria', { name: monitor.name, count: kids.length })
              : t('depExpandKidsAria', { name: monitor.name, count: kids.length })
          }
          onClick={() => onToggleKids(node.id)}
        >
          <span aria-hidden="true">
            {kids.slice(0, 6).map((kid) => (
              <i key={kid.id} data-state={kid.state} />
            ))}
          </span>
          {opened
            ? t('depCollapseKids')
            : t('boardSubServicesCount', { count: kids.length }) +
              (failing ? t('depKidsFailing', { count: failing }) : '')}
        </button>
      )}
    </Fragment>
  )
})

const DependencyCanvas = memo(function DependencyCanvas({
  map,
  labels,
  crowded,
  neighbours,
  byID,
  restricted,
  inside,
  focus,
  folded,
  open,
  matchedIds,
  hasQuery,
  markerPrefix,
  scale,
  href,
  lang,
  t,
  onToggleKids,
}: {
  map: MapLayout
  labels: { edge: number; text: string; at: [number, number] | null }[]
  crowded: Set<number>
  neighbours: Map<string, Set<string>>
  byID: Map<string, Monitor>
  restricted: Map<string, Monitor>
  inside?: Set<string>
  focus?: string
  folded: Map<string, Monitor[]>
  open: Set<string>
  matchedIds: Set<string> | null
  hasQuery: boolean
  markerPrefix: string
  scale: number
  href: (id: string) => string
  lang: Lang
  t: Translate
  onToggleKids: (id: string) => void
}) {
  // Isolate hover/focus highlight state here so hovering never triggers DependencyMap layout/search re-renders.
  const [active, setActive] = useState<string>()
  const [line, setLine] = useState<number>()

  const onHoverNode = useCallback((id: string | undefined) => setActive(id), [])
  const onHoverLine = useCallback((idx: number | undefined) => setLine(idx), [])

  const edgeLabels = useMemo(() => map.edges.map((edge) => edgeText(edge, t)), [map.edges, t])
  const colonSep = t('vw_colonSep')

  const lit = (edge: MapEdge, index: number) =>
    line !== undefined ? index === line : !active || edge.from === active || edge.to === active
  const near = (id: string) => {
    if (line !== undefined && map.edges[line]) return id === map.edges[line].from || id === map.edges[line].to
    return !active || id === active || !!neighbours.get(id)?.has(active)
  }
  const nodeMatches = (id: string) => !matchedIds || matchedIds.has(id)

  return (
    <div
      className="dm-canvas"
      style={{
        width: map.width,
        height: map.height,
        transform: scale !== 1 ? 'scale(' + scale + ')' : undefined,
      }}
    >
      <svg className="dm-edges" width={map.width} height={map.height} aria-hidden="true">
        <MarkerDefs markerPrefix={markerPrefix} />
        {map.edges.map((edge, index) => {
          const failing = byID.get(edge.from)?.state === 'down' || byID.get(edge.to)?.state === 'down'
          const searchDim = hasQuery && !nodeMatches(edge.from) && !nodeMatches(edge.to)
          return (
            <EdgeItem
              key={edge.from + '>' + edge.to + ':' + edge.relation + ':' + index}
              edge={edge}
              index={index}
              markerPrefix={markerPrefix}
              failing={failing}
              dim={!lit(edge, index) || searchDim}
              isCrowded={crowded.has(index)}
              fromName={byID.get(edge.from)?.name || edge.from}
              toName={byID.get(edge.to)?.name || edge.to}
              colonSep={colonSep}
              edgeLabel={edgeLabels[index]}
              onHoverLine={onHoverLine}
            />
          )
        })}
      </svg>
      {labels.map((item, idx) => {
        const edge = map.edges[item.edge]
        if (line !== item.edge && (!item.at || (line !== undefined && crowded.has(line)))) return null
        const [x, y] = item.at ?? edge.mid
        const left = item.at ? x : Math.max(labelMax / 2, Math.min(map.width - labelMax / 2, x))
        const searchDim = hasQuery && !nodeMatches(edge.from) && !nodeMatches(edge.to)
        return (
          <span
            key={'label' + edge.from + '>' + edge.to + ':' + edge.relation + ':' + idx}
            className="dm-label"
            data-relation={edge.relation}
            data-optional={edge.optional || undefined}
            data-dim={!lit(edge, item.edge) || searchDim ? '' : undefined}
            style={{ left, top: y, maxWidth: labelMax }}
            title={item.text}
          >
            {item.text}
          </span>
        )
      })}
      {map.nodes.map((node) => {
        const monitor = byID.get(node.id)!
        const locked = restricted.has(node.id)
        const remote = monitor.externalOf
        // An external service is outside the board too, but its trouble must stand out, not fade.
        const outside = !!(inside && !inside.has(node.id) && !remote)
        const isNear = near(node.id)
        const isMatch = nodeMatches(node.id)
        return (
          <NodeItem
            key={node.id}
            node={node}
            monitor={monitor}
            locked={locked}
            outside={outside}
            focused={node.id === focus}
            alone={!neighbours.get(node.id)?.size}
            dim={!isNear || (hasQuery && !isMatch)}
            kidsDim={!isNear}
            hit={hasQuery && isMatch}
            kids={folded.get(node.id)}
            opened={open.has(node.id)}
            href={href}
            lang={lang}
            t={t}
            onHoverNode={onHoverNode}
            onToggleKids={onToggleKids}
          />
        )
      })}
    </div>
  )
})

export function DependencyMap({
  monitors: services,
  boardGraph,
  ids,
  inside,
  focus,
  fold = false,
  label,
}: {
  monitors: Monitor[]
  boardGraph?: BoardGraphNode[]
  ids: Set<string>
  /* Services outside this set are drawn faded, as belonging elsewhere. */
  inside?: Set<string>
  focus?: string
  /* Healthy plain sub-services (no links of their own) fold into a chip under their service until it is opened. */
  fold?: boolean
  label?: string
}) {
  const { t, lang } = useI18n()
  const resolvedLabel = label ?? t('depMapDefaultLabel')
  const { nodes: monitors, hidden: restricted } = useMemo(() => {
    const graph = diagramMonitors(services)
    if (!boardGraph?.length) return graph
    const byID = new Map(graph.nodes.map((m) => [m.id, m]))
    for (const ref of boardGraph) {
      const current = byID.get(ref.id)
      if (ref.restricted || !current) {
        const node = diagramPlaceholder(ref.id, ref.name)
        node.parent = ref.parent
        const links = new Map((graph.hidden.get(ref.id)?.depends || []).map((link) => [link.id, link]))
        for (const link of ref.depends || []) links.set(link.id, link)
        node.depends = [...links.values()]
        graph.hidden.set(ref.id, node)
        byID.set(ref.id, node)
      } else if (ref.parent) {
        byID.set(ref.id, { ...current, parent: ref.parent })
      }
    }
    return { nodes: [...byID.values()], hidden: graph.hidden }
  }, [services, boardGraph])
  const href = useMonitorHref()
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const byID = useMemo(() => new Map(monitors.map((monitor) => [monitor.id, monitor])), [monitors])
  const folded = useMemo(() => {
    const result = new Map<string, Monitor[]>()
    if (!fold) return result
    const parents = new Set(monitors.map((monitor) => monitor.parent))
    for (const monitor of monitors) {
      if (!ids.has(monitor.id) || !monitor.parent || !ids.has(monitor.parent)) continue
      const linked =
        !!monitor.depends?.length ||
        !!monitor.dependents?.length ||
        parents.has(monitor.id)
      // A failing part stays on the map: trouble is never folded away.
      const failing = monitor.state === 'down'
      if (!restricted.has(monitor.id) && !linked && !failing) {
        let kids = result.get(monitor.parent)
        if (!kids) {
          kids = []
          result.set(monitor.parent, kids)
        }
        kids.push(monitor)
      }
    }
    return result
  }, [fold, monitors, ids, restricted])
  const shown = useMemo(() => {
    const hidden = new Set<string>()
    for (const [parent, kids] of folded) if (!open.has(parent)) kids.forEach((kid) => hidden.add(kid.id))
    return new Set([...ids].filter((id) => !hidden.has(id)))
  }, [ids, folded, open])
  const ordered = useMemo(
    () => monitors.filter((monitor) => shown.has(monitor.id)).map((monitor) => monitor.id),
    [monitors, shown],
  )
  const edges = useMemo(() => mapEdges(monitors, shown), [monitors, shown])
  const toggle = useCallback(
    (id: string) =>
      setOpen((previous) => {
        const next = new Set(previous)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      }),
    [],
  )
  const [room, setRoom] = useState(0)
  const columns = room ? columnsFor(room) : 4
  const map = useMemo(() => layoutMap(ordered, edges, columns), [ordered, edges, columns])
  const labels = useMemo(() => {
    const wanted = map.edges
      .map((edge, index) => ({ edge: index, text: edgeText(edge, t) }))
      .filter((item) => labelled(map.edges[item.edge]))
    const spots = placeLabels(
      map,
      wanted.map((item) => ({ edge: item.edge, width: labelWidth(item.text) })),
    )
    return wanted.map((item, index) => ({ ...item, at: spots[index] }))
  }, [map, t])
  const crowded = useMemo(() => new Set(labels.filter((item) => !item.at).map((item) => item.edge)), [labels])
  const neighbours = useMemo(() => {
    const links = new Map(ordered.map((id) => [id, new Set<string>()]))
    for (const edge of edges) {
      links.get(edge.from)?.add(edge.to)
      links.get(edge.to)?.add(edge.from)
    }
    return links
  }, [ordered, edges])
  const { used, anyOptional, anyExternal } = useMemo(() => {
    const relSet = new Set<MapEdge['relation']>()
    let opt = false
    for (const edge of edges) {
      relSet.add(edge.relation)
      if (edge.optional) opt = true
    }
    const ext = map.nodes.some((node) => byID.get(node.id)?.externalOf)
    return { used: [...relSet], anyOptional: opt, anyExternal: ext }
  }, [edges, map.nodes, byID])
  const markerPrefix = 'dm-head-' + useId().replace(/[^a-zA-Z0-9_-]/g, '_') + '-'
  const figureRef = useRef<HTMLElement>(null)
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null)
  const wasWholeRef = useRef(false)
  const scroller = useRef<HTMLDivElement>(null)
  const dragState = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const [whole, setWhole] = useState(false)
  useModalFocusTrap(
    figureRef,
    whole,
    '.lm-select-pop, dialog[open], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-me-menu, .lm-lang-popover, .lm-menu-list',
  )
  // Switching inline <-> portal unmounts the inline trigger before useModalFocusTrap captures opener; restore explicitly.
  useEffect(() => {
    if (wasWholeRef.current && !whole) {
      fullscreenBtnRef.current?.focus({ preventScroll: true })
    }
    wasWholeRef.current = whole
  }, [whole])
  const [zoom, setZoom] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const deferredSearch = useDeferredValue(search)
  const { copied, copy } = useCopy()
  const [copiedAs, setCopiedAs] = useState('')
  const query = deferredSearch.trim().toLowerCase()
  const matchedIds = useMemo(() => {
    if (!query) return null
    const hits = new Set<string>()
    for (const node of map.nodes) {
      const m = byID.get(node.id)
      if (!m) continue
      const r = roleOf(m)
      if ((m.name + ' ' + m.id + ' ' + roleLabel(r, t) + ' ' + (roles[r]?.name || '')).toLowerCase().includes(query)) {
        hits.add(node.id)
      }
    }
    return hits
  }, [query, map.nodes, byID, t])
  // Rebuild the layout only when column capacity changes. Smaller resizes only adjust the scale.
  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const sync = () => {
      const w = box.clientWidth
      setRoom((prev) => (prev === w ? prev : w))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        sync()
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(box)
    return () => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [whole])
  const fitScale = room > 0 ? Math.min(1, Math.max(0.55, room / map.width)) : 1
  const scale = zoom ?? fitScale
  const zoomBy = (delta: number) =>
    setZoom((prev) => Math.max(0.35, Math.min(2.2, Math.round(((prev ?? fitScale) + delta) * 20) / 20)))
  const zoomByRef = useRef(zoomBy)
  zoomByRef.current = zoomBy
  // React attaches JSX onWheel passively; use a native non-passive listener so Ctrl/Cmd+Wheel zooms the map.
  useEffect(() => {
    const box = scroller.current
    if (!box) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      zoomByRef.current(event.deltaY < 0 ? 0.1 : -0.1)
    }
    box.addEventListener('wheel', onWheel, { passive: false })
    return () => box.removeEventListener('wheel', onWheel)
  }, [whole])
  // A map still wider than its box opens centred, so the top service is in view on a phone.
  useEffect(() => {
    const box = scroller.current
    if (box && zoom === null) box.scrollLeft = Math.max(0, (box.scrollWidth - box.clientWidth) / 2)
  }, [map.width, scale, zoom, whole])
  useEffect(() => {
    if (!whole) return
    const releaseScroll = lockBodyScroll()
    const key = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented || event.key !== 'Escape') return
      if (
        document.querySelector(
          'dialog[open], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop',
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setWhole(false)
    }
    window.addEventListener('keydown', key)
    return () => {
      releaseScroll()
      window.removeEventListener('keydown', key)
    }
  }, [whole])
  const copyAs = (format: 'markdown' | 'text') => {
    copy(relationsText(monitors, ids, resolvedLabel, format, lang, t))
    setCopiedAs(format)
  }
  const exportSVG = () => {
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const stateColor = (st: string) =>
      st === 'down' ? '#dc3545' : st === 'up' ? '#248f54' : st === 'paused' ? '#8b8982' : '#d4891a'
    const edgeLines = map.edges
      .map((edge) => {
        const down =
          byID.get(edge.from)?.state === 'down' || byID.get(edge.to)?.state === 'down'
        const dash = edge.relation === 'part' ? '4 4' : edge.optional ? '5 4' : ''
        return `<path d="${esc(edge.path)}" fill="none" stroke="${down ? '#dc3545' : '#8a8880'}" stroke-width="1.6"${dash ? ` stroke-dasharray="${dash}"` : ''}><title>${esc(edgeText(edge, t))}</title></path>`
      })
      .join('\n  ')
    const nodeBoxes = map.nodes
      .map((node) => {
        const m = byID.get(node.id)
        if (!m) return ''
        const st = stateColor(m.state)
        const sub = [
          roleLabel(roleOf(m), t) || m.kind,
          m.uptime != null ? percentText(m.uptime) : '',
          m.latencyMs != null ? latencyText(m.latencyMs) : '',
        ]
          .filter(Boolean)
          .join(' · ')
        return `<g transform="translate(${node.x},${node.y})"><rect width="${nodeWidth}" height="${nodeHeight}" rx="12" fill="#ffffff" stroke="${st}" stroke-width="1.5" /><circle cx="16" cy="${nodeHeight / 2}" r="4.5" fill="${st}" /><text x="30" y="24" font-family="system-ui,sans-serif" font-size="13" font-weight="600" fill="#141413">${esc(m.name)}</text><text x="30" y="42" font-family="system-ui,sans-serif" font-size="11" fill="#73726c">${esc(sub)}</text></g>`
      })
      .join('\n  ')
    const labelNodes = labels
      .map(
        (item) =>
          item.at
            ? `<text x="${item.at[0].toFixed(1)}" y="${item.at[1].toFixed(1)}" text-anchor="middle" font-family="system-ui,sans-serif" font-size="10.5" fill="#5c5a54">${esc(item.text)}</text>`
            : '',
      )
      .join('\n  ')
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${map.width}" height="${map.height}" viewBox="0 0 ${map.width} ${map.height}">\n  <rect width="100%" height="100%" fill="#faf9f5" />\n  ${edgeLines}\n  ${labelNodes}\n  ${nodeBoxes}\n</svg>\n`
    downloadText(safeFilename(resolvedLabel || 'dependency-map', 'svg'), svg, 'image/svg+xml;charset=utf-8')
  }
  const figure = (
    <figure
      ref={figureRef}
      tabIndex={whole ? -1 : undefined}
      className="dm"
      aria-label={resolvedLabel}
      data-whole={whole || undefined}
      role={whole ? 'dialog' : undefined}
      aria-modal={whole || undefined}
    >
      <div className="dm-tools" role="toolbar" aria-label={t('depToolbarAria')}>
        {map.nodes.length >= 4 && (
          <input
            type="search"
            className="dm-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('depSearchPlaceholder')}
            aria-label={t('depSearchAria')}
          />
        )}
        <span className="dm-zoom" role="group" aria-label={t('depZoomAria')}>
          <button
            type="button"
            onClick={() => zoomBy(-0.15)}
            title={t('depZoomOutTitle')}
            aria-label={t('depZoomOutAria')}
          >
            −
          </button>
          <button
            type="button"
            onClick={() => setZoom(null)}
            title={t('depZoomResetTitle')}
            aria-label={t('depZoomResetAria')}
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => zoomBy(0.15)}
            title={t('depZoomInTitle')}
            aria-label={t('depZoomInAria')}
          >
            +
          </button>
        </span>
        <button onClick={() => copyAs('markdown')} title={t('depCopyMdTitle')}>
          <Glyph name={copied && copiedAs === 'markdown' ? 'check' : 'copy'} size={13} />
          {copied && copiedAs === 'markdown' ? t('copied') : 'Markdown'}
        </button>
        <button onClick={() => copyAs('text')} title={t('depCopyTextTitle')}>
          <Glyph name={copied && copiedAs === 'text' ? 'check' : 'copy'} size={13} />
          {copied && copiedAs === 'text' ? t('copied') : t('depCopyText')}
        </button>
        <button type="button" onClick={exportSVG} title={t('depExportSvgTitle')}>
          <Glyph name="download" size={13} />
          SVG
        </button>
        <button ref={fullscreenBtnRef} type="button" onClick={() => setWhole((value) => !value)} aria-pressed={whole}>
          <Glyph name={whole ? 'minimize' : 'expand'} size={13} />
          {whole ? t('depExitFullscreen') : t('depFullscreen')}
        </button>
      </div>
      <div
        className="dm-scroll"
        data-dragging={dragging || undefined}
        ref={scroller}
        onMouseDown={(event) => {
          if (event.button !== 0) return
          if ((event.target as HTMLElement | null)?.closest('a, button, input')) return
          const box = scroller.current
          if (!box) return
          dragState.current = { x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop }
          setDragging(true)
        }}
        onMouseMove={(event) => {
          const state = dragState.current
          const box = scroller.current
          if (!state || !box) return
          box.scrollLeft = state.left - (event.clientX - state.x)
          box.scrollTop = state.top - (event.clientY - state.y)
        }}
        onMouseUp={() => {
          dragState.current = null
          setDragging(false)
        }}
        onMouseLeave={() => {
          dragState.current = null
          setDragging(false)
        }}
      >
        <div
          className="dm-fit"
          style={{ width: map.width * scale, height: map.height * scale }}
        >
          <DependencyCanvas
            map={map}
            labels={labels}
            crowded={crowded}
            neighbours={neighbours}
            byID={byID}
            restricted={restricted}
            inside={inside}
            focus={focus}
            folded={folded}
            open={open}
            matchedIds={matchedIds}
            hasQuery={!!query}
            markerPrefix={markerPrefix}
            scale={scale}
            href={href}
            lang={lang}
            t={t}
            onToggleKids={toggle}
          />
        </div>
      </div>
      {used.length > 0 && (
        <figcaption className="dm-legend">
          {used.includes('part') && (
            <span>
              <i className="dm-part" />
              {t('depPart')}
            </span>
          )}
          {(Object.keys(relations) as Relation[])
            .filter((relation) => used.includes(relation))
            .map((relation) => (
              <span key={relation}>
                <RelationLine relation={relation} />
                {relationLabel(relation, t)}
              </span>
            ))}
          {anyOptional && (
            <span>
              <RelationLine relation="uses" optional />
              {t('depOptionalLegend')}
            </span>
          )}
          {anyExternal && (
            <span>
              <i className="dm-ext-key" />
              {t('externalLegend')}
            </span>
          )}
        </figcaption>
      )}
    </figure>
  )
  return whole && typeof document !== 'undefined' ? createPortal(figure, document.body) : figure
}

export function BoardDependencyMap({
  monitors,
  boardItems,
  boardGraph,
  label,
}: {
  monitors: Monitor[]
  boardItems: string[]
  boardGraph?: BoardGraphNode[]
  label: string
}) {
  const scope = useMemo(() => {
    const result = boardScope(monitors, boardItems)
    for (const node of boardGraph || []) {
      result.all.add(node.id)
      result.inside.add(node.id)
    }
    return result
  }, [monitors, boardItems, boardGraph])
  return (
    <DependencyMap
      boardGraph={boardGraph}
      monitors={monitors}
      ids={scope.all}
      inside={scope.inside}
      fold
      label={label}
    />
  )
}
