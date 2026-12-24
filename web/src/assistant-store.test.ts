/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API } from './api'
import {
  compactTurnCached,
  resetAssistantStoreForTest,
  sendAssistantMessage,
  stopAssistantRun,
} from './assistant-store'
import type { Turn } from './assistant-types'

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  resetAssistantStoreForTest(false)
})

afterEach(() => {
  stopAssistantRun()
  vi.useRealTimers()
  vi.restoreAllMocks()
  sessionStorage.clear()
  localStorage.clear()
  resetAssistantStoreForTest(false)
})

describe('assistant-store persistence & compaction performance', () => {
  it('debounces non-terminal tool, ui_action, and pageActivity writes instead of writing synchronously on every event', async () => {
    vi.useFakeTimers()
    let sseCtrl!: ReadableStreamDefaultController<Uint8Array>
    const encoder = new TextEncoder()
    const fetcher = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          sseCtrl = ctrl
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    })
    const api = new API('fake-token', fetcher)
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')

    const run = sendAssistantMessage(api, '检查一下当前面板状态并列出服务')
    // Wait for initial POST /assistant/chat and initial persist on send.
    await vi.advanceTimersByTimeAsync(20)
    const turnWritesAfterStart = setItemSpy.mock.calls.filter(([k]) => k === 'lgmon-assistant-turns').length

    // Emit a rapid burst of 5 non-terminal tool + ui_action + reasoning events.
    sseCtrl.enqueue(
      encoder.encode(
        'event: tool\ndata: {"id":"t1","name":"list_monitors","state":"running","title":"读取服务"}\n\n' +
          'event: tool\ndata: {"id":"t1","name":"list_monitors","state":"done","title":"读取服务","summary":"3 个服务"}\n\n' +
          'event: ui_action\ndata: {"action":"navigate","target":"#/boards/main","summary":"打开主板"}\n\n' +
          'event: reasoning\ndata: {"id":"r1","text":"正在分析服务状态"}\n\n' +
          'event: text\ndata: {"delta":"一切正常"}\n\n',
      ),
    )
    await vi.advanceTimersByTimeAsync(100)

    // Still inside the 1200ms debounce window: ZERO synchronous sessionStorage turn writes happened during the burst!
    const turnWritesDuringBurst = setItemSpy.mock.calls.filter(([k]) => k === 'lgmon-assistant-turns').length
    expect(turnWritesDuringBurst).toBe(turnWritesAfterStart)

    // Advancing past the 1200ms debounce window coalesces the entire burst into ONE write.
    await vi.advanceTimersByTimeAsync(1200)
    const turnWritesAfterDebounce = setItemSpy.mock.calls.filter(([k]) => k === 'lgmon-assistant-turns').length
    expect(turnWritesAfterDebounce).toBe(turnWritesAfterStart + 1)

    sseCtrl.enqueue(encoder.encode('event: done\ndata: {}\n\n'))
    sseCtrl.close()
    await run
  })

  it('flushes pending debounced session persistence immediately on pagehide', async () => {
    vi.useFakeTimers()
    let sseCtrl!: ReadableStreamDefaultController<Uint8Array>
    const encoder = new TextEncoder()
    const fetcher = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          sseCtrl = ctrl
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    })
    const api = new API('fake-token', fetcher)
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')

    const run = sendAssistantMessage(api, '帮我看下告警')
    await vi.advanceTimersByTimeAsync(20)
    const writesBefore = setItemSpy.mock.calls.filter(([k]) => k === 'lgmon-assistant-turns').length

    sseCtrl.enqueue(encoder.encode('event: text\ndata: {"delta":"即将切页前的回答"}\n\n'))
    await vi.advanceTimersByTimeAsync(50)
    expect(setItemSpy.mock.calls.filter(([k]) => k === 'lgmon-assistant-turns').length).toBe(writesBefore)

    // Dispatch pagehide BEFORE the 1200ms timer fires -> flushes immediately!
    window.dispatchEvent(new Event('pagehide'))
    expect(setItemSpy.mock.calls.filter(([k]) => k === 'lgmon-assistant-turns').length).toBe(writesBefore + 1)
    expect(sessionStorage.getItem('lgmon-assistant-turns')).toContain('即将切页前的回答')

    sseCtrl.close()
    await run
  })

  it('caches compacted turn objects for unchanged historical turns while compacting active turns freshly', () => {
    const historicalTurn: Turn = {
      question: '昨天的状态如何',
      answer: '全部正常',
      at: 1_000_000,
      items: [
        {
          kind: 'tool',
          id: 't-old',
          name: 'list_monitors',
          label: '查询服务',
          state: 'done',
          output: 'x'.repeat(20_000),
        },
      ],
      changes: [],
      asks: [],
    }
    const first = compactTurnCached(historicalTurn)
    const second = compactTurnCached(historicalTurn)
    // Exact same cached object reference is reused without re-running compaction.
    expect(second).toBe(first)

    // When an active turn mutates into a new object reference, it compacts freshly without affecting historical turns.
    const activeTurnV1: Turn = {
      question: '当前状态',
      answer: '部分',
      at: 1_000_001,
      items: [],
      changes: [],
      asks: [],
    }
    const activeTurnV2: Turn = {
      ...activeTurnV1,
      answer: '部分正常，继续检查',
    }
    const c1 = compactTurnCached(activeTurnV1)
    const c2 = compactTurnCached(activeTurnV2)
    expect(c2).not.toBe(c1)
    expect(c2.answer).toBe('部分正常，继续检查')
    expect(compactTurnCached(historicalTurn)).toBe(first)
  })
})
