// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

const (
	RestartSystem      Operation = "restart_system"
	GetSystemUpdate    Operation = "get_system_update"
	ActionSystemUpdate Operation = "action_system_update"
	ListSystemReleases Operation = "list_system_releases"
)

// SystemRestartResult confirms that lgmon has initiated a graceful restart.
type SystemRestartResult struct {
	OK      bool   `json:"ok"`
	Mode    string `json:"mode" jsonschema:"enum=service,enum=process"`
	Message string `json:"message"`
}

// SystemUpdateState reports the in-app updater status and download progress for the Web UI.
type SystemUpdateState struct {
	State       string `json:"state" jsonschema:"enum=window,enum=dev,enum=idle,enum=checking,enum=none,enum=available,enum=downloading,enum=ready,enum=applying,enum=error"`
	Mode        string `json:"mode,omitempty" jsonschema:"enum=,enum=update,enum=rollback"`
	During      string `json:"during,omitempty" jsonschema:"enum=,enum=check,enum=download,enum=apply"`
	Message     string `json:"message,omitempty"`
	Current     string `json:"current,omitempty"`
	Version     string `json:"version,omitempty"`
	Platform    string `json:"platform,omitempty"`
	Notes       string `json:"notes,omitempty"`
	Page        string `json:"page,omitempty"`
	File        string `json:"file,omitempty"`
	DownloadURL string `json:"downloadUrl,omitempty"`
	SHA256      string `json:"sha256,omitempty"`
	Size        int64  `json:"size,omitempty"`
	Done        int64  `json:"done,omitempty"`
	Total       int64  `json:"total,omitempty"`
	Checked     int64  `json:"checkedAt,omitempty"`
}

// SystemUpdateActionInput triggers a step in the in-app update or version rollback flow from the Web dashboard.
type SystemUpdateActionInput struct {
	Action  string `json:"action" jsonschema:"enum=check,enum=refresh,enum=download,enum=apply,enum=rollback"`
	Force   bool   `json:"force,omitempty"`
	Version string `json:"version,omitempty"`
}

// SystemReleaseItem describes one published release for version history browsing and rollback.
type SystemReleaseItem struct {
	Version          string `json:"version"`
	Notes            string `json:"notes,omitempty"`
	Page             string `json:"page,omitempty"`
	Published        string `json:"published,omitempty"`
	File             string `json:"file,omitempty"`
	DownloadURL      string `json:"downloadUrl,omitempty"`
	Size             int64  `json:"size,omitempty"`
	Available        bool   `json:"available"`
	Current          bool   `json:"current"`
	Latest           bool   `json:"latest"`
	Older            bool   `json:"older"`
	Newer            bool   `json:"newer"`
	SupportsRollback bool   `json:"supportsRollback"`
}

// SystemReleasesResult lists published historical releases alongside rollback capability metadata.
type SystemReleasesResult struct {
	Current            string              `json:"current"`
	Platform           string              `json:"platform"`
	MinRollbackVersion string              `json:"minRollbackVersion"`
	Releases           []SystemReleaseItem `json:"releases"`
}

func systemRoutes() []Route {
	return []Route{
		{RestartSystem, "POST", "/api/v1/system/restart", "优雅重启 lgmon 服务或本机进程（常用于数据目录迁移后切换生效）", ScopeConfig, nil, SystemRestartResult{}, nil},
		{GetSystemUpdate, "GET", "/api/v1/system/update", "读取应用内更新检查与下载进度状态", ScopeRead, nil, SystemUpdateState{}, nil},
		{ActionSystemUpdate, "POST", "/api/v1/system/update", "检查可用版本，或在监控器的桌面小窗中继续更新或回滚", ScopeConfig, SystemUpdateActionInput{}, SystemUpdateState{}, nil},
		{ListSystemReleases, "GET", "/api/v1/system/releases", "读取历史发布版本列表与回滚支持情况", ScopeRead, nil, SystemReleasesResult{}, nil},
	}
}
