// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package webwindow

import "testing"

func TestTheMarkIsAWarmTileWithBarsAndSoftCorners(t *testing.T) {
	const size = 32
	pixels := DrawMark(size)
	at := func(x, y int) []byte { return pixels[(y*size+x)*4 : (y*size+x)*4+4] }
	if corner := at(0, 0); corner[3] != 0 {
		t.Fatalf("corner is painted: %v", corner)
	}
	if tile := at(3, 16); tile[0] != markTile[0] || tile[1] != markTile[1] || tile[2] != markTile[2] || tile[3] != 255 {
		t.Fatalf("tile pixel %v", tile)
	}
	// The newest bar is fully bright; the oldest lets more of the tile through.
	newest, oldest := at(23, 16), at(8, 16)
	if newest[0] != markBar[0] || oldest[0] >= newest[0] || oldest[0] <= markTile[0] {
		t.Fatalf("bars newest=%v oldest=%v", newest, oldest)
	}
	soft := 0
	for y := 0; y < 9; y++ {
		for x := 0; x < 9; x++ {
			if alpha := at(x, y)[3]; alpha > 0 && alpha < 255 {
				soft++
			}
		}
	}
	if soft < 4 {
		t.Fatalf("rounded corner is not smoothed: %d partly covered pixels", soft)
	}
}

func TestParseHexRGBAndMixRGB(t *testing.T) {
	got, ok := parseHexRGB("#4f46e5")
	if !ok || got != [3]uint8{0x4f, 0x46, 0xe5} {
		t.Fatalf("parseHexRGB(#4f46e5) = %v, %v", got, ok)
	}
	got, ok = parseHexRGB("  0F766E  ")
	if !ok || got != [3]uint8{0x0f, 0x76, 0x6e} {
		t.Fatalf("parseHexRGB(0F766E) = %v, %v", got, ok)
	}
	for _, bad := range []string{"", "#fff", "#12345", "#1234567", "#zzzzzz", "rgb(0,0,0)"} {
		if _, ok := parseHexRGB(bad); ok {
			t.Fatalf("parseHexRGB(%q) unexpectedly succeeded", bad)
		}
	}

	a := [3]uint8{0x10, 0x20, 0x30}
	b := [3]uint8{0xb0, 0xc0, 0xd0}
	if mixRGB(a, b, -0.5) != a {
		t.Fatalf("negative ratio was not clamped")
	}
	if mixRGB(a, b, 1.5) != b {
		t.Fatalf("ratio > 1 was not clamped")
	}
	if mid := mixRGB(a, b, 0.5); mid != [3]uint8{0x60, 0x70, 0x80} {
		t.Fatalf("mixRGB midpoint = %v", mid)
	}
}

func TestDrawMarkColoredUsesCustomAccentAndContrastingBars(t *testing.T) {
	const size = 32
	tileRGB := [3]uint8{0x25, 0x63, 0xeb}
	barRGB := [3]uint8{0x14, 0x16, 0x1f}
	pixels := DrawMarkColored(size, tileRGB, barRGB)
	at := func(x, y int) []byte { return pixels[(y*size+x)*4 : (y*size+x)*4+4] }

	if corner := at(0, 0); corner[3] != 0 {
		t.Fatalf("corner is painted: %v", corner)
	}
	if tile := at(3, 16); tile[0] != tileRGB[0] || tile[1] != tileRGB[1] || tile[2] != tileRGB[2] || tile[3] != 255 {
		t.Fatalf("expected custom blue tile %v, got %v", tileRGB, tile)
	}
	// Newest bar matches barRGB; oldest bar blends between tileRGB and barRGB.
	newest, oldest := at(23, 16), at(8, 16)
	if newest[0] != barRGB[0] || newest[1] != barRGB[1] || newest[2] != barRGB[2] {
		t.Fatalf("newest bar = %v, want %v", newest, barRGB)
	}
	if oldest[2] <= barRGB[2] || oldest[2] >= tileRGB[2] {
		t.Fatalf("oldest bar blue channel = %d, want strictly between %d and %d", oldest[2], barRGB[2], tileRGB[2])
	}
}
