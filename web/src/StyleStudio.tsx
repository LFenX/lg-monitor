/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ColorPicker } from './ColorPicker'
import { copyText } from './export'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import type { MessageKey } from './i18n'
import type { Theme, ThemeChoice } from './types'
import {
  UIDIY_ACCENT_KEY,
  UIDIY_AURORA_KEYS,
  UIDIY_BG_KEYS,
  UIDIY_BTN_COLOR_MODE_KEY,
  UIDIY_BUTTON_CAT_KEY,
  UIDIY_BUTTON_KEYS,
  UIDIY_BUTTON_SHAPE_KEY,
  UIDIY_CARD_KEYS,
  UIDIY_CONTROL_KEY,
  UIDIY_DENSITY_KEY,
  UIDIY_ELEVATION_KEY,
  UIDIY_FONT_KEYS,
  UIDIY_INK_KEY,
  UIDIY_INPUT_KEYS,
  UIDIY_INTENSITY_KEY,
  UIDIY_MOOD_KEY,
  UIDIY_MOTION_KEY,
  UIDIY_NAV_KEYS,
  UIDIY_PRESET_KEYS,
  UIDIY_RADIUS_KEY,
  UIDIY_SHELL_KEYS,
  UIDIY_STRIP_KEY,
  UIDIY_SUBPRESET_KEY,
  UIDIY_SWATCH_KEY,
  UIDIY_TABLE_STYLE_KEY,
  UIDIY_TAB_STYLE_KEY,
  UIDIY_TAG_SHAPE_KEY,
  UIDIY_TAG_STYLE_KEY,
  UIDIY_TEXTURE_KEYS,
} from './uidiy-catalog'
import { deriveAccentTokens, deriveHarmonySecondary, readableOnColor } from './uidiy-color'
import {
  ACCENTS,
  APPEARANCE_EVENT,
  BACKGROUNDS,
  BUTTON_COLOR_MODES,
  BUTTON_COLOR_SWATCHES,
  BUTTON_PRESETS,
  BUTTON_SHAPES,
  BUTTON_STYLES,
  BUTTON_STYLE_CATEGORIES,
  CANVAS_AURORAS,
  CANVAS_INTENSITIES,
  CANVAS_TEXTURES,
  CARD_STRIPS,
  CARD_STYLES,
  COLOR_PRESETS,
  COMPONENT_PRESETS,
  CONTROL_STYLES,
  DEFAULT_APPEARANCE,
  DENSITIES,
  ELEVATIONS,
  INK_TONES,
  INPUT_STYLES,
  MAX_SAVED_SCHEMES,
  MOTIONS,
  NAV_STYLES,
  OPEN_STUDIO_EVENT,
  PRESET_MOODS,
  RADII,
  SHELL_STYLES,
  STYLE_PRESETS,
  SYSTEM_FONTS,
  TABLE_STYLES,
  TAB_STYLES,
  TAG_SHAPES,
  TAG_STYLES,
  applyAppearance,
  countCustomizations,
  countSectionCustomizations,
  createRandomInspiration,
  dispatchAppearancePreview,
  exportAppearanceRecipe,
  findMatchingPresetId,
  importAppearanceRecipe,
  isSubPresetMatched,
  normalizeAppearance,
  openStyleStudio,
  readAppearance,
  readSavedSchemes,
  resetAppearanceSection,
  resolveAccentPreview,
  resolveButtonPreview,
  resolveCanvasPreview,
  saveAppearance,
  writeSavedSchemes,
  type Appearance,
  type ButtonStyleCategory,
  type ButtonStyleId,
  type PresetMood,
  type ResettableStudioSection,
  type SavedUiScheme,
  type StudioTab,
} from './uidiy-theme'
import { getVisualViewportRect } from './viewport'

const MAX_HISTORY_STEPS = 25
const STUDIO_PANEL_KEY = 'lgmon.uidiy.panel.v1'
const DEFAULT_PANEL_WIDTH = 440
const MIN_PANEL_WIDTH = 340
const MAX_PANEL_WIDTH = 640
const DEFAULT_PANEL_HEIGHT = 680
const MIN_PANEL_HEIGHT = 380

type PanelDock = 'right' | 'left' | 'float'
type SavedPanelState = {
  dock: PanelDock
  width: number
  height: number
  x: number
  y: number
  minimized: boolean
}

const TABS: readonly { id: StudioTab; labelKey: MessageKey; hintKey: MessageKey }[] = [
  { id: 'schemes', labelKey: 'uidiyTabSchemes', hintKey: 'uidiyTabSchemesHint' },
  { id: 'presets', labelKey: 'uidiyTabPresets', hintKey: 'uidiyTabPresetsHint' },
  { id: 'colors', labelKey: 'uidiyTabColors', hintKey: 'uidiyTabColorsHint' },
  { id: 'buttons', labelKey: 'uidiyTabButtons', hintKey: 'uidiyTabButtonsHint' },
  { id: 'components', labelKey: 'uidiyTabComponents', hintKey: 'uidiyTabComponentsHint' },
] as const

const COMPONENT_ANCHORS: ReadonlyArray<{ id: string; labelKey: MessageKey }> = [
  { id: 'cmp-presets', labelKey: 'uidiyAnchorPresets' },
  { id: 'cmp-shell', labelKey: 'uidiyAnchorShell' },
  { id: 'cmp-cards', labelKey: 'uidiyAnchorCards' },
  { id: 'cmp-nav', labelKey: 'uidiyAnchorNav' },
  { id: 'cmp-tags', labelKey: 'uidiyAnchorTags' },
  { id: 'cmp-controls', labelKey: 'uidiyAnchorControls' },
  { id: 'cmp-tables', labelKey: 'uidiyAnchorTables' },
  { id: 'cmp-scale', labelKey: 'uidiyAnchorScale' },
]

function getTopBarClearance(): number {
  if (typeof document === 'undefined') return 56
  const bar = document.querySelector<HTMLElement>('.lm-menubar')
  if (bar) {
    const bottom = Math.ceil(bar.getBoundingClientRect().bottom)
    if (bottom > 0) return Math.max(54, bottom + 6)
  }
  return 56
}

function clampPanelWidth(w: number): number {
  if (typeof window === 'undefined') return Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(w, MAX_PANEL_WIDTH)))
  const vp = getVisualViewportRect()
  const maxAllowed = Math.min(MAX_PANEL_WIDTH, Math.max(240, vp.width - 24))
  return Math.round(Math.max(Math.min(MIN_PANEL_WIDTH, maxAllowed), Math.min(w, maxAllowed)))
}

function clampPanelHeight(h: number): number {
  if (typeof window === 'undefined') return Math.round(Math.max(MIN_PANEL_HEIGHT, Math.min(h, 900)))
  const vp = getVisualViewportRect()
  const topClear = getTopBarClearance()
  const maxAllowed = Math.max(200, vp.height - topClear - 12)
  return Math.round(Math.max(Math.min(MIN_PANEL_HEIGHT, maxAllowed), Math.min(h, maxAllowed)))
}

function clampPanelPos(x: number, y: number, width: number, height: number): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y }
  const vp = getVisualViewportRect()
  const margin = 12
  const minX = vp.left + margin
  const maxX = Math.max(minX, vp.right - width - margin)
  const minY = Math.max(vp.top + margin, getTopBarClearance())
  const maxY = Math.max(minY, vp.bottom - Math.min(height, 140) - margin)
  return {
    x: Math.round(Math.max(minX, Math.min(x, maxX))),
    y: Math.round(Math.max(minY, Math.min(y, maxY))),
  }
}

function readSavedPanelState(): SavedPanelState {
  const fallback: SavedPanelState = {
    dock: 'right',
    width: DEFAULT_PANEL_WIDTH,
    height: DEFAULT_PANEL_HEIGHT,
    x: 24,
    y: 64,
    minimized: false,
  }
  if (typeof window === 'undefined') return fallback
  try {
    const raw = JSON.parse(localStorage.getItem(STUDIO_PANEL_KEY) || 'null') as Partial<SavedPanelState> | null
    if (!raw || typeof raw !== 'object') return fallback
    const dock: PanelDock = raw.dock === 'left' || raw.dock === 'float' ? raw.dock : 'right'
    const width = clampPanelWidth(typeof raw.width === 'number' ? raw.width : DEFAULT_PANEL_WIDTH)
    const height = clampPanelHeight(typeof raw.height === 'number' ? raw.height : DEFAULT_PANEL_HEIGHT)
    const pos = clampPanelPos(
      typeof raw.x === 'number' ? raw.x : window.innerWidth - width - 16,
      typeof raw.y === 'number' ? raw.y : 64,
      width,
      height,
    )
    return { dock, width, height, x: pos.x, y: pos.y, minimized: Boolean(raw.minimized) }
  } catch {
    return fallback
  }
}

