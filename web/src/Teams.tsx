/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { ReadOnlyNote } from './access'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { getLocaleOption, useI18n } from './i18n'
import { useAppEnv, useAppLive } from './state'
import { copyTeamText, teamPath, useTeamResource } from './team'
import type { Joined, Member, Share, Team } from './team'
import { SharedTeamList } from './SharedTeams'
import { Empty, ErrorNotice, Panel } from './ui'
import './teams.css'

const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback)

function sharePrefill() {
  return new URLSearchParams(window.location.hash.split('?')[1] || '').get('share') || ''
}

export function Teams() {
  const { scope } = useAppEnv()
  const { t } = useI18n()
  const [prefill] = useState(sharePrefill)
  return (
    <div className="team-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">TEAMS</p>
          <h1>{t('vw_sharedTeamsManageBtn')}</h1>
          <p className="muted">{t('vw_teamsPageLead')}</p>
        </div>
        {scope === 'admin' && (
          <a className="button primary" href="#/teams/join">
            {t('vw_teamsJoinInviteBtn')}
          </a>
        )}
      </div>
      {scope === 'admin' ? (
        <OwnerTeams prefill={prefill} />
      ) : (
        <ReadOnlyNote need="admin" what={t('vw_teamsReadOnlyManage')} />
      )}
      <h2>{t('vw_sharedTeamsTitle')}</h2>
      <SharedTeamList />
      {scope === 'admin' && <JoinedSettings />}
    </div>
  )
}

