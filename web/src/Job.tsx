/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { Glyph } from './glyphs'
import { getLocaleOption, type Lang, type MessageKey, readActiveClientLocale, type Translate, translate, useI18n } from './i18n'
import { durationText } from './Incidents'
import { ago } from './kit'
import { localizeReason } from './monitor-text'
import { Dot, healthLabel } from './status'
import { sharedApiPrefix, useMonitorHref, useShared } from './shared'
import { useApp, useResource } from './state'
import type {
  Health,
  JobAttempt,
  JobBrief,
  JobDay,
  JobDayDetail,
  JobDays,
  JobDependency,
  JobInfo,
  JobPartition,
  JobStageView,
  JobStatus,
  Monitor,
} from './types'
import './job.css'

const jobStatusKey: Record<JobStatus, MessageKey> = {
  pending: 'jobStatusPending',
  running: 'jobStatusRunning',
  success: 'jobStatusSuccess',
  partial: 'jobStatusPartial',
  failed: 'jobStatusFailed',
  missed: 'jobStatusMissed',
  unknown: 'jobStatusUnknown',
  disabled: 'jobStatusDisabled',
}

export const jobStatusName: Record<JobStatus, string> = {
  pending: translate('zh', jobStatusKey.pending),
  running: translate('zh', jobStatusKey.running),
  success: translate('zh', jobStatusKey.success),
  partial: translate('zh', jobStatusKey.partial),
  failed: translate('zh', jobStatusKey.failed),
  missed: translate('zh', jobStatusKey.missed),
  unknown: translate('zh', jobStatusKey.unknown),
  disabled: translate('zh', jobStatusKey.disabled),
}

export function jobStatusLabel(status: JobStatus, t?: Translate): string {
  return t ? t(jobStatusKey[status]) : translate(readActiveClientLocale(), jobStatusKey[status])
}

/* Colour for a day or a run: only business evidence of success is green. */
export function jobTone(status: JobStatus): string {
  if (status === 'success') return 'up'
  if (status === 'failed' || status === 'partial' || status === 'missed') return 'down'
  if (status === 'running') return 'running'
  if (status === 'disabled') return 'off'
  if (status === 'pending') return 'waiting'
  return 'unknown'
}

const stageStateKey: Record<JobStageView['state'], MessageKey> = {
  pending: 'jobStagePending',
  running: 'jobStageRunning',
  success: 'jobStageSuccess',
  failed: 'jobStageFailed',
  unknown: 'jobStageUnknown',
  skipped: 'jobStageSkipped',
}

const verifyKey: Record<string, MessageKey> = {
  ok: 'jobVerifyOk',
  failed: 'jobVerifyFailed',
  unknown: 'unknown',
}
const uploadKey: Record<string, MessageKey> = {
  ok: 'jobUploadOk',
  failed: 'jobUploadFailed',
  unknown: 'unknown',
}

const weekdayKeys: MessageKey[] = [
  'vw_jobWeekday0',
  'vw_jobWeekday1',
  'vw_jobWeekday2',
  'vw_jobWeekday3',
  'vw_jobWeekday4',
  'vw_jobWeekday5',
  'vw_jobWeekday6',
]
const monthKeys: MessageKey[] = [
  'vw_jobMonth1',
  'vw_jobMonth2',
  'vw_jobMonth3',
  'vw_jobMonth4',
  'vw_jobMonth5',
  'vw_jobMonth6',
  'vw_jobMonth7',
  'vw_jobMonth8',
  'vw_jobMonth9',
  'vw_jobMonth10',
  'vw_jobMonth11',
  'vw_jobMonth12',
]

export function JobStatusBadge({ status }: { status: JobStatus }) {
  const { t } = useI18n()
  return (
    <span className="lm-badge lm-job-badge" data-state={jobTone(status)}>
      {jobStatusLabel(status, t)}
    </span>
  )
}

/* The board row's line for a job: what its latest day with news says. */
export function JobBriefText({ brief }: { brief?: JobBrief }) {
  const { t, lang } = useI18n()
  if (!brief) return <span className="wait">{t('jobBriefEmpty')}</span>
  const text = shortDate(brief.date, lang, t) + ' ' + jobStatusLabel(brief.status, t) + ' · ' + brief.summary
  const tone = jobTone(brief.status)
  return <span className={tone === 'down' ? 'issue' : tone === 'up' ? '' : 'wait'}>{text}</span>
}

