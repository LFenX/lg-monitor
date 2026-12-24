/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { UIEvent } from 'react'
import { quoteSQL } from './api'
import { type MessageKey, readActiveClientLocale, type Translate, translate, useI18n } from './i18n'
import { timestamp } from './model'
import { useApp, useResource } from './state'
import { Empty, ErrorNotice, Panel } from './ui'
import './inventory.css'

type Entry = {
  kind: string
  scope: string
  id: string
  name: string
  ts: number
  detail: string
}
type Scope = { kind: string; scope: string; ts: number; last_success: number; error_code: string }
type Change = { ts: number; scope: string; name: string; change: string }
type Task = {
  enabled: boolean
  state: string
  lastRun: number
  nextRun: number
  lastResult: number
  missedRuns: number
}

const errorKeys: Record<string, MessageKey> = {
  read_failed: 'vw_invErrReadFailed',
  source_unavailable: 'vw_invErrSourceUnavailable',
  limit_exceeded: 'vw_invErrLimitExceeded',
  unsupported: 'vw_invErrUnsupported',
}

const taskStateKeys: Record<string, MessageKey> = {
  unknown: 'vw_invTaskStateUnknown',
  disabled: 'vw_invTaskStateDisabled',
  queued: 'vw_invTaskStateQueued',
  ready: 'vw_invTaskStateReady',
  running: 'vw_invTaskStateRunning',
}

const changeKeys: Record<string, MessageKey> = {
  added: 'vw_invChangeAdded',
  changed: 'vw_invChangeChanged',
  removed: 'vw_invChangeRemoved',
}

const NARROW_QUERY = '(max-width: 700px)'
export const TASK_WINDOW_THRESHOLD = 100
const TASK_ROW_HEIGHT = 54
const TASK_CARD_HEIGHT = 188
const TASK_VIEWPORT_HEIGHT = 520
const TASK_OVERSCAN = 10

function useNarrowViewport(): boolean {
  const [narrow, setNarrow] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia(NARROW_QUERY).matches
  })
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(NARROW_QUERY)
    const update = () => setNarrow(mq.matches)
    update()
    if (mq.addEventListener) {
      mq.addEventListener('change', update)
      return () => mq.removeEventListener('change', update)
    }
    mq.addListener(update)
    return () => mq.removeListener(update)
  }, [])
  return narrow
}

function parseTaskDetail(raw: string): Task {
  try {
    const parsed = JSON.parse(raw) as Partial<Task>
    return {
      enabled: !!parsed.enabled,
      state: typeof parsed.state === 'string' ? parsed.state : 'unknown',
      lastRun: typeof parsed.lastRun === 'number' ? parsed.lastRun : 0,
      nextRun: typeof parsed.nextRun === 'number' ? parsed.nextRun : 0,
      lastResult: typeof parsed.lastResult === 'number' ? parsed.lastResult : 0,
      missedRuns: typeof parsed.missedRuns === 'number' ? parsed.missedRuns : 0,
    }
  } catch {
    return { enabled: false, state: 'unknown', lastRun: 0, nextRun: 0, lastResult: 0, missedRuns: 0 }
  }
}

export function taskResult(task: Task, t?: Translate) {
  const tr: Translate = t ?? ((key, params) => translate(readActiveClientLocale(), key, params))
  if (!task.lastRun) return tr('vw_invNeverRun')
  const hex = '0x' + task.lastResult.toString(16).toUpperCase().padStart(8, '0')
  return task.lastResult === 0 ? tr('vw_invSuccessHex', { hex }) : hex
}

