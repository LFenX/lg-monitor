/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useRef, useState } from 'react'
import { useGate } from './access'
import { isAndroidApp, triggerAndroidHaptic, useAndroidHostInfo } from './android'
import { selectAssistantDevice } from './assistant-store'
import { BohemiaMark } from './bohemia'
import { Glyph } from './glyphs'
import { copyText } from './export'
import { useI18n } from './i18n'
import { CopyBox } from './kit'
import { KnowledgeSettings } from './assistant-library'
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
  const { t } = useI18n()
  const [placement, setPlacement] = useState<'dock' | 'panel'>(() => {
    try {
      return localStorage.getItem('lgmon-assistant-placement') === 'panel' ? 'panel' : 'dock'
    } catch {
      return 'dock'
    }
  })

  const changePlacement = (next: 'dock' | 'panel') => {
    setPlacement(next)
    try {
      localStorage.setItem('lgmon-assistant-placement', next)
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new Event('lgmon-assistant-placement'))
  }

  return (
    <div className="set-card set-model" aria-label={t('as_setPlacementAria')}>
      <div className="set-row set-row-head">
        <span className="set-row-t">
          <b>{t('as_setPlacementTitle')}</b>
          <small>{t('as_setPlacementDesc')}</small>
        </span>
        <span className="set-chip" data-tone="up">
          {placement === 'dock' ? t('as_setPlacementDock') : t('as_setPlacementPanel')}
        </span>
      </div>

      <div className="lm-field" style={{ padding: '14px 18px 16px', borderTop: '1px solid var(--line)' }}>
        <span>{t('as_setPlacementLayout')}</span>
        <div className="lm-seg" role="group" aria-label={t('as_setPlacementGroupAria')}>
          <button
            type="button"
            aria-pressed={placement === 'dock'}
            onClick={() => changePlacement('dock')}
          >
            {t('as_setPlacementDockRec')}
          </button>
          <button
            type="button"
            aria-pressed={placement === 'panel'}
            onClick={() => changePlacement('panel')}
          >
            {t('as_setPlacementPanel')}
          </button>
        </div>
      </div>
    </div>
  )
}

