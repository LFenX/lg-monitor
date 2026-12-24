/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

// Runs the real worker against a node:sqlite stand-in for D1: node --test test/worker.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { beforeEach, test } from 'node:test'
import { openLocalD1 } from '../dev/d1.ts'
import type { LocalD1 } from '../dev/d1.ts'
import { handleRequest } from '../src/index.ts'
import type { MailContext } from '../src/mail-templates.ts'

let db: LocalD1
let clock: number
let mail: MailContext[]
let registered: Set<string>

beforeEach(() => {
  db = openLocalD1()
  clock = 1_795_350_000_000
  mail = []
  registered = new Set()
})

function env() {
  // The stand-in implements only the D1 calls the worker uses.
  return { DB: db as unknown as D1Database }
}

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const init: RequestInit = { method, headers: { ...headers } }
  if (body instanceof Uint8Array) {
    init.body = body as Uint8Array<ArrayBuffer>
  } else if (body !== undefined) {
    init.body = JSON.stringify(body)
    ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
  }
  const res = await handleRequest(new Request('https://sync.test' + path, init), env(), {
    now: () => clock,
    mail: {
      sendOTP: async (ctx: MailContext) => {
        mail.push(ctx)
      },
    },
  })
  const text = res.status === 304 ? '' : await res.text()
  return { status: res.status, etag: res.headers.get('ETag') || '', json: text ? JSON.parse(text) : undefined }
}

const auth = (token: string) => ({ Authorization: 'Bearer ' + token })

// Registers the address the first time it is used and signs in with a login code after that.
async function signIn(email: string, deviceId: string, name = deviceId, avatar = '') {
  const first = !registered.has(email)
  const purpose = first ? 'register' : 'login'
  const sent = await call('POST', '/v1/auth/otp/request', { email, purpose })
  assert.equal(sent.status, 200, JSON.stringify(sent.json))
  const code = mail.at(-1)!.code
  const device = { id: deviceId, name, avatar, os: 'windows', version: '0.17.0' }
  const verified = await call('POST', first ? '/v1/auth/register' : '/v1/auth/otp/verify', { email, code, device })
  assert.equal(verified.status, 200, JSON.stringify(verified.json))
  registered.add(email)
  clock += 61_000 // past the per-email resend cooldown
  return verified.json.token as string
}

function meta(monitors: { id: string; n: string; dh?: string }[]) {
  return { boards: [{ id: 'main', name: '核心', m: monitors.map((m) => m.id) }], monitors }
}

function state(s: number, ts = clock) {
  return { ts, m: { api: { s, u: 10000, l: 12 } } }
}

test('a new address registers first; signing in is for registered accounts only', async () => {
  const notYet = await call('POST', '/v1/auth/otp/request', { email: 'User@Example.com ', purpose: 'login' })
  assert.equal(notYet.status, 404)
  assert.equal(notYet.json.error.code, 'account_not_found')
  assert.equal(mail.length, 0, 'no mail goes out for an address that cannot sign in')

  const sent = await call('POST', '/v1/auth/otp/request', { email: 'User@Example.com ', purpose: 'register', lang: 'en' })
  assert.equal(sent.status, 200)
  assert.equal(mail.length, 1)
  assert.equal(mail[0].email, 'user@example.com')
  assert.equal(mail[0].purpose, 'register')
  assert.equal(mail[0].lang, 'en')
  assert.match(mail[0].code, /^\d{6}$/)

  const again = await call('POST', '/v1/auth/otp/request', { email: 'user@example.com', purpose: 'register' })
  assert.equal(again.status, 429, 'a second code inside the cooldown is refused')

  const device = { id: 'dev-a', name: '公司主机' }
  const wrongCode = mail[0].code === '000000' ? '111111' : '000000'
  const wrong = await call('POST', '/v1/auth/register', { email: 'user@example.com', code: wrongCode, device })
  assert.equal(wrong.status, 401)
  const viaLogin = await call('POST', '/v1/auth/otp/verify', { email: 'user@example.com', code: mail[0].code, device })
  assert.equal(viaLogin.status, 400, 'a register code does not work as a login code')

  const ok = await call('POST', '/v1/auth/register', {
    email: 'user@example.com',
    code: mail[0].code,
    password: 'Correct-Horse-1',
    device,
  })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.match(ok.json.token, /^lgs_/)
  assert.equal(ok.json.user.hasPassword, true, 'the optional password is set at registration')
  assert.equal(ok.json.registered, true)

  const reused = await call('POST', '/v1/auth/register', { email: 'user@example.com', code: mail[0].code, device })
  assert.equal(reused.status, 400, 'a used code cannot register twice')

  clock += 61_000
  const twice = await call('POST', '/v1/auth/otp/request', { email: 'user@example.com', purpose: 'register' })
  assert.equal(twice.status, 409)
  assert.equal(twice.json.error.code, 'account_exists')

  const login = await call('POST', '/v1/auth/otp/request', {
    email: 'user@example.com',
    purpose: 'login',
    deviceName: '家里电脑',
    os: 'windows',
  })
  assert.equal(login.status, 200)
  assert.equal(mail[1].purpose, 'login')
  assert.equal(mail[1].lang, 'zh', 'Chinese unless the client asks for English')
  assert.equal(mail[1].deviceName, '家里电脑', 'the login mail names the computer asking')
  const home = await call('POST', '/v1/auth/otp/verify', {
    email: 'user@example.com',
    code: mail[1].code,
    device: { id: 'dev-b', name: '家里电脑' },
  })
  assert.equal(home.status, 200)

  const password = await call('POST', '/v1/auth/login', {
    email: 'user@example.com',
    password: 'Correct-Horse-1',
    device: { id: 'dev-c', name: '服务器' },
  })
  assert.equal(password.status, 200)

  const me = await call('GET', '/v1/auth/me', undefined, auth(ok.json.token))
  assert.equal(me.json.user.email, 'user@example.com')
  assert.equal(me.json.devicesCount, 3)
})

test('a code that never reached the inbox is not left behind', async () => {
  const res = await handleRequest(
    new Request('https://sync.test/v1/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ email: 'a@b.cn', purpose: 'register' }),
    }),
    env(),
    { now: () => clock, mail: { sendOTP: async () => Promise.reject(new Error('Resend 宕机')) } },
  )
  assert.equal(res.status, 502)
  const left = await db.prepare('SELECT COUNT(*) AS n FROM otp_codes').first<{ n: number }>()
  assert.equal(left?.n, 0)
})

test('password can be set, used to sign in, and reset with an email code', async () => {
  const token = await signIn('pw@example.com', 'dev-a')
  assert.equal((await call('POST', '/v1/auth/password', { newPassword: 'short' }, auth(token))).status, 400)
  assert.equal((await call('POST', '/v1/auth/password', { newPassword: 'Correct-Horse-1' }, auth(token))).status, 200)

  const device = { id: 'dev-b', name: '家里电脑' }
  const bad = await call('POST', '/v1/auth/login', { email: 'pw@example.com', password: 'nope-nope', device })
  assert.equal(bad.status, 401)
  const good = await call('POST', '/v1/auth/login', { email: 'pw@example.com', password: 'Correct-Horse-1', device })
  assert.equal(good.status, 200)
  assert.equal(good.json.user.hasPassword, true)

  await call('POST', '/v1/auth/otp/request', { email: 'pw@example.com', purpose: 'reset' })
  const reset = await call('POST', '/v1/auth/password/reset', {
    email: 'pw@example.com',
    code: mail.at(-1)!.code,
    newPassword: 'Another-Horse-2',
  })
  assert.equal(reset.status, 200)
  const old = await call('POST', '/v1/auth/login', { email: 'pw@example.com', password: 'Correct-Horse-1', device })
  assert.equal(old.status, 401)
})

test('signing in again on a device replaces its session', async () => {
  const first = await signIn('s@example.com', 'dev-a')
  const second = await signIn('s@example.com', 'dev-a')
  assert.equal((await call('GET', '/v1/auth/me', undefined, auth(first))).status, 401)
  assert.equal((await call('GET', '/v1/auth/me', undefined, auth(second))).status, 200)
  const sessions = await db.prepare('SELECT COUNT(*) AS n FROM sessions').first<{ n: number }>()
  assert.equal(sessions?.n, 1)
})

