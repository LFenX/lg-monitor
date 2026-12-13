/* Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor */

import { useSyncExternalStore } from 'react'

/*
 * Dynamic Bohemia working-status phrase engine:
 * Provides 1,300+ unique, lgmon-native working phrases across serious SRE diagnostics,
 * witty monitoring patrol, live page-editing craft, remote device orchestration,
 * deep process/port scouting, and late-night on-call watch.
 * Automatically shifts style to match the live situation (or follows user's preferred style
 * and custom phrases saved in Settings -> Bohemia).
 */

export type PhraseStyle = 'auto' | 'witty' | 'serious' | 'custom'
export type WorkingScene = 'serious' | 'witty' | 'edit' | 'remote' | 'process' | 'night'

export type PhrasePrefs = {
  style: PhraseStyle
  customPhrases: string[]
  mixWithBuiltin: boolean
}

export type PhraseContext = {
  question?: string
  hasError?: boolean
  hasMutation?: boolean
  isRemote?: boolean
  remoteName?: string
  activeToolName?: string
  pageDownCount?: number
  lang?: 'zh' | 'en'
  now?: Date
}

const STORAGE_KEY = 'lgmon-assistant-phrases'
const MAX_CUSTOM_PHRASES = 200
const DEFAULT_PREFS: PhrasePrefs = {
  style: 'auto',
  customPhrases: [],
  mixWithBuiltin: false,
}

/* ---------- 1. Curated flagship hand-crafted phrases (lgmon SRE & Bohemia soul) ---------- */

const HAND_SERIOUS_ZH: readonly string[] = [
  '正在逐层核查探针链路与异常起点…',
  '正在比对故障时间窗内的进程快照与探测记录…',
  '正在锁定异常根因并评估下游依赖影响面…',
  '正在交叉核验端口监听、心跳曲线与错误码…',
  '正在回溯最近一次正常心跳到故障触发之间的变化…',
  '正在定位首次失败探针并核对关联容器状态…',
  '正在排查上游入口与下游依赖的联动故障…',
  '正在检查告警规则阈值与持续触发时长…',
  '正在检索告警诊断包并提取关键错误线索…',
  '正在验证进程存活状态、PID 变更与重启记录…',
  '正在核对延迟异常尖峰与系统资源水位…',
  '正在分析连续超时样本，区分网络抖动与服务假死…',
  '正在追踪 5xx 响应来源与反向代理上游连通性…',
  '正在比对主机 CPU、内存与磁盘 I/O 饱和度…',
  '正在确认问题是否已波及同面板关联服务…',
  '正在排查监听端口是否被异常占用或意外释放…',
  '正在核验计划任务上次退出码与运行日志…',
  '正在对照服务活文档核查标准排查路径…',
  '正在复核告警抑制与静音窗口，防止漏报误判…',
  '正在梳理最短恢复路径与零副作用修复方案…',
  '正在验证服务健康端点返回体与状态码…',
  '正在检查采集器心跳完整性，排除监控盲区…',
  '正在评估内存持续增长趋势，排查潜在泄漏…',
  '正在汇总高置信度故障证据链…',
  '正在对比 24 小时可用率基线与当前异常波动…',
  '正在确认关键依赖库与网关通道连通性…',
  '正在核查异常时间点的主机负载与进程树…',
  '正在逐项排除干扰信号，收窄故障边界…',
  '正在检视日志尾行与最新一次探测详情…',
  '正在整理可立即落地的根因结论与处置建议…',
  '正在复盘本次故障的时间线与触发条件…',
  '正在校验服务重启策略与守护进程健康状态…',
  '正在检查跨设备外部依赖的实时可用性…',
  '正在确认数据库连接通道与上游隧道心跳…',
  '正在比对本机配置与实时运行态差异…',
]

