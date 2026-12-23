/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/*
 * Complete lg-monitor tool registry & Codex UI adapter:
 *   - Maps every lg-monitor MCP tool across all 16 modules + built-in Bohemia tools to crisp glyphs,
 *     semantic tones, bilingual labels, risk levels, structured arg chips, and error extractors.
 *   - Also classifies approval risk levels, turn errors, and internal lgmon deep-link badges.
 */

import { resolveAssistantLang, translateAssistant } from './assistant-ansi'
import type { Ask } from './assistant-types'
import type { GlyphName } from './glyphs'
import type { Lang } from './locales/meta'
import type { AssistantMessageKey } from './locales/zh-assistant'

export type ToolCategory =
  | 'monitor'
  | 'host'
  | 'device'
  | 'alert'
  | 'sql'
  | 'notify'
  | 'view'
  | 'job'
  | 'collab'
  | 'ui'
  | 'search'
  | 'config'
  | 'tool'

export type ToolTone = 'sky' | 'mint' | 'amber' | 'rose' | 'violet' | 'indigo' | 'accent' | 'neutral'

export type RiskLevel = 'low' | 'medium' | 'high' | 'destructive'

export type ToolMeta = {
  category: ToolCategory
  glyph: GlyphName
  tone: ToolTone
  labelKey?: AssistantMessageKey
  mutates?: boolean
  risk: RiskLevel
}

