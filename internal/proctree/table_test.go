package proctree

import "testing"

func TestParseProcStatCountsFieldsFromTheLastParenthesis(t *testing.T) {
	stat := "4242 (node) worker) S 4200 4242 4242 0 -1 4194304 1 0 0 0 3 1 0 0 20 0 11 0 100 1000000 250 18446744073709551615\n"

	entry, ok := parseProcStat([]byte(stat), 4096)
	if !ok {
		t.Fatal("parseProcStat() could not read the line")
	}
	if entry.PPID != 4200 || entry.RSS != 250*4096 {
		t.Fatalf("parseProcStat() = %+v, want ppid 4200 and 250 pages", entry)
	}
}

func TestParsePSOutput(t *testing.T) {
	out := "    1     0  1024\n  500     1  2048\nnot a row\n"

	table := parsePSOutput([]byte(out))
	if len(table) != 2 || table[500] != (Entry{PPID: 1, RSS: 2048 * 1024}) {
		t.Fatalf("parsePSOutput() = %+v", table)
	}
}

func TestTreeRSSSumsEachServersDescendants(t *testing.T) {
	table := map[int]Entry{
		1:  {PPID: 0, RSS: 1},
		10: {PPID: 1, RSS: 100},
		11: {PPID: 10, RSS: 200},
		12: {PPID: 11, RSS: 300},
		20: {PPID: 1, RSS: 400},
	}

	totals := TreeRSS(table, []int{10, 20, 99})
	if totals[10] != 600 || totals[20] != 400 {
		t.Fatalf("TreeRSS() = %v, want 600 and 400", totals)
	}
	if _, ok := totals[99]; ok {
		t.Fatal("TreeRSS() reported a process that is not running")
	}
}

func TestTreeSizesCountsTheProcessesOfEachTree(t *testing.T) {
	table := map[int]Entry{
		10: {PPID: 1, RSS: 100},
		11: {PPID: 10, RSS: 200},
		12: {PPID: 11, RSS: 300},
		20: {PPID: 1, RSS: 400},
	}
	sizes := TreeSizes(table, []int{10, 20, 99})
	if sizes[10] != (Size{RSS: 600, Processes: 3}) || sizes[20] != (Size{RSS: 400, Processes: 1}) {
		t.Fatalf("TreeSizes() = %v", sizes)
	}
	if _, ok := sizes[99]; ok {
		t.Fatal("TreeSizes() reported a process that is not running")
	}
}
