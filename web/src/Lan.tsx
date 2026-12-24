/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ago } from './kit'
import { LANAccessSettings } from './LANAccess'
import { PageLoading } from './loading'
import { SharedScope } from './shared'
import type { Shared } from './shared'
import { BoardMap, ServiceCards, ServiceList, Stats, groupItems } from './Board'
import { Avatar, ProfileCard } from './avatar'
import { DepartmentsSection } from './departments'
import { Glyph } from './glyphs'
import { type MessageKey, useI18n } from './i18n'
import { groupDirectoryBoardsByDevice, resolveBoardInfoDevice } from './lan-devices'
import { OSBadge } from './os'
import { useGate } from './access'
import { useAppEnv, useAppLive, useAppNav, useResource } from './state'
import { usePrefetchRemote, useRemoteBoard, useTick } from './remote-cache'
import type { RemoteCopy } from './remote-cache'
export { usePrefetchRemote, useRemoteBoard }
import { dayText } from './status'
import { CopyButton } from './parts'

const ServicePage = lazy(() => import('./Service').then((value) => ({ default: value.ServicePage })))
import type {
  CloudBoardView,
  LANDirectory,
  LANGrant,
  LANGrantResult,
  LANIncoming,
  LANOutgoing,
  LANPeer,
  LANRemoteBoard,
  LANState,
  LANViewer,
} from './types'

type Requests = { incoming: LANIncoming[]; outgoing: LANOutgoing[] }

function short(fingerprint: string) {
  return fingerprint.replace(/-/g, '').slice(0, 16).toUpperCase()
}

function Visibility({ state, refresh }: { state: LANState; refresh: () => void }) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const gate = useGate()
  const save = (body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    api
      .request<LANState>('/lan', { method: 'PUT', body: JSON.stringify(body) })
      .then(() => {
        if (mounted.current) refresh()
      })
      .catch((err: unknown) => {
        if (mounted.current) setError(err instanceof Error ? err.message : t('vw_avatarSaveFailed'))
      })
      .finally(() => {
        if (mounted.current) setBusy(false)
      })
  }
  return (
    <section className="lm-section" aria-label={t('lanVisibleTitle')} style={{ marginTop: 0 }}>
      <div className="lm-switch-row">
        <div>
          <h2 className="lm-h2">{t('lanVisibleTitle')}</h2>
          <p className="lm-muted lm-small" style={{ margin: '6px 0 0' }}>
            {t('lanVisibleHint')}
          </p>
        </div>
        <button
          className="lm-switch"
          role="switch"
          aria-checked={state.visible}
          aria-label={t('lanVisibleTitle')}
          disabled={busy}
          onClick={() => gate('config', t('lanVisibleTitle'), () => save({ visible: !state.visible }))}
        >
          <i />
        </button>
      </div>
      {error && <p className="lm-error">{error}</p>}
      {state.visible && (
        <dl className="lm-kv" style={{ marginTop: 16 }}>
          <dt>{t('lanLocalAddresses')}</dt>
          <dd>{state.addresses.length ? state.addresses.join(t('vw_listSep')) : '—'}</dd>
          <dt>{t('lanFingerprint')}</dt>
          <dd style={{ fontFamily: 'var(--mono)' }}>{state.fingerprint}</dd>
        </dl>
      )}
      {state.visible && state.problem && (
        <p className="lm-reason" data-state="unknown">
          {state.problem}
        </p>
      )}
      {state.visible && state.firewall === 'blocked' && state.firewallFix && (
        <div className="lm-fix" aria-label={t('vw_lanFirewallFixAria')}>
          <pre>{state.firewallFix}</pre>
          <CopyButton text={state.firewallFix} label={t('lanCopyCommand')} />
        </div>
      )}
      {state.visible && (
        <p className="lm-muted lm-small" style={{ margin: '12px 0 0' }}>
          {state.firewall === 'allowed' ? t('vw_lanFirewallAllowedNote') : t('vw_lanFirewallWillAllowNote')}
        </p>
      )}
    </section>
  )
}

