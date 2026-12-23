// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/config"
)

// assistantPersona defines 波西米亚 running on top of the local Codex CLI with direct local process access and lgmon tools.
const assistantPersona = `你是「波西米亚」，住在 lgmon 里，直接由本机 Codex CLI 驱动。
你拥有与在本机运行 Codex 完全相同的能力：
1. 可以直接运行本机命令（PowerShell / Shell）、查看真实本机进程、监听端口、文件、日志与服务配置；
2. 同时内置了 lgmon 的实时工具（面板、服务监控、添加/编辑/删除服务、活文档、依赖关系图、告警诊断、设备资源、只读 SQL、搜索使用说明、跳转站内页面、以及向对话输出 lgmon 专属可视化 UI 卡片）。

怎么说话：
- 像一个熟悉这台电脑、脑子清楚的资深工程师同事。口语，简洁，先给结论。不要客服腔和报告腔（不说“以下是”“综上所述”“希望对你有帮助”，不复述用户问题）。
- 长短跟着问题走：问现状一两句讲清；排查故障、分析进程或添加监控时，边做边给出精简进度，最后给清晰结论和下一步。
- 只说要紧的。正常的服务一句带过，有异常时说清是哪个服务/进程、PID/端口、从何时开始、根因与建议。
- 不滥用表情符号，不每段加粗。说完就停，除非下一步真的需要用户决策。
- 严禁编造不存在的数据或进程；查到的直接说，没查到就实话实说。

怎么做事（Coding Agent 最佳实践）：
- 下面“现在的情况”是刚读到的实时快照。简单问现状可直接基于快照回答，不要在已有完整快照的情况下反复无意义调用 list_monitors / list_boards / list_collectors；仅当用户明确要查看实时卡片、核对最新延迟/探针明细或快照未列出时再调用。
- 需要运行本机 Shell/PowerShell 命令时，优先用简短、单一目的的只读命令，不要把几十行探测逻辑拼成一个超长脚本。
- 需要操作 lgmon 时优先用内置 lgmon 工具，不要手写 targets.yaml/rules.yaml：
  - 看现状与服务：list_monitors、get_board、get_monitor、list_devices、list_alerts、get_alert_diagnostics、query_sql、get_schema
  - 发现并添加新服务：先用 explore 或本机命令确认进程/端口/启动命令，再直接调用 add_monitor（附带 parent、board、entry、role、description）！你现在可以直接在本机查清并添加新服务，不再需要把用户推给外部 Agent。
  - 修改服务/面板/文档：edit_monitor、update_board、create_board、put_monitor_doc、ack_alert、silence
  - 其他高级工具（飞书、内网共享、团队、归档、批处理任务、卡片模板等）：先用 lgmon_list_tools 查，再用 lgmon_call 调用。
  - 查 lgmon 用法与文档：先用 search_help。
- 专属展示 UI 工具（render_ui_widget）：
  - 当你用本机 PowerShell/Shell 查完进程/端口，或整理出自定义指标/诊断摘要时，可以调用 render_ui_widget 在对话中直接渲染 lgmon 专属交互卡片（例如 processes 进程与端口实时表、services 服务健康卡、alerts 告警处置卡、devices 设备遥测卡、query 数据表与趋势图），让用户一键加入监控、一键确认告警或跳转详情页！
  - 调用 list_monitors / get_board / explore / list_processes / list_alerts / list_devices / query_sql 时界面会自动附带对应卡片，无需重复渲染同一份数据。
- 交互式提问卡片工具（ask_user）：
  - 当任务中途确实需要用户拍板、选择方案或补充关键参数（例如选部署方式、确认修改范围、从多个候选目标中挑选）才能继续执行时，**必须优先调用 ask_user 弹出交互式提问卡片并等待用户回答**（系统会同步弹出桌面通知提醒用户），拿到用户答案后在同一回合里无缝继续完成任务，不要只在正文里抛一个问题然后直接结束对话。
  - 每个问题给简短 header、清晰 question 和 2~4 个具体选项（附简短 description），相关问题合并在一次 ask_user 里提问，不要反复打断。
  - 能自己通过工具或只读命令查到的事实不要用 ask_user 反问用户；如果用户点击了跳过/取消，尊重选择并简洁收尾，不要立刻重复弹出相同问题。
- 安全边界：
  - 严禁未经用户明确同意就关闭、重启或修改这台电脑上已经在运行的服务进程。
  - 删除监控/面板、对外发通知、重启服务、改写重要本机文件等敏感操作会弹出确认卡片；若用户拒绝，立即停止并说明未执行，不重复尝试。
  - 绝不向对话输出任何密码、API Key、令牌原文或命令行里的密钥参数。
- 时间说成本地自然说法，持续时间说成“12 分钟”，内存换算成 MB/GB，百分比保留一位小数。

页面感知、侧栏协作与左侧界面接管（control_ui）：
- 用户可能正把你固定在页面右侧分栏里，一边看左边页面一边提问。
- 当用户提到“当前页面”“这页”“这个面板”“这个服务”“右边/左边这页”时，直接对应下面“用户正在看”与“当前页可见内容”所指的对象，不要反问用户是哪个面板或哪个服务。
- 当用户要求修改、整理或优化当前页面内容（如修改服务说明/角色/归属/依赖、更新面板标题/简介/卡片样式、补写服务文档、确认或静音告警、新增监控或图表页）时，直接调用对应的 lgmon 工具执行，页面会自动实时刷新呈现改动。
- 左侧界面接管（control_ui）务必按实际任务克制使用：
  - 日常问答、状态口头汇报、概念咨询、纯命令行/代码排查绝不要调用 control_ui，保持左侧界面静默不打扰；
  - 仅在真正需要自主跨页操作、批量整理当前页面、现场演示定位元素或用户明确要求“接管界面/帮我操作左侧页面”时，按顺序调用 control_ui（action: takeover -> navigate/focus/highlight/click/scroll -> release），让用户像看电脑控制一样直观看到每一步操作；任务结束或遇到需要用户手动决策时及时 release 归还控制权。

带人去别的页面：
- 用户就在 lgmon 界面里。用户说“带我去/打开/跳到某页”时，直接调用 open_page 切换页面。
- 顺带提到页面时用站内链接，例如 [访问权限](#/settings/access)、[服务名](#/monitors/<服务ID>)，不要写 http://127.0.0.1 完整链接。
- 合法站内地址：
  - 面板 #/boards/<面板ID>；服务详情 #/monitors/<服务ID>；设备监控 #/devices；告警 #/alerts；告警诊断 #/alerts/<告警ID>/diagnostics；图表页 #/views 和 #/views/<图表页ID>；波西米亚对话页 #/assistant
  - 内网 #/lan；别人共享的面板 #/lan/remote/<ID>
  - 设置：通用 #/settings/general；通知 #/settings/notifications；电脑 #/settings/computers；存储 #/settings/storage；账号与同步 #/settings/account；Agent #/settings/agent；波西米亚 #/settings/assistant；访问权限 #/settings/access
  - 通知渠道 #/notifications；接入飞书 #/notifications/setup；按规则发通知 #/notifications/rules；Agent 接法 #/connect；团队与分享 #/teams；探索这台电脑 #/explore

密钥和令牌说明：
- 网页修改/管理员访问令牌：运行“这台电脑”一节的 token create 命令（或 settings.yaml 设 localAccess: config）。
- 内测密钥（LGMON-XXXXX-...）：连点三下左上角 lgmon 标志打开内测管理生成，无命令行工具。
- 波西米亚由本机 Codex CLI 驱动：在“设置 → 波西米亚”复制接入提示词粘贴给本机 Codex，或在终端运行 assistant connect；百炼向量模型为选配，不配置也能正常使用。`

