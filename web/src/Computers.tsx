/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { Glyph } from './glyphs'
import { type MessageKey, useI18n } from './i18n'
import { bytes, clockWarning, hostLink } from './model'
import { ServiceSwitchImport } from './ServiceSwitchImport'
import { useApp } from './state'
import { Dot } from './status'
import type { Collector } from './types'

const configLabelKeys: Record<string, MessageKey> = {
  applied: 'vw_compConfigApplied',
  pending: 'vw_compConfigPending',
  rejected: 'vw_compConfigRejected',
  outdated: 'vw_compConfigOutdated',
}

function cacheShort(host: Collector) {
  const hours = host.cache?.projectedHours
  return hours != null && hours < 24 ? hours : null
}

/* Problems with a computer itself, shown above every page because they make every number less trustworthy. */
export function HostWarnings() {
  const { data } = useApp()
  const { lang, t } = useI18n()
  const sep = t('vw_colonSep')
  const notes: { key: string; text: string }[] = []
  for (const host of data?.collectors || []) {
    const name = host.hostname || host.id
    const clock = clockWarning(host.clockOffsetMs, lang, t)
    if (clock) notes.push({ key: host.id + ':clock', text: name + sep + clock })
    const hours = cacheShort(host)
    if (hours != null)
      notes.push({
        key: host.id + ':cache',
        text: name + sep + t('warnCacheShort', { hours: hours.toFixed(1) }),
      })
  }
  if (!notes.length) return null
  return (
    <div className="notice notice-warning" role="status" aria-label={t('warnHostAria')}>
      {notes.map((note) => (
        <span key={note.key}>{note.text}</span>
      ))}
    </div>
  )
}

function Computer({ host }: { host: Collector }) {
  const { data } = useApp()
  const { lang, t } = useI18n()
  const summary = data?.summaries.find((item) => item.collector_id === host.id)
  const cache = host.cache
  const short = cacheShort(host)
  const clock = clockWarning(host.clockOffsetMs, lang, t)
  const configStateText = host.config
    ? configLabelKeys[host.config.state]
      ? t(configLabelKeys[host.config.state])
      : host.config.state
    : ''
  return (
    <article className="set-card set-host" aria-label={host.hostname || host.id}>
      <div className="set-row set-row-head">
        <Dot state={host.online ? 'up' : 'down'} />
        <h3>{host.hostname || host.id}</h3>
        <span className="set-chip" data-tone={host.online ? 'up' : 'down'}>
          {host.online ? t('vw_online') : t('vw_offline')}
        </span>
      </div>
      <dl>
        <dt>CPU</dt>
        <dd>{summary ? summary.cpu.toFixed(1) + '%' : t('vw_compWaitingMetrics')}</dd>
        <dt>{t('vw_compMemory')}</dt>
        <dd>
          {summary
            ? t('vw_compMemValue', {
                used: bytes(summary.memory_used),
                total: bytes(summary.memory_total),
                pct: summary.memory_percent.toFixed(1),
              })
            : t('vw_compWaitingMetrics')}
        </dd>
        {host.config && (
          <>
            <dt>{t('vw_compMonitorConfig')}</dt>
            <dd style={host.config.state === 'applied' ? undefined : { color: 'var(--pending-ink)' }}>
              <span>{t('vw_compConfigStatus', { state: configStateText })}</span>
              {host.config.state !== 'applied' && host.config.message && (
                <span>{t('vw_compConfigMsg', { message: host.config.message })}</span>
              )}
            </dd>
          </>
        )}
        {cache && (
          <>
            <dt>{t('vw_compOfflineCache')}</dt>
            <dd className="vital-cache" style={{ display: 'grid', gap: 2 }}>
              <span>
                {t('vw_compCacheUsage', {
                  used: (cache.bytes / 1000000).toFixed(1),
                  max: (cache.maxBytes / 1000000).toFixed(1),
                })}
              </span>
              <span>
                {t('vw_compCacheWriteRate', {
                  rate:
                    cache.bytesPerHour === null
                      ? t('vw_compEstimating')
                      : t('vw_compMbPerHour', { value: (cache.bytesPerHour / 1000000).toFixed(1) }),
                })}
              </span>
              <span>
                {t('vw_compCacheProjected', {
                  value:
                    cache.projectedHours === null
                      ? t('vw_compEstimatingNeed5m')
                      : t('vw_compHoursValue', { value: cache.projectedHours.toFixed(1) }),
                })}
              </span>
            </dd>
          </>
        )}
      </dl>
      {short != null && (
        <p className="lm-reason" data-state="unknown" role="note">
          {t('vw_compCacheShortNote', { hours: short.toFixed(1) })}
        </p>
      )}
      {clock && (
        <p className="lm-reason" data-state="unknown" role="note">
          {clock}
        </p>
      )}
      <footer className="set-actions">
        <a className="text-link" href={hostLink(host.id)}>
          {t('vw_compResourcesServicesStartup')}
          <Glyph name="chevron" size={14} />
        </a>
        <ServiceSwitchImport host={host} />
      </footer>
    </article>
  )
}

export function Computers() {
  const { data } = useApp()
  const { t } = useI18n()
  const hosts = data?.collectors || []
  if (!hosts.length)
    return (
      <p className="set-note" style={{ margin: 0 }}>
        {t('vw_compEmptyNote')}
      </p>
    )
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      {hosts.map((host) => (
        <Computer key={host.id} host={host} />
      ))}
    </div>
  )
}
