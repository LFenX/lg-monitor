/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_DIR = path.join(WEB_ROOT, 'src')
const LOCALES_DIR = path.join(SRC_DIR, 'locales')

const CJK_RE = /[\u4e00-\u9fff]/
const INLINE_LANG_BRANCH_RE = /\blang\s*[!=]==?\s*['"](?:en|zh)['"]/

function findMatchingBrace(text, openIndex) {
  let depth = 0
  for (let i = openIndex; i < text.length; i += 1) {
    const c = text[i]
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function parsePluralBranches(source) {
  const branches = new Map()
  let i = 0
  const len = source.length
  while (i < len) {
    while (i < len && /\s/.test(source[i])) i += 1
    if (i >= len) break
    const keyStart = i
    while (i < len && !/\s|\{/.test(source[i])) i += 1
    const key = source.slice(keyStart, i).trim()
    while (i < len && /\s/.test(source[i])) i += 1
    if (source[i] !== '{') break
    const closeIdx = findMatchingBrace(source, i)
    if (closeIdx === -1) break
    branches.set(key, source.slice(i + 1, closeIdx))
    i = closeIdx + 1
  }
  return branches
}

function collectPlaceholders(template, out) {
  let i = 0
  while (i < template.length) {
    if (template[i] !== '{') {
      i += 1
      continue
    }
    const closeIdx = findMatchingBrace(template, i)
    if (closeIdx === -1) break
    const inner = template.slice(i + 1, closeIdx)
    const firstComma = inner.indexOf(',')
    if (firstComma === -1) {
      const name = inner.trim()
      if (name) out.add(name)
    } else {
      const name = inner.slice(0, firstComma).trim()
      if (name) out.add(name)
      const rest = inner.slice(firstComma + 1)
      const secondComma = rest.indexOf(',')
      if (secondComma !== -1) {
        const formatType = rest.slice(0, secondComma).trim()
        if (formatType === 'plural') {
          const branches = parsePluralBranches(rest.slice(secondComma + 1))
          for (const branchText of branches.values()) {
            collectPlaceholders(branchText, out)
          }
        }
      }
    }
    i = closeIdx + 1
  }
}

export function extractTemplatePlaceholders(template) {
  const vars = new Set()
  collectPlaceholders(template, vars)
  return vars
}

/**
 * Evaluates a simple TS locale catalog module (plain key/value pairs and spread imports)
 * into a runtime object without requiring external TS loaders.
 */
function loadCatalogModule(filePath, cache = new Map()) {
  const resolved = path.resolve(filePath)
  if (cache.has(resolved)) return cache.get(resolved)

  const raw = fs.readFileSync(resolved, 'utf8')
  const imports = {}
  const dir = path.dirname(resolved)

  let body = raw
    .replace(/^\s*import\s+type\s+[^\n]+$/gm, '')
    .replace(/^\s*export\s+type\s+[^\n]+$/gm, '')
    .replace(/^\s*import\s+\{\s*([^}]+)\s*\}\s+from\s+['"]([^'"]+)['"]\s*;?\s*$/gm, (_, names, spec) => {
      const target = spec.endsWith('.ts') ? path.resolve(dir, spec) : path.resolve(dir, `${spec}.ts`)
      const mod = loadCatalogModule(target, cache)
      for (const piece of names.split(',')) {
        const cleaned = piece.trim()
        if (!cleaned || cleaned.startsWith('type ')) continue
        const [orig, alias] = cleaned.split(/\s+as\s+/).map((s) => s.trim())
        imports[alias || orig] = mod[orig]
      }
      return ''
    })

  // Strip TS type annotations on exported const declarations and trailing `as const`.
  body = body
    .replace(/export\s+const\s+(\w+)\s*(?::\s*[^=]+)?=\s*/g, 'exports.$1 = ')
    .replace(/\}\s+as\s+const\b/g, '}')

  const exportsObj = {}
  const sandbox = { ...imports, exports: exportsObj }
  vm.runInNewContext(body, sandbox, { filename: resolved })
  cache.set(resolved, exportsObj)
  return exportsObj
}

function buildExemptLineSet(lines) {
  const exempt = new Set()
  let inBlock = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (line.includes('i18n-exempt-start')) inBlock = true
    if (inBlock) exempt.add(i)
    if (line.includes('i18n-exempt-end')) inBlock = false
  }
  return exempt
}

function isExemptLine(lines, exemptBlockLines, zeroBasedLine) {
  if (exemptBlockLines.has(zeroBasedLine)) return true
  for (let offset = 0; offset <= 2; offset += 1) {
    const idx = zeroBasedLine - offset
    if (idx < 0) break
    if (/i18n-exempt(?!-(?:start|end)\b)/.test(lines[idx] ?? '')) return true
  }
  return false
}

/**
 * Strips comments and regex literals while preserving line numbers, returning code-only lines
 * so CJK literals and inline lang branches can be checked accurately with zero false positives on comments.
 */
function stripCommentsAndRegexes(source) {
  const out = []
  let i = 0
  const len = source.length
  let prevNonSpace = ''

  const canPrecedeRegex = (ch, buf) => {
    if (!ch) return true
    if ('([{,;:!?=+-*%&|^~<'.includes(ch)) return true
    const tail = buf.slice(Math.max(0, buf.length - 12)).join('')
    // Allow regex right after an arrow function `=>`, never after a JSX closing `>`.
    if (ch === '>') return /=>\s*$/.test(tail)
    // Check keywords like return, case, throw, typeof, in, of
    return /\b(?:return|case|throw|typeof|in|of|else|do|new|void|delete|await)\s*$/.test(tail)
  }

  while (i < len) {
    const ch = source[i]
    const next = source[i + 1]

    // Line comment
    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') {
        out.push(' ')
        i += 1
      }
      continue
    }

    // Block comment
    if (ch === '/' && next === '*') {
      out.push(' ', ' ')
      i += 2
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          out.push(' ', ' ')
          i += 2
          break
        }
        out.push(source[i] === '\n' ? '\n' : ' ')
        i += 1
      }
      continue
    }

    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch
      out.push(ch)
      i += 1
      while (i < len) {
        const c = source[i]
        out.push(c)
        i += 1
        if (c === '\\' && i < len) {
          out.push(source[i])
          i += 1
          continue
        }
        if (c === quote || c === '\n') break
      }
      prevNonSpace = quote
      continue
    }

    // Template literal
    if (ch === '`') {
      out.push(ch)
      i += 1
      let exprDepth = 0
      while (i < len) {
        const c = source[i]
        if (exprDepth === 0 && c === '\\' && i + 1 < len) {
          out.push(c, source[i + 1])
          i += 2
          continue
        }
        if (exprDepth === 0 && c === '`') {
          out.push(c)
          i += 1
          break
        }
        if (exprDepth === 0 && c === '$' && source[i + 1] === '{') {
          out.push('$', '{')
          i += 2
          exprDepth = 1
          continue
        }
        if (exprDepth > 0) {
          if (c === '{') exprDepth += 1
          else if (c === '}') exprDepth -= 1
        }
        out.push(c)
        i += 1
      }
      prevNonSpace = '`'
      continue
    }

    // Regex literal (never misparse JSX closing tags such as `</span>` or `</>` as regex openers).
    const isJsxCloseTag = source[i - 1] === '<' && /[A-Za-z_$>]/.test(next || '')
    if (ch === '/' && next !== '/' && next !== '*' && !isJsxCloseTag && canPrecedeRegex(prevNonSpace, out)) {
      // Confirm it closes on the same line (JS regexes cannot span lines).
      let j = i + 1
      let inClass = false
      let valid = false
      while (j < len && source[j] !== '\n') {
        const c = source[j]
        if (c === '\\') {
          j += 2
          continue
        }
        if (c === '[') inClass = true
        else if (c === ']') inClass = false
        else if (c === '/' && !inClass) {
          valid = true
          j += 1
          while (j < len && /[a-z]/i.test(source[j])) j += 1
          break
        }
        j += 1
      }
      if (valid) {
        for (let k = i; k < j; k += 1) out.push(' ')
        i = j
        prevNonSpace = '/'
        continue
      }
    }

    out.push(ch)
    if (!/\s/.test(ch)) prevNonSpace = ch
    i += 1
  }

  return out.join('')
}

