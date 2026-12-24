/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { I18nProvider } from './i18n'
import {
  AgentTimeline,
  AnsweredQuestionCard,
  ApprovalCard,
  QuestionCard,
  UsageTelemetry,
  countOutputLines,
  countUnifiedDiffStats,
  deriveLiveThinkingState,
  parseReasoningSummary,
} from './AssistantTimeline'
import * as assistantAnsi from './assistant-ansi'
import * as assistantDiff from './assistant-diff'
import type { Ask, Turn, UserQuestion } from './assistant-types'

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

  it('renders interactive QuestionCard with single/multi options, custom input, skip, answered card, and live waiting state', () => {
    const onSubmit = vi.fn()
    const question: UserQuestion = {
      id: 'q-card-1',
      title: '需要你确认部署参数',
      source: 'tool',
      createdAt: Date.now(),
      expiresAt: Date.now() + 29 * 60 * 1000,
      state: 'waiting',
      questions: [
        {
          id: 'mode',
          header: '部署方式',
          question: '希望如何运行服务？',
          options: [
            { label: 'Docker 容器', description: '隔离且易回滚' },
            { label: 'Windows 服务', description: '开机自启' },
          ],
          allowOther: true,
        },
        {
          id: 'extras',
          header: '附加项',
          question: '需要同时开启哪些能力？',
          multiSelect: true,
          options: [{ label: '自动健康检查' }, { label: '飞书告警' }],
          allowOther: true,
        },
      ],
    }

    const view = wrap(<QuestionCard question={question} index={0} totalPending={1} onSubmit={onSubmit} />)
    expect(screen.getByText('需要你确认部署参数')).toBeVisible()
    expect(screen.getByText('已发系统弹窗提醒')).toBeVisible()
    const submitBtn = screen.getByRole('button', { name: '提交回答' })
    expect(submitBtn).toBeDisabled()

    // Select single option for Q1 and two options for Q2
    fireEvent.click(screen.getByRole('radio', { name: /Docker 容器/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /自动健康检查/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /飞书告警/ }))
    expect(submitBtn).not.toBeDisabled()

    fireEvent.click(submitBtn)
    expect(onSubmit).toHaveBeenCalledWith(
      {
        mode: ['Docker 容器'],
        extras: ['自动健康检查', '飞书告警'],
      },
      false,
    )

    // Skip button invokes cancel=true
    fireEvent.click(screen.getByRole('button', { name: '跳过' }))
    expect(onSubmit).toHaveBeenLastCalledWith({}, true)

    // Live thinking indicator recognizes waitingQuestion
    const turn: Turn = {
      question: '部署博客',
      answer: '',
      items: [],
      changes: [],
      asks: [],
      questions: [question],
      at: Date.now(),
    }
    const live = deriveLiveThinkingState(turn, undefined, undefined, undefined, undefined, 'zh', '等待确认', question)
    expect(live.kind).toBe('waiting')
    expect(live.tag).toBe('等你回答')
    expect(live.text).toContain('需要你确认部署参数')

    // AnsweredQuestionCard renders collapsible summary
    view.unmount()
    const answered: UserQuestion = {
      ...question,
      state: 'answered',
      answers: { mode: ['Docker 容器'], extras: ['飞书告警'] },
    }
    wrap(<AnsweredQuestionCard question={answered} />)
    expect(screen.getByText('已回答')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: /需要你确认部署参数/ }))
    expect(screen.getByText('希望如何运行服务？')).toBeVisible()
  })

  it('supports custom text input, Enter submission, and secret visibility toggle in QuestionCard', () => {
    const onSubmit = vi.fn()
    const question: UserQuestion = {
      id: 'q-custom-1',
      title: '填写目标地址',
      source: 'codex',
      createdAt: Date.now(),
      expiresAt: Date.now() + 10 * 60 * 1000,
      state: 'waiting',
      questions: [
        {
          id: 'endpoint',
          header: '接口地址',
          question: '请输入自定义回调地址',
          options: [{ label: 'http://127.0.0.1:8080' }],
          allowOther: true,
          isSecret: true,
        },
      ],
    }

    wrap(<QuestionCard question={question} onSubmit={onSubmit} />)
    const input = screen.getByLabelText('接口地址 - 其他回答') as HTMLInputElement
    expect(input.type).toBe('password')

    fireEvent.click(screen.getByRole('button', { name: '显示输入内容' }))
    expect(input.type).toBe('text')

    fireEvent.change(input, { target: { value: 'https://internal.example.test/hook' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith({ endpoint: ['https://internal.example.test/hook'] }, false)
  })

  it('skips parseUnifiedDiff and parseAnsiOutput when collapsed and parses unified diff only once on expand', () => {
    expect(countOutputLines('')).toBe(0)
    expect(countOutputLines('a\nb\nc\n\n')).toBe(3)
    expect(countUnifiedDiffStats('--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,3 @@\n-old\n+new1\n+new2\n ctx')).toEqual({
      add: 2,
      del: 1,
    })

    const diffSpy = vi.spyOn(assistantDiff, 'parseUnifiedDiff')
    const ansiSpy = vi.spyOn(assistantAnsi, 'parseAnsiOutput')

    try {
      const turn: Turn = {
        question: '更新配置',
        answer: '完成。',
        ms: 4100,
        items: [
          {
            kind: 'command',
            id: 'cmd-done-1',
            command: 'go test ./...',
            displayCommand: 'go test ./...',
            output: '\x1b[32mPASS\x1b[0m\nline 2\nline 3\n',
            exitCode: 0,
            durationMs: 420,
            state: 'done',
          },
          {
            kind: 'file_change',
            id: 'fc-done-1',
            state: 'done',
            changes: [
              {
                path: 'config/targets.yaml',
                kind: 'update',
                diff: '--- a/config/targets.yaml\n+++ b/config/targets.yaml\n@@ -1,2 +1,3 @@\n-interval: 30s\n+interval: 15s\n+timeout: 5s',
              },
            ],
          },
        ],
        changes: [],
        asks: [],
        at: Date.now() - 5000,
      }

      const view = wrap(<AgentTimeline turn={turn} live={false} />)
      // Fold header already shows lightweight +2 -1 stats with ZERO full diff or ANSI parses!
      const foldBtn = screen.getByRole('button', { name: /用时 4 秒/ })
      expect(foldBtn.textContent).toContain('+2')
      expect(foldBtn.textContent).toContain('-1')
      expect(diffSpy).not.toHaveBeenCalled()
      expect(ansiSpy).not.toHaveBeenCalled()

      // Expand timeline fold: individual completed command & file diff rows are still collapsed -> still 0 parses!
      fireEvent.click(foldBtn)
      expect(diffSpy).not.toHaveBeenCalled()
      expect(ansiSpy).not.toHaveBeenCalled()

      // Expand file diff: parseUnifiedDiff runs ONCE (shared from FileChangeRow into DiffViewer, not 3x!).
      fireEvent.click(screen.getByRole('button', { name: /targets\.yaml/ }))
      expect(view.container.querySelector('.ai-diff-table')).toBeTruthy()
      expect(diffSpy).toHaveBeenCalledTimes(1)

      // Expand completed command: parseAnsiOutput runs ONCE now that the console is open.
      fireEvent.click(screen.getByRole('button', { name: /go test/ }))
      expect(view.container.querySelector('.ai-ca-console')).toBeTruthy()
      expect(ansiSpy).toHaveBeenCalledTimes(1)
    } finally {
      diffSpy.mockRestore()
      ansiSpy.mockRestore()
    }
  })
})