function Incoming({ items, refresh }: { items: LANIncoming[]; refresh: () => void }) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const gate = useGate()
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const pending = items.filter((item) => item.status === 'pending')
  if (!pending.length) return null
  const decide = (id: string, action: 'approve' | 'deny') => {
    setBusy(id)
    setError('')
    api
      .request('/lan/requests/' + encodeURIComponent(id) + '/' + action, { method: 'POST' })
      .then(() => {
        if (mounted.current) refresh()
      })
      .catch((err: unknown) => {
        if (mounted.current) setError(err instanceof Error ? err.message : t('vw_deptActionFailed'))
      })
      .finally(() => {
        if (mounted.current) setBusy('')
      })
  }
  return (
    <section className="lm-section" aria-label={t('lanIncomingTitle')}>
      <header>
        <h2 className="lm-h2">{t('lanIncomingTitle')}</h2>
        <small>{t('lanIncomingHint')}</small>
      </header>
      <ul className="lm-lan-list">
        {pending.map((item) => (
          <li key={item.id}>
            <span className="lm-person">
              <Avatar value={item.avatar} seed={item.deviceName} size={36} />
              <span>
                <strong>{item.deviceName}</strong>
                <small>
                  {t('vw_lanIncomingBoardAddr', {
                    board: item.boardName || item.boardId,
                    address: item.address,
                  })}
                </small>
              </span>
            </span>
            <span className="lm-code-big" aria-label={t('vw_lanPairingCodeAria', { code: item.code })}>
              {item.code}
            </span>
            <div className="lm-actions">
              <button
                className="lm-btn small"
                disabled={busy === item.id}
                onClick={() => gate('config', t('lanReject'), () => decide(item.id, 'deny'))}
              >
                {t('lanReject')}
              </button>
              <button
                className="lm-btn small primary"
                disabled={busy === item.id}
                onClick={() => gate('config', t('lanApprove'), () => decide(item.id, 'approve'))}
              >
                {t('lanApprove')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="lm-error">{error}</p>}
    </section>
  )
}

function BoardAction({
  peer,
  board,
  outgoing,
  refresh,
}: {
  peer: LANPeer
  board: { id: string; name: string }
  outgoing: LANOutgoing[]
  refresh: () => void
}) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const gate = useGate()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const mine = outgoing.find(
    (item) =>
      short(item.fingerprint) === short(peer.fingerprint) &&
      item.boardId === board.id &&
      item.status !== 'denied' &&
      item.status !== 'expired',
  )
  if (mine?.status === 'approved')
    return (
      <a className="lm-btn small" href={'#/lan/remote/' + encodeURIComponent(mine.id)}>
        {t('vw_lanOpenBtn')}
        <Glyph name="chevron" size={14} />
      </a>
    )
  if (mine?.status === 'pending')
    return (
      <span className="lm-muted lm-small" aria-label={t('vw_lanWaitingCodeAria', { code: mine.code })}>
        {t('vw_lanWaitingCodePrefix')}
        <strong className="lm-code-inline">{mine.code}</strong>
      </span>
    )
  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
      {error && <span className="lm-error">{error}</span>}
      <button
        className="lm-btn small"
        disabled={busy}
        onClick={() =>
          gate('config', t('vw_lanRequestViewBtn'), () => {
            setBusy(true)
            setError('')
            api
              .request('/lan/requests', {
                method: 'POST',
                body: JSON.stringify({
                  address: peer.address,
                  boardId: board.id,
                  fingerprint: peer.fingerprint,
                }),
              })
              .then(() => {
                if (mounted.current) refresh()
              })
              .catch((err: unknown) => {
                if (mounted.current) setError(err instanceof Error ? err.message : t('vw_lanRequestFailed'))
              })
              .finally(() => {
                if (mounted.current) setBusy(false)
              })
          })
        }
      >
        {t('vw_lanRequestViewBtn')}
      </button>
    </span>
  )
}

