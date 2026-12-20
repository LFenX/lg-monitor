/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { Chart } from './Chart'
import type { ChartSeries } from './Chart'
import { DashboardBar } from './DashboardBar'
import type { DashboardPanelDefinition, PanelResult } from './dashboard'
import { copyText } from './export'
import { chartUnit } from './format'
import { useI18n } from './i18n'
import { useToast } from './toast'
import type { Query } from './types'
import { Badge, Empty, ErrorNotice, Panel } from './ui'
import { Donut, Gauge, Heatmap, SLAWidget, Stat, TopList, Timeline, Trend, UptimeBar } from './Viz'
import './dashboards.css'

export function DashboardPanel({
  panel,
  result,
  error = '',
  loading = false,
  params,
}: {
  panel: DashboardPanelDefinition
  result?: Query
  error?: string
  loading?: boolean
  params?: { from: number; to: number; collector: string | null }
}) {
  const { t } = useI18n()
  const data = result
  return (
    <div
      className="dashboard-cell"
      style={{ gridColumn: 'span ' + panel.width }}
      data-type={panel.type}
      data-width={panel.width}
    >
      <Panel title={panel.title} extra={loading && !data && <span className="small muted">{t('loading')}</span>}>
        {panel.hint && <p className="panel-hint">{panel.hint}</p>}
        <div className="panel-body">
          <ErrorNotice message={error ? t('vw_dashPanelError', { title: panel.title, error }) : ''} />
          {!error &&
            (data ? (
              data.rows.length ? (
                <Contents panel={panel} data={data} period={params} />
              ) : (
                <Empty title={panel.type === 'alerts' ? t('vw_dashPanelNoAlerts') : t('vw_dashPanelNoData')} />
              )
            ) : (
              <Empty title={loading ? t('vw_dashPanelLoadingResult') : t('vw_dashPanelNotQueried')} />
            ))}
          {data?.truncated && <p className="notice small">{t('vw_dashPanelTruncated')}</p>}
        </div>
      </Panel>
    </div>
  )
}

function formatSafeTime(raw: unknown): string {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return raw == null ? '—' : String(raw)
  const d = new Date(raw)
  return Number.isFinite(d.getTime()) ? d.toLocaleString() : String(raw)
}

