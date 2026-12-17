/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { describe, expect, it } from 'vitest'
import {
  compactCwd,
  explainExitCode,
  extractLastMeaningfulLine,
  parseAnsiOutput,
  redactSensitiveCommand,
  stripAnsi,
  summarizeCommandRich,
} from './assistant-ansi'
import {
  computeInlineDiff,
  diffStatBlocks,
  normalizeFileChangeKind,
  parseUnifiedDiff,
  splitFilePath,
} from './assistant-diff'
import {
  displayCodeLang,
  formatConversationAsMarkdown,
  formatTurnAsMarkdown,
  highlightCode,
  parseFenceMeta,
  stabilizeStreamingMarkdown,
  stripMarkdownToPlainText,
} from './assistant-syntax'
import {
  classifyApprovalRisk,
  classifyTurnError,
  extractToolErrorText,
  getToolMeta,
  inferToolHref,
  parseToolArgs,
  resolveInternalLinkMeta,
} from './assistant-tools-ui'
import { classifyToolPageScenario, isTakeoverEligiblePrompt } from './assistant-aura-logic'
import type { Turn } from './assistant-types'

describe('assistant-ansi engine', () => {
  it('parses ANSI SGR 16/256/RGB styles, strips OSC, and handles carriage-return progress lines', () => {
    const raw = '\x1b]0;title\x07Downloading 10%\rDownloading 100%\n\x1b[1;32mOK\x1b[0m \x1b[38;2;255;128;0mRGB\x1b[0m'
    const lines = parseAnsiOutput(raw)
    expect(lines).toHaveLength(2)
    expect(lines[0].plain).toBe('Downloading 100%')
    expect(lines[1].plain).toBe('OK RGB')
    expect(lines[1].hasAnsi).toBe(true)
    expect(lines[1].spans.some((s) => s.text === 'OK' && s.bold)).toBe(true)
    expect(lines[1].spans.some((s) => s.text === 'RGB' && s.fg === 'rgb(255, 128, 0)')).toBe(true)
    expect(stripAnsi(raw)).toContain('Downloading 100%')
  })

  it('redacts sensitive secrets from commands and classifies shell wrappers semantically', () => {
    const secret = 'curl -H "Authorization: Bearer sk-1234567890abcdef" --token=mysecretvalue https://example.com'
    const redacted = redactSensitiveCommand(secret)
    expect(redacted).not.toContain('sk-1234567890abcdef')
    expect(redacted).not.toContain('mysecretvalue')
    expect(redacted).toContain('•••')

    const wrapped = summarizeCommandRich('powershell.exe -NoProfile -Command "git status --short"', undefined, false)
    expect(wrapped.semanticKind).toBe('git')
    expect(wrapped.cleanCommand).toBe('git status --short')

    const testCmd = summarizeCommandRich('go test ./internal/app', undefined, true)
    expect(testCmd.semanticKind).toBe('test')

    expect(explainExitCode(127, true)).toContain('not found')
    expect(explainExitCode(137, false)).toContain('OOM')
    expect(extractLastMeaningfulLine('info ok\nError: port 8080 in use\n')).toContain('8080')
    expect(compactCwd('d:\\LFen_project\\dev_project\\lg-monitor\\internal\\app')).toContain('internal')
  })
})

describe('assistant-syntax engine', () => {
  it('highlights Go, SQL, JSON, PowerShell and parses fence filenames', () => {
    const goLines = highlightCode('func main() {\n  // hello\n  return 42\n}', 'go')
    expect(goLines).toHaveLength(4)
    expect(goLines[0].some((t) => t.type === 'kw' && t.text === 'func')).toBe(true)
    expect(goLines[1].some((t) => t.type === 'cmt')).toBe(true)
    expect(goLines[2].some((t) => t.type === 'num' && t.text === '42')).toBe(true)

    const sqlLines = highlightCode('SELECT id, latency_ms FROM probes WHERE ok = 0', 'sql')
    expect(sqlLines[0].some((t) => t.type === 'kw' && t.text === 'SELECT')).toBe(true)

    expect(parseFenceMeta('language-yaml:config/targets.yaml')).toEqual({
      lang: 'yaml',
      filename: 'config/targets.yaml',
    })
    expect(displayCodeLang('ps1', true)).toBe('PowerShell')
  })

  it('stabilizes streaming open code fences, strips markdown to plain text, and formats turns', () => {
    expect(stabilizeStreamingMarkdown('Here is code:\n```go\nfmt.Println("hi")')).toContain('\n```')
    expect(stabilizeStreamingMarkdown('```go\nx := 1\n```')).toBe('```go\nx := 1\n```')

    const plain = stripMarkdownToPlainText('## 标题\n> [!WARNING] 注意 **端口 8080** 和 [文档](#/monitors/m1)')
    expect(plain).not.toContain('**')
    expect(plain).not.toContain('##')
    expect(plain).toContain('端口 8080')

    const turn: Turn = {
      question: '检查端口 8080',
      answer: '8080 正常。',
      items: [{ kind: 'tool', id: 't1', name: 'explore', label: '探测端口', detail: '8080', stat: '1 项', state: 'done' }],
      changes: [],
      asks: [],
      at: 1700000000000,
    }
    const md = formatTurnAsMarkdown(turn, false)
    expect(md).toContain('检查端口 8080')
    expect(md).toContain('探测端口')
    const conv = formatConversationAsMarkdown([turn], '排查记录', false)
    expect(conv).toContain('# 排查记录')
  })
})

