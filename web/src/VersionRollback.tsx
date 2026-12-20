/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useGate } from './access'
import { isAndroidApp, useAndroidHostInfo } from './android'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import { inLauncher } from './launcher'
import { Dialog } from './parts'
import { Row } from './settings-rows'
import { useApp } from './state'
import type { SystemReleaseItem, SystemReleasesResult, SystemUpdateState } from './types'
import {
  applyHostUpdate,
  cancelHostRollback,
  requestHostRollback,
  retryHostDownload,
  useHostUpdate,
} from './update'

function safeHttpHref(raw?: string): string | undefined {
  if (!raw) return undefined
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:') return parsed.toString()
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '::1' ||
        parsed.hostname === '[::1]')
    ) {
      return parsed.toString()
    }
  } catch {
    return undefined
  }
  return undefined
}

function formatVersion(raw?: string): string {
  const clean = (raw || '').trim()
  if (!clean) return 'dev'
  if (clean === 'dev') return 'dev'
  return clean.startsWith('v') ? clean : 'v' + clean
}

function formatMegabytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 100_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`
  return `${(bytes / 1e6).toFixed(1)} MB`
}

function summarizeNotes(raw?: string): string {
  if (!raw) return ''
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim())
    .filter(Boolean)
  const joined = lines.slice(0, 2).join(' · ')
  return joined.length > 140 ? joined.slice(0, 140) + '…' : joined
}

export function VersionRollbackDialog({
  open,
  currentVersion,
  onClose,
}: {
  open: boolean
  currentVersion: string
  onClose: () => void
}) {
  const { api } = useApp()
  const { t, formatDate } = useI18n()
  const gate = useGate()
  const launcher = inLauncher()
  const hostUpdate = useHostUpdate()
  const androidApp = isAndroidApp()
  const [androidHost] = useAndroidHostInfo()

  const [data, setData] = useState<SystemReleasesResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [confirmTarget, setConfirmTarget] = useState<SystemReleaseItem | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [actionError, setActionError] = useState('')
  const [handoffVersion, setHandoffVersion] = useState('')

  const loadAbortRef = useRef<AbortController | null>(null)
  const loadSeqRef = useRef(0)
  const actionAbortRef = useRef<AbortController | null>(null)
  const submittingRef = useRef(false)
  const openEpochRef = useRef(0)
  const confirmRef = useRef<HTMLElement | null>(null)

  const loadReleases = useCallback(
    async (refresh = false) => {
      loadAbortRef.current?.abort()
      const controller = new AbortController()
      loadAbortRef.current = controller
      const seq = ++loadSeqRef.current
      setLoading(true)
      setError('')
      try {
        const path = refresh ? '/system/releases?refresh=1' : '/system/releases'
        const res = await api.request<SystemReleasesResult>(path, { signal: controller.signal })
        if (controller.signal.aborted || loadSeqRef.current !== seq) return
        setData(res)
      } catch (err: unknown) {
        if (controller.signal.aborted || loadSeqRef.current !== seq) return
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (loadSeqRef.current === seq) {
          setLoading(false)
        }
      }
    },
    [api],
  )

  useEffect(() => {
    openEpochRef.current += 1
    loadAbortRef.current?.abort()
    actionAbortRef.current?.abort()
    actionAbortRef.current = null
    submittingRef.current = false
    setSubmitting(false)
    if (!open) return
    setConfirmTarget(null)
    setActionError('')
    setHandoffVersion('')
    void loadReleases()
    return () => {
      openEpochRef.current += 1
      loadAbortRef.current?.abort()
      actionAbortRef.current?.abort()
      actionAbortRef.current = null
      submittingRef.current = false
    }
  }, [open, loadReleases])

  useEffect(() => {
    if (!confirmTarget) return
    confirmRef.current?.scrollIntoView?.({ block: 'nearest' })
    confirmRef.current?.focus({ preventScroll: true })
  }, [confirmTarget])

  if (!open) return null

  const effectiveCurrent = formatVersion(data?.current || currentVersion)
  const isDev = effectiveCurrent === 'dev'
  const androidLocal = androidApp && androidHost?.mode !== 'remote'
  const platform = androidLocal ? 'android' : data?.platform || 'windows'
  const isAndroid = platform === 'android'
  const isLinux = platform === 'linux'
  const minRollback = data?.minRollbackVersion || '0.45.0'
  const releases = data?.releases ?? []

  const rollbackProgress = launcher && hostUpdate?.mode === 'rollback' ? hostUpdate : null
  const progressPercent =
    rollbackProgress?.total && rollbackProgress.total > 0
      ? Math.min(100, Math.round(((rollbackProgress.done || 0) / rollbackProgress.total) * 100))
      : 0

  const handleStartSwitch = (item: SystemReleaseItem) => {
    const label = item.newer ? t('rollbackActionUpgrade') : t('rollbackActionRollback')
    gate('config', label, () => {
      setActionError('')
      setHandoffVersion('')
      setConfirmTarget(item)
    })
  }

  const handleConfirmSwitch = async () => {
    if (!confirmTarget || submittingRef.current) return
    const target = confirmTarget
    setActionError('')
    if (launcher) {
      requestHostRollback(target.version, true)
      setConfirmTarget(null)
      return
    }
    actionAbortRef.current?.abort()
    const controller = new AbortController()
    actionAbortRef.current = controller
    const epoch = openEpochRef.current
    submittingRef.current = true
    setSubmitting(true)
    try {
      const res = await api.request<SystemUpdateState>('/system/update', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ action: 'rollback', version: target.version }),
      })
      if (controller.signal.aborted || openEpochRef.current !== epoch) return
      if (res.state === 'window') {
        setHandoffVersion(target.version)
      }
      setConfirmTarget(null)
    } catch (err: unknown) {
      if (controller.signal.aborted || openEpochRef.current !== epoch) return
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      if (actionAbortRef.current === controller) {
        submittingRef.current = false
        if (openEpochRef.current === epoch) {
          setSubmitting(false)
        }
      }
    }
  }

  return (
    <Dialog
      title={t('rollbackDialogTitle')}
      close={onClose}
      wide
      footer={
        <div className="lm-rollback-dialog-actions">
          <button
            type="button"
            className="set-btn"
            disabled={loading}
            onClick={() => void loadReleases(true)}
          >
            <Glyph name="refresh" size={14} />
            {t('rollbackRefresh')}
          </button>
          <button type="button" className="set-btn primary" onClick={onClose}>
            {t('close')}
          </button>
        </div>
      }
    >
      <div className="lm-rollback-body">
        <p className="lm-rollback-subtitle">
          {t('rollbackDialogSubtitle', { current: effectiveCurrent })}
        </p>

        {isDev && (
          <div className="lm-rollback-notice" role="status">
            <Glyph name="info" size={15} />
            <span>{t('rollbackDevNotice')}</span>
          </div>
        )}
        {isAndroid && (
          <div className="lm-rollback-notice" role="status">
            <Glyph name="info" size={15} />
            <span>{t('rollbackAndroidNotice')}</span>
          </div>
        )}
        {isLinux && (
          <div className="lm-rollback-notice" role="status">
            <Glyph name="info" size={15} />
            <span>{t('rollbackLinuxNotice')}</span>
          </div>
        )}

        {handoffVersion && (
          <div className="lm-rollback-progress is-success" role="status">
            <Glyph name="check" size={15} />
            <span>{t('rollbackWindowSent', { version: handoffVersion })}</span>
          </div>
        )}

        {rollbackProgress && (
          <div className="lm-rollback-progress" data-state={rollbackProgress.state} role="status">
            <div className="lm-rollback-progress-main">
              {rollbackProgress.state === 'downloading' && (
                <>
                  <strong>{t('rollbackDownloading', { version: rollbackProgress.version || '' })}</strong>
                  {(() => {
                    const doneText = formatMegabytes(rollbackProgress.done)
                    const totalText = formatMegabytes(rollbackProgress.total)
                    if (!doneText && !totalText) return null
                    const zero = (rollbackProgress.total ?? 0) < 100_000 ? '0 KB' : '0.0 MB'
                    return <small>{totalText ? `${doneText || zero} / ${totalText}` : doneText}</small>
                  })()}
                  <span
                    className="lm-start-update-bar"
                    role="progressbar"
                    aria-label={t('rollbackDownloading', { version: rollbackProgress.version || '' })}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progressPercent}
                  >
                    <i style={{ width: `${progressPercent}%` }} />
                  </span>
                </>
              )}
              {rollbackProgress.state === 'ready' && (
                <>
                  <strong>{t('rollbackReadyTitle', { version: rollbackProgress.version || '' })}</strong>
                  <small>{t('rollbackReadyBody', { version: rollbackProgress.version || '' })}</small>
                </>
              )}
              {rollbackProgress.state === 'applying' && (
                <strong>{t('rollbackApplying', { version: rollbackProgress.version || '' })}</strong>
              )}
              {rollbackProgress.state === 'error' && (
                <>
                  <strong>{t('rollbackFailed')}</strong>
                  <small>{rollbackProgress.message}</small>
                </>
              )}
            </div>
            {(rollbackProgress.state === 'downloading' ||
              rollbackProgress.state === 'ready' ||
              rollbackProgress.state === 'error') && (
              <button type="button" className="set-btn" onClick={() => cancelHostRollback()}>
                {t('cancel')}
              </button>
            )}
            {rollbackProgress.state === 'ready' && (
              <button type="button" className="set-btn primary" onClick={() => applyHostUpdate()}>
                {t('rollbackRestartNow')}
              </button>
            )}
            {rollbackProgress.state === 'error' &&
              rollbackProgress.during !== 'check' &&
              !!rollbackProgress.version && (
                <button type="button" className="set-btn" onClick={() => retryHostDownload()}>
                  {t('rollbackRetry')}
                </button>
              )}
          </div>
        )}

        {actionError && (
          <div className="lm-rollback-error" role="alert">
            <span>{actionError}</span>
          </div>
        )}

        {confirmTarget && (
          <section
            ref={confirmRef}
            tabIndex={-1}
            className="lm-rollback-confirm"
            aria-label={
              confirmTarget.newer
                ? t('rollbackConfirmUpgradeTitle', { version: confirmTarget.version })
                : t('rollbackConfirmTitle', { version: confirmTarget.version })
            }
          >
            <h4 className="lm-rollback-confirm-title">
              {confirmTarget.newer
                ? t('rollbackConfirmUpgradeTitle', { version: confirmTarget.version })
                : t('rollbackConfirmTitle', { version: confirmTarget.version })}
            </h4>
            <p className="lm-rollback-confirm-body">
              {t('rollbackConfirmBody', { current: effectiveCurrent, version: confirmTarget.version })}
            </p>
            {!confirmTarget.supportsRollback && (
              <div className="lm-rollback-legacy-warn" role="alert">
                <Glyph name="alert" size={16} />
                <div>
                  <strong>{t('rollbackLegacyWarningTitle')}</strong>
                  <p>
                    {t('rollbackLegacyWarningBody', {
                      version: confirmTarget.version,
                      minVersion: minRollback,
                    })}
                  </p>
                </div>
              </div>
            )}
            <div className="lm-rollback-confirm-actions">
              <button
                type="button"
                className="set-btn"
                disabled={submitting}
                onClick={() => setConfirmTarget(null)}
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                className="set-btn primary"
                disabled={submitting}
                onClick={() => void handleConfirmSwitch()}
              >
                <Glyph name="download" size={14} />
                {confirmTarget.newer ? t('rollbackConfirmUpgradeBtn') : t('rollbackConfirmBtn')}
              </button>
            </div>
          </section>
        )}

        {loading && !releases.length ? (
          <div className="lm-rollback-empty" role="status">
            {t('rollbackLoading')}
          </div>
        ) : error ? (
          <div className="lm-rollback-error" role="alert">
            <span>
              {t('rollbackLoadFailed')}: {error}
            </span>
            <button type="button" className="set-btn" disabled={loading} onClick={() => void loadReleases(true)}>
              {t('rollbackRetry')}
            </button>
          </div>
        ) : releases.length === 0 ? (
          <div className="lm-rollback-empty">{t('rollbackEmpty')}</div>
        ) : (
          <ul className="lm-rollback-list">
            {releases.map((item) => {
              const summary = summarizeNotes(item.notes)
              const sizeText = formatMegabytes(item.size)
              const dateText = item.published ? formatDate(item.published) : ''
              const safePage = safeHttpHref(item.page)
              const safeDownload = safeHttpHref(item.downloadUrl)
              const canInAppSwitch = !isDev && !isAndroid && !isLinux && item.available && !item.current
              return (
                <li
                  key={item.version}
                  className={
                    'lm-rollback-item' +
                    (item.current ? ' is-current' : '') +
                    (!item.supportsRollback ? ' is-legacy' : '')
                  }
                >
                  <div className="lm-rollback-item-main">
                    <div className="lm-rollback-item-head">
                      <strong className="lm-rollback-ver">v{item.version}</strong>
                      {item.current && (
                        <span className="lm-rollback-badge is-current">{t('rollbackBadgeCurrent')}</span>
                      )}
                      {item.latest && (
                        <span className="lm-rollback-badge is-latest">{t('rollbackBadgeLatest')}</span>
                      )}
                      {item.supportsRollback ? (
                        <span className="lm-rollback-badge is-supports">{t('rollbackBadgeSupports')}</span>
                      ) : (
                        <span className="lm-rollback-badge is-legacy">{t('rollbackBadgeLegacy')}</span>
                      )}
                    </div>
                    <div className="lm-rollback-item-meta">
                      {dateText && <span>{dateText}</span>}
                      {sizeText && <span>{sizeText}</span>}
                      {safePage && (
                        <a
                          href={safePage}
                          target="_blank"
                          rel="noreferrer"
                          className="lm-rollback-notes-link"
                        >
                          {t('rollbackActionViewNotes')}
                        </a>
                      )}
                    </div>
                    {summary && <p className="lm-rollback-item-notes">{summary}</p>}
                  </div>
                  <div className="lm-rollback-item-act">
                    {item.current ? (
                      <span className="lm-rollback-current-label">{t('rollbackActionCurrent')}</span>
                    ) : !item.available ? (
                      <span className="lm-rollback-unavail-label">{t('rollbackActionUnavailable')}</span>
                    ) : isAndroid ? (
                      safeDownload ? (
                        <a
                          className="set-btn"
                          href={safeDownload}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <Glyph name="download" size={14} />
                          {t('rollbackAndroidDownload')}
                        </a>
                      ) : (
                        <span className="lm-rollback-unavail-label">{t('rollbackActionUnavailable')}</span>
                      )
                    ) : isLinux ? (
                      safePage ? (
                        <a
                          className="set-btn"
                          href={safePage}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <Glyph name="external" size={14} />
                          {t('rollbackActionViewNotes')}
                        </a>
                      ) : (
                        <span className="lm-rollback-unavail-label">{t('rollbackActionUnavailable')}</span>
                      )
                    ) : (
                      <button
                        type="button"
                        className={'set-btn' + (item.newer ? ' primary' : '')}
                        disabled={!canInAppSwitch || submitting}
                        title={isDev ? t('rollbackDevNotice') : undefined}
                        onClick={() => handleStartSwitch(item)}
                      >
                        <Glyph name={item.newer ? 'download' : 'refresh'} size={14} />
                        {item.newer ? t('rollbackActionUpgrade') : t('rollbackActionRollback')}
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </Dialog>
  )
}

export function VersionRollbackRow({ version }: { version: string }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Row title={t('rollbackRowTitle')} hint={t('rollbackRowHint')}>
        <button type="button" className="set-btn" onClick={() => setOpen(true)}>
          <Glyph name="refresh" size={14} />
          {t('rollbackOpenBtn')}
        </button>
      </Row>
      <VersionRollbackDialog open={open} currentVersion={version} onClose={() => setOpen(false)} />
    </>
  )
}