const HAND_WITTY_ZH: readonly string[] = [
  '正在给这台电脑把把脉，看看谁在偷偷吃内存…',
  '正在拎着探针满机房巡逻，确认端口们都没摸鱼…',
  '正在翻看进程花名册，顺便抓一只野生僵尸进程…',
  '正在给心跳曲线端杯热茶，顺手抄一遍可用率账本…',
  '正在拿听诊器贴着 CPU，听听风扇在嘀咕什么…',
  '正在沿着依赖图顺藤摸瓜，看看是谁拽松了网线…',
  '正在帮服务们排排坐，把走神的那几个点个名…',
  '波西米亚正在翻箱倒柜，找那条藏得很深的日志…',
  '正在挨个敲开监听端口的小门，确认都在认真上班…',
  '正在盘点今天的绿灯库存，祈祷一颗红灯都别冒头…',
  '正在悄悄凑近仪表盘，偷看延迟数字有没有脸红…',
  '正在给每个后台进程发一张体温表测测状态…',
  '正在骑着心跳包巡视全站，看看哪条链路最精神…',
  '正在把散落各处的探针线索拼成一张侦探白板…',
  '正在检查计划任务有没有睡过头忘记打卡…',
  '正在顺着网线摸过去，礼貌问候一下目标服务…',
  '正在给监控器拧紧发条，把最新脉搏读给你听…',
  '正在数一数内存里住了多少个不交房租的进程…',
  '正在戴上工程师老花镜，逐行审阅心跳体检表…',
  '正在翻开服务活文档，温习一下这台机器的家底…',
  '正在轻手轻脚绕过正常服务，专盯有脾气的那位…',
  '正在拿小本本记下每个端口的脾气和响应速度…',
  '正在给硬盘空间量量腰围，看看还能装多少日志…',
  '正在替你站在机柜前，认真听服务器有没有哼哼…',
  '正在和采集器对暗号，确认实时数据热乎着呢…',
  '正在把 99.9% 的优雅和 0.1% 的隐患一起称一称…',
  '正在召唤本地 Codex 一起给这套架构做个全身体检…',
  '正在顺手理一理服务家族谱，谁是谁的子服务门儿清…',
  '正在帮告警铃铛擦擦灰，希望它今天继续保持安静…',
  '正在沿着请求路径散步，顺便测测每一步的脚程…',
  '正在蹲守实时事件流，连一毫秒的抖动都不放过…',
  '正在给所有绿色心跳条点个赞，顺便核对细节…',
  '正在翻查历史归档，看看这台机器上周干了啥大事…',
  '正在端详依赖关系网，确保没人悄悄掉队…',
  '正在把零碎的遥测数据酿成一句大白话结论…',
  '正在给监听端口做早操点名，一个都不能少…',
  '正在拿着放大镜检查响应毫秒数，精确到小数点…',
  '正在和后台守护进程打个照面，确认它稳如泰山…',
  '正在替你巡逻所有面板，看看哪一块值得夸一夸…',
  '正在把机房里的风吹草动翻译成顺耳的中文…',
]

const HAND_EDIT_ZH: readonly string[] = [
  '正在精细打磨当前面板的结构与服务信息…',
  '正在为你理顺这张面板上的服务层级与依赖脉络…',
  '正在给当前页面做一次无痛微创优化…',
  '正在校准服务角色图标、简介与访问入口…',
  '正在重新编排当前面板的卡片展示与分组秩序…',
  '正在为当前服务补齐清晰可读的活文档…',
  '正在同步更新监控元数据，页面马上焕然一新…',
  '正在整理面板里的外部依赖与父子归属关系…',
  '正在把你刚提的页面调整直接落盘生效…',
  '正在雕琢当前面板的可读性与信息密度…',
  '正在批量核对并补全服务的说明与角色标签…',
  '正在为当前视图写入新配置，稍候自动刷新呈现…',
  '正在调整告警状态与处置记录，让红点清清爽爽…',
  '正在将刚发现的本机服务优雅地收编进面板…',
  '正在按你的思路重构这张监控看板…',
  '正在润色服务描述与拓扑连线，让一眼看懂全局…',
  '正在把零散的监控项规整得像展览馆一样整齐…',
  '正在执行面板变更，准备点亮最新状态…',
  '正在细心写入监控配置，确保不打扰任何运行中服务…',
  '正在完成页面优化的最后几笔收尾…',
]