export function AssistantSettings({ open }: { open: () => void }) {
  const { api } = useApp()
  const { t } = useI18n()
  const gate = useGate()
  const android = isAndroidApp()
  const [androidHost] = useAndroidHostInfo()
  const status = useResource((signal) => api.request<AssistantStatus>('/assistant', { signal }), [api])
  const value = status.value && status.value.codex ? status.value : undefined

  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const [sandbox, setSandbox] = useState<'read-only' | 'workspace-write' | 'danger-full-access'>('workspace-write')
  const [approval, setApproval] = useState<'on-request' | 'untrusted' | 'never'>('on-request')
  const [questionNotify, setQuestionNotify] = useState(true)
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
    setQuestionNotify(value.codex.questionNotify !== false)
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
    const timer = window.setInterval(() => {
      if (!document.hidden) status.reload()
    }, 3000)
    return () => window.clearInterval(timer)
  }, [value?.configured, status.reload])

  const runCodexAction = (
    kind: 'detect' | 'codex' | 'disconnect',
    body: Record<string, unknown>,
    successText: (next: AssistantStatus) => string,
  ) =>
    gate('config', t('as_setGateConfig'), () => {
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
          setQuestionNotify(next.codex.questionNotify !== false)
          setCodexPath(next.codex.path || '')
          setCodexHome(next.codex.codexHome || '')
          setWorkDir(next.codex.workDir || '')
          setProxy(next.codex.proxy || '')
          status.reload()
        })
        .catch((err: unknown) =>
          setResult({ part: 'codex', ok: false, text: err instanceof Error ? err.message : t('as_saveFailed') }),
        )
        .finally(() => setBusy(''))
    })

  const saveBailian = () =>
    gate('config', t('as_setGateBailian'), () => {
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
          setResult({ part: 'dashscope', ok: true, text: t('as_setBailianConnected') })
          status.reload()
        })
        .catch((err: unknown) =>
          setResult({
            part: 'dashscope',
            ok: false,
            text: err instanceof Error ? err.message : t('as_setBailianVerifyFailed'),
          }),
        )
        .finally(() => setBusy(''))
    })

  const clearBailian = () =>
    gate('config', t('as_setGateClearBailian'), () => {
      setBusy('clear_bl')
      setResult(null)
      api
        .request<AssistantStatus>('/assistant', {
          method: 'PUT',
          body: JSON.stringify({ action: 'clear_dashscope' }),
        })
        .then(() => {
          setDashscopeKey('')
          setResult({ part: 'dashscope', ok: true, text: t('as_setBailianCleared') })
          status.reload()
        })
        .catch((err: unknown) =>
          setResult({
            part: 'dashscope',
            ok: false,
            text: err instanceof Error ? err.message : t('as_setClearFailed'),
          }),
        )
        .finally(() => setBusy(''))
    })

  if (!value) {
    return (
      <p className="lm-muted lm-small">
        {status.error || (status.value ? t('as_setUnsupportedVersion') : t('as_setLoading'))}
      </p>
    )
  }

  const codex = value.codex
  const remoteTargets = (value.targets || []).filter((item) => !item.local)
  const readyRemoteTargets = remoteTargets.filter((item) => item.codexReady)

  if (android && androidHost?.mode !== 'remote' && !value.configured) {
    return (
      <>
        <div className="set-card ai-set-hero" data-ready={readyRemoteTargets.length > 0 || undefined}>
          <div className="ai-set-hero-main">
            <BohemiaMark size={34} />
            <div className="ai-set-hero-copy">
              <b>
                {readyRemoteTargets.length > 0
                  ? t('as_setAndroidReadyTitle', { count: readyRemoteTargets.length })
                  : t('as_setAndroidNotReadyTitle')}
              </b>
              <small>
                {readyRemoteTargets.length > 0 ? t('as_setAndroidReadyDesc') : t('as_setAndroidNotReadyDesc')}
              </small>
            </div>
          </div>
          <div className="ai-set-hero-acts">
            <button
              type="button"
              className={'set-btn' + (readyRemoteTargets.length > 0 ? ' primary' : '')}
              onClick={() => {
                triggerAndroidHaptic('tap')
                open()
              }}
            >
              {t('as_setOpenBohemia')}
            </button>
          </div>
        </div>

        <div className="set-card" aria-label={t('as_setRemoteTargetsTitle')}>
          <div className="set-row set-row-head">
            <span className="set-row-t">
              <b>{t('as_setRemoteTargetsTitle')}</b>
              <small>{t('as_setRemoteTargetsDesc')}</small>
            </span>
            <span className="set-chip" data-tone={readyRemoteTargets.length > 0 ? 'up' : undefined}>
              {t('as_setRemoteReadyRatio', { ready: readyRemoteTargets.length, total: remoteTargets.length })}
            </span>
          </div>
          {remoteTargets.length === 0 ? (
            <div className="set-row">
              <span className="set-row-t">
                <b>{t('as_setNoSyncedDevices')}</b>
                <small>{t('as_setNoSyncedDevicesHint')}</small>
              </span>
              <a className="set-btn" href="#/settings/account">
                {t('as_setGoLogin')}
              </a>
            </div>
          ) : (
            remoteTargets.map((target) => (
              <div key={target.id} className="set-row">
                <span className="set-row-t">
                  <b>{target.name}</b>
                  <small>
                    {target.codexReady
                      ? t('as_setTargetCodexReady', { model: target.model ? ` · ${target.model}` : '' })
                      : target.online
                        ? target.problem || t('as_setTargetNotConnected')
                        : t('as_setTargetOffline')}
                  </small>
                </span>
                {target.codexReady ? (
                  <button
                    type="button"
                    className="set-btn primary"
                    onClick={() => {
                      triggerAndroidHaptic('tap')
                      selectAssistantDevice(target.id, target.name, api)
                      open()
                    }}
                  >
                    {t('as_setStartChat')}
                  </button>
                ) : (
                  <span className="set-chip">{target.online ? t('as_setPendingConnect') : t('as_offline')}</span>
                )}
              </div>
            ))
          )}
        </div>
      </>
    )
  }

  const catalog: AssistantModelInfo[] = value.modelCatalog?.length
    ? value.modelCatalog
    : (value.models || []).map((id) => ({ id, displayName: id }))
  const activeInfo = catalog.find((m) => m.id === model)
  const effortChoices = activeInfo?.efforts?.length ? activeInfo.efforts : ['low', 'medium', 'high', 'xhigh']

  const copyPrompt = () => {
    const prompt = codex.connectPrompt || ''
    if (!prompt) return
    void copyText(prompt).then((ok) => {
      if (!ok) return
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
                ? t('as_setHeroConnected', { version: codex.version ? ' v' + codex.version : '' })
                : t('as_setHeroDisconnected')}
            </b>
            <small>
              {value.configured
                ? t('as_setHeroSubConnected', {
                    account: codex.account ? codex.account + ' · ' : '',
                    model: value.model || t('as_setCodexDefaultModel'),
                    rag: value.dashscopeKey
                      ? t('as_setHeroRagEnabled', {
                          docs: value.docs > 0 ? t('as_setHeroRagDocs', { count: value.docs }) : '',
                        })
                      : t('as_setHeroRagKeyword'),
                  })
                : t('as_setHeroSubDisconnected')}
            </small>
          </div>
        </div>
        <div className="ai-set-hero-acts">
          <a className={'set-btn' + (value.configured ? ' primary' : '')} href="#/assistant">
            <Glyph name="sidebar" size={14} />
            {t('as_setPageModeChat')}
          </a>
          <button type="button" className="set-btn" onClick={open}>
            {t('as_setOpenPopup')}
          </button>
        </div>
      </div>

      {/* Primary Card: Local Codex CLI */}
      <div className="set-card set-model" aria-label={t('as_setLocalCodexTitle')}>
        <div className="set-row set-row-head">
          <span className="set-row-t">
            <b>
              {t('as_setLocalCodexTitle')} <em className="ai-qs-tag is-req">{t('as_setCoreEngineTag')}</em>
            </b>
            <small>
              {t('as_setLocalCodexDescPrefix')}
              <code>codex app-server</code>
              {t('as_setLocalCodexDescSuffix')}
            </small>
          </span>
          <State
            ready={value.configured}
            text={
              value.configured
                ? t('as_setStateConnected', { version: codex.version ? ' v' + codex.version : '' })
                : codex.installed
                  ? t('as_setStateDetected')
                  : t('as_setStateDisconnected')
            }
          />
        </div>

        <div className="ai-set-codex-box">
          <div className="ai-set-codex-bar">
            <button type="button" className="set-btn primary" onClick={copyPrompt}>
              <Glyph name={copiedPrompt ? 'check' : 'copy'} size={14} />
              <span>{copiedPrompt ? t('as_setPromptCopied') : t('as_setPromptCopyBtn')}</span>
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
                    t('as_setAutoDetectSuccess', {
                      version: next.codex.version ? ' v' + next.codex.version : '',
                      account: next.codex.account ? ' · ' + next.codex.account : '',
                    }),
                )
              }
            >
              <Glyph name="bolt" size={14} />
              <span>{busy === 'detect' ? t('as_setDetecting') : t('as_setAutoDetectBtn')}</span>
            </button>
            <button
              type="button"
              className="ai-codex-peek"
              aria-expanded={showPrompt}
              onClick={() => setShowPrompt((v) => !v)}
            >
              {showPrompt ? t('as_setHidePrompt') : t('as_setPreviewPrompt')}
            </button>
          </div>
          {showPrompt && <pre className="ai-codex-prompt-box">{codex.connectPrompt}</pre>}
          {(codex.path || codex.account || codex.problem) && (
            <div className="ai-set-codex-facts">
              {codex.account && (
                <span>
                  {t('as_setFactAccount')}
                  <b>{codex.account}</b>
                </span>
              )}
              {codex.path && (
                <span title={codex.path}>
                  {t('as_setFactBinary')}
                  <code>{codex.path}</code>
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
                questionNotify,
                codexPath: codexPath.trim(),
                codexHome: codexHome.trim(),
                workDir: workDir.trim(),
                proxy: proxy.trim(),
              },
              (next) =>
                t('as_setCodexSaved', {
                  model: next.model || t('as_setCodexDefaultModel'),
                  sandbox: next.codex.sandbox || '',
                }),
            )
          }}
        >
          <label className="lm-field">
            {t('as_setDefaultModelLabel')}
            <select className="lm-input" value={model} onChange={(event) => setModel(event.target.value)}>
              <option value="">{t('as_setFollowCodexDefault')}</option>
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
            <span>{t('as_setEffortLabel')}</span>
            <div className="ai-set-pills" role="group" aria-label={t('as_setEffortAria')}>
              <button type="button" aria-pressed={effort === ''} onClick={() => setEffort('')}>
                {t('as_default')}
              </button>
              {effortChoices.map((eff) => (
                <button key={eff} type="button" aria-pressed={effort === eff} onClick={() => setEffort(eff)}>
                  {eff}
                </button>
              ))}
            </div>
          </div>

          <div className="lm-field ai-set-field-full">
            <span>{t('as_setSandboxLabel')}</span>
            <div className="ai-set-pills" role="group" aria-label={t('as_setSandboxAria')}>
              <button
                type="button"
                aria-pressed={sandbox === 'read-only'}
                onClick={() => setSandbox('read-only')}
              >
                {t('as_setSandboxReadOnly')}
              </button>
              <button
                type="button"
                aria-pressed={sandbox === 'workspace-write'}
                onClick={() => setSandbox('workspace-write')}
              >
                {t('as_setSandboxWorkspaceRec')}
              </button>
              <button
                type="button"
                aria-pressed={sandbox === 'danger-full-access'}
                onClick={() => setSandbox('danger-full-access')}
              >
                {t('as_setSandboxFullAccess')}
              </button>
            </div>
          </div>

          <div className="lm-field ai-set-field-full">
            <span>{t('as_setApprovalLabel')}</span>
            <div className="ai-set-pills" role="group" aria-label={t('as_setApprovalAria')}>
              <button
                type="button"
                aria-pressed={approval === 'on-request'}
                onClick={() => setApproval('on-request')}
              >
                {t('as_setApprovalOnRequest')}
              </button>
              <button
                type="button"
                aria-pressed={approval === 'untrusted'}
                onClick={() => setApproval('untrusted')}
              >
                {t('as_setApprovalUntrusted')}
              </button>
              <button
                type="button"
                aria-pressed={approval === 'never'}
                onClick={() => setApproval('never')}
              >
                {t('as_setApprovalNever')}
              </button>
            </div>
          </div>

          <div className="lm-field ai-set-field-full">
            <span>{t('as_setQuestionNotifyTitle')}</span>
            <small className="lm-muted">{t('as_setQuestionNotifyDesc')}</small>
            <div className="ai-set-pills" role="group" aria-label={t('as_setQuestionNotifyTitle')}>
              <button
                type="button"
                aria-pressed={questionNotify}
                disabled={busy !== ''}
                onClick={() => {
                  if (questionNotify) return
                  setQuestionNotify(true)
                  runCodexAction('codex', { questionNotify: true }, () => t('as_setQuestionNotifySavedOn'))
                }}
              >
                {t('as_setQuestionNotifyOn')}
              </button>
              <button
                type="button"
                aria-pressed={!questionNotify}
                disabled={busy !== ''}
                onClick={() => {
                  if (!questionNotify) return
                  setQuestionNotify(false)
                  runCodexAction('codex', { questionNotify: false }, () => t('as_setQuestionNotifySavedOff'))
                }}
              >
                {t('as_setQuestionNotifyOff')}
              </button>
            </div>
          </div>

          <button
            type="button"
            className="set-fold-link"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((v) => !v)}
          >
            <span>{showAdvanced ? t('as_setHideAdvanced') : t('as_setShowAdvanced')}</span>
            <Glyph name="chevron" size={13} className="set-fold-chev" />
          </button>

          {showAdvanced && (
            <div className="set-model-extra">
              <label className="lm-field">
                {t('as_setCodexPathLabel')}
                <input
                  className="lm-input"
                  value={codexPath}
                  onChange={(event) => setCodexPath(event.target.value)}
                  placeholder={t('as_setCodexPathPlaceholder')}
                  spellCheck={false}
                />
              </label>
              <label className="lm-field">
                {t('as_setCodexHomeLabel')}
                <input
                  className="lm-input"
                  value={codexHome}
                  onChange={(event) => setCodexHome(event.target.value)}
                  placeholder={t('as_setCodexHomePlaceholder')}
                  spellCheck={false}
                />
              </label>
              <label className="lm-field">
                {t('as_setWorkDirLabel')}
                <input
                  className="lm-input"
                  value={workDir}
                  onChange={(event) => setWorkDir(event.target.value)}
                  placeholder={t('as_setWorkDirPlaceholder')}
                  spellCheck={false}
                />
              </label>
              <label className="lm-field">
                {t('as_setProxyLabel')}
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
                  runCodexAction('disconnect', { action: 'disconnect' }, () => t('as_setDisconnectedMsg'))
                }
              >
                {busy === 'disconnect' ? t('as_setDisconnecting') : t('as_setDisconnectBtn')}
              </button>
            ) : (
              <span className="lm-muted lm-small">{t('as_setSaveAfterTestHint')}</span>
            )}
            <button className="set-btn primary" disabled={busy !== ''}>
              {busy === 'codex' ? t('as_setSavingAndTesting') : t('as_setSaveAndTestConn')}
            </button>
          </div>
          {result?.part === 'codex' && (
            <p className={result.ok ? 'lm-ai-ok' : 'lm-error'} role={result.ok ? 'status' : 'alert'}>
              {result.text}
            </p>
          )}
        </form>
      </div>

      {/* Placement Preference: Right-Hand Dock vs Floating Popup */}
      <WorkspaceBehaviorCard />

      {/* Secondary Card: Strictly Optional Bailian Vector Model */}
      <div className="set-card set-model" aria-label={t('as_setBailianTitle')}>
        <div className="set-row set-row-head">
          <span className="set-row-t">
            <b>
              {t('as_setBailianTitle')} <em className="ai-qs-tag">{t('as_setOptionalTag')}</em>
            </b>
            <small>{t('as_setBailianDesc')}</small>
          </span>
          <State
            ready={value.dashscopeKey}
            text={value.dashscopeKey ? t('as_setBailianKeySaved') : t('as_setBailianKeyUnset')}
          />
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            saveBailian()
          }}
        >
          <div className="lm-field">
            <label htmlFor="ai-set-bl-key">{t('as_setBailianKeyLabel')}</label>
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
                  value.dashscopeKey ? t('as_setBailianKeyPlaceholderSaved') : t('as_setBailianKeyPlaceholderEmpty')
                }
              />
              <button
                type="button"
                className="ai-key-eye"
                aria-label={showBL ? t('as_setHideBailianKey') : t('as_setShowBailianKey')}
                aria-pressed={showBL}
                onClick={() => setShowBL((v) => !v)}
              >
                <Glyph name="eye" size={15} />
              </button>
            </div>
          </div>
          <div className="lm-field">
            <span>{t('as_setRegionLabel')}</span>
            <div className="lm-seg" role="group" aria-label={t('as_setRegionAria')}>
              <button type="button" aria-pressed={region === 'beijing'} onClick={() => setRegion('beijing')}>
                {t('as_setRegionBeijing')}
              </button>
              <button
                type="button"
                aria-pressed={region === 'singapore'}
                onClick={() => setRegion('singapore')}
              >
                {t('as_setRegionSingapore')}
              </button>
            </div>
          </div>
          <div className="lm-field ai-set-field-full">
            <span>{t('as_setQuestionNotifyTitle')}</span>
            <small className="lm-muted">{t('as_setQuestionNotifyDesc')}</small>
            <div className="ai-set-pills" role="group" aria-label={t('as_setQuestionNotifyTitle')}>
              <button
                type="button"
                aria-pressed={questionNotify}
                disabled={busy !== ''}
                onClick={() => {
                  if (questionNotify) return
                  setQuestionNotify(true)
                  runCodexAction('codex', { questionNotify: true }, () => t('as_setQuestionNotifySavedOn'))
                }}
              >
                {t('as_setQuestionNotifyOn')}
              </button>
              <button
                type="button"
                aria-pressed={!questionNotify}
                disabled={busy !== ''}
                onClick={() => {
                  if (!questionNotify) return
                  setQuestionNotify(false)
                  runCodexAction('codex', { questionNotify: false }, () => t('as_setQuestionNotifySavedOff'))
                }}
              >
                {t('as_setQuestionNotifyOff')}
              </button>
            </div>
          </div>

          <button
            type="button"
            className="set-fold-link"
            aria-expanded={modelsShown}
            onClick={() => setModelsShown((v) => !v)}
          >
            <span>{modelsShown ? t('as_setHideVectorModels') : t('as_setShowVectorModels')}</span>
            <Glyph name="chevron" size={13} className="set-fold-chev" />
          </button>
          {modelsShown && (
            <div className="set-model-extra">
              <label className="lm-field">
                {t('as_setEmbeddingModelLabel')}
                <input
                  className="lm-input"
                  value={embedding}
                  onChange={(event) => setEmbedding(event.target.value)}
                  spellCheck={false}
                />
              </label>
              <label className="lm-field">
                {t('as_setRerankModelLabel')}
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
              {t('as_setBailianConsoleLink')}
            </a>
            <div className="ai-set-bl-acts">
              {value.dashscopeKey && (
                <button
                  type="button"
                  className="set-btn"
                  disabled={busy !== ''}
                  onClick={clearBailian}
                >
                  {busy === 'clear_bl' ? t('as_setClearing') : t('as_setClearBailianBtn')}
                </button>
              )}
              <button
                className="set-btn primary"
                disabled={busy !== '' || (!value.dashscopeKey && !dashscopeKey.trim())}
              >
                {busy === 'dashscope' ? t('as_setTesting') : t('as_setSaveAndTest')}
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
        <h3>{t('as_setCliSectionTitle')}</h3>
        <div className="set-card">
          <div className="set-row">
            <span className="set-row-t">
              <b>{t('as_setCliCmdTitle')}</b>
              <small>{t('as_setCliCmdDesc')}</small>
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
