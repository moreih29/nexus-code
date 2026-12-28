//go:build !windows

package main

func cursorSyncExitFromArgv([]string) (int, bool) {
	return 0, false
}