const HAND_REMOTE_ZH: readonly string[] = [
  '正在跨设备连线远端节点，同步实时运行态…',
  '正在通过云端信令向远端 Codex 递纸条…',
  '正在给远端主机做一次跨网听诊…',
  '正在等待远端设备回报进程与端口体检结果…',
  '正在通过云同步通道调度远端波西米亚干活…',
  '正在跨机器拉取远端面板的服务健康与告警…',
  '正在与远端节点握手，确认 Codex CLI 响应畅通…',
  '正在远程巡检目标主机的服务心跳与延迟曲线…',
  '正在接力远端采集器，把现场数据传回眼前…',
  '正在坐镇本机，遥控远端 Codex 实地勘察…',
  '正在穿越云端隧道核查远端主机的监听端口…',
  '正在实时汇总远端设备返回的诊断证据…',
  '正在监听远端任务流，第一时间把结果摆上桌面…',
  '正在帮远端机器梳理服务列表与依赖关系…',
  '正在确认远端设备的资源水位与可用率快照…',
]

const HAND_PROCESS_ZH: readonly string[] = [
  '正在本机扫描监听端口与对应进程树…',
  '正在统计 CPU 与内存占用最高的活跃进程…',
  '正在核对进程启动参数、工作目录与父子关系…',
  '正在排查尚未纳入 lgmon 监控的本地端口…',
  '正在实时抓取主机 CPU、内存、Swap 与磁盘遥测…',
  '正在比对正在运行的服务进程与已配置的监控目标…',
  '正在检查本地容器、Node、Python 与数据库进程状态…',
  '正在追踪高负载进程的线程与句柄线索…',
  '正在清点系统服务、计划任务与后台守护进程…',
  '正在检测本地回环与局域网监听地址分布…',
  '正在验证目标端口的实际进程归属与响应速度…',
  '正在为发现的活跃进程生成推荐监控参数…',
  '正在核实主机开机时长与近期资源峰值…',
  '正在梳理本机开发服务与常驻基础设施清单…',
  '正在排查是否有重复启动或端口冲突的进程…',
]

const HAND_NIGHT_ZH: readonly string[] = [
  '深夜值班巡检中，替你盯着每一颗心跳绿灯…',
  '夜深了，波西米亚提着小灯笼帮你巡一遍机房…',
  '凌晨守夜模式已开启，正在轻声核对服务脉搏…',
  '趁着夜色安静，正好把延迟和日志翻个底朝天…',
  '熬夜写代码的路上，波西米亚陪你把服务稳住…',
  '深夜流量最干净，正在抓紧做一次精准健康体检…',
  '星星都睡了，这台电脑的探针还在认真跳动…',
  '值夜班不犯困，正在仔细核对每条告警与端口…',
  '凌晨机房微凉，正在替你把每个服务都盖好被子…',
  '夜航值守中，正在沿着依赖航线检查灯塔信号…',
]

/* ---------- 2. Cohesive Compositional Banks (Yields 1,200+ 100%-natural unique Chinese phrases) ---------- */

// Family A: Serious SRE Diagnostics -> 10 x 12 x 3 = 360 unique phrases
const SERIOUS_VERBS = [
  '正在核查',
  '正在比对',
  '正在回溯',
  '正在剖析',
  '正在校验',
  '正在追踪',
  '正在交叉验证',
  '正在深度排查',
  '正在系统评估',
  '正在复盘确认',
] as const

const SERIOUS_OBJECTS = [
  '探针心跳序列',
  '服务响应延迟',
  '监听端口连通性',
  '上游与下游依赖链路',
  '进程存活与重启轨迹',
  '主机资源负载曲线',
  '容器健康检查记录',
  '告警触发时间窗',
  '计划任务运行日志',
  '反向代理与隧道状态',
  '数据库与缓存通道',
  '跨节点采集快照',
] as const

