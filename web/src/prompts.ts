/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { Lang, MessageParams } from './i18n'
import { enSettings } from './locales/en-settings'
import { formatMessage } from './locales/meta'
import { zhSettings, type SettingsMessageKey } from './locales/zh-settings'

/*
 * Every message lgmon hands to an agent, written the same way: a one-line goal, then short titled sections
 * (connect, first step, how, rules, done when) with the exact tool calls and argument shapes, so an agent does
 * the job in a few calls instead of trying things. They never ask the person to fill a blank: the agent asks.
 */

const catalogs: Record<Lang, Record<SettingsMessageKey, string>> = {
  zh: zhSettings,
  en: enSettings,
}

function pt(lang: Lang, key: SettingsMessageKey, params?: MessageParams): string {
  const dict = catalogs[lang] ?? zhSettings
  return formatMessage(dict[key] ?? zhSettings[key], params, lang)
}

export function quote(value: string) {
  return "'" + value.replace(/'/g, "''") + "'"
}

type Install = { executable: string; home: string; url: string }

export function agentSetup(install?: Install, tools: 'essential' | 'all' = 'all', lang: Lang = 'zh') {
  if (!install?.executable || !install.home) return ''
  const command =
    '& ' +
    quote(install.executable) +
    ' agent connect --home ' +
    quote(install.home) +
    (install.url ? ' --url ' + quote(install.url) : '') +
    (tools === 'all' ? ' --tools all' : '') +
    ' --elevate --json'
  return [
    pt(lang, 'st_prSetupTitle'),
    tools === 'all' ? pt(lang, 'st_prSetupLeadAll') : pt(lang, 'st_prSetupLeadEssential'),
    command,
    pt(lang, 'st_prSetupRules'),
    '',
    '',
  ].join('\n')
}

const lines = (...parts: (string | false | undefined)[]) =>
  parts.filter((part) => part !== false && part !== undefined).join('\n')

function addRecipe(lang: Lang, parentId?: string) {
  const example = JSON.stringify({
    name: pt(lang, 'st_prExOrdersApi'),
    port: 8080,
    board: pt(lang, 'st_prExBoardId'),
    role: 'api',
    description: pt(lang, 'st_prExServiceDesc'),
  })
  return [
    pt(lang, 'st_prAddDiscover', {
      portsArg: '{"kind":"ports"}',
      qArg: '"q":"' + pt(lang, 'st_prExKeyword') + '"',
    }),
    pt(lang, 'st_prAddConfirm', { example }),
    pt(lang, 'st_prAddParent', { parentId: parentId ?? pt(lang, 'st_prExParentId') }),
    pt(lang, 'st_prAddEntry'),
  ]
}

export function boardPrompt(board: { id: string; name: string }, setup = '', lang: Lang = 'zh') {
  return lines(
    pt(lang, 'st_prBoardIntro', { name: board.name, id: board.id }),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prBoardCheck', { arg: JSON.stringify({ id: board.id }) }),
    '',
    pt(lang, 'st_prSecAsk'),
    pt(lang, 'st_prAskWhatToMonitor'),
    '',
    pt(lang, 'st_prSecHow', { num: 3 }),
    ...addRecipe(lang),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prBoardDone'),
  )
}

// A concrete task (from the examples on the Connect page) replaces the question about what to monitor.
export function firstPrompt(name = '', description = '', setup = '', task = '', lang: Lang = 'zh') {
  const boardName = name.trim() || pt(lang, 'st_prDefaultBoardName')
  const descPart = description.trim()
    ? pt(lang, 'st_prFirstBoardDescPart', { desc: JSON.stringify(description.trim()) })
    : ''
  const board = pt(lang, 'st_prFirstBoardCreate', { name: JSON.stringify(boardName), descPart })
  return lines(
    task ? pt(lang, 'st_prFirstIntroTask', { task }) : pt(lang, 'st_prFirstIntroDefault'),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prFirstCheck', { board }),
    '',
    !task && pt(lang, 'st_prSecAsk'),
    !task && pt(lang, 'st_prAskWhatToMonitor'),
    !task && '',
    pt(lang, 'st_prSecHow', { num: task ? 2 : 3 }),
    ...addRecipe(lang),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    task ? pt(lang, 'st_prFirstDoneTask') : pt(lang, 'st_prFirstDoneDefault'),
  )
}

// The message in lgmon's small window: once services exist, the agent asks what this visit is for.
export function startPrompt(setup = '', hasServices = false, lang: Lang = 'zh') {
  if (!hasServices) return firstPrompt(pt(lang, 'st_prDefaultBoardName'), '', setup, '', lang)
  return lines(
    pt(lang, 'st_prStartIntro'),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prStartCheck'),
    '',
    pt(lang, 'st_prStartAskTitle'),
    pt(lang, 'st_prStartAskBody'),
    '',
    pt(lang, 'st_prSecHow', { num: 3 }),
    ...addRecipe(lang),
    pt(lang, 'st_prStartInvestigate', { idArg: '{"id":"..."}', allArg: '{"state":"all"}' }),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prStartDone'),
  )
}

export function feishuPrompt(setup = '', apps: string[] = [], lang: Lang = 'zh') {
  return lines(
    pt(lang, 'st_prFeishuIntro'),
    '',
    setup + pt(lang, 'st_prFeishuSec1'),
    pt(lang, 'st_prFeishuSec1Body'),
    '',
    pt(lang, 'st_prFeishuSec2'),
    apps.length ? pt(lang, 'st_prFeishuHasApps', { apps: JSON.stringify(apps) }) : pt(lang, 'st_prFeishuNoApps'),
    '',
    pt(lang, 'st_prSecHow', { num: 3 }),
    pt(lang, 'st_prFeishuHow'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prFeishuDone'),
  )
}

export function childPrompt(monitor: { id: string; name: string }, setup = '', lang: Lang = 'zh') {
  return lines(
    pt(lang, 'st_prChildIntro', { name: monitor.name, id: monitor.id }),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prChildCheck', { arg: JSON.stringify({ id: monitor.id }) }),
    '',
    pt(lang, 'st_prSecAsk'),
    pt(lang, 'st_prChildAsk'),
    '',
    pt(lang, 'st_prSecHow', { num: 3 }),
    ...addRecipe(lang, monitor.id),
    pt(lang, 'st_prChildParentLine', { id: monitor.id }),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prChildDone'),
  )
}

export function changePrompt(monitor: { id: string; name: string }, setup = '', lang: Lang = 'zh') {
  const editArg = '{"id":' + JSON.stringify(monitor.id) + ', ' + pt(lang, 'st_prExEditTail') + '}'
  return lines(
    pt(lang, 'st_prChangeIntro', { name: monitor.name, id: monitor.id }),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prChangeCheck', { arg: JSON.stringify({ id: monitor.id }) }),
    '',
    pt(lang, 'st_prSecHow', { num: 2 }),
    pt(lang, 'st_prChangeEditMeta', { editArg }),
    pt(lang, 'st_prChangeEditProbe', { id: monitor.id }),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prChangeDone'),
  )
}

/*
 * The relation map is only worth something when its links are right, so this one is a full guide: gather
 * evidence first, pick the relation that says what really happens, show the table, then write it.
 */
export function dependencyPrompt(board: { id: string; name: string }, setup = '', lang: Lang = 'zh') {
  const extDepObj = JSON.stringify({
    target: pt(lang, 'st_prExExtTarget'),
    device: pt(lang, 'st_prExExtDevice'),
  })
  const editExObj = JSON.stringify({
    id: 'site',
    role: 'web',
    description: pt(lang, 'st_prExDepSiteDesc'),
    depends: [
      { target: 'api', relation: 'calls', note: '/api/*' },
      { target: 'tunnel', relation: 'via' },
    ],
  })
  return lines(
    pt(lang, 'st_prDepIntro', { name: board.name, id: board.id }),
    '',
    pt(lang, 'st_prDepGoal'),
    '',
    setup + pt(lang, 'st_prDepSec1Title'),
    pt(lang, 'st_prDepSec1Body', {
      boardArg: JSON.stringify({ id: board.id }),
      portsArg: '{"kind":"ports"}',
      tasksArg: '{"kind":"tasks"}',
      docArg: '{"id":"..."}',
    }),
    '',
    pt(lang, 'st_prDepSec2To5', { extDepObj, editExObj }),
    '',
    pt(lang, 'st_prRulesBlock'),
    pt(lang, 'st_prDepRuleExtra'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prDepDone'),
  )
}

/* Lets an agent write one service's document. */
export function docPrompt(monitor: { id: string; name: string }, setup = '', lang: Lang = 'zh') {
  return lines(
    pt(lang, 'st_prDocIntro', { name: monitor.name, id: monitor.id }),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prDocCheck', { arg: JSON.stringify({ id: monitor.id }) }),
    '',
    pt(lang, 'st_prDocSec2Title'),
    pt(lang, 'st_prDocSec2Body'),
    '',
    pt(lang, 'st_prDocSec3Title'),
    pt(lang, 'st_prDocSec3Body', { putArg: JSON.stringify({ id: monitor.id, markdown: '...' }) }),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prDocDone'),
  )
}

/* Lets an agent update an already-written service document while preserving valid notes. */
export function editDocPrompt(monitor: { id: string; name: string }, setup = '', lang: Lang = 'zh') {
  return lines(
    pt(lang, 'st_prEditDocIntro', { name: monitor.name, id: monitor.id }),
    '',
    setup + pt(lang, 'st_prEditDocSec1Title'),
    pt(lang, 'st_prEditDocSec1Body', { arg: JSON.stringify({ id: monitor.id }) }),
    '',
    pt(lang, 'st_prEditDocSec2Title'),
    pt(lang, 'st_prEditDocSec2Body'),
    '',
    pt(lang, 'st_prEditDocSec3Title'),
    pt(lang, 'st_prEditDocSec3Body', { putArg: JSON.stringify({ id: monitor.id, markdown: '...' }) }),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prEditDocDone'),
  )
}

/* Lets an agent adjust dependencies around a single service. */
export function serviceDependencyPrompt(
  monitor: { id: string; name: string },
  setup = '',
  lang: Lang = 'zh',
) {
  const extArg = JSON.stringify({
    target: pt(lang, 'st_prExSvcDepTarget'),
    device: pt(lang, 'st_prExSvcDepDevice'),
    relation: 'calls',
    note: pt(lang, 'st_prExSvcDepNote'),
  })
  return lines(
    pt(lang, 'st_prSvcDepIntro', { name: monitor.name, id: monitor.id }),
    '',
    setup + pt(lang, 'st_prSvcDepSec1Title'),
    pt(lang, 'st_prSvcDepSec1Body', { arg: JSON.stringify({ id: monitor.id }) }),
    '',
    pt(lang, 'st_prSvcDepSec2Title'),
    pt(lang, 'st_prSvcDepSec2Body'),
    '',
    pt(lang, 'st_prSvcDepSec3Title'),
    pt(lang, 'st_prSvcDepSec3Body', { extArg, id: monitor.id }),
    '',
    pt(lang, 'st_prRulesBlock'),
    pt(lang, 'st_prSvcDepRuleExtra'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prSvcDepDone'),
  )
}

/* Writing or updating service documentation across a board (used in "Other uses" sheet). */
export function docsPrompt(setup = '', board?: { id: string; name: string }, lang: Lang = 'zh') {
  return lines(
    board
      ? pt(lang, 'st_prDocsIntroBoard', { name: board.name, id: board.id })
      : pt(lang, 'st_prDocsIntroAll'),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    board
      ? pt(lang, 'st_prDocsCheckBoard', { arg: JSON.stringify({ id: board.id }) })
      : pt(lang, 'st_prDocsCheckAll'),
    pt(lang, 'st_prDocsCheckAsk'),
    '',
    pt(lang, 'st_prDocsSec2Title'),
    pt(lang, 'st_prDocsSec2Body', {
      idArg: '{"id":"..."}',
      putArg: '{"id":"...","markdown":"..."}',
    }),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prDocsDone'),
  )
}

/* Editing existing services or attaching sub-services (used in "Other uses" sheet). */
export function editServicesPrompt(setup = '', board?: { id: string; name: string }, lang: Lang = 'zh') {
  const editArg = '{"id":"...", ' + pt(lang, 'st_prExEditTail') + '}'
  return lines(
    board
      ? pt(lang, 'st_prEditSvcIntroBoard', { name: board.name, id: board.id })
      : pt(lang, 'st_prEditSvcIntroAll'),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    board
      ? pt(lang, 'st_prEditSvcCheckBoard', { arg: JSON.stringify({ id: board.id }) })
      : pt(lang, 'st_prEditSvcCheckAll'),
    '',
    pt(lang, 'st_prSecHow', { num: 2 }),
    pt(lang, 'st_prEditSvcHow', { editArg, parentId: pt(lang, 'st_prExParentId') }),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prEditSvcDone'),
  )
}

/* LAN sharing & viewing colleagues' boards (used in "Other uses" sheet). */
export function lanPrompt(setup = '', lang: Lang = 'zh') {
  return lines(
    pt(lang, 'st_prLanIntro'),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prLanCheck'),
    '',
    pt(lang, 'st_prSecHow', { num: 2 }),
    pt(lang, 'st_prLanHow', { visArg: '{"visible":true}', webArg: '{"web":true}' }),
    '',
    pt(lang, 'st_prRulesBlock'),
  )
}

/* Looking into a service that is failing, or failed earlier. */
export function diagnosePrompt(setup = '', lang: Lang = 'zh') {
  return lines(
    pt(lang, 'st_prDiagIntro'),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prDiagCheck', { allArg: '{"state":"all"}' }),
    '',
    pt(lang, 'st_prDiagSec2Title'),
    pt(lang, 'st_prDiagSec2Body', {
      idArg: '{"id":"..."}',
      alertArg: JSON.stringify({ id: pt(lang, 'st_prExAlertId') }),
    }),
    '',
    pt(lang, 'st_prDiagSec3Title'),
    pt(lang, 'st_prDiagSec3Body'),
    '',
    pt(lang, 'st_prRulesBlock'),
  )
}

/* Changing when and how alerts fire. */
export function alertPrompt(setup = '', lang: Lang = 'zh') {
  return lines(
    pt(lang, 'st_prAlertIntro'),
    '',
    setup + pt(lang, 'st_prSecCheck'),
    pt(lang, 'st_prAlertCheck'),
    '',
    pt(lang, 'st_prSecAsk'),
    pt(lang, 'st_prAlertAsk'),
    '',
    pt(lang, 'st_prSecHow', { num: 3 }),
    pt(lang, 'st_prAlertHow'),
    '',
    pt(lang, 'st_prRulesBlock'),
    '',
    pt(lang, 'st_prSecDone'),
    pt(lang, 'st_prAlertDone'),
  )
}

/*
 * A skill the person can hand to an agent once: the same recipes as above in one file, so later sessions start
 * knowing them instead of reading the long guide or trying tools out.
 */
export function skillText(setup = '', lang: Lang = 'zh') {
  const editArg = '{"id":"...", ' + pt(lang, 'st_prExEditTail') + '}'
  const depArg = JSON.stringify({
    id: 'A',
    depends: [{ target: 'B', relation: 'calls', note: '...', optional: false }],
  })
  return lines(
    pt(lang, 'st_prSkillIntro'),
    '',
    '````markdown',
    '---',
    'name: lgmon',
    'description: ' + pt(lang, 'st_prSkillDesc'),
    '---',
    '',
    pt(lang, 'st_prSkillHeading'),
    '',
    pt(lang, 'st_prSkillOverview'),
    '',
    setup.trim()
      ? setup.trim().replace(pt(lang, 'st_prSetupTitle'), pt(lang, 'st_prSkillConnectTitle'))
      : pt(lang, 'st_prSkillConnectFallback'),
    '',
    pt(lang, 'st_prSkillAddTitle'),
    ...addRecipe(lang),
    '',
    pt(lang, 'st_prSkillRest', {
      editArg,
      depArg,
      putArg: '{"id":"...","markdown":"..."}',
      allArg: '{"state":"all"}',
    }),
    '````',
  )
}

/* The purposes the prompt sheet offers, each with what it is for. */
export type PromptChoice = { id: string; title: string; lead: string; text: string }

export function promptChoices(
  setup: string,
  hasServices: boolean,
  board?: { id: string; name: string },
  lang: Lang = 'zh',
) {
  const choices: PromptChoice[] = [
    {
      id: 'start',
      title: pt(lang, hasServices ? 'st_prChoiceStartTitle' : 'st_prChoiceFirstTitle'),
      lead: pt(lang, hasServices ? 'st_prChoiceStartLead' : 'st_prChoiceFirstLead'),
      text: startPrompt(setup, hasServices, lang),
    },
  ]
  if (hasServices)
    choices.push(
      {
        id: 'add',
        title: pt(lang, 'st_prChoiceAddTitle'),
        lead: pt(lang, 'st_prChoiceAddLead'),
        text: board
          ? boardPrompt(board, setup, lang)
          : firstPrompt(pt(lang, 'st_prDefaultBoardName'), '', setup, '', lang),
      },
      {
        id: 'edit',
        title: pt(lang, 'st_prChoiceEditTitle'),
        lead: pt(lang, 'st_prChoiceEditLead'),
        text: editServicesPrompt(setup, board, lang),
      },
      {
        id: 'docs',
        title: pt(lang, 'st_prChoiceDocsTitle'),
        lead: pt(lang, 'st_prChoiceDocsLead'),
        text: docsPrompt(setup, board, lang),
      },
    )
  if (hasServices && board)
    choices.push({
      id: 'relations',
      title: pt(lang, 'st_prChoiceRelTitle'),
      lead: pt(lang, 'st_prChoiceRelLead'),
      text: dependencyPrompt(board, setup, lang),
    })
  if (hasServices)
    choices.push(
      {
        id: 'diagnose',
        title: pt(lang, 'st_prChoiceDiagTitle'),
        lead: pt(lang, 'st_prChoiceDiagLead'),
        text: diagnosePrompt(setup, lang),
      },
      {
        id: 'alerts',
        title: pt(lang, 'st_prChoiceAlertTitle'),
        lead: pt(lang, 'st_prChoiceAlertLead'),
        text: alertPrompt(setup, lang),
      },
    )
  choices.push(
    {
      id: 'feishu',
      title: pt(lang, 'st_prChoiceFeishuTitle'),
      lead: pt(lang, 'st_prChoiceFeishuLead'),
      text: feishuPrompt(setup, [], lang),
    },
    {
      id: 'lan',
      title: pt(lang, 'st_prChoiceLanTitle'),
      lead: pt(lang, 'st_prChoiceLanLead'),
      text: lanPrompt(setup, lang),
    },
    {
      id: 'skill',
      title: pt(lang, 'st_prChoiceSkillTitle'),
      lead: pt(lang, 'st_prChoiceSkillLead'),
      text: skillText(setup, lang),
    },
  )
  return choices
}
