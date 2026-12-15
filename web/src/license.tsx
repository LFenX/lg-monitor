/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { API } from './api'
import {
  androidDeviceCopy,
  isAndroidApp,
  readAndroidClipboard,
  syncAndroidTheme,
  triggerAndroidHaptic,
} from './android'
import { BrandMark, Wordmark } from './brand'
import { isCoarsePointer } from './viewport'
import './license.css'

const LicenseConsole = lazy(() =>
  import('./LicenseConsole').then((value) => ({ default: value.LicenseConsole })),
)
const AndroidHostSwitcherDialog = lazy(() =>
  import('./AndroidSettings').then((value) => ({ default: value.AndroidHostSwitcherDialog })),
)

/*
 * The beta gate. A release built to require a beta key shows this page until one is entered; the key is checked
 * with the owner's license service and kept on this computer, and when it is revoked or runs out, the page comes
 * back. Ordinary builds answer "off" and never show it.
 *
 * The owner's console hides behind a triple click on the lgmon mark, on any computer: sign in with the admin
 * password, create keys with a validity and a computer limit, take keys or single computers back, and mark
 * computers as the owner's own (admin devices, as many as they like), which need no key.
 */

export type License = {
  enforced: boolean
  state: 'off' | 'active' | 'missing' | 'expired' | 'revoked' | 'stale'
  label?: string
  expiresAt?: number
  admin?: boolean
  /* This computer's ID with the license service, so the console can point it out among the admin devices. */
  device?: string
  problem?: string
  /* True when the signed-in cloud account is in the admin email whitelist and may skip the admin password. */
  whitelistAdmin?: boolean
}

const LicenseContext = createContext<{ license?: License }>({})

export function useLicense() {
  return useContext(LicenseContext)
}

const ADMIN_EVENT = 'lgmon-license-admin'

/* Three clicks within a moment open the owner's console; one or two do what the mark always did. */
export function useTripleClick() {
  const clicks = useRef<number[]>([])
  return (event: MouseEvent) => {
    const now = event.timeStamp
    clicks.current = [...clicks.current.filter((at) => now - at < 650), now]
    if (clicks.current.length >= 3) {
      clicks.current = []
      event.preventDefault()
      window.dispatchEvent(new Event(ADMIN_EVENT))
    }
  }
}

function blocked(license?: License) {
  return !!license && license.enforced && license.state !== 'active' && license.state !== 'off'
}

const reasons: Record<string, string> = {
  missing: 'lgmon 正在内测。输入管理员发给你的内测密钥就能开始使用，激活后这台电脑会记住它。',
  expired: '你的内测密钥已经到期。向管理员要一个新的密钥，输入后继续使用。',
  revoked: '这台电脑的内测资格已被收回。需要继续使用的话，向管理员要一个新的密钥。',
  stale: '已经有一段时间没能和授权服务核对了。连上网络后会自动恢复，也可以重新输入密钥。',
}

/* Shapes what is typed or pasted into LGMON-XXXXX-XXXXX-XXXXX-XXXXX, without fighting someone typing the prefix. */
export function format(value: string) {
  const plain = value.toUpperCase().replace(/[^0-9A-Z]/g, '')
  if ('LGMON'.startsWith(plain)) return plain
  const body = (plain.startsWith('LGMON') ? plain.slice(5) : plain).slice(0, 20)
  const groups = body.match(/.{1,5}/g) || []
  return 'LGMON' + (groups.length ? '-' + groups.join('-') : '')
}

