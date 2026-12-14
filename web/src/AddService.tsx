/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Glyph } from './glyphs'
import { useI18n } from './i18n'
import type { GlyphName } from './glyphs'
import { useGate } from './access'
import { AgentCard } from './AgentCard'
import { useAgentSetup } from './agent-setup'
import { Dialog } from './parts'
import { boardPrompt, childPrompt } from './prompts'
import { roles } from './roles'
import { useApp, useResource } from './state'
import { useToast } from './toast'
import type { ExploreItem, ExploreKind, ExploreResult, Role } from './types'

type Kind = 'port' | 'url' | 'service' | 'process' | 'task'
export type ParentOption = { id: string; name: string; depth: number }

const kinds: { id: Kind; label: string; glyph: GlyphName; explore?: ExploreKind; help: string }[] = [
  {
    id: 'port',
    label: '端口',
    glyph: 'plug',
    explore: 'ports',
    help: '网站、接口、数据库这类在端口上提供服务的程序。端口连不上就算异常。',
  },
  {
    id: 'url',
    label: '网址',
    glyph: 'globe',
    help: '定期打开这个地址；打不开、返回错误或 HTTPS 证书快到期都算异常。',
  },
  {
    id: 'service',
    label: 'Windows 服务',
    glyph: 'service',
    explore: 'services',
    help: '服务停止就算异常，例如 cloudflared、PostgreSQL。',
  },
  {
    id: 'process',
    label: '进程',
    glyph: 'process',
    explore: 'processes',
    help: '这个程序不在运行就算异常。',
  },
  {
    id: 'task',
    label: '计划任务',
    glyph: 'task',
    explore: 'tasks',
    help: '上次运行失败、被禁用或任务不见了就算异常。',
  },
]

function describe(item: ExploreItem): [string, string] {
  switch (item.kind) {
    case 'port':
      return [
        ':' + item.port + (item.process ? '  ' + item.process : ''),
        (item.address || '') + (item.services?.length ? ' · 服务 ' + item.services.join('、') : ''),
      ]
    case 'service':
      return [
        item.displayName || item.name,
        item.name +
          ' · ' +
          (item.state === 'running' ? '运行中' : item.state === 'stopped' ? '已停止' : item.state || ''),
      ]
    case 'task':
      return [item.name, (item.task || '') + (item.result ? ' · ' + item.result : '')]
  }
  const memory = item.rss ? ' · ' + Math.round(item.rss / 1048576) + ' MB' : ''
  return [item.name, 'PID ' + item.pid + memory]
}

/*
 * Adding a service starts with the agent: send it one message and it asks what to monitor, finds it on this
 * computer and adds it. The same card sits in the dialog and on an empty board.
 */
export function AgentAdd({
  board,
  parent,
}: {
  board?: { id: string; name: string }
  parent?: { id: string; name: string }
}) {
  const { lang, t } = useI18n()
  const setup = useAgentSetup()
  const seen = (useApp().guide?.state.agentSeenAt || 0) > 0
  const fallbackName = t('defaultBoardName')
  const text = parent
    ? childPrompt(parent, setup, lang)
    : boardPrompt(board || { id: 'main', name: fallbackName }, setup, lang)
  const leadBase = parent
    ? t('addServiceAgentLeadChild', { name: parent.name })
    : t('addServiceAgentLeadBoard', { name: board?.name || fallbackName })
  return (
    <AgentCard
      art={false}
      title={parent ? t('addServiceAgentChildTitle', { name: parent.name }) : t('addServiceAgentTitle')}
      lead={leadBase + (seen ? '' : t('addServiceAgentSetupNote'))}
      text={text}
    />
  )
}

const ADD_MODE_KEY = 'lgmon-add-service-mode'