describe('assistant-diff engine', () => {
  it('parses dual-column unified diffs with inline word-diff and protects minified lines', () => {
    const diff = [
      '--- a/config/targets.yaml',
      '+++ b/config/targets.yaml',
      '@@ -10,3 +10,3 @@ func loadTargets()',
      ' name: api',
      '-interval: 30s',
      '+interval: 15s',
      ' enabled: true',
    ].join('\n')
    const parsed = parseUnifiedDiff(diff)
    expect(parsed.add).toBe(1)
    expect(parsed.del).toBe(1)
    expect(parsed.hunks).toBe(1)
    const delRow = parsed.rows.find((r) => r.kind === 'del')
    const addRow = parsed.rows.find((r) => r.kind === 'add')
    expect(delRow?.oldLine).toBe(11)
    expect(addRow?.newLine).toBe(11)
    expect(delRow?.segments?.some((s) => s.changed && s.text.includes('30'))).toBe(true)
    expect(addRow?.segments?.some((s) => s.changed && s.text.includes('15'))).toBe(true)

    const longA = 'a'.repeat(500)
    const longB = 'b'.repeat(500)
    const guarded = computeInlineDiff(longA, longB)
    expect(guarded.oldSegments.some((s) => s.changed)).toBe(false)
    expect(guarded.newSegments.some((s) => s.changed)).toBe(false)

    expect(splitFilePath('C:\\Users\\app\\targets.yaml')).toEqual({
      base: 'targets.yaml',
      dir: 'C:\\Users\\app\\',
      ext: 'yaml',
      isLgmonConfig: true,
    })
    expect(splitFilePath('config/alerts.yaml').isLgmonConfig).toBe(true)
    expect(normalizeFileChangeKind('update', 'new/path.go')).toBe('rename')
    expect(diffStatBlocks(4, 1)).toEqual(['add', 'add', 'del', 'neutral', 'neutral'])
    expect(diffStatBlocks(40, 10)).toEqual(['add', 'add', 'add', 'add', 'del'])
  })
})

describe('assistant-tools-ui & aura-logic', () => {
  it('maps lgmon tools, extracts args/errors/hrefs, grades approval risks, and classifies errors', () => {
    expect(getToolMeta('query_metrics').glyph).toBe('database')
    expect(getToolMeta('delete_monitor').risk).toBe('destructive')
    expect(getToolMeta('control_ui').glyph).toBe('computer')

    const parsedArgs = parseToolArgs('query_metrics', JSON.stringify({ sql: 'SELECT * FROM probes LIMIT 5', limit: 5 }), true)
    expect(parsedArgs.sql).toContain('SELECT * FROM probes')
    expect(parsedArgs.chips.some((c) => c.key === 'limit' && c.value === '5')).toBe(true)

    expect(extractToolErrorText(JSON.stringify({ error: { message: 'monitor not found' } }))).toBe('monitor not found')
    expect(inferToolHref('edit_monitor', JSON.stringify({ id: 'pg-main' }))).toBe('#/monitors/pg-main')

    expect(classifyApprovalRisk({ id: 'a1', kind: 'command', label: 'Shell', command: 'rm -rf /tmp/foo', state: 'waiting' })).toBe('destructive')
    expect(classifyApprovalRisk({ id: 'a2', kind: 'tool', toolName: 'add_monitor', label: 'Add', state: 'waiting' })).toBe('medium')

    expect(classifyTurnError('Codex login required (401)')).toBe('codex_login')
    expect(classifyTurnError('failed to spawn code-mode host codex-code-mode-host.exe: host executable was not found')).toBe('codex_host_missing')
    expect(classifyTurnError('Request timed out after 60s')).toBe('timeout')
    expect(resolveInternalLinkMeta('#/monitors/pg', true).glyph).toBe('service')
  })

  it('strictly suppresses PageAura for pure Q&A and unrelated tools, and enables takeover only for real workspace tasks', () => {
    // Pure conceptual Q&A is never takeover-eligible
    expect(isTakeoverEligiblePrompt('Go 的 channel 和 mutex 有什么区别？', '#/boards/home')).toBe(false)
    expect(isTakeoverEligiblePrompt('什么是 TCP TIME_WAIT？', '#/boards/home')).toBe(false)

    // Explicit optimization/control on a real page IS eligible
    expect(isTakeoverEligiblePrompt('请帮我接管并整理优化当前看板分组', '#/boards/home')).toBe(true)
    expect(isTakeoverEligiblePrompt('帮我把未监控的服务添加到当前页面', '#/boards/home')).toBe(true)

    // Unrelated tools like list_rules on a board do NOT light up aura
    const unrelated = classifyToolPageScenario({
      toolName: 'search_knowledge',
      activeHash: '#/boards/home',
      takeoverEligible: false,
      alreadyTakeover: false,
      userReclaimed: false,
      mutationCount: 0,
    })
    expect(unrelated.scenario).toBe('none')
    expect(unrelated.takeover).toBe(false)

    // Remote device mismatch suppresses local left-pane aura
    const mismatch = classifyToolPageScenario({
      toolName: 'edit_board',
      activeHash: '#/boards/home',
      targetDeviceId: 'remote-pc-1',
      takeoverEligible: true,
      alreadyTakeover: false,
      userReclaimed: false,
      mutationCount: 0,
      isMutatingFlag: true,
    })
    expect(mismatch.scenario).toBe('none')

    // Real board mutation when takeoverEligible activates takeover on desktop (tested via userReclaimed toggle)
    const reclaimed = classifyToolPageScenario({
      toolName: 'edit_board',
      activeHash: '#/boards/home',
      takeoverEligible: true,
      alreadyTakeover: false,
      userReclaimed: true,
      mutationCount: 1,
      isMutatingFlag: true,
    })
    expect(reclaimed.scenario).toBe('mutate')
    expect(reclaimed.takeover).toBe(false)
  })
})