const SERIOUS_GOALS = [
  '的异常波动区间…',
  '的根因证据链…',
  '的实时健康边界…',
] as const

// Family B: Serious Cross-Verification -> 8 x 10 = 80 unique phrases
const SERIOUS_PAIR_LEAD = [
  '正在对照',
  '正在关联分析',
  '正在联合排查',
  '正在逐项核验',
  '正在同步比对',
  '正在定量复核',
  '正在精准锁定',
  '正在收敛验证',
] as const

const SERIOUS_PAIR_TAIL = [
  '端口状态与进程树快照…',
  '错误码分布与探针超时点…',
  'CPU 峰值与内存增长曲线…',
  '服务活文档与实时配置差异…',
  '24 小时可用率与当前告警…',
  '父服务入口与子服务健康度…',
  '本机采集指标与历史基线…',
  '磁盘余量与日志写入频率…',
  '网络往返延迟与丢包迹象…',
  '守护进程状态与自启策略…',
] as const

// Family C: Witty Patrol (Cohesive subject/object grammar) -> 12 x 12 x 3 = 432 unique phrases
const WITTY_OPENERS = [
  '正在拎着探针巡视',
  '正在拿着听诊器贴近',
  '正在翻开值班账本盘点',
  '正在顺着心跳脉冲探望',
  '正在端着热茶巡查',
  '正在拿着小手电照看',
  '正在蹲在仪表盘边打量',
  '正在顺着依赖红线追踪',
  '正在骑着心跳包巡逻',
  '正在戴着放大镜端详',
  '正在帮机房挨个点名',
  '正在轻手轻脚抽查',
] as const

const WITTY_TARGETS = [
  '各路在线服务',
  '本机常驻进程',
  '监听端口队列',
  '容器心跳指标',
  '代理与隧道通道',
  '面板里的应用家族',
  '后台守护进程',
  '实时延迟曲线',
  '定时计划任务',
  '数据库与缓存节点',
  '本地采集器脉搏',
  '拓扑里的上下游邻居',
] as const

const WITTY_TWISTS = [
  '，看看有没有谁在偷偷摸鱼…',
  '，确认每颗绿灯都精神饱满…',
  '，揪出藏在角落里的异常苗头…',
] as const

// Family D: Page-Editing Craft -> 8 x 10 x 2 = 160 unique phrases
const EDIT_OPENERS = [
  '正在精心调整',
  '正在重新梳理',
  '正在同步优化',
  '正在细致更新',
  '正在稳步编排',
  '正在逐项校准',
  '正在优雅整理',
  '正在实时刷新',
] as const

const EDIT_OBJECTS = [
  '当前面板的服务列表',
  '服务角色图标与说明文案',
  '面板上的依赖拓扑连线',
  '父子服务归属与层级结构',
  '当前服务的活文档内容',
  '告警确认与静音规则',
  '面板标题、简介与卡片样式',
  '新发现服务的监控配置',
  '访问入口与健康探针参数',
  '当前页面的视图展示细节',
] as const

const EDIT_TAILS = [
  '，马上呈现最新效果…',
  '，让右侧画面更一目了然…',
] as const

// Family E: Remote Orchestration -> 6 x 10 = 60 unique phrases
const REMOTE_OPENERS = [
  '正在跨设备调度远端主机',
  '正在通过云端信令请求远端节点',
  '正在实时连线远端 Codex',
  '正在远程协查目标机器',
  '正在同步远端采集器',
  '正在跨网听诊远端设备',
] as const

const REMOTE_TAILS = [
  '的最新服务健康快照…',
  '的活跃进程与监听端口…',
  '的告警记录与异常时间线…',
  '的 CPU、内存与磁盘水位…',
  '的面板布局与依赖关系…',
  '的探针延迟与错误详情…',
  '的计划任务与守护服务…',
  '的本地日志与诊断线索…',
  '的配置状态与修复方案…',
  '的实时执行进度与回报…',
] as const

