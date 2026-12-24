// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/cloud"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/osinfo"
)

// A board of another device of the account, opened to the LAN, is offered to members under this ID. "~" keeps
// it apart from local board IDs and needs no escaping in the member port's paths.
const lanDeviceBoardPrefix = "cloud~"

func lanDeviceBoardID(device, board string) string {
	return lanDeviceBoardPrefix + device + "~" + board
}

func splitLANDeviceBoard(id string) (device, board string, ok bool) {
	rest, found := strings.CutPrefix(id, lanDeviceBoardPrefix)
	if !found {
		return "", "", false
	}
	device, board, ok = strings.Cut(rest, "~")
	return device, board, ok && device != "" && board != ""
}

func (b *APIBackend) localLANDeviceMeta() (id, name, avatar, osLabel string) {
	var devices []cloud.DeviceSummary
	if b.options.Cloud != nil {
		devices = b.options.Cloud.Devices()
	}
	return b.localLANDeviceMetaFrom(devices)
}

func (b *APIBackend) localLANDeviceMetaFrom(devices []cloud.DeviceSummary) (id, name, avatar, osLabel string) {
	osLabel = osinfo.Label()
	for _, dev := range devices {
		if dev.IsCurrent {
			id = strings.TrimSpace(dev.ID)
			name = strings.TrimSpace(dev.Name)
			avatar = strings.TrimSpace(dev.Avatar)
			if v := strings.TrimSpace(dev.OS); v != "" {
				osLabel = v
			}
			break
		}
	}
	if id == "" {
		id = "local"
	}
	// Never expose raw OS hostnames in the public LAN directory; without a cloud device name, fall back to the chosen LAN nickname.
	if name == "" && b.options.Teams != nil {
		name = strings.TrimSpace(b.options.Teams.lanName())
	}
	if avatar == "" && b.options.Teams != nil {
		avatar = b.options.Teams.lanAvatar()
	}
	return id, name, avatar, osLabel
}

// LANBoardList and LANBoardView let the member port show boards without the rest of the API: this computer's
// boards, then the boards of the account's other devices the owner opened to the LAN.
func (b *APIBackend) LANBoardList(ctx context.Context) ([]api.BoardInfo, error) {
	cfg := b.options.Config.Snapshot()
	list, err := b.boardList(ctx, cfg)
	if err != nil {
		return nil, err
	}
	var devices []cloud.DeviceSummary
	if b.options.Cloud != nil {
		devices = b.options.Cloud.Devices()
	}
	devID, devName, devAvatar, devOS := b.localLANDeviceMetaFrom(devices)
	for i := range list {
		list[i].DeviceID = devID
		list[i].DeviceName = devName
		list[i].DeviceAvatar = devAvatar
		list[i].DeviceOS = devOS
	}
	if b.options.Cloud == nil {
		return list, nil
	}
	return appendLANDeviceBoards(list, b.options.Cloud, cfg, devices), nil
}

func appendLANDeviceBoards(list []api.BoardInfo, mgr cloudBoards, cfg *config.Config, devices []cloud.DeviceSummary) []api.BoardInfo {
	for _, device := range devices {
		shared := cfg.Settings.LAN.WebDeviceBoards[device.ID]
		if device.IsCurrent || len(shared) == 0 {
			continue
		}
		scope, views := newCloudGuestScopeForDevice(mgr, device, shared, cfg.Settings.LAN.WebDeviceServices[device.ID])
		for _, info := range device.Boards {
			if !slices.Contains(shared, info.ID) {
				continue
			}
			synced, ok := views[info.ID]
			if !ok {
				continue
			}
			view := buildLANDeviceBoard(device, info.ID, synced, scope)
			list = append(list, view.BoardInfo)
		}
	}
	return list
}

func buildLANDeviceBoard(device cloud.DeviceSummary, board string, synced cloud.SyncedBoardView, scope cloudGuestScope) api.BoardView {
	devName := firstOf(strings.TrimSpace(synced.DeviceName), strings.TrimSpace(device.Name), device.ID)
	devAvatar := firstOf(strings.TrimSpace(synced.DeviceAvatar), strings.TrimSpace(device.Avatar))
	devOS := firstOf(strings.TrimSpace(synced.DeviceOS), strings.TrimSpace(device.OS))
	view := scope.board(synced.Board)
	// Members see whose computer the board lives on, since the owner's own boards sit right beside it.
	view.ID, view.Name, view.URL = lanDeviceBoardID(device.ID, board), view.Name+" · "+devName, ""
	view.DeviceID, view.DeviceName, view.DeviceAvatar, view.DeviceOS = device.ID, devName, devAvatar, devOS
	view.External = nil
	view.Summary.External, view.Summary.ExternalDown = 0, 0
	return view
}

