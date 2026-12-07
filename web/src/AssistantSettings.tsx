/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import { useGate } from './access'
import { BohemiaMark } from './bohemia'
import { AgentCard } from './AgentCard'
import { Glyph } from './glyphs'
import { CopyButton, useAgentSetup } from './parts'
import { Group, Row } from './settings-rows'
import { KnowledgeSettings, ShareSettings } from './assistant-library'
import { Avatar } from './avatar'
import { useApp, useResource } from './state'
import type { AssistantStatus } from './types'
import './assistant.css'

/*
 * Where 波西米亚 gets its models: DeepSeek (required) writes the answers; 阿里云百炼 (optional) adds vector
 * embedding + rerank search over lgmon's guides. Keys are verified with a small live check before saving.
 */

export const assistantPrompt =
  '请用 lgmon 的 MCP 工具帮我配置面板里的助手“波西米亚”：先调用 get_assistant 看当前状态。' +
  '只需要 DeepSeek 的 API Key 就能开始对话；阿里云百炼的 API Key 为可选项（向量模型和 rerank，用来增强文档语义检索，不填则按关键词检索）。' +
  '告诉我去哪里创建密钥；我把密钥发给你后，用 configure_assistant 保存并让它验证，不要把密钥写进文件、日志或聊天记录以外的地方。' +
  '保存后再调用一次 get_assistant 确认已就绪。'

type Part = 'deepseek' | 'dashscope' | 'both'

function State({ ready, text }: { ready: boolean; text: string }) {
  return (
    <span className="set-chip" data-tone={ready ? 'up' : undefined}>
      {text}
    </span>
  )
}

