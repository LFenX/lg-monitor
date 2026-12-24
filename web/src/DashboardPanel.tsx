/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { UIEvent } from 'react'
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

const VIRTUAL_THRESHOLD = 100
const LOG_ROW_HEIGHT = 34
const LOG_VIEWPORT_HEIGHT = 460
const TABLE_ROW_HEIGHT = 36
const TABLE_VIEWPORT_HEIGHT = 480
const WINDOW_OVERSCAN = 12

function computeWindowSlice(
  total: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
): { start: number; end: number; topPad: number; bottomPad: number } {
  const visibleCount = Math.ceil(viewportHeight / rowHeight)
  const maxStart = Math.max(0, total - visibleCount)
  const start = Math.max(0, Math.min(maxStart, Math.floor(scrollTop / rowHeight) - WINDOW_OVERSCAN))
  const end = Math.min(total, start + visibleCount + WINDOW_OVERSCAN * 2)
  return {
    start,
    end,
    topPad: start * rowHeight,
    bottomPad: Math.max(0, (total - end) * rowHeight),
  }
}

function LogPanel({ data }: { data: PanelResult }) {
  const { t } = useI18n()
  const toast = useToast()
  const [filter, setFilter] = useState('')
  const deferredFilter = useDeferredValue(filter)
  const [scrollTop, setScrollTop] = useState(0)
  const rafRef = useRef(0)
  const pendingScrollTopRef = useRef(0)
  const listRef = useRef<HTMLOListElement | null>(null)
  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    },
    [],
  )
  useEffect(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
    pendingScrollTopRef.current = 0
    if (listRef.current) listRef.current.scrollTop = 0
    setScrollTop(0)
  }, [filter])
  const tsIdx = useMemo(() => data.columns.indexOf('ts'), [data.columns])
  const lvlIdx = useMemo(() => data.columns.indexOf('level'), [data.columns])
  const msgIdx = useMemo(() => data.columns.indexOf('message'), [data.columns])
  const rows = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase()
    if (!q) return data.rows
    return data.rows.filter((row) => {
      const msg = msgIdx >= 0 ? String(row[msgIdx] ?? '') : ''
      const lvl = lvlIdx >= 0 ? String(row[lvlIdx] ?? '') : ''
      return (msg + ' ' + lvl).toLowerCase().includes(q)
    })
  }, [data.rows, deferredFilter, msgIdx, lvlIdx])

  const virtualized = rows.length > VIRTUAL_THRESHOLD
  const win = virtualized ? computeWindowSlice(rows.length, scrollTop, LOG_VIEWPORT_HEIGHT, LOG_ROW_HEIGHT) : null
  const renderedRows = win ? rows.slice(win.start, win.end) : rows
  const offset = win ? win.start : 0

  const onScroll = useCallback((e: UIEvent<HTMLOListElement>) => {
    pendingScrollTopRef.current = e.currentTarget.scrollTop
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      setScrollTop(pendingScrollTopRef.current)
    })
  }, [])

  return (
    <div className="viz-log-wrap">
      {data.rows.length > 5 && (
        <input
          type="search"
          className="lm-input viz-log-search"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value)
          }}
          placeholder={t('vw_dashLogFilterPlaceholder')}
          aria-label={t('vw_dashLogFilterAria')}
        />
      )}
      <ol
        ref={listRef}
        className="dashboard-log"
        data-virtualized={virtualized ? '1' : undefined}
        style={virtualized ? { maxHeight: LOG_VIEWPORT_HEIGHT, overflowY: 'auto' } : undefined}
        onScroll={virtualized ? onScroll : undefined}
      >
        {win && win.topPad > 0 && (
          <li aria-hidden="true" style={{ height: win.topPad, padding: 0, margin: 0, border: 0 }} />
        )}
        {renderedRows.map((row, localIdx) => {
          const i = offset + localIdx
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
        {win && win.bottomPad > 0 && (
          <li aria-hidden="true" style={{ height: win.bottomPad, padding: 0, margin: 0, border: 0 }} />
        )}
      </ol>
    </div>
  )
}

function SqlTablePanel({ data }: { data: PanelResult }) {
  const [scrollTop, setScrollTop] = useState(0)
  const rafRef = useRef(0)
  const pendingScrollTopRef = useRef(0)
  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    },
    [],
  )
  const virtualized = data.rows.length > VIRTUAL_THRESHOLD
  const win = virtualized
    ? computeWindowSlice(data.rows.length, scrollTop, TABLE_VIEWPORT_HEIGHT, TABLE_ROW_HEIGHT)
    : null
  const renderedRows = win ? data.rows.slice(win.start, win.end) : data.rows
  const offset = win ? win.start : 0
  const onScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    pendingScrollTopRef.current = e.currentTarget.scrollTop
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      setScrollTop(pendingScrollTopRef.current)
    })
  }, [])
  return (
    <div
      className="table-scroll"
      data-virtualized={virtualized ? '1' : undefined}
      style={virtualized ? { maxHeight: TABLE_VIEWPORT_HEIGHT, overflowY: 'auto' } : undefined}
      onScroll={virtualized ? onScroll : undefined}
    >
      <table>
        <thead>
          <tr>
            {data.columns.map((column) => (
              <th key={column}>{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {win && win.topPad > 0 && (
            <tr aria-hidden="true">
              <td colSpan={Math.max(1, data.columns.length)} style={{ height: win.topPad, padding: 0, border: 0 }} />
            </tr>
          )}
          {renderedRows.map((row, localIdx) => {
            const i = offset + localIdx
            return (
              <tr key={i}>
                {row.map((value, j) => (
                  <td key={j}>{cell(value)}</td>
                ))}
              </tr>
            )
          })}
          {win && win.bottomPad > 0 && (
            <tr aria-hidden="true">
              <td
                colSpan={Math.max(1, data.columns.length)}
                style={{ height: win.bottomPad, padding: 0, border: 0 }}
              />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

function cell(value: unknown) {
  return value == null ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value)
}
function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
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
  // Precompute all column positions once per query result instead of calling columns.indexOf() inside row loops.
  const cols = useMemo(() => {
    const idx = (name: string) => data.columns.indexOf(name)
    return {
      ts: idx('ts'),
      value: idx('value'),
      label: idx('label'),
      state: idx('state'),
      series: idx('series'),
      severity: idx('severity'),
      summary: idx('summary'),
      startedAt: idx('started_at'),
      markdown: idx('markdown'),
      content: idx('content'),
      text: idx('text'),
    }
  }, [data.columns])
  const limits = { unit: panel.unit, warn: panel.warn, critical: panel.critical }

  const labelledRows = useMemo((): [string, number | null][] => {
    if (panel.type !== 'toplist' && panel.type !== 'pie') return []
    return data.rows.map((row): [string, number | null] => [
      String(cols.label >= 0 ? row[cols.label] : undefined),
      numberOrNull(cols.value >= 0 ? row[cols.value] : undefined),
    ])
  }, [panel.type, data.rows, cols.label, cols.value])

  const tsValuePoints = useMemo((): [number, number | null][] => {
    if (panel.type !== 'heatmap' && panel.type !== 'trend') return []
    const pts = data.rows.map((row): [number, number | null] => [
      (cols.ts >= 0 ? row[cols.ts] : undefined) as number,
      numberOrNull(cols.value >= 0 ? row[cols.value] : undefined),
    ])
    if (panel.type === 'trend') pts.sort((a, b) => a[0] - b[0])
    return pts
  }, [panel.type, data.rows, cols.ts, cols.value])

  const tsLabelStateRows = useMemo((): [number, string, string][] => {
    if (panel.type !== 'uptime_bar' && panel.type !== 'timeline') return []
    return data.rows.map((row): [number, string, string] => [
      (cols.ts >= 0 ? row[cols.ts] : undefined) as number,
      String(cols.label >= 0 ? row[cols.label] : undefined),
      String(cols.state >= 0 ? row[cols.state] : undefined),
    ])
  }, [panel.type, data.rows, cols.ts, cols.label, cols.state])

  const lineSeries = useMemo((): ChartSeries[] => {
    if (panel.type !== 'line' && panel.type !== 'area') return []
    const groups = new Map<string, ChartSeries>()
    for (const row of data.rows) {
      const rawName = cols.series >= 0 ? row[cols.series] : null
      const name = rawName == null ? panel.title : String(rawName)
      let group = groups.get(name)
      if (!group) {
        group = { name, data: [] }
        groups.set(name, group)
      }
      group.data.push([
        (cols.ts >= 0 ? row[cols.ts] : undefined) as number,
        (cols.value >= 0 ? row[cols.value] : undefined) as number | null,
      ])
    }
    for (const group of groups.values()) group.data.sort((a, b) => a[0] - b[0])
    return [...groups.values()]
  }, [panel.type, panel.title, data.rows, cols.series, cols.ts, cols.value])

  const barData = useMemo(() => {
    if (panel.type !== 'bar') return null
    const labels: string[] = new Array(data.rows.length)
    const values: (number | null)[] = new Array(data.rows.length)
    for (let i = 0; i < data.rows.length; i++) {
      const row = data.rows[i]
      labels[i] = String(cols.label >= 0 ? row[cols.label] : undefined)
      values[i] = (cols.value >= 0 ? row[cols.value] : undefined) as number | null
    }
    return { labels, values }
  }, [panel.type, data.rows, cols.label, cols.value])

  const markdownText = useMemo(() => {
    if (panel.type !== 'markdown') return ''
    const col = cols.markdown >= 0 ? cols.markdown : cols.content >= 0 ? cols.content : cols.text >= 0 ? cols.text : 0
    return data.rows.map((row) => cell(row[col])).join('\n\n')
  }, [panel.type, data.rows, cols.markdown, cols.content, cols.text])

  switch (panel.type) {
    case 'stat':
      return <Stat value={cols.value >= 0 ? data.rows[0][cols.value] : undefined} {...limits} />
    case 'sla':
      return <SLAWidget value={cols.value >= 0 ? data.rows[0][cols.value] : undefined} target={panel.warn ?? 99.9} />
    case 'heatmap':
      return <Heatmap label={panel.title} unit={panel.unit} points={tsValuePoints} />
    case 'uptime_bar':
      return <UptimeBar rows={tsLabelStateRows} />
    case 'markdown':
      return (
        <div className="viz-markdown">
          <ReactMarkdown>{markdownText}</ReactMarkdown>
        </div>
      )
    case 'gauge':
      return (
        <Gauge
          value={cols.value >= 0 ? data.rows[0][cols.value] : undefined}
          max={panel.max}
          label={panel.title}
          {...limits}
        />
      )
    case 'trend':
      return <Trend label={panel.title} points={tsValuePoints} {...limits} />
    case 'line':
    case 'area':
      return (
        <Chart
          title={panel.title}
          series={lineSeries}
          period={period}
          unit={chartUnit(panel.unit)}
          area={panel.type === 'area'}
        />
      )
    case 'bar':
      return (
        <DashboardBar
          title={panel.title}
          labels={barData?.labels || []}
          values={barData?.values || []}
          unit={panel.unit}
        />
      )
    case 'toplist':
      return <TopList rows={labelledRows} {...limits} />
    case 'pie':
      return <Donut rows={labelledRows} unit={panel.unit} label={panel.title} />
    case 'timeline':
      return <Timeline rows={tsLabelStateRows} period={period} />
    case 'status_grid':
      return (
        <div className="dashboard-status-grid">
          {data.rows.map((row, i) => {
            const label = String(cols.label >= 0 ? row[cols.label] : undefined)
            const st = String(cols.state >= 0 ? row[cols.state] : undefined)
            return (
              <div className="dashboard-status" key={i} data-state={st}>
                <strong title={label}>{label}</strong>
                <Badge state={st} />
              </div>
            )
          })}
        </div>
      )
    case 'alerts':
      return (
        <ul className="dashboard-alerts">
          {data.rows.map((row, i) => {
            const started = cols.startedAt >= 0 ? row[cols.startedAt] : undefined
            return (
              <li key={i}>
                <div className="inline">
                  <Badge state={String(cols.severity >= 0 ? row[cols.severity] : undefined)} />
                  <Badge state={String(cols.state >= 0 ? row[cols.state] : undefined)} />
                </div>
                <p>{String(cols.summary >= 0 ? row[cols.summary] : undefined)}</p>
                {typeof started === 'number' && Number.isFinite(new Date(started).getTime()) && (
                  <small className="muted">{new Date(started).toLocaleString()}</small>
                )}
              </li>
            )
          })}
        </ul>
      )
    case 'log':
      return <LogPanel data={data} />
  }
  return <SqlTablePanel data={data} />
}
