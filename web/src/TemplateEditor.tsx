/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useMemo, useRef, useState } from 'react'
import './notifications.css'
import { APIError } from './api'
import { CardPreview } from './CardPreview'
import { FeishuTrial } from './FeishuTrial'
import { useI18n } from './i18n'
import { useAppEnv, useResource } from './state'
import { Empty, ErrorNotice, Panel } from './ui'
import { buildInitialRaw, colors, fields, states, variables } from './templates'
import type { PreviewResult, TemplateDefinition } from './templates'
import { ReadOnlyNote } from './access'

const presets = new Set(['standard', 'compact', 'detailed', 'digest'])
const fieldKeys = new Set([
  'id',
  'name',
  'extends',
  'title',
  'colors',
  'fields',
  'extraFields',
  'mention',
  'buttons',
  'note',
  'raw',
])

export function fieldErrors(error: APIError, source: string, definition: TemplateDefinition) {
  const result: Record<string, string> = {},
    lines = source.split('\n')
  for (const issue of error.issues) {
    for (let index = Math.min(issue.line - 1, lines.length - 1); index >= 0; index--) {
      const match = /^  "([^"]+)":/.exec(lines[index])
      if (match && fieldKeys.has(match[1])) {
        result[match[1]] = issue.message
        break
      }
    }
  }
  const expression = /at <([^>]+)>/.exec(error.message)?.[1]
  if (expression)
    for (const [key, value] of Object.entries(definition))
      if (fieldKeys.has(key) && JSON.stringify(value)?.includes(expression)) result[key] = error.message
  // Match Go backend validation error strings to highlight the corresponding form field.
  // i18n-exempt-start
  for (const [pattern, key] of [
    [/模板 ID|预设.*覆盖/, 'id'],
    [/extends/, 'extends'],
    [/标题颜色/, 'colors'],
    [/内置字段/, 'fields'],
    [/mention|用户标识/, 'mention'],
    [/按钮/, 'buttons'],
    [/raw|JSON/, 'raw'],
  ] as [RegExp, string][])
    if (pattern.test(error.message)) result[key] = error.message
  // i18n-exempt-end
  return result
}

