/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { Lang, Translate } from './i18n'

/*
 * Translates structured status strings emitted by the Go backend (watching summaries, match/probe
 * reasons, rule descriptions, notifier labels, and history notices) when the UI is in English.
 * In Chinese mode the original string is returned unchanged so Chinese output never drifts.
 */

export function localizeWatchingItem(item: string, lang: Lang, t: Translate): string {
  if (lang !== 'en' || !item) return item
  let m: RegExpExecArray | null
  if ((m = /^端口\s+(\d+)$/.exec(item))) return t('watchPort', { port: m[1] })
  if ((m = /^网址\s+(.+)$/.exec(item))) return t('watchUrl', { url: m[1] })
  if ((m = /^进程\s+(.+)$/.exec(item))) return t('watchProcess', { name: m[1] })
  if ((m = /^服务\s+(.+)$/.exec(item))) return t('watchService', { name: m[1] })
  if ((m = /^计划任务\s+(.+)$/.exec(item))) return t('watchTask', { name: m[1] })
  if ((m = /^程序目录\s+(.+)$/.exec(item))) return t('watchExeDir', { dir: m[1] })
  if ((m = /^脚本\s+(.+)$/.exec(item))) return t('watchScript', { name: m[1] })
  if (item === '自定义匹配条件') return t('watchCustom')
  if (item === '批处理任务') return t('watchJob')
  if ((m = /^每天\s+(.+)$/.exec(item))) return t('watchDailyAt', { time: m[1] })
  return item
}

export function localizeWatchingList(items: string[], lang: Lang, t: Translate): string[] {
  if (lang !== 'en') return items
  return items.map((item) => localizeWatchingItem(item, lang, t))
}

