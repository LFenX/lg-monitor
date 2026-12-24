// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/store"
)

func queryFault(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return &api.Fault{Status: 408, Code: "query_timeout", Message: "只读 SQL 查询达到时间上限（最多 5 秒），请缩小查询", Cause: err}
	}
	if errors.Is(err, context.Canceled) {
		return &api.Fault{Status: 408, Code: "query_cancelled", Message: "只读 SQL 查询已取消", Cause: err}
	}
	return &api.Fault{Status: 400, Code: "invalid_query", Message: err.Error(), Cause: err}
}
func (b *APIBackend) validateQueryCollector(ctx context.Context, collectorID *string) error {
	if collectorID == nil {
		return nil
	}
	if b.options.Collectors != nil {
		details, err := b.cachedCollectorDetails(ctx)
		if err != nil {
			return err
		}
		if slices.ContainsFunc(details, func(value collectorDetail) bool { return value.ID == *collectorID }) {
			return nil
		}
	}
	_, known, err := b.options.Read.Collector(ctx, *collectorID)
	if err != nil {
		return err
	}
	if !known {
		return &api.Fault{Status: 400, Code: "invalid_params", Message: "采集器不存在，请从已登记的主机中选择"}
	}
	return nil
}

func (b *APIBackend) runSQL(ctx context.Context, query string, input config.QueryParams, defaultRange config.Duration) (api.QueryResult, error) {
	var result api.QueryResult
	values, err := config.ResolveQueryParams(input, defaultRange, b.options.Now)
	if err != nil {
		return result, &api.Fault{Status: 400, Code: "invalid_params", Message: err.Error(), Cause: err}
	}
	if err := b.validateQueryCollector(ctx, values.Collector); err != nil {
		return result, err
	}
	return b.runSQLResolved(ctx, query, values)
}

