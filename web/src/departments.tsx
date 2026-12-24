/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useGate } from './access'
import type { API } from './api'
import { Avatar, AvatarPicker, randomAvatar } from './avatar'
import { Glyph } from './glyphs'
import { type MessageKey, useI18n } from './i18n'
import { Dialog } from './parts'
import { sameJSONValue, useAppEnv } from './state'
import type { DepartmentCard, DepartmentList, DepartmentPerson, DepartmentRequest } from './types'
import './departments.css'

/*
 * Departments on the LAN: anyone may create one (it lives on their computer) or ask to join one; a leader
 * approves. They nest, also under a department another computer hosts, and other people's boards can be arranged
 * by them. No board sharing is needed to see them.
 */

export type Placed = DepartmentCard & {
  host: string
  hostName: string
  local: boolean
  key: string
  children: Placed[]
}

/* Every department as a tree, keyed "<host>:<id>" the way parents name them. */
export function departmentTree(list?: DepartmentList): Placed[] {
  if (!list || !Array.isArray(list.hosts)) return []
  const all: Placed[] = []
  for (const host of list.hosts)
    for (const card of Array.isArray(host.departments) ? host.departments : [])
      all.push({
        ...card,
        host: host.id,
        hostName: host.name,
        local: !!host.local,
        key: host.id + ':' + card.id,
        children: [],
      })
  const byKey = new Map(all.map((item) => [item.key, item]))
  // Two computers can each point a department at the other's; a department in such a loop stands at the top
  // instead of disappearing with the whole loop.
  const loops = (item: Placed) => {
    const seen = new Set<string>()
    for (
      let at = item.parent ? byKey.get(item.parent) : undefined;
      at;
      at = at.parent ? byKey.get(at.parent) : undefined
    ) {
      if (at === item) return true
      if (seen.has(at.key)) return false
      seen.add(at.key)
    }
    return false
  }
  const roots: Placed[] = []
  for (const item of all) {
    const parent = item.parent && byKey.get(item.parent)
    if (parent && parent !== item && !loops(item)) parent.children.push(item)
    else roots.push(item)
  }
  return roots
}

export function flatten(nodes: Placed[], depth = 0): (Placed & { depth: number })[] {
  return nodes.flatMap((node) => [{ ...node, depth }, ...flatten(node.children, depth + 1)])
}

type DeptSnapshot = {
  value: DepartmentList | undefined
  error: string
  loading: boolean
}

type DeptStore = {
  snapshot: DeptSnapshot
  subscribers: Set<(snapshot: DeptSnapshot) => void>
  timer?: ReturnType<typeof setInterval>
  onVisibility?: () => void
  staleWhileHidden: boolean
  controller?: AbortController
  fetchedOnce: boolean
}

const deptStores = new WeakMap<API, DeptStore>()

function getDeptStore(api: API): DeptStore {
  let store = deptStores.get(api)
  if (!store) {
    store = {
      snapshot: { value: undefined, error: '', loading: true },
      subscribers: new Set(),
      staleWhileHidden: false,
      fetchedOnce: false,
    }
    deptStores.set(api, store)
  }
  return store
}

function notifyDeptStore(store: DeptStore) {
  for (const listener of store.subscribers) listener(store.snapshot)
}

function loadDeptStore(api: API, store: DeptStore) {
  store.controller?.abort()
  const controller = new AbortController()
  store.controller = controller
  store.fetchedOnce = true
  if (store.snapshot.value === undefined && !store.snapshot.loading) {
    store.snapshot = { ...store.snapshot, loading: true }
    notifyDeptStore(store)
  }
  api
    .request<DepartmentList>('/departments', { signal: controller.signal })
    .then((next) => {
      if (controller.signal.aborted) return
      const unchanged = store.snapshot.value !== undefined && sameJSONValue(store.snapshot.value, next)
      if (unchanged && !store.snapshot.loading && store.snapshot.error === '') return
      store.snapshot = {
        value: unchanged ? store.snapshot.value : next,
        error: '',
        loading: false,
      }
      notifyDeptStore(store)
    })
    .catch(() => {
      if (controller.signal.aborted) return
      if (!store.snapshot.loading && store.snapshot.error === '') return
      store.snapshot = { ...store.snapshot, loading: false }
      notifyDeptStore(store)
    })
    .finally(() => {
      if (store.controller === controller) store.controller = undefined
    })
}

