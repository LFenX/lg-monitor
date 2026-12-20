/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import { API, APIError } from './api'
import { BrandMark } from './brand'
import { Glyph } from './glyphs'
import { getLocaleOption, useI18n } from './i18n'
import { useCopy } from './kit'
import type { License } from './license'
import type { SettingsMessageKey } from './locales/zh-settings'
import { isCoarsePointer, isIMEEvent, lockBodyScroll, useModalFocusTrap } from './viewport'

const sessionKey = 'lgmon-license-admin'

type Device = { id: string; name: string; version?: string; firstSeen: number; lastSeen: number }
type AdminDevice = { id: string; name: string; version?: string; createdAt: number; lastSeen?: number }
type Key = {
  id: string
  label: string
  createdAt: number
  expiresAt: number
  maxDevices: number
  revokedAt: number
  state: 'active' | 'revoked' | 'expired'
  devices: Device[]
}

const stateKeys: Record<Key['state'], SettingsMessageKey> = {
  active: 'st_licStateActive',
  revoked: 'st_licStateRevoked',
  expired: 'st_licStateExpired',
}

function ThisComputer({ license, busy, adopt }: { license?: License; busy: boolean; adopt: () => void }) {
  const { t } = useI18n()
  if (license?.admin)
    return (
      <div className="lm-admin-me" data-admin="">
        <span className="lm-admin-me-mark" aria-hidden="true">
          <Glyph name="check" size={16} />
        </span>
        <span className="lm-admin-me-t">
          <b>{t('st_licThisIsAdminTitle')}</b>
          <small>{t('st_licThisIsAdminHint')}</small>
        </span>
      </div>
    )
  return (
    <div className="lm-admin-me">
      <span className="lm-admin-me-mark" aria-hidden="true">
        <Glyph name="computer" size={16} />
      </span>
      <span className="lm-admin-me-t">
        <b>{t('st_licThisNotAdminTitle')}</b>
        <small>{t('st_licThisNotAdminHint')}</small>
      </span>
      <button className="lm-btn small primary" disabled={busy} onClick={adopt}>
        {t('st_licSetAdminBtn')}
      </button>
    </div>
  )
}