export function AssistantSettings({ open }: { open: () => void }) {
  const { api } = useApp()
  const gate = useGate()
  const setup = useAgentSetup('all')
  const status = useResource((signal) => api.request<AssistantStatus>('/assistant', { signal }), [api])
  // A monitor from before 波西米亚 answers without these fields; treat that as unavailable rather than crash.
  const value = status.value && Array.isArray(status.value.models) ? status.value : undefined
  const [deepseekKey, setDeepseekKey] = useState(''),
    [model, setModel] = useState(''),
    [dashscopeKey, setDashscopeKey] = useState(''),
    [region, setRegion] = useState<'beijing' | 'singapore'>('beijing'),
    [embedding, setEmbedding] = useState(''),
    [rerank, setRerank] = useState(''),
    [showDS, setShowDS] = useState(false),
    [showBL, setShowBL] = useState(false),
    [busy, setBusy] = useState<Part | ''>(''),
    [result, setResult] = useState<{ part: Part; ok: boolean; text: string } | null>(null),
    [modelsShown, setModelsShown] = useState(false),
    [commandShown, setCommandShown] = useState(false)
  const filled = useRef(false)
  useEffect(() => {
    if (!value || filled.current) return
    filled.current = true
    setModel(value.model)
    setRegion(value.region)
    setEmbedding(value.embeddingModel)
    setRerank(value.rerankModel)
  }, [value])
  const save = (part: Part) =>
    gate('config', '配置波西米亚', () => {
      const body: Record<string, string> =
        part === 'deepseek'
          ? { model: model.trim() }
          : part === 'dashscope'
            ? { region, embeddingModel: embedding.trim(), rerankModel: rerank.trim() }
            : {
                model: model.trim(),
                region,
                embeddingModel: embedding.trim(),
                rerankModel: rerank.trim(),
              }
      if ((part === 'deepseek' || part === 'both') && deepseekKey.trim())
        body.deepseekKey = deepseekKey.trim()
      if ((part === 'dashscope' || part === 'both') && dashscopeKey.trim())
        body.dashscopeKey = dashscopeKey.trim()
      setBusy(part)
      setResult(null)
      api
        .request<AssistantStatus>('/assistant', { method: 'PUT', body: JSON.stringify(body) })
        .then((next) => {
          setResult({
            part,
            ok: true,
            text:
              part === 'deepseek'
                ? '已连通 DeepSeek · ' +
                  next.model +
                  (next.models.length ? '（账号可用 ' + next.models.length + ' 个模型）' : '')
                : part === 'dashscope'
                  ? '已连通百炼 · 向量模型和 rerank 都能用'
                  : '已同时连通 DeepSeek 与百炼，现在可以开始对话',
          })
          if (part === 'deepseek' || part === 'both') setDeepseekKey('')
          if (part === 'dashscope' || part === 'both') setDashscopeKey('')
          status.reload()
        })
        .catch((err: unknown) =>
          setResult({ part, ok: false, text: err instanceof Error ? err.message : '保存失败' }),
        )
        .finally(() => setBusy(''))
    })
  if (!value)
    return (
      <p className="lm-muted lm-small">
        {status.error ||
          (status.value ? '这个监控器版本还不支持波西米亚，请升级后再配置。' : '正在读取波西米亚的设置…')}
      </p>
    )
  const models = value.models.length ? value.models : [value.model]
  const bothPasted = deepseekKey.trim() !== '' && dashscopeKey.trim() !== ''
  const note = (part: Part) =>
    result?.part === part && (
      <p className={result.ok ? 'lm-ai-ok' : 'lm-error'} role={result.ok ? 'status' : 'alert'}>
        {result.text}
      </p>
    )
  return (
    <>
      <div className="set-card ai-set-hero" data-ready={value.configured || undefined}>
        <div className="ai-set-hero-main">
          <BohemiaMark size={34} />
          <div className="ai-set-hero-copy">
            <b>
              {value.configured
                ? `波西米亚已就绪 · ${value.model}`
                : '只需 1 步：粘贴 DeepSeek API Key 即可开聊'}
            </b>
            <small>
              {value.configured
                ? value.dashscopeKey
                  ? `已开启百炼语义检索${value.docs > 0 ? `（${value.docs} 段说明）` : ''}，支持页面全屏与浮窗两种模式。`
                  : value.sharedBy
                    ? `当前使用 ${value.sharedBy.name} 共享的模型，按关键词查找文档。`
                    : '当前使用内置关键词检索文档；需要更准的语义检索时再补充下方百炼密钥即可。'
                : '阿里云百炼为可选项，不填也能正常提问、查告警和执行工具。'}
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

      <div className="set-card set-model" aria-label="DeepSeek">
        <div className="set-row set-row-head">
          <span className="set-row-t">
            <b>
              DeepSeek <em className="ai-qs-tag is-req">必填</em>
            </b>
            <small>核心对话模型 · 填好即可使用</small>
          </span>
          <State ready={value.deepseekKey} text={value.deepseekKey ? '密钥已保存' : '还没有密钥'} />
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            save('deepseek')
          }}
        >
          <div className="lm-field">
            <label htmlFor="ai-set-ds-key">API Key</label>
            <div className="ai-key-wrap">
              <input
                id="ai-set-ds-key"
                className="lm-input"
                type={showDS ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={deepseekKey}
                onChange={(event) => setDeepseekKey(event.target.value)}
                placeholder={value.deepseekKey ? '已保存；要换时粘贴新的' : '粘贴以 sk- 开头的密钥'}
              />
              <button
                type="button"
                className="ai-key-eye"
                aria-label={showDS ? '隐藏 DeepSeek 密钥' : '显示 DeepSeek 密钥'}
                aria-pressed={showDS}
                onClick={() => setShowDS((v) => !v)}
              >
                <Glyph name="eye" size={15} />
              </button>
            </div>
          </div>
          <label className="lm-field">
            模型
            <select className="lm-input" value={model} onChange={(event) => setModel(event.target.value)}>
              {models.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <div className="set-form-foot">
            <a href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer">
              在 DeepSeek 开放平台创建密钥 ↗
            </a>
            <button
              className="set-btn primary"
              disabled={busy !== '' || (!value.deepseekKey && !deepseekKey.trim())}
            >
              {busy === 'deepseek' ? '正在测试…' : '保存并测试'}
            </button>
          </div>
          {!value.models.length && value.deepseekKey && (
            <p className="lm-muted lm-small" style={{ margin: 0 }}>
              暂时读不到账号的模型列表，先用默认的 {value.model}。
            </p>
          )}
          {note('deepseek')}
        </form>
      </div>

      <div className="set-card set-model" aria-label="百炼">
        <div className="set-row set-row-head">
          <span className="set-row-t">
            <b>
              阿里云百炼 <em className="ai-qs-tag">可选</em>
            </b>
            <small>增强文档语义检索（向量 + rerank）；不填则自动按关键词检索</small>
          </span>
          <State ready={value.dashscopeKey} text={value.dashscopeKey ? '密钥已保存' : '未配置（可选）'} />
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            save('dashscope')
          }}
        >
          <div className="lm-field">
            <label htmlFor="ai-set-bl-key">API Key</label>
            <div className="ai-key-wrap">
              <input
                id="ai-set-bl-key"
                className="lm-input"
                type={showBL ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={dashscopeKey}
                onChange={(event) => setDashscopeKey(event.target.value)}
                placeholder={value.dashscopeKey ? '已保存；要换时粘贴新的' : '粘贴百炼控制台里的 API Key（可留空）'}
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
            地域
            <div className="lm-seg" role="group" aria-label="百炼地域">
              <button
                type="button"
                title="国内站：dashscope.aliyuncs.com"
                aria-pressed={region === 'beijing'}
                onClick={() => setRegion('beijing')}
              >
                北京
              </button>
              <button
                type="button"
                aria-pressed={region === 'singapore'}
                onClick={() => setRegion('singapore')}
                title="国际站：dashscope-intl.aliyuncs.com"
              >
                新加坡
              </button>
            </div>
          </div>
          <button
            type="button"
            className="set-more set-wide"
            aria-expanded={modelsShown}
            onClick={() => setModelsShown((shown) => !shown)}
          >
            模型：{value.embeddingModel} · {value.rerankModel}（
            {modelsShown ? '收起' : '一般不用改，点这里修改'}）
          </button>
          <label className="lm-field" hidden={!modelsShown}>
            向量模型
            <input
              className="lm-input"
              value={embedding}
              onChange={(event) => setEmbedding(event.target.value)}
            />
          </label>
          <label className="lm-field" hidden={!modelsShown}>
            rerank 模型
            <input className="lm-input" value={rerank} onChange={(event) => setRerank(event.target.value)} />
          </label>
          <div className="set-form-foot">
            <a href="https://bailian.console.aliyun.com/" target="_blank" rel="noreferrer">
              在百炼控制台创建密钥 ↗
            </a>
            <button
              className="set-btn primary"
              disabled={busy !== '' || (!value.dashscopeKey && !dashscopeKey.trim())}
            >
              {busy === 'dashscope' ? '正在测试…' : '保存并测试'}
            </button>
          </div>
          {value.docs > 0 && (
            <p className="lm-muted lm-small" style={{ margin: 0 }}>
              已为 {value.docs} 段说明建好索引。
            </p>
          )}
          {note('dashscope')}
        </form>
      </div>

      {(bothPasted || result?.part === 'both') && (
        <div className="set-card ai-set-both">
          <span>{bothPasted ? '已同时填入两把密钥，可一次完成验证与保存。' : ''}</span>
          {bothPasted && (
            <button
              type="button"
              className="set-btn primary"
              disabled={busy !== ''}
              onClick={() => save('both')}
            >
              {busy === 'both' ? '正在同时测试…' : '一次保存并测试两项'}
            </button>
          )}
          {note('both')}
        </div>
      )}

      {value.sharedBy && (
        <p className="ai-shared-note">
          <Avatar value={value.sharedBy.avatar} seed={value.sharedBy.name} size={22} />
          现在用的是 {value.sharedBy.name} 共享的模型（{value.sharedBy.model}）。配好自己的密钥后改用自己的。
        </p>
      )}
      <KnowledgeSettings />
      <ShareSettings own={value.deepseekKey} />
      <AgentCard
        quiet
        status={false}
        title="让 Agent 帮我配置"
        lead="它会告诉你去哪里创建密钥，你发给它后由它保存并测试。密钥只在保存时经过，不会被读出来。"
        text={setup + assistantPrompt}
      />
      <Group title="其他方式">
        <Row title="在命令行里配置" hint="在这台电脑的 PowerShell 里运行，按提示粘贴密钥，输入不显示。">
          <button
            className="set-btn"
            aria-expanded={commandShown}
            onClick={() => setCommandShown((shown) => !shown)}
          >
            {commandShown ? '收起命令' : '显示命令'}
          </button>
        </Row>
        <div className="set-code" hidden={!commandShown}>
          <code>{value.setup}</code>
          <CopyButton text={value.setup} />
        </div>
        <Row
          title={value.configured ? '问波西米亚' : '打开波西米亚'}
          hint={value.configured ? '已就绪，按 Ctrl J 开浮窗，或进入全屏对话页。' : '粘贴 DeepSeek API Key 后就能提问。'}
        >
          <a className="set-btn" href="#/assistant">
            页面模式
          </a>
          <button className="set-btn" onClick={open}>
            <BohemiaMark size={16} />
            打开
          </button>
        </Row>
      </Group>
    </>
  )
}
