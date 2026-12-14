/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { randomHex } from './crypto.ts'
import { DEVICE_ONLINE_WINDOW_MS } from './sync.ts'
import type { SessionContext } from './sync.ts'
import type { CompactState, Env } from './types.ts'

const JOB_TTL_MS = 25 * 60 * 1000
const JOB_CLAIM_TIMEOUT_MS = 45 * 1000
const JOB_HEARTBEAT_STALE_MS = 120 * 1000
const MAX_ACTIVE_JOBS_PER_USER = 5
const MAX_REQUEST_BYTES = 128 * 1024
const MAX_EVENT_BYTES = 128 * 1024
const MAX_EVENTS_PER_PUSH = 64
const MAX_EVENTS_PER_READ = 128

const TERMINAL_STATUSES = new Set(['done', 'error', 'cancelled'])
const EVENT_NAME_RE = /^[a-z0-9_.-]{1,32}$/

interface AssistantJobRow {
  id: string
  user_id: string
  from_device_id: string
  target_device_id: string
  status: string
  request_json: string
  cancel_requested: number
  last_seq: number
  error_msg: string
  created_at: number
  updated_at: number
  expires_at: number
}

interface AssistantEventRow {
  seq: number
  event: string
  data_json: string
}

interface AssistantApprovalRow {
  approval_id: string
  approved: number
  scope: string
  decided_at: number
}

export interface CreateAssistantJobRequest {
  targetDeviceId?: string
  input?: unknown
}

export interface PushAssistantEventsRequest {
  events?: { seq?: number; event?: string; data?: unknown }[]
  status?: string
  error?: string
}

export interface ApproveAssistantJobRequest {
  approvalId?: string
  approved?: boolean
  scope?: string
}

function clampString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed
}

function parseJSONSafe(raw: string): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function handleCreateAssistantJob(
  env: Env,
  session: SessionContext,
  body: CreateAssistantJobRequest,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const targetDeviceId = clampString(body?.targetDeviceId, 80)
  if (!targetDeviceId) {
    return { status: 400, payload: { error: { code: 'invalid_target', message: '请指定目标设备' } } }
  }
  if (!body || body.input == null || typeof body.input !== 'object' || Array.isArray(body.input)) {
    return { status: 400, payload: { error: { code: 'invalid_input', message: '请求参数格式无效' } } }
  }
  const requestJSON = JSON.stringify(body.input)
  if (requestJSON.length > MAX_REQUEST_BYTES) {
    return { status: 413, payload: { error: { code: 'payload_too_large', message: '对话上下文超过远端传输上限' } } }
  }

  // Prune expired relay rows opportunistically so D1 stays lean.
  await env.DB.prepare('DELETE FROM assistant_jobs WHERE expires_at <= ?').bind(now).run()

  const device = await env.DB.prepare(
    'SELECT device_id, name, last_seen, state_json FROM devices WHERE user_id = ? AND device_id = ?',
  )
    .bind(session.userId, targetDeviceId)
    .first<{ device_id: string; name: string; last_seen: number; state_json: string }>()

  if (!device) {
    return { status: 404, payload: { error: { code: 'device_not_found', message: '账号下没有这台设备' } } }
  }
  if (now - device.last_seen > DEVICE_ONLINE_WINDOW_MS) {
    return { status: 409, payload: { error: { code: 'target_offline', message: '目标设备当前离线，无法执行远端波西米亚' } } }
  }

  const parsedState = parseJSONSafe(device.state_json) as CompactState | null
  const cap = parsedState?.as
  if (!cap || !cap.ready || !cap.rpc) {
    return {
      status: 409,
      payload: {
        error: {
          code: 'target_not_ready',
          message: '目标设备尚未接入本机 Codex CLI 或 lgmon 版本不支持远端执行，请先在该设备上接入并升级',
        },
      },
    }
  }

  const active = await env.DB.prepare(
    `SELECT COUNT(*) AS cnt FROM assistant_jobs
     WHERE user_id = ? AND status IN ('queued', 'running') AND expires_at > ?`,
  )
    .bind(session.userId, now)
    .first<{ cnt: number }>()

  if ((active?.cnt ?? 0) >= MAX_ACTIVE_JOBS_PER_USER) {
    return {
      status: 429,
      payload: { error: { code: 'too_many_jobs', message: '当前有太多远端波西米亚任务正在运行，请稍后再试' } },
    }
  }

  const jobId = 'ajob_' + randomHex(12)
  await env.DB.prepare(
    `INSERT INTO assistant_jobs
       (id, user_id, from_device_id, target_device_id, status, request_json, cancel_requested, last_seq, error_msg, created_at, updated_at, expires_at)
     VALUES (?, ?, ?, ?, 'queued', ?, 0, 0, '', ?, ?, ?)`,
  )
    .bind(jobId, session.userId, session.deviceId, targetDeviceId, requestJSON, now, now, now + JOB_TTL_MS)
    .run()

  return {
    status: 200,
    payload: {
      jobId,
      status: 'queued',
      targetDeviceId,
      targetName: device.name,
    },
  }
}

