/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { CompactMeta, CompactState, Env, SyncDocsRequest, SyncJobsRequest, SyncPushRequest } from './types.ts'

const MAX_MONITORS_PER_DEVICE = 250
const MAX_BOARDS_PER_DEVICE = 40
const MAX_DOCS_PER_BATCH = 40
const MAX_DOC_BYTES = 64 * 1024
const MAX_JOBS_PER_BATCH = 20
const MAX_JOB_BYTES = 512 * 1024
export const DEVICE_ONLINE_WINDOW_MS = 3 * 60 * 1000

export interface SessionContext {
  userId: string
  deviceId: string
}

interface ParsedIfNoneMatch {
  wildcard: boolean
  tags: string[]
  /** Single normalized strong ETag (or '*') to suppress blob transfer in SQL; '' forces full read. */
  sqlMatch: string
}

function parseIfNoneMatch(header: string | null): ParsedIfNoneMatch {
  if (!header) return { wildcard: false, tags: [], sqlMatch: '' }
  const trimmed = header.trim()
  if (!trimmed) return { wildcard: false, tags: [], sqlMatch: '' }
  if (trimmed === '*') return { wildcard: true, tags: [], sqlMatch: '*' }
  const tags: string[] = []
  let i = 0
  while (i < trimmed.length) {
    while (i < trimmed.length && (trimmed[i] === ' ' || trimmed[i] === '\t' || trimmed[i] === ',')) i++
    if (i >= trimmed.length) break
    if (trimmed.startsWith('W/', i)) i += 2
    if (trimmed[i] !== '"') {
      const nextComma = trimmed.indexOf(',', i)
      if (nextComma === -1) break
      i = nextComma + 1
      continue
    }
    const end = trimmed.indexOf('"', i + 1)
    if (end === -1) break
    tags.push(trimmed.slice(i, end + 1))
    i = end + 1
    while (i < trimmed.length && (trimmed[i] === ' ' || trimmed[i] === '\t')) i++
    if (i < trimmed.length && trimmed[i] === ',') i++
  }
  return { wildcard: false, tags, sqlMatch: tags.length === 1 ? tags[0] : '' }
}

function matchesIfNoneMatch(parsed: ParsedIfNoneMatch, etag: string): boolean {
  return parsed.wildcard || parsed.tags.includes(etag)
}

function buildSnapshotETag(
  rows: { device_id: string; seq: number; last_seen: number }[],
  now: number,
): { maxSeq: number; etag: string } {
  let maxSeq = 0
  const sigParts: string[] = []
  for (const row of rows) {
    if (row.seq > maxSeq) maxSeq = row.seq
    const online = now - row.last_seen <= DEVICE_ONLINE_WINDOW_MS ? 1 : 0
    sigParts.push(`${row.device_id}:${row.seq}:${online}`)
  }
  return { maxSeq, etag: `"sync-${maxSeq}-${sigParts.join(',')}"` }
}

interface DeviceRow {
  user_id: string
  device_id: string
  name: string
  avatar: string
  os: string
  version: string
  meta_hash: string
  meta_json: string
  meta_seq: number
  state_hash: string
  state_json: string
  state_seq: number
  seq: number
  last_seen: number
  created_at: number
  updated_at: number
  machine: string
}

/** A machine key is a short hex hash; anything else is treated as not given. */
export function cleanMachine(value: unknown): string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value) ? value : ''
}

function clampString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed
}

function validateMeta(meta: CompactMeta): string | null {
  if (!Array.isArray(meta.boards) || !Array.isArray(meta.monitors)) {
    return 'meta 必须包含 boards 和 monitors 数组'
  }
  if (meta.boards.length > MAX_BOARDS_PER_DEVICE) {
    return `单台设备最多同步 ${MAX_BOARDS_PER_DEVICE} 个面板`
  }
  if (meta.monitors.length > MAX_MONITORS_PER_DEVICE) {
    return `单台设备最多同步 ${MAX_MONITORS_PER_DEVICE} 个服务`
  }
  return null
}

function validateState(state: CompactState): string | null {
  if (!state || typeof state !== 'object' || !state.m || typeof state.m !== 'object') {
    return 'state 格式无效'
  }
  if (Object.keys(state.m).length > MAX_MONITORS_PER_DEVICE) {
    return `状态帧超过单设备 ${MAX_MONITORS_PER_DEVICE} 个服务上限`
  }
  return null
}

