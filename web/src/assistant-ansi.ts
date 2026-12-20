/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/*
 * Codex-standard terminal command normalizer, ANSI SGR/OSC escape parser,
 * carriage-return progress normalizer, secret redactor, and semantic exit-code helper.
 */

import { formatMessage } from './locales/meta'
import type { Lang, MessageParams } from './locales/meta'
import { enAssistant } from './locales/en-assistant'
import { zhAssistant } from './locales/zh-assistant'
import type { AssistantMessageKey } from './locales/zh-assistant'

const ASSISTANT_CATALOGS: Record<Lang, Record<AssistantMessageKey, string>> = {
  zh: zhAssistant,
  en: enAssistant,
}

export function resolveAssistantLang(langOrEn: Lang | boolean): Lang {
  if (typeof langOrEn === 'boolean') return langOrEn ? 'en' : 'zh'
  return langOrEn
}

export function translateAssistant(
  langOrEn: Lang | boolean,
  key: AssistantMessageKey,
  params?: MessageParams,
): string {
  const lang = resolveAssistantLang(langOrEn)
  return formatMessage(ASSISTANT_CATALOGS[lang][key] ?? zhAssistant[key], params, lang)
}

export type AnsiSpan = {
  text: string
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
}

export type ParsedTerminalLine = {
  raw: string
  plain: string
  spans: AnsiSpan[]
  hasAnsi: boolean
}

const ANSI_STANDARD_COLORS: Record<number, string> = {
  30: '#4b5563',
  31: '#ff7b86',
  32: '#6ee7a8',
  33: '#f8ca68',
  34: '#79c8ff',
  35: '#d6a4ff',
  36: '#6ce2eb',
  37: '#e6eaf2',
  90: '#8b95a7',
  91: '#ff9aa2',
  92: '#86efac',
  93: '#fde047',
  94: '#93c5fd',
  95: '#e9d5ff',
  96: '#a5f3fc',
  97: '#ffffff',
}

const ANSI_BG_COLORS: Record<number, string> = {
  40: 'rgba(15, 18, 24, 0.7)',
  41: 'rgba(220, 38, 38, 0.25)',
  42: 'rgba(22, 163, 74, 0.25)',
  43: 'rgba(217, 119, 6, 0.25)',
  44: 'rgba(37, 99, 235, 0.25)',
  45: 'rgba(147, 51, 234, 0.25)',
  46: 'rgba(8, 145, 178, 0.25)',
  47: 'rgba(255, 255, 255, 0.16)',
  100: 'rgba(107, 114, 128, 0.3)',
  101: 'rgba(248, 113, 113, 0.3)',
  102: 'rgba(74, 222, 128, 0.28)',
  103: 'rgba(250, 204, 21, 0.28)',
  104: 'rgba(96, 165, 250, 0.28)',
  105: 'rgba(192, 132, 252, 0.28)',
  106: 'rgba(34, 211, 238, 0.28)',
  107: 'rgba(255, 255, 255, 0.22)',
}

function ansi256ToHex(n: number): string {
  if (n < 0 || n > 255) return '#e6eaf2'
  if (n < 8) return ANSI_STANDARD_COLORS[30 + n] || '#e6eaf2'
  if (n < 16) return ANSI_STANDARD_COLORS[90 + (n - 8)] || '#ffffff'
  if (n >= 232) {
    const shade = 8 + (n - 232) * 10
    const hex = Math.min(255, Math.max(88, shade)).toString(16).padStart(2, '0')
    return `#${hex}${hex}${hex}`
  }
  const idx = n - 16
  const r = Math.floor(idx / 36)
  const g = Math.floor((idx % 36) / 6)
  const b = idx % 6
  const map = (v: number) => (v === 0 ? 0 : 55 + v * 40)
  return `rgb(${map(r)}, ${map(g)}, ${map(b)})`
}

