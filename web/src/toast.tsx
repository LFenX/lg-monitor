/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import './notifications-ui.css'

export type ToastTone = 'info' | 'success' | 'warn' | 'error'

export type ToastAction = {
  label: string
  onClick: () => void
}

export type ToastOptions = {
  tone?: ToastTone
  title: string
  detail?: string
  action?: ToastAction
  durationMs?: number
}

type ToastItem = {
  id: number
  tone: ToastTone
  title: string
  detail?: string
  action?: ToastAction
  durationMs: number
}

type ToastAPI = {
  notify: (options: ToastOptions) => number
  success: (title: string, detail?: string, action?: ToastAction) => number
  error: (title: string, detail?: string, action?: ToastAction) => number
  warn: (title: string, detail?: string, action?: ToastAction) => number
  info: (title: string, detail?: string, action?: ToastAction) => number
  dismiss: (id: number) => void
  clear: () => void
}

const MAX_TOASTS = 3

const noopAPI: ToastAPI = {
  notify: () => 0,
  success: () => 0,
  error: () => 0,
  warn: () => 0,
  info: () => 0,
  dismiss: () => {},
  clear: () => {},
}

const ToastContext = createContext<ToastAPI>(noopAPI)

function ToastCard({ item, dismiss }: { item: ToastItem; dismiss: (id: number) => void }) {
  const { t } = useI18n()
  const paused = useRef(false)
  const remaining = useRef(item.durationMs)
  const started = useRef(Date.now())
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const arm = useCallback(() => {
    clearTimeout(timer.current)
    if (remaining.current <= 0) return
    started.current = Date.now()
    timer.current = setTimeout(() => dismiss(item.id), remaining.current)
  }, [dismiss, item.id])

  useEffect(() => {
    arm()
    return () => clearTimeout(timer.current)
  }, [arm])

  const pause = () => {
    if (paused.current) return
    paused.current = true
    clearTimeout(timer.current)
    remaining.current = Math.max(400, remaining.current - (Date.now() - started.current))
  }

  const resume = () => {
    if (!paused.current) return
    paused.current = false
    arm()
  }

  return (
    <div
      className="lm-toast"
      data-tone={item.tone}
      role={item.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={pause}
      onMouseLeave={resume}
    >
      <span className="lm-toast-dot" aria-hidden="true" />
      <div className="lm-toast-body">
        <p className="lm-toast-title">{item.title}</p>
        {item.detail && <p className="lm-toast-detail">{item.detail}</p>}
        {item.action && (
          <button
            type="button"
            className="lm-toast-action"
            onClick={() => {
              item.action?.onClick()
              dismiss(item.id)
            }}
          >
            {item.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        className="lm-toast-close"
        aria-label={t('toastClose')}
        onClick={() => dismiss(item.id)}
      >
        <Glyph name="close" size={14} />
      </button>
      {item.durationMs > 0 && (
        <span
          className="lm-toast-bar"
          aria-hidden="true"
          style={{ '--toast-ms': item.durationMs + 'ms' } as CSSProperties}
        />
      )}
    </div>
  )
}

function resolveToastHost(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const openDialogs = document.querySelectorAll<HTMLElement>('dialog[open]')
  if (openDialogs.length > 0) {
    const top = openDialogs[openDialogs.length - 1]
    if (top && top.isConnected) return top
  }
  if (document.fullscreenElement instanceof HTMLElement && document.fullscreenElement.isConnected) {
    return document.fullscreenElement
  }
  return document.body
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const [, setHostTick] = useState(0)
  const seq = useRef(1)

  const hasToasts = items.length > 0
  const toastHost = hasToasts ? resolveToastHost() : null
  const toastHostRef = useRef<HTMLElement | null>(null)
  toastHostRef.current = toastHost

  // Reconcile synchronously after commit when toasts or host change so a toast triggered in the same batch
  // that unmounts/closes a <dialog open> is never stranded inside a detached or closed dialog host.
  useLayoutEffect(() => {
    if (!hasToasts || !toastHost) return
    const current = resolveToastHost()
    if (!toastHost.isConnected || toastHost !== current) {
      setHostTick((n) => (n + 1) % 1000000)
    }
  }, [hasToasts, items, toastHost])

  useEffect(() => {
    if (!hasToasts || typeof document === 'undefined') return
    let raf = 0
    const reconcile = () => {
      const current = resolveToastHost()
      if (toastHostRef.current && (!toastHostRef.current.isConnected || toastHostRef.current !== current)) {
        setHostTick((n) => (n + 1) % 1000000)
      }
    }
    const scheduleReconcile = () => {
      if (raf) return
      if (typeof requestAnimationFrame === 'function') {
        raf = requestAnimationFrame(() => {
          raf = 0
          reconcile()
        })
      } else {
        reconcile()
      }
    }
    // Catch dialogs closed by child useEffect cleanups before listeners attached.
    reconcile()

    const onDialogEvent = (event: Event) => {
      const target = event.target
      if (target instanceof HTMLElement && target.tagName === 'DIALOG') {
        scheduleReconcile()
      }
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('dialog')) {
        scheduleReconcile()
      }
    }

    // Observe only direct children of document.body (portal dialogs) without global subtree/querySelector overhead.
    const bodyMo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            for (const rec of records) {
              for (const node of rec.addedNodes) {
                if (node instanceof HTMLElement && node.tagName === 'DIALOG') {
                  scheduleReconcile()
                  return
                }
              }
              for (const node of rec.removedNodes) {
                if (node instanceof HTMLElement && node.tagName === 'DIALOG') {
                  scheduleReconcile()
                  return
                }
              }
            }
          })
        : null
    bodyMo?.observe(document.body, { childList: true })

    // If currently hosted inside a <dialog>, observe only that single dialog's `open` attribute.
    const activeDialog = toastHost && toastHost.tagName === 'DIALOG' ? toastHost : null
    const dialogMo =
      activeDialog && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(scheduleReconcile)
        : null
    if (activeDialog) {
      dialogMo?.observe(activeDialog, { attributes: true, attributeFilter: ['open'] })
    }

    document.addEventListener('toggle', onDialogEvent, true)
    document.addEventListener('close', onDialogEvent, true)
    document.addEventListener('cancel', onDialogEvent, true)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('fullscreenchange', scheduleReconcile)
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
      bodyMo?.disconnect()
      dialogMo?.disconnect()
      document.removeEventListener('toggle', onDialogEvent, true)
      document.removeEventListener('close', onDialogEvent, true)
      document.removeEventListener('cancel', onDialogEvent, true)
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('fullscreenchange', scheduleReconcile)
    }
  }, [hasToasts, toastHost])

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id))
  }, [])

  const clear = useCallback(() => {
    setItems([])
  }, [])

  const notify = useCallback((options: ToastOptions) => {
    const id = seq.current++
    const tone: ToastTone = options.tone || 'info'
    const durationMs =
      typeof options.durationMs === 'number'
        ? options.durationMs
        : tone === 'error' || tone === 'warn'
          ? 6000
          : 4000
    const next: ToastItem = {
      id,
      tone,
      title: options.title,
      detail: options.detail,
      action: options.action,
      durationMs,
    }
    setItems((prev) => [...prev.slice(-(MAX_TOASTS - 1)), next])
    return id
  }, [])

  const api = useMemo<ToastAPI>(
    () => ({
      notify,
      success: (title, detail, action) => notify({ tone: 'success', title, detail, action }),
      error: (title, detail, action) => notify({ tone: 'error', title, detail, action }),
      warn: (title, detail, action) => notify({ tone: 'warn', title, detail, action }),
      info: (title, detail, action) => notify({ tone: 'info', title, detail, action }),
      dismiss,
      clear,
    }),
    [notify, dismiss, clear],
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      {hasToasts &&
        toastHost &&
        createPortal(
          <div className="lm-toast-stack" aria-live="polite" aria-relevant="additions text">
            {items.map((item) => (
              <ToastCard key={item.id} item={item} dismiss={dismiss} />
            ))}
          </div>,
          toastHost,
        )}
    </ToastContext.Provider>
  )
}

export function useToast(): ToastAPI {
  return useContext(ToastContext)
}
