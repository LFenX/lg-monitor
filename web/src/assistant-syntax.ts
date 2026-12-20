/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/*
 * Zero-dependency Codex-grade syntax highlighter, fence metadata parser,
 * streaming markdown fence stabilizer, plain-text stripper, and Markdown turn exporter.
 */

import { resolveAssistantLang, translateAssistant } from './assistant-ansi'
import type { Turn } from './assistant-types'
import { getLocaleOption } from './locales/meta'
import type { Lang } from './locales/meta'

export type SyntaxToken = {
  text: string
  type?: 'kw' | 'str' | 'num' | 'cmt' | 'fn' | 'type' | 'key' | 'op' | 'add' | 'del' | 'hunk' | 'var'
}

const LANG_ALIASES: Record<string, string> = {
  golang: 'go',
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ps: 'powershell',
  ps1: 'powershell',
  pwsh: 'powershell',
  sh: 'bash',
  shell: 'bash',
  shellscript: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  py: 'python',
  patch: 'diff',
  xml: 'html',
  svg: 'html',
  scss: 'css',
  less: 'css',
  conf: 'ini',
  cfg: 'ini',
  toml: 'ini',
}

const LANG_DISPLAY: Record<string, string> = {
  go: 'Go',
  typescript: 'TypeScript',
  javascript: 'JavaScript',
  sql: 'SQL',
  json: 'JSON',
  yaml: 'YAML',
  powershell: 'PowerShell',
  bash: 'Shell',
  css: 'CSS',
  html: 'HTML',
  python: 'Python',
  diff: 'Diff',
  ini: 'Config',
  log: 'Log',
  markdown: 'Markdown',
  md: 'Markdown',
  text: 'Text',
}

export function normalizeCodeLang(raw?: string): string {
  const cleaned = (raw || '').trim().toLowerCase()
  if (!cleaned) return ''
  return LANG_ALIASES[cleaned] || cleaned
}

export function displayCodeLang(raw: string, langOrEn: Lang | boolean): string {
  const norm = normalizeCodeLang(raw)
  if (!norm) return translateAssistant(langOrEn, 'as_codeDefaultLang')
  return LANG_DISPLAY[norm] || raw.toUpperCase()
}

/* Parse fence annotations like `go title="main.go"` or `yaml:targets.yaml`. */
export function parseFenceMeta(className?: string, rawMeta?: string): { lang: string; filename?: string } {
  let lang = ''
  let filename: string | undefined
  const cls = (className || '').trim()
  const langMatch = /language-([^\s]+)/i.exec(cls)
  if (langMatch) {
    const token = langMatch[1]
    const colon = token.indexOf(':')
    if (colon > 0) {
      lang = normalizeCodeLang(token.slice(0, colon))
      filename = token.slice(colon + 1).trim() || undefined
    } else {
      lang = normalizeCodeLang(token)
    }
  }
  const meta = (rawMeta || '').trim()
  if (!filename && meta) {
    const titleMatch = /(?:title|file|path)=["']?([^"'\s]+)["']?/i.exec(meta)
    if (titleMatch) filename = titleMatch[1]
  }
  return { lang, filename }
}