function collectSourceFiles(dirPath, out = []) {
  if (!fs.existsSync(dirPath)) return out
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'locales' || entry.name === 'test' || entry.name === '__tests__') continue
      collectSourceFiles(full, out)
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

export function runI18nCheck() {
  const errors = []
  const zhMod = loadCatalogModule(path.join(LOCALES_DIR, 'zh.ts'))
  const enMod = loadCatalogModule(path.join(LOCALES_DIR, 'en.ts'))
  const zhDict = zhMod.zh
  const enDict = enMod.en

  if (!zhDict || typeof zhDict !== 'object') {
    errors.push('[zh] Failed to load zh locale dictionary.')
  }
  if (!enDict || typeof enDict !== 'object') {
    errors.push('[en] Failed to load en locale dictionary.')
  }

  const zhKeys = zhDict ? Object.keys(zhDict) : []
  const enKeys = enDict ? Object.keys(enDict) : []
  const zhSet = new Set(zhKeys)
  const enSet = new Set(enKeys)

  for (const key of zhKeys) {
    const zhVal = zhDict[key]
    if (typeof zhVal !== 'string' || zhVal.trim().length === 0) {
      errors.push(`[zh] Empty translation value for key "${key}".`)
    }
    if (!enSet.has(key)) {
      errors.push(`[en] Missing key "${key}".`)
      continue
    }
    const enVal = enDict[key]
    if (typeof enVal !== 'string' || enVal.trim().length === 0) {
      errors.push(`[en] Empty translation value for key "${key}".`)
      continue
    }
    if (typeof zhVal === 'string') {
      const expectedVars = extractTemplatePlaceholders(zhVal)
      const actualVars = extractTemplatePlaceholders(enVal)
      const missingVars = [...expectedVars].filter((v) => !actualVars.has(v))
      const extraVars = [...actualVars].filter((v) => !expectedVars.has(v))
      if (missingVars.length > 0 || extraVars.length > 0) {
        errors.push(
          `[en] Placeholder mismatch on "${key}": expected {${[...expectedVars].join(', ')}}, got {${[...actualVars].join(', ')}}.`,
        )
      }
    }
  }

  for (const key of enKeys) {
    if (!zhSet.has(key)) {
      errors.push(`[en] Extra key "${key}" not present in zh.`)
    }
  }

  const uiViolations = []
  const files = collectSourceFiles(SRC_DIR)
  for (const filePath of files) {
    const raw = fs.readFileSync(filePath, 'utf8')
    const rawLines = raw.split(/\r?\n/)
    const exemptBlockLines = buildExemptLineSet(rawLines)
    const stripped = stripCommentsAndRegexes(raw)
    const codeLines = stripped.split(/\r?\n/)
    const relPath = path.relative(WEB_ROOT, filePath).replace(/\\/g, '/')

    for (let idx = 0; idx < codeLines.length; idx += 1) {
      const line = codeLines[idx] ?? ''
      if (isExemptLine(rawLines, exemptBlockLines, idx)) continue
      if (/console\.(?:log|warn|error|info|debug)\s*\(/.test(line)) continue

      if (CJK_RE.test(line)) {
        uiViolations.push({
          file: relPath,
          line: idx + 1,
          kind: 'cjk',
          snippet: (rawLines[idx] ?? '').trim().slice(0, 100),
        })
      } else if (INLINE_LANG_BRANCH_RE.test(line)) {
        uiViolations.push({
          file: relPath,
          line: idx + 1,
          kind: 'lang-branch',
          snippet: (rawLines[idx] ?? '').trim().slice(0, 100),
        })
      }
    }
  }

  return {
    keyCount: zhKeys.length,
    catalogErrors: errors,
    uiViolations,
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const summaryOnly = process.argv.includes('--summary')
  const result = runI18nCheck()
  const totalErrors = result.catalogErrors.length + result.uiViolations.length

  if (totalErrors === 0) {
    console.log(
      `i18n:check passed — 2 locales × ${result.keyCount} keys verified, 0 catalog errors, 0 hardcoded CJK or inline lang branches.`,
    )
    process.exit(0)
  }

  if (result.catalogErrors.length > 0) {
    console.error(`\nCatalog errors (${result.catalogErrors.length}):`)
    for (const err of result.catalogErrors.slice(0, 50)) {
      console.error(`  - ${err}`)
    }
  }

  if (result.uiViolations.length > 0) {
    const byFile = new Map()
    for (const v of result.uiViolations) {
      const list = byFile.get(v.file) ?? []
      list.push(v)
      byFile.set(v.file, list)
    }
    const sorted = [...byFile.entries()].sort((a, b) => b[1].length - a[1].length)
    console.error(
      `\nHardcoded UI / inline lang violations: ${result.uiViolations.length} across ${sorted.length} files`,
    )
    if (summaryOnly) {
      for (const [file, list] of sorted) {
        const cjk = list.filter((x) => x.kind === 'cjk').length
        const branch = list.filter((x) => x.kind === 'lang-branch').length
        console.error(`  ${String(list.length).padStart(4)}  ${file}  (cjk=${cjk}, lang=${branch})`)
      }
    } else {
      for (const v of result.uiViolations.slice(0, 120)) {
        console.error(`  - ${v.file}:${v.line} [${v.kind}] ${v.snippet}`)
      }
      if (result.uiViolations.length > 120) {
        console.error(`  ... and ${result.uiViolations.length - 120} more (use --summary for per-file breakdown)`)
      }
    }
  }

  process.exit(1)
}
