/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { type Lang, type Translate, useI18n } from './i18n'
import { localizeReason } from './monitor-text'
import { useMonitorHref } from './shared'
import { Dot } from './status'
import type { MonitorDetail, MonitorIncident } from './types'

/*
 * What went wrong, per service: the service itself first, then each child in the tree's order. Each entry says
 * which service, when it began and ended to the second, how long it lasted and why. Long histories fold.
 */

const SHOWN = 3
const pad = (value: number) => String(value).padStart(2, '0')

export function fullTime(ts: number) {
  const date = new Date(ts)
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes()) +
    ':' +
    pad(date.getSeconds())
  )
}

/* The end only repeats the date when the outage crossed midnight. */
function endTime(from: number, to: number) {
  const whole = fullTime(to)
  return fullTime(from).slice(0, 10) === whole.slice(0, 10) ? whole.slice(11) : whole
}

export function durationText(ms: number, lang: Lang = 'zh', t?: Translate) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const days = Math.floor(seconds / 86400),
    hours = Math.floor((seconds % 86400) / 3600),
    minutes = Math.floor((seconds % 3600) / 60),
    rest = seconds % 60
  if (t) {
    if (days) return hours ? t('durationDaysHours', { d: days, h: hours }) : t('durationDays', { d: days })
    if (hours) return minutes ? t('durationHoursMins', { h: hours, m: minutes }) : t('durationHours', { h: hours })
    if (minutes) return rest ? t('durationMinsSecs', { m: minutes, s: rest }) : t('durationMins', { m: minutes })
    return t('durationSecs', { s: rest })
  }
  if (lang === 'en') {
    if (days) return days + 'd' + (hours ? ' ' + hours + 'h' : '')
    if (hours) return hours + 'h' + (minutes ? ' ' + minutes + 'm' : '')
    if (minutes) return minutes + 'm' + (rest ? ' ' + rest + 's' : '')
    return rest + 's'
  }
  if (days) return days + ' 天' + (hours ? ' ' + hours + ' 小时' : '')
  if (hours) return hours + ' 小时' + (minutes ? ' ' + minutes + ' 分' : '')
  if (minutes) return minutes + ' 分' + (rest ? ' ' + rest + ' 秒' : '')
  return rest + ' 秒'
}

function severityLabel(severity: string, t: Translate) {
  if (severity === 'critical') return t('alertsSeverityCritical')
  if (severity === 'warning') return t('alertsSeverityWarning')
  if (severity === 'info') return t('alertsSeverityInfo')
  return severity
}

function Entry({ item }: { item: MonitorIncident }) {
  const { t, lang } = useI18n()
  const ongoing = item.to === 0
  return (
    <li className="lm-incident" data-kind={item.kind} data-ongoing={ongoing || undefined}>
      <Dot state={ongoing ? 'down' : item.kind === 'alert' ? 'unknown' : 'down'} />
      <div className="what">
        <strong>
          {item.kind === 'alert' ? t('incidentKindAlert') : t('incidentKindDown')} · {item.monitorName}
          {ongoing && <span className="lm-incident-live">{t('incidentOngoing')}</span>}
        </strong>
        {item.reason && <span className="why">{localizeReason(item.reason, lang, t)}</span>}
        {item.kind === 'down' &&
          item.alerts.map((alert) => (
            <span className="alert" key={alert.startedAt}>
              {t('incidentAlertLine', {
                severity: severityLabel(alert.severity, t),
                summary: localizeReason(alert.summary, lang, t),
              })}
              {alert.resolvedAt ? t('incidentAlertResolved') : ''}
            </span>
          ))}
      </div>
      <div className="when">
        <time dateTime={new Date(item.from).toISOString()}>{fullTime(item.from)}</time>
        <span>
          {ongoing ? t('incidentUntilNow') : '→ ' + endTime(item.from, item.to)}
          {item.host ? ' · ' + item.host : ''}
        </span>
        <b>
          {ongoing
            ? t('incidentLastedOngoing', { duration: durationText(item.durationMs, lang, t) })
            : t('incidentLasted', { duration: durationText(item.durationMs, lang, t) })}
        </b>
      </div>
    </li>
  )
}

function Group({
  name,
  id,
  own,
  items,
}: {
  name: string
  id: string
  own: boolean
  items: MonitorIncident[]
}) {
  const { t, lang } = useI18n()
  const [open, setOpen] = useState(false)
  const href = useMonitorHref()
  const shown = open ? items : items.slice(0, SHOWN)
  const total = items.filter((item) => item.kind === 'down').reduce((sum, item) => sum + item.durationMs, 0)
  return (
    <section className="lm-incident-group" aria-label={t('incidentGroupAria', { name })}>
      <header>
        {own ? <strong>{name}</strong> : <a href={href(id)}>{name}</a>}
        <small>
          {t('incidentGroupCount', { count: items.length })}
          {total ? t('incidentGroupTotal', { total: durationText(total, lang, t) }) : ''}
        </small>
      </header>
      <ul>
        {shown.map((item) => (
          <Entry key={item.kind + item.from + item.host} item={item} />
        ))}
      </ul>
      {items.length > SHOWN && (
        <button className="lm-btn ghost small" onClick={() => setOpen((value) => !value)}>
          {open ? t('incidentCollapse') : t('incidentExpandRest', { count: items.length - SHOWN })}
        </button>
      )}
    </section>
  )
}

export function Incidents({ detail }: { detail: MonitorDetail }) {
  const { t, lang } = useI18n()
  const incidents = detail.incidents || []
  const members = [detail.monitor, ...detail.children]
  const groups = members
    .map((member) => ({ member, items: incidents.filter((item) => item.monitorId === member.id) }))
    .filter((group) => group.items.length)
  const quiet = members.length - groups.length
  const downs = incidents.filter((item) => item.kind === 'down')
  const total = downs.reduce((sum, item) => sum + item.durationMs, 0)
  return (
    <section className="lm-section" aria-label={t('incidentTitle')}>
      <header>
        <h2 className="lm-h2">{t('incidentTitle')}</h2>
        <small>
          {downs.length
            ? t('incidentSummarySome', { count: downs.length, total: durationText(total, lang, t) })
            : t('incidentSummaryNone')}
          {detail.children.length ? t('incidentSummaryWithChildren') : ''}
        </small>
      </header>
      {groups.length ? (
        <div className="lm-incidents">
          {groups.map(({ member, items }) => (
            <Group
              key={member.id}
              id={member.id}
              name={member.name}
              own={member.id === detail.monitor.id}
              items={items}
            />
          ))}
          {quiet > 0 && detail.children.length > 0 && (
            <p className="lm-muted lm-small" style={{ margin: 0 }}>
              {quiet === members.length ? '' : t('incidentQuietOthers', { count: quiet })}
            </p>
          )}
        </div>
      ) : (
        <p className="lm-muted lm-small" style={{ margin: 0 }}>
          {t('incidentEmptyHint')}
        </p>
      )}
    </section>
  )
}
