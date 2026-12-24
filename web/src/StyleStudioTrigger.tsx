/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import { useI18n } from './i18n'
import {
  APPEARANCE_EVENT,
  OPEN_STUDIO_EVENT,
  countCustomizations,
  openStyleStudio,
  readAppearance,
  resolveAccentPreview,
  resolveButtonPreview,
  type Appearance,
  type StudioTab,
} from './uidiy-theme'

export { OPEN_STUDIO_EVENT, openStyleStudio, type StudioTab }

/**
 * Topbar micro-orb trigger for UIDIY Studio.
 * Shows live 3-color crystal orb reflecting active accent, button, and canvas hues.
 */
export function StyleStudioTrigger({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n()
  const [appearance, setAppearance] = useState<Appearance>(readAppearance)
  const [dark, setDark] = useState(false)

  useEffect(() => {
    const sync = () => {
      setAppearance(readAppearance())
      setDark(document.documentElement.dataset.theme === 'dark')
    }
    sync()
    window.addEventListener(APPEARANCE_EVENT, sync)
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      window.removeEventListener(APPEARANCE_EVENT, sync)
      obs.disconnect()
    }
  }, [])

  const accent = resolveAccentPreview(appearance, dark)
  const btn = resolveButtonPreview(appearance, dark)
  const customCount = countCustomizations(appearance)

  return (
    <button
      type="button"
      className={'lm-uidiy-trigger' + (compact ? ' is-compact' : '') + (customCount > 0 ? ' is-custom' : '')}
      title={t('uidiyTriggerTitle')}
      aria-label={t('uidiyTriggerAria')}
      onClick={() => openStyleStudio()}
    >
      <span
        className="lm-uidiy-orb"
        style={{
          background: `conic-gradient(from 135deg, ${accent.from}, ${accent.to}, ${btn.from}, ${accent.from})`,
        }}
        aria-hidden="true"
      />
      {!compact && <span className="lm-uidiy-label">UIDIY</span>}
      {customCount > 0 && <i className="lm-uidiy-dot" aria-hidden="true" />}
    </button>
  )
}
