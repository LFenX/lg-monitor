/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { lazy, Suspense } from 'react'
import { Avatar, avatarStills, byOwner, numberedAvatars, resolveAvatarUrlSync } from './AvatarBadge'
import type { AvatarPickerProps } from './AvatarPickerDialog'
import { ensureLocaleNamespace } from './i18n'

export { Avatar, byOwner }

/*
 * Lightweight barrel for avatar helpers and lazy-loaded picker/profile UI.
 * Keeping critters SVG generation, canvas shrinking, and picker dialogs behind dynamic import
 * ensures initial boot only loads the compact AvatarBadge renderer.
 */

const CRITTER_SPECIES = ['cat', 'bear', 'bunny', 'fox', 'panda', 'frog', 'chick', 'pig'] as const
const CRITTER_KEYS = CRITTER_SPECIES.flatMap((species) =>
  Array.from({ length: 5 }, (_, index) => 'lg-' + species + '-' + (index + 1)),
)

/* The sets as the picker shows them; every key here is one the server accepts. */
export const avatarSets: { id: string; label: string; keys: string[] }[] = [
  { id: 'critters', label: 'critters', keys: CRITTER_KEYS },
  { id: 'lorelei', label: 'lorelei', keys: numberedAvatars('lorelei-') },
  { id: 'anime', label: 'anime', keys: avatarStills },
  { id: 'moving', label: 'moving', keys: numberedAvatars('huaji-') },
]

/* Another bundled avatar than the current one, for anything that can be given a fresh face. */
export function randomAvatar(current = '') {
  const choices = avatarSets.flatMap((set) => set.keys).filter((key) => key !== current)
  return choices[Math.floor(Math.random() * choices.length)] || current
}

export function avatarSrc(value: string | undefined, seed = '') {
  return resolveAvatarUrlSync(value, seed) || ''
}

const LazyAvatarPicker = lazy(() =>
  Promise.all([import('./AvatarPickerDialog'), ensureLocaleNamespace('views')]).then(([mod]) => ({
    default: mod.AvatarPickerDialog,
  })),
)

const LazyProfileCard = lazy(() =>
  Promise.all([import('./AvatarPickerDialog'), ensureLocaleNamespace('views')]).then(([mod]) => ({
    default: mod.ProfileCardPanel,
  })),
)

export function AvatarPicker(props: AvatarPickerProps) {
  return (
    <Suspense fallback={null}>
      <LazyAvatarPicker {...props} />
    </Suspense>
  )
}

export function ProfileCard() {
  return (
    <Suspense fallback={null}>
      <LazyProfileCard />
    </Suspense>
  )
}

export async function shrinkAvatar(file: File): Promise<string> {
  const mod = await import('./AvatarPickerDialog')
  return mod.shrinkAvatar(file)
}
