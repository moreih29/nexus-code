package proctree

import (
	"slices"
	"testing"
	"time"
)

func TestCountSizesEachTreeLargestFirstAndSkipsOnesNotRunning(t *testing.T) {
	table := map[int]Entry{
		5:  {PPID: 1, RSS: 50},
		10: {PPID: 5, RSS: 100},
		11: {PPID: 10, RSS: 200},
		20: {PPID: 5, RSS: 900},
	}
	roots := []Root{
		{Kind: "chat", Name: "claude", WorkspaceID: "w", TabID: "a", PID: 10},
		{Kind: "terminal", WorkspaceID: "w", TabID: "b", PID: 20},
		{Kind: "lsp", Name: "gone", PID: 99},
	}
	census := Count(table, roots, 5)
	if census.Agent.PID != 5 || census.Agent.RSSBytes != 50 || census.Agent.Goroutines < 1 {
		t.Fatalf("agent = %+v", census.Agent)
	}
	if len(census.Trees) != 2 {
		t.Fatalf("trees = %+v", census.Trees)
	}
	first, second := census.Trees[0], census.Trees[1]
	if first.TabID != "b" || first.RSSBytes != 900 || first.Processes != 1 {
		t.Fatalf("first = %+v", first)
	}
	if second.Name != "claude" || second.RSSBytes != 300 || second.Processes != 2 {
		t.Fatalf("second = %+v", second)
	}
}

func TestCountNamesTheProgramsOfATreeLargestFirst(t *testing.T) {
	table := map[int]Entry{
		10: {PPID: 1, RSS: 100, Name: "codex"},
		11: {PPID: 10, RSS: 200, Name: "node", Age: 90 * time.Second},
		12: {PPID: 11, RSS: 300, Name: "node", Age: 60 * time.Second},
		13: {PPID: 10, RSS: 5},
		14: {PPID: 10, RSS: 150, Name: "node", Age: 7200 * time.Second},
		15: {PPID: 10, RSS: 3, Name: "b"},
		16: {PPID: 10, RSS: 2, Name: "c"},
	}
	programs := Count(table, []Root{{Kind: "chat", PID: 10}}, 1).Trees[0].Programs
	want := []ProgramStats{
		{Name: "node", Under: "codex", Count: 2, OldestSec: 7200, RSSBytes: 350},
		{Name: "node", Under: "node", Count: 1, OldestSec: 60, RSSBytes: 300},
		{Name: "codex", Count: 1, RSSBytes: 100},
		{Name: "unknown", Under: "codex", Count: 1, RSSBytes: 5},
		{Name: "b", Under: "codex", Count: 1, RSSBytes: 3},
	}
	if !slices.Equal(programs, want) {
		t.Fatalf("programs = %+v", programs)
	}
}
