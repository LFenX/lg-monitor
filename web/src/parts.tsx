/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { ago, useCopy } from './kit'
import { useApp } from './state'
import { agentSetup, quote } from './prompts'
import { isCoarsePointer, isEditableElement, isIMEEvent, lockBodyScroll } from './viewport'

const DialogDepthContext = createContext(0)
type DialogEntry = { token: symbol; depth: number; seq: number }
const dialogStack: DialogEntry[] = []
let dialogSeq = 0

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function isTopDialog(token: symbol) {
  let top: DialogEntry | undefined
  for (const entry of dialogStack) {
    if (!top || entry.depth > top.depth || (entry.depth === top.depth && entry.seq > top.seq)) {
      top = entry
    }
  }
  return top?.token === token
}

export function Dialog({
  title,
  close,
  children,
  footer,
  action,
  wide = false,
  full = false,
  inPlace = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  footer?: ReactNode
  action?: ReactNode
  wide?: boolean
  /* Nearly the whole window, for writing at length: the body becomes a column that fills the height. */
  full?: boolean
  /* Native modal dialogs make everything outside their subtree inert. */
  inPlace?: boolean
}) {
  const { t } = useI18n()
  const depth = useContext(DialogDepthContext) + 1
  const box = useRef<HTMLDivElement>(null)
  // Callers pass a fresh close on every render; keyed on it, the focus below ran on each keystroke and live
  // refresh and pulled the caret back to the first field. The latest close lives in a ref instead.
  const closing = useRef(close)
  useEffect(() => {
    closing.current = close
  })
  useEffect(() => {
    const token = Symbol('dialog')
    dialogStack.push({ token, depth, seq: ++dialogSeq })
    const releaseScroll = lockBodyScroll()
    const key = (event: KeyboardEvent) => {
      if (!isTopDialog(token) || isIMEEvent(event)) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        closing.current()
        return
      }
      if (event.key === 'Tab' && box.current) {
        const nodes = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
          (el) => el.offsetParent !== null || el === document.activeElement,
        )
        if (!nodes.length) return
        const first = nodes[0]
        const last = nodes[nodes.length - 1]
        const active = document.activeElement as HTMLElement | null
        const inside = !!active && box.current.contains(active) && active !== box.current
        if (!inside) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus({ preventScroll: true })
        } else if (event.shiftKey && active === first) {
          event.preventDefault()
          last.focus({ preventScroll: true })
        } else if (!event.shiftKey && active === last) {
          event.preventDefault()
          first.focus({ preventScroll: true })
        }
      }
    }
    window.addEventListener('keydown', key)
    return () => {
      const index = dialogStack.findIndex((entry) => entry.token === token)
      if (index >= 0) dialogStack.splice(index, 1)
      releaseScroll()
      window.removeEventListener('keydown', key)
    }
  }, [depth])
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    if (!box.current?.contains(opener)) {
      if (isCoarsePointer()) {
        // On touch devices, focus the dialog shell rather than an input so the virtual keyboard
        // does not jump up before the user reads the modal.
        box.current?.focus({ preventScroll: true })
      } else {
        const first = box.current?.querySelector<HTMLElement>(
          'input, select, textarea, button.lm-kind, button.primary',
        )
        ;(first || box.current)?.focus({ preventScroll: true })
      }
    }
    return () => {
      if (opener && opener.isConnected && opener.focus && !(isCoarsePointer() && isEditableElement(opener))) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [])
  const overlay = (
    <div className="lm-overlay" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div
        className={'lm-dialog' + (wide ? ' wide' : '') + (full ? ' full' : '')}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={box}
      >
        <header>
          <h2>{title}</h2>
          {action && <div className="lm-dialog-action">{action}</div>}
          <button className="lm-btn ghost icon" onClick={close} aria-label={t('close')}>
            <Glyph name="close" />
          </button>
        </header>
        <div className="body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  )
  const wrapped = <DialogDepthContext.Provider value={depth}>{overlay}</DialogDepthContext.Provider>
  return inPlace ? wrapped : createPortal(wrapped, document.body)
}