test('push stores only what changed and pull answers 304 until something does', async () => {
  const a = await signIn('sync@example.com', 'dev-a', '公司主机', 'data:image/png;base64,' + 'A'.repeat(4000))
  const b = await signIn('sync@example.com', 'dev-b', '家里电脑')

  const empty = await call('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's1' }, auth(a))
  assert.equal(empty.json.needMeta, true, 'a device the server knows nothing about is asked for its meta')

  const full = await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'm1', stateHash: 's1', meta: meta([{ id: 'api', n: '接口' }]), state: state(1) },
    auth(a),
  )
  assert.equal(full.status, 200)
  assert.equal(full.json.needMeta, false)
  const seq = full.json.seq as number

  const beat = await call('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's1' }, auth(a))
  assert.equal(beat.json.seq, seq, 'a heartbeat does not advance the sequence')

  const snap = await call('GET', '/v1/sync/snapshot?since=0', undefined, auth(b))
  const peer = snap.json.devices.find((d: { id: string }) => d.id === 'dev-a')
  assert.equal(peer.meta.monitors[0].n, '接口')
  assert.equal(peer.state.m.api.s, 1)
  assert.ok(peer.avatar.startsWith('data:image/png'), 'the first pull carries the avatar')

  const same = await call('GET', '/v1/sync/snapshot?since=' + snap.json.seq, undefined, {
    ...auth(b),
    'If-None-Match': snap.etag,
  })
  assert.equal(same.status, 304)

  await call('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's2', state: state(2) }, auth(a))
  const delta = await call('GET', '/v1/sync/snapshot?since=' + snap.json.seq, undefined, {
    ...auth(b),
    'If-None-Match': snap.etag,
  })
  assert.equal(delta.status, 200)
  const changed = delta.json.devices.find((d: { id: string }) => d.id === 'dev-a')
  assert.equal(changed.state.m.api.s, 2)
  assert.equal(changed.meta, undefined, 'unchanged meta is not sent again')
  assert.equal(changed.avatar, undefined, 'nor is the avatar that travels with it')
})

test('the sequence never goes back when the newest device is unbound', async () => {
  const a = await signIn('seq@example.com', 'dev-a')
  const b = await signIn('seq@example.com', 'dev-b')
  const c = await signIn('seq@example.com', 'dev-c')
  await call('POST', '/v1/sync/push', { metaHash: 'ma', stateHash: 'sa', meta: meta([{ id: 'api', n: 'A' }]), state: state(1) }, auth(a))
  const newest = await call('POST', '/v1/sync/push', { metaHash: 'mb', stateHash: 'sb', meta: meta([{ id: 'api', n: 'B' }]), state: state(1) }, auth(b))
  const seen = (await call('GET', '/v1/sync/snapshot?since=0', undefined, auth(c))).json.seq
  assert.equal(seen, newest.json.seq)

  assert.equal((await call('DELETE', '/v1/devices/dev-b', undefined, auth(c))).status, 200)
  const after = await call('POST', '/v1/sync/push', { metaHash: 'ma', stateHash: 'sa2', state: state(2) }, auth(a))
  assert.ok(after.json.seq > seen, `seq ${after.json.seq} must pass what clients already saw (${seen})`)

  const pulled = await call('GET', '/v1/sync/snapshot?since=' + seen, undefined, auth(c))
  const devA = pulled.json.devices.find((d: { id: string }) => d.id === 'dev-a')
  assert.equal(devA.state.m.api.s, 2, 'the change made after the unbind still reaches the other device')
  assert.equal(pulled.json.devices.some((d: { id: string }) => d.id === 'dev-b'), false)
  assert.equal((await call('POST', '/v1/sync/push', { metaHash: 'mb' }, auth(b))).status, 401, 'the unbound device is signed out')
})

test('docs are requested only when their hash changes and served with an ETag', async () => {
  const a = await signIn('doc@example.com', 'dev-a')
  const b = await signIn('doc@example.com', 'dev-b')
  const first = await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'm1', stateHash: 's1', meta: meta([{ id: 'api', n: '接口', dh: 'h1' }]), state: state(1) },
    auth(a),
  )
  assert.deepEqual(first.json.needDocs, ['api'])
  await call('PUT', '/v1/sync/docs', { docs: [{ monitorId: 'api', hash: 'h1', markdown: '# 接口\n部署在 8080' }] }, auth(a))
  const beat = await call('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's1' }, auth(a))
  assert.deepEqual(beat.json.needDocs, [])

  const doc = await call('GET', '/v1/sync/devices/dev-a/docs/api', undefined, auth(b))
  assert.equal(doc.json.markdown, '# 接口\n部署在 8080')
  const cached = await call('GET', '/v1/sync/devices/dev-a/docs/api', undefined, { ...auth(b), 'If-None-Match': doc.etag })
  assert.equal(cached.status, 304)

  const other = await signIn('someone-else@example.com', 'dev-x')
  assert.equal((await call('GET', '/v1/sync/devices/dev-a/docs/api', undefined, auth(other))).status, 404, 'another account cannot read it')
})

test('a gzip body that inflates past the cap is refused', async () => {
  const token = await signIn('zip@example.com', 'dev-a')
  const bomb = gzipSync(Buffer.from('{"metaHash":"' + ' '.repeat(2 * 1024 * 1024) + '"}'))
  assert.ok(bomb.length < 10 * 1024)
  const res = await call('POST', '/v1/sync/push', new Uint8Array(bomb), { ...auth(token), 'Content-Encoding': 'gzip' })
  assert.equal(res.status, 413)

  const small = gzipSync(Buffer.from(JSON.stringify({ metaHash: 'm1', stateHash: 's1' })))
  const ok = await call('POST', '/v1/sync/push', new Uint8Array(small), { ...auth(token), 'Content-Encoding': 'gzip' })
  assert.equal(ok.status, 200)
})

