/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import type { Lang } from './locales'
import type { BoardInfo, LANOutgoing, LANState, Monitor } from './types'

/*
 * What 波西米亚 offers to talk about, chosen each time the panel opens: first what is going on right now (a failing
 * service, the page being looked at, a colleague's board), then a rotating sample of what it can do, so the four
 * starters show its range instead of the same lines every day.
 */

export type Suggestion = { kind: string; tone: 'sky' | 'rose' | 'mint' | 'yellow'; text: string }

type Context = {
  monitors: Monitor[]
  boardList: BoardInfo[]
  lan?: LANState
  remoteBoards: LANOutgoing[]
  page: string
  lang?: Lang
  guest?: boolean
}

const skillsZH: Suggestion[] = [
  { kind: '本机进程', tone: 'sky', text: '看看这台电脑上占用 CPU/内存最高的前 10 个进程和监听端口，做成进程卡片' },
  { kind: '自动接入', tone: 'mint', text: '扫描本机正在监听的端口，找出还没加入监控的服务并推荐监控配置' },
  { kind: '现状', tone: 'sky', text: '现在整体服务健康状况怎么样？有没有需要我处理的异常或告警？' },
  { kind: '设备遥测', tone: 'yellow', text: '检查本机 CPU、内存、Swap 和磁盘使用率，看看有没有资源瓶颈' },
  { kind: '排查', tone: 'rose', text: '最近 7 天哪个服务出过问题？结合日志和指标帮我分析原因' },
  { kind: '总结', tone: 'sky', text: '把最近 24 小时的异常整理成一段可以直接发给同事的说明' },
  { kind: '维护', tone: 'yellow', text: '今晚 22 点到 23 点要维护，先把相关的告警静音' },
  { kind: '整理', tone: 'mint', text: '新建一个“网站”面板，把所有网站类的服务放进去' },
  { kind: '告警', tone: 'yellow', text: '正在触发的告警有哪些？处理过的帮我确认掉' },
  { kind: '用法', tone: 'yellow', text: 'lgmon 的关系图怎么看？哪些关系最值得写上？' },
]

const skillsGuestZH: Suggestion[] = [
  { kind: '现状', tone: 'sky', text: '现在整体服务状态怎么样？有没有异常？' },
  { kind: '排查', tone: 'rose', text: '最近 7 天哪个服务出过问题？持续了多久？' },
  { kind: '总结', tone: 'sky', text: '帮我总结一下最近 24 小时的服务运行情况' },
  { kind: '稳定性', tone: 'rose', text: '这周哪个服务最不稳定？可用率是多少？' },
  { kind: '用法', tone: 'yellow', text: 'lgmon 的关系图怎么看？' },
]

const skillsEN: Suggestion[] = [
  { kind: 'Processes', tone: 'sky', text: 'Inspect the top 10 CPU/memory processes and listening ports on this machine as a live process card' },
  { kind: 'Discover', tone: 'mint', text: 'Scan listening ports on this machine and find services not monitored by lgmon yet' },
  { kind: 'Status', tone: 'sky', text: 'How is overall service health right now? Does anything need attention?' },
  { kind: 'Telemetry', tone: 'yellow', text: 'Check CPU, memory, swap, and disk metrics on this machine for bottlenecks' },
  {
    kind: 'Debug',
    tone: 'rose',
    text: 'Which services had incidents in the last 7 days, for how long, and why?',
  },
  {
    kind: 'Summary',
    tone: 'sky',
    text: 'Summarize the last 24 hours of incidents so I can share it with my team',
  },
  {
    kind: 'Alerts',
    tone: 'yellow',
    text: 'Which alerts are firing right now? Acknowledge the ones already handled',
  },
  { kind: 'Boards', tone: 'mint', text: 'Create a "Websites" board and put all web services in it' },
  { kind: 'Guide', tone: 'yellow', text: 'How do I read the dependency map in lgmon?' },
]

const skillsGuestEN: Suggestion[] = [
  { kind: 'Status', tone: 'sky', text: 'How are all services doing right now? Is anything down?' },
  {
    kind: 'History',
    tone: 'rose',
    text: 'Which services had incidents in the last 7 days and how long did they last?',
  },
  { kind: 'Summary', tone: 'sky', text: 'Give me a quick summary of the last 24 hours of uptime' },
  { kind: 'Uptime', tone: 'rose', text: 'Which service had the lowest uptime this week?' },
  { kind: 'Guide', tone: 'yellow', text: 'How do I read the dependency map in lgmon?' },
]

function pick<T>(items: T[], count: number, random: () => number) {
  const pool = [...items]
  const chosen: T[] = []
  while (pool.length && chosen.length < count)
    chosen.push(pool.splice(Math.floor(random() * pool.length), 1)[0])
  return chosen
}

export function suggestions(context: Context, random: () => number = Math.random): Suggestion[] {
  const en = context.lang === 'en'
  const lead: Suggestion[] = []
  const down = context.monitors.filter((monitor) => monitor.state === 'down')
  if (down[0])
    lead.push(
      en
        ? {
            kind: 'Down',
            tone: 'rose',
            text: `Why is "${down[0].name}" down, and when did it start?`,
          }
        : {
            kind: '异常',
            tone: 'rose',
            text: '「' + down[0].name + '」为什么异常？从什么时候开始的？',
          },
    )
  const [section, id] = context.page
    .replace(/^#\/?/, '')
    .split('/')
    .map((part) => decodeURIComponent(part || ''))
  if (section === 'monitors' && id) {
    const monitor = context.monitors.find((item) => item.id === id)
    if (monitor) {
      lead.push(
        en
          ? {
              kind: 'Service',
              tone: 'sky',
              text: `Has "${monitor.name}" had any issues in the last 7 days?`,
            }
          : {
              kind: '这个服务',
              tone: 'sky',
              text: '「' + monitor.name + '」最近 7 天出过问题吗？',
            },
      )
      if (!monitor.hasDoc && !context.guest)
        lead.push(
          en
            ? {
                kind: 'Docs',
                tone: 'mint',
                text: `Draft documentation for "${monitor.name}" based on what you know`,
              }
            : {
                kind: '文档',
                tone: 'mint',
                text: '根据你知道的，给「' + monitor.name + '」起个文档草稿',
              },
        )
    }
  }
  if (!context.guest && ((section === 'boards' && id) || !section)) {
    const board = context.boardList.find((item) => item.id === id) || context.boardList[0]
    if (board && board.summary.services > 1)
      lead.push(
        en
          ? {
              kind: 'Board',
              tone: 'mint',
              text: `How are services on "${board.name}" connected? Fill in missing dependencies`,
            }
          : {
              kind: '这个面板',
              tone: 'mint',
              text: '「' + board.name + '」里的服务之间是什么关系？缺的依赖帮我补上',
            },
      )
  }
  if (!context.guest && context.remoteBoards[0])
    lead.push(
      en
        ? {
            kind: 'Team',
            tone: 'sky',
            text: `How is ${context.remoteBoards[0].ownerName}'s "${context.remoteBoards[0].boardName}" board right now?`,
          }
        : {
            kind: '同事',
            tone: 'sky',
            text:
              context.remoteBoards[0].ownerName +
              ' 的「' +
              context.remoteBoards[0].boardName +
              '」现在怎么样？',
          },
    )
  const pool = en ? (context.guest ? skillsGuestEN : skillsEN) : context.guest ? skillsGuestZH : skillsZH
  const first = lead.slice(0, 2)
  const rest = pool.filter((item) => !first.some((chosen) => chosen.text === item.text))
  return [...first, ...pick(rest, 4 - first.length, random)]
}
