/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/*
 * Selective, scenario-driven PageAura & Computer-Use Takeover decision engine.
 * Guarantees:
 *   1. Pure Q&A, conceptual chat, unrelated shell/code runs, #/assistant, and mismatched remote targets
 *      stay completely silent (scenario: 'none') — never lighting up the left viewport indiscriminately.
 *   2. Left-pane aura adapts visually across 7 distinct scenarios (inspect / diagnose / navigate / mutate /
 *      approval / takeover / completed).
 *   3. Computer-Use takeover (input lock + realistic virtual cursor) engages ONLY for genuine left-pane
 *      control tasks (explicit control_ui, workspace automation/organization, or multi-step page mutations),
 *      never for passive reads, and always respects immediate user reclamation ("Take over").
 */

import type { PageActivityPhase, PageActivityScenario } from './assistant-signals'

export const PAGE_MUTATING_TOOLS = new Set([
  'add_monitor',
  'edit_monitor',
  'remove_monitor',
  'create_board',
  'update_board',
  'delete_board',
  'put_monitor_doc',
  'ack_alert',
  'silence',
  'delete_silence',
  'put_device_alerts',
  'create_dashboard',
  'put_dashboard',
  'delete_dashboard',
  'restart_service',
  'import_service_switch',
  'feishu_save_chat',
])

const DIAGNOSE_TOOLS = new Set([
  'list_alerts',
  'get_alert_diagnostics',
  'get_alert_events',
  'list_rule_errors',
  'test_rule',
  'get_target_history',
  'get_metrics_history',
  'query_sql',
])

const INSPECT_TOOLS_BY_ROUTE: Record<string, Set<string>> = {
  boards: new Set(['get_board', 'list_boards', 'list_monitors', 'get_monitor', 'list_external_services']),
  monitors: new Set(['get_monitor', 'get_monitor_doc', 'list_monitors', 'get_target_history']),
  devices: new Set(['list_devices', 'get_device_alerts', 'list_collectors', 'list_processes']),
  explore: new Set(['explore', 'list_processes', 'test_target_match']),
  alerts: new Set(['list_alerts', 'get_alert_diagnostics', 'get_alert_events', 'list_rule_errors']),
  views: new Set(['list_dashboards', 'get_dashboard', 'get_panel_data', 'get_schema', 'query_sql']),
  notifications: new Set(['feishu_check', 'feishu_list_chats', 'list_templates', 'get_template']),
  lan: new Set(['lan_status', 'lan_discover', 'lan_requests', 'lan_grants', 'lan_remote']),
  teams: new Set(['get_team_state', 'list_teams', 'list_shares', 'list_joined_teams']),
  settings: new Set(['get_config', 'get_storage', 'list_archives', 'list_collectors']),
}

/*
 * Detect prompts that explicitly ask Bohemia to take over / operate / batch-organize the left workspace UI.
 * Pure conceptual questions ("how do I optimize nginx?") do NOT match because we require explicit UI/page
 * control verbs or current-page references.
 */
const EXPLICIT_TAKEOVER_RE =
  /(?:接管(?:左侧|页面|界面|操作)?|帮我(?:直接)?操作|自动(?:整理|配置|操作|巡检并处理|优化当前)|优化(?:此页|当前页面|当前面板|这个面板|当前服务|这页)|整理(?:当前面板|这个面板|此页|这页)|完善(?:当前服务|此页|资料)|添加.*到(?:当前|这个)(?:页面|面板|看板)|带我(?:逛|巡检|切到.*并)|take\s*over|control\s+(?:the\s+)?(?:page|ui|screen|workspace)|optimize\s+(?:the\s+)?current\s+(?:board|page|service)|organize\s+(?:this|the)\s+(?:board|page)|triage\s+all\s+firing\s+alerts)/i

const CURRENT_PAGE_REF_RE =
  /(?:当前页|当前页面|这页|这个面板|当前面板|当前服务|左侧页面|左边这页|current\s+(?:page|board|service|view)|this\s+(?:page|board|service))/i

export function isContentPagePath(hash: string): boolean {
  const clean = (hash || '#/').trim()
  if (!clean) return false
  if (clean.startsWith('#/assistant') || clean.startsWith('#/start')) return false
  return true
}

