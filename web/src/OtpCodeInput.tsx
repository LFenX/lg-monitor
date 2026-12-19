/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export const OTP_LENGTH = 6

/** Convert full-width digits (０–９) to ASCII 0–9 and drop all non-digit characters. */
export function normalizeOtpDigits(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    const cp = raw.charCodeAt(i)
    if (cp >= 0x30 && cp <= 0x39) {
      out += raw[i]
    } else if (cp >= 0xff10 && cp <= 0xff19) {
      out += String.fromCharCode(cp - 0xff10 + 0x30)
    }
  }
  return out
}

export type OtpCodeInputProps = {
  id: string
  value: string
  onChange: (next: string) => void
  length?: number
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
  placeholder?: string
}

/**
 * Single real <input> overlaid on N visual digit cells (3 + 3 grouped).
 * Preserves native one-time-code autofill, clipboard paste, IME composition, and
 * single-control screen-reader semantics while supporting click-to-edit per slot.
 */
export function OtpCodeInput({
  id,
  value,
  onChange,
  length = OTP_LENGTH,
  disabled = false,
  invalid = false,
  describedBy,
  placeholder,
}: OtpCodeInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const slotRefs = useRef<(HTMLSpanElement | null)[]>([])
  const pendingSelectionRef = useRef<[number, number] | null>(null)
  const composingRef = useRef(false)

  const [focused, setFocused] = useState(false)
  const [composing, setComposing] = useState(false)
  const [draft, setDraft] = useState('')
  const [activeSlot, setActiveSlot] = useState(0)

  const digits = normalizeOtpDigits(value).slice(0, length)

  const clampActive = useCallback(
    (rawIndex: number, currentLen: number) => {
      const upper = Math.min(currentLen, length - 1)
      return Math.max(0, Math.min(rawIndex, upper))
    },
    [length],
  )

  const applySelection = useCallback(
    (start: number, end: number, currentLen: number) => {
      const input = inputRef.current
      if (input && document.activeElement === input) {
        try {
          input.setSelectionRange(start, end)
        } catch {
          // Ignore selection errors on unsupported input states.
        }
      }
      setActiveSlot(clampActive(start, currentLen))
    },
    [clampActive],
  )

  const selectSlot = useCallback(
    (index: number, currentLen: number) => {
      const clamped = clampActive(index, currentLen)
      const end = clamped < currentLen ? clamped + 1 : clamped
      applySelection(clamped, end, currentLen)
    },
    [applySelection, clampActive],
  )

  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current
    if (!pending) return
    pendingSelectionRef.current = null
    applySelection(pending[0], pending[1], digits.length)
  }, [digits, applySelection])

  const syncFromInput = useCallback(() => {
    const input = inputRef.current
    if (!input || composingRef.current) return
    const selStart = input.selectionStart ?? digits.length
    setActiveSlot(clampActive(selStart, digits.length))
  }, [clampActive, digits.length])

  const commitText = useCallback(
    (rawText: string, rawCaret: number | null, wasReplacing: boolean) => {
      const prefixDigits = rawCaret == null ? null : normalizeOtpDigits(rawText.slice(0, rawCaret)).length
      const next = normalizeOtpDigits(rawText).slice(0, length)
      let targetStart = prefixDigits == null ? next.length : Math.min(prefixDigits, next.length)
      let targetEnd = targetStart
      if (wasReplacing && targetStart < next.length) {
        targetEnd = targetStart + 1
      }
      if (next !== digits) {
        pendingSelectionRef.current = [targetStart, targetEnd]
        onChange(next)
      } else {
        applySelection(targetStart, targetEnd, next.length)
      }
    },
    [applySelection, digits, length, onChange],
  )

  const resolveSlotAtPoint = useCallback(
    (clientX: number): number | null => {
      let nearest = -1
      let bestDist = Infinity
      for (let i = 0; i < length; i++) {
        const el = slotRefs.current[i]
        if (!el) continue
        const rect = el.getBoundingClientRect()
        if (rect.width === 0) continue
        if (clientX >= rect.left && clientX <= rect.right) return i
        const dist = clientX < rect.left ? rect.left - clientX : clientX - rect.right
        if (dist < bestDist) {
          bestDist = dist
          nearest = i
        }
      }
      return nearest >= 0 ? nearest : null
    },
    [length],
  )

  const handleMouseDown = (event: React.MouseEvent<HTMLInputElement>) => {
    if (disabled || event.button !== 0) return
    const hit = resolveSlotAtPoint(event.clientX)
    if (hit == null) return
    event.preventDefault()
    const input = inputRef.current
    if (!input) return
    input.focus()
    selectSlot(hit, digits.length)
  }

  const handleClick = (event: React.MouseEvent<HTMLInputElement>) => {
    if (disabled || composingRef.current) return
    const hit = resolveSlotAtPoint(event.clientX)
    if (hit == null) return
    selectSlot(hit, digits.length)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled || composingRef.current || event.nativeEvent.isComposing) return
    const input = event.currentTarget
    const selStart = input.selectionStart ?? digits.length
    const selEnd = input.selectionEnd ?? selStart
    const pos = clampActive(selStart, digits.length)

    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      selectSlot(Math.max(0, pos - 1), digits.length)
      return
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      const maxPos = Math.min(digits.length, length - 1)
      selectSlot(Math.min(maxPos, pos + 1), digits.length)
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      selectSlot(0, digits.length)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      if (digits.length < length) {
        applySelection(digits.length, digits.length, digits.length)
      } else {
        selectSlot(length - 1, digits.length)
      }
      return
    }
    if (event.key === 'Backspace') {
      // Deleting the currently highlighted single character leaves the cursor collapsed at that slot
      // so the next typed digit inserts cleanly in place; deleting at a collapsed caret deletes left.
      if (selStart === selEnd && selStart > 0) {
        event.preventDefault()
        const removeAt = selStart - 1
        const next = digits.slice(0, removeAt) + digits.slice(selStart)
        pendingSelectionRef.current = [removeAt, removeAt]
        onChange(next)
      } else if (selEnd > selStart) {
        event.preventDefault()
        const next = digits.slice(0, selStart) + digits.slice(selEnd)
        pendingSelectionRef.current = [selStart, selStart]
        onChange(next)
      }
      return
    }
    if (event.key === 'Delete') {
      if (selEnd > selStart) {
        event.preventDefault()
        const next = digits.slice(0, selStart) + digits.slice(selEnd)
        pendingSelectionRef.current = [selStart, selStart]
        onChange(next)
      } else if (selStart < digits.length) {
        event.preventDefault()
        const next = digits.slice(0, selStart) + digits.slice(selStart + 1)
        pendingSelectionRef.current = [selStart, selStart]
        onChange(next)
      }
      return
    }

    // Block single printable non-digit keys so they cannot delete a selected slot digit.
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      normalizeOtpDigits(event.key) === ''
    ) {
      event.preventDefault()
    }
  }

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value
    if (composingRef.current || Boolean((event.nativeEvent as InputEvent).isComposing)) {
      setDraft(raw)
      return
    }
    const selStart = event.target.selectionStart
    // When editing a middle digit that had been single-selected, advance selection onto the next filled slot.
    const nextDigits = normalizeOtpDigits(raw).slice(0, length)
    const replacing = nextDigits.length === digits.length && selStart != null && selStart < nextDigits.length
    commitText(raw, selStart, replacing)
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    if (disabled) return
    const raw = event.clipboardData?.getData('text') ?? ''
    const pasted = normalizeOtpDigits(raw).slice(0, length)
    event.preventDefault()
    if (!pasted) return

    const input = event.currentTarget
    const selStart = input.selectionStart ?? digits.length
    const selEnd = input.selectionEnd ?? selStart

    // Pasting a complete code from any slot always fills the entire verification code.
    if (pasted.length >= length || digits.length === 0) {
      const next = pasted.slice(0, length)
      const caret = next.length
      pendingSelectionRef.current = [caret, caret]
      onChange(next)
      return
    }

    // Pasting a partial snippet overwrites starting from the active slot.
    const replaceEnd = Math.max(selEnd, Math.min(digits.length, selStart + pasted.length))
    const next = (digits.slice(0, selStart) + pasted + digits.slice(replaceEnd)).slice(0, length)
    const nextCaret = Math.min(selStart + pasted.length, next.length)
    const nextEnd = nextCaret < next.length ? nextCaret + 1 : nextCaret
    pendingSelectionRef.current = [nextCaret, nextEnd]
    onChange(next)
  }

  const handleCompositionStart = (event: React.CompositionEvent<HTMLInputElement>) => {
    composingRef.current = true
    setComposing(true)
    setDraft(event.currentTarget.value)
  }

  const handleCompositionEnd = (event: React.CompositionEvent<HTMLInputElement>) => {
    composingRef.current = false
    setComposing(false)
    setDraft('')
    commitText(event.currentTarget.value, event.currentTarget.selectionStart, false)
  }

  const handleFocus = (event: React.FocusEvent<HTMLInputElement>) => {
    setFocused(true)
    const input = event.currentTarget
    const selStart = input.selectionStart
    const selEnd = input.selectionEnd
    // On keyboard focus (Tab), place caret at the next empty slot or last slot if full.
    if (selStart === 0 && selEnd === digits.length && digits.length > 0) {
      const target = digits.length < length ? digits.length : length - 1
      selectSlot(target, digits.length)
    } else if (selStart == null) {
      const target = digits.length < length ? digits.length : length - 1
      selectSlot(target, digits.length)
    } else {
      setActiveSlot(clampActive(selStart, digits.length))
    }
  }

  const handleBlur = () => {
    setFocused(false)
    if (composingRef.current) {
      composingRef.current = false
      setComposing(false)
      setDraft('')
    }
  }

  const currentSlot = clampActive(activeSlot, digits.length)
  const splitAt = Math.floor(length / 2)

  return (
    <div
      className="lm-otp"
      data-focused={focused || undefined}
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
    >
      <div className="lm-otp-cells" aria-hidden="true">
        {Array.from({ length }, (_, idx) => {
          const ch = digits[idx] ?? ''
          const isActive = focused && !disabled && idx === currentSlot
          const isFilled = ch !== ''
          return (
            <span
              key={idx}
              ref={(el) => {
                slotRefs.current[idx] = el
              }}
              className="lm-otp-cell"
              data-slot={idx}
              data-split={idx === splitAt || undefined}
              data-filled={isFilled || undefined}
              data-active={isActive || undefined}
              data-invalid={invalid || undefined}
              data-disabled={disabled || undefined}
            >
              {isFilled ? (
                <span className="lm-otp-digit">{ch}</span>
              ) : isActive ? (
                <span className="lm-otp-caret" />
              ) : null}
              {isFilled && isActive && <span className="lm-otp-caret is-replace" />}
            </span>
          )
        })}
      </div>
      <input
        ref={inputRef}
        id={id}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="one-time-code"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        className="lm-otp-input"
        placeholder={placeholder}
        value={composing ? draft : digits}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onSelect={syncFromInput}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
      />
    </div>
  )
}
