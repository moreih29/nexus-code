package proctree

import "testing"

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
