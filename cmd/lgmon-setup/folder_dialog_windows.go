//go:build windows

// Copyright (c) 2026 LFen (https://lfen.ink) — lg-monitor

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	ole32                           = windows.NewLazySystemDLL("ole32.dll")
	procCoInitializeEx              = ole32.NewProc("CoInitializeEx")
	procCoUninitialize              = ole32.NewProc("CoUninitialize")
	procCoCreateInstance            = ole32.NewProc("CoCreateInstance")
	procCoTaskMemFree               = ole32.NewProc("CoTaskMemFree")
	procSHCreateItemFromParsingName = shell32.NewProc("SHCreateItemFromParsingName")
)

const (
	coinitApartmentThreaded = 0x2
	coinitDisableOLE1DDE    = 0x4
	clsctxInprocServer      = 0x1

	fosPickFolders     = 0x00000020
	fosForceFileSystem = 0x00000040
	fosPathMustExist   = 0x00000800
	fosDontAddToRecent = 0x02000000

	sigdnFileSysPath = 0x80058000

	hrFalse         = 0x00000001
	hrCancelled     = 0x800704C7
	rpcEChangedMode = 0x80010106
)

var (
	clsidFileOpenDialog = windows.GUID{
		Data1: 0xDC1C5A9C,
		Data2: 0xE88A,
		Data3: 0x4DDE,
		Data4: [8]byte{0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7},
	}
	iidIFileOpenDialog = windows.GUID{
		Data1: 0xD57C7288,
		Data2: 0xD4AD,
		Data3: 0x4768,
		Data4: [8]byte{0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60},
	}
	iidIShellItem = windows.GUID{
		Data1: 0x43826D1E,
		Data2: 0xE718,
		Data3: 0x42EE,
		Data4: [8]byte{0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE},
	}
)

type comObject struct {
	vtbl *[32]uintptr
}

func comRelease(obj *comObject) {
	if obj != nil && obj.vtbl != nil {
		_, _, _ = syscall.SyscallN(obj.vtbl[2], uintptr(unsafe.Pointer(obj)))
	}
}

// resolveInitialFolder walks up from raw until it finds an existing directory on disk so the native
// picker opens cleanly even when the default leaf folder (e.g. C:\ProgramData\lg-monitor) does not exist yet.
func resolveInitialFolder(raw string) string {
	cleaned := strings.TrimSpace(raw)
	if cleaned == "" {
		return ""
	}
	cleaned = filepath.Clean(cleaned)
	for {
		info, err := os.Stat(cleaned)
		if err == nil && info.IsDir() {
			return cleaned
		}
		parent := filepath.Dir(cleaned)
		if parent == cleaned || parent == "." || parent == "" {
			return ""
		}
		cleaned = parent
	}
}