function LogPanel({ data }: { data: PanelResult }) {
  const { t } = useI18n()
  const toast = useToast()
  const [filter, setFilter] = useState('')
  const tsIdx = data.columns.indexOf('ts')
  const lvlIdx = data.columns.indexOf('level')
  const msgIdx = data.columns.indexOf('message')
  const q = filter.trim().toLowerCase()
  const rows = q
    ? data.rows.filter((row) =>
        [msgIdx >= 0 ? row[msgIdx] : '', lvlIdx >= 0 ? row[lvlIdx] : '']
          .join(' ')
          .toLowerCase()
          .includes(q),
      )
    : data.rows
  return (
    <div className="viz-log-wrap">
      {data.rows.length > 5 && (
        <input
          type="search"
          className="lm-input viz-log-search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t('vw_dashLogFilterPlaceholder')}
          aria-label={t('vw_dashLogFilterAria')}
        />
      )}
      <ol className="dashboard-log">
        {rows.map((row, i) => {
          const level = lvlIdx >= 0 ? cell(row[lvlIdx]) : ''
          const tone = /err|crit|fatal/i.test(level)
            ? 'bad'
            : /warn/i.test(level)
              ? 'warn'
              : /info/i.test(level)
                ? 'info'
                : undefined
          const message = String(msgIdx >= 0 ? row[msgIdx] : '')
          return (
            <li key={i}>
              <time>{formatSafeTime(tsIdx >= 0 ? row[tsIdx] : null)}</time>
              {lvlIdx >= 0 && (
                <span className="soft-label viz-log-lvl" data-tone={tone}>
                  {level}
                </span>
              )}
              <pre>{message}</pre>
              <button
                type="button"
                className="viz-log-copy"
                title={t('vw_dashLogCopyTitle')}
                aria-label={t('vw_dashLogCopyAria')}
                onClick={() => void copyText(message).then((ok) => ok && toast.info(t('vw_dashLogCopied')))}
              >
                {t('copy')}
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function cell(value: unknown) {
  return value == null ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value)
}
function Contents({
  panel,
  data,
  period,
}: {
  panel: DashboardPanelDefinition
  data: PanelResult
  period?: { from: number; to: number }
}) {
  const index = (column: string) => data.columns.indexOf(column)
  const get = (row: unknown[], column: string) => row[index(column)]
  const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null)
  const limits = { unit: panel.unit, warn: panel.warn, critical: panel.critical }
  const labelled = () =>
    data.rows.map((row): [string, number | null] => [String(get(row, 'label')), number(get(row, 'value'))])
  switch (panel.type) {
    case 'stat':
      return <Stat value={get(data.rows[0], 'value')} {...limits} />
    case 'sla':
      return <SLAWidget value={get(data.rows[0], 'value')} target={panel.warn ?? 99.9} />
    case 'heatmap':
      return (
        <Heatmap
          label={panel.title}
          unit={panel.unit}
          points={data.rows.map((row): [number, number | null] => [
            get(row, 'ts') as number,
            number(get(row, 'value')),
          ])}
        />
      )
    case 'uptime_bar':
      return (
        <UptimeBar
          rows={data.rows.map((row): [number, string, string] => [
            get(row, 'ts') as number,
            String(get(row, 'label')),
            String(get(row, 'state')),
          ])}
        />
      )
    case 'markdown': {
      const col =
        index('markdown') >= 0
          ? index('markdown')
          : index('content') >= 0
            ? index('content')
            : index('text') >= 0
              ? index('text')
              : 0
      const md = data.rows.map((row) => cell(row[col])).join('\n\n')
      return (
        <div className="viz-markdown">
          <ReactMarkdown>{md}</ReactMarkdown>
        </div>
      )
    }
    case 'gauge':
      return <Gauge value={get(data.rows[0], 'value')} max={panel.max} label={panel.title} {...limits} />
    case 'trend':
      return (
        <Trend
          label={panel.title}
          points={data.rows
            .map((row): [number, number | null] => [get(row, 'ts') as number, number(get(row, 'value'))])
            .sort((a, b) => a[0] - b[0])}
          {...limits}
        />
      )
    case 'line':
    case 'area': {
      const groups = new Map<string, ChartSeries>()
      for (const row of data.rows) {
        const name =
          index('series') < 0 || get(row, 'series') == null ? panel.title : String(get(row, 'series'))
        if (!groups.has(name)) groups.set(name, { name, data: [] })
        groups.get(name)!.data.push([get(row, 'ts') as number, get(row, 'value') as number | null])
      }
      for (const group of groups.values()) group.data.sort((a, b) => a[0] - b[0])
      return (
        <Chart
          title={panel.title}
          series={[...groups.values()]}
          period={period}
          unit={chartUnit(panel.unit)}
          area={panel.type === 'area'}
        />
      )
    }
    case 'bar':
      return (
        <DashboardBar
          title={panel.title}
          labels={data.rows.map((row) => String(get(row, 'label')))}
          values={data.rows.map((row) => get(row, 'value') as number | null)}
          unit={panel.unit}
        />
      )
    case 'toplist':
      return <TopList rows={labelled()} {...limits} />
    case 'pie':
      return <Donut rows={labelled()} unit={panel.unit} label={panel.title} />
    case 'timeline':
      return (
        <Timeline
          rows={data.rows.map((row): [number, string, string] => [
            get(row, 'ts') as number,
            String(get(row, 'label')),
            String(get(row, 'state')),
          ])}
          period={period}
        />
      )
    case 'status_grid':
      return (
        <div className="dashboard-status-grid">
          {data.rows.map((row, i) => (
            <div className="dashboard-status" key={i} data-state={String(get(row, 'state'))}>
              <strong title={String(get(row, 'label'))}>{String(get(row, 'label'))}</strong>
              <Badge state={String(get(row, 'state'))} />
            </div>
          ))}
        </div>
      )
    case 'alerts':
      return (
        <ul className="dashboard-alerts">
          {data.rows.map((row, i) => (
            <li key={i}>
              <div className="inline">
                <Badge state={String(get(row, 'severity'))} />
                <Badge state={String(get(row, 'state'))} />
              </div>
              <p>{String(get(row, 'summary'))}</p>
              {index('started_at') >= 0 &&
                typeof get(row, 'started_at') === 'number' &&
                Number.isFinite(new Date(get(row, 'started_at') as number).getTime()) && (
                  <small className="muted">
                    {new Date(get(row, 'started_at') as number).toLocaleString()}
                  </small>
                )}
            </li>
          ))}
        </ul>
      )
    case 'log':
      return <LogPanel data={data} />
  }
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            {data.columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row, i) => (
            <tr key={i}>
              {row.map((value, j) => (
                <td key={j}>{cell(value)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