export async function handlePollAssistantJobs(
  env: Env,
  session: SessionContext,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  // Read-only indexed query so idle target devices incur zero D1 writes.
  const rows = await env.DB.prepare(
    `SELECT id, from_device_id, request_json, created_at
     FROM assistant_jobs
     WHERE user_id = ? AND target_device_id = ? AND status = 'queued' AND expires_at > ?
     ORDER BY created_at ASC LIMIT 3`,
  )
    .bind(session.userId, session.deviceId, now)
    .all<{ id: string; from_device_id: string; request_json: string; created_at: number }>()

  const jobs = (rows.results || []).map((row) => ({
    id: row.id,
    fromDeviceId: row.from_device_id,
    input: parseJSONSafe(row.request_json),
    createdAt: row.created_at,
  }))
  return { status: 200, payload: { jobs } }
}

export async function handleClaimAssistantJob(
  env: Env,
  session: SessionContext,
  jobId: string,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const id = clampString(jobId, 80)
  if (!id) {
    return { status: 400, payload: { error: { code: 'invalid_job', message: '任务 ID 无效' } } }
  }
  const updated = await env.DB.prepare(
    `UPDATE assistant_jobs
     SET status = 'running', updated_at = ?
     WHERE id = ? AND user_id = ? AND target_device_id = ? AND status = 'queued' AND expires_at > ?`,
  )
    .bind(now, id, session.userId, session.deviceId, now)
    .run()

  if ((updated.meta?.changes ?? 0) !== 1) {
    const existing = await env.DB.prepare(
      'SELECT status, cancel_requested FROM assistant_jobs WHERE id = ? AND user_id = ? AND target_device_id = ?',
    )
      .bind(id, session.userId, session.deviceId)
      .first<{ status: string; cancel_requested: number }>()
    if (!existing) {
      return { status: 404, payload: { error: { code: 'job_not_found', message: '远端任务不存在或已过期' } } }
    }
    return {
      status: 409,
      payload: {
        error: { code: 'already_claimed', message: '任务已被其他执行器领取或已取消' },
        status: existing.status,
      },
    }
  }

  const job = await env.DB.prepare('SELECT * FROM assistant_jobs WHERE id = ?').bind(id).first<AssistantJobRow>()
  if (!job) {
    return { status: 404, payload: { error: { code: 'job_not_found', message: '远端任务不存在' } } }
  }
  return {
    status: 200,
    payload: {
      ok: true,
      jobId: job.id,
      fromDeviceId: job.from_device_id,
      input: parseJSONSafe(job.request_json),
      cancelRequested: job.cancel_requested !== 0,
    },
  }
}

