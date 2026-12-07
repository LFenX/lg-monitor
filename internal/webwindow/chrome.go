// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package webwindow

type rect struct{ Left, Top, Right, Bottom int32 }

// calcCustomClientRect removes the native top caption bar while keeping the left/right/bottom sizing
// borders intact. Maximized windows also inset Top so content does not clip past the monitor edge.
func calcCustomClientRect(r rect, frameX, frameY int32, maximized bool) rect {
	if frameX < 0 {
		frameX = 0
	}
	if frameY < 0 {
		frameY = 0
	}
	r.Left += frameX
	r.Right -= frameX
	r.Bottom -= frameY
	if maximized {
		r.Top += frameY
	}
	if r.Right < r.Left {
		r.Right = r.Left
	}
	if r.Bottom < r.Top {
		r.Bottom = r.Top
	}
	return r
}

// customChromeInsets returns the extra outer window width and height added around the client area in
// restored CustomChrome mode (left + right sizing borders and bottom sizing border; no top caption).
func customChromeInsets(frameX, frameY int32) (addW, addH int32) {
	if frameX < 0 {
		frameX = 0
	}
	if frameY < 0 {
		frameY = 0
	}
	return frameX * 2, frameY
}

// packCursorLParam encodes signed screen coordinates into a Win32 LPARAM (preserving negative coordinates
// on secondary monitors positioned left of or above the primary display).
func packCursorLParam(x, y int32) uintptr {
	return uintptr(uint16(x)) | uintptr(uint16(y))<<16
}
