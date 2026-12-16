/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/*
 * Codex-standard Unified Diff parser:
 *   - Real dual-column old/new line numbering computed from @@ hunk headers
 *   - Word/character-level inline diff highlighting for adjacent -/+ pairs (with minified-line safety guard)
 *   - Windows/POSIX path splitting + lgmon config badge detection
 *   - 5-square proportional stat bar computation
 */

export type InlineDiffSegment = {
  text: string
  changed?: boolean
}

export type DiffRowKind = 'add' | 'del' | 'ctx' | 'hunk' | 'meta' | 'note'

export type ParsedDiffRow = {
  kind: DiffRowKind
  oldLine?: number
  newLine?: number
  text: string
  hunkRange?: string
  hunkContext?: string
  segments?: InlineDiffSegment[]
}

export type ParsedUnifiedDiff = {
  rows: ParsedDiffRow[]
  add: number
  del: number
  hunks: number
  isBinary: boolean
}

const MAX_INLINE_DIFF_LEN = 480

/* Compute concise prefix/suffix + token inline diff between an adjacent removed/added line pair. */
export function computeInlineDiff(
  oldText: string,
  newText: string,
): { oldSegments: InlineDiffSegment[]; newSegments: InlineDiffSegment[] } {
  if (
    oldText === newText ||
    oldText.length > MAX_INLINE_DIFF_LEN ||
    newText.length > MAX_INLINE_DIFF_LEN
  ) {
    return {
      oldSegments: [{ text: oldText }],
      newSegments: [{ text: newText }],
    }
  }
  let prefix = 0
  const minLen = Math.min(oldText.length, newText.length)
  while (prefix < minLen && oldText[prefix] === newText[prefix]) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < minLen - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix++
  }

  const build = (str: string): InlineDiffSegment[] => {
    const out: InlineDiffSegment[] = []
    if (prefix > 0) out.push({ text: str.slice(0, prefix) })
    const mid = str.slice(prefix, str.length - suffix)
    if (mid.length > 0) out.push({ text: mid, changed: true })
    if (suffix > 0) out.push({ text: str.slice(str.length - suffix) })
    return out.length ? out : [{ text: str }]
  }

  return {
    oldSegments: build(oldText),
    newSegments: build(newText),
  }
}

const HUNK_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/

export function parseUnifiedDiff(diff?: string): ParsedUnifiedDiff {
  if (!diff || !diff.trim()) {
    return { rows: [], add: 0, del: 0, hunks: 0, isBinary: false }
  }
  const rawLines = diff.replace(/\r\n/g, '\n').split('\n')
  // Trim single trailing empty string produced by final newline.
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }

  const rows: ParsedDiffRow[] = []
  let oldNum = 0
  let newNum = 0
  let inHunk = false
  let add = 0
  let del = 0
  let hunks = 0
  let isBinary = false

  for (const line of rawLines) {
    if (/^Binary files\s+.*differ$/i.test(line) || /^GIT binary patch$/i.test(line)) {
      isBinary = true
      rows.push({ kind: 'note', text: line })
      continue
    }
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('rename from ') ||
      line.startsWith('rename to ')
    ) {
      rows.push({ kind: 'meta', text: line })
      continue
    }
    if (line.startsWith('\\ No newline at end of file')) {
      rows.push({ kind: 'note', text: line })
      continue
    }
    const hm = HUNK_RE.exec(line)
    if (hm) {
      oldNum = Number.parseInt(hm[1], 10)
      newNum = Number.parseInt(hm[3], 10)
      inHunk = true
      hunks++
      const oldRange = hm[2] ? `${hm[1]},${hm[2]}` : hm[1]
      const newRange = hm[4] ? `${hm[3]},${hm[4]}` : hm[3]
      rows.push({
        kind: 'hunk',
        text: line,
        hunkRange: `-${oldRange} +${newRange}`,
        hunkContext: hm[5]?.trim() || undefined,
      })
      continue
    }
    if (line.startsWith('+')) {
      add++
      rows.push({
        kind: 'add',
        newLine: inHunk ? newNum++ : undefined,
        text: line.slice(1),
      })
      continue
    }
    if (line.startsWith('-')) {
      del++
      rows.push({
        kind: 'del',
        oldLine: inHunk ? oldNum++ : undefined,
        text: line.slice(1),
      })
      continue
    }
    rows.push({
      kind: 'ctx',
      oldLine: inHunk ? oldNum++ : undefined,
      newLine: inHunk ? newNum++ : undefined,
      text: line.startsWith(' ') ? line.slice(1) : line,
    })
  }

  // Pair up consecutive del/add runs of equal length (or paired prefixes) for crisp word-level inline highlights.
  let i = 0
  while (i < rows.length) {
    if (rows[i].kind !== 'del') {
      i++
      continue
    }
    const delStart = i
    while (i < rows.length && rows[i].kind === 'del') i++
    const addStart = i
    while (i < rows.length && rows[i].kind === 'add') i++
    const delCount = addStart - delStart
    const addCount = i - addStart
    const pairCount = Math.min(delCount, addCount)
    for (let p = 0; p < pairCount; p++) {
      const dRow = rows[delStart + p]
      const aRow = rows[addStart + p]
      const { oldSegments, newSegments } = computeInlineDiff(dRow.text, aRow.text)
      dRow.segments = oldSegments
      aRow.segments = newSegments
    }
  }

  return { rows, add, del, hunks, isBinary }
}

const LGMON_CONFIG_FILES = new Set([
  'targets.yaml',
  'rules.yaml',
  'alerts.yaml',
  'config.yaml',
  'notifiers.yaml',
  'settings.yaml',
  'boards.yaml',
  'services.json',
])

export function splitFilePath(rawPath: string): {
  dir: string
  base: string
  ext: string
  isLgmonConfig: boolean
} {
  const clean = (rawPath || '').trim()
  const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  const dir = lastSlash >= 0 ? clean.slice(0, lastSlash + 1) : ''
  const base = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean
  const dot = base.lastIndexOf('.')
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
  const isLgmonConfig = LGMON_CONFIG_FILES.has(base.toLowerCase())
  return { dir, base, ext, isLgmonConfig }
}

export type NormalizedFileKind = 'add' | 'update' | 'delete' | 'rename'

export function normalizeFileChangeKind(kind?: string, movePath?: string): NormalizedFileKind {
  if (movePath) return 'rename'
  const low = (kind || '').toLowerCase()
  if (low === 'add' || low === 'create' || low === 'created' || low === 'new') return 'add'
  if (low === 'delete' || low === 'deleted' || low === 'remove' || low === 'removed') return 'delete'
  if (low === 'rename' || low === 'renamed' || low === 'move' || low === 'moved' || low === 'copy') return 'rename'
  return 'update'
}

export function diffStatBlocks(add: number, del: number): ('add' | 'del' | 'neutral')[] {
  const total = add + del
  if (total <= 0) return ['neutral', 'neutral', 'neutral', 'neutral', 'neutral']
  const filled = Math.min(5, Math.max(1, Math.round(Math.log2(total + 1))))
  const addBlocks = add === 0 ? 0 : del === 0 ? filled : Math.max(1, Math.min(filled - 1, Math.round((add / total) * filled)))
  const delBlocks = filled - addBlocks
  const out: ('add' | 'del' | 'neutral')[] = []
  for (let i = 0; i < addBlocks; i++) out.push('add')
  for (let i = 0; i < delBlocks; i++) out.push('del')
  while (out.length < 5) out.push('neutral')
  return out
}
