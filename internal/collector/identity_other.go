//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package collector

import (
	"errors"
	"io/fs"
	"os"
)

func publishIdentity(temporary, destination string) error {
	err := os.Link(temporary, destination)
	if err == nil || errors.Is(err, fs.ErrExist) {
		return err
	}
	// Android SELinux blocks hard link(2) on app_data_file; fall back to atomic rename when target is absent.
	if _, statErr := os.Lstat(destination); statErr == nil {
		return fs.ErrExist
	} else if !errors.Is(statErr, fs.ErrNotExist) {
		return err
	}
	return os.Rename(temporary, destination)
}

func identitySharingViolation(error) bool { return false }