/*
 * Clients pull with since=<the highest seq they saw>, so a user's seq must never go back: taking
 * MAX(devices.seq) did when the newest device was unbound, and two concurrent pushes could share one.
 * The single UPDATE ... RETURNING is atomic in D1.
 */
export async function nextUserSeq(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(
      `UPDATE users
       SET sync_seq = MAX(sync_seq, (SELECT COALESCE(MAX(seq), 0) FROM devices WHERE user_id = ?1)) + 1
       WHERE id = ?1
       RETURNING sync_seq`,
    )
    .bind(userId)
    .first<{ sync_seq: number }>()
  if (!row) throw new Error('user not found while advancing sync seq')
  return row.sync_seq
}

/**
 * Layer 1 + Layer 2 ultra-lean push:
 * - Unchanged heartbeats send only { metaHash, stateHash } (~85B) and update last_seen.
 * - Meta / State blobs are overwritten in place (UPSERT) only when hash changes.
 * - Replies with needMeta (if server has no meta yet) and needDocs (exact monitor IDs whose doc hash changed).
 */
export async function handleSyncPush(
  env: Env,
  session: SessionContext,
  body: SyncPushRequest,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const reqMetaHash = clampString(body.metaHash, 64)
  const reqStateHash = clampString(body.stateHash, 64)

  // Single-round-trip heartbeat fast path: when neither meta, state, nor device metadata are sent,
  // update last_seen and inspect stored hashes/lengths atomically without reading JSON blobs.
  if (!body.meta && !body.state && !body.device) {
    const light = await env.DB.prepare(
      `UPDATE devices
       SET last_seen = ?
       WHERE user_id = ? AND device_id = ?
       RETURNING seq, meta_hash, state_hash, length(meta_json) AS meta_len, length(state_json) AS state_len`,
    )
      .bind(now, session.userId, session.deviceId)
      .first<{ seq: number; meta_hash: string; state_hash: string; meta_len: number; state_len: number }>()
    if (!light) {
      return { status: 404, payload: { error: { code: 'device_unbound', message: '该设备已被解绑，请重新登录' } } }
    }
    const needMeta = !(light.meta_len > 0) || (reqMetaHash !== '' && reqMetaHash !== light.meta_hash)
    const needState = !(light.state_len > 0) || (reqStateHash !== '' && reqStateHash !== light.state_hash)
    return {
      status: 200,
      payload: {
        ok: true,
        seq: light.seq,
        needMeta,
        needState,
        needDocs: [],
        needJobs: [],
        serverTime: now,
      },
    }
  }

  // Delta-only read: fetch only the columns needed for the slices included in this push.
  const hasDevice = Boolean(body.device)
  const hasAvatarInput =
    hasDevice && typeof body.device!.avatar === 'string' && body.device!.avatar.length <= 65536
  const hasMeta = Boolean(body.meta)
  const hasState = Boolean(body.state)

  const selectCols = ['seq', 'meta_seq', 'state_seq', 'meta_hash', 'state_hash']
  if (hasDevice) {
    selectCols.push('name', 'os', 'version', 'machine')
    if (hasAvatarInput) selectCols.push('avatar')
  }
  if (hasMeta) {
    selectCols.push('meta_json')
  } else {
    selectCols.push('length(meta_json) AS meta_len')
  }
  if (hasState) {
    selectCols.push('state_json')
  } else {
    selectCols.push('length(state_json) AS state_len')
  }

  interface PartialDeviceRow {
    seq: number
    meta_seq: number
    state_seq: number
    meta_hash: string
    state_hash: string
    name?: string
    avatar?: string
    os?: string
    version?: string
    machine?: string
    meta_json?: string
    meta_len?: number
    state_json?: string
    state_len?: number
  }

  const existing = await env.DB.prepare(
    `SELECT ${selectCols.join(', ')} FROM devices WHERE user_id = ? AND device_id = ?`,
  )
    .bind(session.userId, session.deviceId)
    .first<PartialDeviceRow>()

  if (!existing) {
    return { status: 404, payload: { error: { code: 'device_unbound', message: '该设备已被解绑，请重新登录' } } }
  }

  let metaChanged = false
  let stateChanged = false
  let metaBodyChanged = false
  let stateBodyChanged = false

  let nextName: string | undefined
  let nextAvatar: string | undefined
  let nextOS: string | undefined
  let nextVersion: string | undefined
  let nextMachine: string | undefined

  if (body.device) {
    const n = clampString(body.device.name, 40)
    if (n && n !== existing.name) {
      nextName = n
      metaChanged = true
    }
    if (hasAvatarInput && body.device.avatar !== existing.avatar) {
      nextAvatar = body.device.avatar
      metaChanged = true
    }
    const os = clampString(body.device.os, 32)
    if (os && os !== existing.os) nextOS = os
    const ver = clampString(body.device.version, 32)
    if (ver && ver !== existing.version) nextVersion = ver
    const machine = cleanMachine(body.device.machine)
    if (machine && machine !== existing.machine) {
      nextMachine = machine
      metaChanged = true
    }
  }

  let nextMetaHash = existing.meta_hash
  let nextMetaJSON = existing.meta_json ?? ''
  let nextStateHash = existing.state_hash
  let nextStateJSON = existing.state_json ?? ''

  if (body.meta) {
    const err = validateMeta(body.meta)
    if (err) return { status: 400, payload: { error: { code: 'invalid_meta', message: err } } }
    const serialized = JSON.stringify(body.meta)
    if (serialized.length > 256 * 1024) {
      return { status: 413, payload: { error: { code: 'payload_too_large', message: '元信息体积超过上限' } } }
    }
    if (reqMetaHash !== existing.meta_hash || serialized !== (existing.meta_json ?? '')) {
      nextMetaHash = reqMetaHash
      nextMetaJSON = serialized
      metaBodyChanged = true
      metaChanged = true
    }
  }

  if (body.state) {
    const err = validateState(body.state)
    if (err) return { status: 400, payload: { error: { code: 'invalid_state', message: err } } }
    const serialized = JSON.stringify(body.state)
    if (serialized.length > 256 * 1024) {
      return { status: 413, payload: { error: { code: 'payload_too_large', message: '状态帧体积超过上限' } } }
    }
    if (reqStateHash !== existing.state_hash || serialized !== (existing.state_json ?? '')) {
      nextStateHash = reqStateHash
      nextStateJSON = serialized
      stateBodyChanged = true
      stateChanged = true
    }
  }

  const hasStoredMeta = hasMeta ? nextMetaJSON.length > 0 : (existing.meta_len ?? 0) > 0
  const hasStoredState = hasState ? nextStateJSON.length > 0 : (existing.state_len ?? 0) > 0
  const needMeta = !hasStoredMeta || (reqMetaHash !== '' && reqMetaHash !== nextMetaHash)
  const needState = !hasStoredState || (reqStateHash !== '' && reqStateHash !== nextStateHash)

  let seq = existing.seq
  const setClauses: string[] = []
  const setValues: unknown[] = []

  if (nextName !== undefined) {
    setClauses.push('name = ?')
    setValues.push(nextName)
  }
  if (nextAvatar !== undefined) {
    setClauses.push('avatar = ?')
    setValues.push(nextAvatar)
  }
  if (nextOS !== undefined) {
    setClauses.push('os = ?')
    setValues.push(nextOS)
  }
  if (nextVersion !== undefined) {
    setClauses.push('version = ?')
    setValues.push(nextVersion)
  }
  if (nextMachine !== undefined) {
    setClauses.push('machine = ?')
    setValues.push(nextMachine)
  }

  if (metaChanged || stateChanged) {
    seq = await nextUserSeq(env.DB, session.userId)
    if (metaBodyChanged) {
      setClauses.push('meta_hash = ?', 'meta_json = ?')
      setValues.push(nextMetaHash, nextMetaJSON)
    }
    if (metaChanged) {
      setClauses.push('meta_seq = ?')
      setValues.push(seq)
    }
    if (stateBodyChanged) {
      setClauses.push('state_hash = ?', 'state_json = ?')
      setValues.push(nextStateHash, nextStateJSON)
    }
    if (stateChanged) {
      setClauses.push('state_seq = ?')
      setValues.push(seq)
    }
    setClauses.push('seq = ?', 'last_seen = ?', 'updated_at = ?')
    setValues.push(seq, now, now)
  } else {
    setClauses.push('last_seen = ?')
    setValues.push(now)
  }

  await env.DB.prepare(`UPDATE devices SET ${setClauses.join(', ')} WHERE user_id = ? AND device_id = ?`)
    .bind(...setValues, session.userId, session.deviceId)
    .run()

  // Diff doc hashes only when meta was pushed; state-only pushes skip device_docs entirely.
  const needDocs: string[] = []
  if (body.meta) {
    const wanted = new Map<string, string>()
    for (const m of body.meta.monitors) {
      if (m.id && typeof m.dh === 'string' && m.dh.trim() !== '') {
        wanted.set(m.id, m.dh.trim().slice(0, 64))
      }
    }
    const existingDocs = await env.DB.prepare(
      'SELECT monitor_id, doc_hash FROM device_docs WHERE user_id = ? AND device_id = ?',
    )
      .bind(session.userId, session.deviceId)
      .all<{ monitor_id: string; doc_hash: string }>()

    const storedMap = new Map<string, string>()
    const orphanIds: string[] = []
    for (const row of existingDocs.results || []) {
      if (!wanted.has(row.monitor_id)) {
        orphanIds.push(row.monitor_id)
      } else {
        storedMap.set(row.monitor_id, row.doc_hash)
      }
    }
    // Prune docs whose monitor no longer exists or had its doc deleted in one D1 batch.
    if (orphanIds.length > 0) {
      await env.DB.batch(
        orphanIds.map((orphan) =>
          env.DB.prepare('DELETE FROM device_docs WHERE user_id = ? AND device_id = ? AND monitor_id = ?').bind(
            session.userId,
            session.deviceId,
            orphan,
          ),
        ),
      )
    }
    for (const [monitorId, hash] of wanted.entries()) {
      if (storedMap.get(monitorId) !== hash) {
        needDocs.push(monitorId)
      }
    }
  }

  // Diff batch job hashes only when state was pushed; meta-only pushes skip device_jobs entirely.
  const needJobs: string[] = []
  if (body.state && body.state.m && typeof body.state.m === 'object') {
    const wantedJobs = new Map<string, string>()
    for (const [monitorId, st] of Object.entries(body.state.m)) {
      if (monitorId && st && typeof st.jh === 'string' && st.jh.trim() !== '') {
        wantedJobs.set(monitorId, st.jh.trim().slice(0, 64))
      }
    }
    const existingJobs = await env.DB.prepare(
      'SELECT monitor_id, job_hash FROM device_jobs WHERE user_id = ? AND device_id = ?',
    )
      .bind(session.userId, session.deviceId)
      .all<{ monitor_id: string; job_hash: string }>()

    const storedJobMap = new Map<string, string>()
    const orphanJobs: string[] = []
    for (const row of existingJobs.results || []) {
      if (!wantedJobs.has(row.monitor_id)) {
        orphanJobs.push(row.monitor_id)
      } else {
        storedJobMap.set(row.monitor_id, row.job_hash)
      }
    }
    if (orphanJobs.length > 0) {
      await env.DB.batch(
        orphanJobs.map((orphan) =>
          env.DB.prepare('DELETE FROM device_jobs WHERE user_id = ? AND device_id = ? AND monitor_id = ?').bind(
            session.userId,
            session.deviceId,
            orphan,
          ),
        ),
      )
    }
    for (const [monitorId, hash] of wantedJobs.entries()) {
      if (storedJobMap.get(monitorId) !== hash) {
        needJobs.push(monitorId)
      }
    }
  }

  return {
    status: 200,
    payload: {
      ok: true,
      seq,
      needMeta,
      needState,
      needDocs,
      needJobs,
      serverTime: now,
    },
  }
}

