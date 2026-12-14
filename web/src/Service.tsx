/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import { AddService } from './AddService'
import { buildCSV, downloadText, safeFilename } from './export'
import { Incidents } from './Incidents'
import { JobSection } from './Job'
import { ServiceRow, monitorHref, parentOptions } from './Board'
import { Glyph, kindGlyph, kindName } from './glyphs'
import { useI18n } from './i18n'
import { APIError } from './api'
import { ago } from './kit'
import { useGate } from './access'
import { AgentCard } from './AgentCard'
import { useAgentSetup } from './agent-setup'
import { Dialog, Menu } from './parts'
import { changePrompt } from './prompts'
import { RoleIcon, roleOf, roles } from './roles'
import { ServiceDoc, ServiceRelations } from './ServiceDocs'
import {
  Beats,
  EntryLink,
  StateBadge,
  LatencyChart,
  dayText,
  healthText,
  ownIssue,
  latencyText,
  percentText,
} from './status'
import { useApp, useResource } from './state'
import { useToast } from './toast'
import { sharedApiPrefix, sharedBoardHref, useMonitorHref, useShared } from './shared'
import { Avatar } from './avatar'
import { PageLoading } from './loading'
import type { MonitorDetail, Role } from './types'

const slotSpan = 15 * 60 * 1000
const daySpan = 24 * 60 * 60 * 1000

function certificateDays(expires: number, now: number) {
  return Math.floor((expires - now) / daySpan)
}

function RemoveService({ detail, close }: { detail: MonitorDetail; close: () => void }) {
  const { api, refresh } = useApp()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const children = detail.children.length
  return (
    <Dialog
      title={'删除「' + detail.monitor.name + '」？'}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            取消
          </button>
          <button
            className="lm-btn danger solid"
            disabled={busy}
            onClick={() => {
              setError('')
              setBusy(true)
              const suffix = children ? '?children=true' : ''
              api
                .request('/monitors/' + encodeURIComponent(detail.monitor.id) + suffix, { method: 'DELETE' })
                .then(() => {
                  refresh()
                  const parent = detail.lineage[detail.lineage.length - 1]
                  window.location.hash = parent
                    ? monitorHref(parent.id)
                    : detail.boards[0]
                      ? '#/boards/' + encodeURIComponent(detail.boards[0].id)
                      : '#/'
                })
                .catch((err: unknown) => setError(err instanceof Error ? err.message : '删除失败'))
                .finally(() => setBusy(false))
            }}
          >
            删除
          </button>
        </>
      }
    >
      <p style={{ margin: 0 }}>
        会同时删除它的告警规则，不会动这台电脑上的程序本身。
        {children > 0 && <strong> 它下面的 {children} 个子服务也会一起删除。</strong>}
      </p>
    </Dialog>
  )
}

/*
 * What a person can change by hand: the name and where it hangs. Changing what is checked or when it alerts
 * goes to the agent, which rebuilds the monitor's checks and rules together.
 */
