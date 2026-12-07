// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package webwindow

import "testing"

func TestCalcCustomClientRectRestoredAndMaximized(t *testing.T) {
	// Restored: keep Top at 0 (removes the native title bar) while preserving side/bottom resize borders.
	restored := calcCustomClientRect(rect{Left: 100, Top: 50, Right: 1476, Bottom: 918}, 8, 8, false)
	if restored != (rect{Left: 108, Top: 50, Right: 1468, Bottom: 910}) {
		t.Fatalf("restored client rect = %+v", restored)
	}
	if gotW, gotH := restored.Right-restored.Left, restored.Bottom-restored.Top; gotW != 1360 || gotH != 860 {
		t.Fatalf("restored size = %dx%d, want 1360x860", gotW, gotH)
	}

	// Maximized: inset Top too so the custom title bar does not clip past the top monitor edge.
	maximized := calcCustomClientRect(rect{Left: -8, Top: -8, Right: 1928, Bottom: 1048}, 8, 8, true)
	if maximized != (rect{Left: 0, Top: 0, Right: 1920, Bottom: 1040}) {
		t.Fatalf("maximized client rect = %+v", maximized)
	}

	// High-DPI (150%, 12px border) and round-trip inset calculation.
	addW, addH := customChromeInsets(12, 12)
	if addW != 24 || addH != 12 {
		t.Fatalf("insets = (%d, %d), want (24, 12)", addW, addH)
	}
	outer := rect{Left: 0, Top: 0, Right: 2040 + addW, Bottom: 1290 + addH}
	inner := calcCustomClientRect(outer, 12, 12, false)
	if inner.Right-inner.Left != 2040 || inner.Bottom-inner.Top != 1290 {
		t.Fatalf("round-trip client size = %dx%d, want 2040x1290", inner.Right-inner.Left, inner.Bottom-inner.Top)
	}

	// Tiny rects clamp without inverted edges.
	clamped := calcCustomClientRect(rect{Left: 10, Top: 10, Right: 14, Bottom: 12}, 8, 8, true)
	if clamped.Right < clamped.Left || clamped.Bottom < clamped.Top {
		t.Fatalf("inverted clamped rect = %+v", clamped)
	}
}

func TestPackCursorLParamPreservesNegativeCoordinates(t *testing.T) {
	lp := packCursorLParam(640, 24)
	if gotX, gotY := int16(lp&0xffff), int16((lp>>16)&0xffff); gotX != 640 || gotY != 24 {
		t.Fatalf("positive coords = (%d, %d), want (640, 24)", gotX, gotY)
	}
	neg := packCursorLParam(-320, -14)
	if gotX, gotY := int16(neg&0xffff), int16((neg>>16)&0xffff); gotX != -320 || gotY != -14 {
		t.Fatalf("negative coords = (%d, %d), want (-320, -14)", gotX, gotY)
	}
}
