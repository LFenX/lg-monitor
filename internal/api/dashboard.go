// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package api

import (
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/rules"
)

type DashboardSummary struct {
	ID          string              `json:"id"`
	Title       string              `json:"title"`
	File        string              `json:"file"`
	Version     string              `json:"version"`
	PanelCount  int                 `json:"panelCount"`
	Error       *string             `json:"error" jsonschema:"nullable"`
	HTML        bool                `json:"html,omitempty"`
	Description string              `json:"description,omitempty"`
	Theme       string              `json:"theme,omitempty"`
	Icon        string              `json:"icon,omitempty"`
	Types       []string            `json:"types,omitempty" jsonschema_description:"这页用到的卡片类型，供面板库预览。"`
	Layout      []config.PanelShape `json:"layout,omitempty" jsonschema_description:"每张卡片的类型和宽度，按顺序，供面板库画缩略图。"`
}
type DashboardPanel struct {
	config.DashboardPanel
	Parameters []string `json:"parameters"`
	Error      *string  `json:"error" jsonschema:"nullable"`
}
type DashboardDefinition struct {
	ID           string           `json:"id"`
	Title        string           `json:"title"`
	Refresh      config.Duration  `json:"refresh"`
	DefaultRange config.Duration  `json:"defaultRange"`
	File         string           `json:"file"`
	Version      string           `json:"version"`
	Error        *string          `json:"error" jsonschema:"nullable"`
	Panels       []DashboardPanel `json:"panels"`
	HTML         *DashboardHTML   `json:"html,omitempty"`
	Description  string           `json:"description,omitempty"`
	Theme        string           `json:"theme,omitempty"`
	Icon         string           `json:"icon,omitempty"`
}

type DashboardHTML struct {
	File   string `json:"file"`
	Source string `json:"source"`
}
type QueryResult struct {
	rules.QueryResult
	Params config.QueryValues `json:"params"`
}
type PanelData struct {
	QueryResult
	Version string `json:"version"`
}

type BatchPanelDataInput struct {
	Panels    []string         `json:"panels,omitempty" jsonschema:"maxItems=32"`
	Range     *config.Duration `json:"range,omitempty"`
	From      *int64           `json:"from,omitempty"`
	To        *int64           `json:"to,omitempty"`
	Collector *string          `json:"collector,omitempty"`
}

type BatchPanelError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type BatchPanelEntry struct {
	Data  *PanelData       `json:"data,omitempty"`
	Error *BatchPanelError `json:"error,omitempty"`
}

type BatchPanelDataResult struct {
	Panels map[string]BatchPanelEntry `json:"panels"`
}
