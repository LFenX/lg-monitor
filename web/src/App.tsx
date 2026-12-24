/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ComponentType, CSSProperties, ReactNode } from 'react'
import { API } from './api'
import {
  isAndroidApp,
  isAndroidCompanionMode,
  isEmptyAndroidCompanionDevice,
  registerAndroidBackHandler,
  syncAndroidHealth,
  triggerAndroidHaptic,
  useAndroidHostInfo,
} from './android'
import { MobileBottomNav } from './MobileBottomNav'
import { initAppearance } from './appearance'
import { useAssistantPageActivity } from './assistant-signals'
import { ErrorBoundary } from './ErrorBoundary'
import { AccessDialog, TokenForm, askAccess, onAccessRequest, useGate } from './access'
import type { AccessRequest } from './access'
import { AccountMenu } from './AccountMenu'
import { AgentStack, Signal, agentName, groupAgents, useAgents } from './agents'
import { Avatar } from './AvatarBadge'
import { BackBar } from './back'
import { CloudAccountPill } from './CloudAuth'
import { Credits, Signature } from './credits'
import { useDepartments } from './departments'
import { LicenseGate, useLicense, useTripleClick } from './license'
import { keptKey } from './tokens'
import { PageLoading } from './loading'
import { BoardPage } from './Board'
import { HostWarnings } from './Computers'
import { BohemiaMark } from './bohemia'
import { BrandMark, Wordmark } from './brand'
import { AlertWatcher, NotificationBell } from './NotificationBell'
import { PageAura } from './PageAura'
import { scrollMainToTop } from './scrollbars'
import { SelectEnhancer } from './SelectEnhancer'
import { ToastProvider, useToast } from './toast'
import { OPEN_STUDIO_EVENT } from './StyleStudioTrigger'
import type { StudioTab } from './StyleStudioTrigger'
import type { StyleStudioOpenRequest } from './StyleStudio'
import { TopMenuBar, TopResizeStrip, WindowControls, onChromeMouseDown, useIsMobile } from './TopMenuBar'
import {
  closeHostWindow,
  hasCustomChrome,
  inLauncher,
  minimizeHostWindow,
  openCurrentInBrowser,
  setHostWindowMode,
  startHostDrag,
  startHostResizeTop,
  syncHostTheme,
  syncHostTitle,
  toggleHostMaximize,
  useHostMaximized,
} from './launcher'
import { Glyph } from './glyphs'
import type { GlyphName } from './glyphs'
import { HTTPWarning } from './HTTPWarning'
import { PortNotice } from './PortNotice'
import {
  I18nProvider,
  ensureLocaleNamespace,
  readActiveClientLocale,
  translateCached,
  useI18n,
} from './i18n'
import type { LocaleNamespace } from './i18n'
import { getLocaleOption } from './locales/meta'
import { OSBadge, formatOS } from './os'
import { usePrefetchRemote } from './remote-cache'
import {
  CloudDeviceGroups,
  DeviceNavLink,
  HealthPill,
  OwnServices,
  SharedBoardsNav,
  SideFold,
  useSideFolds,
} from './side'
import { SideRail, useSideRail } from './rail'
import type { RailPage } from './rail'
import { CrossDeviceCard } from './relations'
import { State, useAppEnv, useAppLive, useAppNav } from './state'
import { useRevealWhenAsked } from './reveal'
import { Dot, percentText } from './status'
import { ErrorNotice } from './ui'
import { GuestVisitorBar, HostVisitorsPill } from './VisitorBar'
import { WebUpdatePill } from './WebUpdate'
import { installVisualViewportSync, isIMEEvent, lockBodyScroll } from './viewport'
import type { Scope, Theme, ThemeChoice } from './types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyWithLocales<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  ...namespaces: LocaleNamespace[]
) {
  return lazy(() =>
    Promise.all([loader(), ensureLocaleNamespace(...namespaces)]).then(([mod]) => mod),
  )
}

const LazyStyleStudio = lazyWithLocales(
  () => import('./StyleStudio').then((value) => ({ default: value.StyleStudio })),
  'uidiy',
)
const AndroidHostSwitcherDialog = lazyWithLocales(
  () => import('./AndroidSettings').then((value) => ({ default: value.AndroidHostSwitcherDialog })),
  'settings',
)

const Welcome = lazyWithLocales(
  () => import('./Welcome').then((value) => ({ default: value.Welcome })),
  'settings',
  'views',
)
const NewBoard = lazyWithLocales(
  () => import('./Welcome').then((value) => ({ default: value.NewBoard })),
  'settings',
  'views',
)
const ShortcutsDialog = lazy(() =>
  import('./ShortcutsDialog').then((value) => ({ default: value.ShortcutsDialog })),
)
const LANUnlockDialog = lazy(() =>
  import('./LANAccess').then((value) => ({ default: value.LANUnlockDialog })),
)

const StartPage = lazyWithLocales(
  () => import('./Start').then((value) => ({ default: value.StartPage })),
  'settings',
  'views',
  'uidiy',
)
const HostUpdateCard = lazyWithLocales(
  () => import('./update').then((value) => ({ default: value.UpdateCard })),
  'uidiy',
)
const ServicePage = lazyWithLocales(
  () => import('./Service').then((value) => ({ default: value.ServicePage })),
  'settings',
  'views',
)
const Settings = lazyWithLocales(
  () => import('./Settings').then((value) => ({ default: value.Settings })),
  'settings',
  'views',
  'assistant',
  'uidiy',
)
const LanPage = lazyWithLocales(
  () => import('./Lan').then((value) => ({ default: value.LanPage })),
  'views',
  'settings',
)
const GrowthPage = lazyWithLocales(
  () => import('./Growth').then((value) => ({ default: value.GrowthPage })),
  'views',
)
const DevicesPage = lazyWithLocales(
  () => import('./Devices').then((value) => ({ default: value.DevicesPage })),
  'views',
)
const RemoteBoardPage = lazyWithLocales(
  () => import('./Lan').then((value) => ({ default: value.RemoteBoardPage })),
  'views',
  'settings',
)
const RemoteServicePage = lazyWithLocales(
  () => import('./Lan').then((value) => ({ default: value.RemoteServicePage })),
  'views',
  'settings',
)
const CloudBoardPage = lazyWithLocales(
  () => import('./CloudView').then((value) => ({ default: value.CloudBoardPage })),
  'views',
  'settings',
)
const CloudServicePage = lazyWithLocales(
  () => import('./CloudView').then((value) => ({ default: value.CloudServicePage })),
  'views',
  'settings',
)
const CommandPalette = lazy(() =>
  import('./CommandPalette').then((value) => ({ default: value.CommandPalette })),
)
const Assistant = lazyWithLocales(
  () => import('./Assistant').then((value) => ({ default: value.Assistant })),
  'assistant',
)
const AssistantPage = lazyWithLocales(
  () => import('./Assistant').then((value) => ({ default: value.AssistantPage })),
  'assistant',
)
const Explore = lazyWithLocales(
  () => import('./Explore').then((value) => ({ default: value.Explore })),
  'views',
)
const Connect = lazyWithLocales(
  () => import('./Connect').then((value) => ({ default: value.Connect })),
  'views',
  'settings',
)
const Alerts = lazyWithLocales(
  () => import('./Alerts').then((value) => ({ default: value.Alerts })),
  'views',
  'settings',
)
const Diagnostic = lazyWithLocales(
  () => import('./Diagnostic').then((value) => ({ default: value.Diagnostic })),
  'views',
)
const Teams = lazyWithLocales(
  () => import('./Teams').then((value) => ({ default: value.Teams })),
  'views',
)
const TeamJoin = lazyWithLocales(
  () => import('./Teams').then((value) => ({ default: value.TeamJoin })),
  'views',
)
const SharedTeamView = lazyWithLocales(
  () => import('./SharedTeams').then((value) => ({ default: value.SharedTeamView })),
  'views',
)
const HostDetail = lazyWithLocales(
  () => import('./Details').then((value) => ({ default: value.HostDetail })),
  'views',
)
const TargetDetail = lazyWithLocales(
  () => import('./Details').then((value) => ({ default: value.TargetDetail })),
  'views',
)
const Views = lazyWithLocales(
  () => import('./Dashboards').then((value) => ({ default: value.Dashboards })),
  'views',
)
const Notifications = lazyWithLocales(
  () => import('./Notifications').then((value) => ({ default: value.Notifications })),
  'settings',
)
const Setup = lazyWithLocales(
  () => import('./Notifications').then((value) => ({ default: value.Setup })),
  'settings',
)
const TemplateEditor = lazyWithLocales(
  () => import('./TemplateEditor').then((value) => ({ default: value.TemplateEditor })),
  'settings',
)
const RuleNotifications = lazyWithLocales(
  () => import('./TemplateLibrary').then((value) => ({ default: value.RuleNotifications })),
  'settings',
)

const EMPTY_PARTS: string[] = []

/* Mounts the heavy StyleStudio chunk + studio CSS + uidiy locale only after the user opens Studio. */
function LazyStyleStudioHost({
  theme,
  themeChoice,
  onSetTheme,
}: {
  theme: Theme
  themeChoice: ThemeChoice
  onSetTheme: (next: ThemeChoice) => void
}) {
  const [openRequest, setOpenRequest] = useState<StyleStudioOpenRequest | null>(null)
  const readyRef = useRef(false)
  const seqRef = useRef(0)

  const handleReady = useCallback(() => {
    readyRef.current = true
  }, [])

  useEffect(() => {
    const onOpen = (event: Event) => {
      if (readyRef.current) return
      const detail = (event as CustomEvent<{ tab?: StudioTab }>).detail
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
      seqRef.current += 1
      setOpenRequest({ seq: seqRef.current, tab: detail?.tab, opener })
    }
    window.addEventListener(OPEN_STUDIO_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_STUDIO_EVENT, onOpen)
  }, [])

  if (!openRequest) return null
  return (
    <Suspense fallback={null}>
      <LazyStyleStudio
        theme={theme}
        themeChoice={themeChoice}
        onSetTheme={onSetTheme}
        openRequest={openRequest}
        onReady={handleReady}
      />
    </Suspense>
  )
}

