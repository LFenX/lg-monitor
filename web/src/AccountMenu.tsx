/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AnchorHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { allows, askAccess, useGate } from './access'
import { isAndroidApp, triggerAndroidHaptic } from './android'
import { Avatar } from './AvatarBadge'
import { departmentTree, flatten, useDepartments } from './departments'
import { Glyph } from './glyphs'
import { ensureLocaleNamespace, useI18n } from './i18n'
import { LanguageSwitcher } from './LanguageSwitcher'
import { Dialog } from './parts'
import { openStyleStudio } from './uidiy-theme'
import { useSystemRestart } from './restart'
import { useApp } from './state'
import { forgetKeptToken, hasKeptToken } from './tokens'
import type { Profile } from './types'
import { getVisualViewportRect, isIMEEvent } from './viewport'

const LazyAvatarPicker = lazy(() =>
  Promise.all([import('./AvatarPickerDialog'), ensureLocaleNamespace('views')]).then(([mod]) => ({
    default: mod.AvatarPickerDialog,
  })),
)

type MenuPos = { left: number; top?: number; bottom?: number; maxHeight: number; flipUp?: boolean }

function placeAccountMenu(anchor: HTMLElement, width = 244): MenuPos {
  const rect = anchor.getBoundingClientRect()
  const vp = getVisualViewportRect()
  const pad = 10
  const w = Math.min(width, Math.max(200, vp.width - pad * 2))
  // Align right edge with the avatar trigger, clamped safely inside the visual viewport.
  const preferredLeft = rect.right - w
  const left = Math.max(vp.left + pad, Math.min(preferredLeft, vp.right - pad - w))
  const spaceBelow = vp.bottom - rect.bottom - pad - 8
  const spaceAbove = rect.top - vp.top - pad - 8
  if (spaceBelow < 220 && spaceAbove > spaceBelow) {
    const winH = window.innerHeight || document.documentElement.clientHeight || vp.bottom
    const bottom = Math.max(pad, Math.round(winH - rect.top + 8))
    return { left: Math.round(left), bottom, maxHeight: Math.max(180, Math.round(spaceAbove)), flipUp: true }
  }
  const top = Math.min(rect.bottom + 8, Math.max(vp.top + pad, vp.bottom - 180))
  return { left: Math.round(left), top: Math.round(top), maxHeight: Math.max(180, Math.round(vp.bottom - top - pad)) }
}

/*
 * Local device avatar button + floating account popover menu.
 * Shared across the desktop top bar (right of the cloud email pill), the mobile/Android top bar & drawer,
 * and the compact #/start window so users can change their avatar or jump to account settings from any screen.
 */