function OwnerTeams({ prefill }: { prefill: string }) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const teams = useTeamResource((signal) => api.request<Team[]>('/teams', { signal }), [api])
  const [selected, setSelected] = useState('')
  const [create, setCreate] = useState(false)
  const [name, setName] = useState('')
  const [owner, setOwner] = useState(() => t('vw_teamsDefaultOwner'))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const current = selected || teams.value?.[0]?.id || ''
  const save = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const value = await api.request<Team>('/teams', {
        method: 'POST',
        body: JSON.stringify({ name, ownerName: owner }),
      })
      setSelected(value.id)
      setCreate(false)
      setName('')
      teams.reload()
    } catch (err) {
      setError(messageOf(err, t('vw_teamsOpFailed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Panel
        title={t('vw_teamsOwnedTitle')}
        extra={
          <button className="button small-button" onClick={() => setCreate(!create)}>
            {t('vw_teamsNewTeamBtn')}
          </button>
        }
      >
        <div className="team-padding">
          <ErrorNotice message={teams.error || error} />
          {teams.value?.length ? (
            <label>
              {t('vw_teamsSelectTeam')}
              <select
                aria-label={t('vw_teamsSelectTeam')}
                value={current}
                onChange={(e) => setSelected(e.target.value)}
              >
                {teams.value.map((team) => (
                  <option key={team.id} value={team.id}>
                    {team.name} · {team.ownerName}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="muted">{t('vw_teamsNoOwnedHint')}</p>
          )}
          {create && (
            <form className="team-form" onSubmit={(e) => void save(e)}>
              <label>
                {t('vw_teamsFieldName')}
                <input required maxLength={128} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                {t('vw_teamsFieldOwnerName')}
                <input required maxLength={128} value={owner} onChange={(e) => setOwner(e.target.value)} />
              </label>
              <button className="button primary" disabled={busy}>
                {t('vw_teamsCreateTeamBtn')}
              </button>
            </form>
          )}
        </div>
      </Panel>
      {prefill && !teams.value?.length && !teams.loading && (
        <p className="notice">{t('vw_teamsPrefillNotice', { board: prefill })}</p>
      )}
      {current && <OwnerTeam key={current} team={current} prefill={prefill} />}
    </>
  )
}

function OwnerTeam({ team, prefill }: { team: string; prefill: string }) {
  const { api } = useAppEnv()
  const { lang, t } = useI18n()
  const locale = getLocaleOption(lang).intlLocale
  const members = useTeamResource(
    (signal) => api.request<Member[]>('/teams/' + teamPath(team) + '/members', { signal }),
    [api, team],
  )
  const shares = useTeamResource(
    (signal) => api.request<Share[]>('/shares?team=' + teamPath(team), { signal }),
    [api, team],
  )
  const [inviteName, setInviteName] = useState('')
  const [ttl, setTTL] = useState('24h')
  const [invite, setInvite] = useState<{ invitation: string; fingerprint: string; expiresAt: number }>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<Share>()
  const [newShare, setNewShare] = useState(!!prefill)
  const activeMembers = members.value?.filter((member) => !member.revokedAt) || []
  const action = async (path: string, method: string) => {
    setError('')
    setBusy(true)
    try {
      await api.request(path, { method })
      members.reload()
      shares.reload()
    } catch (err) {
      setError(messageOf(err, t('vw_teamsOpFailed')))
    } finally {
      setBusy(false)
    }
  }
  const generate = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    setInvite(undefined)
    setNotice('')
    try {
      setInvite(
        await api.request('/teams/' + teamPath(team) + '/invites', {
          method: 'POST',
          body: JSON.stringify({ name: inviteName, ttl }),
        }),
      )
    } catch (err) {
      setError(messageOf(err, t('vw_teamsOpFailed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <ErrorNotice message={error} />
      <Panel title={t('vw_teamsInvitePanelTitle')}>
        <div className="team-padding">
          <form className="team-form" onSubmit={(e) => void generate(e)}>
            <label>
              {t('vw_teamsInviteDeviceName')}
              <input
                required
                value={inviteName}
                maxLength={128}
                onChange={(e) => setInviteName(e.target.value)}
              />
            </label>
            <label>
              {t('vw_teamsInviteTtl')}
              <select
                aria-label={t('vw_teamsInviteTtl')}
                value={ttl}
                onChange={(e) => setTTL(e.target.value)}
              >
                <option value="1h">{t('vw_teamsTtl1h')}</option>
                <option value="24h">{t('vw_teamsTtl24h')}</option>
                <option value="72h">{t('vw_teamsTtl72h')}</option>
              </select>
            </label>
            <button className="button primary" disabled={busy}>
              {t('vw_teamsGenerateInviteBtn')}
            </button>
          </form>
          {invite && (
            <div className="team-form">
              <p>
                {t('vw_teamsCaFingerprintLabel')}
                <strong className="mono">{invite.fingerprint}</strong>
              </p>
              <p className="small muted">
                {t('vw_teamsInviteHint', { time: new Date(invite.expiresAt).toLocaleString(locale) })}
              </p>
              <label>
                {t('vw_teamsFullInviteLabel')}
                <textarea aria-label={t('vw_teamsFullInviteLabel')} readOnly value={invite.invitation} />
              </label>
              <button
                className="button"
                onClick={() =>
                  void copyTeamText(invite.invitation)
                    .then(() => setNotice(t('vw_teamsInviteCopiedNotice')))
                    .catch((err) => setNotice(messageOf(err, t('vw_teamsOpFailed'))))
                }
              >
                {t('vw_teamsCopyInviteBtn')}
              </button>
              {notice && <p role="status">{notice}</p>}
            </div>
          )}
        </div>
      </Panel>
      <Panel title={t('vw_teamsMembersPanelTitle')}>
        <div className="team-padding team-owner-list">
          <ErrorNotice message={members.error} />
          {members.value?.map((member) => (
            <article className="team-entry" key={member.id}>
              <strong>
                {member.name} {member.revokedAt ? t('vw_teamsMemberRevokedSuffix') : ''}
              </strong>
              <span className="mono">{member.id}</span>
              <p className="small muted">
                {member.lastAccess
                  ? t('vw_teamsMemberLastAccess', { time: new Date(member.lastAccess).toLocaleString(locale) })
                  : t('vw_teamsMemberNeverAccessed')}{' '}
                · {t('vw_teamsMemberAccessCount', { count: member.accessCount })}
              </p>
              {!member.revokedAt && (
                <button
                  className="button small-button"
                  disabled={busy}
                  onClick={() =>
                    void action('/teams/' + teamPath(team) + '/members/' + teamPath(member.id), 'DELETE')
                  }
                >
                  {t('vw_teamsRemoveMemberBtn', { name: member.name })}
                </button>
              )}
            </article>
          ))}
          {members.value?.length === 0 && <Empty title={t('vw_teamsNoMembers')} />}
        </div>
      </Panel>
      <Panel
        title={t('vw_teamsSharesPanelTitle')}
        extra={
          <button
            className="button small-button"
            onClick={() => {
              setEditing(undefined)
              setNewShare(true)
            }}
          >
            {t('vw_teamsNewShareBtn')}
          </button>
        }
      >
        <div className="team-padding team-owner-list">
          <ErrorNotice message={shares.error} />
          {shares.value
            ?.filter((share) => !share.revokedAt)
            .map((share) => (
              <article className="team-entry" key={share.id}>
                <strong>{share.dashboardId}</strong>
                <span className="mono">{share.id}</span>
                <p className="small">
                  {share.panels?.length
                    ? t('vw_teamsSharePanelsSome', { names: share.panels.join(t('vw_listSep')) })
                    : t('vw_teamsSharePanelsAll')}{' '}
                  ·{' '}
                  {share.collectors
                    ? t('vw_teamsShareHostsSome', { names: share.collectors.join(t('vw_listSep')) })
                    : t('vw_teamsShareHostsAll')}{' '}
                  ·{' '}
                  {share.targets
                    ? t('vw_teamsShareTargetsSome', { names: share.targets.join(t('vw_listSep')) })
                    : t('vw_teamsShareTargetsAll')}{' '}
                  ·{' '}
                  {share.members
                    ? t('vw_teamsShareMembersSome', { count: share.members.length })
                    : t('vw_teamsShareMembersAll')}
                </p>
                <div className="row-actions">
                  <button
                    className="button small-button"
                    onClick={() => {
                      setEditing(share)
                      setNewShare(false)
                    }}
                  >
                    {t('vw_teamsEditShareBtn')}
                  </button>
                  <button
                    className="button small-button"
                    disabled={busy}
                    onClick={() => void action('/shares/' + teamPath(share.id), 'DELETE')}
                  >
                    {t('vw_teamsRevokeShareBtn')}
                  </button>
                </div>
              </article>
            ))}
          {shares.value?.every((share) => !!share.revokedAt) && <Empty title={t('vw_teamsNoActiveShares')} />}
        </div>
      </Panel>
      {(editing || newShare) && (
        <ShareEditor
          key={editing?.id || team + ':new'}
          team={team}
          members={activeMembers}
          original={editing}
          initialDashboard={editing ? '' : prefill}
          onClose={() => {
            setEditing(undefined)
            setNewShare(false)
          }}
          onSave={() => {
            setEditing(undefined)
            setNewShare(false)
            shares.reload()
          }}
        />
      )}
    </>
  )
}

function Selection({
  title,
  all,
  setAll,
  selected,
  setSelected,
  values,
}: {
  title: string
  all: boolean
  setAll: (v: boolean) => void
  selected: string[]
  setSelected: (v: string[]) => void
  values: { id: string; name: string }[]
}) {
  const { t } = useI18n()
  return (
    <fieldset>
      <legend>{title}</legend>
      <label className="team-check">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
        {t('vw_teamsSelectAllPrefix', { title })}
      </label>
      {!all && (
        <div className="team-choice-list">
          {values.map((item) => (
            <label key={item.id} className="team-check">
              <input
                type="checkbox"
                checked={selected.includes(item.id)}
                onChange={(e) =>
                  setSelected(
                    e.target.checked ? [...selected, item.id] : selected.filter((v) => v !== item.id),
                  )
                }
              />
              {item.name}
            </label>
          ))}
          {values.length === 0 && <p className="muted">{t('vw_teamsNoChoicesHint')}</p>}
        </div>
      )}
    </fieldset>
  )
}

function ShareEditor({
  team,
  members,
  original,
  initialDashboard = '',
  onClose,
  onSave,
}: {
  team: string
  members: Member[]
  original?: Share
  initialDashboard?: string
  onClose: () => void
  onSave: () => void
}) {
  const { api } = useAppEnv()
  const { data } = useAppLive()
  const { t } = useI18n()
  const pages = useTeamResource(
    (signal) =>
      api.request<{ id: string; title: string; html?: boolean; error: string | null }[]>('/dashboards', {
        signal,
      }),
    [api],
    0,
  )
  const [dashboard, setDashboard] = useState(original?.dashboardId || initialDashboard)
  const definition = useTeamResource(
    (signal) =>
      dashboard
        ? api.request<{ panels: { id: string; title: string }[]; error: string | null }>(
            '/dashboards/' + teamPath(dashboard),
            { signal },
          )
        : Promise.resolve({ panels: [], error: null }),
    [api, dashboard],
    0,
  )
  const [allPanels, setAllPanels] = useState(!original?.panels?.length),
    [panels, setPanels] = useState(original?.panels || [])
  const [allCollectors, setAllCollectors] = useState(!original?.collectors),
    [collectors, setCollectors] = useState(original?.collectors || [])
  const [allTargets, setAllTargets] = useState(!original?.targets),
    [targets, setTargets] = useState(original?.targets || [])
  const [allMembers, setAllMembers] = useState(!original?.members),
    [selectedMembers, setSelectedMembers] = useState(original?.members || [])
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const save = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    if (
      (!allPanels && !panels.length) ||
      (!allCollectors && !collectors.length) ||
      (!allTargets && !targets.length) ||
      (!allMembers && !selectedMembers.length)
    ) {
      setError(t('vw_teamsShareScopeRequiredErr'))
      return
    }
    setBusy(true)
    const input = {
      teamId: team,
      dashboardId: dashboard,
      ...(original ? { revision: original.revision } : {}),
      ...(!allPanels ? { panels } : {}),
      ...(!allCollectors ? { collectors } : {}),
      ...(!allTargets ? { targets } : {}),
      ...(!allMembers ? { members: selectedMembers } : {}),
    }
    try {
      await api.request('/shares' + (original ? '/' + teamPath(original.id) : ''), {
        method: original ? 'PUT' : 'POST',
        body: JSON.stringify(input),
      })
      onSave()
    } catch (err) {
      setError(messageOf(err, t('vw_teamsOpFailed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel
      title={original ? t('vw_teamsEditShareTitle') : t('vw_teamsNewShareTitle')}
      extra={
        <button className="button small-button" onClick={onClose}>
          {t('vw_teamsCancelEditBtn')}
        </button>
      }
    >
      <form className="team-padding team-form" onSubmit={(e) => void save(e)}>
        <ErrorNotice message={error || pages.error || definition.error || definition.value?.error || ''} />
        <label>
          {t('vw_teamsDeclarativeBoard')}
          <select
            aria-label={t('vw_teamsDeclarativeBoard')}
            required
            value={dashboard}
            onChange={(e) => {
              setDashboard(e.target.value)
              setPanels([])
            }}
          >
            <option value="">{t('vw_teamsChooseBoardPlaceholder')}</option>
            {pages.value
              ?.filter((page) => !page.html)
              .map((page) => (
                <option value={page.id} key={page.id} disabled={!!page.error}>
                  {page.title}
                  {page.error ? t('vw_teamsBoardConfigErrSuffix') : ''}
                </option>
              ))}
          </select>
        </label>
        <Selection
          title={t('vw_teamsScopeCards')}
          all={allPanels}
          setAll={setAllPanels}
          selected={panels}
          setSelected={setPanels}
          values={definition.value?.panels.map((p) => ({ id: p.id, name: p.title })) || []}
        />
        <Selection
          title={t('vw_sharedTeamsHost')}
          all={allCollectors}
          setAll={setAllCollectors}
          selected={collectors}
          setSelected={setCollectors}
          values={data?.collectors.map((c) => ({ id: c.id, name: c.hostname + ' · ' + c.id })) || []}
        />
        <Selection
          title={t('vw_teamsScopeTargets')}
          all={allTargets}
          setAll={setAllTargets}
          selected={targets}
          setSelected={setTargets}
          values={data?.definitions.map((item) => ({ id: item.id, name: item.name || item.id })) || []}
        />
        <Selection
          title={t('vw_teamsScopeMembers')}
          all={allMembers}
          setAll={setAllMembers}
          selected={selectedMembers}
          setSelected={setSelectedMembers}
          values={members.map((m) => ({ id: m.id, name: m.name }))}
        />
        <p className="notice small">
          {t('vw_teamsShareSummary', {
            panels: allPanels
              ? t('vw_teamsSharePanelsAll')
              : t('vw_teamsSummaryCardsCount', { count: panels.length }),
            hosts: allCollectors
              ? t('vw_teamsShareHostsAll')
              : t('vw_teamsSummaryHostsCount', { count: collectors.length }),
            targets: allTargets
              ? t('vw_teamsShareTargetsAll')
              : t('vw_teamsSummaryTargetsCount', { count: targets.length }),
            members: allMembers
              ? t('vw_teamsSummaryAllMembers')
              : t('vw_teamsSummarySelectedMembers', { count: selectedMembers.length }),
          })}
        </p>
        <button className="button primary" disabled={busy || !dashboard || !!definition.value?.error}>
          {t('vw_teamsSaveShareBtn')}
        </button>
      </form>
    </Panel>
  )
}

export function TeamJoin() {
  const { api, scope } = useAppEnv()
  const { t } = useI18n()
  const [invitation, setInvitation] = useState('')
  const [preview, setPreview] = useState<{ address: string; fingerprint: string; teamId: string }>()
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const check = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setPreview(undefined)
    setConfirmed(false)
    setBusy(true)
    try {
      setPreview(
        await api.request('/team-joins/preview', { method: 'POST', body: JSON.stringify({ invitation }) }),
      )
    } catch (err) {
      setError(messageOf(err, t('vw_teamsOpFailed')))
    } finally {
      setBusy(false)
    }
  }
  const join = async () => {
    if (!preview || !confirmed) return
    setError('')
    setBusy(true)
    try {
      await api.request('/team-joins', {
        method: 'POST',
        body: JSON.stringify({ invitation, fingerprint: preview.fingerprint }),
      })
      setInvitation('')
      window.location.hash = '#/teams'
    } catch (err) {
      setError(messageOf(err, t('vw_teamsOpFailed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="team-page">
      <div className="breadcrumbs">
        <a href="#/boards">{t('boards')}</a>
        <span>/</span>
        <span>{t('vw_teamsJoinBreadcrumb')}</span>
      </div>
      <div className="page-heading">
        <div>
          <p className="eyebrow">JOIN A TEAM</p>
          <h1>{t('vw_teamsJoinHeading')}</h1>
          <p className="muted">{t('vw_teamsJoinLead')}</p>
        </div>
      </div>
      <Panel title={t('vw_teamsJoinPanelTitle')}>
        <div className="team-padding">
          <ErrorNotice message={error} />
          {scope !== 'admin' ? (
            <ReadOnlyNote need="admin" what={t('vw_teamsJoinBreadcrumb')} />
          ) : (
            <>
              <form className="team-form" onSubmit={(e) => void check(e)}>
                <label>
                  {t('vw_teamsJoinInviteTextarea')}
                  <textarea
                    required
                    maxLength={16384}
                    value={invitation}
                    onChange={(e) => {
                      setInvitation(e.target.value)
                      setPreview(undefined)
                      setConfirmed(false)
                    }}
                  />
                </label>
                <button className="button" disabled={busy || !invitation.trim()}>
                  {t('vw_teamsCheckInviteBtn')}
                </button>
              </form>
              {preview && (
                <div className="team-form">
                  <p>
                    {t('vw_teamsOwnerAddrLabel')}
                    <span className="mono">{preview.address}</span>
                  </p>
                  <p>
                    {t('vw_teamsCaFingerprintLabel')}
                    <strong className="mono">{preview.fingerprint}</strong>
                  </p>
                  <label className="team-check">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    {t('vw_teamsConfirmFpLabel')}
                  </label>
                  <button
                    className="button primary"
                    disabled={busy || !confirmed}
                    onClick={() => void join()}
                  >
                    {t('vw_teamsConfirmJoinBtn')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </Panel>
    </div>
  )
}

function JoinedSettings() {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const source = useTeamResource((signal) => api.request<Joined[]>('/team-joins', { signal }), [api])
  return (
    <Panel title={t('vw_teamsJoinedPanelTitle')}>
      <div className="team-padding team-owner-list">
        <ErrorNotice message={source.error} />
        {source.value?.map((joined) => (
          <JoinedAddress key={joined.id} joined={joined} reload={source.reload} />
        ))}
        {source.value?.length === 0 && <p className="muted">{t('vw_teamsNoLocalMembership')}</p>}
      </div>
    </Panel>
  )
}
function JoinedAddress({ joined, reload }: { joined: Joined; reload: () => void }) {
  const { api } = useAppEnv()
  const { t } = useI18n()
  const [address, setAddress] = useState(joined.address),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const action = async (method: string) => {
    setBusy(true)
    setError('')
    try {
      await api.request('/team-joins/' + teamPath(joined.id), {
        method,
        ...(method === 'PUT' ? { body: JSON.stringify({ address }) } : {}),
      })
      reload()
    } catch (err) {
      setError(messageOf(err, t('vw_teamsOpFailed')))
    } finally {
      setBusy(false)
    }
  }
  return (
    <article className="team-entry">
      <strong>
        {joined.ownerName} · {joined.teamName}
      </strong>
      <span className="mono">{t('vw_teamsLocalMemberId', { id: joined.memberId })}</span>
      <p className="small muted">{t('vw_teamsJoinedAddrHint')}</p>
      <ErrorNotice message={error} />
      <label>
        {t('vw_teamsOwnerHttpsAddr')}
        <input
          aria-label={t('vw_teamsOwnerHttpsAddrAria', { id: joined.id })}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </label>
      <div className="row-actions">
        <button className="button small-button" disabled={busy} onClick={() => void action('PUT')}>
          {t('vw_teamsSaveNewAddrBtn')}
        </button>
        <button className="button small-button" disabled={busy} onClick={() => void action('DELETE')}>
          {t('vw_teamsLeaveTeamBtn')}
        </button>
      </div>
    </article>
  )
}