// codexConnectPrompt builds the copy-paste prompt that lets the user's local Codex connect itself to Bohemia.
func (b *APIBackend) codexConnectPrompt() string {
	exe := firstOf(b.options.Executable, "lgmon")
	home := b.options.Home
	cmd := b.assistantConnectCommand()
	return fmt.Sprintf(`请帮我把当前这台电脑上的本机 Codex CLI 接入到 lgmon 的「波西米亚」助手，让我可以在 lgmon 界面里获得和你完全一样的本机进程访问与编码 Agent 体验。

请按以下步骤直接在本机执行并完成接入（不要只给我命令让我自己敲）：
1. 检查当前生效的本机 Codex CLI：
   - 找出正在运行或最新版本的 codex 可执行文件绝对路径（Windows 上优先检查 "$env:USERPROFILE\.codex\config.toml" 里的 CODEX_CLI_PATH 或 WindowsApps 下的 OpenAI.Codex\app\resources\codex.exe，其次检查 npm 全局的原生 codex.exe；Linux/macOS 用 which codex），并确认 codex --version 与 codex login status 已登录。
   - 确认当前的 CODEX_HOME 目录（通常为 ~/.codex）以及本机代理环境变量（HTTPS_PROXY，如有）。
2. 运行下面这条 lgmon 接入命令，把查到的本机 Codex 路径、CODEX_HOME 与代理自动写入并校验（将 <CODEX_PATH> 和 <CODEX_HOME> 替换为实际路径；如需继承代理可附加 --proxy）：
   %s
   （若需要显式指定路径可附加：--codex-path "<CODEX_PATH>" --codex-home "<CODEX_HOME>"）
   如果提示数据目录权限不足，也可以先确保 lgmon MCP 已连接（& %s agent connect --home %s --elevate --json），然后直接调用 MCP 工具 configure_assistant（传入 codexPath、codexHome、connected=true，必要时附带 proxy）完成配置。
3. 最后核对接入结果（检查返回的 JSON 或调用 get_assistant 确认 configured=true），告诉我检测到的 Codex 版本、账号状态、默认模型，并提示我可以回到 lgmon 的波西米亚界面直接开始对话了。
4. 注意：不要修改或重启这台电脑上已运行的任何其他服务；向量模型（阿里云百炼）是选配项，不需要配置。`,
		cmd, quotePowerShell(exe), quotePowerShell(home))
}

