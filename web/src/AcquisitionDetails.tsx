/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { getLocaleOption, normalizeLocale, useI18n } from './i18n'
import type { GitHubStats } from './types'

type Location = { channel: string; country: string; region: string }
export type Acquisition = {
  days: number
  downloads: (Location & { sent: number; linked: number })[]
  gates: (Location & { seen: number; pending: number; waitingDay: number })[]
}

export function AcquisitionDetails({
  stats,
  data,
  lang,
}: {
  stats: GitHubStats | null
  data: Acquisition | null
  lang?: string
}) {
  const { t, lang: activeLang } = useI18n()
  const resolvedLang = normalizeLocale(lang) ?? activeLang
  const counts = stats?.assets
  const channels: Record<string, string> = {
    readme: 'README',
    guest: t('vw_acqChannelGuest'),
    'web-update': t('vw_acqChannelWebUpdate'),
    'native-update': t('vw_acqChannelNativeUpdate'),
    'windows-update': t('vw_acqChannelWindowsUpdate'),
    'linux-update': t('vw_acqChannelLinuxUpdate'),
    'linux-install': t('vw_acqChannelLinuxInstall'),
    'android-update': t('vw_acqChannelAndroidUpdate'),
    windows: 'Windows',
    linux: 'Linux',
    android: 'Android',
    unknown: t('vw_acqChannelUnknown'),
  }
  const names = new Intl.DisplayNames([getLocaleOption(resolvedLang).intlLocale], { type: 'region' })
  const area = ({ country, region }: Location) =>
    [country && names.of(country), region].filter(Boolean).join(' · ') || t('vw_acqRegionUnknown')
  const unavailable = t('vw_acqUnavailable')
  const headings = (labels: string[]) => (
    <thead>
      <tr>
        {labels.map((label) => (
          <th key={label}>{label}</th>
        ))}
      </tr>
    </thead>
  )
  const files = [
    t('vw_acqFileWindows'),
    t('vw_acqFileLinux'),
    t('vw_acqFileLinuxScript'),
    t('vw_acqFileAndroid'),
    t('vw_acqFileLegacyWindows'),
    t('vw_acqFileChecksums'),
    t('vw_acqFileMetadata'),
    t('vw_acqFileOther'),
  ]
  const values = counts && [
    counts.installer,
    counts.linux || 0,
    counts.linuxScript || 0,
    counts.android || 0,
    counts.legacyInstaller,
    counts.checksums,
    counts.metadata,
    counts.other,
  ]
  return (
    <>
      <details className="lm-acquisition">
        <summary>{t('vw_acqDownloadsSummary')}</summary>
        <h3>{t('vw_acqGithubFilesHeading')}</h3>
        {values ? (
          <dl>
            {files.map((name, i) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{values[i].toLocaleString()}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>{unavailable}</p>
        )}
        <h3>{t('vw_acqProjectLinksHeading')}</h3>
        <p>{t('vw_acqProjectLinksDesc')}</p>
        {!data ? (
          <p>{unavailable}</p>
        ) : data.downloads.length === 0 ? (
          <p>{t('vw_acqNoDownloads')}</p>
        ) : (
          <div className="lm-growth-table-wrap">
            <table className="lm-growth-table">
              {headings([
                t('vw_acqColChannel'),
                t('vw_acqColDownloadRegion'),
                t('vw_acqColSent'),
                t('vw_acqColLinked'),
                t('vw_acqColNoReceipt'),
              ])}
              <tbody>
                {data.downloads.map((row) => (
                  <tr key={JSON.stringify([row.channel, row.country, row.region])}>
                    <td>{channels[row.channel] || row.channel}</td>
                    <td>{area(row)}</td>
                    <td>{row.sent}</td>
                    <td>{row.channel.endsWith('-update') ? '—' : row.linked}</td>
                    <td>{row.channel.endsWith('-update') ? '—' : row.sent - row.linked}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p>{t('vw_acqDownloadsFootnote')}</p>
      </details>
      <details className="lm-acquisition">
        <summary>{t('vw_acqGatesSummary')}</summary>
        <p>{t('vw_acqGatesDesc')}</p>
        {!data ? (
          <p>{unavailable}</p>
        ) : data.gates.length === 0 ? (
          <p>{t('vw_acqNoGates')}</p>
        ) : (
          <div className="lm-growth-table-wrap">
            <table className="lm-growth-table">
              {headings([
                t('vw_acqColChannel'),
                t('vw_acqColInstallRegion'),
                t('vw_acqColReached'),
                t('vw_acqColWaiting'),
                t('vw_acqColWaiting24h'),
              ])}
              <tbody>
                {data.gates.map((row) => (
                  <tr key={JSON.stringify([row.channel, row.country, row.region])}>
                    <td>{channels[row.channel] || row.channel}</td>
                    <td>{area(row)}</td>
                    <td>{row.seen}</td>
                    <td>{row.pending}</td>
                    <td>{row.waitingDay}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p>{t('vw_acqGatesFootnote')}</p>
      </details>
    </>
  )
}
