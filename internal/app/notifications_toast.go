// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/notify"
	"github.com/LFenX/lg-monitor/internal/notify/cards"
	"github.com/LFenX/lg-monitor/internal/rules"
)

func toastTag(alert rules.Alert) string {
	raw := alert.RuleID + "\x00" + alert.CollectorID + "\x00" + alert.TargetID + "\x00" + alert.InstanceKey
	sum := sha256.Sum256([]byte(raw))
	return "a-" + hex.EncodeToString(sum[:16])
}

func toastDashboardLink(baseURL string, fragment string) string {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		return ""
	}
	if fragment == "" {
		return base + "/#/alerts"
	}
	return base + "/" + strings.TrimLeft(fragment, "/")
}

func cleanToastSummary(summary, ruleName, targetName string) string {
	s := strings.TrimSpace(summary)
	if s == "" {
		return ""
	}
	if ruleName != "" {
		for _, sep := range []string{"：", ": "} {
			if after, ok := strings.CutPrefix(s, ruleName+sep); ok && strings.TrimSpace(after) != "" {
				s = strings.TrimSpace(after)
				break
			}
		}
	}
	if targetName != "" {
		if after, ok := strings.CutPrefix(s, targetName+" "); ok && strings.TrimSpace(after) != "" {
			s = strings.TrimSpace(after)
		}
	}
	return s
}

func formatToastDuration(ms int64) string {
	if ms < 1000 {
		return "不足 1 秒"
	}
	d := time.Duration(ms) * time.Millisecond
	if d < time.Minute {
		return fmt.Sprintf("%d 秒", int(d.Seconds()))
	}
	if d < time.Hour {
		m := int(d.Minutes())
		s := int(d.Seconds()) % 60
		if s == 0 || m >= 10 {
			return fmt.Sprintf("%d 分钟", m)
		}
		return fmt.Sprintf("%d 分 %d 秒", m, s)
	}
	h := int(d.Hours())
	m := int(d.Minutes()) % 60
	if m == 0 {
		return fmt.Sprintf("%d 小时", h)
	}
	return fmt.Sprintf("%d 小时 %d 分", h, m)
}

func toastLabelAndTone(alert rules.Alert) (label, tone string) {
	if alert.State == rules.StateResolved {
		return "已恢复", "resolved"
	}
	switch alert.Severity {
	case "critical":
		return "严重告警", "critical"
	case "warning":
		return "警告", "warning"
	default:
		return "提示", "info"
	}
}

func toastTargetName(input cards.Input) string {
	if strings.TrimSpace(input.Target.Name) != "" {
		return strings.TrimSpace(input.Target.Name)
	}
	if strings.TrimSpace(input.Alert.TargetID) != "" {
		return strings.TrimSpace(input.Alert.TargetID)
	}
	return strings.TrimSpace(input.Rule.Name)
}

func toastHostName(input cards.Input) string {
	if strings.TrimSpace(input.Host.Name) != "" {
		return strings.TrimSpace(input.Host.Name)
	}
	return strings.TrimSpace(input.Alert.CollectorID)
}

func toastContent(input cards.Input) notify.Toast {
	label, tone := toastLabelAndTone(input.Alert)
	target := toastTargetName(input)
	host := toastHostName(input)

	title := label
	if input.Alert.Flapping {
		if target != "" {
			title = target + " · 抖动已合并"
		} else {
			title = "告警抖动已合并"
		}
	} else if target != "" {
		title = target + " · " + label
	}

	var lines []string
	summary := cleanToastSummary(input.Alert.Summary, input.Rule.Name, target)
	value := strings.TrimSpace(input.Value)

	if input.Alert.Flapping {
		if len(input.Alerts) > 0 {
			total := input.AlertsTotal
			if total < len(input.Alerts) {
				total = len(input.Alerts)
			}
			lines = append(lines, fmt.Sprintf("10 分钟内频繁变化，已合并 %d 条通知", total))
		} else if strings.TrimSpace(input.Detail) != "" {
			lines = append(lines, strings.TrimSpace(input.Detail))
		}
		if summary != "" {
			lines = append(lines, summary)
		}
	} else if input.Alert.State == rules.StateResolved {
		dur := ""
		if input.Alert.StartedAt > 0 && input.Alert.ResolvedAt > input.Alert.StartedAt {
			dur = "故障持续 " + formatToastDuration(input.Alert.ResolvedAt-input.Alert.StartedAt)
		}
		if dur != "" && value != "" {
			lines = append(lines, dur+" · "+value)
		} else if dur != "" {
			lines = append(lines, dur)
		} else if value != "" {
			lines = append(lines, value)
		}
		if summary != "" {
			lines = append(lines, summary)
		}
	} else {
		if value != "" && summary != "" && !strings.Contains(summary, value) {
			lines = append(lines, value+" · "+summary)
		} else if summary != "" {
			lines = append(lines, summary)
		} else if value != "" {
			lines = append(lines, value)
		} else if detail := strings.TrimSpace(input.Detail); detail != "" {
			lines = append(lines, detail)
		}
	}

	if len(input.Events) > 0 {
		event := input.Events[len(input.Events)-1]
		message := []rune(strings.TrimSpace(event.Message))
		if len(message) > 200 {
			message = message[:200]
		}
		localTime := time.UnixMilli(event.TS).Local().Format("15:04:05")
		eventHead := fmt.Sprintf("关联事件（%s）：%s #%d", localTime, event.Provider, event.EventID)
		if strings.TrimSpace(event.Subject) != "" {
			eventHead += " " + strings.TrimSpace(event.Subject)
		}
		if len(message) > 0 {
			lines = append(lines, eventHead+" — "+string(message))
		} else {
			lines = append(lines, eventHead)
		}
	}

	var attrParts []string
	if host != "" {
		attrParts = append(attrParts, host)
	}
	if strings.HasPrefix(input.Alert.NotificationKey, "resume:") {
		attrParts = append(attrParts, "暂停后补发")
	} else if strings.HasPrefix(input.Alert.NotificationKey, "renotify:") {
		attrParts = append(attrParts, "持续提醒")
	}
	ts := input.Alert.NotificationAt
	if ts == 0 {
		if input.Alert.State == rules.StateResolved && input.Alert.ResolvedAt > 0 {
			ts = input.Alert.ResolvedAt
		} else {
			ts = input.Alert.StartedAt
		}
	}
	if ts > 0 {
		attrParts = append(attrParts, time.UnixMilli(ts).Local().Format("15:04"))
	}

	var launchURL, actionLabel string
	if input.Alert.ID != "" {
		launchURL = toastDashboardLink(input.DashboardURL, "#/alerts/"+url.PathEscape(input.Alert.ID)+"/diagnostics")
		actionLabel = "查看详情"
	} else if input.Alert.TargetID != "" && input.Alert.TargetID != rules.CollectorTargetID && input.Alert.TargetID != rules.EventLogTargetID {
		launchURL = toastDashboardLink(input.DashboardURL, "#/monitors/"+url.PathEscape(input.Alert.TargetID))
		actionLabel = "查看服务"
	} else {
		launchURL = toastDashboardLink(input.DashboardURL, "#/alerts")
		actionLabel = "打开面板"
	}

	silent := input.Alert.State == rules.StateResolved ||
		tone == "info" ||
		strings.HasPrefix(input.Alert.NotificationKey, "renotify:")
	expire := 0
	if input.Alert.State == rules.StateResolved {
		expire = 300
	}

	return notify.Toast{
		Title:         title,
		Message:       strings.Join(lines, "\n"),
		Lines:         lines,
		Attribution:   strings.Join(attrParts, " · "),
		Tone:          tone,
		Tag:           toastTag(input.Alert),
		Group:         "lgmon-alerts",
		Silent:        silent,
		Sound:         "reminder",
		ExpireSeconds: expire,
		LaunchURL:     launchURL,
		ActionLabel:   actionLabel,
		ActionURL:     launchURL,
	}
}