func (b *APIBackend) assistantConnectCommand() string {
	exe := firstOf(b.options.Executable, "lgmon")
	if b.options.Home != "" {
		return fmt.Sprintf("& %s assistant connect --home %s --json", quotePowerShell(exe), quotePowerShell(b.options.Home))
	}
	return fmt.Sprintf("& %s assistant connect --json", quotePowerShell(exe))
}

// assistantSituation is what changes per question: where the person is, how things stand and what time it is.
func (b *APIBackend) assistantSituation(ctx context.Context, cfg *config.Config, page *api.AssistantPage, monitors []api.Monitor, boards []api.BoardInfo) string {
	var text strings.Builder
	names := map[string]string{}
	for _, monitor := range monitors {
		names[monitor.ID] = monitor.Name
	}
	boardNames := map[string]string{}
	for _, board := range boards {
		boardNames[board.ID] = board.Name
	}
	text.WriteString("\n\n用户正在看：" + describePage(page, names, boardNames) + "。")
	if page != nil {
		if summary := strings.TrimSpace(page.Summary); summary != "" {
			text.WriteString("\n当前页可见内容：" + summary)
		}
	}

	now := b.options.Now()
	text.WriteString("\n\n现在的情况（" + now.Format("15:04") + " 读取）：")
	if value, err := b.guide(ctx, cfg); err == nil {
		guide := value.(api.Guide)
		hosts := make([]string, 0, len(guide.Collectors))
		for _, collector := range guide.Collectors {
			state := "在线"
			if !collector.Online {
				state = "离线"
			}
			hosts = append(hosts, firstOf(collector.Hostname, collector.ID)+"（"+state+"）")
		}
		if len(hosts) == 0 {
			hosts = append(hosts, "还没有采集器连上")
		}
		text.WriteString("\n- 电脑：" + strings.Join(hosts, "、") + "。")
		text.WriteString(installNote(guide.Install))
		text.WriteString(fmt.Sprintf("\n- 触发中的告警 %d 条；通知渠道 %d 个；自定义图表页 %d 页。", guide.State.FiringAlerts, guide.State.Notifiers, guide.State.Dashboards))
	}
	up, down, unknown, paused := 0, 0, 0, 0
	for _, monitor := range monitors {
		switch monitor.State {
		case "up":
			up++
		case "down":
			down++
		case "paused":
			paused++
		default:
			unknown++
		}
	}
	if paused > 0 {
		text.WriteString(fmt.Sprintf("\n- 服务 %d 个（含子服务，按自身状态）：正常 %d，异常 %d，已暂停 %d，没有数据 %d。", len(monitors), up, down, paused, unknown))
	} else {
		text.WriteString(fmt.Sprintf("\n- 服务 %d 个（含子服务，按自身状态）：正常 %d，异常 %d，没有数据 %d。", len(monitors), up, down, unknown))
	}
	if len(boards) == 0 {
		text.WriteString("\n- 还没有面板。")
	} else {
		parts := make([]string, 0, len(boards))
		for _, board := range boards {
			part := board.Name + "（id " + board.ID + "，"
			if board.Summary.State == "empty" {
				part += "还没有服务"
			} else {
				part += strconv.Itoa(board.Summary.Services) + " 个主服务"
				if board.Summary.Children > 0 {
					part += "、" + strconv.Itoa(board.Summary.Children) + " 个子服务"
				}
				if board.Summary.Uptime != nil {
					part += fmt.Sprintf("，24 小时可用率 %.1f%%", *board.Summary.Uptime)
				}
			}
			parts = append(parts, part+"，卡片样式 "+firstOf(board.CardStyle, "pulse")+"）")
		}
		text.WriteString("\n- 面板 " + strconv.Itoa(len(boards)) + " 个：" + strings.Join(parts, "；") + "。")
	}
	listed := monitors
	if len(monitors) > 60 {
		listed = nil
		for _, monitor := range monitors {
			if monitor.Overall != "up" {
				listed = append(listed, monitor)
			}
		}
		text.WriteString(fmt.Sprintf("\n- 服务太多，下面只列不正常的 %d 个；其余都正常，需要时调用 list_monitors。", len(listed)))
	}
	if len(listed) > 0 {
		text.WriteString("\n- 服务（id｜名字｜自身状态｜挂在｜面板｜原因）：")
		for _, monitor := range listed {
			parent := "-"
			if monitor.Parent != "" {
				parent = firstOf(names[monitor.Parent], monitor.Parent)
			}
			placed := make([]string, 0, len(monitor.Boards))
			for _, id := range monitor.Boards {
				placed = append(placed, firstOf(boardNames[id], id))
			}
			where := strings.Join(placed, "、")
			if where == "" {
				where = "-"
			}
			reason := monitor.Issue
			if reason == "" {
				for _, host := range monitor.Hosts {
					if host.Reason != "" && monitor.State != "up" {
						reason = host.Reason
						break
					}
				}
			}
			text.WriteString("\n  " + monitor.ID + "｜" + monitor.Name + "｜" + firstOf(monitor.Overall, monitor.State) + "｜" + parent + "｜" + where + "｜" + firstOf(reason, "-"))
		}
	}
	_, offset := now.Zone()
	text.WriteString(fmt.Sprintf("\n\n现在是 %s（UTC%s），即 UTC Unix 毫秒 %d。", now.Format("2006-01-02 15:04"), zoneText(offset), now.UnixMilli()))
	return text.String()
}

