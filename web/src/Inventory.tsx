/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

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

export function taskResult(task: Task, t?: Translate) {
  const tr: Translate = t ?? ((key, params) => translate(readActiveClientLocale(), key, params))
  if (!task.lastRun) return tr('vw_invNeverRun')
  const hex = '0x' + task.lastResult.toString(16).toUpperCase().padStart(8, '0')
  return task.lastResult === 0 ? tr('vw_invSuccessHex', { hex }) : hex
}

export function Inventory({ collector }: { collector: string }) {
  const { api, version } = useApp()
  const { lang, t } = useI18n()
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
  const entries = source.value?.entries.slice(0, 1000) || []
  const scopes = source.value?.scopes || []
  const tasks = entries.filter((entry) => entry.kind === 'tasks')
  const startup = entries.filter((entry) => entry.kind === 'startup')
  const problems = scopes.filter((scope) => scope.error_code)
  const formatTaskState = (task: Task) =>
    !task.enabled
      ? t('vw_invTaskStateDisabled')
      : taskStateKeys[task.state]
        ? t(taskStateKeys[task.state])
        : task.state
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
          <div className="table-scroll inventory-task-table">
            <table>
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
                {tasks.map((entry) => {
                  const task = JSON.parse(entry.detail) as Task
                  return (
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
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">{t('vw_invNoTasks')}</p>
        )}
        {!!tasks.length && (
          <div className="inventory-task-cards">
            {tasks.map((entry) => {
              const task = JSON.parse(entry.detail) as Task
              return (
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
              )
            })}
          </div>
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
