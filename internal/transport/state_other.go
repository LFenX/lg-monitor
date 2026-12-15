//go:build !windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package transport

import (
	"errors"
	"io/fs"
	"os"
)

func secureStateDirectory(path string, _ bool) error { return os.Chmod(path, 0o700) }

func publishState(temporary, destination string, overwrite bool) error {
	if overwrite {
		return os.Rename(temporary, destination)
	}
	err := os.Link(temporary, destination)
	if err == nil || errors.Is(err, fs.ErrExist) {
		return err
	}
	// Android SELinux blocks link(2) on app_data_file; fall back to rename when target does not exist.
	if _, statErr := os.Lstat(destination); statErr == nil {
		return fs.ErrExist
	} else if !errors.Is(statErr, fs.ErrNotExist) {
		return err
	}
	return os.Rename(temporary, destination)
}
