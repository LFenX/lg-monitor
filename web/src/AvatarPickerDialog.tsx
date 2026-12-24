/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useRef, useState } from 'react'
import { useGate } from './access'
import { Avatar, avatarStills, numberedAvatars, registerCritterResolver } from './AvatarBadge'
import { critterKeys, critterSrc } from './critters'
import { Glyph } from './glyphs'
import { type MessageKey, readActiveClientLocale, translate, useI18n } from './i18n'
import { Dialog } from './parts'
import { useApp } from './state'
import type { Profile } from './types'
import { isCoarsePointer } from './viewport'

const avatarSetLabelKeys: Record<string, MessageKey> = {
  critters: 'vw_avatarSetCritters',
  lorelei: 'vw_avatarSetLorelei',
  anime: 'vw_avatarSetAnime',
  moving: 'vw_avatarSetMoving',
}

function buildAvatarSets(): { id: string; label: string; keys: string[] }[] {
  return [
    { id: 'critters', label: 'critters', keys: critterKeys },
    { id: 'lorelei', label: 'lorelei', keys: numberedAvatars('lorelei-') },
    { id: 'anime', label: 'anime', keys: avatarStills },
    { id: 'moving', label: 'moving', keys: numberedAvatars('huaji-') },
  ]
}

const limit = 60 * 1024

function read(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error(translate(readActiveClientLocale(), 'vw_avatarReadFailed')))
    reader.readAsDataURL(file)
  })
}

/*
 * Shrinks a picture to a 160 px square, cut from its middle, so it fits the account and every board refresh.
 * A small GIF is kept as it is, which keeps it moving.
 */
export async function shrinkAvatar(file: File): Promise<string> {
  const tr = (key: MessageKey) => translate(readActiveClientLocale(), key)
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error(tr('vw_avatarBadType'))
  if (file.type === 'image/gif' && file.size <= 44 * 1024) return read(file)
  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error(tr('vw_avatarCannotOpen')))
      element.src = url
    })
    const side = Math.min(image.naturalWidth, image.naturalHeight)
    if (!side) throw new Error(tr('vw_avatarCannotOpen'))
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 160
    const context = canvas.getContext('2d')
    if (!context) throw new Error(tr('vw_avatarNoCanvas'))
    context.drawImage(
      image,
      (image.naturalWidth - side) / 2,
      (image.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      160,
      160,
    )
    for (const quality of [0.86, 0.7, 0.5]) {
      let result = canvas.toDataURL('image/webp', quality)
      if (!result.startsWith('data:image/webp')) result = canvas.toDataURL('image/jpeg', quality)
      if (result.length <= limit) return result
    }
    throw new Error(tr('vw_avatarTooLarge'))
  } finally {
    URL.revokeObjectURL(url)
  }
}

export type AvatarPickerProps = {
  value?: string
  seed?: string
  title?: string
  save: (avatar: string) => Promise<unknown>
  close: () => void
}

/*
 * Picking an avatar: the choice up top, large; below it every bundled one by set, or a picture of one's own.
 * Nothing is saved until the confirm button is clicked.
 */