const TOOL_CATALOG: Record<string, ToolMeta> = {
  // Boards & Services
  list_boards: { category: 'monitor', glyph: 'board', tone: 'sky', labelKey: 'as_tool_list_boards', risk: 'low' },
  get_board: { category: 'monitor', glyph: 'board', tone: 'sky', labelKey: 'as_tool_get_board', risk: 'low' },
  create_board: { category: 'monitor', glyph: 'board', tone: 'accent', labelKey: 'as_tool_create_board', mutates: true, risk: 'medium' },
  update_board: { category: 'monitor', glyph: 'board', tone: 'accent', labelKey: 'as_tool_update_board', mutates: true, risk: 'medium' },
  delete_board: { category: 'monitor', glyph: 'board', tone: 'rose', labelKey: 'as_tool_delete_board', mutates: true, risk: 'destructive' },
  list_monitors: { category: 'monitor', glyph: 'service', tone: 'sky', labelKey: 'as_tool_list_monitors', risk: 'low' },
  get_monitor: { category: 'monitor', glyph: 'service', tone: 'sky', labelKey: 'as_tool_get_monitor', risk: 'low' },
  add_monitor: { category: 'monitor', glyph: 'plus', tone: 'mint', labelKey: 'as_tool_add_monitor', mutates: true, risk: 'medium' },
  edit_monitor: { category: 'monitor', glyph: 'edit', tone: 'accent', labelKey: 'as_tool_edit_monitor', mutates: true, risk: 'medium' },
  remove_monitor: { category: 'monitor', glyph: 'trash', tone: 'rose', labelKey: 'as_tool_remove_monitor', mutates: true, risk: 'destructive' },
  delete_monitor: { category: 'monitor', glyph: 'trash', tone: 'rose', labelKey: 'as_tool_delete_monitor', mutates: true, risk: 'destructive' },
  get_monitor_doc: { category: 'monitor', glyph: 'doc', tone: 'sky', labelKey: 'as_tool_get_monitor_doc', risk: 'low' },
  put_monitor_doc: { category: 'monitor', glyph: 'doc', tone: 'accent', labelKey: 'as_tool_put_monitor_doc', mutates: true, risk: 'medium' },
  list_external_services: { category: 'monitor', glyph: 'cloud', tone: 'sky', labelKey: 'as_tool_list_external_services', risk: 'low' },

  // Batch Jobs
  put_job_monitor: { category: 'job', glyph: 'task', tone: 'accent', labelKey: 'as_tool_put_job_monitor', mutates: true, risk: 'medium' },
  list_job_days: { category: 'job', glyph: 'task', tone: 'sky', labelKey: 'as_tool_list_job_days', risk: 'low' },
  get_job_day: { category: 'job', glyph: 'task', tone: 'sky', labelKey: 'as_tool_get_job_day', risk: 'low' },

  // Host Exploration & Processes
  explore: { category: 'host', glyph: 'compass', tone: 'mint', labelKey: 'as_tool_explore', risk: 'low' },
  list_collectors: { category: 'host', glyph: 'computer', tone: 'amber', labelKey: 'as_tool_list_collectors', risk: 'low' },
  list_targets: { category: 'host', glyph: 'service', tone: 'sky', labelKey: 'as_tool_list_targets', risk: 'low' },
  get_target_history: { category: 'host', glyph: 'activity', tone: 'sky', labelKey: 'as_tool_get_target_history', risk: 'low' },
  list_processes: { category: 'host', glyph: 'process', tone: 'mint', labelKey: 'as_tool_list_processes', risk: 'low' },
  test_target_match: { category: 'host', glyph: 'plug', tone: 'mint', labelKey: 'as_tool_test_target_match', risk: 'low' },
  get_metrics_history: { category: 'device', glyph: 'activity', tone: 'amber', labelKey: 'as_tool_get_metrics_history', risk: 'low' },
  export_metrics: { category: 'device', glyph: 'activity', tone: 'amber', labelKey: 'as_tool_export_metrics', risk: 'low' },

  // Devices
  list_devices: { category: 'device', glyph: 'computer', tone: 'amber', labelKey: 'as_tool_list_devices', risk: 'low' },
  get_device_alerts: { category: 'device', glyph: 'bell', tone: 'amber', labelKey: 'as_tool_get_device_alerts', risk: 'low' },
  put_device_alerts: { category: 'device', glyph: 'bell', tone: 'accent', labelKey: 'as_tool_put_device_alerts', mutates: true, risk: 'medium' },

  // Alerts & Rules
  list_alerts: { category: 'alert', glyph: 'bell', tone: 'rose', labelKey: 'as_tool_list_alerts', risk: 'low' },
  get_alert_diagnostics: { category: 'alert', glyph: 'activity', tone: 'rose', labelKey: 'as_tool_get_alert_diagnostics', risk: 'low' },
  get_alert_events: { category: 'alert', glyph: 'list', tone: 'rose', labelKey: 'as_tool_get_alert_events', risk: 'low' },
  ack_alert: { category: 'alert', glyph: 'check', tone: 'mint', labelKey: 'as_tool_ack_alert', mutates: true, risk: 'medium' },
  silence: { category: 'alert', glyph: 'bellOff', tone: 'amber', labelKey: 'as_tool_silence', mutates: true, risk: 'medium' },
  delete_silence: { category: 'alert', glyph: 'bell', tone: 'amber', labelKey: 'as_tool_delete_silence', mutates: true, risk: 'medium' },
  list_rule_errors: { category: 'alert', glyph: 'bell', tone: 'rose', labelKey: 'as_tool_list_rule_errors', risk: 'low' },
  test_rule: { category: 'alert', glyph: 'bolt', tone: 'amber', labelKey: 'as_tool_test_rule', risk: 'low' },

  // Notifications & Feishu & Templates
  feishu_check: { category: 'notify', glyph: 'mail', tone: 'mint', labelKey: 'as_tool_feishu_check', risk: 'low' },
  feishu_list_chats: { category: 'notify', glyph: 'mail', tone: 'mint', labelKey: 'as_tool_feishu_list_chats', risk: 'low' },
  feishu_test_chat: { category: 'notify', glyph: 'mail', tone: 'amber', labelKey: 'as_tool_feishu_test_chat', mutates: true, risk: 'high' },
  feishu_save_chat: { category: 'notify', glyph: 'mail', tone: 'accent', labelKey: 'as_tool_feishu_save_chat', mutates: true, risk: 'high' },
  test_notifier: { category: 'notify', glyph: 'bell', tone: 'amber', labelKey: 'as_tool_test_notifier', mutates: true, risk: 'high' },
  list_templates: { category: 'notify', glyph: 'cards', tone: 'mint', labelKey: 'as_tool_list_templates', risk: 'low' },
  get_template: { category: 'notify', glyph: 'cards', tone: 'mint', labelKey: 'as_tool_get_template', risk: 'low' },
  preview_template: { category: 'notify', glyph: 'eye', tone: 'mint', labelKey: 'as_tool_preview_template', risk: 'low' },
  put_template: { category: 'notify', glyph: 'edit', tone: 'accent', labelKey: 'as_tool_put_template', mutates: true, risk: 'medium' },
  delete_template: { category: 'notify', glyph: 'trash', tone: 'rose', labelKey: 'as_tool_delete_template', mutates: true, risk: 'destructive' },

  // Custom Dashboards / Views
  list_dashboard_templates: { category: 'view', glyph: 'cards', tone: 'violet', labelKey: 'as_tool_list_dashboard_templates', risk: 'low' },
  create_dashboard: { category: 'view', glyph: 'grid', tone: 'accent', labelKey: 'as_tool_create_dashboard', mutates: true, risk: 'medium' },
  put_dashboard: { category: 'view', glyph: 'grid', tone: 'accent', labelKey: 'as_tool_put_dashboard', mutates: true, risk: 'medium' },
  delete_dashboard: { category: 'view', glyph: 'trash', tone: 'rose', labelKey: 'as_tool_delete_dashboard', mutates: true, risk: 'destructive' },
  list_dashboards: { category: 'view', glyph: 'grid', tone: 'violet', labelKey: 'as_tool_list_dashboards', risk: 'low' },
  get_dashboard: { category: 'view', glyph: 'grid', tone: 'violet', labelKey: 'as_tool_get_dashboard', risk: 'low' },
  get_panel_data: { category: 'view', glyph: 'table', tone: 'indigo', labelKey: 'as_tool_get_panel_data', risk: 'low' },

  // SQL & Storage & Archives
  get_schema: { category: 'sql', glyph: 'database', tone: 'indigo', labelKey: 'as_tool_get_schema', risk: 'low' },
  query_sql: { category: 'sql', glyph: 'table', tone: 'indigo', labelKey: 'as_tool_query_sql', risk: 'low' },
  query_metrics: { category: 'sql', glyph: 'database', tone: 'indigo', labelKey: 'as_tool_query_metrics', risk: 'low' },
  get_storage: { category: 'sql', glyph: 'storage', tone: 'indigo', labelKey: 'as_tool_get_storage', risk: 'low' },
  list_archives: { category: 'sql', glyph: 'storage', tone: 'indigo', labelKey: 'as_tool_list_archives', risk: 'low' },
  extract_archive: { category: 'sql', glyph: 'download', tone: 'indigo', labelKey: 'as_tool_extract_archive', risk: 'low' },

  // Config & Service Switch & Service Restart
  get_config: { category: 'config', glyph: 'settings', tone: 'neutral', labelKey: 'as_tool_get_config', risk: 'low' },
  validate_config: { category: 'config', glyph: 'check', tone: 'mint', labelKey: 'as_tool_validate_config', risk: 'low' },
  preview_service_switch_import: { category: 'config', glyph: 'eye', tone: 'sky', labelKey: 'as_tool_preview_service_switch_import', risk: 'low' },
  import_service_switch: { category: 'config', glyph: 'upload', tone: 'accent', labelKey: 'as_tool_import_service_switch', mutates: true, risk: 'medium' },
  list_service_operations: { category: 'host', glyph: 'worker', tone: 'amber', labelKey: 'as_tool_list_service_operations', risk: 'low' },
  get_service_operation: { category: 'host', glyph: 'worker', tone: 'amber', labelKey: 'as_tool_get_service_operation', risk: 'low' },
  restart_service: { category: 'host', glyph: 'refresh', tone: 'rose', labelKey: 'as_tool_restart_service', mutates: true, risk: 'destructive' },

  // LAN & Teams
  lan_status: { category: 'collab', glyph: 'lan', tone: 'sky', labelKey: 'as_tool_lan_status', risk: 'low' },
  lan_configure: { category: 'collab', glyph: 'lan', tone: 'amber', labelKey: 'as_tool_lan_configure', mutates: true, risk: 'high' },
  lan_discover: { category: 'collab', glyph: 'lan', tone: 'sky', labelKey: 'as_tool_lan_discover', risk: 'low' },
  lan_requests: { category: 'collab', glyph: 'inbox', tone: 'sky', labelKey: 'as_tool_lan_requests', risk: 'low' },
  lan_approve: { category: 'collab', glyph: 'check', tone: 'amber', labelKey: 'as_tool_lan_approve', mutates: true, risk: 'high' },
  lan_revoke: { category: 'collab', glyph: 'close', tone: 'rose', labelKey: 'as_tool_lan_revoke', mutates: true, risk: 'destructive' },
  get_team_state: { category: 'collab', glyph: 'user', tone: 'sky', labelKey: 'as_tool_get_team_state', risk: 'low' },
  list_teams: { category: 'collab', glyph: 'user', tone: 'sky', labelKey: 'as_tool_list_teams', risk: 'low' },
  list_shares: { category: 'collab', glyph: 'graph', tone: 'sky', labelKey: 'as_tool_list_shares', risk: 'low' },

  // Built-in Bohemia & UI Control
  search_help: { category: 'search', glyph: 'search', tone: 'sky', labelKey: 'as_tool_search_help', risk: 'low' },
  web_search: { category: 'search', glyph: 'globe', tone: 'sky', labelKey: 'as_tool_web_search', risk: 'low' },
  open_page: { category: 'ui', glyph: 'compass', tone: 'violet', labelKey: 'as_tool_open_page', risk: 'low' },
  control_ui: { category: 'ui', glyph: 'computer', tone: 'violet', labelKey: 'as_tool_control_ui', risk: 'medium' },
  render_ui_widget: { category: 'ui', glyph: 'cards', tone: 'violet', labelKey: 'as_tool_render_ui_widget', risk: 'low' },
  ask_user: { category: 'ui', glyph: 'chat', tone: 'sky', labelKey: 'as_tool_ask_user', risk: 'low' },
  lgmon_list_tools: { category: 'search', glyph: 'search', tone: 'neutral', labelKey: 'as_tool_lgmon_list_tools', risk: 'low' },
}

