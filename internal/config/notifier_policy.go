// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package config

import (
	"strconv"
	"strings"
	"time"
)

const (
	DefaultToastBatchWindow   = 4 * time.Second
	MaxToastBatchWindow       = 5 * time.Minute
	DefaultToastSoundCooldown = 60 * time.Second
	MaxToastSoundCooldown     = time.Hour
)

// QuietHours defines a daily local-time window during which desktop popups or alerts are silenced/suppressed.
type QuietHours struct {
	Start         string `yaml:"start" json:"start" jsonschema:"pattern=^([01][0-9]|2[0-3]):[0-5][0-9]$" jsonschema_description:"免打扰开始时间（本地 24 小时制 HH:MM，例如 23:00）。"`
	End           string `yaml:"end" json:"end" jsonschema:"pattern=^([01][0-9]|2[0-3]):[0-5][0-9]$" jsonschema_description:"免打扰结束时间（本地 24 小时制 HH:MM，例如 08:00；支持跨午夜）。"`
	AllowCritical bool   `yaml:"allowCritical,omitempty" json:"allowCritical,omitempty" jsonschema_description:"严重告警（critical）在免打扰时段是否仍然正常提醒，默认关闭。"`
	Mode          string `yaml:"mode,omitempty" json:"mode,omitempty" jsonschema:"enum=silent,enum=suppress" jsonschema_description:"免打扰方式：silent（静默收入通知中心，默认）或 suppress（跳过本次通知）。"`
}

func parseClockMinutes(raw string) (int, bool) {
	if len(raw) != 5 || raw[2] != ':' {
		return 0, false
	}
	h, err1 := strconv.Atoi(raw[:2])
	m, err2 := strconv.Atoi(raw[3:])
	if err1 != nil || err2 != nil || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, false
	}
	return h*60 + m, true
}

// Active reports whether local time at falls inside the quiet-hours interval [Start, End).
func (q *QuietHours) Active(at time.Time) bool {
	if q == nil {
		return false
	}
	start, ok1 := parseClockMinutes(q.Start)
	end, ok2 := parseClockMinutes(q.End)
	if !ok1 || !ok2 || start == end {
		return false
	}
	local := at.Local()
	cur := local.Hour()*60 + local.Minute()
	if start < end {
		return cur >= start && cur < end
	}
	return cur >= start || cur < end
}

// EffectiveMode returns "silent" or "suppress".
func (q *QuietHours) EffectiveMode() string {
	if q != nil && q.Mode == "suppress" {
		return "suppress"
	}
	return "silent"
}

func (n Notifier) IsEnabled() bool {
	return n.Enabled == nil || *n.Enabled
}

func (n Notifier) ShouldNotifyResolved() bool {
	return n.NotifyResolved == nil || *n.NotifyResolved
}

func (n Notifier) EffectiveSound() string {
	switch strings.ToLower(strings.TrimSpace(n.Sound)) {
	case "silent", "always":
		return strings.ToLower(strings.TrimSpace(n.Sound))
	default:
		return "auto"
	}
}

func (n Notifier) EffectiveBatchWindow() time.Duration {
	if strings.TrimSpace(string(n.BatchWindow)) == "" {
		return DefaultToastBatchWindow
	}
	d, err := n.BatchWindow.Parse()
	if err != nil || d < 0 {
		return DefaultToastBatchWindow
	}
	if d > MaxToastBatchWindow {
		return MaxToastBatchWindow
	}
	return d
}

func (n Notifier) EffectiveSoundCooldown() time.Duration {
	if strings.TrimSpace(string(n.SoundCooldown)) == "" {
		return DefaultToastSoundCooldown
	}
	d, err := n.SoundCooldown.Parse()
	if err != nil || d < 0 {
		return DefaultToastSoundCooldown
	}
	if d > MaxToastSoundCooldown {
		return MaxToastSoundCooldown
	}
	return d
}

func validateQuietHours(q *QuietHours, loc location, issues *Errors) {
	if q == nil {
		return
	}
	start, ok1 := parseClockMinutes(q.Start)
	if !ok1 {
		loc.at("start").add(issues, "免打扰开始时间必须为 HH:MM 格式（00:00～23:59）")
	}
	end, ok2 := parseClockMinutes(q.End)
	if !ok2 {
		loc.at("end").add(issues, "免打扰结束时间必须为 HH:MM 格式（00:00～23:59）")
	}
	if ok1 && ok2 && start == end {
		loc.add(issues, "免打扰开始时间与结束时间不能相同（%s）", q.Start)
	}
	if q.Mode != "" && !oneOf(q.Mode, "silent", "suppress") {
		loc.at("mode").add(issues, "免打扰模式必须为 silent 或 suppress")
	}
}

func validateToastDuration(raw Duration, field string, max time.Duration, loc location, issues *Errors) {
	d, err := raw.Parse()
	if err != nil || d < 0 || d > max {
		loc.add(issues, "%s 必须为 0s～%s 之间的合法时长", field, max)
	}
}