export function localizeReason(text: string | undefined, lang: Lang, t: Translate): string {
  if (!text) return ''
  if (lang !== 'en') return text

  let m: RegExpExecArray | null
  if (text === '正常') return t('healthUp')
  if (text === '异常') return t('healthDown')
  if (text === '监控已暂停') return t('reasonMonitorPaused')
  if (text === '没有找到匹配的进程') return t('reasonNoProcess')
  if (text === '进程命令行不匹配') return t('reasonCmdlineMismatch')
  if (text === '进程名匹配，但命令行不匹配') return t('reasonProcCmdlineMismatch')
  if (text === '进程目录不匹配') return t('reasonDirMismatch')
  if (text === '服务状态不可读取，请检查采集器的服务查询权限') return t('reasonServiceUnreadable')
  if (text === '服务正在运行，但服务进程信息尚不可用，请等待下次采集') return t('reasonServiceProcPending')
  if (text === '等待第一次访问结果') return t('reasonWaitingFirstProbe')
  if (text === '等待第一次读取计划任务（约一分钟）') return t('reasonWaitingFirstTask')
  if (text === '网址访问正常') return t('reasonUrlOk')
  if (text === 'HTTP 探测请求失败，请检查地址、网络或证书') return t('reasonHttpReqFailed')
  if (text === 'HTTP 探测请求失败：超时，请检查服务响应或增大 timeout') return t('reasonHttpTimeout')
  if (text === 'HTTP 探测请求失败：已取消') return t('reasonHttpCanceled')
  if (text === 'HTTP 探测未收到响应') return t('reasonHttpNoResponse')
  if (text === 'HTTP 探测地址无效') return t('reasonHttpInvalidUrl')
  if (text === 'TCP 探测连接失败，请检查地址、网络或证书') return t('reasonTcpFailed')
  if (text === 'TCP 探测连接失败：超时，请检查服务响应或增大 timeout') return t('reasonTcpTimeout')
  if (text === 'TCP 探测未建立连接') return t('reasonTcpNoConn')
  if (text === 'HTTPS 证书已过期') return t('reasonCertExpired')
  if (text === 'HTTPS 证书尚未生效') return t('reasonCertNotYetValid')
  if (text === 'HTTPS 证书域名不符') return t('reasonCertHostname')
  if (text === 'HTTPS 证书颁发者不受信任') return t('reasonCertUntrusted')
  if (text === '采集器离线或上报中断，还没有收到这台电脑的采样；请查看采集器状态和日志')
    return t('reasonCollectorOfflineNoData')
  if (text === '采集器离线或上报中断，数据已停止更新；时间为最后一次有效采样')
    return t('reasonCollectorOfflineStale')
  if (text === '设备离线，状态可能过时') return t('reasonDeviceOfflineStale')
  if (text === '这台电脑上已经没有这个服务') return t('reasonLocalServiceMissing')
  if (text === '那台设备上已经没有这个服务') return t('reasonRemoteServiceMissing')
  if (text === '没有登录云账号，读不到其他设备的状态') return t('reasonNoCloudAccount')
  if (text === '这台设备已经不在当前账号下') return t('reasonDeviceNotInAccount')

  if ((m = /^没有在监听\s+(\d+)$/.exec(text))) return t('reasonPortNotListening', { port: m[1] })
  if ((m = /^进程名匹配，但没有在监听\s+(\d+)$/.exec(text))) return t('reasonProcNotListening', { port: m[1] })
  if ((m = /^匹配条件已满足，但该进程没有在监听\s+(\d+)$/.exec(text)))
    return t('reasonMatchNotListening', { port: m[1] })
  if ((m = /^匹配到\s+(\d+)\s+个进程$/.exec(text))) return t('reasonMatchedProcesses', { count: m[1] })
  if ((m = /^端口\s+(\d+)\s+由\s+PID\s+(.+)\s+监听，进程信息不可用$/.exec(text)))
    return t('reasonPortPidUnavailable', { port: m[1], pids: m[2].replace(/、/g, ', ') })
  if ((m = /^进程\s+(.+)（PID\s+(\d+)）的命令行读取不到（权限不足）/.exec(text)))
    return t('reasonCmdlineDenied', { name: m[1], pid: m[2] })
  if ((m = /^进程\s+(.+)（PID\s+(\d+)）的\s+(.+)\s+条件读取不到/.exec(text)))
    return t('reasonDirDenied', { name: m[1], pid: m[2], field: m[3] })
  if ((m = /^服务\s+(.+)\s+已停止$/.exec(text))) return t('reasonServiceStopped', { name: m[1] })
  if ((m = /^服务\s+(.+)\s+不存在$/.exec(text))) return t('reasonServiceMissing', { name: m[1] })
  if ((m = /^服务\s+(.+)\s+正在运行$/.exec(text))) return t('reasonServiceRunning', { name: m[1] })
  if ((m = /^服务\s+(.+)\s+的状态为\s+(.+)，请等待状态稳定$/.exec(text)))
    return t('reasonServiceState', { name: m[1], state: m[2] })
  if ((m = /^HTTP 状态码\s+(\d+)\s+不符合期望\s+(.+)$/.exec(text)))
    return t('reasonHttpStatus', { code: m[1], expected: m[2] })
  if ((m = /^HTTPS 证书已过期（(.+)）$/.exec(text))) return t('reasonCertExpiredOn', { date: m[1] })
  if ((m = /^访问失败：(.+)$/.exec(text)))
    return t('reasonProbeFailed', { detail: localizeReason(m[1], lang, t) })
  if ((m = /^采集器离线或上报中断，数据已停止更新；最后一次结果：(.+)$/.exec(text)))
    return t('reasonCollectorOfflineLast', { last: localizeReason(m[1], lang, t) })
  if ((m = /^事件文件读不了：(.+)$/.exec(text))) return t('reasonEventFileUnreadable', { detail: m[1] })
  if ((m = /^docker stats 失败：(.+)$/.exec(text)))
    return t('reasonDockerStatsFailed', { detail: m[1].replace(/：/g, ': ') })
  if ((m = /^docker stats 输出格式无法识别：(.+)$/.exec(text)))
    return t('reasonDockerStatsInvalid', { detail: m[1] })
  if (text === '端口未监听') return t('reasonAlertPortClosed')
  if (text === '进程不在') return t('reasonAlertProcessAbsent')
  if (text === '服务已停止') return t('reasonAlertServiceStopped')
  if (text === '采集器失联，请检查采集器进程与网络') return t('reasonAlertCollectorLost')
  if (text === '规则已删除或修改，告警已关闭') return t('reasonAlertRuleClosed')
  if (text === '监控已暂停，告警已关闭') return t('reasonAlertPausedClosed')
  if ((m = /^第\s*(\d+)\s*个探测失败：(.+)$/.exec(text)))
    return t('reasonAlertProbeFailed', { num: m[1], detail: localizeReason(m[2], lang, t) })
  if ((m = /^第\s*(\d+)\s*个脚本检查失败：(.+)$/.exec(text)))
    return t('reasonAlertScriptFailed', { num: m[1], detail: localizeReason(m[2], lang, t) })
  if ((m = /^指标\s+(\S+)\s+当前\s+(\S+)，条件\s+(\S+)\s+(\S+)$/.exec(text)))
    return t('reasonAlertMetricCond', { metric: m[1], value: m[2], op: m[3], threshold: m[4] })
  if ((m = /^证书已于（(.+)）过期$/.exec(text))) return t('reasonAlertCertExpired', { date: m[1] })
  if ((m = /^证书将在\s+(\d+)\s+天后到期（(.+)）$/.exec(text)))
    return t('reasonAlertCertExpiring', { days: m[1], date: m[2] })
  // Rule engine alert summary: "<ruleName>：<body...>"
  if ((m = /^([^：]+)：(.+)$/.exec(text))) {
    const [, prefix, body] = m
    let bm: RegExpExecArray | null
    if ((bm = /^采集器\s+(.+)\s+已恢复连接$/.exec(body)))
      return `${prefix}: ${t('reasonAlertCollectorRecovered', { host: bm[1] })}`
    if ((bm = /^采集器\s+(.+)\s+已失联，请检查采集器进程与网络$/.exec(body)))
      return `${prefix}: ${t('reasonAlertCollectorOffline', { host: bm[1] })}`
    if ((bm = /^(.+)\s+已恢复$/.exec(body)))
      return `${prefix}: ${t('reasonAlertRecovered', { target: bm[1] })}`
    if ((bm = /^(.+?)\s+(端口未监听|进程不在|服务已停止|第\s*\d+\s*个探测失败：.+|第\s*\d+\s*个脚本检查失败：.+|指标\s+\S+\s+当前\s+\S+，条件\s+\S+\s+\S+|证书已于（.+）过期|证书将在\s+\d+\s+天后到期（.+）)$/.exec(body)))
      return `${prefix}: ${bm[1]} — ${localizeReason(bm[2], lang, t)}`
  }
  if (text.startsWith('HTTP 探测地址无效')) return t('reasonHttpInvalidUrl')
  if (text.startsWith('读取 HTTP 探测响应失败')) return t('reasonHttpReadFailed')

  return text
}

