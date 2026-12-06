// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

const (
	windowStateFile = "window-state.json"
	minSavedWidth   = 640
	minSavedHeight  = 480
	maxSavedWidth   = 3840
	maxSavedHeight  = 2160
)

type windowState struct {
	Width     int  `json:"width,omitempty"`
	Height    int  `json:"height,omitempty"`
	Maximized bool `json:"maximized,omitempty"`
}

func loadWindowState(dir string) windowState {
	fallback := windowState{Width: windowWidth, Height: windowHeight}
	if dir == "" {
		return fallback
	}
	raw, err := os.ReadFile(filepath.Join(dir, windowStateFile))
	if err != nil {
		return fallback
	}
	var saved windowState
	if json.Unmarshal(raw, &saved) != nil {
		return fallback
	}
	if saved.Width < minSavedWidth || saved.Width > maxSavedWidth {
		saved.Width = windowWidth
	}
	if saved.Height < minSavedHeight || saved.Height > maxSavedHeight {
		saved.Height = windowHeight
	}
	return saved
}

func saveWindowState(dir string, state windowState) {
	if dir == "" || state.Width < minSavedWidth || state.Height < minSavedHeight {
		return
	}
	if state.Width > maxSavedWidth {
		state.Width = maxSavedWidth
	}
	if state.Height > maxSavedHeight {
		state.Height = maxSavedHeight
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return
	}
	encoded, err := json.Marshal(state)
	if err != nil {
		return
	}
	target := filepath.Join(dir, windowStateFile)
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, encoded, 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
	}
}