function startDeptPolling(api: API, store: DeptStore) {
  if (store.timer !== undefined) return
  const onVisibility = () => {
    if (!document.hidden && store.staleWhileHidden) {
      store.staleWhileHidden = false
      loadDeptStore(api, store)
    }
  }
  store.onVisibility = onVisibility
  document.addEventListener('visibilitychange', onVisibility)
  store.timer = setInterval(() => {
    if (document.hidden) {
      store.staleWhileHidden = true
      return
    }
    loadDeptStore(api, store)
  }, 60_000)
}

function stopDeptPolling(store: DeptStore) {
  store.controller?.abort()
  store.controller = undefined
  if (store.timer !== undefined) {
    clearInterval(store.timer)
    store.timer = undefined
  }
  if (store.onVisibility) {
    document.removeEventListener('visibilitychange', store.onVisibility)
    store.onVisibility = undefined
  }
  store.staleWhileHidden = false
}

/* The departments, read again every minute via one shared poller per API; finding them on the LAN takes the server a moment. */
export function useDepartments(enabled = true) {
  const { api } = useAppEnv()
  const [snapshot, setSnapshot] = useState<DeptSnapshot>(() =>
    enabled ? getDeptStore(api).snapshot : { value: undefined, error: '', loading: false },
  )

  useEffect(() => {
    if (!enabled) {
      setSnapshot((prev) =>
        prev.value === undefined && prev.error === '' && !prev.loading
          ? prev
          : { value: undefined, error: '', loading: false },
      )
      return
    }
    const store = getDeptStore(api)
    setSnapshot(store.snapshot)
    const listener = (next: DeptSnapshot) => setSnapshot(next)
    store.subscribers.add(listener)
    startDeptPolling(api, store)
    if (!store.fetchedOnce) {
      loadDeptStore(api, store)
    }
    return () => {
      store.subscribers.delete(listener)
      if (store.subscribers.size === 0) {
        stopDeptPolling(store)
      }
    }
  }, [api, enabled])

  const reload = useCallback(() => {
    if (!enabled) return
    loadDeptStore(api, getDeptStore(api))
  }, [api, enabled])

  return { value: snapshot.value, error: snapshot.error, loading: snapshot.loading, reload }
}

/* Other people's boards, grouped by the department their owner is in; owners in none come last. */
export function byDepartment<T extends { ownerAccount?: string }>(items: T[], list?: DepartmentList) {
  const groups: { department?: Placed; items: T[] }[] = []
  for (const item of items) {
    const department = departmentOf(item.ownerAccount, list)
    const group = groups.find((entry) => entry.department?.key === department?.key)
    if (group) group.items.push(item)
    else groups.push({ department, items: [item] })
  }
  return groups.sort((a, b) => (a.department ? 0 : 1) - (b.department ? 0 : 1))
}

/* Which department a person (by account key) is in, the deepest one when there are several. */
export function departmentOf(account: string | undefined, list?: DepartmentList) {
  if (!account) return undefined
  const found = flatten(departmentTree(list)).filter((item) =>
    item.people.some((person) => person.key === account),
  )
  return found.sort((a, b) => b.depth - a.depth)[0]
}

function roleOf(card: DepartmentCard, me: string, pending: boolean) {
  const person = card.people.find((item) => item.key === me)
  if (person) return person.role
  return pending ? 'pending' : ''
}

const roleTextKeys: Record<string, MessageKey> = {
  leader: 'vw_deptRoleLeader',
  member: 'vw_deptRoleMember',
  pending: 'vw_deptRolePending',
}

