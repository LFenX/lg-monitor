<div align="center">

<img src="docs/images/logo.svg" width="92" alt="lgmon">

# lgmon

### 盯住你的服务，看清它们怎么连在一起，把运维文档放在状态旁边，再把活儿交给 AI Agent。

网站 · 接口 · 端口 · Windows 与 systemd 服务 · 进程 · 计划任务 · 批处理任务 · 设备资源 · 依赖关系图 · 活文档 · 多设备同步 · 内网共享 · Android

[English](README.md) · **简体中文**

[![Release](https://img.shields.io/github/v/release/LFenX/lg-monitor?label=%E6%9C%80%E6%96%B0%E7%89%88&color=c96442)](https://github.com/LFenX/lg-monitor/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/LFenX/lg-monitor/total?label=%E4%B8%8B%E8%BD%BD%E9%87%8F&color=2f855a)](https://github.com/LFenX/lg-monitor/releases)
[![Stars](https://img.shields.io/github/stars/LFenX/lg-monitor?style=flat&color=d69e2e)](https://github.com/LFenX/lg-monitor/stargazers)
![Windows, Linux & Android](https://img.shields.io/badge/OS-Windows%2010%2F11%20%7C%20Linux%20%7C%20Android%208%2B-0078D4)
![MCP](https://img.shields.io/badge/MCP-107%20%E4%B8%AA%E5%B7%A5%E5%85%B7-6e56cf)
![Go 1.27](https://img.shields.io/badge/Go-1.27%20%7C%20CGO%3D0-00ADD8)
[![License: PolyForm Noncommercial](https://img.shields.io/badge/license-PolyForm%20Noncommercial-8a6d3b)](LICENSE.md)

[下载](https://license.lfen.ink/download/readme) · [快速开始](#快速开始) · [截图](#截图) · [功能](#功能) · [AI Agent](#ai-agent-与-mcp) · [波西米亚](#内置助手波西米亚) · [文档](#文档)

<img src="docs/images/v0.42.0/zh-CN/board.png" alt="在线商城面板：12 个服务的 24 小时心跳条和可用率，订单接口异常；侧栏是同一账号下的三台设备" width="880">

<sub>一个可执行文件，不需要 Docker，也不需要数据库服务器。左侧是同一账号下的三台设备。</sub>

</div>

---

## lgmon 是什么

lgmon 监控你真正在跑东西的那几台机器：一台 Windows 电脑、一台 Linux 服务器、小团队共用的主机。它回答的不只是“3000 端口通不通”：

- **现在正常吗？从什么时候开始的？** 每个服务各自探测，有 24 小时心跳、30 天历史、延迟分位和 SLA 错误预算。子服务（隧道、网关、数据库）挂在主服务下面，各自判断状态。
- **它坏了会牵连谁？** 依赖关系图有 16 种关系，一眼看清影响范围，连同账号其他设备上的服务也能画进来。
- **坏了怎么修？** 每个服务旁边就是它的 Markdown 运维文档，可以让 Agent 照着本机真实配置来写。
- **电脑本身扛得住吗？** 每个 CPU 核心、内存、交换区、磁盘、网卡，以及每个程序和容器占了多少，内存快耗尽时提前预警。
- **还有谁要看？** 同事在内网或 Tailscale 上用浏览器直接打开你的面板，什么都不用装；你的 Windows 和 Linux 机器登录同一个账号就能互相同步。

大多数时候不用填表单。把一段提示词复制给 Claude Code、Codex、Cursor 或其他支持 MCP 的 Agent，它会自己找端口和进程、加监控、画依赖、写文档。

| 适合你，如果你… | 建议看看别的，如果你… |
|---|---|
| 在 **Windows 10/11 或 Linux（amd64 / arm64）** 上跑网站、接口、隧道、数据库、容器或定时任务 | 需要 Kubernetes 集群调度，或从公网多地区拨测 |
| 想在**一个程序里**同时有服务状态、设备资源、依赖图、运维文档和团队状态页 | 需要分布式链路追踪或 APM 性能剖析 |
| 更愿意告诉 AI Agent 要盯什么，而不是一页页点设置 | 打算用于商业盈利（见 [许可证](#许可证)） |

---

## 截图

<sub>截图来自 v0.42.0。三台设备、服务和数据都是虚构的演示环境。</sub>

### 多台设备，一个账号

家里的 Windows 电脑、办公室的 NAS、云上的 Linux 服务器登录同一个邮箱账号，侧栏按设备分组，哪台机器有异常一眼就能看到。点开任意一台，就能看它的面板、服务详情和设备资源；服务之间的**跨设备依赖**也会画出来，比如商城的主数据库异地备份到 NAS 的文件共享。

<p align="center"><img src="docs/images/v0.42.0/zh-CN/remote.png" alt="在家里电脑上查看办公室 NAS 的家庭服务面板，侧栏是同一账号下的三台设备和两条跨设备依赖" width="880"></p>

<p align="center"><img src="docs/images/v0.42.0/zh-CN/account.png" alt="账号与同步设置：账号下的三台设备、各自的系统、服务数和版本" width="880"></p>

### 波西米亚：直接问它出了什么事

<kbd>Ctrl</kbd>+<kbd>J</kbd> 打开内置助手。它用你本机的 Codex CLI，调 lgmon 的工具查真实数据，把结果画成可以点开的卡片，再照着服务的运维文档告诉你怎么修。

<p align="center"><img src="docs/images/v0.42.0/zh-CN/bohemia.png" alt="波西米亚回答“订单接口为什么挂了”：调用工具读取服务详情，列出依赖状态，并按运维文档给出重启步骤" width="880"></p>

### 依赖关系图：坏了会牵连谁

16 种关系各有自己的线型和箭头。异常的服务标红，它会牵连谁顺着线就能看出来；其他设备上的服务画成虚线框。

<p align="center"><img src="docs/images/v0.42.0/zh-CN/map.png" alt="在线商城的依赖关系图：官网、网关、接口、数据库、缓存、消息队列、隧道，以及另外两台设备上的访问统计和文件共享" width="720"></p>

### 服务详情

24 小时（每格 15 分钟）和 30 天历史、可用率、P50–P99 延迟和 SLA 错误预算，下面是异常时段、子服务、上下游依赖和运维文档。

<p align="center"><img src="docs/images/v0.42.0/zh-CN/service.png" alt="订单接口详情页：24 小时和 30 天历史、可用率和 SLA 错误预算" width="880"></p>

### 卡片视图与深色模式

每个面板有 6 种视图，卡片有 11 种样式，每个服务可以单独挑：响应曲线、SLA 预算、可用率环、心跳……

<p align="center"><img src="docs/images/v0.42.0/zh-CN/cards-dark.png" alt="深色模式的卡片视图：响应曲线、心跳、SLA 预算和可用率环等卡片" width="880"></p>

### 设备资源

每个 CPU 核心、内存、交换区、磁盘、网卡，以及每个程序和容器占了多少。和服务面板分开，内存快耗尽时可以提前预警。

<p align="center"><img src="docs/images/v0.42.0/zh-CN/devices.png" alt="设备页：CPU 各核心、内存、交换区、磁盘、网卡和各程序内存占用" width="880"></p>

### 手机和启动小窗

手机浏览器或 Android 客户端打开就是同一个面板。电脑上从开始菜单或托盘打开启动小窗，一句话告诉你现在怎么样，其他设备的情况也在下面。

<p align="center"><img src="docs/images/v0.42.0/zh-CN/mobile-window.png" alt="左边是手机上的深色面板，右边是电脑上的启动小窗，列出本机服务和另外两台设备" width="720"></p>

---

## 快速开始

### 1. 安装

**Windows 10 / 11（x64）**：从 [Releases](https://github.com/LFenX/lg-monitor/releases/latest) 下载 **`lgmon-setup-<版本>.exe`** 并运行。

- 安装到 `Program Files\lg-monitor`，作为随开机启动的 Windows 服务运行；配置和数据放在 `%ProgramData%\lg-monitor`，升级、卸载都不会丢。
- 从开始菜单打开 **lgmon** 是启动小窗，完整看板在 <http://127.0.0.1:7444/>。
- 侧栏或小窗里点 **立即更新**，会下载、核对 SHA-256 并原地升级。

**Linux（amd64 / arm64，systemd）**：

```sh
curl -fsSL https://github.com/LFenX/lg-monitor/releases/latest/download/install.sh | sudo sh
```

- 核对 `SHA256SUMS` 后安装 `/usr/local/bin/lgmon` 和 `lgmon` systemd 服务，数据放在 `/var/lib/lg-monitor`。
- 不开放端口也能经 SSH 打开看板：`ssh -L 7444:127.0.0.1:7444 user@server`，再访问 <http://127.0.0.1:7444/>。
- 以后用 `sudo lgmon update -y` 升级。

**Android 8.0 及以上（`arm64-v8a`、`x86_64`）**：从 [Releases](https://github.com/LFenX/lg-monitor/releases/latest) 安装 **`lgmon-android-<版本>.apk`**。它把完整的 Go 引擎装进原生 Kotlin 外壳：可以在手机上自己跑监控，也可以登录账号查看所有同步设备，或者直连内网 / Tailscale 上的电脑。详见 [Android 客户端](docs/android.md)。

> 每个版本都附带 `SHA256SUMS` 和 GitHub 构建来源证明。Windows 程序暂未做 EV 代码签名，首次运行时 SmartScreen 可能拦截，选 **更多信息 → 仍要运行** 即可。

### 2. 加服务

- **交给 Agent（推荐）**：在启动小窗点 **复制提示词**（Linux 上经 SSH 运行 `lgmon agent connect`），粘贴给 Claude Code、Codex、Cursor、Antigravity、Gemini CLI、Windsurf、Cline 或任何 MCP 客户端。Agent 会自己连上 lgmon，看看本机在跑什么，再问你哪些要盯。
- **自己加**：**添加服务** 会列出本机正在监听的端口、进程、Windows / systemd 服务和计划任务，也可以直接填网址。

---

## 功能

### 面板、服务和子服务

面板是一组服务，服务下面可以挂子服务。每一个都按自己的探测判断状态（HTTP 含证书到期和关键字检查、TCP、脚本、进程、端口、Windows 服务、systemd 单元、计划任务）。

- **每个面板 6 种视图**：列表、卡片、表格、矩阵、指标墙（24 小时响应曲线）和关系图。可以搜索、按状态或类型筛选、排序、分组、置顶，导出 CSV / JSON / Markdown。
- **11 种卡片样式**：心跳、极简、可用率环、响应曲线、30 天、大数字、仪表盘、SLA 预算、延迟分位、紧凑徽章、端点与证书。
- **大屏全屏模式**：适合挂在电视上，带时钟、指标条和多面板轮播。
- **服务详情**：15 分钟一格的 24 小时心跳、30 天历史、24 小时 / 7 天 / 30 天可用率、P50–P99 延迟、SLA 错误预算、异常时段、子服务、上下游依赖和运维文档。
- **批处理任务**：每日作业上报业务事件，lgmon 按天展示每一次运行的阶段，手动补跑也算在当天（[批处理任务](docs/jobs.md)）。

### 依赖关系图

面板切到 **关系** 就是一张自上而下的图：面向用户的服务在上，网关和接口在中间，数据库、队列和存储在下面。故障路径会流动提示，正常的子服务收在主服务下面；可以缩放、搜索、全屏，导出 SVG / Markdown。

| 关系 | 含义 | 线型 |
|---|---|---|
| `uses` · `calls` · `forwards` | 依赖它、调用它的接口、把请求转发给它 | 实线、实心箭头 |
| `data` · `writes` · `reads` | 读写、只写、只读它的数据 | 实线、菱形 / 空心箭头 |
| `via` | 经由它对外（隧道、网关、代理） | 虚线 |
| `runs` | 由它启动或触发 | 点线 |
| `sends` · `consumes` | 往消息队列发送 / 从中消费 | 虚线 / 点线、空心箭头 |
| `auth` · `monitors` | 用它登录鉴权、检查它的健康 | 圆点 |
| `syncs` · `replicates` · `backup` | 双向同步、复制、备份到它 | 双向箭头 / 方块 |
| `fallback` | 出故障时切换到它 | 虚线、空心箭头 |
| `optional: true` | 没有它也能降级运行 | 细虚线，标“可选” |

依赖还可以指向**同一账号另一台设备上的服务**。它们放在面板单独的“外部依赖”区域，出故障时在图里变红，但不触发本机告警。

### 活文档

每个服务都有一份 Markdown 运维文档（`config/docs/<id>.md`），和状态显示在一起。让 Agent 来写或改：它会读本机真实的端口、启动命令和配置，写出带目录和实时依赖图的文档。内网访客也能读这些文档，面板顺便就成了一个小型内部知识库。

### 设备监控

设备页和服务面板分开，不影响任何服务的正常或异常。它显示每个 CPU 核心、内存、交换区、磁盘、网卡和开机时长，以及按程序、按 Docker 容器统计的内存和 CPU 占用；历史曲线可切 1 小时、6 小时、24 小时、7 天。内存即将耗尽（OOM）、容器内存、交换区、CPU 和磁盘预警默认关闭，在 **预警设置** 里打开并调阈值（[设备监控](docs/devices.md)）。

### 告警与通知

- 规则覆盖进程、端口、服务、探测、指标、容器和只读 SQL，支持最短持续时间、抖动合并、重复提醒、确认、静音和[按历史回放](docs/rules.md)。
- **飞书**交互卡片：在群里直接确认或静音（[卡片动作](docs/card-actions.md)、[卡片模板](docs/card-templates.md)），另有自定义机器人、[Webhook](docs/webhooks.md) 和 Windows 弹窗。
- 通知中心：一键暂停（15 分钟、1 小时、4 小时、到明早 9 点）、免打扰时段、合并发送、提示音冷却和发送记录；全屏应用和演示时弹窗自动静默。
- **诊断包**把告警前后的事件收进一个文件，直接交给 Agent 排查（[诊断包](docs/diagnostics.md)）。

### 多设备同步

在每台 Windows 电脑、Linux 服务器和手机上登录同一个邮箱账号，面板、实时状态、心跳条、文档、批处理记录和设备资源双向同步，侧栏按设备分组展示。lgmon 保持本地优先：不登录，本机的所有功能照常可用（[云同步](docs/cloud-sync.md)）。

### 内网共享与团队

- **浏览器访客**：打开内网网页访问后，同事在任何浏览器里打开你的内网或 Tailscale 地址就能只读查看，不用安装、不用账号。开放哪些面板、服务和子服务由你逐个勾选（包括同账号其他设备的面板），还能看到现在谁在看。
- **完全访问密钥**：可选，生成一个有期限的密钥，访客输入后可以管理面板；随时改期限、换密钥或撤销。
- **lgmon 之间互相共享**：同事的 lgmon 申请查看某个面板，双方屏幕显示 6 位配对码，你核对后批准；部门把共享面板在侧栏归好组。
- 打开内网可见时自动加一条收紧的 Windows 防火墙规则（7445/TCP 和 7446/UDP，只限私网和 Tailscale 网段），关闭时删除（[内网共享](docs/teams.md)）。

### 其他

- 按模板或只读 SQL 做[自定义视图](docs/dashboards.md)，以及 [HTML 仪表盘](docs/html-dashboards.md)。
- [Prometheus 与 OTLP 导出](docs/exports.md)、OpenAPI 3.1 [HTTP 接口](docs/api.md)和 SSE 实时推送。
- [多个采集器上报同一个监控器](docs/multi-monitor.md)，gRPC + mTLS，断网时写入本地离线缓存。
- [受限的远程重启](docs/service-operations.md)：只能重启采集器本机逐条授权的 Windows 服务。
- [启动项与计划任务清单](docs/inventory.md)、[Windows 事件日志](docs/collection.md)。
- 存储自动维护：分级汇总（原始 24 小时、分钟级 14 天、小时级 365 天），压缩归档随时可提取，自动截断 WAL 和整理数据库（[存储](docs/storage.md)）。
- 命令面板（<kbd>Ctrl</kbd>+<kbd>K</kbd>）、快捷键（<kbd>?</kbd>）、浅色 / 深色主题、三档密度和五种强调色，**简体中文 / English** 在所有窗口间实时同步。

---

## AI Agent 与 MCP

lgmon 能做的事都通过 **MCP** 开放给 Agent：16 个模块共 107 个工具，从加监控到审批内网申请都有。

```powershell
# 打印 Claude Code、Codex 可直接运行的 `mcp add` 命令，以及其他客户端通用的 mcpServers JSON
lgmon agent connect

# 给能力较弱的模型只开 31 个常用工具，而不是全部 107 个
lgmon agent connect --tools essential
```

| 你对 Agent 说 | 它会做什么 |
|---|---|
| “看看这台电脑在跑什么，把重要的都盯上” | `start_here` → `explore` → `add_monitor` |
| “给这个面板上每个服务写部署和排障文档” | 读本机配置 → `put_monitor_doc` |
| “把网站、网关、Postgres 和 Cloudflare 隧道的关系画出来” | `edit_monitor`（`depends`、`role`） |
| “订单接口挂了，查一下为什么” | `list_alerts` → `get_alert_diagnostics` → `get_alert_events` |
| “严重告警发到我们的飞书值班群” | `feishu_check` → `feishu_test_chat` → `feishu_save_chat` |
| “把这个面板只读共享给内网同事” | `lan_status` → `lan_configure` |

每个页面都能一键复制对应场景的提示词：盯服务、改子服务、写文档、画依赖、排查问题、配告警、接飞书、内网共享、安装 Agent 技能。Agent 拿不到你的密钥：密钥由你在本机填写并加密保存（[MCP 工具](docs/mcp.md)、[Agent 指南](docs/agent-guide.md)）。

## 内置助手：波西米亚

**波西米亚**（<kbd>Ctrl</kbd>+<kbd>J</kbd>）在每个页面都能打开，可以作为右侧分栏、浮窗或整页对话。它由**你本机的 Codex CLI**（`codex app-server`）驱动，能查看真实的进程和端口，在你同意后执行诊断命令，并把结果画成 lgmon 的交互卡片：服务健康、带 **+ 监控** 的进程浏览、可直接确认和静音的告警分诊、设备仪表和 SQL 走势图。

- 知道你正在看哪个页面、看的是什么。
- 切换页面时后台继续运行，对话按设备保存。
- 在另一台设备（或 Android 客户端）上，可以让任何一台已登录且装好 Codex 的电脑或服务器来跑。
- 删除任何东西、发送消息之前都会先问你；内网访客永远碰不到你的 Codex。
- 可选接入阿里云百炼向量和重排模型改善文档检索；不配也能用内置关键字检索。

---

## 架构

```mermaid
flowchart LR
  subgraph PC[被监控的机器：Windows、Linux、Android]
    C[采集器<br/>进程 · 端口 · 服务 · 计划任务<br/>CPU / 内存 / 磁盘 / Docker<br/>HTTP · TCP · 脚本探测]
  end
  subgraph M[lgmon 监控器：一个程序]
    S[(SQLite<br/>原始 24h · 分钟 14d · 小时 365d<br/>+ 历史归档)]
    R[规则 · OOM 预警 · 回放 · 诊断]
    D[活文档]
    W[网页 · HTTP 接口 · SSE]
    P[MCP · 107 个工具]
    B[波西米亚<br/>本机 Codex CLI]
  end
  C -- gRPC + mTLS<br/>离线缓存 --> S
  S --> R --> N[飞书卡片 · 桌面弹窗 · Webhook · Android 通知]
  S --> W
  D --> W
  W --> B
  W --> P --> A[AI Agent]
  W <--> X[云同步<br/>你的其他设备]
  W --> G[内网访客与同事]
```

- 纯 Go（`CGO_ENABLED=0`），内嵌 React 网页和纯 Go SQLite。
- 进程命令行只在本机匹配，不上传。密钥加密存放（Windows 用 DPAPI，Linux 用每个数据目录一把、权限 `0600` 的 AES-GCM 密钥），从不明文打印。

---

## 常用命令

```powershell
lgmon                         # 打开启动小窗（后台常驻托盘）
lgmon run --no-tray           # 只在终端里运行
lgmon status                  # 服务和触发中的告警（--json 给脚本用）
lgmon alerts                  # 触发中的告警
lgmon diagnose <告警ID>       # 生成交给 Agent 的诊断包
lgmon notify pause --for 1h   # 暂停全部通知，监控照常记录
lgmon config validate         # 校验 YAML 配置，带行号
lgmon feishu setup            # 一步步接入飞书
lgmon secret set <名称>       # 加密保存密钥
lgmon storage                 # 磁盘占用、清理和历史归档提取
lgmon agent connect           # 给 AI Agent 的 MCP 接入命令
lgmon update --check          # 检查更新（Linux 上用 sudo lgmon update -y）
```

完整说明见 [命令行](docs/cli.md)。配置 Schema 在 [schemas/](schemas/)，示例在 [examples/](examples/)。

---

## 资源占用

在 Windows 11 上用 **20 个模拟采集器 × 50 个目标 = 1,000 个目标**连续运行 30 分钟：

| 指标 | 结果 |
|---|---|
| 监控器 CPU（平均）/ 内存（峰值） | **1.74% / 102.8 MiB** |
| 1,000 个目标的数据库增长 | 约 480 MB / 小时 |
| 默认保留期（原始 24 小时 / 分钟级 14 天 / 小时级 365 天）的上限 | 约 32.5 GB |
| 采集器离线缓存 | 默认 500 MB |

一台监控 10–50 个服务的电脑只用到其中很小一部分。`lgmon.exe` 含网页约 37 MB。依据见 [M1 验收](docs/acceptance-m1.md#m1-22-工程证据)。

---

## 从源码构建

需要 Go 1.27、Git、Node 22.22.2+ 和 pnpm 11.21.0：

```powershell
.\scripts\build.ps1                                    # 生成 bin\lgmon.exe 和 bin\lgmon-window.exe
.\bin\lgmon.exe --home .\dev-home                      # 用开发数据目录运行，不需要管理员权限
.\scripts\build-installer.ps1 -Version 0.0.0-dev      # 可选：Windows 安装包（Inno Setup 6.7.4）
.\scripts\build-android.ps1 -Version 0.0.0-dev        # 可选：Android APK（JDK 17–23、Android SDK 36）
```

提交前检查：

```powershell
gofmt -l .; go vet ./...; go test ./...; pnpm --dir web test
```

---

## 文档

| 使用 | Agent 与集成 | 内部设计 |
|---|---|---|
| [网页看板](docs/web-panel.md) | [MCP 工具](docs/mcp.md) | [产品需求](docs/PRD.md) |
| [安装与更新](docs/installer.md) | [Agent 指南](docs/agent-guide.md) | [计划与执行记录](docs/PLAN.md) |
| [设备监控](docs/devices.md) | [HTTP 接口](docs/api.md) | [采集传输](docs/transport.md) |
| [规则与回放](docs/rules.md) | [Webhook](docs/webhooks.md) | [汇总与保留](docs/storage.md) |
| [批处理任务](docs/jobs.md) | [指标导出](docs/exports.md) | [采集来源](docs/collection.md) |
| [云同步](docs/cloud-sync.md) | [飞书卡片动作](docs/card-actions.md) | [Windows 服务](docs/windows-service.md) |
| [内网共享与团队](docs/teams.md) | [命令行](docs/cli.md) | [诊断包](docs/diagnostics.md) |
| [Android 客户端](docs/android.md) | [自定义视图](docs/dashboards.md) | [多监控器](docs/multi-monitor.md) |

---

## 许可证

lgmon 以 [PolyForm Noncommercial 1.0.0](LICENSE.md) 发布（另见 [NOTICE](NOTICE)）。个人、学术和非营利用途免费；**商业用途需要作者许可**。

内置头像包括 lgmon 原创插画、[DiceBear Lorelei](https://www.dicebear.com/styles/lorelei/)（CC0 1.0）和 [fiora](https://github.com/yinxin630/fiora)（MIT），详见 `web/src/avatars/LICENSE`。

由 **LFen** 制作 · [GitHub](https://github.com/LFenX/lg-monitor) · [lfen.ink](https://lfen.ink/) · [留白 margin.lfen.ink](https://margin.lfen.ink/)
