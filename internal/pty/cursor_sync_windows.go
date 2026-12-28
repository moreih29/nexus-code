//go:build windows

package pty

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"sync/atomic"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

const (
	CursorSyncCommand = "console-cursor-sync"

	cursorSyncSettle  = 100 * time.Millisecond
	cursorSyncTimeout = 3 * time.Second
)

var procAttachConsole = windows.NewLazySystemDLL("kernel32.dll").NewProc("AttachConsole")

func RunCursorSync(args []string) int {
	if len(args) != 1 {
		return 2
	}
	pid, err := strconv.ParseUint(args[0], 10, 32)
	if err != nil {
		return 2
	}
	if err := readConsoleCursor(uint32(pid)); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

func readConsoleCursor(pid uint32) error {
	if ok, _, err := procAttachConsole.Call(uintptr(pid)); ok == 0 {
		return fmt.Errorf("attach to the console of %d: %w", pid, err)
	}
	screen, err := os.OpenFile("CONOUT$", os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer screen.Close()
	var info windows.ConsoleScreenBufferInfo
	return windows.GetConsoleScreenBufferInfo(windows.Handle(screen.Fd()), &info)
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
	asked   atomic.Bool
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
			if !c.asked.Load() {
				sync()
			}
			synced = seen
		}
		c.running.Store(false)
		if c.resizes.Load() == synced || !c.running.CompareAndSwap(false, true) {
			return
		}
	}
}

func (c *cursorSync) noteOutput(chunk []byte) {
	if bytes.Contains(chunk, []byte(cursorQuery)) {
		c.asked.Store(true)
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
