/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomInsideComponent,
  AriaComponent,
} from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { useApp } from './state'
import { Empty } from './ui'
import { bytes } from './model'

echarts.use([
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomInsideComponent,
  AriaComponent,
  SVGRenderer,
])

export type Tokens = { series: string[]; text: string; muted: string; border: string; surface: string }

/* ECharts writes literal colors, so the CSS theme of the surrounding page is read once per mount. */
export function tokens(element: Element | null): Tokens {
  const style = element ? getComputedStyle(element) : null
  const read = (name: string, fallback: string) => style?.getPropertyValue(name).trim() || fallback
  return {
    series: [
      read('--c1', read('--primary', '#8c9bff')),
      read('--c2', read('--accent', '#4fe0c8')),
      read('--c3', '#ffb86b'),
      read('--c4', '#ff7eb6'),
      read('--c5', '#7fd4ff'),
    ],
    text: read('--text', '#e9edf7'),
    muted: read('--muted', '#8a96b2'),
    border: read('--border', '#1f2740'),
    surface: read('--surface', '#111625'),
  }
}

function fade(color: string, alphaHex: string) {
  const value = color.trim()
  const alpha = Math.max(0, Math.min(1, parseInt(alphaHex, 16) / 255))
  if (/^#[0-9a-f]{6}$/i.test(value)) return value + alphaHex
  if (/^#[0-9a-f]{8}$/i.test(value)) return value.slice(0, 7) + alphaHex
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const [, r, g, b] = value
    return `#${r}${r}${g}${g}${b}${b}${alphaHex}`
  }
  const rgb = value.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i)
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha.toFixed(3)})`
  const hsl = value.match(/^hsla?\(\s*([\d.]+(?:deg|rad|turn)?)\s*[,\s]\s*([\d.]+%)\s*[,\s]\s*([\d.]+%)/i)
  if (hsl) return `hsla(${hsl[1]}, ${hsl[2]}, ${hsl[3]}, ${alpha.toFixed(3)})`
  return value
}

export type ChartSeries = { name: string; data: [number, number | null][] }
export function Chart({
  title,
  series,
  unit = '',
  state = false,
  period,
  area = false,
}: {
  title: string
  series: ChartSeries[]
  unit?: string
  state?: boolean
  period?: { from: number; to: number }
  area?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null),
    { theme } = useApp()
  const instance = useRef<ReturnType<typeof echarts.init> | null>(null)
  const hasData = series.some((item) => item.data.length > 0)
  useEffect(() => {
    if (!ref.current || !hasData) return
    const chart = echarts.init(ref.current, undefined, { renderer: 'svg' })
    instance.current = chart
    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(ref.current)
    const onDblClick = () => {
      chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })
    }
    const zr = chart.getZr?.()
    zr?.on?.('dblclick', onDblClick)
    return () => {
      zr?.off?.('dblclick', onDblClick)
      observer.disconnect()
      chart.dispose()
      instance.current = null
    }
  }, [hasData])
  useEffect(() => {
    const chart = instance.current
    if (!chart) return
    const colors = tokens(ref.current)
    const format = (value: unknown) => {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      if (state) return ['异常', '未知', '正常'][value] ?? '未知'
      return unit.startsWith('bytes')
        ? bytes(value) + (unit.endsWith('/s') ? '/s' : '')
        : (Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1)) + unit
    }
    chart.setOption(
      {
        backgroundColor: 'transparent',
        textStyle: {
          fontFamily: "'Segoe UI Variable Text', 'Microsoft YaHei UI', 'Noto Sans SC', sans-serif",
          color: colors.muted,
        },
        color: colors.series,
        animationDuration: 400,
        aria: { enabled: true, description: title },
        tooltip: {
          trigger: 'axis',
          confine: true,
          renderMode: 'richText',
          valueFormatter: format,
          backgroundColor: colors.surface,
          borderColor: colors.border,
          textStyle: { color: colors.text },
        },
        legend:
          series.length > 1
            ? {
                bottom: 0,
                type: 'scroll',
                icon: 'roundRect',
                itemWidth: 12,
                itemHeight: 4,
                textStyle: { color: colors.muted },
              }
            : { show: false },
        grid: { left: 6, right: 14, top: 14, bottom: series.length > 1 ? 34 : 8, containLabel: true },
        xAxis: {
          type: 'time',
          min: period?.from,
          max: period?.to,
          axisLine: { lineStyle: { color: colors.border } },
          axisTick: { show: false },
          axisLabel: { hideOverlap: true, color: colors.muted },
          splitLine: { show: false },
        },
        yAxis: {
          type: 'value',
          min: state || unit === '%' ? 0 : undefined,
          max: state ? 2 : unit === '%' ? 100 : undefined,
          minInterval: state ? 1 : undefined,
          axisLabel: { formatter: format, color: colors.muted },
          splitLine: { lineStyle: { color: colors.border, type: 'dashed' } },
        },
        dataZoom: [{ type: 'inside', filterMode: 'none', zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false }],
        series: series.map((item, index) => {
          const color = colors.series[index % colors.series.length]
          return {
            ...item,
            id: `${index}:${item.name}`,
            type: 'line',
            step: state ? 'end' : false,
            smooth: !state,
            showSymbol: item.data.length < 3,
            connectNulls: false,
            lineStyle: { width: 2 },
            areaStyle:
              area || state
                ? {
                    opacity: state ? 0.12 : 1,
                    color: state
                      ? color
                      : new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                          { offset: 0, color: fade(color, '55') },
                          { offset: 1, color: fade(color, '00') },
                        ]),
                  }
                : { opacity: 0.04 },
          }
        }),
      },
      { replaceMerge: ['series'] },
    )
  }, [series, theme, hasData, title, unit, state, period?.from, period?.to, area])
  return hasData ? (
    <div ref={ref} className="chart" role="img" aria-label={title} />
  ) : (
    <Empty title="这段时间暂无数据">采集到数据后，曲线会自动更新。</Empty>
  )
}