test('signing out with unbind removes the device and its data', async () => {
  const a = await signIn('out@example.com', 'dev-a')
  const b = await signIn('out@example.com', 'dev-b')
  await call('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's1', meta: meta([{ id: 'api', n: '接口', dh: 'h1' }]), state: state(1) }, auth(a))
  await call('PUT', '/v1/sync/docs', { docs: [{ monitorId: 'api', hash: 'h1', markdown: 'x' }] }, auth(a))
  assert.equal((await call('POST', '/v1/auth/logout', { unbindDevice: true }, auth(a))).status, 200)
  assert.equal((await call('GET', '/v1/auth/me', undefined, auth(a))).status, 401)
  const snap = await call('GET', '/v1/sync/snapshot?since=0', undefined, auth(b))
  assert.deepEqual(snap.json.devices.map((d: { id: string }) => d.id), ['dev-b'])
  const docs = await db.prepare('SELECT COUNT(*) AS n FROM device_docs').first<{ n: number }>()
  assert.equal(docs?.n, 0)
})

// Signs in to an existing account; the device is what the computer itself reports.
async function signInAs(email: string, device: Record<string, unknown>, remember?: boolean) {
  const sent = await call('POST', '/v1/auth/otp/request', { email, purpose: 'login' })
  assert.equal(sent.status, 200, JSON.stringify(sent.json))
  const reply = await call('POST', '/v1/auth/otp/verify', { email, code: mail.at(-1)!.code, device, remember })
  assert.equal(reply.status, 200, JSON.stringify(reply.json))
  clock += 61_000
  return reply.json as { token: string; device: { id: string }; binding: string }
}

const devicesOf = async (token: string) =>
  (await call('GET', '/v1/sync/snapshot', undefined, auth(token))).json.devices as {
    id: string
    name: string
    isCurrent: boolean
    sameMachine?: boolean
  }[]

const machineA = 'a'.repeat(32)

test('a computer that lost its device ID gets its record back, others stay apart', async () => {
  const email = 'again@example.com'
  await signIn(email, 'dev-other')
  const first = await signInAs(email, { id: 'dev-1', name: '家里电脑', machine: machineA })
  assert.equal(first.binding, 'new')
  assert.equal((await signInAs(email, { id: 'dev-1', name: '家里电脑', machine: machineA })).binding, 'known')

  clock += 600_000
  const lost = await signInAs(email, { id: 'dev-2', name: '改了名', machine: machineA })
  assert.equal(lost.device.id, 'dev-1', 'the same computer carries on with its first ID')
  assert.equal(lost.binding, 'known')
  assert.deepEqual((await devicesOf(lost.token)).map((d) => d.id).sort(), ['dev-1', 'dev-other'])
  assert.equal((await call('GET', '/v1/auth/me', undefined, auth(first.token))).status, 401, 'the old session ended')

  // Right after a restart the record still counts as online; the same name says it is the same computer.
  const restarted = await signInAs(email, { id: 'dev-3', name: '改了名', machine: machineA })
  assert.equal(restarted.device.id, 'dev-1')
  // A clone of the same image that runs at the same time under another name is another computer.
  const push = await call('POST', '/v1/sync/push', { metaHash: 'm', stateHash: 's' }, auth(restarted.token))
  assert.equal(push.status, 200)
  const clone = await signInAs(email, { id: 'dev-clone', name: '克隆机', machine: machineA })
  assert.equal(clone.device.id, 'dev-clone')
  assert.equal(clone.binding, 'new')

  clock += 3_600_000 // past the hourly cap on codes
  const unknown = await signInAs(email, { id: 'dev-4', name: '家里电脑', machine: 'not a hash' })
  assert.equal(unknown.binding, 'new', 'a malformed key matches nothing')
  const elsewhere = await signIn('else@example.com', 'dev-x')
  assert.equal((await devicesOf(elsewhere)).length, 1)
  const apart = await signInAs('else@example.com', { id: 'dev-9', name: '改了名', machine: machineA })
  assert.equal(apart.device.id, 'dev-9', 'another account never hands out this record')
})

test('a push records the machine, and a duplicate can be merged back into the earlier record', async () => {
  const email = 'merge@example.com'
  const old = await signIn(email, 'dev-old', '家里电脑')
  await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'm0', stateHash: 's0', meta: meta([{ id: 'gone', n: '旧', dh: 'h0' }]), state: state(1) },
    auth(old),
  )
  await call('PUT', '/v1/sync/docs', { docs: [{ monitorId: 'gone', hash: 'h0', markdown: '旧文档' }] }, auth(old))
  clock += 600_000
  const now = await signInAs(email, { id: 'dev-new', name: '家里电脑' })
  assert.equal(now.binding, 'new', 'the old record predates machine keys')
  await call(
    'POST',
    '/v1/sync/push',
    {
      metaHash: 'm1',
      stateHash: 's1',
      meta: meta([{ id: 'api', n: '接口', dh: 'h1' }]),
      state: state(1),
      device: { name: '家里电脑', machine: machineA },
    },
    auth(now.token),
  )
  await call('PUT', '/v1/sync/docs', { docs: [{ monitorId: 'api', hash: 'h1', markdown: '新文档' }] }, auth(now.token))
  const row = db.raw.prepare("SELECT machine FROM devices WHERE device_id = 'dev-new'").get() as { machine: string }
  assert.equal(row.machine, machineA)

  const peer = await signIn(email, 'dev-peer')
  const online = await call('POST', '/v1/devices/dev-peer/merge', undefined, auth(now.token))
  assert.equal(online.status, 409, 'a device that is online is another computer')
  assert.equal((await call('POST', '/v1/devices/dev-nope/merge', undefined, auth(now.token))).status, 404)
  assert.equal((await call('POST', '/v1/devices/dev-new/merge', undefined, auth(now.token))).status, 400)

  const before = (await call('GET', '/v1/sync/snapshot', undefined, auth(peer))).json.seq as number
  const merged = await call('POST', '/v1/devices/dev-old/merge', undefined, auth(now.token))
  assert.equal(merged.status, 200, JSON.stringify(merged.json))
  const list = await devicesOf(now.token)
  assert.deepEqual(list.map((d) => d.id).sort(), ['dev-old', 'dev-peer'])
  assert.equal(list.find((d) => d.id === 'dev-old')!.isCurrent, true, 'the session moved along')
  const delta = (await call('GET', '/v1/sync/snapshot?since=' + before, undefined, auth(peer))).json
  assert.equal(delta.devices.find((d: { id: string }) => d.id === 'dev-old').meta.monitors[0].id, 'api')
  const doc = await call('GET', '/v1/sync/devices/dev-old/docs/api', undefined, auth(peer))
  assert.equal(doc.json.markdown, '新文档')
  assert.equal((await call('GET', '/v1/sync/devices/dev-old/docs/gone', undefined, auth(peer))).status, 404)
  assert.equal((await call('GET', '/v1/auth/me', undefined, auth(old))).status, 401, 'the abandoned session is gone')

  clock += 600_000
  const reinstalled = await signInAs(email, { id: 'dev-again', name: '家里电脑', machine: machineA })
  assert.equal(reinstalled.device.id, 'dev-old')
})

test('two records of one computer are pointed out to it only', async () => {
  const email = 'twins@example.com'
  const peer = await signIn(email, 'dev-peer')
  const a = await signInAs(email, { id: 'dev-a', name: 'A' })
  const b = await signInAs(email, { id: 'dev-b', name: 'B' })
  for (const token of [a.token, b.token]) {
    await call('POST', '/v1/sync/push', { metaHash: 'm', device: { machine: machineA } }, auth(token))
  }
  const seen = (await devicesOf(b.token)).filter((d) => d.sameMachine).map((d) => d.id)
  assert.deepEqual(seen, ['dev-a'])
  assert.deepEqual((await devicesOf(peer)).filter((d) => d.sameMachine), [])
})

test('a session in use stays alive; one that is not remembered lapses within days', async () => {
  const email = 'stay@example.com'
  const day = 24 * 60 * 60 * 1000
  const kept = await signIn(email, 'dev-kept')
  const brief = (await signInAs(email, { id: 'dev-brief', name: 'B' }, false)).token
  const alive = async (token: string) => (await call('GET', '/v1/auth/me', undefined, auth(token))).status === 200
  for (let i = 0; i < 30; i++) {
    clock += 6 * day
    assert.equal(await alive(kept), true)
    assert.equal(await alive(brief), true, 'used every six days')
  }
  clock += 8 * day
  assert.equal(await alive(brief), false)
  assert.equal(await alive(kept), true)
  clock += 91 * day
  assert.equal(await alive(kept), false, 'an abandoned session ends')
})

test('batch job daily records upload only on hash change, serve with ETag, isolate per account, and prune on unbind', async () => {
  const a = await signIn('jobs@example.com', 'dev-a')
  const b = await signIn('jobs@example.com', 'dev-b')
  const jobState = {
    ts: clock,
    m: {
      'aics-daily': {
        s: 1,
        u: -1,
        l: -1,
        j: { dt: '2026-11-21', st: 'success', sm: '全部阶段成功' },
        jh: 'jh1',
      },
    },
  }
  const first = await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'm1', stateHash: 's1', meta: meta([{ id: 'aics-daily', n: 'AICS每日上传' }]), state: jobState },
    auth(a),
  )
  assert.deepEqual(first.json.needJobs, ['aics-daily'])

  const payload = {
    job: { id: 'aics-daily', name: 'AICS每日上传', source: 'file', schedule: '按上报的事件判断', stages: [], production: [] },
    days: [{ date: '2026-11-21', status: 'success', summary: '全部阶段成功', enabled: true, attempts: [] }],
  }
  const put = await call(
    'PUT',
    '/v1/sync/jobs',
    { jobs: [{ monitorId: 'aics-daily', hash: 'jh1', payload }] },
    auth(a),
  )
  assert.equal(put.status, 200)
  assert.equal(put.json.saved, 1)

  const beat = await call('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's1' }, auth(a))
  assert.deepEqual(beat.json.needJobs, [])

  const fetched = await call('GET', '/v1/sync/devices/dev-a/jobs/aics-daily', undefined, auth(b))
  assert.equal(fetched.status, 200)
  assert.equal(fetched.json.hash, 'jh1')
  assert.equal(fetched.json.payload.days[0].summary, '全部阶段成功')

  const cached = await call('GET', '/v1/sync/devices/dev-a/jobs/aics-daily', undefined, {
    ...auth(b),
    'If-None-Match': fetched.etag,
  })
  assert.equal(cached.status, 304)

  const other = await signIn('stranger@example.com', 'dev-x')
  assert.equal((await call('GET', '/v1/sync/devices/dev-a/jobs/aics-daily', undefined, auth(other))).status, 404)

  // Unbinding dev-a clears device_jobs too.
  assert.equal((await call('POST', '/v1/auth/logout', { unbindDevice: true }, auth(a))).status, 200)
  const remaining = await db.prepare('SELECT COUNT(*) AS n FROM device_jobs').first<{ n: number }>()
  assert.equal(remaining?.n, 0)
})

