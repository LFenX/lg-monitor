/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { describe, expect, it } from 'vitest'
import { computeStableSupersededByTurn, splitStreamingMarkdownBlocks } from './Assistant'
import type { Turn } from './assistant-types'

function makeTurn(answer: string, widgetKind?: 'services' | 'alerts' | 'receipt'): Turn {
  return {
    question: 'q',
    answer,
    items: widgetKind
      ? [
          {
            kind: 'widget',
            id: `w-${widgetKind}`,
            widget: {
              id: `w-${widgetKind}`,
              kind: widgetKind,
              title: 't',
              data: {},
            },
          },
        ]
      : [],
    changes: [],
    asks: [],
    at: 1_700_000_000_000,
  }
}

describe('Assistant streaming performance helpers', () => {
  it('preserves supersededByTurn Set references for historical turns across streaming ticks', () => {
    const t0 = makeTurn('a0', 'services')
    const t1 = makeTurn('a1', 'alerts')
    const t2a = makeTurn('streaming...')
    const first = computeStableSupersededByTurn([t0, t1, t2a], [])
    expect(first[0].has('alerts')).toBe(true)
    expect(first[1].size).toBe(0)
    expect(first[2].size).toBe(0)
    expect(first[1]).toBe(first[2])

    // Simulate 32ms streaming delta updates on turn 2 without adding new widget kinds.
    const t2b = makeTurn('streaming... more tokens')
    const second = computeStableSupersededByTurn([t0, t1, t2b], first)
    expect(second[0]).toBe(first[0])
    expect(second[1]).toBe(first[1])
    expect(second[2]).toBe(first[2])

    // Once turn 2 emits a new 'services' widget, turn 0 and turn 1 receive updated sets, then stabilize again.
    const t2c = makeTurn('streaming... with widget', 'services')
    const third = computeStableSupersededByTurn([t0, t1, t2c], second)
    expect(third[0].has('services')).toBe(true)
    expect(third[0].has('alerts')).toBe(true)
    expect(third[1].has('services')).toBe(true)
    expect(third[2].size).toBe(0)

    const t2d = makeTurn('streaming... after widget', 'services')
    const fourth = computeStableSupersededByTurn([t0, t1, t2d], third)
    expect(fourth[0]).toBe(third[0])
    expect(fourth[1]).toBe(third[1])
    expect(fourth[2]).toBe(third[2])
  })

  it('splits settled streaming Markdown blocks while respecting fenced code blocks, tables, and lists', () => {
    const md = [
      'First paragraph.',
      '',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```',
      '',
      '| Service | Status |',
      '| --- | --- |',
      '| api | up |',
      '',
      'Streaming tail...',
    ].join('\n')

    const split = splitStreamingMarkdownBlocks(md)
    expect(split.settled).toHaveLength(3)
    expect(split.settled[0]).toBe('First paragraph.')
    expect(split.settled[1]).toBe('```ts\nconst a = 1\n\nconst b = 2\n```')
    expect(split.settled[2]).toBe('| Service | Status |\n| --- | --- |\n| api | up |')
    expect(split.tail).toBe('Streaming tail...')

    // Open fenced code block with blank lines inside must NOT split until closed.
    const openFence = 'Intro.\n\n~~~sh\necho 1\n\necho 2'
    const openSplit = splitStreamingMarkdownBlocks(openFence)
    expect(openSplit.settled).toEqual(['Intro.'])
    expect(openSplit.tail).toBe('~~~sh\necho 1\n\necho 2')

    // Plain paragraph followed by ordered list: paragraph settles while ordered list stays intact.
    const paraThenOrdered = 'para\n\n1. a\n\n2. b'
    const paraOrderedSplit = splitStreamingMarkdownBlocks(paraThenOrdered)
    expect(paraOrderedSplit.settled).toEqual(['para'])
    expect(paraOrderedSplit.tail).toBe('1. a\n\n2. b')

    // Ordered list items separated by blank lines stay together and settle once followed by prose.
    const ordered = '1. First\n\n2. Second\n\nTrailing'
    const orderedSplit = splitStreamingMarkdownBlocks(ordered)
    expect(orderedSplit.settled).toEqual(['1. First\n\n2. Second'])
    expect(orderedSplit.tail).toBe('Trailing')

    // Loose unordered lists separated by blank lines stay intact in one block, while preceding prose settles.
    const looseUnordered = '- a\n\n- b'
    const looseSplit = splitStreamingMarkdownBlocks(looseUnordered)
    expect(looseSplit.settled).toEqual([])
    expect(looseSplit.tail).toBe('- a\n\n- b')

    const introLoose = 'intro\n\n- a\n\n- b\n\noutro'
    const introLooseSplit = splitStreamingMarkdownBlocks(introLoose)
    expect(introLooseSplit.settled).toEqual(['intro', '- a\n\n- b'])
    expect(introLooseSplit.tail).toBe('outro')

    // Reference links fall back to a single block so definitions always resolve.
    const refLink = 'See [docs][1].\n\n[1]: https://example.com'
    const refSplit = splitStreamingMarkdownBlocks(refLink)
    expect(refSplit.settled).toEqual([])
    expect(refSplit.tail).toBe(refLink)
  })
})