/** Layer 3 incremental Markdown doc upload (invoked only for IDs requested in needDocs). */
export async function handleSyncDocsPush(
  env: Env,
  session: SessionContext,
  body: SyncDocsRequest,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  if (!body || !Array.isArray(body.docs)) {
    return { status: 400, payload: { error: { code: 'invalid_request', message: 'docs 必须是数组' } } }
  }
  if (body.docs.length > MAX_DOCS_PER_BATCH) {
    return { status: 400, payload: { error: { code: 'too_many_docs', message: `单次最多上传 ${MAX_DOCS_PER_BATCH} 篇文档` } } }
  }
  const stmts: D1PreparedStatement[] = []
  for (const item of body.docs) {
    const monitorId = clampString(item.monitorId, 96)
    const hash = clampString(item.hash, 64)
    if (!monitorId || !hash || typeof item.markdown !== 'string') continue
    if (item.markdown.length > MAX_DOC_BYTES) {
      return { status: 413, payload: { error: { code: 'doc_too_large', message: `文档 ${monitorId} 超过 64 KB 上限` } } }
    }
    stmts.push(
      env.DB.prepare(
        `INSERT INTO device_docs (user_id, device_id, monitor_id, doc_hash, markdown, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, device_id, monitor_id)
         DO UPDATE SET doc_hash = excluded.doc_hash, markdown = excluded.markdown, updated_at = excluded.updated_at`,
      ).bind(session.userId, session.deviceId, monitorId, hash, item.markdown, now),
    )
  }
  if (stmts.length > 0) {
    await env.DB.batch(stmts)
  }
  return { status: 200, payload: { ok: true, saved: stmts.length } }
}

