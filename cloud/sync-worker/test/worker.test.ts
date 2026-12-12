/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

// Runs the real worker against a node:sqlite stand-in for D1: node --test test/worker.test.ts
import assert from 'node:assert/strict'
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
