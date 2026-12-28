//go:build windows

package pty

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	if len(os.Args) >= 2 && os.Args[1] == CursorSyncCommand {
		os.Exit(RunCursorSync(os.Args[2:]))
	}
	os.Exit(m.Run())
}

func (r *consoleRecorder) length() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.output.Len()
}

func TestBundledConptyTakesTheCursorAfterAResize(t *testing.T) {
	dir, err := filepath.Abs(filepath.Join("..", "..", "dist", "agent", "conpty-windows-"+runtime.GOARCH))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "conpty.dll")); err != nil {
		t.Skipf("no bundled ConPTY in %s: run scripts/conpty.ts", dir)
	}
	useConptyDir(t, dir)
	svc, rec := newConsoleService(t)
	spawnConsole(t, svc, "cursor", "/d", "/k", "prompt ready$G")
	write := func(data string) {
		raw, _ := json.Marshal(WriteParams{WorkspaceID: "ws", TabID: "cursor", Data: data})
		if _, err := svc.Write(context.Background(), raw); err != nil {
			t.Fatalf("write: %v", err)
		}
	}
	rec.waitFor(t, "the prompt", func(output string, _ *ExitPayload) bool { return strings.Contains(output, "ready>") })
	time.Sleep(300 * time.Millisecond)

	before := rec.length()
	resize, _ := json.Marshal(ResizeParams{WorkspaceID: "ws", TabID: "cursor", Cols: 80, Rows: 30})
	if _, err := svc.Resize(context.Background(), resize); err != nil {
		t.Fatalf("resize: %v", err)
	}
	rec.waitFor(t, "the cursor query", func(output string, _ *ExitPayload) bool {
		return strings.Contains(output[before:], "\x1b[6n")
	})
	write("\x1b[17;7R")
	rec.waitFor(t, "the answered cursor", func(output string, _ *ExitPayload) bool {
		return strings.Contains(output[before:], "\x1b[17;7H")
	})
	typed := rec.length()
	write("x")
	rec.waitFor(t, "the typed letter", func(output string, _ *ExitPayload) bool {
		return strings.Contains(output[typed:], "x")
	})
	rec.mu.Lock()
	echo := rec.output.String()[typed:]
	rec.mu.Unlock()
	if strings.Contains(echo, "H") && !strings.Contains(echo, "\x1b[17;") {
		t.Errorf("typed letter echoed as %q, want it on row 17", echo)
	}
	write("\bexit\r")
	rec.waitFor(t, "exit", func(_ string, exit *ExitPayload) bool { return exit != nil })
}

func TestOnlyBundledConptyFollowsTheCursor(t *testing.T) {
	bundled := &pseudoConsole{name: "bundled"}
	for _, c := range []struct {
		term *terminal
		want bool
	}{
		{&terminal{conpty: bundled, shellPID: 7}, true},
		{&terminal{conpty: bundled}, false},
		{&terminal{conpty: systemPseudoConsole, shellPID: 7}, false},
		{&terminal{}, false},
	} {
		if got := c.term.followsCursor(); got != c.want {
			t.Errorf("followsCursor() = %v for %+v", got, c.term.conpty)
		}
	}
}

func TestCursorSyncWaitsForTheResizesToStop(t *testing.T) {
	var sync cursorSync
	var runs atomic.Int32
	for range 20 {
		sync.request(func() { runs.Add(1) })
		time.Sleep(10 * time.Millisecond)
	}
	if got := runs.Load(); got != 0 {
		t.Errorf("ran %d times while resizing, want 0", got)
	}
	waitIdle(t, &sync)
	if got := runs.Load(); got != 1 {
		t.Errorf("ran %d times, want 1", got)
	}
}

func TestCursorSyncLeavesAConsoleThatAskedAlone(t *testing.T) {
	var sync cursorSync
	sync.noteOutput([]byte("a\x1b[6nb"))
	sync.request(func() { t.Error("synced a console that already asked") })
	waitIdle(t, &sync)
}

func waitIdle(t *testing.T, sync *cursorSync) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for sync.running.Load() {
		if time.Now().After(deadline) {
			t.Fatal("cursor sync still runs")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestReplayLeavesOutAnsweredCursorQueries(t *testing.T) {
	got := string(answeredCursorQuery.ReplaceAll([]byte("a\x1b[6n\x1b[12;7Hb\x1b[3;4Hc\x1b[6nd"), nil))
	if want := "ab\x1b[3;4Hc\x1b[6nd"; got != want {
		t.Errorf("replay = %q, want %q", got, want)
	}
}

func TestCursorSyncRunsOnceMoreAfterTheLastRequest(t *testing.T) {
	var sync cursorSync
	var runs atomic.Int32
	started := make(chan struct{}, 8)
	release := make(chan struct{})
	work := func() {
		runs.Add(1)
		started <- struct{}{}
		<-release
	}
	sync.request(work)
	<-started
	for range 20 {
		sync.request(work)
	}
	release <- struct{}{}
	<-started
	release <- struct{}{}
	waitIdle(t, &sync)
	if got := runs.Load(); got != 2 {
		t.Errorf("ran %d times, want 2", got)
	}
}