function persistPanelState(state: SavedPanelState) {
  try {
    localStorage.setItem(STUDIO_PANEL_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage errors.
  }
}

function MiniIcon({ kind }: { kind: 'undo' | 'redo' | 'dice' | 'dockLeft' | 'dockRight' | 'collapse' | 'expand' }) {
  switch (kind) {
    case 'undo':
      return (
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M7 5 3 9l4 4" />
          <path d="M4 9h8a4.5 4.5 0 1 1 0 9H9" />
        </svg>
      )
    case 'redo':
      return (
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m13 5 4 4-4 4" />
          <path d="M16 9H8a4.5 4.5 0 1 0 0 9h3" />
        </svg>
      )
    case 'dice':
      return (
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3.5" y="3.5" width="13" height="13" rx="3" />
          <circle cx="7.5" cy="7.5" r="0.9" fill="currentColor" />
          <circle cx="12.5" cy="7.5" r="0.9" fill="currentColor" />
          <circle cx="10" cy="10" r="0.9" fill="currentColor" />
          <circle cx="7.5" cy="12.5" r="0.9" fill="currentColor" />
          <circle cx="12.5" cy="12.5" r="0.9" fill="currentColor" />
        </svg>
      )
    case 'dockLeft':
      return (
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="14" height="12" rx="2.2" />
          <path d="M8 4v12" />
        </svg>
      )
    case 'dockRight':
      return (
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="14" height="12" rx="2.2" />
          <path d="M12 4v12" />
        </svg>
      )
    case 'collapse':
      return (
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12.5 10 7.5l5 5" />
        </svg>
      )
    case 'expand':
      return (
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 7.5 10 12.5l5-5" />
        </svg>
      )
  }
}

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

const LiveMiniStage = memo(function LiveMiniStage({
  appearance,
  dark,
  comparing,
  hoverButtonStyle,
  onJumpTab,
}: {
  appearance: Appearance
  dark: boolean
  comparing: boolean
  hoverButtonStyle: ButtonStyleId | null
  onJumpTab: (tab: StudioTab) => void
}) {
  const { t } = useI18n()
  const [demoSwitch, setDemoSwitch] = useState(true)
  const effective = hoverButtonStyle ? { ...appearance, buttonStyle: hoverButtonStyle } : appearance
  const [bg1, bg2] = resolveCanvasPreview(effective, dark)
  const accent = resolveAccentPreview(effective, dark)
  const btn = resolveButtonPreview(effective, dark)
  const stageAccentTokens = deriveAccentTokens(accent.from, accent.to, dark)
  const stageBtnTokens = deriveAccentTokens(btn.from, btn.to, dark)
  const fontLabel = t(UIDIY_FONT_KEYS[effective.fontFamily].label)
  const bgLabel =
    effective.bg === 'custom' ? t('uidiyColorsCustomBg') : t(UIDIY_BG_KEYS[effective.bg].label)
  const btnLabel = t(UIDIY_BUTTON_KEYS[effective.buttonStyle].label)

  return (
    <div
      className="el-stage"
      data-aurora={effective.canvasAurora}
      data-texture={effective.canvasTexture}
      data-shell-style={effective.shellStyle}
      data-card-style={effective.cardStyle}
      data-card-strip={effective.cardStrip}
      data-nav-style={effective.navStyle}
      data-btn-style={effective.buttonStyle}
      data-btn-shape={effective.buttonShape}
      data-tag-style={effective.tagStyle}
      data-tag-shape={effective.tagShape}
      data-input-style={effective.inputStyle}
      data-control-style={effective.controlStyle}
      style={{
        background: `linear-gradient(145deg, ${bg1}, ${bg2})`,
        ['--stage-accent' as string]: accent.from,
        ['--stage-accent-2' as string]: accent.to,
        ['--stage-accent-ink' as string]: stageAccentTokens.accentInk,
        ['--stage-on-accent' as string]: stageAccentTokens.onAccent,
        ['--stage-btn' as string]: btn.from,
        ['--stage-btn-2' as string]: btn.to,
        ['--stage-btn-on-accent' as string]: stageBtnTokens.onAccent,
      }}
    >
      {comparing && <span className="el-stage-pill is-compare">{t('uidiyStagePreviewDefault')}</span>}
      {hoverButtonStyle && !comparing && (
        <span className="el-stage-pill is-try">
          {t('uidiyStageHoverTry', { label: t(UIDIY_BUTTON_KEYS[hoverButtonStyle].label) })}
        </span>
      )}

      <div
        className="el-stage-topbar"
        role="button"
        tabIndex={0}
        onClick={() => onJumpTab('components')}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onJumpTab('components')
          }
        }}
        title={t('uidiyStageShellTitle')}
      >
        <span className="el-stage-brand">
          <i className="el-stage-mark" aria-hidden="true" />
          <span>lgmon</span>
        </span>
        <span className="el-stage-top-pills" aria-hidden="true">
          <i className="is-active" />
          <i />
        </span>
        <span className="el-stage-top-dots" aria-hidden="true">
          <i />
          <i />
        </span>
      </div>

      <div className="el-stage-shell">
        <div
          className="el-stage-nav"
          role="button"
          tabIndex={0}
          onClick={() => onJumpTab('components')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              onJumpTab('components')
            }
          }}
          title={t('uidiyStageCardTitle')}
        >
          <span className="el-stage-nav-item is-active">{t('uidiyStageNavMonitor')}</span>
          <span className="el-stage-nav-item">{t('uidiyStageNavAlerts')}</span>
        </div>

        <div className="el-stage-card">
          <div className="el-stage-card-head">
            <span
              className="el-stage-tag"
              role="button"
              tabIndex={0}
              onClick={() => onJumpTab('components')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onJumpTab('components')
                }
              }}
            >
              {t('uidiyStageTagHealthy')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={demoSwitch}
              aria-label={t('uidiyStageSwitchAria')}
              className={'el-stage-switch' + (demoSwitch ? ' is-on' : '')}
              onClick={() => setDemoSwitch((v) => !v)}
            >
              <i />
            </button>
          </div>
          <div
            className="el-stage-input"
            role="button"
            tabIndex={0}
            onClick={() => onJumpTab('buttons')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onJumpTab('buttons')
              }
            }}
          >
            {t('uidiyStageInputSample')}
          </div>
          <div
            className="el-stage-btns"
            role="button"
            tabIndex={0}
            onClick={() => onJumpTab('buttons')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onJumpTab('buttons')
              }
            }}
            title={t('uidiyStagePrimaryBtnTitle')}
          >
            <span className="el-stage-btn is-primary">{t('uidiyStagePrimaryBtn')}</span>
            <span className="el-stage-btn is-tonal">{t('uidiyStageTonalBtn')}</span>
            <span className="el-stage-btn is-secondary">{t('uidiyStageSecondaryBtn')}</span>
          </div>
        </div>
      </div>

      <div className="el-stage-caption">
        {t('uidiyStageCaption', { font: fontLabel, canvas: bgLabel, button: btnLabel })}
      </div>
    </div>
  )
})