func (b *APIBackend) runSQLResolved(ctx context.Context, query string, values config.QueryValues) (api.QueryResult, error) {
	if _, err := config.DashboardSQLParameters(query); err != nil {
		return api.QueryResult{}, queryFault(err)
	}
	key := sqlFlightKey{sql: query, from: values.From, to: values.To}
	if values.Collector != nil {
		key.collector = *values.Collector
		key.hasCol = true
	}
	res, err := b.sqlFlight.Do(ctx, key, 10*time.Second, func(fctx context.Context) (api.QueryResult, error) {
		qr, err := b.options.SQL.QueryParams(fctx, query, values.Bindings())
		if err != nil {
			return api.QueryResult{}, queryFault(err)
		}
		return api.QueryResult{QueryResult: qr, Params: values}, nil
	})
	if err != nil {
		var fault *api.Fault
		if !errors.As(err, &fault) {
			return api.QueryResult{}, queryFault(err)
		}
		return api.QueryResult{}, err
	}
	return res, nil
}
func dashboardParams(values url.Values) (config.QueryParams, error) {
	var result config.QueryParams
	for name, list := range values {
		if len(list) != 1 {
			return result, &api.Fault{Status: 400, Code: "invalid_params", Message: "每个查询参数只能提交一次"}
		}
		value := list[0]
		switch name {
		case "range":
			duration := config.Duration(value)
			result.Range = &duration
		case "collector":
			result.Collector = &value
		case "from", "to":
			millis, err := strconv.ParseInt(value, 10, 64)
			if err != nil {
				return result, &api.Fault{Status: 400, Code: "invalid_params", Message: name + " 必须是 UTC Unix 毫秒整数", Cause: err}
			}
			if name == "from" {
				result.From = &millis
			} else {
				result.To = &millis
			}
		default:
			return result, &api.Fault{Status: 400, Code: "invalid_params", Message: "不支持查询参数 " + name + "，只能使用 range、from、to、collector"}
		}
	}
	return result, nil
}
func dashboardDefinition(cfg *config.Config, id string) (api.DashboardDefinition, error) {
	var result api.DashboardDefinition
	index := slices.IndexFunc(cfg.DashboardStates, func(state config.DashboardState) bool { return state.ID == id })
	if index < 0 {
		return result, &api.Fault{Status: 404, Code: "dashboard_not_found", Message: "面板页不存在，请刷新面板列表"}
	}
	state := cfg.DashboardStates[index]
	index = slices.IndexFunc(cfg.Dashboards, func(definition config.Dashboard) bool { return definition.ID == id })
	if index < 0 {
		message := "面板文件尚未成功加载"
		if state.Error != nil {
			message = *state.Error
		}
		return result, &api.Fault{Status: 422, Code: "invalid_dashboard", Message: message, Cause: state.Issues}
	}
	definition := cfg.Dashboards[index]
	result = api.DashboardDefinition{ID: id, Title: definition.Title, Refresh: definition.Refresh, DefaultRange: definition.DefaultRange, File: state.File, Version: state.Version, Error: state.Error, Panels: []api.DashboardPanel{}, Description: definition.Description, Theme: definition.Theme, Icon: definition.Icon}
	if definition.HTML != "" {
		result.HTML = &api.DashboardHTML{File: "dashboards/" + definition.HTML, Source: definition.HTMLContent}
	}
	for _, panel := range definition.Panels {
		output := api.DashboardPanel{DashboardPanel: panel, Parameters: []string{}}
		for _, meta := range state.Panels {
			if meta.ID == panel.ID {
				output.Parameters = append(output.Parameters, meta.Parameters...)
				output.Error = meta.Error
			}
		}
		result.Panels = append(result.Panels, output)
	}
	return result, nil
}
func (b *APIBackend) dashboard(ctx context.Context, cfg *config.Config, operation api.Operation, request api.Request) (any, error) {
	if operation == api.ListDashboards {
		etag := b.cfgETag("dashboards", cfg, "")
		if nm, ok := api.CheckETag(request, etag); ok {
			return nm, nil
		}
		result := make([]api.DashboardSummary, 0, len(cfg.DashboardStates))
		for _, state := range cfg.DashboardStates {
			item := api.DashboardSummary{ID: state.ID, Title: state.ID, File: state.File, Version: state.Version, Error: state.Error}
			for _, definition := range cfg.Dashboards {
				if definition.ID == state.ID {
					item.Title = definition.Title
					item.PanelCount = len(definition.Panels)
					item.HTML = definition.HTML != ""
					item.Description, item.Theme, item.Icon = definition.Description, definition.Theme, definition.Icon
					for _, card := range definition.Panels {
						item.Layout = append(item.Layout, config.PanelShape{Type: card.Type, Width: card.Width})
						if !slices.Contains(item.Types, card.Type) {
							item.Types = append(item.Types, card.Type)
						}
					}
				}
			}
			result = append(result, item)
		}
		slices.SortFunc(result, func(a, b api.DashboardSummary) int { return strings.Compare(a.ID, b.ID) })
		return api.PrecomputedETag{ETag: etag, Value: result}, nil
	}
	definition, err := dashboardDefinition(cfg, request.Params["id"])
	if err != nil {
		return nil, err
	}
	if operation == api.GetDashboard {
		etag := b.cfgETag("dashboard", cfg, definition.ID)
		if nm, ok := api.CheckETag(request, etag); ok {
			return nm, nil
		}
		return api.PrecomputedETag{ETag: etag, Value: definition}, nil
	}
	if operation == api.BatchPanelData {
		return b.batchPanelData(ctx, definition, request)
	}
	index := slices.IndexFunc(definition.Panels, func(panel api.DashboardPanel) bool { return panel.ID == request.Params["panel"] })
	if index < 0 {
		return nil, &api.Fault{Status: 404, Code: "panel_not_found", Message: "卡片不存在，请刷新当前面板"}
	}
	panel := definition.Panels[index]
	if panel.Error != nil {
		return nil, &api.Fault{Status: 400, Code: "invalid_query", Message: *panel.Error}
	}
	input, err := dashboardParams(request.Query)
	if err != nil {
		return nil, err
	}
	result, err := b.runSQL(ctx, panel.Query, input, definition.DefaultRange)
	if err != nil {
		return nil, err
	}
	if err := store.ValidatePanelResult(panel.Type, result.QueryResult); err != nil {
		return nil, &api.Fault{Status: 422, Code: "panel_columns", Message: err.Error(), Cause: err}
	}
	return api.PanelData{QueryResult: result, Version: definition.Version}, nil
}