test('remote Bohemia relay streams events, forwards approvals and cancel, and isolates accounts', async () => {
  const caller = await signIn('bohemia@example.com', 'dev-caller', '主力 Mac')
  const target = await signIn('bohemia@example.com', 'dev-target', '公司 Win')
  const stranger = await signIn('stranger2@example.com', 'dev-stranger', '陌生人')

  // Reject before target reports Codex ready + rpc.
  const notReady = await call(
    'POST',
    '/v1/assistant/jobs',
    { targetDeviceId: 'dev-target', input: { messages: [{ role: 'user', content: '查服务' }] } },
    auth(caller),
  )
  assert.equal(notReady.status, 409)
  assert.equal(notReady.json.error.code, 'target_not_ready')

  // Target advertises Codex capability in CompactState.
  const readyState = {
    ts: clock,
    m: { api: { s: 1, u: 10000, l: 10 } },
    as: { ready: true, rpc: true, ver: '0.177.1', model: 'gpt-5.3-codex', models: ['gpt-5.3-codex'], sb: 'workspace-write', ef: 'medium' },
  }
  const pushed = await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'm1', stateHash: 's1', meta: meta([{ id: 'api', n: '接口' }]), state: readyState },
    auth(target),
  )
  assert.equal(pushed.status, 200)

  // Caller snapshot sees target's advertised assistant cap.
  const snap = await call('GET', '/v1/sync/snapshot?since=0', undefined, auth(caller))
  const targetSnap = snap.json.devices.find((d: { id: string }) => d.id === 'dev-target')
  assert.equal(targetSnap.state.as.ready, true)
  assert.equal(targetSnap.state.as.rpc, true)
  assert.equal(targetSnap.state.as.model, 'gpt-5.3-codex')

  // Create job from caller to target.
  const created = await call(
    'POST',
    '/v1/assistant/jobs',
    { targetDeviceId: 'dev-target', input: { messages: [{ role: 'user', content: '检查所有异常服务' }], model: 'gpt-5.3-codex' } },
    auth(caller),
  )
  assert.equal(created.status, 200, JSON.stringify(created.json))
  const jobId = created.json.jobId as string
  assert.match(jobId, /^ajob_/)

  // Stranger cannot read, approve, cancel, claim, or push to this job.
  assert.equal((await call('GET', `/v1/assistant/jobs/${jobId}/events?after=0`, undefined, auth(stranger))).status, 404)
  assert.equal((await call('POST', `/v1/assistant/jobs/${jobId}/approve`, { approvalId: 'a1', approved: true }, auth(stranger))).status, 404)
  assert.equal((await call('POST', `/v1/assistant/jobs/${jobId}/cancel`, {}, auth(stranger))).status, 404)
  assert.equal((await call('POST', `/v1/assistant/jobs/${jobId}/claim`, {}, auth(stranger))).status, 404)
  // Caller cannot push events on a job targeting dev-target.
  assert.equal((await call('POST', `/v1/assistant/jobs/${jobId}/events`, { events: [] }, auth(caller))).status, 404)

  // Target polls and claims the job; second claim gets 409.
  const polled = await call('GET', '/v1/assistant/jobs/poll', undefined, auth(target))
  assert.equal(polled.status, 200)
  assert.equal(polled.json.jobs.length, 1)
  assert.equal(polled.json.jobs[0].id, jobId)
  assert.equal(polled.json.jobs[0].input.messages[0].content, '检查所有异常服务')

  const claimed = await call('POST', `/v1/assistant/jobs/${jobId}/claim`, {}, auth(target))
  assert.equal(claimed.status, 200)
  assert.equal(claimed.json.cancelRequested, false)
  assert.equal((await call('POST', `/v1/assistant/jobs/${jobId}/claim`, {}, auth(target))).status, 409)

  // Target pushes streaming events including a confirm prompt.
  const push1 = await call(
    'POST',
    '/v1/assistant/jobs/' + jobId + '/events',
    {
      events: [
        { seq: 1, event: 'meta', data: { threadId: 'thr_remote_1', model: 'gpt-5.3-codex' } },
        { seq: 2, event: 'confirm', data: { id: 'appr_1', kind: 'command', command: 'Restart-Service api' } },
      ],
    },
    auth(target),
  )
  assert.equal(push1.status, 200)
  assert.equal(push1.json.lastSeq, 2)
  assert.deepEqual(push1.json.approvals, [])

  // Caller polls events after=0, sees both events, and sends approval.
  const ev1 = await call('GET', `/v1/assistant/jobs/${jobId}/events?after=0`, undefined, auth(caller))
  assert.equal(ev1.status, 200)
  assert.equal(ev1.json.status, 'running')
  assert.equal(ev1.json.events.length, 2)
  assert.equal(ev1.json.events[1].event, 'confirm')

  const approved = await call(
    'POST',
    `/v1/assistant/jobs/${jobId}/approve`,
    { approvalId: 'appr_1', approved: true, scope: 'once' },
    auth(caller),
  )
  assert.equal(approved.status, 200)

  // Target heartbeats and immediately receives the approval decision.
  const beat = await call('POST', `/v1/assistant/jobs/${jobId}/events`, { events: [] }, auth(target))
  assert.equal(beat.status, 200)
  assert.equal(beat.json.approvals.length, 1)
  assert.equal(beat.json.approvals[0].approvalId, 'appr_1')
  assert.equal(beat.json.approvals[0].approved, true)
  assert.equal(beat.json.approvals[0].scope, 'once')

  // Target finishes with text + done.
  const finish = await call(
    'POST',
    `/v1/assistant/jobs/${jobId}/events`,
    {
      events: [
        { seq: 3, event: 'text', data: { delta: '已修复接口服务。' } },
        { seq: 4, event: 'done', data: { threadId: 'thr_remote_1' } },
      ],
      status: 'done',
    },
    auth(target),
  )
  assert.equal(finish.status, 200)
  assert.equal(finish.json.status, 'done')

  const ev2 = await call('GET', `/v1/assistant/jobs/${jobId}/events?after=2`, undefined, auth(caller))
  assert.equal(ev2.json.status, 'done')
  assert.equal(ev2.json.events.length, 2)
  assert.equal(ev2.json.events[0].data.delta, '已修复接口服务。')
})

test('remote Bohemia handles cancellation, offline target, and stale claim timeout', async () => {
  const caller = await signIn('cancel@example.com', 'dev-caller')
  const target = await signIn('cancel@example.com', 'dev-target')
  await call(
    'POST',
    '/v1/sync/push',
    {
      metaHash: 'm1',
      stateHash: 's1',
      meta: meta([{ id: 'api', n: '接口' }]),
      state: { ts: clock, m: { api: { s: 1, u: 10000, l: 10 } }, as: { ready: true, rpc: true } },
    },
    auth(target),
  )

  // Cancel before claim immediately cancels the queued job.
  const j1 = await call('POST', '/v1/assistant/jobs', { targetDeviceId: 'dev-target', input: { messages: [] } }, auth(caller))
  const c1 = await call('POST', `/v1/assistant/jobs/${j1.json.jobId}/cancel`, {}, auth(caller))
  assert.equal(c1.status, 200)
  assert.equal(c1.json.status, 'cancelled')
  assert.equal((await call('GET', '/v1/assistant/jobs/poll', undefined, auth(target))).json.jobs.length, 0)

  // Cancel while running sets cancelRequested so target learns on next push.
  const j2 = await call('POST', '/v1/assistant/jobs', { targetDeviceId: 'dev-target', input: { messages: [] } }, auth(caller))
  assert.equal((await call('POST', `/v1/assistant/jobs/${j2.json.jobId}/claim`, {}, auth(target))).status, 200)
  assert.equal((await call('POST', `/v1/assistant/jobs/${j2.json.jobId}/cancel`, {}, auth(caller))).status, 200)
  const p2 = await call('POST', `/v1/assistant/jobs/${j2.json.jobId}/events`, { events: [] }, auth(target))
  assert.equal(p2.json.cancelRequested, true)

  // Unclaimed job times out cleanly after claim window.
  const j3 = await call('POST', '/v1/assistant/jobs', { targetDeviceId: 'dev-target', input: { messages: [] } }, auth(caller))
  clock += 50_000
  const ev3 = await call('GET', `/v1/assistant/jobs/${j3.json.jobId}/events?after=0`, undefined, auth(caller))
  assert.equal(ev3.json.status, 'error')
  assert.ok(ev3.json.error)

  // Offline target is refused at creation time.
  clock += 200_000
  const offline = await call('POST', '/v1/assistant/jobs', { targetDeviceId: 'dev-target', input: { messages: [] } }, auth(caller))
  assert.equal(offline.status, 409)
  assert.equal(offline.json.error.code, 'target_offline')
})