export function localizeRuleText(text: string, lang: Lang, t: Translate): string {
  if (lang !== 'en' || !text) return text
  if (text === '计划任务上次运行失败、被禁用或找不到时告警') return t('ruleTextTaskFailed')
  let m: RegExpExecArray | null
  if ((m = /^HTTPS 证书剩余不到\s+(.+?)\s+天时提醒$/.exec(text)))
    return t('ruleTextCertExpiry', { days: m[1] })

  const parseHold = (raw: string) => {
    if (raw === '立即') return t('ruleHoldImmediate')
    const hm = /^持续\s+(.+?)\s+后$/.exec(raw)
    return hm ? t('ruleHoldFor', { duration: hm[1] }) : raw
  }

  if ((m = /^进程消失(.+)告警$/.exec(text))) return t('ruleTextProcessAbsent', { hold: parseHold(m[1]) })
  if ((m = /^端口不再监听(.+)告警$/.exec(text))) return t('ruleTextPortClosed', { hold: parseHold(m[1]) })
  if ((m = /^无法访问(.+)告警$/.exec(text))) return t('ruleTextProbeFailed', { hold: parseHold(m[1]) })
  if ((m = /^Windows 服务停止(.+)告警$/.exec(text)))
    return t('ruleTextServiceStopped', { hold: parseHold(m[1]) })
  if ((m = /^脚本探测报错(.+)告警$/.exec(text))) return t('ruleTextScriptFailed', { hold: parseHold(m[1]) })
  return text
}

export function localizeNotifierName(name: string, lang: Lang, t: Translate): string {
  if (lang !== 'en' || !name) return name
  if (name === '本机 Windows 通知') return t('notifierLocalToast')
  const m = /^飞书\s+(.+)$/.exec(name)
  if (m) return t('notifierFeishu', { name: m[1] })
  return name
}

export function localizeHistoryNotice(text: string | undefined, lang: Lang, t: Translate): string {
  if (!text || lang !== 'en') return text || ''
  const parts: string[] = []
  let rest = text
  const map: [string, Parameters<Translate>[0]][] = [
    ['部分旧汇总缺少持续时长，未计为异常；有原始采样的时段已按 1 分钟重算。', 'historyNoticeLegacyGap'],
    ['状态变化过多，精确时间仅展示最近读取的部分；未展示的时间不推断为正常。', 'historyNoticeTruncated'],
    ['云同步展示最近 24 小时状态摘要；详细历史与告警记录保存在原设备本机。', 'historyNoticeCloud24h'],
    ['云同步展示最近 24 小时状态与精确异常时段；更早历史与告警记录保存在原设备本机。', 'historyNoticeCloudExact'],
    [
      '旧设备仅上传最近 24 小时半小时摘要，异常格仅标明该时段曾有异常，未保留精确起止时间；升级原设备后可同步精确异常时段。',
      'historyNoticeCloudLegacy',
    ],
  ]
  for (const [zhStr, key] of map) {
    if (rest.includes(zhStr)) {
      parts.push(t(key))
      rest = rest.replace(zhStr, '')
    }
  }
  const leftover = rest.trim()
  if (leftover) parts.push(leftover)
  return parts.length ? parts.join(' ') : text
}
