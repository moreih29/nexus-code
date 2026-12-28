//go:build windows

package pty

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"sync/atomic"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	CursorSyncCommand = "console-cursor-sync"

	cursorSyncSettle  = 100 * time.Millisecond
	cursorSyncTimeout = 3 * time.Second
)

const consoleMenuEvent = 0x0008

type consoleInputRecord struct {
	kind  uint16
	_     uint16
	event [4]uint32
}

var (
	procAttachConsole     = windows.NewLazySystemDLL("kernel32.dll").NewProc("AttachConsole")
	procWriteConsoleInput = windows.NewLazySystemDLL("kernel32.dll").NewProc("WriteConsoleInputW")
)

func RunCursorSync(args []string) int {
	if len(args) != 1 {
		return 2
	}
	pid, err := strconv.ParseUint(args[0], 10, 32)
	if err != nil {
		return 2
	}
	if err := syncConsole(uint32(pid)); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func syncConsole(pid uint32) error {
	if ok, _, err := procAttachConsole.Call(uintptr(pid)); ok == 0 {
		return fmt.Errorf("attach to the console of %d: %w", pid, err)
	}
	screen, err := os.OpenFile("CONOUT$", os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer screen.Close()
	var info windows.ConsoleScreenBufferInfo
	if err := windows.GetConsoleScreenBufferInfo(windows.Handle(screen.Fd()), &info); err != nil {
		return err
	}
	return wakeConsoleReader()
}

func wakeConsoleReader() error {
	input, err := os.OpenFile("CONIN$", os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer input.Close()
	record := consoleInputRecord{kind: consoleMenuEvent}
	var written uint32
	if ok, _, err := procWriteConsoleInput.Call(
		input.Fd(), uintptr(unsafe.Pointer(&record)), 1, uintptr(unsafe.Pointer(&written)),
	); ok == 0 {
		return fmt.Errorf("wake the console reader: %w", err)
	}
	return nil
}

func startCursorSync(ctx context.Context, shellPID uint32) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, exe, CursorSyncCommand, strconv.FormatUint(uint64(shellPID), 10))
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.DETACHED_PROCESS}
	return cmd.Run()
}

type cursorSync struct {
	resizes atomic.Int64
	running atomic.Bool
}

func (c *cursorSync) request(sync func()) {
	c.resizes.Add(1)
	if c.running.CompareAndSwap(false, true) {
		go c.run(sync)
	}
}

func (c *cursorSync) run(sync func()) {
	var synced int64
	for {
		for seen := c.resizes.Load(); seen != synced; seen = c.resizes.Load() {
			time.Sleep(cursorSyncSettle)
			if c.resizes.Load() != seen {
				continue
			}
			sync()
			synced = seen
		}
		c.running.Store(false)
		if c.resizes.Load() == synced || !c.running.CompareAndSwap(false, true) {
			return
		}
	}
}

func (t *terminal) syncCursor() {
	t.mu.Lock()
	closed := t.closed
	t.mu.Unlock()
	if closed {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), cursorSyncTimeout)
	defer cancel()
	_ = startCursorSync(ctx, t.shellPID)
}