/** Layer 3 incremental batch job daily records upload (invoked only for IDs requested in needJobs). */
export async function handleSyncJobsPush(
  env: Env,
  session: SessionContext,
  body: SyncJobsRequest,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  if (!body || !Array.isArray(body.jobs)) {
    return { status: 400, payload: { error: { code: 'invalid_request', message: 'jobs 必须是数组' } } }
  }
  if (body.jobs.length > MAX_JOBS_PER_BATCH) {
    return { status: 400, payload: { error: { code: 'too_many_jobs', message: `单次最多上传 ${MAX_JOBS_PER_BATCH} 个批处理任务` } } }
  }
  const stmts: D1PreparedStatement[] = []
  for (const item of body.jobs) {
    const monitorId = clampString(item.monitorId, 96)
    const hash = clampString(item.hash, 64)
    if (!monitorId || !hash || item.payload == null) continue
    const serialized = typeof item.payload === 'string' ? item.payload : JSON.stringify(item.payload)
    if (serialized.length > MAX_JOB_BYTES) {
      return {
        status: 413,
        payload: { error: { code: 'job_too_large', message: `任务 ${monitorId} 每日记录超过 512 KB 上限` } },
      }
    }
    stmts.push(
      env.DB.prepare(
        `INSERT INTO device_jobs (user_id, device_id, monitor_id, job_hash, payload_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, device_id, monitor_id)
         DO UPDATE SET job_hash = excluded.job_hash, payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      ).bind(session.userId, session.deviceId, monitorId, hash, serialized, now),
    )
  }
  if (stmts.length > 0) {
    await env.DB.batch(stmts)
  }
  return { status: 200, payload: { ok: true, saved: stmts.length } }
}

/** Multi-device delta snapshot pull: sends meta/state ONLY for devices with seq > since. */
export async function handleSyncSnapshot(
  env: Env,
  session: SessionContext,
  since: number,
  ifNoneMatch: string | null,
  now: number,
): Promise<{ status: number; etag?: string; payload?: Record<string, unknown> }> {
  interface SnapshotEtagRow {
    device_id: string
    seq: number
    last_seen: number
  }
  interface SnapshotRow {
    device_id: string
    name: string
    avatar: string
    os: string
    version: string
    meta_hash: string
    meta_json: string
    meta_seq: number
    state_hash: string
    state_json: string
    state_seq: number
    seq: number
    last_seen: number
    machine: string
  }

  const inm = parseIfNoneMatch(ifNoneMatch)
  if (inm.wildcard || inm.tags.length > 0) {
    // Pure covering-index scan via idx_devices_user_snapshot: zero table lookups or blob reads on 304.
    const metaRows = await env.DB.prepare(
      'SELECT device_id, seq, last_seen FROM devices WHERE user_id = ? ORDER BY created_at ASC, device_id ASC',
    )
      .bind(session.userId)
      .all<SnapshotEtagRow>()

    const { maxSeq, etag } = buildSnapshotETag(metaRows.results || [], now)
    if (matchesIfNoneMatch(inm, etag) && since >= maxSeq) {
      return { status: 304, etag }
    }
  }

  // Single indexed scan in idx_devices_user_snapshot order (no temp B-tree sort, N base rows instead of N + K),
  // suppressing unchanged avatar/meta_json/state_json blobs on the wire via CASE WHEN.
  const rows = await env.DB.prepare(
    `SELECT device_id, name,
            CASE WHEN meta_seq > ?2 OR ?2 = 0 THEN avatar ELSE '' END AS avatar,
            os, version, meta_hash,
            CASE WHEN meta_seq > ?2 OR ?2 = 0 THEN meta_json ELSE '' END AS meta_json,
            meta_seq, state_hash,
            CASE WHEN state_seq > ?2 OR ?2 = 0 THEN state_json ELSE '' END AS state_json,
            state_seq, seq, last_seen, machine
     FROM devices
     WHERE user_id = ?1
     ORDER BY created_at ASC, device_id ASC`,
  )
    .bind(session.userId, since)
    .all<SnapshotRow>()

  const devices = rows.results || []
  const { maxSeq, etag: freshEtag } = buildSnapshotETag(devices, now)
  const ownMachine = devices.find((row) => row.device_id === session.deviceId)?.machine || ''

  const items = devices.map((row) => {
    const includeMeta = row.meta_seq > since || since === 0
    const includeState = row.state_seq > since || since === 0
    let meta: CompactMeta | undefined
    let state: CompactState | undefined
    if (includeMeta && row.meta_json) {
      try {
        meta = JSON.parse(row.meta_json) as CompactMeta
      } catch {
        meta = undefined
      }
    }
    if (includeState && row.state_json) {
      try {
        state = JSON.parse(row.state_json) as CompactState
      } catch {
        state = undefined
      }
    }
    return {
      id: row.device_id,
      name: row.name,
      // An uploaded avatar can be a 64 KB data URL; it only changes together with meta_seq.
      avatar: includeMeta ? row.avatar : undefined,
      os: row.os,
      version: row.version,
      isCurrent: row.device_id === session.deviceId,
      // Another record this same computer left behind.
      sameMachine: (ownMachine !== '' && row.machine === ownMachine && row.device_id !== session.deviceId) || undefined,
      online: now - row.last_seen <= DEVICE_ONLINE_WINDOW_MS,
      lastSeen: row.last_seen,
      seq: row.seq,
      metaHash: row.meta_hash,
      stateHash: row.state_hash,
      meta,
      state,
    }
  })

  return {
    status: 200,
    etag: freshEtag,
    payload: {
      seq: maxSeq,
      serverTime: now,
      devices: items,
    },
  }
}

/** Layer 3 on-demand Markdown doc pull with ETag / 304 caching. */
export async function handleGetDoc(
  env: Env,
  session: SessionContext,
  deviceId: string,
  monitorId: string,
  ifNoneMatch: string | null,
): Promise<{ status: number; etag?: string; payload?: Record<string, unknown> }> {
  const inm = parseIfNoneMatch(ifNoneMatch)
  // Conditional SQL projection avoids transferring up to 64 KiB markdown blobs on 304 hits in one round-trip.
  const row = await env.DB.prepare(
    `SELECT doc_hash,
            CASE WHEN ?4 = '*' OR ('"' || doc_hash || '"') = ?4 THEN '' ELSE markdown END AS markdown,
            updated_at
     FROM device_docs
     WHERE user_id = ?1 AND device_id = ?2 AND monitor_id = ?3`,
  )
    .bind(session.userId, deviceId, monitorId, inm.sqlMatch)
    .first<{ doc_hash: string; markdown: string; updated_at: number }>()

  if (!row) {
    return { status: 404, payload: { error: { code: 'not_found', message: '该服务暂未同步文档' } } }
  }
  const etag = `"${row.doc_hash}"`
  if (matchesIfNoneMatch(inm, etag)) {
    return { status: 304, etag }
  }
  return {
    status: 200,
    etag,
    payload: {
      deviceId,
      monitorId,
      hash: row.doc_hash,
      markdown: row.markdown,
      updatedAt: row.updated_at,
    },
  }
}

/** Layer 3 on-demand batch job daily records pull with ETag / 304 caching. */
export async function handleGetJob(
  env: Env,
  session: SessionContext,
  deviceId: string,
  monitorId: string,
  ifNoneMatch: string | null,
): Promise<{ status: number; etag?: string; payload?: Record<string, unknown> }> {
  const inm = parseIfNoneMatch(ifNoneMatch)
  // Conditional SQL projection avoids transferring up to 512 KiB job payloads on 304 hits in one round-trip.
  const row = await env.DB.prepare(
    `SELECT job_hash,
            CASE WHEN ?4 = '*' OR ('"' || job_hash || '"') = ?4 THEN '' ELSE payload_json END AS payload_json,
            updated_at
     FROM device_jobs
     WHERE user_id = ?1 AND device_id = ?2 AND monitor_id = ?3`,
  )
    .bind(session.userId, deviceId, monitorId, inm.sqlMatch)
    .first<{ job_hash: string; payload_json: string; updated_at: number }>()

  if (!row) {
    return { status: 404, payload: { error: { code: 'not_found', message: '该批处理任务暂未同步每日记录' } } }
  }
  const etag = `"${row.job_hash}"`
  if (matchesIfNoneMatch(inm, etag)) {
    return { status: 304, etag }
  }
  let payload: unknown = null
  try {
    payload = JSON.parse(row.payload_json)
  } catch {
    return { status: 500, payload: { error: { code: 'corrupt_job_payload', message: '云端任务记录格式损坏' } } }
  }
  return {
    status: 200,
    etag,
    payload: {
      deviceId,
      monitorId,
      hash: row.job_hash,
      payload,
      updatedAt: row.updated_at,
    },
  }
}

/**
 * The calling device carries on as `targetId`, a record it left behind: the old ID keeps its place (other devices
 * refer to it), takes over the caller's data and session, and the caller's own record goes away.
 */
export async function handleMergeDevice(
  env: Env,
  session: SessionContext,
  targetId: string,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  if (targetId === session.deviceId) {
    return { status: 400, payload: { error: { code: 'same_device', message: '这就是本机的设备记录，不用合并' } } }
  }
  const rows = await env.DB.prepare('SELECT * FROM devices WHERE user_id = ? AND device_id IN (?, ?)')
    .bind(session.userId, targetId, session.deviceId)
    .all<DeviceRow>()
  const target = rows.results.find((row) => row.device_id === targetId)
  const own = rows.results.find((row) => row.device_id === session.deviceId)
  if (!own) {
    return { status: 404, payload: { error: { code: 'device_unbound', message: '该设备已被移除，请重新登录' } } }
  }
  if (!target) {
    return { status: 404, payload: { error: { code: 'device_not_found', message: '账号下没有这台设备' } } }
  }
  if (now - target.last_seen <= DEVICE_ONLINE_WINDOW_MS) {
    return {
      status: 409,
      payload: { error: { code: 'device_online', message: '这台设备还在线，是另一台电脑，不能合并到本机' } },
    }
  }
  const seq = await nextUserSeq(env.DB, session.userId)
  const user = session.userId
  // One batch is one transaction: a half-done merge would leave the session without a device.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE devices
       SET name = ?, avatar = ?, os = ?, version = ?, machine = ?,
           meta_hash = ?, meta_json = ?, meta_seq = ?,
           state_hash = ?, state_json = ?, state_seq = ?,
           seq = ?, last_seen = ?, updated_at = ?
       WHERE user_id = ? AND device_id = ?`,
    ).bind(
      own.name,
      own.avatar,
      own.os,
      own.version,
      own.machine,
      own.meta_hash,
      own.meta_json,
      seq,
      own.state_hash,
      own.state_json,
      seq,
      seq,
      now,
      now,
      user,
      targetId,
    ),
    env.DB.prepare('DELETE FROM device_docs WHERE user_id = ? AND device_id = ?').bind(user, targetId),
    env.DB.prepare('DELETE FROM device_jobs WHERE user_id = ? AND device_id = ?').bind(user, targetId),
    env.DB.prepare('UPDATE device_docs SET device_id = ? WHERE user_id = ? AND device_id = ?').bind(
      targetId,
      user,
      session.deviceId,
    ),
    env.DB.prepare('UPDATE device_jobs SET device_id = ? WHERE user_id = ? AND device_id = ?').bind(
      targetId,
      user,
      session.deviceId,
    ),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND device_id = ?').bind(user, targetId),
    env.DB.prepare('UPDATE sessions SET device_id = ? WHERE user_id = ? AND device_id = ?').bind(
      targetId,
      user,
      session.deviceId,
    ),
    env.DB.prepare('DELETE FROM devices WHERE user_id = ? AND device_id = ?').bind(user, session.deviceId),
  ])
  return { status: 200, payload: { ok: true, id: targetId } }
}