func (b *APIBackend) batchPanelData(ctx context.Context, definition api.DashboardDefinition, request api.Request) (api.BatchPanelDataResult, error) {
	input, err := dashboardParams(request.Query)
	if err != nil {
		return api.BatchPanelDataResult{}, err
	}
	var body api.BatchPanelDataInput
	if len(strings.TrimSpace(string(request.Body))) > 0 {
		if err := api.DecodeBody(request.Body, &body); err != nil {
			return api.BatchPanelDataResult{}, err
		}
	}
	if body.Range != nil {
		input.Range = body.Range
	}
	if body.From != nil {
		input.From = body.From
	}
	if body.To != nil {
		input.To = body.To
	}
	if body.Collector != nil {
		input.Collector = body.Collector
	}
	values, err := config.ResolveQueryParams(input, definition.DefaultRange, b.options.Now)
	if err != nil {
		return api.BatchPanelDataResult{}, &api.Fault{Status: 400, Code: "invalid_params", Message: err.Error(), Cause: err}
	}
	if err := b.validateQueryCollector(ctx, values.Collector); err != nil {
		return api.BatchPanelDataResult{}, err
	}

	panelIndex := make(map[string]api.DashboardPanel, len(definition.Panels))
	for _, panel := range definition.Panels {
		panelIndex[panel.ID] = panel
	}
	requested := body.Panels
	if len(requested) == 0 {
		requested = make([]string, 0, len(definition.Panels))
		for _, panel := range definition.Panels {
			requested = append(requested, panel.ID)
		}
	}
	if len(requested) > 32 {
		return api.BatchPanelDataResult{}, &api.Fault{Status: 400, Code: "invalid_params", Message: "单次批量查询最多包含 32 张卡片"}
	}
	unique := make([]string, 0, len(requested))
	seen := make(map[string]bool, len(requested))
	for _, id := range requested {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		unique = append(unique, id)
	}

	out := make(map[string]api.BatchPanelEntry, len(unique))
	var runnable []api.DashboardPanel
	for _, id := range unique {
		panel, ok := panelIndex[id]
		if !ok {
			out[id] = api.BatchPanelEntry{Error: &api.BatchPanelError{Code: "panel_not_found", Message: "卡片不存在，请刷新当前面板"}}
			continue
		}
		if panel.Error != nil {
			out[id] = api.BatchPanelEntry{Error: &api.BatchPanelError{Code: "invalid_query", Message: *panel.Error}}
			continue
		}
		runnable = append(runnable, panel)
	}
	if len(runnable) == 0 {
		return api.BatchPanelDataResult{Panels: out}, nil
	}

	var (
		mu sync.Mutex
		wg sync.WaitGroup
	)
	sem := make(chan struct{}, min(4, len(runnable)))
	for _, panel := range runnable {
		wg.Add(1)
		go func(p api.DashboardPanel) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			var entry api.BatchPanelEntry
			res, err := b.runSQLResolved(ctx, p.Query, values)
			if err != nil {
				var fault *api.Fault
				if errors.As(err, &fault) {
					entry.Error = &api.BatchPanelError{Code: fault.Code, Message: fault.Message}
				} else {
					entry.Error = &api.BatchPanelError{Code: "invalid_query", Message: err.Error()}
				}
			} else if err := store.ValidatePanelResult(p.Type, res.QueryResult); err != nil {
				entry.Error = &api.BatchPanelError{Code: "panel_columns", Message: err.Error()}
			} else {
				data := api.PanelData{QueryResult: res, Version: definition.Version}
				entry.Data = &data
			}
			mu.Lock()
			out[p.ID] = entry
			mu.Unlock()
		}(panel)
	}
	wg.Wait()
	if ctx.Err() != nil {
		return api.BatchPanelDataResult{}, ctx.Err()
	}
	return api.BatchPanelDataResult{Panels: out}, nil
}