export function Inventory({ collector }: { collector: string }) {
  const { api, version } = useApp()
  const { lang, t } = useI18n()
  const narrow = useNarrowViewport()
  const [taskScrollTop, setTaskScrollTop] = useState(0)
  const taskRafRef = useRef(0)
  const taskPendingScrollTopRef = useRef(0)
  const taskScrollElRef = useRef<HTMLDivElement | null>(null)
  useEffect(
    () => () => {
      if (taskRafRef.current) cancelAnimationFrame(taskRafRef.current)
    },
    [],
  )
  useEffect(() => {
    if (taskRafRef.current) {
      cancelAnimationFrame(taskRafRef.current)
      taskRafRef.current = 0
    }
    taskPendingScrollTopRef.current = 0
    if (taskScrollElRef.current) taskScrollElRef.current.scrollTop = 0
    setTaskScrollTop(0)
  }, [collector, narrow])
  const source = useResource(
    async (signal) => {
      const where = ' WHERE collector_id=' + quoteSQL(collector)
      const [entries, scopes, changes] = await Promise.all([
        api.query<Entry>(
          'SELECT kind,scope,id,name,ts,detail FROM inventory_current' +
            where +
            ' ORDER BY kind,scope,id LIMIT 1001',
          signal,
        ),
        api.query<Scope>(
          'SELECT kind,scope,ts,last_success,error_code FROM inventory_scopes' +
            where +
            ' ORDER BY kind,scope',
          signal,
        ),
        api.query<Change>(
          'SELECT ts,scope,name,change FROM inventory_changes' +
            where +
            ' ORDER BY ts DESC,seq DESC,id LIMIT 100',
          signal,
        ),
      ])
      return { entries, scopes, changes }
    },
    [api, collector, version],
    collector,
  )
  const scopes = source.value?.scopes || []
  const { tasks, startup } = useMemo(() => {
    const raw = source.value?.entries.slice(0, 1000) || []
    const parsedTasks: { entry: Entry; task: Task }[] = []
    const parsedStartup: Entry[] = []
    for (const entry of raw) {
      if (entry.kind === 'tasks') {
        parsedTasks.push({ entry, task: parseTaskDetail(entry.detail) })
      } else if (entry.kind === 'startup') {
        parsedStartup.push(entry)
      }
    }
    return { tasks: parsedTasks, startup: parsedStartup }
  }, [source.value?.entries])
  const problems = useMemo(() => scopes.filter((scope) => scope.error_code), [scopes])
  const formatTaskState = (task: Task) =>
    !task.enabled
      ? t('vw_invTaskStateDisabled')
      : taskStateKeys[task.state]
        ? t(taskStateKeys[task.state])
        : task.state

  const virtualizeTasks = tasks.length > TASK_WINDOW_THRESHOLD
  const rowHeight = narrow ? TASK_CARD_HEIGHT : TASK_ROW_HEIGHT
  const taskWindow = useMemo(() => {
    if (!virtualizeTasks) return null
    const visibleCount = Math.ceil(TASK_VIEWPORT_HEIGHT / rowHeight)
    const maxStart = Math.max(0, tasks.length - visibleCount)
    const start = Math.max(0, Math.min(maxStart, Math.floor(taskScrollTop / rowHeight) - TASK_OVERSCAN))
    const end = Math.min(tasks.length, start + visibleCount + TASK_OVERSCAN * 2)
    return {
      start,
      end,
      topPad: start * rowHeight,
      bottomPad: Math.max(0, (tasks.length - end) * rowHeight),
    }
  }, [virtualizeTasks, taskScrollTop, rowHeight, tasks.length])
  const visibleTasks = taskWindow ? tasks.slice(taskWindow.start, taskWindow.end) : tasks

  const onTaskScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    taskPendingScrollTopRef.current = e.currentTarget.scrollTop
    if (taskRafRef.current) return
    taskRafRef.current = requestAnimationFrame(() => {
      taskRafRef.current = 0
      setTaskScrollTop(taskPendingScrollTopRef.current)
    })
  }, [])
  return (
    <div className="inventory-section">
      <ErrorNotice message={source.error} />
      <Panel title={t('vw_invPanelTitle')} className="inventory-panel">
        <p className="muted small">{t('vw_invPanelLead')}</p>
        {!scopes.length && (
          <Empty title={source.loading ? t('vw_invLoadingList') : t('vw_invEmptyTitle')}>
            {t('vw_invEmptyBody')}
          </Empty>
        )}
        {!!problems.length && (
          <div className="notice notice-warning" role="status">
            <span>{t('vw_invProblemsNotice', { count: problems.length })}</span>
          </div>
        )}
        {!!scopes.length && (
          <details>
            <summary>{t('vw_invCoverageSummary', { count: scopes.length })}</summary>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{t('vw_invColKindScope')}</th>
                    <th>{t('vw_invColState')}</th>
                    <th>{t('vw_invColLastSuccess')}</th>
                  </tr>
                </thead>
                <tbody>
                  {scopes.map((scope) => (
                    <tr key={scope.kind + scope.scope}>
                      <td className="mono small">
                        {scope.kind} / {scope.scope}
                      </td>
                      <td>
                        {errorKeys[scope.error_code] ? t(errorKeys[scope.error_code]) : t('vw_invLastReadOk')}
                      </td>
                      <td>
                        {scope.last_success
                          ? timestamp(scope.last_success, lang, t)
                          : t('vw_invNoSuccessYet')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
        {(source.value?.entries.length || 0) > 1000 && <p className="notice">{t('vw_invLimitNotice')}</p>}
        <h3>{t('vw_invTasksHeading', { count: tasks.length })}</h3>
        {tasks.length ? (
          !narrow ? (
            <div
              ref={taskScrollElRef}
              className="table-scroll inventory-task-table"
              data-virtualized={virtualizeTasks ? '1' : undefined}
              style={virtualizeTasks ? { maxHeight: TASK_VIEWPORT_HEIGHT, overflowY: 'auto' } : undefined}
              onScroll={virtualizeTasks ? onTaskScroll : undefined}
            >
              <table className="inv-table">
                <thead>
                  <tr>
                    <th>{t('vw_invColTask')}</th>
                    <th>{t('vw_invColState')}</th>
                    <th>{t('vw_invColLastRunResult')}</th>
                    <th>{t('vw_invColNextRun')}</th>
                    <th>{t('vw_invColMissedRuns')}</th>
                  </tr>
                </thead>
                <tbody>
                  {taskWindow && taskWindow.topPad > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={5} style={{ height: taskWindow.topPad, padding: 0, border: 0 }} />
                    </tr>
                  )}
                  {visibleTasks.map(({ entry, task }) => (
                    <tr key={entry.scope + entry.id}>
                      <td>
                        <strong>{entry.name}</strong>
                        <p className="mono small muted">{entry.id}</p>
                      </td>
                      <td>{formatTaskState(task)}</td>
                      <td>
                        {task.lastRun ? timestamp(task.lastRun, lang, t) : '—'}
                        <p className="mono small">{taskResult(task, t)}</p>
                      </td>
                      <td>{task.nextRun ? timestamp(task.nextRun, lang, t) : t('vw_invUnscheduled')}</td>
                      <td>{task.missedRuns}</td>
                    </tr>
                  ))}
                  {taskWindow && taskWindow.bottomPad > 0 && (
                    <tr aria-hidden="true">
                      <td colSpan={5} style={{ height: taskWindow.bottomPad, padding: 0, border: 0 }} />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div
              ref={taskScrollElRef}
              className="inventory-task-cards"
              data-virtualized={virtualizeTasks ? '1' : undefined}
              style={virtualizeTasks ? { maxHeight: TASK_VIEWPORT_HEIGHT, overflowY: 'auto' } : undefined}
              onScroll={virtualizeTasks ? onTaskScroll : undefined}
            >
              {taskWindow && taskWindow.topPad > 0 && <div aria-hidden="true" style={{ height: taskWindow.topPad }} />}
              {visibleTasks.map(({ entry, task }) => (
                <article key={entry.scope + entry.id}>
                  <strong>{entry.name}</strong>
                  <p className="mono small muted">{entry.id}</p>
                  <dl>
                    <dt>{t('vw_invColState')}</dt>
                    <dd>{formatTaskState(task)}</dd>
                    <dt>{t('vw_invColLastRun')}</dt>
                    <dd>{task.lastRun ? timestamp(task.lastRun, lang, t) : '—'}</dd>
                    <dt>{t('vw_invColLastResult')}</dt>
                    <dd className="mono">{taskResult(task, t)}</dd>
                    <dt>{t('vw_invColNextRun')}</dt>
                    <dd>{task.nextRun ? timestamp(task.nextRun, lang, t) : t('vw_invUnscheduled')}</dd>
                    <dt>{t('vw_invColMissedRuns')}</dt>
                    <dd>{task.missedRuns}</dd>
                  </dl>
                </article>
              ))}
              {taskWindow && taskWindow.bottomPad > 0 && (
                <div aria-hidden="true" style={{ height: taskWindow.bottomPad }} />
              )}
            </div>
          )
        ) : (
          <p className="muted">{t('vw_invNoTasks')}</p>
        )}
        <h3>{t('vw_invStartupHeading', { count: startup.length })}</h3>
        {startup.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('vw_invColName')}</th>
                  <th>{t('vw_invColSource')}</th>
                  <th>{t('vw_invColObservedAt')}</th>
                </tr>
              </thead>
              <tbody>
                {startup.map((entry) => (
                  <tr key={entry.scope + entry.id}>
                    <td>{entry.name}</td>
                    <td className="mono small">{entry.scope}</td>
                    <td>{timestamp(entry.ts, lang, t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">{t('vw_invNoStartup')}</p>
        )}
      </Panel>
      <Panel
        title={t('vw_invChangesPanelTitle')}
        className="inventory-panel"
        extra={<span className="count">{source.value?.changes.length || 0}</span>}
      >
        {source.value?.changes.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('vw_invColTime')}</th>
                  <th>{t('vw_invColChange')}</th>
                  <th>{t('vw_invColNameSource')}</th>
                </tr>
              </thead>
              <tbody>
                {source.value.changes.map((change, index) => (
                  <tr key={index}>
                    <td>{timestamp(change.ts, lang, t)}</td>
                    <td>{changeKeys[change.change] ? t(changeKeys[change.change]) : change.change}</td>
                    <td>
                      {change.name}
                      <p className="mono small muted">{change.scope}</p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">{t('vw_invNoChanges')}</p>
        )}
      </Panel>
    </div>
  )
}
