/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense, useMemo } from 'react'
import { AgentCard, AgentCompactPrompt } from './AgentCard'
import { useAgentSetup } from './agent-setup'
import { externalGraph } from './External'
import { useI18n } from './i18n'
import { PageLoading } from './loading'
import { dependencyPrompt, promptChoices } from './prompts'
import { useApp } from './state'
import type { BoardView } from './types'

const BoardDependencyMap = lazy(() =>
  import('./DependencyMap').then((value) => ({ default: value.BoardDependencyMap })),
)

/* The board as a dependency map; lazily loaded so prompt templates and AgentCard stay out of the main bundle. */
export function BoardMapContent({ board, remote = false }: { board: BoardView; remote?: boolean }) {
  const { monitors, guest } = useApp()
  const { lang, t } = useI18n()
  const setup = useAgentSetup('all')
  const all = useMemo(() => {
    if (remote) return board.items
    const graph = externalGraph(board)
    const own = new Map(graph.items.map((item) => [item.id, item]))
    return [...graph.items, ...monitors.filter((monitor) => !own.has(monitor.id)), ...graph.nodes]
  }, [board, monitors, remote])
  const boardIDs = useMemo(() => board.items.map((item) => item.id), [board.items])
  const linked = board.items.some(
    (item) => item.depends?.length || item.dependents?.length || item.external?.length,
  )
  return (
    <div className="lm-map">
      <Suspense fallback={<PageLoading label={t('boardMapDrawing')} />}>
        <BoardDependencyMap
          monitors={all}
          boardItems={boardIDs}
          boardGraph={board.graph}
          label={t('boardMapLabel', { name: board.name })}
        />
      </Suspense>
      {!linked && remote && <p className="lm-muted lm-small">{t('boardMapRemoteEmpty')}</p>}
      {!remote &&
        !guest &&
        (linked ? (
          <AgentCompactPrompt
            label={t('boardMapAgentCompactLabel')}
            title={t('boardMapAgentTitleLinked')}
            lead={t('boardMapAgentLeadLinked')}
            text={dependencyPrompt(board, setup, lang)}
            choices={promptChoices(setup, true, board, lang)}
          />
        ) : (
          <AgentCard
            quiet
            status={false}
            title={t('boardMapAgentTitleEmpty')}
            lead={t('boardMapAgentLeadEmpty')}
            text={dependencyPrompt(board, setup, lang)}
            choices={promptChoices(setup, true, board, lang)}
          />
        ))}
    </div>
  )
}