export function getToolMeta(name: string, server?: string): ToolMeta {
  if (TOOL_CATALOG[name]) return TOOL_CATALOG[name]
  const low = (name || '').toLowerCase()
  if (low.startsWith('lan_') || low.includes('team') || low.includes('share') || low.includes('department')) {
    return {
      category: 'collab',
      glyph: 'lan',
      tone: 'sky',
      risk: low.includes('delete') || low.includes('revoke') || low.includes('remove') ? 'destructive' : 'low',
    }
  }
  if (server) {
    return {
      category: 'tool',
      glyph: 'plug',
      tone: 'violet',
      risk: 'medium',
    }
  }
  return {
    category: 'tool',
    glyph: 'bolt',
    tone: 'neutral',
    labelKey: name ? undefined : 'as_toolCall',
    risk: 'low',
  }
}

const CJK_FALLBACK_LOCALES = new Set<Lang>(['zh'])

export function localizedToolLabel(
  name: string,
  fallbackLabel: string,
  langOrEn: Lang | boolean,
  server?: string,
): string {
  const lang = resolveAssistantLang(langOrEn)
  const known = TOOL_CATALOG[name]
  const hasCjkFallback = Boolean(fallbackLabel && /[\u4e00-\u9fa5]/.test(fallbackLabel))
  if (!CJK_FALLBACK_LOCALES.has(lang)) {
    if (known?.labelKey) return translateAssistant(lang, known.labelKey)
    if (hasCjkFallback && name) {
      return name.replace(/_/g, ' ')
    }
    return fallbackLabel || (server ? `${server}/${name}` : name || translateAssistant(lang, 'as_toolCall'))
  }
  if (hasCjkFallback && fallbackLabel !== name) {
    return fallbackLabel
  }
  if (known?.labelKey) return translateAssistant(lang, known.labelKey)
  return fallbackLabel || (server ? `${server}/${name}` : name || translateAssistant(lang, 'as_toolCall'))
}