export function TemplateEditor({ id }: { id: string }) {
  const { api, scope, refresh } = useAppEnv()
  const { t } = useI18n()
  const source = useResource(
    (signal) =>
      api.request<TemplateDefinition>('/templates/' + encodeURIComponent(id === 'new' ? 'standard' : id), {
        signal,
      }),
    [api, id],
    '',
    { abortOnChange: true },
  )
  const [definition, setDefinition] = useState<TemplateDefinition>()
  const [mode, setMode] = useState<'basic' | 'raw'>('basic'),
    [raw, setRaw] = useState(() => buildInitialRaw(t))
  const [preview, setPreview] = useState<PreviewResult[]>(),
    [previewState, setPreviewState] = useState(0)
  const [error, setError] = useState(''),
    [issues, setIssues] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState('')
  const [trial, setTrial] = useState(false)
  const rawInput = useRef<HTMLTextAreaElement>(null)
  const action = useRef<AbortController | undefined>(undefined)
  const editable = scope === 'config' || scope === 'admin'
  useEffect(() => () => action.current?.abort(), [])
  useEffect(() => {
    if (!source.value) return
    const value = structuredClone(source.value)
    if (id === 'new' || presets.has(id)) {
      value.id = ''
      value.name = id === 'new' ? '' : t('st_tplCustomSuffix', { name: value.name || id })
    }
    setDefinition(value)
    setMode(value.raw == null ? 'basic' : 'raw')
    if (value.raw != null) setRaw(JSON.stringify(value.raw, null, 2))
  }, [source.value, id, t])
  const draft = useMemo(() => {
    if (!definition) return { text: '', value: undefined, error: '' }
    try {
      const value: TemplateDefinition =
        mode === 'raw'
          ? { id: definition.id || 'editor-preview', name: definition.name, raw: JSON.parse(raw) }
          : {
              ...definition,
              id: definition.id || 'editor-preview',
              raw: undefined,
              extends: definition.extends || 'standard',
            }
      if (
        mode === 'raw' &&
        (value.raw == null || Array.isArray(value.raw) || !['object', 'string'].includes(typeof value.raw))
      )
        throw new Error(t('st_tplErrRawType'))
      return { value, text: JSON.stringify(value, null, 2), error: '' }
    } catch (err) {
      return {
        value: undefined,
        text: '',
        error:
          err instanceof SyntaxError
            ? t('st_tplErrJsonSyntax', { error: err.message })
            : err instanceof Error
              ? err.message
              : t('st_tplErrJsonInvalid'),
      }
    }
  }, [definition, mode, raw, t])
  useEffect(() => {
    const controller = new AbortController()
    setPreview(undefined)
    setError('')
    setIssues({})
    setSaved('')
    if (!draft.value) {
      setPending(false)
      return
    }
    setPending(true)
    const timer = setTimeout(async () => {
      try {
        const path = '/templates/' + encodeURIComponent(draft.value!.id) + '/preview'
        const [firing, resolved] = await Promise.all([
          api.request<PreviewResult>(path, {
            method: 'POST',
            body: draft.text,
            signal: controller.signal,
          }),
          api.request<PreviewResult>(path, {
            method: 'POST',
            body: JSON.stringify({ template: draft.value, state: 'resolved' }),
            signal: controller.signal,
          }),
        ])
        if (!controller.signal.aborted) setPreview([firing, resolved])
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : t('st_tplErrPreviewValidate'))
          if (err instanceof APIError)
            setIssues(mode === 'raw' ? { raw: err.message } : fieldErrors(err, draft.text, draft.value!))
        }
      } finally {
        if (!controller.signal.aborted) setPending(false)
      }
    }, 350)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [api, draft.text, draft.error])
  const save = async () => {
    if (!definition || !draft.value || !editable) return
    if (!/^[a-z0-9-]+$/.test(definition.id) || presets.has(definition.id)) {
      setIssues({ id: t('st_tplErrInvalidId') })
      return
    }
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setSaved('')
    setError('')
    try {
      await api.request('/templates/' + encodeURIComponent(definition.id) + '/preview', {
        method: 'POST',
        body: draft.text,
        signal: controller.signal,
      })
      await api.request('/templates/' + encodeURIComponent(definition.id), {
        method: 'PUT',
        body: draft.text,
        signal: controller.signal,
      })
      if (!controller.signal.aborted) {
        setSaved(t('st_tplSavedNotice'))
        refresh()
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : t('st_tplErrSave'))
        if (err instanceof APIError)
          setIssues(mode === 'raw' ? { raw: err.message } : fieldErrors(err, draft.text, draft.value))
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const insert = (variable: string) => {
    const input = rawInput.current
    const start = input?.selectionStart ?? raw.length,
      end = input?.selectionEnd ?? raw.length
    const token = '{{' + variable + '}}'
    setRaw(raw.slice(0, start) + token + raw.slice(end))
    requestAnimationFrame(() => {
      input?.focus()
      input?.setSelectionRange(start + token.length, start + token.length)
    })
  }
  if (source.error) return <ErrorNotice message={source.error} />
  if (!definition) return <Empty title={t('st_tplLibLoading')} />
  const change = (value: TemplateDefinition) => setDefinition(value)
  return (
    <>
      <div className="breadcrumbs">
        <a href="#/notifications">{t('st_tplBreadNotif')}</a>
        <span>/</span>
        <span>{t('st_tplEditorCrumb')}</span>
      </div>
      <div className="page-heading">
        <div>
          <h1>
            {presets.has(id) || id === 'new' ? t('st_tplEditorTitleCustom') : t('st_tplEditorTitleEdit')}
          </h1>
          <p className="muted">{t('st_tplEditorLead')}</p>
        </div>
        <a className="button" href="#/notifications">
          {t('st_tplBackToNotif')}
        </a>
      </div>
      <ReadOnlyNote what={t('st_tplReadOnlySave')} />
      <ErrorNotice message={error} />
      {saved && (
        <div className="notice notice-success" role="status">
          {saved}
        </div>
      )}
      <div className="template-editor">
        <div className="editor-form">
          <Panel title={t('st_tplSettingsTitle')}>
            <div className="form-body">
              <label className="form-field">
                {t('st_tplNameLabel')}
                <input
                  value={definition.name || ''}
                  onChange={(event) => change({ ...definition, name: event.target.value })}
                />
              </label>
              <label className="form-field">
                {t('st_tplIdLabel')}
                <input
                  value={definition.id}
                  aria-label={t('st_tplIdLabel')}
                  placeholder={t('st_tplIdPlaceholder')}
                  aria-invalid={!!issues.id}
                  onChange={(event) => change({ ...definition, id: event.target.value })}
                />
                <FieldError value={issues.id} />
                <small className="muted">{t('st_tplIdHint')}</small>
              </label>
              <div className="mode-tabs" role="group" aria-label={t('st_tplModeAria')}>
                <button className={mode === 'basic' ? 'active' : ''} onClick={() => setMode('basic')}>
                  {t('st_tplModeBasic')}
                </button>
                <button className={mode === 'raw' ? 'active' : ''} onClick={() => setMode('raw')}>
                  {t('st_tplModeRaw')}
                </button>
              </div>
              <p className="small muted">{t('st_tplModeHint')}</p>
              {mode === 'basic' ? (
                <BasicEditor value={definition} change={change} issues={issues} />
              ) : (
                <>
                  <label className="form-field">
                    {t('st_tplRawLabel')}
                    <textarea
                      className="code-editor"
                      aria-label={t('st_tplRawLabel')}
                      ref={rawInput}
                      spellCheck={false}
                      value={raw}
                      aria-invalid={!!draft.error || !!issues.raw}
                      onChange={(event) => setRaw(event.target.value)}
                      rows={22}
                    />
                    <FieldError value={draft.error || issues.raw} />
                  </label>
                  <a href="https://open.feishu.cn/cardkit" target="_blank" rel="noopener noreferrer">
                    {t('st_tplCardkitLink')}
                  </a>
                  <p className="small muted">{t('st_tplRawHint')}</p>
                </>
              )}
              <details className="variable-help">
                <summary>{t('st_tplVarsSummary')}</summary>
                <p className="small">{t('st_tplVarsDesc')}</p>
                <div>
                  {variables.map(([value, labelKey]) => (
                    <div key={value}>
                      <span>{t(labelKey)}</span>
                      {mode === 'raw' ? (
                        <button className="variable-token" onClick={() => insert(value)}>
                          {'{{' + value + '}}'}
                        </button>
                      ) : (
                        <code>{'{{' + value + '}}'}</code>
                      )}
                    </div>
                  ))}
                </div>
              </details>
              <div className="editor-actions">
                <button
                  className="button primary"
                  disabled={!editable || busy || pending || !!draft.error || !draft.value}
                  onClick={() => void save()}
                >
                  {busy ? t('st_tplSavingBtn') : t('st_tplSaveBtn')}
                </button>
                <button
                  className="button"
                  disabled={!editable || busy || pending || !!draft.error || !preview || !draft.value}
                  onClick={() => setTrial(true)}
                >
                  {t('st_feishuTrialTitle')}
                </button>
              </div>
            </div>
          </Panel>
        </div>
        <div className="editor-preview">
          <Panel
            title={t('st_tplLivePreview')}
            extra={
              <div className="mode-tabs" role="group" aria-label={t('st_tplPreviewStateAria')}>
                <button className={!previewState ? 'active' : ''} onClick={() => setPreviewState(0)}>
                  {t('st_stateFiring')}
                </button>
                <button className={previewState ? 'active' : ''} onClick={() => setPreviewState(1)}>
                  {t('st_stateResolved')}
                </button>
              </div>
            }
          >
            <div className="form-body">
              {pending ? (
                <p role="status" className="muted">
                  {t('st_tplPreviewValidating')}
                </p>
              ) : preview ? (
                <>
                  {preview[previewState].warning && (
                    <div className="notice">{preview[previewState].warning}</div>
                  )}
                  <CardPreview card={preview[previewState].card} label={t('st_tplCurrentPreviewAria')} />
                </>
              ) : (
                <Empty title={draft.error || error ? t('st_tplPreviewFixFields') : t('st_tplPreviewWaiting')} />
              )}
            </div>
          </Panel>
        </div>
      </div>
      {trial && draft.value && (
        <FeishuTrial
          draft={draft.value}
          state={previewState ? 'resolved' : 'firing'}
          close={() => setTrial(false)}
          invalid={(err) => {
            setError(err.message)
            setIssues(mode === 'raw' ? { raw: err.message } : fieldErrors(err, draft.text, draft.value!))
          }}
        />
      )}
    </>
  )
}

function FieldError({ value }: { value?: string }) {
  return value ? <span className="field-error">{value}</span> : null
}

function BasicEditor({
  value,
  change,
  issues,
}: {
  value: TemplateDefinition
  change: (value: TemplateDefinition) => void
  issues: Record<string, string>
}) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const [mentionText, setMentionText] = useState<Record<string, string>>(() => {
    const result: Record<string, string> = {}
    for (const [state, mention] of Object.entries(value.mention || {}))
      if (Array.isArray(mention)) result[state] = mention.join(', ')
    return result
  })
  const base = useResource(
    (signal) =>
      api.request<TemplateDefinition>('/templates/' + encodeURIComponent(value.extends || 'standard'), {
        signal,
      }),
    [api, value.extends],
    '',
    { abortOnChange: true },
  )
  const selected = value.fields ?? base.value?.fields ?? []
  const update = (key: keyof TemplateDefinition, next: unknown) => change({ ...value, [key]: next })
  const order = (index: number, offset: number) => {
    const next = [...selected],
      target = index + offset
    ;[next[index], next[target]] = [next[target], next[index]]
    update('fields', next)
  }
  const fieldLabel = (field: string) => {
    const found = fields.find(([key]) => key === field)
    return found ? t(found[1]) : field
  }
  return (
    <>
      <label className="form-field">
        {t('st_tplBasePreset')}
        <select
          aria-label={t('st_tplBasePreset')}
          value={value.extends || 'standard'}
          onChange={(event) => update('extends', event.target.value)}
        >
          <option value="standard">{t('st_tplPresetStandard')}</option>
          <option value="compact">{t('st_tplPresetCompact')}</option>
          <option value="detailed">{t('st_tplPresetDetailed')}</option>
          <option value="digest">{t('st_tplPresetDigest')}</option>
        </select>
        <FieldError value={issues.extends} />
      </label>
      <ErrorNotice message={base.error} />
      <label className="form-field">
        {t('st_tplTitleLabel')}
        <input
          aria-label={t('st_tplTitleLabel')}
          value={value.title ?? ''}
          placeholder={base.value?.title || t('st_tplTitlePlaceholder')}
          aria-invalid={!!issues.title}
          onChange={(event) => update('title', event.target.value)}
        />
        <FieldError value={issues.title} />
      </label>
      <fieldset
        className="form-section"
        aria-invalid={!!issues.colors}
        disabled={value.extends === 'compact'}
      >
        <legend>{t('st_tplColorsLegend')}</legend>
        {value.extends === 'compact' && <p className="small muted">{t('st_tplCompactNoColor')}</p>}
        <div className="color-fields">
          {states.map(([state, labelKey]) => (
            <label key={state}>
              {t(labelKey)}
              <select
                value={value.colors?.[state] || base.value?.colors?.[state] || 'blue'}
                onChange={(event) => update('colors', { ...value.colors, [state]: event.target.value })}
              >
                {colors.map(([color, nameKey]) => (
                  <option key={color} value={color}>
                    {t(nameKey)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <FieldError value={issues.colors} />
      </fieldset>
      <fieldset
        className="form-section"
        aria-invalid={!!issues.fields}
        disabled={value.extends === 'compact' || value.extends === 'digest'}
      >
        <legend>{t('st_tplFieldsLegend')}</legend>
        <p className="small muted">{t('st_tplFieldsHint')}</p>
        <div className="field-choices">
          {fields.map(([key, labelKey]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={selected.includes(key)}
                onChange={(event) =>
                  update(
                    'fields',
                    event.target.checked ? [...selected, key] : selected.filter((field) => field !== key),
                  )
                }
              />
              {t(labelKey)}
            </label>
          ))}
        </div>
        <ol className="ordered-fields">
          {selected.map((field, index) => {
            const label = fieldLabel(field)
            return (
              <li key={field}>
                <span>{label}</span>
                <button
                  className="button"
                  disabled={!index}
                  aria-label={t('st_tplMoveUp', { field: label })}
                  onClick={() => order(index, -1)}
                >
                  ↑
                </button>
                <button
                  className="button"
                  disabled={index === selected.length - 1}
                  aria-label={t('st_tplMoveDown', { field: label })}
                  onClick={() => order(index, 1)}
                >
                  ↓
                </button>
              </li>
            )
          })}
        </ol>
        <FieldError value={issues.fields} />
      </fieldset>
      <fieldset className="form-section" aria-invalid={!!issues.extraFields}>
        <legend>{t('st_tplExtraFieldsLegend')}</legend>
        {(value.extraFields || []).map((field, index) => (
          <div className="editable-row" key={index}>
            <label>
              {t('st_tplExtraFieldName')}
              <input
                value={field.label}
                onChange={(event) =>
                  update(
                    'extraFields',
                    value.extraFields!.map((item, i) =>
                      i === index ? { ...item, label: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <label>
              {t('st_tplExtraFieldValue')}
              <input
                value={field.value}
                onChange={(event) =>
                  update(
                    'extraFields',
                    value.extraFields!.map((item, i) =>
                      i === index ? { ...item, value: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <button
              className="button"
              aria-label={t('st_tplRemoveExtraFieldAria', { index: index + 1 })}
              onClick={() =>
                update(
                  'extraFields',
                  value.extraFields!.filter((_, i) => i !== index),
                )
              }
            >
              {t('st_tplRemoveBtn')}
            </button>
          </div>
        ))}
        <button
          className="button"
          onClick={() => update('extraFields', [...(value.extraFields || []), { label: '', value: '' }])}
        >
          {t('st_tplAddExtraField')}
        </button>
        <FieldError value={issues.extraFields} />
      </fieldset>
      <fieldset className="form-section" aria-invalid={!!issues.mention}>
        <legend>{t('st_tplMentionLegend')}</legend>
        {states.map(([state, labelKey]) => {
          const mention = value.mention?.[state],
            kind = mention === 'all' ? 'all' : Array.isArray(mention) ? 'users' : 'none'
          return (
            <div className="mention-row" key={state}>
              <label>
                {t('st_tplMentionWhen', { state: t(labelKey) })}
                <select
                  value={kind}
                  onChange={(event) => {
                    const next = { ...value.mention }
                    if (event.target.value === 'none') delete next[state]
                    else
                      next[state] =
                        event.target.value === 'all'
                          ? 'all'
                          : (mentionText[state] || '').split(/[,，\s]+/).filter(Boolean)
                    update('mention', next)
                  }}
                >
                  <option value="none">{t('st_tplMentionNone')}</option>
                  <option value="all">{t('st_tplMentionAll')}</option>
                  <option value="users">{t('st_tplMentionUsers')}</option>
                </select>
              </label>
              {kind === 'users' && (
                <label>
                  {t('st_tplMemberIdLabel')}
                  <input
                    value={mentionText[state] || ''}
                    placeholder={t('st_tplMemberIdPlaceholder')}
                    onChange={(event) => {
                      setMentionText((current) => ({ ...current, [state]: event.target.value }))
                      update('mention', {
                        ...value.mention,
                        [state]: event.target.value.split(/[,，\s]+/).filter(Boolean),
                      })
                    }}
                  />
                </label>
              )}
            </div>
          )
        })}
        <FieldError value={issues.mention} />
      </fieldset>
      <fieldset className="form-section" aria-invalid={!!issues.buttons}>
        <legend>{t('st_tplButtonsLegend')}</legend>
        {(value.buttons || []).map((button, index) => (
          <div className="editable-row" key={index}>
            <label>
              {t('st_tplButtonTextLabel')}
              <input
                value={button.text}
                onChange={(event) =>
                  update(
                    'buttons',
                    value.buttons!.map((item, i) =>
                      i === index ? { ...item, text: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <label>
              {t('st_tplButtonUrlLabel')}
              <input
                value={button.url}
                placeholder="https://"
                onChange={(event) =>
                  update(
                    'buttons',
                    value.buttons!.map((item, i) =>
                      i === index ? { ...item, url: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <button
              className="button"
              aria-label={t('st_tplRemoveButtonAria', { index: index + 1 })}
              onClick={() =>
                update(
                  'buttons',
                  value.buttons!.filter((_, i) => i !== index),
                )
              }
            >
              {t('st_tplRemoveBtn')}
            </button>
          </div>
        ))}
        <button
          className="button"
          onClick={() => update('buttons', [...(value.buttons || []), { text: '', url: '' }])}
        >
          {t('st_tplAddButton')}
        </button>
        <FieldError value={issues.buttons} />
      </fieldset>
      <label className="form-field">
        {t('st_tplNoteLabel')}
        <textarea
          aria-label={t('st_tplNoteLabel')}
          rows={3}
          value={value.note || ''}
          aria-invalid={!!issues.note}
          onChange={(event) => update('note', event.target.value)}
        />
        <FieldError value={issues.note} />
      </label>
    </>
  )
}
