package proctree

import (
	"context"
	"encoding/json"
	"os"
	"runtime"
	"sort"

	"github.com/nexus-code/nexus-code/internal/dispatch"
	"github.com/nexus-code/nexus-code/internal/proto"
)

type AgentStats struct {
	PID        int    `json:"pid"`
	RSSBytes   uint64 `json:"rssBytes"`
	HeapBytes  uint64 `json:"heapBytes"`
	Goroutines int    `json:"goroutines"`
}

type ProgramStats struct {
	Name      string `json:"name"`
	Under     string `json:"under,omitempty"`
	Count     int    `json:"count"`
	OldestSec int64  `json:"oldestSec"`
	RSSBytes  uint64 `json:"rssBytes"`
}

type TreeStats struct {
	Kind        string         `json:"kind"`
	Name        string         `json:"name,omitempty"`
	WorkspaceID string         `json:"workspaceId,omitempty"`
	TabID       string         `json:"tabId,omitempty"`
	PID         int            `json:"pid"`
	RSSBytes    uint64         `json:"rssBytes"`
	Processes   int            `json:"processes"`
	Programs    []ProgramStats `json:"programs,omitempty"`
}

type Census struct {
	Agent AgentStats  `json:"agent"`
	Trees []TreeStats `json:"trees"`
}

type Source func() []Root

func Register(d *dispatch.Dispatcher, sources ...Source) {
	d.Register("process.census", func(_ context.Context, _ json.RawMessage) (any, error) {
		table, err := Table()
		if err != nil {
			return nil, proto.RequestFailed("process.census failed: %s", proto.Reason(err))
		}
		var roots []Root
		for _, source := range sources {
			roots = append(roots, source()...)
		}
		return Count(table, roots, os.Getpid()), nil
	})
}

func Count(table map[int]Entry, roots []Root, self int) Census {
	pids := make([]int, 0, len(roots))
	for _, root := range roots {
		pids = append(pids, root.PID)
	}
	sizes := TreeSizes(table, pids)
	var heap runtime.MemStats
	runtime.ReadMemStats(&heap)
	census := Census{
		Agent: AgentStats{
			PID:        self,
			RSSBytes:   table[self].RSS,
			HeapBytes:  heap.HeapAlloc,
			Goroutines: runtime.NumGoroutine(),
		},
		Trees: make([]TreeStats, 0, len(roots)),
	}
	for _, root := range roots {
		size, running := sizes[root.PID]
		if !running {
			continue
		}
		census.Trees = append(census.Trees, TreeStats{
			Kind:        root.Kind,
			Name:        root.Name,
			WorkspaceID: root.WorkspaceID,
			TabID:       root.TabID,
			PID:         root.PID,
			RSSBytes:    size.RSS,
			Processes:   size.Processes,
			Programs:    size.Programs,
		})
	}
	sort.Slice(census.Trees, func(i, j int) bool {
		if census.Trees[i].RSSBytes != census.Trees[j].RSSBytes {
			return census.Trees[i].RSSBytes > census.Trees[j].RSSBytes
		}
		return census.Trees[i].PID < census.Trees[j].PID
	})
	return census
}