function People({ card, act, leader, me }: { card: Placed; act: Act; leader: boolean; me: string }) {
  const { t } = useI18n()
  return (
    <ul className="lm-dept-people" aria-label={t('vw_deptMembersAria', { name: card.name })}>
      {card.people.map((person: DepartmentPerson) => (
        <li key={person.key}>
          <Avatar value={person.avatar} seed={person.key} size={26} />
          <span>
            <b>{person.name}</b>
            {person.key === me && <small>{t('vw_deptMeSuffix')}</small>}
          </span>
          <em data-role={person.role}>
            {roleTextKeys[person.role] ? t(roleTextKeys[person.role]) : person.role}
          </em>
          {leader && person.key !== me && (
            <>
              <button
                className="lm-btn small ghost"
                onClick={() =>
                  act(card, 'role', { key: person.key, role: person.role === 'leader' ? 'member' : 'leader' })
                }
              >
                {person.role === 'leader' ? t('vw_deptSetMember') : t('vw_deptSetLeader')}
              </button>
              <button
                className="lm-btn small ghost danger"
                onClick={() => act(card, 'remove', { key: person.key })}
              >
                {t('vw_deptRemoveMember')}
              </button>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

function Requests({ card, act }: { card: Placed; act: Act }) {
  const { t } = useI18n()
  const [list, setList] = useState<DepartmentRequest[]>()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void act(card, 'requests', {}, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted)
          setList((value as { requests?: DepartmentRequest[] })?.requests || [])
      })
      .catch(() => {
        if (!controller.signal.aborted) setList([])
      })
    return () => controller.abort()
    // act is rebuilt on every render; the list is read again after each decision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.key, tick])
  if (!list) return <p className="lm-muted lm-small">{t('vw_deptLoadingRequests')}</p>
  if (!list.length) return <p className="lm-muted lm-small">{t('vw_deptNoRequests')}</p>
  return (
    <ul className="lm-dept-requests" aria-label={t('vw_deptRequestsAria', { name: card.name })}>
      {list.map((request) => (
        <li key={request.id}>
          <Avatar value={request.avatar} seed={request.key} size={26} />
          <b>{request.name}</b>
          <span className="lm-muted lm-small">{t('vw_deptWantsToJoin')}</span>
          <button
            className="lm-btn small"
            onClick={() =>
              act(card, 'decide', { request: request.id, approve: false }).then(() => setTick((n) => n + 1))
            }
          >
            {t('vw_deptReject')}
          </button>
          <button
            className="lm-btn small primary"
            onClick={() =>
              act(card, 'decide', { request: request.id, approve: true }).then(() => setTick((n) => n + 1))
            }
          >
            {t('vw_deptApprove')}
          </button>
        </li>
      ))}
    </ul>
  )
}

type Act = (card: Placed, action: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>

function Department({
  card,
  depth,
  me,
  pending,
  act,
  addChild,
  editing,
}: {
  card: Placed
  depth: number
  me: string
  pending: boolean
  act: Act
  addChild: (parent: Placed) => void
  editing: (card: Placed) => void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState<'' | 'people' | 'requests'>('')
  const role = roleOf(card, me, pending)
  const leader = role === 'leader'
  const leaders = card.people.filter((person) => person.role === 'leader')
  return (
    <li className="lm-dept" style={{ ['--depth' as string]: depth }} data-role={role || undefined}>
      <div className="lm-dept-row">
        {depth > 0 && <i className="lm-dept-branch" aria-hidden="true" />}
        <Avatar value={card.avatar} seed={card.key} size={36} />
        <span className="lm-dept-text">
          <b>{card.name}</b>
          <small>
            {t('vw_deptMetaSummary', {
              count: card.people.length,
              leaders: leaders.map((person) => person.name).join(t('vw_listSep')) || '—',
            })}
            {card.local ? t('vw_deptHostedLocal') : t('vw_deptHostedRemote', { host: card.hostName })}
          </small>
        </span>
        <span className="lm-dept-faces" aria-hidden="true">
          {card.people.slice(0, 5).map((person) => (
            <Avatar key={person.key} value={person.avatar} seed={person.key} size={22} />
          ))}
        </span>
        {role && (
          <em className="lm-dept-role" data-role={role}>
            {roleTextKeys[role] ? t(roleTextKeys[role]) : role}
          </em>
        )}
        <span className="lm-actions">
          <button
            className="lm-btn small ghost"
            aria-expanded={open === 'people'}
            onClick={() => setOpen(open === 'people' ? '' : 'people')}
          >
            {t('vw_deptBtnMembers')}
          </button>
          {leader && (
            <button
              className="lm-btn small ghost"
              aria-expanded={open === 'requests'}
              onClick={() => setOpen(open === 'requests' ? '' : 'requests')}
            >
              {t('vw_deptBtnRequests')}
            </button>
          )}
          {leader && (
            <button
              className="lm-btn small ghost"
              onClick={() => editing(card)}
              title={t('vw_deptBtnEditTitle')}
            >
              <Glyph name="edit" size={14} />
              {t('vw_deptBtnEdit')}
            </button>
          )}
          {leader && (
            <button
              className="lm-btn small ghost"
              onClick={() => addChild(card)}
              title={t('vw_deptBtnSubTitle')}
            >
              <Glyph name="plus" size={14} />
              {t('vw_deptBtnSub')}
            </button>
          )}
          {!role && (
            <button className="lm-btn small primary" onClick={() => act(card, 'join', {})}>
              {t('vw_deptBtnJoin')}
            </button>
          )}
          {(role === 'member' || role === 'leader') && (
            <button className="lm-btn small ghost" onClick={() => act(card, 'leave', {})}>
              {t('vw_deptBtnLeave')}
            </button>
          )}
        </span>
      </div>
      {open === 'people' && <People card={card} act={act} leader={leader} me={me} />}
      {open === 'requests' && leader && <Requests card={card} act={act} />}
    </li>
  )
}

function CreateDepartment({
  parent,
  options,
  close,
  done,
}: {
  parent?: Placed
  options: (Placed & { depth: number })[]
  close: () => void
  done: () => void
}) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const [name, setName] = useState(''),
    [under, setUnder] = useState(parent?.key || ''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return (
    <Dialog
      title={parent ? t('vw_deptCreateUnderTitle', { name: parent.name }) : t('vw_deptCreateTitle')}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            {t('cancel')}
          </button>
          <button className="lm-btn primary" form="lm-new-dept" disabled={busy || !name.trim()}>
            {busy ? t('vw_deptCreating') : t('vw_deptCreateBtn')}
          </button>
        </>
      }
    >
      <form
        id="lm-new-dept"
        className="lm-dept-form"
        onSubmit={(event) => {
          event.preventDefault()
          setBusy(true)
          setError('')
          api
            .request('/departments', { method: 'POST', body: JSON.stringify({ name, parent: under }) })
            .then(() => {
              if (!mounted.current) return
              done()
              close()
            })
            .catch((err: unknown) => {
              if (mounted.current) setError(err instanceof Error ? err.message : t('vw_deptCreateFailed'))
            })
            .finally(() => {
              if (mounted.current) setBusy(false)
            })
        }}
      >
        <label>
          {t('vw_deptFieldName')}
          <input
            className="lm-input"
            value={name}
            maxLength={40}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          {t('vw_deptFieldParent')}
          <select className="lm-input" value={under} onChange={(event) => setUnder(event.target.value)}>
            <option value="">{t('vw_deptParentNone')}</option>
            {options.map((item) => (
              <option key={item.key} value={item.key}>
                {'　'.repeat(item.depth) + item.name}
              </option>
            ))}
          </select>
        </label>
        <p className="lm-muted lm-small" style={{ margin: 0 }}>
          {t('vw_deptCreateHint')}
        </p>
      </form>
    </Dialog>
  )
}

/* A leader's edit: name, avatar and where the department hangs, never under itself or its own branch. */
function EditDepartment({
  card,
  options,
  act,
  close,
}: {
  card: Placed
  options: (Placed & { depth: number })[]
  act: Act
  close: () => void
}) {
  const { t } = useI18n()
  const [name, setName] = useState(card.name),
    [avatar, setAvatar] = useState(card.avatar || ''),
    [under, setUnder] = useState(card.parent || ''),
    [busy, setBusy] = useState(false),
    [picking, setPicking] = useState(false),
    [error, setError] = useState('')
  const branch = new Set(flatten([card]).map((item) => item.key))
  const places = options.filter((item) => !branch.has(item.key))
  // A parent this computer cannot see right now (its host is offline) stays selectable as it is.
  const unseen = !!card.parent && !options.some((item) => item.key === card.parent)
  if (picking) {
    return (
      <AvatarPicker
        title={t('vw_deptPickAvatarTitle', { name })}
        value={avatar}
        seed={card.key}
        save={async (next) => setAvatar(next)}
        close={() => setPicking(false)}
      />
    )
  }
  return (
    <Dialog
      title={t('vw_deptEditTitle', { name: card.name })}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            {t('cancel')}
          </button>
          <button className="lm-btn primary" form="lm-edit-dept" disabled={busy || !name.trim()}>
            {busy ? t('vw_avatarSaving') : t('save')}
          </button>
        </>
      }
    >
      <form
        id="lm-edit-dept"
        className="lm-dept-form"
        onSubmit={(event) => {
          event.preventDefault()
          setBusy(true)
          setError('')
          const body: Record<string, unknown> = { name: name.trim(), parent: under }
          if (avatar !== (card.avatar || '')) body.avatar = avatar
          act(card, 'edit', body)
            .then(close)
            .catch((err: unknown) => setError(err instanceof Error ? err.message : t('vw_avatarSaveFailed')))
            .finally(() => setBusy(false))
        }}
      >
        <div className="lm-dept-face">
          <Avatar value={avatar} seed={card.key} size={56} label={name} />
          <div>
            <button type="button" className="lm-btn small" onClick={() => setAvatar(randomAvatar(avatar))}>
              <Glyph name="refresh" size={14} />
              {t('vw_avatarShuffleAction')}
            </button>
            <button type="button" className="lm-btn small ghost" onClick={() => setPicking(true)}>
              <Glyph name="sparkle" size={14} />
              {t('vw_avatarPickerTitle')}
            </button>
          </div>
        </div>
        <label>
          {t('vw_deptFieldName')}
          <input
            className="lm-input"
            value={name}
            maxLength={40}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          {t('vw_deptFieldParent')}
          <select className="lm-input" value={under} onChange={(event) => setUnder(event.target.value)}>
            <option value="">{t('vw_deptParentNone')}</option>
            {unseen && <option value={card.parent}>{t('vw_deptUnseenParent')}</option>}
            {places.map((item) => (
              <option key={item.key} value={item.key}>
                {'　'.repeat(item.depth) + item.name}
              </option>
            ))}
          </select>
        </label>
        <p className="lm-muted lm-small" style={{ margin: 0 }}>
          {t('vw_deptEditHint')}
        </p>
      </form>
    </Dialog>
  )
}

export function DepartmentsSection() {
  const { api, refresh } = useAppEnv()
  const { t } = useI18n()
  const gate = useGate()
  const departments = useDepartments()
  const [creating, setCreating] = useState<{ parent?: Placed } | null>(null),
    [editing, setEditing] = useState<Placed | null>(null),
    [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const value = departments.value
  const tree = useMemo(() => departmentTree(value), [value])
  const flat = useMemo(() => flatten(tree), [tree])
  const me = value?.me || ''
  const mine = flat.filter((item) => item.people.some((person) => person.key === me))
  const act: Act = (card, action, body, signal) =>
    new Promise((resolve, reject) =>
      gate('config', t('vw_deptActionGateLabel'), () => {
        if (signal?.aborted) {
          reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
          return
        }
        setError('')
        api
          .request(
            '/departments/' +
              (card.local ? 'local' : encodeURIComponent(card.host)) +
              '/' +
              encodeURIComponent(card.id) +
              '/' +
              action,
            {
              method: 'POST',
              body: JSON.stringify(body),
              signal,
            },
          )
          .then((result) => {
            if (signal?.aborted) return
            if (action !== 'requests' && action !== 'status') {
              departments.reload()
              refresh()
            }
            resolve(result)
          })
          .catch((err: unknown) => {
            if (!signal?.aborted && mounted.current) {
              setError(err instanceof Error ? err.message : t('vw_deptActionFailed'))
            }
            reject(err)
          })
      }),
    )
  return (
    <section className="lm-section" aria-label={t('vw_deptSectionTitle')}>
      <header>
        <div>
          <h2 className="lm-h2">{t('vw_deptSectionTitle')}</h2>
          <small>
            {mine.length
              ? t('vw_deptInList', { names: mine.map((item) => item.name).join(t('vw_listSep')) })
              : t('vw_deptOptionalJoinHint')}
          </small>
        </div>
        <button
          className="lm-btn small"
          onClick={() => gate('config', t('vw_deptCreateTitle'), () => setCreating({}))}
        >
          <Glyph name="plus" size={14} />
          {t('vw_deptCreateTitle')}
        </button>
      </header>
      {error && <p className="lm-error">{error}</p>}
      {(value?.hosts || [])
        .filter((host) => host.problem)
        .map((host) => (
          <p key={host.id} className="lm-error">
            {host.address
              ? t('vw_deptHostProblemWithAddr', {
                  name: host.name || host.address,
                  address: host.address,
                  problem: host.problem,
                })
              : t('vw_deptHostProblem', {
                  name: host.name || host.address,
                  problem: host.problem,
                })}
          </p>
        ))}
      {!value ? (
        <p className="lm-muted lm-small">{t('vw_deptSearching')}</p>
      ) : flat.length === 0 ? (
        <p className="lm-muted lm-small" style={{ margin: 0 }}>
          {(value.hosts || []).some((host) => host.problem)
            ? t('vw_deptFoundUnreadable')
            : t('vw_deptEmptyHint')}
        </p>
      ) : (
        <ul className="lm-depts">
          {flat.map((item) => (
            <Department
              key={item.key}
              card={item}
              depth={item.depth}
              me={me}
              pending={value.pending?.[item.key] === 'pending'}
              act={act}
              addChild={(parent) => setCreating({ parent })}
              editing={setEditing}
            />
          ))}
        </ul>
      )}
      {editing && <EditDepartment card={editing} options={flat} act={act} close={() => setEditing(null)} />}
      {creating && (
        <CreateDepartment
          parent={creating.parent}
          options={flat}
          close={() => setCreating(null)}
          done={() => {
            departments.reload()
            refresh()
          }}
        />
      )}
    </section>
  )
}
