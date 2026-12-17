/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

/*
 * Complete lg-monitor tool registry & Codex UI adapter:
 *   - Maps every lg-monitor MCP tool across all 16 modules + built-in Bohemia tools to crisp glyphs,
 *     semantic tones, bilingual labels, risk levels, structured arg chips, and error extractors.
 *   - Also classifies approval risk levels, turn errors, and internal lgmon deep-link badges.
 */

import type { Ask } from './assistant-types'
import type { GlyphName } from './glyphs'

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
  labelZh: string
  labelEn: string
  mutates?: boolean
  risk: RiskLevel
}

const TOOL_CATALOG: Record<string, ToolMeta> = {
  // Boards & Services
  list_boards: { category: 'monitor', glyph: 'board', tone: 'sky', labelZh: '查看面板列表', labelEn: 'List boards', risk: 'low' },
  get_board: { category: 'monitor', glyph: 'board', tone: 'sky', labelZh: '查看面板详情', labelEn: 'Inspect board', risk: 'low' },
  create_board: { category: 'monitor', glyph: 'board', tone: 'accent', labelZh: '新建面板', labelEn: 'Create board', mutates: true, risk: 'medium' },
  update_board: { category: 'monitor', glyph: 'board', tone: 'accent', labelZh: '调整面板', labelEn: 'Update board', mutates: true, risk: 'medium' },
  delete_board: { category: 'monitor', glyph: 'board', tone: 'rose', labelZh: '删除面板', labelEn: 'Delete board', mutates: true, risk: 'destructive' },
  list_monitors: { category: 'monitor', glyph: 'service', tone: 'sky', labelZh: '查看服务列表', labelEn: 'List services', risk: 'low' },
  get_monitor: { category: 'monitor', glyph: 'service', tone: 'sky', labelZh: '查看服务详情', labelEn: 'Inspect service', risk: 'low' },
  add_monitor: { category: 'monitor', glyph: 'plus', tone: 'mint', labelZh: '添加服务监控', labelEn: 'Add monitor', mutates: true, risk: 'medium' },
  edit_monitor: { category: 'monitor', glyph: 'edit', tone: 'accent', labelZh: '更新服务信息', labelEn: 'Edit service', mutates: true, risk: 'medium' },
  remove_monitor: { category: 'monitor', glyph: 'trash', tone: 'rose', labelZh: '删除服务监控', labelEn: 'Remove monitor', mutates: true, risk: 'destructive' },
  delete_monitor: { category: 'monitor', glyph: 'trash', tone: 'rose', labelZh: '删除服务监控', labelEn: 'Delete monitor', mutates: true, risk: 'destructive' },
  get_monitor_doc: { category: 'monitor', glyph: 'doc', tone: 'sky', labelZh: '读取服务文档', labelEn: 'Read service doc', risk: 'low' },
  put_monitor_doc: { category: 'monitor', glyph: 'doc', tone: 'accent', labelZh: '更新服务文档', labelEn: 'Update service doc', mutates: true, risk: 'medium' },
  list_external_services: { category: 'monitor', glyph: 'cloud', tone: 'sky', labelZh: '查看跨设备服务', labelEn: 'List external services', risk: 'low' },

  // Batch Jobs
  put_job_monitor: { category: 'job', glyph: 'task', tone: 'accent', labelZh: '配置批处理任务', labelEn: 'Configure job monitor', mutates: true, risk: 'medium' },
  list_job_days: { category: 'job', glyph: 'task', tone: 'sky', labelZh: '查看任务日报列表', labelEn: 'List job days', risk: 'low' },
  get_job_day: { category: 'job', glyph: 'task', tone: 'sky', labelZh: '查看任务当日明细', labelEn: 'Inspect job day', risk: 'low' },

  // Host Exploration & Processes
  explore: { category: 'host', glyph: 'compass', tone: 'mint', labelZh: '探测本机端口/进程', labelEn: 'Explore host resources', risk: 'low' },
  list_collectors: { category: 'host', glyph: 'computer', tone: 'amber', labelZh: '查看采集器', labelEn: 'List collectors', risk: 'low' },
  list_targets: { category: 'host', glyph: 'service', tone: 'sky', labelZh: '查看监控目标', labelEn: 'List targets', risk: 'low' },
  get_target_history: { category: 'host', glyph: 'activity', tone: 'sky', labelZh: '查看探测历史', labelEn: 'Read probe history', risk: 'low' },
  list_processes: { category: 'host', glyph: 'process', tone: 'mint', labelZh: '查看本机进程', labelEn: 'List processes', risk: 'low' },
  test_target_match: { category: 'host', glyph: 'plug', tone: 'mint', labelZh: '测试匹配规则', labelEn: 'Test target match', risk: 'low' },
  get_metrics_history: { category: 'device', glyph: 'activity', tone: 'amber', labelZh: '查看指标历史', labelEn: 'Read metrics history', risk: 'low' },
  export_metrics: { category: 'device', glyph: 'activity', tone: 'amber', labelZh: '导出实时指标', labelEn: 'Export metrics', risk: 'low' },

  // Devices
  list_devices: { category: 'device', glyph: 'computer', tone: 'amber', labelZh: '查看设备资源', labelEn: 'List device telemetry', risk: 'low' },
  get_device_alerts: { category: 'device', glyph: 'bell', tone: 'amber', labelZh: '查看设备预警', labelEn: 'Read device alerts', risk: 'low' },
  put_device_alerts: { category: 'device', glyph: 'bell', tone: 'accent', labelZh: '修改设备预警', labelEn: 'Update device alerts', mutates: true, risk: 'medium' },

  // Alerts & Rules
  list_alerts: { category: 'alert', glyph: 'bell', tone: 'rose', labelZh: '查看告警列表', labelEn: 'List alerts', risk: 'low' },
  get_alert_diagnostics: { category: 'alert', glyph: 'activity', tone: 'rose', labelZh: '读取告警诊断包', labelEn: 'Alert diagnostics', risk: 'low' },
  get_alert_events: { category: 'alert', glyph: 'list', tone: 'rose', labelZh: '读取关联事件日志', labelEn: 'Alert event log', risk: 'low' },
  ack_alert: { category: 'alert', glyph: 'check', tone: 'mint', labelZh: '确认告警', labelEn: 'Acknowledge alert', mutates: true, risk: 'medium' },
  silence: { category: 'alert', glyph: 'bellOff', tone: 'amber', labelZh: '创建告警静音', labelEn: 'Create silence', mutates: true, risk: 'medium' },
  delete_silence: { category: 'alert', glyph: 'bell', tone: 'amber', labelZh: '撤销告警静音', labelEn: 'Remove silence', mutates: true, risk: 'medium' },
  list_rule_errors: { category: 'alert', glyph: 'bell', tone: 'rose', labelZh: '查看规则报错', labelEn: 'List rule errors', risk: 'low' },
  test_rule: { category: 'alert', glyph: 'bolt', tone: 'amber', labelZh: '回放测试规则', labelEn: 'Replay alert rule', risk: 'low' },

  // Notifications & Feishu & Templates
  feishu_check: { category: 'notify', glyph: 'mail', tone: 'mint', labelZh: '检查飞书接入', labelEn: 'Check Feishu setup', risk: 'low' },
  feishu_list_chats: { category: 'notify', glyph: 'mail', tone: 'mint', labelZh: '列出飞书群', labelEn: 'List Feishu chats', risk: 'low' },
  feishu_test_chat: { category: 'notify', glyph: 'mail', tone: 'amber', labelZh: '发送飞书测试卡片', labelEn: 'Send Feishu test card', mutates: true, risk: 'high' },
  feishu_save_chat: { category: 'notify', glyph: 'mail', tone: 'accent', labelZh: '保存飞书告警群', labelEn: 'Save Feishu alert chat', mutates: true, risk: 'high' },
  test_notifier: { category: 'notify', glyph: 'bell', tone: 'amber', labelZh: '发送测试通知', labelEn: 'Send test notification', mutates: true, risk: 'high' },
  list_templates: { category: 'notify', glyph: 'cards', tone: 'mint', labelZh: '查看卡片模板', labelEn: 'List card templates', risk: 'low' },
  get_template: { category: 'notify', glyph: 'cards', tone: 'mint', labelZh: '读取卡片模板', labelEn: 'Read card template', risk: 'low' },
  preview_template: { category: 'notify', glyph: 'eye', tone: 'mint', labelZh: '预览告警卡片', labelEn: 'Preview alert card', risk: 'low' },
  put_template: { category: 'notify', glyph: 'edit', tone: 'accent', labelZh: '保存卡片模板', labelEn: 'Save card template', mutates: true, risk: 'medium' },
  delete_template: { category: 'notify', glyph: 'trash', tone: 'rose', labelZh: '删除卡片模板', labelEn: 'Delete card template', mutates: true, risk: 'destructive' },

  // Custom Dashboards / Views
  list_dashboard_templates: { category: 'view', glyph: 'cards', tone: 'violet', labelZh: '查看图表模板', labelEn: 'List view templates', risk: 'low' },
  create_dashboard: { category: 'view', glyph: 'grid', tone: 'accent', labelZh: '新建图表页', labelEn: 'Create custom view', mutates: true, risk: 'medium' },
  put_dashboard: { category: 'view', glyph: 'grid', tone: 'accent', labelZh: '保存图表页', labelEn: 'Save custom view', mutates: true, risk: 'medium' },
  delete_dashboard: { category: 'view', glyph: 'trash', tone: 'rose', labelZh: '删除图表页', labelEn: 'Delete custom view', mutates: true, risk: 'destructive' },
  list_dashboards: { category: 'view', glyph: 'grid', tone: 'violet', labelZh: '查看图表页列表', labelEn: 'List custom views', risk: 'low' },
  get_dashboard: { category: 'view', glyph: 'grid', tone: 'violet', labelZh: '读取图表页定义', labelEn: 'Inspect custom view', risk: 'low' },
  get_panel_data: { category: 'view', glyph: 'table', tone: 'indigo', labelZh: '读取图表数据', labelEn: 'Query panel data', risk: 'low' },

  // SQL & Storage & Archives
  get_schema: { category: 'sql', glyph: 'database', tone: 'indigo', labelZh: '查看监控数据表结构', labelEn: 'Inspect SQL schema', risk: 'low' },
  query_sql: { category: 'sql', glyph: 'table', tone: 'indigo', labelZh: '执行只读 SQL 查询', labelEn: 'Run read-only SQL', risk: 'low' },
  query_metrics: { category: 'sql', glyph: 'database', tone: 'indigo', labelZh: '查询历史监控指标', labelEn: 'Query metrics SQL', risk: 'low' },
  get_storage: { category: 'sql', glyph: 'storage', tone: 'indigo', labelZh: '查看存储占用', labelEn: 'Inspect storage usage', risk: 'low' },
  list_archives: { category: 'sql', glyph: 'storage', tone: 'indigo', labelZh: '查看历史归档', labelEn: 'List archives', risk: 'low' },
  extract_archive: { category: 'sql', glyph: 'download', tone: 'indigo', labelZh: '提取历史归档', labelEn: 'Extract archive', risk: 'low' },

  // Config & Service Switch & Service Restart
  get_config: { category: 'config', glyph: 'settings', tone: 'neutral', labelZh: '读取配置文件', labelEn: 'Read config', risk: 'low' },
  validate_config: { category: 'config', glyph: 'check', tone: 'mint', labelZh: '校验配置草稿', labelEn: 'Validate config', risk: 'low' },
  preview_service_switch_import: { category: 'config', glyph: 'eye', tone: 'sky', labelZh: '预览服务开关导入', labelEn: 'Preview import', risk: 'low' },
  import_service_switch: { category: 'config', glyph: 'upload', tone: 'accent', labelZh: '导入服务开关', labelEn: 'Import services', mutates: true, risk: 'medium' },
  list_service_operations: { category: 'host', glyph: 'worker', tone: 'amber', labelZh: '查看可重启服务', labelEn: 'List restartable services', risk: 'low' },
  get_service_operation: { category: 'host', glyph: 'worker', tone: 'amber', labelZh: '查询重启进度', labelEn: 'Check restart status', risk: 'low' },
  restart_service: { category: 'host', glyph: 'refresh', tone: 'rose', labelZh: '重启系统服务', labelEn: 'Restart service', mutates: true, risk: 'destructive' },

  // LAN & Teams
  lan_status: { category: 'collab', glyph: 'lan', tone: 'sky', labelZh: '查看内网共享状态', labelEn: 'Check LAN status', risk: 'low' },
  lan_configure: { category: 'collab', glyph: 'lan', tone: 'amber', labelZh: '配置内网共享', labelEn: 'Configure LAN sharing', mutates: true, risk: 'high' },
  lan_discover: { category: 'collab', glyph: 'lan', tone: 'sky', labelZh: '扫描局域网设备', labelEn: 'Discover LAN peers', risk: 'low' },
  lan_requests: { category: 'collab', glyph: 'inbox', tone: 'sky', labelZh: '查看内网申请', labelEn: 'List LAN requests', risk: 'low' },
  lan_approve: { category: 'collab', glyph: 'check', tone: 'amber', labelZh: '同意查看申请', labelEn: 'Approve LAN request', mutates: true, risk: 'high' },
  lan_revoke: { category: 'collab', glyph: 'close', tone: 'rose', labelZh: '撤销查看权限', labelEn: 'Revoke LAN access', mutates: true, risk: 'destructive' },
  get_team_state: { category: 'collab', glyph: 'user', tone: 'sky', labelZh: '查看团队状态', labelEn: 'Check team state', risk: 'low' },
  list_teams: { category: 'collab', glyph: 'user', tone: 'sky', labelZh: '查看团队列表', labelEn: 'List teams', risk: 'low' },
  list_shares: { category: 'collab', glyph: 'graph', tone: 'sky', labelZh: '查看分享列表', labelEn: 'List shares', risk: 'low' },

  // Built-in Bohemia & UI Control
  search_help: { category: 'search', glyph: 'search', tone: 'sky', labelZh: '检索 lgmon 知识库', labelEn: 'Search lgmon docs', risk: 'low' },
  web_search: { category: 'search', glyph: 'globe', tone: 'sky', labelZh: '联网检索', labelEn: 'Web search', risk: 'low' },
  open_page: { category: 'ui', glyph: 'compass', tone: 'violet', labelZh: '打开站内页面', labelEn: 'Open page', risk: 'low' },
  control_ui: { category: 'ui', glyph: 'computer', tone: 'violet', labelZh: '操控左侧界面', labelEn: 'Control workspace UI', risk: 'medium' },
  render_ui_widget: { category: 'ui', glyph: 'cards', tone: 'violet', labelZh: '渲染交互视图', labelEn: 'Render UI widget', risk: 'low' },
  lgmon_list_tools: { category: 'search', glyph: 'search', tone: 'neutral', labelZh: '查找扩展工具', labelEn: 'Find extended tools', risk: 'low' },
}

