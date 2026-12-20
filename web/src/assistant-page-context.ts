/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { translateAssistant } from './assistant-ansi'
import { translate } from './i18n'
import type { Lang, MessageParams } from './locales/meta'
import type { AssistantMessageKey } from './locales/zh-assistant'
import { localizeReason } from './monitor-text'
import type { Alert, BoardInfo, CloudDeviceSummary, LANOutgoing, Monitor } from './types'

export type ActivePageKind =
  | 'board'
  | 'service'
  | 'cloud-board'
  | 'cloud-service'
  | 'cloud-device'
  | 'lan-board'
  | 'devices'
  | 'alerts'
  | 'diagnostic'
  | 'settings'
  | 'views'
  | 'explore'
  | 'lan'
  | 'notifications'
  | 'teams'
  | 'connect'
  | 'assistant'
  | 'other'

export type ActivePageContext = {
  path: string
  kind: ActivePageKind
  tag: string
  name: string
  title: string
  detail: string
  summary: string
  issueCount: number
  boardId?: string
  monitorId?: string
  cloudDeviceId?: string
  cloudDeviceName?: string
  quickPrompt?: { label: string; prompt: string }
  optimizePrompt?: { label: string; prompt: string }
}

type ResolveInput = {
  hash: string
  boardList: BoardInfo[]
  monitors: Monitor[]
  alerts: Alert[]
  remoteBoards: LANOutgoing[]
  cloudDevices: CloudDeviceSummary[]
  lang: Lang
}

const SETTINGS_TAB_KEYS: Record<string, AssistantMessageKey> = {
  '': 'as_ctxTabGeneral',
  general: 'as_ctxTabGeneral',
  notifications: 'as_ctxTabNotifications',
  computers: 'as_ctxTabComputers',
  storage: 'as_ctxTabStorage',
  account: 'as_ctxTabAccount',
  agent: 'as_ctxTabAgent',
  assistant: 'as_ctxTabAssistant',
  access: 'as_ctxTabAccess',
}

