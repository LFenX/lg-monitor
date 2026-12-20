/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Fragment, useEffect, useRef, useState } from 'react'
import { type MessageKey, readActiveClientLocale, translate, useI18n } from './i18n'
import { useApp } from './state'
import { ErrorNotice, Modal } from './ui'
import type { Collector, Target } from './types'
import { ReadOnlyNote } from './access'

type ImportItem = {
  ref: string
  kind: string
  name: string
  autostart: string
  action: 'create' | 'update' | 'unchanged' | 'covered' | 'missing' | 'skipped'
  targetId: string
  coveredBy: string | null
  reason: string | null
  target: Target | null
}
type ImportPreview = {
  collector: { id: string; hostname: string }
  sha256: string
  readAt: number
  targetsVersion: string
  items: ImportItem[]
}
type ImportResult = { created: string[]; updated: string[]; removed: string[]; targetsVersion: string }
const actionKeys: Record<ImportItem['action'], MessageKey> = {
  create: 'vw_ssiActionCreate',
  update: 'vw_ssiActionUpdate',
  unchanged: 'vw_ssiActionUnchanged',
  covered: 'vw_ssiActionCovered',
  missing: 'vw_ssiActionMissing',
  skipped: 'vw_ssiActionSkipped',
}

function waitForRead(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abortedMessage = () => translate(readActiveClientLocale(), 'vw_ssiAborted')
    if (signal.aborted) return reject(new DOMException(abortedMessage(), 'AbortError'))
    const abort = () => {
      clearTimeout(timer)
      reject(new DOMException(abortedMessage(), 'AbortError'))
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', abort)
        resolve()
      },
      Math.max(0, delay),
    )
    signal.addEventListener('abort', abort, { once: true })
  })
}

export function ServiceSwitchImport({ host }: { host: Collector }) {
  const { api, scope, refresh, now } = useApp()
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<ImportPreview>()
  const [selected, setSelected] = useState<string[]>([])
  const [publicProbes, setPublicProbes] = useState(true)
  const [removeMissing, setRemoveMissing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ImportResult>()
  const controller = useRef<AbortController | undefined>(undefined)
  const nextRead = useRef(0)
  const canSave = scope === 'config' || scope === 'admin'
  useEffect(() => () => controller.current?.abort(), [])

  const request = async (save: boolean, publicFlag = publicProbes) => {
    controller.current?.abort()
    const work = new AbortController()
    controller.current = work
    setBusy(true)
    setError('')
    setResult(undefined)
    try {
      await waitForRead(nextRead.current - now(), work.signal)
      nextRead.current = now() + 2000
      const path = '/collectors/' + encodeURIComponent(host.id) + '/service-switch'
      if (save && preview) {
        const saved = await api.request<ImportResult>(path + '/import', {
          method: 'POST',
          signal: work.signal,
          body: JSON.stringify({
            sha256: preview.sha256,
            targetsVersion: preview.targetsVersion,
            refs: selected,
            removeMissing,
            publicProbes: publicFlag,
          }),
        })
        if (!work.signal.aborted) {
          setResult(saved)
          setPreview(undefined)
          refresh()
        }
      } else {
        setPreview(undefined)
        const value = await api.request<ImportPreview>(path + '?publicProbes=' + publicFlag, {
          signal: work.signal,
        })
        if (!work.signal.aborted) {
          setPreview(value)
          setSelected(
            value.items
              .filter((item) => item.action === 'create' || item.action === 'update')
              .map((item) => item.ref),
          )
          setRemoveMissing(false)
        }
      }
    } catch (err) {
      if (!work.signal.aborted) setError(err instanceof Error ? err.message : t('vw_ssiFailed'))
    } finally {
      if (!work.signal.aborted) {
        nextRead.current = now() + 2000
        setBusy(false)
      }
    }
  }
  const close = () => {
    controller.current?.abort()
    setOpen(false)
    setBusy(false)
  }
  return (
    <>
      <button
        className="text-link"
        onClick={() => {
          setOpen(true)
          void request(false)
        }}
      >
        {t('vw_ssiButton')}
      </button>
      {open && (
        <Modal title={t('vw_ssiModalTitle', { host: host.hostname || host.id })} close={close}>
          <div className="service-switch-import">
            <p className="muted">{t('vw_ssiIntro')}</p>
            <label className="inline">
              <input
                type="checkbox"
                checked={publicProbes}
                disabled={busy}
                onChange={(event) => {
                  const value = event.target.checked
                  setPublicProbes(value)
                  setPreview(undefined)
                  void request(false, value)
                }}
              />
              {t('vw_ssiPublicProbes')}
            </label>
            <ErrorNotice message={error} />
            {busy && <p role="status">{t('vw_ssiBusy')}</p>}
            {result && (
              <p className="notice notice-success" role="status">
                {t('vw_ssiResultSummary', {
                  created: result.created.length,
                  updated: result.updated.length,
                  removed: result.removed.length,
                })}
              </p>
            )}
            {preview && (
              <>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>{t('vw_ssiColSelect')}</th>
                        <th>{t('vw_ssiColTarget')}</th>
                        <th>{t('vw_ssiColAction')}</th>
                        <th>{t('vw_ssiColDetail')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.items.map((item, index) => (
                        <Fragment key={item.ref + ':' + index}>
                          <tr>
                            <td>
                              {(item.action === 'create' || item.action === 'update') && (
                                <input
                                  type="checkbox"
                                  aria-label={t('vw_ssiImportItemAria', { name: item.name })}
                                  disabled={busy}
                                  checked={selected.includes(item.ref)}
                                  onChange={(event) =>
                                    setSelected((old) =>
                                      event.target.checked
                                        ? [...old, item.ref]
                                        : old.filter((ref) => ref !== item.ref),
                                    )
                                  }
                                />
                              )}
                            </td>
                            <td>
                              <strong>{item.name}</strong>
                              <div className="mono small">{item.targetId || item.ref}</div>
                              {item.autostart === 'off' && <p>{t('vw_ssiAutostartOff')}</p>}
                            </td>
                            <td>{t(actionKeys[item.action])}</td>
                            <td>
                              {item.reason ||
                                (item.coveredBy ? t('vw_ssiCoveredBy', { target: item.coveredBy }) : '')}
                            </td>
                          </tr>
                          {item.target && (
                            <tr className="service-switch-detail">
                              <td colSpan={4}>
                                <details>
                                  <summary>{t('vw_ssiViewFullTarget')}</summary>
                                  <pre>{JSON.stringify(item.target, null, 2)}</pre>
                                </details>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      ))}
                    </tbody>
                  </table>
                </div>
                {preview.items.some((item) => item.action === 'missing') && (
                  <label className="inline">
                    <input
                      type="checkbox"
                      checked={removeMissing}
                      disabled={busy}
                      onChange={(event) => setRemoveMissing(event.target.checked)}
                    />
                    {t('vw_ssiRemoveMissing')}
                  </label>
                )}
                {!preview.items.length && <p>{t('vw_ssiEmptySource')}</p>}
              </>
            )}
            <ReadOnlyNote what={t('vw_ssiReadOnlyWhat')} />
            <div className="actions">
              <button type="button" className="button" disabled={busy} onClick={() => void request(false)}>
                {t('vw_ssiRetryPreview')}
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!canSave || busy || !preview || (!selected.length && !removeMissing)}
                onClick={() => void request(true)}
              >
                {t('vw_ssiConfirmSave')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