interface RecordedD1Call {
  op: 'first' | 'all' | 'run' | 'batch'
  sql: string
  args: unknown[]
  statements?: { sql: string; args: unknown[] }[]
  result?: unknown
}

// Wraps LocalD1 so performance tests can assert exact D1 round-trip counts, SQL text, and returned payloads.
function createTrackedDB(target: LocalD1): { db: D1Database; calls: RecordedD1Call[] } {
  const calls: RecordedD1Call[] = []
  const wrapStmt = (stmt: ReturnType<LocalD1['prepare']>, sql: string, args: unknown[] = []) => {
    const wrapped = {
      __inner: stmt,
      __sql: sql,
      __args: args,
      bind(...nextArgs: unknown[]) {
        return wrapStmt(stmt.bind(...nextArgs), sql, nextArgs)
      },
      async first<T>(column?: string): Promise<T | null> {
        const res = await stmt.first<T>(column)
        calls.push({ op: 'first', sql, args, result: res })
        return res
      },
      async all<T>() {
        const res = await stmt.all<T>()
        calls.push({ op: 'all', sql, args, result: res })
        return res
      },
      async run() {
        const res = await stmt.run()
        calls.push({ op: 'run', sql, args, result: res })
        return res
      },
    }
    return wrapped
  }
  const proxy = {
    prepare(sql: string) {
      return wrapStmt(target.prepare(sql), sql)
    },
    async batch(stmts: ReturnType<typeof wrapStmt>[]) {
      const inner = stmts.map((s) => s.__inner)
      const res = await target.batch(inner)
      calls.push({
        op: 'batch',
        sql: 'BATCH',
        args: [],
        statements: stmts.map((s) => ({ sql: s.__sql, args: s.__args })),
        result: res,
      })
      return res
    },
  }
  return { db: proxy as unknown as D1Database, calls }
}

async function callTracked(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const tracked = createTrackedDB(db)
  const init: RequestInit = { method, headers: { ...headers } }
  if (body instanceof Uint8Array) {
    init.body = body as Uint8Array<ArrayBuffer>
  } else if (body !== undefined) {
    init.body = JSON.stringify(body)
    ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
  }
  const res = await handleRequest(
    new Request('https://sync.test' + path, init),
    { DB: tracked.db },
    {
      now: () => clock,
      mail: {
        sendOTP: async (ctx: MailContext) => {
          mail.push(ctx)
        },
      },
    },
  )
  const text = res.status === 304 ? '' : await res.text()
  return {
    status: res.status,
    etag: res.headers.get('ETag') || '',
    json: text ? JSON.parse(text) : undefined,
    calls: tracked.calls,
  }
}

test('authenticate queries sessions directly without JOIN users and cascades on user deletion', async () => {
  const token = await signIn('nojoin@example.com', 'dev-a')
  const snap = await callTracked('GET', '/v1/sync/snapshot?since=0', undefined, auth(token))
  assert.equal(snap.status, 200)
  const authQuery = snap.calls[0]
  assert.equal(authQuery.op, 'first')
  assert.match(authQuery.sql, /FROM sessions/i)
  assert.doesNotMatch(authQuery.sql, /JOIN/i, 'authenticate must not JOIN users')
  assert.doesNotMatch(authQuery.sql, /\busers\b/i)

  const plan = db.raw
    .prepare('EXPLAIN QUERY PLAN ' + authQuery.sql)
    .all(...(authQuery.args as string[])) as { detail: string }[]
  assert.equal(plan.length, 1, 'auth lookup should scan only sessions PK')
  assert.match(plan[0].detail, /SEARCH sessions USING INDEX/i)

  // /v1/auth/me still resolves email from users independently.
  const me = await call('GET', '/v1/auth/me', undefined, auth(token))
  assert.equal(me.status, 200)
  assert.equal(me.json.user.email, 'nojoin@example.com')

  // Deleting the user cascades to sessions so the token is immediately rejected.
  db.raw.prepare('DELETE FROM users WHERE email = ?').run('nojoin@example.com')
  assert.equal((await call('GET', '/v1/auth/me', undefined, auth(token))).status, 401)
  assert.equal((await call('GET', '/v1/sync/snapshot?since=0', undefined, auth(token))).status, 401)
})

test('logout with unbindDevice batches all deletes atomically; plain logout only deletes session', async () => {
  const a = await signIn('batchout@example.com', 'dev-a')
  const b = await signIn('batchout@example.com', 'dev-b')
  const jobState = {
    ts: clock,
    m: { api: { s: 1, u: 10000, l: 10, jh: 'jh1' } },
    as: { ready: true, rpc: true },
  }
  await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'm1', stateHash: 's1', meta: meta([{ id: 'api', n: '接口', dh: 'dh1' }]), state: jobState },
    auth(a),
  )
  await call('PUT', '/v1/sync/docs', { docs: [{ monitorId: 'api', hash: 'dh1', markdown: '# doc' }] }, auth(a))
  await call('PUT', '/v1/sync/jobs', { jobs: [{ monitorId: 'api', hash: 'jh1', payload: { days: [] } }] }, auth(a))
  const created = await call(
    'POST',
    '/v1/assistant/jobs',
    { targetDeviceId: 'dev-a', input: { messages: [{ role: 'user', content: 'ping' }] } },
    auth(b),
  )
  assert.equal(created.status, 200)

  // Plain logout on dev-b should NOT batch or delete the device record.
  const plainOut = await callTracked('POST', '/v1/auth/logout', { unbindDevice: false }, auth(b))
  assert.equal(plainOut.status, 200)
  assert.equal(plainOut.calls.filter((c) => c.op === 'batch').length, 0)
  assert.equal(plainOut.calls.length, 2, 'plain logout = auth + single DELETE session')
  const devBStillThere = db.raw
    .prepare("SELECT COUNT(*) AS n FROM devices WHERE device_id = 'dev-b'")
    .get() as { n: number }
  assert.equal(devBStillThere.n, 1)

  // Unbind logout on dev-a runs auth + cancelAssistantJobs + 1 atomic 4-DELETE batch.
  const unbindOut = await callTracked('POST', '/v1/auth/logout', { unbindDevice: true }, auth(a))
  assert.equal(unbindOut.status, 200)
  assert.equal(unbindOut.calls.length, 3, 'unbind logout = auth + cancelAssistantJobs + 1 batch')
  const batchCall = unbindOut.calls[2]
  assert.equal(batchCall.op, 'batch')
  assert.equal(batchCall.statements?.length, 4)
  const batchSqls = batchCall.statements!.map((s) => s.sql)
  assert.ok(batchSqls.some((s) => /DELETE FROM device_docs/i.test(s)))
  assert.ok(batchSqls.some((s) => /DELETE FROM device_jobs/i.test(s)))
  assert.ok(batchSqls.some((s) => /DELETE FROM sessions/i.test(s)))
  assert.ok(batchSqls.some((s) => /DELETE FROM devices/i.test(s)))

  assert.equal((await call('GET', '/v1/auth/me', undefined, auth(a))).status, 401)
  assert.equal((db.raw.prepare('SELECT COUNT(*) AS n FROM device_docs').get() as { n: number }).n, 0)
  assert.equal((db.raw.prepare('SELECT COUNT(*) AS n FROM device_jobs').get() as { n: number }).n, 0)
  assert.equal(
    (db.raw.prepare("SELECT COUNT(*) AS n FROM devices WHERE device_id = 'dev-a'").get() as { n: number }).n,
    0,
  )
  const cancelledJob = db.raw
    .prepare('SELECT status FROM assistant_jobs WHERE id = ?')
    .get(created.json.jobId as string) as { status: string }
  assert.equal(cancelledJob.status, 'cancelled')
})