// Strip OSC (window title/hyperlinks), non-SGR CSI cursor/erase codes, and charset shifts.
// eslint-disable-next-line no-control-regex
const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
// eslint-disable-next-line no-control-regex
const NON_SGR_CSI_RE = /\x1b\[[0-9;?]*[A-LN-Za-ln-z]/g
// eslint-disable-next-line no-control-regex
const OTHER_ESC_RE = /\x1b[()][AB012]|\x1b[=>]/g
// eslint-disable-next-line no-control-regex
const SGR_RE = /\x1b\[([0-9;]*)m/g

/* Strip all ANSI escape codes completely (used for plain-text copy, search, and classification). */
export function stripAnsi(input: string): string {
  if (!input) return ''
  return input
    .replace(OSC_RE, '')
    .replace(SGR_RE, '')
    .replace(NON_SGR_CSI_RE, '')
    .replace(OTHER_ESC_RE, '')
}

/* Normalize CRLF and apply terminal carriage-return (\r) overwrite semantics for clean progress bars. */
export function normalizeTerminalStream(raw: string): string {
  if (!raw) return ''
  const cleaned = raw
    .replace(OSC_RE, '')
    .replace(NON_SGR_CSI_RE, '')
    .replace(OTHER_ESC_RE, '')
    .replace(/\r\n/g, '\n')
  const lines = cleaned.split('\n')
  const out: string[] = []
  for (const line of lines) {
    if (line.includes('\r')) {
      const segments = line.split('\r')
      // Keep the latest non-empty carriage-return overwrite segment (typical of progress bars/spinners).
      let chosen = ''
      for (let i = segments.length - 1; i >= 0; i--) {
        if (segments[i].length > 0) {
          chosen = segments[i]
          break
        }
      }
      out.push(chosen)
    } else {
      out.push(line)
    }
  }
  // Trim trailing pure empty newlines so terminals never show awkward blank footer space.
  while (out.length > 1 && out[out.length - 1] === '') {
    out.pop()
  }
  return out.join('\n')
}

/* Parse ANSI SGR escape sequences across lines while preserving active style state across newlines. */
export function parseAnsiOutput(raw: string): ParsedTerminalLine[] {
  const normalized = normalizeTerminalStream(raw)
  if (!normalized) return []
  const rawLines = normalized.split('\n')
  let state: Omit<AnsiSpan, 'text'> = {}

  return rawLines.map((line) => {
    const spans: AnsiSpan[] = []
    let hasAnsi = false
    let plain = ''
    let lastIdx = 0
    SGR_RE.lastIndex = 0
    let match: RegExpExecArray | null

    while ((match = SGR_RE.exec(line)) !== null) {
      hasAnsi = true
      if (match.index > lastIdx) {
        const chunk = line.slice(lastIdx, match.index)
        plain += chunk
        spans.push({ text: chunk, ...state })
      }
      const codesRaw = match[1]
      const codes = codesRaw ? codesRaw.split(';').map((c) => Number.parseInt(c || '0', 10)) : [0]
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i]
        if (c === 0) {
          state = {}
        } else if (c === 1) {
          state = { ...state, bold: true }
        } else if (c === 2) {
          state = { ...state, dim: true }
        } else if (c === 3) {
          state = { ...state, italic: true }
        } else if (c === 4) {
          state = { ...state, underline: true }
        } else if (c === 9) {
          state = { ...state, strike: true }
        } else if (c === 22) {
          state = { ...state, bold: false, dim: false }
        } else if (c === 23) {
          state = { ...state, italic: false }
        } else if (c === 24) {
          state = { ...state, underline: false }
        } else if (c === 29) {
          state = { ...state, strike: false }
        } else if (c === 39) {
          state = { ...state, fg: undefined }
        } else if (c === 49) {
          state = { ...state, bg: undefined }
        } else if (ANSI_STANDARD_COLORS[c]) {
          state = { ...state, fg: ANSI_STANDARD_COLORS[c] }
        } else if (ANSI_BG_COLORS[c]) {
          state = { ...state, bg: ANSI_BG_COLORS[c] }
        } else if ((c === 38 || c === 48) && i + 1 < codes.length) {
          const isFg = c === 38
          if (codes[i + 1] === 5 && i + 2 < codes.length) {
            const color = ansi256ToHex(codes[i + 2])
            state = isFg ? { ...state, fg: color } : { ...state, bg: color }
            i += 2
          } else if (codes[i + 1] === 2 && i + 4 < codes.length) {
            const r = Math.min(255, Math.max(0, codes[i + 2] || 0))
            const g = Math.min(255, Math.max(0, codes[i + 3] || 0))
            const b = Math.min(255, Math.max(0, codes[i + 4] || 0))
            const color = `rgb(${r}, ${g}, ${b})`
            state = isFg ? { ...state, fg: color } : { ...state, bg: color }
            i += 4
          }
        }
      }
      lastIdx = SGR_RE.lastIndex
    }

    if (lastIdx < line.length) {
      const chunk = line.slice(lastIdx)
      plain += chunk
      spans.push({ text: chunk, ...state })
    }
    return { raw: line, plain, spans, hasAnsi }
  })
}