// Family F: Process & System Deep-Dive -> 8 x 10 = 80 unique phrases
const PROCESS_OPENERS = [
  '正在实时扫描',
  '正在深入清点',
  '正在逐一核对',
  '正在精准抓取',
  '正在交叉比对',
  '正在动态侦测',
  '正在全面体检',
  '正在细致摸排',
] as const

const PROCESS_TAILS = [
  '本机监听端口与绑定进程…',
  '高占用 CPU 与内存进程排行…',
  '未加入监控的本地活跃服务…',
  '进程命令行、工作目录与 PID 树…',
  '系统服务运行态与异常退出项…',
  '计划任务触发历史与失败原因…',
  '主机磁盘分区余量与吞吐状态…',
  '本地开发端口与常驻容器映射…',
  '网络回环入口与代理转发通道…',
  '进程存活时长与资源波动趋势…',
] as const

/* ---------- 3. Crisp English Phrase Banks ---------- */

const EN_SERIOUS: readonly string[] = [
  'Tracing probe timeline and failure origin…',
  'Cross-checking listening ports, PIDs, and heartbeat gaps…',
  'Inspecting firing alerts and downstream blast radius…',
  'Correlating latency spikes with host CPU and memory pressure…',
  'Verifying health endpoints and reverse-proxy upstreams…',
  'Auditing process restarts and exit codes…',
  'Isolating root cause from noisy symptoms…',
  'Reviewing service runbooks and recent diagnostics…',
  'Validating collector heartbeats and probe samples…',
  'Pinpointing the exact minute the outage started…',
  'Comparing 24h uptime baseline against live telemetry…',
  'Checking database tunnels and critical dependencies…',
  'Gathering high-confidence incident evidence…',
  'Mapping a safe, zero-side-effect remediation plan…',
  'Inspecting recent probe failures and response codes…',
]

const EN_WITTY: readonly string[] = [
  'Taking the machine’s pulse and checking who’s hoarding RAM…',
  'Patrolling the listening ports with a fresh probe flashlight…',
  'Checking the process roll call for any sleepy daemons…',
  'Making sure every green uptime bar earned its keep…',
  'Pressing a stethoscope against the CPU fan…',
  'Following the dependency graph like a crime-board detective…',
  'Knocking politely on local ports to confirm everyone’s awake…',
  'Counting how many processes are living rent-free in memory…',
  'Brewing telemetry into a crisp, human answer…',
  'Scanning the board to celebrate the healthy services…',
  'Double-checking scheduled tasks didn’t hit snooze…',
  'Checking disk headroom before logs stage a takeover…',
  'Syncing notes with your local Codex CLI…',
  'Inspecting response milliseconds with an engineer’s loupe…',
  'Confirming the alert bell stays blissfully quiet…',
]

const EN_EDIT: readonly string[] = [
  'Refining the active board layout and service details…',
  'Untangling service dependencies right beside you…',
  'Polishing service roles, descriptions, and entry links…',
  'Drafting crisp live documentation for this service…',
  'Applying your page adjustments — live refresh incoming…',
  'Organizing board cards and parent-child groupings…',
  'Updating monitor metadata without disturbing running services…',
  'Triaging alerts and tidying the active view…',
]

const EN_REMOTE: readonly string[] = [
  'Reaching across Cloud Sync to the remote Codex node…',
  'Running a remote stethoscope check on the peer host…',
  'Streaming live telemetry from the remote device…',
  'Coordinating with remote Bohemia on the target machine…',
  'Pulling remote process & port diagnostics over Cloud Sync…',
]

const EN_PROCESS: readonly string[] = [
  'Scanning live listening ports and owning processes…',
  'Ranking top CPU and memory consumers on this host…',
  'Spotting unmonitored local services ready to track…',
  'Inspecting process trees, working dirs, and uptime…',
  'Sampling host CPU, memory, swap, and disk metrics…',
]