const KEYWORDS: Record<string, Set<string>> = {
  go: new Set([
    'package', 'import', 'func', 'return', 'var', 'const', 'type', 'struct', 'interface', 'map', 'chan',
    'if', 'else', 'for', 'range', 'switch', 'case', 'default', 'break', 'continue', 'defer', 'go',
    'select', 'nil', 'true', 'false', 'error', 'string', 'int', 'int64', 'uint64', 'bool', 'byte', 'any',
  ]),
  typescript: new Set([
    'import', 'export', 'from', 'default', 'function', 'const', 'let', 'var', 'return', 'if', 'else',
    'for', 'of', 'in', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw',
    'new', 'class', 'extends', 'implements', 'interface', 'type', 'enum', 'async', 'await', 'typeof',
    'keyof', 'as', 'readonly', 'true', 'false', 'null', 'undefined', 'void', 'string', 'number', 'boolean',
  ]),
  javascript: new Set([
    'import', 'export', 'from', 'default', 'function', 'const', 'let', 'var', 'return', 'if', 'else',
    'for', 'of', 'in', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally', 'throw',
    'new', 'class', 'extends', 'async', 'await', 'typeof', 'true', 'false', 'null', 'undefined',
  ]),
  sql: new Set([
    'select', 'from', 'where', 'and', 'or', 'not', 'in', 'is', 'null', 'as', 'join', 'left', 'right',
    'inner', 'outer', 'on', 'group', 'by', 'order', 'asc', 'desc', 'limit', 'offset', 'having', 'distinct',
    'count', 'sum', 'avg', 'min', 'max', 'case', 'when', 'then', 'else', 'end', 'union', 'all', 'with',
    'like', 'between', 'exists', 'cast', 'coalesce', 'strftime', 'datetime', 'insert', 'update', 'delete',
  ]),
  powershell: new Set([
    'if', 'else', 'elseif', 'foreach', 'for', 'while', 'switch', 'function', 'param', 'return', 'try',
    'catch', 'finally', 'throw', 'true', 'false', 'null', 'in', 'eq', 'ne', 'gt', 'lt', 'match', 'like',
  ]),
  bash: new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'do', 'done', 'while', 'case', 'esac', 'in', 'function',
    'return', 'local', 'export', 'echo', 'exit', 'true', 'false', 'set', 'cd', 'sudo', 'grep', 'curl',
  ]),
  python: new Set([
    'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'in', 'not', 'and', 'or', 'import',
    'from', 'as', 'try', 'except', 'finally', 'with', 'raise', 'pass', 'break', 'continue', 'lambda',
    'yield', 'async', 'await', 'True', 'False', 'None',
  ]),
}

const MAX_HIGHLIGHT_LINE_LEN = 1200