function decodePart(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function parseHashParts(hash: string): { cleanHash: string; parts: string[] } {
  const raw = (hash || '#/').trim()
  const [noQuery] = raw.split('?')
  const trimmed = noQuery.replace(/^#\/?/, '').replace(/\/+$/, '')
  const cleanHash = trimmed ? '#/' + trimmed : '#/'
  const parts = trimmed ? trimmed.split('/').map(decodePart) : []
  return { cleanHash, parts }
}

function clipList(items: string[], max: number, lang: Lang): string {
  const sep = translateAssistant(lang, 'as_listSep')
  if (items.length <= max) return items.join(sep)
  return translateAssistant(lang, 'as_ctxClipMore', {
    items: items.slice(0, max).join(sep),
    count: items.length,
  })
}

export function resolveActivePageContext(input: ResolveInput): ActivePageContext {
  const { boardList, monitors, alerts, remoteBoards, cloudDevices, lang } = input
  const tr = (key: AssistantMessageKey, params?: MessageParams) => translateAssistant(lang, key, params)
  const sep = tr('as_listSep')
  const semiSep = tr('as_listSemiSep')
  const { cleanHash, parts } = parseHashParts(input.hash)
  const [section, first, second, third] = parts

  // 1. Local board (home or #/boards/:id)
  if (!section || section === 'boards') {
    const board = (first ? boardList.find((b) => b.id === first) : boardList[0]) || boardList[0]
    if (board) {
      const idSet = new Set(board.monitors)
      const boardMonitors = monitors.filter(
        (m) => idSet.has(m.id) || (m.boards && m.boards.includes(board.id)),
      )
      const downList = boardMonitors.filter((m) => m.state === 'down' || m.overall === 'down')
      const upCount = boardMonitors.filter((m) => m.state === 'up').length
      const total = boardMonitors.length || board.summary.services + board.summary.children
      const downCount = downList.length || board.summary.down || 0
      const uptime = typeof board.summary.uptime === 'number' ? `${board.summary.uptime.toFixed(1)}%` : ''

      const detailParts: string[] = []
      if (total === 0) {
        detailParts.push(tr('as_ctxEmptyBoard'))
      } else {
        if (downCount > 0) {
          detailParts.push(tr('as_ctxDownCount', { count: downCount }))
        }
        detailParts.push(tr('as_ctxUpRatio', { up: upCount, total }))
        if (uptime) detailParts.push(uptime)
      }

      const summaryPieces: string[] = [
        tr('as_ctxBoardSummaryHead', {
          name: board.name,
          id: board.id,
          style: board.cardStyle || 'pulse',
        }),
        tr('as_ctxBoardSummaryCounts', {
          total,
          up: upCount,
          down: downCount,
          uptime: uptime ? tr('as_ctxBoardSummaryUptime', { uptime }) : '',
        }),
      ]
      if (board.description) {
        summaryPieces.push(tr('as_ctxSummaryDesc', { desc: board.description.slice(0, 120) }))
      }
      if (downList.length > 0) {
        const downDesc = downList
          .slice(0, 5)
          .map((m) => {
            const issue = localizeReason(m.issue, lang, (key, params) => translate(lang, key, params))
            return `${m.name}(${m.id}${issue ? tr('as_ctxColonDetail', { text: issue.slice(0, 60) }) : ''})`
          })
          .join(semiSep)
        summaryPieces.push(tr('as_ctxBoardSummaryDownList', { items: downDesc }))
      } else if (boardMonitors.length > 0) {
        summaryPieces.push(
          tr('as_ctxBoardSummaryServices', {
            items: clipList(
              boardMonitors.map((m) => `${m.name}(${m.id})`),
              8,
              lang,
            ),
          }),
        )
      }

      const boardTag = tr('as_ctxBoardTag')
      return {
        path: board.id ? `#/boards/${encodeURIComponent(board.id)}` : cleanHash,
        kind: 'board',
        tag: boardTag,
        name: board.name,
        title: `${boardTag} · ${board.name}`,
        detail: detailParts.join(' · '),
        summary: summaryPieces.join(semiSep).slice(0, 1100),
        issueCount: downCount,
        boardId: board.id,
        quickPrompt:
          downCount > 0
            ? {
                label: tr('as_ctxBoardDiagnoseLabel'),
                prompt: tr('as_ctxBoardDiagnosePrompt', { name: board.name }),
              }
            : {
                label: tr('as_ctxBoardInspectLabel'),
                prompt: tr('as_ctxBoardInspectPrompt', { name: board.name }),
              },
        optimizePrompt: {
          label: tr('as_ctxBoardOptimizeLabel'),
          prompt: tr('as_ctxBoardOptimizePrompt', { name: board.name }),
        },
      }
    }
    const fallbackName = first || tr('as_ctxHome')
    const boardTag = tr('as_ctxBoardTag')
    return {
      path: cleanHash,
      kind: 'board',
      tag: boardTag,
      name: fallbackName,
      title: `${boardTag} · ${fallbackName}`,
      detail: tr('as_ctxBoardLoading'),
      summary: tr('as_ctxBoardFallbackSummary', { name: fallbackName, path: cleanHash }),
      issueCount: 0,
      boardId: first || undefined,
    }
  }

  // 2. Local service detail (#/monitors/:id)
  if (section === 'monitors' && first) {
    const mon = monitors.find((m) => m.id === first)
    const name = mon?.name || first
    const isDown = mon?.state === 'down' || mon?.overall === 'down'
    const isPaused = mon?.paused || mon?.state === 'paused'
    const stateLabel = isDown
      ? tr('as_down')
      : isPaused
        ? tr('as_paused')
        : mon?.state === 'up'
          ? tr('as_ctxStateHealthy')
          : tr('as_pending')
    const localizedIssue = localizeReason(mon?.issue, lang, (key, params) => translate(lang, key, params))
    const detailParts = [stateLabel]
    if (mon?.latencyMs != null && mon.latencyMs >= 0) detailParts.push(`${Math.round(mon.latencyMs)}ms`)
    if (localizedIssue) detailParts.push(localizedIssue.slice(0, 42))

    const summaryPieces = [
      tr('as_ctxServiceSummaryHead', {
        name,
        id: first,
        state: mon?.overall || mon?.state || 'unknown',
        kind: mon?.kind || '-',
      }),
    ]
    if (mon?.description) summaryPieces.push(tr('as_ctxSummaryDesc', { desc: mon.description.slice(0, 120) }))
    if (localizedIssue) summaryPieces.push(tr('as_ctxServiceSummaryIssue', { issue: localizedIssue.slice(0, 140) }))
    if (mon?.boards?.length) summaryPieces.push(tr('as_ctxServiceSummaryBoards', { boards: mon.boards.join(sep) }))
    if (mon?.parent) summaryPieces.push(tr('as_ctxServiceSummaryParent', { parent: mon.parent }))

    const serviceTag = tr('as_ctxServiceTag')
    return {
      path: cleanHash,
      kind: 'service',
      tag: serviceTag,
      name,
      title: `${serviceTag} · ${name}`,
      detail: detailParts.join(' · '),
      summary: summaryPieces.join(semiSep).slice(0, 1100),
      issueCount: isDown ? 1 : 0,
      monitorId: first,
      quickPrompt: isDown
        ? {
            label: tr('as_ctxServiceDiagnoseLabel'),
            prompt: tr('as_ctxServiceDiagnosePrompt', { name }),
          }
        : {
            label: tr('as_ctxServiceHealthLabel'),
            prompt: tr('as_ctxServiceHealthPrompt', { name }),
          },
      optimizePrompt: {
        label: tr('as_ctxServicePolishLabel'),
        prompt: tr('as_ctxServicePolishPrompt', { name }),
      },
    }
  }

  // 3. Cloud peer device routes (#/cloud/:deviceId/...)
  if (section === 'cloud' && first) {
    const dev = cloudDevices.find((d) => d.id === first)
    const devName = dev?.name || first
    if (second === 'boards' && third) {
      const board = dev?.boards.find((b) => b.id === third)
      const boardName = board?.name || third
      const downCount = board?.summary?.down || 0
      const total = board?.summary ? board.summary.services + board.summary.children : 0
      return {
        path: cleanHash,
        kind: 'cloud-board',
        tag: devName,
        name: boardName,
        title: `${devName} · ${boardName}`,
        detail:
          downCount > 0
            ? tr('as_ctxCloudBoardDownDetail', { down: downCount, total })
            : total > 0
              ? tr('as_ctxCloudBoardOkDetail', { total })
              : tr('as_ctxCloudBoardEmptyDetail'),
        summary: tr('as_ctxCloudBoardSummary', {
          devName,
          devId: first,
          boardName,
          boardId: third,
          total,
          down: downCount,
        }),
        issueCount: downCount,
        boardId: third,
        cloudDeviceId: first,
        cloudDeviceName: devName,
        quickPrompt: {
          label: tr('as_ctxCloudBoardInspectLabel'),
          prompt: tr('as_ctxCloudBoardInspectPrompt', { boardName, devName }),
        },
      }
    }
    if (second === 'monitors' && third) {
      return {
        path: cleanHash,
        kind: 'cloud-service',
        tag: devName,
        name: third,
        title: `${devName} · ${third}`,
        detail: tr('as_ctxCloudServiceDetail'),
        summary: tr('as_ctxCloudServiceSummary', { devName, devId: first, monitorId: third }),
        issueCount: 0,
        monitorId: third,
        cloudDeviceId: first,
        cloudDeviceName: devName,
      }
    }
    const devTag = tr('as_ctxCloudDeviceTag')
    const onlineStatus = dev?.online ? tr('as_online') : tr('as_offline')
    return {
      path: cleanHash,
      kind: 'cloud-device',
      tag: devTag,
      name: devName,
      title: `${devTag} · ${devName}`,
      detail: onlineStatus,
      summary: tr('as_ctxCloudDeviceSummary', {
        devName,
        devId: first,
        status: onlineStatus,
        down: dev?.downCount || 0,
      }),
      issueCount: dev?.downCount || 0,
      cloudDeviceId: first,
      cloudDeviceName: devName,
    }
  }

  // 4. Alerts & Diagnostics
  if (section === 'alerts') {
    const targetName = (targetId: string) =>
      monitors.find((m) => m.id === targetId)?.name || targetId
    if (first) {
      const matched = alerts.find((a) => a.id === first)
      const label = matched ? targetName(matched.targetId) || matched.ruleId : first
      const matchedSummary = localizeReason(matched?.summary, lang, (key, params) => translate(lang, key, params))
      return {
        path: cleanHash,
        kind: 'diagnostic',
        tag: tr('as_ctxDiagTag'),
        name: label,
        title: tr('as_ctxDiagTitle', { label }),
        detail: matchedSummary ? matchedSummary.slice(0, 44) : tr('as_ctxDiagDetailFallback'),
        summary: tr('as_ctxDiagSummary', {
          id: first,
          matched: matched
            ? tr('as_ctxDiagSummaryMatched', {
                target: targetName(matched.targetId),
                rule: matched.ruleId,
                summary: matchedSummary,
              })
            : '',
        }),
        issueCount: 1,
        quickPrompt: {
          label: tr('as_ctxDiagPromptLabel'),
          prompt: tr('as_ctxDiagPromptText', { id: first }),
        },
      }
    }
    const firingCount = alerts.length
    const topAlerts = alerts
      .slice(0, 5)
      .map((a) => {
        const summary = localizeReason(a.summary, lang, (key, params) => translate(lang, key, params))
        return `${targetName(a.targetId)}(${summary || a.ruleId})`
      })
      .join(semiSep)
    return {
      path: cleanHash,
      kind: 'alerts',
      tag: tr('as_ctxAlertsTag'),
      name: tr('as_ctxAlertsName'),
      detail:
        firingCount > 0
          ? tr('as_ctxAlertsFiringDetail', { count: firingCount })
          : tr('as_ctxAlertsAllClear'),
      title: tr('as_ctxAlertsTitle'),
      summary:
        firingCount > 0
          ? tr('as_ctxAlertsSummaryFiring', { count: firingCount, alerts: topAlerts })
          : tr('as_ctxAlertsSummaryClear'),
      issueCount: firingCount,
      quickPrompt:
        firingCount > 0
          ? {
              label: tr('as_ctxAlertsTriageLabel'),
              prompt: tr('as_ctxAlertsTriagePrompt'),
            }
          : undefined,
    }
  }

  // 5. Devices telemetry
  if (section === 'devices') {
    return {
      path: cleanHash,
      kind: 'devices',
      tag: tr('as_ctxDevicesTag'),
      name: first || tr('as_ctxDevicesName'),
      title: tr('as_ctxDevicesTitle'),
      detail: tr('as_ctxDevicesDetail'),
      summary: tr('as_ctxDevicesSummary', {
        focus: first ? tr('as_ctxDevicesSummaryFocus', { target: first }) : '',
      }),
      issueCount: 0,
      quickPrompt: {
        label: tr('as_ctxDevicesPromptLabel'),
        prompt: tr('as_ctxDevicesPromptText'),
      },
    }
  }

  // 6. Settings
  if (section === 'settings') {
    const subKey = first || ''
    const tabKey = SETTINGS_TAB_KEYS[subKey]
    const sub = tabKey ? tr(tabKey) : subKey || tr('as_ctxTabGeneral')
    const settingsTag = tr('as_ctxSettingsTag')
    return {
      path: cleanHash,
      kind: 'settings',
      tag: settingsTag,
      name: sub,
      title: `${settingsTag} · ${sub}`,
      detail: cleanHash,
      summary: tr('as_ctxSettingsSummary', { tab: sub, path: cleanHash }),
      issueCount: 0,
    }
  }

  // 7. LAN & Remote shared boards
  if (section === 'lan') {
    if (first === 'remote' && second) {
      const remote = remoteBoards.find((b) => b.id === second)
      const label = remote?.boardName || second
      const lanBoardTag = tr('as_ctxLanBoardTag')
      return {
        path: cleanHash,
        kind: 'lan-board',
        tag: lanBoardTag,
        name: label,
        title: `${lanBoardTag} · ${label}`,
        detail: remote?.ownerName || tr('as_ctxLanSharedFallback'),
        summary: tr('as_ctxLanBoardSummary', {
          label,
          owner: remote?.ownerName || tr('as_ctxLanColleague'),
          path: cleanHash,
        }),
        issueCount: 0,
      }
    }
    const lanName = tr('as_ctxLanName')
    return {
      path: cleanHash,
      kind: 'lan',
      tag: tr('as_ctxLanTag'),
      name: lanName,
      title: lanName,
      detail:
        remoteBoards.length > 0
          ? tr('as_ctxLanCountDetail', { count: remoteBoards.length })
          : tr('as_ctxLanCollabDetail'),
      summary: tr('as_ctxLanSummary', { count: remoteBoards.length }),
      issueCount: 0,
    }
  }

  // 8. Custom Views / Explore / Notifications / Teams / Connect / Assistant
  if (section === 'views') {
    return {
      path: cleanHash,
      kind: 'views',
      tag: tr('as_ctxViewsTag'),
      name: first || tr('as_ctxViewsName'),
      title: tr('as_ctxViewsTitle'),
      detail: tr('as_ctxViewsDetail'),
      summary: tr('as_ctxViewsSummary', {
        focus: first ? tr('as_ctxViewsSummaryFocus', { name: first }) : '',
        path: cleanHash,
      }),
      issueCount: 0,
    }
  }

  if (section === 'explore') {
    return {
      path: cleanHash,
      kind: 'explore',
      tag: tr('as_ctxExploreTag'),
      name: tr('as_ctxExploreName'),
      title: tr('as_ctxExploreTitle'),
      detail: tr('as_ctxExploreDetail'),
      summary: tr('as_ctxExploreSummary'),
      issueCount: 0,
      quickPrompt: {
        label: tr('as_ctxExplorePromptLabel'),
        prompt: tr('as_ctxExplorePromptText'),
      },
    }
  }

  if (section === 'assistant') {
    return {
      path: '#/assistant',
      kind: 'assistant',
      tag: tr('as_ctxAssistantTag'),
      name: tr('as_ctxAssistantName'),
      title: tr('as_ctxAssistantTitle'),
      detail: '',
      summary: '',
      issueCount: 0,
    }
  }

  return {
    path: cleanHash,
    kind: 'other',
    tag: 'lgmon',
    name: section || tr('as_ctxHome'),
    title: document.title || 'lgmon',
    detail: cleanHash,
    summary: tr('as_ctxOtherSummary', { path: cleanHash }),
    issueCount: 0,
  }
}