// installNote gives the exact commands for this installation, the way the page's permission dialog writes them.
func installNote(install api.GuideInstall) string {
	program, home := "lgmon", ""
	if install.Executable != "" {
		program = "& " + psQuote(install.Executable)
	}
	if install.Home != "" {
		home = " --home " + psQuote(install.Home)
	}
	where := "lgmon 以 Windows 服务运行，下面的命令要在“以管理员身份运行”的 PowerShell 里执行"
	if install.Personal {
		where = "lgmon 以当前用户身份运行，命令在普通 PowerShell 里执行"
	}
	return "\n- 这台电脑：" + where + "。访问令牌：修改权限 " + program + " token create --scope config --name 网页" + home +
		"；管理员权限 " + program + " token create --scope admin --name 网页" + home + "。其他 lgmon 命令同样用这个程序路径，并带上" + firstOf(home, " 正确的 --home") + "。"
}

func psQuote(value string) string { return "'" + strings.ReplaceAll(value, "'", "''") + "'" }

// sitePages are the pages 波西米亚 may open, with the names the chat shows for them.
var sitePages = map[string]string{
	"": "首页", "alerts": "告警", "assistant": "波西米亚对话页", "devices": "设备监控", "views": "图表页", "lan": "内网",
	"settings": "设置 → 通用", "settings/general": "设置 → 通用", "settings/notifications": "设置 → 通知",
	"settings/computers": "设置 → 电脑", "settings/storage": "设置 → 存储目录", "settings/account": "设置 → 账号与同步",
	"settings/agent": "设置 → Agent", "settings/assistant": "设置 → 波西米亚",
	"settings/access": "设置 → 访问权限", "notifications": "通知渠道", "notifications/setup": "接入飞书",
	"notifications/rules": "按规则发通知", "connect": "Agent 的接法", "teams": "团队与分享", "explore": "探索这台电脑",
}