function highlightLineByRules(line: string, lang: string): SyntaxToken[] {
  if (!line || line.length > MAX_HIGHLIGHT_LINE_LEN) {
    return line ? [{ text: line }] : []
  }

  if (lang === 'diff') {
    if (line.startsWith('@@')) return [{ text: line, type: 'hunk' }]
    if (line.startsWith('+') && !line.startsWith('+++')) return [{ text: line, type: 'add' }]
    if (line.startsWith('-') && !line.startsWith('---')) return [{ text: line, type: 'del' }]
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) {
      return [{ text: line, type: 'cmt' }]
    }
    return [{ text: line }]
  }

  if (lang === 'yaml' || lang === 'ini') {
    const trimmed = line.trimStart()
    if (trimmed.startsWith('#') || trimmed.startsWith(';')) return [{ text: line, type: 'cmt' }]
    if (lang === 'ini' && /^\[[^\]]+\]\s*$/.test(trimmed)) return [{ text: line, type: 'hunk' }]
    const kv = /^(\s*(?:-\s+)?)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/.exec(line)
    if (kv) {
      const tokens: SyntaxToken[] = []
      if (kv[1]) tokens.push({ text: kv[1] })
      tokens.push({ text: kv[2], type: 'key' })
      tokens.push({ text: kv[3], type: 'op' })
      const val = kv[4]
      if (val) {
        if (/^['"`]/.test(val)) tokens.push({ text: val, type: 'str' })
        else if (/^(?:true|false|null|yes|no)\b/i.test(val)) tokens.push({ text: val, type: 'kw' })
        else if (/^-?\d+(?:\.\d+)?(?:ms|s|m|h|%|KB|MB|GB)?$/i.test(val.trim())) tokens.push({ text: val, type: 'num' })
        else tokens.push({ text: val })
      }
      return tokens
    }
    return [{ text: line }]
  }

  if (lang === 'json') {
    const tokens: SyntaxToken[] = []
    const re = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g
    let last = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) tokens.push({ text: line.slice(last, m.index) })
      if (m[1]) {
        tokens.push({ text: m[1], type: m[2] ? 'key' : 'str' })
        if (m[2]) tokens.push({ text: m[2], type: 'op' })
      } else if (m[3]) {
        tokens.push({ text: m[3], type: 'kw' })
      } else {
        tokens.push({ text: m[0], type: 'num' })
      }
      last = re.lastIndex
    }
    if (last < line.length) tokens.push({ text: line.slice(last) })
    return tokens
  }

  if (lang === 'css') {
    if (/^\s*\/\*/.test(line)) return [{ text: line, type: 'cmt' }]
    const prop = /^(\s*)([a-z-]+)(\s*:\s*)(.*)$/i.exec(line)
    if (prop) {
      return [
        ...(prop[1] ? [{ text: prop[1] }] : []),
        { text: prop[2], type: 'key' },
        { text: prop[3], type: 'op' },
        { text: prop[4], type: 'str' },
      ]
    }
    if (/^\s*[@.#a-zA-Z]/.test(line) && line.includes('{')) {
      return [{ text: line, type: 'fn' }]
    }
    return [{ text: line }]
  }

  if (lang === 'html') {
    const tokens: SyntaxToken[] = []
    const re = /(<!--.*?-->)|(<\/?[A-Za-z][A-Za-z0-9-]*)|(\s[a-zA-Z:-]+=)("[^"]*"|'[^']*')|(\/?>)/g
    let last = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(line)) !== null) {
      if (m.index > last) tokens.push({ text: line.slice(last, m.index) })
      if (m[1]) tokens.push({ text: m[1], type: 'cmt' })
      else if (m[2]) tokens.push({ text: m[2], type: 'kw' })
      else if (m[3]) {
        tokens.push({ text: m[3], type: 'key' })
        tokens.push({ text: m[4], type: 'str' })
      } else if (m[5]) tokens.push({ text: m[5], type: 'op' })
      last = re.lastIndex
    }
    if (last < line.length) tokens.push({ text: line.slice(last) })
    return tokens
  }

  // General token scanner for Go / TS / JS / SQL / PowerShell / Bash / Python / Log
  const kwSet = KEYWORDS[lang]
  const isSql = lang === 'sql'
  const isShell = lang === 'bash' || lang === 'powershell'
  const commentRe = isSql ? /--.*$/ : isShell || lang === 'python' ? /#.*$/ : /\/\/.*$/
  const tokens: SyntaxToken[] = []

  const master = new RegExp(
    `(${commentRe.source})|("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\$[A-Za-z_][\\w:]*|\\$\\{[^}]+\\})|(\\b0x[0-9a-fA-F]+\\b|\\b\\d+(?:\\.\\d+)?(?:ms|s|m|%)?\\b)|(\\b[A-Za-z_][A-Za-z0-9_-]*\\b)`,
    'g',
  )
  let last = 0
  let m: RegExpExecArray | null
  while ((m = master.exec(line)) !== null) {
    if (m.index > last) tokens.push({ text: line.slice(last, m.index) })
    if (m[1]) {
      tokens.push({ text: m[1], type: 'cmt' })
    } else if (m[2]) {
      tokens.push({ text: m[2], type: 'str' })
    } else if (m[3]) {
      tokens.push({ text: m[3], type: 'var' })
    } else if (m[4]) {
      tokens.push({ text: m[4], type: 'num' })
    } else if (m[5]) {
      const word = m[5]
      const probe = isSql || lang === 'powershell' ? word.toLowerCase() : word
      if (kwSet?.has(probe)) {
        tokens.push({ text: word, type: 'kw' })
      } else if (lang === 'powershell' && /^[A-Z][a-z]+-[A-Z][A-Za-z]+$/.test(word)) {
        tokens.push({ text: word, type: 'fn' })
      } else if (/^[A-Z][A-Za-z0-9_]{2,}$/.test(word) && (lang === 'go' || lang === 'typescript' || lang === 'python')) {
        tokens.push({ text: word, type: 'type' })
      } else if (line[master.lastIndex] === '(') {
        tokens.push({ text: word, type: 'fn' })
      } else {
        tokens.push({ text: word })
      }
    }
    last = master.lastIndex
  }
  if (last < line.length) tokens.push({ text: line.slice(last) })
  return tokens
}

