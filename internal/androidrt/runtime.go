// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

// Package androidrt adapts the pure-Go Linux binary when embedded inside the Android app.
// Android does not ship /etc/resolv.conf and stores APEX TLS roots under /apex/com.android.conscrypt/cacerts,
// so Init wires Go's net.DefaultResolver to the Android host's loopback DNS bridge (with system/public
// fallbacks) and ensures SSL_CERT_DIR includes Android's trust stores.
package androidrt

import (
	"context"
	"net"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	envAndroid     = "LGMON_ANDROID"
	envDNSAddr     = "LGMON_DNS_ADDR"
	envDNSServers  = "LGMON_DNS_SERVERS"
	envMetricsPath = "LGMON_ANDROID_METRICS"
	envNotifyURL   = "LGMON_ANDROID_NOTIFY_URL"
	envNotifyToken = "LGMON_ANDROID_NOTIFY_SECRET"
	envOSLabel     = "LGMON_OS_LABEL"
	envMachineID   = "LGMON_MACHINE_ID"
	envHostname    = "LGMON_HOSTNAME"
	envReadyFile   = "LGMON_READY_FILE"
	envLocalIPs    = "LGMON_LOCAL_IPS"
)

const defaultAndroidCertDirs = "/apex/com.android.conscrypt/cacerts:/system/etc/security/cacerts"

var defaultFallbackDNS = []string{
	"223.5.5.5:53",
	"119.29.29.29:53",
	"8.8.8.8:53",
	"1.1.1.1:53",
}

var initOnce sync.Once

// IsAndroid reports whether this process is running embedded inside the lgmon Android app.
func IsAndroid() bool {
	return strings.TrimSpace(os.Getenv(envAndroid)) == "1"
}

// Platform returns "android" when running inside the Android app, otherwise runtime.GOOS.
func Platform() string {
	if IsAndroid() {
		return "android"
	}
	return runtime.GOOS
}

// OSLabel returns the Android OS label supplied by the host (e.g. "Android 16"), or "" if unset.
func OSLabel() string {
	if label := strings.TrimSpace(os.Getenv(envOSLabel)); label != "" {
		return label
	}
	if IsAndroid() {
		return "Android"
	}
	return ""
}

// MachineID returns the stable per-device identifier supplied by the Android host, or "" if unset.
func MachineID() string {
	return strings.TrimSpace(os.Getenv(envMachineID))
}

// Hostname returns the human-readable device hostname override (e.g. phone model), or "" if unset.
func Hostname() string {
	return strings.TrimSpace(os.Getenv(envHostname))
}

// MetricsPath returns the path to the optional JSON file updated by the Android host with
// official non-root telemetry (memory, storage, TrafficStats network bytes, uptime, battery).
func MetricsPath() string {
	return strings.TrimSpace(os.Getenv(envMetricsPath))
}

// NotifyConfig returns the loopback callback URL and shared secret used to post native Android notifications.
func NotifyConfig() (url, secret string) {
	return strings.TrimSpace(os.Getenv(envNotifyURL)), strings.TrimSpace(os.Getenv(envNotifyToken))
}

// ReadyFile returns the path where lgmon should write its actual bound HTTP URL once ready.
func ReadyFile() string {
	return strings.TrimSpace(os.Getenv(envReadyFile))
}

// LocalIPs returns any comma-separated local interface IP addresses provided by the Android host
// (via ConnectivityManager.getLinkProperties) as a fallback when Android 11+ SELinux blocks netlink.
func LocalIPs() []string {
	raw := strings.TrimSpace(os.Getenv(envLocalIPs))
	if raw == "" {
		return nil
	}
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == ' ' || r == '\t'
	})
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if ip := net.ParseIP(strings.TrimSpace(p)); ip != nil {
			out = append(out, ip.String())
		}
	}
	return out
}

// Init configures Android-specific TLS CA paths, writable temp dir, and DNS resolution once per process.
// It is a no-op outside the Android environment unless explicit DNS env vars are provided.
func Init() {
	initOnce.Do(func() {
		if IsAndroid() {
			if strings.TrimSpace(os.Getenv("SSL_CERT_DIR")) == "" {
				_ = os.Setenv("SSL_CERT_DIR", defaultAndroidCertDirs)
			}
			// Android has no /tmp; guarantee TMPDIR points to a writable private directory.
			if strings.TrimSpace(os.Getenv("TMPDIR")) == "" {
				if home := strings.TrimSpace(os.Getenv("LGMON_HOME")); home != "" {
					tmp := home + string(os.PathSeparator) + "tmp"
					if os.MkdirAll(tmp, 0o700) == nil {
						_ = os.Setenv("TMPDIR", tmp)
					}
				}
			}
		}
		if resolver := buildResolverFromEnv(); resolver != nil {
			net.DefaultResolver = resolver
		}
	})
}

func buildResolverFromEnv() *net.Resolver {
	primary := normalizeDNSAddr(os.Getenv(envDNSAddr))
	extra := parseDNSList(os.Getenv(envDNSServers))
	if !IsAndroid() && primary == "" && len(extra) == 0 {
		return nil
	}
	servers := make([]string, 0, 1+len(extra)+len(defaultFallbackDNS))
	seen := make(map[string]struct{}, 8)
	add := func(addr string) {
		if addr == "" {
			return
		}
		if _, exists := seen[addr]; exists {
			return
		}
		seen[addr] = struct{}{}
		servers = append(servers, addr)
	}
	add(primary)
	for _, s := range extra {
		add(s)
	}
	for _, s := range defaultFallbackDNS {
		add(s)
	}
	return newResolver(servers, 3*time.Second)
}

func newResolver(servers []string, timeout time.Duration) *net.Resolver {
	if len(servers) == 0 {
		return nil
	}
	dialer := &net.Dialer{Timeout: timeout}
	return &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			proto := "udp"
			if strings.HasPrefix(network, "tcp") {
				proto = "tcp"
			}
			var lastErr error
			for _, target := range servers {
				conn, err := dialer.DialContext(ctx, proto, target)
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
	}
}

func parseDNSList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == ' ' || r == '\t' || r == '\n'
	})
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if addr := normalizeDNSAddr(p); addr != "" {
			out = append(out, addr)
		}
	}
	return out
}

func normalizeDNSAddr(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if host, port, err := net.SplitHostPort(s); err == nil {
		if net.ParseIP(host) == nil || port == "" {
			return ""
		}
		return net.JoinHostPort(host, port)
	}
	ip := net.ParseIP(s)
	if ip == nil {
		return ""
	}
	return net.JoinHostPort(ip.String(), "53")
}