function Gate({ api, license, done }: { api: API; license: License; done: () => void }) {
  const android = isAndroidApp()
  const [key, setKey] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [pasteHint, setPasteHint] = useState(''),
    [hostOpen, setHostOpen] = useState(false)
  const triple = useTripleClick()
  useEffect(() => {
    if (!android) return
    const dark = document.documentElement.dataset.theme === 'dark'
    syncAndroidTheme(dark ? 'dark' : 'light')
  }, [android])
  const handlePaste = async () => {
    setError('')
    setPasteHint('')
    let clip = readAndroidClipboard()
    if (!clip && navigator.clipboard?.readText) {
      try {
        clip = (await navigator.clipboard.readText()).trim()
      } catch {
        clip = ''
      }
    }
    if (!clip) {
      setPasteHint('剪贴板为空，请先复制内测密钥后再点粘贴')
      return
    }
    const formatted = format(clip)
    setKey(formatted)
    triggerAndroidHaptic('confirm')
    if (formatted.length < 29) {
      setPasteHint('已粘贴剪贴板内容，请核对密钥是否完整')
    }
  }
  useEffect(() => {
    if (license.state !== 'missing' || navigator.doNotTrack === '1' ||
        (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl) return
    let sent = false
    let sending = false
    const report = () => {
      if (sent || sending || document.visibilityState !== 'visible') return
      sending = true
      void api.request('/license/gate-seen', { method: 'POST' })
        .then(() => { sent = true })
        .catch(() => undefined)
        .finally(() => { sending = false })
    }
    report()
    const retry = window.setInterval(report, 60_000)
    document.addEventListener('visibilitychange', report)
    window.addEventListener('online', report)
    return () => {
      window.clearInterval(retry)
      document.removeEventListener('visibilitychange', report)
      window.removeEventListener('online', report)
    }
  }, [api, license.state])
  return (
    <div className="lm-gate">
      <i className="lm-gate-glow" aria-hidden="true" />
      <main className="lm-gate-card" aria-label="输入内测密钥">
        <button className="lm-gate-mark" onClick={triple} aria-label="lgmon">
          <BrandMark size={44} />
        </button>
        <Wordmark />
        <h1>输入内测密钥</h1>
        <p>{androidDeviceCopy(reasons[license.state] || reasons.missing)}</p>
        {license.state === 'missing' && (
          <small>安装版会匿名统计到达此页及后续激活，用于了解内测流程。支持浏览器的“请勿跟踪”设置。</small>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setBusy(true)
            setError('')
            api
              .request<License>('/license', { method: 'POST', body: JSON.stringify({ key }) })
              .then(done)
              .catch((err: unknown) => setError(err instanceof Error ? err.message : '激活失败，请重试'))
              .finally(() => setBusy(false))
          }}
        >
          <input
            className="lm-gate-key"
            value={key}
            onChange={(event) => {
              setPasteHint('')
              setKey(format(event.target.value))
            }}
            placeholder="LGMON-XXXXX-XXXXX-XXXXX-XXXXX"
            aria-label="内测密钥"
            autoComplete="off"
            spellCheck={false}
            autoFocus={!android && !isCoarsePointer()}
          />
          {android && (
            <div className="lm-gate-mobile-tools">
              <button
                type="button"
                className="lm-gate-secondary"
                onClick={() => void handlePaste()}
              >
                粘贴剪贴板密钥
              </button>
              <button
                type="button"
                className="lm-gate-secondary"
                onClick={() => {
                  triggerAndroidHaptic('tap')
                  setHostOpen(true)
                }}
              >
                直连已有主机
              </button>
            </div>
          )}
          <button className="lm-gate-go" disabled={busy || key.length < 29}>
            {busy ? '正在激活…' : android ? '激活这台设备' : '激活这台电脑'}
          </button>
        </form>
        {pasteHint && !error && <p className="lm-gate-note">{pasteHint}</p>}
        {error && (
          <p className="lm-gate-error" role="alert">
            {error}
          </p>
        )}
        {license.problem && !error && <p className="lm-gate-note">{license.problem}</p>}
        <p className="lm-gate-foot">
          {androidDeviceCopy('密钥由管理员生成，有效期和能用的电脑数各不相同；到期或被收回时这里会再出现。')}
        </p>
      </main>
      {hostOpen && (
        <Suspense fallback={null}>
          <AndroidHostSwitcherDialog close={() => setHostOpen(false)} />
        </Suspense>
      )}
    </div>
  )
}

/* Wraps the whole page: shows the gate when this build needs a key, and the console on a triple click. */
export function LicenseGate({ api, children }: { api: API; children: ReactNode }) {
  const [license, setLicense] = useState<License>()
  const [admin, setAdmin] = useState(false)
  const read = () =>
    api
      .request<License>('/license')
      .then(setLicense)
      .catch(() => undefined)
  useEffect(() => {
    void read()
    api.onLicense = () => void read()
    const show = () => setAdmin(true)
    window.addEventListener(ADMIN_EVENT, show)
    return () => {
      api.onLicense = undefined
      window.removeEventListener(ADMIN_EVENT, show)
    }
    // read uses the api it was made with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api])
  const contextValue = useMemo(() => ({ license }), [license])
  return (
    <LicenseContext.Provider value={contextValue}>
      {blocked(license) ? (
        <Gate api={api} license={license!} done={() => window.location.reload()} />
      ) : (
        children
      )}
      {admin && (
        <Suspense fallback={null}>
          <LicenseConsole
            api={api}
            license={license}
            close={() => setAdmin(false)}
            changed={() => {
              // A computer let through or shut out by the change reloads; otherwise the console just reads again.
              const before = blocked(license)
              void api
                .request<License>('/license')
                .then((next) => {
                  if (blocked(next) !== before) window.location.reload()
                  else setLicense(next)
                })
                .catch(() => undefined)
            }}
          />
        </Suspense>
      )}
    </LicenseContext.Provider>
  )
}
