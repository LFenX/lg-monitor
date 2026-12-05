// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package notify

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"math"
	"sync"
)

const toastLogoPlaceholder = "__LGMON_LOGO_URI__"

type toastPalette struct {
	file string
	tile [3]uint8
}

var toastPalettes = map[string]toastPalette{
	"brand":    {file: "lgmon-brand-v1.png", tile: [3]uint8{0xc9, 0x64, 0x42}},
	"critical": {file: "lgmon-critical-v1.png", tile: [3]uint8{0xc0, 0x39, 0x2b}},
	"warning":  {file: "lgmon-warning-v1.png", tile: [3]uint8{0xcf, 0x7a, 0x16}},
	"info":     {file: "lgmon-info-v1.png", tile: [3]uint8{0x2d, 0x6c, 0xb8}},
	"resolved": {file: "lgmon-resolved-v1.png", tile: [3]uint8{0x1e, 0x82, 0x4c}},
}

var (
	toastIconCache   = map[string]string{}
	toastIconCacheMu sync.Mutex
)

func normalizeToastTone(tone string) string {
	switch tone {
	case "critical", "warning", "info", "resolved":
		return tone
	default:
		return "brand"
	}
}

func toastIconSpec(tone string) (filename string, b64 string) {
	key := normalizeToastTone(tone)
	spec := toastPalettes[key]
	toastIconCacheMu.Lock()
	defer toastIconCacheMu.Unlock()
	if cached, ok := toastIconCache[key]; ok {
		return spec.file, cached
	}
	encoded := base64.StdEncoding.EncodeToString(renderToastMarkPNG(96, spec.tile))
	toastIconCache[key] = encoded
	return spec.file, encoded
}

// renderToastMarkPNG draws the 4-bar lgmon heartbeat tile on a 32-unit rounded grid with 4x4 supersampling.
// Kept inside package notify so lgmon.exe never imports internal/webwindow (which initialises WebView2 COM).
func renderToastMarkPNG(size int, tileRGB [3]uint8) []byte {
	const samples = 4
	barRGB := [3]uint8{0xfa, 0xf9, 0xf5}
	barOpacity := [4]float64{0.42, 0.62, 0.82, 1.0}
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	scale := 32.0 / float64(size)
	inside := func(x, y, left, top, width, height, radius float64) bool {
		if x < left || y < top || x > left+width || y > top+height {
			return false
		}
		cx := math.Max(left+radius, math.Min(x, left+width-radius))
		cy := math.Max(top+radius, math.Min(y, top+height-radius))
		return (x-cx)*(x-cx)+(y-cy)*(y-cy) <= radius*radius
	}
	for py := 0; py < size; py++ {
		for px := 0; px < size; px++ {
			var tile, bar float64
			for sy := 0; sy < samples; sy++ {
				for sx := 0; sx < samples; sx++ {
					x := (float64(px) + (float64(sx)+0.5)/samples) * scale
					y := (float64(py) + (float64(sy)+0.5)/samples) * scale
					if !inside(x, y, 0, 0, 32, 32, 9) {
						continue
					}
					tile++
					for i, opacity := range barOpacity {
						if inside(x, y, 7+float64(i)*5, 9.5, 3, 13, 1.5) {
							bar += opacity
						}
					}
				}
			}
			if tile == 0 {
				continue
			}
			mix := bar / tile
			img.SetNRGBA(px, py, color.NRGBA{
				R: uint8(math.Round(float64(tileRGB[0])*(1-mix) + float64(barRGB[0])*mix)),
				G: uint8(math.Round(float64(tileRGB[1])*(1-mix) + float64(barRGB[1])*mix)),
				B: uint8(math.Round(float64(tileRGB[2])*(1-mix) + float64(barRGB[2])*mix)),
				A: uint8(math.Round(255 * tile / (samples * samples))),
			})
		}
	}
	var out bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestCompression}
	_ = enc.Encode(&out, img)
	return out.Bytes()
}
