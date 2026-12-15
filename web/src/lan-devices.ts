/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { RemoteSummaryEntry } from './remote-cache'
import type { BoardInfo, LANBoardCard, LANOutgoing } from './types'

export type ResolvedRemoteDevice = {
  /** Stable per-owner device key ("local" or cloud device ID). */
  deviceKey: string
  /** Explicit device name when known (empty for legacy single-host peers). */
  deviceName: string
  deviceAvatar?: string
  deviceOs?: string
  /** True when the board belongs to a cloud-synced secondary device of the owner. */
  isCloudDevice: boolean
  /** Board title with any redundant trailing " · <deviceName>" stripped. */
  boardLabel: string
}

const CLOUD_BOARD_PREFIX = 'cloud~'

export function parseCloudBoardId(boardId: string): { deviceId: string; boardId: string } | null {
  if (!boardId.startsWith(CLOUD_BOARD_PREFIX)) return null
  const rest = boardId.slice(CLOUD_BOARD_PREFIX.length)
  const sep = rest.indexOf('~')
  if (sep <= 0 || sep === rest.length - 1) return null
  return { deviceId: rest.slice(0, sep), boardId: rest.slice(sep + 1) }
}

export function stripDeviceSuffix(boardName: string, deviceName: string): string {
  const cleanDev = deviceName.trim()
  if (!cleanDev) return boardName
  const suffix = ' · ' + cleanDev
  if (boardName.endsWith(suffix) && boardName.length > suffix.length) {
    return boardName.slice(0, -suffix.length)
  }
  return boardName
}

export function resolveBoardInfoDevice(
  boardId: string,
  boardName: string,
  meta?: Pick<BoardInfo, 'deviceId' | 'deviceName' | 'deviceAvatar' | 'deviceOs'>,
): ResolvedRemoteDevice {
  const cloud = parseCloudBoardId(boardId)
  const metaDevId = meta?.deviceId?.trim() || ''
  let deviceName = meta?.deviceName?.trim() || ''
  let boardLabel = boardName

  if (cloud) {
    if (!deviceName) {
      const idx = boardName.lastIndexOf(' · ')
      if (idx > 0 && idx + 3 < boardName.length) {
        deviceName = boardName.slice(idx + 3).trim()
        boardLabel = boardName.slice(0, idx)
      } else {
        deviceName = cloud.deviceId
      }
    } else {
      boardLabel = stripDeviceSuffix(boardName, deviceName)
    }
    return {
      deviceKey: 'cloud:' + (metaDevId || cloud.deviceId),
      deviceName,
      deviceAvatar: meta?.deviceAvatar,
      deviceOs: meta?.deviceOs,
      isCloudDevice: true,
      boardLabel,
    }
  }

  boardLabel = stripDeviceSuffix(boardName, deviceName)
  return {
    deviceKey: metaDevId ? 'local:' + metaDevId : 'local',
    deviceName,
    deviceAvatar: meta?.deviceAvatar,
    deviceOs: meta?.deviceOs,
    isCloudDevice: false,
    boardLabel,
  }
}

export function resolveRemoteDevice(
  item: Pick<LANOutgoing, 'boardId' | 'boardName'>,
  entry?: RemoteSummaryEntry,
): ResolvedRemoteDevice {
  return resolveBoardInfoDevice(item.boardId, item.boardName, entry?.board?.board)
}

export type RemoteDeviceGroup = {
  key: string
  deviceKey: string
  ownerKey: string
  ownerName: string
  ownerAvatar?: string
  ownerSeed: string
  deviceName: string
  deviceAvatar?: string
  deviceOs?: string
  isCloudDevice: boolean
  items: { item: LANOutgoing; resolved: ResolvedRemoteDevice }[]
}

export function groupOwnerBoardsByDevice(
  ownerKey: string,
  items: LANOutgoing[],
  summaries: Map<string, RemoteSummaryEntry>,
): RemoteDeviceGroup[] {
  const byDev = new Map<string, RemoteDeviceGroup>()
  const ownerName = items[0]?.ownerName || ''
  const ownerAvatar = items[0]?.ownerAvatar
  const ownerSeed = items[0]?.fingerprint || ownerKey

  for (const item of items) {
    const resolved = resolveRemoteDevice(item, summaries.get(item.id))
    const key = ownerKey + '::' + resolved.deviceKey
    let group = byDev.get(key)
    if (!group) {
      group = {
        key,
        deviceKey: resolved.deviceKey,
        ownerKey,
        ownerName,
        ownerAvatar,
        ownerSeed,
        deviceName: resolved.deviceName,
        deviceAvatar: resolved.deviceAvatar,
        deviceOs: resolved.deviceOs,
        isCloudDevice: resolved.isCloudDevice,
        items: [],
      }
      byDev.set(key, group)
    } else {
      if (!group.deviceName && resolved.deviceName) group.deviceName = resolved.deviceName
      if (!group.deviceAvatar && resolved.deviceAvatar) group.deviceAvatar = resolved.deviceAvatar
      if (!group.deviceOs && resolved.deviceOs) group.deviceOs = resolved.deviceOs
    }
    group.items.push({ item, resolved })
  }

  const list = [...byDev.values()]
  // Keep primary local device ahead of secondary cloud-synced devices.
  list.sort((a, b) => Number(a.isCloudDevice) - Number(b.isCloudDevice))
  return list
}

export type PeerDeviceGroup = {
  key: string
  deviceName: string
  deviceAvatar?: string
  deviceOs?: string
  isCloudDevice: boolean
  boards: { board: LANBoardCard; label: string }[]
}

export function groupDirectoryBoardsByDevice(boards: LANBoardCard[], ownerName: string): PeerDeviceGroup[] {
  const byDev = new Map<string, PeerDeviceGroup>()
  for (const board of boards) {
    const resolved = resolveBoardInfoDevice(board.id, board.name, board)
    let group = byDev.get(resolved.deviceKey)
    if (!group) {
      group = {
        key: resolved.deviceKey,
        deviceName: resolved.deviceName || ownerName,
        deviceAvatar: resolved.deviceAvatar,
        deviceOs: resolved.deviceOs,
        isCloudDevice: resolved.isCloudDevice,
        boards: [],
      }
      byDev.set(resolved.deviceKey, group)
    } else {
      if (!group.deviceOs && resolved.deviceOs) group.deviceOs = resolved.deviceOs
      if (!group.deviceAvatar && resolved.deviceAvatar) group.deviceAvatar = resolved.deviceAvatar
    }
    group.boards.push({ board, label: resolved.boardLabel })
  }
  const list = [...byDev.values()]
  list.sort((a, b) => Number(a.isCloudDevice) - Number(b.isCloudDevice))
  return list
}
