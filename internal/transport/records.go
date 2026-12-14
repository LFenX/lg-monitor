// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package transport

import (
	"fmt"
	"maps"
	"math"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/pipeline"
	lgmonv1 "github.com/LFenX/lg-monitor/proto/lgmon/v1"
)

func Encode(message pipeline.Message) (*lgmonv1.Record, error) {
	if err := message.Validate(); err != nil {
		return nil, err
	}
	record := &lgmonv1.Record{Seq: message.Seq, Ts: message.TS}
	switch message.Kind {
	case pipeline.KindTargetStatus:
		status := message.TargetStatus
		body := &lgmonv1.TargetStatus{TargetId: status.TargetID, State: status.State, Process: status.Process, Port: status.Port, Reason: status.Reason, Full: status.Full, Service: status.Service, ServiceName: status.ServiceName}
		for _, p := range status.Processes {
			body.Processes = append(body.Processes, &lgmonv1.ProcessRef{Pid: p.PID, ParentPid: p.ParentPID, Name: p.Name, Exe: p.Exe, CreatedAt: p.CreatedAt, CpuPercent: p.CPUPercent, Rss: p.RSS, Threads: p.Threads})
		}
		for _, p := range status.Ports {
			if p.Port < 1 || p.Port > 65535 {
				return nil, fmt.Errorf("上报监听端口必须在 1～65535 之间")
			}
			body.Ports = append(body.Ports, &lgmonv1.Port{LocalAddress: p.LocalAddress, Port: uint32(p.Port), Pid: p.PID})
		}
		record.Body = &lgmonv1.Record_TargetStatus{TargetStatus: body}
	case pipeline.KindProbeResult:
		p := message.ProbeResult
		if p.Probe > math.MaxInt32 || p.StatusCode < 0 || p.StatusCode > 599 {
			return nil, fmt.Errorf("上报探测编号或 HTTP 状态码无效")
		}
		record.Body = &lgmonv1.Record_ProbeResult{ProbeResult: &lgmonv1.ProbeResult{TargetId: p.TargetID, Probe: int32(p.Probe), Ts: p.TS, Ok: p.OK, LatencyMs: p.LatencyMS, StatusCode: int32(p.StatusCode), Error: p.Error, Type: p.Type, Message: p.Message, Metrics: maps.Clone(p.Metrics), TlsNotAfter: p.TLSNotAfter, TlsSubject: p.TLSSubject}}
	case pipeline.KindProcessSample:
		p := message.ProcessSample
		record.Body = &lgmonv1.Record_ProcessSample{ProcessSample: &lgmonv1.ProcessSample{TargetId: p.TargetID, Pid: p.PID, CreatedAt: p.CreatedAt, CpuPercent: p.CPUPercent, Rss: p.RSS, IntervalMillis: p.IntervalMillis}}
	case pipeline.KindDataGap:
		gap := message.DataGap
		record.Body = &lgmonv1.Record_DataGap{DataGap: &lgmonv1.DataGap{FromSeq: gap.FromSeq, ToSeq: gap.ToSeq, Dropped: gap.Dropped, Reason: gap.Reason}}
	case pipeline.KindSystemMetrics:
		m := message.SystemMetrics
		body := &lgmonv1.SystemMetrics{Ts: m.TS, CpuPercent: m.CPUPercent, MemoryTotal: m.MemoryTotal, MemoryUsed: m.MemoryUsed, MemoryAvailable: m.MemoryAvailable, MemoryPercent: m.MemoryPercent, UptimeSeconds: m.UptimeSeconds, Errors: append([]string(nil), m.Errors...)}
		for _, d := range m.Disks {
			body.Disks = append(body.Disks, &lgmonv1.DiskMetrics{Path: d.Path, Total: d.Total, Used: d.Used, Free: d.Free, UsedPercent: d.UsedPercent})
		}
		for _, n := range m.Networks {
			body.Networks = append(body.Networks, &lgmonv1.NetworkMetrics{Name: n.Name, BytesSent: n.BytesSent, BytesReceived: n.BytesReceived, SendBytesPerSec: n.SendBytesPerSec, ReceiveBytesPerSec: n.ReceiveBytesPerSec})
		}
		body.CpuCores, body.CorePercent, body.Load1, body.Load5, body.Load15 = uint32(max(m.CPUCores, 0)), append([]float64(nil), m.CorePercent...), m.Load1, m.Load5, m.Load15
		body.SwapTotal, body.SwapUsed, body.SwapPercent, body.MemoryCached = m.SwapTotal, m.SwapUsed, m.SwapPercent, m.MemoryCached
		body.ProcessCount, body.ContainerError = uint32(max(m.ProcessCount, 0)), m.ContainerError
		for _, p := range m.Top {
			body.Top = append(body.Top, &lgmonv1.ProcessUsage{Name: p.Name, Detail: p.Detail, Count: uint32(max(p.Count, 0)), Pid: p.PID, CpuPercent: p.CPUPercent, Rss: p.RSS})
		}
		for _, c := range m.Containers {
			body.Containers = append(body.Containers, &lgmonv1.ContainerUsage{Id: c.ID, Name: c.Name, CpuPercent: c.CPUPercent, MemoryUsed: c.MemoryUsed, MemoryLimit: c.MemoryLimit, MemoryPercent: c.MemoryPercent, Pids: uint32(max(c.PIDs, 0))})
		}
		record.Body = &lgmonv1.Record_SystemMetrics{SystemMetrics: body}
	case pipeline.KindServiceStatus:
		s := message.ServiceStatus
		record.Body = &lgmonv1.Record_ServiceStatus{ServiceStatus: &lgmonv1.ServiceStatus{Name: s.Name, DisplayName: s.DisplayName, State: s.State, StartType: s.StartType, Pid: s.PID, Error: s.Error}}
	case pipeline.KindEventLog:
		event := message.EventLog
		body := &lgmonv1.EventLogEvent{Channel: event.Channel, Provider: event.Provider, EventId: event.EventID, Level: uint32(event.Level), RecordId: event.RecordID, Subject: event.Subject, Message: event.Message, Presets: append([]string(nil), event.Presets...)}
		for _, target := range event.Targets {
			body.Targets = append(body.Targets, &lgmonv1.EventLogTarget{Id: target.ID, Via: target.Via})
		}
		record.Body = &lgmonv1.Record_EventLog{EventLog: body}
	case pipeline.KindEventLogNotice:
		notice := message.EventLogNotice
		record.Body = &lgmonv1.Record_EventLogNotice{EventLogNotice: &lgmonv1.EventLogNotice{Kind: notice.Kind, Channel: notice.Channel, Message: notice.Message, Count: notice.Count}}
	case pipeline.KindInventory:
		s := message.Inventory
		body := &lgmonv1.InventorySnapshot{Kind: s.Kind, Scope: s.Scope, Epoch: s.Epoch, ErrorCode: s.ErrorCode}
		for _, e := range s.Entries {
			body.Entries = append(body.Entries, &lgmonv1.InventoryEntry{Id: e.ID, Name: e.Name, Fingerprint: e.Fingerprint, Enabled: e.Enabled, State: e.State, LastRun: e.LastRun, NextRun: e.NextRun, LastResult: e.LastResult, MissedRuns: e.MissedRuns})
		}
		record.Body = &lgmonv1.Record_Inventory{Inventory: body}
	case pipeline.KindJobEvent:
		event := message.JobEvent
		record.Body = &lgmonv1.Record_JobEvent{JobEvent: &lgmonv1.JobEvent{JobId: event.JobID, Path: event.Path, Line: event.Line, EventJson: append([]byte(nil), event.Event...), Error: event.Error}}
	}
	return record, nil
}