func toastSummaryContent(inputs []cards.Input, dashboardURL string, silent bool, now time.Time) notify.Toast {
	var firing, resolved, critical, warning int
	var firingNames, resolvedNames []string
	seenFiring := map[string]bool{}
	seenResolved := map[string]bool{}
	resumed := false
	for _, input := range inputs {
		if strings.HasPrefix(input.Alert.NotificationKey, "resume:") {
			resumed = true
		}
		name := toastTargetName(input)
		if name == "" {
			name = input.Rule.Name
		}
		if input.Alert.State == rules.StateResolved {
			resolved++
			if name != "" && !seenResolved[name] {
				seenResolved[name] = true
				resolvedNames = append(resolvedNames, name)
			}
			continue
		}
		firing++
		switch input.Alert.Severity {
		case "critical":
			critical++
		case "warning":
			warning++
		}
		if name != "" && !seenFiring[name] {
			seenFiring[name] = true
			firingNames = append(firingNames, name)
		}
	}
	tone := "info"
	if critical > 0 {
		tone = "critical"
	} else if warning > 0 {
		tone = "warning"
	} else if firing == 0 && resolved > 0 {
		tone = "resolved"
	}
	var title string
	switch {
	case firing > 0 && resolved > 0:
		title = fmt.Sprintf("%d 项异常 · %d 项已恢复", firing, resolved)
	case firing > 0:
		if critical > 0 {
			title = fmt.Sprintf("%d 项服务异常（含 %d 严重）", firing, critical)
		} else {
			title = fmt.Sprintf("%d 项服务异常", firing)
		}
	default:
		title = fmt.Sprintf("%d 项告警已恢复", resolved)
	}
	summarizeNames := func(prefix string, names []string) string {
		if len(names) == 0 {
			return ""
		}
		if len(names) <= 3 {
			return prefix + strings.Join(names, "、")
		}
		return fmt.Sprintf("%s%s 等 %d 项", prefix, strings.Join(names[:3], "、"), len(names))
	}
	var lines []string
	if line := summarizeNames("异常：", firingNames); line != "" {
		lines = append(lines, line)
	}
	if line := summarizeNames("恢复：", resolvedNames); line != "" {
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		lines = append(lines, fmt.Sprintf("共合并 %d 条状态变化，点击查看告警列表", len(inputs)))
	}
	attrParts := []string{"已合并提醒"}
	if resumed {
		attrParts = append(attrParts, "暂停后补发")
	}
	attrParts = append(attrParts, now.Local().Format("15:04"))
	launchURL := toastDashboardLink(dashboardURL, "#/alerts")
	expire := 0
	if firing == 0 {
		expire = 300
	}
	return notify.Toast{
		Title:         title,
		Message:       strings.Join(lines, "\n"),
		Lines:         lines,
		Attribution:   strings.Join(attrParts, " · "),
		Tone:          tone,
		Tag:           "summary-alerts",
		Group:         "lgmon-alerts",
		Silent:        silent || (firing == 0),
		Sound:         "reminder",
		ExpireSeconds: expire,
		LaunchURL:     launchURL,
		ActionLabel:   "查看全部",
		ActionURL:     launchURL,
	}
}
