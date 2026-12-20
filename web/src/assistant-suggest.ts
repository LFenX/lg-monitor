/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { translateAssistant } from './assistant-ansi'
import type { Lang } from './locales'
import type { AssistantMessageKey } from './locales/zh-assistant'
import type { BoardInfo, LANOutgoing, LANState, Monitor } from './types'

/*
 * What 波西米亚 offers to talk about, chosen each time the panel opens: first what is going on right now (a failing
 * service, the page being looked at, a colleague's board), then a rotating sample of what it can do, so the four
 * starters show its range instead of the same lines every day.
 */

export type Suggestion = { kind: string; tone: 'sky' | 'rose' | 'mint' | 'yellow'; text: string }

type Context = {
  monitors: Monitor[]
  boardList: BoardInfo[]
  lan?: LANState
  remoteBoards: LANOutgoing[]
  page: string
  lang?: Lang
  guest?: boolean
}

type SuggestionDef = {
  kindKey: AssistantMessageKey
  tone: Suggestion['tone']
  textKey: AssistantMessageKey
}

const SKILL_DEFS: SuggestionDef[] = [
  { kindKey: 'as_sugSkillProcKind', tone: 'sky', textKey: 'as_sugSkillProcText' },
  { kindKey: 'as_sugSkillDiscoverKind', tone: 'mint', textKey: 'as_sugSkillDiscoverText' },
  { kindKey: 'as_sugSkillStatusKind', tone: 'sky', textKey: 'as_sugSkillStatusText' },
  { kindKey: 'as_sugSkillTelemetryKind', tone: 'yellow', textKey: 'as_sugSkillTelemetryText' },
  { kindKey: 'as_sugSkillDebugKind', tone: 'rose', textKey: 'as_sugSkillDebugText' },
  { kindKey: 'as_sugSkillSummaryKind', tone: 'sky', textKey: 'as_sugSkillSummaryText' },
  { kindKey: 'as_sugSkillMaintKind', tone: 'yellow', textKey: 'as_sugSkillMaintText' },
  { kindKey: 'as_sugSkillBoardsKind', tone: 'mint', textKey: 'as_sugSkillBoardsText' },
  { kindKey: 'as_sugSkillAlertsKind', tone: 'yellow', textKey: 'as_sugSkillAlertsText' },
  { kindKey: 'as_sugSkillGuideKind', tone: 'yellow', textKey: 'as_sugSkillGuideText' },
]

const GUEST_SKILL_DEFS: SuggestionDef[] = [
  { kindKey: 'as_sugGuestStatusKind', tone: 'sky', textKey: 'as_sugGuestStatusText' },
  { kindKey: 'as_sugGuestHistoryKind', tone: 'rose', textKey: 'as_sugGuestHistoryText' },
  { kindKey: 'as_sugGuestSummaryKind', tone: 'sky', textKey: 'as_sugGuestSummaryText' },
  { kindKey: 'as_sugGuestUptimeKind', tone: 'rose', textKey: 'as_sugGuestUptimeText' },
  { kindKey: 'as_sugGuestGuideKind', tone: 'yellow', textKey: 'as_sugGuestGuideText' },
]

function pick<T>(items: T[], count: number, random: () => number) {
  const pool = [...items]
  const chosen: T[] = []
  while (pool.length && chosen.length < count)
    chosen.push(pool.splice(Math.floor(random() * pool.length), 1)[0])
  return chosen
}

export function suggestions(context: Context, random: () => number = Math.random): Suggestion[] {
  const lang: Lang = context.lang ?? 'zh'
  const tr = (key: AssistantMessageKey, params?: Record<string, string | number>) =>
    translateAssistant(lang, key, params)
  const lead: Suggestion[] = []
  const down = context.monitors.filter((monitor) => monitor.state === 'down')
  if (down[0])
    lead.push({
      kind: tr('as_sugLeadDownKind'),
      tone: 'rose',
      text: tr('as_sugLeadDownText', { name: down[0].name }),
    })
  const [section, id] = context.page
    .replace(/^#\/?/, '')
    .split('/')
    .map((part) => decodeURIComponent(part || ''))
  if (section === 'monitors' && id) {
    const monitor = context.monitors.find((item) => item.id === id)
    if (monitor) {
      lead.push({
        kind: tr('as_sugLeadServiceKind'),
        tone: 'sky',
        text: tr('as_sugLeadServiceText', { name: monitor.name }),
      })
      if (!monitor.hasDoc && !context.guest)
        lead.push({
          kind: tr('as_sugLeadDocsKind'),
          tone: 'mint',
          text: tr('as_sugLeadDocsText', { name: monitor.name }),
        })
    }
  }
  if (!context.guest && ((section === 'boards' && id) || !section)) {
    const board = context.boardList.find((item) => item.id === id) || context.boardList[0]
    if (board && board.summary.services > 1)
      lead.push({
        kind: tr('as_sugLeadBoardKind'),
        tone: 'mint',
        text: tr('as_sugLeadBoardText', { name: board.name }),
      })
  }
  if (!context.guest && context.remoteBoards[0])
    lead.push({
      kind: tr('as_sugLeadTeamKind'),
      tone: 'sky',
      text: tr('as_sugLeadTeamText', {
        owner: context.remoteBoards[0].ownerName,
        board: context.remoteBoards[0].boardName,
      }),
    })
  const defs = context.guest ? GUEST_SKILL_DEFS : SKILL_DEFS
  const pool: Suggestion[] = defs.map((def) => ({
    kind: tr(def.kindKey),
    tone: def.tone,
    text: tr(def.textKey),
  }))
  const first = lead.slice(0, 2)
  const rest = pool.filter((item) => !first.some((chosen) => chosen.text === item.text))
  return [...first, ...pick(rest, 4 - first.length, random)]
}
