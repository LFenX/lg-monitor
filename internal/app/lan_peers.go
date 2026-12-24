// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package app

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/LFenX/lg-monitor/internal/api"
	"github.com/LFenX/lg-monitor/internal/config"
	"github.com/LFenX/lg-monitor/internal/transport"
)

// discoveryTargets adds direct questions to the broadcast ones. Broadcast stops at the subnet, while office
// networks are often several routed subnets: the hosts someone remembered, asked for a board, or reached a
// department on are asked directly, so they keep showing up.
func (m *TeamManager) discoveryTargets(ctx context.Context, port int) []net.Addr {
	broadcast := transport.LANTargets
	if m.options.DiscoveryTargets != nil {
		broadcast = m.options.DiscoveryTargets
	}
	targets := broadcast(port)
	var hosts []string
	if m.options.Config != nil {
		hosts = append(hosts, m.options.Config.Snapshot().Settings.LAN.Peers...)
	}
	if repository, err := m.lanRepository(); err == nil {
		if outgoing, err := repository.LANOutgoing(ctx); err == nil {
			for _, item := range outgoing {
				hosts = append(hosts, item.Address)
			}
		}
	}
	m.dept.mu.Lock()
	for _, reach := range m.dept.reach {
		hosts = append(hosts, reach.address)
	}
	m.dept.mu.Unlock()
	return append(targets, peerTargets(ctx, hosts, port)...)
}

var lookupPeerIPs = func(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip4", host)
}

func peerTargets(ctx context.Context, hosts []string, port int) []net.Addr {
	seen := map[netip.Addr]bool{}
	var result []net.Addr
	add := func(address netip.Addr) {
		address = address.Unmap()
		if !address.Is4() || address.IsUnspecified() || seen[address] {
			return
		}
		seen[address] = true
		result = append(result, &net.UDPAddr{IP: address.AsSlice(), Port: port})
	}
	seenHost := map[string]bool{}
	var names []string
	for _, value := range hosts {
		host, err := config.LANPeerHost(value)
		if err != nil {
			continue
		}
		if address, err := netip.ParseAddr(host); err == nil {
			add(address)
			continue
		}
		lower := strings.ToLower(host)
		if seenHost[lower] {
			continue
		}
		seenHost[lower] = true
		names = append(names, host)
	}
	if len(names) == 0 {
		return result
	}
	resolved := make([][]netip.Addr, len(names))
	var wg sync.WaitGroup
	sem := make(chan struct{}, min(4, len(names)))
	for i, host := range names {
		wg.Add(1)
		go func(pos int, name string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				return
			}
			// A slow name server must not hold up discovery for everyone else.
			lookup, cancel := context.WithTimeout(ctx, time.Second)
			addresses, err := lookupPeerIPs(lookup, name)
			cancel()
			if err == nil {
				resolved[pos] = addresses
			}
		}(i, host)
	}
	wg.Wait()
	for _, addresses := range resolved {
		for _, address := range addresses {
			add(address)
		}
	}
	return result
}

func departmentProblem(err error) string {
	var fault *api.Fault
	if errors.As(err, &fault) && fault.Message != "" {
		return fault.Message
	}
	return "连不上托管这个部门的电脑"
}