export type ArgChip = {
  key: string
  value: string
  mono?: boolean
}

export type ParsedToolArgs = {
  chips: ArgChip[]
  sql?: string
  markdown?: string
  rawPretty: string
}

const ARG_KEY_LABEL_KEYS: Record<string, AssistantMessageKey> = {
  id: 'as_arg_id',
  name: 'as_arg_name',
  board: 'as_arg_board',
  parent: 'as_arg_parent',
  role: 'as_arg_role',
  port: 'as_arg_port',
  process: 'as_arg_process',
  service: 'as_arg_service',
  url: 'as_arg_url',
  entry: 'as_arg_entry',
  kind: 'as_arg_kind',
  q: 'as_arg_q',
  state: 'as_arg_state',
  for: 'as_arg_for',
  reason: 'as_arg_reason',
  target: 'as_arg_target',
  rule: 'as_arg_rule',
  page: 'as_arg_page',
  route: 'as_arg_route',
  action: 'as_arg_action',
  limit: 'as_arg_limit',
  cardStyle: 'as_arg_cardStyle',
  description: 'as_arg_description',
  step: 'as_arg_step',
}

export function parseToolArgs(name: string, rawArgs?: string, langOrEn: Lang | boolean = false): ParsedToolArgs {
  if (!rawArgs || !rawArgs.trim()) return { chips: [], rawPretty: '' }
  const lang = resolveAssistantLang(langOrEn)
  const trimmed = rawArgs.trim()
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { chips: [], rawPretty: trimmed }
    }
    const obj = parsed as Record<string, unknown>
    const chips: ArgChip[] = []
    let sql: string | undefined
    let markdown: string | undefined

    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null || v === '') continue
      if (k === 'sql' && typeof v === 'string') {
        sql = v.trim()
        continue
      }
      if ((k === 'content' || k === 'markdown' || k === 'doc') && typeof v === 'string' && name === 'put_monitor_doc') {
        markdown = v.trim()
        continue
      }
      const keyLabel = ARG_KEY_LABEL_KEYS[k] ? translateAssistant(lang, ARG_KEY_LABEL_KEYS[k]) : k
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        const strVal = String(v)
        chips.push({
          key: keyLabel,
          value: strVal.length > 48 ? strVal.slice(0, 46) + '…' : strVal,
          mono: k === 'id' || k === 'port' || k === 'route' || k === 'page' || k === 'url' || k === 'entry',
        })
      } else if (Array.isArray(v)) {
        chips.push({
          key: keyLabel,
          value: translateAssistant(lang, 'as_itemsCount', { count: v.length }),
        })
      }
      if (chips.length >= 6) break
    }
    return {
      chips,
      sql,
      markdown,
      rawPretty: JSON.stringify(obj, null, 2),
    }
  } catch {
    return { chips: [], rawPretty: trimmed }
  }
}

