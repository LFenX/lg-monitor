/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { memo } from 'react'
import { isAndroidApp, triggerAndroidHaptic } from './android'
import { useAssistantIndicator } from './assistant-signals'
import { BohemiaMark } from './bohemia'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'

export type MobileBottomNavProps = {
  hash: string
  boardsHref: string
  boardsActive: boolean
  devicesHref?: string
  devicesActive?: boolean
  alertsCount: number
  guest: boolean
  assistantOpen: boolean
  onToggleAssistant: () => void
}

/**
 * Native-grade frosted bottom navigation bar shown exclusively inside the Android app
 * on portrait/compact viewports, giving one-thumb access to Boards, Alerts, Bohemia,
 * Devices, and Settings while staying hidden when the virtual keyboard or fullscreen page is open.
 */
export const MobileBottomNav = memo(function MobileBottomNav({
  hash,
  boardsHref,
  boardsActive,
  devicesHref = '#/devices',
  devicesActive = false,
  alertsCount,
  guest,
  assistantOpen,
  onToggleAssistant,
}: MobileBottomNavProps) {
  const { lang, t } = useI18n()
  const ai = useAssistantIndicator()
  if (!isAndroidApp()) return null

  const clean = (hash || '#/').split('?')[0] || '#/'
  const isAlerts = clean === '#/alerts' || clean.startsWith('#/alerts/')
  const isDevices = devicesActive || clean === '#/devices' || clean.startsWith('#/devices/')
  const isSettings = clean === '#/settings' || clean.startsWith('#/settings/')
  const isAssistant = clean === '#/assistant' || assistantOpen
  const isBoard = boardsActive && !isAlerts && !isDevices && !isSettings && !isAssistant
  const en = lang === 'en'

  return (
    <nav
      className="lm-android-tabbar"
      aria-label={en ? 'Primary navigation' : '底部导航'}
    >
      <a
        href={boardsHref}
        className="lm-atab"
        aria-current={isBoard ? 'page' : undefined}
        onClick={() => triggerAndroidHaptic('tap')}
      >
        <span className="lm-atab-icon">
          <Glyph name="board" size={20} />
        </span>
        <span className="lm-atab-label">{t('boards')}</span>
      </a>

      <a
        href="#/alerts"
        className="lm-atab"
        aria-current={isAlerts && !isAssistant ? 'page' : undefined}
        onClick={() => triggerAndroidHaptic('tap')}
      >
        <span className="lm-atab-icon">
          <Glyph name="bell" size={20} />
          {alertsCount > 0 && (
            <span className="lm-atab-badge" aria-label={en ? `${alertsCount} active alerts` : `${alertsCount} 条告警`}>
              {alertsCount > 99 ? '99+' : alertsCount}
            </span>
          )}
        </span>
        <span className="lm-atab-label">{t('alerts')}</span>
      </a>

      <button
        type="button"
        className="lm-atab"
        aria-pressed={isAssistant}
        data-active={isAssistant ? 'true' : undefined}
        onClick={() => {
          triggerAndroidHaptic('tap')
          onToggleAssistant()
        }}
      >
        <span className="lm-atab-icon">
          <BohemiaMark size={21} think={ai.busy} />
          {ai.pendingApprovalCount > 0 ? (
            <i className="lm-atab-dot is-warn" aria-hidden="true" />
          ) : ai.busy ? (
            <i className="lm-atab-dot is-busy" aria-hidden="true" />
          ) : null}
        </span>
        <span className="lm-atab-label">{t('bohemia')}</span>
      </button>

      {!guest && (
        <a
          href={devicesHref}
          className="lm-atab"
          aria-current={isDevices && !isAssistant ? 'page' : undefined}
          onClick={() => triggerAndroidHaptic('tap')}
        >
          <span className="lm-atab-icon">
            <Glyph name="computer" size={20} />
          </span>
          <span className="lm-atab-label">{t('devicesNav')}</span>
        </a>
      )}

      {!guest && (
        <a
          href="#/settings/general"
          className="lm-atab"
          aria-current={isSettings && !isAssistant ? 'page' : undefined}
          onClick={() => triggerAndroidHaptic('tap')}
        >
          <span className="lm-atab-icon">
            <Glyph name="settings" size={20} />
          </span>
          <span className="lm-atab-label">{t('settings')}</span>
        </a>
      )}
    </nav>
  )
})
