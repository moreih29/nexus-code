package proctree

import (
	"sort"
	"strconv"
	"strings"
	"time"

	hostproc "github.com/nexus-code/nexus-code/internal/process"
)

const maxPrograms = 5

type Entry struct {
	PPID int
	RSS  uint64
	Name string
	Age  time.Duration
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
	Programs  []ProgramStats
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
		programs := map[programKey]ProgramStats{}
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
			key := programKey{name: table[pid].Name}
			if pid != root {
				key.under = table[table[pid].PPID].Name
			}
			program := programs[key]
			program.Count++
			program.RSSBytes += table[pid].RSS
			program.OldestSec = max(program.OldestSec, int64(table[pid].Age/time.Second))
			programs[key] = program
			stack = append(stack, children[pid]...)
		}
		size.Programs = largestPrograms(programs)
		sizes[root] = size
	}
	return sizes
}

type programKey struct {
	name  string
	under string
}

func largestPrograms(programs map[programKey]ProgramStats) []ProgramStats {
	list := make([]ProgramStats, 0, len(programs))
	for key, program := range programs {
		program.Name, program.Under = key.name, key.under
		if key.name == "" {
			program.Name = "unknown"
		}
		list = append(list, program)
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].RSSBytes != list[j].RSSBytes {
			return list[i].RSSBytes > list[j].RSSBytes
		}
		if list[i].Name != list[j].Name {
			return list[i].Name < list[j].Name
		}
		return list[i].Under < list[j].Under
	})
	return list[:min(len(list), maxPrograms)]
}

func TreeRSS(table map[int]Entry, roots []int) map[int]uint64 {
	sizes := TreeSizes(table, roots)
	totals := make(map[int]uint64, len(sizes))
	for pid, size := range sizes {
		totals[pid] = size.RSS
	}
	return totals
}

const linuxTicksPerSecond = 100

func parseProcStat(data []byte, pageSize uint64, uptime time.Duration) (Entry, bool) {
	name, suffix := hostproc.SplitPIDStat(data)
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
	entry := Entry{PPID: ppid, RSS: pages * pageSize, Name: string(name)}
	if started, err := strconv.ParseInt(fields[19], 10, 64); err == nil {
		entry.Age = max(uptime-time.Duration(started)*time.Second/linuxTicksPerSecond, 0)
	}
	return entry, true
}

func parseUptime(data []byte) time.Duration {
	fields := strings.Fields(string(data))
	if len(fields) == 0 {
		return 0
	}
	seconds, err := strconv.ParseFloat(fields[0], 64)
	if err != nil {
		return 0
	}
	return time.Duration(seconds * float64(time.Second))
}

func parseElapsed(text string) time.Duration {
	days, clock, found := strings.Cut(text, "-")
	if !found {
		days, clock = "0", text
	}
	total, err := strconv.Atoi(days)
	if err != nil {
		return 0
	}
	parts := strings.Split(clock, ":")
	if len(parts) == 2 {
		parts = append([]string{"0"}, parts...)
	}
	if len(parts) != 3 {
		return 0
	}
	for i, size := range []int{24, 60, 60} {
		value, err := strconv.Atoi(parts[i])
		if err != nil {
			return 0
		}
		total = total*size + value
	}
	return time.Duration(total) * time.Second
}

func parsePSOutput(out []byte) map[int]Entry {
	table := map[int]Entry{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 {
			continue
		}
		pid, err1 := strconv.Atoi(fields[0])
		ppid, err2 := strconv.Atoi(fields[1])
		kib, err3 := strconv.ParseUint(fields[2], 10, 64)
		if err1 != nil || err2 != nil || err3 != nil {
			continue
		}
		table[pid] = Entry{PPID: ppid, RSS: kib * 1024, Name: strings.Join(fields[4:], " "), Age: parseElapsed(fields[3])}
	}
	return table
}