export function Menu({ children, label }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false)
  const { t } = useI18n()
  const resolvedLabel = label ?? t('moreActions')
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (isIMEEvent(event)) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('mousedown', outside)
    window.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('mousedown', outside)
      window.removeEventListener('keydown', key)
    }
  }, [open])
  return (
    <div className="lm-menu" ref={box}>
      <button
        className="lm-btn icon"
        aria-label={resolvedLabel}
        title={resolvedLabel}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Glyph name="more" />
      </button>
      {open && (
        <div
          className="lm-menu-list"
          role="menu"
          onClick={() => setOpen(false)}
          onKeyDown={(event) => {
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]')]
            if (!items.length) return
            const cur = items.indexOf(document.activeElement as HTMLElement)
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              items[(cur + 1) % items.length].focus({ preventScroll: true })
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              items[(cur - 1 + items.length) % items.length].focus({ preventScroll: true })
            } else if (event.key === 'Home') {
              event.preventDefault()
              items[0].focus({ preventScroll: true })
            } else if (event.key === 'End') {
              event.preventDefault()
              items[items.length - 1].focus({ preventScroll: true })
            }
          }}
        >
          {children}
        </div>
      )}
    </div>
  )
}

export function CopyButton({
  text,
  label,
  primary = false,
}: {
  text: string
  label?: string
  primary?: boolean
}) {
  const { t } = useI18n()
  const { copied, copy } = useCopy()
  const resolvedLabel = label ?? t('copy')
  return (
    <button className={'lm-btn small' + (primary ? ' primary' : '')} onClick={() => copy(text)}>
      <Glyph name={copied ? 'check' : 'copy'} size={15} />
      {copied ? t('copied') : resolvedLabel}
    </button>
  )
}

export {
  agentSetup,
  alertPrompt,
  boardPrompt,
  changePrompt,
  childPrompt,
  dependencyPrompt,
  diagnosePrompt,
  docPrompt,
  docsPrompt,
  editDocPrompt,
  editServicesPrompt,
  feishuPrompt,
  firstPrompt,
  lanPrompt,
  promptChoices,
  quote,
  serviceDependencyPrompt,
  skillText,
  startPrompt,
} from './prompts'

export function useAgentSetup(tools: 'essential' | 'all' = 'all') {
  const { lang } = useI18n()
  return agentSetup(useApp().guide?.install, tools, lang)
}

/* How an agent gets the MCP tools; the command uses this install's real program and data paths. */
export function ConnectSteps({ compact = false, last }: { compact?: boolean; last?: string }) {
  const { guide, now } = useApp()
  const { t } = useI18n()
  if (!guide) return null
  const seen = guide.state.agentSeenAt
  const resolvedLast = last ?? t('connectLastDefault')
  const command =
    '& ' + quote(guide.install.executable) + ' agent connect --home ' + quote(guide.install.home)
  if (seen && compact)
    return <p className="lm-muted lm-small">{t('connectSeenCompact', { ago: ago(seen, now()) })}</p>
  return (
    <details className="lm-steps-wrap">
      <summary>{t('manualSetupOptional')}</summary>
      <ol className="lm-steps">
        <li>
          <div>
            <span>{t('connectRunPs', { admin: guide.install.personal ? '' : t('connectAdminNote') })}</span>
            <div className="lm-code">
              <code>{command}</code>
              <CopyButton text={command} />
            </div>
          </div>
        </li>
        <li>
          <div>{t('connectGiveConfig')}</div>
        </li>
        <li>
          <div>{resolvedLast}</div>
        </li>
      </ol>
      {seen ? <p className="lm-muted lm-small">{t('connectSeenBefore', { ago: ago(seen, now()) })}</p> : null}
    </details>
  )
}