func (b *APIBackend) lanDeviceBoard(cfg *config.Config, deviceID, board string) (api.BoardView, error) {
	mgr := b.options.Cloud
	shared := cfg.Settings.LAN.WebDeviceBoards[deviceID]
	if mgr == nil || !slices.Contains(shared, board) {
		return api.BoardView{}, missingAPI("这块面板没有开放到内网")
	}
	devices := mgr.Devices()
	var device cloud.DeviceSummary
	found := false
	for _, d := range devices {
		if d.ID == deviceID {
			if d.IsCurrent {
				return api.BoardView{}, missingAPI("这块面板没有开放到内网")
			}
			device, found = d, true
			break
		}
	}
	if !found {
		return api.BoardView{}, missingAPI("这块面板没有开放到内网")
	}
	scope, views := newCloudGuestScopeForDevice(mgr, device, shared, cfg.Settings.LAN.WebDeviceServices[deviceID])
	synced, ok := views[board]
	if !ok {
		var err error
		synced, err = mgr.DeviceBoard(deviceID, board)
		if err != nil {
			return api.BoardView{}, missingAPI(err.Error())
		}
	}
	return buildLANDeviceBoard(device, board, synced, scope), nil
}

func (b *APIBackend) LANBoardView(ctx context.Context, id string) (api.BoardView, error) {
	cfg := b.options.Config.Snapshot()
	if device, board, ok := splitLANDeviceBoard(id); ok {
		return b.lanDeviceBoard(cfg, device, board)
	}
	view, err := b.boardView(ctx, cfg, id)
	if err == nil {
		view.DeviceID, view.DeviceName, view.DeviceAvatar, view.DeviceOS = b.localLANDeviceMeta()
	}
	// Other computers of the owner's account are not part of what a LAN viewer was granted.
	view.External = nil
	view.Summary.External, view.Summary.ExternalDown = 0, 0
	return view, err
}

func (b *APIBackend) LANMonitorDetail(ctx context.Context, board, id string) (api.MonitorDetail, error) {
	if device, _, ok := splitLANDeviceBoard(board); ok {
		value, err := b.lanDeviceMonitor(ctx, api.GetCloudDeviceMonitor, device, id)
		if err != nil {
			return api.MonitorDetail{}, err
		}
		cfg := b.options.Config.Snapshot()
		scope := newCloudGuestScope(b.options.Cloud, device, cfg.Settings.LAN.WebDeviceBoards[device], cfg.Settings.LAN.WebDeviceServices[device])
		detail, ok := value.(api.MonitorDetail)
		if !ok {
			return api.MonitorDetail{}, fmt.Errorf("服务详情格式异常")
		}
		return scope.detail(detail), nil
	}
	value, err := b.monitorDetail(ctx, b.options.Config.Snapshot(), id)
	if err != nil {
		return api.MonitorDetail{}, err
	}
	detail, ok := value.(api.MonitorDetail)
	if !ok {
		return api.MonitorDetail{}, fmt.Errorf("服务详情格式异常")
	}
	return detail, nil
}

func (b *APIBackend) LANMonitorDoc(ctx context.Context, board, id string) (api.MonitorDoc, error) {
	if device, _, ok := splitLANDeviceBoard(board); ok {
		value, err := b.lanDeviceMonitor(ctx, api.GetCloudDeviceDoc, device, id)
		if err != nil {
			return api.MonitorDoc{}, err
		}
		doc, ok := value.(api.MonitorDoc)
		if !ok {
			return api.MonitorDoc{}, fmt.Errorf("文档格式异常")
		}
		return doc, nil
	}
	return b.monitorDoc(b.options.Config.Snapshot(), id)
}

// lanDeviceMonitor reads a service of another device through the cloud, as its owner would.
func (b *APIBackend) lanDeviceMonitor(ctx context.Context, op api.Operation, device, monitor string) (any, error) {
	if b.options.Cloud == nil {
		return nil, missingAPI("这块面板没有开放到内网")
	}
	return b.cloudOwnerOperation(ctx, op, api.Request{Params: map[string]string{"deviceId": device, "monitorId": monitor}})
}

