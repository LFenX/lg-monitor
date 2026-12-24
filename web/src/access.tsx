/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { API } from './api'
import { Glyph } from './glyphs'
import { type MessageKey, type Translate, readActiveClientLocale, translate, useI18n } from './i18n'
import { inLauncher } from './launcher'
import { CopyButton, Dialog, quote } from './parts'
import { useApp } from './state'
import type { Scope } from './types'

/*
 * Permissions only come up when something is actually blocked. A page asks with askAccess(need, what);
 * the shell shows one dialog that says why this page can only look, and the concrete way out for this
 * install. Nothing in the shell advertises tokens otherwise.
 */

export type Need = 'config' | 'admin'
export type AccessRequest = { need: Need; what: string; lanKey?: boolean }

const EVENT = 'lgmon-access'

export function askAccess(need: Need, what = '', lanKey = false) {
  window.dispatchEvent(new CustomEvent<AccessRequest>(EVENT, { detail: { need, what, lanKey } }))
}

export function onAccessRequest(listener: (request: AccessRequest) => void) {
  const handle = (event: Event) => listener((event as CustomEvent<AccessRequest>).detail)
  window.addEventListener(EVENT, handle)
  return () => window.removeEventListener(EVENT, handle)
}

export function allows(scope: Scope, need: Need) {
  return need === 'admin' ? scope === 'admin' : scope === 'config' || scope === 'admin'
}

/* Runs an action when this page may, otherwise explains what would let it. */
export function useGate() {
  const { scope } = useApp()
  return (need: Need, what: string, action: () => void) => {
    if (allows(scope, need)) action()
    else askAccess(need, what)
  }
}

export function scopeName(scope: Scope, t?: Translate) {
  const tr = t ?? ((key: MessageKey) => translate(readActiveClientLocale(), key))
  if (scope === 'config') return tr('accessScopeConfig')
  if (scope === 'admin') return tr('accessScopeAdmin')
  return tr('accessScopeRead')
}

/*
 * A pasted token works either for this window only (closing it forgets the token, as before) or from now on on
 * this computer, so edit or admin mode is there again in every new window without pasting.
 */
export function TokenForm({
  complete,
  submit,
  remember = true,
}: {
  complete: (token: string, scope: Scope, keep: boolean) => void
  submit?: string
  remember?: boolean
}) {
  const { t } = useI18n()
  const submitLabel = submit ?? t('accessUseToken')
  const [value, setValue] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [keep, setKeep] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  return (
    <form
      className="lm-token"
      onSubmit={(event) => {
        event.preventDefault()
        const token = value.trim()
        if (!token) return
        setBusy(true)
        setError('')
        const candidate = new API(token)
        const controller = new AbortController()
        pending.current?.abort()
        pending.current = controller
        void candidate
          .request('/collectors', { signal: controller.signal })
          .then(() => {
            if (!controller.signal.aborted) complete(token, candidate.scope, remember && keep)
          })
          .catch((err: unknown) => {
            if (!controller.signal.aborted)
              setError(err instanceof Error ? err.message : t('accessConnectFailed'))
          })
          .finally(() => {
            if (!controller.signal.aborted) setBusy(false)
          })
      }}
    >
      <input
        className="lm-input"
        type="password"
        aria-label={t('accessTokenInputAria')}
        autoComplete="off"
        spellCheck={false}
        required
        disabled={busy}
        maxLength={512}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={t('accessTokenPlaceholder')}
      />
      <button className="lm-btn primary" disabled={busy}>
        {busy ? t('accessTokenChecking') : submitLabel}
      </button>
      {remember && (
        <div className="lm-token-keep">
          <div className="lm-seg" role="radiogroup" aria-label={t('accessTokenKeepAria')}>
            <button type="button" role="radio" aria-checked={!keep} onClick={() => setKeep(false)}>
              {t('accessTokenThisWindow')}
            </button>
            <button type="button" role="radio" aria-checked={keep} onClick={() => setKeep(true)}>
              {t('accessTokenKeepHere')}
            </button>
          </div>
          <p className="lm-muted lm-small">
            {keep
              ? t(inLauncher() ? 'accessTokenKeepHintClient' : 'accessTokenKeepHint')
              : t('accessTokenOnceHint')}
          </p>
        </div>
      )}
      {error && <p className="lm-error">{error}</p>}
    </form>
  )
}

