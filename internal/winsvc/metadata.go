// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package winsvc

import (
	"bufio"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// decodeUTF16 decodes a UTF-16 byte slice (honoring a BOM when present, defaulting to little-endian)
// using only the Go standard library so small launcher/installer binaries avoid pulling in x/text tables.
func decodeUTF16(raw []byte, requireLEBOM bool) ([]byte, error) {
	var order binary.ByteOrder = binary.LittleEndian
	if requireLEBOM {
		if len(raw) < 2 || raw[0] != 0xFF || raw[1] != 0xFE {
			return nil, errors.New("missing UTF-16LE BOM")
		}
		raw = raw[2:]
	} else if len(raw) >= 2 {
		if raw[0] == 0xFF && raw[1] == 0xFE {
			order = binary.LittleEndian
			raw = raw[2:]
		} else if raw[0] == 0xFE && raw[1] == 0xFF {
			order = binary.BigEndian
			raw = raw[2:]
		}
	}
	if len(raw)%2 != 0 {
		return nil, errors.New("truncated UTF-16 sequence")
	}
	units := make([]uint16, len(raw)/2)
	for i := range units {
		units[i] = order.Uint16(raw[i*2:])
	}
	runes := utf16.Decode(units)
	out := make([]byte, 0, len(runes))
	for _, r := range runes {
		out = utf8.AppendRune(out, r)
	}
	return out, nil
}

// SetupMetadataFile is the ownership file the Inno installer writes next to lgmon.exe.
const SetupMetadataFile = "setup.ini"

// SetupMetadata is what setup.ini records: which home and role the program directory was installed for, and from
// 0.13.3 the collector address the monitor listens on or the monitor a collector reports to.
type SetupMetadata struct {
	Home, Role, Listen, Monitor, DownloadReceipt string
}

// ReadSetupMetadata reads setup.ini in directory. The installer writes it as UTF-16LE with a BOM so that paths
// outside the system code page survive; anything else, or another product's file, reads as absent.
func ReadSetupMetadata(directory string) (SetupMetadata, bool) {
	file, err := os.Open(filepath.Join(directory, SetupMetadataFile))
	if err != nil {
		return SetupMetadata{}, false
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, 64<<10))
	if err != nil {
		return SetupMetadata{}, false
	}
	decoded, err := decodeUTF16(raw, true)
	if err != nil {
		return SetupMetadata{}, false
	}
	lines := bufio.NewScanner(strings.NewReader(string(decoded)))
	if !lines.Scan() || lines.Text() != "[Setup]" {
		return SetupMetadata{}, false
	}
	var product string
	var metadata SetupMetadata
	for lines.Scan() {
		key, value, _ := strings.Cut(lines.Text(), "=")
		switch key {
		case "Product":
			product = value
		case "Home":
			metadata.Home = value
		case "Role":
			metadata.Role = value
		case "Listen":
			metadata.Listen = value
		case "Monitor":
			metadata.Monitor = value
		case "DownloadReceipt":
			metadata.DownloadReceipt = value
		}
	}
	if lines.Err() != nil || product != "lg-monitor" || !filepath.IsAbs(metadata.Home) {
		return SetupMetadata{}, false
	}
	return metadata, true
}