func (b *APIBackend) lanOperation(ctx context.Context, op api.Operation, r api.Request) (any, error) {
	if b.options.Teams == nil {
		return nil, &api.Fault{Status: 503, Code: "lan_unavailable", Message: "内网共享需要以 monitor 或 both 运行"}
	}
	if op == api.GetLAN {
		state, err := b.options.Teams.LANState(ctx)
		if err != nil {
			return state, err
		}
		if strings.TrimSpace(state.DeviceName) == "" {
			_, devName, _, devOS := b.localLANDeviceMeta()
			state.DeviceName = firstOf(devName, state.Hostname)
			if strings.TrimSpace(state.OS) == "" {
				state.OS = devOS
			}
		}
		return state, nil
	}
	var input api.LANConfigInput
	if err := api.DecodeBody(r.Body, &input); err != nil {
		return nil, err
	}
	if input.Peers != nil {
		peers, err := cleanLANPeers(*input.Peers)
		if err != nil {
			return nil, err
		}
		input.Peers = &peers
	}
	settings := b.options.Config.Snapshot().Settings.LAN
	if input.Name != nil {
		// The name others see is the account's nickname now; lan.name only seeds a new account.
		if _, err := b.options.Teams.saveProfile(ctx, api.ProfileInput{Nickname: input.Name}); err != nil {
			return nil, err
		}
		if input.Visible == nil && input.Web == nil && input.WebBoards == nil && input.WebServices == nil && input.WebDeviceBoards == nil && input.WebDeviceServices == nil && input.Peers == nil {
			return b.options.Teams.LANState(ctx)
		}
	}
	if input.Visible != nil {
		settings.Visible = *input.Visible
	}
	if settings.Visible {
		if err := b.options.Teams.EnsureLANTeam(ctx); err != nil {
			return nil, err
		}
	}
	updated, err := b.options.Editor.Update(ctx, "settings.yaml", func(old []byte) ([]byte, error) {
		latest, err := config.ParseSettings(old)
		if err != nil {
			return nil, err
		}
		return config.SetLAN(old, applyLANInput(latest.LAN, input))
	})
	if err != nil {
		return nil, err
	}
	settings = updated.Settings.LAN
	waitCh := b.options.Teams.reconcileChannel()
	b.options.Teams.notify()
	// The member port restarts on the new address; wait on TeamNode reconcile completion instead of fixed 100ms polls.
	deadline := time.NewTimer(2 * time.Second)
	defer deadline.Stop()
	for {
		state, err := b.options.Teams.LANState(ctx)
		if err != nil || !settings.Visible || (state.Listening && state.Problem == "") || !b.options.Teams.nodeActive() {
			return state, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-deadline.C:
			return b.options.Teams.LANState(ctx)
		case <-waitCh:
			waitCh = b.options.Teams.reconcileChannel()
		}
	}
}

// syncDepartmentFlag keeps settings' lan.departments true exactly while this computer hosts a department, which
// keeps the member port and discovery answering on the network for it.
func (b *APIBackend) syncDepartmentFlag(ctx context.Context) error {
	hosts := b.options.Teams.hostsDepartments(ctx)
	settings := b.options.Config.Snapshot().Settings.LAN
	if settings.Departments == hosts {
		return nil
	}
	settings.Departments = hosts
	if hosts {
		if err := b.options.Teams.EnsureLANTeam(ctx); err != nil {
			return err
		}
	}
	_, err := b.options.Editor.Update(ctx, "settings.yaml", func(old []byte) ([]byte, error) { return config.SetLAN(old, settings) })
	b.options.Teams.notify()
	return err
}

func cleanIDs(ids []string) []string {
	cleaned := make([]string, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		cleaned = append(cleaned, id)
	}
	return cleaned
}

func applyLANInput(settings config.LANSettings, input api.LANConfigInput) config.LANSettings {
	if input.Visible != nil {
		settings.Visible = *input.Visible
	}
	if input.Web != nil {
		settings.Web = *input.Web
	}
	if input.WebBoards != nil {
		settings.WebBoards = cleanIDs(*input.WebBoards)
	}
	if input.WebServices != nil {
		if settings.WebServices == nil {
			settings.WebServices = map[string][]string{}
		}
		for board, ids := range *input.WebServices {
			if ids == nil {
				delete(settings.WebServices, board)
			} else {
				settings.WebServices[board] = ids
			}
		}
	}
	if input.WebDeviceBoards != nil {
		next := maps.Clone(settings.WebDeviceBoards)
		if next == nil {
			next = map[string][]string{}
		}
		for device, ids := range *input.WebDeviceBoards {
			cleaned := cleanIDs(ids)
			if len(cleaned) == 0 {
				delete(next, device)
			} else {
				next[device] = cleaned
			}
		}
		settings.WebDeviceBoards = next
		if len(next) == 0 {
			settings.WebDeviceBoards = nil
		}
	}
	if input.WebDeviceServices != nil {
		next := map[string]map[string][]string{}
		for device, boards := range settings.WebDeviceServices {
			next[device] = maps.Clone(boards)
		}
		for device, boards := range *input.WebDeviceServices {
			if next[device] == nil {
				next[device] = map[string][]string{}
			}
			for board, ids := range boards {
				if ids == nil {
					delete(next[device], board)
				} else {
					next[device][board] = cleanIDs(ids)
				}
			}
		}
		settings.WebDeviceServices = next
	}
	// A narrowed board that is no longer opened would come back narrowed the next time; drop it with the board.
	for device, boards := range settings.WebDeviceServices {
		for board := range boards {
			if !slices.Contains(settings.WebDeviceBoards[device], board) {
				delete(boards, board)
			}
		}
		if len(boards) == 0 {
			delete(settings.WebDeviceServices, device)
		}
	}
	if len(settings.WebDeviceServices) == 0 {
		settings.WebDeviceServices = nil
	}
	if input.Peers != nil {
		settings.Peers = *input.Peers
		if len(settings.Peers) == 0 {
			settings.Peers = nil
		}
	}
	return settings
}

func cleanLANPeers(values []string) ([]string, error) {
	result := []string{}
	for _, value := range values {
		if strings.TrimSpace(value) == "" {
			continue
		}
		host, err := config.LANPeerHost(value)
		if err != nil {
			return nil, invalidAPI(err.Error())
		}
		if !slices.Contains(result, host) {
			result = append(result, host)
		}
	}
	if len(result) > 32 {
		return nil, invalidAPI("最多记住 32 个跨网段地址")
	}
	return result, nil
}