function shortDate(date: string, lang: Lang = 'zh', t?: Translate) {
  const [, month, day] = date.split('-')
  const m = Number(month)
  const d = Number(day)
  const tr: Translate = t ?? ((key, params) => translate(lang, key, params))
  const monthKey = monthKeys[m - 1]
  return tr('vw_jobShortDate', { month: monthKey ? tr(monthKey) : String(m), day: d })
}

function dateLabel(date: string, lang: Lang = 'zh', t?: Translate) {
  const [year, month, day] = date.split('-').map(Number)
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  const tr: Translate = t ?? ((key, params) => translate(lang, key, params))
  return tr('vw_jobDateLabel', {
    date: shortDate(date, lang, tr),
    weekday: tr(weekdayKeys[dow] ?? 'vw_jobWeekday0'),
  })
}

/* Business dates and stage times are shown in Beijing time, the calendar the job is judged by. */
const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

function timeText(ts?: number) {
  return ts ? beijing.format(ts) : '—'
}

function count(value: number | undefined, lang: Lang = 'zh') {
  return value == null ? '—' : value.toLocaleString(getLocaleOption(lang).intlLocale)
}

function bytes(value?: number) {
  if (value == null) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let size = value,
    unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return (unit ? size.toFixed(size >= 100 ? 0 : 1) : String(size)) + ' ' + units[unit]
}

function todayInBeijing(now: number) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now)
}

function SourceLine({ job, now }: { job: JobInfo; now: number }) {
  const { t, lang } = useI18n()
  if (job.source !== 'file') {
    const [before, after = ''] = t('jobSourceApi').split('{cmd}')
    return (
      <p className="lm-job-source">
        <Glyph name="plug" size={14} />
        <span>
          {before}
          <code>lgmon job key {job.id}</code>
          {after}
        </span>
      </p>
    )
  }
  const file = job.file
  return (
    <div className="lm-job-source" data-state={file?.state === 'error' ? 'down' : undefined}>
      <Glyph name="computer" size={14} />
      <span>
        {t('jobSourceCollectorPrefix')}
        <strong>{file?.collectorId || job.collector}</strong>
        {t('jobSourceReads')}
        <code>{file?.path || job.path}</code>
        {!file
          ? t('jobSourceNeverRead')
          : file.state === 'error'
            ? t('jobSourceUnreadable')
            : file.lastEventAt
              ? t('jobSourceLastEvent', { ago: ago(file.lastEventAt, now, lang, t) })
              : t('jobSourceNoEvents')}
      </span>
      {file?.problem && (
        <small>
          {file.state === 'error' ? '' : t('jobSourceLastProblem')}
          {localizeReason(file.problem, lang, t)}
          {file.problemAt ? t('vw_jobProblemAgo', { ago: ago(file.problemAt, now, lang, t) }) : ''}
        </small>
      )}
    </div>
  )
}

function Production({ items }: { items: JobDependency[] }) {
  const monitorHref = useMonitorHref()
  const { t, lang } = useI18n()
  if (!items.length) return <p className="lm-muted lm-small">{t('jobProductionEmpty')}</p>
  return (
    <ul className="lm-job-deps">
      {items.map((item) => (
        <li key={item.id}>
          <Dot state={item.state} />
          <a href={monitorHref(item.id)}>{item.name || item.id}</a>
          <span className="lm-muted">{healthLabel(item.state, t)}</span>
          {item.issue && <small>{localizeReason(item.issue, lang, t)}</small>}
        </li>
      ))}
    </ul>
  )
}