// createFolderDialog initializes STA COM on the locked OS thread, creates and configures an
// IFileOpenDialog with FOS_PICKFOLDERS, and returns a cleanup func that releases COM resources.
func createFolderDialog(title, initialDir string) (*comObject, func(), error) {
	runtime.LockOSThread()

	hr, _, _ := procCoInitializeEx.Call(0, coinitApartmentThreaded|coinitDisableOLE1DDE)
	hr32 := uint32(hr)
	needUninit := hr32 == 0 || hr32 == hrFalse
	if !needUninit && hr32 != rpcEChangedMode {
		runtime.UnlockOSThread()
		return nil, nil, fmt.Errorf("初始化系统目录选择器失败（0x%08x）", hr32)
	}

	var dialog *comObject
	cleanup := func() {
		comRelease(dialog)
		if needUninit {
			_, _, _ = procCoUninitialize.Call()
		}
		runtime.UnlockOSThread()
	}

	hr, _, _ = procCoCreateInstance.Call(
		uintptr(unsafe.Pointer(&clsidFileOpenDialog)),
		0,
		clsctxInprocServer,
		uintptr(unsafe.Pointer(&iidIFileOpenDialog)),
		uintptr(unsafe.Pointer(&dialog)),
	)
	if uint32(hr) != 0 || dialog == nil {
		cleanup()
		return nil, nil, fmt.Errorf("打开系统目录选择器失败（0x%08x）", uint32(hr))
	}

	// Merge FOS_PICKFOLDERS into current dialog options (vtable[10]=GetOptions, vtable[9]=SetOptions).
	var options uint32
	hr, _, _ = syscall.SyscallN(dialog.vtbl[10], uintptr(unsafe.Pointer(dialog)), uintptr(unsafe.Pointer(&options)))
	if uint32(hr) != 0 {
		cleanup()
		return nil, nil, fmt.Errorf("读取目录选择器选项失败（0x%08x）", uint32(hr))
	}
	options |= fosPickFolders | fosForceFileSystem | fosPathMustExist | fosDontAddToRecent
	hr, _, _ = syscall.SyscallN(dialog.vtbl[9], uintptr(unsafe.Pointer(dialog)), uintptr(options))
	if uint32(hr) != 0 {
		cleanup()
		return nil, nil, fmt.Errorf("配置目录选择器失败（0x%08x）", uint32(hr))
	}

	if title != "" {
		if ptr, err := windows.UTF16PtrFromString(title); err == nil {
			// vtable[17] = IFileDialog::SetTitle
			_, _, _ = syscall.SyscallN(dialog.vtbl[17], uintptr(unsafe.Pointer(dialog)), uintptr(unsafe.Pointer(ptr)))
		}
	}

	if existing := resolveInitialFolder(initialDir); existing != "" {
		if ptr, err := windows.UTF16PtrFromString(existing); err == nil {
			var folderItem *comObject
			hrItem, _, _ := procSHCreateItemFromParsingName.Call(
				uintptr(unsafe.Pointer(ptr)),
				0,
				uintptr(unsafe.Pointer(&iidIShellItem)),
				uintptr(unsafe.Pointer(&folderItem)),
			)
			if uint32(hrItem) == 0 && folderItem != nil {
				// vtable[12] = IFileDialog::SetFolder
				_, _, _ = syscall.SyscallN(dialog.vtbl[12], uintptr(unsafe.Pointer(dialog)), uintptr(unsafe.Pointer(folderItem)))
				comRelease(folderItem)
			}
		}
	}

	return dialog, cleanup, nil
}

// pickFolder opens the modern Windows Explorer folder picker (IFileOpenDialog with FOS_PICKFOLDERS)
// parented to ownerHWND. Returns ("", false, nil) when the user cancels.
func pickFolder(ownerHWND uintptr, title, initialDir string) (string, bool, error) {
	dialog, cleanup, err := createFolderDialog(title, initialDir)
	if err != nil {
		return "", false, err
	}
	defer cleanup()

	// vtable[3] = IModalWindow::Show
	hr, _, _ := syscall.SyscallN(dialog.vtbl[3], uintptr(unsafe.Pointer(dialog)), ownerHWND)
	if uint32(hr) == hrCancelled {
		return "", false, nil
	}
	if uint32(hr) != 0 {
		return "", false, fmt.Errorf("显示目录选择器失败（0x%08x）", uint32(hr))
	}

	// vtable[20] = IFileDialog::GetResult
	var item *comObject
	hr, _, _ = syscall.SyscallN(dialog.vtbl[20], uintptr(unsafe.Pointer(dialog)), uintptr(unsafe.Pointer(&item)))
	if uint32(hr) != 0 || item == nil {
		return "", false, fmt.Errorf("读取所选目录失败（0x%08x）", uint32(hr))
	}
	defer comRelease(item)

	// vtable[5] = IShellItem::GetDisplayName
	var namePtr *uint16
	hr, _, _ = syscall.SyscallN(
		item.vtbl[5],
		uintptr(unsafe.Pointer(item)),
		sigdnFileSysPath,
		uintptr(unsafe.Pointer(&namePtr)),
	)
	if uint32(hr) != 0 || namePtr == nil {
		return "", false, fmt.Errorf("解析所选目录路径失败（0x%08x）", uint32(hr))
	}
	defer procCoTaskMemFree.Call(uintptr(unsafe.Pointer(namePtr)))

	return filepath.Clean(windows.UTF16PtrToString(namePtr)), true, nil
}
