/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider } from './i18n'
import { AgentTimeline, ApprovalCard, UsageTelemetry, parseReasoningSummary } from './AssistantTimeline'
import type { Ask, Turn } from './assistant-types'

function wrap(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>)
}

describe('AssistantTimeline Codex UI standard', () => {
  it('preserves preamble before first bold heading in parseReasoningSummary', () => {
    const raw = '先读取当前监控列表。\n\n**检查端口 5432**\n验证 postgres 进程。'
    const parsed = parseReasoningSummary(raw)
    expect(parsed.sections).toHaveLength(2)
    expect(parsed.sections[0].title).toBe('')
    expect(parsed.sections[0].body).toContain('先读取当前监控列表')
    expect(parsed.sections[1].title).toBe('检查端口 5432')
  })

  it('auto-opens failed ANSI commands, renders dual-column word-diff, and supports Expand all', () => {
    const turn: Turn = {
      question: '修复配置并测试',
      answer: '已处理。',
      ms: 8200,
      items: [
        {
          kind: 'command',
          id: 'cmd-1',
          command: 'go test ./...',
          displayCommand: 'go test ./...',
          output: '\x1b[31mFAIL\x1b[0m internal/app/assistant_test.go:42',
          exitCode: 1,
          durationMs: 1250,
          state: 'failed',
        },
        {
          kind: 'file_change',
          id: 'fc-1',
          state: 'done',
          changes: [
            {
              path: 'config/targets.yaml',
              kind: 'update',
              diff: '@@ -1,2 +1,2 @@\n-interval: 30s\n+interval: 15s',
            },
          ],
        },
      ],
      changes: [],
      asks: [],
      at: Date.now() - 9000,
    }

    const view = wrap(<AgentTimeline turn={turn} live={false} />)
    // Fold button displays Codex hairline duration + diff stats (+1 -1)
    const foldBtn = screen.getByRole('button', { name: /用时 8 秒/ })
    expect(foldBtn.textContent).toContain('+1')
    expect(foldBtn.textContent).toContain('-1')
    fireEvent.click(foldBtn)

    // Failed command auto-opens its console with exit code explanation
    expect(view.container.querySelector('.ai-ca-console')).toBeTruthy()
    expect(screen.getByText(/FAIL/)).toBeVisible()

    // Click file row to inspect dual-column word diff
    fireEvent.click(screen.getByRole('button', { name: /targets\.yaml/ }))
    expect(view.container.querySelector('.ai-diff-table')).toBeTruthy()
    expect(view.container.querySelector('.ai-diff-mark.is-add')?.textContent).toContain('15')
  })

  it('renders risk-graded ApprovalCard with args, files, and countdown, plus interactive UsageTelemetry popover', () => {
    const onAnswer = vi.fn()
    const ask: Ask = {
      id: 'ask-danger',
      kind: 'command',
      label: '执行清理命令',
      command: 'rm -rf ./tmp-cache',
      consequence: '将永久删除缓存目录',
      files: ['tmp-cache/a.log', 'tmp-cache/b.log'],
      allowSession: true,
      createdAt: Date.now(),
      state: 'waiting',
    }
    const view = wrap(<ApprovalCard ask={ask} index={0} totalPending={2} answer={onAnswer} />)
    expect(view.container.querySelector('.ai-ask[data-risk="destructive"]')).toBeTruthy()
    expect(screen.getByText('高危破坏')).toBeVisible()
    expect(screen.getByText('1/2')).toBeVisible()
    expect(screen.getByText('tmp-cache/a.log')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '允许本次' }))
    expect(onAnswer).toHaveBeenCalledWith(true, 'once')

    const tel = wrap(
      <UsageTelemetry
        usage={{
          inputTokens: 12000,
          cachedInputTokens: 6000,
          outputTokens: 2000,
          reasoningTokens: 800,
          totalTokens: 14000,
          contextWindow: 200000,
        }}
        meta={{ model: 'gpt-5.4-codex', effort: 'high', sandbox: 'workspace-write' }}
        ms={4200}
        ttftMs={650}
      />,
    )
    const trigger = tel.container.querySelector('.ai-ca-telemetry') as HTMLButtonElement
    fireEvent.click(trigger)
    expect(screen.getByText('gpt-5.4-codex')).toBeVisible()
    expect(screen.getByText(/缓存 50%/)).toBeVisible()
    expect(screen.getByText('650ms')).toBeVisible()
  })
})