/* ---------- 4. Lazy Indexed Phrase Pools ---------- */

type ScenePools = Record<WorkingScene, string[]>
let cachedZhPools: ScenePools | null = null

function buildZhPools(): ScenePools {
  if (cachedZhPools) return cachedZhPools

  const serious: string[] = [...HAND_SERIOUS_ZH]
  for (const v of SERIOUS_VERBS) {
    for (const o of SERIOUS_OBJECTS) {
      for (const g of SERIOUS_GOALS) {
        serious.push(`${v}${o}${g}`)
      }
    }
  }
  for (const lead of SERIOUS_PAIR_LEAD) {
    for (const tail of SERIOUS_PAIR_TAIL) {
      serious.push(`${lead}${tail}`)
    }
  }

  const witty: string[] = [...HAND_WITTY_ZH]
  for (const open of WITTY_OPENERS) {
    for (const target of WITTY_TARGETS) {
      for (const twist of WITTY_TWISTS) {
        witty.push(`${open}${target}${twist}`)
      }
    }
  }

  const edit: string[] = [...HAND_EDIT_ZH]
  for (const open of EDIT_OPENERS) {
    for (const obj of EDIT_OBJECTS) {
      for (const tail of EDIT_TAILS) {
        edit.push(`${open}${obj}${tail}`)
      }
    }
  }

  const remote: string[] = [...HAND_REMOTE_ZH]
  for (const open of REMOTE_OPENERS) {
    for (const tail of REMOTE_TAILS) {
      remote.push(`${open}${tail}`)
    }
  }

  const process: string[] = [...HAND_PROCESS_ZH]
  for (const open of PROCESS_OPENERS) {
    for (const tail of PROCESS_TAILS) {
      process.push(`${open}${tail}`)
    }
  }

  const night: string[] = [...HAND_NIGHT_ZH]

  cachedZhPools = { serious, witty, edit, remote, process, night }
  return cachedZhPools
}

export function getBuiltinPhraseStats(): { total: number; byScene: Record<WorkingScene, number> } {
  const pools = buildZhPools()
  const byScene: Record<WorkingScene, number> = {
    serious: pools.serious.length,
    witty: pools.witty.length,
    edit: pools.edit.length,
    remote: pools.remote.length,
    process: pools.process.length,
    night: pools.night.length,
  }
  const total = Object.values(byScene).reduce((sum, n) => sum + n, 0)
  return { total, byScene }
}

/* ---------- 5. Situational Scene Detector ---------- */

const SERIOUS_RE =
  /异常|报错|失败|挂了|宕机|断了|红了|告警|超时|503|502|500|504|404|排查|根因|诊断|故障|崩溃|卡死|很慢|延迟|泄露|泄漏|OOM|down|error|fail|alert|timeout|crash|outage|incident|slow|broken/i

const EDIT_RE =
  /修改|优化|调整|整理|改造|美化|重命名|改成|添加|新增|删除|移除|补上|补齐|写文档|活文档|依赖|卡片样式|换样式|静音|确认告警|新建面板|建一个|放进|编辑|更新|rename|edit|update|optimize|modify|organize|add\s+monitor|create\s+board|silence|ack|doc/i

const PROCESS_RE =
  /进程|端口|CPU|内存|磁盘|硬盘|swap|负载|资源|监听|容器|docker|node|python|postgres|服务列表|探索|扫描|process|port|memory|disk|cpu|telemetry|explore|scan/i

const MUTATING_TOOLS = new Set([
  'add_monitor',
  'edit_monitor',
  'remove_monitor',
  'create_board',
  'update_board',
  'delete_board',
  'put_monitor_doc',
  'ack_alert',
  'silence',
  'delete_silence',
  'put_device_alerts',
  'create_dashboard',
  'put_dashboard',
  'delete_dashboard',
  'restart_service',
  'open_page',
])

