// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

// Package webwindow is lgmon's own desktop window: a small native window with lgmon's icon that shows a page in
// WebView2. Only the launcher and the installer link it; the WebView2 library initialises COM and pins the main
// thread in any process that links it, which the monitor itself must never do.
package webwindow

import (
	"math"
	"strings"
)

// The mark from web/src/brand.tsx on a 32-unit grid: a warm tile with four heartbeat bars, the newest brightest.
var (
	markTile    = [3]uint8{0xc9, 0x64, 0x42}
	markBar     = [3]uint8{0xfa, 0xf9, 0xf5}
	markOpacity = [4]float64{0.42, 0.6, 0.8, 1}
)

// parseHexRGB parses a 6-digit #rrggbb hex string into RGB bytes.
func parseHexRGB(raw string) ([3]uint8, bool) {
	s := strings.TrimPrefix(strings.TrimSpace(raw), "#")
	if len(s) != 6 {
		return [3]uint8{}, false
	}
	var out [3]uint8
	for i := 0; i < 3; i++ {
		hi, ok1 := hexNibble(s[i*2])
		lo, ok2 := hexNibble(s[i*2+1])
		if !ok1 || !ok2 {
			return [3]uint8{}, false
		}
		out[i] = hi<<4 | lo
	}
	return out, true
}

func hexNibble(b byte) (uint8, bool) {
	switch {
	case b >= '0' && b <= '9':
		return b - '0', true
	case b >= 'a' && b <= 'f':
		return b - 'a' + 10, true
	case b >= 'A' && b <= 'F':
		return b - 'A' + 10, true
	default:
		return 0, false
	}
}

func mixRGB(a, b [3]uint8, ratio float64) [3]uint8 {
	if ratio < 0 {
		ratio = 0
	} else if ratio > 1 {
		ratio = 1
	}
	return [3]uint8{
		uint8(math.Round(float64(a[0])*(1-ratio) + float64(b[0])*ratio)),
		uint8(math.Round(float64(a[1])*(1-ratio) + float64(b[1])*ratio)),
		uint8(math.Round(float64(a[2])*(1-ratio) + float64(b[2])*ratio)),
	}
}

// insideRoundRect reports whether (x, y) lies in the rounded rectangle, all in mark units.
func insideRoundRect(x, y, left, top, width, height, radius float64) bool {
	if x < left || y < top || x > left+width || y > top+height {
		return false
	}
	cx := math.Max(left+radius, math.Min(x, left+width-radius))
	cy := math.Max(top+radius, math.Min(y, top+height-radius))
	return (x-cx)*(x-cx)+(y-cy)*(y-cy) <= radius*radius
}

// DrawMark paints the default terracotta mark at size×size pixels as straight-alpha RGBA, top row first.
func DrawMark(size int) []byte {
	return DrawMarkColored(size, markTile, markBar)
}

// DrawMarkColored paints the mark using the active accent tile and contrasting bar color at size×size pixels
// as straight-alpha RGBA, top row first. Each pixel is sampled 4×4 times for crisp icon edges.
func DrawMarkColored(size int, tileRGB, barRGB [3]uint8) []byte {
	const samples = 4
	pixels := make([]byte, size*size*4)
	scale := 32 / float64(size)
	for py := 0; py < size; py++ {
		for px := 0; px < size; px++ {
			var tile, bar float64
			for sy := 0; sy < samples; sy++ {
				for sx := 0; sx < samples; sx++ {
					x := (float64(px) + (float64(sx)+0.5)/samples) * scale
					y := (float64(py) + (float64(sy)+0.5)/samples) * scale
					if !insideRoundRect(x, y, 0, 0, 32, 32, 9) {
						continue
					}
					tile++
					for index, opacity := range markOpacity {
						if insideRoundRect(x, y, 7+float64(index)*5, 9.5, 3, 13, 1.5) {
							bar += opacity
						}
					}
				}
			}
			if tile == 0 {
				continue
			}
			// Bars sit on the tile, so their colour mixes with the tile's within the covered samples.
			mix := bar / tile
			offset := (py*size + px) * 4
			for channel := 0; channel < 3; channel++ {
				pixels[offset+channel] = uint8(math.Round(float64(tileRGB[channel])*(1-mix) + float64(barRGB[channel])*mix))
			}
			pixels[offset+3] = uint8(math.Round(255 * tile / (samples * samples)))
		}
	}
	return pixels
}