export function AccountMenu({
  size = 26,
  onNavigate,
  linkProps,
}: {
  size?: number
  onNavigate?: () => void
  linkProps?: (href: string, after?: () => void) => AnchorHTMLAttributes<HTMLAnchorElement>
}) {
  const { api, data, lan, scope, guest, refresh, showProfile, cloudStatus, cloudDevices } = useApp()
  const { t } = useI18n()
  const gate = useGate()
  const [picking, setPicking] = useState(false)
  const [open, setOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<MenuPos | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmRestart, setConfirmRestart] = useState(false)
  const { restarting, restartMessage, restartError, triggerRestart } = useSystemRestart(api)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement | null>(null)
  const departments = useDepartments(open && !!lan)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    setMenuPos(placeAccountMenu(triggerRef.current))
  }, [open])

  const hasMenuPos = menuPos !== null
  useEffect(() => {
    if (!open || !hasMenuPos) return
    const first = popRef.current?.querySelector<HTMLElement>(
      '[role="menuitem"]:not([disabled]), button:not([disabled]), a[href]',
    )
    first?.focus({ preventScroll: true })
  }, [open, hasMenuPos])

  useEffect(() => {
    if (!open) return
    const onOutside = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isIMEEvent(event) || event.defaultPrevented) return
      if (
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"], .lm-lang-popover, .lm-menu-list',
        )
      ) {
        setOpen(false)
        return
      }
      if (event.key === 'Escape') {
        if (popRef.current?.querySelector('.lm-lang-radio-list')) return
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus({ preventScroll: true })
        return
      }
      if (event.key === 'Tab') {
        triggerRef.current?.focus({ preventScroll: true })
        setOpen(false)
        return
      }
      if (
        event.key === 'ArrowDown' ||
        event.key === 'ArrowUp' ||
        event.key === 'Home' ||
        event.key === 'End'
      ) {
        // Defer arrow navigation when focus is inside the nested LanguageSwitcher submenu.
        if (event.target instanceof Element && event.target.closest('.lm-lang-radio-list')) return
        const items = popRef.current
          ? Array.from(popRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]')).filter(
              (el) => !el.closest('.lm-lang-radio-list'),
            )
          : []
        if (!items.length) return
        const cur = items.indexOf(document.activeElement as HTMLElement)
        let nextIdx = 0
        if (event.key === 'ArrowDown') nextIdx = cur < 0 ? 0 : (cur + 1) % items.length
        else if (event.key === 'ArrowUp') nextIdx = cur < 0 ? items.length - 1 : (cur - 1 + items.length) % items.length
        else if (event.key === 'Home') nextIdx = 0
        else if (event.key === 'End') nextIdx = items.length - 1
        event.preventDefault()
        items[nextIdx]?.focus({ preventScroll: true })
      }
    }
    const onHash = () => setOpen(false)
    let syncRaf = 0
    const sync = (event?: Event) => {
      if (event?.target instanceof Node && popRef.current?.contains(event.target)) return
      if (syncRaf) return
      if (typeof requestAnimationFrame === 'function') {
        syncRaf = requestAnimationFrame(() => {
          syncRaf = 0
          if (triggerRef.current) setMenuPos(placeAccountMenu(triggerRef.current))
        })
      } else if (triggerRef.current) {
        setMenuPos(placeAccountMenu(triggerRef.current))
      }
    }
    document.addEventListener('pointerdown', onOutside)
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('focusin', onOutside)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('hashchange', onHash)
    window.addEventListener('resize', sync, { passive: true })
    window.addEventListener('lgmon-vv', sync)
    window.addEventListener('scroll', sync, { passive: true, capture: true })
    return () => {
      if (syncRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(syncRaf)
      document.removeEventListener('pointerdown', onOutside)
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('focusin', onOutside)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener('resize', sync)
      window.removeEventListener('lgmon-vv', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [open])

  const currentCloudDev = cloudDevices.find((dev) => dev.isCurrent)
  if (guest || (!lan && !currentCloudDev)) return null

  const displayName =
    cloudStatus?.deviceName || lan?.name || lan?.hostname || currentCloudDev?.name || t('cloudDeviceThis')
  const avatarValue = lan?.avatar ?? currentCloudDev?.avatar
  const avatarSeed = lan?.fingerprint || cloudStatus?.deviceId || currentCloudDev?.id || 'self'
  const editable = !data || allows(scope, 'config')
  const android = isAndroidApp()
  const me = departments.value?.me
  const mine = flatten(departmentTree(departments.value)).filter((item) =>
    item.people.some((person) => person.key === me),
  )

  const navAttrs = (href: string): AnchorHTMLAttributes<HTMLAnchorElement> => {
    const after = () => {
      setOpen(false)
      onNavigate?.()
    }
    if (linkProps) return linkProps(href, after)
    return {
      href,
      onClick: after,
    }
  }

  const shuffle = () => {
    setBusy(true)
    setError('')
    api
      .request<Profile>('/profile', { method: 'PUT', body: JSON.stringify({ shuffle: true }) })
      .then((saved) => {
        if (saved?.avatar !== undefined) showProfile(saved)
        refresh()
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : t('startShuffleFailed')))
      .finally(() => setBusy(false))
  }

  const portalRoot =
    typeof document !== 'undefined'
      ? document.fullscreenElement instanceof HTMLElement
        ? document.fullscreenElement
        : document.body
      : null

  return (
    <div className="lm-me">
      {picking && (
        <Suspense fallback={null}>
          <LazyAvatarPicker
            value={avatarValue}
            seed={avatarSeed}
            save={(avatar) =>
              api
                .request<Profile>('/profile', { method: 'PUT', body: JSON.stringify({ avatar }) })
                .then((saved) => {
                  if (saved?.avatar !== undefined) showProfile(saved)
                  refresh()
                })
            }
            close={() => setPicking(false)}
          />
        </Suspense>
      )}
      {confirmRestart && (
        <Dialog title={t('restartConfirmTitle')} close={() => setConfirmRestart(false)}>
          <p style={{ margin: '0 0 18px', fontSize: 13.5, lineHeight: 1.6, color: 'var(--text-2)' }}>
            {t('restartConfirmBody')}
          </p>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="lm-btn" onClick={() => setConfirmRestart(false)}>
              {t('storageCancelBtn')}
            </button>
            <button
              type="button"
              className="lm-btn primary"
              onClick={() => {
                setConfirmRestart(false)
                void triggerRestart()
              }}
            >
              {t('restartConfirmBtn')}
            </button>
          </div>
        </Dialog>
      )}
      <button
        ref={triggerRef}
        type="button"
        className="lm-me-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('startMyAccountAria', { name: displayName })}
        title={displayName}
        onClick={() => {
          triggerAndroidHaptic('tap')
          setOpen((value) => !value)
        }}
      >
        <Avatar value={avatarValue} seed={avatarSeed} size={size} />
      </button>
      {open &&
        menuPos &&
        portalRoot &&
        createPortal(
          <div
            ref={popRef}
            className="lm-me-menu"
            role="menu"
            aria-label={t('sh_acctMenuAria')}
            style={{
              left: menuPos.left,
              top: menuPos.top,
              bottom: menuPos.bottom,
              maxHeight: menuPos.maxHeight,
              transformOrigin: menuPos.flipUp ? 'bottom right' : undefined,
            }}
          >
            <div className="lm-me-card">
              <button
                type="button"
                className="lm-me-face"
                data-busy={busy || undefined}
                aria-label={t('sh_acctChangeAvatar')}
                title={t('sh_acctChangeAvatar')}
                onClick={() => {
                  setOpen(false)
                  gate('config', t('sh_acctChangeAvatarShort'), () => setPicking(true))
                }}
              >
                <Avatar value={avatarValue} seed={avatarSeed} size={40} />
              </button>
              <span className="lm-me-text">
                <b title={displayName}>{displayName}</b>
                {cloudStatus?.loggedIn && cloudStatus.email && (
                  <small className="lm-me-email" title={cloudStatus.email}>
                    {cloudStatus.email}
                  </small>
                )}
                {lan &&
                  (departments.value ? (
                    mine.length ? (
                      <span className="lm-me-depts" aria-label={t('sh_acctDepartmentsAria')}>
                        {mine.map((item) => (
                          <span key={item.key} className="lm-me-dept" title={item.name}>
                            <Avatar value={item.avatar} seed={item.key} size={16} />
                            <span>{item.name}</span>
                          </span>
                        ))}
                      </span>
                    ) : (
                      <small>{t('sh_acctNoDepartment')}</small>
                    )
                  ) : (
                    <small>{t('sh_acctLoadingDepts')}</small>
                  ))}
              </span>
            </div>
            {(error || restartError) && <p className="lm-me-error">{error || restartError}</p>}
            {restarting && (
              <p className="lm-me-error" style={{ color: 'var(--text-2)' }}>
                {restartMessage || t('restartWaiting')}
              </p>
            )}
            <div className="lm-me-actions">
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  setOpen(false)
                  gate('config', t('sh_acctChangeAvatarShort'), () => setPicking(true))
                }}
              >
                <Glyph name="sparkle" size={15} />
                {t('startChooseAvatar')}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  if (!editable) {
                    setOpen(false)
                    askAccess('config', t('sh_acctChangeAvatarShort'))
                    return
                  }
                  shuffle()
                }}
              >
                <Glyph name="refresh" size={15} />
                {busy ? t('sh_acctShuffling') : t('startRandomAvatar')}
              </button>
              <a role="menuitem" {...navAttrs('#/settings/account')}>
                <Glyph name="cloud" size={15} />
                {t('paneAccount')}
              </a>
              <a role="menuitem" {...navAttrs('#/lan')}>
                <Glyph name="lan" size={15} />
                {t('startLanDept')}
                {(lan?.pending || 0) > 0 && <em>{lan!.pending}</em>}
              </a>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  onNavigate?.()
                  openStyleStudio()
                }}
              >
                <Glyph name="sparkle" size={15} />
                {t('uidiySettingsRowTitle')}
              </button>
              <LanguageSwitcher variant="menu" />
              <a role="menuitem" {...navAttrs('#/settings/general')}>
                <Glyph name="settings" size={15} />
                {t('settings')}
              </a>
              {!android && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={restarting}
                  onClick={() => {
                    setOpen(false)
                    gate('config', t('restartServiceBtn'), () => setConfirmRestart(true))
                  }}
                >
                  <Glyph name="refresh" size={15} />
                  {restarting ? t('restartInProgress') : t('restartServiceBtn')}
                </button>
              )}
              {!editable ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false)
                    askAccess('config', t('sh_acctEditProfileScope'))
                  }}
                >
                  <Glyph name="key" size={15} />
                  {t('startGetAccess')}
                </button>
              ) : (
                hasKeptToken() && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false)
                      forgetKeptToken()
                    }}
                  >
                    <Glyph name="key" size={15} />
                    {t('startForgetToken')}
                  </button>
                )
              )}
            </div>
          </div>,
          portalRoot,
        )}
    </div>
  )
}
