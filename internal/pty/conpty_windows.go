//go:build windows

package pty

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

type pseudoConsole struct {
	name   string
	create func(size windows.Coord, in, out windows.Handle, flags uint32, hpc *windows.Handle) error
	resize func(hpc windows.Handle, size windows.Coord) error
	close  func(hpc windows.Handle)
}

var systemPseudoConsole = &pseudoConsole{
	name:   "kernel32",
	create: windows.CreatePseudoConsole,
	resize: windows.ResizePseudoConsole,
	close:  windows.ClosePseudoConsole,
}

func bundledConptyDir() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	return filepath.Join(filepath.Dir(exe), "conpty-windows-"+runtime.GOARCH)
}

var bundledPseudoConsole = sync.OnceValues(func() (*pseudoConsole, error) {
	return loadPseudoConsole(bundledConptyDir())
})

func loadPseudoConsole(dir string) (*pseudoConsole, error) {
	if dir == "" {
		return nil, fmt.Errorf("no conpty folder")
	}
	dll := filepath.Join(dir, "conpty.dll")
	if _, err := os.Stat(filepath.Join(dir, "OpenConsole.exe")); err != nil {
		return nil, err
	}
	module, err := windows.LoadLibraryEx(dll, 0,
		windows.LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|windows.LOAD_LIBRARY_SEARCH_SYSTEM32)
	if err != nil {
		return nil, fmt.Errorf("load %s: %w", dll, err)
	}
	procs := make(map[string]uintptr, 3)
	for _, name := range []string{"ConptyCreatePseudoConsole", "ConptyResizePseudoConsole", "ConptyClosePseudoConsole"} {
		proc, err := windows.GetProcAddress(module, name)
		if err != nil {
			_ = windows.FreeLibrary(module)
			return nil, fmt.Errorf("%s in %s: %w", name, dll, err)
		}
		procs[name] = proc
	}
	create, resize, closeProc := procs["ConptyCreatePseudoConsole"], procs["ConptyResizePseudoConsole"], procs["ConptyClosePseudoConsole"]
	return &pseudoConsole{
		name: dll,
		create: func(size windows.Coord, in, out windows.Handle, flags uint32, hpc *windows.Handle) error {
			r, _, _ := syscall.SyscallN(create, coordArg(size), uintptr(in), uintptr(out), uintptr(flags), uintptr(unsafe.Pointer(hpc)))
			return hresultError(r)
		},
		resize: func(hpc windows.Handle, size windows.Coord) error {
			r, _, _ := syscall.SyscallN(resize, uintptr(hpc), coordArg(size))
			return hresultError(r)
		},
		close: func(hpc windows.Handle) {
			_, _, _ = syscall.SyscallN(closeProc, uintptr(hpc))
		},
	}, nil
}

func coordArg(size windows.Coord) uintptr {
	return uintptr(*(*uint32)(unsafe.Pointer(&size)))
}

func hresultError(r uintptr) error {
	if uint32(r) == 0 {
		return nil
	}
	return syscall.Errno(uint32(r))
}

func openPseudoConsole(size windows.Coord, in, out windows.Handle) (*pseudoConsole, windows.Handle, error) {
	var hpc windows.Handle
	if bundled, err := bundledPseudoConsole(); err == nil {
		if err := bundled.create(size, in, out, 0, &hpc); err == nil {
			return bundled, hpc, nil
		}
	}
	if err := systemPseudoConsole.create(size, in, out, 0, &hpc); err != nil {
		return nil, 0, err
	}
	return systemPseudoConsole, hpc, nil
}