export function resolveWorkingScene(ctx: PhraseContext): WorkingScene {
  if (ctx.hasError) return 'serious'
  if (ctx.hasMutation || (ctx.activeToolName && MUTATING_TOOLS.has(ctx.activeToolName))) return 'edit'
  const q = (ctx.question || '').trim()
  if (q && SERIOUS_RE.test(q)) return 'serious'
  if (q && EDIT_RE.test(q)) return 'edit'
  if (ctx.isRemote) return 'remote'
  if (q && PROCESS_RE.test(q)) return 'process'
  if ((ctx.pageDownCount || 0) > 0 && /当前|这页|这个面板|面板|怎么了|为什么|status|health/i.test(q)) {
    return 'serious'
  }
  const hour = (ctx.now || new Date()).getHours()
  if ((hour >= 23 || hour < 5) && Math.random() < 0.28) return 'night'
  return 'witty'
}

/* ---------- 6. Reactive User Preferences Store ---------- */

const listeners = new Set<() => void>()

function normalizeCustomList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const clean = entry.trim().slice(0, 80)
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= MAX_CUSTOM_PHRASES) break
  }
  return out
}

function readPrefs(): PhrasePrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_PREFS
    const parsed = JSON.parse(raw) as Partial<PhrasePrefs>
    const style: PhraseStyle =
      parsed.style === 'witty' || parsed.style === 'serious' || parsed.style === 'custom' ? parsed.style : 'auto'
    return {
      style,
      customPhrases: normalizeCustomList(parsed.customPhrases),
      mixWithBuiltin: parsed.mixWithBuiltin === true,
    }
  } catch {
    return DEFAULT_PREFS
  }
}

let cachedPrefs: PhrasePrefs = readPrefs()

export function getPhrasePrefs(): PhrasePrefs {
  return cachedPrefs
}

export function updatePhrasePrefs(patch: Partial<PhrasePrefs>): PhrasePrefs {
  const next: PhrasePrefs = {
    style: patch.style ?? cachedPrefs.style,
    customPhrases:
      patch.customPhrases !== undefined ? normalizeCustomList(patch.customPhrases) : cachedPrefs.customPhrases,
    mixWithBuiltin: patch.mixWithBuiltin !== undefined ? patch.mixWithBuiltin : cachedPrefs.mixWithBuiltin,
  }
  cachedPrefs = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* ignore storage quota errors */
  }
  listeners.forEach((fn) => fn())
  return next
}

export function parseCustomPhrasesText(text: string): string[] {
  return normalizeCustomList(text.split(/\r?\n/))
}