export function StyleStudio({
  theme,
  themeChoice,
  onSetTheme,
}: {
  theme: Theme
  themeChoice: ThemeChoice
  onSetTheme: (next: ThemeChoice) => void
}) {
  const { t } = useI18n()
  const dark = theme === 'dark'

  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<StudioTab>('presets')
  const [appearance, setAppearance] = useState<Appearance>(readAppearance)
  const [schemes, setSchemes] = useState<SavedUiScheme[]>(readSavedSchemes)
  const [panel, setPanel] = useState<SavedPanelState>(readSavedPanelState)
  const [stageOpen, setStageOpen] = useState(true)
  const [comparing, setComparing] = useState(false)
  const [hoverButtonStyle, setHoverButtonStyle] = useState<ButtonStyleId | null>(null)
  const [moodFilter, setMoodFilter] = useState<PresetMood>('all')
  const [presetQuery, setPresetQuery] = useState('')
  const [btnCatFilter, setBtnCatFilter] = useState<ButtonStyleCategory>('all')
  const [accentPickerOpen, setAccentPickerOpen] = useState(false)
  const [bgPickerOpen, setBgPickerOpen] = useState(false)
  const [btnPickerOpen, setBtnPickerOpen] = useState(false)

  // Local scheme vault states
  const [newSchemeName, setNewSchemeName] = useState('')
  const [newSchemeDesc, setNewSchemeDesc] = useState('')
  const [editingSchemeId, setEditingSchemeId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  // Import recipe inline modal
  const [importOpen, setImportOpen] = useState(false)
  const [importDraft, setImportDraft] = useState('')

  // Undo / Redo + Reset undo + micro-toast
  const [undoStack, setUndoStack] = useState<Appearance[]>([])
  const [redoStack, setRedoStack] = useState<Appearance[]>([])
  const [resetBackup, setResetBackup] = useState<Appearance | null>(null)
  const [notice, setNotice] = useState<string>('')
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const studioRef = useRef<HTMLElement | null>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const openRef = useRef(false)
  const importTriggerRef = useRef<HTMLButtonElement | null>(null)
  const presetSearchRef = useRef<HTMLInputElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)

  const flashNotice = useCallback((msg: string) => {
    if (!mountedRef.current) return
    setNotice(msg)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => {
      if (mountedRef.current) setNotice('')
    }, 2600)
  }, [])

  // Clean up timers, active drag/resize listeners, and transient DOM previews on unmount.
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
      applyAppearance(readAppearance())
      dispatchAppearancePreview(null)
    }
  }, [])

  // Sync external appearance changes (e.g. SSE from another window or Settings accent click)
  useEffect(() => {
    const sync = () => {
      setAppearance(readAppearance())
      setSchemes(readSavedSchemes())
    }
    window.addEventListener(APPEARANCE_EVENT, sync)
    return () => window.removeEventListener(APPEARANCE_EVENT, sync)
  }, [])

  // Listen to global open-studio events and keep floating/docked bounds clamped on viewport resize
  useEffect(() => {
    const clampCurrent = (prev: SavedPanelState): SavedPanelState => {
      const width = clampPanelWidth(prev.width)
      const height = clampPanelHeight(prev.height)
      const pos = clampPanelPos(prev.x, prev.y, width, height)
      if (width === prev.width && height === prev.height && pos.x === prev.x && pos.y === prev.y) {
        return prev
      }
      return { ...prev, width, height, x: pos.x, y: pos.y }
    }
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: StudioTab }>).detail
      if (!openRef.current && document.activeElement instanceof HTMLElement) {
        openerRef.current = document.activeElement
      }
      if (detail?.tab) setTab(detail.tab)
      setOpen(true)
      setPanel((prev) => clampCurrent(prev.minimized ? { ...prev, minimized: false } : prev))
    }
    const onResize = () => {
      // Let CSS `:root[data-kb='open'] .el-studio.is-dock-float` handle temporary soft-keyboard height without shrinking saved floating height.
      if (typeof document !== 'undefined' && document.documentElement.dataset.kb === 'open') return
      setPanel((prev) => clampCurrent(prev))
    }
    window.addEventListener(OPEN_STUDIO_EVENT, onOpen)
    window.addEventListener('resize', onResize, { passive: true })
    window.addEventListener('lgmon-vv', onResize)
    return () => {
      window.removeEventListener(OPEN_STUDIO_EVENT, onOpen)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('lgmon-vv', onResize)
    }
  }, [])

  // Manage focus entry into portaled StyleStudio on open, and clean up previews/focus on close
  useEffect(() => {
    const wasOpen = openRef.current
    openRef.current = open
    if (open && !wasOpen) {
      studioRef.current?.focus({ preventScroll: true })
    }
    if (!open) {
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
      setComparing(false)
      setHoverButtonStyle(null)
      setResetBackup(null)
      setConfirmDeleteId(null)
      setImportOpen(false)
      setPresetQuery('')
      applyAppearance(readAppearance(), dark)
      dispatchAppearancePreview(null)
    }
  }, [open, dark])

  const closeStudio = useCallback(() => {
    const active = document.activeElement
    const shouldRestore =
      !active || active === document.body || (active instanceof Node && !!studioRef.current?.contains(active))
    const opener = openerRef.current
    setOpen(false)
    if (shouldRestore && opener?.isConnected) {
      queueMicrotask(() => {
        if (opener.isConnected) opener.focus({ preventScroll: true })
      })
    }
  }, [])

  const closeImport = useCallback(() => {
    setImportOpen(false)
    queueMicrotask(() => {
      importTriggerRef.current?.focus({ preventScroll: true })
    })
  }, [])

  useEffect(() => {
    setHoverButtonStyle(null)
    setConfirmDeleteId(null)
    if (panel.minimized) {
      setComparing(false)
    }
  }, [tab, btnCatFilter, panel.minimized])

  // Apply transient preview when comparing or hovering button materials
  useEffect(() => {
    if (!open) return
    if (comparing) {
      applyAppearance(DEFAULT_APPEARANCE, dark)
      dispatchAppearancePreview(DEFAULT_APPEARANCE)
    } else if (hoverButtonStyle) {
      const preview = { ...appearance, buttonStyle: hoverButtonStyle }
      applyAppearance(preview, dark)
      dispatchAppearancePreview(preview)
    } else {
      applyAppearance(appearance, dark)
      dispatchAppearancePreview(null)
    }
    return () => {
      if (comparing || hoverButtonStyle) {
        applyAppearance(readAppearance(), dark)
        dispatchAppearancePreview(null)
      }
    }
  }, [open, comparing, hoverButtonStyle, appearance, dark])

  const lastHistoryCommitRef = useRef<{ key: string; at: number } | null>(null)
  const importTextareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (importOpen) {
      importTextareaRef.current?.focus({ preventScroll: true })
    }
  }, [importOpen])

  const commitAppearance = useCallback(
    (next: Appearance, options?: { recordHistory?: boolean; clearResetBackup?: boolean; coalesceKey?: string }) => {
      const normalized = normalizeAppearance(next)
      const unchanged = (Object.keys(DEFAULT_APPEARANCE) as (keyof Appearance)[]).every(
        (key) => normalized[key] === appearance[key],
      )
      if (unchanged) {
        setComparing(false)
        return
      }
      if (options?.recordHistory !== false) {
        const now = Date.now()
        const key = options?.coalesceKey
        const prevCommit = lastHistoryCommitRef.current
        const coalesced = !!(key && prevCommit && prevCommit.key === key && now - prevCommit.at < 600)
        if (!coalesced) {
          setUndoStack((prev) => [...prev.slice(-(MAX_HISTORY_STEPS - 1)), appearance])
          setRedoStack([])
        }
        lastHistoryCommitRef.current = key ? { key, at: now } : null
      }
      if (options?.clearResetBackup !== false) {
        setResetBackup(null)
      }
      setComparing(false)
      setAppearance(normalized)
      saveAppearance(normalized)
    },
    [appearance],
  )

  const patchAppearance = useCallback(
    (patch: Partial<Appearance>, coalesceKey?: string) => {
      commitAppearance({ ...appearance, ...patch }, { coalesceKey })
    },
    [appearance, commitAppearance],
  )

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return
    lastHistoryCommitRef.current = null
    const prev = undoStack[undoStack.length - 1]!
    setUndoStack((s) => s.slice(0, -1))
    setRedoStack((s) => [...s.slice(-(MAX_HISTORY_STEPS - 1)), appearance])
    setResetBackup(null)
    setComparing(false)
    setAppearance(prev)
    saveAppearance(prev)
    flashNotice(t('uidiyToastUndo'))
  }, [undoStack, appearance, flashNotice, t])

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return
    lastHistoryCommitRef.current = null
    const next = redoStack[redoStack.length - 1]!
    setRedoStack((s) => s.slice(0, -1))
    setUndoStack((s) => [...s.slice(-(MAX_HISTORY_STEPS - 1)), appearance])
    setResetBackup(null)
    setComparing(false)
    setAppearance(next)
    saveAppearance(next)
    flashNotice(t('uidiyToastRedo'))
  }, [redoStack, appearance, flashNotice, t])

  // Keyboard shortcuts while Studio is open: Esc closes, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z redo
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return
        // Defer to any higher-layer modal dialog, mobile drawer, popover, or menu currently open above StyleStudio.
        if (
          document.querySelector(
            'dialog[open], [role="dialog"][aria-modal="true"], .lm-app[data-drawer="open"], .palette-backdrop, .lm-overlay, .lm-admin, .lm-gate, .lm-wallboard, .lm-xdev-full, .dm[data-whole], .agent-sheet-scrim, .lm-lang-popover, .lm-me-menu, .lm-mb-menu, .lm-nc-panel, .lm-bdisp-pop, .lm-menu-list, .lm-select-pop',
          ) ||
          (typeof window !== 'undefined' &&
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(max-width: 820px)').matches &&
            document.querySelector('.ai-dock, .ai-panel'))
        ) {
          return
        }
        event.preventDefault()
        if (target instanceof HTMLInputElement && target.classList.contains('el-studio-search') && target.value) {
          setPresetQuery('')
          return
        }
        if (importOpen) {
          closeImport()
          return
        }
        closeStudio()
        return
      }
      if (typing) return
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) handleRedo()
        else handleUndo()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, importOpen, closeImport, closeStudio, handleUndo, handleRedo])

  const updatePanel = useCallback((updater: (prev: SavedPanelState) => SavedPanelState) => {
    setPanel((prev) => {
      const next = updater(prev)
      persistPanelState(next)
      return next
    })
  }, [])

  // Header drag for floating positioning
  const onHeaderPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    if ((event.target as Element).closest('button, input, a')) return
    event.preventDefault()
    dragCleanupRef.current?.()
    const startX = event.clientX
    const startY = event.clientY
    const vp = getVisualViewportRect()
    const originX =
      panel.dock === 'float'
        ? panel.x
        : panel.dock === 'left'
          ? Math.round(vp.left + 12)
          : Math.round(Math.max(vp.left + 12, vp.right - panel.width - 12))
    const originY = panel.dock === 'float' ? panel.y : Math.round(vp.top + getTopBarClearance())
    let moved = false

    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      if (!moved && Math.hypot(dx, dy) < 5) return
      moved = true
      const pos = clampPanelPos(originX + dx, originY + dy, panel.width, panel.height)
      setPanel((prev) => ({ ...prev, dock: 'float', x: pos.x, y: pos.y }))
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null
    }
    const onUp = () => {
      cleanup()
      if (moved) {
        setPanel((prev) => {
          persistPanelState(prev)
          return prev
        })
      } else if (panel.minimized) {
        updatePanel((prev) => ({ ...prev, minimized: false }))
      }
    }
    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('blur', onUp)
  }

  const startResize = (
    event: ReactPointerEvent<HTMLDivElement>,
    edge: 'left' | 'right' | 'bottom' | 'corner',
  ) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    dragCleanupRef.current?.()
    const startX = event.clientX
    const startY = event.clientY
    const origW = panel.width
    const origH = panel.height
    const origX = panel.x

    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      setPanel((prev) => {
        const vp = getVisualViewportRect()
        const topClear = getTopBarClearance()
        let nextW = origW
        let nextH = origH
        let nextX = origX
        if (edge === 'left') {
          const maxFloatLeftW = prev.dock === 'float' ? Math.max(MIN_PANEL_WIDTH, origX + origW - (vp.left + 12)) : MAX_PANEL_WIDTH
          nextW = clampPanelWidth(Math.min(origW - dx, maxFloatLeftW))
          if (prev.dock === 'float') nextX = Math.max(vp.left + 12, origX + (origW - nextW))
        } else if (edge === 'right' || edge === 'corner') {
          const maxFloatRightW =
            prev.dock === 'float' ? Math.max(MIN_PANEL_WIDTH, vp.right - origX - 12) : MAX_PANEL_WIDTH
          nextW = clampPanelWidth(Math.min(origW + dx, maxFloatRightW))
        }
        if (edge === 'bottom' || edge === 'corner') {
          const maxFloatH =
            prev.dock === 'float'
              ? Math.max(MIN_PANEL_HEIGHT, vp.bottom - prev.y - 12)
              : Math.max(MIN_PANEL_HEIGHT, vp.height - topClear - 12)
          nextH = clampPanelHeight(Math.min(origH + dy, maxFloatH))
        }
        if (prev.dock === 'float') {
          const clamped = clampPanelPos(nextX, prev.y, nextW, nextH)
          return { ...prev, width: nextW, height: nextH, x: clamped.x, y: clamped.y }
        }
        return { ...prev, width: nextW, height: nextH, x: nextX }
      })
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null
    }
    const onUp = () => {
      cleanup()
      setPanel((prev) => {
        persistPanelState(prev)
        return prev
      })
    }
    dragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('blur', onUp)
  }

  const resetPanelSize = () => {
    updatePanel((prev) => {
      const width = clampPanelWidth(DEFAULT_PANEL_WIDTH)
      const height = clampPanelHeight(DEFAULT_PANEL_HEIGHT)
      const pos = prev.dock === 'float' ? clampPanelPos(prev.x, prev.y, width, height) : { x: prev.x, y: prev.y }
      return { ...prev, width, height, x: pos.x, y: pos.y }
    })
    flashNotice(t('uidiyToastPanelSizeReset'))
  }

  const handleResetAll = () => {
    setResetBackup(appearance)
    commitAppearance(DEFAULT_APPEARANCE, { clearResetBackup: false })
    flashNotice(t('uidiyToastResetAll'))
  }

  const handleUndoReset = () => {
    if (!resetBackup) return
    commitAppearance(resetBackup)
    setResetBackup(null)
    flashNotice(t('uidiyToastUndoReset'))
  }

  const handleResetSection = (section: ResettableStudioSection, label: string) => {
    commitAppearance(resetAppearanceSection(appearance, section))
    flashNotice(t('uidiyToastResetSection', { label }))
  }

  const handleRandomize = () => {
    commitAppearance(createRandomInspiration(appearance))
    flashNotice(t('uidiyToastRandomized'))
  }

  const handleExportRecipe = () => {
    const json = exportAppearanceRecipe(appearance)
    void copyText(json).then((ok) => {
      if (!mountedRef.current) return
      flashNotice(ok ? t('uidiyToastRecipeCopied') : t('copyFailed'))
    })
  }

  const handleImportRecipe = () => {
    const parsed = importAppearanceRecipe(importDraft)
    if (!parsed) {
      flashNotice(t('uidiyToastRecipeInvalid'))
      return
    }
    commitAppearance(parsed)
    setImportDraft('')
    closeImport()
    flashNotice(t('uidiyToastRecipeImported'))
  }

  // Scheme vault handlers
  const editingScheme = useMemo(
    () => (editingSchemeId ? schemes.find((s) => s.id === editingSchemeId) ?? null : null),
    [editingSchemeId, schemes],
  )

  const handleSaveNewScheme = () => {
    const trimmed = newSchemeName.trim() || t('uidiySchemeDefaultName', { index: schemes.length + 1 })
    const now = new Date().toISOString()
    const created: SavedUiScheme = {
      id: `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: trimmed.slice(0, 28),
      description: newSchemeDesc.trim().slice(0, 120),
      appearance,
      createdAt: now,
      updatedAt: now,
    }
    const next = [created, ...schemes].slice(0, MAX_SAVED_SCHEMES)
    setSchemes(next)
    writeSavedSchemes(next)
    setNewSchemeName('')
    setNewSchemeDesc('')
    flashNotice(t('uidiySchemeSaved', { name: created.name }))
  }

  const handleStartEditScheme = (scheme: SavedUiScheme) => {
    setConfirmDeleteId(null)
    setEditingSchemeId(scheme.id)
    setEditName(scheme.name)
    setEditDesc(scheme.description)
    commitAppearance(scheme.appearance)
  }

  const handleSaveEditedScheme = () => {
    if (!editingScheme) return
    const name = editName.trim()
    if (!name) {
      flashNotice(t('uidiySchemeNameEmptyErr'))
      return
    }
    const now = new Date().toISOString()
    const next = schemes.map((item) =>
      item.id === editingScheme.id
        ? { ...item, name: name.slice(0, 28), description: editDesc.trim().slice(0, 120), appearance, updatedAt: now }
        : item,
    )
    setSchemes(next)
    writeSavedSchemes(next)
    setEditingSchemeId(null)
    flashNotice(t('uidiySchemeEditSaved', { name }))
  }

  const handleSaveAsCopy = () => {
    if (!editingScheme || schemes.length >= MAX_SAVED_SCHEMES) return
    const copyName = t('uidiySchemeCopySuffix', { name: (editName.trim() || editingScheme.name).slice(0, 22) })
    const now = new Date().toISOString()
    const created: SavedUiScheme = {
      id: `sch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: copyName.slice(0, 28),
      description: editDesc.trim().slice(0, 120),
      appearance,
      createdAt: now,
      updatedAt: now,
    }
    const next = [created, ...schemes].slice(0, MAX_SAVED_SCHEMES)
    setSchemes(next)
    writeSavedSchemes(next)
    setEditingSchemeId(null)
    flashNotice(t('uidiySchemeSaved', { name: created.name }))
  }

  const handleDeleteScheme = (scheme: SavedUiScheme) => {
    if (confirmDeleteId !== scheme.id) {
      setConfirmDeleteId(scheme.id)
      return
    }
    const next = schemes.filter((s) => s.id !== scheme.id)
    setSchemes(next)
    writeSavedSchemes(next)
    setConfirmDeleteId(null)
    if (editingSchemeId === scheme.id) setEditingSchemeId(null)
    flashNotice(t('uidiySchemeDeleted', { name: scheme.name }))
  }

  const filteredPresets = useMemo(() => {
    const byMood = moodFilter === 'all' ? STYLE_PRESETS : STYLE_PRESETS.filter((p) => p.mood === moodFilter)
    const q = presetQuery.trim().toLowerCase()
    if (!q) return byMood
    return byMood.filter((p) => {
      const keys = UIDIY_PRESET_KEYS[p.id]
      const label = keys ? t(keys.label).toLowerCase() : ''
      const desc = keys ? t(keys.desc).toLowerCase() : ''
      return p.id.toLowerCase().includes(q) || label.includes(q) || desc.includes(q)
    })
  }, [moodFilter, presetQuery, t])
  const filteredButtons = useMemo(
    () => (btnCatFilter === 'all' ? BUTTON_STYLES : BUTTON_STYLES.filter((b) => b.category === btnCatFilter)),
    [btnCatFilter],
  )

  const totalCustom = useMemo(() => countCustomizations(appearance), [appearance])
  const colorCustom = useMemo(() => countSectionCustomizations(appearance, 'colors'), [appearance])
  const buttonCustom = useMemo(() => countSectionCustomizations(appearance, 'buttons'), [appearance])
  const compCustom = useMemo(() => countSectionCustomizations(appearance, 'components'), [appearance])
  const activePresetId = useMemo(() => findMatchingPresetId(appearance), [appearance])

  const tabCustomCount = (id: StudioTab) => {
    if (id === 'colors') return colorCustom
    if (id === 'buttons') return buttonCustom
    if (id === 'components') return compCustom
    if (id === 'schemes') return schemes.length
    return appearance.fontFamily !== DEFAULT_APPEARANCE.fontFamily ? 1 : 0
  }

  const moveCompositeOption = (event: ReactKeyboardEvent<HTMLDivElement>, role: 'radio' | 'tab') => {
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(`[role="${role}"]:not(:disabled)`),
    )
    if (items.length === 0) return
    const currentIdx = items.findIndex((el) => el === document.activeElement)
    const fallbackIdx = items.findIndex(
      (el) => el.getAttribute(role === 'radio' ? 'aria-checked' : 'aria-selected') === 'true',
    )
    const baseIdx = currentIdx >= 0 ? currentIdx : Math.max(0, fallbackIdx)
    let nextIdx = baseIdx
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIdx = (baseIdx + 1) % items.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIdx = (baseIdx - 1 + items.length) % items.length
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = items.length - 1
    event.preventDefault()
    const target = items[nextIdx]
    if (target) {
      target.focus({ preventScroll: true })
      target.click()
    }
  }
  const onRadioGroupKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => moveCompositeOption(event, 'radio')
  const onSubTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => moveCompositeOption(event, 'tab')

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const focusedIdx = buttons.findIndex((el) => el === document.activeElement)
    const idx = focusedIdx >= 0 ? focusedIdx : TABS.findIndex((item) => item.id === tab)
    let nextIdx = -1
    if (event.key === 'ArrowRight') {
      nextIdx = (idx + 1) % TABS.length
    } else if (event.key === 'ArrowLeft') {
      nextIdx = (idx - 1 + TABS.length) % TABS.length
    } else if (event.key === 'Home') {
      nextIdx = 0
    } else if (event.key === 'End') {
      nextIdx = TABS.length - 1
    }
    if (nextIdx >= 0) {
      event.preventDefault()
      setTab(TABS[nextIdx]!.id)
      buttons[nextIdx]?.focus({ preventScroll: true })
    }
  }

  const jumpToAnchor = (id: string) => {
    const body = bodyRef.current
    const el = body?.querySelector(`[data-anchor="${id}"]`)
    if (!(body instanceof HTMLElement) || !(el instanceof HTMLElement)) return
    const jumpbar = body.querySelector('.el-studio-jumpbar')
    const offset = jumpbar instanceof HTMLElement ? jumpbar.offsetHeight + 8 : 0
    if (typeof body.scrollTo === 'function') {
      const top = body.scrollTop + el.getBoundingClientRect().top - body.getBoundingClientRect().top - offset
      body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    } else {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }

  if (!open || typeof document === 'undefined') return null

  const fontLabel = t(UIDIY_FONT_KEYS[appearance.fontFamily].label)
  const btnLabel = t(UIDIY_BUTTON_KEYS[appearance.buttonStyle].label)

  const panelStyle: React.CSSProperties =
    panel.dock === 'float'
      ? {
          left: panel.x,
          top: panel.y,
          width: panel.width,
          height: panel.minimized ? 'auto' : panel.height,
        }
      : {
          width: panel.width,
          height: panel.minimized ? 'auto' : undefined,
        }

  const isNarrow = panel.width < 395

  return createPortal(
    <aside
      ref={studioRef}
      tabIndex={-1}
      className={
        'el-studio' +
        ` is-dock-${panel.dock}` +
        (panel.minimized ? ' is-minimized' : '') +
        (isNarrow ? ' is-narrow' : '')
      }
      style={panelStyle}
      aria-label="UIDIY"
      data-testid="uidiy-studio"
    >
      {/* Resize handles */}
      {!panel.minimized && (panel.dock === 'right' || panel.dock === 'float') && (
        <div
          className="el-studio-resize-edge is-left"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('uidiyResizeLeftAria')}
          title={t('uidiyResizeWidthTitle')}
          onPointerDown={(e) => startResize(e, 'left')}
          onDoubleClick={resetPanelSize}
        />
      )}
      {!panel.minimized && (panel.dock === 'left' || panel.dock === 'float') && (
        <div
          className="el-studio-resize-edge is-right"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('uidiyResizeRightAria')}
          title={t('uidiyResizeWidthTitle')}
          onPointerDown={(e) => startResize(e, 'right')}
          onDoubleClick={resetPanelSize}
        />
      )}
      {!panel.minimized && panel.dock === 'float' && (
        <>
          <div
            className="el-studio-resize-edge is-bottom"
            role="separator"
            aria-orientation="horizontal"
            aria-label={t('uidiyResizeHeightAria')}
            title={t('uidiyResizeHeightTitle')}
            onPointerDown={(e) => startResize(e, 'bottom')}
            onDoubleClick={resetPanelSize}
          />
          <div
            className="el-studio-resize-corner"
            role="separator"
            aria-label={t('uidiyResizeCornerAria')}
            title={t('uidiyResizeCornerTitle')}
            onPointerDown={(e) => startResize(e, 'corner')}
            onDoubleClick={resetPanelSize}
          />
        </>
      )}

      {/* Draggable header */}
      <header
        className="el-studio-head"
        title={t('uidiyHeaderDragTitle')}
        onPointerDown={onHeaderPointerDown}
        onDoubleClick={(event) => {
          if ((event.target as Element).closest('button, input, a')) return
          if (panel.dock === 'float') {
            const snapSide: PanelDock = panel.x < window.innerWidth / 2 ? 'left' : 'right'
            updatePanel((prev) => ({ ...prev, dock: snapSide }))
            flashNotice(t(snapSide === 'left' ? 'uidiyToastSnappedLeft' : 'uidiyToastSnappedRight'))
          }
        }}
      >
        <div className="el-studio-head-title">
          <span
            className="el-studio-orb"
            style={{
              background: `linear-gradient(135deg, ${resolveAccentPreview(appearance, dark).from}, ${resolveAccentPreview(appearance, dark).to})`,
            }}
            aria-hidden="true"
          />
          <div className="el-studio-head-copy">
            <div className="el-studio-head-row">
              <strong>UIDIY</strong>
              <span className={'el-studio-badge' + (totalCustom > 0 ? ' is-custom' : '')}>
                {totalCustom > 0 ? t('uidiyCustomBadge', { count: totalCustom }) : t('uidiyDefaultBadge')}
              </span>
            </div>
            <small>
              {panel.minimized
                ? t('uidiyHeaderSubtitleMinimized', { font: fontLabel, button: btnLabel })
                : t('uidiyHeaderSubtitle')}
            </small>
          </div>
        </div>

        <div className="el-studio-head-actions">
          <button
            type="button"
            className="el-studio-icon-btn"
            disabled={undoStack.length === 0}
            aria-label={t('uidiyUndoAria')}
            title={t('uidiyUndoTitle')}
            onClick={handleUndo}
          >
            <MiniIcon kind="undo" />
          </button>
          <button
            type="button"
            className="el-studio-icon-btn"
            disabled={redoStack.length === 0}
            aria-label={t('uidiyRedoAria')}
            title={t('uidiyRedoTitle')}
            onClick={handleRedo}
          >
            <MiniIcon kind="redo" />
          </button>
          <button
            type="button"
            className="el-studio-icon-btn"
            aria-label={t('uidiyRandomizeAria')}
            title={t('uidiyRandomizeTitle')}
            onClick={handleRandomize}
          >
            <MiniIcon kind="dice" />
          </button>
          <button
            type="button"
            className="el-studio-icon-btn is-desktop-only"
            aria-label={panel.dock === 'left' ? t('uidiyDockRightAria') : t('uidiyDockLeftAria')}
            title={panel.dock === 'left' ? t('uidiyDockRightTitle') : t('uidiyDockLeftTitle')}
            onClick={() => {
              const nextSide: PanelDock = panel.dock === 'left' ? 'right' : 'left'
              updatePanel((prev) => ({ ...prev, dock: nextSide }))
              flashNotice(t(nextSide === 'left' ? 'uidiyToastSnappedLeft' : 'uidiyToastSnappedRight'))
            }}
          >
            <MiniIcon kind={panel.dock === 'left' ? 'dockRight' : 'dockLeft'} />
          </button>
          <button
            type="button"
            className="el-studio-icon-btn is-desktop-only"
            aria-label={panel.minimized ? t('uidiyPanelExpandAria') : t('uidiyPanelCollapseAria')}
            title={panel.minimized ? t('uidiyPanelExpandTitle') : t('uidiyPanelCollapseTitle')}
            onClick={() => updatePanel((prev) => ({ ...prev, minimized: !prev.minimized }))}
          >
            <MiniIcon kind={panel.minimized ? 'expand' : 'collapse'} />
          </button>
          <button
            type="button"
            className="el-studio-icon-btn"
            aria-label={dark ? t('uidiyThemeToLightAria') : t('uidiyThemeToDarkAria')}
            title={dark ? t('uidiyThemeToLightTitle') : t('uidiyThemeToDarkTitle')}
            onClick={() => onSetTheme(dark ? 'light' : 'dark')}
          >
            <Glyph name={dark ? 'sun' : 'moon'} size={14} />
          </button>
          <button
            type="button"
            className="el-studio-icon-btn"
            aria-label={t('uidiyCloseAria')}
            title={t('uidiyCloseTitle')}
            onClick={closeStudio}
          >
            <Glyph name="close" size={14} />
          </button>
        </div>
      </header>

      {!panel.minimized && (
        <>
          {/* Compare default banner */}
          {comparing && (
            <div className="el-studio-banner is-compare">
              <span>{t('uidiyCompareBannerText')}</span>
              <button type="button" className="el-studio-banner-btn" onClick={() => setComparing(false)}>
                {t('uidiyCompareBannerBack')}
              </button>
            </div>
          )}

          {/* Active editing scheme banner */}
          {editingScheme && (
            <div className="el-studio-banner is-edit">
              <span>
                {t('uidiyEditBannerEditing', { name: editingScheme.name })} ·{' '}
                <em>{t('uidiyEditBannerDirty')}</em>
              </span>
              <div className="el-studio-banner-acts">
                <button type="button" className="el-studio-banner-btn is-primary" onClick={handleSaveEditedScheme}>
                  {t('save')}
                </button>
                <button type="button" className="el-studio-banner-btn" onClick={() => setEditingSchemeId(null)}>
                  {t('uidiyCancelEdit')}
                </button>
              </div>
            </div>
          )}

          {/* Live Mini-Stage (collapsible) */}
          <div className="el-studio-stage-wrap">
            {stageOpen && (
              <LiveMiniStage
                appearance={comparing ? DEFAULT_APPEARANCE : appearance}
                dark={dark}
                comparing={comparing}
                hoverButtonStyle={hoverButtonStyle}
                onJumpTab={setTab}
              />
            )}
            <button
              type="button"
              className="el-studio-stage-toggle"
              onClick={() => setStageOpen((v) => !v)}
            >
              {stageOpen ? t('uidiyStageCollapse') : t('uidiyStageExpand')}
            </button>
          </div>

          {/* Primary 5 tabs */}
          <div
            className="el-studio-tabs"
            role="tablist"
            aria-label={t('uidiyTabsAria')}
            onKeyDown={onTabKeyDown}
          >
            {TABS.map((item) => {
              const active = tab === item.id
              const count = tabCustomCount(item.id)
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  className={'el-studio-tab' + (active ? ' is-active' : '')}
                  title={
                    count > 0
                      ? t('uidiyTabHintCustomSuffix', { hint: t(item.hintKey), count })
                      : t(item.hintKey)
                  }
                  onClick={() => setTab(item.id)}
                >
                  <span>{t(item.labelKey)}</span>
                  {count > 0 && <i className="el-studio-tab-dot" aria-hidden="true" />}
                </button>
              )
            })}
          </div>

          {/* Scrollable tab body */}
          <div className="el-studio-body" ref={bodyRef}>
            {/* TAB 1: SCHEMES (Local Vault) */}
            {tab === 'schemes' && (
              <div className="el-studio-pane" role="tabpanel" aria-label={t('uidiyTabSchemes')}>
                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiySchemeStep1Title')}</h4>
                    <span>{t('uidiySchemeStoredCount', { count: schemes.length, max: MAX_SAVED_SCHEMES })}</span>
                  </div>
                  <div className="el-studio-scheme-form">
                    <input
                      type="text"
                      value={newSchemeName}
                      maxLength={28}
                      placeholder={t('uidiySchemeNamePlaceholder')}
                      aria-label={t('uidiySchemeNameAria')}
                      onChange={(e) => setNewSchemeName(e.target.value)}
                    />
                    <input
                      type="text"
                      value={newSchemeDesc}
                      maxLength={120}
                      placeholder={t('uidiySchemeDescPlaceholder')}
                      aria-label={t('uidiySchemeDescAria')}
                      onChange={(e) => setNewSchemeDesc(e.target.value)}
                    />
                    <button
                      type="button"
                      className="el-studio-save-btn"
                      disabled={schemes.length >= MAX_SAVED_SCHEMES}
                      onClick={handleSaveNewScheme}
                    >
                      {t('uidiySchemeStoreNew')}
                    </button>
                  </div>
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiySchemeStep2Title')}</h4>
                    <span>{t('uidiySchemeStep2Hint')}</span>
                  </div>

                  {schemes.length === 0 ? (
                    <div className="el-studio-empty">
                      <strong>{t('uidiySchemeEmptyTitle')}</strong>
                      <p>{t('uidiySchemeEmptyDesc')}</p>
                    </div>
                  ) : (
                    <div className="el-studio-vault-list">
                      {schemes.map((scheme) => {
                        const isEditing = editingSchemeId === scheme.id
                        const accent = resolveAccentPreview(scheme.appearance, dark)
                        const [c1, c2] = resolveCanvasPreview(scheme.appearance, dark)
                        const confirmingDelete = confirmDeleteId === scheme.id
                        return (
                          <div
                            key={scheme.id}
                            className={'el-studio-vault-card' + (isEditing ? ' is-editing' : '')}
                          >
                            <button
                              type="button"
                              className="el-studio-vault-thumb"
                              style={{ background: `linear-gradient(135deg, ${c1}, ${c2})` }}
                              title={t('uidiySchemeThumbTitle', { name: scheme.name })}
                              aria-label={t('uidiySchemeThumbAria', { name: scheme.name })}
                              onClick={() => {
                                commitAppearance(scheme.appearance)
                                flashNotice(t('uidiySchemeApplied', { name: scheme.name }))
                              }}
                            >
                              <span
                                className="el-studio-vault-pill"
                                style={{ background: `linear-gradient(135deg, ${accent.from}, ${accent.to})` }}
                              />
                            </button>
                            <div className="el-studio-vault-info">
                              {isEditing ? (
                                <div className="el-studio-vault-edit">
                                  <input
                                    type="text"
                                    value={editName}
                                    maxLength={28}
                                    placeholder={t('uidiySchemeEditNamePlaceholder')}
                                    aria-label={t('uidiySchemeEditNameAria')}
                                    onChange={(e) => setEditName(e.target.value)}
                                  />
                                  <input
                                    type="text"
                                    value={editDesc}
                                    maxLength={120}
                                    placeholder={t('uidiySchemeEditDescPlaceholder')}
                                    aria-label={t('uidiySchemeEditDescAria')}
                                    onChange={(e) => setEditDesc(e.target.value)}
                                  />
                                  <small>{t('uidiySchemeEditHint')}</small>
                                  <div className="el-studio-vault-acts">
                                    <button type="button" className="el-studio-vault-btn is-primary" onClick={handleSaveEditedScheme}>
                                      {t('uidiySchemeSaveChanges')}
                                    </button>
                                    <button
                                      type="button"
                                      className="el-studio-vault-btn"
                                      disabled={schemes.length >= MAX_SAVED_SCHEMES}
                                      onClick={handleSaveAsCopy}
                                    >
                                      {t('uidiySchemeSaveAsNew')}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  <div className="el-studio-vault-title-row">
                                    <strong>{scheme.name}</strong>
                                  </div>
                                  {scheme.description && <p>{scheme.description}</p>}
                                  <div className="el-studio-vault-acts">
                                    <button
                                      type="button"
                                      className="el-studio-vault-btn is-primary"
                                      onClick={() => {
                                        commitAppearance(scheme.appearance)
                                        flashNotice(t('uidiySchemeApplied', { name: scheme.name }))
                                      }}
                                    >
                                      {t('uidiySchemeShow')}
                                    </button>
                                    <button
                                      type="button"
                                      className="el-studio-vault-btn"
                                      onClick={() => handleStartEditScheme(scheme)}
                                    >
                                      {t('uidiySchemeEdit')}
                                    </button>
                                    <button
                                      type="button"
                                      className={'el-studio-vault-btn' + (confirmingDelete ? ' is-danger' : '')}
                                      aria-label={
                                        confirmingDelete
                                          ? t('uidiySchemeDeleteConfirmAria', { name: scheme.name })
                                          : t('uidiySchemeDeleteAria', { name: scheme.name })
                                      }
                                      title={
                                        confirmingDelete
                                          ? t('uidiySchemeDeleteConfirmTitle')
                                          : t('uidiySchemeDeleteTitle')
                                      }
                                      onClick={() => handleDeleteScheme(scheme)}
                                    >
                                      {confirmingDelete ? t('uidiySchemeConfirmWord') : <Glyph name="trash" size={12} />}
                                    </button>
                                  </div>
                                </>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* TAB 2: PRESETS (Theme + System Fonts + Curated Themes) */}
            {tab === 'presets' && (
              <div className="el-studio-pane" role="tabpanel" aria-label={t('uidiyTabPresets')}>
                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyPresetsThemeTitle')}</h4>
                    <span>{t('uidiyPresetsThemeHint')}</span>
                  </div>
                  <div className="el-studio-seg-3" role="radiogroup" aria-label={t('uidiyPresetsThemeTitle')} onKeyDown={onRadioGroupKeyDown}>
                    {(
                      [
                        ['light', 'uidiyPresetsThemeLight', 'sun'],
                        ['dark', 'uidiyPresetsThemeDark', 'moon'],
                        ['system', 'uidiyPresetsThemeSystem', 'computer'],
                      ] as const
                    ).map(([val, labelKey, glyph]) => (
                      <button
                        key={val}
                        type="button"
                        role="radio"
                        aria-checked={themeChoice === val}
                        tabIndex={themeChoice === val ? 0 : -1}
                        className={'el-studio-seg-btn' + (themeChoice === val ? ' is-active' : '')}
                        onClick={() => onSetTheme(val)}
                      >
                        <Glyph name={glyph} size={13} />
                        <span>{t(labelKey)}</span>
                      </button>
                    ))}
                  </div>
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyPresetsFontsTitle', { count: SYSTEM_FONTS.length })}</h4>
                    <span>{t('uidiyPresetsFontsHint')}</span>
                  </div>
                  <div className="el-studio-font-grid" role="radiogroup" aria-label={t('uidiyPresetsFontsAria')} onKeyDown={onRadioGroupKeyDown}>
                    {SYSTEM_FONTS.map((font) => {
                      const active = appearance.fontFamily === font.id
                      const keys = UIDIY_FONT_KEYS[font.id]
                      return (
                        <button
                          key={font.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={'el-studio-font-card' + (active ? ' is-active' : '')}
                          onClick={() => {
                            patchAppearance({ fontFamily: font.id })
                            flashNotice(t('uidiyToastFontSwitched', { label: t(keys.label) }))
                          }}
                        >
                          <span className="el-studio-font-sample" style={{ fontFamily: font.sans }}>
                            Aa 99.9%
                          </span>
                          <strong>{t(keys.label)}</strong>
                          <small>{t(keys.hint)}</small>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyPresetsSetsTitle', { count: STYLE_PRESETS.length })}</h4>
                  </div>
                  <div className="el-studio-filter-row" role="tablist" aria-label={t('uidiyPresetsMoodFilterAria')} onKeyDown={onSubTabListKeyDown}>
                    {PRESET_MOODS.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="tab"
                        aria-selected={moodFilter === m.id}
                        tabIndex={moodFilter === m.id ? 0 : -1}
                        className={'el-studio-chip' + (moodFilter === m.id ? ' is-active' : '')}
                        onClick={() => setMoodFilter(m.id)}
                      >
                        {t(UIDIY_MOOD_KEY[m.id])}
                      </button>
                    ))}
                  </div>
                  <div className="el-studio-search-wrap">
                    <Glyph name="search" size={13} />
                    <input
                      ref={presetSearchRef}
                      type="search"
                      className="el-studio-search"
                      value={presetQuery}
                      placeholder={t('uidiyPresetsSearchPlaceholder')}
                      aria-label={t('uidiyPresetsSearchAria')}
                      onChange={(e) => setPresetQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && presetQuery && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          e.stopPropagation()
                          setPresetQuery('')
                        }
                      }}
                    />
                    {presetQuery && (
                      <button
                        type="button"
                        className="el-studio-search-clear"
                        aria-label={t('uidiyPresetsSearchClearAria')}
                        onClick={() => {
                          setPresetQuery('')
                          presetSearchRef.current?.focus({ preventScroll: true })
                        }}
                      >
                        <Glyph name="close" size={11} />
                      </button>
                    )}
                  </div>
                  <div role="tabpanel" aria-label={t('uidiyPresetsMoodFilterAria')}>
                    {filteredPresets.length === 0 ? (
                      <div className="el-studio-empty">
                        <p>{t('uidiyPresetsSearchEmpty')}</p>
                      </div>
                    ) : (
                      <div className="el-studio-preset-grid">
                        {filteredPresets.map((preset) => {
                          const active = activePresetId === preset.id
                          const keys = UIDIY_PRESET_KEYS[preset.id]!
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              className={'el-studio-preset-card' + (active ? ' is-active' : '')}
                              aria-pressed={active}
                              onClick={() => {
                                if (preset.recommendedTheme) {
                                  onSetTheme(preset.recommendedTheme)
                                }
                                commitAppearance({ ...DEFAULT_APPEARANCE, ...preset.patch })
                                flashNotice(t('uidiyToastPresetApplied', { label: t(keys.label) }))
                              }}
                            >
                              <div className="el-studio-preset-dots" aria-hidden="true">
                                {preset.swatches.map((hex, i) => (
                                  <span key={i} style={{ backgroundColor: hex }} />
                                ))}
                              </div>
                              <strong>{t(keys.label)}</strong>
                              <small>{t(keys.desc)}</small>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* TAB 3: COLORS */}
            {tab === 'colors' && (
              <div className="el-studio-pane" role="tabpanel" aria-label={t('uidiyTabColors')}>
                {colorCustom > 0 && (
                  <div className="el-studio-sec-bar">
                    <span>{t('uidiyColorsSectionCount', { count: colorCustom })}</span>
                    <button
                      type="button"
                      className="el-studio-link-btn"
                      onClick={() => handleResetSection('colors', t('uidiyColorsSectionName'))}
                    >
                      {t('uidiyColorsResetBtn')}
                    </button>
                  </div>
                )}

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyColorPresetsTitle', { count: COLOR_PRESETS.length })}</h4>
                    <span>{t('uidiyColorPresetsHint')}</span>
                  </div>
                  <div className="el-studio-subpreset-grid" role="group" aria-label={t('uidiyColorPresetsAria')}>
                    {COLOR_PRESETS.map((sub) => {
                      const active = isSubPresetMatched(appearance, sub.patch)
                      const label = t(UIDIY_SUBPRESET_KEY[sub.id]!)
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          className={'el-studio-subpreset' + (active ? ' is-active' : '')}
                          onClick={() => {
                            patchAppearance(sub.patch)
                            flashNotice(t('uidiyToastColorPresetApplied', { label }))
                          }}
                        >
                          <span className="el-studio-preset-dots" aria-hidden="true">
                            {sub.swatches.map((c, i) => (
                              <span key={i} style={{ backgroundColor: c }} />
                            ))}
                          </span>
                          <span>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyColorsAccentTitle')}</h4>
                    <button
                      type="button"
                      className="el-studio-link-btn"
                      onClick={() => setAccentPickerOpen((v) => !v)}
                    >
                      {accentPickerOpen ? t('uidiyColorsClosePicker') : t('uidiyColorsOpenPicker')}
                    </button>
                  </div>
                  <div className="el-studio-accent-grid">
                    {ACCENTS.map((item) => {
                      const active = appearance.accent === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={'el-studio-accent-chip' + (active ? ' is-active' : '')}
                          aria-pressed={active}
                          onClick={() => patchAppearance({ accent: item.id })}
                        >
                          <span
                            className="el-studio-accent-dot"
                            style={{ background: `linear-gradient(135deg, ${item.from}, ${item.to})` }}
                          />
                          <span>{t(UIDIY_ACCENT_KEY[item.id])}</span>
                        </button>
                      )
                    })}
                    <button
                      type="button"
                      className={'el-studio-accent-chip' + (appearance.accent === 'custom' ? ' is-active' : '')}
                      aria-pressed={appearance.accent === 'custom'}
                      onClick={() => {
                        patchAppearance({ accent: 'custom' })
                        setAccentPickerOpen(true)
                      }}
                    >
                      <span
                        className="el-studio-accent-dot"
                        style={{
                          background: `linear-gradient(${appearance.customAccentAngle}, ${appearance.customAccentPrimary}, ${appearance.customAccentSecondary})`,
                        }}
                      />
                      <span>{t('uidiyColorsCustom')}</span>
                    </button>
                  </div>
                  {accentPickerOpen && (
                    <ColorPicker
                      label={t('uidiyColorsAccentPickerLabel')}
                      primary={appearance.customAccentPrimary}
                      secondary={appearance.customAccentSecondary}
                      harmony={appearance.customAccentHarmony}
                      angle={appearance.customAccentAngle}
                      onAngleChange={(angle) => patchAppearance({ accent: 'custom', customAccentAngle: angle })}
                      onChange={({ primary, secondary, harmony }) =>
                        patchAppearance(
                          {
                            accent: 'custom',
                            customAccentPrimary: primary,
                            customAccentSecondary: secondary,
                            customAccentHarmony: harmony,
                          },
                          'accent-picker',
                        )
                      }
                    />
                  )}
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyColorsBgTitle')}</h4>
                    <button
                      type="button"
                      className="el-studio-link-btn"
                      onClick={() => setBgPickerOpen((v) => !v)}
                    >
                      {bgPickerOpen ? t('uidiyColorsCloseBgPicker') : t('uidiyColorsOpenBgPicker')}
                    </button>
                  </div>
                  <div className="el-studio-bg-grid">
                    {BACKGROUNDS.map((item) => {
                      const active = appearance.bg === item.id
                      const keys = UIDIY_BG_KEYS[item.id]
                      const pair = dark ? item.dark : item.light
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={'el-studio-bg-card' + (active ? ' is-active' : '')}
                          aria-pressed={active}
                          title={t(keys.hint)}
                          onClick={() => patchAppearance({ bg: item.id })}
                        >
                          <span
                            className="el-studio-bg-swatch"
                            style={{ background: `linear-gradient(135deg, ${pair[0]}, ${pair[1]})` }}
                          >
                            <i style={{ backgroundColor: item.dot }} />
                          </span>
                          <span>{t(keys.label)}</span>
                        </button>
                      )
                    })}
                    <button
                      type="button"
                      className={'el-studio-bg-card' + (appearance.bg === 'custom' ? ' is-active' : '')}
                      aria-pressed={appearance.bg === 'custom'}
                      onClick={() => {
                        patchAppearance({ bg: 'custom' })
                        setBgPickerOpen(true)
                      }}
                    >
                      <span
                        className="el-studio-bg-swatch"
                        style={{
                          background: `linear-gradient(135deg, ${appearance.customBgColor}, ${appearance.customBgSecondary})`,
                        }}
                      />
                      <span>{t('uidiyColorsCustomBg')}</span>
                    </button>
                  </div>

                  {bgPickerOpen && (
                    <div className="el-studio-bg-picker-wrap">
                      <div className="el-studio-inline-row">
                        <span>{t('uidiyColorsBgIntensity')}</span>
                        <div className="el-studio-seg-3" role="radiogroup" aria-label={t('uidiyColorsBgIntensityAria')} onKeyDown={onRadioGroupKeyDown}>
                          {CANVAS_INTENSITIES.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              role="radio"
                              aria-checked={appearance.customBgIntensity === item.id}
                              tabIndex={appearance.customBgIntensity === item.id ? 0 : -1}
                              className={
                                'el-studio-seg-btn' + (appearance.customBgIntensity === item.id ? ' is-active' : '')
                              }
                              onClick={() => patchAppearance({ bg: 'custom', customBgIntensity: item.id })}
                            >
                              {t(UIDIY_INTENSITY_KEY[item.id])}
                            </button>
                          ))}
                        </div>
                      </div>
                      <ColorPicker
                        label={t('uidiyColorsBgPickerLabel')}
                        primary={appearance.customBgColor}
                        secondary={appearance.customBgSecondary}
                        harmony={appearance.customBgHarmony}
                        showContrast={false}
                        onChange={({ primary, secondary, harmony }) =>
                          patchAppearance(
                            {
                              bg: 'custom',
                              customBgColor: primary,
                              customBgSecondary: secondary,
                              customBgHarmony: harmony,
                            },
                            'bg-picker',
                          )
                        }
                      />
                    </div>
                  )}
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyColorsAuroraTitle')}</h4>
                    <span>{t('uidiyColorsAuroraMeta')}</span>
                  </div>
                  <div className="el-studio-opt-grid" role="radiogroup" aria-label={t('uidiyColorsAuroraAria')} onKeyDown={onRadioGroupKeyDown}>
                    {CANVAS_AURORAS.map((item) => {
                      const active = appearance.canvasAurora === item.id
                      const keys = UIDIY_AURORA_KEYS[item.id]
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={'el-studio-opt-card' + (active ? ' is-active' : '')}
                          onClick={() => patchAppearance({ canvasAurora: item.id })}
                        >
                          <strong>{t(keys.label)}</strong>
                          <small>{t(keys.hint)}</small>
                        </button>
                      )
                    })}
                  </div>
                  <div className="el-studio-opt-grid" role="radiogroup" aria-label={t('uidiyColorsTextureAria')} onKeyDown={onRadioGroupKeyDown}>
                    {CANVAS_TEXTURES.map((item) => {
                      const active = appearance.canvasTexture === item.id
                      const keys = UIDIY_TEXTURE_KEYS[item.id]
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={'el-studio-opt-card' + (active ? ' is-active' : '')}
                          onClick={() => patchAppearance({ canvasTexture: item.id })}
                        >
                          <strong>{t(keys.label)}</strong>
                          <small>{t(keys.hint)}</small>
                        </button>
                      )
                    })}
                  </div>
                </section>
              </div>
            )}

            {/* TAB 4: BUTTONS & INPUTS */}
            {tab === 'buttons' && (
              <div className="el-studio-pane" role="tabpanel" aria-label={t('uidiyTabButtons')}>
                {buttonCustom > 0 && (
                  <div className="el-studio-sec-bar">
                    <span>{t('uidiyButtonsSectionCount', { count: buttonCustom })}</span>
                    <button
                      type="button"
                      className="el-studio-link-btn"
                      onClick={() => handleResetSection('buttons', t('uidiyButtonsSectionName'))}
                    >
                      {t('uidiyButtonsResetBtn')}
                    </button>
                  </div>
                )}

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyButtonPresetsTitle', { count: BUTTON_PRESETS.length })}</h4>
                    <span>{t('uidiyButtonPresetsHint')}</span>
                  </div>
                  <div className="el-studio-subpreset-grid" role="group" aria-label={t('uidiyButtonPresetsAria')}>
                    {BUTTON_PRESETS.map((sub) => {
                      const active = isSubPresetMatched(appearance, sub.patch)
                      const label = t(UIDIY_SUBPRESET_KEY[sub.id]!)
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          className={'el-studio-subpreset' + (active ? ' is-active' : '')}
                          onClick={() => {
                            patchAppearance(sub.patch)
                            flashNotice(t('uidiyToastButtonPresetApplied', { label }))
                          }}
                        >
                          <span className="el-studio-preset-dots" aria-hidden="true">
                            {sub.swatches.map((c, i) => (
                              <span key={i} style={{ backgroundColor: c }} />
                            ))}
                          </span>
                          <span>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyButtonsColorTitle')}</h4>
                    <span>{t('uidiyButtonsColorHint')}</span>
                  </div>
                  <div className="el-studio-seg-2" role="radiogroup" aria-label={t('uidiyButtonsColorModeAria')} onKeyDown={onRadioGroupKeyDown}>
                    {BUTTON_COLOR_MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="radio"
                        aria-checked={appearance.buttonColorMode === m.id}
                        tabIndex={appearance.buttonColorMode === m.id ? 0 : -1}
                        className={'el-studio-seg-btn' + (appearance.buttonColorMode === m.id ? ' is-active' : '')}
                        onClick={() => {
                          patchAppearance({ buttonColorMode: m.id })
                          if (m.id === 'custom') setBtnPickerOpen(true)
                        }}
                      >
                        {t(UIDIY_BTN_COLOR_MODE_KEY[m.id])}
                      </button>
                    ))}
                  </div>
                  <p className="el-studio-micro-hint">{t('uidiyButtonsQuickSwatchLabel')}</p>
                  <div className="el-studio-quick-swatches">
                    {BUTTON_COLOR_SWATCHES.map((sw) => {
                      const label = t(UIDIY_SWATCH_KEY[sw.id] ?? 'ucSwTerracotta')
                      const active =
                        appearance.buttonColorMode === 'custom' &&
                        appearance.customButtonPrimary.toLowerCase() === sw.primary.toLowerCase()
                      return (
                        <button
                          key={sw.id}
                          type="button"
                          className={'el-studio-orb-swatch' + (active ? ' is-active' : '')}
                          style={{
                            background: `linear-gradient(135deg, ${sw.primary}, ${sw.secondary})`,
                            color: readableOnColor(sw.primary),
                          }}
                          title={t('uidiyButtonsQuickSwatchTitle', { label })}
                          aria-label={t('uidiyButtonsQuickSwatchAria', { label })}
                          aria-pressed={active}
                          onClick={() =>
                            patchAppearance({
                              buttonColorMode: 'custom',
                              customButtonPrimary: sw.primary,
                              customButtonSecondary: sw.secondary,
                              customButtonHarmony: 'manual',
                            })
                          }
                        >
                          {active && <Glyph name="check" size={11} />}
                        </button>
                      )
                    })}
                    <button
                      type="button"
                      className="el-studio-link-btn"
                      onClick={() => setBtnPickerOpen((v) => !v)}
                    >
                      {btnPickerOpen ? t('uidiyColorsClosePicker') : t('uidiyColorsOpenPicker')}
                    </button>
                  </div>
                  {btnPickerOpen && (
                    <ColorPicker
                      label={t('uidiyButtonsColorPickerLabel')}
                      primary={appearance.customButtonPrimary}
                      secondary={appearance.customButtonSecondary}
                      harmony={appearance.customButtonHarmony}
                      angle={appearance.customButtonAngle}
                      onAngleChange={(angle) => patchAppearance({ buttonColorMode: 'custom', customButtonAngle: angle })}
                      onChange={({ primary, secondary, harmony }) =>
                        patchAppearance(
                          {
                            buttonColorMode: 'custom',
                            customButtonPrimary: primary,
                            customButtonSecondary: secondary,
                            customButtonHarmony: harmony,
                          },
                          'btn-picker',
                        )
                      }
                    />
                  )}
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyButtonsStylesTitle', { count: BUTTON_STYLES.length })}</h4>
                    <span>{t('uidiyButtonsStylesHint')}</span>
                  </div>

                  {/* Live Button Fitting Bench */}
                  <div className="el-studio-bench" role="group" aria-label={t('uidiyButtonsBenchAria')}>
                    <button type="button" className="lm-btn primary">
                      {t('uidiyButtonsBenchPrimary')}
                    </button>
                    <button type="button" className="lm-btn">
                      {t('uidiyButtonsBenchSecondary')}
                    </button>
                    <button type="button" className="lm-btn ghost">
                      {t('uidiyButtonsBenchGhost')}
                    </button>
                  </div>

                  <div className="el-studio-filter-row" role="tablist" aria-label={t('uidiyButtonsCategoryAria')} onKeyDown={onSubTabListKeyDown}>
                    {BUTTON_STYLE_CATEGORIES.map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        role="tab"
                        aria-selected={btnCatFilter === cat.id}
                        tabIndex={btnCatFilter === cat.id ? 0 : -1}
                        className={'el-studio-chip' + (btnCatFilter === cat.id ? ' is-active' : '')}
                        onClick={() => setBtnCatFilter(cat.id)}
                      >
                        {t(UIDIY_BUTTON_CAT_KEY[cat.id])}
                      </button>
                    ))}
                  </div>

                  <div className="el-studio-opt-grid" role="tabpanel" aria-label={t('uidiyButtonsCategoryAria')}>
                    {filteredButtons.map((item) => {
                      const active = appearance.buttonStyle === item.id
                      const keys = UIDIY_BUTTON_KEYS[item.id]
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={'el-studio-opt-card' + (active ? ' is-active' : '')}
                          aria-pressed={active}
                          onMouseEnter={() => setHoverButtonStyle(item.id)}
                          onMouseLeave={() => setHoverButtonStyle(null)}
                          onFocus={() => setHoverButtonStyle(item.id)}
                          onBlur={() => setHoverButtonStyle(null)}
                          onClick={() => {
                            setHoverButtonStyle(null)
                            patchAppearance({ buttonStyle: item.id })
                          }}
                        >
                          <strong>{t(keys.label)}</strong>
                          <small>{t(keys.hint)}</small>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyButtonsShapeTitle')}</h4>
                  </div>
                  <div className="el-studio-seg-4" role="radiogroup" aria-label={t('uidiyButtonsShapeAria')} onKeyDown={onRadioGroupKeyDown}>
                    {BUTTON_SHAPES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={appearance.buttonShape === item.id}
                        tabIndex={appearance.buttonShape === item.id ? 0 : -1}
                        className={'el-studio-seg-btn' + (appearance.buttonShape === item.id ? ' is-active' : '')}
                        onClick={() => patchAppearance({ buttonShape: item.id })}
                      >
                        {t(UIDIY_BUTTON_SHAPE_KEY[item.id])}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="el-studio-sec">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyInputsTitle', { count: INPUT_STYLES.length })}</h4>
                  </div>
                  <div className="el-studio-opt-grid" role="radiogroup" aria-label={t('uidiyInputsAria')} onKeyDown={onRadioGroupKeyDown}>
                    {INPUT_STYLES.map((item) => {
                      const active = appearance.inputStyle === item.id
                      const keys = UIDIY_INPUT_KEYS[item.id]
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={'el-studio-opt-card' + (active ? ' is-active' : '')}
                          onClick={() => patchAppearance({ inputStyle: item.id })}
                        >
                          <strong>{t(keys.label)}</strong>
                          <small>{t(keys.hint)}</small>
                        </button>
                      )
                    })}
                  </div>
                </section>
              </div>
            )}

            {/* TAB 5: COMPONENTS & SCALE */}
            {tab === 'components' && (
              <div className="el-studio-pane" role="tabpanel" aria-label={t('uidiyTabComponents')}>
                <div className="el-studio-jumpbar" role="navigation" aria-label={t('uidiyJumpBarAria')}>
                  {COMPONENT_ANCHORS.map((anchor) => (
                    <button
                      key={anchor.id}
                      type="button"
                      className="el-studio-jump-btn"
                      onClick={() => jumpToAnchor(anchor.id)}
                    >
                      {t(anchor.labelKey)}
                    </button>
                  ))}
                </div>

                {compCustom > 0 && (
                  <div className="el-studio-sec-bar">
                    <span>{t('uidiyCompSectionCount', { count: compCustom })}</span>
                    <button
                      type="button"
                      className="el-studio-link-btn"
                      onClick={() => handleResetSection('components', t('uidiyCompSectionName'))}
                    >
                      {t('uidiyCompResetBtn')}
                    </button>
                  </div>
                )}

                <section className="el-studio-sec" data-anchor="cmp-presets">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyCompPresetsTitle', { count: COMPONENT_PRESETS.length })}</h4>
                    <span>{t('uidiyCompPresetsHint')}</span>
                  </div>
                  <div className="el-studio-subpreset-grid" role="group" aria-label={t('uidiyCompPresetsAria')}>
                    {COMPONENT_PRESETS.map((sub) => {
                      const active = isSubPresetMatched(appearance, sub.patch)
                      const label = t(UIDIY_SUBPRESET_KEY[sub.id]!)
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          className={'el-studio-subpreset' + (active ? ' is-active' : '')}
                          onClick={() => {
                            patchAppearance(sub.patch)
                            flashNotice(t('uidiyToastCompPresetApplied', { label }))
                          }}
                        >
                          <span className="el-studio-preset-dots" aria-hidden="true">
                            {sub.swatches.map((c, i) => (
                              <span key={i} style={{ backgroundColor: c }} />
                            ))}
                          </span>
                          <span>{label}</span>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="el-studio-sec" data-anchor="cmp-shell">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyShellStyleTitle', { count: SHELL_STYLES.length })}</h4>
                    <span>{t('uidiyShellStyleHint')}</span>
                  </div>
                  <div className="el-studio-opt-grid" role="radiogroup" aria-label={t('uidiyShellStyleAria')} onKeyDown={onRadioGroupKeyDown}>
                    {SHELL_STYLES.map((item) => {
                      const active = appearance.shellStyle === item.id
                      const keys = UIDIY_SHELL_KEYS[item.id]
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={'el-studio-opt-card' + (active ? ' is-active' : '')}
                          onClick={() => patchAppearance({ shellStyle: item.id })}
                        >
                          <strong>{t(keys.label)}</strong>
                          <small>{t(keys.hint)}</small>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="el-studio-sec" data-anchor="cmp-cards">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyCardsTitle', { count: CARD_STYLES.length })}</h4>
                  </div>
                  <div className="el-studio-opt-grid" role="radiogroup" aria-label={t('uidiyCardsAria')} onKeyDown={onRadioGroupKeyDown}>
                    {CARD_STYLES.map((item) => {
                      const active = appearance.cardStyle === item.id
                      const keys = UIDIY_CARD_KEYS[item.id]
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={'el-studio-opt-card' + (active ? ' is-active' : '')}
                          onClick={() => patchAppearance({ cardStyle: item.id })}
                        >
                          <strong>{t(keys.label)}</strong>
                          <small>{t(keys.hint)}</small>
                        </button>
                      )
                    })}
                  </div>
                  <div className="el-studio-inline-row">
                    <span>{t('uidiyCardStripTitle')}</span>
                    <div className="el-studio-seg-3" role="radiogroup" aria-label={t('uidiyCardStripAria')} onKeyDown={onRadioGroupKeyDown}>
                      {CARD_STRIPS.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={appearance.cardStrip === item.id}
                          tabIndex={appearance.cardStrip === item.id ? 0 : -1}
                          className={'el-studio-seg-btn' + (appearance.cardStrip === item.id ? ' is-active' : '')}
                          onClick={() => patchAppearance({ cardStrip: item.id })}
                        >
                          {t(UIDIY_STRIP_KEY[item.id])}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <section className="el-studio-sec" data-anchor="cmp-nav">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyNavStyleTitle', { count: NAV_STYLES.length })}</h4>
                  </div>
                  <div className="el-studio-opt-grid" role="radiogroup" aria-label={t('uidiyNavStyleAria')} onKeyDown={onRadioGroupKeyDown}>
                    {NAV_STYLES.map((item) => {
                      const active = appearance.navStyle === item.id
                      const keys = UIDIY_NAV_KEYS[item.id]
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={'el-studio-opt-card' + (active ? ' is-active' : '')}
                          onClick={() => patchAppearance({ navStyle: item.id })}
                        >
                          <strong>{t(keys.label)}</strong>
                          <small>{t(keys.hint)}</small>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="el-studio-sec" data-anchor="cmp-tags">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyTagsTitle')}</h4>
                  </div>
                  <div className="el-studio-seg-5" role="radiogroup" aria-label={t('uidiyTagsStyleAria')} onKeyDown={onRadioGroupKeyDown}>
                    {TAG_STYLES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={appearance.tagStyle === item.id}
                        tabIndex={appearance.tagStyle === item.id ? 0 : -1}
                        className={'el-studio-seg-btn' + (appearance.tagStyle === item.id ? ' is-active' : '')}
                        onClick={() => patchAppearance({ tagStyle: item.id })}
                      >
                        {t(UIDIY_TAG_STYLE_KEY[item.id])}
                      </button>
                    ))}
                  </div>
                  <div className="el-studio-seg-3" role="radiogroup" aria-label={t('uidiyTagsShapeAria')} onKeyDown={onRadioGroupKeyDown}>
                    {TAG_SHAPES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={appearance.tagShape === item.id}
                        tabIndex={appearance.tagShape === item.id ? 0 : -1}
                        className={'el-studio-seg-btn' + (appearance.tagShape === item.id ? ' is-active' : '')}
                        onClick={() => patchAppearance({ tagShape: item.id })}
                      >
                        {t(UIDIY_TAG_SHAPE_KEY[item.id])}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="el-studio-sec" data-anchor="cmp-controls">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyControlsTitle')}</h4>
                  </div>
                  <div className="el-studio-seg-4" role="radiogroup" aria-label={t('uidiyControlsAria')} onKeyDown={onRadioGroupKeyDown}>
                    {CONTROL_STYLES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={appearance.controlStyle === item.id}
                        tabIndex={appearance.controlStyle === item.id ? 0 : -1}
                        className={'el-studio-seg-btn' + (appearance.controlStyle === item.id ? ' is-active' : '')}
                        onClick={() => patchAppearance({ controlStyle: item.id })}
                      >
                        {t(UIDIY_CONTROL_KEY[item.id])}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="el-studio-sec" data-anchor="cmp-tables">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyTabsStyleTitle')}</h4>
                  </div>
                  <div className="el-studio-seg-5" role="radiogroup" aria-label={t('uidiyTabsStyleAria')} onKeyDown={onRadioGroupKeyDown}>
                    {TAB_STYLES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={appearance.tabStyle === item.id}
                        tabIndex={appearance.tabStyle === item.id ? 0 : -1}
                        className={'el-studio-seg-btn' + (appearance.tabStyle === item.id ? ' is-active' : '')}
                        onClick={() => patchAppearance({ tabStyle: item.id })}
                      >
                        {t(UIDIY_TAB_STYLE_KEY[item.id])}
                      </button>
                    ))}
                  </div>
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyTablesTitle')}</h4>
                  </div>
                  <div className="el-studio-seg-4" role="radiogroup" aria-label={t('uidiyTablesAria')} onKeyDown={onRadioGroupKeyDown}>
                    {TABLE_STYLES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={appearance.tableStyle === item.id}
                        tabIndex={appearance.tableStyle === item.id ? 0 : -1}
                        className={'el-studio-seg-btn' + (appearance.tableStyle === item.id ? ' is-active' : '')}
                        onClick={() => patchAppearance({ tableStyle: item.id })}
                      >
                        {t(UIDIY_TABLE_STYLE_KEY[item.id])}
                      </button>
                    ))}
                  </div>
                </section>

                <section className="el-studio-sec" data-anchor="cmp-scale">
                  <div className="el-studio-sec-head">
                    <h4>{t('uidiyScaleTitle')}</h4>
                  </div>

                  <div className="el-studio-scale-row">
                    <span>{t('uidiyRadiusLabel')}</span>
                    <div className="el-studio-seg-4" role="radiogroup" aria-label={t('uidiyRadiusLabel')} onKeyDown={onRadioGroupKeyDown}>
                      {RADII.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={appearance.radius === item.id}
                          tabIndex={appearance.radius === item.id ? 0 : -1}
                          className={'el-studio-seg-btn' + (appearance.radius === item.id ? ' is-active' : '')}
                          onClick={() => patchAppearance({ radius: item.id })}
                        >
                          {t(UIDIY_RADIUS_KEY[item.id])}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="el-studio-scale-row">
                    <span>{t('uidiyDensityLabel')}</span>
                    <div className="el-studio-seg-3" role="radiogroup" aria-label={t('uidiyDensityLabel')} onKeyDown={onRadioGroupKeyDown}>
                      {DENSITIES.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={appearance.density === item.id}
                          tabIndex={appearance.density === item.id ? 0 : -1}
                          className={'el-studio-seg-btn' + (appearance.density === item.id ? ' is-active' : '')}
                          onClick={() => patchAppearance({ density: item.id })}
                        >
                          {t(UIDIY_DENSITY_KEY[item.id])}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="el-studio-scale-row">
                    <span>{t('uidiyInkToneLabel')}</span>
                    <div className="el-studio-seg-4" role="radiogroup" aria-label={t('uidiyInkToneLabel')} onKeyDown={onRadioGroupKeyDown}>
                      {INK_TONES.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={appearance.inkTone === item.id}
                          tabIndex={appearance.inkTone === item.id ? 0 : -1}
                          className={'el-studio-seg-btn' + (appearance.inkTone === item.id ? ' is-active' : '')}
                          onClick={() => patchAppearance({ inkTone: item.id })}
                        >
                          {t(UIDIY_INK_KEY[item.id])}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="el-studio-scale-row">
                    <span>{t('uidiyElevationLabel')}</span>
                    <div className="el-studio-seg-4" role="radiogroup" aria-label={t('uidiyElevationLabel')} onKeyDown={onRadioGroupKeyDown}>
                      {ELEVATIONS.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={appearance.elevation === item.id}
                          tabIndex={appearance.elevation === item.id ? 0 : -1}
                          className={'el-studio-seg-btn' + (appearance.elevation === item.id ? ' is-active' : '')}
                          onClick={() => patchAppearance({ elevation: item.id })}
                        >
                          {t(UIDIY_ELEVATION_KEY[item.id])}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="el-studio-scale-row">
                    <span>{t('uidiyMotionLabel')}</span>
                    <div className="el-studio-seg-4" role="radiogroup" aria-label={t('uidiyMotionLabel')} onKeyDown={onRadioGroupKeyDown}>
                      {MOTIONS.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="radio"
                          aria-checked={appearance.motion === item.id}
                          tabIndex={appearance.motion === item.id ? 0 : -1}
                          className={'el-studio-seg-btn' + (appearance.motion === item.id ? ' is-active' : '')}
                          onClick={() => patchAppearance({ motion: item.id })}
                        >
                          {t(UIDIY_MOTION_KEY[item.id])}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              </div>
            )}
          </div>

          {/* Pinned JSON import drawer directly above footer so it is always immediately visible */}
          {importOpen && (
            <div className="el-studio-import-box">
              <strong>{t('uidiyImportPromptTitle')}</strong>
              <textarea
                ref={importTextareaRef}
                rows={4}
                value={importDraft}
                aria-label={t('uidiyImportPromptTitle')}
                placeholder={t('uidiyImportPlaceholder')}
                onChange={(e) => setImportDraft(e.target.value)}
              />
              <div className="el-studio-import-acts">
                <button type="button" className="el-studio-vault-btn is-primary" onClick={handleImportRecipe}>
                  {t('uidiyImportApply')}
                </button>
                <button type="button" className="el-studio-vault-btn" onClick={closeImport}>
                  {t('cancel')}
                </button>
              </div>
            </div>
          )}

          {/* Micro-toast notice bar */}
          {(notice || resetBackup) && (
            <div className="el-studio-notice" role="status" aria-live="polite">
              <span>{notice}</span>
              {resetBackup && (
                <button type="button" className="el-studio-link-btn" onClick={handleUndoReset}>
                  {t('uidiyUndoResetBtn')}
                </button>
              )}
            </div>
          )}

          {/* Footer actions */}
          <footer className="el-studio-foot">
            <button
              type="button"
              className={'el-studio-foot-btn' + (comparing ? ' is-active' : '')}
              onClick={() => setComparing((v) => !v)}
            >
              {comparing ? t('uidiyExitCompare') : t('uidiyCompareDefault')}
            </button>
            <button type="button" className="el-studio-foot-btn" onClick={handleExportRecipe}>
              {t('uidiyExportRecipe')}
            </button>
            <button
              ref={importTriggerRef}
              type="button"
              className="el-studio-foot-btn"
              onClick={() => (importOpen ? closeImport() : setImportOpen(true))}
            >
              {t('uidiyImportRecipe')}
            </button>
            <button
              type="button"
              className="el-studio-foot-btn is-reset"
              disabled={totalCustom === 0}
              onClick={handleResetAll}
            >
              {t('uidiyResetAll')}
            </button>
          </footer>
        </>
      )}
    </aside>,
    document.body,
  )
}

export { deriveHarmonySecondary }