export function AddService({
  board,
  parents,
  parent = '',
  close,
  manual = false,
}: {
  board?: { id: string; name: string }
  parents: ParentOption[]
  parent?: string
  close: () => void
  manual?: boolean
}) {
  const [mode, setMode] = useState<'agent' | 'manual'>(() => {
    if (manual) return 'manual'
    try {
      return sessionStorage.getItem(ADD_MODE_KEY) === 'manual' ? 'manual' : 'agent'
    } catch {
      return 'agent'
    }
  })
  const gate = useGate()
  const switchMode = (next: 'agent' | 'manual') => {
    const commit = () => {
      setMode(next)
      try {
        sessionStorage.setItem(ADD_MODE_KEY, next)
      } catch {
        /* Ignore sessionStorage refusal. */
      }
    }
    if (next === 'manual') gate('config', '手动添加服务', commit)
    else commit()
  }
  const target = parents.find((item) => item.id === parent)
  const title = target ? '添加子服务' : '添加服务'
  const switcher = (
    <div className="lm-seg" role="group" aria-label="添加方式">
      <button
        type="button"
        aria-pressed={mode === 'agent'}
        onClick={() => switchMode('agent')}
      >
        <Glyph name="agent" size={14} />
        交给 Agent
      </button>
      <button
        type="button"
        aria-pressed={mode === 'manual'}
        onClick={() => switchMode('manual')}
      >
        <Glyph name="edit" size={14} />
        手动创建
      </button>
    </div>
  )
  if (mode === 'agent')
    return (
      <Dialog
        title={target ? title + ' · 挂在「' + target.name + '」下面' : title}
        close={close}
        action={switcher}
      >
        <AgentAdd board={board} parent={target} />
      </Dialog>
    )
  return (
    <ManualAdd board={board} parents={parents} parent={parent} close={close} switcher={switcher} />
  )
}

