// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

// Package update finds, downloads and checks new lgmon releases for the launcher, and compares versions.
package update

import (
	"fmt"
	"strconv"
	"strings"
)

// MinRollbackVersion is the first release that ships the in-app version rollback UI and updater path.
// Versions older than this have no rollback UI, so rolling back to them requires updating back to the
// latest release before rolling back again.
const MinRollbackVersion = "0.45.0"

// Newer reports whether version a is newer than b, comparing dotted numbers and ignoring a leading v and any
// suffix after a dash. A version that is not dotted numbers (such as dev) is never newer and never older.
func Newer(a, b string) bool {
	parse := func(value string) []int {
		value = strings.TrimPrefix(strings.TrimSpace(value), "v")
		value, _, _ = strings.Cut(value, "-")
		var parts []int
		for _, part := range strings.Split(value, ".") {
			number, err := strconv.Atoi(part)
			if err != nil {
				return nil
			}
			parts = append(parts, number)
		}
		return parts
	}
	left, right := parse(a), parse(b)
	if left == nil || right == nil {
		return false
	}
	for index := 0; index < max(len(left), len(right)); index++ {
		var x, y int
		if index < len(left) {
			x = left[index]
		}
		if index < len(right) {
			y = right[index]
		}
		if x != y {
			return x > y
		}
	}
	return false
}

// ParseStableVersion parses a strict major.minor.patch release version (with optional leading v).
func ParseStableVersion(raw string) (major, minor, patch int, clean string, ok bool) {
	trimmed := strings.TrimPrefix(strings.TrimSpace(raw), "v")
	if !isStableReleaseTag("v" + trimmed) {
		return 0, 0, 0, "", false
	}
	parts := strings.Split(trimmed, ".")
	if len(parts) != 3 {
		return 0, 0, 0, "", false
	}
	maj, err1 := strconv.Atoi(parts[0])
	min, err2 := strconv.Atoi(parts[1])
	pat, err3 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil || err3 != nil || maj < 0 || min < 0 || pat < 0 || maj > 1023 || min > 1023 || pat > 1023 {
		return 0, 0, 0, "", false
	}
	return maj, min, pat, fmt.Sprintf("%d.%d.%d", maj, min, pat), true
}

// SupportsRollback reports whether a published release includes the in-app version rollback feature.
func SupportsRollback(version string) bool {
	_, _, _, clean, ok := ParseStableVersion(version)
	if !ok {
		return false
	}
	return !Newer(MinRollbackVersion, clean)
}
