package chat

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func settingsText(t *testing.T, dir string) *string {
	t.Helper()
	params, _ := json.Marshal(ClaudeConfigParams{ConfigDir: dir})
	result, err := New().ClaudeSettings(context.Background(), params)
	if err != nil {
		t.Fatalf("ClaudeSettings: %v", err)
	}
	return result.(ClaudeSettingsResult).Text
}

func saveSettings(t *testing.T, dir string, before *string, text string) bool {
	t.Helper()
	params, _ := json.Marshal(WriteClaudeSettingsParams{ConfigDir: dir, Before: before, Text: text})
	result, err := New().WriteClaudeSettings(context.Background(), params)
	if err != nil {
		t.Fatalf("WriteClaudeSettings: %v", err)
	}
	return result.(WriteClaudeSettingsResult).Saved
}

func TestClaudeSettingsAreMadeThenReplaced(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "profile")
	if got := settingsText(t, dir); got != nil {
		t.Fatalf("text = %q, want none", *got)
	}
	if !saveSettings(t, dir, nil, "{}\n") {
		t.Fatal("not made")
	}
	if !saveSettings(t, dir, settingsText(t, dir), `{"a":1}`) {
		t.Fatal("not replaced")
	}
	if got := settingsText(t, dir); got == nil || *got != `{"a":1}` {
		t.Fatalf("text = %v", got)
	}
	left, _ := os.ReadDir(dir)
	if len(left) != 1 {
		t.Fatalf("left %d files, want 1", len(left))
	}
}

func TestClaudeSettingsChangedMeanwhileAreKept(t *testing.T) {
	dir := t.TempDir()
	old := "{}"
	if saveSettings(t, dir, &old, `{"a":1}`) {
		t.Fatal("saved over a file that is gone")
	}
	if !saveSettings(t, dir, nil, `{"b":2}`) {
		t.Fatal("not made")
	}
	if saveSettings(t, dir, nil, `{"a":1}`) || saveSettings(t, dir, &old, `{"a":1}`) {
		t.Fatal("saved over someone else's change")
	}
	if got := settingsText(t, dir); *got != `{"b":2}` {
		t.Fatalf("text = %q", *got)
	}
}

func TestClaudeSettingsSharedWithAnotherProfileStayShared(t *testing.T) {
	for name, link := range map[string]func(string, string) error{"hard": os.Link, "symbolic": os.Symlink} {
		t.Run(name, func(t *testing.T) {
			own, other := t.TempDir(), t.TempDir()
			shared := filepath.Join(other, "settings.json")
			if err := os.WriteFile(shared, []byte("{}"), 0o600); err != nil {
				t.Fatal(err)
			}
			if err := link(shared, filepath.Join(own, "settings.json")); err != nil {
				t.Skip(err)
			}
			if !saveSettings(t, own, settingsText(t, own), `{"a":1}`) {
				t.Fatal("not saved")
			}
			if got := settingsText(t, other); *got != `{"a":1}` {
				t.Fatalf("the other profile has %q", *got)
			}
		})
	}
}
