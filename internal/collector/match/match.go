// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package match

import (
	"cmp"
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"

	"github.com/LFenX/lg-monitor/internal/collector"
	"github.com/LFenX/lg-monitor/internal/config"
)

type Result struct {
	TargetID    string              `json:"targetId"`
	State       string              `json:"state"`
	Process     string              `json:"process"`
	Port        string              `json:"port"`
	Processes   []collector.Process `json:"processes"`
	Ports       []collector.Port    `json:"ports"`
	Reason      string              `json:"reason"`
	Service     string              `json:"service,omitempty"`
	ServiceName string              `json:"serviceName,omitempty"`
}

type condition struct {
	id              string
	process         string
	processLower    string
	processExeLower string
	cmdline         *regexp.Regexp
	port            int
	service         string
	exeDir          string
	workDir         string
}

type Matcher struct{ conditions []condition }

func New(targets []config.Target) (*Matcher, error) {
	matcher := &Matcher{}
	seen := make(map[string]bool, len(targets))
	for _, target := range targets {
		if target.ID == "" || seen[target.ID] {
			return nil, fmt.Errorf("监控目标 ID 不能为空或重复：%s", target.ID)
		}
		seen[target.ID] = true
		rule := condition{id: target.ID, process: target.Match.Process, service: target.Match.Service}
		if rule.process != "" {
			rule.processLower = strings.ToLower(rule.process)
			if path.Ext(rule.processLower) == "" {
				rule.processExeLower = rule.processLower + ".exe"
			}
		}
		for _, directory := range []struct {
			value  string
			output *string
		}{{target.Match.ExeDir, &rule.exeDir}, {target.Match.WorkDir, &rule.workDir}} {
			if directory.value != "" {
				normalized, err := config.CleanWindowsDirectory(directory.value)
				if err != nil {
					return nil, fmt.Errorf("目标 %s 的目录匹配条件无效：%w", target.ID, err)
				}
				*directory.output = normalized
			}
		}
		if rule.workDir != "" && strings.TrimSpace(rule.process) == "" && target.Match.Cmdline == "" && rule.exeDir == "" {
			return nil, fmt.Errorf("目标 %s 的 workDir 必须配合 process、cmdline 或 exeDir", target.ID)
		}
		if target.Match.Cmdline != "" {
			compiled, err := regexp.Compile("(?i)" + target.Match.Cmdline)
			if err != nil {
				return nil, fmt.Errorf("目标 %s 的命令行正则无效，请检查括号和转义：%w", target.ID, err)
			}
			rule.cmdline = compiled
		}
		if target.Match.Port != nil {
			rule.port = *target.Match.Port
			if rule.port < 1 || rule.port > 65535 {
				return nil, fmt.Errorf("目标 %s 的端口必须在 1 到 65535 之间", target.ID)
			}
		}
		if !rule.hasProcess() && rule.port == 0 && rule.service == "" {
			return nil, fmt.Errorf("目标 %s 至少需要一个匹配条件", target.ID)
		}
		matcher.conditions = append(matcher.conditions, rule)
	}
	return matcher, nil
}