test('heartbeat push collapses SELECT and UPDATE last_seen into a single UPDATE RETURNING round-trip', async () => {
  const token = await signIn('hb@example.com', 'dev-a')

  // Fresh device heartbeat (no meta/state stored yet): still 1 single UPDATE RETURNING in handler.
  clock += 10_000
  const freshBeat = await callTracked('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's1' }, auth(token))
  assert.equal(freshBeat.status, 200)
  assert.equal(freshBeat.json.needMeta, true)
  assert.equal(freshBeat.json.needState, true)
  assert.deepEqual(freshBeat.json.needDocs, [])
  assert.deepEqual(freshBeat.json.needJobs, [])
  assert.equal(freshBeat.calls.length, 2, 'auth + single UPDATE RETURNING')
  assert.match(freshBeat.calls[1].sql, /UPDATE devices[\s\S]*SET last_seen = \?[\s\S]*RETURNING/i)

  const full = await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'm1', stateHash: 's1', meta: meta([{ id: 'api', n: '接口' }]), state: state(1) },
    auth(token),
  )
  assert.equal(full.status, 200)
  const seq = full.json.seq as number

  // Steady-state heartbeat: 1 auth + 1 UPDATE RETURNING, no SELECT on devices/docs/jobs.
  clock += 20_000
  const beat = await callTracked('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's1' }, auth(token))
  assert.equal(beat.status, 200)
  assert.equal(beat.json.seq, seq)
  assert.equal(beat.json.needMeta, false)
  assert.equal(beat.json.needState, false)
  assert.deepEqual(beat.json.needDocs, [])
  assert.deepEqual(beat.json.needJobs, [])
  assert.equal(beat.calls.length, 2, 'auth + single UPDATE RETURNING')
  assert.equal(beat.calls[1].op, 'first')
  assert.match(beat.calls[1].sql, /UPDATE devices[\s\S]*SET last_seen = \?[\s\S]*RETURNING/i)

  const persisted = db.raw
    .prepare("SELECT last_seen FROM devices WHERE device_id = 'dev-a'")
    .get() as { last_seen: number }
  assert.equal(persisted.last_seen, clock, 'UPDATE RETURNING persisted last_seen')

  // Unbound device returns 404 device_unbound cleanly from single UPDATE RETURNING.
  db.raw.prepare("DELETE FROM devices WHERE device_id = 'dev-a'").run()
  const gone = await callTracked('POST', '/v1/sync/push', { metaHash: 'm1', stateHash: 's1' }, auth(token))
  assert.equal(gone.status, 404)
  assert.equal(gone.json.error.code, 'device_unbound')
  assert.equal(gone.calls.length, 2)
})

test('partial device pushes only read, diff, and rewrite the changed slice', async () => {
  const bigAvatar = 'data:image/png;base64,' + 'A'.repeat(8192)
  const token = await signIn('partial@example.com', 'dev-a', '主机A', bigAvatar)

  // Initial full push with both doc hash and job hash.
  const initMeta = meta([{ id: 'api', n: '接口', dh: 'dh1' }])
  const initState = {
    ts: clock,
    m: { api: { s: 1, u: 10000, l: 10, jh: 'jh1' } },
  }
  const full = await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'm1', stateHash: 's1', meta: initMeta, state: initState },
    auth(token),
  )
  assert.equal(full.status, 200)
  assert.deepEqual(full.json.needDocs, ['api'])
  assert.deepEqual(full.json.needJobs, ['api'])
  await call('PUT', '/v1/sync/docs', { docs: [{ monitorId: 'api', hash: 'dh1', markdown: '# v1' }] }, auth(token))
  await call('PUT', '/v1/sync/jobs', { jobs: [{ monitorId: 'api', hash: 'jh1', payload: { days: [] } }] }, auth(token))

  const beforeRow = db.raw
    .prepare("SELECT meta_seq, state_seq, meta_hash, meta_json, avatar FROM devices WHERE device_id = 'dev-a'")
    .get() as { meta_seq: number; state_seq: number; meta_hash: string; meta_json: string; avatar: string }

  // 1) State-only push: must NOT select/rewrite avatar or meta_json, and must NOT query device_docs.
  clock += 10_000
  const stateOnly = await callTracked(
    'POST',
    '/v1/sync/push',
    {
      metaHash: 'm1',
      stateHash: 's2',
      state: { ts: clock, m: { api: { s: 2, u: 9500, l: 40, jh: 'jh2' } } },
    },
    auth(token),
  )
  assert.equal(stateOnly.status, 200)
  assert.equal(stateOnly.json.needMeta, false)
  assert.equal(stateOnly.json.needState, false)
  assert.deepEqual(stateOnly.json.needDocs, [])
  assert.deepEqual(stateOnly.json.needJobs, ['api'])

  const stateSelect = stateOnly.calls.find((c) => /FROM devices\b/i.test(c.sql))
  const stateUpdate = stateOnly.calls.find((c) => /UPDATE devices\b/i.test(c.sql))
  assert.ok(stateSelect && stateUpdate)
  assert.doesNotMatch(stateSelect.sql, /\bavatar\b/i, 'state-only push must not select avatar')
  assert.doesNotMatch(stateSelect.sql, /,\s*meta_json\b/i, 'state-only push must not select raw meta_json')
  assert.match(stateSelect.sql, /length\(meta_json\)/i)
  assert.doesNotMatch(stateUpdate.sql, /\bavatar\b/i, 'state-only push must not rewrite avatar')
  assert.doesNotMatch(stateUpdate.sql, /\bmeta_json\b/i, 'state-only push must not rewrite meta_json')
  assert.doesNotMatch(stateUpdate.sql, /\bmeta_hash\b/i)
  assert.doesNotMatch(stateUpdate.sql, /\bmeta_seq\b/i)
  assert.equal(
    stateOnly.calls.some((c) => /device_docs/i.test(c.sql)),
    false,
    'state-only push must not query device_docs',
  )
  assert.equal(
    stateOnly.calls.some((c) => /device_jobs/i.test(c.sql)),
    true,
    'state-only push must still diff device_jobs',
  )

  const afterStateRow = db.raw
    .prepare("SELECT meta_seq, state_seq, meta_hash, meta_json, state_hash, state_json, avatar FROM devices WHERE device_id = 'dev-a'")
    .get() as {
    meta_seq: number
    state_seq: number
    meta_hash: string
    meta_json: string
    state_hash: string
    state_json: string
    avatar: string
  }
  assert.equal(afterStateRow.meta_seq, beforeRow.meta_seq)
  assert.equal(afterStateRow.meta_json, beforeRow.meta_json)
  assert.equal(afterStateRow.avatar, bigAvatar)
  assert.equal(afterStateRow.state_seq, stateOnly.json.seq)

  // 2) Meta-only push (with unchanged avatar in device): must NOT select/rewrite state_json or avatar, and must NOT query device_jobs.
  clock += 10_000
  const metaOnly = await callTracked(
    'POST',
    '/v1/sync/push',
    {
      metaHash: 'm2',
      stateHash: 's2',
      device: { name: '主机A', avatar: bigAvatar, os: 'windows', version: '0.17.0' },
      meta: meta([{ id: 'api', n: '接口V2', dh: 'dh2' }]),
    },
    auth(token),
  )
  assert.equal(metaOnly.status, 200)
  assert.equal(metaOnly.json.needMeta, false)
  assert.equal(metaOnly.json.needState, false)
  assert.deepEqual(metaOnly.json.needDocs, ['api'])
  assert.deepEqual(metaOnly.json.needJobs, [])

  const metaSelect = metaOnly.calls.find((c) => /FROM devices\b/i.test(c.sql))
  const metaUpdate = metaOnly.calls.find((c) => /UPDATE devices\b/i.test(c.sql))
  assert.ok(metaSelect && metaUpdate)
  assert.doesNotMatch(metaSelect.sql, /,\s*state_json\b/i, 'meta-only push must not select raw state_json')
  assert.match(metaSelect.sql, /length\(state_json\)/i)
  assert.doesNotMatch(metaUpdate.sql, /\bstate_json\b/i, 'meta-only push must not rewrite state_json')
  assert.doesNotMatch(metaUpdate.sql, /\bstate_hash\b/i)
  assert.doesNotMatch(metaUpdate.sql, /\bstate_seq\b/i)
  assert.doesNotMatch(metaUpdate.sql, /\bavatar\b/i, 'unchanged avatar must not be rewritten')
  assert.equal(
    metaOnly.calls.some((c) => /device_jobs/i.test(c.sql)),
    false,
    'meta-only push must not query device_jobs',
  )
  assert.equal(
    metaOnly.calls.some((c) => /device_docs/i.test(c.sql)),
    true,
    'meta-only push must still diff device_docs',
  )

  const afterMetaRow = db.raw
    .prepare("SELECT meta_seq, state_seq, state_hash, state_json FROM devices WHERE device_id = 'dev-a'")
    .get() as { meta_seq: number; state_seq: number; state_hash: string; state_json: string }
  assert.equal(afterMetaRow.state_seq, afterStateRow.state_seq)
  assert.equal(afterMetaRow.state_json, afterStateRow.state_json)
  assert.equal(afterMetaRow.meta_seq, metaOnly.json.seq)

  // 3) Validation and mismatched hash signals are preserved on partial pushes.
  const badState = await call('POST', '/v1/sync/push', { stateHash: 's3', state: { ts: clock } }, auth(token))
  assert.equal(badState.status, 400)
  assert.equal(badState.json.error.code, 'invalid_state')

  const badMeta = await call('POST', '/v1/sync/push', { metaHash: 'm3', meta: { boards: 'bad' } }, auth(token))
  assert.equal(badMeta.status, 400)
  assert.equal(badMeta.json.error.code, 'invalid_meta')

  const staleHashCheck = await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'different-meta', stateHash: 's2', state: { ts: clock, m: { api: { s: 2, u: 9500, l: 40, jh: 'jh2' } } } },
    auth(token),
  )
  assert.equal(staleHashCheck.status, 200)
  assert.equal(staleHashCheck.json.needMeta, true)
  assert.equal(staleHashCheck.json.needState, false)
})