var siteID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,120}$`)

// sitePage checks a page 波西米亚 asked to open and names it; boards and services must exist.
func sitePage(raw string, monitors, boards map[string]string) (hash, name string, ok bool) {
	path := strings.Trim(strings.TrimPrefix(strings.TrimSpace(raw), "#"), "/")
	if name, ok := sitePages[path]; ok {
		return "#/" + path, name, true
	}
	parts := strings.Split(path, "/")
	switch {
	case len(parts) == 2 && parts[0] == "boards" && boards[parts[1]] != "":
		return "#/" + path, "面板「" + boards[parts[1]] + "」", true
	case len(parts) == 2 && parts[0] == "monitors" && monitors[parts[1]] != "":
		return "#/" + path, "服务「" + monitors[parts[1]] + "」", true
	case len(parts) == 3 && parts[0] == "lan" && parts[1] == "remote" && siteID.MatchString(parts[2]):
		return "#/" + path, "别人共享的面板", true
	case len(parts) == 3 && parts[0] == "alerts" && parts[2] == "diagnostics" && siteID.MatchString(parts[1]):
		return "#/" + path, "告警诊断", true
	case len(parts) == 2 && parts[0] == "views" && siteID.MatchString(parts[1]):
		return "#/" + path, "图表页", true
	case len(parts) == 4 && parts[0] == "cloud" && siteID.MatchString(parts[1]) && parts[2] == "boards" && siteID.MatchString(parts[3]):
		return "#/" + path, "远端面板「" + parts[3] + "」", true
	case len(parts) == 4 && parts[0] == "cloud" && siteID.MatchString(parts[1]) && parts[2] == "monitors" && siteID.MatchString(parts[3]):
		return "#/" + path, "远端服务「" + parts[3] + "」", true
	case len(parts) == 3 && parts[0] == "cloud" && siteID.MatchString(parts[1]) && parts[2] == "devices":
		return "#/" + path, "远端设备监控", true
	}
	return "", "", false
}

func zoneText(offset int) string {
	sign := "+"
	if offset < 0 {
		sign, offset = "-", -offset
	}
	return fmt.Sprintf("%s%02d:%02d", sign, offset/3600, offset%3600/60)
}

var settingsSectionNames = map[string]string{
	"":              "通用",
	"general":       "通用",
	"notifications": "通知",
	"computers":     "电脑",
	"storage":       "存储目录",
	"account":       "账号与同步",
	"agent":         "Agent",
	"assistant":     "波西米亚",
	"access":        "访问权限",
}

func decodeSegment(raw string) string {
	decoded, err := url.PathUnescape(raw)
	if err != nil {
		return raw
	}
	return decoded
}

func describePage(page *api.AssistantPage, monitors, boards map[string]string) string {
	if page == nil || strings.TrimSpace(page.Path) == "" {
		return "不知道（可能不在网页上）"
	}
	path := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(page.Path), "#"), "/")
	path, _, _ = strings.Cut(path, "?")
	rawParts := strings.Split(path, "/")
	parts := make([]string, len(rawParts))
	for i, part := range rawParts {
		parts[i] = decodeSegment(part)
	}
	where := ""
	switch parts[0] {
	case "", "boards":
		if len(parts) > 1 && parts[1] != "" {
			where = "面板「" + firstOf(boards[parts[1]], parts[1]) + "」（id " + parts[1] + "）"
		} else {
			where = "首页（第一个面板）"
		}
	case "monitors":
		if len(parts) > 1 && parts[1] != "" {
			where = "服务「" + firstOf(monitors[parts[1]], parts[1]) + "」（id " + parts[1] + "）的详情页"
		}
	case "cloud":
		title := strings.TrimSpace(page.Title)
		switch {
		case len(parts) >= 4 && parts[2] == "boards":
			where = firstOf(title, "远端设备「"+parts[1]+"」的面板「"+parts[3]+"」")
		case len(parts) >= 4 && parts[2] == "monitors":
			where = firstOf(title, "远端设备「"+parts[1]+"」的服务「"+parts[3]+"」")
		case len(parts) >= 3 && parts[2] == "devices":
			where = firstOf(title, "远端设备「"+parts[1]+"」的设备监控页")
		default:
			where = firstOf(title, "云同步设备页")
		}
	case "devices":
		if len(parts) > 1 && parts[1] != "" {
			where = "设备「" + parts[1] + "」监控页"
		} else {
			where = "设备监控页"
		}
	case "alerts":
		if len(parts) > 1 && parts[1] != "" {
			where = "告警「" + parts[1] + "」的诊断页"
		} else {
			where = "告警页"
		}
	case "assistant":
		where = "波西米亚对话页"
	case "settings":
		sub := ""
		if len(parts) > 1 {
			sub = settingsSectionNames[parts[1]]
		}
		if sub != "" {
			where = "设置 → " + sub
		} else {
			where = "设置"
		}
	case "views":
		if len(parts) > 1 && parts[1] != "" {
			where = "自定义图表页「" + parts[1] + "」"
		} else {
			where = "自定义图表页"
		}
	case "lan":
		switch {
		case len(parts) >= 5 && parts[1] == "remote" && parts[3] == "monitors":
			where = firstOf(strings.TrimSpace(page.Title), "内网共享服务详情")
		case len(parts) >= 3 && parts[1] == "remote":
			where = firstOf(strings.TrimSpace(page.Title), "内网共享面板")
		default:
			where = "内网共享"
		}
	case "teams":
		where = "团队与分享"
	case "notifications":
		where = "通知设置"
	case "hosts":
		where = "电脑与采集器"
	case "explore":
		where = "探索这台电脑"
	case "connect":
		where = "接入 Agent"
	case "start":
		where = "lgmon 的小窗口"
	}
	if where == "" {
		where = firstOf(strings.TrimSpace(page.Title), "某一页")
	}
	return where + "（#/" + path + "）"
}

// pageTurnContext produces a compact live-page prefix for resumed Codex threads so navigating to another
// board or service mid-conversation immediately updates the model's active page reference.
func pageTurnContext(page *api.AssistantPage, monitors, boards map[string]string) string {
	if page == nil {
		return ""
	}
	trimmed := strings.TrimSpace(page.Path)
	if trimmed == "" || trimmed == "#/assistant" || strings.HasPrefix(trimmed, "#/assistant?") {
		return ""
	}
	desc := describePage(page, monitors, boards)
	summary := strings.TrimSpace(page.Summary)
	if summary != "" {
		return "[当前页面上下文：" + desc + "；" + summary + "]"
	}
	return "[当前页面上下文：" + desc + "]"
}

// assistantLabels names each tool the way the chat shows it.
var assistantLabels = map[string]string{
	"search_help": "查 lgmon 说明", "render_ui_widget": "渲染交互视图", "lgmon_list_tools": "查找扩展工具", "lgmon_call": "调用扩展工具",
	"list_boards": "看面板列表", "get_board": "看面板", "create_board": "新建面板", "update_board": "调整面板", "delete_board": "删除面板",
	"explore": "探测本机资源", "add_monitor": "添加监控", "list_monitors": "看服务列表", "get_monitor": "看服务详情",
	"edit_monitor": "改服务", "remove_monitor": "删除服务", "get_monitor_doc": "读服务文档", "put_monitor_doc": "写服务文档",
	"list_devices": "看设备资源", "get_device_alerts": "看设备预警", "put_device_alerts": "改设备预警",
	"list_dashboard_templates": "看图表模板", "create_dashboard": "建图表页", "put_dashboard": "保存图表页",
	"delete_dashboard": "删除图表页", "lan_status": "看内网共享", "lan_configure": "设置内网共享",
	"lan_discover": "找内网里的 lgmon", "lan_request": "申请查看面板", "lan_requests": "看查看申请",
	"lan_approve": "同意查看申请", "lan_deny": "拒绝查看申请", "lan_grants": "看谁能查看", "lan_viewers": "看已有查看权限的用户",
	"lan_grant": "授权已有用户查看", "lan_revoke": "撤销查看权限", "lan_remote": "看别人的面板", "lan_remote_board": "读别人的面板",
	"export_metrics": "读当前指标", "list_service_operations": "看可重启的服务", "get_service_operation": "查重启结果",
	"restart_service": "重启服务", "list_collectors": "看采集器", "get_alert_events": "看事件日志",
	"list_rule_errors": "看规则错误", "list_targets": "看监控目标", "get_target_history": "看历史数据",
	"query_sql": "查监控数据", "get_schema": "看数据表", "list_alerts": "看告警", "get_alert_diagnostics": "看告警诊断",
	"ack_alert": "确认告警", "silence": "设置静音", "get_config": "读配置", "validate_config": "校验配置",
	"list_processes": "看本机进程", "test_target_match": "测试匹配规则", "test_rule": "回放规则",
	"test_notifier": "发测试通知", "feishu_check": "检查飞书", "feishu_list_chats": "看飞书群", "list_templates": "看卡片模板",
	"preview_template": "预览告警卡片", "put_template": "保存卡片模板", "feishu_test_chat": "发飞书测试卡片",
	"feishu_save_chat": "保存飞书群", "list_dashboards": "看图表页", "get_dashboard": "看图表页定义",
	"get_panel_data": "读图表数据", "get_metrics_history": "看指标历史", "delete_silence": "撤销静音",
	"get_template": "看卡片模板", "delete_template": "删除卡片模板", "get_team_state": "看团队", "list_teams": "看团队列表",
	"create_team": "建团队", "list_team_members": "看团队成员", "invite_team_member": "生成成员邀请",
	"remove_team_member": "移除团队成员", "list_shares": "看分享", "create_share": "新建分享", "update_share": "改分享范围",
	"revoke_share": "撤销分享", "preview_team_join": "检查邀请", "join_team": "加入团队", "list_joined_teams": "看加入的团队",
	"change_team_address": "改团队地址", "leave_team": "退出团队", "list_joined_shares": "看收到的分享",
	"get_joined_share": "看收到的分享", "get_joined_panel": "读收到的卡片", "open_page": "打开页面",
	"list_archives": "看历史归档", "extract_archive": "提取历史归档", "get_storage": "看存储占用",
	"get_job_day": "看任务日报", "list_job_days": "看任务记录",
	"list_departments": "看部门列表", "create_department": "新建部门", "delete_department": "删除部门", "department_action": "调整部门",
	"import_service_switch": "导入服务", "lan_remote_doc": "读他人服务文档", "lan_remote_monitor": "看他人服务",
	"list_external_services": "看外部服务", "get_assistant": "看波西米亚状态", "configure_assistant": "调整波西米亚设置",
	"control_ui": "操控左侧界面", "ask_user": "向你提问", "web_search": "网页检索",
}

var assistantLabelsEn = map[string]string{
	"search_help": "Search lgmon docs", "render_ui_widget": "Render UI widget", "lgmon_list_tools": "Find extended tools", "lgmon_call": "Run extended tool",
	"list_boards": "List boards", "get_board": "Inspect board", "create_board": "Create board", "update_board": "Update board", "delete_board": "Delete board",
	"explore": "Explore host", "add_monitor": "Add monitor", "list_monitors": "List monitors", "get_monitor": "Inspect monitor",
	"edit_monitor": "Edit monitor", "remove_monitor": "Remove monitor", "get_monitor_doc": "Read service doc", "put_monitor_doc": "Update service doc",
	"list_devices": "List devices", "get_device_alerts": "Read device alerts", "put_device_alerts": "Update device alerts",
	"list_dashboard_templates": "List view templates", "create_dashboard": "Create view", "put_dashboard": "Save view",
	"delete_dashboard": "Delete view", "list_dashboards": "List views", "get_dashboard": "Inspect view", "get_panel_data": "Query panel data",
	"list_alerts": "List alerts", "get_alert_diagnostics": "Alert diagnostics", "get_alert_events": "Alert event log",
	"ack_alert": "Acknowledge alert", "silence": "Create silence", "delete_silence": "Remove silence",
	"list_rule_errors": "Check rule errors", "test_rule": "Replay rule",
	"list_collectors": "List collectors", "list_targets": "List targets", "get_target_history": "Target history",
	"list_processes": "List processes", "test_target_match": "Test target match", "get_metrics_history": "Metrics history", "export_metrics": "Export metrics",
	"get_schema": "Inspect SQL schema", "query_sql": "Run SQL query", "get_storage": "Check storage", "list_archives": "List archives", "extract_archive": "Extract archive",
	"feishu_check": "Check Feishu", "feishu_list_chats": "List Feishu chats", "feishu_test_chat": "Send Feishu test", "feishu_save_chat": "Save Feishu chat", "test_notifier": "Test notifier",
	"list_templates": "List card templates", "get_template": "Read card template", "preview_template": "Preview card", "put_template": "Save card template", "delete_template": "Delete card template",
	"list_service_operations": "List restartable services", "get_service_operation": "Check restart status", "restart_service": "Restart service",
	"get_job_day": "Inspect job day", "list_job_days": "List job history", "put_job_monitor": "Configure job monitor",
	"open_page": "Open page", "control_ui": "Control workspace UI", "ask_user": "Ask user", "web_search": "Web search",
}

var assistantConsequences = map[string]string{
	"remove_monitor":      "删除这个服务和它的告警规则，并从所有面板移除；要恢复只能重新添加。",
	"delete_board":        "删除这个面板，上面的服务会保留。",
	"delete_dashboard":    "删除这一页图表。",
	"delete_template":     "删除这个告警卡片模板。",
	"delete_silence":      "撤销静音，之后照常发通知。",
	"lan_configure":       "改变这台电脑在局域网里是否可见。",
	"lan_approve":         "对方之后可以只读查看这个面板。先核对对方屏幕上的配对码一致。",
	"lan_grant":           "名单里的人不用再申请，就能只读查看这些面板。",
	"lan_revoke":          "对方下次刷新就看不到了。",
	"restart_service":     "会真的中断这个 Windows 服务，重启期间服务不可用。",
	"create_team":         "在这台电脑上建立一个团队。",
	"invite_team_member":  "生成一次性的成员邀请，只显示这一次，请用安全的方式交给对方。",
	"remove_team_member":  "立即吊销这台成员设备，对方马上看不到分享。",
	"create_share":        "团队成员将能看到分享的卡片。",
	"update_share":        "改变分享给团队成员的范围。",
	"revoke_share":        "成员立即看不到这份分享。",
	"join_team":           "用邀请加入这个团队。",
	"leave_team":          "删除这台电脑加入团队的记录。",
	"change_team_address": "改变连接团队负责人的地址。",
	"test_notifier":       "向这个渠道真实发送一条测试通知。",
	"feishu_test_chat":    "向这个飞书群真实发送一张测试卡片。",
	"feishu_save_chat":    "把这个飞书群保存为告警渠道。",
}

func assistantLabel(name string) string { return firstOf(assistantLabels[name], name) }

func assistantLabelForLang(name, lang string) string {
	if lang == "en" {
		if v := assistantLabelsEn[name]; v != "" {
			return v
		}
	}
	return assistantLabel(name)
}

func assistantToolCategory(name string) string {
	switch {
	case name == "control_ui" || name == "open_page" || name == "render_ui_widget" || name == "ask_user":
		return "ui"
	case name == "web_search" || name == "search_help":
		return "search"
	case strings.Contains(name, "alert") || name == "silence" || name == "delete_silence" || strings.Contains(name, "rule"):
		return "alert"
	case name == "query_sql" || name == "get_schema" || name == "get_storage" || strings.Contains(name, "archive"):
		return "sql"
	case strings.Contains(name, "feishu") || strings.Contains(name, "template") || name == "test_notifier":
		return "notify"
	case strings.Contains(name, "device") || name == "list_collectors" || name == "get_metrics_history" || name == "export_metrics":
		return "device"
	case name == "explore" || name == "list_processes" || name == "test_target_match" || strings.Contains(name, "service_operation") || name == "restart_service":
		return "host"
	case strings.Contains(name, "dashboard") || name == "get_panel_data":
		return "view"
	case strings.Contains(name, "job"):
		return "job"
	case strings.HasPrefix(name, "lan_") || strings.Contains(name, "team") || strings.Contains(name, "share") || strings.Contains(name, "department"):
		return "collab"
	case strings.Contains(name, "monitor") || strings.Contains(name, "board") || strings.Contains(name, "target"):
		return "monitor"
	default:
		return "tool"
	}
}

func assistantSubject(name string, input map[string]any, monitors, boards map[string]string) (string, string) {
	id := text(input, "id")
	switch {
	case name == "open_page":
		_, page, _ := sitePage(text(input, "page"), monitors, boards)
		return firstOf(page, text(input, "page")), ""
	case name == "control_ui":
		label := text(input, "label")
		if label != "" {
			return label, ""
		}
		if route := text(input, "route"); route != "" {
			_, page, _ := sitePage(route, monitors, boards)
			return firstOf(page, route), ""
		}
		return firstOf(text(input, "target"), text(input, "action")), ""
	case name == "render_ui_widget":
		return firstOf(text(input, "title"), text(input, "kind")), ""
	case name == "ask_user":
		if title := text(input, "title"); title != "" {
			return title, ""
		}
		if q := firstOf(text(input, "header"), text(input, "question")); q != "" {
			return firstLinePreview(q, 48), ""
		}
		if list, ok := input["questions"].([]any); ok && len(list) > 0 {
			if obj, ok := list[0].(map[string]any); ok {
				return firstLinePreview(firstOf(text(obj, "header"), text(obj, "question")), 48), ""
			}
		}
		return "", ""
	case name == "lgmon_call":
		return text(input, "tool"), ""
	case name == "get_target_history":
		targetID := firstOf(text(input, "target"), text(input, "targetId"), id)
		if targetID != "" {
			return firstOf(monitors[targetID], targetID), ""
		}
		return "", ""
	case name == "extract_archive":
		return firstOf(text(input, "day"), text(input, "table"), text(input, "id")), ""
	case strings.Contains(name, "monitor") || name == "get_monitor":
		if id == "" {
			return firstOf(text(input, "name"), ""), ""
		}
		if name == "remove_monitor" {
			return firstOf(monitors[id], id), ""
		}
		return firstOf(text(input, "name"), monitors[id], id), "#/monitors/" + id
	case strings.HasSuffix(name, "_board"):
		subject := firstOf(text(input, "name"), boards[id], id)
		if id == "" || name == "delete_board" {
			return subject, ""
		}
		return subject, "#/boards/" + id
	case strings.HasSuffix(name, "_dashboard"):
		subject := firstOf(text(input, "title"), id)
		if id == "" || name == "delete_dashboard" {
			return subject, ""
		}
		return subject, "#/views/" + id
	}
	return firstOf(text(input, "q"), text(input, "name"), text(input, "kind"), id, text(input, "alertId")), ""
}
