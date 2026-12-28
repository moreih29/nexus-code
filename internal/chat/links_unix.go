//go:build !windows

package chat

import (
	"io/fs"
	"syscall"
)

func hasOtherLinks(_ string, info fs.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Nlink > 1
}
