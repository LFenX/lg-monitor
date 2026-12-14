//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"context"
	"encoding/binary"
	"fmt"
	"net/netip"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modIphlpapi        = windows.NewLazySystemDLL("iphlpapi.dll")
	procGetExtTcpTable = modIphlpapi.NewProc("GetExtendedTcpTable")
)

const (
	tcpTableOwnerPIDListener = 3
	afInet                   = 2
	afInet6                  = 23
)

// mibTCPRowOwnerPID matches MIB_TCPROW_OWNER_PID (24 bytes).
type mibTCPRowOwnerPID struct {
	State      uint32
	LocalAddr  [4]byte
	LocalPort  uint32
	RemoteAddr [4]byte
	RemotePort uint32
	OwningPID  uint32
}

// mibTCP6RowOwnerPID matches MIB_TCP6ROW_OWNER_PID (56 bytes).
type mibTCP6RowOwnerPID struct {
	LocalAddr     [16]byte
	LocalScopeID  uint32
	LocalPort     uint32
	RemoteAddr    [16]byte
	RemoteScopeID uint32
	RemotePort    uint32
	State         uint32
	OwningPID     uint32
}

type nativeListenerPorts struct {
	mu  sync.Mutex
	buf []byte
}

func newNativePortBackend() any {
	return &nativeListenerPorts{buf: make([]byte, 16*1024)}
}

func (n *nativeListenerPorts) ListeningTCP(ctx context.Context) ([]Port, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	n.mu.Lock()
	defer n.mu.Unlock()

	ports := make([]Port, 0, 64)
	var err4, err6 error
	ports, err4 = n.appendListeners(ports, afInet)
	ports, err6 = n.appendListeners(ports, afInet6)
	if err4 != nil && err6 != nil {
		return nil, err4
	}
	return ports, nil
}

func (n *nativeListenerPorts) appendListeners(dst []Port, family uint32) ([]Port, error) {
	// Ask the kernel exclusively for LISTEN sockets (TCP_TABLE_OWNER_PID_LISTENER, bOrder=0)
	// instead of dumping and sorting thousands of ESTABLISHED/TIME_WAIT connections.
	for attempt := 0; attempt < 4; attempt++ {
		if len(n.buf) < 4096 {
			n.buf = make([]byte, 16*1024)
		}
		size := uint32(len(n.buf))
		r1, _, _ := procGetExtTcpTable.Call(
			uintptr(unsafe.Pointer(&n.buf[0])),
			uintptr(unsafe.Pointer(&size)),
			0, // bOrder = FALSE (we sort listeners in Go)
			uintptr(family),
			uintptr(tcpTableOwnerPIDListener),
			0,
		)
		ret := syscall.Errno(r1)
		if ret == windows.ERROR_INSUFFICIENT_BUFFER {
			next := int(size) + 4096
			if next > 16<<20 {
				return dst, fmt.Errorf("TCP 监听表大小超出限制：%d", size)
			}
			n.buf = make([]byte, next)
			continue
		}
		if ret == windows.ERROR_NO_DATA {
			return dst, nil
		}
		if ret != 0 {
			return dst, ret
		}
		if int(size) < 4 || int(size) > len(n.buf) {
			return dst, nil
		}
		count := binary.LittleEndian.Uint32(n.buf[:4])
		if family == afInet {
			rowSize := unsafe.Sizeof(mibTCPRowOwnerPID{})
			if 4+uintptr(count)*rowSize > uintptr(size) {
				count = uint32((uintptr(size) - 4) / rowSize)
			}
			base := unsafe.Add(unsafe.Pointer(&n.buf[0]), 4)
			for i := uint32(0); i < count; i++ {
				row := (*mibTCPRowOwnerPID)(unsafe.Add(base, uintptr(i)*rowSize))
				port := uint32(((row.LocalPort & 0xFF) << 8) | ((row.LocalPort >> 8) & 0xFF))
				addr := netip.AddrFrom4(row.LocalAddr).String()
				dst = append(dst, Port{LocalAddress: addr, Port: port, PID: int32(row.OwningPID)})
			}
		} else {
			rowSize := unsafe.Sizeof(mibTCP6RowOwnerPID{})
			if 4+uintptr(count)*rowSize > uintptr(size) {
				count = uint32((uintptr(size) - 4) / rowSize)
			}
			base := unsafe.Add(unsafe.Pointer(&n.buf[0]), 4)
			for i := uint32(0); i < count; i++ {
				row := (*mibTCP6RowOwnerPID)(unsafe.Add(base, uintptr(i)*rowSize))
				port := uint32(((row.LocalPort & 0xFF) << 8) | ((row.LocalPort >> 8) & 0xFF))
				addr := netip.AddrFrom16(row.LocalAddr).String()
				dst = append(dst, Port{LocalAddress: addr, Port: port, PID: int32(row.OwningPID)})
			}
		}
		return dst, nil
	}
	return dst, fmt.Errorf("读取 TCP 监听表重试超限")
}
