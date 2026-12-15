// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package androidrt

import (
	"context"
	"encoding/binary"
	"net"
	"runtime"
	"testing"
	"time"
)

func TestPlatformAndEnvHelpers(t *testing.T) {
	t.Setenv(envAndroid, "")
	t.Setenv(envOSLabel, "")
	if IsAndroid() {
		t.Fatal("expected IsAndroid=false by default")
	}
	if got := Platform(); got != runtime.GOOS {
		t.Fatalf("Platform() = %q, want %q", got, runtime.GOOS)
	}
	if got := OSLabel(); got != "" {
		t.Fatalf("OSLabel() = %q, want empty", got)
	}

	t.Setenv(envAndroid, "1")
	if !IsAndroid() {
		t.Fatal("expected IsAndroid=true")
	}
	if got := Platform(); got != "android" {
		t.Fatalf("Platform() = %q, want android", got)
	}
	if got := OSLabel(); got != "Android" {
		t.Fatalf("OSLabel() = %q, want Android", got)
	}

	t.Setenv(envOSLabel, "Android 16")
	if got := OSLabel(); got != "Android 16" {
		t.Fatalf("OSLabel() = %q, want Android 16", got)
	}
}

func TestNormalizeAndParseDNS(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"127.0.0.1:5353", "127.0.0.1:5353"},
		{"8.8.8.8", "8.8.8.8:53"},
		{"2001:4860:4860::8888", "[2001:4860:4860::8888]:53"},
		{"[::1]:5353", "[::1]:5353"},
		{"not-an-ip", ""},
		{"example.com:53", ""},
		{"", ""},
	}
	for _, tc := range cases {
		if got := normalizeDNSAddr(tc.in); got != tc.want {
			t.Errorf("normalizeDNSAddr(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	list := parseDNSList("1.1.1.1, 8.8.8.8:5353; invalid 223.5.5.5")
	if len(list) != 3 || list[0] != "1.1.1.1:53" || list[1] != "8.8.8.8:5353" || list[2] != "223.5.5.5:53" {
		t.Fatalf("parseDNSList = %#v", list)
	}
}

func TestCustomResolverQueriesLoopbackBridge(t *testing.T) {
	pc, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer pc.Close()

	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 512)
		for {
			_ = pc.SetReadDeadline(time.Now().Add(2 * time.Second))
			n, addr, err := pc.ReadFrom(buf)
			if err != nil || n < 12 {
				return
			}
			// Build minimal valid A record response for any single-question DNS query -> 10.20.30.40.
			req := buf[:n]
			qEnd := 12
			for qEnd < len(req) && req[qEnd] != 0 {
				qEnd += int(req[qEnd]) + 1
			}
			if qEnd+5 > len(req) {
				continue
			}
			qType := binary.BigEndian.Uint16(req[qEnd+1 : qEnd+3])
			question := req[12 : qEnd+5]

			resp := make([]byte, 0, 12+len(question)+16)
			header := make([]byte, 12)
			copy(header[0:2], req[0:2])
			binary.BigEndian.PutUint16(header[2:4], 0x8180) // standard response, no error
			binary.BigEndian.PutUint16(header[4:6], 1)      // QDCOUNT=1
			if qType == 1 {
				binary.BigEndian.PutUint16(header[6:8], 1) // ANCOUNT=1 for A
			}
			resp = append(resp, header...)
			resp = append(resp, question...)
			if qType == 1 {
				resp = append(resp,
					0xc0, 0x0c, // pointer to QNAME
					0x00, 0x01, // TYPE A
					0x00, 0x01, // CLASS IN
					0x00, 0x00, 0x00, 0x3c, // TTL 60
					0x00, 0x04, // RDLENGTH 4
					10, 20, 30, 40,
				)
			}
			_, _ = pc.WriteTo(resp, addr)
		}
	}()

	resolver := newResolver([]string{pc.LocalAddr().String()}, time.Second)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	ips, err := resolver.LookupIP(ctx, "ip4", "sync.lfen.ink")
	if err != nil {
		t.Fatalf("LookupIP failed: %v", err)
	}
	if len(ips) != 1 || ips[0].String() != "10.20.30.40" {
		t.Fatalf("LookupIP returned %v, want [10.20.30.40]", ips)
	}
	_ = pc.Close()
	<-done
}