/* Extract human-readable message from standard lgmon {"error":{"code","message"}} tool responses. */
export function extractToolErrorText(rawOutput?: string): string {
  if (!rawOutput) return ''
  const trimmed = rawOutput.trim()
  if (!trimmed) return ''
  if (trimmed[0] === '{') {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      const errObj = obj.error as Record<string, unknown> | string | undefined
      if (typeof errObj === 'string' && errObj.trim()) return errObj.trim()
      if (errObj && typeof errObj === 'object' && typeof errObj.message === 'string' && errObj.message.trim()) {
        return errObj.message.trim()
      }
      if (typeof obj.message === 'string' && obj.message.trim()) return obj.message.trim()
    } catch {
      /* Fallback below. */
    }
  }
  return trimmed.length > 220 ? trimmed.slice(0, 218) + '…' : trimmed
}

/* Extract a clean jump href from a tool call's arguments or output when applicable. */
export function inferToolHref(name: string, rawArgs?: string, rawOutput?: string): string | undefined {
  const tryParse = (s?: string): Record<string, unknown> | null => {
    if (!s || s.trim()[0] !== '{') return null
    try {
      return JSON.parse(s) as Record<string, unknown>
    } catch {
      return null
    }
  }
  const args = tryParse(rawArgs)
  const out = tryParse(rawOutput)
  if (name === 'open_page' && typeof out?.page === 'string') return out.page
  if (name === 'control_ui' && typeof out?.route === 'string' && out.route) return out.route
  if (name === 'add_monitor') {
    if (typeof out?.monitorUrl === 'string') return out.monitorUrl
    const mon = out?.monitor as Record<string, unknown> | undefined
    if (typeof mon?.id === 'string') return `#/monitors/${mon.id}`
  }
  if ((name === 'get_monitor' || name === 'edit_monitor' || name === 'put_monitor_doc') && typeof args?.id === 'string') {
    return `#/monitors/${args.id}`
  }
  if ((name === 'get_board' || name === 'create_board' || name === 'update_board') && typeof (out?.id ?? args?.id) === 'string') {
    return `#/boards/${String(out?.id ?? args?.id)}`
  }
  if (name === 'get_alert_diagnostics' && typeof args?.id === 'string') {
    return `#/alerts/${args.id}/diagnostics`
  }
  if ((name === 'create_dashboard' || name === 'put_dashboard' || name === 'get_dashboard') && typeof (out?.id ?? args?.id) === 'string') {
    return `#/views/${String(out?.id ?? args?.id)}`
  }
  return undefined
}

const DESTRUCTIVE_CMD_RE =
  /\b(?:rm\s+-[a-z]*[rf][a-z]*|remove-item\b.*-recurse|del\s+\/[sfq]|stop-service|stop-process|kill\b|taskkill|drop\s+table|truncate\s+table|format\b|shutdown|restart-computer|netsh\s+.*delete|sc\s+(?:stop|delete))\b/i