export function tokenCommand(
  install: { executable: string; home: string } | undefined,
  need: Need,
  t?: Translate,
) {
  const program = install?.executable ? '& ' + quote(install.executable) : 'lgmon'
  const webName = t ? t('st_accessTokenWebName') : translate(readActiveClientLocale(), 'st_accessTokenWebName')
  return (
    program +
    ' token create --scope ' +
    need +
    ' --name ' +
    webName +
    (install?.home ? ' --home ' + quote(install.home) : '')
  )
}

/*
 * Older pages open native modal dialogs, which sit in the browser's top layer above any z-index. The access
 * dialog can be asked for from inside one, so it joins the top layer too and lands on top of it.
 */
function TopLayer({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
    return () => {
      if (typeof dialog.close === 'function') dialog.close()
    }
  }, [])
  return (
    <dialog ref={ref} className="lm-top-layer" onCancel={(event) => event.preventDefault()}>
      {children}
    </dialog>
  )
}

export function AccessDialog({
  request,
  local,
  close,
  login,
}: {
  request: AccessRequest
  local: boolean
  close: () => void
  login: (token: string, scope: Scope, keep: boolean) => void
}) {
  const { guide } = useApp()
  const { t } = useI18n()
  const install = guide?.install
  const { need, what } = request
  const service = install ? !install.personal : false
  const settingsFile = install?.home ? install.home + '\\config\\settings.yaml' : 'settings.yaml'
  const why =
    need === 'admin'
      ? t('st_accessWhyAdmin')
      : !local
        ? t('st_accessWhyRemote')
        : service
          ? t('st_accessWhyService')
          : t('st_accessWhyConfigRead')
  const role = need === 'admin' ? t('accessRoleAdmin') : t('accessRoleConfig')
  const cmd = tokenCommand(install, need, t)
  return (
    <TopLayer>
      <Dialog inPlace title={need === 'admin' ? t('st_accessTitleAdmin') : t('st_accessTitleConfig')} close={close}>
        <p style={{ margin: 0 }}>
          {what ? <strong>{what}</strong> : t('st_accessThisAction')}
          {t('st_accessNeedsPermRest', { role, why })}
        </p>
        <ol className="lm-access-ways">
          {need === 'config' && local && (
            <li>
              <strong>{t('st_accessLocalEditHeading')}</strong>
              <span>
                {t('st_accessLocalEditPrefix')}
                <code>{settingsFile}</code>
                {service ? t('st_accessLocalEditAdd') : t('st_accessLocalEditChange')}
                <code>localAccess: config</code>
                {t('st_accessLocalEditSuffix')}
              </span>
            </li>
          )}
          <li>
            <strong>{need === 'config' && local ? t('st_accessOrUseToken') : t('st_accessUseTokenHeading')}</strong>
            <span>{service ? t('st_accessRunTokenCmdService') : t('st_accessRunTokenCmd')}</span>
            <div className="lm-code">
              <code>{cmd}</code>
              <CopyButton text={cmd} />
            </div>
            <TokenForm complete={login} />
          </li>
        </ol>
        <p className="lm-muted lm-small" style={{ margin: 0 }}>
          <Glyph name="agent" size={14} /> {t('st_accessAgentAlternative')}
        </p>
      </Dialog>
    </TopLayer>
  )
}

/* A one-line note on read-only pages that still explains itself and offers the way out. */
export function ReadOnlyNote({ need = 'config', what }: { need?: Need; what: string }) {
  const { scope } = useApp()
  const { t } = useI18n()
  if (allows(scope, need)) return null
  return (
    <div className="lm-note" data-tone="info" role="note">
      <Glyph name="lock" size={16} />
      <span>
        {t('accessReadOnlyLine', {
          what,
          role: need === 'admin' ? t('accessRoleAdmin') : t('accessRoleConfig'),
        })}
      </span>
      <button className="lm-btn small" onClick={() => askAccess(need, what)}>
        {t('accessHowToGet')}
      </button>
    </div>
  )
}
