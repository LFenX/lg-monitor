/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { copyAndroidClipboard, saveAndroidTextFile } from './android'

function csvEscape(value: unknown): string {
  const raw = value == null ? '' : String(value)
  if (/[",\r\n]/.test(raw)) return '"' + raw.replace(/"/g, '""') + '"'
  return raw
}

export function buildCSV(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(csvEscape).join(',')]
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(','))
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}

export function downloadText(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  if (saveAndroidTextFile(filename, content, mime)) return
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function safeFilename(name: string, ext: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .slice(0, 48)
  const date = new Date().toISOString().slice(0, 10)
  return `${cleaned || 'lgmon'}-${date}.${ext}`
}

export function copyTextFallback(content: string): boolean {
  try {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const area = document.createElement('textarea')
    area.value = content
    area.readOnly = true
    area.tabIndex = -1
    area.setAttribute('aria-hidden', 'true')
    area.style.position = 'fixed'
    area.style.top = '0'
    area.style.left = '0'
    area.style.width = '1px'
    area.style.height = '1px'
    area.style.padding = '0'
    area.style.border = '0'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    // Keep >= 16px so iOS Safari never auto-zooms if selection briefly touches the hidden field.
    area.style.fontSize = '16px'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange?.(0, content.length)
    const ok = document.execCommand('copy')
    area.remove()
    if (prev && prev !== document.body && prev.isConnected) {
      prev.focus({ preventScroll: true })
    }
    return ok
  } catch {
    return false
  }
}

export async function copyText(content: string): Promise<boolean> {
  if (copyAndroidClipboard(content)) return true
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(content)
      return true
    }
  } catch {
    /* Fall back to hidden textarea below. */
  }
  return copyTextFallback(content)
}