const WRITE_CMD_RE =
  /\b(?:set-content|out-file|add-content|move-item|rename-item|new-item|chmod|chown|git\s+(?:push|reset|rebase|checkout)|npm\s+install|pnpm\s+add|winget|choco|apt|yum|pip\s+install)\b/i

export function classifyApprovalRisk(ask: Ask): RiskLevel {
  if (ask.kind === 'permissions') return 'high'
  if (ask.kind === 'command') {
    const cmd = ask.command || ''
    if (DESTRUCTIVE_CMD_RE.test(cmd)) return 'destructive'
    if (WRITE_CMD_RE.test(cmd)) return 'high'
    return 'medium'
  }
  if (ask.kind === 'file_change') return 'high'
  if (ask.toolName) {
    return getToolMeta(ask.toolName).risk
  }
  if (/删除|重启|吊销|撤销|移除|delete|remove|restart|revoke/i.test(ask.label)) {
    return 'destructive'
  }
  if (/测试通知|飞书|共享|权限|lan|feishu/i.test(ask.label)) {
    return 'high'
  }
  return 'medium'
}

export type TurnErrorCategory =
  | 'stopped'
  | 'codex_host_missing'
  | 'codex_setup'
  | 'codex_login'
  | 'guest'
  | 'network'
  | 'timeout'
  | 'rate_limit'
  | 'remote_offline'
  | 'generic'

export function classifyTurnError(message: string, stoppedText?: string): TurnErrorCategory {
  if (!message) return 'generic'
  if (stoppedText && message === stoppedText) return 'stopped'
  const low = message.toLowerCase()
  if (/已停止|cancelled|canceled|interrupted|aborted/i.test(message)) return 'stopped'
  if (/code-mode host|codex-code-mode-host/i.test(low)) return 'codex_host_missing'
  if (/codex login|尚未登录|not logged in|unauthorized|401/i.test(low)) return 'codex_login'
  if (/未.*检测到.*codex|未.*接入.*codex|not configured|not found.*codex/i.test(low)) return 'codex_setup'
  if (/访客|guest|403/i.test(low)) return 'guest'
  if (/离线|offline|远端.*失败|remote.*failed/i.test(low)) return 'remote_offline'
  if (/超时|timeout|timed out|deadline exceeded/i.test(low)) return 'timeout'
  if (/rate.?limit|429|quota|too many requests|限流/i.test(low)) return 'rate_limit'
  if (/failed to fetch|network|connection|连接.*失败|econnrefused|eof|断开/i.test(low)) return 'network'
  return 'generic'
}

export function resolveInternalLinkMeta(href: string, langOrEn: Lang | boolean): { glyph: GlyphName; kind: string } {
  const clean = (href || '').replace(/^#\/?/, '')
  const seg = clean.split('/')[0] || ''
  if (seg === 'monitors' || (seg === 'cloud' && clean.includes('/monitors/'))) {
    return { glyph: 'service', kind: translateAssistant(langOrEn, 'as_linkKindService') }
  }
  if (seg === 'boards' || seg === '' || (seg === 'cloud' && clean.includes('/boards/'))) {
    return { glyph: 'board', kind: translateAssistant(langOrEn, 'as_linkKindBoard') }
  }
  if (seg === 'alerts') return { glyph: 'bell', kind: translateAssistant(langOrEn, 'as_linkKindAlert') }
  if (seg === 'devices' || (seg === 'cloud' && clean.includes('/devices'))) {
    return { glyph: 'computer', kind: translateAssistant(langOrEn, 'as_linkKindDevice') }
  }
  if (seg === 'explore') return { glyph: 'compass', kind: translateAssistant(langOrEn, 'as_linkKindExplore') }
  if (seg === 'views') return { glyph: 'grid', kind: translateAssistant(langOrEn, 'as_linkKindView') }
  if (seg === 'settings') return { glyph: 'settings', kind: translateAssistant(langOrEn, 'as_linkKindSettings') }
  if (seg === 'notifications') return { glyph: 'mail', kind: translateAssistant(langOrEn, 'as_linkKindNotify') }
  if (seg === 'lan' || seg === 'teams') return { glyph: 'lan', kind: translateAssistant(langOrEn, 'as_linkKindShare') }
  return { glyph: 'compass', kind: 'lgmon' }
}