/* Isolated live status button so 15s SSE timestamp ticks do not re-render Shell or memo(TopMenuBar). */
function LiveStatusButton({ variant }: { variant: 'topbar' | 'rail' | 'drawer' }) {
  const { now, refresh } = useAppEnv()
  const { status, updated } = useAppLive()
  const { t } = useI18n()
  const liveConnected = status === 'connected'
  const liveState =
    status === 'connected' ? t('live') : status === 'connecting' ? t('connecting') : t('reconnecting')
  const liveTitle =
    (liveConnected ? t('liveTitleConnected') : t('liveTitleReconnecting')) +
    (updated ? t('liveTitleUpdated', { sec: Math.max(0, Math.round((now() - updated) / 1000)) }) : '') +
    t('liveTitleRefresh')

  if (variant === 'rail') {
    return (
      <button
        className="lm-btn ghost small icon"
        onClick={refresh}
        aria-label={t('appRefreshAria')}
        title={liveState + t('sh_commaSep') + liveTitle}
      >
        <Dot state={liveConnected ? 'up' : 'unknown'} />
      </button>
    )
  }
  if (variant === 'drawer') {
    return (
      <button className="live" onClick={refresh} aria-label={t('appRefreshAria')} title={liveTitle}>
        <Dot state={liveConnected ? 'up' : 'unknown'} />
        {liveState}
      </button>
    )
  }
  return (
    <button
      type="button"
      className="lm-mb-live"
      onClick={refresh}
      aria-label={t('appRefreshAria')}
      title={liveTitle}
      data-connected={liveConnected ? 'true' : undefined}
    >
      <Dot state={liveConnected ? 'up' : 'unknown'} />
      <span>{liveState}</span>
    </button>
  )
}

type Bootstrap = { token: string; scope: Scope; guest: boolean }
type BootstrapOutcome =
  | { status: 'ok'; value: Bootstrap }
  | { status: 'no-session' }
  | { status: 'unreachable' }

function isLoopbackHost(): boolean {
  const host = window.location.hostname
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
}

function bootstrap(): Bootstrap {
  try {
    const value = JSON.parse(document.getElementById('lgmon-session')?.textContent || '{}')
    return {
      token: typeof value.token === 'string' ? value.token : '',
      scope: value.scope === 'read' ? 'read' : '',
      guest: value.guest === true,
    }
  } catch {
    return { token: '', scope: '', guest: false }
  }
}

async function fetchLocalSessionFallback(): Promise<BootstrapOutcome> {
  try {
    const res = await fetch('/api/v1/session', { cache: 'no-store' })
    if (res.status >= 500) return { status: 'unreachable' }
    if (!res.ok) return { status: 'no-session' }
    const value = await res.json()
    const token = typeof value?.token === 'string' ? value.token : ''
    if (!token) return { status: 'no-session' }
    const scope: Scope =
      value?.scope === 'read' || value?.scope === 'config' || value?.scope === 'admin' ? value.scope : 'read'
    return { status: 'ok', value: { token, scope, guest: false } }
  } catch {
    return { status: 'unreachable' }
  }
}

/* The page's own session from a fresh copy of the page: lgmon issues a new one each time it starts. */
async function freshBootstrap(): Promise<BootstrapOutcome> {
  const localEligible = inLauncher() || isLoopbackHost()
  try {
    const res = await fetch('/', { cache: 'no-store' })
    if (res.status >= 500) {
      return localEligible ? fetchLocalSessionFallback() : { status: 'unreachable' }
    }
    if (!res.ok) {
      return localEligible ? fetchLocalSessionFallback() : { status: 'no-session' }
    }
    const page = await res.text()
    const script = new DOMParser().parseFromString(page, 'text/html').getElementById('lgmon-session')
    const value = JSON.parse(script?.textContent || '{}')
    const token = typeof value.token === 'string' ? value.token : ''
    if (!token) return { status: 'no-session' }
    return {
      status: 'ok',
      value: {
        token,
        scope: value.scope === 'read' ? 'read' : '',
        guest: value.guest === true,
      },
    }
  } catch {
    return localEligible ? fetchLocalSessionFallback() : { status: 'unreachable' }
  }
}

const LOCAL_RECOVER_DELAYS_MS = [150, 350, 750, 1250]

async function recoverLocalBootstrap(cancelled: () => boolean): Promise<BootstrapOutcome> {
  let outcome = await freshBootstrap()
  for (const delay of LOCAL_RECOVER_DELAYS_MS) {
    if (cancelled() || outcome.status !== 'unreachable') return outcome
    await new Promise((resolve) => setTimeout(resolve, delay))
    if (cancelled()) return outcome
    outcome = await freshBootstrap()
  }
  return outcome
}

async function verifyLocalToken(token: string): Promise<boolean> {
  try {
    const res = await fetch('/api/v1/collectors', {
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token },
    })
    if (res.status !== 401) return true
    let code = ''
    try {
      const body = await res.json()
      if (typeof body?.error?.code === 'string') code = body.error.code
    } catch {
      /* Non-JSON 401 falls through to unauthorized check. */
    }
    return !!code && code !== 'unauthorized'
  } catch {
    // A transient network glitch while probing does not mean the local token itself was revoked.
    return true
  }
}
function stored(key: string, session = false) {
  try {
    return (session ? sessionStorage : localStorage).getItem(key) || ''
  } catch {
    return ''
  }
}
function store(key: string, value: string, session = false) {
  try {
    const storage = session ? sessionStorage : localStorage
    if (value) storage.setItem(key, value)
    else storage.removeItem(key)
  } catch {
    /* A private browser may disable persistent storage. */
  }
}
function systemTheme(): Theme {
  try {
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}
function initialThemeChoice(): ThemeChoice {
  const saved = stored('lgmon-theme')
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}
function applyDocumentTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme
  const style = document.documentElement.style
  const bgColor = style.getPropertyValue('--bg').trim() || (theme === 'dark' ? '#262624' : '#faf9f5')
  const accentColor = style.getPropertyValue('--accent').trim() || (theme === 'dark' ? '#d97757' : '#b85332')
  const onAccentColor = style.getPropertyValue('--on-accent').trim() || (theme === 'dark' ? '#14161f' : '#ffffff')
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bgColor)
  syncHostTheme(theme, { bg: bgColor, accent: accentColor, onAccent: onAccentColor })
}

export function App() {
  const [initial] = useState(bootstrap),
    [lanSession, setLANSession] = useState(() => (initial.guest ? stored('lgmon-lan-session', true) : '')),
    [token, setToken] = useState(
      () => lanSession || stored('lgmon-token', true) || stored(keptKey) || initial.token,
    )
  const [scope, setScope] = useState<Scope>(() =>
      lanSession || stored('lgmon-token', true) || stored(keptKey) ? '' : initial.scope,
    ),
    [guest, setGuest] = useState<boolean>(() =>
      lanSession || stored('lgmon-token', true) || stored(keptKey) ? false : initial.guest,
    ),
    [themeChoice, setThemeChoice] = useState<ThemeChoice>(initialThemeChoice),
    [theme, setThemeState] = useState<Theme>(() => {
      const choice = initialThemeChoice()
      return choice === 'system' ? systemTheme() : choice
    })
  const [request, setRequest] = useState<AccessRequest | null>(null),
    [authError, setAuthError] = useState('')
  const api = useMemo(() => new API(token), [token])
  // The session lgmon put in this page; after lgmon restarts (an update, say) it is replaced, not revoked.
  const local = useRef(initial.token)
  // A page refresh fires a dozen requests; every one of them gets the 401, but one fresh session answers them all.
  const refreshing = useRef('')
  const leaveLAN = useCallback(() => {
    store('lgmon-lan-session', '', true)
    setLANSession('')
    setToken(local.current)
    setScope('read')
    setGuest(true)
    setRequest(null)
    window.location.hash = '#/'
  }, [])
  const unlockLAN = (session: string) => {
    store('lgmon-lan-session', session, true)
    setLANSession(session)
    setToken(session)
    setScope('admin')
    setGuest(false)
    setRequest(null)
    setAuthError('')
  }
  const reconnectLocal = useCallback((fresh: Bootstrap) => {
    store('lgmon-token', '', true)
    store(keptKey, '')
    local.current = fresh.token
    setToken(fresh.token)
    setScope(fresh.scope)
    setGuest(fresh.guest)
    setRequest(null)
    setAuthError('')
  }, [])
  useEffect(() => {
    let active = true
    api.onScope = setScope
    api.onGuest = setGuest
    const expired = () => {
      store('lgmon-token', '', true)
      store(keptKey, '')
      setToken('')
      setScope('')
      setGuest(false)
      setAuthError(
        translateCached(readActiveClientLocale(), inLauncher() ? 'sh_authExpiredDesktop' : 'sh_authExpired'),
      )
    }
    api.onUnauthorized = () => {
      if (lanSession && token === lanSession) return leaveLAN()
      if (refreshing.current) return
      const currentToken = token
      const canUseLocal = inLauncher() || !!local.current || isLoopbackHost()
      const usedStored = !!currentToken && currentToken !== local.current
      if (!currentToken || (usedStored && !canUseLocal)) return expired()
      refreshing.current = currentToken
      void (async () => {
        try {
          if (usedStored) {
            // Drop any stale saved/pasted token first so a local desktop/browser client seamlessly
            // falls back to the host's live local session instead of trapping the user on LoginScreen.
            store('lgmon-token', '', true)
            store(keptKey, '')
          }
          const outcome = await recoverLocalBootstrap(() => !active)
          if (!active) return
          if (outcome.status === 'ok') {
            const fresh = outcome.value
            if (fresh.token === currentToken) {
              // Server still confirms this exact local session; verify once before ever logging out
              // so a spurious/transient 401 never kicks a healthy client to LoginScreen.
              const stillValid = await verifyLocalToken(fresh.token)
              if (!active) return
              if (stillValid) return
              expired()
              return
            }
            reconnectLocal(fresh)
            return
          }
          expired()
        } finally {
          if (refreshing.current === currentToken) refreshing.current = ''
        }
      })()
    }
    return () => {
      active = false
      if (refreshing.current === token) refreshing.current = ''
      api.onScope = undefined
      api.onGuest = undefined
      api.onUnauthorized = undefined
    }
  }, [api, token, lanSession, leaveLAN, reconnectLocal])
  useEffect(() => onAccessRequest(setRequest), [])
  useEffect(() => installVisualViewportSync(), [])
  // Load Android-specific styles only inside the Android WebView shell so desktop skips 16.6 KB of unused CSS.
  useEffect(() => {
    if (isAndroidApp()) {
      void import('./android.css')
    }
  }, [])
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    initAppearance(theme === 'dark')
    applyDocumentTheme(theme)
  }, [theme])
  // Following the system keeps following it when Windows switches between light and dark.
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!query?.addEventListener) return
    const follow = () => {
      if (themeChoice === 'system') {
        const next = systemTheme()
        document.documentElement.dataset.theme = next
        initAppearance(next === 'dark')
        applyDocumentTheme(next)
        setThemeState(next)
      }
    }
    query.addEventListener('change', follow)
    return () => query.removeEventListener('change', follow)
  }, [themeChoice])
  const setTheme = useCallback((next: ThemeChoice) => {
    store('lgmon-theme', next === 'system' ? '' : next)
    setThemeChoice(next)
    const resolved = next === 'system' ? systemTheme() : next
    document.documentElement.dataset.theme = resolved
    initAppearance(resolved === 'dark')
    applyDocumentTheme(resolved)
    setThemeState(resolved)
  }, [])
  const login = (value: string, role: Scope, keep = false) => {
    store('lgmon-token', value, true)
    // Kept tokens survive new windows; a one-time one replaces any kept token for this window only.
    if (keep) store(keptKey, value)
    setToken(value)
    setScope(role)
    setGuest(false)
    setRequest(null)
    setAuthError('')
  }
  if (!token)
    return (
      <I18nProvider>
        <SelectEnhancer />
        <LoginScreen authError={authError} onLogin={login} onReconnect={reconnectLocal} />
      </I18nProvider>
    )
  return (
    <ErrorBoundary>
      <I18nProvider>
        <LicenseGate api={api}>
          <State
            key={token}
            keep={initial.guest ? false : undefined}
            api={api}
            scope={scope}
            guest={guest}
            theme={theme}
          >
            <ToastProvider>
              <SelectEnhancer />
              <AlertWatcher />
              <LazyStyleStudioHost theme={theme} themeChoice={themeChoice} onSetTheme={setTheme} />
              <Shell
                theme={theme}
                themeChoice={themeChoice}
                setTheme={setTheme}
                leaveLAN={lanSession ? leaveLAN : undefined}
              />
            </ToastProvider>
            {request?.lanKey && guest ? (
              <Suspense fallback={null}>
                <LANUnlockDialog close={() => setRequest(null)} unlock={unlockLAN} />
              </Suspense>
            ) : (
              request && (
                <AccessDialog
                  request={request}
                  local={(inLauncher() || !!local.current) && !guest}
                  close={() => setRequest(null)}
                  login={login}
                />
              )
            )}
          </State>
        </LicenseGate>
      </I18nProvider>
    </ErrorBoundary>
  )
}

