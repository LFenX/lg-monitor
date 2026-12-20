/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Glyph } from './glyphs'
import type { GlyphName } from './glyphs'
import { readActiveClientLocale, translate, useI18n } from './i18n'
import type { MessageKey, Translate } from './i18n'
import type { Monitor, Relation, Role } from './types'
import './roles.css'

/*
 * The preset vocabulary of the dependency view: what a service is (its role, drawn as an icon on a tinted tile)
 * and how one service uses another (its relation, drawn as a line style). Agents set them; people read them.
 */

const roleKey: Record<Role, MessageKey> = {
  web: 'roleWeb',
  api: 'roleApi',
  app: 'roleApp',
  database: 'roleDatabase',
  cache: 'roleCache',
  queue: 'roleQueue',
  storage: 'roleStorage',
  tunnel: 'roleTunnel',
  gateway: 'roleGateway',
  worker: 'roleWorker',
  scheduler: 'roleScheduler',
  ai: 'roleAi',
  mcp: 'roleMcp',
  external: 'roleExternal',
}

export const roles: Record<Role, { name: string; glyph: GlyphName }> = {
  web: { name: translate('zh', roleKey.web), glyph: 'globe' },
  api: { name: translate('zh', roleKey.api), glyph: 'api' },
  app: { name: translate('zh', roleKey.app), glyph: 'app' },
  database: { name: translate('zh', roleKey.database), glyph: 'database' },
  cache: { name: translate('zh', roleKey.cache), glyph: 'bolt' },
  queue: { name: translate('zh', roleKey.queue), glyph: 'queue' },
  storage: { name: translate('zh', roleKey.storage), glyph: 'storage' },
  tunnel: { name: translate('zh', roleKey.tunnel), glyph: 'tunnel' },
  gateway: { name: translate('zh', roleKey.gateway), glyph: 'gateway' },
  worker: { name: translate('zh', roleKey.worker), glyph: 'worker' },
  scheduler: { name: translate('zh', roleKey.scheduler), glyph: 'task' },
  ai: { name: translate('zh', roleKey.ai), glyph: 'sparkle' },
  mcp: { name: translate('zh', roleKey.mcp), glyph: 'plug' },
  external: { name: translate('zh', roleKey.external), glyph: 'external' },
}

export function roleLabel(role: Role, t?: Translate): string {
  const key = roleKey[role] || roleKey.app
  return t ? t(key) : translate(readActiveClientLocale(), key)
}

/*
 * Relations read as "A … B": 官网 读写数据 订单库. Each has its own colour, line and arrowhead, so a map with
 * many lines still says what each one means: filled heads for direct use, open ones for messages that may
 * arrive later, a diamond for data, a circle for watching, a square for copies kept elsewhere, and heads at
 * both ends when data flows both ways.
 */
export type Head = 'arrow' | 'open' | 'diamond' | 'circle' | 'square'
export type Dash = 'solid' | 'dashed' | 'dotted'
const relationNameKey: Record<Relation, MessageKey> = {
  uses: 'relUses',
  calls: 'relCalls',
  data: 'relData',
  reads: 'relReads',
  writes: 'relWrites',
  via: 'relVia',
  forwards: 'relForwards',
  runs: 'relRuns',
  sends: 'relSends',
  consumes: 'relConsumes',
  auth: 'relAuth',
  syncs: 'relSyncs',
  replicates: 'relReplicates',
  backup: 'relBackup',
  fallback: 'relFallback',
  monitors: 'relMonitors',
}

const relationVerbKey: Record<Relation, MessageKey> = {
  uses: 'relVerbUses',
  calls: 'relVerbCalls',
  data: 'relVerbData',
  reads: 'relVerbReads',
  writes: 'relVerbWrites',
  via: 'relVerbVia',
  forwards: 'relVerbForwards',
  runs: 'relVerbRuns',
  sends: 'relVerbSends',
  consumes: 'relVerbConsumes',
  auth: 'relVerbAuth',
  syncs: 'relVerbSyncs',
  replicates: 'relVerbReplicates',
  backup: 'relVerbBackup',
  fallback: 'relVerbFallback',
  monitors: 'relVerbMonitors',
}

export const relations: Record<
  Relation,
  { name: string; verb: string; head: Head; dash: Dash; both?: boolean }
