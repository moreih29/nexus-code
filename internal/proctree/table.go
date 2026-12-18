package proctree

import (
	"strconv"
	"strings"

	hostproc "github.com/nexus-code/nexus-code/internal/process"
)

type Entry struct {
	PPID int
	RSS  uint64
}

type Root struct {
	Kind        string
	Name        string
	WorkspaceID string
	TabID       string
	PID         int
}

type Size struct {
	RSS       uint64
	Processes int
}

func TreeSizes(table map[int]Entry, roots []int) map[int]Size {
	children := make(map[int][]int, len(table))
	for pid, entry := range table {
		if pid != entry.PPID {
			children[entry.PPID] = append(children[entry.PPID], pid)
		}
	}
	sizes := make(map[int]Size, len(roots))
	for _, root := range roots {
		if _, ok := table[root]; !ok {
			continue
		}
		var size Size
		seen := map[int]bool{}
		stack := []int{root}
		for len(stack) > 0 {
			pid := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if seen[pid] {
				continue
			}
			seen[pid] = true
			size.RSS += table[pid].RSS
			size.Processes++
			stack = append(stack, children[pid]...)
		}
		sizes[root] = size
	}
	return sizes
}

func TreeRSS(table map[int]Entry, roots []int) map[int]uint64 {
	sizes := TreeSizes(table, roots)
	totals := make(map[int]uint64, len(sizes))
	for pid, size := range sizes {
		totals[pid] = size.RSS
	}
	return totals
}

func parseProcStat(data []byte, pageSize uint64) (Entry, bool) {
	_, suffix := hostproc.SplitPIDStat(data)
	fields := strings.Fields(string(suffix))
	if len(fields) < 22 {
		return Entry{}, false
	}
	ppid, err := strconv.Atoi(fields[1])
	if err != nil {
		return Entry{}, false
	}
	pages, err := strconv.ParseUint(fields[21], 10, 64)
	if err != nil {
		return Entry{}, false
	}
	return Entry{PPID: ppid, RSS: pages * pageSize}, true
}

func parsePSOutput(out []byte) map[int]Entry {
	table := map[int]Entry{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 3 {
			continue
		}
		pid, err1 := strconv.Atoi(fields[0])
		ppid, err2 := strconv.Atoi(fields[1])
		kib, err3 := strconv.ParseUint(fields[2], 10, 64)
		if err1 != nil || err2 != nil || err3 != nil {
			continue
		}
		table[pid] = Entry{PPID: ppid, RSS: kib * 1024}
	}
	return table
}
