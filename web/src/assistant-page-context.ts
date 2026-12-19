/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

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
  lang: 'zh' | 'en'
}

const SETTINGS_TABS_ZH: Record<string, string> = {
  '': '通用',
  general: '通用',
  notifications: '通知',
  computers: '电脑',
  storage: '存储目录',
  account: '账号与同步',
  agent: 'Agent',
  assistant: '波西米亚',
  access: '访问权限',
}

const SETTINGS_TABS_EN: Record<string, string> = {
  '': 'General',
  general: 'General',
  notifications: 'Notifications',
  computers: 'Computers',
  storage: 'Storage',
  account: 'Account & Sync',
  agent: 'Agent',
  assistant: 'Bohemia',
  access: 'Access',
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

function clipList(items: string[], max: number): string {
  if (items.length <= max) return items.join('、')
  return items.slice(0, max).join('、') + ` 等 ${items.length} 项`
}

export function resolveActivePageContext(input: ResolveInput): ActivePageContext {
  const { boardList, monitors, alerts, remoteBoards, cloudDevices, lang } = input
  const en = lang === 'en'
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
        detailParts.push(en ? 'Empty board' : '暂无服务')
      } else {
        if (downCount > 0) {
          detailParts.push(en ? `${downCount} down` : `${downCount} 异常`)
        }
        detailParts.push(en ? `${upCount}/${total} up` : `${upCount}/${total} 正常`)
        if (uptime) detailParts.push(uptime)
      }

      const summaryPieces: string[] = [
        `面板「${board.name}」（id ${board.id}，卡片样式 ${board.cardStyle || 'pulse'}）`,
        `共 ${total} 项监控（正常 ${upCount}，异常 ${downCount}${uptime ? `，24h 可用率 ${uptime}` : ''}）`,
      ]
      if (board.description) {
        summaryPieces.push(`简介：${board.description.slice(0, 120)}`)
      }
      if (downList.length > 0) {
        const downDesc = downList
          .slice(0, 5)
          .map((m) => `${m.name}(${m.id}${m.issue ? '：' + m.issue.slice(0, 60) : ''})`)
          .join('；')
        summaryPieces.push(`当前异常项：${downDesc}`)
      } else if (boardMonitors.length > 0) {
        summaryPieces.push(`包含服务：${clipList(boardMonitors.map((m) => `${m.name}(${m.id})`), 8)}`)
      }

      return {
        path: board.id ? `#/boards/${encodeURIComponent(board.id)}` : cleanHash,
        kind: 'board',
        tag: en ? 'Board' : '面板',
        name: board.name,
        title: `${en ? 'Board' : '面板'} · ${board.name}`,
        detail: detailParts.join(' · '),
        summary: summaryPieces.join('；').slice(0, 1100),
        issueCount: downCount,
        boardId: board.id,
        quickPrompt:
          downCount > 0
            ? {
                label: en ? 'Diagnose issues' : '排查此页异常',
                prompt: en
                  ? `Diagnose the failing services on the current board "${board.name}" and tell me the root cause and recommended fix.`
                  : `排查当前面板「${board.name}」里的异常服务，定位根因并给出修复建议。`,
              }
            : {
                label: en ? 'Inspect board' : '体检当前页',
                prompt: en
                  ? `Give me a quick health and latency check of the current board "${board.name}".`
                  : `帮我快速体检一下当前面板「${board.name}」的整体健康状况与响应延迟。`,
              },
        optimizePrompt: {
          label: en ? 'Optimize board' : '优化此页',
          prompt: en
            ? `Review the current board "${board.name}" and help optimize its service descriptions, roles, parent groupings, or missing dependencies.`
            : `帮我审视并优化当前面板「${board.name}」：检查服务简介、角色图标、父子层级或缺失的依赖关系，有明显可以完善的直接帮我补齐优化。`,
        },
      }
    }
    const fallbackName = first || (en ? 'Home' : '首页')
    return {
      path: cleanHash,
      kind: 'board',
      tag: en ? 'Board' : '面板',
      name: fallbackName,
      title: `${en ? 'Board' : '面板'} · ${fallbackName}`,
      detail: en ? 'Loading board…' : '看板页',
      summary: `面板「${fallbackName}」（${cleanHash}）。`,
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
      ? en
        ? 'Down'
        : '异常'
      : isPaused
        ? en
          ? 'Paused'
          : '已暂停'
        : mon?.state === 'up'
          ? en
            ? 'Healthy'
            : '正常'
          : en
            ? 'Pending'
            : '等待'
    const detailParts = [stateLabel]
    if (mon?.latencyMs != null && mon.latencyMs >= 0) detailParts.push(`${Math.round(mon.latencyMs)}ms`)
    if (mon?.issue) detailParts.push(mon.issue.slice(0, 42))

    const summaryPieces = [
      `服务「${name}」（id ${first}，状态 ${mon?.overall || mon?.state || 'unknown'}，类型 ${mon?.kind || '-'}）`,
    ]
    if (mon?.description) summaryPieces.push(`简介：${mon.description.slice(0, 120)}`)
    if (mon?.issue) summaryPieces.push(`当前问题：${mon.issue.slice(0, 140)}`)
    if (mon?.boards?.length) summaryPieces.push(`所属面板：${mon.boards.join('、')}`)
    if (mon?.parent) summaryPieces.push(`父服务：${mon.parent}`)

    return {
      path: cleanHash,
      kind: 'service',
      tag: en ? 'Service' : '服务',
      name,
      title: `${en ? 'Service' : '服务'} · ${name}`,
      detail: detailParts.join(' · '),
      summary: summaryPieces.join('；').slice(0, 1100),
      issueCount: isDown ? 1 : 0,
      monitorId: first,
      quickPrompt: isDown
        ? {
            label: en ? 'Diagnose' : '排查故障',
            prompt: en
              ? `Why is the current service "${name}" failing right now? Find the root cause and suggest a fix.`
              : `当前正在看的服务「${name}」为什么异常？从什么时候开始的？帮我定位根因。`,
          }
        : {
            label: en ? 'Health check' : '查近期波动',
            prompt: en
              ? `Check the last 7 days of uptime and latency trends for the current service "${name}".`
              : `看看当前服务「${name}」最近 7 天的可用率、延迟波动和运行状态。`,
          },
      optimizePrompt: {
        label: en ? 'Polish docs' : '完善资料',
        prompt: en
          ? `Improve the description, role, dependencies, and live documentation for the current service "${name}".`
          : `帮我优化当前服务「${name}」的简介、角色图标和依赖关系，并补充一份实用的活文档。`,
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
            ? en
              ? `${downCount} down · ${total} total`
              : `${downCount} 异常 · 共 ${total} 项`
            : total > 0
              ? en
                ? `${total} services`
                : `共 ${total} 项正常`
              : en
                ? 'Remote board'
                : '远端面板',
        summary: `远端云同步设备「${devName}」（deviceId ${first}）的面板「${boardName}」（boardId ${third}），共 ${total} 项监控，异常 ${downCount} 项。`,
        issueCount: downCount,
        boardId: third,
        cloudDeviceId: first,
        cloudDeviceName: devName,
        quickPrompt: {
          label: en ? 'Inspect remote' : '排查此远端面板',
          prompt: en
            ? `Inspect the current board "${boardName}" on "${devName}" and report any failing services or bottlenecks.`
            : `排查「${devName}」上当前面板「${boardName}」的运行状态和异常项。`,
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
        detail: en ? 'Remote service' : '远端服务详情',
        summary: `远端云同步设备「${devName}」（deviceId ${first}）上的服务详情（monitorId ${third}）。`,
        issueCount: 0,
        monitorId: third,
        cloudDeviceId: first,
        cloudDeviceName: devName,
      }
    }
    return {
      path: cleanHash,
      kind: 'cloud-device',
      tag: en ? 'Device' : '远端设备',
      name: devName,
      title: `${en ? 'Device' : '远端设备'} · ${devName}`,
      detail: dev?.online ? (en ? 'Online' : '在线') : en ? 'Offline' : '离线',
      summary: `远端云同步设备「${devName}」（deviceId ${first}，${dev?.online ? '在线' : '离线'}，异常 ${dev?.downCount || 0} 项）。`,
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
      return {
        path: cleanHash,
        kind: 'diagnostic',
        tag: en ? 'Diagnostic' : '告警诊断',
        name: label,
        title: `${en ? 'Alert diagnostic' : '告警诊断'} · ${label}`,
        detail: matched?.summary ? matched.summary.slice(0, 44) : en ? 'Inspecting alert' : '诊断详情',
        summary: `告警诊断页（alertId ${first}${matched ? `，目标「${targetName(matched.targetId)}」，规则「${matched.ruleId}」，摘要：${matched.summary}` : ''}）。`,
        issueCount: 1,
        quickPrompt: {
          label: en ? 'Analyze alert' : '分析此告警',
          prompt: en
            ? `Analyze the current alert diagnostic (${first}) and explain the root cause and fix.`
            : `分析当前正在看的告警诊断（${first}），说明根因和处置建议。`,
        },
      }
    }
    const firingCount = alerts.length
    const topAlerts = alerts
      .slice(0, 5)
      .map((a) => `${targetName(a.targetId)}(${a.summary || a.ruleId})`)
      .join('；')
    return {
      path: cleanHash,
      kind: 'alerts',
      tag: en ? 'Alerts' : '告警',
      name: en ? 'Active Alerts' : '告警列表',
      detail:
        firingCount > 0
          ? en
            ? `${firingCount} firing`
            : `${firingCount} 条触发中`
          : en
            ? 'All clear'
            : '当前无触发告警',
      title: en ? 'Alerts' : '告警页',
      summary:
        firingCount > 0
          ? `当前触发告警 ${firingCount} 条：${topAlerts}`
          : '当前告警页没有触发中的告警。',
      issueCount: firingCount,
      quickPrompt:
        firingCount > 0
          ? {
              label: en ? 'Triage alerts' : '梳理并处置',
              prompt: en
                ? 'Triage all firing alerts on the current page, prioritize by impact, and offer quick ack/silence options.'
                : '帮我梳理当前告警页里触发中的告警，按优先级分析根因，已恢复或误报的帮我确认掉。',
            }
          : undefined,
    }
  }

  // 5. Devices telemetry
  if (section === 'devices') {
    return {
      path: cleanHash,
      kind: 'devices',
      tag: en ? 'Devices' : '设备',
      name: first || (en ? 'System Telemetry' : '本机与设备监控'),
      title: en ? 'Devices' : '设备监控页',
      detail: en ? 'CPU · Memory · Disk' : 'CPU · 内存 · 磁盘',
      summary: `设备监控页${first ? `（聚焦 ${first}）` : ''}，查看主机 CPU、内存、Swap、磁盘与系统资源指标。`,
      issueCount: 0,
      quickPrompt: {
        label: en ? 'Check bottlenecks' : '排查资源瓶颈',
        prompt: en
          ? 'Analyze CPU, memory, swap, and disk metrics on the current Devices page and flag any bottlenecks.'
          : '帮我分析当前设备监控页上的 CPU、内存、Swap 和磁盘使用情况，看看有没有资源瓶颈或异常进程。',
      },
    }
  }

  // 6. Settings
  if (section === 'settings') {
    const subKey = first || ''
    const sub = en ? SETTINGS_TABS_EN[subKey] || subKey || 'General' : SETTINGS_TABS_ZH[subKey] || subKey || '通用'
    return {
      path: cleanHash,
      kind: 'settings',
      tag: en ? 'Settings' : '设置',
      name: sub,
      title: `${en ? 'Settings' : '设置'} · ${sub}`,
      detail: cleanHash,
      summary: `设置页 → ${sub}（${cleanHash}）。`,
      issueCount: 0,
    }
  }

  // 7. LAN & Remote shared boards
  if (section === 'lan') {
    if (first === 'remote' && second) {
      const remote = remoteBoards.find((b) => b.id === second)
      const label = remote?.boardName || second
      return {
        path: cleanHash,
        kind: 'lan-board',
        tag: en ? 'LAN Board' : '共享面板',
        name: label,
        title: `${en ? 'LAN Board' : '共享面板'} · ${label}`,
        detail: remote?.ownerName || (en ? 'Shared over LAN' : '局域网共享'),
        summary: `内网共享面板「${label}」（来自 ${remote?.ownerName || '局域网同事'}，${cleanHash}）。`,
        issueCount: 0,
      }
    }
    return {
      path: cleanHash,
      kind: 'lan',
      tag: en ? 'LAN' : '内网',
      name: en ? 'LAN Sharing' : '内网共享',
      title: en ? 'LAN Sharing' : '内网共享',
      detail:
        remoteBoards.length > 0
          ? en
            ? `${remoteBoards.length} shared boards`
            : `${remoteBoards.length} 个共享面板`
          : en
            ? 'Local network'
            : '局域网协作',
      summary: `内网共享页，当前可见 ${remoteBoards.length} 个他人共享面板。`,
      issueCount: 0,
    }
  }

  // 8. Custom Views / Explore / Notifications / Teams / Connect / Assistant
  if (section === 'views') {
    return {
      path: cleanHash,
      kind: 'views',
      tag: en ? 'Views' : '图表页',
      name: first || (en ? 'Custom Dashboards' : '自定义图表页'),
      title: en ? 'Views' : '自定义图表页',
      detail: en ? 'Declarative charts' : '声明式视图',
      summary: `自定义图表页${first ? `「${first}」` : ''}（${cleanHash}）。`,
      issueCount: 0,
    }
  }

  if (section === 'explore') {
    return {
      path: cleanHash,
      kind: 'explore',
      tag: en ? 'Explore' : '探索',
      name: en ? 'Explore Host' : '探索这台电脑',
      title: en ? 'Explore' : '探索这台电脑',
      detail: en ? 'Ports · Processes · Services' : '端口 · 进程 · 服务',
      summary: '探索这台电脑页：查看监听端口、Windows 服务、运行进程与计划任务。',
      issueCount: 0,
      quickPrompt: {
        label: en ? 'Find unmonitored' : '发现未监控服务',
        prompt: en
          ? 'Scan the ports and processes on this Explore page and recommend which unmonitored services to add.'
          : '结合当前探索页，扫描本机监听端口和活跃进程，列出值得加入 lgmon 监控的新服务。',
      },
    }
  }

  if (section === 'assistant') {
    return {
      path: '#/assistant',
      kind: 'assistant',
      tag: en ? 'Bohemia' : '波西米亚',
      name: en ? 'Workspace' : '独立对话页',
      title: en ? 'Bohemia' : '波西米亚对话页',
      detail: '',
      summary: '',
      issueCount: 0,
    }
  }

  return {
    path: cleanHash,
    kind: 'other',
    tag: 'lgmon',
    name: section || (en ? 'Home' : '首页'),
    title: document.title || 'lgmon',
    detail: cleanHash,
    summary: `当前浏览页面 ${cleanHash}。`,
    issueCount: 0,
  }
}
