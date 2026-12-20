/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { copyText } from './export'
import { Glyph } from './glyphs'
import { useT } from './i18n'
import {
  UIDIY_ANGLE_HINT_KEY,
  UIDIY_COLLECTION_KEY,
  UIDIY_HARMONY_KEYS,
  UIDIY_SHADE_KEY,
  UIDIY_SWATCH_KEY,
} from './uidiy-catalog'
import {
  GRADIENT_ANGLES,
  STUDIO_COLOR_COLLECTIONS,
  contrastRatio,
  deriveHarmonySecondary,
  generateShadeRamp,
  hexToHsv,
  hexToRgb,
  hsvToHex,
  normalizeHex,
  readableOnColor,
  type GradientAngle,
  type HarmonyMode,
  type StudioSwatch,
} from './uidiy-color'
import { HARMONY_MODES, pushRecentColor, readRecentColors } from './uidiy-theme'

export type ColorPickerValue = {
  primary: string
  secondary: string
  harmony: HarmonyMode
}

export type QuickSwatch = StudioSwatch

function SwapMiniIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 7h12m0 0-3-3m3 3-3 3M16 13H4m0 0 3 3m-3-3 3-3" />
    </svg>
  )
}

function PipetteIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m13.5 3.5 3 3-8.5 8.5-3.5.5.5-3.5 8.5-8.5Z" />
      <path d="m11 6 3 3" />
    </svg>
  )
}

type EyeDropperCtor = new () => { open: (options?: { signal?: AbortSignal }) => Promise<{ sRGBHex: string }> }

/**
 * Artisan 2D HSV Color Picker (zero native input[type="color"]):
 * - Dual-tone gradient ribbon with stop switching, one-click swap, and WCAG contrast grade;
 * - 2D HSV saturation x value canvas with pointer capture and keyboard nudging;
 * - 360-degree spectrum hue slider + 5-step auto shade ramp;
 * - Exact HEX input + RGB readout + screen EyeDropper + copy + 4 harmony modes + 4 angles;
 * - 5 curated color collections + recent custom colors strip.
 */
