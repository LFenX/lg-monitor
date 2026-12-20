/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { useGate } from './access'
import { useI18n } from './i18n'
import type { Translate } from './i18n'
import { Group, Row } from './settings-rows'
import { useApp, useResource } from './state'

type KnowledgeDoc = { id: string; name: string; vectorize: boolean; passages: number; indexed: number }
type Knowledge = {
  asked: boolean
  guides: number
  guidesIndexed: number
  services: number
  servicesIndexed: number
  docs: KnowledgeDoc[]
}

function Switch({ on, label, busy, flip }: { on: boolean; label: string; busy: boolean; flip: () => void }) {
  return (
    <button
      className="lm-switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={busy}
      onClick={flip}
    >
      <i />
    </button>
  )
}

const count = (done: number, all: number, t: Translate) =>
  all
    ? done >= all
      ? t('as_kbAllVectorized', { all })
      : t('as_kbPartVectorized', { done, all })
    : t('as_kbNoneYet')

/*
 * What 波西米亚 can look things up in. Built-in keyword search works without any vector API key;
 * once optional 阿里云百炼 is configured, guides, service cards, and opted-in docs are embedded.
 */
export function KnowledgeSettings() {
  const { api } = useApp()
  const { t } = useI18n()
  const gate = useGate()
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const library = useResource(
    (signal) => api.request<Knowledge>('/assistant/knowledge', { signal }),
    [api, tick],
  )
  const value = library.value
  if (!value || !Array.isArray(value.docs)) return null
  const choose = (body: Record<string, unknown>, key: string) =>
    gate('config', t('as_kbGateChoose'), () => {
      setBusy(key)
      setError('')
      api
        .request<Knowledge>('/assistant/knowledge', { method: 'PUT', body: JSON.stringify(body) })
        .then(() => {
          setTick((n) => n + 1)
          setTimeout(() => setTick((n) => n + 1), 2500)
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : t('as_saveFailed')))
        .finally(() => setBusy(''))
    })
  return (
    <Group
      title={t('as_kbTitle')}
      note={
        <>
          {t('as_kbNote')}
          {error && <span className="lm-error"> {error}</span>}
        </>
      }
    >
      <Row title={t('as_kbGuidesTitle')} hint={count(value.guidesIndexed, value.guides, t)} />
      <Row
        title={t('as_kbServicesTitle')}
        hint={t('as_kbServicesHint', { count: count(value.servicesIndexed, value.services, t) })}
      />
      {value.docs.length > 1 && (
        <Row title={t('as_kbAllDocsTitle')} hint={t('as_kbAllDocsHint')}>
          <button className="set-btn" disabled={!!busy} onClick={() => choose({ all: true }, 'all')}>
            {t('as_kbVectorizeAll')}
          </button>
          <button className="set-btn" disabled={!!busy} onClick={() => choose({ all: false }, 'none')}>
            {t('as_kbKeywordOnlyAll')}
          </button>
        </Row>
      )}
      {value.docs.map((doc) => (
        <Row
          key={doc.id}
          title={t('as_kbDocTitle', { name: doc.name })}
          hint={
            doc.vectorize
              ? count(doc.indexed, doc.passages, t)
              : t('as_kbDocKeywordHint', { count: doc.passages })
          }
        >
          <Switch
            on={doc.vectorize}
            label={t('as_kbDocSwitchAria', { name: doc.name })}
            busy={!!busy}
            flip={() => choose({ docs: { [doc.id]: !doc.vectorize } }, doc.id)}
          />
        </Row>
      ))}
      {!value.docs.length && <Row title={t('as_kbServiceDocsTitle')} hint={t('as_kbNoDocsHint')} />}
    </Group>
  )
}
