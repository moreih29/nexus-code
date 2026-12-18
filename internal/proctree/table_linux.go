//go:build linux

package proctree

import (
	"os"
	"strconv"
)

func Table() (map[int]Entry, error) {
	dirs, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	pageSize := uint64(os.Getpagesize())
	table := make(map[int]Entry, len(dirs))
	for _, dir := range dirs {
		pid, err := strconv.Atoi(dir.Name())
		if err != nil {
			continue
		}
		data, err := os.ReadFile("/proc/" + dir.Name() + "/stat")
		if err != nil {
			continue
		}
		if entry, ok := parseProcStat(data, pageSize); ok {
			table[pid] = entry
		}
	}
	return table, nil
}