function ManualAdd({
  board,
  parents,
  parent,
  close,
  switcher,
}: {
  board?: { id: string; name: string }
  parents: ParentOption[]
  parent: string
  close: () => void
  switcher: ReactNode
}) {
  const { api, guide, refresh } = useApp()
  const toast = useToast()
  const [kind, setKind] = useState<Kind>('port')
  const [query, setQuery] = useState(''),
    [search, setSearch] = useState('')
  const [picked, setPicked] = useState<ExploreItem>()
  const [customTarget, setCustomTarget] = useState('')
  const [url, setUrl] = useState('')
  const [name, setName] = useState(''),
    [named, setNamed] = useState(false)
  const [under, setUnder] = useState(parent)
  const [computer, setComputer] = useState('')
  const [severity, setSeverity] = useState<'critical' | 'warning' | 'info'>('critical')
  const [holdFor, setHoldFor] = useState('1m')
  const [role, setRole] = useState<Role | ''>('')
  const [description, setDescription] = useState('')
  const [entry, setEntry] = useState('')
  const [tagsRaw, setTagsRaw] = useState('')
  const [cmdline, setCmdline] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const spec = kinds.find((item) => item.id === kind)!
  const computers = guide?.collectors || []
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 250)
    return () => clearTimeout(timer)
  }, [query])
  const list = useResource(
    (signal) => {
      if (!spec.explore) return Promise.resolve(undefined)
      const params = new URLSearchParams({ kind: spec.explore, limit: '80' })
      if (search) params.set('q', search)
      if (computer) params.set('collector', computer)
      return api.request<ExploreResult>('/explore?' + params.toString(), { signal })
    },
    [kind, search, computer],
    kind + '|' + search + '|' + computer,
  )
  const choose = (next: Kind) => {
    setKind(next)
    setPicked(undefined)
    setCustomTarget('')
    setQuery('')
    setSearch('')
    setError('')
    if (!named) setName('')
  }
  const pick = (item: ExploreItem) => {
    setPicked(item)
    setCustomTarget('')
    setError('')
    if (!named) setName(item.suggest?.name || item.displayName || item.name)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmedName = name.trim()
    const body: Record<string, unknown> = { name: trimmedName }
    if (board) body.board = board.id
    if (under) body.parent = under
    if (computer) body.collector = computer
    const manualValue = customTarget.trim()
    if (kind === 'url') {
      const cleanedUrl = url.trim()
      if (!/^https?:\/\//i.test(cleanedUrl)) return setError('请输入以 http:// 或 https:// 开头的完整网址')
      body.url = cleanedUrl
    } else if (picked?.suggest) {
      Object.assign(body, { ...picked.suggest, name: trimmedName })
    } else if (manualValue) {
      if (kind === 'port') {
        const cleaned = manualValue.replace(/^:/, '')
        const parsed = Number(cleaned)
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
          return setError('端口号需要是 1 到 65535 之间的整数')
        }
        body.port = parsed
      } else if (kind === 'service') {
        body.service = manualValue
      } else if (kind === 'process') {
        body.process = manualValue
      } else if (kind === 'task') {
        if (!manualValue.startsWith('\\')) return setError('计划任务路径需以 \\ 开头，例如 \\Backup\\Nightly')
        body.task = manualValue
      }
    } else {
      return setError('请从下方列表选择，或在输入框直接填写要监控的对象')
    }
    if (!trimmedName) return setError('给它起个名字，例如“博客网站”')
    if (severity !== 'critical') body.severity = severity
    if (holdFor && holdFor !== '1m') body.for = holdFor
    if (role) body.role = role
    if (description.trim()) body.description = description.trim()
    if (entry.trim()) {
      if (!/^https?:\/\//i.test(entry.trim())) return setError('访问入口须以 http:// 或 https:// 开头')
      body.entry = entry.trim()
    }
    if (kind === 'process' && cmdline.trim()) body.cmdline = cmdline.trim()
    const tags = tagsRaw
      .split(/[,，\s]+/)
      .map((item) => item.trim())
      .filter(Boolean)
    if (tags.length) body.tags = tags
    setBusy(true)
    setError('')
    api
      .request('/monitors', { method: 'POST', body: JSON.stringify(body) })
      .then(() => {
        toast.success(`已添加服务「${trimmedName}」`)
        refresh()
        close()
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : '添加失败'))
      .finally(() => setBusy(false))
  }
  const items = list.value?.items || []
  const customPlaceholder =
    kind === 'port'
      ? '例如 8080（支持尚未启动的端口）'
      : kind === 'service'
        ? '例如 postgresql-x64-16 或 nginx.service'
        : kind === 'task'
          ? '例如 \\Backup\\Nightly'
          : '例如 nginx.exe 或 python'
  return (
    <Dialog
      title={under ? '添加子服务' : '添加服务'}
      close={close}
      action={switcher}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close} type="button">
            取消
          </button>
          <button className="lm-btn primary" form="lm-add-service" disabled={busy}>
            {busy ? '正在添加…' : '添加'}
          </button>
        </>
      }
    >
      <form id="lm-add-service" onSubmit={submit} style={{ display: 'grid', gap: 16 }}>
        <div className="lm-kinds" role="group" aria-label="要监控什么">
          {kinds.map((item) => (
            <button
              type="button"
              key={item.id}
              className="lm-kind"
              aria-pressed={kind === item.id}
              onClick={() => choose(item.id)}
            >
              <Glyph name={item.glyph} size={20} />
              {item.label}
            </button>
          ))}
        </div>
        <p className="lm-muted lm-small" style={{ margin: '-4px 0 0' }}>
          {spec.help}
        </p>
        {computers.length > 1 && spec.explore && (
          <label className="lm-field">
            哪台电脑
            <select
              className="lm-input"
              value={computer}
              onChange={(event) => setComputer(event.target.value)}
            >
              <option value="">自动（只有一台在线时）</option>
              {computers.map((host) => (
                <option key={host.id} value={host.id}>
                  {host.hostname || host.id}
                  {host.online ? '' : '（离线）'}
                </option>
              ))}
            </select>
          </label>
        )}
        {kind === 'url' ? (
          <label className="lm-field">
            网址
            <input
              className="lm-input"
              type="url"
              required
              placeholder="https://example.com/health"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            <label className="lm-field">
              <span>直接输入{spec.label}（可选，程序未启动也能先加）</span>
              <input
                className="lm-input"
                type="text"
                inputMode={kind === 'port' ? 'numeric' : undefined}
                placeholder={customPlaceholder}
                value={customTarget}
                onChange={(event) => {
                  const val = event.target.value
                  setCustomTarget(val)
                  if (val.trim()) setPicked(undefined)
                  if (!named && val.trim()) {
                    setName(kind === 'port' ? '端口 ' + val.trim().replace(/^:/, '') : val.trim())
                  }
                }}
              />
            </label>
            <input
              className="lm-input"
              type="search"
              placeholder={
                '或从运行中的' +
                spec.label +
                '挑选，例如 ' +
                (kind === 'port'
                  ? '3000、node'
                  : kind === 'service'
                    ? 'cloudflared'
                    : kind === 'task'
                      ? 'backup'
                      : 'nginx')
              }
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={'搜索' + spec.label}
            />
            <div className="lm-pick" role="radiogroup" aria-label={spec.label + '列表'}>
              {list.error ? (
                <p className="lm-pick-empty">{list.error}</p>
              ) : !list.value && list.loading ? (
                <p className="lm-pick-empty">正在读取这台电脑上的{spec.label}…</p>
              ) : items.length === 0 ? (
                <p className="lm-pick-empty">{list.value?.notes?.[0] || '没有找到，换个关键词试试'}</p>
              ) : (
                items.map((item) => {
                  const [title, detail] = describe(item)
                  const taken = !!item.monitoredBy
                  const key =
                    item.kind +
                    ':' +
                    (item.task || item.name) +
                    ':' +
                    (item.port || '') +
                    ':' +
                    (item.pid || '')
                  return (
                    <label key={key} aria-disabled={taken || undefined}>
                      <input
                        type="radio"
                        name="pick"
                        disabled={taken}
                        checked={picked === item}
                        onChange={() => pick(item)}
                      />
                      <span className="name">
                        <strong>{title}</strong>
                        <small>{detail}</small>
                      </span>
                      <span className="tag">{taken ? '已监控' : ''}</span>
                    </label>
                  )
                })
              )}
            </div>
            {list.value?.notes?.length && items.length > 0 ? (
              <p className="lm-muted lm-small" style={{ margin: 0 }}>
                {list.value.notes.join(' ')}
              </p>
            ) : null}
          </div>
        )}
        <div className="lm-grid-2">
          <label className="lm-field">
            名字
            <input
              className="lm-input"
              required
              maxLength={80}
              placeholder="例如：博客网站"
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setNamed(true)
              }}
            />
          </label>
          <label className="lm-field">
            挂在哪个服务下面
            <select className="lm-input" value={under} onChange={(event) => setUnder(event.target.value)}>
              <option value="">不挂，作为主服务</option>
              {parents
                .filter((item) => item.depth < 2)
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {'　'.repeat(item.depth) + item.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <details
          style={{
            border: '1px solid var(--line)',
            borderRadius: 10,
            padding: '8px 12px',
            background: 'var(--fill)',
          }}
        >
          <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: 'var(--text-2)' }}>
            高级选项（告警级别、确认时长、角色、标签）
          </summary>
          <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
            <div className="lm-grid-2">
              <label className="lm-field">
                告警级别
                <select
                  className="lm-input"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as 'critical' | 'warning' | 'info')}
                >
                  <option value="critical">严重（critical）</option>
                  <option value="warning">警告（warning）</option>
                  <option value="info">提示（info）</option>
                </select>
              </label>
              <label className="lm-field">
                持续多久才告警
                <select className="lm-input" value={holdFor} onChange={(e) => setHoldFor(e.target.value)}>
                  <option value="1m">1 分钟（默认）</option>
                  <option value="2m">2 分钟</option>
                  <option value="5m">5 分钟</option>
                  <option value="10m">10 分钟</option>
                  <option value="15m">15 分钟</option>
                  <option value="30m">30 分钟</option>
                </select>
              </label>
            </div>
            <div className="lm-grid-2">
              <label className="lm-field">
                服务角色
                <select className="lm-input" value={role} onChange={(e) => setRole(e.target.value as Role | '')}>
                  <option value="">自动推断</option>
                  {(Object.keys(roles) as Role[]).map((id) => (
                    <option key={id} value={id}>
                      {roles[id].name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="lm-field">
                标签（逗号分隔）
                <input
                  className="lm-input"
                  placeholder="例如：prod, core"
                  value={tagsRaw}
                  onChange={(e) => setTagsRaw(e.target.value)}
                />
              </label>
            </div>
            <label className="lm-field">
              访问入口 URL（选填）
              <input
                className="lm-input"
                type="url"
                placeholder="https://app.example.com"
                value={entry}
                onChange={(e) => setEntry(e.target.value)}
              />
            </label>
            {kind === 'process' && (
              <label className="lm-field">
                命令行匹配正则（选填，用于区分同名进程）
                <input
                  className="lm-input"
                  placeholder="例如：server\\.py"
                  value={cmdline}
                  onChange={(e) => setCmdline(e.target.value)}
                />
              </label>
            )}
            <label className="lm-field">
              简介（选填）
              <input
                className="lm-input"
                maxLength={300}
                placeholder="一句话说明这个服务做什么、谁在用"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </div>
        </details>
      </form>
    </Dialog>
  )
}
