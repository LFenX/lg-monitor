/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect } from 'react'
import { BohemiaMark } from './bohemia'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import type { PageActivity } from './assistant-signals'

/*
 * Viewport-locked AI manipulation aura rendered over `.lm-main` whenever Bohemia is
 * inspecting, modifying, or finishing updates to the currently viewed page.
 * Strictly pointer-events: none so scrolling and clicking the page stay 100% unobstructed.
 */
export function PageAura({
  activity,
  hidden,
}: {
  activity: PageActivity
  hidden?: boolean
}) {
  const { lang } = useI18n()
  const en = lang === 'en'
  const active = !hidden && activity.phase !== 'idle'

  // Briefly pulse-highlight any service/board item inside #main-content that Bohemia just modified.
  useEffect(() => {
    if (hidden || !activity.touchedHrefs.length) return
    const main = document.getElementById('main-content')
    if (!main) return
    const matched: HTMLElement[] = []
    for (const href of activity.touchedHrefs) {
      if (!href) continue
      const links = main.querySelectorAll<HTMLAnchorElement>(`a[href="${CSS.escape ? CSS.escape(href) : href}"]`)
      links.forEach((link) => {
        const host =
          (link.closest('.lm-srv-row, .lm-srv-card, .lm-card, tr, li') as HTMLElement | null) || link
        host.classList.add('lm-ai-touched')
        matched.push(host)
      })
    }
    if (!matched.length) return
    const timer = window.setTimeout(() => {
      matched.forEach((el) => el.classList.remove('lm-ai-touched'))
    }, 2400)
    return () => {
      window.clearTimeout(timer)
      matched.forEach((el) => el.classList.remove('lm-ai-touched'))
    }
  }, [activity.mutationSeq, activity.touchedHrefs, hidden])

  if (!active) return null

  const label =
    activity.label ||
    (activity.phase === 'completed'
      ? en
        ? 'Bohemia updated this page'
        : '波西米亚已完成当前页面更新'
      : activity.phase === 'modifying'
        ? en
          ? 'Bohemia is updating this page…'
          : '波西米亚正在优化当前页面…'
        : en
          ? 'Bohemia is inspecting this page…'
          : '波西米亚正在审视当前页面…')

  return (
    <div
      className="lm-ai-aura-host"
      data-phase={activity.phase}
      aria-live="polite"
      aria-label={label}
    >
      <div className="lm-ai-aura-frame">
        <div className="lm-ai-aura-bloom" aria-hidden="true" />
        <div className="lm-ai-aura-ring" aria-hidden="true" />
        <div className="lm-ai-aura-corners" aria-hidden="true" />
        {activity.phase === 'modifying' && <div className="lm-ai-aura-scan" aria-hidden="true" />}
        <div className="lm-ai-aura-pill" role="status">
          <span className="lm-ai-aura-pill-ic" aria-hidden="true">
            {activity.phase === 'completed' ? (
              <Glyph name="check" size={14} />
            ) : (
              <BohemiaMark size={16} think />
            )}
          </span>
          <span className="lm-ai-aura-pill-text">{label}</span>
          {activity.phase !== 'completed' && <i className="lm-ai-aura-pill-dot" aria-hidden="true" />}
        </div>
      </div>
    </div>
  )
}