/* Redact sensitive tokens/passwords in shell command previews so secrets never linger on screen. */
export function redactSensitiveCommand(cmd: string): string {
  if (!cmd) return ''
  return cmd
    .replace(/(Authorization:\s*Bearer\s+)[^\s'"]+/gi, '$1••••••')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1••••••')
    .replace(/(--?(?:token|password|passwd|secret|api[-_]?key|key)\s*[=\s]\s*)(['"]?)[^\s'"]{4,}\2/gi, '$1$2••••••$2')
    .replace(/(\b(?:PASSWORD|SECRET|API_KEY|ACCESS_TOKEN|AUTH_TOKEN)\s*=\s*)(['"]?)[^\s'"]{4,}\2/gi, '$1$2••••••$2')
}

export type CommandSemanticKind =
  | 'read'
  | 'search'
  | 'list'
  | 'git'
  | 'test'
  | 'build'
  | 'network'
  | 'process'
  | 'service'
  | 'lgmon'
  | 'shell'

export type CommandSummaryInfo = {
  oneLine: string
  cleanCommand: string
  lineCount: number
  isMultiline: boolean
  semanticKind: CommandSemanticKind
  isExploratory: boolean
}

function unwrapShellWrapper(raw: string): string {
  let s = (raw || '').trim()
  s = s.replace(
    /^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\s+(?:-[A-Za-z]+(?:\s+(?:Bypass|Unrestricted|RemoteSigned|AllSigned|Default|Hidden|Minimized))?\s+)*-(?:Command|c)\s+/i,
    '',
  )
  s = s.replace(/^(?:cmd(?:\.exe)?)\s+\/[cCkK]\s+/i, '')
  s = s.replace(/^(?:\/bin\/)?(?:bash|sh|zsh)\s+-[a-zA-Z]*c\s+/i, '')
  s = s.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.length >= 2) s = s.slice(1, -1).trim()
  }
  // Strip noisy leading cd / Set-Location before the actual command.
  s = s.replace(/^(?:cd|Set-Location|Push-Location)\s+[^;\n&]+(?:;|&&)\s*/i, '').trim()
  return s
}

function clipWordBoundary(raw: string, max: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const slice = clean.slice(0, max)
  const lastSpace = slice.lastIndexOf(' ')
  if (lastSpace > Math.floor(max * 0.6)) {
    return slice.slice(0, lastSpace).trimEnd() + '…'
  }
  return slice.trimEnd() + '…'
}

export function classifyCommandSemantic(cleanCmd: string, actionKind?: string): CommandSemanticKind {
  if (actionKind === 'read') return 'read'
  if (actionKind === 'search') return 'search'
  if (actionKind === 'list') return 'list'
  const low = cleanCmd.toLowerCase()
  if (/(?:^|\s|&|\.\\|\/)lgmon(?:\.exe)?\b/.test(low)) return 'lgmon'
  if (/^git\s+/.test(low)) return 'git'
  if (/\b(?:go\s+test|vitest|jest|pytest|cargo\s+test|npm\s+test|pnpm\s+test|gradlew\s+.*test)\b/.test(low)) {
    return 'test'
  }
  if (/\b(?:go\s+build|go\s+vet|tsc\b|vite\s+build|pnpm\s+build|npm\s+run\s+build|build\.ps1|cargo\s+build)\b/.test(low)) {
    return 'build'
  }
  if (/\b(?:get-process|tasklist|ps\b|top\b|wmic\s+process|get-ciminstance\s+win32_process)\b/.test(low)) {
    return 'process'
  }
  if (/\b(?:get-service|sc(?:\.exe)?\s+query|systemctl\s+status|journalctl)\b/.test(low)) {
    return 'service'
  }
  if (/\b(?:curl|invoke-webrequest|invoke-restmethod|iwr|netstat|get-nettcpconnection|ss\b|lsof|ping|test-netconnection|nslookup)\b/.test(low)) {
    return 'network'
  }
  if (/^(?:rg|grep|select-string|findstr|git\s+grep)\b/.test(low)) return 'search'
  if (/^(?:cat|get-content|gc|head|tail|sed\s+-n|type)\b/.test(low)) return 'read'
  if (/^(?:ls|dir|get-childitem|gci|tree|find)\b/.test(low)) return 'list'
  return 'shell'
}

export function summarizeCommandRich(
  cmd: string,
  actionKind: string | undefined,
  langOrEn: Lang | boolean,
): CommandSummaryInfo {
  const unwrapped = redactSensitiveCommand(unwrapShellWrapper(cmd))
  if (!unwrapped) {
    return {
      oneLine: '',
      cleanCommand: '',
      lineCount: 0,
      isMultiline: false,
      semanticKind: 'shell',
      isExploratory: false,
    }
  }
  const lines = unwrapped
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const lineCount = lines.length
  const isMultiline = lineCount > 1 || unwrapped.length > 96
  const isBoilerplate = (line: string) =>
    line.startsWith('#') ||
    /^\$(?:ErrorActionPreference|ProgressPreference|OutputEncoding|[a-zA-Z_][\w]*)\s*=/.test(line) ||
    /^\[Console\]::OutputEncoding\s*=/.test(line) ||
    /^Set-StrictMode\b/i.test(line)
  const firstMeaningful = lines.find((l) => !isBoilerplate(l)) || lines[0] || unwrapped
  const semanticKind = classifyCommandSemantic(firstMeaningful, actionKind)
  const isExploratory =
    semanticKind === 'read' ||
    semanticKind === 'search' ||
    semanticKind === 'list' ||
    semanticKind === 'process' ||
    semanticKind === 'service'
  const oneLine =
    lineCount > 2
      ? `${clipWordBoundary(firstMeaningful, 54)} · ${translateAssistant(langOrEn, 'as_cmdScriptLines', { count: lineCount })}`
      : clipWordBoundary(firstMeaningful, 72)

  return {
    oneLine,
    cleanCommand: unwrapped,
    lineCount,
    isMultiline,
    semanticKind,
    isExploratory,
  }
}

export function commandSemanticLabel(kind: CommandSemanticKind, langOrEn: Lang | boolean): string {
  switch (kind) {
    case 'read':
      return translateAssistant(langOrEn, 'as_cmdKindRead')
    case 'search':
      return translateAssistant(langOrEn, 'as_cmdKindSearch')
    case 'list':
      return translateAssistant(langOrEn, 'as_cmdKindList')
    case 'git':
      return 'Git'
    case 'test':
      return translateAssistant(langOrEn, 'as_cmdKindTest')
    case 'build':
      return translateAssistant(langOrEn, 'as_cmdKindBuild')
    case 'network':
      return translateAssistant(langOrEn, 'as_cmdKindNet')
    case 'process':
      return translateAssistant(langOrEn, 'as_cmdKindProc')
    case 'service':
      return translateAssistant(langOrEn, 'as_cmdKindService')
    case 'lgmon':
      return 'lgmon'
    default:
      return translateAssistant(langOrEn, 'as_cmdKindShell')
  }
}

export function explainExitCode(code: number | undefined, langOrEn: Lang | boolean): string {
  if (code === undefined || code === 0) return ''
  switch (code) {
    case 2:
      return translateAssistant(langOrEn, 'as_exitInvalidArg')
    case 5:
      return translateAssistant(langOrEn, 'as_exitAccessDenied')
    case 124:
      return translateAssistant(langOrEn, 'as_exitTimedOut')
    case 126:
      return translateAssistant(langOrEn, 'as_exitNotExecutable')
    case 127:
      return translateAssistant(langOrEn, 'as_exitNotFound')
    case 130:
      return translateAssistant(langOrEn, 'as_exitInterrupted')
    case 137:
      return translateAssistant(langOrEn, 'as_exitKilled')
    default:
      return ''
  }
}

/* Safely truncate terminal output on newline boundaries without splitting ANSI escape codes or UTF-16 surrogates. */
export function safeTruncateTerminalTail(raw: string, maxChars: number): string {
  if (!raw || raw.length <= maxChars) return raw
  const cleaned = normalizeTerminalStream(raw)
  if (cleaned.length <= maxChars) return cleaned
  const slice = cleaned.slice(-maxChars)
  const firstNl = slice.indexOf('\n')
  const tail = firstNl > 0 && firstNl < slice.length - 1 ? slice.slice(firstNl + 1) : slice
  // Strip any orphaned leading escape prefix left from slicing mid-sequence.
  return tail.replace(/^[^\x1b\n]*?m(?=\S)/, '')
}

/* Extract the final non-empty error/meaningful preview line for collapsed failed commands. */
export function extractLastMeaningfulLine(output: string): string {
  if (!output) return ''
  const lines = stripAnsi(normalizeTerminalStream(output))
    .split('\n')
    .map((l) => l.trim())
    // i18n-exempt: matches Go backend terminal truncation sentinel prefix
    .filter((l) => l.length > 0 && !l.startsWith('…（输出过长'))
  if (!lines.length) return ''
  const errLine = [...lines]
    .reverse()
    .find((l) => /\b(?:error|fatal|failed|exception|denied|refused|panic|timeout)\b|错误|失败|拒绝/i.test(l))
  return clipWordBoundary(errLine || lines[lines.length - 1], 88)
}

/* Shorten deep paths by preserving the trailing 2 segments while keeping full path in tooltip. */
export function compactCwd(cwd?: string): string {
  if (!cwd) return ''
  const clean = cwd.trim()
  if (clean.length <= 34) return clean
  const sep = clean.includes('\\') ? '\\' : '/'
  const parts = clean.split(/[\\/]+/).filter(Boolean)
  if (parts.length <= 2) return clean
  return `…${sep}${parts.slice(-2).join(sep)}`
}