export function getToolMeta(name: string, server?: string): ToolMeta {
  if (TOOL_CATALOG[name]) return TOOL_CATALOG[name]
  const low = (name || '').toLowerCase()
  if (low.startsWith('lan_') || low.includes('team') || low.includes('share') || low.includes('department')) {
    return {
      category: 'collab',
      glyph: 'lan',
      tone: 'sky',
      labelZh: name,
      labelEn: name.replace(/_/g, ' '),
      risk: low.includes('delete') || low.includes('revoke') || low.includes('remove') ? 'destructive' : 'low',
    }
  }
  if (server) {
    return {
      category: 'tool',
      glyph: 'plug',
      tone: 'violet',
      labelZh: name,
      labelEn: name,
      risk: 'medium',
    }
  }
  return {
    category: 'tool',
    glyph: 'bolt',
    tone: 'neutral',
    labelZh: name || '工具调用',
    labelEn: name ? name.replace(/_/g, ' ') : 'Tool call',
    risk: 'low',
  }
}

export function localizedToolLabel(name: string, fallbackLabel: string, en: boolean, server?: string): string {
  const known = TOOL_CATALOG[name]
  if (en) {
    if (known) return known.labelEn
    if (fallbackLabel && /[\u4e00-\u9fa5]/.test(fallbackLabel) && name) {
      return name.replace(/_/g, ' ')
    }
    return fallbackLabel || (server ? `${server}/${name}` : name)
  }
  if (fallbackLabel && fallbackLabel !== name && /[\u4e00-\u9fa5]/.test(fallbackLabel)) {
    return fallbackLabel
  }
  if (known) return known.labelZh
  return fallbackLabel || (server ? `${server}/${name}` : name)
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

const ARG_KEY_LABELS_ZH: Record<string, string> = {
  id: 'ID',
  name: '名称',
  board: '面板',
  parent: '父服务',
  role: '角色',
  port: '端口',
  process: '进程',
  service: '服务',
  url: '网址',
  entry: '入口',
  kind: '类型',
  q: '搜索',
  state: '状态',
  for: '时长',
  reason: '原因',
  target: '目标',
  rule: '规则',
  page: '页面',
  route: '路由',
  action: '动作',
  limit: '条数',
  cardStyle: '样式',
  description: '简介',
  step: '步骤',
}

export function parseToolArgs(name: string, rawArgs?: string, en = false): ParsedToolArgs {
  if (!rawArgs || !rawArgs.trim()) return { chips: [], rawPretty: '' }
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
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        const strVal = String(v)
        chips.push({
          key: en ? k : ARG_KEY_LABELS_ZH[k] || k,
          value: strVal.length > 48 ? strVal.slice(0, 46) + '…' : strVal,
          mono: k === 'id' || k === 'port' || k === 'route' || k === 'page' || k === 'url' || k === 'entry',
        })
      } else if (Array.isArray(v)) {
        chips.push({
          key: en ? k : ARG_KEY_LABELS_ZH[k] || k,
          value: en ? `${v.length} items` : `${v.length} 项`,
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

export function resolveInternalLinkMeta(href: string, en: boolean): { glyph: GlyphName; kind: string } {
  const clean = (href || '').replace(/^#\/?/, '')
  const seg = clean.split('/')[0] || ''
  if (seg === 'monitors' || (seg === 'cloud' && clean.includes('/monitors/'))) {
    return { glyph: 'service', kind: en ? 'Service' : '服务' }
  }
  if (seg === 'boards' || seg === '' || (seg === 'cloud' && clean.includes('/boards/'))) {
    return { glyph: 'board', kind: en ? 'Board' : '面板' }
  }
  if (seg === 'alerts') return { glyph: 'bell', kind: en ? 'Alert' : '告警' }
  if (seg === 'devices' || (seg === 'cloud' && clean.includes('/devices'))) {
    return { glyph: 'computer', kind: en ? 'Device' : '设备' }
  }
  if (seg === 'explore') return { glyph: 'compass', kind: en ? 'Explore' : '探索' }
  if (seg === 'views') return { glyph: 'grid', kind: en ? 'View' : '图表' }
  if (seg === 'settings') return { glyph: 'settings', kind: en ? 'Settings' : '设置' }
  if (seg === 'notifications') return { glyph: 'mail', kind: en ? 'Notify' : '通知' }
  if (seg === 'lan' || seg === 'teams') return { glyph: 'lan', kind: en ? 'Share' : '共享' }
  return { glyph: 'compass', kind: 'lgmon' }
}
