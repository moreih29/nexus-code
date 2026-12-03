//go:build !windows

package git

import "os/exec"

var platformGitConfig [][2]string

func runGitWithOutputLimit(cmd *exec.Cmd, _ *cappedBuffer) (runErr, cleanupErr error) {
	return cmd.Run(), nil
}