func Decode(collectorID string, record *lgmonv1.Record) (pipeline.Message, error) {
	if record == nil {
		return pipeline.Message{}, fmt.Errorf("采集记录不能为空")
	}
	message := pipeline.Message{CollectorID: collectorID, Seq: record.Seq, TS: record.Ts}
	switch body := record.Body.(type) {
	case *lgmonv1.Record_TargetStatus:
		if body.TargetStatus == nil {
			return message, fmt.Errorf("目标状态不能为空")
		}
		s := body.TargetStatus
		status := &pipeline.TargetStatus{TargetID: s.TargetId, State: s.State, Process: s.Process, Port: s.Port, Reason: s.Reason, Full: s.Full, Service: s.Service, ServiceName: s.ServiceName}
		for _, p := range s.Processes {
			if p == nil {
				return message, fmt.Errorf("进程引用不能为空")
			}
			status.Processes = append(status.Processes, pipeline.ProcessRef{PID: p.Pid, ParentPID: p.ParentPid, Name: p.Name, Exe: p.Exe, CreatedAt: p.CreatedAt, CPUPercent: p.CpuPercent, RSS: p.Rss, Threads: p.Threads})
		}
		for _, p := range s.Ports {
			if p == nil || p.Port < 1 || p.Port > 65535 {
				return message, fmt.Errorf("监听端口无效")
			}
			status.Ports = append(status.Ports, collector.Port{LocalAddress: p.LocalAddress, Port: p.Port, PID: p.Pid})
		}
		message.Kind, message.TargetStatus = pipeline.KindTargetStatus, status
	case *lgmonv1.Record_ProbeResult:
		p := body.ProbeResult
		if p == nil || p.StatusCode < 0 || p.StatusCode > 599 {
			return message, fmt.Errorf("探测结果或 HTTP 状态码无效")
		}
		message.Kind, message.ProbeResult = pipeline.KindProbeResult, &collector.ProbeResult{TargetID: p.TargetId, Probe: int(p.Probe), TS: p.Ts, OK: p.Ok, LatencyMS: p.LatencyMs, StatusCode: int(p.StatusCode), Error: p.Error, Type: p.Type, Message: p.Message, Metrics: maps.Clone(p.Metrics), TLSNotAfter: p.TlsNotAfter, TLSSubject: p.TlsSubject}
	case *lgmonv1.Record_ProcessSample:
		p := body.ProcessSample
		if p == nil {
			return message, fmt.Errorf("进程采样不能为空")
		}
		message.Kind, message.ProcessSample = pipeline.KindProcessSample, &pipeline.ProcessSample{TargetID: p.TargetId, PID: p.Pid, CreatedAt: p.CreatedAt, CPUPercent: p.CpuPercent, RSS: p.Rss, IntervalMillis: p.IntervalMillis}
	case *lgmonv1.Record_DataGap:
		gap := body.DataGap
		if gap == nil {
			return message, fmt.Errorf("数据缺口内容不能为空")
		}
		message.Kind, message.DataGap = pipeline.KindDataGap, &pipeline.DataGap{FromSeq: gap.FromSeq, ToSeq: gap.ToSeq, Dropped: gap.Dropped, Reason: gap.Reason}
	case *lgmonv1.Record_SystemMetrics:
		m := body.SystemMetrics
		if m == nil {
			return message, fmt.Errorf("系统指标不能为空")
		}
		metrics := &collector.SystemMetrics{TS: m.Ts, CPUPercent: m.CpuPercent, MemoryTotal: m.MemoryTotal, MemoryUsed: m.MemoryUsed, MemoryAvailable: m.MemoryAvailable, MemoryPercent: m.MemoryPercent, UptimeSeconds: m.UptimeSeconds, Errors: append([]string(nil), m.Errors...)}
		for _, d := range m.Disks {
			if d == nil {
				return message, fmt.Errorf("磁盘指标不能为空")
			}
			metrics.Disks = append(metrics.Disks, collector.DiskMetrics{Path: d.Path, Total: d.Total, Used: d.Used, Free: d.Free, UsedPercent: d.UsedPercent})
		}
		for _, n := range m.Networks {
			if n == nil {
				return message, fmt.Errorf("网络指标不能为空")
			}
			metrics.Networks = append(metrics.Networks, collector.NetworkMetrics{Name: n.Name, BytesSent: n.BytesSent, BytesReceived: n.BytesReceived, SendBytesPerSec: n.SendBytesPerSec, ReceiveBytesPerSec: n.ReceiveBytesPerSec})
		}
		metrics.CPUCores, metrics.CorePercent, metrics.Load1, metrics.Load5, metrics.Load15 = int(m.CpuCores), append([]float64(nil), m.CorePercent...), m.Load1, m.Load5, m.Load15
		metrics.SwapTotal, metrics.SwapUsed, metrics.SwapPercent, metrics.MemoryCached = m.SwapTotal, m.SwapUsed, m.SwapPercent, m.MemoryCached
		metrics.ProcessCount, metrics.ContainerError = int(m.ProcessCount), m.ContainerError
		for _, p := range m.Top {
			if p == nil {
				return message, fmt.Errorf("进程占用不能为空")
			}
			metrics.Top = append(metrics.Top, collector.ProcessUsage{Name: p.Name, Detail: p.Detail, Count: int(p.Count), PID: p.Pid, CPUPercent: p.CpuPercent, RSS: p.Rss})
		}
		for _, c := range m.Containers {
			if c == nil {
				return message, fmt.Errorf("容器占用不能为空")
			}
			metrics.Containers = append(metrics.Containers, collector.ContainerUsage{ID: c.Id, Name: c.Name, CPUPercent: c.CpuPercent, MemoryUsed: c.MemoryUsed, MemoryLimit: c.MemoryLimit, MemoryPercent: c.MemoryPercent, PIDs: int(c.Pids)})
		}
		message.Kind, message.SystemMetrics = pipeline.KindSystemMetrics, metrics
	case *lgmonv1.Record_ServiceStatus:
		s := body.ServiceStatus
		if s == nil {
			return message, fmt.Errorf("服务状态不能为空")
		}
		message.Kind, message.ServiceStatus = pipeline.KindServiceStatus, &collector.Service{Name: s.Name, DisplayName: s.DisplayName, State: s.State, StartType: s.StartType, PID: s.Pid, Error: s.Error}
	case *lgmonv1.Record_EventLog:
		event := body.EventLog
		if event == nil || event.Level > math.MaxUint8 {
			return message, fmt.Errorf("事件日志内容或级别无效")
		}
		value := &collector.EventLogRecord{Channel: event.Channel, Provider: event.Provider, EventID: event.EventId, Level: uint8(event.Level), RecordID: event.RecordId, TS: record.Ts, Subject: event.Subject, Message: event.Message, Presets: append([]string(nil), event.Presets...)}
		for _, target := range event.Targets {
			if target == nil {
				return message, fmt.Errorf("事件日志归属不能为空")
			}
			value.Targets = append(value.Targets, collector.EventLogTarget{ID: target.Id, Via: target.Via})
		}
		message.Kind, message.EventLog = pipeline.KindEventLog, value
	case *lgmonv1.Record_EventLogNotice:
		notice := body.EventLogNotice
		if notice == nil {
			return message, fmt.Errorf("事件日志缺口内容不能为空")
		}
		message.Kind, message.EventLogNotice = pipeline.KindEventLogNotice, &collector.EventLogNotice{Kind: notice.Kind, Channel: notice.Channel, Message: notice.Message, Count: notice.Count}
	case *lgmonv1.Record_JobEvent:
		event := body.JobEvent
		if event == nil {
			return message, fmt.Errorf("任务事件不能为空")
		}
		value := &collector.JobEventRecord{JobID: event.JobId, Path: event.Path, Line: event.Line, Error: event.Error}
		if len(event.EventJson) > 0 {
			value.Event = append([]byte(nil), event.EventJson...)
		}
		message.Kind, message.JobEvent = pipeline.KindJobEvent, value
	case *lgmonv1.Record_Inventory:
		if body.Inventory == nil {
			return message, fmt.Errorf("启动项与计划任务快照不能为空")
		}
		s := body.Inventory
		value := &collector.InventorySnapshot{Kind: s.Kind, Scope: s.Scope, Epoch: s.Epoch, ErrorCode: s.ErrorCode, Entries: []collector.InventoryEntry{}}
		for _, e := range s.Entries {
			if e == nil {
				return message, fmt.Errorf("清单条目不能为空")
			}
			value.Entries = append(value.Entries, collector.InventoryEntry{ID: e.Id, Name: e.Name, Fingerprint: e.Fingerprint, Enabled: e.Enabled, State: e.State, LastRun: e.LastRun, NextRun: e.NextRun, LastResult: e.LastResult, MissedRuns: e.MissedRuns})
		}
		message.Kind, message.Inventory = pipeline.KindInventory, value
	default:
		return message, fmt.Errorf("未知的采集记录类型")
	}
	return message, message.Validate()
}