export async function handlePushAssistantEvents(
  env: Env,
  session: SessionContext,
  jobId: string,
  body: PushAssistantEventsRequest,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const id = clampString(jobId, 80)
  const job = await env.DB.prepare(
    `SELECT id, user_id, from_device_id, target_device_id, status, cancel_requested, last_seq, error_msg, created_at, updated_at, expires_at
     FROM assistant_jobs WHERE id = ? AND user_id = ? AND target_device_id = ?`,
  )
    .bind(id, session.userId, session.deviceId)
    .first<Omit<AssistantJobRow, 'request_json'>>()

  if (!job) {
    return { status: 404, payload: { error: { code: 'job_not_found', message: '远端任务不存在或无权上报' } } }
  }

  const approvalsRes = await env.DB.prepare(
    'SELECT approval_id, approved, scope, decided_at FROM assistant_job_approvals WHERE job_id = ? ORDER BY decided_at ASC',
  )
    .bind(job.id)
    .all<AssistantApprovalRow>()
  const approvals = (approvalsRes.results || []).map((row) => ({
    approvalId: row.approval_id,
    approved: row.approved !== 0,
    scope: row.scope,
    decidedAt: row.decided_at,
  }))

  if (TERMINAL_STATUSES.has(job.status)) {
    return {
      status: 200,
      payload: {
        ok: true,
        status: job.status,
        lastSeq: job.last_seq,
        cancelRequested: job.cancel_requested !== 0,
        approvals,
      },
    }
  }

  const incoming = Array.isArray(body?.events) ? body.events : []
  if (incoming.length > MAX_EVENTS_PER_PUSH) {
    return { status: 400, payload: { error: { code: 'too_many_events', message: '单次上报事件过多' } } }
  }

  let nextSeq = job.last_seq
  const stmts: D1PreparedStatement[] = []
  for (const item of incoming) {
    const seq = typeof item?.seq === 'number' && Number.isInteger(item.seq) && item.seq > 0 ? item.seq : 0
    const event = typeof item?.event === 'string' ? item.event.trim() : ''
    if (!seq || !EVENT_NAME_RE.test(event)) {
      return { status: 400, payload: { error: { code: 'invalid_event', message: '事件格式无效' } } }
    }
    const dataJSON = JSON.stringify(item.data ?? {})
    if (dataJSON.length > MAX_EVENT_BYTES) {
      return { status: 413, payload: { error: { code: 'event_too_large', message: '单条事件超过体积上限' } } }
    }
    if (seq > nextSeq) nextSeq = seq
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO assistant_job_events (job_id, seq, event, data_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(job.id, seq, event, dataJSON, now),
    )
  }

  let nextStatus = job.status
  let nextError = job.error_msg
  if (typeof body?.status === 'string' && TERMINAL_STATUSES.has(body.status)) {
    nextStatus = body.status
    if (typeof body.error === 'string' && body.error.trim()) {
      nextError = clampString(body.error, 1000)
    }
  }

  stmts.push(
    env.DB.prepare(
      `UPDATE assistant_jobs
       SET last_seq = MAX(last_seq, ?),
           status = CASE WHEN status IN ('done', 'error', 'cancelled') THEN status ELSE ? END,
           error_msg = CASE WHEN status IN ('done', 'error', 'cancelled') THEN error_msg ELSE ? END,
           updated_at = ?
       WHERE id = ?`,
    ).bind(
      nextSeq,
      nextStatus,
      nextError,
      now,
      job.id,
    ),
  )

  await env.DB.batch(stmts)

  return {
    status: 200,
    payload: {
      ok: true,
      status: nextStatus,
      lastSeq: nextSeq,
      cancelRequested: job.cancel_requested !== 0,
      approvals,
    },
  }
}