function Brand() {
  const { t } = useI18n()
  // Three clicks on the mark open the beta console; one still goes home.
  const triple = useTripleClick()
  return (
    <a href="#/" className="lm-brand" aria-label={t('appHomeAria')} onClick={triple}>
      <BrandMark size={28} />
      <Wordmark />
      <Signature />
    </a>
  )
}

/*
 * Pages load their code on first visit; once the desktop window is idle on a fast connection, lightweight common
 * pages are warmed ahead while heavy chart/markdown chunks stay on-demand to protect mobile and slow networks.
 */
function usePrefetchPages(guest: boolean, isMobile: boolean) {
  useEffect(() => {
    if (guest || isMobile) return
    const nav = navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string }
    }
    if (nav.connection?.saveData) return
    const eff = nav.connection?.effectiveType
    if (eff && eff !== '4g') return
    const warm = () => {
      for (const load of [
        () => import('./Service'),
        () => import('./Settings'),
        () => import('./Lan'),
        () => import('./Alerts'),
      ])
        void load().catch(() => undefined)
    }
    const idle = window.requestIdleCallback
    if (idle) {
      const handle = idle(warm, { timeout: 4000 })
      return () => window.cancelIdleCallback?.(handle)
    }
    const timer = setTimeout(warm, 2500)
    return () => clearTimeout(timer)
  }, [guest, isMobile])
}

function parse(hash: string): string[] | null {
  try {
    return hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return null
  }
}

