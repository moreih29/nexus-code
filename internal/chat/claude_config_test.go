package chat

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func claudeConfigOf(t *testing.T, dir string) ClaudeConfigResult {
	t.Helper()
	params, _ := json.Marshal(ClaudeConfigParams{ConfigDir: dir})
	result, err := New().ClaudeConfig(context.Background(), params)
	if err != nil {
		t.Fatalf("ClaudeConfig: %v", err)
	}
	return result.(ClaudeConfigResult)
}

func TestClaudeConfigReadsOnlyTheSettingsKeys(t *testing.T) {
	dir := t.TempDir()
	body := `{"theme":"light","verbose":true,"respectGitignore":false,` +
		`"oauthAccount":{"emailAddress":"me@example.com"},"primaryApiKey":"sk-secret",` +
		`"projects":{"/repo":{"allowedTools":[]}},"editorMode":{"not":"a scalar"}}`
	if err := os.WriteFile(filepath.Join(dir, ".claude.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	got := claudeConfigOf(t, dir)
	if !got.Found {
		t.Fatal("found = false")
	}
	want := map[string]string{"theme": `"light"`, "verbose": "true", "respectGitignore": "false"}
	if len(got.Values) != len(want) {
		t.Fatalf("values = %v, want only %v", got.Values, want)
	}
	for key, value := range want {
		if string(got.Values[key]) != value {
			t.Errorf("%s = %s, want %s", key, got.Values[key], value)
		}
	}
}

func TestClaudeConfigFallsBackToTheLegacyFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ".config.json"), []byte(`{"theme":"dark-ansi"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	got := claudeConfigOf(t, dir)
	if !got.Found || string(got.Values["theme"]) != `"dark-ansi"` {
		t.Fatalf("got %+v", got)
	}
}

func TestClaudeConfigTellsWhetherTheSettingsAreTheDefaults(t *testing.T) {
	write := func(t *testing.T, path string) {
		t.Helper()
		if err := os.WriteFile(path, []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	link := func(make func(string, string) error) func(*testing.T, string, string) string {
		return func(t *testing.T, def, own string) string {
			if err := make(filepath.Join(def, "settings.json"), filepath.Join(own, "settings.json")); err != nil {
				t.Skip(err)
			}
			return own
		}
	}
	for name, tc := range map[string]struct {
		dir    func(t *testing.T, def, own string) string
		shared bool
	}{
		"no folder named":    {func(*testing.T, string, string) string { return "" }, true},
		"the default folder": {func(_ *testing.T, def, _ string) string { return def }, true},
		"a symbolic link":    {link(os.Symlink), true},
		"a hard link":        {link(os.Link), true},
		"no settings yet":    {func(_ *testing.T, _, own string) string { return own }, false},
		"settings of its own": {func(t *testing.T, _, own string) string {
			write(t, filepath.Join(own, "settings.json"))
			return own
		}, false},
	} {
		t.Run(name, func(t *testing.T) {
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv("USERPROFILE", home)
			t.Setenv("CLAUDE_CONFIG_DIR", "")
			def, own := filepath.Join(home, ".claude"), t.TempDir()
			if err := os.MkdirAll(def, 0o700); err != nil {
				t.Fatal(err)
			}
			write(t, filepath.Join(def, "settings.json"))
			if got := claudeConfigOf(t, tc.dir(t, def, own)); got.Shared != tc.shared {
				t.Fatalf("shared = %v, want %v", got.Shared, tc.shared)
			}
		})
	}
}