export function routeSectionFromHash(hash: string): string {
  const clean = (hash || '#/').replace(/^#\/?/, '').split('?')[0]
  const seg = clean.split('/')[0] || ''
  if (!seg || seg === 'boards') return 'boards'
  if (seg === 'cloud') {
    const sub = clean.split('/')[2] || ''
    if (sub === 'boards') return 'boards'
    if (sub === 'monitors') return 'monitors'
    if (sub === 'devices') return 'devices'
    return 'boards'
  }
  return seg
}

export function matchesRemoteViewport(activeHash: string, targetDeviceId?: string): boolean {
  if (!targetDeviceId) return true
  const prefix = `#/cloud/${encodeURIComponent(targetDeviceId)}`
  const rawPrefix = `#/cloud/${targetDeviceId}`
  return activeHash.startsWith(prefix) || activeHash.startsWith(rawPrefix)
}

export function isTakeoverEligiblePrompt(question: string, activeHash: string, targetDeviceId?: string): boolean {
  if (!isContentPagePath(activeHash)) return false
  if (!matchesRemoteViewport(activeHash, targetDeviceId)) return false
  return EXPLICIT_TAKEOVER_RE.test(question)
}

export function isCurrentPageInspectPrompt(question: string, activeHash: string, targetDeviceId?: string): boolean {
  if (!isContentPagePath(activeHash)) return false
  if (!matchesRemoteViewport(activeHash, targetDeviceId)) return false
  return CURRENT_PAGE_REF_RE.test(question)
}

export function canShowDesktopTakeover(): boolean {
  if (typeof window === 'undefined') return true
  // On narrow mobile screens Bohemia opens as a full-screen sheet hiding the left workspace.
  return window.innerWidth >= 821
}

export type ToolScenarioDecision = {
  scenario: PageActivityScenario
  phase: PageActivityPhase
  takeover: boolean
  isMutation: boolean
}

/*
 * Determine whether a concrete tool execution should trigger a left-pane aura scenario
 * (and whether it warrants active Computer-Use takeover) based on the active page, tool, and task context.
 */
export function classifyToolPageScenario(opts: {
  toolName: string
  activeHash: string
  targetDeviceId?: string
  takeoverEligible: boolean
  alreadyTakeover: boolean
  userReclaimed: boolean
  mutationCount: number
  isMutatingFlag?: boolean
  desktopViewport?: boolean
}): ToolScenarioDecision {
  const {
    toolName,
    activeHash,
    targetDeviceId,
    takeoverEligible,
    alreadyTakeover,
    userReclaimed,
    mutationCount,
    isMutatingFlag,
    desktopViewport = canShowDesktopTakeover(),
  } = opts

  if (!isContentPagePath(activeHash) || !matchesRemoteViewport(activeHash, targetDeviceId)) {
    return { scenario: 'none', phase: 'idle', takeover: false, isMutation: false }
  }

  // Pure chat / search / meta tools never touch the left workspace.
  if (
    toolName === 'search_help' ||
    toolName === 'web_search' ||
    toolName === 'lgmon_list_tools' ||
    toolName === 'render_ui_widget'
  ) {
    return { scenario: 'none', phase: 'idle', takeover: false, isMutation: false }
  }

  if (toolName === 'control_ui') {
    const engage = !userReclaimed && desktopViewport
    return {
      scenario: engage ? 'takeover' : 'navigate',
      phase: 'modifying',
      takeover: engage,
      isMutation: false,
    }
  }

  if (toolName === 'open_page') {
    const engage = (alreadyTakeover || takeoverEligible) && !userReclaimed && desktopViewport
    return {
      scenario: engage ? 'takeover' : 'navigate',
      phase: 'modifying',
      takeover: engage,
      isMutation: false,
    }
  }

  const isMutation = Boolean(isMutatingFlag) || PAGE_MUTATING_TOOLS.has(toolName)
  if (isMutation) {
    const engage =
      !userReclaimed &&
      desktopViewport &&
      (alreadyTakeover || takeoverEligible || mutationCount >= 1)
    return {
      scenario: engage ? 'takeover' : 'mutate',
      phase: 'modifying',
      takeover: engage,
      isMutation: true,
    }
  }

  const section = routeSectionFromHash(activeHash)

  if (DIAGNOSE_TOOLS.has(toolName)) {
    const relevant =
      section === 'alerts' ||
      section === 'monitors' ||
      section === 'boards' ||
      section === 'devices' ||
      section === 'views'
    if (relevant) {
      return {
        scenario: alreadyTakeover && !userReclaimed && desktopViewport ? 'takeover' : 'diagnose',
        phase: 'inspecting',
        takeover: alreadyTakeover && !userReclaimed && desktopViewport,
        isMutation: false,
      }
    }
    return { scenario: 'none', phase: 'idle', takeover: false, isMutation: false }
  }

  const inspectSet = INSPECT_TOOLS_BY_ROUTE[section]
  if (inspectSet?.has(toolName)) {
    return {
      scenario: alreadyTakeover && !userReclaimed && desktopViewport ? 'takeover' : 'inspect',
      phase: 'inspecting',
      takeover: alreadyTakeover && !userReclaimed && desktopViewport,
      isMutation: false,
    }
  }

  return { scenario: 'none', phase: 'idle', takeover: false, isMutation: false }
}

export function phaseForScenario(scenario: PageActivityScenario): PageActivityPhase {
  switch (scenario) {
    case 'none':
      return 'idle'
    case 'inspect':
    case 'diagnose':
      return 'inspecting'
    case 'navigate':
    case 'mutate':
    case 'approval':
    case 'takeover':
      return 'modifying'
    case 'completed':
      return 'completed'
  }
}