export function AvatarPickerDialog({ value, seed, title, save, close }: AvatarPickerProps) {
  registerCritterResolver(critterSrc)
  const { t } = useI18n()
  const sets = buildAvatarSets()
  const [chosen, setChosen] = useState(value || ''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const custom = chosen.startsWith('data:image/')
  const [set, setSet] = useState(
    () => sets.find((item) => item.keys.includes(value || ''))?.id || sets[0].id,
  )
  const shown = sets.find((item) => item.id === set) || sets[0]
  const setLabel = (id: string, fallback: string) =>
    avatarSetLabelKeys[id] ? t(avatarSetLabelKeys[id]) : fallback
  const shownLabel = setLabel(shown.id, shown.label)
  const pickRandom = (current: string) => {
    const choices = sets.flatMap((item) => item.keys).filter((key) => key !== current)
    return choices[Math.floor(Math.random() * choices.length)] || current
  }
  return (
    <Dialog
      title={title ?? t('vw_avatarPickerTitle')}
      close={close}
      footer={
        <>
          {error && <p className="lm-error">{error}</p>}
          <button className="lm-btn" onClick={close}>
            {t('cancel')}
          </button>
          <button
            className="lm-btn primary"
            disabled={busy || !chosen || chosen === value}
            onClick={() => {
              setBusy(true)
              setError('')
              save(chosen)
                .then(close)
                .catch((err: unknown) => setError(err instanceof Error ? err.message : t('vw_avatarSaveFailed')))
                .finally(() => setBusy(false))
            }}
          >
            {busy ? t('vw_avatarSaving') : t('vw_avatarUseThis')}
          </button>
        </>
      }
    >
      <div className="lm-avatar-picker">
        <div className="lm-avatar-picker-now">
          <Avatar value={chosen} seed={seed} size={72} label={t('vw_avatarSelectedLabel')} />
          <div className="lm-avatar-picker-now-t">
            <b>
              {custom
                ? t('vw_avatarOwnPicture')
                : chosen === value
                  ? t('vw_avatarCurrent')
                  : t('vw_avatarSwitchToThis')}
            </b>
            <span>{t('vw_avatarPreviewHint')}</span>
            <div className="lm-avatar-picker-now-acts">
              <button
                type="button"
                className="lm-btn small"
                onClick={() => {
                  const next = pickRandom(chosen)
                  setChosen(next)
                  setSet(sets.find((item) => item.keys.includes(next))?.id || set)
                }}
              >
                <Glyph name="refresh" size={14} />
                {t('vw_avatarRandomOne')}
              </button>
              <button type="button" className="lm-btn small ghost" onClick={() => file.current?.click()}>
                <Glyph name="upload" size={14} />
                {t('vw_avatarUploadImage')}
              </button>
              <input
                ref={file}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                hidden
                aria-label={t('vw_avatarImageInputAria')}
                onChange={(event) => {
                  const picked = event.target.files?.[0]
                  event.target.value = ''
                  if (!picked) return
                  setError('')
                  shrinkAvatar(picked)
                    .then(setChosen)
                    .catch((err: unknown) =>
                      setError(err instanceof Error ? err.message : t('vw_avatarImageUnusable')),
                    )
                }}
              />
            </div>
          </div>
        </div>
        <div className="lm-avatar-picker-tabs" role="tablist" aria-label={t('vw_avatarCategoriesAria')}>
          {sets.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={item.id === shown.id}
              onClick={() => setSet(item.id)}
            >
              {setLabel(item.id, item.label)}
              <small>{item.keys.length}</small>
            </button>
          ))}
        </div>
        <div
          className="lm-avatar-picker-grid"
          role="listbox"
          aria-label={t('vw_avatarSetGridAria', { label: shownLabel })}
        >
          {shown.keys.map((key, index) => (
            <button
              key={key}
              role="option"
              aria-selected={key === chosen}
              aria-label={shownLabel + ' ' + (index + 1)}
              onClick={() => setChosen(key)}
            >
              <Avatar value={key} size={56} />
              {key === chosen && (
                <span className="lm-avatar-picker-check" aria-hidden="true">
                  <Glyph name="check" size={12} />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  )
}

/* This computer's account: click the avatar for another one, upload a picture, or rename. */
export function ProfileCardPanel() {
  const { api, lan, refresh, showProfile } = useApp()
  registerCritterResolver(critterSrc)
  const { t } = useI18n()
  const gate = useGate()
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [editing, setEditing] = useState(false),
    [picking, setPicking] = useState(false),
    [name, setName] = useState('')
  const nickname = lan?.name || ''
  const put = (body: Record<string, unknown>) =>
    api.request<Profile>('/profile', { method: 'PUT', body: JSON.stringify(body) }).then((saved) => {
      if (saved?.avatar !== undefined) showProfile(saved)
      refresh()
    })
  const save = (what: string, body: Record<string, unknown>) => {
    setBusy(what)
    setError('')
    return put(body)
      .then(() => setEditing(false))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : t('vw_avatarSaveFailed')))
      .finally(() => setBusy(''))
  }
  const shuffle = () => gate('config', t('vw_avatarChangeAction'), () => void save('shuffle', { shuffle: true }))
  const pick = () => gate('config', t('vw_avatarChangeAction'), () => setPicking(true))
  return (
    <section className="lm-profile" aria-label={t('vw_avatarMyAccountAria')}>
      <button
        className="lm-profile-face"
        onClick={pick}
        disabled={!!busy}
        title={t('vw_avatarPickTitle')}
        aria-label={t('vw_avatarMyAvatarAria')}
        data-busy={busy === 'shuffle' || undefined}
      >
        <Avatar value={lan?.avatar} seed={lan?.fingerprint} size={64} />
        <span className="lm-profile-dice" aria-hidden>
          <Glyph name="edit" size={13} />
        </span>
      </button>
      {picking && (
        <AvatarPickerDialog
          value={lan?.avatar}
          seed={lan?.fingerprint}
          save={(avatar) => put({ avatar })}
          close={() => setPicking(false)}
        />
      )}
      <div className="lm-profile-text">
        {editing ? (
          <form
            className="lm-profile-rename"
            onSubmit={(event) => {
              event.preventDefault()
              void save('name', { nickname: name })
            }}
          >
            <input
              className="lm-input"
              maxLength={24}
              value={name}
              autoFocus={!isCoarsePointer()}
              onChange={(event) => setName(event.target.value)}
              aria-label={t('vw_avatarNicknameAria')}
            />
            <button className="lm-btn small primary" disabled={!!busy || !name.trim()}>
              {t('save')}
            </button>
            <button type="button" className="lm-btn small ghost" onClick={() => setEditing(false)}>
              {t('cancel')}
            </button>
          </form>
        ) : (
          <strong className="lm-profile-name">{nickname || '…'}</strong>
        )}
        <p className="lm-muted lm-small">{t('vw_avatarProfileHint')}</p>
        <div className="lm-profile-actions">
          {!editing && (
            <button
              className="lm-btn small"
              onClick={() =>
                gate('config', t('vw_avatarRenameAction'), () => {
                  setName(nickname)
                  setEditing(true)
                })
              }
            >
              {t('vw_avatarRenameAction')}
            </button>
          )}
          <button className="lm-btn small" disabled={!!busy} onClick={pick}>
            <Glyph name="sparkle" size={14} />
            {t('vw_avatarPickerTitle')}
          </button>
          <button className="lm-btn small ghost" disabled={!!busy} onClick={shuffle}>
            {t('vw_avatarShuffleAction')}
          </button>
        </div>
        {error && <p className="lm-error">{error}</p>}
      </div>
    </section>
  )
}
