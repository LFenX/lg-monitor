/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useState } from 'react'
import { useGate } from './access'
import { useI18n } from './i18n'
import { Dialog } from './parts'
import { useApp } from './state'
import { useToast } from './toast'
import type { Monitor } from './types'

export function isMonitorPaused(monitor: Pick<Monitor, 'paused' | 'state'>): boolean {
  return !!monitor.paused || monitor.state === 'paused'
}

export function descendantsOf(monitors: Monitor[], parentId: string): Monitor[] {
  const byParent = new Map<string, Monitor[]>()
  for (const item of monitors) {
    if (!item.parent) continue
    const list = byParent.get(item.parent)
    if (list) list.push(item)
    else byParent.set(item.parent, [item])
  }
  const result: Monitor[] = []
  const seen = new Set<string>([parentId])
  const walk = (id: string) => {
    for (const child of byParent.get(id) || []) {
      if (seen.has(child.id)) continue
      seen.add(child.id)
      result.push(child)
      walk(child.id)
    }
  }
  walk(parentId)
  return result
}

type PendingPause = {
  monitor: Monitor
  nextPaused: boolean
  affectedChildren: number
}

export function useMonitorPause(allMonitors?: Monitor[], onDone?: () => void) {
  const { api, refresh, monitors: appMonitors } = useApp()
  const { t } = useI18n()
  const gate = useGate()
  const toast = useToast()
  const [busyId, setBusyId] = useState('')
  const [pending, setPending] = useState<PendingPause | null>(null)
  const [includeChildren, setIncludeChildren] = useState(true)
  const [dialogError, setDialogError] = useState('')

  const execute = useCallback(
    (
      monitor: Monitor,
      nextPaused: boolean,
      children: boolean,
      affectedChildren: number,
      inDialog: boolean,
    ) => {
      setBusyId(monitor.id)
      setDialogError('')
      void api
        .request('/monitors/' + encodeURIComponent(monitor.id), {
          method: 'PUT',
          body: JSON.stringify(children ? { paused: nextPaused, children: true } : { paused: nextPaused }),
        })
        .then(() => {
          setPending(null)
          refresh()
          onDone?.()
          if (nextPaused) {
            toast.success(
              children && affectedChildren > 0
                ? t('monitorPausedDoneChildrenTitle', { name: monitor.name, count: affectedChildren })
                : t('monitorPausedDoneTitle', { name: monitor.name }),
              t('monitorPausedDoneDetail'),
            )
          } else {
            toast.success(
              children && affectedChildren > 0
                ? t('monitorResumedDoneChildrenTitle', { name: monitor.name, count: affectedChildren })
                : t('monitorResumedDoneTitle', { name: monitor.name }),
              t('monitorResumedDoneDetail'),
            )
          }
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : undefined
          if (inDialog) {
            setDialogError(message || t(nextPaused ? 'monitorPauseFailed' : 'monitorResumeFailed'))
          } else {
            toast.error(t(nextPaused ? 'monitorPauseFailed' : 'monitorResumeFailed'), message)
          }
        })
        .finally(() => setBusyId((current) => (current === monitor.id ? '' : current)))
    },
    [api, onDone, refresh, t, toast],
  )

  const toggle = useCallback(
    (monitor: Monitor) => {
      if (busyId === monitor.id) return
      const nextPaused = !isMonitorPaused(monitor)
      gate('config', t(nextPaused ? 'monitorPauseBtn' : 'monitorResumeBtn'), () => {
        const pool = allMonitors && allMonitors.length > 0 ? allMonitors : appMonitors
        const below = descendantsOf(pool, monitor.id)
        const affectedChildren = below.filter((child) => isMonitorPaused(child) !== nextPaused).length
        if (affectedChildren > 0) {
          setIncludeChildren(true)
          setDialogError('')
          setPending({ monitor, nextPaused, affectedChildren })
          return
        }
        execute(monitor, nextPaused, false, 0, false)
      })
    },
    [allMonitors, appMonitors, busyId, execute, gate, t],
  )

  const dialog = pending ? (
    <Dialog
      title={t(pending.nextPaused ? 'monitorPauseTitle' : 'monitorResumeTitle', {
        name: pending.monitor.name,
      })}
      close={() => {
        if (busyId !== pending.monitor.id) setPending(null)
      }}
      footer={
        <>
          {dialogError && <p className="lm-error">{dialogError}</p>}
          <button
            type="button"
            className="lm-btn"
            disabled={busyId === pending.monitor.id}
            onClick={() => setPending(null)}
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            className="lm-btn primary"
            disabled={busyId === pending.monitor.id}
            onClick={() =>
              execute(
                pending.monitor,
                pending.nextPaused,
                includeChildren,
                pending.affectedChildren,
                true,
              )
            }
          >
            {busyId === pending.monitor.id
              ? t(pending.nextPaused ? 'monitorPausing' : 'monitorResuming')
              : t(pending.nextPaused ? 'monitorPauseBtn' : 'monitorResumeBtn')}
          </button>
        </>
      }
    >
      <p style={{ margin: '0 0 14px', lineHeight: 1.6 }}>
        {t(pending.nextPaused ? 'monitorPauseNote' : 'monitorResumeNote')}
      </p>
      <label className="lm-pause-check">
        <input
          type="checkbox"
          checked={includeChildren}
          onChange={(event) => setIncludeChildren(event.target.checked)}
        />
        <span>
          {t(pending.nextPaused ? 'monitorPauseChildrenCheck' : 'monitorResumeChildrenCheck', {
            count: pending.affectedChildren,
          })}
        </span>
      </label>
    </Dialog>
  ) : null

  return { busyId, toggle, dialog }
}
