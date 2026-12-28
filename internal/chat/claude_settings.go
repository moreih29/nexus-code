package chat

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/nexus-code/nexus-code/internal/proto"
)

func (s *Service) ClaudeSettings(_ context.Context, raw json.RawMessage) (any, error) {
	var p ClaudeConfigParams
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &p)
	}
	text, err := readClaudeSettings(claudeSettingsPath(p.ConfigDir))
	if err != nil {
		return nil, proto.RequestFailed("chat.claudeSettings: %s", proto.Reason(err))
	}
	return ClaudeSettingsResult{Text: text}, nil
}

func (s *Service) WriteClaudeSettings(_ context.Context, raw json.RawMessage) (any, error) {
	var p WriteClaudeSettingsParams
	if err := proto.DecodeParams(raw, &p, "chat.writeClaudeSettings: invalid params"); err != nil {
		return nil, err
	}
	path := claudeSettingsPath(p.ConfigDir)
	now, err := readClaudeSettings(path)
	if err == nil && !sameText(now, p.Before) {
		return WriteClaudeSettingsResult{Saved: false}, nil
	}
	if err == nil {
		err = writeClaudeSettings(path, p.Text)
	}
	if err != nil {
		return nil, proto.RequestFailed("chat.writeClaudeSettings: %s", proto.Reason(err))
	}
	return WriteClaudeSettingsResult{Saved: true}, nil
}

func claudeSettingsPath(given string) string {
	return filepath.Join(configDir(given), "settings.json")
}

func readClaudeSettings(path string) (*string, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	text := string(data)
	return &text, nil
}

func sameText(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func writeClaudeSettings(path, text string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	if linked, err := os.Lstat(path); err == nil && linked.Mode()&fs.ModeSymlink != 0 {
		target, err := os.Readlink(path)
		if err != nil {
			return err
		}
		if !filepath.IsAbs(target) {
			target = filepath.Join(filepath.Dir(path), target)
		}
		if real, err := filepath.EvalSymlinks(path); err == nil {
			target = real
		}
		path = target
	}
	info, err := os.Stat(path)
	if err == nil && hasOtherLinks(path, info) {
		return os.WriteFile(path, []byte(text), info.Mode().Perm())
	}
	mode := fs.FileMode(0o600)
	if err == nil {
		mode = info.Mode().Perm()
	}
	file, err := os.CreateTemp(filepath.Dir(path), "settings.json.*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.WriteString(text)
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return err
	}
	if err := os.Chmod(file.Name(), mode); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}