/* Two different questions side by side: is the production path healthy now, and did this run get its data. */
function DependencyVersusFetch({
  production,
  attempt,
}: {
  production: JobDependency[]
  attempt?: JobAttempt
}) {
  const { t, lang } = useI18n()
  const fetch = attempt?.stages.find((stage) => stage.id === 'fetch')
  const down = production.filter((item) => item.state !== 'up')
  const now: Health = !production.length ? 'unknown' : down.length ? 'down' : 'up'
  const fetchTone =
    !fetch || fetch.state === 'pending'
      ? 'unknown'
      : fetch.state === 'success'
        ? 'up'
        : fetch.state === 'failed'
          ? 'down'
          : 'unknown'
  return (
    <div className="lm-job-compare">
      <div data-state={now}>
        <small>{t('jobComparePathNow')}</small>
        <strong>
          {!production.length
            ? t('jobCompareUnset')
            : down.length
              ? t('jobCompareDown', { count: down.length })
              : t('jobCompareAllUp')}
        </strong>
        {down.map((item) => (
          <span key={item.id}>
            {item.name}
            {t('vw_colonSep')}
            {item.issue ? localizeReason(item.issue, lang, t) : healthLabel(item.state, t)}
          </span>
        ))}
      </div>
      <div data-state={fetchTone}>
        <small>{t('jobCompareFetch')}</small>
        <strong>{fetch ? t(stageStateKey[fetch.state]) : t('jobCompareNoFetch')}</strong>
        {fetch?.error && <span>{fetch.error}</span>}
      </div>
    </div>
  )
}

function StageTimeline({ stages, now }: { stages: JobStageView[]; now: number }) {
  const { t, lang } = useI18n()
  return (
    <ol className="lm-job-stages">
      {stages.map((stage) => {
        const end = stage.finishedAt || (stage.state === 'running' ? now : 0)
        return (
          <li key={stage.id} data-state={stage.state}>
            <i aria-hidden="true" />
            <div>
              <strong>{stage.name}</strong>
              <span className="lm-job-stage-state">{t(stageStateKey[stage.state])}</span>
              {stage.needsReceipt && stage.state === 'success' && !stage.receipt && (
                <span className="lm-job-warn">{t('jobNoReceiptWarn')}</span>
              )}
            </div>
            <small>
              {stage.startedAt || stage.finishedAt
                ? timeText(stage.startedAt) + ' – ' + timeText(stage.finishedAt)
                : t('jobNoTime')}
              {stage.startedAt && end ? ' · ' + durationText(end - stage.startedAt, lang, t) : ''}
            </small>
            {stage.state === 'running' && stage.progress != null && (
              <span
                className="lm-job-progress"
                role="progressbar"
                aria-valuenow={stage.progress}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span style={{ width: stage.progress + '%' }} />
              </span>
            )}
            {stage.error && <p className="lm-job-error">{stage.error}</p>}
            {stage.receipt && (
              <p className="lm-job-receipt">
                {t('jobReceiptLabel')} <code>{stage.receipt}</code>
              </p>
            )}
          </li>
        )
      })}
    </ol>
  )
}