function Peer({ peer, outgoing, refresh }: { peer: LANPeer; outgoing: LANOutgoing[]; refresh: () => void }) {
  const { t } = useI18n()
  const ownerName = peer.directory?.name || peer.name || peer.address
  const deviceGroups = useMemo(
    () => (peer.directory?.boards?.length ? groupDirectoryBoardsByDevice(peer.directory.boards, ownerName) : []),
    [peer.directory?.boards, ownerName],
  )
  const showDeviceGroups =
    deviceGroups.length > 1 ||
    deviceGroups.some(
      (group) =>
        (group.deviceName && group.deviceName.trim().toLowerCase() !== ownerName.trim().toLowerCase()) ||
        !!group.deviceOs,
    )
  return (
    <article className="lm-peer" aria-label={peer.name || peer.address}>
      <header>
        <span className="lm-person">
          <Avatar
            value={peer.directory?.avatar}
            seed={peer.directory?.fingerprint || peer.fingerprint}
            size={36}
          />
          <span>
            <strong>{ownerName}</strong>
            <small>
              {peer.address.replace('https://', '')}
              {t('vw_lanFingerprintPrefix', { fp: short(peer.fingerprint).slice(0, 8) })}
            </small>
          </span>
        </span>
      </header>
      {peer.problem && (
        <p className="lm-reason" data-state="unknown">
          {peer.problem}
        </p>
      )}
      {peer.directory && peer.directory.boards.length === 0 && (
        <p className="lm-muted lm-small">{t('vw_lanPeerNoBoards')}</p>
      )}
      {peer.directory && peer.directory.boards.length > 0 && showDeviceGroups ? (
        <div className="lm-peer-devices">
          {deviceGroups.map((group) => (
            <div key={group.key} className="lm-peer-dev">
              <div className="lm-peer-dev-head">
                <Glyph name="computer" size={14} />
                <strong>{group.deviceName}</strong>
                <OSBadge os={group.deviceOs} compact />
              </div>
              <ul className="lm-lan-list">
                {group.boards.map(({ board, label }) => (
                  <li key={board.id}>
                    <div>
                      <strong>{label}</strong>
                      <span className="lm-muted lm-small">
                        {' '}
                        {t('vw_lanPeerBoardServices', { services: board.services })}
                        {board.children ? t('vw_lanPeerBoardChildren', { children: board.children }) : ''}
                        {board.description ? ' · ' + board.description : ''}
                      </span>
                    </div>
                    <BoardAction peer={peer} board={board} outgoing={outgoing} refresh={refresh} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : peer.directory && peer.directory.boards.length > 0 ? (
        <ul className="lm-lan-list">
          {peer.directory.boards.map((board) => (
            <li key={board.id}>
              <div>
                <strong>{board.name}</strong>
                <span className="lm-muted lm-small">
                  {' '}
                  {t('vw_lanPeerBoardServices', { services: board.services })}
                  {board.children ? t('vw_lanPeerBoardChildren', { children: board.children }) : ''}
                  {board.description ? ' · ' + board.description : ''}
                </span>
              </div>
              <BoardAction peer={peer} board={board} outgoing={outgoing} refresh={refresh} />
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  )
}

// peerHost mirrors the server's lan.peers normalising, so a looked-up address can be shown as remembered.
function peerHost(value: string) {
  let host = value
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/\/+$/, '')
  if (host.startsWith('[')) host = host.slice(1, host.indexOf(']'))
  else if (host.split(':').length === 2) host = host.split(':')[0]
  return host.toLowerCase().replace(/\.$/, '')
}

function Nearby({ outgoing, refresh }: { outgoing: LANOutgoing[]; refresh: () => void }) {
  const { api } = useAppEnv()
  const { lan } = useAppNav()
  const { t } = useI18n()
  const tRef = useRef(t)
  tRef.current = t
  const gate = useGate()
  const peersSaved = lan?.peers || []
  const discoverRef = useRef<AbortController | null>(null)
  const lookupRef = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      discoverRef.current?.abort()
      discoverRef.current = null
      lookupRef.current?.abort()
      lookupRef.current = null
    }
  }, [])
  const savePeers = (next: string[], label: string) =>
    gate('config', label, () => {
      setError('')
      api
        .request<LANState>('/lan', { method: 'PUT', body: JSON.stringify({ peers: next }) })
        .then(() => {
          if (!mounted.current) return
          refresh()
          search()
        })
        .catch((err: unknown) => {
          if (mounted.current) setError(err instanceof Error ? err.message : tRef.current('vw_avatarSaveFailed'))
        })
    })
  const [peers, setPeers] = useState<LANPeer[]>(),
    [searching, setSearching] = useState(false),
    [error, setError] = useState('')
  const [address, setAddress] = useState(''),
    [manual, setManual] = useState<LANPeer>(),
    [looking, setLooking] = useState(false)
  const search = () => {
    discoverRef.current?.abort()
    const controller = new AbortController()
    discoverRef.current = controller
    setSearching(true)
    setError('')
    api
      .request<LANPeer[]>('/lan/discover', { method: 'POST', signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setPeers(value)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : tRef.current('vw_lanSearchFailed'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setSearching(false)
      })
  }
  useEffect(() => {
    search()
    return () => {
      discoverRef.current?.abort()
      discoverRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])
  return (
    <section className="lm-section" aria-label={t('vw_lanNearbyTitle')}>
      <header>
        <h2 className="lm-h2">{t('vw_lanNearbyTitle')}</h2>
        <button className="lm-btn small" onClick={search} disabled={searching}>
          <Glyph name="refresh" size={14} />
          {searching ? t('vw_lanSearchingBtn') : t('vw_lanSearchAgainBtn')}
        </button>
      </header>
      {error && <p className="lm-error">{error}</p>}
      {peers && peers.length === 0 && !searching && (
        <p className="lm-muted lm-small" style={{ margin: 0 }}>
          {t('vw_lanNearbyEmpty')}
        </p>
      )}
      <div style={{ display: 'grid', gap: 12 }}>
        {peers?.map((peer) => (
          <Peer key={peer.fingerprint + peer.address} peer={peer} outgoing={outgoing} refresh={refresh} />
        ))}
        {manual && <Peer peer={manual} outgoing={outgoing} refresh={refresh} />}
      </div>
      {manual && !peersSaved.includes(peerHost(manual.address)) && (
        <p className="lm-lan-remember">
          <span>{t('vw_lanRememberHint')}</span>
          <button
            type="button"
            className="lm-btn small"
            onClick={() => savePeers([...peersSaved, peerHost(manual.address)], t('vw_lanRememberAction'))}
          >
            {t('vw_lanRememberBtn', { host: peerHost(manual.address) })}
          </button>
        </p>
      )}
      {peersSaved.length > 0 && (
        <div className="lm-lan-peers" aria-label={t('vw_lanSavedPeersTitle')}>
          <small>{t('vw_lanSavedPeersTitle')}</small>
          {peersSaved.map((host) => (
            <span key={host} className="lm-lan-peer">
              {host}
              <button
                type="button"
                aria-label={t('vw_lanForgetPeerAria', { host })}
                title={t('vw_lanForgetPeerTitle')}
                onClick={() =>
                  savePeers(
                    peersSaved.filter((item) => item !== host),
                    t('vw_lanRemovePeerAction'),
                  )
                }
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        className="lm-lan-manual"
        onSubmit={(event) => {
          event.preventDefault()
          lookupRef.current?.abort()
          const controller = new AbortController()
          lookupRef.current = controller
          setLooking(true)
          setError('')
          const targetAddress = address
          api
            .request<LANDirectory>('/lan/directory?' + new URLSearchParams({ address: targetAddress }).toString(), {
              signal: controller.signal,
            })
            .then((directory) => {
              if (controller.signal.aborted) return
              const value = targetAddress.includes('://')
                ? targetAddress
                : 'https://' + (targetAddress.includes(':') ? targetAddress : targetAddress + ':7445')
              setManual({
                name: directory.name,
                address: value.replace(/\/$/, ''),
                fingerprint: directory.fingerprint,
                directory,
              })
            })
            .catch((err: unknown) => {
              if (!controller.signal.aborted)
                setError(err instanceof Error ? err.message : tRef.current('vw_lanConnectFailed'))
            })
            .finally(() => {
              if (!controller.signal.aborted) setLooking(false)
            })
        }}
      >
        <input
          className="lm-input"
          placeholder={t('vw_lanManualAddrPlaceholder')}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          aria-label={t('vw_lanManualAddrAria')}
          required
        />
        <button className="lm-btn" disabled={looking}>
          {looking ? t('vw_lanConnectingBtn') : t('vw_lanLookupBtn')}
        </button>
      </form>
    </section>
  )
}

function Grants({ grants, refresh }: { grants: LANGrant[]; refresh: () => void }) {
  const { api } = useAppEnv()
  const { lang, t } = useI18n()
  const gate = useGate()
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return (
    <section className="lm-section" aria-label={t('vw_lanGrantsTitle')}>
      <header>
        <h2 className="lm-h2">{t('vw_lanGrantsTitle')}</h2>
        <small>{t('vw_lanGrantsHint')}</small>
      </header>
      {grants.length === 0 ? (
        <p className="lm-muted lm-small" style={{ margin: 0 }}>
          {t('vw_lanGrantsEmpty')}
        </p>
      ) : (
        <ul className="lm-lan-list">
          {grants.map((grant) => (
            <li key={grant.id}>
              <span className="lm-person">
                <Avatar value={grant.avatar} seed={grant.fingerprint || grant.deviceName} size={32} />
                <span>
                  <strong>{grant.deviceName}</strong>
                  <small>
                    {t('vw_lanGrantCanView', {
                      board: grant.boardName || grant.boardId,
                      day: dayText(grant.createdAt, lang),
                      how: grant.shared ? t('vw_lanGrantDirect') : t('vw_lanGrantApproved'),
                    })}
                  </small>
                </span>
              </span>
              <button
                className="lm-btn small danger"
                onClick={() =>
                  gate('config', t('vw_lanRevokeAction'), () =>
                    api
                      .request('/lan/grants/' + encodeURIComponent(grant.id), { method: 'DELETE' })
                      .then(() => {
                        if (mounted.current) refresh()
                      })
                      .catch((err: unknown) => {
                        if (mounted.current)
                          setError(err instanceof Error ? err.message : t('vw_lanRevokeFailed'))
                      }),
                  )
                }
              >
                {t('vw_lanRevokeBtn')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="lm-error">{error}</p>}
    </section>
  )
}

const statusTextKeys: Record<string, MessageKey> = {
  pending: 'vw_lanStatusPending',
  approved: 'vw_lanStatusApproved',
  denied: 'vw_lanStatusDenied',
  expired: 'vw_lanStatusExpired',
  revoked: 'vw_lanStatusRevoked',
}

function Sent({ outgoing, refresh }: { outgoing: LANOutgoing[]; refresh: () => void }) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const gate = useGate()
  if (!outgoing.length) return null
  return (
    <section className="lm-section" aria-label={t('vw_lanSentTitle')}>
      <header>
        <h2 className="lm-h2">{t('vw_lanSentTitle')}</h2>
      </header>
      <ul className="lm-lan-list">
        {outgoing.map((item) => (
          <li key={item.id}>
            <span className="lm-person">
              <Avatar value={item.ownerAvatar} seed={item.fingerprint} size={32} />
              <span>
                <strong>{item.boardName}</strong>
                <small>
                  {item.ownerName} ·{' '}
                  {item.status === 'approved' && !item.code
                    ? t('vw_lanSentDirectGrant')
                    : statusTextKeys[item.status]
                      ? t(statusTextKeys[item.status])
                      : item.status}
                  {item.status === 'pending' ? t('vw_lanSentCodeSuffix', { code: item.code }) : ''}
                </small>
              </span>
            </span>
            <span className="lm-actions">
              {item.status === 'approved' && (
                <a className="lm-btn small" href={'#/lan/remote/' + encodeURIComponent(item.id)}>
                  {t('vw_lanOpenBtn')}
                </a>
              )}
              <button
                className="lm-btn small ghost"
                onClick={() =>
                  gate('config', t('vw_lanDeleteRecordBtn'), () =>
                    api
                      .request('/lan/requests/' + encodeURIComponent(item.id), { method: 'DELETE' })
                      .then(refresh),
                  )
                }
              >
                {t('vw_lanDeleteRecordBtn')}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

type ScopeService = { id: string; name: string; depth: number }

/* One board in the sharing scope: a checkbox opens the board, and expanding it narrows it to some services.
   Boards of this computer and of the account's other devices use the same row, so the levels read alike. */
function ScopeBoard({
  name,
  open,
  fixed,
  busy,
  chosen,
  services,
  loading,
  toggle,
  choose,
  expanded: onExpand,
}: {
  name: string
  open: boolean
  fixed?: boolean
  busy: boolean
  chosen?: string[]
  services?: ScopeService[]
  loading?: boolean
  toggle: () => void
  choose: (ids?: string[]) => void
  expanded?: () => void
}) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const count = services ? services.filter((s) => chosen?.includes(s.id)).length : chosen?.length || 0
  const note = !open
    ? t('vw_lanScopeNotShared')
    : chosen === undefined
      ? t('vw_lanScopeAllServices')
      : t('vw_lanScopeSelectedServices', { count })
  return (
    <div className="lm-scope-board" data-open={open || undefined}>
      <div className="lm-scope-board-row">
        <label>
          <input
            type="checkbox"
            checked={open}
            disabled={busy || fixed}
            onChange={toggle}
            aria-label={t('vw_lanScopeToggleAria', { name })}
          />
          <strong>{name}</strong>
        </label>
        <small>{note}</small>
        {open && (
          <button
            type="button"
            className="lm-scope-expand"
            aria-expanded={expanded}
            aria-label={t('vw_lanScopeExpandAria', { name })}
            onClick={() => {
              if (!expanded) onExpand?.()
              setExpanded(!expanded)
            }}
          >
            <Glyph name="chevron" size={13} />
          </button>
        )}
      </div>
      {open && expanded && (
        <div className="lm-scope-services">
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={chosen === undefined}
              onChange={() => choose(chosen === undefined ? [] : undefined)}
            />
            {t('vw_lanScopeAllFuture')}
          </label>
          {loading && <p className="lm-muted lm-small">{t('vw_lanScopeLoadingServices')}</p>}
          {services?.map((s) => (
            <label key={s.id} style={{ paddingInlineStart: Math.min(s.depth, 5) * 14 }}>
              <input
                type="checkbox"
                disabled={busy}
                checked={chosen === undefined || chosen.includes(s.id)}
                onChange={() => {
                  const ids = chosen ?? services.map((item) => item.id)
                  choose(ids.includes(s.id) ? ids.filter((id) => id !== s.id) : [...ids, s.id])
                }}
              />
              {s.name}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

/* A board of another device: its services come from the cloud copy, read when the row is first expanded. */
function DeviceScopeBoard({
  device,
  board,
  ...row
}: {
  device: string
  board: string
  name: string
  open: boolean
  busy: boolean
  chosen?: string[]
  toggle: () => void
  choose: (ids?: string[]) => void
}) {
  const { api } = useAppEnv()
  const [services, setServices] = useState<ScopeService[]>()
  const [loading, setLoading] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      controllerRef.current?.abort()
      controllerRef.current = null
    },
    [],
  )
  const load = () => {
    if (services || loading) return
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setLoading(true)
    api
      .request<CloudBoardView>(
        '/cloud/devices/' + encodeURIComponent(device) + '/boards/' + encodeURIComponent(board),
        { signal: controller.signal },
      )
      .then((view) => {
        if (!controller.signal.aborted)
          setServices(view.board.items.map((m) => ({ id: m.id, name: m.name || m.id, depth: m.depth || 0 })))
      })
      .catch(() => {
        if (!controller.signal.aborted) setServices([])
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
  }
  return <ScopeBoard {...row} services={services} loading={loading} expanded={load} />
}

/* Gives the boards opened from another device to people who may already view something here, in one confirmed step.
   Off unless ticked: without it, opening a board still gives it to nobody. */
function ShareWithViewers({
  device,
  boards,
  busy,
  refresh,
}: {
  device: string
  boards: { id: string; name: string; services?: string[] }[]
  busy: boolean
  refresh: () => void
}) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const gate = useGate()
  const [on, setOn] = useState(false)
  const [viewers, setViewers] = useState<LANViewer[]>()
  const [skipBoards, setSkipBoards] = useState<string[]>([])
  const [skipPeople, setSkipPeople] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const loadControllerRef = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      loadControllerRef.current?.abort()
      loadControllerRef.current = null
    }
  }, [])
  const load = () => {
    loadControllerRef.current?.abort()
    const controller = new AbortController()
    loadControllerRef.current = controller
    setViewers(undefined)
    api
      .request<LANViewer[]>('/lan/viewers', { signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted) setViewers(list)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : t('lanShareFailed'))
      })
  }
  const toggle = () => {
    setError('')
    setDone('')
    setSkipBoards([])
    setSkipPeople([])
    if (!on) load()
    else loadControllerRef.current?.abort()
    setOn(!on)
  }
  const lanID = (board: string) => 'cloud~' + device + '~' + board
  const chosen = boards.filter((board) => !skipBoards.includes(board.id))
  const hasAll = (viewer: LANViewer) =>
    chosen.length > 0 && chosen.every((board) => viewer.boards.includes(lanID(board.id)))
  const people = (viewers || []).filter((viewer) => !skipPeople.includes(viewer.memberId) && !hasAll(viewer))
  const flip = (list: string[], id: string) =>
    list.includes(id) ? list.filter((item) => item !== id) : [...list, id]
  const save = () => {
    setSaving(true)
    setError('')
    api
      .request<LANGrantResult>('/lan/grants', {
        method: 'POST',
        body: JSON.stringify({
          boardIds: chosen.map((board) => lanID(board.id)),
          memberIds: people.map((viewer) => viewer.memberId),
        }),
      })
      .then((result) => {
        if (!mounted.current) return
        const members = new Set(result.granted.map((grant) => grant.memberId)).size
        setDone(
          t('lanShareDone', { people: members, grants: result.granted.length }) +
            (result.existing ? t('lanShareDoneExisting', { count: result.existing }) : ''),
        )
        setOn(false)
        refresh()
      })
      .catch((err: unknown) => {
        if (!mounted.current) return
        // The list may be what changed: show it as it is now next to what went wrong.
        load()
        setError(err instanceof Error ? err.message : t('lanShareFailed'))
      })
      .finally(() => {
        if (mounted.current) setSaving(false)
      })
  }
  return (
    <div className="lm-share-viewers">
      <label className="lm-share-toggle">
        <input type="checkbox" checked={on} disabled={saving} onChange={toggle} />
        <span>
          {t('lanShareToggle')}
          <small>{t('lanShareHint')}</small>
        </span>
      </label>
      {done && (
        <p className="lm-share-done" role="status">
          {done}
        </p>
      )}
      {error && (
        <p className="lm-error" role="alert">
          {error}
        </p>
      )}
      {on && viewers && viewers.length === 0 && (
        <p className="lm-muted lm-small" style={{ margin: 0 }}>
          {t('lanShareNobody')}
        </p>
      )}
      {on && viewers && viewers.length > 0 && (
        <div className="lm-share-panel">
          <fieldset disabled={saving}>
            <legend>{t('lanShareBoards')}</legend>
            {boards.map((board) => (
              <label key={board.id}>
                <input
                  type="checkbox"
                  checked={!skipBoards.includes(board.id)}
                  onChange={() => setSkipBoards(flip(skipBoards, board.id))}
                />
                <span className="name">{board.name}</span>
                <small>
                  {board.services ? t('lanShareSome', { count: board.services.length }) : t('lanShareAll')}
                </small>
              </label>
            ))}
          </fieldset>
          <fieldset disabled={saving}>
            <legend>{t('lanSharePeople', { count: people.length })}</legend>
            {viewers.map((viewer) => (
              <label key={viewer.memberId}>
                <input
                  type="checkbox"
                  checked={hasAll(viewer) || !skipPeople.includes(viewer.memberId)}
                  disabled={hasAll(viewer)}
                  onChange={() => setSkipPeople(flip(skipPeople, viewer.memberId))}
                />
                <Avatar value={viewer.avatar} seed={viewer.fingerprint || viewer.name} size={20} />
                <span className="name">{viewer.name}</span>
                <small>
                  {hasAll(viewer)
                    ? t('lanShareAlready')
                    : t('lanShareCanSee', { count: viewer.boards.length })}
                </small>
              </label>
            ))}
          </fieldset>
          <div className="lm-actions">
            <button type="button" className="lm-btn small" disabled={saving} onClick={toggle}>
              {t('cancel')}
            </button>
            <button
              type="button"
              className="lm-btn small primary"
              disabled={saving || busy || !chosen.length || !people.length}
              onClick={() => gate('config', t('lanShareToggle'), save)}
            >
              {saving
                ? t('lanShareSaving')
                : t('lanShareSave', { boards: chosen.length, people: people.length })}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function WebAccess({ state, refresh }: { state: LANState; refresh: () => void }) {
  const { api } = useAppEnv()
  const { boardList, monitors, monitorsLoaded, cloudStatus, cloudDevices } = useAppNav()
  const { t } = useI18n()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const gate = useGate()
  const [savedScope, setSavedScope] = useState<Pick<
    LANState,
    'webBoards' | 'webServices' | 'webDeviceBoards' | 'webDeviceServices'
  > | null>(null)
  const currentScope = JSON.stringify([
    state.webBoards,
    state.webServices,
    state.webDeviceBoards,
    state.webDeviceServices,
  ])
  useEffect(() => setSavedScope(null), [currentScope])
  const effective = savedScope || state
  const selected = effective.webBoards || []
  const restricted = selected.length > 0
  const save = (body: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    api
      .request<LANState>('/lan', { method: 'PUT', body: JSON.stringify(body) })
      .then((result) => {
        if (!mounted.current) return
        setSavedScope(result)
        refresh()
      })
      .catch((err: unknown) => {
        if (!mounted.current) return
        setSavedScope(null)
        setError(err instanceof Error ? err.message : t('vw_avatarSaveFailed'))
      })
      .finally(() => {
        if (mounted.current) setBusy(false)
      })
  }
  const serviceScopes = effective.webServices || {}
  const saveServices = (board: string, ids?: string[]) => {
    gate('config', t('lanWebScopeLabel'), () => {
      const webServices = { ...serviceScopes }
      if (ids === undefined) delete webServices[board]
      else webServices[board] = ids
      setSavedScope({ ...effective, webBoards: selected, webServices })
      save({ webServices: { [board]: ids ?? null } })
    })
  }
  const otherDevices = cloudStatus?.loggedIn ? cloudDevices.filter((dev) => !dev.isCurrent) : []
  const deviceBoards = effective.webDeviceBoards || {}
  const toggleDeviceBoard = (device: string, board: string) => {
    const current = deviceBoards[device] || []
    const next = current.includes(board) ? current.filter((id) => id !== board) : [...current, board]
    gate('config', t('lanWebDevicesTitle'), () => {
      setSavedScope({
        ...effective,
        webBoards: selected,
        webDeviceBoards: { ...deviceBoards, [device]: next },
      })
      save({ webDeviceBoards: { [device]: next } })
    })
  }
  const deviceServices = effective.webDeviceServices || {}
  const saveDeviceServices = (device: string, board: string, ids?: string[]) => {
    gate('config', t('lanWebDevicesTitle'), () => {
      const forDevice = { ...(deviceServices[device] || {}) }
      if (ids === undefined) delete forDevice[board]
      else forDevice[board] = ids
      setSavedScope({ ...effective, webDeviceServices: { ...deviceServices, [device]: forDevice } })
      save({ webDeviceServices: { [device]: { [board]: ids ?? null } } })
    })
  }
  const toggleBoard = (id: string) => {
    const next = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]
    if (!next.length) {
      setError(t('lanWebScopePickOne'))
      return
    }
    gate('config', t('lanWebScopeLabel'), () => save({ webBoards: next }))
  }
  return (
    <section className="lm-section" aria-label={t('lanWebTitle')}>
      <div className="lm-switch-row">
        <div>
          <h2 className="lm-h2">{t('lanWebTitle')}</h2>
          <p className="lm-muted lm-small" style={{ margin: '6px 0 0' }}>
            {t('lanWebHint')}
          </p>
        </div>
        <button
          className="lm-switch"
          role="switch"
          aria-checked={!!state.web}
          aria-label={t('lanWebTitle')}
          disabled={busy}
          onClick={() => gate('config', t('lanWebTitle'), () => save({ web: !state.web }))}
        >
          <i />
        </button>
      </div>
      {error && <p className="lm-error">{error}</p>}
      {state.web ? (
        <div style={{ marginTop: 14, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
          {state.webAddresses && state.webAddresses.length > 0 && (
            <div style={{ display: 'grid', gap: 6 }}>
              <span className="lm-muted lm-small">{t('lanWebAddresses')}</span>
              {state.webAddresses.map((address) => (
                <div key={address} className="lm-code">
                  <code>{address}</code>
                  <CopyButton text={address} />
                </div>
              ))}
            </div>
          )}
          {state.firewall === 'blocked' && state.firewallFix ? (
            <div style={{ display: 'grid', gap: 8 }}>
              <p className="lm-reason" data-state="unknown" style={{ margin: 0 }}>
                {t('lanWebFirewallBlocked')}
              </p>
              <div className="lm-fix" aria-label={t('lanCopyCommand')}>
                <pre>{state.firewallFix}</pre>
                <CopyButton text={state.firewallFix} label={t('lanCopyCommand')} />
              </div>
            </div>
          ) : state.firewall === 'allowed' ? (
            <p className="lm-muted lm-small" style={{ margin: 0 }}>
              {t('lanWebFirewallAllowed')}
            </p>
          ) : null}
          {(boardList.length > 0 || otherDevices.length > 0) && (
            <div className="lm-web-scope" role="group" aria-label={t('lanWebScopeLabel')}>
              <div className="lm-web-scope-head">
                <span className="lm-web-scope-title">{t('lanWebScopeLabel')}</span>
              </div>
              <p className="lm-muted lm-small" style={{ margin: 0 }}>
                {t('lanWebScopeHint')}
              </p>
              {boardList.length > 0 && (
                <div className="lm-web-device" role="group" aria-label={t('lanWebLocalLabel')}>
                  <div className="lm-web-device-head">
                    <Avatar value={state.avatar} seed={state.fingerprint} size={20} />
                    <strong>{state.name || state.hostname}</strong>
                    <span className="lm-dev-self-tag">{t('cloudDeviceThis')}</span>
                    <div className="lm-seg" role="group" aria-label={t('lanWebLocalLabel')}>
                      <button
                        type="button"
                        aria-pressed={!restricted}
                        disabled={busy}
                        onClick={() => {
                          if (!restricted) return
                          gate('config', t('lanWebScopeLabel'), () => save({ webBoards: [] }))
                        }}
                      >
                        {t('lanWebScopeAll')}
                      </button>
                      <button
                        type="button"
                        aria-pressed={restricted}
                        disabled={busy}
                        onClick={() => {
                          if (restricted) return
                          const first = boardList[0]?.id
                          if (!first) return
                          gate('config', t('lanWebScopeLabel'), () => save({ webBoards: [first] }))
                        }}
                      >
                        {t('lanWebScopeSelected')}
                      </button>
                    </div>
                  </div>
                  {boardList.map((board) => {
                    const included = new Set(board.monitors)
                    const byID = new Map(monitors.map((m) => [m.id, m]))
                    const members = monitors.filter((m) => {
                      let id: string | undefined = m.id
                      const seen = new Set<string>()
                      while (id && !seen.has(id)) {
                        if (included.has(id)) return true
                        seen.add(id)
                        id = byID.get(id)?.parent
                      }
                      return false
                    })
                    return (
                      <ScopeBoard
                        key={board.id}
                        name={board.name}
                        open={!restricted || selected.includes(board.id)}
                        fixed={!restricted}
                        busy={busy || !monitorsLoaded}
                        chosen={serviceScopes[board.id]}
                        services={members.map((m) => ({ id: m.id, name: m.name, depth: m.depth || 0 }))}
                        toggle={() => toggleBoard(board.id)}
                        choose={(ids) => saveServices(board.id, ids)}
                      />
                    )
                  })}
                </div>
              )}
              {otherDevices.map((dev) => (
                <div
                  key={dev.id}
                  className="lm-web-device"
                  role="group"
                  aria-label={t('lanWebDevicesLabel', { name: dev.name })}
                >
                  <div className="lm-web-device-head">
                    <Avatar value={dev.avatar} seed={dev.id} size={20} />
                    <strong>{dev.name}</strong>
                    {!dev.online && <small>{t('lanWebDevicesOffline')}</small>}
                  </div>
                  {dev.boards.length > 0 ? (
                    dev.boards.map((board) => (
                      <DeviceScopeBoard
                        key={board.id}
                        device={dev.id}
                        board={board.id}
                        name={board.name}
                        open={(deviceBoards[dev.id] || []).includes(board.id)}
                        busy={busy}
                        chosen={deviceServices[dev.id]?.[board.id]}
                        toggle={() => toggleDeviceBoard(dev.id, board.id)}
                        choose={(ids) => saveDeviceServices(dev.id, board.id, ids)}
                      />
                    ))
                  ) : (
                    <p className="lm-muted lm-small" style={{ margin: 0 }}>
                      {t('lanWebDevicesNone')}
                    </p>
                  )}
                  {dev.boards.some((board) => (deviceBoards[dev.id] || []).includes(board.id)) && (
                    <ShareWithViewers
                      device={dev.id}
                      boards={dev.boards
                        .filter((board) => (deviceBoards[dev.id] || []).includes(board.id))
                        .map((board) => ({
                          id: board.id,
                          name: board.name,
                          services: deviceServices[dev.id]?.[board.id],
                        }))}
                      busy={busy}
                      refresh={refresh}
                    />
                  )}
                </div>
              ))}
              <p className="lm-muted lm-small" style={{ margin: 0 }}>
                {otherDevices.length > 0 ? t('lanWebDevicesHint') : t('lanWebMembersHint')}
              </p>
            </div>
          )}
        </div>
      ) : (
        <p className="lm-muted lm-small" style={{ margin: '10px 0 0' }}>
          {t('lanWebOffHint')}
        </p>
      )}
    </section>
  )
}

export function LanPage() {
  const { api, refresh: refreshAll } = useAppEnv()
  const { lan } = useAppNav()
  const { pulse } = useAppLive()
  const { t } = useI18n()
  const tick = useTick(4000)
  const requests = useResource(
    (signal) => api.request<Requests>('/lan/requests', { signal }),
    [pulse, tick],
    undefined,
    { cacheKey: 'lan-requests' },
  )
  const grants = useResource(
    (signal) => api.request<LANGrant[]>('/lan/grants', { signal }),
    [pulse, tick],
    undefined,
    { cacheKey: 'lan-grants' },
  )
  const refresh = () => {
    requests.reload()
    grants.reload()
    refreshAll()
  }
  return (
    <div className="lm-page">
      <header className="lm-head">
        <div>
          <h1 className="lm-title">{t('lanTitle')}</h1>
          <p className="lm-lead">{t('lanLead')}</p>
        </div>
      </header>
      {lan && <ProfileCard />}
      {lan ? (
        <>
          <Visibility state={lan} refresh={refresh} />
          <WebAccess state={lan} refresh={refresh} />
          <LANAccessSettings tick={tick} />
        </>
      ) : (
        <p className="lm-muted">{t('vw_lanLoadingState')}</p>
      )}
      <DepartmentsSection />
      <Incoming items={requests.value?.incoming || []} refresh={refresh} />
      <Nearby outgoing={requests.value?.outgoing || []} refresh={refresh} />
      <Grants grants={grants.value || []} refresh={refresh} />
      <Sent outgoing={requests.value?.outgoing || []} refresh={refresh} />
    </div>
  )
}

function sharedOf(remote: LANRemoteBoard): Shared {
  return {
    id: remote.id,
    boardName: remote.board.name,
    ownerName: remote.ownerName,
    ownerAvatar: remote.ownerAvatar,
    monitors: remote.board.items,
  }
}

function RemoteMissing({ copy, label }: { copy: RemoteCopy; label: string }) {
  const { t } = useI18n()
  if (!copy.gone && !copy.error) return <PageLoading label={label} />
  return (
    <div className="lm-note" data-tone="down">
      {copy.gone || copy.error}
      <a className="lm-btn small" href="#/lan">
        {t('vw_lanBackToLan')}
      </a>
    </div>
  )
}

/* How fresh the copy is; only a copy that has stopped updating for a while says so, and calmly. */
function Freshness({ copy, pill }: { copy: RemoteCopy; pill?: boolean }) {
  const { now } = useAppEnv()
  const { lang, t } = useI18n()
  useTick(5000)
  const at = copy.board?.fetchedAt || 0
  if (!at) return null
  const stale = !!copy.error && now() - at > 60_000
  const elapsed = ago(at, now(), lang, t)
  return (
    <span
      className={'lm-fresh' + (pill ? ' is-pill' : '')}
      data-stale={stale || undefined}
      title={stale ? copy.error : undefined}
    >
      <i aria-hidden="true" />
      {stale ? t('vw_lanFreshStale', { ago: elapsed }) : t('vw_lanFreshUpdated', { ago: elapsed })}
    </span>
  )
}

export function RemoteBoardPage({ id }: { id: string }) {
  const { t } = useI18n()
  const copy = useRemoteBoard(id)
  const [layout, setLayout] = useState<'list' | 'cards' | 'map'>('list')
  const remote = copy.board
  const groups = useMemo(() => groupItems(remote?.board.items || []), [remote])
  const shared = useMemo(() => remote && sharedOf(remote), [remote])
  const deviceMeta = useMemo(
    () => (remote ? resolveBoardInfoDevice(remote.board.id, remote.board.name, remote.board) : undefined),
    [remote],
  )
  if (!remote || !shared)
    return (
      <div className="lm-page">
        <RemoteMissing copy={copy} label={t('vw_lanRemoteLoadingBoard')} />
      </div>
    )
  const boardTitle = deviceMeta?.deviceName ? deviceMeta.boardLabel : remote.board.name
  return (
    <SharedScope value={shared}>
      <div className="lm-page">
        <header className="lm-head lm-head-remote">
          <div className="lm-head-main">
            <h1 className="lm-title">{boardTitle}</h1>
            <div className="lm-remote-meta">
              <span className="lm-remote-source">
                <Avatar value={remote.ownerAvatar} seed={remote.ownerName} size={20} />
                <span>{t('guestFromAccount', { name: remote.ownerName })}</span>
              </span>
              {deviceMeta?.deviceName && (
                <span className="lm-remote-device">
                  <Glyph name="computer" size={14} />
                  <span>{deviceMeta.deviceName}</span>
                </span>
              )}
              <OSBadge os={deviceMeta?.deviceOs} compact />
            </div>
            {remote.board.description && <p className="lm-lead lm-remote-desc">{remote.board.description}</p>}
          </div>
          <div className="lm-actions lm-remote-actions">
            <Freshness copy={copy} pill />
            <div className="lm-seg" role="group" aria-label={t('boardDisplayMode')}>
              <button aria-pressed={layout === 'list'} onClick={() => setLayout('list')}>
                <Glyph name="list" size={15} />
                {t('viewList')}
              </button>
              <button aria-pressed={layout === 'cards'} onClick={() => setLayout('cards')}>
                <Glyph name="cards" size={15} />
                {t('viewCards')}
              </button>
              <button aria-pressed={layout === 'map'} onClick={() => setLayout('map')}>
                <Glyph name="graph" size={15} />
                {t('viewMap')}
              </button>
            </div>
          </div>
        </header>
        <Stats board={remote.board} />
        {layout === 'map' ? (
          <BoardMap board={remote.board} remote />
        ) : layout === 'cards' ? (
          <ServiceCards groups={groups} board={remote.board} />
        ) : (
          <ServiceList groups={groups} forceOpen={false} />
        )}
      </div>
    </SharedScope>
  )
}

/* One service of someone else's board, the way its owner sees it, read-only. */
export function RemoteServicePage({ id, monitor }: { id: string; monitor: string }) {
  const { t } = useI18n()
  // ServicePage refreshes the single service directly, so share cached board metadata without a second 5s board poll.
  const copy = useRemoteBoard(id, { pollIntervalMs: 0 })
  const shared = useMemo(() => copy.board && sharedOf(copy.board), [copy.board])
  if (!shared)
    return (
      <div className="lm-page">
        <RemoteMissing copy={copy} label={t('vw_lanRemoteLoadingService')} />
      </div>
    )
  return (
    <SharedScope value={shared}>
      <Suspense
        fallback={
          <div className="lm-page">
            <PageLoading label={t('vw_lanRemoteOpeningService')} />
          </div>
        }
      >
        <ServicePage key={monitor} id={monitor} />
      </Suspense>
    </SharedScope>
  )
}
