/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { act, fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Chart, downsampleSeries, findNearestIndex, findNearestPoint } from './Chart'
import { I18nProvider } from './i18n'

vi.mock('./state', () => ({
  useApp: () => ({ theme: 'light' as const }),
  useAppEnv: () => ({ theme: 'light' as const }),
}))

describe('Chart downsampling, binary search, hover isolation, and viewport deferral', () => {
  it('downsamples dense time series while preserving first/last endpoints and extreme spikes', () => {
    const small = Array.from({ length: 50 }, (_, i) => [i * 1000, i] as [number, number])
    expect(downsampleSeries(small, 200, (p) => p[1])).toBe(small)

    const dense: [number, number][] = Array.from({ length: 2000 }, (_, i) => [i * 1000, 50 + (i % 5)])
    // Inject a single-sample latency spike and a single-sample dip inside the middle.
    dense[777] = [777 * 1000, 999]
    dense[1234] = [1234 * 1000, 0]

    const sampled = downsampleSeries(dense, 240, (p) => p[1])
    expect(sampled.length).toBeLessThanOrEqual(240)
    expect(sampled[0]).toEqual(dense[0])
    expect(sampled[sampled.length - 1]).toEqual(dense[dense.length - 1])
    expect(sampled.some((p) => p[0] === 777 * 1000 && p[1] === 999)).toBe(true)
    expect(sampled.some((p) => p[0] === 1234 * 1000 && p[1] === 0)).toBe(true)
    // Output timestamps remain monotonically increasing.
    for (let i = 1; i < sampled.length; i++) {
      expect(sampled[i][0]).toBeGreaterThan(sampled[i - 1][0])
    }
  })

  it('finds nearest timestamps via O(log N) binary search cleanly', () => {
    const data: [number, number | null][] = [
      [1000, 10],
      [2000, 20],
      [3000, null],
      [4000, 40],
      [5000, 50],
    ]
    expect(findNearestIndex([], 1000, (p: [number, number]) => p[0])).toBe(-1)
    expect(findNearestIndex(data, 500, (p) => p[0])).toBe(0)
    expect(findNearestIndex(data, 9000, (p) => p[0])).toBe(4)
    expect(findNearestIndex(data, 1400, (p) => p[0])).toBe(0)
    expect(findNearestIndex(data, 1600, (p) => p[0])).toBe(1)

    expect(findNearestPoint(data, 1900)).toEqual([2000, 20])
    expect(findNearestPoint(data, 3050)).toBeNull()
    expect(findNearestPoint(data, 4490)).toEqual([4000, 40])
  })

  it('isolates hover crosshair from static SVG paths and caches bounding rect across pointermoves', () => {
    const rafQueue: FrameRequestCallback[] = []
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const flushRaf = () => {
      while (rafQueue.length > 0) rafQueue.shift()?.(performance.now())
    }

    try {
      const base = 1_700_000_000_000
      const data: [number, number | null][] = Array.from({ length: 1200 }, (_, i) => [
        base + i * 1000,
        20 + (i % 30),
      ])
      const { container } = render(
        <I18nProvider>
          <Chart title="CPU" series={[{ name: 'cpu', data }]} unit="%" />
        </I18nProvider>,
      )

      const svg = container.querySelector('svg') as SVGSVGElement
      expect(svg).toBeTruthy()
      const linePath = container.querySelector('path[fill="none"]') as SVGPathElement
      expect(linePath).toBeTruthy()
      const initialD = linePath.getAttribute('d')!
      // Downsampled cubic commands must stay well below the 1,200 raw sample count.
      expect((initialD.match(/C/g) || []).length).toBeLessThan(950)

      const rectSpy = vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 640,
        bottom: 240,
        width: 640,
        height: 240,
        toJSON: () => ({}),
      } as DOMRect)

      act(() => {
        fireEvent.pointerEnter(svg, { clientX: 120 })
        // 4 rapid pointermove events coalesce into a single rAF frame and reuse the cached rect.
        fireEvent.pointerMove(svg, { clientX: 180 })
        fireEvent.pointerMove(svg, { clientX: 240 })
        fireEvent.pointerMove(svg, { clientX: 300 })
        fireEvent.pointerMove(svg, { clientX: 360 })
      })
      expect(rafQueue).toHaveLength(1)
      expect(rectSpy).toHaveBeenCalledTimes(1)

      act(() => flushRaf())
      // Hover crosshair & dot appeared, while the static line <path> element and its `d` string were untouched.
      expect(container.querySelectorAll('circle').length).toBeGreaterThan(0)
      const afterPath = container.querySelector('path[fill="none"]') as SVGPathElement
      expect(afterPath).toBe(linePath)
      expect(afterPath.getAttribute('d')).toBe(initialD)
      expect(rectSpy).toHaveBeenCalledTimes(1)
    } finally {
      rafSpy.mockRestore()
      cancelSpy.mockRestore()
    }
  })

  it('defers heavy SVG path rendering via IntersectionObserver until near the viewport', () => {
    const origIO = globalThis.IntersectionObserver
    let ioCallback: IntersectionObserverCallback | null = null
    globalThis.IntersectionObserver = class MockIO {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return []
      }
      root = null
      rootMargin = '200px'
      thresholds = [0]
    } as unknown as typeof IntersectionObserver

    try {
      const data: [number, number | null][] = [
        [1000, 10],
        [2000, 25],
        [3000, 15],
      ]
      const { container } = render(
        <I18nProvider>
          <Chart title="Deferred" series={[{ name: 's', data }]} />
        </I18nProvider>,
      )

      // Off-screen: no heavy series paths rendered yet.
      expect(container.querySelector('path[fill="none"]')).toBeNull()

      act(() => {
        ioCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
      })
      expect(container.querySelector('path[fill="none"]')).not.toBeNull()
    } finally {
      globalThis.IntersectionObserver = origIO
    }
  })
})