function PartitionTable({ rows }: { rows: JobPartition[] }) {
  const { t, lang } = useI18n()
  if (!rows.length) return <p className="lm-muted lm-small">{t('jobNoPartitions')}</p>
  return (
    <div className="lm-job-table" role="region" aria-label={t('jobPartitionAria')} tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th>{t('jobColRegion')}</th>
            <th>{t('jobColHour')}</th>
            <th>{t('jobColRecipients')}</th>
            <th>{t('jobColSenders')}</th>
            <th>{t('jobColRecvRows')}</th>
            <th>{t('jobColSentRows')}</th>
            <th>{t('jobColGzFiles')}</th>
            <th>{t('jobColCompressed')}</th>
            <th>{t('jobColTargetDir')}</th>
            <th>{t('jobColVerify')}</th>
            <th>{t('jobColUpload')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.region + row.hour}>
              <td>{row.regionName}</td>
              <td className="nowrap">{row.hourLabel}</td>
              <td className="num">{count(row.uniqueRecipients, lang)}</td>
              <td className="num">{count(row.uniqueSenders, lang)}</td>
              <td className="num">{count(row.receivedRows, lang)}</td>
              <td className="num">{count(row.sentRows, lang)}</td>
              <td className="num">{count(row.gzFiles, lang)}</td>
              <td className="num">{bytes(row.compressedBytes)}</td>
              <td className="dir" title={row.targetDir}>
                {row.targetDir || '—'}
              </td>
              <td data-outcome={row.verify}>{row.verify && verifyKey[row.verify] ? t(verifyKey[row.verify]) : '—'}</td>
              <td
                data-outcome={row.upload}
                title={row.receipt ? t('jobReceiptLabel') + ' ' + row.receipt : undefined}
              >
                {row.upload && uploadKey[row.upload] ? t(uploadKey[row.upload]) : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function AttemptView({
  attempt,
  index,
  total,
  now,
}: {
  attempt: JobAttempt
  index: number
  total: number
  now: number
}) {
  const { t, lang } = useI18n()
  const end = attempt.finishedAt || (attempt.status === 'running' ? now : attempt.lastEventAt)
  return (
    <article className="lm-job-attempt" data-state={jobTone(attempt.status)}>
      <header>
        <strong>
          {t('jobAttemptTitle', {
            num: total - index,
            trigger: attempt.trigger === 'manual' ? t('jobTriggerManual') : t('jobTriggerScheduled'),
          })}
        </strong>
        <JobStatusBadge status={attempt.status} />
        <small>
          {t('jobAttemptStarted', { time: timeText(attempt.startedAt) })}
          {attempt.finishedAt ? t('jobAttemptFinished', { time: timeText(attempt.finishedAt) }) : ''}
          {end > attempt.startedAt ? ' · ' + durationText(end - attempt.startedAt, lang, t) : ''} ·{' '}
          {t('jobAttemptEvents', { count: attempt.events })}
        </small>
      </header>
      <p className="lm-job-summary">{attempt.summary}</p>
      <h4>{t('jobStagesHeading')}</h4>
      <StageTimeline stages={attempt.stages} now={now} />
      <h4>{t('jobPartitionsHeading')}</h4>
      <PartitionTable rows={attempt.partitions} />
      <p className="lm-muted lm-small">{t('jobRunId', { id: attempt.id })}</p>
    </article>
  )
}

function DayRow({
  day,
  open,
  toggle,
  production,
  now,
}: {
  day: JobDay
  open: boolean
  toggle: () => void
  production: JobDependency[]
  now: number
}) {
  const { t, lang } = useI18n()
  return (
    <li
      className="lm-job-day"
      data-state={jobTone(day.status)}
      data-open={open || undefined}
      id={'job-day-' + day.date}
    >
      <button
        className="lm-job-day-head"
        aria-expanded={open}
        onClick={toggle}
        disabled={!day.attempts.length && !day.enabled}
      >
        <Glyph name="chevron" size={14} />
        <span className="lm-job-date">{dateLabel(day.date, lang, t)}</span>
        <JobStatusBadge status={day.status} />
        <span className="lm-job-day-summary">{day.summary}</span>
        {day.attempts.length > 1 && <small>{t('jobAttemptsCount', { count: day.attempts.length })}</small>}
      </button>
      {open && (
        <div className="lm-job-day-body">
          {day.attempts.length ? (
            <>
              <DependencyVersusFetch production={production} attempt={day.attempts[0]} />
              {day.attempts.map((attempt, index) => (
                <AttemptView
                  key={attempt.id}
                  attempt={attempt}
                  index={index}
                  total={day.attempts.length}
                  now={now}
                />
              ))}
            </>
          ) : (
            <p className="lm-muted lm-small">
              {day.expected ? t('jobPlannedStart', { time: timeText(day.expected).slice(0, 5) }) : ''}
              {t('jobNoDayEvents')}
            </p>
          )}
        </div>
      )}
    </li>
  )
}

/* Days the job is not meant to run say nothing new one by one, so a stretch of them becomes one line. */
function quietRuns(days: JobDay[]): (JobDay | { off: JobDay[] })[] {
  const result: (JobDay | { off: JobDay[] })[] = []
  let run: JobDay[] = []
  const flush = () => {
    if (run.length >= 3) result.push({ off: run })
    else result.push(...run)
    run = []
  }
  for (const day of days) {
    if (day.status === 'disabled' && !day.attempts.length) run.push(day)
    else {
      flush()
      result.push(day)
    }
  }
  flush()
  return result
}

/* A batch job's page: one record per business day, each opening onto its runs, stages and hourly data. */
export function JobSection({ monitor }: { monitor: Monitor }) {
  const { api, pulse, now } = useApp()
  const { t, lang } = useI18n()
  const shared = useShared()
  const current = now()
  const id = encodeURIComponent(monitor.id)
  // A cloud-synced device's job records are read through this computer's lgmon from the sync service.
  const base = (shared ? sharedApiPrefix(shared) : '') + '/jobs/' + id
  const days = useResource(
    (signal) => api.request<JobDays>(base + '/days?days=30', { signal }),
    [pulse, base],
    base,
  )
  const today = todayInBeijing(current)
  const detail = useResource(
    (signal) => api.request<JobDayDetail>(base + '/days/' + today, { signal }),
    [pulse, today, base],
    base,
  )
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [all, setAll] = useState(false)
  const value = days.value
  if (!value)
    return (
      <section className="lm-section lm-job-section" aria-label={t('jobDailyRecords')}>
        {days.error ? (
          <p className="lm-reason" data-state="down">
            {days.error}
          </p>
        ) : (
          <p className="lm-muted">{t('jobLoadingDaily')}</p>
        )}
      </section>
    )
  const production = detail.value?.production || []
  const job = detail.value?.job || value.job
  // The latest day with news opens by itself; quiet or disabled days stay closed.
  const first = value.days.find((day) => day.attempts.length > 0)
  const isOpen = (day: JobDay) => opened[day.date] ?? day === first
  const shown = all ? value.days : value.days.slice(0, 14)
  return (
    <>
      <section className="lm-section lm-job-section" aria-label={t('jobDailyRecords')}>
        <header>
          <h2 className="lm-h2">{t('jobDailyRecords')}</h2>
          <small>{t('jobScheduleNote', { schedule: job.schedule })}</small>
        </header>
        <div className="lm-job-strip" role="list" aria-label={t('serviceLast30d')}>
          {[...value.days].reverse().map((day) => (
            <a
              key={day.date}
              role="listitem"
              href={'#job-day-' + day.date}
              data-state={jobTone(day.status)}
              title={dateLabel(day.date, lang, t) + ' ' + jobStatusLabel(day.status, t) + ' · ' + day.summary}
              aria-label={dateLabel(day.date, lang, t) + ' ' + jobStatusLabel(day.status, t)}
              onClick={(event) => {
                event.preventDefault()
                setAll(all || value.days.indexOf(day) >= 14)
                setOpened((state) => ({ ...state, [day.date]: true }))
                requestAnimationFrame(() =>
                  document.getElementById('job-day-' + day.date)?.scrollIntoView({ block: 'nearest' }),
                )
              }}
            />
          ))}
        </div>
        <div className="lm-axis">
          <span>{value.days.length ? shortDate(value.days[value.days.length - 1].date, lang, t) : ''}</span>
          <span>{t('aiToday')}</span>
        </div>
        <SourceLine job={job} now={current} />
        <ul className="lm-job-days">
          {quietRuns(shown).map((item) =>
            'off' in item ? (
              <li key={item.off[0].date} className="lm-job-day lm-job-off" data-state="off">
                <span>
                  {shortDate(item.off[item.off.length - 1].date, lang, t)} – {shortDate(item.off[0].date, lang, t)}
                </span>
                <span className="lm-muted">{t('jobDisabledSpan', { count: item.off.length })}</span>
              </li>
            ) : (
              <DayRow
                key={item.date}
                day={item}
                open={isOpen(item)}
                toggle={() => setOpened((state) => ({ ...state, [item.date]: !isOpen(item) }))}
                production={production}
                now={current}
              />
            ),
          )}
        </ul>
        {!all && value.days.length > 14 && (
          <button className="lm-btn small" onClick={() => setAll(true)}>
            {t('jobShow30d')}
          </button>
        )}
      </section>
      <section className="lm-section lm-job-section" aria-label={t('jobProductionTitle')}>
        <header>
          <h2 className="lm-h2">{t('jobProductionTitle')}</h2>
          <small>{t('jobProductionHint')}</small>
        </header>
        <Production items={production} />
      </section>
    </>
  )
}
