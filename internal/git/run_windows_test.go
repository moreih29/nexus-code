//go:build windows

package git

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
)

func TestServiceChecksOutPathsPastMaxPath(t *testing.T) {
	root := newRepo(t)
	writeFile(t, filepath.Join(root, "short.txt"), "deep\n")
	blob := strings.TrimSpace(runGit(t, root, "hash-object", "-w", "short.txt"))
	segments := make([]string, 8)
	for i := range segments {
		segments[i] = "segment-directory-name-" + strings.Repeat("x", 4)
	}
	deep := strings.Join(segments, "/") + "/file-with-a-fairly-long-name.txt"
	runGit(t, root, "update-index", "--add", "--cacheinfo", "100644,"+blob+","+deep)
	runGit(t, root, "commit", "-m", "deep path")

	worktree := filepath.Join(t.TempDir(), strings.Repeat("w", 40))
	if len(worktree)+len(deep) <= 260 {
		t.Fatalf("checkout path is %d characters, want past MAX_PATH", len(worktree)+len(deep))
	}
	service := New(root)
	run := func(args ...string) RunResult {
		t.Helper()
		raw, err := json.Marshal(RunParams{Args: args})
		if err != nil {
			t.Fatal(err)
		}
		value, err := service.Run(context.Background(), raw)
		if err != nil {
			t.Fatalf("git %v: %v", args, err)
		}
		return value.(RunResult)
	}

	if added := run("worktree", "add", "-b", "deep", "--", worktree, "HEAD"); added.Code != 0 {
		t.Fatalf("worktree add exited %d: %s", added.Code, added.Stderr)
	}
	status := run("-C", worktree, "status", "--porcelain")
	if status.Code != 0 || status.Stdout != "" {
		t.Fatalf("worktree status exited %d with %q: %s", status.Code, status.Stdout, status.Stderr)
	}
}