export async function handleGetAssistantEvents(
  env: Env,
  session: SessionContext,
  jobId: string,
  afterSeq: number,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const id = clampString(jobId, 80)
  const job = await env.DB.prepare(
    `SELECT id, user_id, from_device_id, target_device_id, status, cancel_requested, last_seq, error_msg, created_at, updated_at, expires_at
     FROM assistant_jobs WHERE id = ? AND user_id = ?`,
  )
    .bind(id, session.userId)
    .first<Omit<AssistantJobRow, 'request_json'>>()

  if (!job) {
    return { status: 404, payload: { error: { code: 'job_not_found', message: '远端任务不存在或已过期' } } }
  }

  let status = job.status
  let errorMsg = job.error_msg

  if (!TERMINAL_STATUSES.has(status)) {
    if (job.expires_at <= now) {
      status = 'error'
      errorMsg = '远端任务已超时'
    } else if (status === 'queued' && now - job.created_at > JOB_CLAIM_TIMEOUT_MS) {
      status = 'error'
      errorMsg = '目标设备长时间未领取任务，请检查远端 lgmon 是否在线并已更新'
    } else if (status === 'running' && now - job.updated_at > JOB_HEARTBEAT_STALE_MS) {
      status = 'error'
      errorMsg = '远端设备心跳中断，连接已断开'
    }
    if (status !== job.status) {
      const updated = await env.DB.prepare(
        `UPDATE assistant_jobs
         SET status = ?, error_msg = ?, updated_at = ?
         WHERE id = ? AND status NOT IN ('done', 'error', 'cancelled')`,
      )
        .bind(status, errorMsg, now, job.id)
        .run()
      if ((updated.meta?.changes ?? 0) === 0) {
        // Re-read authoritative status if the worker completed the job concurrently.
        const fresh = await env.DB.prepare('SELECT status, error_msg FROM assistant_jobs WHERE id = ?')
          .bind(job.id)
          .first<{ status: string; error_msg: string }>()
        if (fresh) {
          status = fresh.status
          errorMsg = fresh.error_msg
        }
      }
    }
  }

  const rows = await env.DB.prepare(
    `SELECT seq, event, data_json
     FROM assistant_job_events
     WHERE job_id = ? AND seq > ?
     ORDER BY seq ASC LIMIT ?`,
  )
    .bind(job.id, afterSeq, MAX_EVENTS_PER_READ)
    .all<AssistantEventRow>()

  const events = (rows.results || []).map((row) => ({
    seq: row.seq,
    event: row.event,
    data: parseJSONSafe(row.data_json),
  }))

  return {
    status: 200,
    payload: {
      jobId: job.id,
      status,
      error: errorMsg || undefined,
      lastSeq: job.last_seq,
      cancelRequested: job.cancel_requested !== 0,
      events,
    },
  }
}

export async function handleApproveAssistantJob(
  env: Env,
  session: SessionContext,
  jobId: string,
  body: ApproveAssistantJobRequest,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const id = clampString(jobId, 80)
  const approvalId = clampString(body?.approvalId, 128)
  if (!approvalId || typeof body?.approved !== 'boolean') {
    return { status: 400, payload: { error: { code: 'invalid_approval', message: '缺少有效的确认参数' } } }
  }
  const rawScope = clampString(body?.scope, 16)
  const scope = rawScope === 'once' || rawScope === 'session' ? rawScope : ''

  const job = await env.DB.prepare('SELECT id, status FROM assistant_jobs WHERE id = ? AND user_id = ?')
    .bind(id, session.userId)
    .first<{ id: string; status: string }>()
  if (!job) {
    return { status: 404, payload: { error: { code: 'job_not_found', message: '远端任务不存在或已结束' } } }
  }

  await env.DB.prepare(
    `INSERT INTO assistant_job_approvals (job_id, approval_id, approved, scope, decided_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(job_id, approval_id)
     DO UPDATE SET approved = excluded.approved, scope = excluded.scope, decided_at = excluded.decided_at`,
  )
    .bind(job.id, approvalId, body.approved ? 1 : 0, scope, now)
    .run()

  return { status: 200, payload: { ok: true } }
}

export async function handleCancelAssistantJob(
  env: Env,
  session: SessionContext,
  jobId: string,
  now: number,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const id = clampString(jobId, 80)
  const job = await env.DB.prepare('SELECT id, status FROM assistant_jobs WHERE id = ? AND user_id = ?')
    .bind(id, session.userId)
    .first<{ id: string; status: string }>()
  if (!job) {
    return { status: 404, payload: { error: { code: 'job_not_found', message: '远端任务不存在' } } }
  }

  if (TERMINAL_STATUSES.has(job.status)) {
    return { status: 200, payload: { ok: true, status: job.status, cancelRequested: true } }
  }

  const nextStatus = job.status === 'queued' ? 'cancelled' : job.status
  await env.DB.prepare(
    'UPDATE assistant_jobs SET cancel_requested = 1, status = ?, updated_at = ? WHERE id = ?',
  )
    .bind(nextStatus, now, job.id)
    .run()

  return { status: 200, payload: { ok: true, status: nextStatus, cancelRequested: true } }
}

export async function cancelAssistantJobsForDevice(
  db: D1Database,
  userId: string,
  deviceId: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE assistant_jobs
       SET cancel_requested = 1, status = 'cancelled', error_msg = '目标设备已解绑', updated_at = ?
       WHERE user_id = ? AND target_device_id = ? AND status IN ('queued', 'running')`,
    )
    .bind(now, userId, deviceId)
    .run()
}
