/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { type Translate, readActiveClientLocale, translate } from './i18n'
import type { SettingsMessageKey } from './locales/zh-settings'

export type TemplateDefinition = {
  id: string
  name?: string
  extends?: string
  title?: string
  colors?: Record<string, string>
  fields?: string[]
  extraFields?: { label: string; value: string }[]
  mention?: Record<string, 'all' | string[]>
  buttons?: { text: string; url: string }[]
  note?: string
  raw?: unknown
}
export type PreviewResult = { card: unknown; fallback: boolean; truncated: boolean; warning?: string }
export type ValidationIssue = { file: string; line: number; message: string }
export const states: readonly (readonly [string, SettingsMessageKey])[] = [
  ['critical', 'st_tplSevCritical'],
  ['warning', 'st_tplSevWarning'],
  ['info', 'st_tplSevInfo'],
  ['resolved', 'st_tplSevResolved'],
] as const
export const fields: readonly (readonly [string, SettingsMessageKey])[] = [
  ['host', 'st_tplFieldHost'],
  ['target', 'st_tplFieldTarget'],
  ['startedAt', 'st_tplFieldStartedAt'],
  ['duration', 'st_tplFieldDuration'],
  ['value', 'st_tplFieldValue'],
] as const
export const colors: readonly (readonly [string, SettingsMessageKey])[] = [
  ['blue', 'st_tplColorBlue'],
  ['wathet', 'st_tplColorWathet'],
  ['turquoise', 'st_tplColorTurquoise'],
  ['green', 'st_tplColorGreen'],
  ['yellow', 'st_tplColorYellow'],
  ['orange', 'st_tplColorOrange'],
  ['red', 'st_tplColorRed'],
  ['carmine', 'st_tplColorCarmine'],
  ['violet', 'st_tplColorViolet'],
  ['purple', 'st_tplColorPurple'],
  ['indigo', 'st_tplColorIndigo'],
  ['grey', 'st_tplColorGrey'],
] as const
export const variables: readonly (readonly [string, SettingsMessageKey])[] = [
  ['.Alert.Summary', 'st_tplVarSummary'],
  ['.Alert.ID', 'st_tplVarId'],
  ['.Alert.State', 'st_tplVarState'],
  ['.Alert.StartedAt', 'st_tplVarStartedAt'],
  ['.Alert.ResolvedAt', 'st_tplVarResolvedAt'],
  ['.Alert.Duration', 'st_tplVarDuration'],
  ['.Rule.Name', 'st_tplVarRuleName'],
  ['.Target.Name', 'st_tplVarTargetName'],
  ['.Target.Tags', 'st_tplVarTargetTags'],
  ['.Host.Name', 'st_tplVarHostName'],
  ['.Value', 'st_tplVarValue'],
  ['.SeverityIcon', 'st_tplVarSeverityIcon'],
  ['.SeverityText', 'st_tplVarSeverityText'],
  ['.DashboardURL', 'st_tplVarDashboardUrl'],
  ['.Processes', 'st_tplVarProcesses'],
  ['.Events', 'st_tplVarEvents'],
  ['.LogTail', 'st_tplVarLogTail'],
  ['.Diagnosis', 'st_tplVarDiagnosis'],
  ['.Alerts', 'st_tplVarAlerts'],
] as const

export function buildInitialRaw(t?: Translate) {
  const tr: Translate = t ?? ((key, params) => translate(readActiveClientLocale(), key, params))
  return JSON.stringify(
    {
      firing: {
        schema: '2.0',
        header: {
          template: 'carmine',
          title: { tag: 'plain_text', content: '{{.SeverityIcon}} {{.Rule.Name}}' },
        },
        body: { elements: [{ tag: 'markdown', content: '{{.Alert.Summary}}' }] },
      },
      resolved: {
        schema: '2.0',
        header: {
          template: 'green',
          title: {
            tag: 'plain_text',
            content: tr('st_tplRawResolvedTitle', { rule: '{{.Rule.Name}}' }),
          },
        },
        body: {
          elements: [
            {
              tag: 'markdown',
              content: tr('st_tplRawResolvedBody', {
                target: '{{.Target.Name}}',
                duration: '{{.Alert.Duration}}',
              }),
            },
          ],
        },
      },
    },
    null,
    2,
  )
}

export const initialRaw = buildInitialRaw()

export function ruleTemplatePatch(
  rules: Record<string, unknown>[],
  id: string,
  template: string,
  t?: Translate,
) {
  const notFound = t ? t('st_tplRuleNotFound') : translate(readActiveClientLocale(), 'st_tplRuleNotFound')
  if (!rules.some((rule) => rule.id === id)) throw new Error(notFound)
  return rules.map((rule) => (rule.id === id ? { ...rule, template: template || undefined } : rule))
}
