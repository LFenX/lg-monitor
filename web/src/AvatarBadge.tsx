/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useEffect, useState } from 'react'
import { useI18n } from './i18n'
import type { LANOutgoing } from './types'
import './avatar.css'

/*
 * Lightweight avatar renderer shared by the shell header, sidebar, boards, and account menu.
 * Heavy avatar picker UI, canvas image shrinking, and SVG critter drawing stay in lazy modules.
 */

const files = import.meta.glob('./avatars/*.{webp,jpg,gif,svg}', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>

export const avatarPresets: Record<string, string> = Object.fromEntries(
  Object.entries(files).map(([path, url]) => [path.replace(/^.*\/|\.\w+$/g, ''), url]),
)

export function numberedAvatars(prefix: string): string[] {
  return Object.keys(avatarPresets)
    .filter((key) => key.startsWith(prefix))
    .sort((a, b) => Number(a.slice(prefix.length)) - Number(b.slice(prefix.length)))
}

export const avatarStills = numberedAvatars('fiora-')

const CRITTER_KEY_RE = /^lg-[a-z]+-[1-5]$/

let critterResolver: ((key: string) => string) | null = null
let critterPromise: Promise<(key: string) => string> | null = null

export function registerCritterResolver(resolver: (key: string) => string) {
  critterResolver = resolver
}

function loadCritterResolver(): Promise<(key: string) => string> {
  if (critterResolver) return Promise.resolve(critterResolver)
  if (!critterPromise) {
    critterPromise = import('./critters')
      .then((mod) => {
        critterResolver = mod.critterSrc
        return mod.critterSrc
      })
      .finally(() => {
        critterPromise = null
      })
  }
  return critterPromise
}

function hashSeed(value: string) {
  let result = 2166136261
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index)
    result = Math.imul(result, 16777619)
  }
  return result >>> 0
}

export function resolveAvatarUrlSync(value: string | undefined, seed = ''): string | null {
  if (value?.startsWith('data:image/')) return value
  if (value && Object.hasOwn(avatarPresets, value)) return avatarPresets[value]
  if (value && CRITTER_KEY_RE.test(value)) {
    if (critterResolver) {
      const critter = critterResolver(value)
      if (critter) return critter
    } else {
      return null
    }
  }
  // Discovery can show a short fingerprint before the directory returns the full one.
  const fingerprint = seed.replace(/[-:]/g, '')
  const initial = /^(?:[a-f0-9]{16}|[a-f0-9]{64})$/i.test(fingerprint)
    ? fingerprint.slice(0, 16).toUpperCase()
    : seed
  return avatarPresets[avatarStills[hashSeed(initial || 'lgmon') % avatarStills.length]] || ''
}

export function Avatar({
  value,
  seed,
  size = 24,
  label,
}: {
  value?: string
  seed?: string
  size?: number
  label?: string
}) {
  const { t } = useI18n()
  const [broken, setBroken] = useState('')
  const [, setCritterVersion] = useState(0)

  const needsCritter = !!value && CRITTER_KEY_RE.test(value) && !critterResolver
  useEffect(() => {
    if (!needsCritter) return
    let active = true
    void loadCritterResolver().then(() => {
      if (active) setCritterVersion((v) => v + 1)
    })
    return () => {
      active = false
    }
  }, [needsCritter])

  const src = resolveAvatarUrlSync(value, seed)
  if (!src || broken === src)
    return (
      <span
        className="lm-avatar fallback"
        style={{ width: size, height: size, fontSize: size * 0.46 }}
        aria-hidden
      >
        {(label || seed || '?').trim().slice(0, 1).toUpperCase()}
      </span>
    )
  return (
    <img
      className="lm-avatar"
      src={src}
      width={size}
      height={size}
      alt={label ? t('vw_avatarOf', { label }) : ''}
      aria-hidden={label ? undefined : true}
      draggable={false}
      loading="lazy"
      decoding="async"
      onError={() => setBroken(src)}
    />
  )
}

/* Other people's boards, one group per person (their computer's fingerprint), in the order first seen. */
export function byOwner(items: LANOutgoing[]): [string, LANOutgoing[]][] {
  const groups = new Map<string, LANOutgoing[]>()
  for (const item of items) {
    let list = groups.get(item.fingerprint)
    if (!list) {
      list = []
      groups.set(item.fingerprint, list)
    }
    list.push(item)
  }
  return [...groups]
}