function EditService({ detail, close }: { detail: MonitorDetail; close: () => void }) {
  const { api, refresh, monitors } = useApp()
  const setup = useAgentSetup()
  const { lang, t } = useI18n()
  const monitor = detail.monitor
  const [name, setName] = useState(monitor.name),
    [parent, setParent] = useState(monitor.parent || ''),
    [description, setDescription] = useState(monitor.description || ''),
    [role, setRole] = useState<Role | ''>(monitor.roleGuessed ? '' : monitor.role || ''),
    [entry, setEntry] = useState(monitor.entryGuessed ? '' : monitor.entry || ''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  // A service cannot hang under itself or anything below it.
  const below = new Set([monitor.id, ...detail.children.map((child) => child.id)])
  const options = monitors.filter((item) => !below.has(item.id))
  return (
    <Dialog
      title="编辑服务"
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            取消
          </button>
          <button className="lm-btn primary" form="lm-edit-service" disabled={busy}>
            {busy ? '正在保存…' : '保存'}
          </button>
        </>
      }
    >
      <form
        id="lm-edit-service"
        style={{ display: 'grid', gap: 14 }}
        onSubmit={(event) => {
          event.preventDefault()
          const trimmed = name.trim()
          if (!trimmed) {
            setError('服务名称不能为空')
            return
          }
          setBusy(true)
          setError('')
          api
            .request('/monitors/' + encodeURIComponent(monitor.id), {
              method: 'PUT',
              body: JSON.stringify({
                name: trimmed,
                parent,
                description: description.trim(),
                role,
                entry: entry.trim(),
              }),
            })
            .then(() => {
              refresh()
              close()
            })
            .catch((err: unknown) => setError(err instanceof Error ? err.message : '保存失败'))
            .finally(() => setBusy(false))
        }}
      >
        <label className="lm-field">
          名字
          <input
            className="lm-input"
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="lm-field">
          说明
          <textarea
            className="lm-input"
            rows={2}
            maxLength={300}
            placeholder="一两句话：它是做什么的、谁在用"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>
        <label className="lm-field">
          访问入口
          <input
            className="lm-input"
            type="url"
            inputMode="url"
            maxLength={500}
            pattern="https?://.+"
            placeholder={
              monitor.entryGuessed && monitor.entry ? '自动：' + monitor.entry : 'https://… 点“打开”去的地址'
            }
            value={entry}
            onChange={(event) => setEntry(event.target.value)}
          />
          <small className="lm-muted">留空时网址服务用它的网址，网页类端口用 http://127.0.0.1:端口。</small>
        </label>
        <label className="lm-field">
          它是什么
          <select
            className="lm-input"
            value={role}
            onChange={(event) => setRole(event.target.value as Role | '')}
          >
            <option value="">
              自动判断（
              {roles[roleOf({ ...monitor, role: monitor.roleGuessed ? monitor.role : undefined })].name}）
            </option>
            {(Object.keys(roles) as Role[]).map((key) => (
              <option key={key} value={key}>
                {roles[key].name}
              </option>
            ))}
          </select>
        </label>
        <label className="lm-field">
          挂在哪个服务下面
          <select className="lm-input" value={parent} onChange={(event) => setParent(event.target.value)}>
            <option value="">不挂，作为主服务</option>
            {options.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      </form>
      <AgentCard
        art={false}
        status={false}
        title={t('serviceEditAgentTitle')}
        lead={t('serviceEditAgentLead')}
        text={changePrompt(monitor, setup, lang)}
      />
    </Dialog>
  )
}

/* The part of an address worth reading on a button: its host and port, or the address itself. */
function entryHost(entry: string) {
  try {
    return new URL(entry).host
  } catch {
    return entry
  }
}

/*
 * One service's page. Inside a shared board (see shared.tsx) it reads the owner's copy through this computer and
 * shows everything the owner sees, without the buttons that change anything.
 */
export function ServicePage({ id }: { id: string }) {
  const { api, pulse, manualRefresh, now, scope: own } = useApp()
  const shared = useShared()
  const href = useMonitorHref()
  // Someone else's service can only be looked at, whatever this page may do with its own services.
  const scope = shared ? 'read' : own
  // Changes on the owner's computer do not reach this page's live feed, so a shared service is read again now and then.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!shared) return
    let stale = false
    const timer = setInterval(() => {
      if (document.hidden) {
        stale = true
        return
      }
      setTick((value) => value + 1)
    }, 10_000)
    const onVisibility = () => {
      if (!document.hidden && stale) {
        stale = false
        setTick((value) => value + 1)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [shared])
  const resource = useResource(
    (signal) =>
      api
        .request<MonitorDetail>(
          (shared ? sharedApiPrefix(shared) : '') + '/monitors/' + encodeURIComponent(id),
          { signal },
        )
        .catch((err: unknown) => {
          // The API's 404 text is written for agents ("call list_monitors"); a person followed a stale link.
          if (err instanceof APIError && err.status === 404 && !shared)
            throw new Error('没有找到这个服务，它可能已经被删除了。')
          throw err
        }),
    [shared ? tick : pulse, manualRefresh],
    (shared?.id || '') + '/' + id,
  )
  const [dialog, setDialog] = useState<'' | 'child' | 'edit' | 'remove'>('')
  const [silencing, setSilencing] = useState(false)
  const [slaTarget, setSlaTarget] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('lgmon-sla-target'))
      return saved === 99 || saved === 99.95 ? saved : 99.9
    } catch {
      return 99.9
    }
  })
  const pickSla = (next: number) => {
    setSlaTarget(next)
    try {
      localStorage.setItem('lgmon-sla-target', String(next))
    } catch {
      /* Ignore storage refusal. */
    }
  }
  const gate = useGate()
  const toast = useToast()
  const detail = resource.value
  const latencyStats = useMemo(() => {
    const pts = detail?.latency || []
    if (!pts.length) return null
    const sorted = pts.map((p) => p.ms).sort((a, b) => a - b)
    const pctAt = (p: number) =>
      sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]
    const avg = sorted.reduce((sum, v) => sum + v, 0) / sorted.length
    return {
      min: sorted[0],
      p50: pctAt(50),
      p95: pctAt(95),
      p99: pctAt(99),
      max: sorted[sorted.length - 1],
      avg,
      count: sorted.length,
    }
  }, [detail?.latency])
  if (!detail)
    return (
      <div className="lm-page">
        {resource.error ? (
          <div className="lm-note" data-tone="down">
            {resource.error}
            <button type="button" className="lm-btn small" onClick={resource.reload}>
              重试
            </button>
            <a className="lm-btn small" href={shared ? sharedBoardHref(shared) : '#/'}>
              回到面板
            </a>
          </div>
        ) : (
          <PageLoading label="正在读取服务…" />
        )}
      </div>
    )
  const monitor = detail.monitor
  const overall = monitor.state
  const issue = ownIssue(monitor)
  const current = now()
  const hosts = monitor.hosts
  const reasons = hosts.filter((host) => host.reason)
  const probed = detail.latency.length > 0 || detail.latencyNow != null
  const lastCheck = Math.max(0, ...hosts.map((host) => host.ts))
  const tiles: { label: string; value: string; tone?: string }[] = []
  if (probed) {
    tiles.push({ label: '当前响应', value: latencyText(detail.latencyNow) })
    tiles.push({ label: '平均响应（24 小时）', value: latencyText(detail.latencyAvg) })
  }
  tiles.push({ label: '可用率（24 小时）', value: percentText(detail.uptime24h) })
  tiles.push({ label: '可用率（7 天）', value: percentText(detail.uptime7d) })
  tiles.push({ label: '可用率（30 天）', value: percentText(detail.uptime30d) })
  if (detail.certExpiresAt) {
    const days = certificateDays(detail.certExpiresAt, current)
    tiles.push({ label: '证书剩余', value: days + ' 天', tone: days < 14 ? 'down' : undefined })
  }
  if (!probed) tiles.push({ label: '最近检查', value: lastCheck ? ago(lastCheck, current) : '—' })
  const days = detail.days
  const effectiveSlotSpan =
    detail.slots.length >= 2 && detail.slots[1].from > detail.slots[0].from
      ? detail.slots[1].from - detail.slots[0].from
      : slotSpan
  const hasExactSlots = detail.slots.some((slot) => slot.segments?.some((segment) => !segment.summary))
  const legacySummarySlots =
    !hasExactSlots && detail.slots.some((slot) => slot.segments?.some((segment) => segment.summary))
  return (
    <div className="lm-page">
      <nav className="lm-crumbs" aria-label="位置">
        {shared ? (
          <a href={sharedBoardHref(shared)} className="lm-crumb-owner">
            <Avatar value={shared.ownerAvatar} seed={shared.ownerName} size={18} />
            {shared.ownerName} 的「{shared.boardName}」
          </a>
        ) : detail.boards[0] ? (
          <a href={'#/boards/' + encodeURIComponent(detail.boards[0].id)}>{detail.boards[0].name}</a>
        ) : (
          <a href="#/">面板</a>
        )}
        {detail.lineage.map((parent) => (
          <span key={parent.id} style={{ display: 'contents' }}>
            <Glyph name="chevron" size={12} />
            <a href={href(parent.id)}>{parent.name}</a>
          </span>
        ))}
        <Glyph name="chevron" size={12} />
        <span>{monitor.name}</span>
      </nav>
      <header className="lm-svc-head">
        <div style={{ minWidth: 0 }}>
          <div className="lm-svc-title">
            <RoleIcon role={roleOf(monitor)} size={34} />
            <h1 className="lm-title">{monitor.name}</h1>
            <StateBadge state={overall} />
          </div>
          {monitor.description ? (
            <p className="lm-svc-desc">{monitor.description}</p>
          ) : (
            scope !== 'read' && (
              <button
                className="lm-svc-desc-add"
                onClick={() => gate('config', '编辑服务', () => setDialog('edit'))}
              >
                <Glyph name="plus" size={14} />
                加一句说明，让别人知道它是做什么的
              </button>
            )
          )}
          <p className="watch">
            <span>
              <Glyph name={kindGlyph[monitor.kind] || 'other'} size={15} />
              {monitor.watching.join(' · ') || kindName[monitor.kind]}
            </span>
            {hosts.length > 0 && (
              <span>
                <Glyph name="computer" size={15} />
                {hosts.map((host) => host.hostname || host.collectorId).join('、')}
              </span>
            )}
            {lastCheck > 0 && <span>{ago(lastCheck, current)}检查</span>}
          </p>
        </div>
        <div className="lm-actions">
          {monitor.entry ? (
            <EntryLink href={monitor.entry} name={monitor.name} label={'打开 ' + entryHost(monitor.entry)} />
          ) : (
            (monitor.kind === 'url' || monitor.kind === 'port') &&
            scope !== 'read' && (
              <button
                className="lm-btn"
                onClick={() => gate('config', '添加访问入口', () => setDialog('edit'))}
              >
                <Glyph name="external" size={16} />
                添加访问入口
              </button>
            )
          )}
          {shared ? (
            <span
              className="lm-badge"
              title={shared.badgeTitle || '这是 ' + shared.ownerName + ' 共享给你的服务，只能查看'}
            >
              <Glyph name="eye" size={14} />
              {shared.badgeLabel || '只读'}
            </span>
          ) : (
            <>
              <button className="lm-btn" onClick={() => setDialog('child')}>
                <Glyph name="plus" size={16} />
                添加子服务
              </button>
              <Menu>
                <button
                  disabled={silencing}
                  onClick={() =>
                    gate('config', '静音 1 小时', () => {
                      setSilencing(true)
                      void api
                        .request('/silences', {
                          method: 'POST',
                          body: JSON.stringify({
                            target: monitor.id,
                            for: '1h',
                            reason: `服务详情快捷静音：${monitor.name}`,
                          }),
                        })
                        .then(() => {
                          toast.success(`已静音「${monitor.name}」1 小时`, '期间状态继续记录，不发送通知')
                        })
                        .catch((err: unknown) =>
                          toast.error('设置静音失败', err instanceof Error ? err.message : undefined),
                        )
                        .finally(() => setSilencing(false))
                    })
                  }
                >
                  <Glyph name="bellOff" size={16} />
                  静音 1 小时
                </button>
                <button
                  onClick={() => {
                    const csv = detail.latency.length
                      ? buildCSV(
                          ['时间戳(ISO)', '响应耗时(ms)'],
                          detail.latency.map((p) => [new Date(p.ts).toISOString(), p.ms]),
                        )
                      : buildCSV(
                          ['日期', '状态', '可用率(%)'],
                          detail.days.map((d) => [new Date(d.from).toISOString().slice(0, 10), d.state, d.uptime ?? '']),
                        )
                    downloadText(safeFilename(monitor.name, 'csv'), csv, 'text/csv;charset=utf-8')
                    toast.success('已导出服务历史 CSV')
                  }}
                >
                  <Glyph name="download" size={16} />
                  导出 CSV
                </button>
                <button onClick={() => gate('config', '编辑服务', () => setDialog('edit'))}>
                  <Glyph name="edit" size={16} />
                  编辑
                </button>
                <button
                  className="danger"
                  onClick={() => gate('config', '删除服务', () => setDialog('remove'))}
                >
                  <Glyph name="trash" size={16} />
                  删除
                </button>
              </Menu>
            </>
          )}
        </div>
      </header>

      {monitor.kind === 'job' ? (
        shared && !shared.supportsJobs ? (
          <p className="lm-note">批处理任务每天的运行明细只在 {shared.ownerName} 的电脑上查看。</p>
        ) : (
          <JobSection monitor={monitor} />
        )
      ) : (
        <>
          <section className="lm-section" aria-label="最近 24 小时">
            <header>
              <h2 className="lm-h2">最近 24 小时</h2>
              <small>
                {legacySummarySlots
                  ? `每格 ${Math.round(effectiveSlotSpan / 60000)} 分钟，旧设备仅上传时段摘要`
                  : '每格 15 分钟，异常按时点标记'}
              </small>
            </header>
            <Beats
              slots={detail.slots.map((slot) => ({ ...slot, span: effectiveSlotSpan }))}
              size="large"
              label="最近 24 小时状态"
              liveState={overall}
            />
            <div className="lm-axis">
              <span>24 小时前</span>
              <span>现在</span>
            </div>
            <p className="lm-muted lm-small">
              {legacySummarySlots
                ? '实时异常时最后一格全红；斜纹格仅表示该时段曾有异常，未保留精确起止时间。'
                : '实时异常时最后一格全红；恢复后仅标记持续满 1 分钟的异常，悬停查看真实时间。'}
            </p>
            {detail.historyNotice && <p className="lm-muted lm-small">{detail.historyNotice}</p>}
            {issue && (
              <p className="lm-reason" data-state="down">
                {issue}
              </p>
            )}
            {reasons.map((host) => (
              <p className="lm-reason" data-state={host.state} key={host.collectorId}>
                {hosts.length > 1 && <strong>{host.hostname || host.collectorId}：</strong>}
                {healthText[host.state] || host.state} · {host.reason}
              </p>
            ))}
          </section>

          <dl className="lm-stats" style={{ marginTop: 16, '--tiles': tiles.length } as CSSProperties}>
            {tiles.map((tile) => (
              <div className="lm-stat" key={tile.label} data-tone={tile.tone}>
                <dt>{tile.label}</dt>
                <dd>{tile.value}</dd>
              </div>
            ))}
          </dl>

          <section className="lm-section" aria-label="最近 30 天">
            <header>
              <h2 className="lm-h2">最近 30 天</h2>
              <small>每天一格，异常按时点标记</small>
            </header>
            <Beats
              slots={days.map((day) => ({ ...day, span: daySpan }))}
              size="day"
              label="最近 30 天状态"
              liveState={overall}
            />
            {days.some(
              (day) =>
                (day.uptime != null && !day.segments?.length) ||
                day.segments?.some((segment) => segment.summary),
            ) && <p className="lm-muted lm-small">旧日期仅有汇总时显示正常占比，精确异常时点未保留。</p>}
            <div className="lm-axis">
              <span>{days[0] ? dayText(days[0].from) : ''}</span>
              <span>今天</span>
            </div>
            {(() => {
              const actual = detail.uptime30d ?? detail.uptime24h
              const use30 = detail.uptime30d != null
              const totalMins = use30 ? 30 * 24 * 60 : 24 * 60
              const budgetMins = totalMins * ((100 - slaTarget) / 100)
              const usedMins = actual == null ? 0 : Math.max(0, totalMins * ((100 - actual) / 100))
              const remainPct =
                actual == null ? 100 : Math.max(0, Math.min(100, ((budgetMins - usedMins) / budgetMins) * 100))
              const tone =
                actual == null ? 'none' : actual >= slaTarget ? (remainPct < 30 ? 'warn' : 'up') : 'down'
              const fmtM = (m: number) =>
                m < 1 ? `${Math.round(m * 60)} 秒` : m < 60 ? `${m.toFixed(1)} 分钟` : `${(m / 60).toFixed(1)} 小时`
              return (
                <div className="lm-svc-sla" data-tone={tone}>
                  <div className="lm-svc-sla-head">
                    <span>
                      <strong>SLA 错误预算</strong>
                      <small>
                        {use30 ? '30 天' : '24 小时'} · 允许停机 {fmtM(budgetMins)} · 已消耗{' '}
                        {actual == null ? '—' : fmtM(usedMins)}
                      </small>
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="lm-sla-pill" data-tone={tone}>
                        {actual == null
                          ? '待统计'
                          : tone === 'down'
                            ? '已超支'
                            : `剩余 ${remainPct.toFixed(0)}%`}
                      </span>
                      <div className="lm-seg" role="group" aria-label="SLA 目标">
                        {[99, 99.9, 99.95].map((goal) => (
                          <button
                            key={goal}
                            type="button"
                            aria-pressed={slaTarget === goal}
                            onClick={() => pickSla(goal)}
                          >
                            {goal}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="lm-sla-bar" data-tone={tone}>
                    <i style={{ width: remainPct + '%' }} />
                  </div>
                </div>
              )
            })()}
          </section>

          {probed && (
            <section className="lm-section" aria-label="响应时间">
              <header>
                <h2 className="lm-h2">响应时间</h2>
                <small>
                  最近 24 小时，成功探测的平均耗时{latencyStats ? `（${latencyStats.count} 个采样点）` : ''}
                </small>
              </header>
              {latencyStats && (
                <dl className="lm-lat-strip" aria-label="延迟分位统计">
                  <div>
                    <dt>最小</dt>
                    <dd>{latencyText(latencyStats.min)}</dd>
                  </div>
                  <div>
                    <dt>P50</dt>
                    <dd>{latencyText(latencyStats.p50)}</dd>
                  </div>
                  <div>
                    <dt>平均</dt>
                    <dd>{latencyText(latencyStats.avg)}</dd>
                  </div>
                  <div>
                    <dt>P95</dt>
                    <dd>{latencyText(latencyStats.p95)}</dd>
                  </div>
                  <div>
                    <dt>P99</dt>
                    <dd>{latencyText(latencyStats.p99)}</dd>
                  </div>
                  <div>
                    <dt>最大</dt>
                    <dd>{latencyText(latencyStats.max)}</dd>
                  </div>
                </dl>
              )}
              <LatencyChart points={detail.latency} from={current - 24 * 3600 * 1000} to={current} />
            </section>
          )}
        </>
      )}

      {detail.children.length > 0 && (
        <section className="lm-section" aria-label="子服务" style={{ padding: 0, overflow: 'hidden' }}>
          <header style={{ padding: '16px 20px 0', marginBottom: 10 }}>
            <h2 className="lm-h2">子服务</h2>
            <small>各项显示自身的探测结果</small>
          </header>
          <div
            className="lm-list"
            role="list"
            style={{ border: 0, borderRadius: 0, borderTop: '1px solid var(--line)' }}
          >
            {detail.children.map((child, index) => {
              const depth = Math.max(0, (child.depth || 1) - 1)
              const runs = (level: number) => {
                for (const next of detail.children.slice(index + 1)) {
                  const at = Math.max(0, (next.depth || 1) - 1)
                  if (at < level) return false
                  if (at === level) return true
                }
                return false
              }
              return (
                <ServiceRow
                  key={child.id}
                  item={child}
                  depth={depth}
                  guides={depth > 0 ? Array.from({ length: depth - 1 }, (_, level) => runs(level + 1)) : []}
                  last={depth > 0 ? !runs(depth) : false}
                />
              )
            })}
          </div>
        </section>
      )}

      <ServiceRelations detail={detail} />

      {monitor.kind !== 'job' && <Incidents detail={detail} />}

      <ServiceDoc monitor={monitor} />

      {monitor.kind !== 'job' && (
        <section className="lm-section" aria-label="告警规则">
          <header>
            <h2 className="lm-h2">什么时候告警</h2>
            <small>异常持续满 1 分钟才通知，避免一闪而过的波动打扰你</small>
          </header>
          {detail.rules.length ? (
            <ul className="lm-rules">
              {detail.rules.map((rule) => (
                <li key={rule.id}>
                  <span>{rule.text}</span>
                  <small>通知：{rule.notify.join('、') || '没有通知渠道'}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="lm-muted lm-small" style={{ margin: 0 }}>
              没有告警规则，只记录状态。
            </p>
          )}
        </section>
      )}

      {dialog === 'child' && (
        <AddService
          board={detail.boards[0]}
          parents={[
            { id: monitor.id, name: monitor.name, depth: detail.lineage.length },
            ...parentOptions(detail.children).map((item) => ({
              ...item,
              depth: item.depth + detail.lineage.length,
            })),
          ]}
          parent={monitor.id}
          close={() => setDialog('')}
        />
      )}
      {dialog === 'edit' && <EditService detail={detail} close={() => setDialog('')} />}
      {dialog === 'remove' && <RemoveService detail={detail} close={() => setDialog('')} />}
    </div>
  )
}
