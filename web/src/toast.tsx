/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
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

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const seq = useRef(1)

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
      {items.length > 0 &&
        createPortal(
          <div className="lm-toast-stack" aria-live="polite" aria-relevant="additions text">
            {items.map((item) => (
              <ToastCard key={item.id} item={item} dismiss={dismiss} />
            ))}
          </div>,
          document.body,
        )}
    </ToastContext.Provider>
  )
}

export function useToast(): ToastAPI {
  return useContext(ToastContext)
}