function subscribePrefs(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePhrasePrefs(): PhrasePrefs {
  return useSyncExternalStore(subscribePrefs, getPhrasePrefs, () => DEFAULT_PREFS)
}

/* ---------- 7. Non-Repeating Session Picker ---------- */

const recentShown: string[] = []
const RECENT_WINDOW = 48

function rememberShown(phrase: string) {
  recentShown.push(phrase)
  if (recentShown.length > RECENT_WINDOW) {
    recentShown.splice(0, recentShown.length - RECENT_WINDOW)
  }
}

function pickFresh(pool: readonly string[], exclude?: string, random: () => number = Math.random): string {
  if (pool.length === 0) return ''
  if (pool.length === 1) return pool[0]
  // Try up to 10 random draws avoiding recent phrases; fallback guarantees termination.
  for (let i = 0; i < 10; i++) {
    const candidate = pool[Math.floor(random() * pool.length)]
    if (candidate !== exclude && !recentShown.includes(candidate)) {
      rememberShown(candidate)
      return candidate
    }
  }
  const idx = Math.floor(random() * pool.length)
  const fallback = pool[idx] === exclude ? pool[(idx + 1) % pool.length] : pool[idx]
  rememberShown(fallback)
  return fallback
}

function enPoolFor(scene: WorkingScene): readonly string[] {
  switch (scene) {
    case 'serious':
      return EN_SERIOUS
    case 'edit':
      return EN_EDIT
    case 'remote':
      return EN_REMOTE
    case 'process':
      return EN_PROCESS
    default:
      return EN_WITTY
  }
}

export function pickWorkingPhrase(
  ctx: PhraseContext,
  opts?: { prefs?: PhrasePrefs; exclude?: string; random?: () => number },
): { text: string; scene: WorkingScene; tone: 'serious' | 'witty' | 'edit' | 'remote' | 'custom' } {
  const prefs = opts?.prefs || cachedPrefs
  const random = opts?.random || Math.random
  const en = ctx.lang === 'en'
  const autoScene = resolveWorkingScene(ctx)

  // Custom mode: honor user's custom phrases directly (or blend if enabled).
  if (prefs.style === 'custom' && prefs.customPhrases.length > 0) {
    if (!prefs.mixWithBuiltin || random() < 0.72) {
      return {
        text: pickFresh(prefs.customPhrases, opts?.exclude, random),
        scene: autoScene,
        tone: 'custom',
      }
    }
  }

  let effectiveScene: WorkingScene = autoScene
  if (prefs.style === 'serious') {
    effectiveScene = autoScene === 'edit' ? 'edit' : 'serious'
  } else if (prefs.style === 'witty') {
    effectiveScene = autoScene === 'night' ? 'night' : 'witty'
  }

  if (en) {
    const pool = enPoolFor(effectiveScene)
    const picked = pickFresh(pool, opts?.exclude, random)
    const text =
      effectiveScene === 'remote' && ctx.remoteName && random() < 0.35
        ? `Coordinating with ${ctx.remoteName}…`
        : picked
    return {
      text,
      scene: effectiveScene,
      tone: effectiveScene === 'serious' ? 'serious' : effectiveScene === 'edit' ? 'edit' : effectiveScene === 'remote' ? 'remote' : 'witty',
    }
  }

  const pools = buildZhPools()
  // Weight curated flagship hand-crafted phrases slightly higher (~42%) so users regularly encounter the sharpest gems,
  // while still drawing freely across the full 1,300+ library so repeats virtually never happen.
  const handPool =
    effectiveScene === 'serious'
      ? HAND_SERIOUS_ZH
      : effectiveScene === 'edit'
        ? HAND_EDIT_ZH
        : effectiveScene === 'remote'
          ? HAND_REMOTE_ZH
          : effectiveScene === 'process'
            ? HAND_PROCESS_ZH
            : effectiveScene === 'night'
              ? HAND_NIGHT_ZH
              : HAND_WITTY_ZH

  let picked: string
  if (prefs.customPhrases.length > 0 && prefs.style === 'auto' && random() < 0.2) {
    picked = pickFresh(prefs.customPhrases, opts?.exclude, random)
    return { text: picked, scene: effectiveScene, tone: 'custom' }
  }

  if (random() < 0.42 && handPool.length > 0) {
    picked = pickFresh(handPool, opts?.exclude, random)
  } else {
    const fullPool = pools[effectiveScene]
    picked = pickFresh(fullPool.length > 0 ? fullPool : pools.witty, opts?.exclude, random)
  }

  // Personalize remote phrase occasionally with the actual peer host name.
  if (effectiveScene === 'remote' && ctx.remoteName && random() < 0.3) {
    const host = ctx.remoteName
    const named = [
      `正在跨设备连线「${host}」拉取实时状态…`,
      `正在请「${host}」上的 Codex 实地查探…`,
      `正在给「${host}」做一次跨网听诊…`,
      `正在等待「${host}」传回进程与端口体检单…`,
    ]
    picked = pickFresh(named, opts?.exclude, random)
  }

  const tone =
    effectiveScene === 'serious'
      ? 'serious'
      : effectiveScene === 'edit'
        ? 'edit'
        : effectiveScene === 'remote'
          ? 'remote'
          : 'witty'

  return { text: picked, scene: effectiveScene, tone }
}

export function resetPhrasePrefsForTest() {
  cachedPrefs = DEFAULT_PREFS
  recentShown.length = 0
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    /* ignore */
  }
  listeners.forEach((fn) => fn())
}
