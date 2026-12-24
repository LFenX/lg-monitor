/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

const EDGE_HIT_PX = 16
const ACTIVE_HOLD_MS = 650

function isScrollableAxis(overflow: string): boolean {
  return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay'
}

/**
 * Scrollbars stay invisible at rest across the entire app and reveal only when
 * the user hovers near a scrollable container's edge or actively scrolls it.
 */
export function initScrollbars(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {}
  }

  let hotEl: HTMLElement | null = null
  const activeTimers = new WeakMap<HTMLElement, number>()
  let overflowCache = new WeakMap<HTMLElement, { x: boolean; y: boolean }>()
  let rafId = 0
  let pendingEvent: PointerEvent | null = null

  const getScrollableAxes = (el: HTMLElement): { x: boolean; y: boolean } => {
    const cached = overflowCache.get(el)
    if (cached) return cached
    const style = window.getComputedStyle(el)
    const entry = { x: isScrollableAxis(style.overflowX), y: isScrollableAxis(style.overflowY) }
    overflowCache.set(el, entry)
    return entry
  }

  const onResize = () => {
    overflowCache = new WeakMap<HTMLElement, { x: boolean; y: boolean }>()
  }

  const clearHot = () => {
    if (hotEl) {
      if (hotEl.dataset.sbHot !== undefined) delete hotEl.dataset.sbHot
      hotEl = null
    }
  }

  const findHotContainer = (target: EventTarget | null, x: number, y: number): HTMLElement | null => {
    let node: Node | null = target instanceof Node ? target : null
    while (node && node !== document) {
      if (node instanceof HTMLElement) {
        const cached = overflowCache.get(node)
        if (cached && !cached.x && !cached.y) {
          node = node.parentNode
          continue
        }
        const canV = node.scrollHeight > node.clientHeight + 1
        const canH = node.scrollWidth > node.clientWidth + 1
        if (canV || canH) {
          const axes = cached ?? getScrollableAxes(node)
          const scrollV = canV && axes.y
          const scrollH = canH && axes.x
          if (scrollV || scrollH) {
            const rect = node.getBoundingClientRect()
            const nearRight = scrollV && x >= rect.right - EDGE_HIT_PX && x <= rect.right + 2
            const nearBottom = scrollH && y >= rect.bottom - EDGE_HIT_PX && y <= rect.bottom + 2
            if (nearRight || nearBottom) {
              return node
            }
          }
        }
      }
      node = node.parentNode
    }
    return null
  }

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return
    pendingEvent = e
    if (rafId) return
    rafId = window.requestAnimationFrame(() => {
      rafId = 0
      const ev = pendingEvent
      pendingEvent = null
      if (!ev) return
      const next = findHotContainer(ev.target, ev.clientX, ev.clientY)
      if (next !== hotEl) {
        clearHot()
        if (next) {
          if (next.dataset.sbHot !== '1') next.dataset.sbHot = '1'
          hotEl = next
        }
      }
    })
  }

  const onScroll = (e: Event) => {
    const raw = e.target
    const el = raw === document ? document.documentElement : raw instanceof HTMLElement ? raw : null
    if (!el) return
    if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) return
    if (el.dataset.sbActive !== '1') el.dataset.sbActive = '1'
    const prev = activeTimers.get(el)
    if (prev) window.clearTimeout(prev)
    activeTimers.set(
      el,
      window.setTimeout(() => {
        if (el.dataset.sbActive !== undefined) delete el.dataset.sbActive
        activeTimers.delete(el)
      }, ACTIVE_HOLD_MS),
    )
  }

  document.addEventListener('pointermove', onPointerMove, { passive: true })
  document.addEventListener('pointerleave', clearHot, { passive: true })
  window.addEventListener('blur', clearHot, { passive: true })
  window.addEventListener('resize', onResize, { passive: true })
  document.addEventListener('scroll', onScroll, { capture: true, passive: true })

  return () => {
    if (rafId) window.cancelAnimationFrame(rafId)
    clearHot()
    document.removeEventListener('pointermove', onPointerMove)
    document.removeEventListener('pointerleave', clearHot)
    window.removeEventListener('blur', clearHot)
    window.removeEventListener('resize', onResize)
    document.removeEventListener('scroll', onScroll, { capture: true })
  }
}

export function scrollMainToTop(): void {
  window.scrollTo?.({ top: 0 })
  const main = document.querySelector<HTMLElement>('.lm-main')
  if (main) {
    if (typeof main.scrollTo === 'function') main.scrollTo({ top: 0 })
    else main.scrollTop = 0
  }
}