export function LicenseConsole({
  api,
  license,
  close,
  changed,
}: {
  api: API
  license?: License
  close: () => void
  changed: () => void
}) {
  const [session, setSession] = useState(() => {
    try {
      return sessionStorage.getItem(sessionKey) || ''
    } catch {
      return ''
    }
  })
  const [password, setPassword] = useState(''),
    [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [keys, setKeys] = useState<Key[]>(),
    [fresh, setFresh] = useState<{ key: string; label: string }>(),
    [open, setOpen] = useState(''),
    [admins, setAdmins] = useState<AdminDevice[]>(),
    [removing, setRemoving] = useState('')
  const [label, setLabel] = useState(''),
    [days, setDays] = useState(7),
    [devices, setDevices] = useState(1),
    [autoTried, setAutoTried] = useState(false)
  const { lang, t } = useI18n()
  const { copied, copy } = useCopy()
  const when = (ms: number) =>
    ms
      ? new Date(ms).toLocaleString(getLocaleOption(lang).intlLocale, {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : t('st_licNeverExpires')
  const admin = <T,>(body: Record<string, unknown>, what: string) => {
    setBusy(what)
    setError('')
    return api
      .request<T>('/license/admin', { method: 'POST', body: JSON.stringify({ session, ...body }) })
      .catch((err: unknown) => {
        if (err instanceof APIError && err.status === 401) {
          setSession('')
          try {
            sessionStorage.removeItem(sessionKey)
          } catch {
            // Nothing kept.
          }
        }
        setError(err instanceof Error ? err.message : t('st_licOpFailed'))
        throw err
      })
      .finally(() => setBusy(''))
  }
  useEffect(() => {
    if (session || autoTried || !license?.whitelistAdmin) return
    setAutoTried(true)
    setBusy('auto_login')
    api
      .request<{ session: string }>('/license/admin', {
        method: 'POST',
        body: JSON.stringify({ action: 'auto_login' }),
      })
      .then((value) => {
        if (!value?.session) return
        setSession(value.session)
        try {
          sessionStorage.setItem(sessionKey, value.session)
        } catch {
          // The session lasts while this window is open.
        }
      })
      .catch(() => {
        // Fall back silently to the password form when auto-login is unavailable.
      })
      .finally(() => setBusy(''))
  }, [api, session, autoTried, license?.whitelistAdmin])
  const load = () =>
    admin<{ keys: Key[] }>({ action: 'keys' }, 'keys')
      .then((value) => setKeys(value.keys))
      .catch(() => undefined)
  const loadAdmins = () =>
    api
      .request<{ devices: AdminDevice[] }>('/license/admin', {
        method: 'POST',
        body: JSON.stringify({ session, action: 'admin_devices' }),
      })
      .then((value) => setAdmins(Array.isArray(value?.devices) ? value.devices : []))
      .catch(() => setAdmins(undefined))
  useEffect(() => {
    if (!session) return
    void load()
    void loadAdmins()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session])
  const panelRef = useRef<HTMLDivElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  useModalFocusTrap(panelRef, true, '.lm-select-pop, dialog[open]')
  useEffect(() => {
    if (!session && !isCoarsePointer()) {
      passwordRef.current?.focus({ preventScroll: true })
    }
  }, [session])
  useEffect(() => {
    const releaseScroll = lockBodyScroll()
    const key = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented || event.key !== 'Escape') return
      if (document.querySelector('dialog[open], .lm-select-pop')) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', key)
    return () => {
      releaseScroll()
      window.removeEventListener('keydown', key)
    }
  }, [close])
  return (
    <div className="lm-admin" role="dialog" aria-modal="true" aria-label={t('st_licConsoleTitle')}>
      <div ref={panelRef} tabIndex={-1} className="lm-admin-panel" data-step={session ? 'console' : 'login'}>
        <header>
          <span className="lm-admin-title">
            <BrandMark size={26} />
            <b>{t('st_licConsoleTitle')}</b>
            {session && <small>{t('st_licSignedIn')}</small>}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            {session && (
              <button
                type="button"
                className="lm-btn small primary"
                onClick={() => {
                  close()
                  window.location.hash = '#/admin/growth'
                }}
              >
                <Glyph name="graph" size={14} />
                {t('growthOpenBtn')}
              </button>
            )}
            <button className="lm-admin-close" onClick={close} aria-label={t('close')}>
              <Glyph name="close" size={16} />
            </button>
          </div>
        </header>
        {!session ? (
          busy === 'auto_login' ? (
            <div className="lm-admin-login">
              <p>{t('st_licAutoLoginMsg')}</p>
            </div>
          ) : (
            <form
              className="lm-admin-login"
              onSubmit={(event) => {
                event.preventDefault()
                admin<{ session: string }>({ action: 'login', password }, 'login')
                  .then((value) => {
                    setSession(value.session)
                    setPassword('')
                    try {
                      sessionStorage.setItem(sessionKey, value.session)
                    } catch {
                      // The session lasts while this window is open.
                    }
                  })
                  .catch(() => undefined)
              }}
            >
              <p>{t('st_licLoginIntro')}</p>
              <input
                ref={passwordRef}
                className="lm-input"
                type="password"
                aria-label={t('st_licAdminPassword')}
                placeholder={t('st_licAdminPassword')}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button className="lm-btn primary" disabled={!!busy || !password}>
                {busy === 'login' ? t('st_licSigningIn') : t('st_licSignInBtn')}
              </button>
            </form>
          )
        ) : (
          <div className="lm-admin-body">
            <ThisComputer
              license={license}
              busy={!!busy}
              adopt={() =>
                admin({ action: 'adopt' }, 'adopt')
                  .then(() => {
                    changed()
                    void loadAdmins()
                  })
                  .catch(() => undefined)
              }
            />
            <section className="lm-admin-new" aria-label={t('st_licNewKeyTitle')}>
              <h2>{t('st_licNewKeyTitle')}</h2>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  admin<{ key: string }>({ action: 'create', label, days, maxDevices: devices }, 'create')
                    .then((value) => {
                      setFresh({ key: value.key, label })
                      setLabel('')
                      void load()
                    })
                    .catch(() => undefined)
                }}
              >
                <label>
                  {t('st_licRecipientLabel')}
                  <input
                    className="lm-input"
                    value={label}
                    maxLength={60}
                    placeholder={t('st_licRecipientPlaceholder')}
                    onChange={(event) => setLabel(event.target.value)}
                  />
                </label>
                <label>
                  {t('st_licValidityLabel')}
                  <select
                    className="lm-input"
                    value={days}
                    onChange={(event) => setDays(Number(event.target.value))}
                  >
                    {[1, 3, 7, 14, 30, 90, 365].map((value) => (
                      <option key={value} value={value}>
                        {t('st_licDaysOption', { days: value })}
                      </option>
                    ))}
                    <option value={0}>{t('st_licNeverExpires')}</option>
                  </select>
                </label>
                <label>
                  {t('st_licMaxDevicesLabel')}
                  <select
                    className="lm-input"
                    value={devices}
                    onChange={(event) => setDevices(Number(event.target.value))}
                  >
                    {[1, 2, 3, 5, 10].map((value) => (
                      <option key={value} value={value}>
                        {t('st_licDevicesOption', { count: value })}
                      </option>
                    ))}
                    <option value={0}>{t('st_licUnlimited')}</option>
                  </select>
                </label>
                <button className="lm-btn primary" disabled={!!busy || !label.trim()}>
                  {busy === 'create' ? t('st_licGenerating') : t('st_licGenerateBtn')}
                </button>
              </form>
              {fresh && (
                <div className="lm-admin-fresh" role="status">
                  <span>
                    {t('st_licFreshKeyPrefix', { label: fresh.label })}
                    <b>{t('st_licFreshKeyOnce')}</b>
                    {t('st_licFreshKeyColon')}
                  </span>
                  <code>{fresh.key}</code>
                  <button className="lm-btn small" onClick={() => copy(fresh.key)}>
                    <Glyph name={copied ? 'check' : 'copy'} size={14} />
                    {copied ? t('copied') : t('copy')}
                  </button>
                </div>
              )}
            </section>
            <section aria-label={t('st_licSectionKeysAria')}>
              <header className="lm-admin-list-head">
                <h2>
                  {t('st_licAllKeysTitle')}
                  {keys ? ' · ' + keys.length : ''}
                </h2>
              </header>
              {!keys ? (
                <p className="lm-muted lm-small">{t('loading')}</p>
              ) : keys.length === 0 ? (
                <p className="lm-muted lm-small">{t('st_licNoKeys')}</p>
              ) : (
                <ul className="lm-admin-keys">
                  {keys.map((item) => (
                    <li key={item.id} data-state={item.state}>
                      <div className="lm-admin-key">
                        <span className="lm-admin-chip">{t(stateKeys[item.state])}</span>
                        <span className="lm-admin-key-t">
                          <b>{item.label}</b>
                          <small>
                            {item.expiresAt
                              ? t('st_licExpiresPrefix', { time: when(item.expiresAt) })
                              : t('st_licNeverExpires')}{' '}
                            ·{' '}
                            {t('st_licDevicesCount', {
                              used: item.devices.length,
                              max: item.maxDevices ? ' / ' + item.maxDevices : '',
                            })}{' '}
                            · {t('st_licCreatedAt', { time: when(item.createdAt) })}
                          </small>
                        </span>
                        <button
                          className="lm-btn small ghost"
                          onClick={() => setOpen(open === item.id ? '' : item.id)}
                        >
                          {open === item.id ? t('st_licCollapseBtn') : t('st_licDevicesBtn')}
                        </button>
                        <button
                          className="lm-btn small"
                          disabled={!!busy}
                          onClick={() =>
                            admin({ action: 'update', id: item.id, extendDays: 7 }, item.id)
                              .then(load)
                              .catch(() => undefined)
                          }
                        >
                          {t('st_licExtend7d')}
                        </button>
                        <button
                          className={'lm-btn small' + (item.state === 'revoked' ? '' : ' danger')}
                          disabled={!!busy}
                          onClick={() =>
                            admin(
                              item.state === 'revoked'
                                ? { action: 'update', id: item.id, restore: true }
                                : { action: 'update', id: item.id, revoke: true },
                              item.id,
                            )
                              .then(load)
                              .catch(() => undefined)
                          }
                        >
                          {item.state === 'revoked' ? t('st_licRestoreBtn') : t('st_licRevokeBtn')}
                        </button>
                      </div>
                      {open === item.id && (
                        <ul className="lm-admin-devices">
                          {item.devices.length ? (
                            item.devices.map((device) => (
                              <li key={device.id}>
                                <span>
                                  <b>{device.name}</b>
                                  <small>
                                    {device.version ? 'lgmon ' + device.version + ' · ' : ''}
                                    {t('st_licLastSeen', { time: when(device.lastSeen) })}
                                  </small>
                                </span>
                                <button
                                  className="lm-btn small danger"
                                  disabled={!!busy}
                                  onClick={() =>
                                    admin(
                                      { action: 'remove_device', id: item.id, device: device.id },
                                      device.id,
                                    )
                                      .then(load)
                                      .catch(() => undefined)
                                  }
                                >
                                  {t('st_licRemoveThisDevice')}
                                </button>
                              </li>
                            ))
                          ) : (
                            <li className="lm-muted lm-small">{t('st_licNoKeyDevices')}</li>
                          )}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section aria-label={t('st_licAdminDevicesTitle')}>
              <header className="lm-admin-list-head">
                <h2>
                  {t('st_licAdminDevicesTitle')}
                  {admins ? ' · ' + admins.length : ''}
                </h2>
              </header>
              {!admins ? (
                <p className="lm-muted lm-small">{t('loading')}</p>
              ) : admins.length === 0 ? (
                <p className="lm-muted lm-small">{t('st_licNoAdminDevices')}</p>
              ) : (
                <ul className="lm-admin-admins">
                  {admins.map((device) => {
                    const here = !!license?.device && device.id === license.device
                    return (
                      <li key={device.id}>
                        <span className="lm-admin-key-t">
                          <b>
                            {device.name}
                            {here && <em className="lm-admin-here">{t('st_licHereTag')}</em>}
                          </b>
                          <small>
                            {device.version ? 'lgmon ' + device.version + ' · ' : ''}
                            {t('st_licAdoptedAt', { time: when(device.createdAt) })}
                            {device.lastSeen
                              ? ' · ' + t('st_licLastSeen', { time: when(device.lastSeen) })
                              : ''}
                          </small>
                        </span>
                        <button
                          className="lm-btn small danger"
                          disabled={!!busy}
                          title={here ? t('st_licRemoveHereTitle') : t('st_licRemoveOtherTitle')}
                          onClick={() => {
                            if (removing !== device.id) return setRemoving(device.id)
                            setRemoving('')
                            admin({ action: 'remove_admin', device: device.id }, device.id)
                              .then(() => {
                                void loadAdmins()
                                if (here) changed()
                              })
                              .catch(() => undefined)
                          }}
                        >
                          {removing === device.id
                            ? here
                              ? t('st_licConfirmRemoveHere')
                              : t('st_licConfirmRemove')
                            : t('st_licRemoveBtn')}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          </div>
        )}
        {error && (
          <p className="lm-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