func (m *Matcher) Match(processes []collector.Process, ports []collector.Port) []Result {
	knownPIDs := make(map[int32]bool, len(processes))
	byName := make(map[string][]int, len(processes))
	for i := range processes {
		knownPIDs[processes[i].PID] = true
		lower := strings.ToLower(processes[i].Name)
		byName[lower] = append(byName[lower], i)
	}
	owned := make(map[int32][]collector.Port, len(ports))
	byPort := make(map[uint32][]collector.Port, len(ports))
	for _, port := range ports {
		owned[port.PID] = append(owned[port.PID], port)
		byPort[port.Port] = append(byPort[port.Port], port)
	}
	results := make([]Result, 0, len(m.conditions))
	for _, rule := range m.conditions {
		hasProcess := rule.hasProcess()
		result := Result{TargetID: rule.id, State: collector.StateDown, Processes: []collector.Process{}, Ports: []collector.Port{}, Reason: "没有找到匹配的进程"}
		if hasProcess {
			result.Process = collector.ProcessMissing
		}
		if rule.port != 0 {
			result.Port = collector.PortClosed
		}
		if rule.service != "" {
			result.State = collector.StateUnknown
			if hasProcess {
				result.Process = collector.ProcessUnknown
			}
			if rule.port != 0 {
				result.Port = collector.PortUnknown
			}
			result.Service, result.ServiceName = collector.ServiceUnknown, rule.service
			result.Reason = "服务状态不可读取，请检查采集器的服务查询权限"
			results = append(results, result)
			continue
		}
		best := -1
		unknownReason := ""
		evalCandidate := func(process collector.Process) {
			score := 0
			if rule.process != "" {
				score++
			}
			cmdlineUnknown := rule.cmdline != nil && process.CmdlineUnavailable
			if rule.cmdline != nil && !cmdlineUnknown && !rule.cmdline.MatchString(process.Cmdline) {
				if score > best {
					result.Reason = "进程命令行不匹配"
					if score > 0 {
						result.Reason = "进程名匹配，但命令行不匹配"
					}
					best = score
				}
				return
			}
			if rule.cmdline != nil && !cmdlineUnknown {
				score++
			}
			directoryMatches, directoryUnknown := matchingDirectories(rule, process)
			if !directoryMatches {
				if score >= best {
					result.Reason, best = "进程目录不匹配", score
				}
				return
			}
			unknown := cmdlineUnknown || directoryUnknown != ""
			if hasProcess {
				if unknown {
					if result.Process != collector.ProcessFound {
						result.Process = collector.ProcessUnknown
					}
				} else {
					result.Process = collector.ProcessFound
				}
			}
			var matchedPorts []collector.Port
			for _, port := range owned[process.PID] {
				if rule.port == 0 || port.Port == uint32(rule.port) {
					matchedPorts = append(matchedPorts, port)
				}
			}
			if rule.port != 0 && len(matchedPorts) > 0 {
				if !unknown {
					result.Port = collector.PortListening
				} else if result.Port != collector.PortListening {
					result.Port = collector.PortUnknown
				}
			}
			if rule.port != 0 && len(matchedPorts) == 0 {
				if score >= best {
					prefix := "匹配条件已满足，但该进程"
					if rule.process != "" && rule.cmdline == nil {
						prefix = "进程名匹配，但"
					}
					result.Reason = fmt.Sprintf("%s没有在监听 %d", prefix, rule.port)
					best = score
				}
				return
			}
			if cmdlineUnknown {
				unknownReason = fmt.Sprintf("进程 %s（PID %d）的命令行读取不到（权限不足）：请以管理员身份运行，或者去掉 cmdline 条件", process.Name, process.PID)
				return
			}
			if directoryUnknown != "" {
				unknownReason = fmt.Sprintf("进程 %s（PID %d）的 %s 条件读取不到：请以服务身份运行采集器，或者去掉该条件", process.Name, process.PID, directoryUnknown)
				return
			}
			result.Processes = append(result.Processes, process)
			result.Ports = append(result.Ports, matchedPorts...)
		}
		if rule.process != "" {
			for _, idx := range byName[rule.processLower] {
				evalCandidate(processes[idx])
			}
			if rule.processExeLower != "" {
				for _, idx := range byName[rule.processExeLower] {
					evalCandidate(processes[idx])
				}
			}
		} else if !hasProcess && rule.port != 0 {
			// Port-only rule: inspect only listeners on this exact port.
			listeners := byPort[uint32(rule.port)]
			if len(listeners) > 0 {
				result.Port = collector.PortListening
			}
			seenPID := make(map[int32]bool, len(listeners))
			for _, listener := range listeners {
				if !knownPIDs[listener.PID] || seenPID[listener.PID] {
					continue
				}
				seenPID[listener.PID] = true
			}
			if len(seenPID) > 0 {
				for _, process := range processes {
					if seenPID[process.PID] {
						evalCandidate(process)
					}
				}
			}
		} else {
			for _, process := range processes {
				evalCandidate(process)
			}
		}
		var unavailablePIDs []int32
		if !hasProcess && rule.port != 0 {
			seen := make(map[int32]bool)
			for _, listener := range byPort[uint32(rule.port)] {
				if knownPIDs[listener.PID] {
					continue
				}
				result.Ports = append(result.Ports, listener)
				if !seen[listener.PID] {
					unavailablePIDs = append(unavailablePIDs, listener.PID)
					seen[listener.PID] = true
				}
			}
			if len(result.Ports) == 0 {
				result.Reason = fmt.Sprintf("没有在监听 %d", rule.port)
			}
		}
		if len(result.Processes) > 0 || len(result.Ports) > 0 {
			result.State = collector.StateUp
			result.Reason = fmt.Sprintf("匹配到 %d 个进程", len(result.Processes))
			if len(unavailablePIDs) > 0 {
				slices.Sort(unavailablePIDs)
				pids := make([]string, len(unavailablePIDs))
				for i, pid := range unavailablePIDs {
					pids[i] = fmt.Sprint(pid)
				}
				result.Reason = fmt.Sprintf("端口 %d 由 PID %s 监听，进程信息不可用", rule.port, strings.Join(pids, "、"))
			}
		} else if unknownReason != "" {
			result.State, result.Reason = collector.StateUnknown, unknownReason
		}
		slices.SortFunc(result.Processes, func(a, b collector.Process) int {
			if order := cmp.Compare(a.PID, b.PID); order != 0 {
				return order
			}
			return cmp.Compare(a.CreatedAt, b.CreatedAt)
		})
		slices.SortFunc(result.Ports, func(a, b collector.Port) int {
			if order := cmp.Compare(a.PID, b.PID); order != 0 {
				return order
			}
			if order := cmp.Compare(a.Port, b.Port); order != 0 {
				return order
			}
			return cmp.Compare(a.LocalAddress, b.LocalAddress)
		})
		results = append(results, result)
	}
	return results
}

func matchesProcessName(pattern, name string) bool {
	return strings.EqualFold(pattern, name) || (path.Ext(pattern) == "" && strings.EqualFold(pattern+".exe", name))
}
