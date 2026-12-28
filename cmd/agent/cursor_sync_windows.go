//go:build windows

package main

import agentpty "github.com/nexus-code/nexus-code/internal/pty"

func cursorSyncExitFromArgv(argv []string) (int, bool) {
	if len(argv) < 2 || argv[1] != agentpty.CursorSyncCommand {
		return 0, false
	}
	return agentpty.RunCursorSync(argv[2:]), true
}