function moveCompositeOption(event: ReactKeyboardEvent<HTMLDivElement>, role: 'radio' | 'tab') {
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

export function ColorPicker({
  label,
  primary,
  secondary,
  harmony,
  onChange,
  angle = '135deg',
  onAngleChange,
  showContrast = true,
  showCollections = true,
  swatches,
}: {
  label: string
  primary: string
  secondary: string
  harmony: HarmonyMode
  onChange: (next: ColorPickerValue) => void
  angle?: GradientAngle
  onAngleChange?: (angle: GradientAngle) => void
  showContrast?: boolean
  showCollections?: boolean
  swatches?: readonly QuickSwatch[]
}) {
  const t = useT()
  const [activeStop, setActiveStop] = useState<'primary' | 'secondary'>('primary')
  const currentHex = activeStop === 'secondary' && harmony === 'manual' ? secondary : primary
  const [hsv, setHsv] = useState(() => hexToHsv(currentHex))
  const [hexDraft, setHexDraft] = useState(currentHex.toUpperCase())
  const [copied, setCopied] = useState(false)
  const [collectionId, setCollectionId] = useState<string>(STUDIO_COLOR_COLLECTIONS[0].id)
  const [recentColors, setRecentColors] = useState<string[]>([])
  const [hasEyeDropper, setHasEyeDropper] = useState(false)

  const canvasRef = useRef<HTMLDivElement>(null)
  const hueRef = useRef<HTMLDivElement>(null)
  const lastCommittedRef = useRef<{ hex: string; stopKey: 'primary' | 'secondary' }>({
    hex: currentHex,
    stopKey: activeStop === 'secondary' && harmony === 'manual' ? 'secondary' : 'primary',
  })

  useEffect(() => {
    setRecentColors(readRecentColors())
    setHasEyeDropper(typeof window !== 'undefined' && 'EyeDropper' in window)
  }, [])

  useEffect(() => {
    const stopKey = activeStop === 'secondary' && harmony === 'manual' ? 'secondary' : 'primary'
    const target = stopKey === 'secondary' ? secondary : primary
    setHexDraft(target.toUpperCase())
    // Skip re-deriving HSV from our own 8-bit RGB round-trip so dragging in dark/low-sat canvas regions preserves Hue.
    if (
      target.toLowerCase() === lastCommittedRef.current.hex.toLowerCase() &&
      stopKey === lastCommittedRef.current.stopKey
    ) {
      return
    }
    const synced = hexToHsv(target)
    setHsv((prev) => {
      const keepHue = synced.s === 0 || synced.v === 0 ? prev.h : synced.h
      return { h: keepHue, s: synced.s, v: synced.v }
    })
    lastCommittedRef.current = { hex: target, stopKey }
  }, [primary, secondary, harmony, activeStop])

  useEffect(() => {
    if (harmony !== 'manual' && activeStop === 'secondary') {
      setActiveStop('primary')
    }
  }, [harmony, activeStop])

  const recordRecent = useCallback((hex: string) => {
    setRecentColors(pushRecentColor(hex))
  }, [])

  const emitHex = useCallback(
    (nextHex: string, stop: 'primary' | 'secondary' = activeStop, mode: HarmonyMode = harmony) => {
      const stopKey = stop === 'secondary' && mode === 'manual' ? 'secondary' : 'primary'
      lastCommittedRef.current = { hex: nextHex, stopKey }
      if (stopKey === 'secondary') {
        onChange({ primary, secondary: nextHex, harmony: 'manual' })
        return
      }
      const nextSecondary = mode === 'manual' ? secondary : deriveHarmonySecondary(nextHex, mode)
      onChange({ primary: nextHex, secondary: nextSecondary, harmony: mode })
    },
    [activeStop, harmony, onChange, primary, secondary],
  )

  const commitHsv = useCallback(
    (next: { h: number; s: number; v: number }) => {
      setHsv(next)
      const hex = hsvToHex(next)
      setHexDraft(hex.toUpperCase())
      emitHex(hex)
    },
    [emitHex],
  )

  const updateCanvasFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const box = canvasRef.current?.getBoundingClientRect()
      if (!box || box.width <= 0 || box.height <= 0) return
      const s = Math.round(Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * 100)
      const v = Math.round(Math.min(1, Math.max(0, 1 - (clientY - box.top) / box.height)) * 100)
      commitHsv({ h: hsv.h, s, v })
    },
    [commitHsv, hsv.h],
  )

  const updateHueFromClient = useCallback(
    (clientX: number) => {
      const box = hueRef.current?.getBoundingClientRect()
      if (!box || box.width <= 0) return
      const ratio = Math.min(1, Math.max(0, (clientX - box.left) / box.width))
      const h = Math.round(ratio * 359)
      commitHsv({ h, s: hsv.s, v: hsv.v })
    },
    [commitHsv, hsv.s, hsv.v],
  )

  const onCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture?.(event.pointerId)
    updateCanvasFromClient(event.clientX, event.clientY)
  }
  const onCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return
    updateCanvasFromClient(event.clientX, event.clientY)
  }
  const onCanvasPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    recordRecent(lastCommittedRef.current.hex)
  }
  const onCanvasPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId)
    }
  }
  const onCanvasKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 10 : 2
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      commitHsv({ ...hsv, s: Math.min(100, hsv.s + step) })
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      commitHsv({ ...hsv, s: Math.max(0, hsv.s - step) })
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      commitHsv({ ...hsv, v: Math.min(100, hsv.v + step) })
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      commitHsv({ ...hsv, v: Math.max(0, hsv.v - step) })
    }
  }

  const onHuePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture?.(event.pointerId)
    updateHueFromClient(event.clientX)
  }
  const onHuePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return
    updateHueFromClient(event.clientX)
  }
  const onHuePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    recordRecent(lastCommittedRef.current.hex)
  }
  const onHuePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId)
    }
  }
  const onHueKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 15 : 3
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault()
      commitHsv({ ...hsv, h: (hsv.h + step) % 360 })
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault()
      commitHsv({ ...hsv, h: (hsv.h - step + 360) % 360 })
    }
  }

  const onHexChange = (raw: string) => {
    setHexDraft(raw)
    const parsed = normalizeHex(raw)
    if (parsed && raw.replace(/^#/, '').trim().length === 6) {
      setHsv(hexToHsv(parsed))
      emitHex(parsed)
      recordRecent(parsed)
    }
  }

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)
  const eyeDropperAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      eyeDropperAbortRef.current?.abort()
    }
  }, [])

  const onHexBlur = () => {
    const parsed = normalizeHex(hexDraft)
    if (parsed) {
      setHexDraft(parsed.toUpperCase())
      if (parsed.toLowerCase() !== currentHex.toLowerCase()) {
        setHsv(hexToHsv(parsed))
        emitHex(parsed)
        recordRecent(parsed)
      }
    } else {
      setHexDraft(currentHex.toUpperCase())
    }
  }

  const copyHex = () => {
    void copyText(currentHex.toUpperCase()).then((ok) => {
      if (!ok || !mountedRef.current) return
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopied(false)
      }, 1200)
    })
  }

  const pickWithEyeDropper = async () => {
    const Ctor = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper
    if (!Ctor) return
    eyeDropperAbortRef.current?.abort()
    const controller = new AbortController()
    eyeDropperAbortRef.current = controller
    try {
      const { sRGBHex } = await new Ctor().open({ signal: controller.signal })
      if (!mountedRef.current || controller.signal.aborted) return
      const parsed = normalizeHex(sRGBHex)
      if (parsed) {
        setHsv(hexToHsv(parsed))
        setHexDraft(parsed.toUpperCase())
        emitHex(parsed)
        recordRecent(parsed)
      }
    } catch {
      // User canceled eyedropper.
    }
  }

  const swapStops = () => {
    onChange({ primary: secondary, secondary: primary, harmony: 'manual' })
    recordRecent(secondary)
  }

  const switchHarmony = (mode: HarmonyMode) => {
    const nextSecondary = mode === 'manual' ? secondary : deriveHarmonySecondary(primary, mode)
    if (mode !== 'manual') setActiveStop('primary')
    onChange({ primary, secondary: nextSecondary, harmony: mode })
  }

  const applySwatch = (swatch: StudioSwatch) => {
    setActiveStop('primary')
    const nextSecondary =
      harmony === 'manual'
        ? swatch.secondary ?? deriveHarmonySecondary(swatch.primary, 'analogous')
        : deriveHarmonySecondary(swatch.primary, harmony)
    onChange({ primary: swatch.primary, secondary: nextSecondary, harmony })
    recordRecent(swatch.primary)
  }

  const swatchLabel = (id: string) => {
    const key = UIDIY_SWATCH_KEY[id]
    return key ? t(key) : id
  }

  const fgOnPrimary = readableOnColor(primary)
  const ratio = contrastRatio(primary, fgOnPrimary)
  const contrastGrade = ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : t('uidiyCpContrastLarge')
  const rgb = useMemo(() => hexToRgb(currentHex), [currentHex])
  const shadeRamp = useMemo(() => generateShadeRamp(currentHex), [currentHex])
  const activeCollection = useMemo(
    () => STUDIO_COLOR_COLLECTIONS.find((item) => item.id === collectionId) ?? STUDIO_COLOR_COLLECTIONS[0],
    [collectionId],
  )
  const activeCollectionLabel = t(UIDIY_COLLECTION_KEY[activeCollection.id] ?? 'uidiyColSignature')

  return (
    <div className="el-cp" role="group" aria-label={label}>
      <div
        className="el-cp-ribbon"
        data-ink={fgOnPrimary === '#ffffff' ? 'light' : 'dark'}
        style={{ background: `linear-gradient(${angle}, ${primary}, ${secondary})`, color: fgOnPrimary }}
      >
        <div className="el-cp-ribbon-stops">
          <button
            type="button"
            className={`el-cp-stop${activeStop === 'primary' ? ' is-active' : ''}`}
            onClick={() => setActiveStop('primary')}
          >
            <span className="el-cp-stop-dot" style={{ background: primary }} />
            <span>{primary.toUpperCase()}</span>
          </button>
          <button
            type="button"
            className="el-cp-swap-btn"
            onClick={swapStops}
            aria-label={t('uidiyCpSwapAria')}
            title={t('uidiyCpSwapTitle')}
          >
            <SwapMiniIcon />
          </button>
          <button
            type="button"
            className={`el-cp-stop${activeStop === 'secondary' && harmony === 'manual' ? ' is-active' : ''}`}
            onClick={() => {
              if (harmony !== 'manual') {
                onChange({ primary, secondary, harmony: 'manual' })
              }
              setActiveStop('secondary')
            }}
            title={harmony === 'manual' ? t('uidiyCpEditEndTitle') : t('uidiyCpSwitchManualTitle')}
          >
            <span className="el-cp-stop-dot" style={{ background: secondary }} />
            <span>{secondary.toUpperCase()}</span>
          </button>
        </div>

        {showContrast && (
          <span className="el-cp-contrast" title={t('uidiyCpContrastTitle', { ratio: ratio.toFixed(1) })}>
            {contrastGrade} {ratio.toFixed(1)}
          </span>
        )}
      </div>

      <div
        ref={canvasRef}
        role="slider"
        tabIndex={0}
        aria-label={t('uidiyCpCanvasAria', { label })}
        aria-valuetext={t('uidiyCpCanvasValueText', { h: hsv.h, s: hsv.s, v: hsv.v })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={hsv.s}
        className="el-cp-canvas"
        style={{ backgroundColor: `hsl(${hsv.h} 100% 50%)` }}
        onPointerDown={onCanvasPointerDown}
        onPointerMove={onCanvasPointerMove}
        onPointerUp={onCanvasPointerUp}
        onPointerCancel={onCanvasPointerCancel}
        onKeyDown={onCanvasKeyDown}
      >
        <span className="el-cp-canvas-white" aria-hidden="true" />
        <span className="el-cp-canvas-black" aria-hidden="true" />
        <span className="el-cp-hsv-readout" aria-hidden="true">
          H {hsv.h}° · S {hsv.s}% · V {hsv.v}%
        </span>
        <span
          className="el-cp-reticle"
          style={{
            left: `${hsv.s}%`,
            top: `${100 - hsv.v}%`,
            backgroundColor: currentHex,
          }}
          aria-hidden="true"
        />
      </div>

      <div
        ref={hueRef}
        role="slider"
        tabIndex={0}
        aria-label={t('uidiyCpHueAria', { label })}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={hsv.h}
        aria-valuetext={`${hsv.h}°`}
        className="el-cp-hue"
        onPointerDown={onHuePointerDown}
        onPointerMove={onHuePointerMove}
        onPointerUp={onHuePointerUp}
        onPointerCancel={onHuePointerCancel}
        onKeyDown={onHueKeyDown}
      >
        <span
          className="el-cp-hue-thumb"
          style={{
            left: `${(hsv.h / 359) * 100}%`,
            backgroundColor: `hsl(${hsv.h} 100% 50%)`,
          }}
          aria-hidden="true"
        />
      </div>

      <div className="el-cp-ramp" role="group" aria-label={t('uidiyCpRampAria', { label })}>
        {shadeRamp.map((step) => {
          const isCurrent = step.hex.toLowerCase() === currentHex.toLowerCase()
          const stepLabel = t(UIDIY_SHADE_KEY[step.step])
          return (
            <button
              key={step.step}
              type="button"
              className={`el-cp-ramp-chip${isCurrent ? ' is-active' : ''}`}
              style={{ backgroundColor: step.hex, color: readableOnColor(step.hex) }}
              title={t('uidiyCpRampChipTitle', { step: stepLabel, hex: step.hex.toUpperCase() })}
              onClick={() => {
                setHsv(hexToHsv(step.hex))
                setHexDraft(step.hex.toUpperCase())
                emitHex(step.hex)
                recordRecent(step.hex)
              }}
            >
              <span>{stepLabel}</span>
            </button>
          )
        })}
      </div>

      <div className="el-cp-controls">
        <div className="el-cp-input-row">
          <div className="el-cp-hex-wrap">
            <span className="el-cp-hex-swatch" style={{ background: currentHex }} aria-hidden="true" />
            <input
              type="text"
              value={hexDraft}
              aria-label={t('uidiyCpHexAria', { label })}
              spellCheck={false}
              maxLength={7}
              onChange={(event) => onHexChange(event.target.value)}
              onBlur={onHexBlur}
              className="el-cp-hex-input"
            />
            <span className="el-cp-rgb-pill" aria-hidden="true">
              {rgb.r},{rgb.g},{rgb.b}
            </span>
            {hasEyeDropper && (
              <button
                type="button"
                onClick={() => void pickWithEyeDropper()}
                className="el-cp-hex-copy"
                aria-label={t('uidiyCpEyedropperAria')}
                title={t('uidiyCpEyedropperAria')}
              >
                <PipetteIcon />
              </button>
            )}
            <button
              type="button"
              onClick={copyHex}
              className="el-cp-hex-copy"
              aria-label={t('uidiyCpCopyHexAria')}
              title={copied ? t('copied') : t('uidiyCpCopyHexTitle')}
            >
              <Glyph name={copied ? 'check' : 'copy'} size={12} />
            </button>
          </div>
        </div>

        <div
          className="el-cp-harmonies"
          role="radiogroup"
          aria-label={t('uidiyCpHarmoniesAria')}
          onKeyDown={(e) => moveCompositeOption(e, 'radio')}
        >
          {HARMONY_MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={harmony === item.id}
              tabIndex={harmony === item.id ? 0 : -1}
              className={`el-cp-harmony-btn${harmony === item.id ? ' is-active' : ''}`}
              onClick={() => switchHarmony(item.id)}
              title={t(UIDIY_HARMONY_KEYS[item.id].hint)}
            >
              {t(UIDIY_HARMONY_KEYS[item.id].label)}
            </button>
          ))}
        </div>

        {onAngleChange && (
          <div
            className="el-cp-angle-row"
            role="radiogroup"
            aria-label={t('uidiyCpAnglesAria')}
            onKeyDown={(e) => moveCompositeOption(e, 'radio')}
          >
            <span className="el-cp-meta-label">{t('uidiyCpAngleLabel')}</span>
            <div className="el-cp-angles">
              {GRADIENT_ANGLES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={angle === item.id}
                  tabIndex={angle === item.id ? 0 : -1}
                  className={`el-cp-angle-btn${angle === item.id ? ' is-active' : ''}`}
                  onClick={() => onAngleChange(item.id)}
                  title={t(UIDIY_ANGLE_HINT_KEY[item.id])}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {swatches && swatches.length > 0 ? (
        <div className="el-cp-swatches" role="group" aria-label={t('uidiyCpSwatchesAria', { label })}>
          {swatches.map((swatch) => {
            const swatchSecondary = swatch.secondary ?? deriveHarmonySecondary(swatch.primary, harmony)
            const active = primary.toLowerCase() === swatch.primary.toLowerCase()
            const name = swatchLabel(swatch.id)
            return (
              <button
                key={swatch.id}
                type="button"
                className={`el-cp-swatch${active ? ' is-active' : ''}`}
                title={`${name} (${swatch.primary.toUpperCase()})`}
                aria-label={`${name} ${swatch.primary}`}
                aria-pressed={active}
                onClick={() => applySwatch(swatch)}
                style={{ background: `linear-gradient(${angle}, ${swatch.primary}, ${swatchSecondary})` }}
              >
                {active && <Glyph name="check" size={11} />}
              </button>
            )
          })}
        </div>
      ) : showCollections ? (
        <div className="el-cp-collections">
          <div
            className="el-cp-book-tabs"
            role="tablist"
            aria-label={t('uidiyCpCollectionsAria')}
            onKeyDown={(e) => moveCompositeOption(e, 'tab')}
          >
            {STUDIO_COLOR_COLLECTIONS.map((book) => (
              <button
                key={book.id}
                type="button"
                role="tab"
                aria-selected={collectionId === book.id}
                tabIndex={collectionId === book.id ? 0 : -1}
                className={`el-cp-book-tab${collectionId === book.id ? ' is-active' : ''}`}
                onClick={() => setCollectionId(book.id)}
              >
                {t(UIDIY_COLLECTION_KEY[book.id] ?? 'uidiyColSignature')}
              </button>
            ))}
          </div>
          <div
            className="el-cp-book-grid"
            role="tabpanel"
            aria-label={t('uidiyCpCollectionGridAria', { label: activeCollectionLabel })}
          >
            {activeCollection.swatches.map((swatch) => {
              const swatchSecondary = swatch.secondary ?? deriveHarmonySecondary(swatch.primary, harmony)
              const active = primary.toLowerCase() === swatch.primary.toLowerCase()
              const name = swatchLabel(swatch.id)
              return (
                <button
                  key={swatch.id}
                  type="button"
                  className={`el-cp-pigment${active ? ' is-active' : ''}`}
                  title={`${name} (${swatch.primary.toUpperCase()})`}
                  aria-label={`${name} ${swatch.primary}`}
                  aria-pressed={active}
                  onClick={() => applySwatch(swatch)}
                >
                  <span
                    className="el-cp-pigment-orb"
                    style={{
                      background: `linear-gradient(${angle}, ${swatch.primary}, ${swatchSecondary})`,
                      color: readableOnColor(swatch.primary),
                    }}
                  >
                    {active && <Glyph name="check" size={10} />}
                  </span>
                  <span>{name}</span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      {recentColors.length > 0 && (
        <div className="el-cp-recent">
          <span className="el-cp-meta-label">{t('uidiyCpRecentLabel')}</span>
          <div className="el-cp-recent-list">
            {recentColors.map((hex) => (
              <button
                key={hex}
                type="button"
                className={`el-cp-recent-dot${currentHex.toLowerCase() === hex.toLowerCase() ? ' is-active' : ''}`}
                style={{ backgroundColor: hex }}
                title={t('uidiyCpRecentUseTitle', { hex: hex.toUpperCase() })}
                aria-label={t('uidiyCpRecentAria', { hex })}
                onClick={() => {
                  setHsv(hexToHsv(hex))
                  setHexDraft(hex.toUpperCase())
                  emitHex(hex)
                }}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
