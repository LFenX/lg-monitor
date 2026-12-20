/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { CopyBox, useCopy } from './kit'
import { type MessageKey, useI18n } from './i18n'
import { useApp } from './state'
import { Icon } from './ui'
import { AgentCard } from './AgentCard'
import { agentSetup, firstPrompt } from './prompts'

const prompts: ReadonlyArray<readonly [MessageKey, MessageKey]> = [
  ['vw_connectPrompt1Text', 'vw_connectPrompt1Label'],
  ['vw_connectPrompt2Text', 'vw_connectPrompt2Label'],
  ['vw_connectPrompt3Text', 'vw_connectPrompt3Label'],
  ['vw_connectPrompt4Text', 'vw_connectPrompt4Label'],
  ['vw_connectPrompt5Text', 'vw_connectPrompt5Label'],
  ['vw_connectPrompt6Text', 'vw_connectPrompt6Label'],
]

function Prompt({ text, label, instruction }: { text: string; label: string; instruction: string }) {
  const { copied, copy } = useCopy()
  const { t } = useI18n()
  return (
    <li>
      <button onClick={() => copy(instruction)}>
        <Icon name={copied ? 'check' : 'copy'} size={15} />
        <span>{text}</span>
        <small>{copied ? t('copied') : label}</small>
      </button>
    </li>
  )
}

export function Connect() {
  const { guide } = useApp()
  const { lang, t } = useI18n()
  const install = guide?.install
  const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'"
  const command = install
    ? '& ' + quote(install.executable) + ' agent connect --home ' + quote(install.home)
    : 'lgmon agent connect'
  const setup = agentSetup(install, 'all', lang)
  const boardName = t('defaultBoardName')
  const prompt = firstPrompt(boardName, '', setup, '', lang)
  return (
    <div className="fade-in">
      <div className="page-heading">
        <div>
          <p className="eyebrow">CONNECT AN AGENT</p>
          <h1>{t('connectTitle')}</h1>
          <p className="muted">{t('connectLead')}</p>
        </div>
      </div>
      <div className="connect-grid">
        <div>
          <AgentCard title={t('connectAgentTitle')} lead={t('connectAgentLead')} text={prompt} />
          <details className="step-card">
            <summary>{t('manualSetupOptional')}</summary>
            <section className="step-card">
              <h2>
                <span className="num">1</span>
                {t('vw_connectStep1Title')}
              </h2>
              <p>
                {t('vw_connectStep1Desc')}
                {install && !install.personal && (
                  <>
                    <br />
                    <strong style={{ color: 'var(--amber)' }}>{t('vw_connectStep1Admin')}</strong>
                  </>
                )}
              </p>
              <CopyBox text={command} label={t('vw_connectCommandLabel')} />
            </section>
            <section className="step-card">
              <h2>
                <span className="num">2</span>
                {t('vw_connectStep2Title')}
              </h2>
              <p>
                {t('vw_connectStep2Lead')}
                <strong>Claude Code</strong>
                {t('vw_connectStep2And')}
                <strong>Codex</strong>
                {t('vw_connectStep2Cmd')}
                <strong>{t('vw_connectStep2McpTools')}</strong>
                {t('vw_connectStep2Rest')}
              </p>
            </section>
          </details>
          <section className="step-card">
            <h2>{t('vw_connectSayTitle')}</h2>
            <p>{t('vw_connectSayDesc')}</p>
            <ul className="prompt-list">
              {prompts.map(([textKey, labelKey]) => {
                const text = t(textKey)
                return (
                  <Prompt
                    key={textKey}
                    text={text}
                    label={t(labelKey)}
                    instruction={firstPrompt(boardName, '', setup, text, lang)}
                  />
                )
              })}
            </ul>
          </section>
        </div>
        <aside>
          <section className="step-card">
            <h2>{t('vw_connectCanDoTitle')}</h2>
            {/* The same module map the agent reads when it connects. */}
            <ul className="viz-legend" style={{ marginTop: 10 }}>
              {(guide?.modules || []).map((module) => (
                <li key={module.name} style={{ gridTemplateColumns: '1fr' }} title={module.purpose}>
                  <span>
                    <strong>{module.name}</strong>
                    <span className="muted">
                      {' '}
                      — {module.tools.slice(0, 3).join(t('vw_listSep'))}
                      {module.tools.length > 3
                        ? t('vw_connectToolsMore', { count: module.tools.length })
                        : ''}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            <p style={{ marginTop: 12 }}>
              {t('vw_connectToolsSummaryBefore')}
              <code>--tools essential</code>
              {t('vw_connectToolsSummaryAfter')}
            </p>
          </section>
          <section className="step-card">
            <h2>{t('vw_connectSecurityTitle')}</h2>
            <p>{t('vw_connectSecurityDesc')}</p>
            <CopyBox
              text={
                (install ? '& ' + quote(install.executable) : 'lgmon') +
                ' token list --home ' +
                (install ? quote(install.home) : '<home>')
              }
            />
          </section>
        </aside>
      </div>
    </div>
  )
}