export function highlightCode(code: string, rawLang?: string): SyntaxToken[][] {
  const norm = normalizeCodeLang(rawLang)
  const lines = code.replace(/\r\n/g, '\n').split('\n')
  if (!norm || norm === 'text') {
    return lines.map((l) => (l ? [{ text: l }] : []))
  }
  return lines.map((line) => highlightLineByRules(line, norm))
}

/*
 * Close any open fenced code block while text is actively streaming so ReactMarkdown renders
 * stable blocks instead of flickering raw backticks across the rest of the message.
 */
export function stabilizeStreamingMarkdown(text: string): string {
  if (!text) return ''
  let openFence: string | null = null
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  for (const line of lines) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line)
    if (!m) continue
    const marker = m[1]
    if (!openFence) {
      openFence = marker
    } else if (marker[0] === openFence[0] && marker.length >= openFence.length && /^\s*(`{3,}|~{3,})\s*$/.test(line)) {
      openFence = null
    }
  }
  if (openFence) {
    return `${text}\n${openFence}`
  }
  return text
}

/* Convert Markdown into clean plain text suitable for pasting into Feishu, WeChat, or tickets. */
export function stripMarkdownToPlainText(md: string): string {
  if (!md) return ''
  return md
    .replace(/\r\n/g, '\n')
    .replace(/^```[\w:.-]*\s*$/gm, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label: string, url: string) =>
      url.startsWith('#/') ? label : `${label} (${url})`,
    )
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s*(?:\[![A-Z]+\]\s*)?/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,!?;:，。！？；：])/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^[-*_]{3,}\s*$/gm, '────────')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/* Format a single Bohemia turn into structured Markdown for archival or sharing. */
export function formatTurnAsMarkdown(turn: Turn, langOrEn: Lang | boolean): string {
  const lang = resolveAssistantLang(langOrEn)
  const lines: string[] = []
  const stamp = turn.at ? new Date(turn.at).toLocaleString(getLocaleOption(lang).intlLocale) : ''
  lines.push(`### ${translateAssistant(lang, 'as_mdPromptHeading')}${stamp ? ` (${stamp})` : ''}`)
  lines.push('', turn.question.trim(), '')

  const traceSummary: string[] = []
  for (const item of turn.items) {
    if (item.kind === 'tool') {
      traceSummary.push(`- ${item.label}${item.detail ? ` 「${item.detail}」` : ''}${item.stat ? ` (${item.stat})` : ''}`)
    } else if (item.kind === 'command') {
      traceSummary.push(`- \`$ ${item.displayCommand || item.command}\`${item.exitCode !== undefined ? ` (exit ${item.exitCode})` : ''}`)
    } else if (item.kind === 'file_change') {
      for (const ch of item.changes) {
        traceSummary.push(`- ${ch.kind.toUpperCase()} \`${ch.path}\``)
      }
    } else if (item.kind === 'steer') {
      traceSummary.push(`- ${translateAssistant(lang, 'as_mdFollowUp')}: ${item.text}`)
    }
  }
  if (traceSummary.length > 0) {
    lines.push(`#### ${translateAssistant(lang, 'as_mdStepsHeading')}`, '', ...traceSummary, '')
  }

  if (turn.answer.trim()) {
    lines.push(`#### ${translateAssistant(lang, 'as_mdReplyHeading')}`, '', turn.answer.trim(), '')
  }
  if (turn.error) {
    lines.push(`> ${translateAssistant(lang, 'as_mdErrorLabel')}: ${turn.error}`, '')
  }
  return lines.join('\n').trim()
}

export function formatConversationAsMarkdown(turns: Turn[], title: string, langOrEn: Lang | boolean): string {
  const header = `# ${title || translateAssistant(langOrEn, 'as_mdDefaultTitle')}\n\n`
  return header + turns.map((turn) => formatTurnAsMarkdown(turn, langOrEn)).join('\n\n---\n\n')
}
