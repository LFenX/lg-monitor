/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useRef, useState } from 'react'
import { useGate } from './access'
import { BohemiaMark } from './bohemia'
import { Glyph } from './glyphs'
import { CopyBox } from './kit'
import { KnowledgeSettings } from './assistant-library'
import {
  getBuiltinPhraseStats,
  parseCustomPhrasesText,
  pickWorkingPhrase,
  updatePhrasePrefs,
  usePhrasePrefs,
} from './assistant-phrases'
import type { PhraseStyle } from './assistant-phrases'
import { useApp, useResource } from './state'
import type { AssistantModelInfo, AssistantStatus } from './types'
import './assistant.css'

/*
 * 波西米亚 Settings:
 *   1. Local Codex CLI (primary engine) — paste prompt to local Codex or 1-click auto-detect;
 *      pick model, reasoning effort, sandbox, approval policy, and optional advanced paths/proxy.
 *   2. Alibaba Bailian (strictly optional) — vector embedding + rerank for semantic doc search;
 *      built-in keyword search works out of the box when omitted.
 */

function State({ ready, text }: { ready: boolean; text: string }) {
  return (
    <span className="set-chip" data-tone={ready ? 'up' : undefined}>
      {text}
    </span>
  )
}

function WorkspaceBehaviorCard() {
  const phrasePrefs = usePhrasePrefs()
  const stats = useMemo(() => getBuiltinPhraseStats(), [])
  const [placement, setPlacement] = useState<'dock' | 'panel'>(() => {
    try {
      return localStorage.getItem('lgmon-assistant-placement') === 'panel' ? 'panel' : 'dock'
    } catch {
      return 'dock'
    }
  })
  const [customDraft, setCustomDraft] = useState(() => phrasePrefs.customPhrases.join('\n'))
  const [savedNotice, setSavedNotice] = useState('')
  const [preview, setPreview] = useState(() =>
    pickWorkingPhrase({ question: '看看当前面板的状态' }, { prefs: phrasePrefs }),
  )

  useEffect(() => {
    setPreview(pickWorkingPhrase({ question: '看看当前面板的状态' }, { prefs: phrasePrefs }))
  }, [phrasePrefs])

  const changePlacement = (next: 'dock' | 'panel') => {
    setPlacement(next)
    try {
      localStorage.setItem('lgmon-assistant-placement', next)
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new Event('lgmon-assistant-placement'))
  }

  const changeStyle = (style: PhraseStyle) => {
    const next = updatePhrasePrefs({ style })
    setPreview(
      pickWorkingPhrase(
        { question: style === 'serious' ? '为什么服务 503 异常？' : '看看当前面板状态' },
        { prefs: next },
      ),
    )
  }

  const saveCustom = () => {
    const parsed = parseCustomPhrasesText(customDraft)
    const next = updatePhrasePrefs({ customPhrases: parsed })
    setCustomDraft(next.customPhrases.join('\n'))
    setSavedNotice(
      next.customPhrases.length > 0
        ? `已保存 ${next.customPhrases.length} 条自定义工作提示语`
        : '已清空自定义提示语，将使用内置语料',
    )
    window.setTimeout(() => setSavedNotice(''), 2600)
  }

  const toneTag =
    preview.tone === 'custom'
      ? '自定义'
      : preview.tone === 'serious'
        ? '专业严肃'
        : preview.tone === 'edit'
          ? '页面编排'
          : preview.tone === 'remote'
            ? '远端调度'
            : '幽默风趣'

  return (
    <div className="set-card set-model" aria-label="波西米亚交互与工作提示语">
      <div className="set-row set-row-head">
        <span className="set-row-t">
          <b>窗口位置与工作提示语</b>
          <small>
            内置 {stats.total.toLocaleString()} 条 lgmon 专属语料，思考时按排障、巡检、页面优化、远端调度自动切换口吻，也支持完全自定义
          </small>
        </span>
        <span className="set-chip" data-tone="up">
          {placement === 'dock' ? '右侧分栏' : '浮窗模式'}
        </span>
      </div>

      <div className="lm-field">
        <span>默认打开位置</span>
        <div className="lm-seg" role="group" aria-label="波西米亚默认打开位置">
          <button
            type="button"
            aria-pressed={placement === 'dock'}
            onClick={() => changePlacement('dock')}
          >
            右侧分栏（推荐）
          </button>
          <button
            type="button"
            aria-pressed={placement === 'panel'}
            onClick={() => changePlacement('panel')}
          >
            悬浮窗
          </button>
        </div>
      </div>

      <div className="lm-field">
        <span>工作中提示语风格</span>
        <div className="lm-seg" role="group" aria-label="工作中提示语风格">
          {(
            [
              ['auto', '智能切换'],
              ['witty', '幽默风趣'],
              ['serious', '专业严肃'],
              ['custom', '自定义'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={phrasePrefs.style === id}
              onClick={() => changeStyle(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="ai-set-phrase-preview" aria-live="polite">
          <i className="ai-ca-pulse" aria-hidden="true" />
          <span className="ai-set-phrase-preview-text">{preview.text}</span>
          <span className="ai-set-phrase-tag">{toneTag}</span>
          <button
            type="button"
            className="set-btn"
            onClick={() =>
              setPreview((prev) =>
                pickWorkingPhrase(
                  {
                    question:
                      phrasePrefs.style === 'serious'
                        ? '为什么服务异常告警？'
                        : Math.random() < 0.25
                          ? '帮我优化当前面板结构'
                          : '巡检一下这台机器',
                  },
                  { prefs: phrasePrefs, exclude: prev.text },
                ),
              )
            }
          >
            换一句
          </button>
        </div>
      </div>

      <div className="lm-field">
        <label htmlFor="ai-set-custom-phrases">
          自定义工作提示语（每行一句，最多 200 条；在“自定义”或“智能切换”下生效）
        </label>
        <textarea
          id="ai-set-custom-phrases"
          className="ai-set-phrase-ta"
          rows={4}
          value={customDraft}
          onChange={(event) => setCustomDraft(event.target.value)}
          placeholder={
            '例如：\n正在给本机 27444 端口端一杯手冲咖啡…\n正在核对监控探针与进程心跳…\n正在替你盯紧每一颗状态绿灯…'
          }
        />
        <div className="ai-set-phrase-foot">
          <label className="ai-set-phrase-mix">
            <input
              type="checkbox"
              checked={phrasePrefs.mixWithBuiltin}
              onChange={(event) => updatePhrasePrefs({ mixWithBuiltin: event.target.checked })}
            />
            <span>自定义模式下也混排内置 {stats.total.toLocaleString()} 条场景语料</span>
          </label>
          <button type="button" className="set-btn primary" onClick={saveCustom}>
            保存提示语
          </button>
        </div>
        {savedNotice && (
          <p className="lm-ai-ok" role="status">
            {savedNotice}
          </p>
        )}
      </div>
    </div>
  )
}

export function AssistantSettings({ open }: { open: () => void }) {
  const { api } = useApp()
  const gate = useGate()
  const status = useResource((signal) => api.request<AssistantStatus>('/assistant', { signal }), [api])
  const value = status.value && status.value.codex ? status.value : undefined

  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const [sandbox, setSandbox] = useState<'read-only' | 'workspace-write' | 'danger-full-access'>('workspace-write')
  const [approval, setApproval] = useState<'on-request' | 'untrusted' | 'never'>('on-request')
  const [codexPath, setCodexPath] = useState('')
  const [codexHome, setCodexHome] = useState('')
  const [workDir, setWorkDir] = useState('')
  const [proxy, setProxy] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)
  const [copiedPrompt, setCopiedPrompt] = useState(false)

  // Optional Bailian vector search state
  const [dashscopeKey, setDashscopeKey] = useState('')
  const [region, setRegion] = useState<'beijing' | 'singapore'>('beijing')
  const [embedding, setEmbedding] = useState('')
  const [rerank, setRerank] = useState('')
  const [showBL, setShowBL] = useState(false)
  const [modelsShown, setModelsShown] = useState(false)

  const [busy, setBusy] = useState<'' | 'detect' | 'codex' | 'disconnect' | 'dashscope' | 'clear_bl'>('')
  const [result, setResult] = useState<{ part: 'codex' | 'dashscope'; ok: boolean; text: string } | null>(null)

  const filled = useRef(false)
  useEffect(() => {
    if (!value || filled.current) return
    filled.current = true
    setModel(value.model || '')
    setEffort(value.codex.reasoningEffort || '')
    setSandbox(value.codex.sandbox || 'workspace-write')
    setApproval(value.codex.approvalPolicy || 'on-request')
    setCodexPath(value.codex.path || '')
    setCodexHome(value.codex.codexHome || '')
    setWorkDir(value.codex.workDir || '')
    setProxy(value.codex.proxy || '')
    setRegion(value.region || 'beijing')
    setEmbedding(value.embeddingModel || '')
    setRerank(value.rerankModel || '')
  }, [value])

  // Auto-poll while not yet connected so pasting the prompt to local Codex updates settings automatically.
  useEffect(() => {
    if (!value || value.configured) return
    const timer = window.setInterval(() => status.reload(), 3000)
    return () => window.clearInterval(timer)
  }, [value?.configured, status.reload])

  const runCodexAction = (
    kind: 'detect' | 'codex' | 'disconnect',
    body: Record<string, unknown>,
    successText: (next: AssistantStatus) => string,
  ) =>
    gate('config', '配置波西米亚', () => {
      setBusy(kind)
      setResult(null)
      api
        .request<AssistantStatus>('/assistant', { method: 'PUT', body: JSON.stringify(body) })
        .then((next) => {
          setResult({ part: 'codex', ok: true, text: successText(next) })
          setModel(next.model || '')
          setEffort(next.codex.reasoningEffort || '')
          setSandbox(next.codex.sandbox || 'workspace-write')
          setApproval(next.codex.approvalPolicy || 'on-request')
          setCodexPath(next.codex.path || '')
          setCodexHome(next.codex.codexHome || '')
          setWorkDir(next.codex.workDir || '')
          setProxy(next.codex.proxy || '')
          status.reload()
        })
        .catch((err: unknown) =>
          setResult({ part: 'codex', ok: false, text: err instanceof Error ? err.message : '保存失败' }),
        )
        .finally(() => setBusy(''))
    })

  const saveBailian = () =>
    gate('config', '配置百炼向量模型（选配）', () => {
      const body: Record<string, unknown> = {
        region,
        embeddingModel: embedding.trim(),
        rerankModel: rerank.trim(),
      }
      if (dashscopeKey.trim()) body.dashscopeKey = dashscopeKey.trim()
      setBusy('dashscope')
      setResult(null)
      api
        .request<AssistantStatus>('/assistant', { method: 'PUT', body: JSON.stringify(body) })
        .then(() => {
          setDashscopeKey('')
          setResult({ part: 'dashscope', ok: true, text: '已连通阿里云百炼 · 向量语义检索与 Rerank 已启用' })
          status.reload()
        })
        .catch((err: unknown) =>
          setResult({ part: 'dashscope', ok: false, text: err instanceof Error ? err.message : '百炼验证失败' }),
        )
        .finally(() => setBusy(''))
    })

  const clearBailian = () =>
    gate('config', '清除百炼密钥', () => {
      setBusy('clear_bl')
      setResult(null)
      api
        .request<AssistantStatus>('/assistant', {
          method: 'PUT',
          body: JSON.stringify({ action: 'clear_dashscope' }),
        })
        .then(() => {
          setDashscopeKey('')
          setResult({ part: 'dashscope', ok: true, text: '已清除百炼密钥，已切回内置关键词检索' })
          status.reload()
        })
        .catch((err: unknown) =>
          setResult({ part: 'dashscope', ok: false, text: err instanceof Error ? err.message : '清除失败' }),
        )
        .finally(() => setBusy(''))
    })

  if (!value) {
    return (
      <p className="lm-muted lm-small">
        {status.error ||
          (status.value ? '这个监控器版本还不支持本机 Codex 版波西米亚，请升级后再配置。' : '正在读取波西米亚的设置…')}
      </p>
    )
  }

  const codex = value.codex
  const catalog: AssistantModelInfo[] = value.modelCatalog?.length
    ? value.modelCatalog
    : (value.models || []).map((id) => ({ id, displayName: id }))
  const activeInfo = catalog.find((m) => m.id === model)
  const effortChoices = activeInfo?.efforts?.length ? activeInfo.efforts : ['low', 'medium', 'high', 'xhigh']

  const copyPrompt = () => {
    void navigator.clipboard?.writeText(codex.connectPrompt || '').then(() => {
      setCopiedPrompt(true)
      setTimeout(() => setCopiedPrompt(false), 3000)
    })
  }

  return (
    <>
      <div className="set-card ai-set-hero" data-ready={value.configured || undefined}>
        <div className="ai-set-hero-main">
          <BohemiaMark size={34} />
          <div className="ai-set-hero-copy">
            <b>
              {value.configured
                ? `波西米亚已接入本机 Codex CLI${codex.version ? ' v' + codex.version : ''}`
                : '将提示词粘贴给本机 Codex，即可一键接入波西米亚'}
            </b>
            <small>
              {value.configured
                ? `${codex.account ? codex.account + ' · ' : ''}模型 ${value.model || 'Codex 默认'} · ${
                    value.dashscopeKey
                      ? `已开启百炼语义检索${value.docs > 0 ? `（${value.docs} 段说明）` : ''}`
                      : '当前使用内置关键词检索（百炼为选配）'
                  }`
                : '直接复用本机 Codex 账号与完整本机进程访问能力，无需配置 DeepSeek API Key；百炼向量模型为选配项。'}
            </small>
          </div>
        </div>
        <div className="ai-set-hero-acts">
          <a className={'set-btn' + (value.configured ? ' primary' : '')} href="#/assistant">
            <Glyph name="sidebar" size={14} />
            页面模式对话
          </a>
          <button type="button" className="set-btn" onClick={open}>
            打开浮窗
          </button>
        </div>
      </div>

      {/* Primary Card: Local Codex CLI */}
      <div className="set-card set-model" aria-label="本机 Codex CLI">
        <div className="set-row set-row-head">
          <span className="set-row-t">
            <b>
              本机 Codex CLI <em className="ai-qs-tag is-req">核心引擎</em>
            </b>
            <small>
              通过本机 <code>codex app-server</code> 直接驱动，支持实时进程查看、终端命令、文件改动与 lgmon 交互卡片
            </small>
          </span>
          <State
            ready={value.configured}
            text={
              value.configured
                ? `已连通${codex.version ? ' v' + codex.version : ''}`
                : codex.installed
                  ? '已检测到 · 待接入'
                  : '未接入'
            }
          />
        </div>

        <div className="ai-set-codex-box">
          <div className="ai-set-codex-bar">
            <button type="button" className="set-btn primary" onClick={copyPrompt}>
              <Glyph name={copiedPrompt ? 'check' : 'copy'} size={14} />
              <span>
                {copiedPrompt ? '已复制提示词，去本机 Codex 粘贴即可' : '复制接入提示词，粘贴给本机 Codex'}
              </span>
            </button>
            <button
              type="button"
              className="set-btn"
              disabled={busy !== ''}
              onClick={() =>
                runCodexAction(
                  'detect',
                  { action: 'auto_detect' },
                  (next) =>
                    `已自动探测并连通本机 Codex CLI${next.codex.version ? ' v' + next.codex.version : ''}${
                      next.codex.account ? ' · ' + next.codex.account : ''
                    }`,
                )
              }
            >
              <Glyph name="bolt" size={14} />
              <span>{busy === 'detect' ? '正在探测本机 Codex…' : '一键自动检测并接入'}</span>
            </button>
            <button
              type="button"
              className="ai-codex-peek"
              aria-expanded={showPrompt}
              onClick={() => setShowPrompt((v) => !v)}
            >
              {showPrompt ? '收起提示词' : '预览提示词'}
            </button>
          </div>
          {showPrompt && <pre className="ai-codex-prompt-box">{codex.connectPrompt}</pre>}
          {(codex.path || codex.account || codex.problem) && (
            <div className="ai-set-codex-facts">
              {codex.account && (
                <span>
                  账号：<b>{codex.account}</b>
                </span>
              )}
              {codex.path && (
                <span title={codex.path}>
                  程序：<code>{codex.path}</code>
                </span>
              )}
              {!value.configured && codex.problem && <span className="lm-error">{codex.problem}</span>}
            </div>
          )}
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            runCodexAction(
              'codex',
              {
                connected: true,
                model: model.trim(),
                reasoningEffort: effort.trim(),
                sandbox,
                approvalPolicy: approval,
                codexPath: codexPath.trim(),
                codexHome: codexHome.trim(),
                workDir: workDir.trim(),
                proxy: proxy.trim(),
              },
              (next) =>
                `已验证并保存 Codex 配置 · 模型 ${next.model || 'Codex 默认'} · 权限 ${next.codex.sandbox}`,
            )
          }}
        >
          <label className="lm-field">
            默认模型
            <select className="lm-input" value={model} onChange={(event) => setModel(event.target.value)}>
              <option value="">跟随本机 Codex 默认模型</option>
              {catalog.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.displayName && item.displayName !== item.id
                    ? `${item.displayName} (${item.id})`
                    : item.id}
                </option>
              ))}
              {model && !catalog.some((m) => m.id === model) && <option value={model}>{model}</option>}
            </select>
          </label>

          <div className="lm-field ai-set-field-full">
            <span>推理强度（Reasoning Effort）</span>
            <div className="ai-set-pills" role="group" aria-label="推理强度">
              <button type="button" aria-pressed={effort === ''} onClick={() => setEffort('')}>
                默认
              </button>
              {effortChoices.map((eff) => (
                <button key={eff} type="button" aria-pressed={effort === eff} onClick={() => setEffort(eff)}>
                  {eff}
                </button>
              ))}
            </div>
          </div>

          <div className="lm-field ai-set-field-full">
            <span>本机执行权限（Sandbox）</span>
            <div className="ai-set-pills" role="group" aria-label="本机执行权限">
              <button
                type="button"
                aria-pressed={sandbox === 'read-only'}
                onClick={() => setSandbox('read-only')}
              >
                只读查看
              </button>
              <button
                type="button"
                aria-pressed={sandbox === 'workspace-write'}
                onClick={() => setSandbox('workspace-write')}
              >
                协作读写（推荐）
              </button>
              <button
                type="button"
                aria-pressed={sandbox === 'danger-full-access'}
                onClick={() => setSandbox('danger-full-access')}
              >
                完全权限
              </button>
            </div>
          </div>

          <div className="lm-field ai-set-field-full">
            <span>敏感命令确认策略（Approval）</span>
            <div className="ai-set-pills" role="group" aria-label="敏感命令确认策略">
              <button
                type="button"
                aria-pressed={approval === 'on-request'}
                onClick={() => setApproval('on-request')}
              >
                按需确认（推荐）
              </button>
              <button
                type="button"
                aria-pressed={approval === 'untrusted'}
                onClick={() => setApproval('untrusted')}
              >
                非只读均确认
              </button>
              <button
                type="button"
                aria-pressed={approval === 'never'}
                onClick={() => setApproval('never')}
              >
                自动放行
              </button>
            </div>
          </div>

          <button
            type="button"
            className="set-fold-link"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((v) => !v)}
          >
            <span>{showAdvanced ? '收起高级路径与代理设置' : '高级路径与代理设置（一般自动探测即可）'}</span>
            <Glyph name="chevron" size={13} className="set-fold-chev" />
          </button>

          {showAdvanced && (
            <div className="set-model-extra">
              <label className="lm-field">
                Codex 可执行文件路径（留空自动探测）
                <input
                  className="lm-input"
                  value={codexPath}
                  onChange={(event) => setCodexPath(event.target.value)}
                  placeholder="留空自动优先匹配最新版 codex.exe / codex"
                  spellCheck={false}
                />
              </label>
              <label className="lm-field">
                CODEX_HOME 目录（留空默认 ~/.codex）
                <input
                  className="lm-input"
                  value={codexHome}
                  onChange={(event) => setCodexHome(event.target.value)}
                  placeholder="例如 C:\Users\你的用户名\.codex"
                  spellCheck={false}
                />
              </label>
              <label className="lm-field">
                默认工作目录
                <input
                  className="lm-input"
                  value={workDir}
                  onChange={(event) => setWorkDir(event.target.value)}
                  placeholder="留空默认用户主目录"
                  spellCheck={false}
                />
              </label>
              <label className="lm-field">
                代理地址（可选，留空继承环境变量 HTTPS_PROXY）
                <input
                  className="lm-input"
                  value={proxy}
                  onChange={(event) => setProxy(event.target.value)}
                  placeholder="http://127.0.0.1:7890"
                  spellCheck={false}
                />
              </label>
            </div>
          )}

          <div className="set-form-foot">
            {codex.connected ? (
              <button
                type="button"
                className="set-btn"
                disabled={busy !== ''}
                onClick={() =>
                  runCodexAction('disconnect', { action: 'disconnect' }, () => '已断开本机 Codex 接入')
                }
              >
                {busy === 'disconnect' ? '正在断开…' : '断开接入'}
              </button>
            ) : (
              <span className="lm-muted lm-small">测试通过后才会写入配置</span>
            )}
            <button className="set-btn primary" disabled={busy !== ''}>
              {busy === 'codex' ? '正在验证并保存…' : '保存并测试连接'}
            </button>
          </div>
          {result?.part === 'codex' && (
            <p className={result.ok ? 'lm-ai-ok' : 'lm-error'} role={result.ok ? 'status' : 'alert'}>
              {result.text}
            </p>
          )}
        </form>
      </div>

      {/* Interaction Preferences: Right-Hand Dock Placement & 1,300+ Working Status Phrases */}
      <WorkspaceBehaviorCard />

      {/* Secondary Card: Strictly Optional Bailian Vector Model */}
      <div className="set-card set-model" aria-label="阿里云百炼向量模型">
        <div className="set-row set-row-head">
          <span className="set-row-t">
            <b>
              阿里云百炼向量模型 <em className="ai-qs-tag">选配</em>
            </b>
            <small>可选增强：为服务文档与使用指南提供语义向量检索 + Rerank；不配置时自动使用内置关键词检索</small>
          </span>
          <State ready={value.dashscopeKey} text={value.dashscopeKey ? '密钥已保存' : '未配置（选配）'} />
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            saveBailian()
          }}
        >
          <div className="lm-field">
            <label htmlFor="ai-set-bl-key">百炼 API Key（选配）</label>
            <div className="ai-key-wrap">
              <input
                id="ai-set-bl-key"
                className="lm-input"
                type={showBL ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={dashscopeKey}
                onChange={(event) => setDashscopeKey(event.target.value)}
                placeholder={
                  value.dashscopeKey ? '已保存；要更换时粘贴新的 Key' : '可留空；需要语义检索时粘贴百炼 API Key'
                }
              />
              <button
                type="button"
                className="ai-key-eye"
                aria-label={showBL ? '隐藏百炼密钥' : '显示百炼密钥'}
                aria-pressed={showBL}
                onClick={() => setShowBL((v) => !v)}
              >
                <Glyph name="eye" size={15} />
              </button>
            </div>
          </div>
          <div className="lm-field">
            <span>地域</span>
            <div className="lm-seg" role="group" aria-label="百炼地域">
              <button type="button" aria-pressed={region === 'beijing'} onClick={() => setRegion('beijing')}>
                北京
              </button>
              <button
                type="button"
                aria-pressed={region === 'singapore'}
                onClick={() => setRegion('singapore')}
              >
                新加坡
              </button>
            </div>
          </div>
          <button
            type="button"
            className="set-fold-link"
            aria-expanded={modelsShown}
            onClick={() => setModelsShown((v) => !v)}
          >
            <span>{modelsShown ? '收起向量与 Rerank 模型名' : '查看或修改向量模型名（一般不用改）'}</span>
            <Glyph name="chevron" size={13} className="set-fold-chev" />
          </button>
          {modelsShown && (
            <div className="set-model-extra">
              <label className="lm-field">
                向量模型
                <input
                  className="lm-input"
                  value={embedding}
                  onChange={(event) => setEmbedding(event.target.value)}
                  spellCheck={false}
                />
              </label>
              <label className="lm-field">
                重排模型（Rerank）
                <input
                  className="lm-input"
                  value={rerank}
                  onChange={(event) => setRerank(event.target.value)}
                  spellCheck={false}
                />
              </label>
            </div>
          )}
          <div className="set-form-foot">
            <a href="https://bailian.console.aliyun.com/" target="_blank" rel="noreferrer">
              阿里云百炼控制台 ↗
            </a>
            <div className="ai-set-bl-acts">
              {value.dashscopeKey && (
                <button
                  type="button"
                  className="set-btn"
                  disabled={busy !== ''}
                  onClick={clearBailian}
                >
                  {busy === 'clear_bl' ? '清除中…' : '清除百炼密钥'}
                </button>
              )}
              <button
                className="set-btn primary"
                disabled={busy !== '' || (!value.dashscopeKey && !dashscopeKey.trim())}
              >
                {busy === 'dashscope' ? '正在测试…' : '保存并测试'}
              </button>
            </div>
          </div>
          {result?.part === 'dashscope' && (
            <p className={result.ok ? 'lm-ai-ok' : 'lm-error'} role={result.ok ? 'status' : 'alert'}>
              {result.text}
            </p>
          )}
        </form>
      </div>

      <KnowledgeSettings />

      <div className="set-group">
        <h3>命令行接入</h3>
        <div className="set-card">
          <div className="set-row">
            <span className="set-row-t">
              <b>终端接入命令</b>
              <small>也可以直接在本机终端运行下面这条命令，自动探测 Codex 路径、登录态与代理并写入配置</small>
            </span>
          </div>
          <div className="set-code-block">
            <CopyBox text={codex.connectCommand || value.setup} />
          </div>
        </div>
      </div>
    </>
  )
}