test('snapshot uses covering index on 304, single indexed SELECT without temp B-tree on non-304, and migration is idempotent', async () => {
  // Verify migration SQL cleanly adds idx_devices_user_snapshot to a legacy DB without it.
  const legacyDb = new DatabaseSync(':memory:')
  const schemaWithoutSnapIdx = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8').replace(
    /CREATE INDEX IF NOT EXISTS idx_devices_user_snapshot[^\n]*\n/,
    '',
  )
  legacyDb.exec(schemaWithoutSnapIdx)
  const migrationSql = readFileSync(new URL('../migrations/2026-12-25-snapshot-index.sql', import.meta.url), 'utf8')
  legacyDb.exec(migrationSql)
  legacyDb.exec(migrationSql) // idempotent
  const etagPlan = legacyDb
    .prepare(
      'EXPLAIN QUERY PLAN SELECT device_id, seq, last_seen FROM devices WHERE user_id = ? ORDER BY created_at ASC, device_id ASC',
    )
    .all('u1') as { detail: string }[]
  assert.equal(etagPlan.length, 1)
  assert.match(etagPlan[0].detail, /COVERING INDEX idx_devices_user_snapshot/i)
  assert.doesNotMatch(etagPlan[0].detail, /TEMP B-TREE/i)

  const snapshotPlan = legacyDb
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT device_id, name,
              CASE WHEN meta_seq > ?2 OR ?2 = 0 THEN avatar ELSE '' END AS avatar,
              os, version, meta_hash,
              CASE WHEN meta_seq > ?2 OR ?2 = 0 THEN meta_json ELSE '' END AS meta_json,
              meta_seq, state_hash,
              CASE WHEN state_seq > ?2 OR ?2 = 0 THEN state_json ELSE '' END AS state_json,
              state_seq, seq, last_seen, machine
       FROM devices WHERE user_id = ?1 ORDER BY created_at ASC, device_id ASC`,
    )
    .all('u1', 5) as { detail: string }[]
  assert.equal(snapshotPlan.length, 1)
  assert.match(snapshotPlan[0].detail, /INDEX idx_devices_user_snapshot/i)
  assert.doesNotMatch(snapshotPlan[0].detail, /TEMP B-TREE/i)
  legacyDb.close()

  // Exercise full pull, 304 pull (strong & weak ETag), delta pull, and unbind detection with 3 devices.
  const avatarA = 'data:image/png;base64,' + 'A'.repeat(2048)
  const avatarB = 'data:image/png;base64,' + 'B'.repeat(2048)
  const a = await signIn('snap@example.com', 'dev-a', '主机A', avatarA)
  const b = await signIn('snap@example.com', 'dev-b', '主机B', avatarB)
  const c = await signIn('snap@example.com', 'dev-c', '主机C')

  await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'ma', stateHash: 'sa', meta: meta([{ id: 'api', n: 'A' }]), state: state(1) },
    auth(a),
  )
  await call(
    'POST',
    '/v1/sync/push',
    { metaHash: 'mb', stateHash: 'sb', meta: meta([{ id: 'api', n: 'B' }]), state: state(1) },
    auth(b),
  )

  // Initial pull (?since=0, no If-None-Match): skips ETag pre-check (auth + 1 SELECT).
  const initial = await callTracked('GET', '/v1/sync/snapshot?since=0', undefined, auth(c))
  assert.equal(initial.status, 200)
  assert.equal(initial.calls.length, 2, 'initial pull without If-None-Match skips redundant ETag query')
  assert.deepEqual(
    initial.json.devices.map((d: { id: string }) => d.id),
    ['dev-a', 'dev-b', 'dev-c'],
  )

  // 304 hit (strong and weak ETag): only auth + 1 covering-index query.
  const hitStrong = await callTracked('GET', '/v1/sync/snapshot?since=' + initial.json.seq, undefined, {
    ...auth(c),
    'If-None-Match': initial.etag,
  })
  assert.equal(hitStrong.status, 304)
  assert.equal(hitStrong.calls.length, 2, '304 poll = auth + 1 covering-index ETag query')
  assert.doesNotMatch(hitStrong.calls[1].sql, /meta_json|state_json|avatar/i)

  const hitWeak = await callTracked('GET', '/v1/sync/snapshot?since=' + initial.json.seq, undefined, {
    ...auth(c),
    'If-None-Match': 'W/' + initial.etag,
  })
  assert.equal(hitWeak.status, 304)
  assert.equal(hitWeak.calls.length, 2)

  // Only dev-a pushes a state update; non-304 delta pull runs ONE single indexed SELECT (N rows, not N + K).
  clock += 10_000
  await call('POST', '/v1/sync/push', { metaHash: 'ma', stateHash: 'sa2', state: state(2) }, auth(a))
  const delta = await callTracked('GET', '/v1/sync/snapshot?since=' + initial.json.seq, undefined, {
    ...auth(c),
    'If-None-Match': initial.etag,
  })
  assert.equal(delta.status, 200)
  assert.equal(delta.calls.length, 3, 'delta pull after ETag miss = auth + ETag check + 1 single SELECT')
  const snapCall = delta.calls[2]
  assert.equal(snapCall.op, 'all')
  const snapPlan = db.raw
    .prepare('EXPLAIN QUERY PLAN ' + snapCall.sql)
    .all(...(snapCall.args as (string | number)[])) as { detail: string }[]
  assert.equal(snapPlan.length, 1)
  assert.match(snapPlan[0].detail, /INDEX idx_devices_user_snapshot/i)
  assert.doesNotMatch(snapPlan[0].detail, /TEMP B-TREE/i)

  // CASE WHEN suppresses unchanged blobs on the wire for both unchanged devices and unchanged slices of dev-a.
  const snapRows = (snapCall.result as { results: Record<string, unknown>[] }).results
  assert.equal(snapRows.length, 3)
  assert.equal(snapRows[0].device_id, 'dev-a')
  assert.equal(snapRows[0].avatar, '', 'unchanged avatar suppressed in SQL')
  assert.equal(snapRows[0].meta_json, '', 'unchanged meta_json suppressed in SQL')
  assert.ok(String(snapRows[0].state_json).length > 0)
  assert.equal(snapRows[1].device_id, 'dev-b')
  assert.equal(snapRows[1].avatar, '')
  assert.equal(snapRows[1].meta_json, '')
  assert.equal(snapRows[1].state_json, '')

  // Response preserves complete device contract for all 3 devices.
  assert.deepEqual(
    delta.json.devices.map((d: { id: string }) => d.id),
    ['dev-a', 'dev-b', 'dev-c'],
  )
  const devA = delta.json.devices[0]
  const devB = delta.json.devices[1]
  assert.equal(devA.name, '主机A')
  assert.equal(devA.state.m.api.s, 2)
  assert.equal(devA.meta, undefined)
  assert.equal(devA.avatar, undefined)
  assert.equal(devB.name, '主机B')
  assert.equal(devB.metaHash, 'mb')
  assert.equal(devB.stateHash, 'sb')
  assert.equal(devB.meta, undefined)
  assert.equal(devB.state, undefined)
  assert.equal(devB.avatar, undefined)

  // Delta pull without If-None-Match skips the ETag pre-check completely (auth + 1 SELECT).
  const deltaNoEtag = await callTracked('GET', '/v1/sync/snapshot?since=' + initial.json.seq, undefined, auth(c))
  assert.equal(deltaNoEtag.status, 200)
  assert.equal(deltaNoEtag.calls.length, 2)

  // Unbinding dev-b changes ETag without advancing seq: delta pull still returns 200, removes dev-b, and suppresses all blobs.
  assert.equal((await call('DELETE', '/v1/devices/dev-b', undefined, auth(c))).status, 200)
  const afterUnbind = await callTracked('GET', '/v1/sync/snapshot?since=' + delta.json.seq, undefined, {
    ...auth(c),
    'If-None-Match': delta.etag,
  })
  assert.equal(afterUnbind.status, 200)
  assert.deepEqual(
    afterUnbind.json.devices.map((d: { id: string }) => d.id),
    ['dev-a', 'dev-c'],
  )
  const unbindRows = (afterUnbind.calls[2].result as { results: Record<string, unknown>[] }).results
  assert.equal(unbindRows.length, 2)
  for (const row of unbindRows) {
    assert.equal(row.avatar, '')
    assert.equal(row.meta_json, '')
    assert.equal(row.state_json, '')
  }

  // Verify dev/d1.ts batch() returns row results for SELECT / RETURNING statements (matching Cloudflare D1).
  const [selectBatchRes] = (await db.batch([
    db.prepare('SELECT device_id FROM devices ORDER BY device_id ASC'),
  ])) as { results: { device_id: string }[]; success: boolean }[]
  assert.equal(selectBatchRes.success, true)
  assert.deepEqual(
    selectBatchRes.results.map((r) => r.device_id),
    ['dev-a', 'dev-c'],
  )
})

test('doc and job endpoints suppress blob projection in SQL on 304 and handle weak/multi/wildcard If-None-Match', async () => {
  const a = await signIn('cond@example.com', 'dev-a')
  const b = await signIn('cond@example.com', 'dev-b')
  const bigMarkdown = '# 服务文档\n' + '细节说明 '.repeat(4000)
  const bigJobPayload = {
    job: { id: 'nightly', name: '夜间批处理', source: 'file', schedule: '0 2 * * *', stages: [], production: [] },
    days: Array.from({ length: 20 }, (_, i) => ({
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      status: 'success',
      summary: 'ok-' + 'x'.repeat(1000),
      enabled: true,
      attempts: [],
    })),
  }

  await call(
    'POST',
    '/v1/sync/push',
    {
      metaHash: 'm1',
      stateHash: 's1',
      meta: meta([{ id: 'nightly', n: '夜间批处理', dh: 'doc1' }]),
      state: { ts: clock, m: { nightly: { s: 1, u: 10000, l: 10, jh: 'job1' } } },
    },
    auth(a),
  )
  await call('PUT', '/v1/sync/docs', { docs: [{ monitorId: 'nightly', hash: 'doc1', markdown: bigMarkdown }] }, auth(a))
  await call('PUT', '/v1/sync/jobs', { jobs: [{ monitorId: 'nightly', hash: 'job1', payload: bigJobPayload }] }, auth(a))

  // --- Doc endpoint ---
  const docFull = await callTracked('GET', '/v1/sync/devices/dev-a/docs/nightly', undefined, auth(b))
  assert.equal(docFull.status, 200)
  assert.equal(docFull.etag, '"doc1"')
  assert.equal(docFull.json.markdown, bigMarkdown)
  assert.equal(docFull.calls.length, 2)

  // Strong single ETag hit: SQL returns markdown === '' in the same single query!
  const doc304Strong = await callTracked('GET', '/v1/sync/devices/dev-a/docs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': '"doc1"',
  })
  assert.equal(doc304Strong.status, 304)
  assert.equal(doc304Strong.etag, '"doc1"')
  assert.equal(doc304Strong.calls.length, 2)
  assert.equal((doc304Strong.calls[1].result as { markdown: string }).markdown, '')

  // Weak single ETag hit: SQL ALSO suppresses the blob!
  const doc304Weak = await callTracked('GET', '/v1/sync/devices/dev-a/docs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': 'W/"doc1"',
  })
  assert.equal(doc304Weak.status, 304)
  assert.equal((doc304Weak.calls[1].result as { markdown: string }).markdown, '')

  // Wildcard hit: SQL suppresses blob; 404 still returns 404.
  const doc304Star = await callTracked('GET', '/v1/sync/devices/dev-a/docs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': '*',
  })
  assert.equal(doc304Star.status, 304)
  assert.equal((doc304Star.calls[1].result as { markdown: string }).markdown, '')
  const docMissingStar = await call('GET', '/v1/sync/devices/dev-a/docs/missing', undefined, {
    ...auth(b),
    'If-None-Match': '*',
  })
  assert.equal(docMissingStar.status, 404)

  // Comma-separated multi-ETag hit falls back to full read and still returns 304.
  const doc304Multi = await callTracked('GET', '/v1/sync/devices/dev-a/docs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': '"old0", W/"doc1", "old2"',
  })
  assert.equal(doc304Multi.status, 304)
  assert.equal((doc304Multi.calls[1].result as { markdown: string }).markdown, bigMarkdown)

  // Comma-separated multi-ETag miss returns 200 with full markdown.
  const doc200MultiMiss = await call('GET', '/v1/sync/devices/dev-a/docs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': '"old0", "old2"',
  })
  assert.equal(doc200MultiMiss.status, 200)
  assert.equal(doc200MultiMiss.json.markdown, bigMarkdown)

  // Single ETag miss returns 200 with full markdown in a single round-trip.
  const doc200Miss = await callTracked('GET', '/v1/sync/devices/dev-a/docs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': '"stale"',
  })
  assert.equal(doc200Miss.status, 200)
  assert.equal(doc200Miss.calls.length, 2)
  assert.equal(doc200Miss.json.markdown, bigMarkdown)

  // --- Job endpoint ---
  const jobFull = await callTracked('GET', '/v1/sync/devices/dev-a/jobs/nightly', undefined, auth(b))
  assert.equal(jobFull.status, 200)
  assert.equal(jobFull.etag, '"job1"')
  assert.equal(jobFull.json.payload.days.length, 20)
  assert.equal(jobFull.calls.length, 2)

  // Strong & weak single ETag hits suppress payload_json in SQL.
  const job304Strong = await callTracked('GET', '/v1/sync/devices/dev-a/jobs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': '"job1"',
  })
  assert.equal(job304Strong.status, 304)
  assert.equal(job304Strong.etag, '"job1"')
  assert.equal(job304Strong.calls.length, 2)
  assert.equal((job304Strong.calls[1].result as { payload_json: string }).payload_json, '')

  const job304Weak = await callTracked('GET', '/v1/sync/devices/dev-a/jobs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': 'W/"job1"',
  })
  assert.equal(job304Weak.status, 304)
  assert.equal((job304Weak.calls[1].result as { payload_json: string }).payload_json, '')

  // Multi-ETag hit and miss.
  const job304Multi = await callTracked('GET', '/v1/sync/devices/dev-a/jobs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': '"prev", "job1"',
  })
  assert.equal(job304Multi.status, 304)
  assert.ok((job304Multi.calls[1].result as { payload_json: string }).payload_json.length > 10_000)

  const job200Miss = await callTracked('GET', '/v1/sync/devices/dev-a/jobs/nightly', undefined, {
    ...auth(b),
    'If-None-Match': '"stale"',
  })
  assert.equal(job200Miss.status, 200)
  assert.equal(job200Miss.calls.length, 2)
  assert.equal(job200Miss.json.payload.days.length, 20)
})