function Shell({
  theme,
  themeChoice,
  setTheme,
  leaveLAN,
}: {
  theme: Theme
  themeChoice: ThemeChoice
  setTheme: (theme: ThemeChoice) => void
  leaveLAN?: () => void
}) {
  useRevealWhenAsked()
  const { api, refresh, guest } = useAppEnv()
  const { boardList, boardsLoaded, lan, remoteBoards, cloudStatus, cloudDevices } = useAppNav()
  const { data, error } = useAppLive()
  const { lang, setLang, t } = useI18n(),
    [hash, setHash] = useState(() => window.location.hash || '#/')
  const parsedParts = useMemo(() => parse(hash), [hash])
  const parts = parsedParts ?? EMPTY_PARTS
  const [assistant, setAssistant] = useState(() => stored('lgmon-assistant') === 'open'),
    [assistantPlacement, setAssistantPlacement] = useState<'dock' | 'panel'>(() =>
      stored('lgmon-assistant-placement') === 'panel' ? 'panel' : 'dock',
    ),
    [dockWidth, setDockWidth] = useState(() => {
      const parsed = Number(stored('lgmon-assistant-dock-w'))
      return Number.isFinite(parsed) && parsed >= 340 && parsed <= 680 ? Math.round(parsed) : 420
    }),
    [palette, setPalette] = useState(false),
    [shortcutsOpen, setShortcutsOpen] = useState(false),
    [drawer, setDrawer] = useState(false),
    [creating, setCreating] = useState(false),
    [hostSwitcherOpen, setHostSwitcherOpen] = useState(false),
    [guestDim, setGuestDim] = useState<'device' | 'account'>(() =>
      stored('lgmon-guest-share-dim') === 'account' ? 'account' : 'device',
    )
  const toast = useToast()
  const assistantVisibleRef = useRef(false)
  assistantVisibleRef.current = assistant || hash.startsWith('#/assistant')
  useEffect(() => {
    const onQuestion = (event: Event) => {
      if (assistantVisibleRef.current && !document.hidden) return
      const detail = (event as CustomEvent<{ title?: string; preview?: string }>).detail || {}
      toast.info(detail.title || t('as_qToastTitle'), detail.preview || undefined, {
        label: t('as_qToastReplyBtn'),
        onClick: () => {
          if (!window.location.hash.startsWith('#/assistant')) {
            store('lgmon-assistant', 'open')
            setAssistant(true)
          }
        },
      })
    }
    window.addEventListener('lgmon-bohemia-question', onQuestion)
    return () => window.removeEventListener('lgmon-bohemia-question', onQuestion)
  }, [toast, t])
  const chooseGuestDim = useCallback((next: 'device' | 'account') => {
    setGuestDim(next)
    store('lgmon-guest-share-dim', next)
  }, [])
  const [androidHost] = useAndroidHostInfo()
  const pageActivity = useAssistantPageActivity()
  // Only hydrate the full Bohemia store on boot if an active run needs F5 reattachment.
  useEffect(() => {
    if (stored('lgmon-assistant-active-run', true)) {
      void Promise.all([import('./assistant-store'), ensureLocaleNamespace('assistant')])
    }
  }, [])
  const lastMutationSeqRef = useRef(pageActivity.mutationSeq)
  useEffect(() => {
    if (pageActivity.mutationSeq > lastMutationSeqRef.current) {
      lastMutationSeqRef.current = pageActivity.mutationSeq
      refresh()
    }
  }, [pageActivity.mutationSeq, refresh])
  useEffect(() => {
    const syncPlacement = () => {
      setAssistantPlacement(stored('lgmon-assistant-placement') === 'panel' ? 'panel' : 'dock')
    }
    window.addEventListener('lgmon-assistant-placement', syncPlacement)
    window.addEventListener('storage', syncPlacement)
    return () => {
      window.removeEventListener('lgmon-assistant-placement', syncPlacement)
      window.removeEventListener('storage', syncPlacement)
    }
  }, [])
  const chordRef = useRef<{ key: string; at: number } | null>(null)
  const lastNonAssistantRef = useRef('#/')
  useEffect(() => {
    scrollMainToTop()
    setDrawer(false)
    if (hash && !hash.startsWith('#/assistant') && !hash.startsWith('#/start')) {
      lastNonAssistantRef.current = hash
    }
  }, [hash])
  useEffect(() => {
    const change = () => setHash(window.location.hash || '#/')
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  const toggleAssistant = useCallback(
    () =>
      setAssistant((value) => {
        store('lgmon-assistant', value ? '' : 'open')
        return !value
      }),
    [],
  )
  const switchPlacement = useCallback((next: 'dock' | 'panel') => {
    store('lgmon-assistant-placement', next)
    setAssistantPlacement(next)
    window.dispatchEvent(new Event('lgmon-assistant-placement'))
  }, [])
  const resizeDock = useCallback((nextWidth: number) => {
    const clamped = Math.max(340, Math.min(680, Math.round(nextWidth)))
    store('lgmon-assistant-dock-w', String(clamped))
    setDockWidth(clamped)
  }, [])
  const switchAssistantFromPage = useCallback((placement: 'dock' | 'panel') => {
    store('lgmon-assistant-placement', placement)
    setAssistantPlacement(placement)
    store('lgmon-assistant', 'open')
    setAssistant(true)
    const back = lastNonAssistantRef.current
    window.location.hash = back && !back.startsWith('#/assistant') ? back : '#/'
  }, [])
  const switchAssistantToPanel = useCallback(
    () => switchAssistantFromPage('panel'),
    [switchAssistantFromPage],
  )
  const switchAssistantToDock = useCallback(
    () => switchAssistantFromPage('dock'),
    [switchAssistantFromPage],
  )
  const folds = useSideFolds()
  const { rail, toggle: toggleRail } = useSideRail()
  const isMobile = useIsMobile()
  useEffect(() => {
    setDrawer(false)
  }, [isMobile])
  useEffect(() => (drawer ? lockBodyScroll() : undefined), [drawer])
  useEffect(() => (assistant && isMobile ? lockBodyScroll() : undefined), [assistant, isMobile])
  const isStartRoute = parts[0] === 'start'
  useEffect(() => {
    if (isStartRoute) return
    const isTyping = (target: EventTarget | null) => {
      const el = target as HTMLElement | null
      if (!el) return false
      return (
        el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable
      )
    }
    const key = (event: KeyboardEvent) => {
      if (isIMEEvent(event)) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (document.querySelector('.lm-admin, .lm-gate, dialog[open]')) return
        event.preventDefault()
        setPalette((value) => !value)
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'j') {
        if (document.querySelector('.lm-admin, .lm-gate, dialog[open], [role="dialog"][aria-modal="true"], .lm-wallboard')) {
          return
        }
        event.preventDefault()
        setDrawer(false)
        toggleAssistant()
        return
      }
      if (
        event.key === 'Escape' &&
        drawer &&
        !event.defaultPrevented &&
        !document.querySelector(
          '[role="dialog"], dialog[open], .palette-backdrop, .lm-me-menu, .lm-lang-popover, .lm-menu-list, .lm-select-pop, .lm-bdisp-pop, .lm-mb-menu, .lm-nc-panel, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim',
        ) &&
        !(
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(max-width: 820px)').matches &&
          document.querySelector('.ai-dock, .ai-panel')
        )
      ) {
        event.preventDefault()
        setDrawer(false)
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return
      const mobileBohemia =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(max-width: 820px)').matches &&
        !!document.querySelector('.ai-dock, .ai-panel')
      if (
        mobileBohemia ||
        document.querySelector(
          '[role="dialog"], dialog[open], .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-select-pop, .lm-menu-list, .lm-lang-popover, .lm-me-menu, .lm-nc-panel, .lm-bdisp-pop, .lm-mb-menu, .lm-app[data-drawer="open"], .el-studio, .ai-pop-menu, .ai-history, .ai-slash-pop, .ai-tel-pop',
        )
      ) {
        return
      }
      // Suspend left-pane keyboard navigation/refresh while Bohemia has active Computer-Use control.
      if (pageActivity.takeover && pageActivity.scenario === 'takeover' && !hash.startsWith('#/assistant')) {
        return
      }
      const low = event.key.toLowerCase()
      const chord = chordRef.current
      if (chord && Date.now() - chord.at < 900 && chord.key === 'g') {
        chordRef.current = null
        const routes: Record<string, string> = {
          b: '#/',
          a: '#/alerts',
          d: '#/devices',
          n: '#/notifications',
          v: '#/views',
          e: '#/explore',
          s: '#/settings',
        }
        const dest = routes[low]
        if (dest && (!guest || dest === '#/' || dest === '#/alerts')) {
          event.preventDefault()
          window.location.hash = dest
        }
        return
      }
      if (low === 'g') {
        chordRef.current = { key: 'g', at: Date.now() }
        return
      }
      chordRef.current = null
      if (event.key === '?') {
        event.preventDefault()
        setShortcutsOpen(true)
      } else if (low === 'r') {
        refresh()
      } else if (event.key === '[') {
        toggleRail()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [isStartRoute, toggleAssistant, toggleRail, refresh, drawer, guest, pageActivity.takeover, pageActivity.scenario, hash])
  const gate = useGate()
  usePrefetchRemote(remoteBoards)
  const departments = useDepartments(remoteBoards.length > 0)
  usePrefetchPages(guest, isMobile)
  const { license } = useLicense()
  const launcher = inLauncher()
  const customChrome = hasCustomChrome()
  const hostMaximized = useHostMaximized(customChrome)
  const firstBoard = boardList[0]?.id
  const currentBoard = parts[0] === 'boards' ? parts[1] : !parts.length ? firstBoard : undefined
  const hostTitle = (() => {
    if (parts[0] === 'start') return 'lgmon'
    const matchedBoard = boardList.find((b) => b.id === currentBoard)?.name
    if (matchedBoard) return matchedBoard
    if (parts[0] === 'devices') return t('devicesNav')
    if (parts[0] === 'alerts') return t('alerts')
    if (parts[0] === 'lan') return t('lan')
    if (parts[0] === 'assistant') return t('bohemia')
    if (['settings', 'notifications', 'connect', 'views', 'hosts', 'explore', 'teams'].includes(parts[0] || ''))
      return t('settings')
    return 'lgmon'
  })()
  useEffect(() => {
    if (launcher) syncHostTitle(hostTitle)
  }, [launcher, hostTitle])
  const isStart = parts[0] === 'start'
  const ownDown = boardList.reduce((sum, board) => sum + (board.summary.down || 0), 0)
  // A guest's list holds only the boards the owner shared from their other devices.
  // Empty Android companion devices stay in Account & Sync settings rather than cluttering board sidebars.
  const otherCloudDevices = (cloudStatus?.loggedIn || guest ? cloudDevices.filter((dev) => !dev.isCurrent) : [])
    .filter((dev) => !isEmptyAndroidCompanionDevice(dev))
  const companionMode = isAndroidCompanionMode(androidHost, boardList.length)
  const preferredCloudDevice =
    otherCloudDevices.find((dev) => dev.online && dev.boards.length > 0) ||
    otherCloudDevices.find((dev) => dev.boards.length > 0) ||
    otherCloudDevices.find((dev) => dev.online) ||
    otherCloudDevices[0]
  const firstSyncedBoard = preferredCloudDevice?.boards[0]
    ? { deviceId: preferredCloudDevice.id, boardId: preferredCloudDevice.boards[0].id }
    : undefined
  const cloudDown = otherCloudDevices.reduce((sum, dev) => sum + (dev.downCount || 0), 0)
  const totalOwnAndCloudDown = ownDown + cloudDown
  const totalOwnAndCloudServices =
    boardList.reduce((sum, board) => sum + (board.summary.services || 0), 0) +
    otherCloudDevices.reduce((sum, dev) => sum + (dev.totalCount || 0), 0)
  const defaultBoardHref = firstBoard
    ? '#/boards/' + encodeURIComponent(firstBoard)
    : companionMode && firstSyncedBoard
      ? '#/cloud/' + encodeURIComponent(firstSyncedBoard.deviceId) + '/boards/' + encodeURIComponent(firstSyncedBoard.boardId)
      : '#/'
  const devicesNavHref =
    companionMode && preferredCloudDevice
      ? '#/cloud/' + encodeURIComponent(preferredCloudDevice.id) + '/devices'
      : '#/devices'

  // Keep all Shell hooks above route returns so hash navigation to/from #/start preserves hook order.
  const androidBackRef = useRef({
    drawerOpen: !isStart && drawer,
    paletteOpen: !isStart && palette,
    shortcutsOpen: !isStart && shortcutsOpen,
    assistantOpen: !isStart && assistant && parts[0] !== 'assistant',
    hash,
    defaultBoardHash: defaultBoardHref,
  })
  androidBackRef.current = {
    drawerOpen: !isStart && drawer,
    paletteOpen: !isStart && palette,
    shortcutsOpen: !isStart && shortcutsOpen,
    assistantOpen: !isStart && assistant && parts[0] !== 'assistant',
    hash,
    defaultBoardHash: defaultBoardHref,
  }
  useEffect(() => {
    if (!isAndroidApp()) return
    return registerAndroidBackHandler(() => ({
      ...androidBackRef.current,
      closeDrawer: () => setDrawer(false),
      closePalette: () => setPalette(false),
      closeShortcuts: () => setShortcutsOpen(false),
      closeAssistant: () => {
        setAssistant(false)
        store('lgmon-assistant', '')
      },
    }))
  }, [])

  useEffect(() => {
    if (!isAndroidApp()) return
    const summary =
      totalOwnAndCloudDown > 0
        ? t('sh_androidHealthDown', { down: totalOwnAndCloudDown, total: totalOwnAndCloudServices })
        : totalOwnAndCloudServices > 0
          ? t('sh_androidHealthAllUp', { total: totalOwnAndCloudServices })
          : t('sh_androidHealthActive')
    syncAndroidHealth(totalOwnAndCloudDown, totalOwnAndCloudServices, summary)
  }, [totalOwnAndCloudDown, totalOwnAndCloudServices, t])

  const bohemiaDocked = assistant && parts[0] !== 'assistant' && assistantPlacement === 'dock'
  const aiScenario = parts[0] !== 'assistant' && pageActivity.scenario !== 'none' ? pageActivity.scenario : undefined
  const aiLocked = !isStart && parts[0] !== 'assistant' && pageActivity.takeover && pageActivity.scenario === 'takeover'
  const mainContentRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = mainContentRef.current as (HTMLElement & { inert?: boolean }) | null
    if (!el) return
    el.inert = aiLocked
  }, [aiLocked])

  const firing = data?.alerts.length || 0
  const lanPending = lan?.pending
  const isAdmin = !!license?.admin
  const routeSection = parts[0] || ''
  const routeSub = parts[1] || ''
  const pages = useMemo<RailPage[]>(
    () => [
      { href: '#/alerts', glyph: 'bell', label: t('alerts'), count: firing, match: routeSection === 'alerts' },
      ...(!guest
        ? [
            {
              href: '#/lan',
              glyph: 'lan' as GlyphName,
              label: t('lan'),
              count: lanPending,
              match: routeSection === 'lan' && routeSub !== 'remote',
            },
            {
              href: '#/assistant',
              glyph: 'sparkle' as GlyphName,
              bohemia: true,
              label: t('bohemia'),
              match: routeSection === 'assistant',
            },
            ...(isAdmin
              ? [
                  {
                    href: '#/admin/growth',
                    glyph: 'graph' as GlyphName,
                    label: t('growthNav'),
                    match: routeSection === 'admin' && routeSub === 'growth',
                  },
                ]
              : []),
            {
              href: '#/settings',
              glyph: 'settings' as GlyphName,
              label: t('settings'),
              match: ['settings', 'notifications', 'connect', 'views', 'hosts', 'explore', 'teams'].includes(
                routeSection,
              ),
            },
          ]
        : []),
    ],
    [t, firing, guest, lanPending, isAdmin, routeSection, routeSub],
  )
  const brandNode = useMemo(() => <Brand />, [])
  const agentsNode = useMemo(() => <SideAgents />, [])
  const visitorsNode = useMemo(() => <HostVisitorsPill compact />, [])
  const updateNode = useMemo(() => (!launcher ? <WebUpdatePill compact /> : undefined), [launcher])
  const accountNode = useMemo(() => <CloudAccountPill />, [])
  const profileNode = useMemo(() => <AccountMenu size={26} />, [])
  const liveTopbarNode = useMemo(() => <LiveStatusButton variant="topbar" />, [])
  const androidRemoteNode = useMemo(
    () =>
      androidHost?.mode === 'remote' ? (
        <button
          type="button"
          className="lm-android-remote-chip"
          onClick={() => {
            triggerAndroidHaptic('tap')
            setHostSwitcherOpen(true)
          }}
          title={androidHost.serverUrl}
        >
          <span>{t('sh_androidRemoteChip')}</span>
        </button>
      ) : undefined,
    [androidHost?.mode, androidHost?.serverUrl, t],
  )
  const onOpenDrawer = useCallback(() => setDrawer(true), [])
  const onToggleTheme = useCallback(() => setTheme(theme === 'light' ? 'dark' : 'light'), [setTheme, theme])
  const onToggleAssistant = useCallback(() => {
    setDrawer(false)
    if (routeSection === 'assistant') {
      switchAssistantFromPage(assistantPlacement)
    } else {
      toggleAssistant()
    }
  }, [routeSection, switchAssistantFromPage, assistantPlacement, toggleAssistant])
  const onOpenSearch = useCallback(() => {
    setDrawer(false)
    setPalette(true)
  }, [])
  const onOpenShortcuts = useCallback(() => setShortcutsOpen(true), [])
  const openAssistant = useCallback(() => {
    if (!assistant) toggleAssistant()
  }, [assistant, toggleAssistant])
  const closeHostSwitcher = useCallback(() => setHostSwitcherOpen(false), [])

  // The compact overview window can still be opened anytime (#/start), standalone without the sidebar.
  if (isStart)
    return (
      <Suspense fallback={null}>
        <StartPage theme={theme} onSetTheme={setTheme} />
      </Suspense>
    )
  const deviceAlerts = (data?.alerts || []).filter((alert) => alert.ruleId.startsWith('device-')).length
  const current = boardList.find((board) => board.id === currentBoard)
  const activeCloudDeviceId = parts[0] === 'cloud' ? parts[1] : undefined
  const activeCloudBoardId = activeCloudDeviceId && parts[2] === 'boards' ? parts[3] : undefined
  const activeCloudMonitorId = activeCloudDeviceId && parts[2] === 'monitors' ? parts[3] : undefined
  const activeCloudDev = activeCloudDeviceId
    ? cloudDevices.find((dev) => dev.id === activeCloudDeviceId)
    : undefined
  const activeCloudBoardName = activeCloudBoardId
    ? activeCloudDev?.boards.find((b) => b.id === activeCloudBoardId)?.name
    : !parts.length && companionMode && firstSyncedBoard
      ? preferredCloudDevice?.boards[0]?.name
      : undefined
  const title =
    current?.name ||
    activeCloudBoardName ||
    (parts[0] === 'notifications' ? t('paneNotifications') : undefined) ||
    (activeCloudDeviceId && parts[2] === 'devices'
      ? activeCloudDev?.name || t('devicesNav')
      : undefined) ||
    pages.find((page) => page.match)?.label ||
    (parts[0] === 'devices' ? t('devicesNav') : 'lgmon')
  const guestAccountName = lan?.name || lan?.hostname || t('cloudDeviceThis')
  const selfName =
    (!guest && cloudStatus?.deviceName) ||
    (guest ? lan?.deviceName || lan?.name || lan?.hostname : lan?.name || lan?.hostname) ||
    t('cloudDeviceThis')
  const selfOS = (!guest && (cloudStatus?.os || cloudDevices.find((dev) => dev.isCurrent)?.os)) || lan?.os
  const guestSharedDeviceCount = (boardList.length > 0 ? 1 : 0) + otherCloudDevices.length
  const totalOwnAndCloudBoards =
    boardList.length + otherCloudDevices.reduce((sum, dev) => sum + dev.boards.length, 0)
  const activeMonitorId = parts[0] === 'monitors' ? parts[1] : undefined
  const activeRemoteId = parts[0] === 'lan' && parts[1] === 'remote' ? parts[2] : undefined
  const activeRemoteMonitorId = activeRemoteId && parts[3] === 'monitors' && parts[4] ? parts[4] : undefined
  const boardsActive = !pages.some((page) => page.match) && !(parts[0] === 'cloud' && parts[2] === 'devices') && parts[0] !== 'devices'

  const saveDeviceOrder = (order: string[]) =>
    new Promise<void>((done, failed) => {
      let allowed = false
      gate('config', t('sideDeviceOrder'), () => {
        allowed = true
        api
          .request('/cloud/settings', { method: 'PUT', body: JSON.stringify({ deviceOrder: order }) })
          .then(() => {
            refresh()
            done()
          })
          .catch(failed)
      })
      // The card goes back until the page has been allowed to change things.
      if (!allowed) failed(new Error('access'))
    })

  const ownBoardNodes = (
    <>
      {boardList.map((board) => {
        const total = board.summary.services + board.summary.children
        const tip = [
          board.description || board.name,
          board.summary.down > 0
            ? t('boardTipDown', { down: board.summary.down, total })
            : total > 0
              ? t('boardTipUp', { total })
              : '',
          typeof board.summary.uptime === 'number' ? `24h ${percentText(board.summary.uptime)}` : '',
        ]
          .filter(Boolean)
          .join(' · ')
        return (
          <div key={board.id} className="lm-nav-board">
            <a
              href={'#/boards/' + encodeURIComponent(board.id)}
              aria-current={board.id === currentBoard ? 'page' : undefined}
              title={tip}
            >
              <Dot state={board.summary.state} />
              <span className="name">{board.name}</span>
              {board.summary.down > 0 ? (
                <span className="count bad">{board.summary.down}</span>
              ) : total > 0 ? (
                <span className="count">{total}</span>
              ) : null}
            </a>
            <SideFold id={board.id} name={board.name} open={!!folds.open[board.id]} toggle={folds.toggle} />
            {folds.open[board.id] && (
              <OwnServices ids={board.monitors} name={board.name} activeMonitorId={activeMonitorId} />
            )}
          </div>
        )
      })}
      {!guest && (
        <button
          type="button"
          className="add"
          onClick={() => {
            setDrawer(false)
            setCreating(true)
          }}
        >
          <Glyph name="plus" size={14} />
          <span>{t('newBoard')}</span>
        </button>
      )}
    </>
  )

  // The drawer of a narrow screen always shows the whole sidebar.
  const nextLang = lang === 'zh' ? 'en' : 'zh' // i18n-exempt: toggles active locale
  const folded = rail && !drawer && !isMobile
  const drawerTools = (
    <>
      <button
        className="lm-btn ghost small icon"
        onClick={() => {
          setDrawer(false)
          setPalette(true)
        }}
        title={t('searchTitle')}
        aria-label={t('search')}
      >
        <Glyph name="search" size={16} />
      </button>
      <NotificationBell placement="side" />
      <button
        className="lm-btn ghost small icon"
        onClick={() => setLang(nextLang)}
        title={t('langSwitchTitle')}
        aria-label={t('langSwitchTitle')}
        style={{ fontSize: 11.5, fontWeight: 600, letterSpacing: '-0.02em' }}
      >
        {t('sh_langToggleShort')}
      </button>
      <button
        className="lm-btn ghost small icon"
        onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
        title={theme === 'light' ? t('toDark') : t('toLight')}
        aria-label={theme === 'light' ? t('toDark') : t('toLight')}
      >
        <Glyph name={theme === 'light' ? 'moon' : 'sun'} size={16} />
      </button>
      {launcher && folded && (
        <button
          type="button"
          className="lm-btn ghost small icon"
          onClick={() => openCurrentInBrowser()}
          title={t('sh_winOpenBrowserTitle')}
          aria-label={t('sh_winOpenBrowserTitle')}
        >
          <Glyph name="external" size={15} />
        </button>
      )}
      <button
        className="lm-btn ghost small icon"
        aria-pressed={assistant}
        onClick={() => {
          setDrawer(false)
          toggleAssistant()
        }}
        title={t('bohemiaTitle')}
        aria-label={t('bohemia')}
      >
        <BohemiaMark size={18} />
      </button>
    </>
  )
  const railNodes = (
    <SideRail
      boards={boardList}
      currentBoard={currentBoard}
      devices={otherCloudDevices}
      activeDeviceId={activeCloudDeviceId}
      remoteBoards={guest ? [] : remoteBoards}
      activeRemoteId={activeRemoteId}
      pages={pages}
      ownDevices={
        !guest
          ? {
              href: '#/devices',
              glyph: 'computer',
              label: t('devicesNav'),
              count: deviceAlerts,
              match: parts[0] === 'devices',
            }
          : undefined
      }
      account={
        guest || !cloudStatus
          ? undefined
          : {
              label: cloudStatus.loggedIn ? cloudStatus.email || t('paneAccount') : t('cloudLoginShort'),
              tone: cloudStatus.loggedIn ? (cloudStatus.lastError ? 'down' : 'up') : undefined,
            }
      }
      expand={toggleRail}
      hideChrome={!isMobile}
      tools={
        <>
          {!guest && <WebUpdatePill compact />}
          {drawerTools}
          <LiveStatusButton variant="rail" />
        </>
      }
    />
  )

  return (
    <div
      className="lm-app"
      data-drawer={drawer ? 'open' : undefined}
      data-guest={guest || undefined}
      data-side={folded ? 'rail' : undefined}
      data-bohemia={bohemiaDocked ? 'dock' : undefined}
      data-assistant-open={assistant || parts[0] === 'assistant' ? '1' : undefined}
      data-ai-locked={aiLocked ? '1' : undefined}
      data-ai-scenario={aiScenario}
      data-route={parts[0] || 'boards'}
      style={bohemiaDocked ? ({ '--bohemia-dock-w': `${dockWidth}px` } as CSSProperties) : undefined}
    >
      <a className="lm-skip" href="#main-content">
        {t('sh_skipToContent')}
      </a>
      <TopMenuBar
        isMobile={isMobile}
        title={title}
        hash={hash}
        brand={brandNode}
        rail={rail}
        toggleRail={toggleRail}
        onOpenDrawer={onOpenDrawer}
        boardsActive={boardsActive}
        pages={pages}
        guest={guest}
        launcher={launcher}
        theme={theme}
        onToggleTheme={onToggleTheme}
        assistant={assistant || parts[0] === 'assistant'}
        onToggleAssistant={onToggleAssistant}
        onOpenSearch={onOpenSearch}
        onOpenShortcuts={onOpenShortcuts}
        liveNode={liveTopbarNode}
        agentsNode={agentsNode}
        visitorsNode={visitorsNode}
        updateNode={updateNode}
        accountNode={accountNode}
        profileNode={profileNode}
        customChrome={customChrome}
        maximized={hostMaximized}
        onDragStart={startHostDrag}
        onResizeTop={startHostResizeTop}
        onMinimize={minimizeHostWindow}
        onToggleMaximize={toggleHostMaximize}
        onCloseWindow={closeHostWindow}
        androidRemoteNode={androidRemoteNode}
      />
      <aside className="lm-side" aria-label={t('appNavAria')}>
        {folded ? (
          railNodes
        ) : (
          <>
            {isMobile && (
              <div className="lm-side-head">
                <Brand />
                <button
                  type="button"
                  className="lm-btn ghost small icon"
                  aria-label={t('sh_closeNavAria')}
                  onClick={() => setDrawer(false)}
                >
                  <Glyph name="close" size={16} />
                </button>
              </div>
            )}
            <div className="lm-side-scroll">
              <section className="lm-side-sec" aria-label={t('boards')}>
                <div className="lm-sec-head">
                  <span className="lm-sec-title">{t('boards')}</span>
                  <span className="lm-sec-meta">
                    {totalOwnAndCloudDown > 0 && (
                      <span className="lm-sec-pill is-bad">
                        {t('sideDownCount', { count: totalOwnAndCloudDown })}
                      </span>
                    )}
                    {totalOwnAndCloudBoards > 0 && (
                      <span className="lm-sec-count">{totalOwnAndCloudBoards}</span>
                    )}
                  </span>
                </div>
                {guest && totalOwnAndCloudBoards > 0 && (
                  <>
                    <div
                      className="lm-guest-account"
                      role="group"
                      aria-label={t('guestAccountAria', { name: guestAccountName })}
                    >
                      <Avatar
                        value={lan?.avatar}
                        seed={lan?.fingerprint || guestAccountName}
                        size={24}
                      />
                      <div className="lm-guest-account-copy">
                        <div className="lm-guest-account-row">
                          <span className="lm-guest-account-name">{guestAccountName}</span>
                          <span className="lm-guest-account-badge">{t('guestAccountBadge')}</span>
                        </div>
                        <span className="lm-guest-account-sub">
                          {t('sideDeviceCount', { count: guestSharedDeviceCount })} ·{' '}
                          {t('sideBoardCount', { count: totalOwnAndCloudBoards })}
                        </span>
                      </div>
                    </div>
                    <div className="lm-dim-switch" role="group" aria-label={t('sideViewDimensionAria')}>
                      <button
                        type="button"
                        aria-pressed={guestDim === 'device'}
                        onClick={() => chooseGuestDim('device')}
                      >
                        {t('sideViewByDevice')}
                      </button>
                      <button
                        type="button"
                        aria-pressed={guestDim === 'account'}
                        onClick={() => chooseGuestDim('account')}
                      >
                        {t('sideViewByAccount')}
                      </button>
                    </div>
                  </>
                )}
                <nav className="lm-nav" aria-label={t('boards')}>
                  {guest && guestDim === 'account' && totalOwnAndCloudBoards > 0 ? (
                    <div
                      role="group"
                      aria-label={t('sideDeviceBoards', { name: guestAccountName })}
                      className="lm-dev-card is-guest-account-view"
                      data-bad={totalOwnAndCloudDown > 0 || undefined}
                    >
                      <div className="lm-dev-body">
                        {boardList.map((board) => {
                          const total = board.summary.services + board.summary.children
                          const active =
                            (current?.id === board.id && !activeMonitorId && boardsActive) || undefined
                          return (
                            <div key={'self:' + board.id} className="lm-nav-board">
                              <a
                                href={'#/boards/' + encodeURIComponent(board.id)}
                                aria-current={active ? 'page' : undefined}
                              >
                                <Dot state={board.summary.state} />
                                <span className="name">{board.name}</span>
                                <span className="lm-guest-dev-chip" title={selfName}>
                                  {selfName}
                                </span>
                                {board.summary.down > 0 ? (
                                  <span className="count bad">{board.summary.down}</span>
                                ) : total > 0 ? (
                                  <span className="count">{total}</span>
                                ) : null}
                              </a>
                            </div>
                          )
                        })}
                        {otherCloudDevices.flatMap((dev) =>
                          dev.boards.map((board) => {
                            const total = board.summary.services + board.summary.children
                            const active =
                              activeCloudDeviceId === dev.id &&
                              activeCloudBoardId === board.id &&
                              !activeCloudMonitorId
                            return (
                              <div key={dev.id + ':' + board.id} className="lm-nav-board">
                                <a
                                  href={
                                    '#/cloud/' +
                                    encodeURIComponent(dev.id) +
                                    '/boards/' +
                                    encodeURIComponent(board.id)
                                  }
                                  aria-current={active ? 'page' : undefined}
                                >
                                  <Dot state={board.summary.state} />
                                  <span className="name">{board.name}</span>
                                  <span className="lm-guest-dev-chip" title={dev.name}>
                                    {dev.name}
                                  </span>
                                  {board.summary.down > 0 ? (
                                    <span className="count bad">{board.summary.down}</span>
                                  ) : total > 0 ? (
                                    <span className="count">{total}</span>
                                  ) : null}
                                </a>
                              </div>
                            )
                          }),
                        )}
                      </div>
                    </div>
                  ) : /* Companion Android phones without local boards hide their empty self card and spotlight synced hosts. */
                  companionMode && otherCloudDevices.length === 0 ? (
                    <div className="lm-dev-card lm-android-side-empty">
                      <p>{t('sh_androidSideEmpty')}</p>
                      <div className="lm-android-side-empty-acts">
                        <a
                          href="#/settings/account"
                          className="lm-btn primary small"
                          onClick={() => setDrawer(false)}
                        >
                          <Glyph name="cloud" size={14} />
                          {t('sh_androidSideCloudBtn')}
                        </a>
                        <button
                          type="button"
                          className="lm-btn small"
                          onClick={() => {
                            setDrawer(false)
                            setHostSwitcherOpen(true)
                          }}
                        >
                          <Glyph name="computer" size={14} />
                          {t('sh_androidSideDirectBtn')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <CloudDeviceGroups
                      devices={otherCloudDevices}
                      order={cloudDevices.map((dev) => dev.id)}
                      selfId={guest ? undefined : cloudDevices.find((dev) => dev.isCurrent)?.id}
                      hideSelf={companionMode || (guest && boardList.length === 0 && otherCloudDevices.length > 0)}
                      saveOrder={guest ? undefined : saveDeviceOrder}
                      self={(sort) => (
                        <div
                          {...sort.card}
                          role="group"
                          aria-label={t('sideDeviceBoards', { name: selfName })}
                          className="lm-dev-card is-self"
                          data-bad={ownDown > 0 || undefined}
                        >
                          {sort.grip}
                          <div className="lm-dev-head-static" {...sort.head}>
                            <span className="lm-dev-ava">
                              <Avatar
                                value={lan?.avatar}
                                seed={cloudStatus?.deviceId || lan?.fingerprint || 'self'}
                                size={20}
                              />
                              <span className="lm-dev-online is-on" aria-hidden="true" />
                            </span>
                            <span className="lm-dev-ident">
                              <span className="lm-dev-title-row">
                                <span
                                  className="lm-dev-name"
                                  title={[
                                    ...new Set([guest ? '' : selfName, lan?.hostname, formatOS(selfOS)?.label]),
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                >
                                  {selfName}
                                </span>
                                {!guest && selfName !== t('cloudDeviceThis') && (
                                  <span className="lm-dev-self-tag">{t('cloudDeviceThis')}</span>
                                )}
                              </span>
                              <OSBadge os={selfOS} compact />
                            </span>
                            <HealthPill down={ownDown} empty={boardList.length === 0} />
                          </div>
                          <div className="lm-dev-body">
                            {ownBoardNodes}
                            {!guest && (
                              <DeviceNavLink
                                href="#/devices"
                                label={t('devicesNav')}
                                count={deviceAlerts}
                                current={parts[0] === 'devices'}
                              />
                            )}
                          </div>
                        </div>
                      )}
                      selfName={selfName}
                      activeDeviceId={activeCloudDeviceId || (!parts.length && companionMode ? firstSyncedBoard?.deviceId : undefined)}
                      activeBoardId={activeCloudBoardId || (!parts.length && companionMode ? firstSyncedBoard?.boardId : undefined)}
                      activeMonitorId={activeCloudMonitorId}
                      activeDevices={parts[0] === 'cloud' && parts[2] === 'devices'}
                      devicesEntry={!guest}
                      folds={folds}
                    />
                  )}
                </nav>
              </section>
              {!guest && otherCloudDevices.length > 0 && <CrossDeviceCard />}
              {!guest && remoteBoards.length > 0 && (
                <SharedBoardsNav
                  remoteBoards={remoteBoards}
                  departments={departments.value}
                  activeRemoteId={activeRemoteId}
                  activeRemoteMonitorId={activeRemoteMonitorId}
                  folds={folds}
                />
              )}
            </div>
            {isMobile ? (
              <div className="lm-side-bottom">
                {(() => {
                  const drawerPages = isAndroidApp()
                    ? pages.filter((p) => !['#/alerts', '#/assistant', '#/settings'].includes(p.href))
                    : pages
                  if (!drawerPages.length) return null
                  return (
                    <nav className="lm-nav lm-nav-main" aria-label={t('appMainNavAria')}>
                      {drawerPages.map((page) => (
                        <a key={page.href} href={page.href} aria-current={page.match ? 'page' : undefined}>
                          {page.bohemia ? <BohemiaMark size={17} /> : <Glyph name={page.glyph} size={17} />}
                          <span className="name">{page.label}</span>
                          {page.count ? (
                            <span className={'count ' + (page.href === '#/alerts' ? 'bad' : 'accent')}>
                              {page.count}
                            </span>
                          ) : null}
                        </a>
                      ))}
                    </nav>
                  )
                })()}
                {!guest && drawer && (
                  <div className="lm-side-dock">
                    {!isAndroidApp() && <SideAgents />}
                    {!isAndroidApp() && <HostVisitorsPill />}
                    <div className="lm-side-account-row">
                      <CloudAccountPill />
                      <AccountMenu size={28} onNavigate={() => setDrawer(false)} />
                    </div>
                    {!launcher && !isAndroidApp() && <WebUpdatePill />}
                  </div>
                )}
                {launcher && (
                  <div
                    className="lm-desktop-bar"
                    role="group"
                    aria-label={t('sh_winDesktopBarAria')}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setDrawer(false)
                        setHostWindowMode('compact')
                        window.location.hash = '#/start'
                      }}
                      title={t('sh_winCompactTitle')}
                    >
                      <Glyph name="minimize" size={13} />
                      {t('sh_winCompactLabel')}
                    </button>
                    <button
                      type="button"
                      onClick={() => openCurrentInBrowser()}
                      title={t('sh_winBrowserTitle')}
                    >
                      <Glyph name="external" size={13} />
                      {t('sh_winBrowserLabel')}
                    </button>
                  </div>
                )}
                <div className="lm-side-credit">
                  <span>© 2026 LFen</span>
                  <Credits />
                </div>
                <div className="lm-side-foot">
                  <LiveStatusButton variant="drawer" />
                  {isAndroidApp() ? (
                    <div className="lm-side-android-tools">
                      <button
                        className="lm-btn ghost small icon"
                        onClick={() => setLang(nextLang)}
                        title={t('langSwitchTitle')}
                        aria-label={t('langSwitchTitle')}
                        style={{ fontSize: 11.5, fontWeight: 600, letterSpacing: '-0.02em' }}
                      >
                        {t('sh_langToggleShort')}
                      </button>
                      <button
                        className="lm-btn ghost small icon"
                        onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
                        title={theme === 'light' ? t('toDark') : t('toLight')}
                        aria-label={theme === 'light' ? t('toDark') : t('toLight')}
                      >
                        <Glyph name={theme === 'light' ? 'moon' : 'sun'} size={16} />
                      </button>
                    </div>
                  ) : (
                    drawerTools
                  )}
                </div>
              </div>
            ) : (
              <div className="lm-side-microfoot">
                <span>© 2026 LFen</span>
                <Credits />
              </div>
            )}
          </>
        )}
      </aside>
      <div className="lm-scrim" onClick={() => setDrawer(false)} />
      <div
        className="lm-main"
        data-full={parts[0] === 'assistant' ? 'assistant' : undefined}
        data-ai-phase={parts[0] !== 'assistant' && pageActivity.phase !== 'idle' ? pageActivity.phase : undefined}
        data-ai-scenario={aiScenario}
        data-ai-locked={aiLocked ? '1' : undefined}
      >
        <main id="main-content" ref={mainContentRef}>
          {parts[0] !== 'assistant' && (
            <div className="lm-banners">
              {launcher && (
                <Suspense fallback={null}>
                  <HostUpdateCard />
                </Suspense>
              )}
              {leaveLAN && (
                <div className="lm-note" data-tone="info">
                  <Glyph name="lock" size={16} />
                  <span>{t('lanAccessInUse')}</span>
                  <button className="lm-btn small" onClick={leaveLAN}>
                    {t('lanAccessLeave')}
                  </button>
                </div>
              )}
              <HTTPWarning hidden={guest || !!lan?.web} />
              <PortNotice />
              <ErrorNotice message={error} />
              <NotificationPauseBanner />
              <CollectorConfigWarnings />
              <HostWarnings />
              <RuleErrorWarnings />
            </div>
          )}
          {(data || (boardsLoaded && boardList.length > 0)) && <BackBar />}
          {data ||
          (boardsLoaded &&
            boardList.length > 0 &&
            (!parts.length ||
              ['boards', 'monitors', 'lan', 'cloud', 'assistant', 'settings', 'admin', 'devices'].includes(
                parts[0] || '',
              ))) ? (
            <ErrorBoundary resetKey={hash}>
              <Suspense
                fallback={
                  <div className="lm-page">
                    <PageLoading label={t('appOpeningPage')} />
                  </div>
                }
              >
                <Route
                  parts={parsedParts}
                  themeChoice={themeChoice}
                  setTheme={setTheme}
                  openAssistant={openAssistant}
                  switchAssistantToPanel={switchAssistantToPanel}
                  switchAssistantToDock={switchAssistantToDock}
                  companionBoard={companionMode ? firstSyncedBoard : undefined}
                />
              </Suspense>
            </ErrorBoundary>
          ) : (
            <div className="lm-page">
              {error ? (
                <div className="lm-note" data-tone="down">
                  <span>{t('appLoadError')}</span>
                  <button type="button" className="lm-btn small" onClick={refresh}>
                    {t('retry')}
                  </button>
                </div>
              ) : (
                <PageLoading label={t('appLoadingData')} />
              )}
            </div>
          )}
          {parts[0] !== 'assistant' && <GuestVisitorBar openAssistant={openAssistant} />}
        </main>
      </div>
      <PageAura activity={pageActivity} hidden={parts[0] === 'assistant'} />
      {assistant && parts[0] !== 'assistant' && (
        <Suspense fallback={null}>
          <Assistant
            mode={assistantPlacement}
            dockWidth={dockWidth}
            onResizeDock={resizeDock}
            onSwitchPlacement={isMobile ? undefined : switchPlacement}
            close={toggleAssistant}
          />
        </Suspense>
      )}
      {palette && (
        <Suspense fallback={null}>
          <CommandPalette
            close={() => setPalette(false)}
            askAssistant={() => parts[0] !== 'assistant' && !assistant && toggleAssistant()}
            setTheme={setTheme}
            toggleRail={toggleRail}
            openShortcuts={() => setShortcutsOpen(true)}
            openNewBoard={guest ? undefined : () => setCreating(true)}
          />
        </Suspense>
      )}
      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsDialog close={() => setShortcutsOpen(false)} />
        </Suspense>
      )}
      {creating && (
        <Suspense fallback={null}>
          <NewBoard close={() => setCreating(false)} />
        </Suspense>
      )}
      {hostSwitcherOpen && (
        <Suspense fallback={null}>
          <AndroidHostSwitcherDialog close={closeHostSwitcher} />
        </Suspense>
      )}
      <MobileBottomNav
        hash={hash}
        boardsHref={defaultBoardHref}
        boardsActive={boardsActive}
        devicesHref={devicesNavHref}
        devicesActive={parts[0] === 'devices' || (parts[0] === 'cloud' && parts[2] === 'devices')}
        alertsCount={firing}
        guest={guest}
        assistantOpen={assistant && parts[0] !== 'assistant'}
        onToggleAssistant={onToggleAssistant}
      />
    </div>
  )
}

/* Pages from before the redesign keep working inside the new frame. */
function Legacy({ children }: { children: ReactNode }) {
  return <div className="lm-legacy content lg-content">{children}</div>
}

function Missing({ title }: { title: string }) {
  const { t } = useI18n()
  return (
    <div className="lm-page">
      <div className="lm-note">
        {title}
        <a className="lm-btn small" href="#/">
          {t('cloudBackToBoards')}
        </a>
      </div>
    </div>
  )
}

function Route({
  parts,
  themeChoice,
  setTheme,
  openAssistant,
  switchAssistantToPanel,
  switchAssistantToDock,
  companionBoard,
}: {
  parts: string[] | null
  themeChoice: ThemeChoice
  setTheme: (theme: ThemeChoice) => void
  openAssistant: () => void
  switchAssistantToPanel: () => void
  switchAssistantToDock: () => void
  companionBoard?: { deviceId: string; boardId: string }
}) {
  const { boardList, boardsLoaded, boards: views } = useAppNav()
  const { t } = useI18n()
  if (!parts) return <Missing title={t('appInvalidUrl')} />
  const [section, first, second, third] = parts
  const home = () => {
    if (boardList.length) return <BoardPage key={boardList[0].id} id={boardList[0].id} />
    if (companionBoard)
      return (
        <CloudBoardPage
          key={companionBoard.deviceId + ':' + companionBoard.boardId}
          deviceId={companionBoard.deviceId}
          boardId={companionBoard.boardId}
        />
      )
    if (!boardsLoaded) return <div className="lm-page lm-muted">{t('boardLoading')}</div>
    return <Welcome />
  }
  switch (section) {
    case undefined:
      return home()
    case 'boards':
      if (!first) return home()
      // Links from before the redesign point custom chart pages at #/boards/<id>.
      if (
        boardsLoaded &&
        !boardList.some((board) => board.id === first) &&
        views.some((view) => view.id === first)
      )
        return (
          <Legacy>
            <Views id={first} />
          </Legacy>
        )
      return <BoardPage key={first} id={first} />
    case 'monitors':
      return first ? <ServicePage key={first} id={first} /> : home()
    case 'lan':
      if (!first) return <LanPage />
      if (first === 'remote' && second && third === 'monitors' && parts[4])
        return <RemoteServicePage key={second + ':' + parts[4]} id={second} monitor={parts[4]} />
      if (first === 'remote' && second) return <RemoteBoardPage key={second} id={second} />
      break
    case 'cloud':
      if (first && second === 'boards' && third)
        return <CloudBoardPage key={first + ':' + third} deviceId={first} boardId={third} />
      if (first && second === 'monitors' && third)
        return <CloudServicePage key={first + ':' + third} deviceId={first} monitorId={third} />
      if (first && second === 'devices') return <DevicesPage cloudDevice={first} />
      break
    case 'assistant':
      return <AssistantPage openPanel={switchAssistantToPanel} openDock={switchAssistantToDock} />
    case 'settings':
      return (
        <Settings
          section={first}
          themeChoice={themeChoice}
          setTheme={setTheme}
          openAssistant={openAssistant}
        />
      )
    case 'admin':
      if (first === 'growth') return <GrowthPage />
      break
    case 'devices':
      return <DevicesPage focus={first} />
    case 'views':
      return <Legacy>{first ? <Views key={first} id={first} /> : <Views />}</Legacy>
    case 'alerts':
      if (!first)
        return (
          <Legacy>
            <Alerts />
          </Legacy>
        )
      if (!second || second === 'diagnostics')
        return (
          <Legacy>
            <Diagnostic id={first} />
          </Legacy>
        )
      break
    case 'explore':
      return (
        <Legacy>
          <Explore />
        </Legacy>
      )
    case 'connect':
      return (
        <Legacy>
          <Connect />
        </Legacy>
      )
    case 'teams':
      if (!first)
        return (
          <Legacy>
            <Teams />
          </Legacy>
        )
      if (first === 'join')
        return (
          <Legacy>
            <TeamJoin />
          </Legacy>
        )
      if (second)
        return (
          <Legacy>
            <SharedTeamView key={first + ':' + second} joined={first} share={second} />
          </Legacy>
        )
      break
    case 'notifications':
      if (!first)
        return (
          <Legacy>
            <Notifications />
          </Legacy>
        )
      if (first === 'setup')
        return (
          <Legacy>
            <Setup />
          </Legacy>
        )
      if (first === 'rules')
        return (
          <Legacy>
            <RuleNotifications />
          </Legacy>
        )
      if (first === 'templates' && second)
        return (
          <Legacy>
            <TemplateEditor id={second} key={second} />
          </Legacy>
        )
      break
    case 'hosts':
      if (first && !second)
        return (
          <Legacy>
            <HostDetail key={first} collector={first} />
          </Legacy>
        )
      if (first && second === 'targets' && third)
        return (
          <Legacy>
            <TargetDetail key={first + ':' + third} collector={first} target={third} />
          </Legacy>
        )
      break
  }
  return <Missing title={t('appPageNotFound')} />
}

function CollectorConfigWarnings() {
  const { data } = useAppLive()
  const { t } = useI18n()
  return (
    <>
      {data?.collectors
        .filter((host) => host.config?.state === 'rejected' || host.config?.state === 'outdated')
        .map((host) => (
          <div className="notice notice-warning" role="status" key={host.id}>
            {t('warnCollectorConfig', {
              name: host.hostname || host.id,
              message: host.config?.message || '',
            })}
          </div>
        ))}
    </>
  )
}

function RuleErrorWarnings() {
  const { data } = useAppLive()
  const { t } = useI18n()
  const active = data?.ruleErrors.filter((row) => row.active) || []
  if (!active.length) return null
  return (
    <div className="notice notice-warning rule-errors" role="status" aria-label={t('warnRuleErrorsAria')}>
      <ul>
        {active.slice(0, 3).map((row) => (
          <li key={row.ruleId}>
            {t('warnRuleErrorItem', { name: row.ruleName || row.ruleId, error: row.error })}
          </li>
        ))}
      </ul>
      {active.length > 3 && <p>{t('warnRuleErrorsMore', { count: active.length })}</p>}
    </div>
  )
}

function LoginScreen({
  authError,
  onLogin,
  onReconnect,
}: {
  authError: string
  onLogin: (value: string, role: Scope, keep?: boolean) => void
  onReconnect: (fresh: Bootstrap) => void
}) {
  const { t } = useI18n()
  const desktop = inLauncher()
  const localHost = desktop || isLoopbackHost()
  const customChrome = hasCustomChrome()
  const hostMaximized = useHostMaximized(customChrome)
  const [reconnecting, setReconnecting] = useState(false)
  const [reconnectError, setReconnectError] = useState('')
  const mountedRef = useRef(true)
  const reconnectingRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const tryReconnect = useCallback(
    async (silent = false) => {
      if (reconnectingRef.current) return
      reconnectingRef.current = true
      if (!silent) {
        setReconnecting(true)
        setReconnectError('')
      }
      try {
        let outcome = await freshBootstrap()
        if (outcome.status !== 'ok' && localHost) {
          outcome = await fetchLocalSessionFallback()
        }
        if (!mountedRef.current) return
        if (outcome.status === 'ok') {
          onReconnect(outcome.value)
          return
        }
        if (!silent) {
          setReconnectError(t('sh_loginReconnectFailed'))
        }
      } finally {
        reconnectingRef.current = false
        if (mountedRef.current && !silent) setReconnecting(false)
      }
    },
    [localHost, onReconnect, t],
  )
  // When the desktop window regains focus after the local service restarts, recover automatically.
  useEffect(() => {
    if (!desktop) return
    const onFocus = () => {
      void tryReconnect(true)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [desktop, tryReconnect])
  const tokenHelp = (
    <>
      <p>{t('sh_loginHelpStep')}</p>
      <pre>
        <code>{t('sh_loginHelpCmd')}</code>
      </pre>
      <p>{t('sh_loginHelpNote')}</p>
    </>
  )
  return (
    <main className={'login-screen' + (customChrome ? ' has-chrome' : '')}>
      <TopResizeStrip enabled={customChrome && !hostMaximized} onResizeTop={startHostResizeTop} />
      {customChrome && (
        <div
          className="lm-standalone-winbar"
          onMouseDown={(event) =>
            onChromeMouseDown(event, {
              enabled: true,
              onDragStart: startHostDrag,
              onToggleMaximize: toggleHostMaximize,
            })
          }
        >
          <WindowControls
            compact
            maximized={hostMaximized}
            onMinimize={minimizeHostWindow}
            onToggleMaximize={toggleHostMaximize}
            onClose={closeHostWindow}
          />
        </div>
      )}
      <div className="login-card">
        <HTTPWarning />
        <Brand />
        <h1>{desktop ? t('sh_loginDesktopTitle') : t('sh_loginTitle')}</h1>
        <p className="muted">
          {desktop ? t('sh_loginDesktopLead') : localHost ? t('sh_loginLocalLead') : t('sh_loginLead')}
        </p>
        <ErrorNotice message={reconnectError || authError} />
        {desktop ? (
          <>
            <div className="login-client-actions">
              <button
                type="button"
                className="lm-btn primary"
                disabled={reconnecting}
                onClick={() => void tryReconnect(false)}
              >
                <Glyph name="refresh" size={14} />
                {reconnecting ? t('sh_loginReconnecting') : t('sh_loginReconnect')}
              </button>
              <button type="button" className="lm-btn" onClick={closeHostWindow}>
                {t('sh_loginExitClient')}
              </button>
            </div>
            <details className="access-help login-manual-token">
              <summary>{t('sh_loginManualTokenSummary')}</summary>
              <div className="login-manual-token-body">
                <TokenForm complete={onLogin} submit={t('sh_loginSubmit')} />
                {tokenHelp}
              </div>
            </details>
          </>
        ) : (
          <>
            {localHost && (
              <div className="login-client-actions">
                <button
                  type="button"
                  className="lm-btn"
                  disabled={reconnecting}
                  onClick={() => void tryReconnect(false)}
                >
                  <Glyph name="refresh" size={14} />
                  {reconnecting ? t('sh_loginReconnecting') : t('sh_loginReconnect')}
                </button>
              </div>
            )}
            <TokenForm complete={onLogin} submit={t('sh_loginSubmit')} />
            <details className="access-help">
              <summary>{t('sh_loginHelpSummary')}</summary>
              {tokenHelp}
            </details>
          </>
        )}
      </div>
    </main>
  )
}

function NotificationPauseBanner() {
  const { api, scope, refresh } = useAppEnv()
  const { data } = useAppLive()
  const { lang, t } = useI18n()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const pause = data?.pause
  if (!pause?.paused || pause.until === null) return null
  return (
    <div className="notice notice-warning" role="status" data-control="notification-pause">
      <span>
        {t('warnNotifPausedUntil', {
          time: new Date(pause.until).toLocaleTimeString(getLocaleOption(lang).intlLocale, {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }),
        })}
      </span>{' '}
      <button
        className="button small-button"
        disabled={busy}
        onClick={() => {
          if (scope !== 'config' && scope !== 'admin') return askAccess('config', t('warnNotifResume'))
          const controller = new AbortController()
          pending.current = controller
          setBusy(true)
          setError('')
          void api
            .request('/notifications/pause', { method: 'DELETE', signal: controller.signal })
            .then(() => {
              if (!controller.signal.aborted) refresh()
            })
            .catch((err: unknown) => {
              if (!controller.signal.aborted)
                setError(err instanceof Error ? err.message : t('warnNotifResumeFailed'))
            })
            .finally(() => {
              if (!controller.signal.aborted) setBusy(false)
            })
        }}
      >
        {busy ? t('warnNotifResuming') : t('warnNotifResume')}
      </button>
      <ErrorNotice message={error} />
    </div>
  )
}

/* The agents connected right now, at the foot of the side bar: their logos and a live signal. */
function SideAgents() {
  const { t } = useI18n()
  const connected = (useAgents() || []).filter((agent) => agent.connected)
  if (!connected.length) return null
  const groups = groupAgents(connected)
  const label =
    groups.length === 1 && connected.length === 1
      ? t('agentConnectedNamed', { name: agentName(connected[0]) })
      : t('agentConnectedMany', { count: connected.length })
  return (
    <a
      className="lm-side-agents"
      href="#/settings/agent"
      title={t('agentSignalConnectedTitle', {
        name: groups.map((group) => group.name).join(t('sh_listSep')),
      })}
    >
      <AgentStack list={connected} max={3} />
      <span className="name">{label}</span>
      <Signal />
    </a>
  )
}
