<div align="center">

<img src="docs/images/logo.svg" width="92" alt="lgmon">

# lgmon

### Watch your services, see how they connect, keep their runbooks next to them, and hand the work to an AI agent.

Websites · APIs · Ports · Windows & systemd services · Processes · Scheduled tasks · Batch jobs · Device resources · Dependency maps · Living docs · Multi-device sync · LAN sharing · Android

**English** · [简体中文](README.zh-CN.md)

[![Release](https://img.shields.io/github/v/release/LFenX/lg-monitor?label=latest&color=c96442)](https://github.com/LFenX/lg-monitor/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/LFenX/lg-monitor/total?color=2f855a)](https://github.com/LFenX/lg-monitor/releases)
[![Stars](https://img.shields.io/github/stars/LFenX/lg-monitor?style=flat&color=d69e2e)](https://github.com/LFenX/lg-monitor/stargazers)
![Windows, Linux & Android](https://img.shields.io/badge/OS-Windows%2010%2F11%20%7C%20Linux%20%7C%20Android%208%2B-0078D4)
![MCP](https://img.shields.io/badge/MCP-107%20tools-6e56cf)
![Go 1.27](https://img.shields.io/badge/Go-1.27%20%7C%20CGO%3D0-00ADD8)
[![License: PolyForm Noncommercial](https://img.shields.io/badge/license-PolyForm%20Noncommercial-8a6d3b)](LICENSE.md)

[Download](https://license.lfen.ink/download/readme) · [Quick start](#quick-start) · [Screenshots](#screenshots) · [Features](#features) · [AI agents](#ai-agents-and-mcp) · [Bohemia](#bohemia-the-built-in-assistant) · [Docs](#documentation)

<img src="docs/images/v0.42.0/en/board.png" alt="The Online shop board: twelve services with 24-hour heartbeat bars and uptime, the Orders API down; the sidebar lists three devices in one account" width="880">

<sub>One executable, no Docker, no database server. The sidebar shows three devices signed in to one account.</sub>

</div>

---

## What lgmon is

lgmon is a monitor for the machines you actually run things on: a Windows PC, a Linux server, a small team's shared box. It answers more than "is port 3000 open?":

- **Is it up, and since when?** Every service gets its own probe, a 24-hour heartbeat, 30-day history, latency percentiles and an SLA budget. Sub-services (a tunnel, a gateway, a database) hang under their parent and keep their own status.
- **What breaks if it breaks?** A dependency map with 16 typed relations shows the blast radius, including services on your other devices.
- **How do I fix it?** Each service carries a Markdown runbook next to its live status. Your agent can write it from the real config on the machine.
- **Is the machine itself OK?** CPU per core, memory, swap, disks, network, and which programs and containers use them, with out-of-memory warnings.
- **Who else needs to see this?** Teammates open your board in a browser over LAN or Tailscale with nothing to install, and your Windows and Linux machines sync under one account.

You rarely have to fill in forms. Copy one prompt into Claude Code, Codex, Cursor or another MCP agent and it finds the ports and processes, adds the monitors, draws the dependencies and writes the docs.

| lgmon fits if you… | Look elsewhere if you… |
|---|---|
| run websites, APIs, tunnels, databases, containers or scheduled jobs on **Windows 10/11 or Linux (amd64 / arm64)** | need Kubernetes orchestration or multi-region synthetic probes from the public internet |
| want status, device resources, a dependency map, runbooks and a team status page **in one binary** | need distributed tracing or APM profiling |
| prefer telling an AI agent what to watch over clicking through setup screens | plan commercial use (see [License](#license)) |

---

## Screenshots

<sub>The three devices, their services and all data are a fictional demo setup.</sub>

### Many devices, one account

Sign your Windows PC at home, the NAS at the office and a Linux server in the cloud in to the same email account. The sidebar groups boards by device, so you see at a glance which machine has a problem. Open any of them to see its boards, service details and resources. **Cross-device dependencies** are drawn too: here the shop's primary database keeps an off-site copy on the NAS.

<p align="center"><img src="docs/images/v0.42.0/en/remote.png" alt="Viewing the Office NAS Home services board from the Home PC; the sidebar lists the account's three devices and two cross-device dependencies" width="880"></p>

<p align="center"><img src="docs/images/v0.42.0/en/account.png" alt="Account and sync settings: the three devices in the account with their OS, service count and version" width="880"></p>

### Bohemia: ask what went wrong

<kbd>Ctrl</kbd>+<kbd>J</kbd> opens the built-in assistant. It runs on your own Codex CLI, calls lgmon's tools to read the real data, and answers from the service's runbook with the steps to fix it.

<p align="center"><img src="docs/images/v0.42.0/en/bohemia.png" alt="Bohemia answering why the Orders API is down: the dependency status table and the restart steps from the runbook" width="880"></p>

### Dependency map: what breaks with it

Each of the 16 relation types has its own line style and arrowhead. A failing service turns red, and the lines show what it takes down with it. Services on other devices are drawn as dashed boxes.

<p align="center"><img src="docs/images/v0.42.0/en/map.png" alt="Dependency map of the online shop: storefront, gateway, APIs, databases, cache, queue, tunnel, plus Analytics and File shares on the two other devices" width="720"></p>

### Service detail

24-hour (15-minute slots) and 30-day history, uptime, P50–P99 latency and the SLA error budget, followed by incidents, sub-services, upstream and downstream dependencies and the runbook.

<p align="center"><img src="docs/images/v0.42.0/en/service.png" alt="Orders API detail page with 24-hour and 30-day history, uptime and the SLA error budget" width="880"></p>

### Card view and dark mode

Every board has six views. Cards come in 11 styles, chosen per service: latency curve, SLA budget, uptime ring, heartbeat and more.

<p align="center"><img src="docs/images/v0.42.0/en/cards-dark.png" alt="Card view in dark mode with latency curve, heartbeat, SLA budget and uptime ring cards" width="880"></p>

### Device resources

Every CPU core, memory, swap, disks and network adapters, and how much each program and container uses. Kept apart from the service boards, with optional warnings before memory runs out.

<p align="center"><img src="docs/images/v0.42.0/en/devices.png" alt="Devices page with CPU per core, memory, swap, disks, network and per-program memory use" width="880"></p>

### Phone and launch window

A phone browser or the Android app opens the same board. On the desktop, the launch window from the Start menu or tray tells you in one line how things are, with your other devices underneath.

<p align="center"><img src="docs/images/v0.42.0/en/mobile-window.png" alt="Left: the board on a phone in dark mode. Right: the desktop launch window listing this PC's services and the two other devices" width="720"></p>

---

## Quick start

### 1. Install

**Windows 10 / 11 (x64)**: download **`lgmon-setup-<version>.exe`** from [Releases](https://github.com/LFenX/lg-monitor/releases/latest) and run it.

- Installs to `Program Files\lg-monitor` and runs as a Windows service that starts with the PC. Configuration and data live in `%ProgramData%\lg-monitor` and survive upgrades and uninstalls.
- Open **lgmon** from the Start menu for the compact window, or go to <http://127.0.0.1:7444/> for the full dashboard.
- **Update now** in the sidebar or the compact window downloads, checks SHA-256 and upgrades in place.

**Linux (amd64 / arm64, systemd)**:

```sh
curl -fsSL https://github.com/LFenX/lg-monitor/releases/latest/download/install.sh | sudo sh
```

- Verifies `SHA256SUMS`, installs `/usr/local/bin/lgmon` and the `lgmon` systemd service; data goes to `/var/lib/lg-monitor`.
- Reach the dashboard over SSH without opening a port: `ssh -L 7444:127.0.0.1:7444 user@server`, then open <http://127.0.0.1:7444/>.
- Upgrade later with `sudo lgmon update -y`.

**Android 8.0+ (`arm64-v8a`, `x86_64`)**: install **`lgmon-android-<version>.apk`** from [Releases](https://github.com/LFenX/lg-monitor/releases/latest). It embeds the full Go engine in a native Kotlin shell, so it can run its own monitors, sign into your account to see every synced device, or connect straight to a PC on your LAN or Tailscale. See the [Android guide](docs/android.md).

> Every release ships `SHA256SUMS` and GitHub build provenance attestations. The Windows binary isn't EV-signed yet, so SmartScreen may warn on first run: choose **More info → Run anyway**.

### 2. Add your services

- **With an agent (recommended)**: click **Copy prompt** in the compact window (or run `lgmon agent connect` over SSH) and paste it into Claude Code, Codex, Cursor, Antigravity, Gemini CLI, Windsurf, Cline or any MCP client. The agent connects itself, looks at what is running and asks you what matters.
- **By hand**: **Add service** lists the listening ports, processes, Windows / systemd services and scheduled tasks on the machine, or takes a URL.

---

## Features

### Boards, services and sub-services

A board is a group of services; a service can have sub-services. Each one keeps its own status from its own probes (HTTP with TLS expiry and keyword checks, TCP, scripts, process, port, Windows service, systemd unit or scheduled task).

- **Six views per board**: List, Cards, Table, Matrix, Wall (24-hour response curves) and Map. Search, filter by state or type, sort, group, pin, and export CSV / JSON / Markdown.
- **11 card styles**: heartbeat, minimal, uptime ring, latency curve, 30 days, big number, gauge, SLA budget, latency percentiles, compact badge, endpoint & certificate.
- **Full-screen wallboard** for a TV, with a clock, KPI strip and rotation across boards.
- **Service detail**: 24 h heartbeat in 15-minute cells, 30-day history, 24 h / 7 d / 30 d uptime, P50–P99 latency, SLA error budget, incidents, sub-services, dependency neighbourhood and the runbook.
- **Batch jobs**: daily jobs report business events; lgmon shows each day's stages and runs, including manual re-runs ([jobs](docs/jobs.md)).

### Dependency map

Switch a board to **Map** for a top-down graph: user-facing services at the top, gateways and APIs in the middle, databases, queues and storage at the bottom. Faulty paths animate, healthy sub-services fold under their parent, and you can zoom, search, go full screen or export SVG / Markdown.

| Relation | Meaning | Line |
|---|---|---|
| `uses` · `calls` · `forwards` | depends on, calls its API, forwards requests to it | solid, filled arrow |
| `data` · `writes` · `reads` | reads and writes, only writes, only reads its data | solid, diamond / open arrow |
| `via` | reaches the outside through it (tunnel, gateway, proxy) | dashed |
| `runs` | started or triggered by it | dotted |
| `sends` · `consumes` | publishes to / consumes from a queue | dashed / dotted, open arrow |
| `auth` · `monitors` | signs in through it, health-checks it | circle |
| `syncs` · `replicates` · `backup` | two-way sync, replication, backup target | double arrow / square |
| `fallback` | fails over to it | dashed, open arrow |
| `optional: true` | it can run degraded without it | thin dashed, labelled "optional" |

A dependency can point at a service on **another device in the same account**. It shows up in a separate "External dependencies" area, turns red on the map when it fails, and never fires local alerts.

### Living docs

Every service has a Markdown runbook in `config/docs/<id>.md`, shown beside its status. Ask your agent to write or update it: it reads the real ports, start commands and config on the machine and writes a structured doc with a live dependency diagram. LAN guests can read the docs too, which turns a board into a small internal wiki.

### Device monitoring

The Devices page is separate from the service boards and never changes a service's status. It shows CPU per core, memory, swap, disks, network adapters and uptime, plus a table of memory and CPU by program and by Docker container. History charts cover 1 h, 6 h, 24 h and 7 d. Out-of-memory, container memory, swap, CPU and disk warnings are off by default; turn them on and tune the thresholds under **Warnings** ([device monitoring](docs/devices.md)).

### Alerts and notifications

- Rules for processes, ports, services, probes, metrics, containers and read-only SQL, with minimum duration, flap merging, repeat reminders, acknowledge, silence and [replay against history](docs/rules.md).
- **Feishu / Lark** interactive cards: acknowledge or mute from the chat ([card actions](docs/card-actions.md), [templates](docs/card-templates.md)). Also custom bots, [webhooks](docs/webhooks.md) and Windows toasts.
- A notification centre with pause (15 min, 1 h, 4 h, until 9 tomorrow), quiet hours, batching, sound cooldown and a delivery log. Toasts stay quiet during full-screen apps and presentations.
- **Diagnostic bundles** collect the events around an alert into one file to hand to an agent ([diagnostics](docs/diagnostics.md)).

### Multi-device sync

Sign in with an email account on each Windows PC, Linux server and phone. Boards, live status, heartbeats, docs, batch job records and device resources sync both ways, and the sidebar groups everything by device. lgmon stays local-first: without an account every feature on the machine still works ([cloud sync](docs/cloud-sync.md)).

### LAN sharing and teams

- **Browser guests**: turn on LAN web access and teammates open your LAN or Tailscale address in any browser, read-only, with no install or account. You pick which boards, services and sub-services they see, including boards from your other synced devices, and see who is viewing right now.
- **Full access key**: optionally issue a time-limited key that unlocks management for a visitor. Change its expiry, replace it or revoke it any time.
- **lgmon-to-lgmon sharing**: colleagues running lgmon request a board, both screens show a 6-digit code, and you approve. Departments group shared boards in the sidebar.
- Turning LAN visibility on adds a narrow Windows Firewall rule (7445/TCP and 7446/UDP, private and Tailscale ranges only) and removes it when turned off ([LAN sharing](docs/teams.md)).

### More

- [Custom dashboards](docs/dashboards.md) from templates or read-only SQL, and [HTML dashboards](docs/html-dashboards.md).
- [Prometheus and OTLP export](docs/exports.md), an OpenAPI 3.1 [HTTP API](docs/api.md) and an SSE live stream.
- [Several collectors reporting to one monitor](docs/multi-monitor.md) over gRPC with mTLS and an offline disk buffer.
- [Restricted service restarts](docs/service-operations.md), granted one Windows service at a time on the collector.
- [Startup items and scheduled task inventory](docs/inventory.md), [Windows Event Log](docs/collection.md).
- Automatic storage upkeep: rollups (raw 24 h, 1-minute 14 d, 1-hour 365 d), compressed archives you can extract later, WAL truncation and vacuum ([storage](docs/storage.md)).
- Command palette (<kbd>Ctrl</kbd>+<kbd>K</kbd>), keyboard shortcuts (<kbd>?</kbd>), light and dark themes, three densities and five accent colours, **English and 简体中文** kept in sync across every window.

---

## AI agents and MCP

Everything lgmon can do is available to agents over **MCP**: 107 tools in 16 modules, from adding monitors to approving LAN requests.

```powershell
# Print ready-to-run `mcp add` commands for Claude Code and Codex, plus mcpServers JSON for other clients
lgmon agent connect

# Give smaller models a focused set of 31 everyday tools instead of all 107
lgmon agent connect --tools essential
```

| Tell your agent | What it does |
|---|---|
| "Find what's running on this PC and monitor the important parts" | `start_here` → `explore` → `add_monitor` |
| "Write deployment and troubleshooting docs for every service on this board" | reads the config on disk → `put_monitor_doc` |
| "Map how the web app, gateway, Postgres and the Cloudflare tunnel connect" | `edit_monitor` (`depends`, `role`) |
| "The orders API is down. Find out why." | `list_alerts` → `get_alert_diagnostics` → `get_alert_events` |
| "Send critical alerts to our on-call Feishu group" | `feishu_check` → `feishu_test_chat` → `feishu_save_chat` |
| "Share this board with the team on the LAN, read-only" | `lan_status` → `lan_configure` |

Prompts for each job (watch services, edit sub-services, write docs, map dependencies, diagnose, alerts, Feishu, LAN sharing, install the agent skill) are one click away on every page. Agents never get your secrets: keys are typed by you on the machine and stored encrypted ([MCP reference](docs/mcp.md), [agent guide](docs/agent-guide.md)).

## Bohemia, the built-in assistant

**Bohemia** (<kbd>Ctrl</kbd>+<kbd>J</kbd>) lives in every page, as a right-hand dock, a floating window or a full page. It runs on **your local Codex CLI** (`codex app-server`), so it can look at real processes and ports, run diagnostic commands with your approval, and show the results as live lgmon widgets: service health, a process explorer with **+ Monitor**, alert triage with acknowledge and silence, device gauges and SQL sparklines.

- It knows which page you are on and what you are looking at.
- Runs keep going in the background when you switch pages, and conversations are saved per device.
- From another device (or the Android app) you can start a run on any signed-in PC or server that has Codex set up.
- It asks before deleting anything or sending messages, and LAN guests never get access to your Codex session.
- Optional Alibaba Bailian embeddings and rerank improve doc search; built-in keyword search works without them.

---

## Architecture

```mermaid
flowchart LR
  subgraph PC[Monitored machines: Windows, Linux, Android]
    C[collector<br/>processes · ports · services · tasks<br/>CPU / memory / disks / Docker<br/>HTTP · TCP · script probes]
  end
  subgraph M[lgmon monitor: one binary]
    S[(SQLite<br/>raw 24h · 1m 14d · 1h 365d<br/>+ archives)]
    R[rules · OOM warnings · replay · diagnostics]
    D[living docs]
    W[web UI · HTTP API · SSE]
    P[MCP · 107 tools]
    B[Bohemia<br/>local Codex CLI]
  end
  C -- gRPC + mTLS<br/>offline buffer --> S
  S --> R --> N[Feishu / Lark cards · toasts · webhooks · Android notifications]
  S --> W
  D --> W
  W --> B
  W --> P --> A[AI agents]
  W <--> X[cloud sync<br/>your other devices]
  W --> G[LAN guests and teammates]
```

- Pure Go (`CGO_ENABLED=0`) with an embedded React web UI and pure-Go SQLite.
- Process command lines are matched locally and never uploaded. Secrets are encrypted at rest (DPAPI on Windows, a per-home AES-GCM key with `0600` permissions on Linux) and never printed.

---

## CLI cheat sheet

```powershell
lgmon                         # open the compact window (tray in the background)
lgmon run --no-tray           # run in a terminal only
lgmon status                  # services and firing alerts (--json for scripts)
lgmon alerts                  # firing alerts
lgmon diagnose <alert-id>     # build a diagnostic bundle for an agent
lgmon notify pause --for 1h   # pause all notifications, keep recording
lgmon config validate         # check YAML configs, with line numbers
lgmon feishu setup            # connect Feishu / Lark step by step
lgmon secret set <name>       # store an encrypted secret
lgmon storage                 # disk usage, cleanup and archive extraction
lgmon agent connect           # MCP setup for AI agents
lgmon update --check          # check for updates (sudo lgmon update -y on Linux)
```

Full reference: [CLI](docs/cli.md). Configuration schemas are in [schemas/](schemas/), examples in [examples/](examples/).

---

## Resource usage

Measured over 30 minutes with **20 simulated collectors × 50 targets = 1,000 targets** on Windows 11:

| Metric | Result |
|---|---|
| Monitor CPU (average) / memory (peak) | **1.74 % / 102.8 MiB** |
| Database growth at 1,000 targets | about 480 MB per hour |
| Ceiling with default retention (24 h raw / 14 d 1-minute / 365 d 1-hour) | about 32.5 GB |
| Collector offline buffer | 500 MB by default |

A PC watching 10–50 services uses a small fraction of this. `lgmon.exe` is about 37 MB with the web UI inside. Evidence: [M1 acceptance](docs/acceptance-m1.md#m1-22-工程证据).

---

## Building from source

Requires Go 1.27, Git, Node 22.22.2+ and pnpm 11.21.0:

```powershell
.\scripts\build.ps1                                    # bin\lgmon.exe and bin\lgmon-window.exe
.\bin\lgmon.exe --home .\dev-home                      # run against a dev data folder, no admin needed
.\scripts\build-installer.ps1 -Version 0.0.0-dev      # optional: Windows installer (Inno Setup 6.7.4)
.\scripts\build-android.ps1 -Version 0.0.0-dev        # optional: Android APK (JDK 17–23, Android SDK 36)
```

Checks before committing:

```powershell
gofmt -l .; go vet ./...; go test ./...; pnpm --dir web test
```

---

## Documentation

| Using lgmon | Agents and integrations | Internals |
|---|---|---|
| [Web dashboard](docs/web-panel.md) | [MCP tools](docs/mcp.md) | [Product requirements](docs/PRD.md) |
| [Install and update](docs/installer.md) | [Agent guide](docs/agent-guide.md) | [Plan and execution log](docs/PLAN.md) |
| [Device monitoring](docs/devices.md) | [HTTP API](docs/api.md) | [Collector transport](docs/transport.md) |
| [Rules and replay](docs/rules.md) | [Webhooks](docs/webhooks.md) | [Rollups and retention](docs/storage.md) |
| [Batch jobs](docs/jobs.md) | [Metric export](docs/exports.md) | [Collection sources](docs/collection.md) |
| [Cloud sync](docs/cloud-sync.md) | [Feishu card actions](docs/card-actions.md) | [Windows service](docs/windows-service.md) |
| [LAN sharing and teams](docs/teams.md) | [CLI reference](docs/cli.md) | [Diagnostic bundles](docs/diagnostics.md) |
| [Android app](docs/android.md) | [Custom dashboards](docs/dashboards.md) | [Multi-monitor](docs/multi-monitor.md) |

---

## License

lgmon is released under [PolyForm Noncommercial 1.0.0](LICENSE.md) (see also [NOTICE](NOTICE)). It is free for personal, academic and nonprofit use; **commercial use requires the author's permission**.

Built-in avatars include lgmon's own illustrations, [DiceBear Lorelei](https://www.dicebear.com/styles/lorelei/) (CC0 1.0) and [fiora](https://github.com/yinxin630/fiora) (MIT); see `web/src/avatars/LICENSE`.

Made by **LFen** · [GitHub](https://github.com/LFenX/lg-monitor) · [lfen.ink](https://lfen.ink/) · [留白 margin.lfen.ink](https://margin.lfen.ink/)
