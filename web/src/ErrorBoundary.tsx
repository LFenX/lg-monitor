/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { copyText } from './export'
import { readActiveClientLocale, translateCached } from './i18n'

type Props = {
  children: ReactNode
  resetKey?: string
  title?: string
}

type State = {
  error: Error | null
  copied: boolean
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, copied: false }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, copied: false }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Surface crash details in devtools for diagnostics without blocking fallback UI.
    console.error('[lgmon] UI boundary caught error:', error, info.componentStack)
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, copied: false })
    }
  }

  private retry = () => {
    this.setState({ error: null, copied: false })
  }

  private copy = () => {
    const err = this.state.error
    if (!err) return
    const text = [err.name + ': ' + err.message, err.stack || ''].filter(Boolean).join('\n')
    void copyText(text).then((ok) => {
      if (ok) this.setState({ copied: true })
    })
  }

  render() {
    const { error, copied } = this.state
    if (!error) return this.props.children
    const locale = readActiveClientLocale()
    const t = (key: Parameters<typeof translateCached>[1]) => translateCached(locale, key)
    return (
      <div className="lm-page" role="alert" style={{ maxWidth: 640, margin: '48px auto', padding: '0 20px' }}>
        <div
          style={{
            border: '1px solid var(--line, var(--border, #e5e2d9))',
            borderRadius: 14,
            padding: 24,
            background: 'var(--card, var(--surface, #fff))',
            color: 'var(--text, inherit)',
            display: 'grid',
            gap: 14,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 18 }}>{this.props.title || t('sh_errBoundaryTitle')}</h2>
          <p className="lm-muted" style={{ margin: 0, lineHeight: 1.6 }}>
            {t('sh_errBoundaryDesc')}
          </p>
          <pre
            style={{
              margin: 0,
              padding: 12,
              borderRadius: 8,
              background: 'var(--fill, rgba(128,128,128,0.08))',
              fontSize: 12,
              overflowX: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {error.message || String(error)}
          </pre>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button type="button" className="lm-btn primary" onClick={this.retry}>
              {t('sh_errBoundaryRetry')}
            </button>
            <button type="button" className="lm-btn" onClick={() => window.location.reload()}>
              {t('sh_errBoundaryReload')}
            </button>
            <button type="button" className="lm-btn ghost" onClick={this.copy}>
              {copied ? t('sh_errBoundaryCopied') : t('sh_errBoundaryCopy')}
            </button>
          </div>
        </div>
      </div>
    )
  }
}
