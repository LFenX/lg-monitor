/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useState } from 'react'
import { useGate } from './access'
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

const count = (done: number, all: number) =>
  all ? (done >= all ? all + ' 段，都已向量化' : done + ' / ' + all + ' 段已向量化') : '还没有'

/*
 * What 波西米亚 can look things up in. Built-in keyword search works without any vector API key;
 * once optional 阿里云百炼 is configured, guides, service cards, and opted-in docs are embedded.
 */
export function KnowledgeSettings() {
  const { api, version } = useApp()
  const gate = useGate()
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const library = useResource(
    (signal) => api.request<Knowledge>('/assistant/knowledge', { signal }),
    [api, version, tick],
  )
  const value = library.value
  if (!value || !Array.isArray(value.docs)) return null
  const choose = (body: Record<string, unknown>, key: string) =>
    gate('config', '选择要向量化的文档', () => {
      setBusy(key)
      setError('')
      api
        .request<Knowledge>('/assistant/knowledge', { method: 'PUT', body: JSON.stringify(body) })
        .then(() => {
          setTick((n) => n + 1)
          setTimeout(() => setTick((n) => n + 1), 2500)
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : '保存失败'))
        .finally(() => setBusy(''))
    })
  return (
    <Group
      title="知识库"
      note={
        <>
          未配置选配的百炼密钥时，波西米亚默认使用内置关键词检索。配置百炼后，可按需开启服务文档向量化，文档改动时仅增量更新变更段落。
          {error && <span className="lm-error"> {error}</span>}
        </>
      }
    >
      <Row title="lgmon 使用说明" hint={count(value.guidesIndexed, value.guides)} />
      <Row
        title="服务资料"
        hint={
          '每个服务一段：说明、角色、监控方式、访问入口和依赖。' +
          count(value.servicesIndexed, value.services)
        }
      />
      {value.docs.length > 1 && (
        <Row title="全部服务文档" hint="一次打开或关闭">
          <button className="set-btn" disabled={!!busy} onClick={() => choose({ all: true }, 'all')}>
            全部向量化
          </button>
          <button className="set-btn" disabled={!!busy} onClick={() => choose({ all: false }, 'none')}>
            全部只用关键词
          </button>
        </Row>
      )}
      {value.docs.map((doc) => (
        <Row
          key={doc.id}
          title={'文档：' + doc.name}
          hint={doc.vectorize ? count(doc.indexed, doc.passages) : doc.passages + ' 段，只按关键词检索'}
        >
          <Switch
            on={doc.vectorize}
            label={'把「' + doc.name + '」的文档纳入向量检索'}
            busy={!!busy}
            flip={() => choose({ docs: { [doc.id]: !doc.vectorize } }, doc.id)}
          />
        </Row>
      ))}
      {!value.docs.length && <Row title="服务文档" hint="还没有服务写了文档。" />}
    </Group>
  )
}
