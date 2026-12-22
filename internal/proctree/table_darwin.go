//go:build darwin

package proctree

import "os/exec"

func Table() (map[int]Entry, error) {
	out, err := exec.Command("/bin/ps", "-A", "-o", "pid=,ppid=,rss=,etime=,ucomm=").Output()
	if err != nil {
		return nil, err
	}
	return parsePSOutput(out), nil
}
