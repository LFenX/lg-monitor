/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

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

export async function copyText(content: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(content)
      return true
    }
  } catch {
    /* Fall back to hidden textarea below. */
  }
  try {
    const area = document.createElement('textarea')
    area.value = content
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