> = {
  uses: { name: translate('zh', relationNameKey.uses), verb: translate('zh', relationVerbKey.uses), head: 'arrow', dash: 'solid' },
  calls: { name: translate('zh', relationNameKey.calls), verb: translate('zh', relationVerbKey.calls), head: 'arrow', dash: 'solid' },
  data: { name: translate('zh', relationNameKey.data), verb: translate('zh', relationVerbKey.data), head: 'diamond', dash: 'solid' },
  reads: { name: translate('zh', relationNameKey.reads), verb: translate('zh', relationVerbKey.reads), head: 'open', dash: 'solid' },
  writes: { name: translate('zh', relationNameKey.writes), verb: translate('zh', relationVerbKey.writes), head: 'diamond', dash: 'solid' },
  via: { name: translate('zh', relationNameKey.via), verb: translate('zh', relationVerbKey.via), head: 'arrow', dash: 'dashed' },
  forwards: { name: translate('zh', relationNameKey.forwards), verb: translate('zh', relationVerbKey.forwards), head: 'arrow', dash: 'solid' },
  runs: { name: translate('zh', relationNameKey.runs), verb: translate('zh', relationVerbKey.runs), head: 'arrow', dash: 'dotted' },
  sends: { name: translate('zh', relationNameKey.sends), verb: translate('zh', relationVerbKey.sends), head: 'open', dash: 'dashed' },
  consumes: { name: translate('zh', relationNameKey.consumes), verb: translate('zh', relationVerbKey.consumes), head: 'open', dash: 'dotted' },
  auth: { name: translate('zh', relationNameKey.auth), verb: translate('zh', relationVerbKey.auth), head: 'circle', dash: 'solid' },
  syncs: { name: translate('zh', relationNameKey.syncs), verb: translate('zh', relationVerbKey.syncs), head: 'arrow', dash: 'solid', both: true },
  replicates: { name: translate('zh', relationNameKey.replicates), verb: translate('zh', relationVerbKey.replicates), head: 'square', dash: 'dashed' },
  backup: { name: translate('zh', relationNameKey.backup), verb: translate('zh', relationVerbKey.backup), head: 'square', dash: 'dotted' },
  fallback: { name: translate('zh', relationNameKey.fallback), verb: translate('zh', relationVerbKey.fallback), head: 'open', dash: 'dashed' },
  monitors: { name: translate('zh', relationNameKey.monitors), verb: translate('zh', relationVerbKey.monitors), head: 'circle', dash: 'dotted' },
}

export function relationLabel(relation: Relation, t?: Translate): string {
  const key = relationNameKey[relation] || relationNameKey.uses
  return t ? t(key) : translate(readActiveClientLocale(), key)
}

export function relationVerb(relation: Relation, t?: Translate): string {
  const key = relationVerbKey[relation] || relationVerbKey.uses
  return t ? t(key) : translate(readActiveClientLocale(), key)
}

/* The arrowhead's outline in a 10×10 box pointing right, its tip at (10, 5). */
export function headPath(head: Head) {
  switch (head) {
    case 'open':
      return 'M1.5 1.5L9 5L1.5 8.5'
    case 'diamond':
      return 'M0 5L5 1.5L10 5L5 8.5z'
    case 'circle':
      return 'M2 5a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0 -7 0'
    case 'square':
      return 'M2 2h7v6h-7z'
  }
  return 'M0 1L10 5L0 9z'
}
export function roleOf(monitor: Pick<Monitor, 'role' | 'kind'>): Role {
  if (monitor.role && monitor.role in roles) return monitor.role
  return monitor.kind === 'url'
    ? 'web'
    : monitor.kind === 'task' || monitor.kind === 'job'
      ? 'scheduler'
      : 'app'
}

export function RoleIcon({ role, size = 28, title }: { role: Role; size?: number; title?: string }) {
  const { t } = useI18n()
  const meta = roles[role] || roles.app
  return (
    <span
      className="role-icon"
      data-role={role}
      style={{ width: size, height: size }}
      title={title ?? roleLabel(role, t)}
      aria-hidden={title === '' ? true : undefined}
    >
      <Glyph name={meta.glyph} size={Math.round(size * 0.58)} />
    </span>
  )
}

/* A short sample of a relation's line, for legends and lists: its colour, dash and arrowhead. */
export function RelationLine({ relation, optional = false }: { relation: Relation; optional?: boolean }) {
  const meta = relations[relation] || relations.uses
  return (
    <svg
      className="relation-line"
      data-relation={relation}
      data-dash={optional ? 'dashed' : meta.dash}
      data-head={meta.head}
      data-optional={optional || undefined}
      viewBox="0 0 34 10"
      width="34"
      height="10"
      aria-hidden="true"
    >
      <line x1={meta.both ? 9 : 1} y1="5" x2="25" y2="5" />
      <path d={headPath(meta.head)} transform="translate(24 0)" />
      {meta.both && <path d={headPath(meta.head)} transform="translate(10 10) rotate(180)" />}
    </svg>
  )
}
